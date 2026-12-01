import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { folhasPorHoraDeMetros, producaoPorFaixa } from './producao-maquina'

const AFT70 = [
  { tiragem: 5000, producaoHora: 7000 }, { tiragem: 15000, producaoHora: 13000 }, { tiragem: 30000, producaoHora: 20000 },
  { tiragem: 90000, producaoHora: 27000 }, { tiragem: 200000, producaoHora: 40000 }, { tiragem: 450000, producaoHora: 60000 },
]
const CD5 = [
  { tiragem: 8000, producaoHora: 5500 }, { tiragem: 15000, producaoHora: 6000 }, { tiragem: 25000, producaoHora: 6800 },
  { tiragem: 50000, producaoHora: 7800 }, { tiragem: 70000, producaoHora: 8400 },
]

describe('produção por faixa de tiragem (valores reais do Calcgraf)', () => {
  it('AFT70 com 120.000 peças = 30.545,45/h (cálculo 15654: 3h56)', () => {
    expect(producaoPorFaixa(AFT70, 120000)).toBe(30545.45)
  })
  it('Heidelberg CD 5 cores: 10.000 folhas = 5.642,86; 20.000 = 6.400; abaixo da 1ª e acima da última', () => {
    expect(producaoPorFaixa(CD5, 10000)).toBe(5642.86)
    expect(producaoPorFaixa(CD5, 20000)).toBe(6400)
    expect(producaoPorFaixa(CD5, 6666)).toBe(5500)
    expect(producaoPorFaixa(CD5, 150000)).toBe(8400)
  })
  it('sem faixas = null', () => {
    expect(producaoPorFaixa([], 1000)).toBeNull()
  })
  it('resultado sempre entre o menor e o maior valor das faixas', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 1_000_000 }), (t) => {
      const v = producaoPorFaixa(AFT70, t)!
      return v >= 7000 && v <= 60000
    }))
  })
})

describe('cortadeira em metros por hora', () => {
  it('3.000 m/h com folha de 710 mm = 4.225 folhas/h → 30.000 folhas em 7,1 h', () => {
    const fph = folhasPorHoraDeMetros(3000, 710)!
    expect(30000 / fph).toBeCloseTo(7.1, 6)
  })
  it('sem comprimento não converte', () => {
    expect(folhasPorHoraDeMetros(3000, null)).toBeNull()
    expect(folhasPorHoraDeMetros(0, 710)).toBeNull()
  })
})
