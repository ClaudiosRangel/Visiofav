import { describe, it, expect } from 'vitest'
import { avaliarTempo, aproveitamento, classificarOcorrencia, montarResumoProducao } from './resumo-producao-op.service'

const d = (s: string) => new Date(s)

describe('resumo de produção da OP', () => {
  it('avaliação de tempo com tolerância de 10%', () => {
    expect(avaliarTempo(100, 105).avaliacao).toBe('NO_TEMPO')
    expect(avaliarTempo(100, 130).avaliacao).toBe('ACIMA')
    expect(avaliarTempo(100, 50).avaliacao).toBe('ABAIXO')
    expect(avaliarTempo(0, 50).avaliacao).toBe('SEM_DADOS')
    expect(avaliarTempo(100, null).avaliacao).toBe('SEM_DADOS')
  })

  it('aproveitamento = produzido / (produzido + perda)', () => {
    expect(aproveitamento(950, 50)).toBe(95)
    expect(aproveitamento(0, 0)).toBeNull()
  })

  it('classifica ocorrências do log', () => {
    expect(classificarOcorrencia('Etapa retornada à fila: "X"', 'PENDENTE')).toBe('Etapa retornada')
    expect(classificarOcorrencia('Fila reordenada manualmente', '')).toBeNull()
    expect(classificarOcorrencia(null, 'CANCELADA')).toBe('Cancelamento')
  })

  it('monta etapas, desconta paradas do tempo e identifica quem concluiu', () => {
    const r = montarResumoProducao(
      {
        status: 'CONCLUIDA', quantidade: 1000, dataEntregaPrevista: d('2026-11-30T12:00:00Z'), dataEntregaOriginal: null,
        dataInicioReal: d('2026-11-20T10:00:00Z'), dataFimReal: d('2026-11-21T10:00:00Z'), vezesPostergada: 0,
      },
      [
        { id: 'a', sequencia: 1, descricao: 'Impressão', status: 'CONCLUIDA', centro: '19 - CD', tempoSetupMinutos: 30, tempoOperacaoMinutos: 90,
          dataInicioReal: d('2026-11-20T10:00:00Z'), dataFimReal: d('2026-11-20T12:30:00Z'), quantidadeProduzida: 1000, quantidadePerda: 50 },
        { id: 'b', sequencia: 2, descricao: 'Colagem', status: 'CONCLUIDA', centro: '3 - AFT70', tempoSetupMinutos: 0, tempoOperacaoMinutos: 60,
          dataInicioReal: d('2026-11-21T08:00:00Z'), dataFimReal: d('2026-11-21T10:00:00Z'), quantidadeProduzida: 980, quantidadePerda: 20 },
      ],
      [
        { etapaId: 'a', tipo: 'PARADA', dataHora: d('2026-11-20T11:00:00Z'), quantidadeProduzida: 0, quantidadePerda: 0, motivoPerda: null, motivoParada: 'MANUTENCAO', tempoParadaMinutos: null, operador: 'João', cancelado: false },
        { etapaId: 'a', tipo: 'RETOMADA', dataHora: d('2026-11-20T11:30:00Z'), quantidadeProduzida: 0, quantidadePerda: 0, motivoPerda: null, motivoParada: 'MANUTENCAO', tempoParadaMinutos: 30, operador: 'João', cancelado: false },
        { etapaId: 'a', tipo: 'PERDA', dataHora: d('2026-11-20T12:00:00Z'), quantidadeProduzida: 0, quantidadePerda: 50, motivoPerda: 'ACERTO', motivoParada: null, tempoParadaMinutos: null, operador: 'João', cancelado: false },
      ],
      [{ criadoEm: d('2026-11-20T12:30:00Z'), observacao: 'Etapa "Impressão" (19 - CD) concluída. Produzido: 1000', usuario: 'Amanda', statusNovo: 'EM_ANDAMENTO' }],
      d('2026-12-01T00:00:00Z'),
    )
    const imp = r.etapas[0]
    expect(imp.realMinutos).toBe(120) // 150 min corridos - 30 parado
    expect(imp.avaliacaoTempo).toBe('NO_TEMPO') // previsto 120
    expect(imp.paradas).toBe(1)
    expect(imp.motivosParada).toEqual([{ motivo: 'MANUTENCAO', vezes: 1, minutos: 30 }])
    expect(imp.motivosPerda).toEqual([{ motivo: 'ACERTO', quantidade: 50 }])
    expect(imp.concluidaPor).toBe('Amanda')
    expect(r.etapas[1].avaliacaoTempo).toBe('ACIMA') // 120 real vs 60 previsto
    expect(r.totais.produzidoUltimaEtapa).toBe(980)
    expect(r.totais.perda).toBe(70)
    expect(r.op.concluidaNoPrazo).toBe(true)
  })
})
