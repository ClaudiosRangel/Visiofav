import { describe, expect, it } from 'vitest'
import { montarSecoesDoResultado } from './orcamento-grafico-relatorio.service'

// Linhas como na folha do pré-cálculo (orçamento 5.670 / cálculo 15.746).
const resultado = {
  papel: { pesoKg: 9352.26, custo: 62192.53, precoKg: 6.65, folhas: 75000, larguraMm: 540, alturaMm: 920, gramatura: 251 },
  tinta: { custoTotal: 926.15, detalhePorCor: [{ cor: 'Escala', consumoKg: 21.05, custo: 926.15, fixoKg: 0.8, variavelKg: 20.25, precoKg: 44 }] },
  maquinas: { custoTotal: 5131.24, detalhePorEtapa: [{ etapa: 'Impressão — Heidelberg CD 5cores', setupMin: 164, operacaoMin: 536, custo: 5131.24 }] },
  acabamentosCentros: { custoTotal: 2632.13, detalhePorEtapa: [{ etapa: 'Cortadeira (Grande)', setupMin: 15, operacaoMin: 1380, custo: 2632.13 }] },
} as any

describe('seções do relatório com o detalhe do pré-cálculo', () => {
  it('suporte com nome, formato, folhas, kg e R$/kg', () => {
    const { suporte } = montarSecoesDoResultado(resultado, { nome: 'Billerud Board 251', doCadastro: true })
    expect(suporte[0]).toMatchObject({
      item: 'Billerud Board 251', unidade: 'KG', formato: '540 x 920', folhas: 75000,
      variavel: 9352.26, unitario: 6.65, subtotal: 62192.53,
    })
    expect(suporte[0].aviso).toBeUndefined()
  })

  it('avisa quando o papel não é do cadastro', () => {
    const { suporte } = montarSecoesDoResultado(resultado, { nome: null, doCadastro: false })
    expect(suporte[0].item).toBe('Suporte (papel)')
    expect(suporte[0].aviso).toMatch(/sem cadastro/)
  })

  it('tinta: fixo (partida) e variável em kg, unitário R$/kg', () => {
    const { tinta } = montarSecoesDoResultado(resultado)
    expect(tinta[0]).toMatchObject({ item: 'Escala', unidade: 'KG', fixo: 0.8, variavel: 20.25, unitario: 44, subtotal: 926.15 })
  })

  it('matriz/chapas, acondicionamento e materiais do item aparecem nas seções', () => {
    const r = {
      ...resultado,
      itensDiversosDetalhe: [
        { descricao: 'Chapas — Heidelberg CD 5cores (8 un)', valor: 396 },
        { descricao: 'Caixa Padrão (1000 un)', valor: 7700 },
      ],
      materiaisComputados: [{ nome: 'Verniz UV (F100)', quantidade: 111.78, valorUnitario: 57.2, subtotal: 6393.82 }],
      matAcabamento: { custoTotal: 0, itens: [{ nome: 'Verniz UV Total', natureza: 'MATERIAL_KG', fixo: 0, variavel: 0, unitario: 57.2, subtotal: 0 }] },
    }
    const { matrizImpressao, matAcabamento } = montarSecoesDoResultado(r)
    expect(matrizImpressao[0]).toMatchObject({ item: 'Chapas — Heidelberg CD 5cores', unidade: 'PC', variavel: 8, unitario: 49.5, subtotal: 396 })
    expect(matAcabamento.find((l) => l.item === 'Caixa Padrão')).toMatchObject({ unidade: 'UN', variavel: 1000, unitario: 7.7, subtotal: 7700 })
    expect(matAcabamento.find((l) => l.item === 'Verniz UV (F100)')).toMatchObject({ variavel: 111.78, unitario: 57.2, subtotal: 6393.82 })
    // A atividade sem consumo próprio que leva os materiais escolhidos não gera linha (verniz em linha).
    expect(matAcabamento.find((l) => l.item === 'Verniz UV Total')).toBeUndefined()
  })

  it('atividade de material sem consumo e sem material escolhido: linha com aviso', () => {
    const r = {
      ...resultado,
      matAcabamento: { custoTotal: 0, itens: [{ nome: 'Verniz', natureza: 'MATERIAL_KG', fixo: 0, variavel: 0, subtotal: 0 }] },
    }
    const { matAcabamento } = montarSecoesDoResultado(r)
    expect(matAcabamento.find((l) => l.item === 'Verniz')?.aviso).toMatch(/hora de máquina/)
  })

  it('impressão e acabamento: horas e custo-hora', () => {
    const { impressao, acabamento } = montarSecoesDoResultado(resultado)
    expect(impressao[0]).toMatchObject({ unidade: 'H', fixo: 2.73, variavel: 8.93, unitario: 439.82 })
    expect(acabamento[0]).toMatchObject({ unidade: 'H', fixo: 0.25, variavel: 23, unitario: 113.21 })
  })
})
