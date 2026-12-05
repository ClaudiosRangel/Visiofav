import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/prisma', () => ({ prisma: {} }))

import { coresDoPedido, gramaturaDoPedido, tiragensDoPedido } from './sugestao-item.service'

describe('sugestão do item a partir do Pedido/Proposta', () => {
  it('tiragens: texto com milhar e várias, senão a quantidade', () => {
    expect(tiragensDoPedido('1.000, 2.000;5000', 10)).toEqual([1000, 2000, 5000])
    expect(tiragensDoPedido('1000', null)).toEqual([1000])
    expect(tiragensDoPedido(null, 1000)).toEqual([1000])
    expect(tiragensDoPedido('', 0)).toEqual([])
    expect(tiragensDoPedido('2000, 1000, 2000', null)).toEqual([1000, 2000])
  })

  it('cores NxM do texto de variações', () => {
    expect(coresDoPedido('4x0')).toBe('4x0')
    expect(coresDoPedido('4 X 1 + verniz')).toBe('4x1')
    expect(coresDoPedido('sem cor')).toBeNull()
    expect(coresDoPedido('15x0')).toBeNull()
  })

  it('gramatura do texto', () => {
    expect(gramaturaDoPedido('250')).toBe(250)
    expect(gramaturaDoPedido('250 g/m²')).toBe(250)
    expect(gramaturaDoPedido(null)).toBeNull()
  })
})
