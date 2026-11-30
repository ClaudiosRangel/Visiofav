import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { aplicarReformaNoOrcamento, somarReformaOrcamento, type ConfigReformaOrcamento } from './reforma-orcamento'

const cfg2027: ConfigReformaOrcamento = { ano: 2027, cbs: 11.2, ibsUf: 0.05, ibsMun: 0.05, pisCofinsPerc: 9.25, removerPisCofins: true, creditoMateriais: true, icmsPerc: 0 }

describe('aplicarReformaNoOrcamento', () => {
  it('2027: tira PIS/Cofins do CEV, abate o crédito dos materiais e soma o IBS/CBS', () => {
    // Custo 1000, margem+CEV = 40% → preço 1666,67 (CEV 20% com 9,25 de PIS/Cofins).
    const r = aplicarReformaNoOrcamento({ custo: 1000, valorTotal: 1666.67, materialDireto: 600, cevPerc: 20 }, cfg2027)
    expect(r.aplicado).toBe(true)
    expect(r.reducaoCevPerc).toBe(9.25)
    expect(r.creditoMateriais).toBeCloseTo((600 * 0.113) / 1.113, 2)
    const custoLiq = 1000 - r.creditoMateriais
    expect(r.valorSemTributo).toBeCloseTo(custoLiq / (1 - (0.4 - 0.0925)), 1)
    expect(r.cbs).toBeCloseTo(r.valorSemTributo * 0.112, 1)
    expect(r.ibs).toBeCloseTo(r.valorSemTributo * 0.001, 1)
    expect(r.valorTotal).toBeCloseTo(r.valorSemTributo + r.tributo, 2)
    expect(r.custo).toBeCloseTo(custoLiq + r.tributo, 2)
  })

  it('2026 é informativo: custo e valor não mudam', () => {
    const r = aplicarReformaNoOrcamento({ custo: 1000, valorTotal: 1666.67, materialDireto: 600, cevPerc: 20 }, { ...cfg2027, ano: 2026, cbs: 0.9, ibsUf: 0.1, ibsMun: 0 })
    expect(r.aplicado).toBe(false)
    expect(r.informativo).toBe(true)
    expect(r.valorTotal).toBe(1666.67)
    expect(r.custo).toBe(1000)
    expect(r.tributo).toBeGreaterThan(0)
  })

  it('sem crédito e sem tirar PIS/Cofins: o valor sem tributo é o preço atual', () => {
    const r = aplicarReformaNoOrcamento({ custo: 1000, valorTotal: 1500, materialDireto: 500, cevPerc: 20 }, { ...cfg2027, creditoMateriais: false, removerPisCofins: false })
    expect(r.valorSemTributo).toBeCloseTo(1500, 1)
    expect(r.tributo).toBeCloseTo(1500 * 0.113, 1)
  })

  it('exclui o ICMS da base quando configurado', () => {
    const r = aplicarReformaNoOrcamento({ custo: 1000, valorTotal: 1500, materialDireto: 0, cevPerc: 0 }, { ...cfg2027, removerPisCofins: false, icmsPerc: 20 })
    expect(r.base).toBeCloseTo(1500 * 0.8, 1)
  })

  it('valor ou custo zerado não aplica', () => {
    expect(aplicarReformaNoOrcamento({ custo: 0, valorTotal: 0, materialDireto: 0, cevPerc: 0 }, cfg2027).aplicado).toBe(false)
  })

  it('propriedade: valor final = sem tributo + tributo e tributo ≥ 0', () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 1_000_000 }), fc.integer({ min: 1, max: 60 }), fc.integer({ min: 0, max: 100 }), (custo, fatorPct, mdPct) => {
        const valor = custo / (1 - fatorPct / 100)
        const r = aplicarReformaNoOrcamento({ custo, valorTotal: valor, materialDireto: (custo * mdPct) / 100, cevPerc: 20 }, cfg2027)
        expect(r.tributo).toBeGreaterThanOrEqual(0)
        expect(Math.abs(r.valorTotal - (r.valorSemTributo + r.tributo))).toBeLessThan(0.02)
      }),
    )
  })
})

describe('somarReformaOrcamento', () => {
  it('soma os itens', () => {
    const a = aplicarReformaNoOrcamento({ custo: 1000, valorTotal: 1500, materialDireto: 0, cevPerc: 0 }, cfg2027)
    const t = somarReformaOrcamento([a, a])
    expect(t.tributo).toBeCloseTo(a.tributo * 2, 2)
  })
})
