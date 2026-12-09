import { describe, it, expect, vi } from 'vitest'

vi.mock('../../lib/prisma', () => ({ prisma: {} }))

import { camposPdfDosItens, coresDoItem, descricaoCompleta, formatoDoItem, type ItemProposta } from './proposta-dados.service'

function item(over: Partial<ItemProposta> = {}): ItemProposta {
  const base = {
    sequencia: 1, produto: 'Cartuchos', descricao: 'Envelope Protege Fogão', formatoFinal: '290x1x300 mm',
    especificacoes: 'Cartucho em Billerud Board 229 g/m2, 4x0 cores', acabamentos: ['Verniz Base Água Total Frente'], calculo: 15129,
  }
  const b = { ...base, ...over }
  return { ...b, descricaoCompleta: descricaoCompleta(b), tiragens: [{ quantidade: 100000, precoUnitario: 0.8, precoTotal: 80000 }], ...over }
}

describe('textos da proposta', () => {
  it('descrição completa no padrão da proposta ao cliente', () => {
    expect(item().descricaoCompleta).toBe(
      'Cartuchos Envelope Protege Fogão, Form. 290x1x300 mm, Cartucho em Billerud Board 229 g/m2, 4x0 cores, Verniz Base Água Total Frente - Cálculo 15.129')
  })
  it('formato pelas medidas do item', () => {
    expect(formatoDoItem({ comprimentoMm: 57, larguraMm: 32, alturaMm: 82 })).toBe('57x32x82 mm')
    expect(formatoDoItem({ formatoFinalLarguraMm: 660, formatoFinalAlturaMm: 960 })).toBe('660x960 mm')
    expect(formatoDoItem({})).toBeNull()
  })
  it('cores frente x verso', () => {
    expect(coresDoItem(5, [])).toBe('5x0 cores')
    expect(coresDoItem(3, [{ lado: 'FRENTE' }, { lado: 'FRENTE' }, { lado: 'VERSO' }])).toBe('2x1 cores')
    expect(coresDoItem(0, [])).toBeNull()
  })
})

describe('camposPdfDosItens', () => {
  it('sem itens mantém o layout antigo (só a condição de pagamento)', () => {
    expect(camposPdfDosItens({ itens: [], valorTotal: null }, { prazoPagamento: '30/60' })).toEqual({ condicaoPagamento: '30/60' })
  })
  it('1 item: bloco do produto + tabela por tiragem, com o cálculo no cabeçalho', () => {
    const it = item({ tiragens: [{ quantidade: 70000, precoUnitario: 0.298, precoTotal: 20860 }, { quantidade: 100000, precoUnitario: 0.245, precoTotal: 24500 }] })
    const c = camposPdfDosItens({ itens: [it], valorTotal: 20860 }, {}) as any
    expect(c.itens).toBeNull()
    expect(c.variacoes).toHaveLength(2)
    expect(c.numeroCalcgraf).toBe(15129)
    expect(c.precoVenda).toBe(20860)
  })
  it('vários itens: uma linha por tiragem com a descrição completa', () => {
    const a = item()
    const b = item({ sequencia: 2, descricao: 'Papel Manteiga', calculo: 15130, tiragens: [{ quantidade: 10000, precoUnitario: 1.27, precoTotal: 12700 }] })
    const c = camposPdfDosItens({ itens: [a, b], valorTotal: 92700 }, {}) as any
    expect(c.itens).toHaveLength(2)
    expect(c.itens[1].descricao).toContain('Cálculo 15.130')
    expect(c.precoVenda).toBe(92700)
  })
})
