import { describe, expect, it } from 'vitest'
import { camposAlterados, fotoDaFicha } from './ficha-master-log.service'

describe('fotoDaFicha', () => {
  it('nao guarda o binario da faca, so uma marca', () => {
    const f = fotoDaFicha({ rascunho: { cartao: 'X' }, numeroMatriz: '12', siglaAcabado: 'CX1', imagemFaca: 'data:image/png;base64,AAAA' })
    expect(f.faca).toMatch(/^imagem [0-9a-f]{10}$/)
    expect(JSON.stringify(f)).not.toContain('base64')
    expect(fotoDaFicha({}).faca).toBeNull()
  })
})

describe('camposAlterados', () => {
  it('lista so o que mudou, com rotulo', () => {
    const a = fotoDaFicha({ rascunho: { cartao: 'Duplex', gramatura: '300' }, siglaAcabado: 'A1' })
    const d = fotoDaFicha({ rascunho: { cartao: 'Triplex', gramatura: '300' }, siglaAcabado: 'A2' })
    expect(camposAlterados(a, d)).toEqual([
      { campo: 'Sigla Acabado', antes: 'A1', depois: 'A2' },
      { campo: 'Cartão', antes: 'Duplex', depois: 'Triplex' },
    ])
  })
  it('faca inserida, trocada e retirada', () => {
    const sem = fotoDaFicha({})
    const com1 = fotoDaFicha({ imagemFaca: 'a' })
    const com2 = fotoDaFicha({ imagemFaca: 'b' })
    expect(camposAlterados(sem, com1)[0]).toMatchObject({ campo: 'Imagem da faca', depois: 'imagem inserida' })
    expect(camposAlterados(com1, com2)[0]).toMatchObject({ depois: 'imagem trocada' })
    expect(camposAlterados(com1, sem)[0]).toMatchObject({ depois: 'retirada' })
  })
  it('aceita o formato antigo do PCP ({ rascunho, numeroMatriz })', () => {
    expect(camposAlterados({ rascunho: { acabamentos: 'Verniz' }, numeroMatriz: '1' }, { rascunho: { acabamentos: 'Laminação' }, numeroMatriz: '1' })).toEqual([
      { campo: 'Acabamentos', antes: 'Verniz', depois: 'Laminação' },
    ])
  })
})
