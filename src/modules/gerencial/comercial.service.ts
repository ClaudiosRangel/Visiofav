import { prisma } from '../../lib/prisma'
import { carregarOrcamentos } from './orcamentos-base'
import {
  agruparMotivos, calcularFunil, diasEntre, ehGanho, rankingPor,
  type FunilOrcamentos, type LinhaRanking, type MotivoAgrupado,
} from './gerencial-calculo'
import type { Periodo } from './gerencial-periodo'

const STATUS_ENVIADOS = ['ENVIADO', 'APROVADO', 'CONVERTIDO', 'RECUSADO', 'VENCIDO']

export interface ConversaoPorChave {
  chave: string
  rotulo: string
  enviados: number
  aprovados: number
  conversaoPerc: number
  valorAprovado: number
}

export interface ComercialDTO {
  funil: FunilOrcamentos
  motivosRecusa: MotivoAgrupado[]
  motivosPropostasPerdidas: MotivoAgrupado[]
  rankings: {
    vendedor: ConversaoPorChave[]
    cliente: LinhaRanking[]
    linha: LinhaRanking[]
    produto: LinhaRanking[]
  }
  tempoMedioDecisaoDias: number | null
  porMes: Array<{ mes: string; criados: number; aprovados: number; valorAprovado: number }>
  propostas: { total: number; aceitas: number; perdidas: number; canceladas: number }
}

function mesDe(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export async function obterComercial(empresaId: string, periodo: Periodo): Promise<ComercialDTO> {
  const orcs = await carregarOrcamentos(empresaId, periodo)
  const funil = calcularFunil(orcs.map((o) => ({ status: o.status, valor: o.valor })))

  const recusados = orcs.filter((o) => o.status === 'RECUSADO')
  const ganhos = orcs.filter((o) => ehGanho(o.status))
  const enviados = orcs.filter((o) => STATUS_ENVIADOS.includes(o.status))

  // Vendedor: conversao propria (enviados x aprovados).
  const grupos = new Map<string, ConversaoPorChave>()
  for (const o of enviados) {
    const chave = o.vendedorId ?? '__sem__'
    const g = grupos.get(chave) ?? { chave, rotulo: o.vendedor, enviados: 0, aprovados: 0, conversaoPerc: 0, valorAprovado: 0 }
    g.enviados++
    if (ehGanho(o.status)) {
      g.aprovados++
      g.valorAprovado += o.valor
    }
    grupos.set(chave, g)
  }
  const vendedor = [...grupos.values()]
    .map((g) => ({
      ...g,
      conversaoPerc: g.enviados > 0 ? Math.round((g.aprovados / g.enviados) * 10_000) / 100 : 0,
      valorAprovado: Math.round(g.valorAprovado * 100) / 100,
    }))
    .sort((a, b) => b.valorAprovado - a.valorAprovado)
    .slice(0, 15)

  const cliente = rankingPor(ganhos, (o) => o.clienteId ?? o.cliente, (c) => ganhos.find((o) => (o.clienteId ?? o.cliente) === c)?.cliente ?? c, (o) => o.valor)
  const linha = rankingPor(ganhos, (o) => o.linhaProdutoId, (c) => ganhos.find((o) => o.linhaProdutoId === c)?.linha ?? c, (o) => o.valor)
  const produto = rankingPor(ganhos, (o) => o.tipoEmbalagemId, (c) => ganhos.find((o) => o.tipoEmbalagemId === c)?.produto ?? c, (o) => o.valor)

  // Tempo medio de decisao: criacao -> aprovacao (ganhos) ou ultima atualizacao (recusados).
  const tempos: number[] = []
  for (const o of ganhos) tempos.push(diasEntre(o.criadoEm, o.aprovadoEm ?? o.atualizadoEm))
  for (const o of recusados) tempos.push(diasEntre(o.criadoEm, o.atualizadoEm))
  const tempoMedioDecisaoDias = tempos.length > 0 ? Math.round((tempos.reduce((s, t) => s + t, 0) / tempos.length) * 10) / 10 : null

  const meses = new Map<string, { mes: string; criados: number; aprovados: number; valorAprovado: number }>()
  for (const o of orcs) {
    const m = mesDe(o.criadoEm)
    const a = meses.get(m) ?? { mes: m, criados: 0, aprovados: 0, valorAprovado: 0 }
    a.criados++
    if (ehGanho(o.status)) {
      a.aprovados++
      a.valorAprovado += o.valor
    }
    meses.set(m, a)
  }
  const porMes = [...meses.values()]
    .map((m) => ({ ...m, valorAprovado: Math.round(m.valorAprovado * 100) / 100 }))
    .sort((a, b) => a.mes.localeCompare(b.mes))

  // Propostas (RFQ) do periodo: estados terminais e motivos de perda.
  const propostas = await prisma.pedidoProposta.findMany({
    where: { empresaId, criadoEm: { gte: periodo.inicio, lte: periodo.fim } },
    select: { estado: true, motivo: true },
  })
  const perdidas = propostas.filter((p) => p.estado === 'PERDIDO')

  return {
    funil,
    motivosRecusa: agruparMotivos(recusados.map((o) => ({ motivo: o.motivoRecusa, valor: o.valor }))),
    motivosPropostasPerdidas: agruparMotivos(perdidas.map((p) => ({ motivo: p.motivo }))),
    rankings: { vendedor, cliente, linha, produto },
    tempoMedioDecisaoDias,
    porMes,
    propostas: {
      total: propostas.length,
      aceitas: propostas.filter((p) => p.estado === 'ACEITO').length,
      perdidas: perdidas.length,
      canceladas: propostas.filter((p) => p.estado === 'CANCELADO').length,
    },
  }
}
