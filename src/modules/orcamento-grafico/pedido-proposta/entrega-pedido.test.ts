import { describe, expect, it } from 'vitest'
import { enderecoCompleto, normalizarEntregas, textoProgramacaoEntrega } from './entrega-pedido'

describe('entregas programadas', () => {
  it('normaliza, ordena e junta datas repetidas', () => {
    const r = normalizarEntregas([
      { data: '2027-03-26', quantidade: 10000 },
      { data: '2027-01-26', quantidade: 5000 },
      { data: '2027-01-26', quantidade: 5000 },
      { data: '2027-02-30', quantidade: 1 },
      { data: 'x', quantidade: 5 },
      { data: '2027-04-01', quantidade: 0 },
    ])
    expect(r).toEqual([{ data: '2027-01-26', quantidade: 10000 }, { data: '2027-03-26', quantidade: 10000 }])
  })
  it('lixo vira lista vazia', () => {
    expect(normalizarEntregas(null)).toEqual([])
    expect(normalizarEntregas('abc')).toEqual([])
  })
  it('texto da programação', () => {
    expect(textoProgramacaoEntrega([{ data: '2027-01-26', quantidade: 10000 }, { data: '2027-02-26', quantidade: 500 }]))
      .toBe('26/01/2027 - 10.000 un | 26/02/2027 - 500 un')
    expect(textoProgramacaoEntrega([], '2027-01-15')).toBe('15/01/2027')
    expect(textoProgramacaoEntrega([], null)).toBeNull()
  })
  it('endereço completo do cliente', () => {
    expect(enderecoCompleto({
      logradouro: 'AVENIDA JOAQUIM LOURENCO', numero: '124', complemento: 'GALPAO 2', bairro: 'VARGEM DO JOAO PINTO',
      cep: '37644-020', cidade: 'Extrema', uf: 'MG',
    })).toBe('AVENIDA JOAQUIM LOURENCO, 124 GALPAO 2 - VARGEM DO JOAO PINTO - 37644-020 - Extrema - MG')
    expect(enderecoCompleto({})).toBeNull()
    expect(enderecoCompleto(null)).toBeNull()
  })
})
