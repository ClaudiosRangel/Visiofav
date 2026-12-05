/**
 * Sigla do Acabado por item do orçamento (= código do produto acabado do cadastro).
 *
 * Regra do Comercial: antes de enviar a proposta ao cliente (e na conversão em pedido), todo item
 * precisa ter uma sigla que exista no cadastro de produtos. É o produto da sigla que vai para o
 * pedido de venda e para a NF-e (código, descrição, NCM, CFOP, unidade, tributação).
 *
 * Isolamento por empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { avaliarSiglas, type ItemSigla, type PendenciaSigla } from './sigla-item.puro'

export type { PendenciaSigla } from './sigla-item.puro'

export interface ProdutoDaSigla {
  id: string
  codigo: string
  nome: string
}

export interface SiglasDoOrcamento {
  pendencias: PendenciaSigla[]
  /** Produto da sigla por item (id do item; '' = orçamento antigo sem itens). */
  produtoPorItem: Map<string, ProdutoDaSigla>
}

export class SiglaObrigatoriaError extends Error {
  statusCode = 422
  code = 'SIGLA_OBRIGATORIA'
  constructor(public pendencias: PendenciaSigla[]) {
    super(mensagemPendencias(pendencias))
    this.name = 'SiglaObrigatoriaError'
  }
}

export function mensagemPendencias(p: PendenciaSigla[]): string {
  const partes = p.slice(0, 6).map((x) =>
    x.problema === 'SEM_SIGLA'
      ? `item ${x.sequencia}${x.descricao ? ` (${x.descricao})` : ''} sem Sigla do Acabado`
      : `item ${x.sequencia}: sigla ${x.sigla} não existe no cadastro de produtos`,
  )
  const resto = p.length > 6 ? ` e mais ${p.length - 6}` : ''
  return `Defina a Sigla do Acabado antes de continuar: ${partes.join('; ')}${resto}.`
}

/** Siglas dos itens do orçamento e o produto de cada uma. Item sem sigla usa a do Pedido/Proposta. */
export async function siglasDoOrcamento(empresaId: string, orcamentoId: string): Promise<SiglasDoOrcamento> {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: {
      id: true,
      produtoId: true,
      pedidoPropostaId: true,
      itens: { orderBy: { sequencia: 'asc' }, select: { id: true, sequencia: true, descricao: true, siglaAcabado: true } },
    },
  })
  if (!orc) return { pendencias: [], produtoPorItem: new Map() }

  const siglaPedido = orc.pedidoPropostaId
    ? (await prisma.pedidoProposta.findFirst({ where: { id: orc.pedidoPropostaId, empresaId }, select: { siglaAcabado: true } }))?.siglaAcabado ?? null
    : null

  const itens: ItemSigla[] = orc.itens.length
    ? orc.itens.map((i) => ({ id: i.id, sequencia: i.sequencia, descricao: i.descricao, sigla: i.siglaAcabado || siglaPedido }))
    : [{ id: '', sequencia: 1, descricao: null, sigla: siglaPedido }]

  const codigos = [...new Set(itens.map((i) => (i.sigla ?? '').trim()).filter(Boolean))]
  const produtos = codigos.length
    ? await prisma.produto.findMany({ where: { empresaId, codigo: { in: codigos } }, select: { id: true, codigo: true, nome: true } })
    : []

  // Orçamento antigo (sem itens) com produto já vinculado dispensa a sigla.
  if (!orc.itens.length && !siglaPedido && orc.produtoId) {
    const p = await prisma.produto.findFirst({ where: { id: orc.produtoId, empresaId }, select: { id: true, codigo: true, nome: true } })
    if (p) return { pendencias: [], produtoPorItem: new Map([['', p]]) }
  }

  const { pendencias, produtoPorItem } = avaliarSiglas(itens, produtos)
  return { pendencias, produtoPorItem }
}

/** Lança SiglaObrigatoriaError quando algum item não tem sigla válida. */
export async function exigirSiglasDoOrcamento(empresaId: string, orcamentoId: string): Promise<SiglasDoOrcamento> {
  const r = await siglasDoOrcamento(empresaId, orcamentoId)
  if (r.pendencias.length) throw new SiglaObrigatoriaError(r.pendencias)
  return r
}

/** Pedido/Proposta: confere os orçamentos vinculados; sem orçamento, a sigla do próprio pedido. */
export async function pendenciasSiglaDoPedidoProposta(empresaId: string, pedidoPropostaId: string): Promise<PendenciaSigla[]> {
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoPropostaId, empresaId },
    select: { id: true, siglaAcabado: true, orcamentoGraficoId: true },
  })
  if (!pedido) return []
  const orcIds = new Set<string>()
  if (pedido.orcamentoGraficoId) orcIds.add(pedido.orcamentoGraficoId)
  const vinculados = await prisma.orcamentoGrafico.findMany({ where: { empresaId, pedidoPropostaId }, select: { id: true } })
  for (const o of vinculados) orcIds.add(o.id)
  if (orcIds.size) {
    const todas: PendenciaSigla[] = []
    for (const id of orcIds) todas.push(...(await siglasDoOrcamento(empresaId, id)).pendencias)
    return todas
  }
  const sigla = (pedido.siglaAcabado ?? '').trim()
  if (!sigla) return [{ itemId: '', sequencia: 1, descricao: null, sigla: null, problema: 'SEM_SIGLA' }]
  const existe = await prisma.produto.findFirst({ where: { empresaId, codigo: sigla }, select: { id: true } })
  return existe ? [] : [{ itemId: '', sequencia: 1, descricao: null, sigla, problema: 'SIGLA_INEXISTENTE' }]
}
