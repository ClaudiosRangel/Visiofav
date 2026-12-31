import { describe, expect, it } from 'vitest'
import { setorPodeAgir, type EtapaConfig, type EtapaFluxo } from './fluxo-operacao.motor'

const etapas = (ordem: EtapaFluxo[], bloqueios: Partial<Record<EtapaFluxo, EtapaConfig['bloqueia']>> = {}): EtapaConfig[] =>
  ordem.map((etapa) => ({ etapa, ativa: true, bloqueia: bloqueios[etapa] ?? [] }))

describe('depois de concluir o Orçamento', () => {
  it('Comercial pode agir mesmo vindo depois da Pré-Impressão na sequência', () => {
    const e = etapas(['ORCAMENTO', 'PRE_IMPRESSAO', 'COMERCIAL', 'OP_PCP', 'FATURAMENTO'])
    expect(setorPodeAgir(e, 'PRE_IMPRESSAO', 'COMERCIAL').permitido).toBe(true)
    expect(setorPodeAgir(e, 'PRE_IMPRESSAO', 'PRE_IMPRESSAO').permitido).toBe(true)
  })

  it('Pré-Impressão pode agir enquanto o pedido está no Comercial após o Orçamento', () => {
    const e = etapas(['ORCAMENTO', 'COMERCIAL', 'PRE_IMPRESSAO', 'OP_PCP', 'FATURAMENTO'])
    expect(setorPodeAgir(e, 'COMERCIAL', 'PRE_IMPRESSAO').permitido).toBe(true)
  })

  it('antes de concluir o Orçamento a Pré-Impressão ainda aguarda', () => {
    const e = etapas(['COMERCIAL', 'ORCAMENTO', 'PRE_IMPRESSAO', 'OP_PCP', 'FATURAMENTO'])
    expect(setorPodeAgir(e, 'ORCAMENTO', 'PRE_IMPRESSAO').permitido).toBe(false)
  })

  it('bloqueio marcado na etapa continua valendo', () => {
    const e = etapas(['ORCAMENTO', 'PRE_IMPRESSAO', 'COMERCIAL', 'OP_PCP', 'FATURAMENTO'], { PRE_IMPRESSAO: ['COMERCIAL'] })
    expect(setorPodeAgir(e, 'PRE_IMPRESSAO', 'COMERCIAL').permitido).toBe(false)
  })
})
