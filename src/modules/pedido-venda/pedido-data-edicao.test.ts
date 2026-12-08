import { describe, expect, it } from 'vitest'
import { dataSeMudou, validarCamposPedido } from './pedido-validacao.service'

describe('edição do pedido: data já gravada não trava o salvar', () => {
  it('data igual à gravada (mesmo vencida) não é validada', () => {
    expect(dataSeMudou('2020-01-10', new Date('2020-01-10T00:00:00.000Z'))).toBeUndefined()
    expect(validarCamposPedido({ dataEntrega: dataSeMudou('2020-01-10', '2020-01-10') })).toEqual([])
  })

  it('data trocada para o passado continua barrada', () => {
    const nova = dataSeMudou('2020-01-09', '2020-01-10')
    expect(nova).toBe('2020-01-09')
    expect(validarCamposPedido({ dataEntrega: nova })[0]?.campo).toBe('dataEntrega')
  })

  it('sem data informada: nada a validar', () => {
    expect(dataSeMudou(undefined, '2020-01-10')).toBeUndefined()
  })
})
