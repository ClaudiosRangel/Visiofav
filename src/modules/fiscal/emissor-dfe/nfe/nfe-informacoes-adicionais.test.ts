import { describe, expect, it } from 'vitest'
import { comporInformacoesComplementares, enderecoEmLinha } from './nfe-informacoes-adicionais'

describe('informações complementares da NF-e', () => {
  it('monta na ordem: cobrança // tributos // textos legais // observação', () => {
    const t = comporInformacoesComplementares({
      localCobranca: enderecoEmLinha({ logradouro: 'RUA AUGUSTO PEREIRA FRAGNANI', numero: '456', complemento: 'PAVLH F', bairro: 'NOVA DIVINEIA', cidade: 'Ararangua', uf: 'SC', cep: '88905322' }),
      valorTributos: 177.49,
      mensagens: ['Saida com Suspensao do IPI conforme Art. 29 da Lei 10.637/2002.'],
      observacao: 'A MERCADORIA ESTA SENDO ENTREGUE POR CONTA E ORDEM DO ADQUIRENTE A MAYBEN PHARMACEUTICAL LTDA - CNPJ 31.170.914/0001-24',
    })
    expect(t).toBe(
      'Local de Cobrança RUA AUGUSTO PEREIRA FRAGNANI, 456, PAVLH F, NOVA DIVINEIA, Ararangua, SC, 88905-322 // ' +
        'Valor Total Aproximado dos Impostos da NFe R$177,49 // ' +
        'Saida com Suspensao do IPI conforme Art. 29 da Lei 10.637/2002. // ' +
        'A MERCADORIA ESTA SENDO ENTREGUE POR CONTA E ORDEM DO ADQUIRENTE A MAYBEN PHARMACEUTICAL LTDA - CNPJ 31.170.914/0001-24',
    )
  })

  it('não repete texto que já está na observação nem mensagem duplicada', () => {
    const t = comporInformacoesComplementares({
      valorTributos: 10,
      mensagens: ['SUSPENSÃO DO IPI ART. 29', 'Suspensao do IPI art. 29'],
      observacao: 'Valor aproximado dos tributos R$ 10,00. Suspensão do IPI art. 29',
    })
    expect(t).toBe('Valor aproximado dos tributos R$ 10,00. Suspensão do IPI art. 29')
  })

  it('vazio quando não há nada', () => {
    expect(comporInformacoesComplementares({})).toBeUndefined()
  })
})
