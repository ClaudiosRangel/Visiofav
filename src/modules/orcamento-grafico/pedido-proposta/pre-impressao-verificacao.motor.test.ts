import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { lerVerificacao, sugerirVerificacao, validarVerificacao, SITUACOES_VERIFICADAS } from './pre-impressao-verificacao.motor'

describe('sugerirVerificacao', () => {
  it('traduz as respostas do pedido', () => {
    expect(sugerirVerificacao('NOVA', 'CRIAR')).toEqual({ faca: 'NOVA', arte: 'NOVA' })
    expect(sugerirVerificacao('EXISTENTE', 'EXISTENTE_SEM_ALTERACAO')).toEqual({ faca: 'EXISTENTE', arte: 'EXISTENTE' })
    expect(sugerirVerificacao('EXISTENTE', 'EXISTENTE_COM_ALTERACAO')).toEqual({ faca: 'EXISTENTE', arte: 'ALTERACAO' })
    expect(sugerirVerificacao(null, 'CLIENTE_ENVIA')).toEqual({ faca: null, arte: 'NOVA' })
    expect(sugerirVerificacao('NAO_INFORMADA', 'NAO_INFORMADA')).toEqual({ faca: null, arte: null })
  })
})

describe('validarVerificacao', () => {
  it('aceita as tres situacoes e limpa a observacao', () => {
    expect(validarVerificacao({ faca: 'NOVA', arte: 'EXISTENTE', observacao: '  ok  ' })).toEqual({ faca: 'NOVA', arte: 'EXISTENTE', observacao: 'ok' })
    expect(validarVerificacao({ faca: 'ALTERACAO', arte: 'ALTERACAO' }).observacao).toBeNull()
  })
  it('recusa faca ou arte ausente ou invalida', () => {
    expect(() => validarVerificacao({ arte: 'NOVA' })).toThrow(/faca/)
    expect(() => validarVerificacao({ faca: 'NOVA', arte: 'X' })).toThrow(/arte/)
    expect(() => validarVerificacao(null)).toThrow()
  })
  it('propriedade: so as combinacoes validas sao lidas de volta', () => {
    fc.assert(
      fc.property(fc.oneof(fc.constantFrom(...SITUACOES_VERIFICADAS), fc.string()), fc.oneof(fc.constantFrom(...SITUACOES_VERIFICADAS), fc.string()), (faca, arte) => {
        const v = lerVerificacao({ faca, arte })
        const validas = (SITUACOES_VERIFICADAS as string[]).includes(faca) && (SITUACOES_VERIFICADAS as string[]).includes(arte)
        expect(v !== null).toBe(validas)
      }),
    )
  })
})
