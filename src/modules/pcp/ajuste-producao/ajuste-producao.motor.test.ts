import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  aplicarAjustes,
  campoPermitido,
  diffPorChave,
  lerValor,
  normalizarValor,
  resolverCampo,
  statusOpPermiteAjuste,
  travaDaEtapa,
  travaDoMaterial,
  valoresIguais,
  AjusteInvalidoError,
} from './ajuste-producao.motor'

const PLANO_ID = '11111111-1111-4111-8111-111111111111'
const SUP_ID = '22222222-2222-4222-8222-222222222222'

function plano() {
  return {
    id: PLANO_ID,
    suporteId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    suporteProducaoId: null as string | null,
    gramatura: 350,
    numCores: 4,
    maquinaId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    formatoLarguraMm: 650,
    formatoAlturaMm: 1225,
    resultadoCalculo: {
      encaixe: { folhasNecessarias: 1000, aproveitamento: 3, layout: { folhaLarguraMm: 650, folhaAlturaMm: 1225 } },
      tinta: { detalhePorCor: [{ cor: 'Pantone 01', consumoKg: 1.5 }] },
      maquinas: { detalhePorEtapa: [{ etapa: 'Impressão', setupMin: 30, operacaoMin: 60 }] },
      acabamentosCentros: { detalhePorEtapa: [{ etapa: 'Guilhotina', setupMin: 5, operacaoMin: 20 }] },
    },
  }
}

const ITEM = { id: 'item-1', quantidade: 4000, descricao: 'Rótulo', resultadoCalculo: null as unknown }

describe('resolverCampo / campoPermitido', () => {
  it('reconhece campos fixos e dinâmicos', () => {
    expect(resolverCampo('gramatura')?.kind).toBe('fixo')
    expect(resolverCampo('tinta:Pantone 01')?.kind).toBe('dinamico')
    expect(resolverCampo('acabamento:Guilhotina')?.kind).toBe('dinamico')
    expect(resolverCampo('inexistente')).toBeNull()
    expect(resolverCampo('tinta:')).toBeNull()
  })

  it('campo de item só no ITEM; folha vai ao plano quando há planos', () => {
    expect(campoPermitido('quantidade', 'ITEM', true)).toBe(true)
    expect(campoPermitido('quantidade', 'PLANO', true)).toBe(false)
    expect(campoPermitido('gramatura', 'PLANO', true)).toBe(true)
    expect(campoPermitido('gramatura', 'ITEM', true)).toBe(false)
    expect(campoPermitido('gramatura', 'ITEM', false)).toBe(true)
    expect(campoPermitido('gramatura', 'PLANO', false)).toBe(false)
    expect(campoPermitido('xyz', 'ITEM', false)).toBe(false)
  })
})

describe('normalizarValor', () => {
  it('rejeita valores inválidos', () => {
    expect(() => normalizarValor('gramatura', 0)).toThrow(AjusteInvalidoError)
    expect(() => normalizarValor('gramatura', 'abc')).toThrow(AjusteInvalidoError)
    expect(() => normalizarValor('suporteProducaoId', 'nao-e-uuid')).toThrow(AjusteInvalidoError)
    expect(() => normalizarValor('descricao', '  ')).toThrow(AjusteInvalidoError)
    expect(() => normalizarValor('acabamento:X', 5)).toThrow(AjusteInvalidoError)
    expect(() => normalizarValor('naoexiste', 1)).toThrow(AjusteInvalidoError)
  })

  it('normaliza valores válidos', () => {
    expect(normalizarValor('gramatura', '300')).toBe(300)
    expect(normalizarValor('numCores', 3.9)).toBe(3)
    expect(normalizarValor('suporteProducaoId', SUP_ID)).toBe(SUP_ID)
    expect(normalizarValor('tinta:Cyan', 2)).toBe(2)
    expect(normalizarValor('tinta:Cyan', null)).toBeNull()
    expect(normalizarValor('acabamento:Guilhotina', { operacaoMin: 10 })).toEqual({ setupMin: 0, operacaoMin: 10 })
  })
})

describe('aplicarAjustes', () => {
  it('não altera os originais (orçamento intocado)', () => {
    const p = plano()
    const antes = JSON.stringify(p)
    aplicarAjustes(ITEM, [p], [
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'gramatura', valorProducao: 300 },
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'folhas', valorProducao: 1200 },
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'tinta:Pantone 01', valorProducao: 9 },
    ])
    expect(JSON.stringify(p)).toBe(antes)
  })

  it('aplica campos fixos e do resultado no plano', () => {
    const v = aplicarAjustes(ITEM, [plano()], [
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'suporteProducaoId', valorProducao: SUP_ID },
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'folhas', valorProducao: 1200 },
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'folhaLarguraMm', valorProducao: 700 },
    ])
    expect(v.planos[0].suporteProducaoId).toBe(SUP_ID)
    expect(lerValor('folhas', 'plano', v.planos[0])).toBe(1200)
    expect(lerValor('folhaLarguraMm', 'plano', v.planos[0])).toBe(700)
  })

  it('inclui, altera e remove linhas dinâmicas', () => {
    const v = aplicarAjustes(ITEM, [plano()], [
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'tinta:pantone 01', valorProducao: 2.5 },
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'tinta:Cyan', valorProducao: 0.8 },
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'acabamento:Guilhotina', valorProducao: null },
      { escopo: 'PLANO', alvoId: PLANO_ID, campo: 'acabamento:Laminação', valorProducao: { setupMin: 10, operacaoMin: 40 } },
    ])
    const r = v.planos[0].resultadoCalculo as any
    expect(r.tinta.detalhePorCor).toEqual([
      { cor: 'Pantone 01', consumoKg: 2.5 },
      { cor: 'Cyan', consumoKg: 0.8 },
    ])
    expect(r.acabamentosCentros.detalhePorEtapa).toEqual([{ etapa: 'Laminação', setupMin: 10, operacaoMin: 40 }])
  })

  it('campo do plano sem planos vai para o item (formato de corte)', () => {
    const v = aplicarAjustes({ ...ITEM, formatoCorteLarguraMm: 500 }, [], [
      { escopo: 'ITEM', alvoId: '', campo: 'formatoLarguraMm', valorProducao: 600 },
      { escopo: 'ITEM', alvoId: '', campo: 'quantidade', valorProducao: 5000 },
    ])
    expect(v.item.formatoCorteLarguraMm).toBe(600)
    expect(v.item.quantidade).toBe(5000)
  })

  it('ajuste de plano inexistente é ignorado', () => {
    const v = aplicarAjustes(ITEM, [plano()], [{ escopo: 'PLANO', alvoId: 'outro', campo: 'gramatura', valorProducao: 1 }])
    expect(v.planos[0].gramatura).toBe(350)
  })

  it('sem ajustes devolve valores idênticos aos orçados (propriedade)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100000 }), fc.integer({ min: 1, max: 600 }), (folhas, gram) => {
        const p = plano()
        p.gramatura = gram
        ;(p.resultadoCalculo.encaixe as any).folhasNecessarias = folhas
        const v = aplicarAjustes(ITEM, [p], [])
        return valoresIguais(v.planos[0], p)
      }),
    )
  })
})

describe('lerValor (valor orçado)', () => {
  it('lê o orçado e devolve null para linha dinâmica inexistente', () => {
    const p = plano()
    expect(lerValor('gramatura', 'plano', p)).toBe(350)
    expect(lerValor('suporteProducaoId', 'plano', p)).toBe(p.suporteId)
    expect(lerValor('tinta:Pantone 01', 'plano', p)).toBe(1.5)
    expect(lerValor('tinta:Magenta', 'plano', p)).toBeNull()
    expect(lerValor('impressao:Impressão', 'plano', p)).toEqual({ setupMin: 30, operacaoMin: 60 })
  })
})

describe('diffPorChave', () => {
  const chave = (x: { k: string }) => x.k
  const iguais = (a: { k: string; v: number }, b: { k: string; v: number }) => a.v === b.v

  it('separa adicionados, removidos e alterados, tratando chaves repetidas', () => {
    const antes = [{ k: 'a', v: 1 }, { k: 'b', v: 2 }, { k: 'b', v: 3 }]
    const depois = [{ k: 'a', v: 9 }, { k: 'b', v: 2 }, { k: 'c', v: 5 }]
    const d = diffPorChave(antes, depois, chave, iguais)
    expect(d.alterados.map((x) => x.chave)).toEqual(['a#1'])
    expect(d.adicionados.map((x) => x.chave)).toEqual(['c#1'])
    expect(d.removidos.map((x) => x.chave)).toEqual(['b#2'])
  })

  it('listas iguais não geram diferença (propriedade)', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ k: fc.constantFrom('a', 'b', 'c'), v: fc.integer() })), (l) => {
        const d = diffPorChave(l, l, chave, iguais)
        return d.adicionados.length + d.removidos.length + d.alterados.length === 0
      }),
    )
  })
})

describe('travas', () => {
  it('etapa', () => {
    expect(travaDaEtapa({ status: 'PENDENTE', temApontamento: false, desmembrada: false })).toBe('LIVRE')
    expect(travaDaEtapa({ status: 'EM_ANDAMENTO', temApontamento: false, desmembrada: false })).toBe('SO_TEMPOS')
    expect(travaDaEtapa({ status: 'PENDENTE', temApontamento: true, desmembrada: false })).toBe('SO_TEMPOS')
    expect(travaDaEtapa({ status: 'PENDENTE', temApontamento: false, desmembrada: true })).toBe('SO_TEMPOS')
    expect(travaDaEtapa({ status: 'CONCLUIDA', temApontamento: true, desmembrada: false })).toBe('TRAVADA')
  })

  it('material', () => {
    expect(travaDoMaterial({ liberada: 0, consumida: 0 })).toBe('LIVRE')
    expect(travaDoMaterial({ liberada: 10, consumida: 0 })).toBe('SO_AUMENTO')
    expect(travaDoMaterial({ liberada: 10, consumida: 1 })).toBe('TRAVADO')
  })

  it('status da OP', () => {
    expect(statusOpPermiteAjuste('EM_PRODUCAO')).toBe(true)
    expect(statusOpPermiteAjuste('CONCLUIDA')).toBe(false)
    expect(statusOpPermiteAjuste('CANCELADA')).toBe(false)
  })
})
