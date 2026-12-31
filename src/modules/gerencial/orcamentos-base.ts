import { prisma } from '../../lib/prisma'
import type { Periodo } from './gerencial-periodo'

/**
 * Carga comum de orcamentos para as telas do Gerencial.
 * Cohort do periodo = data de criacao do orcamento (mesmo criterio da Analise Gerencial RKW).
 * SEMPRE filtra por empresaId explicito (steering ATENCAO: prismaScoped nao isola SUPER_ADMIN).
 */
export interface OrcamentoBase {
  id: string
  numero: number
  status: string
  clienteId: string | null
  cliente: string
  vendedorId: string | null
  vendedor: string
  linhaProdutoId: string | null
  linha: string
  tipoEmbalagemId: string
  produto: string
  quantidade: number
  /** valorTotalConsolidado ?? precoVenda */
  valor: number
  /** custoProducaoConsolidado ?? custoTotal */
  custo: number
  margemReal: number | null
  motivoRecusa: string | null
  tipo: string
  pedidoVendaId: string | null
  pedidoPropostaId: string | null
  criadoEm: Date
  atualizadoEm: Date
  aprovadoEm: Date | null
}

function n(v: unknown): number {
  if (v == null) return 0
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}

async function mapaNomes<T extends { id: string }>(
  ids: string[],
  buscar: (ids: string[]) => Promise<T[]>,
  nome: (t: T) => string,
): Promise<Map<string, string>> {
  const unicos = [...new Set(ids)]
  if (unicos.length === 0) return new Map()
  const linhas = await buscar(unicos)
  return new Map(linhas.map((l) => [l.id, nome(l)]))
}

export async function carregarOrcamentos(empresaId: string, periodo: Periodo, statusIn?: string[]): Promise<OrcamentoBase[]> {
  const linhas = await prisma.orcamentoGrafico.findMany({
    where: {
      empresaId,
      tipo: { not: 'PRODUCAO' },
      criadoEm: { gte: periodo.inicio, lte: periodo.fim },
      ...(statusIn ? { status: { in: statusIn } } : {}),
    },
    select: {
      id: true, numero: true, status: true, clienteId: true, clienteNome: true, vendedorId: true,
      linhaProdutoId: true, tipoEmbalagemId: true, quantidade: true, precoVenda: true,
      valorTotalConsolidado: true, custoTotal: true, custoProducaoConsolidado: true, margemReal: true,
      motivoRecusa: true, tipo: true, pedidoVendaId: true, pedidoPropostaId: true,
      criadoEm: true, atualizadoEm: true, aprovadoEm: true,
    },
    orderBy: { criadoEm: 'desc' },
  })
  return enriquecer(empresaId, linhas)
}

type LinhaBruta = Awaited<ReturnType<typeof buscarBruto>>[number]
async function buscarBruto(empresaId: string, ids: string[]) {
  return prisma.orcamentoGrafico.findMany({
    where: { empresaId, id: { in: ids } },
    select: {
      id: true, numero: true, status: true, clienteId: true, clienteNome: true, vendedorId: true,
      linhaProdutoId: true, tipoEmbalagemId: true, quantidade: true, precoVenda: true,
      valorTotalConsolidado: true, custoTotal: true, custoProducaoConsolidado: true, margemReal: true,
      motivoRecusa: true, tipo: true, pedidoVendaId: true, pedidoPropostaId: true,
      criadoEm: true, atualizadoEm: true, aprovadoEm: true,
    },
  })
}

/** Carrega orcamentos por pedidoVendaId (usado por Producao x Orcado). */
export async function carregarOrcamentosPorPedidos(empresaId: string, pedidoVendaIds: string[]): Promise<OrcamentoBase[]> {
  if (pedidoVendaIds.length === 0) return []
  const linhas = await prisma.orcamentoGrafico.findMany({
    where: { empresaId, pedidoVendaId: { in: pedidoVendaIds } },
    select: {
      id: true, numero: true, status: true, clienteId: true, clienteNome: true, vendedorId: true,
      linhaProdutoId: true, tipoEmbalagemId: true, quantidade: true, precoVenda: true,
      valorTotalConsolidado: true, custoTotal: true, custoProducaoConsolidado: true, margemReal: true,
      motivoRecusa: true, tipo: true, pedidoVendaId: true, pedidoPropostaId: true,
      criadoEm: true, atualizadoEm: true, aprovadoEm: true,
    },
  })
  return enriquecer(empresaId, linhas)
}

/** Carrega orcamentos por id (Producao x Orcado: OPs ligadas pelo item do orcamento). */
export async function carregarOrcamentosPorIds(empresaId: string, ids: string[]): Promise<OrcamentoBase[]> {
  if (ids.length === 0) return []
  return enriquecer(empresaId, await buscarBruto(empresaId, [...new Set(ids)]))
}

async function enriquecer(empresaId: string, linhas: LinhaBruta[]): Promise<OrcamentoBase[]> {
  const [clientes, vendedores, linhasProduto, tipos] = await Promise.all([
    mapaNomes(
      linhas.filter((l) => !l.clienteNome && l.clienteId).map((l) => l.clienteId as string),
      (ids) => prisma.cliente.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, razaoSocial: true } }),
      (c) => c.razaoSocial,
    ),
    mapaNomes(
      linhas.filter((l) => l.vendedorId).map((l) => l.vendedorId as string),
      (ids) => prisma.vendedor.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true } }),
      (v) => v.nome,
    ),
    mapaNomes(
      linhas.filter((l) => l.linhaProdutoId).map((l) => l.linhaProdutoId as string),
      (ids) => prisma.linhaProduto.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true } }),
      (x) => x.nome,
    ),
    mapaNomes(
      linhas.map((l) => l.tipoEmbalagemId),
      (ids) => prisma.tipoEmbalagem.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, descricao: true } }),
      (t) => t.descricao,
    ),
  ])

  return linhas.map((l) => ({
    id: l.id,
    numero: l.numero,
    status: l.status,
    clienteId: l.clienteId,
    cliente: l.clienteNome || (l.clienteId ? clientes.get(l.clienteId) : undefined) || 'Cliente não informado',
    vendedorId: l.vendedorId,
    vendedor: (l.vendedorId ? vendedores.get(l.vendedorId) : undefined) || 'Sem vendedor',
    linhaProdutoId: l.linhaProdutoId,
    linha: (l.linhaProdutoId ? linhasProduto.get(l.linhaProdutoId) : undefined) || 'Sem linha',
    tipoEmbalagemId: l.tipoEmbalagemId,
    produto: tipos.get(l.tipoEmbalagemId) || 'Sem produto',
    quantidade: l.quantidade,
    valor: n(l.valorTotalConsolidado ?? l.precoVenda),
    custo: n(l.custoProducaoConsolidado ?? l.custoTotal),
    margemReal: l.margemReal == null ? null : n(l.margemReal),
    motivoRecusa: l.motivoRecusa,
    tipo: l.tipo,
    pedidoVendaId: l.pedidoVendaId,
    pedidoPropostaId: l.pedidoPropostaId,
    criadoEm: l.criadoEm,
    atualizadoEm: l.atualizadoEm,
    aprovadoEm: l.aprovadoEm,
  }))
}

/** Extrai a CM % de um resultadoCalculo (JSON do motor). */
export function extrairCmPerc(resultado: unknown): number | null {
  if (!resultado || typeof resultado !== 'object') return null
  const v = (resultado as Record<string, unknown>).contribuicaoMarginalPerc
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function extrairNumero(resultado: unknown, campo: string): number | null {
  if (!resultado || typeof resultado !== 'object') return null
  const v = (resultado as Record<string, unknown>)[campo]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * CM % por orcamento: usa o resultado do cabecalho; se ausente (multi-item), faz a media
 * ponderada pelo valor dos itens. Limita a `max` ids para nao carregar JSON demais.
 */
export async function cmPorOrcamento(empresaId: string, ids: string[], max = 400): Promise<Map<string, number>> {
  const alvo = ids.slice(0, max)
  const out = new Map<string, number>()
  if (alvo.length === 0) return out

  const cab = await prisma.orcamentoGrafico.findMany({
    where: { empresaId, id: { in: alvo } },
    select: { id: true, resultadoCalculo: true },
  })
  const faltando: string[] = []
  for (const c of cab) {
    const cm = extrairCmPerc(c.resultadoCalculo)
    if (cm == null) faltando.push(c.id)
    else out.set(c.id, cm)
  }
  if (faltando.length > 0) {
    const itens = await prisma.itemOrcamentoGrafico.findMany({
      where: { orcamentoId: { in: faltando }, orcamento: { empresaId } },
      select: { orcamentoId: true, valorTotal: true, resultadoCalculo: true },
    })
    const acc = new Map<string, { soma: number; peso: number }>()
    for (const it of itens) {
      const cm = extrairCmPerc(it.resultadoCalculo)
      const peso = n(it.valorTotal)
      if (cm == null || peso <= 0) continue
      const a = acc.get(it.orcamentoId) ?? { soma: 0, peso: 0 }
      a.soma += cm * peso
      a.peso += peso
      acc.set(it.orcamentoId, a)
    }
    for (const [id, a] of acc) if (a.peso > 0) out.set(id, Math.round((a.soma / a.peso) * 100) / 100)
  }
  return out
}
