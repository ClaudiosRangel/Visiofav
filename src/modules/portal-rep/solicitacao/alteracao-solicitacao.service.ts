/**
 * Alterações do representante que dependem do aceite do Comercial (orçamento iniciado ou pedido já liberado).
 * Tudo com empresaId explícito. Cada passo grava log; o representante recebe a resposta na notificação e no detalhe.
 */
import { prisma } from '../../../lib/prisma'
import { criarNotificacao } from '../notificacoes/portal-rep-notificacao.service'
import { aplicarAlteracoes, registrarLogAlteracao, STATUS_EDITAVEIS, type Alteracao } from './portal-rep-solicitacao-edicao.service'

export class AlteracaoError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'AlteracaoError'
  }
}

export type DecisaoAlteracao = 'ACEITAR' | 'RECUSAR'

export function validarMotivoRecusa(m: string | null | undefined): string {
  const t = (m ?? '').trim()
  if (t.length < 5) throw new AlteracaoError(400, 'Informe o motivo da recusa (mínimo 5 caracteres).', 'MOTIVO_OBRIGATORIO')
  return t.slice(0, 500)
}

const SELECT_LISTA = {
  id: true, solicitacaoId: true, pedidoPropostaId: true, representanteId: true, status: true,
  alteracoes: true, motivoRecusa: true, decididoPorNome: true, decididoEm: true, criadoEm: true,
} as const

/** Lista para o Comercial, com cliente, número do pedido/orçamento e nome do representante. */
export async function listarAlteracoes(empresaId: string, status?: string) {
  const itens = await prisma.alteracaoSolicitacaoRep.findMany({
    where: { empresaId, ...(status ? { status } : {}) },
    orderBy: { criadoEm: 'desc' },
    take: 200,
    select: SELECT_LISTA,
  })
  return enriquecer(empresaId, itens)
}

export async function alteracoesDoPedido(empresaId: string, pedidoId: string) {
  const itens = await prisma.alteracaoSolicitacaoRep.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId },
    orderBy: { criadoEm: 'desc' }, take: 30, select: SELECT_LISTA,
  })
  return enriquecer(empresaId, itens)
}

export async function alteracoesDoOrcamento(empresaId: string, orcamentoId: string) {
  const sols = await prisma.solicitacaoOrcamentoRep.findMany({ where: { empresaId, orcamentoGraficoId: orcamentoId }, select: { id: true } })
  if (!sols.length) return []
  const itens = await prisma.alteracaoSolicitacaoRep.findMany({
    where: { empresaId, solicitacaoId: { in: sols.map((s) => s.id) } },
    orderBy: { criadoEm: 'desc' }, take: 30, select: SELECT_LISTA,
  })
  return enriquecer(empresaId, itens)
}

async function enriquecer(empresaId: string, itens: Array<{ id: string; solicitacaoId: string; pedidoPropostaId: string | null } & Record<string, unknown>>) {
  if (!itens.length) return []
  const sols = await prisma.solicitacaoOrcamentoRep.findMany({
    where: { empresaId, id: { in: [...new Set(itens.map((i) => i.solicitacaoId))] } },
    select: { id: true, clienteNome: true, produtoNome: true, tipoEmbalagem: true, vendedorId: true, orcamentoGraficoId: true, status: true },
  })
  const pedidoIds = [...new Set(itens.map((i) => i.pedidoPropostaId).filter((x): x is string => !!x))]
  const pedidos = pedidoIds.length
    ? await prisma.pedidoProposta.findMany({ where: { empresaId, id: { in: pedidoIds } }, select: { id: true, numero: true } })
    : []
  const orcIds = sols.map((s) => s.orcamentoGraficoId).filter((x): x is string => !!x)
  const orcs = orcIds.length
    ? await prisma.orcamentoGrafico.findMany({ where: { empresaId, id: { in: orcIds } }, select: { id: true, numero: true } })
    : []
  const vends = await prisma.vendedor.findMany({
    where: { empresaId, id: { in: [...new Set(sols.map((s) => s.vendedorId))] } }, select: { id: true, nome: true },
  })
  const sMap = new Map(sols.map((s) => [s.id, s]))
  return itens.map((i) => {
    const s = sMap.get(i.solicitacaoId)
    return {
      ...i,
      clienteNome: s?.clienteNome ?? null,
      produto: s?.produtoNome || s?.tipoEmbalagem || null,
      statusSolicitacao: s?.status ?? null,
      representante: vends.find((v) => v.id === s?.vendedorId)?.nome ?? null,
      numeroPedido: pedidos.find((p) => p.id === i.pedidoPropostaId)?.numero ?? null,
      orcamentoGraficoId: s?.orcamentoGraficoId ?? null,
      numeroOrcamento: orcs.find((o) => o.id === s?.orcamentoGraficoId)?.numero ?? null,
    }
  })
}

export async function logsDaAlteracao(empresaId: string, alteracaoId: string) {
  return prisma.logAlteracaoSolicitacaoRep.findMany({
    where: { empresaId, alteracaoId }, orderBy: { criadoEm: 'asc' },
    select: { id: true, evento: true, ator: true, atorNome: true, detalhes: true, criadoEm: true },
  })
}

export async function pendentesTotal(empresaId: string): Promise<number> {
  return prisma.alteracaoSolicitacaoRep.count({ where: { empresaId, status: 'PENDENTE' } })
}

/** Comercial aceita (aplica) ou recusa (com motivo). Só decide alteração PENDENTE. */
export async function decidirAlteracao(
  empresaId: string,
  alteracaoId: string,
  decisao: DecisaoAlteracao,
  motivo: string | null | undefined,
  usuario: { id: string; nome: string },
) {
  const alt = await prisma.alteracaoSolicitacaoRep.findFirst({ where: { id: alteracaoId, empresaId } })
  if (!alt) throw new AlteracaoError(404, 'Alteração não encontrada.', 'NAO_ENCONTRADA')
  if (alt.status !== 'PENDENTE') throw new AlteracaoError(409, `Esta alteração já foi ${alt.status === 'ACEITA' ? 'aceita' : alt.status === 'RECUSADA' ? 'recusada' : 'cancelada'}.`, 'JA_DECIDIDA')
  const motivoOk = decisao === 'RECUSAR' ? validarMotivoRecusa(motivo) : null

  const sol = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { id: alt.solicitacaoId, empresaId },
    select: { id: true, status: true, vendedorId: true, clienteNome: true, orcamentoGraficoId: true, alteracoesRep: true },
  })
  if (!sol) throw new AlteracaoError(404, 'Solicitação não encontrada.', 'NAO_ENCONTRADA')

  if (decisao === 'ACEITAR' && !(STATUS_EDITAVEIS as readonly string[]).includes(sol.status)) {
    throw new AlteracaoError(409, 'O orçamento já foi precificado ou encerrado e não aceita mais a alteração. Recuse informando o motivo.', 'STATUS_NAO_EDITAVEL')
  }

  // A condição no where garante que dois usuários não decidam a mesma alteração.
  const r = await prisma.alteracaoSolicitacaoRep.updateMany({
    where: { id: alt.id, empresaId, status: 'PENDENTE' },
    data: {
      status: decisao === 'ACEITAR' ? 'ACEITA' : 'RECUSADA',
      motivoRecusa: motivoOk, decididoPorId: usuario.id, decididoPorNome: usuario.nome.slice(0, 160), decididoEm: new Date(),
    },
  })
  if (r.count === 0) throw new AlteracaoError(409, 'Esta alteração já foi decidida por outra pessoa.', 'JA_DECIDIDA')

  const alteracoes = (alt.alteracoes as unknown as Alteracao[]) ?? []
  const resumo = alteracoes.map((a) => `${a.rotulo}: ${a.antes || 'vazio'} → ${a.depois || 'vazio'}`).join(' | ')

  if (decisao === 'ACEITAR') {
    const pedido = alt.pedidoPropostaId
      ? await prisma.pedidoProposta.findFirst({
          where: { id: alt.pedidoPropostaId, empresaId }, select: { id: true, numero: true, alteracoesRep: true },
        })
      : null
    try {
      await aplicarAlteracoes({
        empresaId, vendedorId: sol.vendedorId, representanteId: alt.representanteId, sol, pedido,
        alteracoes, valores: (alt.valores as Record<string, unknown>) ?? {}, notificarComercial: false,
      })
    } catch (e) {
      // Reverte a decisão: a alteração não foi gravada.
      await prisma.alteracaoSolicitacaoRep.updateMany({
        where: { id: alt.id, empresaId },
        data: { status: 'PENDENTE', motivoRecusa: null, decididoPorId: null, decididoPorNome: null, decididoEm: null },
      })
      await registrarLogAlteracao({ empresaId, alteracaoId: alt.id, evento: 'ERRO', ator: 'SISTEMA', detalhes: `Falha ao aplicar: ${(e as Error)?.message}` })
      throw new AlteracaoError(500, 'Não foi possível aplicar a alteração. Tente novamente.', 'FALHA_APLICAR')
    }
  }

  await registrarLogAlteracao({
    empresaId, alteracaoId: alt.id, evento: decisao === 'ACEITAR' ? 'ACEITA' : 'RECUSADA', ator: 'COMERCIAL',
    atorId: usuario.id, atorNome: usuario.nome, detalhes: decisao === 'ACEITAR' ? resumo : `Motivo: ${motivoOk}`,
  })

  // Retorno ao representante (notificação no portal; e-mail conforme a configuração dele)
  try {
    await criarNotificacao({
      empresaId, representanteId: alt.representanteId, tipo: 'ALTERACAO_RESPONDIDA', referencia: sol.id,
      titulo: decisao === 'ACEITAR' ? 'Sua alteração foi aceita' : 'Sua alteração não foi aceita',
      mensagem: decisao === 'ACEITAR'
        ? `O Comercial aceitou a alteração${sol.clienteNome ? ` do pedido de ${sol.clienteNome}` : ''}: ${resumo}`.slice(0, 500)
        : `O Comercial não aceitou a alteração${sol.clienteNome ? ` do pedido de ${sol.clienteNome}` : ''}. Motivo: ${motivoOk}`.slice(0, 500),
    })
  } catch (e) {
    console.error('[portal-rep] aviso da decisão ao representante falhou (ignorado):', (e as Error)?.message)
  }
  return { id: alt.id, status: decisao === 'ACEITAR' ? 'ACEITA' : 'RECUSADA' }
}

/** O representante desiste de uma alteração ainda pendente. */
export async function cancelarAlteracaoRep(
  empresaId: string, vendedorId: string, representanteId: string, alteracaoId: string,
) {
  const alt = await prisma.alteracaoSolicitacaoRep.findFirst({ where: { id: alteracaoId, empresaId, representanteId } })
  if (!alt) throw new AlteracaoError(404, 'Alteração não encontrada.', 'NAO_ENCONTRADA')
  const dono = await prisma.solicitacaoOrcamentoRep.findFirst({ where: { id: alt.solicitacaoId, empresaId, vendedorId }, select: { id: true } })
  if (!dono) throw new AlteracaoError(404, 'Alteração não encontrada.', 'NAO_ENCONTRADA')
  const r = await prisma.alteracaoSolicitacaoRep.updateMany({
    where: { id: alt.id, empresaId, status: 'PENDENTE' }, data: { status: 'CANCELADA', decididoEm: new Date() },
  })
  if (r.count === 0) throw new AlteracaoError(409, 'Esta alteração já foi respondida.', 'JA_DECIDIDA')
  await registrarLogAlteracao({ empresaId, alteracaoId: alt.id, evento: 'CANCELADA', ator: 'REPRESENTANTE', atorId: representanteId, detalhes: 'Cancelada pelo representante' })
  return { id: alt.id, status: 'CANCELADA' }
}

/** Alterações de uma solicitação, para o representante acompanhar. */
export async function alteracoesDaSolicitacaoRep(empresaId: string, vendedorId: string, solicitacaoId: string) {
  const dono = await prisma.solicitacaoOrcamentoRep.findFirst({ where: { id: solicitacaoId, empresaId, vendedorId }, select: { id: true } })
  if (!dono) throw new AlteracaoError(404, 'Solicitação não encontrada.', 'NAO_ENCONTRADA')
  return prisma.alteracaoSolicitacaoRep.findMany({
    where: { empresaId, solicitacaoId }, orderBy: { criadoEm: 'desc' }, take: 10,
    select: { id: true, status: true, alteracoes: true, motivoRecusa: true, decididoPorNome: true, decididoEm: true, criadoEm: true },
  })
}
