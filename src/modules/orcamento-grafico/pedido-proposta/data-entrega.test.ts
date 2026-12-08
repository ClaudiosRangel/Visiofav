import { describe, expect, it } from 'vitest'
import {
  dataEntregaParaTexto, DataEntregaError, formatarDataEntrega, hojeBrasilia, parseDataEntrega, validarDataEntregaFutura,
} from './data-entrega'

describe('data-entrega', () => {
  it('parse: vazio vira null e data válida vira meio-dia UTC', () => {
    expect(parseDataEntrega('')).toBeNull()
    expect(parseDataEntrega(null)).toBeNull()
    expect(parseDataEntrega('2026-12-24')?.toISOString()).toBe('2026-12-24T12:00:00.000Z')
  })

  it('parse: rejeita formato e dia inexistente', () => {
    expect(() => parseDataEntrega('24/12/2026')).toThrow(DataEntregaError)
    expect(() => parseDataEntrega('2026-02-30')).toThrow(DataEntregaError)
    expect(() => parseDataEntrega('2026-13-01')).toThrow(DataEntregaError)
  })

  it('hoje usa a data civil de Brasília (UTC-3)', () => {
    expect(hojeBrasilia(new Date('2026-12-02T01:00:00Z'))).toBe('2026-12-01')
    expect(hojeBrasilia(new Date('2026-12-02T12:00:00Z'))).toBe('2026-12-02')
  })

  it('não aceita data no passado, mas aceita hoje e futuro', () => {
    const agora = new Date('2026-12-02T15:00:00Z')
    expect(() => validarDataEntregaFutura('2026-12-01', agora)).toThrow(/anterior a hoje/)
    expect(() => validarDataEntregaFutura('2026-12-02', agora)).not.toThrow()
    expect(() => validarDataEntregaFutura('2027-01-10', agora)).not.toThrow()
    expect(() => validarDataEntregaFutura(null, agora)).not.toThrow()
  })

  it('formatação para a tela', () => {
    expect(dataEntregaParaTexto(new Date('2026-12-24T12:00:00Z'))).toBe('2026-12-24')
    expect(formatarDataEntrega('2026-12-24T12:00:00.000Z')).toBe('24/12/2026')
    expect(formatarDataEntrega(null)).toBeNull()
  })
})
