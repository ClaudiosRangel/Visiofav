import { describe, expect, it } from 'vitest'
import { montarEmpresaPublica, soDigitos, telefoneParaWhatsapp } from './empresa-publica'

describe('empresa-publica', () => {
  it('soDigitos remove máscara do CNPJ', () => {
    expect(soDigitos('23.787.041/0001-75')).toBe('23787041000175')
    expect(soDigitos(null)).toBe('')
  })

  it('telefone vira WhatsApp com DDI 55 quando é número brasileiro', () => {
    expect(telefoneParaWhatsapp('(21) 99999-8888')).toBe('5521999998888')
    expect(telefoneParaWhatsapp('21 3333-4444')).toBe('552133334444')
    expect(telefoneParaWhatsapp('+55 21 99999-8888')).toBe('5521999998888')
  })

  it('telefone curto ou estranho não gera WhatsApp', () => {
    expect(telefoneParaWhatsapp('3333')).toBeNull()
    expect(telefoneParaWhatsapp('')).toBeNull()
    expect(telefoneParaWhatsapp(undefined)).toBeNull()
  })

  it('monta nome fantasia, cnpj e contato; ignora e-mail inválido', () => {
    const e = montarEmpresaPublica({
      razaoSocial: 'CARTON WEGA INDUSTRIA DE EMBALAGENS SA',
      nomeFantasia: 'Carton Wega',
      cnpj: '23.787.041/0001-75',
      telefone: '(21) 3333-4444',
      email: 'comercial@cartonwega.com.br',
    })
    expect(e).toEqual({
      nome: 'Carton Wega',
      cnpj: '23787041000175',
      whatsapp: '552133334444',
      telefone: '(21) 3333-4444',
      email: 'comercial@cartonwega.com.br',
    })
    expect(montarEmpresaPublica({ razaoSocial: 'X Ltda', cnpj: '1', email: 'sem-arroba' }).email).toBeNull()
    expect(montarEmpresaPublica({ razaoSocial: 'X Ltda', cnpj: '1', nomeFantasia: '  ' }).nome).toBe('X Ltda')
  })
})
