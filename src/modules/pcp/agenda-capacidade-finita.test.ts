import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { agendarCapacidadeFinita, calcularAgenda, type EtapaAgenda } from './timeline-agenda.service'

const TURNO = { horaInicio: '07:00', horaFim: '17:00', diasSemana: [1, 2, 3, 4, 5], duracaoMinutos: 600 }
const AGORA = new Date('2026-12-08T10:00:00')

const etapa = (p: Partial<EtapaAgenda> & Pick<EtapaAgenda, 'id' | 'ordemProducaoId' | 'centroProducaoId'>): EtapaAgenda => ({
  posicaoFila: 1, sequencia: 1, tempoSetupMinutos: 0, tempoOperacaoMinutos: 60, tempoEsperaMinutos: 0,
  status: 'PENDENTE', dataInicioReal: null, dataFimReal: null, turno: TURNO, agendaTravada: false,
  inicioAgendadoManual: null, fracaoRestante: 1, ordemProcesso: 0, ...p,
})

describe('agenda com capacidade finita (uma passada)', () => {
  it('ordem invertida entre duas máquinas NÃO entra em ciclo (caso real Guilhotina × RVU)', () => {
    // Guilhotina (processo 0): 3242 antes de 3243. RVU (processo 1): 3243 antes de 3242.
    const etapas = [
      etapa({ id: 'g42', ordemProducaoId: '3242', centroProducaoId: 'guilh', posicaoFila: 1, ordemProcesso: 0, tempoOperacaoMinutos: 120 }),
      etapa({ id: 'g43', ordemProducaoId: '3243', centroProducaoId: 'guilh', posicaoFila: 2, ordemProcesso: 0, tempoOperacaoMinutos: 120 }),
      etapa({ id: 'r43', ordemProducaoId: '3243', centroProducaoId: 'rvu', posicaoFila: 1, ordemProcesso: 1, tempoOperacaoMinutos: 120 }),
      etapa({ id: 'r42', ordemProducaoId: '3242', centroProducaoId: 'rvu', posicaoFila: 2, ordemProcesso: 1, tempoOperacaoMinutos: 120 }),
    ]
    const m = calcularAgenda(etapas, AGORA)
    // Termina tudo no mesmo dia útil (8h de trabalho cabem em 08/12 10:00–17:00 + 09/12).
    for (const r of m.values()) expect(r.fimPrevisto.getTime()).toBeLessThan(new Date('2026-12-10T00:00:00').getTime())
    // A RVU respeita a fila: 3243 primeiro (espera a guilhotina dela), depois 3242.
    expect(m.get('r43')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('g43')!.fimPrevisto.getTime())
    expect(m.get('r42')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('r43')!.fimPrevisto.getTime())
    expect(m.get('r43')!.aguardandoEtapaId).toBe('g43')
  })

  it('a próxima da fila começa quando a anterior termina (sem buraco)', () => {
    const m = calcularAgenda([
      etapa({ id: 'a', ordemProducaoId: 'A', centroProducaoId: 'cd5', posicaoFila: 1, status: 'EM_ANDAMENTO', dataInicioReal: new Date('2026-12-05T08:00:00'), fracaoRestante: 0.5, tempoOperacaoMinutos: 240 }),
      etapa({ id: 'b', ordemProducaoId: 'B', centroProducaoId: 'cd5', posicaoFila: 2 }),
      etapa({ id: 'c', ordemProducaoId: 'C', centroProducaoId: 'cd5', posicaoFila: 3 }),
    ], AGORA)
    expect(m.get('a')!.fimPrevisto.toISOString()).toBe(new Date('2026-12-08T12:00:00').toISOString())
    expect(m.get('b')!.inicioPrevisto.toISOString()).toBe(m.get('a')!.fimPrevisto.toISOString())
    expect(m.get('c')!.inicioPrevisto.toISOString()).toBe(m.get('b')!.fimPrevisto.toISOString())
  })

  it('quando a da frente ainda espera a etapa anterior sem data, a máquina adianta a seguinte', () => {
    const m = calcularAgenda([
      // A: impressão espera a cortadeira, que está atrás de uma OP longa (5 dias).
      etapa({ id: 'longa', ordemProducaoId: 'L', centroProducaoId: 'cort', posicaoFila: 1, tempoOperacaoMinutos: 3000 }),
      etapa({ id: 'A-cort', ordemProducaoId: 'A', centroProducaoId: 'cort', posicaoFila: 2, ordemProcesso: 0 }),
      etapa({ id: 'A-imp', ordemProducaoId: 'A', centroProducaoId: 'imp', posicaoFila: 1, ordemProcesso: 1 }),
      etapa({ id: 'B-imp', ordemProducaoId: 'B', centroProducaoId: 'imp', posicaoFila: 2, ordemProcesso: 1 }),
    ], AGORA)
    expect(m.get('B-imp')!.inicioPrevisto.toISOString()).toBe(AGORA.toISOString())
    expect(m.get('A-imp')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('A-cort')!.fimPrevisto.getTime())
    expect(m.get('A-imp')!.ultrapassada).toBe(true)
  })

  it('travada é ponto fixo e as outras desviam dela', () => {
    const m = calcularAgenda([
      etapa({ id: 'fixa', ordemProducaoId: 'F', centroProducaoId: 'm', posicaoFila: 5, agendaTravada: true, inicioAgendadoManual: new Date('2026-12-08T11:00:00'), tempoOperacaoMinutos: 120 }),
      etapa({ id: 'x', ordemProducaoId: 'X', centroProducaoId: 'm', posicaoFila: 1, tempoOperacaoMinutos: 120 }),
    ], AGORA)
    expect(m.get('fixa')!.inicioPrevisto.toISOString()).toBe(new Date('2026-12-08T11:00:00').toISOString())
    expect(m.get('x')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(m.get('fixa')!.fimPrevisto.getTime())
  })

  it('regras valem para qualquer fábrica (teste com cenários aleatórios)', () => {
    const arb = fc.record({
      maquinas: fc.integer({ min: 1, max: 5 }),
      ops: fc.array(
        fc.record({
          etapas: fc.array(fc.record({ maq: fc.nat(4), dur: fc.integer({ min: 0, max: 900 }), setup: fc.integer({ min: 0, max: 120 }), espera: fc.integer({ min: 0, max: 60 }) }), { minLength: 1, maxLength: 4 }),
          estado: fc.constantFrom('PENDENTE', 'PENDENTE', 'EM_ANDAMENTO', 'PAUSADA', 'CONCLUIDA'),
          travar: fc.boolean(),
        }),
        { minLength: 1, maxLength: 12 },
      ),
      filaSeed: fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 60, maxLength: 60 }),
    })
    fc.assert(fc.property(arb, ({ maquinas, ops, filaSeed }) => {
      const etapas: EtapaAgenda[] = []
      let k = 0
      ops.forEach((op, i) => {
        op.etapas.forEach((et, j) => {
          const primeira = j === 0
          const status = primeira ? op.estado : 'PENDENTE'
          etapas.push(etapa({
            id: `o${i}e${j}`, ordemProducaoId: `o${i}`, centroProducaoId: `m${et.maq % maquinas}`, sequencia: j + 1, ordemProcesso: j,
            posicaoFila: filaSeed[k++ % filaSeed.length], tempoOperacaoMinutos: et.dur, tempoSetupMinutos: et.setup, tempoEsperaMinutos: et.espera,
            status,
            dataInicioReal: status === 'PENDENTE' ? null : new Date('2026-12-07T09:00:00'),
            dataFimReal: status === 'CONCLUIDA' ? new Date('2026-12-07T15:00:00') : null,
            fracaoRestante: status === 'PENDENTE' ? 1 : 0.5,
            agendaTravada: op.travar && j === op.etapas.length - 1 && status === 'PENDENTE',
            inicioAgendadoManual: op.travar && j === op.etapas.length - 1 && status === 'PENDENTE' ? new Date('2026-12-10T08:00:00') : null,
          }))
        })
      })
      const m = agendarCapacidadeFinita(etapas, AGORA)
      // 1) toda etapa tem resultado, com fim ≥ início
      for (const e of etapas) {
        const r = m.get(e.id)
        if (!r) return false
        if (r.fimPrevisto.getTime() < r.inicioPrevisto.getTime() && e.status !== 'EM_ANDAMENTO' && e.status !== 'PAUSADA') return false
      }
      // 2) nada pendente programado no passado
      for (const e of etapas) if (e.status === 'PENDENTE' && m.get(e.id)!.inicioPrevisto.getTime() < AGORA.getTime() - 1000) return false
      // 3) processo: pendente não travada começa depois da anterior da mesma OS (+ espera)
      for (const e of etapas) {
        if (e.status !== 'PENDENTE' || e.agendaTravada) continue
        const ant = etapas.find((x) => x.ordemProducaoId === e.ordemProducaoId && x.ordemProcesso === (e.ordemProcesso ?? 0) - 1)
        if (ant && m.get(e.id)!.inicioPrevisto.getTime() < m.get(ant.id)!.fimPrevisto.getTime() - 1000) return false
      }
      // 4) máquina: nenhuma ocupação se sobrepõe (pendentes, pausadas, em andamento, travadas),
      //    usando o instante em que a máquina trabalha nela; a que roda vem antes das demais.
      const ocup = etapas.filter((e) => e.status !== 'CONCLUIDA')
      const ini = (e: EtapaAgenda) => (m.get(e.id)!.inicioMaquina ?? m.get(e.id)!.inicioPrevisto).getTime()
      const fim = (e: EtapaAgenda) => m.get(e.id)!.fimPrevisto.getTime()
      const ocupa = (e: EtapaAgenda) => fim(e) - ini(e) > 1000
      for (let a = 0; a < ocup.length; a++) for (let b = a + 1; b < ocup.length; b++) {
        const x = ocup[a], y = ocup[b]
        if (x.centroProducaoId !== y.centroProducaoId || !ocupa(x) || !ocupa(y)) continue
        if (x.agendaTravada && y.agendaTravada) continue // duas travadas: decisão humana
        if (ini(x) < fim(y) - 1000 && ini(y) < fim(x) - 1000) return false
      }
      for (const r of ocup.filter((e) => e.status === 'EM_ANDAMENTO')) {
        for (const o of ocup) {
          if (o === r || o.centroProducaoId !== r.centroProducaoId || o.agendaTravada || o.status === 'EM_ANDAMENTO' || !ocupa(o)) continue
          if (ini(o) < fim(r) - 1000) return false
        }
      }
      return true
    }), { numRuns: 1500 })
  })
})
