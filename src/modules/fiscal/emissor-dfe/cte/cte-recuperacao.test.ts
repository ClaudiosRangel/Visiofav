import { describe, it, expect } from 'vitest'
import {
  extrairDadosDuplicidade,
  extrairCCTDaChave,
  isRejeicaoDuplicidade,
  resolverIdentidadeTransmissao,
  extrairCteProc,
} from './cte-recuperacao'
import { gerarChaveAcessoCTe } from './cte-xml-builder'

const CHAVE = '33261268176347000123570010000001171464190332'

describe('extrairDadosDuplicidade', () => {
  it('lê chave, protocolo e data no formato real da SEFAZ (539)', () => {
    const motivo =
      'Rejeição: Duplicidade de CT-e, com diferença na Chave de Acesso ' +
      `[chCTe:${CHAVE}][nProt:333261003372204][dhAut:2026-12-21T16:20:16-03:00]`
    expect(extrairDadosDuplicidade(motivo)).toEqual({
      chCTe: CHAVE,
      nProt: '333261003372204',
      dhProt: '2026-12-21T16:20:16-03:00',
    })
  })

  it('aceita "=" como separador e motivo vazio', () => {
    expect(extrairDadosDuplicidade(`[chCTe=${CHAVE}][nProt=1234567890]`).chCTe).toBe(CHAVE)
    expect(extrairDadosDuplicidade(null)).toEqual({})
  })
})

describe('isRejeicaoDuplicidade', () => {
  it('reconhece 204 e 539', () => {
    expect(isRejeicaoDuplicidade(204)).toBe(true)
    expect(isRejeicaoDuplicidade(539)).toBe(true)
    expect(isRejeicaoDuplicidade(228)).toBe(false)
  })
})

describe('extrairCCTDaChave', () => {
  it('devolve o cCT usado para gerar a chave', () => {
    const chave = gerarChaveAcessoCTe({
      cUF: 33, dataEmissao: new Date('2026-12-21T19:00:00Z'), cnpj: '68176347000123',
      modelo: 57, serie: 1, nCT: 117, tpEmis: 1, cCT: '87654321',
    } as never)
    expect(extrairCCTDaChave(chave)).toBe('87654321')
  })

  it('null para chave inválida', () => {
    expect(extrairCCTDaChave('123')).toBeNull()
    expect(extrairCCTDaChave(null)).toBeNull()
  })
})

describe('resolverIdentidadeTransmissao', () => {
  const gerar = () => '11111111'

  it('primeira transmissão: gera cCT novo e usa a data atual', () => {
    const agora = new Date('2026-12-21T19:00:00Z')
    const r = resolverIdentidadeTransmissao({ chaveAnterior: null, dataEmissaoAnterior: null, agora, gerarCodigo: gerar })
    expect(r).toEqual({ cCT: '11111111', dataEmissao: agora, reaproveitada: false })
  })

  it('retransmissão no mesmo dia: mesma chave (cCT e data reaproveitados)', () => {
    const dataAnterior = new Date('2026-12-21T19:20:16Z')
    const agora = new Date('2026-12-21T20:00:00Z')
    const r = resolverIdentidadeTransmissao({ chaveAnterior: CHAVE, dataEmissaoAnterior: dataAnterior, agora, gerarCodigo: gerar })
    expect(r.cCT).toBe(extrairCCTDaChave(CHAVE))
    expect(r.dataEmissao).toBe(dataAnterior)
    expect(r.reaproveitada).toBe(true)
  })

  it('retransmissão depois de 24h: mantém cCT, atualiza a data', () => {
    const dataAnterior = new Date('2026-12-19T19:00:00Z')
    const agora = new Date('2026-12-21T20:00:00Z')
    const r = resolverIdentidadeTransmissao({ chaveAnterior: CHAVE, dataEmissaoAnterior: dataAnterior, agora, gerarCodigo: gerar })
    expect(r.cCT).toBe(extrairCCTDaChave(CHAVE))
    expect(r.dataEmissao).toBe(agora)
  })
})

describe('extrairCteProc', () => {
  it('extrai o cteProc quando a SEFAZ devolve', () => {
    const xml = '<retConsSitCTe><cteProc versao="4.00"><CTe/></cteProc></retConsSitCTe>'
    expect(extrairCteProc(xml)).toContain('<cteProc versao="4.00"><CTe/></cteProc>')
    expect(extrairCteProc('<retConsSitCTe/>')).toBeNull()
  })
})
