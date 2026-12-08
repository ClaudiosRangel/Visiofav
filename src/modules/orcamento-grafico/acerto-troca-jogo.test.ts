import { describe, expect, it } from 'vitest'
import { acertoTrocaDeJogoMin } from './orcamento-grafico-item.service'

// Heidelberg CD 5 cores na base de referência: acerto = cores × 25 + (jogos − 1) × cores × 16.
const cd5 = { tempoTrocaJogoPorCorMin: 16 }
const quatroCores = [{ nome: 'C' }, { nome: 'M' }, { nome: 'Y' }, { nome: 'K' }]

describe('acerto da troca de jogo de chapa', () => {
  it('1 jogo não soma nada (100 min de 4 cores ficam como estão)', () => {
    expect(acertoTrocaDeJogoMin(cd5, { chapas: { jogos: 1 }, cores: quatroCores })).toBe(0)
    expect(acertoTrocaDeJogoMin(cd5, { chapas: null, cores: quatroCores })).toBe(0)
  })

  it('4 cores, 2 jogos: +64 min (100 → 164, cálculo 14818)', () => {
    expect(acertoTrocaDeJogoMin(cd5, { chapas: { jogos: 2 }, cores: quatroCores })).toBe(64)
  })

  it('4 cores, 3 jogos: +128 min (100 → 228, cálculos 15726/15727)', () => {
    expect(acertoTrocaDeJogoMin(cd5, { chapas: { jogos: 3 }, cores: quatroCores })).toBe(128)
  })

  it('máquina sem tempo de troca cadastrado: nada muda', () => {
    expect(acertoTrocaDeJogoMin({}, { chapas: { jogos: 3 }, cores: quatroCores })).toBe(0)
  })
})
