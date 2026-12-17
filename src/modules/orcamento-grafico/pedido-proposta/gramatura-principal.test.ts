import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/prisma', () => ({ prisma: {} }))

import { gramaturaPrincipal } from './encaminhar-orcamento.service'

describe('gramaturaPrincipal', () => {
  it('pedido com várias camadas usa a gramatura do cartão (primeiro número)', () => {
    expect(gramaturaPrincipal('190+240')).toBe(190)
    expect(gramaturaPrincipal('190 + 240 g/m²')).toBe(190)
  })
  it('texto simples e decimal com vírgula', () => {
    expect(gramaturaPrincipal('300')).toBe(300)
    expect(gramaturaPrincipal('250g')).toBe(250)
    expect(gramaturaPrincipal('180,5')).toBe(180.5)
  })
  it('vazio, sem número ou fora da faixa da coluna Decimal(6,2) vira null', () => {
    expect(gramaturaPrincipal(null)).toBeNull()
    expect(gramaturaPrincipal('')).toBeNull()
    expect(gramaturaPrincipal('sem gramatura')).toBeNull()
    expect(gramaturaPrincipal('0')).toBeNull()
    expect(gramaturaPrincipal('190240')).toBeNull()
  })
})
