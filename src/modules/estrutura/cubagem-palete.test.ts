import { describe, it, expect } from 'vitest'
import { resolverCubagemPalete, comCubagemPalete } from './cubagem-palete'

describe('resolverCubagemPalete', () => {
  it('calculada = cubagem da posição dividida pelos paletes', () => {
    const r = resolverCubagemPalete({ modo: 'CALCULADA', manual: 9, cubagem: 5.4, paletesPorPosicao: 2 })
    expect(r).toEqual({ modo: 'CALCULADA', valor: 2.7, calculada: 2.7 })
  })
  it('manual usa o valor digitado e ainda informa a calculada', () => {
    const r = resolverCubagemPalete({ modo: 'MANUAL', manual: 1.9, cubagem: 5.4, paletesPorPosicao: 2 })
    expect(r.valor).toBe(1.9)
    expect(r.calculada).toBe(2.7)
  })
  it('manual vale mesmo sem dimensões; sem base fica null', () => {
    expect(resolverCubagemPalete({ modo: 'MANUAL', manual: 1.5, cubagem: null, paletesPorPosicao: 2 }).valor).toBe(1.5)
    expect(resolverCubagemPalete({ modo: 'CALCULADA', manual: null, cubagem: null, paletesPorPosicao: 2 }).valor).toBeNull()
    expect(resolverCubagemPalete({ modo: 'MANUAL', manual: null, cubagem: 4, paletesPorPosicao: 2 }).valor).toBeNull()
  })
  it('modo desconhecido vira CALCULADA e paletes inválido vira 1', () => {
    const r = resolverCubagemPalete({ modo: 'XYZ', manual: null, cubagem: 3, paletesPorPosicao: 0 })
    expect(r.modo).toBe('CALCULADA')
    expect(r.valor).toBe(3)
  })
  it('converte Decimal (string) do Prisma', () => {
    const e = comCubagemPalete({ cubagemPaleteModo: 'CALCULADA', cubagemPaleteManual: null, cubagem: '4.000000', paletesPorPosicao: 2 })
    expect(e.cubagemPalete.valor).toBe(2)
  })
})
