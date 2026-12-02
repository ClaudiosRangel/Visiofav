import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { aparaCalculada, chapasDaImpressao, consumoDoMaterial } from './atividade-plano'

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
