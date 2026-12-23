import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/prisma', () => ({ prisma: {} }))

import { CONFIG_DEFAULT_EMBUTIDA } from '../template-proposta.service'
import type { ParamsPropostaPdf } from '../orcamento-grafico-proposta-pdf.service'
import { hashDaTabela, montarBlocosIniciais, tabelaDeValores } from './proposta-editada.blocos'
import { renderizarBlocosPdf } from './proposta-editada.pdf'
import { aplicarTabelaTravada } from './proposta-editada.service'
import type { BlocoProposta } from './proposta-editada.types'

function params(): ParamsPropostaPdf {
  return {
    orcamento: {
      numero: 66, versao: 1, tipoEmbalagem: 'Cartuchos', numCores: 6, quantidade: 1000,
      criadoEm: new Date('2026-12-23T12:00:00Z'), numeroCalcgraf: 7990, descricao: 'Caixa Chocotones',
      formatoFinal: '35x35x15 mm', acabamentos: [{ tipo: 'Relevo' }, { tipo: 'Verniz BA Brilho' }],
      variacoes: [
        { quantidade: 1000, precoUnitario: 4.14391, precoTotal: 4143.91 },
        { quantidade: 2000, precoUnitario: 2.135, precoTotal: 4270.89 },
      ],
      condicaoPagamento: '21 DDD', vendedorNome: 'Eduardo', programacaoEntrega: '31/12/2026 - 1.000 un',
    },
    cliente: { nome: 'Nestle Brasil Ltda.', email: 'a@b.com' },
    empresa: { razaoSocial: 'Carton Wega Industria de Embalagens SA' },
    config: CONFIG_DEFAULT_EMBUTIDA,
  }
}

describe('proposta editada', () => {
  it('monta os blocos iniciais com os dados do orçamento e uma única tabela', () => {
    const blocos = montarBlocosIniciais(params(), false)
    const tabelas = blocos.filter((b) => b.tipo === 'TABELA_VALORES')
    expect(tabelas).toHaveLength(1)
    expect(tabelas[0].tabela?.linhas).toHaveLength(2)
    expect(tabelas[0].tabela?.linhas[0]).toEqual(['1.000', expect.stringContaining('4,14'), expect.stringContaining('4.143,91')])
    const produto = blocos.find((b) => b.nome === 'Dados do produto')
    expect(produto?.campos?.map((c) => c.rotulo)).toContain('Descrição:')
    expect(blocos.find((b) => b.tipo === 'LOGO')?.visivel).toBe(false)
    expect(new Set(blocos.map((b) => b.id)).size).toBe(blocos.length)
  })

  it('restaura os valores da tabela mesmo que o cliente tente alterá-los', () => {
    const p = params()
    const snapshot = tabelaDeValores(p)
    const blocos = montarBlocosIniciais(p, false).map((b): BlocoProposta =>
      b.tipo === 'TABELA_VALORES' ? { ...b, visivel: false, tabela: { colunas: ['x'], linhas: [['R$ 1,00']] } } : b)
    const travados = aplicarTabelaTravada(blocos, snapshot)
    const t = travados.find((b) => b.tipo === 'TABELA_VALORES')!
    expect(t.tabela).toEqual(snapshot)
    expect(t.visivel).toBe(true)
  })

  it('recusa remover ou duplicar a tabela de valores', () => {
    const p = params()
    const blocos = montarBlocosIniciais(p, false)
    const snapshot = tabelaDeValores(p)
    expect(() => aplicarTabelaTravada(blocos.filter((b) => b.tipo !== 'TABELA_VALORES'), snapshot)).toThrow(/obrigatória/)
    const tab = blocos.find((b) => b.tipo === 'TABELA_VALORES')!
    expect(() => aplicarTabelaTravada([...blocos, { ...tab, id: 'dup' }], snapshot)).toThrow(/obrigatória/)
  })

  it('hash muda quando os valores mudam', () => {
    const p = params()
    const h1 = hashDaTabela(tabelaDeValores(p))
    p.orcamento.variacoes![0].precoTotal = 5000
    expect(hashDaTabela(tabelaDeValores(p))).not.toBe(h1)
  })

  it('gera um PDF com os blocos (inclusive texto livre e bloco oculto)', async () => {
    const blocos = montarBlocosIniciais(params(), false)
    blocos.splice(3, 0, { id: 'livre', tipo: 'TEXTO', visivel: true, titulo: 'Observação', texto: 'Texto **livre** do usuário' })
    blocos[0] = { ...blocos[0], visivel: false }
    const pdf = await renderizarBlocosPdf(blocos, null)
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
    expect(pdf.length).toBeGreaterThan(1000)
  })
})
