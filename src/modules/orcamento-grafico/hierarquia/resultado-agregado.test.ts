import { describe, expect, it } from 'vitest'
import { agregarResultadoDosPlanos, ehResultadoAgregado } from './resultado-agregado'

const plano = (md: number, ct: number, preco: number, extra: Record<string, unknown> = {}) => ({
  materialDireto: md,
  custoTransformacao: ct,
  servicoExterno: 0,
  custoProducao: md + ct,
  custoTotal: md + ct,
  precoVenda: preco,
  cevPerc: 20,
  papel: { pesoKg: 10, custo: md * 0.8 },
  tinta: { custoTotal: md * 0.2, detalhePorCor: [{ cor: 'Ciano', consumoKg: 1, custo: md * 0.2 }] },
  maquinas: { custoTotal: ct, detalhePorEtapa: [{ etapa: 'Impressão', setupMin: 10, operacaoMin: 20, custo: ct }] },
  acabamentos: { custoTotal: 0, detalhePorAcabamento: [] },
  encaixe: { aproveitamento: 4 },
  ...extra,
})

describe('agregarResultadoDosPlanos', () => {
  it('soma os planos, usa o valor do item e identifica o plano no detalhe', () => {
    const r = agregarResultadoDosPlanos(
      [
        { sequencia: 1, nome: 'Cartão', resultado: plano(1000, 500, 2000) },
        { sequencia: 2, nome: 'Cartão (M)', resultado: plano(300, 100, 500) },
      ],
      2800,
      10000,
    )!
    expect(r.agregadoDosPlanos).toBe(true)
    expect(r.materialDireto).toBe(1300)
    expect(r.custoTransformacao).toBe(600)
    expect(r.custoProducao).toBe(1900)
    expect(r.precoVenda).toBe(2800)
    expect(r.precoUnitario).toBe(0.28)
    expect(r.margemReal).toBe(32.14)
    expect((r.papel as { custo: number }).custo).toBe(1040)
    const etapas = (r.maquinas as { detalhePorEtapa: Array<{ etapa: string }> }).detalhePorEtapa.map((e) => e.etapa)
    expect(etapas).toEqual(['Cartão — Impressão', 'Cartão (M) — Impressão'])
    expect(r.encaixe).toEqual({ aproveitamento: 4 })
    // CM = preço − (MD + CEV) = 2800 − (1300 + 560)
    expect(r.contribuicaoMarginalValor).toBe(940)
  })
  it('um plano só: detalhe sem prefixo; sem valor do item usa a soma dos preços dos planos', () => {
    const r = agregarResultadoDosPlanos([{ sequencia: 1, nome: 'Cartão', resultado: plano(100, 50, 300) }], 0, 100)!
    expect(r.precoVenda).toBe(300)
    expect((r.maquinas as { detalhePorEtapa: Array<{ etapa: string }> }).detalhePorEtapa[0].etapa).toBe('Impressão')
  })
  it('sem resultado em nenhum plano devolve null; marca reconhecida', () => {
    expect(agregarResultadoDosPlanos([{ sequencia: 1, nome: 'X', resultado: null }], 10, 1)).toBeNull()
    expect(ehResultadoAgregado({ agregadoDosPlanos: true })).toBe(true)
    expect(ehResultadoAgregado({ custoProducao: 1 })).toBe(false)
    expect(ehResultadoAgregado(null)).toBe(false)
  })
})
