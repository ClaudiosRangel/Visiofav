import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { gerarDanfeRetrato, lerNFeDoXml } from './danfe-retrato'

function xmlExemplo(itens = 1): string {
  const det = Array.from({ length: itens }, (_, i) => `
    <det nItem="${i + 1}">
      <prod><cProd>1041609</cProd><cEAN>SEM GTIN</cEAN><xProd>CARTUCHO NATIVITA LACTULOSE FRUTAS VERMELHAS ${i + 1}</xProd><NCM>48191000</NCM>
        <CFOP>6122</CFOP><uCom>UN</uCom><qCom>3750.0000</qCom><vUnCom>0.2350000000</vUnCom><vProd>881.25</vProd>
        <cEANTrib>SEM GTIN</cEANTrib><uTrib>UN</uTrib><qTrib>3750.0000</qTrib><vUnTrib>0.2350000000</vUnTrib><indTot>1</indTot></prod>
      <imposto><vTotTrib>210.35</vTotTrib>
        <ICMS><ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>881.25</vBC><pICMS>12.00</pICMS><vICMS>105.75</vICMS></ICMS00></ICMS>
        <IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>881.25</vBC><pIPI>0.00</pIPI><vIPI>0.00</vIPI></IPITrib></IPI>
        <PIS><PISAliq><CST>01</CST><vBC>881.25</vBC><pPIS>1.65</pPIS><vPIS>14.54</vPIS></PISAliq></PIS>
        <COFINS><COFINSAliq><CST>01</CST><vBC>881.25</vBC><pCOFINS>7.60</pCOFINS><vCOFINS>66.98</vCOFINS></COFINSAliq></COFINS>
      </imposto>
      <infAdProd>Pedido 1</infAdProd>
    </det>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe33261223787041000175550010000000011527406031" versao="4.00">
  <ide><cUF>33</cUF><natOp>VENDA</natOp><mod>55</mod><serie>1</serie><nNF>1</nNF><dhEmi>2026-12-08T10:15:00-03:00</dhEmi><dhSaiEnt>2026-12-08T10:15:00-03:00</dhSaiEnt><tpNF>1</tpNF><tpAmb>2</tpAmb></ide>
  <emit><CNPJ>23787041000175</CNPJ><xNome>CARTON WEGA INDUSTRIA DE EMBALAGENS SA</xNome><enderEmit><xLgr>EST UNIAO E INDUSTRIA</xLgr><nro>140</nro><xCpl>KM 131 E 133 AREA A3</xCpl><xBairro>CENTRO</xBairro><xMun>Comendador Levy Gasparian</xMun><UF>RJ</UF><CEP>25870000</CEP><fone>2422520000</fone></enderEmit><IE>87064867</IE><CRT>3</CRT></emit>
  <dest><CNPJ>65271900000119</CNPJ><xNome>NATIVITA INDUSTRIA E COMERCIO LTDA</xNome><enderDest><xLgr>RUA PARACATU</xLgr><nro>1320</nro><xBairro>BANDEIRANTES</xBairro><xMun>Juiz de Fora</xMun><UF>MG</UF><CEP>36047040</CEP></enderDest><indIEDest>1</indIEDest><IE>3677505340078</IE><email>compras@nativita.ind.br</email></dest>
  ${det}
  <total><ICMSTot><vBC>881.25</vBC><vICMS>105.75</vICMS><vBCST>0.00</vBCST><vST>0.00</vST><vProd>881.25</vProd><vFrete>0.00</vFrete><vSeg>0.00</vSeg><vDesc>0.00</vDesc><vII>0.00</vII><vIPI>0.00</vIPI><vOutro>0.00</vOutro><vNF>881.25</vNF><vTotTrib>210.35</vTotTrib></ICMSTot></total>
  <transp><modFrete>0</modFrete><vol><qVol>2</qVol><esp>CAIXA</esp><pesoL>12.500</pesoL><pesoB>13.200</pesoB></vol></transp>
  <cobr><fat><nFat>1</nFat><vOrig>881.25</vOrig><vDesc>0.00</vDesc><vLiq>881.25</vLiq></fat><dup><nDup>001</nDup><dVenc>2027-01-05</dVenc><vDup>881.25</vDup></dup></cobr>
  <pag><detPag><tPag>15</tPag><vPag>881.25</vPag></detPag></pag>
  <infAdic><infCpl>Pedido de venda 1. Valor aproximado dos tributos R$ 210,35.</infCpl></infAdic>
</infNFe></NFe><protNFe versao="4.00"><infProt><nProt>333260000123456</nProt><dhRecbto>2026-12-08T10:16:02-03:00</dhRecbto></infProt></protNFe></nfeProc>`
}

describe('DANFE retrato (layout completo)', () => {
  it('lê o XML da NF-e', () => {
    const d = lerNFeDoXml(xmlExemplo())
    expect(d.chave).toBe('33261223787041000175550010000000011527406031')
    expect(d.numero).toBe(1)
    expect(d.emit.ie).toBe('87064867')
    expect(d.dest.ie).toBe('3677505340078')
    expect(d.produtos).toHaveLength(1)
    expect(d.produtos[0]).toMatchObject({ ncm: '48191000', oCst: '000', cfop: '6122', valorIcms: 105.75, aliqIcms: 12 })
    expect(d.produtos[0].descricao).toContain('Pedido 1')
    expect(d.duplicatas).toEqual([{ numero: '001', vencimento: '2027-01-05', valor: 881.25 }])
    expect(d.transp.volumes).toMatchObject({ quantidade: '2', especie: 'CAIXA', pesoBruto: 13.2 })
    expect(d.protocolo?.numero).toBe('333260000123456')
  })

  it('gera o PDF (1 folha e várias folhas)', async () => {
    const um = await gerarDanfeRetrato(lerNFeDoXml(xmlExemplo(1)))
    expect(um.subarray(0, 4).toString()).toBe('%PDF')
    const muitos = await gerarDanfeRetrato(lerNFeDoXml(xmlExemplo(60)), { preVisualizacao: true })
    expect(muitos.subarray(0, 4).toString()).toBe('%PDF')
    const paginas = (muitos.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length
    expect(paginas).toBeGreaterThan(1)
    if (process.env.DANFE_SALVAR) {
      fs.mkdirSync('cartoon', { recursive: true })
      fs.writeFileSync(path.join('cartoon', 'danfe-teste-1.pdf'), um)
      fs.writeFileSync(path.join('cartoon', 'danfe-teste-60.pdf'), muitos)
    }
  }, 60_000)
})
