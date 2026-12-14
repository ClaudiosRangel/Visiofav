import { prisma } from '../../lib/prisma'
import { carregarOrcamentosPorPedidos, extrairNumero } from './orcamentos-base'
import { desvioPerc, margemBrutaPerc } from './gerencial-calculo'
import { semaforo, type Semaforo } from './gerencial-semaforo'
import { horasPorVelocidade } from '../pcp/apontamentos-bi/apontamentos-valorizacao.service'
import type { Periodo } from './gerencial-periodo'

/**
 * Producao x Orcado (spec gerencial-executivo, R6).
 * Base: OPs CONCLUIDAS no periodo (dataFimReal) ligadas a um orcamento pelo pedidoVendaId.
 * Custo REAL de transformacao e ESTIMADO: (horas por velocidade do centro + setup) x custo-hora.
 * O material nao e reapurado: a margem realizada mantem o material orcado.
 */
export interface LinhaProducaoOrcado {
  orcamentoId: string
  orcamentoNumero: number
  cliente: string
  produto: string
  ops: number[]
  quantidadeOrcada: number
  quantidadeProduzida: number
  quantidadeRejeitada: number
  perdaPerc: number | null
  valorVenda: number
  custoProducaoOrcado: number
  transformacaoOrcada: number | null
  transformacaoRealEstimada: number
  horasReaisEstimadas: number
  desvioTransformacaoPerc: number | null
  margemOrcadaPerc: number | null
  margemRealizadaEstimadaPerc: number | null
  semaforo: Semaforo
  avisos: string[]
}

export interface ProducaoOrcadoDTO {
  linhas: LinhaProducaoOrcado[]
  resumo: {
    ops: number
    opsSemOrcamento: number
    transformacaoOrcada: number
    transformacaoRealEstimada: number
    desvioMedioPerc: number | null
    foraDoLimite: number
    limiteDesvioPerc: number | null
  }
  aviso: string
}

const AVISO_ESTIMATIVA =
  'Custo real estimado: horas (produção ÷ velocidade do centro + setup) × custo-hora. O material permanece o orçado. Centros sem custo-hora ou velocidade ficam sem estimativa.'

function arred2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

export async function obterProducaoOrcado(empresaId: string, periodo: Periodo, limiteDesvioPerc: number | null): Promise<ProducaoOrcadoDTO> {
  const ops = await prisma.ordemProducao.findMany({
    where: {
      empresaId,
      status: 'CONCLUIDA',
      pedidoVendaId: { not: null },
      dataFimReal: { gte: periodo.inicio, lte: periodo.fim },
    },
    select: {
      id: true, numero: true, pedidoVendaId: true, quantidadeProduzida: true, quantidadeRejeitada: true,
      etapas: {
        select: {
          quantidadeProduzida: true, tempoOperacaoCalculado: true, tempoSetupMinutos: true,
          centroProducao: { select: { custoHora: true, velocidade: true } },
        },
      },
    },
  })

  const pedidoIds = [...new Set(ops.map((o) => o.pedidoVendaId).filter((x): x is string => !!x))]
  const orcs = await carregarOrcamentosPorPedidos(empresaId, pedidoIds)
  const orcPorPedido = new Map(orcs.map((o) => [o.pedidoVendaId as string, o]))

  // Transformacao orcada: soma dos itens (resultadoCalculo.custoTransformacao); fallback no cabecalho.
  const itens = orcs.length
    ? await prisma.itemOrcamentoGrafico.findMany({
        where: { orcamentoId: { in: orcs.map((o) => o.id) }, orcamento: { empresaId } },
        select: { orcamentoId: true, resultadoCalculo: true },
      })
    : []
  const transfOrcPorOrc = new Map<string, number>()
  for (const it of itens) {
    const v = extrairNumero(it.resultadoCalculo, 'custoTransformacao')
    if (v != null) transfOrcPorOrc.set(it.orcamentoId, (transfOrcPorOrc.get(it.orcamentoId) ?? 0) + v)
  }
  const faltandoCab = orcs.filter((o) => !transfOrcPorOrc.has(o.id)).map((o) => o.id)
  if (faltandoCab.length > 0) {
    const cabs = await prisma.orcamentoGrafico.findMany({
      where: { empresaId, id: { in: faltandoCab } },
      select: { id: true, resultadoCalculo: true },
    })
    for (const c of cabs) {
      const v = extrairNumero(c.resultadoCalculo, 'custoTransformacao')
      if (v != null) transfOrcPorOrc.set(c.id, v)
    }
  }

  const grupos = new Map<string, LinhaProducaoOrcado>()
  let opsSemOrcamento = 0
  for (const op of ops) {
    const orc = op.pedidoVendaId ? orcPorPedido.get(op.pedidoVendaId) : undefined
    if (!orc) {
      opsSemOrcamento++
      continue
    }
    const g = grupos.get(orc.id) ?? {
      orcamentoId: orc.id,
      orcamentoNumero: orc.numero,
      cliente: orc.cliente,
      produto: orc.produto,
      ops: [],
      quantidadeOrcada: orc.quantidade,
      quantidadeProduzida: 0,
      quantidadeRejeitada: 0,
      perdaPerc: null,
      valorVenda: orc.valor,
      custoProducaoOrcado: orc.custo,
      transformacaoOrcada: transfOrcPorOrc.get(orc.id) ?? null,
      transformacaoRealEstimada: 0,
      horasReaisEstimadas: 0,
      desvioTransformacaoPerc: null,
      margemOrcadaPerc: margemBrutaPerc(orc.valor, orc.custo),
      margemRealizadaEstimadaPerc: null,
      semaforo: 'neutro' as Semaforo,
      avisos: [] as string[],
    }
    g.ops.push(op.numero)
    g.quantidadeProduzida += Number(op.quantidadeProduzida ?? 0)
    g.quantidadeRejeitada += Number(op.quantidadeRejeitada ?? 0)
    for (const e of op.etapas) {
      const custoHora = e.centroProducao?.custoHora == null ? null : Number(e.centroProducao.custoHora)
      const velocidade = e.centroProducao?.velocidade == null ? null : Number(e.centroProducao.velocidade)
      const setupH = Number(e.tempoSetupMinutos ?? 0) / 60
      const porVelocidade = horasPorVelocidade(Number(e.quantidadeProduzida ?? 0), velocidade)
      const horas = (porVelocidade ?? Number(e.tempoOperacaoCalculado ?? 0) / 60) + setupH
      if (custoHora == null || custoHora <= 0) {
        if (horas > 0 && !g.avisos.includes('Há etapas em centro sem custo-hora cadastrado.')) g.avisos.push('Há etapas em centro sem custo-hora cadastrado.')
        continue
      }
      g.horasReaisEstimadas += horas
      g.transformacaoRealEstimada += horas * custoHora
    }
    grupos.set(orc.id, g)
  }

  const linhas = [...grupos.values()].map((g) => {
    const totalPecas = g.quantidadeProduzida + g.quantidadeRejeitada
    const transfOrc = g.transformacaoOrcada
    const desvio = transfOrc != null && g.transformacaoRealEstimada > 0 ? desvioPerc(transfOrc, g.transformacaoRealEstimada) : null
    let margemReal: number | null = null
    if (transfOrc != null && g.transformacaoRealEstimada > 0) {
      const custoReal = g.custoProducaoOrcado - transfOrc + g.transformacaoRealEstimada
      margemReal = margemBrutaPerc(g.valorVenda, custoReal)
    } else if (transfOrc == null) {
      g.avisos.push('Orçamento sem custo de transformação detalhado.')
    }
    if (g.transformacaoRealEstimada <= 0) g.avisos.push('Sem custo real estimado (custo-hora ou apontamento ausente).')
    return {
      ...g,
      ops: [...new Set(g.ops)].sort((a, b) => a - b),
      quantidadeProduzida: arred2(g.quantidadeProduzida),
      quantidadeRejeitada: arred2(g.quantidadeRejeitada),
      perdaPerc: totalPecas > 0 ? arred2((g.quantidadeRejeitada / totalPecas) * 100) : null,
      valorVenda: arred2(g.valorVenda),
      custoProducaoOrcado: arred2(g.custoProducaoOrcado),
      transformacaoOrcada: transfOrc == null ? null : arred2(transfOrc),
      transformacaoRealEstimada: arred2(g.transformacaoRealEstimada),
      horasReaisEstimadas: arred2(g.horasReaisEstimadas),
      desvioTransformacaoPerc: desvio,
      margemRealizadaEstimadaPerc: margemReal,
      semaforo: semaforo(desvio == null ? null : Math.max(desvio, 0), limiteDesvioPerc, 'menor'),
    }
  })
  linhas.sort((a, b) => (b.desvioTransformacaoPerc ?? -Infinity) - (a.desvioTransformacaoPerc ?? -Infinity))

  const comDesvio = linhas.filter((l) => l.desvioTransformacaoPerc != null)
  const somaOrc = comDesvio.reduce((s, l) => s + (l.transformacaoOrcada ?? 0), 0)
  const somaReal = comDesvio.reduce((s, l) => s + l.transformacaoRealEstimada, 0)

  return {
    linhas,
    resumo: {
      ops: ops.length,
      opsSemOrcamento,
      transformacaoOrcada: arred2(somaOrc),
      transformacaoRealEstimada: arred2(somaReal),
      desvioMedioPerc: desvioPerc(somaOrc, somaReal),
      foraDoLimite: limiteDesvioPerc == null ? 0 : comDesvio.filter((l) => (l.desvioTransformacaoPerc ?? 0) > limiteDesvioPerc).length,
      limiteDesvioPerc,
    },
    aviso: AVISO_ESTIMATIVA,
  }
}
