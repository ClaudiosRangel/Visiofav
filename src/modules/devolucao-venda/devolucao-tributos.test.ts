import { describe, expect, it } from 'vitest'
import { cfopDevolucaoDeVenda, tributosDaDevolucao, type ItemOriginal } from './devolucao-tributos'

const venda: ItemOriginal = {
  produtoId: 'p', quantidade: 10, icmsOrigem: 0, icmsCst: '00', icmsCsosn: null, icmsBase: 1000, icmsAliquota: 20, icmsValor: 200,
  icmsReducao: 0, fcpAliquota: 2, fcpValor: 20, ipiCst: '50', ipiBase: 1000, ipiAliquota: 9.75, ipiValor: 97.5,
  pisCst: '01', pisBase: 800, pisAliquota: 1.65, pisValor: 13.2, cofinsCst: '01', cofinsBase: 800, cofinsAliquota: 7.6, cofinsValor: 60.8,
}

describe('devolução de venda', () => {
  it('repete CST e alíquotas da venda, proporcional à quantidade', () => {
    const t = tributosDaDevolucao(venda, 4)!
    expect(t.icms).toMatchObject({ cst: '00', aliquota: 20, baseCalculo: 400, valor: 80, fcpAliquota: 2, fcpValor: 8 })
    expect(t.ipi).toEqual({ cst: '50', baseCalculo: 400, aliquota: 9.75, valor: 39 })
    expect(t.pis!.valor).toBe(5.28)
    expect(t.cofins!.valor).toBe(24.32)
  })
  it('sem nota original ou quantidade zero → motor calcula (null); não passa de 100%', () => {
    expect(tributosDaDevolucao(undefined, 1)).toBeNull()
    expect(tributosDaDevolucao(venda, 0)).toBeNull()
    expect(tributosDaDevolucao(venda, 20)!.icms!.valor).toBe(200)
  })
  it('CFOP da devolução pelo CFOP da venda', () => {
    expect(cfopDevolucaoDeVenda('5101', false)).toBe('1201')
    expect(cfopDevolucaoDeVenda('6101', true)).toBe('2201')
    expect(cfopDevolucaoDeVenda('5102', false)).toBe('1202')
    expect(cfopDevolucaoDeVenda(null, true)).toBe('2201')
  })
})
