/**
 * Resumo de produção da OP (aba "Produção" na tela da OP): por onde passou, como foi
 * concluída e uma avaliação geral — tempo real x previsto, perdas, paradas e ocorrências.
 *
 * Função PURA: recebe os dados já carregados (isolados por empresa na rota) e monta o
 * resultado. Sem Prisma, para ser testada.
 */

export interface EtapaResumoEntrada {
  id: string
  sequencia: number
  descricao: string
  status: string
  centro: string | null
  tempoSetupMinutos: number
  tempoOperacaoMinutos: number
  dataInicioReal: Date | null
  dataFimReal: Date | null
  quantidadeProduzida: number
  quantidadePerda: number
}

export interface ApontamentoResumoEntrada {
  etapaId: string
  tipo: string
  dataHora: Date
  quantidadeProduzida: number
  quantidadePerda: number
  motivoPerda: string | null
  motivoParada: string | null
  tempoParadaMinutos: number | null
  operador: string | null
  cancelado: boolean
}

export interface LogResumoEntrada {
  criadoEm: Date
  observacao: string | null
  usuario: string | null
  statusNovo: string
}

export interface OpResumoEntrada {
  status: string
  quantidade: number
  dataEntregaPrevista: Date | null
  dataEntregaOriginal: Date | null
  dataInicioReal: Date | null
  dataFimReal: Date | null
  vezesPostergada: number
}

/** Tolerância para considerar a etapa "no tempo": até 10% acima do previsto. */
export const TOLERANCIA_TEMPO = 0.1

export type AvaliacaoTempo = 'NO_TEMPO' | 'ACIMA' | 'ABAIXO' | 'SEM_DADOS'

export interface EtapaResumo {
  id: string
  sequencia: number
  descricao: string
  centro: string | null
  status: string
  inicio: string | null
  fim: string | null
  previstoMinutos: number
  realMinutos: number | null
  paradoMinutos: number
  desvioPercent: number | null
  avaliacaoTempo: AvaliacaoTempo
  produzido: number
  perda: number
  aproveitamentoPercent: number | null
  paradas: number
  motivosParada: Array<{ motivo: string; vezes: number; minutos: number }>
  motivosPerda: Array<{ motivo: string; quantidade: number }>
  operadores: string[]
  concluidaPor: string | null
}

export interface ResumoProducao {
  op: {
    status: string
    quantidadePlanejada: number
    inicio: string | null
    fim: string | null
    duracaoMinutos: number | null
    entregaPrevista: string | null
    entregaOriginal: string | null
    vezesPostergada: number
    concluidaNoPrazo: boolean | null
  }
  totais: {
    etapas: number
    etapasConcluidas: number
    previstoMinutos: number
    realMinutos: number
    paradoMinutos: number
    desvioPercent: number | null
    avaliacaoTempo: AvaliacaoTempo
    produzidoUltimaEtapa: number
    perda: number
    aproveitamentoPercent: number | null
    paradas: number
    etapasAcimaDoTempo: number
  }
  ocorrencias: Array<{ data: string; tipo: string; descricao: string; usuario: string | null }>
  etapas: EtapaResumo[]
}

const minutosEntre = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60000))
const pct = (v: number) => Math.round(v * 1000) / 10

export function avaliarTempo(previsto: number, real: number | null): { desvio: number | null; avaliacao: AvaliacaoTempo } {
  if (real == null || previsto <= 0) return { desvio: null, avaliacao: 'SEM_DADOS' }
  const desvio = (real - previsto) / previsto
  if (desvio > TOLERANCIA_TEMPO) return { desvio: pct(desvio), avaliacao: 'ACIMA' }
  if (desvio < -TOLERANCIA_TEMPO) return { desvio: pct(desvio), avaliacao: 'ABAIXO' }
  return { desvio: pct(desvio), avaliacao: 'NO_TEMPO' }
}

export function aproveitamento(produzido: number, perda: number): number | null {
  const total = produzido + perda
  return total > 0 ? pct(produzido / total) : null
}

/** Classifica uma linha do log da OP como ocorrência relevante (ou null se for rotina). */
export function classificarOcorrencia(obs: string | null, statusNovo: string): string | null {
  const t = (obs ?? '').toLowerCase()
  if (statusNovo === 'CANCELADA') return 'Cancelamento'
  if (t.startsWith('etapa retornada')) return 'Etapa retornada'
  if (t.includes('tentativa de concluir recusada')) return 'Conclusão recusada'
  if (t.includes('postergada') || t.includes('data de entrega alterada')) return 'Entrega alterada'
  if (t.includes('aguardando cartão')) return 'Aguardando cartão'
  if (t.includes('reimportada')) return 'Reimportação do PDF'
  if (t.includes('desmembrada')) return 'Desmembramento'
  if (t.includes('transição forçada')) return 'Status forçado'
  if (t.includes('movida para centro')) return 'Troca de máquina'
  return null
}

export function montarResumoProducao(
  op: OpResumoEntrada,
  etapasIn: EtapaResumoEntrada[],
  apontamentosIn: ApontamentoResumoEntrada[],
  logs: LogResumoEntrada[],
  agora: Date,
): ResumoProducao {
  const apontamentos = apontamentosIn.filter((a) => !a.cancelado)
  const etapas = [...etapasIn].sort((a, b) => a.sequencia - b.sequencia)

  const resumoEtapas: EtapaResumo[] = etapas.map((e) => {
    const ap = apontamentos.filter((a) => a.etapaId === e.id)
    const previsto = (Number(e.tempoSetupMinutos) || 0) + (Number(e.tempoOperacaoMinutos) || 0)
    const real = e.dataInicioReal ? minutosEntre(e.dataInicioReal, e.dataFimReal ?? agora) : null
    const paradasAp = ap.filter((a) => a.tipo === 'PARADA')
    // O tempo de parada fica no apontamento de RETOMADA (calculado ao retomar).
    const paradoMinutos = ap.reduce((s, a) => s + (a.tipo === 'RETOMADA' || a.tipo === 'PARADA' ? a.tempoParadaMinutos || 0 : 0), 0)
    // Avaliação de tempo usa o tempo trabalhado (real menos paradas).
    const trabalhado = real == null ? null : Math.max(0, real - paradoMinutos)
    const { desvio, avaliacao } = e.status === 'CONCLUIDA' ? avaliarTempo(previsto, trabalhado) : { desvio: null, avaliacao: 'SEM_DADOS' as AvaliacaoTempo }

    const motivosParadaMap = new Map<string, { vezes: number; minutos: number }>()
    for (const a of paradasAp) {
      const m = a.motivoParada || 'OUTRO'
      const x = motivosParadaMap.get(m) ?? { vezes: 0, minutos: 0 }
      x.vezes++
      motivosParadaMap.set(m, x)
    }
    for (const a of ap.filter((x) => x.tipo === 'RETOMADA' && x.tempoParadaMinutos)) {
      const m = a.motivoParada || 'OUTRO'
      const x = motivosParadaMap.get(m) ?? { vezes: 0, minutos: 0 }
      x.minutos += a.tempoParadaMinutos || 0
      motivosParadaMap.set(m, x)
    }
    const motivosPerdaMap = new Map<string, number>()
    for (const a of ap.filter((x) => x.quantidadePerda > 0)) {
      const m = a.motivoPerda || 'SEM MOTIVO'
      motivosPerdaMap.set(m, (motivosPerdaMap.get(m) ?? 0) + a.quantidadePerda)
    }

    const logConclusao = logs
      .filter((l) => (l.observacao ?? '').startsWith(`Etapa "${e.descricao}"`) && /conclu[ií]da/i.test(l.observacao ?? ''))
      .sort((a, b) => b.criadoEm.getTime() - a.criadoEm.getTime())[0]

    return {
      id: e.id,
      sequencia: e.sequencia,
      descricao: e.descricao,
      centro: e.centro,
      status: e.status,
      inicio: e.dataInicioReal ? e.dataInicioReal.toISOString() : null,
      fim: e.dataFimReal ? e.dataFimReal.toISOString() : null,
      previstoMinutos: previsto,
      realMinutos: trabalhado,
      paradoMinutos,
      desvioPercent: desvio,
      avaliacaoTempo: avaliacao,
      produzido: Number(e.quantidadeProduzida) || 0,
      perda: Number(e.quantidadePerda) || 0,
      aproveitamentoPercent: aproveitamento(Number(e.quantidadeProduzida) || 0, Number(e.quantidadePerda) || 0),
      paradas: paradasAp.length,
      motivosParada: [...motivosParadaMap].map(([motivo, v]) => ({ motivo, ...v })),
      motivosPerda: [...motivosPerdaMap].map(([motivo, quantidade]) => ({ motivo, quantidade })),
      operadores: [...new Set(ap.map((a) => a.operador).filter(Boolean))] as string[],
      concluidaPor: e.status === 'CONCLUIDA' ? (logConclusao?.usuario ?? null) : null,
    }
  })

  const concluidas = resumoEtapas.filter((e) => e.status === 'CONCLUIDA')
  const previstoTot = concluidas.reduce((s, e) => s + e.previstoMinutos, 0)
  const realTot = concluidas.reduce((s, e) => s + (e.realMinutos ?? 0), 0)
  const perdaTot = resumoEtapas.reduce((s, e) => s + e.perda, 0)
  // Produção "final" da OP = a etapa de maior sequência que produziu algo.
  const ultimaComProducao = [...resumoEtapas].reverse().find((e) => e.produzido > 0)
  const produzidoFinal = ultimaComProducao?.produzido ?? 0
  const produzidoTot = resumoEtapas.reduce((s, e) => s + e.produzido, 0)
  const tempoTot = avaliarTempo(previstoTot, concluidas.length ? realTot : null)

  const entregaRef = op.dataEntregaPrevista
  const concluidaNoPrazo = op.status === 'CONCLUIDA' && op.dataFimReal && entregaRef
    ? op.dataFimReal.getTime() <= new Date(entregaRef).setHours(23, 59, 59, 999)
    : null

  const ocorrencias = logs
    .map((l) => ({ l, tipo: classificarOcorrencia(l.observacao, l.statusNovo) }))
    .filter((x) => x.tipo)
    .sort((a, b) => a.l.criadoEm.getTime() - b.l.criadoEm.getTime())
    .map(({ l, tipo }) => ({ data: l.criadoEm.toISOString(), tipo: tipo!, descricao: l.observacao ?? '', usuario: l.usuario }))

  return {
    op: {
      status: op.status,
      quantidadePlanejada: Number(op.quantidade) || 0,
      inicio: op.dataInicioReal ? op.dataInicioReal.toISOString() : null,
      fim: op.dataFimReal ? op.dataFimReal.toISOString() : null,
      duracaoMinutos: op.dataInicioReal && op.dataFimReal ? minutosEntre(op.dataInicioReal, op.dataFimReal) : null,
      entregaPrevista: entregaRef ? new Date(entregaRef).toISOString() : null,
      entregaOriginal: op.dataEntregaOriginal ? new Date(op.dataEntregaOriginal).toISOString() : null,
      vezesPostergada: op.vezesPostergada || 0,
      concluidaNoPrazo,
    },
    totais: {
      etapas: resumoEtapas.length,
      etapasConcluidas: concluidas.length,
      previstoMinutos: previstoTot,
      realMinutos: realTot,
      paradoMinutos: resumoEtapas.reduce((s, e) => s + e.paradoMinutos, 0),
      desvioPercent: tempoTot.desvio,
      avaliacaoTempo: tempoTot.avaliacao,
      produzidoUltimaEtapa: produzidoFinal,
      perda: perdaTot,
      aproveitamentoPercent: aproveitamento(produzidoTot, perdaTot),
      paradas: resumoEtapas.reduce((s, e) => s + e.paradas, 0),
      etapasAcimaDoTempo: resumoEtapas.filter((e) => e.avaliacaoTempo === 'ACIMA').length,
    },
    ocorrencias,
    etapas: resumoEtapas,
  }
}
