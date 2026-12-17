import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/prisma', () => ({ prisma: {} }))

import { dimensoesDoTexto, pecasDaMontagem, AJUSTE_CORTE_MICRO_PADRAO_MM } from './editor-calculo.service'
import { gerarFolhas, type TipoPlanoEntrada } from './gerar-folhas'

describe('folha do plano: corte e montagem da tela do plano', () => {
  it('lê o corte em vários formatos', () => {
    expect(dimensoesDoTexto('550X850')).toEqual([550, 850])
    expect(dimensoesDoTexto('700 x 870')).toEqual([700, 870])
    expect(dimensoesDoTexto('263×416')).toEqual([263, 416])
    expect(dimensoesDoTexto('')).toBeNull()
    expect(dimensoesDoTexto(null)).toBeNull()
    expect(dimensoesDoTexto('0x850')).toBeNull()
  })

  it('montagem vira peças por folha', () => {
    expect(pecasDaMontagem('2X2')).toBe(4)
    expect(pecasDaMontagem('2X1')).toBe(2)
    expect(pecasDaMontagem('4')).toBe(4)
    expect(pecasDaMontagem(null)).toBeNull()
    expect(pecasDaMontagem('x')).toBeNull()
  })

  it('micro sai com o próprio formato (corte − ajuste) e a capa com o corte', () => {
    const t: TipoPlanoEntrada = {
      planoId: 'p1', nome: 'TAMPA', tiragem: null, ocorrencias: 1,
      formatoLarguraMm: 263, formatoAlturaMm: 416,
      formatoFolhaLarguraMm: 550, formatoFolhaAlturaMm: 850, aproveitamento: 4,
      capa: { suporteId: 'cartao' },
      impressao: null,
      micro: { suporteId: 'micro', formatoFolhaLarguraMm: 550 - AJUSTE_CORTE_MICRO_PADRAO_MM, formatoFolhaAlturaMm: 850 - AJUSTE_CORTE_MICRO_PADRAO_MM },
      atividades: [],
    }
    const { folhas } = gerarFolhas('CARTUCHO_COMPOSTO', [t])
    const capa = folhas.find((f) => f.papel === 'CAPA')!
    const micro = folhas.find((f) => f.papel === 'MICRO')!
    expect([capa.formatoFolhaLarguraMm, capa.formatoFolhaAlturaMm, capa.aproveitamento]).toEqual([550, 850, 4])
    expect([micro.formatoFolhaLarguraMm, micro.formatoFolhaAlturaMm, micro.aproveitamento]).toEqual([540, 840, 4])
    expect([capa.formatoLarguraMm, capa.formatoAlturaMm]).toEqual([263, 416])
  })
})
