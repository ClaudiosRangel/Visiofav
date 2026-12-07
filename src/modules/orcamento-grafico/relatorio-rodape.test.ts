import { describe, expect, it } from 'vitest'
import {
  composicaoCevDoResultado,
  creditosDoResultado,
  montarRelatorio,
  somaCev,
} from './orcamento-grafico-relatorio.service'

const base = {
  papel: { pesoKg: 0, custo: 0 },
  tinta: { custoTotal: 0, detalhePorCor: [] },
  maquinas: { custoTotal: 0, detalhePorEtapa: [] },
  acabamentos: { custoTotal: 0, detalhePorAcabamento: [] },
  materialDireto: 800,
  custoTransformacao: 200,
  servicoExterno: 0,
  custoProducao: 1000,
}

describe('rodapé do relatório: CEV, créditos e faixas de margem', () => {
  it('CEV detalhado (ICMS, juros, PIS/COFINS, comissões) quando o cálculo usou CEV', () => {
    const r = {
      ...base,
      cevPerc: 18.25,
      precificacao: { margem: { impostos: 1, comissao: 1, despAdm: 1, markup: 20 }, cev: { icms: 3, juros: 3, pisCofins: 9.25, comissoes: 3 } },
    } as any
    expect(composicaoCevDoResultado(r)).toEqual({ icms: 3, juros: 3, pisCofins: 9.25, comissoes: 3 })
  })

  it('sem CEV detalhado: impostos da margem sem os juros, comissões e desp. adm.', () => {
    const r = {
      ...base,
      cevPerc: 23,
      precificacao: { margem: { impostos: 18, comissao: 3, despAdm: 2, markup: 30 }, cev: null },
    } as any
    const cev = composicaoCevDoResultado(r, 4)!
    expect(cev).toEqual({ impostos: 14, juros: 4, comissoes: 3, despAdm: 2 })
    expect(somaCev(cev)).toBe(23)
  })

  it('não detalha quando a composição não fecha com o CEV do preço', () => {
    const r = { ...base, cevPerc: 30, precificacao: { margem: { impostos: 15, comissao: 5, despAdm: 5, markup: 30 } } } as any
    expect(composicaoCevDoResultado(r)).toBeUndefined()
    expect(composicaoCevDoResultado({ ...base, cevPerc: 25 } as any)).toBeUndefined()
  })

  it('crédito sai do encargo e as faixas são 10 / margem usada / 30', () => {
    const r = {
      ...base,
      custoTotal: 950, // 1000 − 60 de crédito + 10 de encargo
      cevPerc: 20,
      precoVenda: 950 / (1 - 0.4), // markup 20 + CEV 20
      precificacao: { margem: { impostos: 20, comissao: 0, despAdm: 0, markup: 20 }, creditosFiscais: 60, encargoFinanceiroPerc: 1 },
    } as any
    expect(creditosDoResultado(r)).toEqual({ creditoIpi: 60, encargoFinanceiroPerc: 1 })
    const rel = montarRelatorio({ resultado: r, quantidade: 1000, creditosProducao: { creditoIpi: 60 }, cev: composicaoCevDoResultado(r) })
    expect(rel.custoProducao.encargoFinanceiro).toBe(10)
    expect(rel.margens.map((m) => m.markupPerc)).toEqual([10, 20, 30])
    expect(rel.margens.map((m) => !!m.selecionada)).toEqual([false, true, false])
  })
})
