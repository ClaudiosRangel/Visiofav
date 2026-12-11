import { describe, expect, it } from 'vitest'
import { MARGEM_DEFAULT_LEGADO, faixasDeMargemPadrao, margemComTributacao } from './margem-base'

describe('margemComTributacao', () => {
  it('sem tabela e sem tributação mantém o default legado', () => {
    expect(margemComTributacao(null, null)).toEqual(MARGEM_DEFAULT_LEGADO)
  })

  it('usa a tabela da empresa e troca os impostos pela tributação (ICMS + PIS/COFINS)', () => {
    const tabela = { impostos: '14.75', comissao: '3.00', despAdm: '0.00', markup: '30.00' }
    const trib = { aliquotaImposto: '3.00', pisCofinsPercent: '9.25' }
    expect(margemComTributacao(tabela, trib)).toEqual({ impostos: 12.25, comissao: 3, despAdm: 0, markup: 30 })
  })

  it('cálculo de referência: tributação 12,25 + comissão 3 + juros 3 = CEV 18,25', () => {
    const m = margemComTributacao({ impostos: 14.75, comissao: 3, despAdm: 0, markup: 30 }, { aliquotaImposto: 3, pisCofinsPercent: 9.25 })
    const juros = 3
    expect(m.impostos + juros + m.comissao + m.despAdm).toBeCloseTo(18.25, 6)
  })

  it('sem tributação mantém os impostos da tabela', () => {
    expect(margemComTributacao({ impostos: 14.75, comissao: 3, despAdm: 0, markup: 30 }, null).impostos).toBe(14.75)
  })
})

describe('faixasDeMargemPadrao', () => {
  it('margem 30 → 10/20/30 (a de 20 não some)', () => {
    expect(faixasDeMargemPadrao(30)).toEqual([10, 20, 30])
  })
  it('margem fora das faixas entra ordenada', () => {
    expect(faixasDeMargemPadrao(30.79)).toEqual([10, 20, 30, 30.79])
  })
  it('margem inválida → só as faixas', () => {
    expect(faixasDeMargemPadrao(0)).toEqual([10, 20, 30])
  })
})
