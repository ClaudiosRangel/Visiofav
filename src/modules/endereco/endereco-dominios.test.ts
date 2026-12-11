import { describe, it, expect } from 'vitest'
import { dentroDaFaixa, atendeParidade, zSituacao } from './endereco-dominios'

describe('dentroDaFaixa', () => {
  it('compara numericamente segmentos com zeros à esquerda', () => {
    expect(dentroDaFaixa('005', 1, 10)).toBe(true)
    expect(dentroDaFaixa('011', 1, 10)).toBe(false)
    expect(dentroDaFaixa('001', 2)).toBe(false)
  })
  it('sem limites aceita tudo; código não numérico é rejeitado quando há limite', () => {
    expect(dentroDaFaixa(null)).toBe(true)
    expect(dentroDaFaixa('ABC', 0, 9)).toBe(false)
  })
})

describe('atendeParidade', () => {
  it('par, ímpar e todos', () => {
    expect(atendeParidade('002', 'PAR')).toBe(true)
    expect(atendeParidade('003', 'PAR')).toBe(false)
    expect(atendeParidade('003', 'IMPAR')).toBe(true)
    expect(atendeParidade('003', 'TODOS')).toBe(true)
  })
})

describe('situações', () => {
  it('aceita Cross-Docking e Stage e recusa valor desconhecido', () => {
    expect(zSituacao.parse('CROSS_DOCKING')).toBe('CROSS_DOCKING')
    expect(zSituacao.parse('STAGE')).toBe('STAGE')
    expect(() => zSituacao.parse('XYZ')).toThrow()
  })
})
