import { describe, expect, it } from 'vitest'
import { montarRelatorio } from './orcamento-grafico-relatorio.service'
import { gerarRelatorioPdf } from './orcamento-grafico-relatorio-pdf.service'

const resultado = {
  papel: { pesoKg: 9352.26, custo: 62192.53, precoKg: 6.65, folhas: 75000, larguraMm: 540, alturaMm: 920 },
  tinta: { custoTotal: 926.15, detalhePorCor: [{ cor: 'Escala', consumoKg: 21.05, custo: 926.15, fixoKg: 0.8, variavelKg: 20.25, precoKg: 44 }] },
  maquinas: { custoTotal: 0, detalhePorEtapa: [] },
  acabamentos: { custoTotal: 0, detalhePorAcabamento: [] },
  materialDireto: 63118.68, custoTransformacao: 0, servicoExterno: 0, custoProducao: 63118.68,
  custoTotal: 63118.68, precoVenda: 100000, cevPerc: 26,
} as any

describe('PDF do orçamento com vários itens', () => {
  it('gera um PDF com uma página por item', async () => {
    const rel = montarRelatorio({ resultado, quantidade: 75000, suporteInfo: { nome: 'Billerud Board 251', doCadastro: true } })
    const um = await gerarRelatorioPdf(rel)
    const dois = await gerarRelatorioPdf([rel, rel])
    expect(um.subarray(0, 4).toString()).toBe('%PDF')
    const paginas = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length
    expect(paginas(dois)).toBeGreaterThan(paginas(um))
  })
})
