import { describe, it, expect } from 'vitest'
import { calcularComposicao, diasParaVencer, TARA_PALETE_PBR_KG } from './palete-composicao'

const sku = {
  qtdEmbalagem: 12, lastro: 5, camada: 6,
  larguraCm: 40, alturaCm: 25, comprimentoCm: 30,
  pesoBrutoKg: 10, pesoPaleteKg: null, tipoPalete: 'PBR',
}

describe('calcularComposicao', () => {
  it('monta paletes cheios + parcial com camadas exatas', () => {
    // 12 un/caixa, 30 caixas/palete. 800 un = 67 caixas = 2 cheios + 7 caixas
    const r = calcularComposicao(800, sku)
    expect(r.caixasTotal).toBe(67)
    expect(r.caixasPorPalete).toBe(30)
    expect(r.paletesCheios).toBe(2)
    expect(r.paleteParcial).toEqual({ caixas: 7, camadasCheias: 1, caixasUltimaCamada: 2 })
    expect(r.totalPaletes).toBe(3)
    expect(r.pesoTotalKg).toBe(67 * 10 + 3 * TARA_PALETE_PBR_KG)
  })

  it('sem lastro/camada não monta palete', () => {
    const r = calcularComposicao(100, { ...sku, lastro: null })
    expect(r.semPaletizacao).toBe(true)
    expect(r.totalPaletes).toBe(0)
  })

  it('sem SKU assume 1 un por caixa e não quebra', () => {
    const r = calcularComposicao(5, null)
    expect(r.caixasTotal).toBe(5)
    expect(r.pesoTotalKg).toBeNull()
  })

  it('quantidade zero ou inválida', () => {
    expect(calcularComposicao(0, sku).totalPaletes).toBe(0)
    expect(calcularComposicao(NaN, sku).caixasTotal).toBe(0)
  })
})

describe('diasParaVencer', () => {
  it('negativo quando vencido', () => {
    const agora = new Date('2026-01-10T00:00:00Z')
    expect(diasParaVencer(new Date('2026-01-05T00:00:00Z'), agora)).toBe(-5)
    expect(diasParaVencer(null, agora)).toBeNull()
  })
})
