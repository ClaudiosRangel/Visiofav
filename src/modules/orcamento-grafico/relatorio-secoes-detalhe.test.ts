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

  it('impressão e acabamento: horas e custo-hora', () => {
    const { impressao, acabamento } = montarSecoesDoResultado(resultado)
    expect(impressao[0]).toMatchObject({ unidade: 'H', fixo: 2.73, variavel: 8.93, unitario: 439.82 })
    expect(acabamento[0]).toMatchObject({ unidade: 'H', fixo: 0.25, variavel: 23, unitario: 113.21 })
  })
})
