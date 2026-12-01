import { describe, expect, it } from 'vitest'
import { areaImpressaPecaMm2, chapasDeMatriz, normalizarNome, quantidadeVolumes } from './custos-complementares'
import { selecaoRecalculavel, semCopiasDasSelecoes } from './cadastros-graficos/recalculo-selecoes.service'
import { refletirSelecoesNoJson } from './cadastros-graficos/selecao-material-json'
import { aplicarMateriaisComputadosAoResultado } from './calculo-grafico/materiais-computados.service'

describe('custos complementares — paridade cálculo 15654', () => {
  it('matriz: Escala (CMYK em uma linha) + Metálica = 5 chapas', () => {
    expect(chapasDeMatriz([{ nome: 'Escala', tipo: 'CMYK' }, { nome: 'Metálica', tipo: 'PANTONE' }])).toBe(5)
    expect(chapasDeMatriz([{ nome: 'Escala CMYK', tipo: 'CMYK' }, { nome: 'Pantone 01', tipo: 'PANTONE' }, { nome: 'Pantone 02', tipo: 'PANTONE' }])).toBe(6)
    // cores de processo gravadas separadas valem 1 cada
    expect(chapasDeMatriz([{ nome: 'Ciano', tipo: 'CMYK' }, { nome: 'Magenta', tipo: 'CMYK' }])).toBe(2)
    expect(chapasDeMatriz(null)).toBe(0)
  })
  it('caixas: 120.000 ÷ 420 = 286 (arredonda para cima); sem conteúdo = 0', () => {
    expect(quantidadeVolumes(120000, 420)).toBe(286)
    expect(quantidadeVolumes(840, 420)).toBe(2)
    expect(quantidadeVolumes(120000, null)).toBe(0)
    expect(quantidadeVolumes(120000, 0)).toBe(0)
  })
  it('área impressa da peça: cartucho 130×38×145 aba 12/1 = 63.640 mm²; plana = L × A', () => {
    expect(areaImpressaPecaMm2({ L: 130, A: 38, P: 145, abaColaMm: 12, abaFechamentoMm: 1 })).toBe(63640)
    expect(areaImpressaPecaMm2({ L: 900, A: 165 })).toBe(148500)
    expect(areaImpressaPecaMm2({ L: 0, A: 10 })).toBeNull()
  })
  it('tinta do 15654: 120.000 × 0,06364 m² × 1,5 × 0,5 / 353 = 16,2255 kg a 100% (Escala 75% = 12,169 kg)', () => {
    const area = (120000 * 63640) / 1e6
    const kg100 = (1.5 * 0.5 * area) / 353
    expect(kg100).toBeCloseTo(16.2255, 3)
    expect(kg100 * 0.75).toBeCloseTo(12.1691, 3)
  })
  it('material escolhido na atividade não é cobrado 2 vezes quando a tela manda a linha sem a marca de seleção (orçamento 33)', () => {
    const daTela = [
      { materialAcabamentoId: 'bopp', nome: 'BOPP Fosco', computarCusto: true, quantidade: 10011, valorUnitario: 0.605 },
      { materialAcabamentoId: 'manual', nome: 'Fita', computarCusto: true, quantidade: 1, valorUnitario: 2 },
    ]
    const json = refletirSelecoesNoJson(semCopiasDasSelecoes(daTela, ['bopp']), [
      { selecaoId: 's1', materialId: 'bopp', nome: 'BOPP Fosco', valorUnitario: 0.605, consumo: 10011, aplicaNoPreco: true },
    ])
    expect(json.filter((l) => l.nome === 'BOPP Fosco')).toHaveLength(1)
    expect(json.some((l) => l.nome === 'Fita')).toBe(true)
  })
  it('nome normalizado casa acondicionamento × material', () => {
    expect(normalizarNome('  Caixa  Padrão ')).toBe(normalizarNome('caixa padrao'))
  })
  it('seleções refeitas a cada cálculo: cobertura em m², cola em kg e param × tiragem', () => {
    expect(selecaoRecalculavel(1, 'M2')).toBe(true)
    expect(selecaoRecalculavel(1, 'KG')).toBe(false) // verniz sem consumo g/m² no cadastro
    expect(selecaoRecalculavel(1, 'KG', 3)).toBe(true) // com consumo g/m² do cadastro
    expect(selecaoRecalculavel(3, 'KG')).toBe(true)
    expect(selecaoRecalculavel(0, 'UN')).toBe(false)
    expect(selecaoRecalculavel(4, 'UN')).toBe(true)
  })
  it('detalhe dos materiais somados fica no resultado (BOPP 10.011 m² × 0,605)', () => {
    const r = aplicarMateriaisComputadosAoResultado(
      { materialDireto: 100, custoProducao: 200, custoTotal: 200, precoVenda: 400 },
      6056.66,
      [{ nome: 'BOPP Fosco', computarCusto: true, quantidade: 10011, valorUnitario: 0.605 }, { nome: 'Cola', computarCusto: false, quantidade: 5, valorUnitario: 29 }],
    ) as unknown as { materiaisComputados: Array<{ nome: string; subtotal: number }> }
    expect(r.materiaisComputados).toEqual([{ nome: 'BOPP Fosco', quantidade: 10011, valorUnitario: 0.605, subtotal: 6056.66 }])
  })
})
