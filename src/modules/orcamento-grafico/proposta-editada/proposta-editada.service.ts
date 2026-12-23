/**
 * Proposta comercial editada: CRUD por orçamento, renderização e escolha da versão a enviar.
 * Regras: só textos/organização são editáveis; a tabela de valores é sempre restaurada do snapshot
 * gravado no servidor; empresaId explícito em toda consulta; no máximo 1 versão ativa por orçamento.
 */
import { prisma } from '../../../lib/prisma'
import { carregarParamsProposta, PropostaParamsError } from '../proposta-params.service'
import { resolverLogoBuffer } from '../orcamento-grafico-proposta-pdf.service'
import { hashDaTabela, montarBlocosIniciais, tabelaDeValores } from './proposta-editada.blocos'
import { renderizarBlocosPdf } from './proposta-editada.pdf'
import { PropostaEditadaError, type BlocoProposta } from './proposta-editada.types'

const SELECT = {
  id: true, orcamentoId: true, nome: true, blocos: true, valoresHash: true, ativa: true,
  criadoPorNome: true, criadoEm: true, atualizadoEm: true,
} as const

export interface UsuarioProposta { id: string; nome?: string | null }

async function paramsAtuais(empresaId: string, orcamentoId: string) {
  try {
    return await carregarParamsProposta(empresaId, orcamentoId)
  } catch (e) {
    if (e instanceof PropostaParamsError) throw new PropostaEditadaError(e.statusCode, e.message, e.code)
    throw e
  }
}

/** Mantém a tabela do snapshot (valores travados) e exatamente 1 bloco de tabela, sempre visível. */
export function aplicarTabelaTravada(blocos: BlocoProposta[], snapshot: BlocoProposta['tabela']): BlocoProposta[] {
  const idxs = blocos.map((b, i) => (b.tipo === 'TABELA_VALORES' ? i : -1)).filter((i) => i >= 0)
  if (idxs.length !== 1) {
    throw new PropostaEditadaError(400, 'A tabela de valores é obrigatória e não pode ser duplicada ou removida.', 'TABELA_OBRIGATORIA')
  }
  return blocos.map((b) => (b.tipo === 'TABELA_VALORES' ? { ...b, visivel: true, tabela: snapshot } : { ...b, tabela: undefined }))
}

export async function rascunhoInicial(empresaId: string, orcamentoId: string) {
  const { params, meta } = await paramsAtuais(empresaId, orcamentoId)
  return { nome: `Proposta ${meta.numero} (editada)`, blocos: montarBlocosIniciais(params, meta.temLogo), ativa: true }
}

async function carregarLogo(empresaId: string): Promise<Buffer | null> {
  const emp = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { logo: true } })
  return resolverLogoBuffer(emp?.logo)
}

/**
 * Prévia do que está sendo editado (não grava). Com `propostaId`, usa os valores gravados nessa versão;
 * sem ele (rascunho novo), usa os valores atuais do orçamento.
 */
export async function renderizarPrevia(empresaId: string, orcamentoId: string, blocos: BlocoProposta[], propostaId?: string): Promise<Buffer> {
  let tabela: BlocoProposta['tabela']
  if (propostaId) {
    const p = await prisma.propostaEditada.findFirst({ where: { id: propostaId, empresaId, orcamentoId }, select: { blocos: true } })
    if (!p) throw new PropostaEditadaError(404, 'Proposta editada não encontrada.', 'NAO_ENCONTRADA')
    tabela = (p.blocos as unknown as BlocoProposta[]).find((b) => b.tipo === 'TABELA_VALORES')?.tabela
  }
  if (!tabela) tabela = tabelaDeValores((await paramsAtuais(empresaId, orcamentoId)).params)
  return renderizarBlocosPdf(aplicarTabelaTravada(blocos, tabela), await carregarLogo(empresaId))
}

function marcarDesatualizada<T extends { valoresHash: string }>(item: T, hashAtual: string) {
  return { ...item, desatualizada: item.valoresHash !== hashAtual }
}

export async function listarPropostasEditadas(empresaId: string, orcamentoId: string) {
  const [lista, atual] = await Promise.all([
    prisma.propostaEditada.findMany({
      where: { empresaId, orcamentoId }, orderBy: { atualizadoEm: 'desc' },
      select: { id: true, nome: true, ativa: true, valoresHash: true, criadoPorNome: true, atualizadoEm: true },
    }),
    paramsAtuais(empresaId, orcamentoId),
  ])
  const hashAtual = hashDaTabela(tabelaDeValores(atual.params))
  return lista.map((p) => {
    const { valoresHash: _h, ...resto } = marcarDesatualizada(p, hashAtual)
    return resto
  })
}

export async function obterPropostaEditada(empresaId: string, orcamentoId: string, id: string) {
  const p = await prisma.propostaEditada.findFirst({ where: { id, empresaId, orcamentoId }, select: SELECT })
  if (!p) throw new PropostaEditadaError(404, 'Proposta editada não encontrada.', 'NAO_ENCONTRADA')
  const { params } = await paramsAtuais(empresaId, orcamentoId)
  const { valoresHash: _h, ...resto } = marcarDesatualizada(p, hashDaTabela(tabelaDeValores(params)))
  return resto
}

export async function criarPropostaEditada(
  empresaId: string, orcamentoId: string, usuario: UsuarioProposta,
  dados: { nome: string; blocos: BlocoProposta[]; ativa: boolean },
) {
  const { params } = await paramsAtuais(empresaId, orcamentoId)
  const tabela = tabelaDeValores(params)
  const blocos = aplicarTabelaTravada(dados.blocos, tabela)
  return prisma.$transaction(async (tx) => {
    if (dados.ativa) await tx.propostaEditada.updateMany({ where: { empresaId, orcamentoId }, data: { ativa: false } })
    return tx.propostaEditada.create({
      data: {
        empresaId, orcamentoId, nome: dados.nome, blocos: blocos as never, valoresHash: hashDaTabela(tabela),
        ativa: dados.ativa, criadoPorId: usuario.id, criadoPorNome: usuario.nome ?? null,
      },
      select: { id: true },
    })
  })
}

export async function atualizarPropostaEditada(
  empresaId: string, orcamentoId: string, id: string,
  dados: { nome?: string; blocos?: BlocoProposta[]; ativa?: boolean; atualizarValores?: boolean },
) {
  const atual = await prisma.propostaEditada.findFirst({ where: { id, empresaId, orcamentoId }, select: { id: true, blocos: true, valoresHash: true } })
  if (!atual) throw new PropostaEditadaError(404, 'Proposta editada não encontrada.', 'NAO_ENCONTRADA')
  const data: Record<string, unknown> = {}
  if (dados.nome !== undefined) data.nome = dados.nome
  // Mantém o snapshot da versão salva, exceto quando o usuário pede para atualizar os valores.
  const salvos = atual.blocos as unknown as BlocoProposta[]
  const snapshotSalvo = salvos.find((b) => b.tipo === 'TABELA_VALORES')?.tabela
  let tabela = snapshotSalvo
  if (dados.atualizarValores || !tabela) {
    tabela = tabelaDeValores((await paramsAtuais(empresaId, orcamentoId)).params)
    data.valoresHash = hashDaTabela(tabela)
  }
  const base = dados.blocos ?? salvos
  if (dados.blocos || dados.atualizarValores) data.blocos = aplicarTabelaTravada(base, tabela) as never
  return prisma.$transaction(async (tx) => {
    if (dados.ativa === true) await tx.propostaEditada.updateMany({ where: { empresaId, orcamentoId, id: { not: id } }, data: { ativa: false } })
    if (dados.ativa !== undefined) data.ativa = dados.ativa
    await tx.propostaEditada.update({ where: { id }, data })
    return { id }
  })
}

export async function excluirPropostaEditada(empresaId: string, orcamentoId: string, id: string) {
  const r = await prisma.propostaEditada.deleteMany({ where: { id, empresaId, orcamentoId } })
  if (r.count === 0) throw new PropostaEditadaError(404, 'Proposta editada não encontrada.', 'NAO_ENCONTRADA')
}

/**
 * PDF a enviar/visualizar. `selecao`: 'ORIGINAL' força o PDF gerado do orçamento; um id escolhe
 * aquela versão; vazio usa a versão ativa (se houver). Retorna null quando deve valer o original.
 */
export async function gerarBufferPropostaEditada(empresaId: string, orcamentoId: string, selecao?: string | null): Promise<Buffer | null> {
  if (selecao === 'ORIGINAL') return null
  const p = await prisma.propostaEditada.findFirst({
    where: selecao ? { id: selecao, empresaId, orcamentoId } : { empresaId, orcamentoId, ativa: true },
    select: { blocos: true },
  })
  if (!p) {
    if (selecao) throw new PropostaEditadaError(404, 'Proposta editada não encontrada.', 'NAO_ENCONTRADA')
    return null
  }
  return renderizarBlocosPdf(p.blocos as unknown as BlocoProposta[], await carregarLogo(empresaId))
}
