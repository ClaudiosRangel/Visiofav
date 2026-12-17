import { describe, it, expect } from 'vitest'
import { extrairDuplicatasXml, duplicatasConferemCom } from './duplicatas-xml'

const xml = `<nfeProc><NFe><infNFe><cobr><fat><nFat>145</nFat><vOrig>300.00</vOrig><vLiq>300.00</vLiq></fat>
<dup><nDup>002</nDup><dVenc>2027-02-04</dVenc><vDup>100.00</vDup></dup>
<dup><nDup>001</nDup><dVenc>2027-01-28</dVenc><vDup>100.00</vDup></dup>
<dup><nDup>003</nDup><dVenc>2027-02-11</dVenc><vDup>100.00</vDup></dup>
</cobr></infNFe></NFe></nfeProc>`

describe('extrairDuplicatasXml', () => {
  it('lê as duplicatas ordenadas por vencimento', () => {
    const d = extrairDuplicatasXml(xml)
    expect(d.map((x) => x.numero)).toEqual(['001', '002', '003'])
    expect(d[0].vencimento.toISOString().slice(0, 10)).toBe('2027-01-28')
    expect(d.reduce((s, x) => s + x.valor, 0)).toBe(300)
  })
  it('aceita prefixo de namespace', () => {
    const d = extrairDuplicatasXml('<ns:dup><ns:nDup>1</ns:nDup><ns:dVenc>2027-03-01</ns:dVenc><ns:vDup>5.50</ns:vDup></ns:dup>')
    expect(d).toHaveLength(1)
    expect(d[0].valor).toBe(5.5)
  })
  it('sem cobr devolve vazio', () => {
    expect(extrairDuplicatasXml('<NFe></NFe>')).toEqual([])
    expect(extrairDuplicatasXml(null)).toEqual([])
  })
  it('ignora duplicata inválida', () => {
    expect(extrairDuplicatasXml('<dup><nDup>1</nDup><dVenc>xx</dVenc><vDup>1</vDup></dup>')).toEqual([])
  })
  it('confere soma com o total', () => {
    const d = extrairDuplicatasXml(xml)
    expect(duplicatasConferemCom(d, 300)).toBe(true)
    expect(duplicatasConferemCom(d, 310)).toBe(false)
  })
})
