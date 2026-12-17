import { describe, expect, it } from 'vitest'
import { consolidarSecoes, descritivoDaFolha, type RelatorioPlanoBloco } from './orcamento-grafico-relatorio.service'
import { gerarRelatorioPdf, pesoSuportesKg } from './orcamento-grafico-relatorio-pdf.service'

const bloco = (nome: string, extra: Partial<RelatorioPlanoBloco>): RelatorioPlanoBloco => ({
  sequencia: 1, nome, custoSuporte: 0, custoImpressao: 0, custoAcabamento: 0, ...extra,
})

describe('relatório consolidado (todos os planos juntos)', () => {
  it('soma a mesma tinta e a mesma impressão dos planos e mantém o suporte por plano', () => {
    const tampa = bloco('TAMPA', {
      corte: '550 x 850', folhas: 8400,
      suporte: [{ item: 'Stora Enzo 191', unidade: 'KG', fixo: 0, variavel: 750, unitario: 6.65, subtotal: 4987.5 }],
      tinta: [{ item: 'Escala CMYK', unidade: 'KG', fixo: 0.8, variavel: 4, unitario: 44, subtotal: 211.2 }],
      impressao: [{ item: 'Impressão — Heidelberg CD', unidade: 'H', fixo: 1, variavel: 1.4, unitario: 440, subtotal: 1056 }],
    })
    const caixa = bloco('CAIXA', {
      corte: '700 x 870', folhas: 15900,
      suporte: [{ item: 'Stora Enzo 191', unidade: 'KG', fixo: 0, variavel: 1649, unitario: 6.65, subtotal: 10965.85 }],
      tinta: [{ item: 'Escala CMYK', unidade: 'KG', fixo: 0.8, variavel: 9.2, unitario: 44, subtotal: 440 }],
      impressao: [{ item: 'Impressão — Heidelberg CD', unidade: 'H', fixo: 1, variavel: 2.5, unitario: 440, subtotal: 1540 }],
    })
    const s = consolidarSecoes([tampa, caixa])
    expect(s.suporte.map((l) => [l.formato, l.folhas])).toEqual([['550 x 850', 8400], ['700 x 870', 15900]])
    expect(s.tinta).toHaveLength(1)
    expect(s.tinta[0]).toMatchObject({ fixo: 1.6, variavel: 13.2, subtotal: 651.2 })
    expect(s.impressao[0].item).toBe('Impressão — Heidelberg CD (TAMPA, CAIXA)')
    expect(s.impressao[0].subtotal).toBe(2596)
  })

  it('descritivo da folha: repetição, corte, tiragem líquida e quebra', () => {
    const d = descritivoDaFolha(
      {
        ocorrencias: 1, formatoLarguraMm: 263, formatoAlturaMm: 416, formatoFolhaLarguraMm: 550, formatoFolhaAlturaMm: 850,
        aproveitamento: 4, impressao: [{ cores: '4X0', maquinaId: 'm1' }], opcoes: {},
      },
      { papel: { folhas: 8400 }, impressaoCalculada: { tiragem: 30000, producaoHora: 5500 }, encaixe: { percentAproveitamentoFolha: 93.6 } },
      new Map([['m1', 'Heidelberg CD 5cores']]),
    )
    expect(d).toMatchObject({
      cores: '4X0', formato: '263 x 416', repeticao: '2x2', corte: '550 x 850', aprovacao: '4', tiragem: 7500,
      maquina: 'Heidelberg CD 5cores', producaoHora: 5500, quebraPerc: 12, aparaPerc: 6.4, folhas: 8400,
    })
  })

  it('peso de suporte para o preço por kg soma os kg de todos os planos', () => {
    const kg = pesoSuportesKg({
      suporte: [],
      planos: [
        bloco('TAMPA', { suporte: [{ item: 'A', unidade: 'KG', fixo: 0, variavel: 750.06, subtotal: 1 }] }),
        bloco('CAIXA', { suporte: [{ item: 'B', unidade: 'KG', fixo: 0, variavel: 1649.47, subtotal: 1 }] }),
      ],
    })
    expect(kg).toBe(2399.53)
  })

  it('gera o PDF no novo layout', async () => {
    const pdf = await gerarRelatorioPdf({
      cabecalho: { data: '17/12/2026', numero: '60', quantidade: 30000, cliente: 'Cliente', empresa: 'Empresa' },
      suporte: [], matrizImpressao: [], tinta: [], matAcabamento: [], impressao: [], acabamento: [], acabamentosInformativos: [],
      custoProducao: { materialDireto: 1, custoTransformacao: 1, servicoExterno: 0, custoProducao: 2, encargoFinanceiro: 0, total: 2 },
      cev: { icms: 3, juros: 2.33, pisCofins: 9.25, comissoes: 3, totalPerc: 17.58 },
      margens: [{ markupPerc: 10, margemValor: 1, cmPerc: 20, cmValor: 2, precoUnitario: 3.88, precoTotal: 116549, selecionada: true }],
      planos: [bloco('TAMPA', { cores: '4X0', corte: '550 x 850', suporte: [{ item: 'Stora Enzo 191', unidade: 'KG', subtotal: 10 }] })],
    })
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
  })
})
