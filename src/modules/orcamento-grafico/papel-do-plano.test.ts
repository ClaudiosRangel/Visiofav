import { describe, expect, it } from 'vitest'
import { escolherPapelDoSuporte, type PapelCandidato } from './papel-do-plano'

const p = (id: string, descricao: string, precoKg = 7.5): PapelCandidato => ({ id, descricao, gramatura: 251, precoKg })

describe('papel do cadastro pelo suporte + gramatura', () => {
  it('um único papel na gramatura → ele', () => {
    expect(escolherPapelDoSuporte([p('a', 'Billerud Board 251 Bobina de 920')])?.id).toBe('a')
  })

  it('bobina cuja largura é um lado da folha', () => {
    const lista = [p('a', 'Billerud Board 224 Bobina de 950', 7.502), p('b', 'Billerud Board 224 Bobina de 920', 7.502), p('c', 'Billerud Board 224', 7.45)]
    expect(escolherPapelDoSuporte(lista, { largura: 540, altura: 920 })?.id).toBe('b')
  })

  it('sem bobina compatível → o papel genérico da gramatura', () => {
    const lista = [p('a', 'Billerud Board 224 Bobina de 950', 7.502), p('c', 'Billerud Board 224', 7.45)]
    expect(escolherPapelDoSuporte(lista, { largura: 540, altura: 700 })?.id).toBe('c')
  })

  it('várias bobinas sem genérico e preços diferentes → nenhum (não inventa)', () => {
    const lista = [p('a', 'X 224 Bobina de 950', 7.502), p('b', 'X 224 Bobina de 980', 7.45)]
    expect(escolherPapelDoSuporte(lista, { largura: 540, altura: 700 })).toBeNull()
  })

  it('várias opções com o mesmo preço → a primeira por nome (custo igual)', () => {
    const lista = [p('b', 'X 224 Bobina de 980'), p('a', 'X 224 Bobina de 950')]
    expect(escolherPapelDoSuporte(lista)?.id).toBe('a')
  })

  it('lista vazia → nenhum', () => {
    expect(escolherPapelDoSuporte([])).toBeNull()
  })
})
