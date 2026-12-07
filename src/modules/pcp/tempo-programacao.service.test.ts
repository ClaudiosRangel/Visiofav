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

  it('a OS em andamento ocupa a máquina primeiro; a pausada só volta depois dela', () => {
    const agora = new Date('2026-12-07T14:00:00')
    const m = calcularAgenda([
      base({ id: 'pausada', ordemProducaoId: 'op1', posicaoFila: 1, status: 'PAUSADA', dataInicioReal: new Date('2026-11-30T10:00:00'), fracaoRestante: 0.5 }),
      base({ id: 'rodando', ordemProducaoId: 'op2', posicaoFila: 2, status: 'EM_ANDAMENTO', dataInicioReal: new Date('2026-12-07T09:40:00'), fracaoRestante: 0.5 }),
    ], agora)
    expect(m.get('pausada')!.fimPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('rodando')!.fimPrevisto.getTime() + 300 * 60000 - 1000)
  })

  it('mesma regra com turno de 10h (seg a sex)', () => {
    const turno = { horaInicio: '07:00', horaFim: '17:00', diasSemana: [1, 2, 3, 4, 5], duracaoMinutos: 600 }
    const agora = new Date('2026-12-07T14:00:00')
    const m = calcularAgenda([
      base({ id: 'concl', ordemProducaoId: 'op1', sequencia: 1, centroProducaoId: 'imp', status: 'CONCLUIDA', dataInicioReal: new Date('2026-11-28T08:00:00'), dataFimReal: new Date('2026-11-29T08:00:00'), turno, ordemProcesso: 1, fracaoRestante: 0 }),
      base({ id: 'pausada', ordemProducaoId: 'op1', sequencia: 2, posicaoFila: 1, status: 'PAUSADA', dataInicioReal: new Date('2026-11-30T10:00:00'), tempoOperacaoMinutos: 1300, fracaoRestante: 0.3, turno, ordemProcesso: 3 }),
      base({ id: 'rodando', ordemProducaoId: 'op2', posicaoFila: 2, status: 'EM_ANDAMENTO', dataInicioReal: new Date('2026-12-07T09:40:00'), tempoOperacaoMinutos: 2640, fracaoRestante: 0.97, turno, ordemProcesso: 3 }),
    ], agora)
    expect(m.get('pausada')!.fimPrevisto.getTime()).toBeGreaterThan(m.get('rodando')!.fimPrevisto.getTime())
  })

  it('fila estrita: a OS de trás não passa na frente da que espera a etapa anterior', () => {
    const agora = new Date('2026-12-07T08:00:00')
    const m = calcularAgenda([
      // OP A: precisa da impressão (6h) antes da acoplagem; está em 1º na fila da acoplagem.
      base({ id: 'A-imp', ordemProducaoId: 'A', sequencia: 1, centroProducaoId: 'imp', posicaoFila: 1, status: 'PENDENTE', dataInicioReal: null, tempoSetupMinutos: 0, tempoOperacaoMinutos: 360, ordemProcesso: 1, fracaoRestante: 1 }),
      base({ id: 'A-aco', ordemProducaoId: 'A', sequencia: 2, centroProducaoId: 'aco', posicaoFila: 1, status: 'PENDENTE', dataInicioReal: null, tempoSetupMinutos: 0, tempoOperacaoMinutos: 60, ordemProcesso: 3, fracaoRestante: 1 }),
      // OP B: só acoplagem, 2º na fila.
      base({ id: 'B-aco', ordemProducaoId: 'B', sequencia: 1, centroProducaoId: 'aco', posicaoFila: 2, status: 'PENDENTE', dataInicioReal: null, tempoSetupMinutos: 0, tempoOperacaoMinutos: 60, ordemProcesso: 3, fracaoRestante: 1 }),
    ], agora)
    expect(m.get('A-aco')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('A-imp')!.fimPrevisto.getTime())
    expect(m.get('B-aco')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('A-aco')!.fimPrevisto.getTime())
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
