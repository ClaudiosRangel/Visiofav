import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { chaveEntrega, entregasParaOp, resolverSelecao, saldoPorEntrega } from './liberacao-entrega.motor'

const fl = { sigla: '1031179', descricao: 'Floral' }
const la = { sigla: '1031181', descricao: 'Lavanda' }
const programadas = [
  { data: '2027-01-31', quantidade: 5000, porMes: true, variacao: fl },
  { data: '2027-01-31', quantidade: 3000, porMes: true, variacao: la },
  { data: '2027-02-28', quantidade: 4000, porMes: true, variacao: fl },
]

describe('liberação por entrega', () => {
  it('saldo desconta o que já foi liberado por destino', () => {
    const l = saldoPorEntrega(programadas, [
      { destino: 'PCP', data: '2027-01-31', porMes: true, sigla: '1031179', descricao: 'Floral', quantidade: 5000 },
      { destino: 'FATURAMENTO', data: '2027-01-31', porMes: true, sigla: '1031179', descricao: 'Floral', quantidade: 2000 },
    ])
    expect(l[0]).toMatchObject({ liberadoPcp: 5000, saldoPcp: 0, liberadoFaturamento: 2000, saldoFaturamento: 3000 })
    expect(l[1]).toMatchObject({ saldoPcp: 3000, saldoFaturamento: 3000 })
  })

  it('liberar todas pega só o que tem saldo', () => {
    const l = saldoPorEntrega(programadas, [{ destino: 'PCP', data: '2027-01-31', porMes: true, sigla: '1031179', descricao: null, quantidade: 5000 }])
    const r = resolverSelecao(l, 'PCP', { todas: true })
    expect(r.map((x) => x.quantidade)).toEqual([3000, 4000])
  })

  it('não deixa liberar além do saldo nem seleção vazia', () => {
    const l = saldoPorEntrega(programadas, [])
    expect(() => resolverSelecao(l, 'PCP', { entregas: [{ chave: l[0].chave, quantidade: 6000 }] })).toThrow(/saldo/)
    expect(() => resolverSelecao(l, 'PCP', { entregas: [] })).toThrow()
    expect(resolverSelecao(l, 'PCP', { entregas: [{ chave: l[2].chave }] })[0].quantidade).toBe(4000)
  })

  it('entregas da OP somam as variações por data', () => {
    expect(entregasParaOp([{ data: '2027-01-31', quantidade: 5000 }, { data: '2027-01-31', quantidade: 3000 }, { data: '2027-02-28', quantidade: 1 }]))
      .toEqual([{ data: '2027-01-31', quantidade: 8000 }, { data: '2027-02-28', quantidade: 1 }])
  })

  it('a chave não depende de maiúsculas na variação', () => {
    expect(chaveEntrega({ data: '2027-01-31', porMes: true, sigla: 'abc' })).toBe(chaveEntrega({ data: '2027-01-31', porMes: true, sigla: 'ABC' }))
  })

  it('saldo nunca é negativo e liberado + saldo cobre o programado', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 100000 }), fc.integer({ min: 0, max: 200000 }), (prog, lib) => {
      const [l] = saldoPorEntrega([{ data: '2027-03-01', quantidade: prog }], [{ destino: 'PCP', data: '2027-03-01', porMes: false, sigla: null, descricao: null, quantidade: lib }])
      return l.saldoPcp >= 0 && l.saldoPcp === Math.max(0, prog - lib)
    }))
  })
})
