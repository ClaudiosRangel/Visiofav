import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/prisma', () => ({ prisma: {} }))

import { proximoCodigoDe } from './sigla-acabado.service'

describe('proximoCodigoDe (próxima sigla = maior código numérico + 1)', () => {
  it('soma 1 ao maior código numérico', () => {
    expect(proximoCodigoDe(['10450', '10452', '9999'])).toBe('10453')
  })
  it('compara por valor, não por texto', () => {
    expect(proximoCodigoDe(['999', '1000', '25'])).toBe('1001')
  })
  it('ignora códigos com letras', () => {
    expect(proximoCodigoDe(['CX-99999', '120', 'ABC'])).toBe('121')
  })
  it('mantém zeros à esquerda', () => {
    expect(proximoCodigoDe(['00041', '00007'])).toBe('00042')
    expect(proximoCodigoDe(['00999'])).toBe('01000')
  })
  it('sem código numérico começa em 1', () => {
    expect(proximoCodigoDe([])).toBe('1')
    expect(proximoCodigoDe(['SIGLA'])).toBe('1')
  })
  it('número grande não perde precisão', () => {
    expect(proximoCodigoDe(['9007199254740993'])).toBe('9007199254740994')
  })
})
