/**
 * Formação do preço como no pré-cálculo de referência (cálculo 15388, orçamento 5409 — Cotherpack,
 * 60.000 un; e cálculo 15821 — ESAB, 10.000 un). Valores tirados da memória de cálculo impressa.
 *  - crédito de IPI do suporte = custo do suporte × 3 ÷ 103;
 *  - encargo financeiro = 2% a.m. × 2 dias ÷ 30 = 0,13% sobre (C.Prod − créditos);
 *  - preço = custo base ÷ (1 − (CEV + margem)/100); CM = margem R$ + transformação.
 */
import { describe, expect, it } from 'vitest'
import { creditoIpiDoSuporte, custoBaseDoPreco, encargoFinanceiroDaProducao } from './margem-base'
import { formarLinhaTiragem } from './hierarquia/tiragens-item-puro'
import { areaImpressaPecaMm2, coresDaMaquinaPeloNome, entradasDaImpressao, formatoAbertoDaPeca } from './custos-complementares'
import { calcularConsumoTinta } from './consumo-tinta'
import { aplicarPapelAvulsoDigitado } from './papel-avulso'

describe('pré-cálculo 15388 (60.000 un)', () => {
  const md = 23960.41
  const ct = 5918.49
  const papel = 21380.71
  const enc = encargoFinanceiroDaProducao(2, 2)
  const credito = creditoIpiDoSuporte(papel, 3)

  it('encargo 0,13% e crédito de IPI 622,74', () => {
    expect(enc).toBe(0.13)
    expect(credito).toBeCloseTo(622.74, 2)
  })

  it('custo base 29.294,18', () => {
    expect(custoBaseDoPreco(md + ct, credito, enc)).toBeCloseTo(29294.18, 1)
  })

  it('linha da tiragem: margens 10% / 30% e valor informado 46.519,20 → 21,31%', () => {
    // O motor recebe o crédito × (1 + encargo) para dar (C.Prod − crédito) × (1 + encargo).
    const ctx = {
      margem: { impostos: 3 + 0.47 + 9.25, comissao: 3, despAdm: 0, markup: 10 },
      cevPerc: 15.72,
      creditosFiscais: Math.round(credito * (1 + enc / 100) * 100) / 100,
      encargoFinanceiroPerc: enc,
    }
    const bruto = { materialDireto: md, custoTransformacao: ct, servicoExterno: 0 }
    const l10 = formarLinhaTiragem(60000, bruto, ctx, { margemPerc: 10 })
    expect(l10.valorTotal).toBeCloseTo(39437.52, 0)
    expect(l10.cmValor).toBeCloseTo(9862.24, 0)
    const l30 = formarLinhaTiragem(60000, bruto, ctx, { margemPerc: 30 })
    expect(l30.valorTotal).toBeCloseTo(53968.68, 0)
    const inf = formarLinhaTiragem(60000, bruto, ctx, { valorInformado: 46519.2 })
    expect(inf.margemPerc).toBeCloseTo(21.31, 2)
    expect(inf.cmValor).toBeCloseTo(15830.68, 0)
  })
})

describe('pré-cálculo 15388 — tinta Escala 50% pela área da peça (280 x 1 x 560, abas 1)', () => {
  it('0,80 kg de partida + 20,17 kg = R$ 922,57 (tiragem × área aberta, não a folha)', () => {
    const areaPeca = areaImpressaPecaMm2({ L: 280, A: 1, P: 560, abaColaMm: 1, abaFechamentoMm: 1 })!
    const r = calcularConsumoTinta({
      coefSuporte: 1.5,
      fatorProcesso: 0.5,
      areaM2: (60000 * areaPeca) / 1_000_000,
      lados: 1,
      cobertura: 0.5,
      densidade: 1,
      cores: 4,
      ocorrencias: 1,
      precoKg: 44,
      partidaConsumoKg: 0.2,
    })
    expect(r.consumoTotalKg).toBeCloseTo(20.967, 2)
    expect(r.custo).toBeCloseTo(922.57, 1)
  })
  it('Formato (A) da peça aberta 563 × 564 e 3 entradas na SM 2 cores (4 cores + verniz)', () => {
    expect(formatoAbertoDaPeca({ L: 280, A: 1, P: 560, abaColaMm: 1, abaFechamentoMm: 1 })).toEqual({ largura: 563, altura: 564 })
    expect(formatoAbertoDaPeca({ L: 300, A: 200 })).toEqual({ largura: 300, altura: 200 })
    expect(coresDaMaquinaPeloNome('Heidelberg SM 2cores')).toBe(2)
    expect(coresDaMaquinaPeloNome('KBA Rapida 75 6 cores')).toBe(6)
    expect(coresDaMaquinaPeloNome('Roland')).toBeNull()
    expect(entradasDaImpressao(4, 1, 2)).toBe(3)
    expect(entradasDaImpressao(5, 0, 6)).toBe(1)
    expect(entradasDaImpressao(4, 1, null)).toBe(1)
  })
  it('papel digitado sem cadastro vira papel avulso com o preço manual', () => {
    const body: Parameters<typeof aplicarPapelAvulsoDigitado>[0] = { papelDescricao: 'Stora Trambrite HS New 245', precoKg: 8.549 }
    aplicarPapelAvulsoDigitado(body)
    expect(body.precoKgManual).toBe(8.549)
    const cadastrado: Parameters<typeof aplicarPapelAvulsoDigitado>[0] = { papelId: 'x', papelDescricao: 'P', precoKg: 8.549 }
    aplicarPapelAvulsoDigitado(cadastrado)
    expect(cadastrado.precoKgManual).toBeUndefined()
    const semDescricao: Parameters<typeof aplicarPapelAvulsoDigitado>[0] = { precoKg: 4.5 }
    aplicarPapelAvulsoDigitado(semDescricao)
    expect(semDescricao.precoKgManual).toBeUndefined()
  })
})
describe('pré-cálculo 15821 (cartão + micro, 10.000 un)', () => {
  it('crédito de IPI dos dois suportes 157,32 e custo base 9.590,33', () => {
    const credito = creditoIpiDoSuporte(2652.4 + 2748.9, 3)
    expect(credito).toBeCloseTo(157.32, 2)
    expect(custoBaseDoPreco(6625.39 + 3109.82, credito, 0.13)).toBeCloseTo(9590.33, 1)
  })
})
