/**
 * Liberação por entrega do Pedido/Proposta (Comercial) para o PCP e para o Faturamento.
 *
 * - PCP: a 1ª liberação gera a OP (com as fases conferidas por liberarPedidoDePedidoProposta). Liberando só
 *   parte da programação, a OP sai com a quantidade e as entregas liberadas; as próximas liberações ampliam
 *   a mesma OP enquanto ela não começou a produzir.
 * - Faturamento: só registra a liberação, com saldo por entrega. Liberar além do produzido pede a permissão
 *   "Liberar sem estoque", o PIN de aprovação e uma justificativa.
 *
 * Toda liberação grava linhas em liberacao_entrega_pedido e um evento no histórico do pedido.
 * Isolamento por empresaId explícito em toda query.
 */
import bcrypt from 'bcryptjs'
import { prisma } from '../../../lib/prisma'
import { normalizarEntregas, type EntregaProgramada } from './entrega-pedido'
import { hojeBrasilia } from './data-entrega'
import {
  LiberacaoEntregaError, entregasParaOp, resolverSelecao, saldoPorEntrega,
  type DestinoLiberacao, type LinhaSaldo, type Selecao,
} from './liberacao-entrega.motor'
import { liberarPedidoDePedidoProposta, PERFIS_SUPERVISOR } from './liberar-pedido-proposta.service'
import { emitirOpDoCalculo } from '../orcamento-grafico-op.service'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import { LimitadorPin, pinValido } from '../handoff-comercial/conferencia-calculo.motor'
import { itensParaOp } from '../../pcp/versao-producao/versao-producao.service'

const limitador = new LimitadorPin()
/** Status de OP em que a ampliação ainda é segura (nada produzido). */
const OP_AMPLIAVEL = ['RASCUNHO', 'PLANEJADA', 'PROGRAMADA', 'LIBERADA']

async function carregarPedido(empresaId: string, pedidoId: string) {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: {
      id: true, numero: true, estado: true, quantidade: true, dataEntrega: true, entregasProgramadas: true,
      orcamentoGraficoId: true, liberadoPcpEm: true,
    },
  })
  if (!p) throw new LiberacaoEntregaError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')
  return p
}

/** Programação do pedido; sem programação fracionada vira uma entrega única com a quantidade total. */
function programacaoDoPedido(p: Awaited<ReturnType<typeof carregarPedido>>): { entregas: EntregaProgramada[]; fracionada: boolean } {
  const entregas = normalizarEntregas(p.entregasProgramadas)
  if (entregas.length) return { entregas, fracionada: true }
  const q = Math.round(Number(p.quantidade ?? 0))
  if (!(q > 0)) return { entregas: [], fracionada: false }
  const data = p.dataEntrega ? p.dataEntrega.toISOString().slice(0, 10) : hojeBrasilia()
  return { entregas: [{ data, quantidade: q }], fracionada: false }
}

async function opsDoPedido(empresaId: string, orcamentoId: string | null, pedidoId?: string) {
  if (!orcamentoId) return { itemIds: [] as string[], ops: [] as Array<{ id: string; numero: number; status: string; quantidade: number; produzido: number; orcamentoItemId: string | null; iniciada: boolean }> }
  const itens = await prisma.itemOrcamentoGrafico.findMany({ where: { empresaId, orcamentoId }, select: { id: true }, orderBy: { sequencia: 'asc' } })
  const itemIds = pedidoId ? await itensParaOp(empresaId, pedidoId, itens.map((i) => i.id)) : itens.map((i) => i.id)
  if (!itemIds.length) return { itemIds, ops: [] }
  const ops = await prisma.ordemProducao.findMany({
    where: { empresaId, orcamentoItemId: { in: itemIds } },
    select: {
      id: true, numero: true, status: true, quantidade: true, quantidadeProduzida: true, orcamentoItemId: true,
      etapas: { select: { sequencia: true, status: true, quantidadeProduzida: true }, orderBy: { sequencia: 'desc' } },
    },
  })
  const apontadas = ops.length
    ? await prisma.apontamentoEtapa.groupBy({
        by: ['etapaOrdemProducaoId'],
        where: { etapaOrdemProducao: { ordemProducaoId: { in: ops.map((o) => o.id) } } },
        _count: { _all: true },
      }).catch(() => [] as Array<{ etapaOrdemProducaoId: string }>)
    : []
  const etapasComApontamento = new Set(apontadas.map((a) => a.etapaOrdemProducaoId))
  const etapasPorOp = ops.length
    ? await prisma.etapaOrdemProducao.findMany({ where: { ordemProducaoId: { in: ops.map((o) => o.id) } }, select: { id: true, ordemProducaoId: true } })
    : []
  const opComApontamento = new Set(etapasPorOp.filter((e) => etapasComApontamento.has(e.id)).map((e) => e.ordemProducaoId))
  return {
    itemIds,
    ops: ops.map((o) => {
      // Produzido: o da OP; sem ele, o apontado na última etapa (a que entrega o produto acabado).
      const daOp = Number(o.quantidadeProduzida ?? 0)
      const ultima = o.etapas[0] ? Number(o.etapas[0].quantidadeProduzida ?? 0) : 0
      return {
        id: o.id, numero: o.numero, status: o.status, quantidade: Number(o.quantidade ?? 0),
        produzido: daOp > 0 ? daOp : ultima, orcamentoItemId: o.orcamentoItemId,
        iniciada: !OP_AMPLIAVEL.includes(o.status) || opComApontamento.has(o.id) || o.etapas.some((e) => e.status !== 'PENDENTE'),
      }
    }),
  }
}

async function liberacoesGravadas(empresaId: string, pedidoId: string) {
  return prisma.liberacaoEntregaPedido.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId },
    orderBy: { criadoEm: 'asc' },
  })
}

/** Programação com saldo por destino, OPs do pedido e histórico das liberações. */
export async function situacaoLiberacoes(empresaId: string, pedidoId: string) {
  const p = await carregarPedido(empresaId, pedidoId)
  const { entregas, fracionada } = programacaoDoPedido(p)
  const [gravadas, { itemIds, ops }] = await Promise.all([liberacoesGravadas(empresaId, pedidoId), opsDoPedido(empresaId, p.orcamentoGraficoId, pedidoId)])
  const linhas = saldoPorEntrega(entregas, gravadas.map((g) => ({ ...g, quantidade: g.quantidade })))
  const usuarios = [...new Set(gravadas.flatMap((g) => [g.usuarioId, g.autorizadoPorId].filter(Boolean) as string[]))]
  const nomes = usuarios.length
    ? new Map((await prisma.usuario.findMany({ where: { id: { in: usuarios }, empresas: { some: { empresaId } } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]))
    : new Map<string, string>()
  const produzido = ops.reduce((s, o) => s + o.produzido, 0)
  const soma = (k: keyof Pick<LinhaSaldo, 'programado' | 'liberadoPcp' | 'liberadoFaturamento'>) => linhas.reduce((s, l) => s + l[k], 0)
  return {
    pedidoId: p.id,
    numero: p.numero,
    fracionada,
    liberadoPcp: !!p.liberadoPcpEm,
    variosItens: itemIds.length > 1,
    linhas,
    totais: { programado: soma('programado'), liberadoPcp: soma('liberadoPcp'), liberadoFaturamento: soma('liberadoFaturamento'), produzido },
    ops: ops.map(({ id, numero, status, quantidade, produzido: prod, iniciada }) => ({ id, numero, status, quantidade, produzido: prod, iniciada })),
    historico: gravadas.map((g) => ({
      id: g.id, destino: g.destino, data: g.data, porMes: g.porMes, sigla: g.sigla, descricao: g.descricao,
      quantidade: g.quantidade, usuario: nomes.get(g.usuarioId) ?? null,
      autorizadoPor: g.autorizadoPorId ? nomes.get(g.autorizadoPorId) ?? null : null,
      justificativa: g.justificativa, criadoEm: g.criadoEm,
    })),
  }
}

async function validarPin(empresaId: string, usuarioId: string, pin: unknown) {
  const me = await prisma.usuario.findFirst({ where: { id: usuarioId, empresas: { some: { empresaId } } }, select: { pinAprovacaoHash: true } })
  if (!me?.pinAprovacaoHash) {
    throw new LiberacaoEntregaError(409, 'Você ainda não tem PIN de aprovação. Cadastre em Configurador > Usuários.', 'PIN_NAO_CADASTRADO')
  }
  const chave = `${empresaId}:${usuarioId}`
  const restante = limitador.minutosRestantes(chave, Date.now())
  if (restante > 0) throw new LiberacaoEntregaError(429, `PIN bloqueado por tentativas incorretas. Tente de novo em ${restante} min.`, 'PIN_BLOQUEADO')
  if (!pinValido(pin) || !bcrypt.compareSync(pin, me.pinAprovacaoHash)) {
    limitador.registrarFalha(chave, Date.now())
    throw new LiberacaoEntregaError(401, 'PIN incorreto.', 'PIN_INVALIDO')
  }
  limitador.limpar(chave)
}

export interface PedidoLiberacao {
  destino: DestinoLiberacao
  todas?: boolean
  entregas?: Selecao[]
  /** Senha do setor (assinatura da liberação para o PCP, quando a empresa exige). */
  senha?: string
  /** Faturamento além do produzido. */
  pin?: string
  justificativa?: string
}

export async function liberarEntregas(
  empresaId: string,
  pedidoId: string,
  usuario: { id: string; perfil?: string },
  pedido: PedidoLiberacao,
) {
  const p = await carregarPedido(empresaId, pedidoId)
  if (['CANCELADO', 'PERDIDO'].includes(p.estado)) {
    throw new LiberacaoEntregaError(409, 'O pedido está encerrado (perdido ou cancelado).', 'PEDIDO_ENCERRADO')
  }
  const { entregas } = programacaoDoPedido(p)
  if (!entregas.length) throw new LiberacaoEntregaError(409, 'O pedido não tem quantidade nem programação de entrega.', 'SEM_PROGRAMACAO')
  const gravadas = await liberacoesGravadas(empresaId, pedidoId)
  const linhas = saldoPorEntrega(entregas, gravadas)
  const escolhidas = resolverSelecao(linhas, pedido.destino, pedido)
  const totalNovo = escolhidas.reduce((s, e) => s + e.quantidade, 0)
  let ordemProducaoId: string | null = null
  let autorizadoPorId: string | null = null
  let mensagem = ''

  if (pedido.destino === 'PCP') {
    if (!usuario.perfil || !PERFIS_SUPERVISOR.includes(usuario.perfil)) {
      throw new LiberacaoEntregaError(403, 'Apenas supervisor/comercial pode liberar o pedido para o PCP.', 'SEM_PERMISSAO_LIBERACAO')
    }
    const saldoTotal = linhas.reduce((s, l) => s + l.saldoPcp, 0)
    const liberaTudo = gravadas.every((g) => g.destino !== 'PCP') && totalNovo === saldoTotal
    const jaLiberadoPcp = gravadas.filter((g) => g.destino === 'PCP')
    const entregasOp = entregasParaOp([...jaLiberadoPcp.map((g) => ({ data: g.data, quantidade: g.quantidade })), ...escolhidas])
    const quantidadeOp = entregasOp.reduce((s, e) => s + e.quantidade, 0)

    if (!p.liberadoPcpEm) {
      const r = await liberarPedidoDePedidoProposta(empresaId, pedidoId, usuario.id, usuario.perfil, {
        senha: pedido.senha,
        ...(liberaTudo ? {} : { liberacao: { quantidade: quantidadeOp, entregas: entregasOp } }),
      })
      const ok = r.opsEmitidas.filter((o) => o.status === 'ok')
      mensagem = ok.length ? `OP ${ok.map((o) => o.numero).join(', ')} gerada.` : 'Liberado para o PCP. Nenhuma OP foi emitida; veja os avisos no PCP.'
      if (r.itemIds?.length === 1) {
        const op = await prisma.ordemProducao.findFirst({ where: { empresaId, orcamentoItemId: r.itemIds[0] }, select: { id: true } })
        ordemProducaoId = op?.id ?? null
      }
    } else {
      // Já liberado: amplia a OP com as novas entregas, se ela ainda não começou.
      const { itemIds, ops } = await opsDoPedido(empresaId, p.orcamentoGraficoId, pedidoId)
      if (itemIds.length !== 1) {
        throw new LiberacaoEntregaError(400, 'Liberar mais entregas depois só vale para orçamento de um item.', 'PARCIAL_VARIOS_ITENS')
      }
      const op = ops.find((o) => o.orcamentoItemId === itemIds[0])
      if (!op) throw new LiberacaoEntregaError(409, 'A OP deste pedido não foi encontrada. Gere a OP pelo PCP antes de liberar mais entregas.', 'OP_NAO_ENCONTRADA')
      if (op.iniciada) {
        throw new LiberacaoEntregaError(409, `A OP ${op.numero} já começou a produzir e não pode ser ampliada. Fale com o PCP.`, 'OP_JA_INICIADA')
      }
      try {
        await emitirOpDoCalculo(itemIds[0], { forcarReemissao: true, liberacao: { quantidade: quantidadeOp, entregas: entregasOp } }, usuario.id, empresaId)
      } catch (e) {
        const st = (e as { statusCode?: number }).statusCode
        if (e instanceof Error && st) throw new LiberacaoEntregaError(st, e.message, 'EMISSAO_OP')
        throw e
      }
      ordemProducaoId = op.id
      mensagem = `OP ${op.numero} ampliada para ${quantidadeOp.toLocaleString('pt-BR')} un.`
    }
  } else {
    const { ops } = await opsDoPedido(empresaId, p.orcamentoGraficoId, pedidoId)
    if (!p.liberadoPcpEm || !ops.length) {
      throw new LiberacaoEntregaError(409, 'Libere o pedido para o PCP antes de liberar para o Faturamento.', 'SEM_OP')
    }
    const produzido = ops.reduce((s, o) => s + o.produzido, 0)
    const jaFat = gravadas.filter((g) => g.destino === 'FATURAMENTO').reduce((s, g) => s + g.quantidade, 0)
    if (jaFat + totalNovo > produzido) {
      const permitido = await verificarPermissaoComercial(empresaId, usuario.id, usuario.perfil, 'podeLiberarSemEstoque')
      if (!permitido) {
        throw new LiberacaoEntregaError(409, `Produzido até agora: ${produzido.toLocaleString('pt-BR')} un. Já liberado para faturar: ${jaFat.toLocaleString('pt-BR')}. Liberar além do produzido pede a permissão "Liberar sem estoque".`, 'ACIMA_DO_PRODUZIDO')
      }
      if (!pedido.pin) {
        throw new LiberacaoEntregaError(409, `Produzido até agora: ${produzido.toLocaleString('pt-BR')} un. Para liberar além do produzido, informe o PIN de aprovação e a justificativa.`, 'PIN_OBRIGATORIO')
      }
      if (!pedido.justificativa || pedido.justificativa.trim().length < 5) {
        throw new LiberacaoEntregaError(400, 'Escreva a justificativa (mínimo 5 caracteres).', 'JUSTIFICATIVA_OBRIGATORIA')
      }
      await validarPin(empresaId, usuario.id, pedido.pin)
      autorizadoPorId = usuario.id
    }
    mensagem = `${totalNovo.toLocaleString('pt-BR')} un liberadas para o Faturamento.`
  }

  await prisma.$transaction(async (tx) => {
    await tx.liberacaoEntregaPedido.createMany({
      data: escolhidas.map((e) => ({
        empresaId, pedidoPropostaId: pedidoId, destino: pedido.destino, data: e.data, porMes: e.porMes,
        sigla: e.variacao?.sigla || null, descricao: e.variacao?.descricao || null, quantidade: e.quantidade,
        ordemProducaoId, autorizadoPorId, justificativa: pedido.justificativa?.trim() || null, usuarioId: usuario.id,
      })),
    })
    await tx.logPedidoProposta.create({
      data: {
        pedidoPropostaId: pedidoId, empresaId, estadoAnterior: p.estado, estadoNovo: p.estado, usuarioId: usuario.id,
        tipoEvento: pedido.destino === 'PCP' ? 'LIBERACAO_ENTREGA_PCP' : 'LIBERACAO_ENTREGA_FATURAMENTO',
        origem: `usuario:${usuario.id}`,
        motivo: `${mensagem}${autorizadoPorId ? ` Além do produzido, autorizado com PIN: ${pedido.justificativa?.trim()}` : ''}`,
        dados: { entregas: escolhidas.map((e) => ({ data: e.data, porMes: e.porMes, variacao: e.variacao, quantidade: e.quantidade })) } as never,
      } as never,
    })
  })
  return { mensagem, situacao: await situacaoLiberacoes(empresaId, pedidoId) }
}
