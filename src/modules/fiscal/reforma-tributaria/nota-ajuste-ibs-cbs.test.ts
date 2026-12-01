import { describe, expect, it } from 'vitest'
import { montarNotaAjuste, NotaAjusteError } from './nota-ajuste-ibs-cbs'
import { buildNFeXml } from '../emissor-dfe/nfe/nfe-xml-builder'

const CHAVE = '33270123787041000175550010000012341000012345'
const ORIGINAL = `<nfeProc><NFe><infNFe Id="NFe${CHAVE}" versao="4.00">
<ide><cUF>33</cUF><mod>55</mod><serie>1</serie><nNF>1234</nNF><cMunFG>3304557</cMunFG><tpNF>1</tpNF><finNFe>1</finNFe></ide>
<emit><CNPJ>23787041000175</CNPJ><xNome>WEGA</xNome><enderEmit><xLgr>R</xLgr><nro>1</nro><xBairro>B</xBairro><cMun>3304557</cMun><xMun>Rio</xMun><UF>RJ</UF><CEP>20000000</CEP></enderEmit><IE>12345678</IE><CRT>3</CRT></emit>
<dest><CNPJ>11222333000181</CNPJ><xNome>CLIENTE</xNome><enderDest><xLgr>A</xLgr><nro>2</nro><xBairro>C</xBairro><cMun>3550308</cMun><xMun>SP</xMun><UF>SP</UF><CEP>01001000</CEP></enderDest><indIEDest>1</indIEDest><IE>110042490114</IE></dest>
<det nItem="1"><prod><cProd>P1</cProd><xProd>CAIXA</xProd><NCM>48192000</NCM><CFOP>6101</CFOP><uCom>UN</uCom><qCom>1000.0000</qCom><vProd>2000.00</vProd></prod>
<imposto><IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>1800.00</vBC><gIBSUF><pIBSUF>0.0500</pIBSUF><vIBSUF>0.90</vIBSUF></gIBSUF><gIBSMun><pIBSMun>0.0500</pIBSMun><vIBSMun>0.90</vIBSMun></gIBSMun><vIBS>1.80</vIBS><gCBS><pCBS>11.2000</pCBS><vCBS>201.60</vCBS></gCBS></gIBSCBS></IBSCBS></imposto></det>
</infNFe></NFe></nfeProc>`

const op = { serie: 1, nNF: 1300, cNF: '12345678', ambiente: 2, dataEmissao: new Date('2027-02-10T12:00:00Z'), cst: '000', cClassTrib: '000001' }

describe('montarNotaAjuste', () => {
  it('nota de crédito por redução de valor: entrada, finNFe 5, NFref e IBS/CBS proporcionais', () => {
    const d = montarNotaAjuste(ORIGINAL, { ...op, tipo: 'CREDITO', codigo: '04', fator: 0.1 })
    expect(d.tipoOperacao).toBe(0)
    expect(d.finalidade).toBe(5)
    expect(d.nfesReferenciadas).toEqual([CHAVE])
    expect(d.itens[0].valorTotal).toBe(200)
    expect(d.itens[0].ibsCbs?.vCBS).toBe(20.16)
    const xml = buildNFeXml(d)
    expect(xml).toContain('<tpNFCredito>04</tpNFCredito>')
    expect(xml).toContain(`<refNFe>${CHAVE}</refNFe>`)
    expect(xml).not.toContain('<ICMS>')
    expect(xml).not.toContain('<PIS>')
    expect(xml).toContain('<IBSCBS>')
  })
  it('nota de débito de multa e juros: saída, finNFe 6', () => {
    const d = montarNotaAjuste(ORIGINAL, { ...op, tipo: 'DEBITO', codigo: '04', fator: 0.02 })
    expect(d.tipoOperacao).toBe(1)
    expect(d.finalidade).toBe(6)
    expect(buildNFeXml(d)).toContain('<tpNFDebito>04</tpNFDebito>')
  })
  it('recusa tipo inexistente, crédito acima de 100% e CST inválido', () => {
    expect(() => montarNotaAjuste(ORIGINAL, { ...op, tipo: 'CREDITO', codigo: '09', fator: 0.1 })).toThrow(NotaAjusteError)
    expect(() => montarNotaAjuste(ORIGINAL, { ...op, tipo: 'CREDITO', codigo: '04', fator: 1.5 })).toThrow(NotaAjusteError)
    expect(() => montarNotaAjuste(ORIGINAL, { ...op, cst: '0', tipo: 'DEBITO', codigo: '04', fator: 0.1 })).toThrow(NotaAjusteError)
  })
})
