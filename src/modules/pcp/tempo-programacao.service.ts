/**
 * Tempo de programação de uma etapa (fonte única para Gantt, Timeline, Visão Geral e Programação).
 *
 * Regra (padrão APS — Opcenter/PlanetTogether/SAP PP-DS):
 *   tempo de operação = quantidade planejada ÷ velocidade × 60
 *   velocidade: da OS (etapa) > da máquina (quando a máquina está marcada para calcular por
 *   velocidade) > sem velocidade ⇒ usa o tempo que veio do PDF/roteiro (comportamento legado).
 *
 * Etapa já iniciada (em andamento ou pausada) conta só o que falta: setup já foi feito e a
 * operação é proporcional à quantidade que falta produzir.
 */

import { resolverPlanejadoDaEtapa, tiragemDaEtapa } from './base-contagem.service'

export type OrigemTempo = 'OS' | 'MAQUINA' | 'PDF'

export interface EntradaTempo {
  /** Tempo de operação gravado na etapa (PDF/roteiro/ajuste manual), em minutos. */
  tempoPdfMin: number
  /** Quantidade planejada na base de contagem da etapa (folhas ou unidades). */
  planejado: number
  /** Velocidade informada na OS (por hora, na base da etapa). */
  velocidadeEtapa?: number | null
  /** Velocidade padrão da máquina (por hora). */
  velocidadeMaquina?: number | null
  /** A máquina calcula o tempo pela velocidade? */
  maquinaPorVelocidade?: boolean
}

export interface TempoOperacao {
  minutos: number
  origem: OrigemTempo
  /** Velocidade efetivamente usada (null quando o tempo veio do PDF). */
  velocidade: number | null
}

const pos = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function tempoOperacaoEfetivo(e: EntradaTempo): TempoOperacao {
  const planejado = pos(e.planejado)
  const vEtapa = pos(e.velocidadeEtapa)
  if (vEtapa > 0 && planejado > 0) {
    return { minutos: Math.round((planejado / vEtapa) * 60 * 100) / 100, origem: 'OS', velocidade: vEtapa }
  }
  const vMaq = pos(e.velocidadeMaquina)
  if (e.maquinaPorVelocidade && vMaq > 0 && planejado > 0) {
    return { minutos: Math.round((planejado / vMaq) * 60 * 100) / 100, origem: 'MAQUINA', velocidade: vMaq }
  }
  return { minutos: Math.max(0, Number(e.tempoPdfMin) || 0), origem: 'PDF', velocidade: null }
}

export interface EtapaParaProgramacao {
  tipoProcessoCodigo: string | null
  quantidadePrevista: number
  quantidadeProduzida: number
  tempoOperacaoCalculado: number
  velocidadeProgramada: number | null
  tiragemPlano: number | null
  /** Tiragem simulada/informada para a OS (sobrepõe o planejado). */
  tiragemInformada?: number | null
}
export interface CentroParaProgramacao {
  velocidade: number | null
  tempoPorVelocidade: boolean
}
export interface OpParaProgramacao {
  quantidade: number
  observacoes: string | null
}

/**
 * Consolida o que a programação precisa de uma etapa: planejado na base do processo,
 * produzido, tempo de operação efetivo (OS > máquina > PDF) e fração que falta.
 */
export function programacaoDaEtapa(e: EtapaParaProgramacao, c: CentroParaProgramacao | null, op: OpParaProgramacao) {
  const qtdBase = Number(e.quantidadePrevista) > 0 ? Number(e.quantidadePrevista) : Number(op.quantidade) || 0
  const contagem = resolverPlanejadoDaEtapa(
    { tipoProcessoCodigo: e.tipoProcessoCodigo, quantidadePrevista: Number(e.quantidadePrevista) || 0, quantidadeProduzida: Number(e.quantidadeProduzida) || 0 },
    { tiragem: tiragemDaEtapa(op.observacoes, qtdBase, e.tiragemPlano) },
    { quantidade: Number(op.quantidade) || 0 },
  )
  const planejado = pos(e.tiragemInformada) > 0 ? pos(e.tiragemInformada) : contagem.planejado
  const tempo = tempoOperacaoEfetivo({
    tempoPdfMin: Number(e.tempoOperacaoCalculado) || 0,
    planejado,
    velocidadeEtapa: e.velocidadeProgramada,
    velocidadeMaquina: c?.velocidade ?? null,
    maquinaPorVelocidade: !!c?.tempoPorVelocidade,
  })
  return {
    base: contagem.base,
    planejado,
    produzido: contagem.apontado,
    progresso: planejado > 0 ? Math.min(100, Math.round((contagem.apontado / planejado) * 10000) / 100) : 0,
    operacaoMin: tempo.minutos,
    origemTempo: tempo.origem,
    velocidade: tempo.velocidade,
    fracaoRestante: fracaoRestante(planejado, contagem.apontado),
  }
}

/** Fração que falta produzir (0..1). Sem planejado conhecido, considera que falta tudo. */
export function fracaoRestante(planejado: number, produzido: number): number {
  const p = pos(planejado)
  if (p <= 0) return 1
  return Math.min(1, Math.max(0, 1 - (Number(produzido) || 0) / p))
}
