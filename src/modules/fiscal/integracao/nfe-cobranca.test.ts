import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { diasDosVencimentos, diasPadrao, montarCobranca, montarVolumes } from './nfe-cobranca'
import { buildCobr } from '../emissor-dfe/nfe/nfe-xml-builder'

describe('diasDosVencimentos', () => {
  it('lê os formatos comuns', () => {
    expect(diasDosVencimentos('28/35/42')).toEqual([28, 35, 42])
    expect(diasDosVencimentos(' 30 60 ')).toEqual([30, 60])
    expect(diasDosVencimentos('30;45,60')).toEqual([30, 45, 60])
    expect(diasDosVencimentos('')).toEqual([])
    expect(diasDosVencimentos('a vista')).toEqual([])
  })
  it('padrão: 30 em 30 dias', () => {
    expect(diasPadrao(3)).toEqual([30, 60, 90])
  })
})

describe('montarCobranca', () => {
  it('reproduz a nota real da Wega (4 parcelas, última absorve o centavo)', () => {
    const c = montarCobranca(91094.23, [15, 30, 45, 60], '14151', new Date('2026-10-31T15:00:00Z'))!
    expect(c.duplicatas.map((d) => d.valor)).toEqual([22773.56, 22773.56, 22773.56, 22773.55])
    expect(c.duplicatas.map((d) => d.numero)).toEqual(['001', '002', '003', '004'])
  })
  it('à vista não gera duplicata', () => {
    expect(montarCobranca(100, [0], '1', new Date())).toBeUndefined()
    expect(montarCobranca(100, [], '1', new Date())).toBeUndefined()
  })
  it('propriedade: soma das duplicatas = valor da nota', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000_000 }), fc.integer({ min: 1, max: 12 }), (centavos, n) => {
        const valor = centavos / 100
        const c = montarCobranca(valor, diasPadrao(n), '1', new Date())!
        const soma = c.duplicatas.reduce((s, d) => s + d.valor, 0)
        expect(Math.round(soma * 100)).toBe(Math.round(valor * 100))
        expect(c.duplicatas.every((d) => d.valor > 0)).toBe(true)
      }),
    )
  })
})

describe('buildCobr', () => {
  it('gera fat e dup no formato da SEFAZ', () => {
    const c = montarCobranca(100, [30, 60], '123', new Date('2026-11-01T15:00:00Z'))!
    const xml = buildCobr(c)
    expect(xml).toContain('<nFat>123</nFat>')
    expect(xml).toContain('<vOrig>100.00</vOrig>')
    expect(xml).toContain('<nDup>001</nDup>')
    expect(xml).toContain('<dVenc>2026-12-01</dVenc>')
    expect(xml).toContain('<vDup>50.00</vDup>')
  })
  it('sem cobrança não gera grupo', () => {
    expect(buildCobr(undefined)).toBe('')
  })
})

describe('montarVolumes', () => {
  it('monta o volume do pedido e ignora pedido sem dados', () => {
    expect(montarVolumes({ volumeQuantidade: 382, volumeEspecie: 'Caixa Padrao', pesoLiquido: 5730, pesoBruto: 5730 })).toEqual([
      { quantidade: 382, especie: 'Caixa Padrao', pesoLiquido: 5730, pesoBruto: 5730 },
    ])
    expect(montarVolumes({})).toBeUndefined()
  })
})
