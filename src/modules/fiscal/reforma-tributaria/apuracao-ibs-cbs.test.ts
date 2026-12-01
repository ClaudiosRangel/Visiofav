import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  ApuracaoError,
  calcularApuracao,
  compensacaoMaxima,
  competenciaAnterior,
  competenciaSeguinte,
  extrairIbsCbsDoDocumento,
  intervaloCompetencia,
  prazosRessarcimento,
  totalizarDocumentos,
} from './apuracao-ibs-cbs'

const CHAVE = '33270123787041000175550010000012341000012345'
const grupo = (uf: string, mun: string, cbs: string) =>
  `<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>1000.00</vBC><gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>${uf}</vIBSUF></gIBSUF><gIBSMun><pIBSMun>0.0000</pIBSMun><vIBSMun>${mun}</vIBSMun></gIBSMun><vIBS>${uf}</vIBS><gCBS><pCBS>0.9000</pCBS><vCBS>${cbs}</vCBS></gCBS></gIBSCBS></IBSCBS>`

const nfe = (tpNF: number) => `<nfeProc><NFe><infNFe Id="NFe${CHAVE}"><ide><mod>55</mod><tpNF>${tpNF}</tpNF><finNFe>1</finNFe><dhEmi>2027-01-31T22:30:00-03:00</dhEmi></ide>
<det nItem="1"><prod><xProd>A</xProd></prod><imposto>${grupo('5.00', '5.00', '112.00')}</imposto></det>
<det nItem="2"><prod><xProd>B</xProd></prod><imposto>${grupo('1.00', '0.00', '10.00')}</imposto></det>
</infNFe></NFe></nfeProc>`

const cte = `<cteProc><CTe><infCte Id="CTe${CHAVE.replace(/^(.{20})55/, '$157')}"><ide><dhEmi>2027-02-01T10:00:00-03:00</dhEmi></ide><imp>${grupo('2.00', '0.00', '20.00')}</imp></infCte></CTe></cteProc>`

describe('extrairIbsCbsDoDocumento', () => {
  it('soma os itens da NF-e e usa a competência de Brasília', () => {
    const d = extrairIbsCbsDoDocumento(nfe(1))!
    expect(d.modelo).toBe('55')
    expect(d.competencia).toBe('2027-01')
    expect(d.valorIbsUf).toBe(6)
    expect(d.valorIbsMun).toBe(5)
    expect(d.valorCbs).toBe(122)
    expect(d.valorBase).toBe(2000)
  })
  it('lê o grupo IBSCBS do CT-e', () => {
    const d = extrairIbsCbsDoDocumento(cte)!
    expect(d.modelo).toBe('57')
    expect(d.tpNF).toBe(1)
    expect(d.valorCbs).toBe(20)
  })
  it('devolve null para XML que não é documento fiscal', () => {
    expect(extrairIbsCbsDoDocumento('<x/>')).toBeNull()
  })
})

describe('totalizarDocumentos', () => {
  it('saída vira débito e entrada emitida pela empresa vira estorno', () => {
    const t = totalizarDocumentos([
      { tpNF: 1, valorIbsUf: 10, valorIbsMun: 0, valorCbs: 100 },
      { tpNF: 0, valorIbsUf: 2, valorIbsMun: 0, valorCbs: 20 },
    ])
    expect(t.debitos).toEqual({ ibs: 10, cbs: 100 })
    expect(t.estornos).toEqual({ ibs: 2, cbs: 20 })
  })
})

describe('calcularApuracao', () => {
  const base = { ano: 2027, debitos: { ibs: 100, cbs: 1000 }, estornos: { ibs: 0, cbs: 0 }, creditos: { ibs: 30, cbs: 300 }, saldoAnterior: { ibs: 0, cbs: 0 } }

  it('saldo devedor vira valor a pagar, separado por tributo', () => {
    const r = calcularApuracao(base)
    expect(r.ibs.aPagar).toBe(70)
    expect(r.cbs.aPagar).toBe(700)
    expect(r.ibs.saldoTransportar).toBe(0)
  })

  it('saldo credor transporta, descontado o ressarcimento', () => {
    const r = calcularApuracao({ ...base, creditos: { ibs: 150, cbs: 1000 }, saldoAnterior: { ibs: 10, cbs: 50 }, ressarcimento: { ibs: 20, cbs: 0 } })
    expect(r.ibs.saldoCredor).toBe(60)
    expect(r.ibs.ressarcimento).toBe(20)
    expect(r.ibs.saldoTransportar).toBe(40)
    expect(r.cbs.saldoCredor).toBe(50)
    expect(r.cbs.saldoTransportar).toBe(50)
  })

  it('não compensa IBS com CBS', () => {
    const r = calcularApuracao({ ...base, creditos: { ibs: 200, cbs: 0 } })
    expect(r.ibs.saldoCredor).toBe(100)
    expect(r.cbs.aPagar).toBe(1000)
  })

  it('recusa ressarcimento acima do saldo a recuperar', () => {
    expect(() => calcularApuracao({ ...base, creditos: { ibs: 110, cbs: 0 }, ressarcimento: { ibs: 20, cbs: 0 } })).toThrow(ApuracaoError)
  })

  it('2026 é informativo: sem saldo anterior, sem transporte e sem ressarcimento', () => {
    const r = calcularApuracao({ ...base, ano: 2026, creditos: { ibs: 150, cbs: 0 }, saldoAnterior: { ibs: 999, cbs: 999 } })
    expect(r.informativo).toBe(true)
    expect(r.ibs.saldoAnterior).toBe(0)
    expect(r.ibs.saldoTransportar).toBe(0)
    expect(() => calcularApuracao({ ...base, ano: 2026, creditos: { ibs: 150, cbs: 0 }, ressarcimento: { ibs: 1, cbs: 0 } })).toThrow(ApuracaoError)
  })

  it('propriedade: a pagar e saldo credor nunca são ambos positivos e fecham o saldo', () => {
    const v = fc.integer({ min: 0, max: 10_000_000 }).map((c) => c / 100)
    fc.assert(
      fc.property(v, v, v, v, (deb, est, cred, ant) => {
        const r = calcularApuracao({ ano: 2028, debitos: { ibs: deb, cbs: deb }, estornos: { ibs: est, cbs: 0 }, creditos: { ibs: cred, cbs: cred }, saldoAnterior: { ibs: ant, cbs: ant } })
        for (const t of [r.ibs, r.cbs]) {
          expect(t.aPagar > 0 && t.saldoCredor > 0).toBe(false)
          expect(Math.abs(t.aPagar - t.saldoCredor - t.saldo)).toBeLessThan(0.011)
          expect(t.saldoTransportar).toBe(t.saldoCredor)
        }
      }),
    )
  })
})

describe('compensação com saldo de PIS/Cofins (art. 378)', () => {
  const base = { ano: 2027, debitos: { ibs: 100, cbs: 1000 }, estornos: { ibs: 0, cbs: 0 }, creditos: { ibs: 0, cbs: 200 }, saldoAnterior: { ibs: 0, cbs: 0 } }
  it('reduz só a CBS a pagar', () => {
    const r = calcularApuracao({ ...base, compensacaoPisCofins: 300 })
    expect(r.cbs.aPagar).toBe(500)
    expect(r.cbs.compensacaoPisCofins).toBe(300)
    expect(r.ibs.aPagar).toBe(100)
  })
  it('não passa da CBS a pagar nem vale em 2026', () => {
    expect(() => calcularApuracao({ ...base, compensacaoPisCofins: 900 })).toThrow(ApuracaoError)
    expect(() => calcularApuracao({ ...base, ano: 2026, compensacaoPisCofins: 1 })).toThrow(ApuracaoError)
  })
  it('máximo = menor entre o saldo e a CBS a pagar', () => {
    expect(compensacaoMaxima(5000, 800)).toBe(800)
    expect(compensacaoMaxima(300, 800)).toBe(300)
  })
})

describe('notas de crédito e de débito emitidas (NT 2025.002)', () => {
  it('nota de crédito (finNFe 5, entrada) estorna o débito; nota de débito (6, saída) soma', () => {
    const credito = extrairIbsCbsDoDocumento(nfe(0).replace('<finNFe>1</finNFe>', '<finNFe>5</finNFe>'))!
    const debito = extrairIbsCbsDoDocumento(nfe(1).replace('<finNFe>1</finNFe>', '<finNFe>6</finNFe>'))!
    expect(credito.finNFe).toBe(5)
    const t = totalizarDocumentos([debito, credito])
    expect(t.debitos.cbs).toBe(122)
    expect(t.estornos.cbs).toBe(122)
  })
})

describe('competências e prazos', () => {
  it('navega entre competências', () => {
    expect(competenciaAnterior('2027-01')).toBe('2026-12')
    expect(competenciaSeguinte('2027-12')).toBe('2028-01')
  })
  it('intervalo começa à meia-noite de Brasília', () => {
    const { inicio, fim } = intervaloCompetencia('2027-01')
    expect(inicio.toISOString()).toBe('2027-01-01T03:00:00.000Z')
    expect(fim.toISOString()).toBe('2027-02-01T03:00:00.000Z')
  })
  it('prazos do art. 39: 30/60/180 dias + 15 dias', () => {
    const d = new Date('2027-03-01T12:00:00Z')
    expect(prazosRessarcimento(d, 'CONFORMIDADE').prazoDias).toBe(30)
    expect(prazosRessarcimento(d, 'ART40').prazoDias).toBe(60)
    const p = prazosRessarcimento(d, 'DEMAIS')
    expect(p.prazoDias).toBe(180)
    expect((p.limitePagamento.getTime() - p.limiteAnalise.getTime()) / 86400000).toBe(15)
  })
})
