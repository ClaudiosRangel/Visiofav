import { describe, expect, it } from 'vitest'
import { ehAlteracao, MAX_IMAGENS_POR_ENVIO, validarEnvio } from './envio-cliente.motor'

describe('envio-cliente.motor', () => {
  it('aceita observação com texto', () => {
    expect(validarEnvio({ tipo: 'OBSERVACAO', texto: '  Prazo urgente ', nome: ' Ana ', qtdImagens: 0 })).toEqual({
      tipo: 'OBSERVACAO',
      texto: 'Prazo urgente',
      nome: 'Ana',
    })
  })

  it('exige texto em observação e alterações', () => {
    for (const tipo of ['OBSERVACAO', 'ALTERACAO_ARTE', 'ALTERACAO_FACA']) {
      expect(() => validarEnvio({ tipo, texto: '  ', nome: 'Ana', qtdImagens: 2 })).toThrow()
    }
  })

  it('peça piloto aceita só imagens, mas não envio vazio', () => {
    expect(validarEnvio({ tipo: 'PECA_PILOTO', texto: '', nome: 'Ana', qtdImagens: 1 }).tipo).toBe('PECA_PILOTO')
    expect(() => validarEnvio({ tipo: 'PECA_PILOTO', texto: '', nome: 'Ana', qtdImagens: 0 })).toThrow()
  })

  it('limita a 4 imagens por envio', () => {
    expect(validarEnvio({ tipo: 'ALTERACAO_ARTE', texto: 'x', nome: 'Ana', qtdImagens: MAX_IMAGENS_POR_ENVIO }).tipo).toBe('ALTERACAO_ARTE')
    expect(() => validarEnvio({ tipo: 'ALTERACAO_ARTE', texto: 'x', nome: 'Ana', qtdImagens: MAX_IMAGENS_POR_ENVIO + 1 })).toThrow(/4 imagens/)
  })

  it('rejeita tipo desconhecido e nome vazio', () => {
    expect(() => validarEnvio({ tipo: 'OUTRO', texto: 'x', nome: 'Ana', qtdImagens: 0 })).toThrow()
    expect(() => validarEnvio({ tipo: 'OBSERVACAO', texto: 'x', nome: ' ', qtdImagens: 0 })).toThrow()
  })

  it('só alterações de arte/faca devolvem o pedido', () => {
    expect(ehAlteracao('ALTERACAO_ARTE')).toBe(true)
    expect(ehAlteracao('ALTERACAO_FACA')).toBe(true)
    expect(ehAlteracao('OBSERVACAO')).toBe(false)
    expect(ehAlteracao('PECA_PILOTO')).toBe(false)
  })
})
