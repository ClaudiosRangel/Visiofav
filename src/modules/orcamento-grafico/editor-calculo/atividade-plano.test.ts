import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { aparaCalculada, avisoDeApara, chapasDaImpressao, consumoDoMaterial } from './atividade-plano'

describe('avisoDeApara (como no sistema de referência)', () => {
  it('plano Cartão 559 x 715 numa folha 1000 x 585 → apara 31,7% acima de 25% dá aviso', () => {
    const apara = aparaCalculada(559, 715, 1, 1000, 585)
    expect(apara).toBe(31.68)
    expect(avisoDeApara('Cartão', apara)).toBe(
      'O volume de apara (31,7%) do plano Cartão é superior a 25%. Verifique a possibilidade de alterar o formato original ou usar um formato especial de papel.',
    )
  })
  it('apara 10,72% (cálculo 15821, 3 × 501 x 304 em 575 x 890) não dá aviso; limite configurável', () => {
    const apara = aparaCalculada(501, 304, 3, 575, 890)
    expect(apara).toBe(10.72)
    expect(avisoDeApara('Cartão', apara)).toBeNull()
    expect(avisoDeApara('Cartão', apara, 10)).not.toBeNull()
    expect(avisoDeApara('Cartão', null)).toBeNull()
  })
})

describe('aparaCalculada', () => {
  it('1 − área útil × peças ÷ área da folha', () => {
    // 2 peças de 300x400 numa folha 700x900 → 1 − 240000/630000 = 61,90%
    expect(aparaCalculada(300, 400, 2, 700, 900)).toBe(61.9)
  })
  it('sem dado ou peças maiores que a folha → null', () => {
    expect(aparaCalculada(null, 400, 2, 700, 900)).toBeNull()
    expect(aparaCalculada(300, 400, 0, 700, 900)).toBeNull()
    expect(aparaCalculada(800, 1000, 1, 700, 900)).toBeNull()
  })
  it('fica entre 0 e 100', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2000 }), fc.integer({ min: 1, max: 2000 }), fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 2000 }), fc.integer({ min: 1, max: 2000 }), (l, a, p, fl, fa) => {
          const v = aparaCalculada(l, a, p, fl, fa)
          return v === null || (v >= 0 && v <= 100)
        }),
    )
  })
})

describe('chapasDaImpressao', () => {
  it('padrão = cores × 1 jogo', () => expect(chapasDaImpressao(null, null, 5)).toBe(5))
  it('quantidade × jogos informados', () => expect(chapasDaImpressao(4, 2, 5)).toBe(8))
  it('sem cores e sem quantidade → 0', () => expect(chapasDaImpressao(null, 3, 0)).toBe(0))
})

describe('consumoDoMaterial', () => {
  const base = { nome: 'BOPP', preco: 0.6, coberturaFrente: 100, coberturaVerso: 0 }
  it('M2: folhas × área × cobertura', () => {
    const r = consumoDoMaterial({ ...base, unidade: 'M2' }, 1000, 0.5, 4000)
    expect(r.quantidade).toBe(500)
    expect(r.subtotal).toBe(300)
  })
  it('KG: área × g/m² ÷ 1000; frente e verso somam', () => {
    const r = consumoDoMaterial({ ...base, unidade: 'KG', preco: 20, consumoGM2: 4, coberturaVerso: 100 }, 1000, 0.5, 4000)
    expect(r.quantidade).toBe(4)
    expect(r.subtotal).toBe(80)
  })
  it('KG sem consumo no cadastro e cobertura 0 → 0', () => {
    expect(consumoDoMaterial({ ...base, unidade: 'KG' }, 1000, 0.5, 4000).subtotal).toBe(0)
    expect(consumoDoMaterial({ ...base, unidade: 'M2', coberturaFrente: 0 }, 1000, 0.5, 4000).subtotal).toBe(0)
  })
  it('UN: tiragem × quantidade por unidade', () => {
    expect(consumoDoMaterial({ ...base, unidade: 'UN', preco: 0.1, quantidadePorUnidade: 2 }, 1000, 0.5, 4000).subtotal).toBe(800)
  })
})
