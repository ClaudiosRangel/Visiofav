import { describe, it, expect } from 'vitest'
import { calcularAgenda, type EtapaAgenda } from './timeline-agenda.service'

const agora = new Date('2026-12-10T12:00:00Z')

function etapa(p: Partial<EtapaAgenda> & { id: string }): EtapaAgenda {
  return {
    ordemProducaoId: 'op1', centroProducaoId: 'c-' + p.id, posicaoFila: 1, sequencia: 1,
    tempoSetupMinutos: 0, tempoOperacaoMinutos: 60, tempoEsperaMinutos: 0, status: 'PENDENTE',
    dataInicioReal: null, dataFimReal: null, turno: null, agendaTravada: false, inicioAgendadoManual: null,
    fracaoRestante: 1, ordemProcesso: 1, ...p,
  }
}

describe('terceirização na agenda', () => {
  it('etapa no terceiro não ocupa a máquina e pausa a previsão das seguintes', () => {
    const r = calcularAgenda([
      etapa({ id: 'a', sequencia: 1, ordemProcesso: 1, status: 'CONCLUIDA', dataInicioReal: new Date('2026-12-09T10:00:00Z'), dataFimReal: new Date('2026-12-09T11:00:00Z') }),
      etapa({ id: 'b', sequencia: 2, ordemProcesso: 2, terceirizada: true, terceiroEnviadoEm: new Date('2026-12-09T15:00:00Z') }),
      etapa({ id: 'c', sequencia: 3, ordemProcesso: 3 }),
    ], agora)
    expect(r.get('b')!.emTerceiro).toBe(true)
    expect(r.get('c')!.aguardandoTerceiro).toBe(true)
    expect(r.get('a')!.emTerceiro).toBeUndefined()
  })

  it('com retorno informado volta ao fluxo normal', () => {
    const r = calcularAgenda([
      etapa({ id: 'b', sequencia: 2, ordemProcesso: 2, terceirizada: true, terceiroRetornoEm: new Date('2026-12-10T10:00:00Z'), status: 'CONCLUIDA', dataInicioReal: new Date('2026-12-09T15:00:00Z'), dataFimReal: new Date('2026-12-10T10:00:00Z') }),
      etapa({ id: 'c', sequencia: 3, ordemProcesso: 3 }),
    ], agora)
    expect(r.get('c')!.aguardandoTerceiro).toBeUndefined()
    expect(r.get('c')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(agora.getTime())
  })

  it('sem terceirização nada muda (não-regressão)', () => {
    const r = calcularAgenda([etapa({ id: 'a', sequencia: 1 }), etapa({ id: 'b', sequencia: 2, ordemProcesso: 2 })], agora)
    expect(r.get('a')!.emTerceiro).toBeUndefined()
    expect(r.get('b')!.aguardandoTerceiro).toBeUndefined()
    expect(r.get('b')!.inicioPrevisto.getTime()).toBeGreaterThanOrEqual(r.get('a')!.fimPrevisto.getTime())
  })
})
