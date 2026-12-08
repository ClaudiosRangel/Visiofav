import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import {
  custoMedioAposEntrada,
  consumirCamadasPeps,
  exigeAprovacao,
  coberturaDias,
  ehEntrada,
  ehSaida,
} from './almox-custo.service'

describe('almox-custo', () => {
  it('custo médio ponderado', () => {
    expect(custoMedioAposEntrada(100, 2, 100, 4)).toBe(3)
    expect(custoMedioAposEntrada(0, 0, 50, 7.5)).toBe(7.5)
    expect(custoMedioAposEntrada(-10, 5, 20, 3)).toBe(3)
  })

  it('PEPS consome da camada mais antiga', () => {
    const r = consumirCamadasPeps(
      [
        { id: 'a', restante: 10, custo: 2 },
        { id: 'b', restante: 10, custo: 4 },
      ],
      15,
      0,
    )
    expect(r.consumos).toEqual([
      { camadaId: 'a', quantidade: 10, custo: 2 },
      { camadaId: 'b', quantidade: 5, custo: 4 },
    ])
    expect(r.valorPeps).toBe(40)
    expect(r.custoPeps).toBeCloseTo(40 / 15, 5)
    expect(r.semCamada).toBe(0)
  })

  it('PEPS valoriza o que não tem camada pelo fallback', () => {
    const r = consumirCamadasPeps([{ id: 'a', restante: 5, custo: 2 }], 8, 3)
    expect(r.semCamada).toBe(3)
    expect(r.valorPeps).toBe(5 * 2 + 3 * 3)
  })

  it('propriedade: PEPS nunca consome mais que as camadas ou a saída', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ restante: fc.integer({ min: 0, max: 500 }), custo: fc.integer({ min: 0, max: 100 }) }), { maxLength: 8 }),
        fc.integer({ min: 1, max: 2000 }),
        (cs, qtd) => {
          const camadas = cs.map((c, i) => ({ id: String(i), ...c }))
          const r = consumirCamadasPeps(camadas, qtd, 1)
          const usado = r.consumos.reduce((s, c) => s + c.quantidade, 0)
          const disponivel = camadas.reduce((s, c) => s + c.restante, 0)
          expect(usado).toBeLessThanOrEqual(Math.min(qtd, disponivel) + 1e-6)
          expect(usado + r.semCamada).toBeCloseTo(qtd, 3)
        },
      ),
    )
  })

  it('aprovação por regra', () => {
    const regra = { modo: 'POR_REGRA' as const, valorMax: 1000, qtdMax: 0 }
    expect(exigeAprovacao(regra, [{ quantidade: 1, valor: 999 }]).exige).toBe(false)
    expect(exigeAprovacao(regra, [{ quantidade: 1, valor: 600 }, { quantidade: 1, valor: 600 }]).exige).toBe(true)
    expect(exigeAprovacao({ modo: 'SEMPRE', valorMax: 0, qtdMax: 0 }, []).exige).toBe(true)
    expect(exigeAprovacao({ modo: 'NUNCA', valorMax: 1, qtdMax: 1 }, [{ quantidade: 99, valor: 99 }]).exige).toBe(false)
    expect(exigeAprovacao({ modo: 'POR_REGRA', valorMax: 0, qtdMax: 10 }, [{ quantidade: 11, valor: 1 }]).exige).toBe(true)
  })

  it('cobertura em dias', () => {
    expect(coberturaDias(300, 300, 30)).toBe(30)
    expect(coberturaDias(100, 0, 30)).toBeNull()
  })

  it('classificação de tipos', () => {
    expect(ehEntrada('ENTRADA_COMPRA')).toBe(true)
    expect(ehSaida('SAIDA_OP')).toBe(true)
    expect(ehEntrada('SAIDA_OP')).toBe(false)
  })
})
