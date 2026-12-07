import { describe, expect, it } from 'vitest'
import { fracaoRestante, tempoOperacaoEfetivo } from './tempo-programacao.service'
import { calcularAgenda, type EtapaAgenda } from './timeline-agenda.service'

describe('tempoOperacaoEfetivo', () => {
  it('velocidade da OS tem prioridade sobre a da máquina e o PDF', () => {
    const t = tempoOperacaoEfetivo({ tempoPdfMin: 300, planejado: 7000, velocidadeEtapa: 7000, velocidadeMaquina: 10000, maquinaPorVelocidade: true })
    expect(t).toEqual({ minutos: 60, origem: 'OS', velocidade: 7000 })
  })
  it('usa a velocidade da máquina só quando ela está marcada para calcular por velocidade', () => {
    expect(tempoOperacaoEfetivo({ tempoPdfMin: 300, planejado: 10000, velocidadeMaquina: 10000, maquinaPorVelocidade: true }).minutos).toBe(60)
    expect(tempoOperacaoEfetivo({ tempoPdfMin: 300, planejado: 10000, velocidadeMaquina: 10000, maquinaPorVelocidade: false })).toEqual({ minutos: 300, origem: 'PDF', velocidade: null })
  })
  it('fração restante fica entre 0 e 1', () => {
    expect(fracaoRestante(33000, 8250)).toBe(0.75)
    expect(fracaoRestante(1000, 5000)).toBe(0)
    expect(fracaoRestante(0, 10)).toBe(1)
  })
})

describe('agenda: etapa em andamento projeta de agora em diante', () => {
  const base = (p: Partial<EtapaAgenda>): EtapaAgenda => ({
    id: 'e1', ordemProducaoId: 'op1', centroProducaoId: 'c1', posicaoFila: 1, sequencia: 1,
    tempoSetupMinutos: 30, tempoOperacaoMinutos: 600, tempoEsperaMinutos: 0, status: 'EM_ANDAMENTO',
    dataInicioReal: new Date('2026-11-23T14:00:00'), dataFimReal: null, turno: null,
    agendaTravada: false, inicioAgendadoManual: null, ...p,
  })

  it('sem fração restante mantém o comportamento antigo (termina no passado)', () => {
    const agora = new Date('2026-12-05T10:00:00')
    const r = calcularAgenda([base({})], agora).get('e1')!
    expect(r.fimPrevisto.getTime()).toBeLessThan(agora.getTime())
  })

  it('com fração restante termina depois de agora, só com o que falta', () => {
    const agora = new Date('2026-12-05T10:00:00')
    const r = calcularAgenda([base({ fracaoRestante: 0.5 })], agora).get('e1')!
    expect(r.inicioPrevisto.toISOString()).toBe(new Date('2026-11-23T14:00:00').toISOString())
    expect(r.fimPrevisto.getTime()).toBe(agora.getTime() + 300 * 60000)
  })

  it('próxima da fila começa depois do fim projetado da que está rodando', () => {
    const agora = new Date('2026-12-05T10:00:00')
    const m = calcularAgenda([
      base({ fracaoRestante: 0.5 }),
      base({ id: 'e2', ordemProducaoId: 'op2', posicaoFila: 2, status: 'PENDENTE', dataInicioReal: null, fracaoRestante: 1 }),
    ], agora)
    expect(m.get('e2')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('e1')!.fimPrevisto.getTime())
  })

  it('ordem do processo vem antes da sequência do PDF', () => {
    const agora = new Date('2026-12-05T10:00:00')
    const m = calcularAgenda([
      base({ id: 'imp', centroProducaoId: 'cImp', sequencia: 1, status: 'PENDENTE', dataInicioReal: null, ordemProcesso: 2 }),
      base({ id: 'cort', centroProducaoId: 'cCort', sequencia: 3, status: 'PENDENTE', dataInicioReal: null, ordemProcesso: 1 }),
    ], agora)
    expect(m.get('imp')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('cort')!.fimPrevisto.getTime())
  })
})
