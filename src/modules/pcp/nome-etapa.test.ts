import { describe, it, expect } from 'vitest'
import { nomeEtapaPelaMaquina } from './nome-etapa'

describe('nomeEtapaPelaMaquina', () => {
  it('guilhotina movida para a Tigger', () => {
    expect(nomeEtapaPelaMaquina('Guilhotina maior (Cartão)', { descricao: 'Guilhotina Tigger' })).toBe('Guilhotina Tigger (Cartão)')
  })
  it('impressão movida para outra máquina mantém prefixo e sufixo', () => {
    expect(
      nomeEtapaPelaMaquina('Impressão - Offset Plana Heidelberg CD 5cores (Cartão)', { descricao: 'CD - 7 CORES + VERNIZ', tipoProcessoCodigo: 'IMPRESSAO' }),
    ).toBe('Impressão - CD - 7 CORES + VERNIZ (Cartão)')
  })
  it('não altera quando a máquina não é da mesma família', () => {
    expect(nomeEtapaPelaMaquina('Guilhotina maior', { descricao: 'Laminadora Nova' })).toBe('Guilhotina maior')
    expect(nomeEtapaPelaMaquina('Laminação maior', { descricao: 'Laminadora Nova' })).toBe('Laminação maior')
  })
  it('sem centro devolve a descrição original', () => {
    expect(nomeEtapaPelaMaquina('Guilhotina maior', null)).toBe('Guilhotina maior')
  })
})
