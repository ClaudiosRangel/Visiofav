import { carregarOrcamentos, cmPorOrcamento, type OrcamentoBase } from './orcamentos-base'
import { ehGanho, margemBrutaPerc, mediaPonderada } from './gerencial-calculo'
import type { Periodo } from './gerencial-periodo'

const STATUS_DECIDIDOS = ['APROVADO', 'CONVERTIDO', 'RECUSADO', 'VENCIDO']
const LIMITE_LISTA = 300

export type SituacaoCalculo = 'APROVADO' | 'RECUSADO' | 'VENCIDO'

export interface LinhaCalculo {
  id: string
  numero: number
  data: string
  cliente: string
  produto: string
  linha: string
  vendedor: string
  situacao: SituacaoCalculo
  valor: number
  custo: number
  lucroBruto: number
  margemBrutaPerc: number | null
  margemRealPerc: number | null
  cmPerc: number | null
  abaixoDaMargemMinima: boolean
  motivoRecusa: string | null
}

export interface GrupoRentabilidade {
  chave: string
  rotulo: string
  quantidade: number
  valor: number
  custo: number
  lucroBruto: number
  margemBrutaPerc: number | null
}

export interface RentabilidadeDTO {
  resumo: {
    valorAprovado: number
    custoAprovado: number
    lucroBrutoAprovado: number
    margemBrutaAprovadaPerc: number | null
    margemRealMediaPerc: number | null
    cmMediaPerc: number | null
    lucroPotencialPerdido: number
    valorRecusado: number
    abaixoDaMargemMinima: number
    margemMinimaPerc: number | null
  }
  calculos: LinhaCalculo[]
  totalCalculos: number
  porProduto: GrupoRentabilidade[]
  porCliente: GrupoRentabilidade[]
  porLinha: GrupoRentabilidade[]
}

function arred2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

/** Margem usada para comparar com a minima: margem real do motor quando existe, senao a bruta. */
export function margemParaMinimo(o: Pick<OrcamentoBase, 'margemReal' | 'valor' | 'custo'>): number | null {
  if (o.margemReal != null) return o.margemReal
  return margemBrutaPerc(o.valor, o.custo)
}

function agrupar(itens: OrcamentoBase[], chaveDe: (o: OrcamentoBase) => string, rotuloDe: (o: OrcamentoBase) => string, limite = 15): GrupoRentabilidade[] {
  const mapa = new Map<string, GrupoRentabilidade>()
  for (const o of itens) {
    const chave = chaveDe(o)
    const g = mapa.get(chave) ?? { chave, rotulo: rotuloDe(o), quantidade: 0, valor: 0, custo: 0, lucroBruto: 0, margemBrutaPerc: null }
    g.quantidade++
    g.valor += o.valor
    g.custo += o.custo
    mapa.set(chave, g)
  }
  return [...mapa.values()]
    .map((g) => ({
      ...g,
      valor: arred2(g.valor),
      custo: arred2(g.custo),
      lucroBruto: arred2(g.valor - g.custo),
      margemBrutaPerc: margemBrutaPerc(g.valor, g.custo),
    }))
    .sort((a, b) => b.lucroBruto - a.lucroBruto)
    .slice(0, limite)
}

export async function obterRentabilidade(empresaId: string, periodo: Periodo, margemMinimaPerc: number | null): Promise<RentabilidadeDTO> {
  const todos = await carregarOrcamentos(empresaId, periodo, STATUS_DECIDIDOS)
  const aprovados = todos.filter((o) => ehGanho(o.status))
  const perdidos = todos.filter((o) => !ehGanho(o.status))

  const valorAprovado = aprovados.reduce((s, o) => s + o.valor, 0)
  const custoAprovado = aprovados.reduce((s, o) => s + o.custo, 0)
  const lucroPerdido = perdidos.reduce((s, o) => s + Math.max(0, o.valor - o.custo), 0)

  // Lista (mais recentes primeiro, limitada) com CM.
  const lista = todos.slice(0, LIMITE_LISTA)
  const cms = await cmPorOrcamento(empresaId, lista.map((o) => o.id), LIMITE_LISTA)

  const calculos: LinhaCalculo[] = lista.map((o) => {
    const margemMin = margemParaMinimo(o)
    const ganho = ehGanho(o.status)
    return {
      id: o.id,
      numero: o.numero,
      data: o.criadoEm.toISOString().slice(0, 10),
      cliente: o.cliente,
      produto: o.produto,
      linha: o.linha,
      vendedor: o.vendedor,
      situacao: ganho ? 'APROVADO' : (o.status as SituacaoCalculo),
      valor: arred2(o.valor),
      custo: arred2(o.custo),
      lucroBruto: arred2(o.valor - o.custo),
      margemBrutaPerc: margemBrutaPerc(o.valor, o.custo),
      margemRealPerc: o.margemReal,
      cmPerc: cms.get(o.id) ?? null,
      abaixoDaMargemMinima: ganho && margemMinimaPerc != null && margemMin != null && margemMin < margemMinimaPerc,
      motivoRecusa: o.motivoRecusa,
    }
  })

  const abaixoMin = margemMinimaPerc == null
    ? 0
    : aprovados.filter((o) => {
        const m = margemParaMinimo(o)
        return m != null && m < margemMinimaPerc
      }).length

  const cmAprovados = aprovados.slice(0, LIMITE_LISTA)
  const cmMapa = await cmPorOrcamento(empresaId, cmAprovados.map((o) => o.id), LIMITE_LISTA)

  return {
    resumo: {
      valorAprovado: arred2(valorAprovado),
      custoAprovado: arred2(custoAprovado),
      lucroBrutoAprovado: arred2(valorAprovado - custoAprovado),
      margemBrutaAprovadaPerc: margemBrutaPerc(valorAprovado, custoAprovado),
      margemRealMediaPerc: mediaPonderada(aprovados.map((o) => ({ valor: o.margemReal, peso: o.valor }))),
      cmMediaPerc: mediaPonderada(cmAprovados.map((o) => ({ valor: cmMapa.get(o.id) ?? null, peso: o.valor }))),
      lucroPotencialPerdido: arred2(lucroPerdido),
      valorRecusado: arred2(perdidos.reduce((s, o) => s + o.valor, 0)),
      abaixoDaMargemMinima: abaixoMin,
      margemMinimaPerc,
    },
    calculos,
    totalCalculos: todos.length,
    porProduto: agrupar(aprovados, (o) => o.tipoEmbalagemId, (o) => o.produto),
    porCliente: agrupar(aprovados, (o) => o.clienteId ?? o.cliente, (o) => o.cliente),
    porLinha: agrupar(aprovados, (o) => o.linhaProdutoId ?? '__sem__', (o) => o.linha),
  }
}
