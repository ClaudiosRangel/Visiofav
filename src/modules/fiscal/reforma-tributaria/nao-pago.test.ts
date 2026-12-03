import { describe, expect, it } from 'vitest'
import { resumoNaoPago } from './nao-pago'

describe('apuração assistida — o que não foi pago', () => {
  it('saldo devedor por nota, não processadas e crédito retido', () => {
    const r = resumoNaoPago(
      [
        { chave: 'A', situacao: 'CONFERE', vizor: 100, fisco: 100, fiscoRealizado: 100, fiscoSaldo: 0, numero: 1 },
        { chave: 'B', situacao: 'CONFERE', vizor: 50, fisco: 50, fiscoRealizado: 20, fiscoSaldo: 30, numero: 2, destinatario: 'X' },
        { chave: 'C', situacao: 'SO_VIZOR', vizor: 10, fisco: 0, fiscoRealizado: 0, fiscoSaldo: 0 },
      ],
      [
        { chave: 'D', situacao: 'CONFERE', vizor: 40, fisco: 40, fiscoRealizado: 15, fiscoAApropriar: 25, fornecedor: 'F' },
        { chave: 'E', situacao: 'SO_VIZOR', vizor: 9, fisco: 0, fiscoRealizado: 0, fiscoAApropriar: 0 },
      ],
    )
    expect(r.debitos).toEqual({ apurado: 150, extinto: 120, saldoDevedor: 30, naoProcessado: 10, aRecolher: 30, documentos: 2 })
    expect(r.itensDebito.map((i) => [i.chave, i.situacao, i.pendente])).toEqual([['B', 'SALDO_DEVEDOR', 30], ['C', 'NAO_PROCESSADO', 10]])
    expect(r.creditos).toEqual({ apurado: 40, apropriado: 15, retido: 25, documentos: 1 })
  })
})
