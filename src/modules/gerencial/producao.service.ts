import { prisma } from '../../lib/prisma'
import {
  paretoParadas, resumoPorProcesso, serieDiariaConsolidada,
  type DiariaConsolidadaDTO, type ParetoItemDTO, type ResumoProcessoDTO,
} from '../pcp/gerencial/relatorio-producao.service'
import type { Periodo } from './gerencial-periodo'

const DIA_MS = 86_400_000
const STATUS_ABERTAS = ['PLANEJADA', 'PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO']

export interface EntregaNoPrazo {
  concluidas: number
  noPrazo: number
  percentual: number | null
}

export interface OpAtrasada {
  id: string
  numero: number
  referencia: string | null
  cliente: string | null
  status: string
  entregaPrevista: string
  diasAtraso: number
}

export interface CargaMaquina {
  centroId: string
  codigo: string
  descricao: string
  etapasAbertas: number
  horasPlanejadas: number
}

export interface ProducaoDTO {
  ano: number
  mes: number
  resumoPorProcesso: ResumoProcessoDTO[]
  serieDiaria: DiariaConsolidadaDTO
  paretoParadas: ParetoItemDTO[]
  entrega: EntregaNoPrazo
  opsAtrasadas: OpAtrasada[]
  totalAtrasadas: number
  cargaPorMaquina: CargaMaquina[]
  perdas: { produzida: number; rejeitada: number; perdaPerc: number | null }
}

function clienteDaObs(obs: string | null): string | null {
  if (!obs) return null
  const m = obs.match(/\[Cliente\]\s*(.+?)(?:\n|$)/)
  return m ? m[1].trim() : null
}

function arred2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

/** Entrega no prazo: OPs concluidas no periodo com previsao. No prazo = concluida ate o fim do dia previsto. */
export async function calcularEntregaNoPrazo(empresaId: string, periodo: Periodo): Promise<EntregaNoPrazo> {
  const ops = await prisma.ordemProducao.findMany({
    where: {
      empresaId,
      status: 'CONCLUIDA',
      dataEntregaPrevista: { not: null },
      dataFimReal: { gte: periodo.inicio, lte: periodo.fim },
    },
    select: { dataEntregaPrevista: true, dataFimReal: true },
  })
  let noPrazo = 0
  for (const o of ops) {
    if (!o.dataEntregaPrevista || !o.dataFimReal) continue
    if (o.dataFimReal.getTime() <= o.dataEntregaPrevista.getTime() + DIA_MS - 1) noPrazo++
  }
  return {
    concluidas: ops.length,
    noPrazo,
    percentual: ops.length > 0 ? arred2((noPrazo / ops.length) * 100) : null,
  }
}

export async function listarOpsAtrasadas(empresaId: string, agora: Date = new Date(), limite = 50): Promise<{ lista: OpAtrasada[]; total: number }> {
  const hoje = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate()))
  const where = { empresaId, status: { in: STATUS_ABERTAS }, dataEntregaPrevista: { lt: hoje } }
  const [total, ops] = await Promise.all([
    prisma.ordemProducao.count({ where }),
    prisma.ordemProducao.findMany({
      where,
      orderBy: { dataEntregaPrevista: 'asc' },
      take: limite,
      select: { id: true, numero: true, referenciaExterna: true, status: true, observacoes: true, dataEntregaPrevista: true },
    }),
  ])
  return {
    total,
    lista: ops.map((o) => ({
      id: o.id,
      numero: o.numero,
      referencia: o.referenciaExterna,
      cliente: clienteDaObs(o.observacoes),
      status: o.status,
      entregaPrevista: (o.dataEntregaPrevista as Date).toISOString().slice(0, 10),
      diasAtraso: Math.max(1, Math.floor((hoje.getTime() - (o.dataEntregaPrevista as Date).getTime()) / DIA_MS)),
    })),
  }
}

export async function cargaPorMaquina(empresaId: string): Promise<CargaMaquina[]> {
  const etapas = await prisma.etapaOrdemProducao.findMany({
    where: {
      status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] },
      ordemProducao: { empresaId, status: { in: ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO'] } },
      centroProducao: { empresaId, status: true, disponivelProgramacao: true },
    },
    select: {
      tempoOperacaoCalculado: true, tempoSetupMinutos: true,
      centroProducao: { select: { id: true, codigo: true, descricao: true } },
    },
  })
  const mapa = new Map<string, CargaMaquina>()
  for (const e of etapas) {
    const c = e.centroProducao
    if (!c) continue
    const a = mapa.get(c.id) ?? { centroId: c.id, codigo: c.codigo, descricao: c.descricao, etapasAbertas: 0, horasPlanejadas: 0 }
    a.etapasAbertas++
    a.horasPlanejadas += (Number(e.tempoOperacaoCalculado ?? 0) + Number(e.tempoSetupMinutos ?? 0)) / 60
    mapa.set(c.id, a)
  }
  return [...mapa.values()]
    .map((c) => ({ ...c, horasPlanejadas: arred2(c.horasPlanejadas) }))
    .sort((a, b) => b.horasPlanejadas - a.horasPlanejadas)
}

export async function obterProducao(empresaId: string, periodo: Periodo): Promise<ProducaoDTO> {
  const ano = periodo.fim.getUTCFullYear()
  const mes = periodo.fim.getUTCMonth() + 1
  const [resumo, serie, pareto, entrega, atrasadas, carga, perdas] = await Promise.all([
    resumoPorProcesso(empresaId, ano, mes),
    serieDiariaConsolidada(empresaId, ano, mes),
    paretoParadas(empresaId, ano, mes),
    calcularEntregaNoPrazo(empresaId, periodo),
    listarOpsAtrasadas(empresaId),
    cargaPorMaquina(empresaId),
    prisma.ordemProducao.aggregate({
      where: { empresaId, dataFimReal: { gte: periodo.inicio, lte: periodo.fim } },
      _sum: { quantidadeProduzida: true, quantidadeRejeitada: true },
    }),
  ])
  const produzida = Number(perdas._sum.quantidadeProduzida ?? 0)
  const rejeitada = Number(perdas._sum.quantidadeRejeitada ?? 0)
  return {
    ano,
    mes,
    resumoPorProcesso: resumo,
    serieDiaria: serie,
    paretoParadas: pareto,
    entrega,
    opsAtrasadas: atrasadas.lista,
    totalAtrasadas: atrasadas.total,
    cargaPorMaquina: carga,
    perdas: {
      produzida: arred2(produzida),
      rejeitada: arred2(rejeitada),
      perdaPerc: produzida + rejeitada > 0 ? arred2((rejeitada / (produzida + rejeitada)) * 100) : null,
    },
  }
}
