import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { alvosComissao, baseComissionavel, deltasComissao, REGRA_PADRAO, type EstadoVenda, type RegraComissao } from './comissao-calculo'

const totais = { valorProdutos: 10000, valorDesconto: 0, valorFrete: 500, valorSeguro: 0, valorOutras: 0, valorIpi: 1000, valorIcmsSt: 0 }
const d = (s: string) => new Date(`${s}T12:00:00Z`)

function estado(parcial: Partial<EstadoVenda> = {}): EstadoVenda {
  return {
    pedidoAtivo: true,
    dataPedido: d('2026-01-01'),
    totaisPedido: totais,
    faturamento: { data: d('2026-01-05'), totais },
    entrega: null,
    titulos: [
      { id: 't1', parcela: 1, valor: 5750, status: 'ABERTA', valorRecebido: null, juros: null, multa: null, dataRecebimento: null },
      { id: 't2', parcela: 2, valor: 5750, status: 'ABERTA', valorRecebido: null, juros: null, multa: null, dataRecebimento: null },
    ],
    valorDevolvido: 0,
    ...parcial,
  }
}

const soma = (a: { valor: number }[]) => Math.round(a.reduce((s, x) => s + x.valor, 0) * 100) / 100

describe('base comissionável', () => {
  it('padrão: só produtos, sem IPI e sem frete', () => {
    expect(baseComissionavel(totais, REGRA_PADRAO)).toBe(10000)
  })
  it('configuração com IPI e frete', () => {
    expect(baseComissionavel(totais, { ...REGRA_PADRAO, incluiIpi: true, incluiFrete: true })).toBe(11500)
  })
})

describe('momentos de pagamento', () => {
  it('liquidação por parcela: só a parcela recebida libera', () => {
    const e = estado()
    e.titulos[0] = { ...e.titulos[0], status: 'RECEBIDA', valorRecebido: 5750, dataRecebimento: d('2026-02-05') }
    const a = alvosComissao(e, REGRA_PADRAO, 3)
    expect(a).toHaveLength(1)
    expect(a[0].chave).toBe('PARC:t1')
    expect(a[0].valor).toBe(150) // 3% de 10.000 × metade
  })
  it('liquidação por parcela ignora juros recebidos', () => {
    const e = estado()
    e.titulos[0] = { ...e.titulos[0], status: 'RECEBIDA', valorRecebido: 5850, juros: 100, dataRecebimento: d('2026-02-05') }
    expect(alvosComissao(e, REGRA_PADRAO, 3)[0].valor).toBe(150)
  })
  it('liquidação total: nada até receber tudo', () => {
    const regra: RegraComissao = { ...REGRA_PADRAO, momento: 'LIQUIDACAO_TOTAL' }
    const e = estado()
    e.titulos[0] = { ...e.titulos[0], status: 'RECEBIDA', valorRecebido: 5750 }
    expect(alvosComissao(e, regra, 3)).toHaveLength(0)
    e.titulos[1] = { ...e.titulos[1], status: 'RECEBIDA', valorRecebido: 5750 }
    expect(soma(alvosComissao(e, regra, 3))).toBe(300)
  })
  it('faturamento libera tudo na NF-e', () => {
    expect(soma(alvosComissao(estado(), { ...REGRA_PADRAO, momento: 'FATURAMENTO' }, 3))).toBe(300)
  })
  it('antecipação de 50% no faturamento + resto na liquidação', () => {
    const a = alvosComissao(estado(), { ...REGRA_PADRAO, percentualAntecipado: 50 }, 3)
    expect(a.map((x) => [x.chave, x.valor])).toEqual([['FAT', 150]])
  })
  it('NF-e cancelada: nada liberado', () => {
    expect(alvosComissao(estado({ faturamento: null }), { ...REGRA_PADRAO, momento: 'FATURAMENTO' }, 3)).toHaveLength(0)
  })
  it('devolução de 20% reduz a comissão', () => {
    const a = alvosComissao(estado({ valorDevolvido: 2000 }), { ...REGRA_PADRAO, momento: 'FATURAMENTO' }, 3)
    expect(soma(a)).toBe(240)
  })
})

describe('reconciliação', () => {
  it('não duplica ao rodar de novo e estorna o que deixou de valer', () => {
    const hoje = d('2026-03-01')
    const alvos = alvosComissao(estado(), { ...REGRA_PADRAO, momento: 'FATURAMENTO' }, 3)
    const d1 = deltasComissao(alvos, [], hoje)
    expect(d1).toHaveLength(1)
    expect(deltasComissao(alvos, d1, hoje)).toHaveLength(0)
    const estorno = deltasComissao([], d1, hoje)
    expect(estorno[0]).toMatchObject({ tipo: 'ESTORNO', valor: -300 })
  })

  it('propriedade: após a reconciliação o lançado é igual ao alvo, e a liquidação total nunca passa do % da base', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }),
        fc.float({ min: 0, max: 15, noNaN: true }),
        fc.constantFrom('LIQUIDACAO_PARCELA', 'LIQUIDACAO_TOTAL', 'FATURAMENTO', 'ENTREGA'),
        (recebidos, perc, momento) => {
          const n = recebidos.length
          const e = estado({
            entrega: { data: d('2026-01-10') },
            titulos: recebidos.map((r, i) => ({
              id: `t${i}`, parcela: i + 1, valor: 10000 / n, status: r ? 'RECEBIDA' : 'ABERTA',
              valorRecebido: r ? 10000 / n : null, juros: null, multa: null, dataRecebimento: r ? d('2026-02-01') : null,
            })),
          })
          const regra = { ...REGRA_PADRAO, momento: momento as RegraComissao['momento'] }
          const alvos = alvosComissao(e, regra, perc)
          expect(soma(alvos)).toBeLessThanOrEqual(Math.round(10000 * perc) / 100 + 0.05)
          const lancados = deltasComissao(alvos, [], d('2026-03-01'))
          expect(deltasComissao(alvos, lancados, d('2026-03-01'))).toHaveLength(0)
        },
      ),
      { numRuns: 200 },
    )
  })
})
