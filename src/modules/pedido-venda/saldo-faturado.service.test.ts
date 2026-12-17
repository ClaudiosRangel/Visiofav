import { describe, it, expect, vi } from 'vitest'

vi.mock('../../lib/prisma', () => ({ prisma: {} }))

import { distribuirDevolucao } from './saldo-faturado.service'
import { separarValoresDoItem } from '../fiscal/integracao/venda-fiscal.service'

describe('distribuirDevolucao', () => {
  it('devolve no primeiro item com saldo e transborda para o próximo', () => {
    expect(distribuirDevolucao([{ id: 'a', faturado: 3 }, { id: 'b', faturado: 5 }], 6)).toEqual([
      { id: 'a', devolver: 3 },
      { id: 'b', devolver: 3 },
    ])
  })
  it('nunca devolve mais que o faturado', () => {
    expect(distribuirDevolucao([{ id: 'a', faturado: 2 }], 10)).toEqual([{ id: 'a', devolver: 2 }])
  })
  it('sem faturado não devolve', () => {
    expect(distribuirDevolucao([{ id: 'a', faturado: 0 }], 4)).toEqual([])
  })
})

describe('separarValoresDoItem (vProd = qCom × vUnCom)', () => {
  it('separa frete e seguro do valor do produto', () => {
    expect(separarValoresDoItem({ quantidade: 10, precoFinal: 2.5, valorTotal: 37, frete: 10, seguro: 2, outrasDespesas: 0 })).toEqual({
      vProd: 25,
      vFrete: 10,
      vSeg: 2,
      vOutro: 0,
    })
  })
  it('sem acessórios informados, diferença vai para outras despesas', () => {
    expect(separarValoresDoItem({ quantidade: 4, precoFinal: 10, valorTotal: 45 })).toEqual({ vProd: 40, vFrete: 0, vSeg: 0, vOutro: 5 })
  })
  it('item simples não ganha acessório', () => {
    expect(separarValoresDoItem({ quantidade: 3, precoFinal: 1.3333, valorTotal: 4 })).toEqual({ vProd: 4, vFrete: 0, vSeg: 0, vOutro: 0 })
  })
})
