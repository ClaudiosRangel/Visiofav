import { describe, expect, it } from 'vitest'
import { conferir, ConferenciaFiscoError, lerArquivoFisco, paParaCompetencia } from './conferencia-fisco'

// Exemplos da documentação da Receita (débito e crédito, versão 1.3).
const DEBITO = {
  tiqueteSolicitacao: 't',
  ni: '00409834',
  niConsumidor: '20182807000131',
  geradoEm: '2026-08-19T21:08:32Z',
  apuracao: [
    {
      pa: '06/2026',
      debitos: [
        {
          origem: 0,
          documento: 55,
          chave: 'A1',
          emissao: '2026-06-03T04:53:58Z',
          registro: '2026-08-13T21:19:16.190202Z',
          atualizacao: '2026-08-13T21:19:16.190202Z',
          cbs: { excedente: 10, apurado: 70, inexigivel: 5, suspenso: 15, extinto: 10, saldoDevedor: 40 },
        },
      ],
    },
    { pa: '08/2026', debitos: [{ origem: 0, documento: 55, chave: 'A2', cbs: { apurado: 40, saldoDevedor: 40 } }] },
  ],
}
const CREDITO = {
  ni: '12345678',
  geradoEm: '2026-11-12T15:33:43-03:00',
  apuracao: [
    {
      pa: '08/2026',
      creditos: [
        {
          origem: 0,
          documento: 55,
          chave: 'B1',
          cbs: { apurado: 3002, apropriacao: { aApropriar: 262.43, apropriado: 2739.57, utilizacao: { utilizado: 2739.57, naoUtilizado: { saldoCredor: 0 } } } },
        },
      ],
    },
  ],
}

describe('lerArquivoFisco', () => {
  it('lê o arquivo de débitos (campos zerados omitidos valem zero)', () => {
    const a = lerArquivoFisco(JSON.stringify(DEBITO))
    expect(a.tipo).toBe('DEBITO')
    expect(a.ni).toBe('00409834')
    expect(a.linhas).toHaveLength(2)
    expect(a.linhas[0]).toMatchObject({ competencia: '2026-06', apurado: 70, saldo: 40, realizado: 10, suspenso: 15, perdido: 5, excedente: 10 })
    expect(a.linhas[1]).toMatchObject({ competencia: '2026-08', apurado: 40, realizado: 0, suspenso: 0 })
  })
  it('lê o arquivo de créditos com apropriado e a apropriar', () => {
    const a = lerArquivoFisco(CREDITO)
    expect(a.tipo).toBe('CREDITO')
    expect(a.linhas[0]).toMatchObject({ apurado: 3002, realizado: 2739.57, aApropriar: 262.43, saldo: 0 })
  })
  it('recusa arquivo que não é da apuração assistida', () => {
    expect(() => lerArquivoFisco('{"x":1}')).toThrow(ConferenciaFiscoError)
    expect(() => lerArquivoFisco('não é json')).toThrow(ConferenciaFiscoError)
    expect(() => lerArquivoFisco({ apuracao: [] })).toThrow(ConferenciaFiscoError)
  })
  it('converte o PA', () => {
    expect(paParaCompetencia('06/2026')).toBe('2026-06')
    expect(() => paParaCompetencia('13/2026')).toThrow(ConferenciaFiscoError)
  })
})

describe('conferir', () => {
  it('classifica confere, diverge, só no Vizor e só no Fisco', () => {
    const r = conferir(
      [
        { chave: 'OK', cbs: 100 },
        { chave: 'DIF', cbs: 50 },
        { chave: 'V', cbs: 10 },
      ],
      [
        { chave: 'OK', origem: 0, apurado: 100.01, realizado: 0, aApropriar: 0, saldo: 100 },
        { chave: 'DIF', origem: 0, apurado: 45, realizado: 0, aApropriar: 0, saldo: 45 },
        { chave: 'F', origem: 0, apurado: 7, realizado: 0, aApropriar: 0, saldo: 7 },
      ],
    )
    const por = Object.fromEntries(r.itens.map((i) => [i.chave, i.situacao]))
    expect(por).toEqual({ OK: 'CONFERE', DIF: 'DIVERGE', V: 'SO_VIZOR', F: 'SO_FISCO' })
    expect(r.itens[0].chave).toBe('DIF')
    expect(r.resumo.diferenca).toBe(7.99)
  })
  it('soma origens diferentes da mesma chave (ex.: devolução)', () => {
    const r = conferir(
      [{ chave: 'X', cbs: 60 }],
      [
        { chave: 'X', origem: 0, apurado: 100, realizado: 0, aApropriar: 0, saldo: 0 },
        { chave: 'X', origem: 20, apurado: -40, realizado: 0, aApropriar: 0, saldo: 0 },
      ],
    )
    expect(r.itens[0]).toMatchObject({ situacao: 'CONFERE', outrasOrigens: 1 })
  })
})
