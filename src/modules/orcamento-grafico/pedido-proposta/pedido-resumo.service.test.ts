import { describe, expect, it } from 'vitest'
import { resumirAcabamentos } from './pedido-resumo.service'

describe('resumirAcabamentos', () => {
  it('junta só os marcados, com detalhe, e o texto livre', () => {
    const r = resumirAcabamentos(
      [
        { nome: 'Verniz UV', marcado: true },
        { nome: 'Plastificação', marcado: false },
        { nome: 'Hot stamping', marcado: true, detalhe: 'dourado' },
      ],
      '  colar lateral ',
    )
    expect(r).toBe('Verniz UV, Hot stamping (dourado), colar lateral')
  })

  it('sem nada marcado e sem texto devolve null', () => {
    expect(resumirAcabamentos([{ nome: 'X', marcado: false }], '')).toBeNull()
    expect(resumirAcabamentos(null, null)).toBeNull()
    expect(resumirAcabamentos('lixo', undefined)).toBeNull()
  })

  it('ignora entradas inválidas sem lançar', () => {
    expect(resumirAcabamentos([null, 3, 'x', { nome: 'Ok', marcado: true }], null)).toBe('Ok')
  })
})
