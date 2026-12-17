import { describe, expect, it } from 'vitest'
import { aplicarEstadoTerminal, podeConferirCalculo } from './pedido-derivados'

describe('estado terminal vence a situação interna desatualizada', () => {
  it('cancelado com macro "Em orçamento" passa a Cancelado, sem setor nem relógio', () => {
    const r = aplicarEstadoTerminal({ estado: 'CANCELADO', statusMacro: 'EM_ORCAMENTO', setorResponsavel: 'ORCAMENTO', responsavelDesde: new Date() })
    expect(r.statusMacro).toBe('CANCELADO')
    expect(r.setorResponsavel).toBeNull()
    expect(r.responsavelDesde).toBeNull()
  })
  it('perdido também; estado ativo não muda', () => {
    expect(aplicarEstadoTerminal({ estado: 'PERDIDO', statusMacro: 'RECEBIDO' }).statusMacro).toBe('PERDIDO')
    const ativo = { estado: 'ENVIADO_ORCAMENTO', statusMacro: 'EM_ORCAMENTO', setorResponsavel: 'ORCAMENTO' }
    expect(aplicarEstadoTerminal(ativo)).toBe(ativo)
  })
})

describe('Conferir cálculo só com o orçamento concluído', () => {
  const base = { estado: 'ENVIADO_ORCAMENTO', orcamentoGraficoId: 'o1', orcamentoConcluidoEm: new Date() }
  it('concluído e não recusado: pode', () => {
    expect(podeConferirCalculo(base, 'APROVADO')).toBe(true)
    expect(podeConferirCalculo(base, 'RASCUNHO')).toBe(true)
  })
  it('em cálculo (sem conclusão): não pode', () => {
    expect(podeConferirCalculo({ ...base, orcamentoConcluidoEm: null }, 'RASCUNHO')).toBe(false)
  })
  it('orçamento recusado, sem orçamento ou pedido encerrado: não pode', () => {
    expect(podeConferirCalculo(base, 'RECUSADO')).toBe(false)
    expect(podeConferirCalculo({ ...base, orcamentoGraficoId: null }, null)).toBe(false)
    expect(podeConferirCalculo({ ...base, estado: 'CANCELADO' }, 'APROVADO')).toBe(false)
  })
})
