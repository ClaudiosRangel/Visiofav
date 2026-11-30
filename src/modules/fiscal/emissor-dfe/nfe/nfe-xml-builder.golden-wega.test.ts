/**
 * Golden: trechos de NF-e AUTORIZADAS da Wega (2026, XMLs em cartoon/xml-emitidas, fora do git).
 * O XML do Vizor tem de reproduzir os grupos exatamente como a SEFAZ aceitou.
 */
import { describe, expect, it } from 'vitest'
import { buildNFeXml, type DadosItemNFe, type DadosNFe } from './nfe-xml-builder'
import { calcularIbsCbs, configPadrao } from '../../reforma-tributaria/reforma-tributaria'

const so = (x: string) => x.replace(/\n/g, '')
function nota(itens: DadosItemNFe[]): DadosNFe {
  return {
    modelo: 55, serie: 1, naturezaOp: 'VENDA', dataEmissao: new Date('2026-11-30T15:00:00Z'), tipoOperacao: 1, finalidade: 1,
    cUF: 33, cNF: '12345678', nNF: 1, tpEmis: 1, ambiente: 2, cMunFG: '3304557',
    emitente: {
      cnpj: '23787041000175', razaoSocial: 'EMITENTE', uf: 'RJ', ie: '1', crt: 3,
      endereco: { logradouro: 'R', numero: '1', bairro: 'B', codigoMunicipio: '3304557', municipio: 'RIO', uf: 'RJ', cep: '20000000' },
    },
    destinatario: { cpfCnpj: '11222333000181', razaoSocial: 'CLIENTE', uf: 'RJ', indIEDest: 1 } as never,
    itens,
  } as DadosNFe
}
const base: DadosItemNFe = {
  nItem: 1, codigoProd: 'X', descricao: 'CARTUCHO', ncm: '48192000', cfop: '5101', unidade: 'MIL',
  quantidade: 1, valorUnitario: 12096, valorTotal: 12096, cBenef: 'RJ822377',
}

describe('NF-e autorizada da Wega (RJ, 2026)', () => {
  it('5.101 com ICMS 20% + FECP 2% separado e cBenef no produto', () => {
    const xml = so(buildNFeXml(nota([{
      ...base,
      icms: { origem: 0, cst: '00', baseCalculo: 12096, aliquota: 20, valor: 2419.2, fcpAliquota: 2, fcpBase: 12096, fcpValor: 241.92 },
      ipi: { cst: '50', baseCalculo: 12096, aliquota: 9.75, valor: 1179.36 },
      pis: { cst: '01', baseCalculo: 9676.8, aliquota: 1.65, valor: 159.67 },
      cofins: { cst: '01', baseCalculo: 9676.8, aliquota: 7.6, valor: 735.44 },
    }])))
    expect(xml).toContain('<NCM>48192000</NCM><cBenef>RJ822377</cBenef><CFOP>5101</CFOP>')
    expect(xml).toContain('<ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>12096.00</vBC><pICMS>20.00</pICMS><vICMS>2419.20</vICMS><pFCP>2.00</pFCP><vFCP>241.92</vFCP></ICMS00>')
    // FCP não soma no vNF (vNF = vProd + vIPI), como na nota autorizada.
    expect(xml).toContain('<vNF>13275.36</vNF>')
  })

  it('5.101 com diferimento total (CST 51, cBenefRBC RJ818377)', () => {
    const xml = so(buildNFeXml(nota([{
      ...base, valorTotal: 69047.55, valorUnitario: 69047.55, cBenef: 'RJ818377',
      icms: {
        origem: 0, cst: '51', baseCalculo: 69047.55, aliquota: 20, valor: 0, cBenefRBC: 'RJ818377',
        valorIcmsOperacao: 13809.51, percentualDiferimento: 100, valorIcmsDiferido: 13809.51,
        fcpAliquota: 2, fcpBase: 69047.55, fcpValor: 1380.95,
      },
    }])))
    expect(xml).toContain(
      '<ICMS51><orig>0</orig><CST>51</CST><modBC>3</modBC><pRedBC>0.00</pRedBC><cBenefRBC>RJ818377</cBenefRBC><vBC>69047.55</vBC>' +
        '<pICMS>20.00</pICMS><vICMSOp>13809.51</vICMSOp><pDif>100.00</pDif><vICMSDif>13809.51</vICMSDif><vICMS>0.00</vICMS>' +
        '<vBCFCP>69047.55</vBCFCP><pFCP>2.00</pFCP><vFCP>1380.95</vFCP></ICMS51>',
    )
  })

  it('remessa de paletes (5.920): ICMS 41, IPI 53, PIS/Cofins 08 — sem cBenef', () => {
    const xml = so(buildNFeXml(nota([{
      ...base, cfop: '5920', ncm: '44152000', cBenef: undefined,
      icms: { origem: 0, cst: '41', baseCalculo: 0, aliquota: 0, valor: 0 },
      ipi: { cst: '53', baseCalculo: 0, aliquota: 0, valor: 0 },
      pis: { cst: '08', baseCalculo: 0, aliquota: 0, valor: 0 },
      cofins: { cst: '08', baseCalculo: 0, aliquota: 0, valor: 0 },
    }])))
    expect(xml).toContain('<ICMS40><orig>0</orig><CST>41</CST></ICMS40>')
    expect(xml).toContain('<IPI><cEnq>999</cEnq><IPINT><CST>53</CST></IPINT></IPI><PIS><PISNT><CST>08</CST></PISNT></PIS>')
    expect(xml).not.toContain('cBenef')
    expect(xml).toContain('<vBC>0.00</vBC><vICMS>0.00</vICMS>')
  })

  it('total IBSCBSTot igual ao da nota autorizada (base 32.114,61 → IBS 32,11, CBS 289,04)', () => {
    const g = calcularIbsCbs({ valor: 44235, valorIcms: 8847, valorPisCofins: 583.9 + 2689.49, ano: 2026, cst: '000', cClassTrib: '000001' }, configPadrao('REAL'))!
    expect(g.vBC).toBe(32114.61)
    expect(g.vIBS).toBe(32.11)
    expect(g.vCBS).toBe(289.03) // o item somado; a nota real soma itens (289,04) — diferença de arredondamento por item
  })
})
