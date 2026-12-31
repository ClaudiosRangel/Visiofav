import { describe, expect, it } from 'vitest'
import { normalizarEntregas, textoProgramacaoEntrega, totaisPorData, ultimoDiaDoMes } from './entrega-pedido'

describe('entregas por mês e por variação', () => {
  it('entrega por mês vai para o último dia do mês', () => {
    expect(ultimoDiaDoMes('2027-02-01')).toBe('2027-02-28')
    expect(ultimoDiaDoMes('2028-02')).toBe('2028-02-29')
    const r = normalizarEntregas([{ data: '2027-03', quantidade: 1000, porMes: true }, { data: '2027-01-15', quantidade: 500, porMes: true }])
    expect(r).toEqual([
      { data: '2027-01-31', quantidade: 500, porMes: true },
      { data: '2027-03-31', quantidade: 1000, porMes: true },
    ])
  })

  it('separa variações na mesma data e junta a mesma variação', () => {
    const fl = { sigla: '1031179', descricao: 'Floral' }
    const la = { sigla: '1031181', descricao: 'Lavanda' }
    const r = normalizarEntregas([
      { data: '2027-01', quantidade: 5000, porMes: true, variacao: fl },
      { data: '2027-01', quantidade: 3000, porMes: true, variacao: la },
      { data: '2027-01', quantidade: 1000, porMes: true, variacao: fl },
    ])
    expect(r).toHaveLength(2)
    expect(r.find((e) => e.variacao?.sigla === fl.sigla)?.quantidade).toBe(6000)
    expect(totaisPorData(r)).toEqual([{ data: '2027-01-31', quantidade: 9000, porMes: true }])
    expect(textoProgramacaoEntrega(r)).toBe('jan/2027 - 9.000 un (Floral 6.000, Lavanda 3.000)')
  })

  it('sem variação e sem mês mantém o texto de antes', () => {
    expect(textoProgramacaoEntrega(normalizarEntregas([{ data: '2027-01-26', quantidade: 10000 }])))
      .toBe('26/01/2027 - 10.000 un')
  })
})
