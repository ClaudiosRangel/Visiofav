import { describe, expect, it } from 'vitest'
import { createPedidoVendaSchema } from './pedido-venda.schemas'

const base = {
  clienteId: '11111111-1111-4111-8111-111111111111',
  tabelaPrecoId: '22222222-2222-4222-8222-222222222222',
  itens: [{ produtoId: '33333333-3333-4333-8333-333333333333', quantidade: 1 }],
}

describe('pedido de venda: formato enviado pela tela', () => {
  it('aceita data "AAAA-MM-DD" e modalidade de frete numérica', () => {
    const r = createPedidoVendaSchema.parse({ ...base, dataEntrega: '2026-12-08', modalidadeFrete: 0 })
    expect(r.dataEntrega).toBe('2026-12-08T12:00:00.000Z')
    expect(r.modalidadeFrete).toBe('0')
  })

  it('campos vazios viram não informados', () => {
    const r = createPedidoVendaSchema.parse({
      ...base,
      vendedorId: '',
      condicaoPagId: '',
      transportadoraId: '',
      dataEntrega: '',
      enderecoEntrega: { logradouro: '', numero: '', bairro: '', cidade: '', uf: '', cep: '' },
    })
    expect(r.vendedorId).toBeUndefined()
    expect(r.transportadoraId).toBeUndefined()
    expect(r.dataEntrega).toBeUndefined()
    expect(r.enderecoEntrega).toBeUndefined()
  })

  it('endereço preenchido: CEP com máscara e UF minúscula', () => {
    const r = createPedidoVendaSchema.parse({
      ...base,
      enderecoEntrega: { logradouro: 'Rua Paracatu', numero: '1320', bairro: 'Bandeirantes', cidade: 'Juiz de Fora', uf: 'mg', cep: '36047-040', complemento: '' },
    })
    expect(r.enderecoEntrega).toMatchObject({ uf: 'MG', cep: '36047040' })
  })
})
