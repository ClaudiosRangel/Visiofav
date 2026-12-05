import { describe, expect, it } from 'vitest'
import { avaliarSiglas } from './sigla-item.puro'

const produtos = [{ id: 'p1', codigo: '1031676', nome: 'CINTA BURGUER' }]

describe('avaliarSiglas', () => {
  it('item com sigla do cadastro → produto do item', () => {
    const r = avaliarSiglas([{ id: 'i1', sequencia: 1, descricao: 'Cinta', sigla: '1031676' }], produtos)
    expect(r.pendencias).toEqual([])
    expect(r.produtoPorItem.get('i1')?.id).toBe('p1')
  })
  it('item sem sigla → pendência SEM_SIGLA', () => {
    const r = avaliarSiglas([{ id: 'i1', sequencia: 2, descricao: 'Caixa', sigla: '  ' }], produtos)
    expect(r.pendencias).toEqual([{ itemId: 'i1', sequencia: 2, descricao: 'Caixa', sigla: null, problema: 'SEM_SIGLA' }])
  })
  it('sigla que não existe no cadastro → SIGLA_INEXISTENTE', () => {
    const r = avaliarSiglas([{ id: 'i1', sequencia: 1, descricao: null, sigla: 'XYZ' }], produtos)
    expect(r.pendencias[0].problema).toBe('SIGLA_INEXISTENTE')
    expect(r.produtoPorItem.size).toBe(0)
  })
})
