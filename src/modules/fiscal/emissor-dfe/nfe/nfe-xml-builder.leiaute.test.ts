/**
 * Leiaute da NF-e 4.00 + Reforma Tributária: ordem dos impostos, cEnq do IPI, grupos de ICMS completos,
 * totais = soma dos itens, rateio do frete e grupo IBS/CBS. Caso real: venda 6.101 da Wega de 2026
 * (22.236,00; ICMS 12% 2.668,32; IPI 9,75%; PIS 322,87; Cofins 1.487,14; base IBS/CBS 17.757,67).
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { buildNFeXml, calcularTotaisNFe, ratearAcessoriasNFe, type DadosItemNFe, type DadosNFe } from './nfe-xml-builder'
import { calcularIbsCbs, configPadrao } from '../../reforma-tributaria/reforma-tributaria'

function item(p: Partial<DadosItemNFe> = {}): DadosItemNFe {
  return {
    nItem: 1, codigoProd: 'CX1', descricao: 'CARTUCHO', ncm: '48192000', cfop: '6101', unidade: 'MIL',
    quantidade: 1, valorUnitario: 22236, valorTotal: 22236,
    icms: { origem: 0, cst: '00', baseCalculo: 22236, aliquota: 12, valor: 2668.32 },
    ipi: { cst: '50', baseCalculo: 22236, aliquota: 9.75, valor: 2168.01 },
    pis: { cst: '01', baseCalculo: 19567.68, aliquota: 1.65, valor: 322.87 },
    cofins: { cst: '01', baseCalculo: 19567.68, aliquota: 7.6, valor: 1487.14 },
    ...p,
  }
}

function nota(itens: DadosItemNFe[], p: Partial<DadosNFe> = {}): DadosNFe {
  return {
    modelo: 55, serie: 1, naturezaOp: 'VENDA', dataEmissao: new Date('2026-11-30T15:00:00Z'), tipoOperacao: 1, finalidade: 1,
    cUF: 33, cNF: '12345678', nNF: 1, tpEmis: 1, ambiente: 2, cMunFG: '3304557',
    emitente: {
      cnpj: '23787041000175', razaoSocial: 'EMITENTE', uf: 'RJ', ie: '123', crt: 3,
      endereco: { logradouro: 'R', numero: '1', bairro: 'B', codigoMunicipio: '3304557', municipio: 'RIO', uf: 'RJ', cep: '20000000' },
    },
    destinatario: { cpfCnpj: '11222333000181', razaoSocial: 'CLIENTE', uf: 'MG', indIEDest: 1 } as never,
    itens,
    ...p,
  } as DadosNFe
}

const so = (xml: string) => xml.replace(/\n/g, '')

describe('ordem e grupos do imposto do item', () => {
  it('ICMS, IPI (com cEnq), PIS, COFINS nessa ordem', () => {
    const xml = so(buildNFeXml(nota([item()])))
    const imposto = xml.slice(xml.indexOf('<imposto>'), xml.indexOf('</imposto>'))
    const pos = ['<ICMS>', '<IPI>', '<PIS>', '<COFINS>'].map((t) => imposto.indexOf(t))
    expect(pos.every((p) => p >= 0)).toBe(true)
    expect([...pos].sort((a, b) => a - b)).toEqual(pos)
    expect(imposto).toContain('<IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>22236.00</vBC><pIPI>9.75</pIPI><vIPI>2168.01</vIPI></IPITrib></IPI>')
  })

  it('IPI não tributado (53) também leva cEnq', () => {
    const xml = so(buildNFeXml(nota([item({ ipi: { cst: '53', baseCalculo: 0, aliquota: 0, valor: 0 } })])))
    expect(xml).toContain('<IPI><cEnq>999</cEnq><IPINT><CST>53</CST></IPINT></IPI>')
  })

  it('ICMS 00 com FECP informa pFCP/vFCP e soma no total', () => {
    const xml = so(buildNFeXml(nota([item({ icms: { origem: 0, cst: '00', baseCalculo: 1000, aliquota: 18, valor: 180, fcpAliquota: 2, fcpBase: 1000, fcpValor: 20 } })])))
    expect(xml).toContain('<ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>1000.00</vBC><pICMS>18.00</pICMS><vICMS>180.00</vICMS><pFCP>2.0000</pFCP><vFCP>20.00</vFCP></ICMS00>')
    expect(xml).toContain('<vFCP>20.00</vFCP><vBCST>')
  })

  it('ICMS 20 leva pRedBC; ICMS 10 leva ICMS próprio e ST', () => {
    const x20 = so(buildNFeXml(nota([item({ icms: { origem: 0, cst: '20', baseCalculo: 800, aliquota: 12, valor: 96, percentualReducao: 20 } })])))
    expect(x20).toContain('<ICMS20><orig>0</orig><CST>20</CST><modBC>3</modBC><pRedBC>20.0000</pRedBC><vBC>800.00</vBC>')
    const x10 = so(buildNFeXml(nota([item({ icms: { origem: 0, cst: '10', baseCalculo: 1000, aliquota: 12, valor: 120, mvaST: 40, baseCalcST: 1400, aliquotaST: 18, valorST: 132 } })])))
    expect(x10).toContain('<ICMS10><orig>0</orig><CST>10</CST><modBC>3</modBC><vBC>1000.00</vBC><pICMS>12.00</pICMS><vICMS>120.00</vICMS><modBCST>4</modBCST><pMVAST>40.0000</pMVAST><vBCST>1400.00</vBCST><pICMSST>18.00</pICMSST><vICMSST>132.00</vICMSST></ICMS10>')
  })
})

describe('totais = soma dos itens', () => {
  it('vBC do ICMS soma só itens com ICMS destacado', () => {
    const palete = item({ nItem: 2, cfop: '6920', valorTotal: 500, icms: { origem: 0, cst: '41', baseCalculo: 0, aliquota: 0, valor: 0 }, ipi: undefined })
    const t = calcularTotaisNFe([item(), palete])
    expect(t.vBC).toBe(22236)
    expect(t.vProd).toBe(22736)
    expect(t.vIPI).toBe(2168.01)
    expect(t.vNF).toBe(24904.01)
  })

  it('frete do total é rateado nos itens e o total do frete fecha', () => {
    const d = nota([item({ valorTotal: 1000 }), item({ nItem: 2, valorTotal: 2000 }), item({ nItem: 3, valorTotal: 333.33 })], { valorFrete: 100 })
    const itens = ratearAcessoriasNFe(d)
    const soma = itens.reduce((s, i) => s + (i.valorFrete ?? 0), 0)
    expect(Math.round(soma * 100) / 100).toBe(100)
    const xml = so(buildNFeXml(d))
    expect(xml).toContain('<vFrete>100.00</vFrete><vSeg>')
    expect((xml.match(/<vFrete>/g) ?? []).length).toBe(4)
  })

  it('propriedade: o rateio sempre fecha o total', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 10_000_000 }), { minLength: 1, maxLength: 15 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (centavos, freteCentavos) => {
          const itens = centavos.map((c, i) => item({ nItem: i + 1, valorTotal: c / 100 }))
          const r = ratearAcessoriasNFe(nota(itens, { valorFrete: freteCentavos / 100 }))
          const soma = Math.round(r.reduce((s, i) => s + (i.valorFrete ?? 0), 0) * 100)
          expect(soma).toBe(freteCentavos)
        },
      ),
    )
  })
})

describe('Reforma Tributária na NF-e', () => {
  const g = calcularIbsCbs({ valor: 22236, valorIcms: 2668.32, valorPisCofins: 1810.01, ano: 2026, cst: '000', cClassTrib: '000001' }, configPadrao('REAL'))!

  it('2026: grupo IBSCBS no item (depois do COFINS) e IBSCBSTot no total, sem vNFTot', () => {
    const xml = so(buildNFeXml(nota([item({ ibsCbs: g })])))
    const imposto = xml.slice(xml.indexOf('<imposto>'), xml.indexOf('</imposto>'))
    expect(imposto.indexOf('<IBSCBS>')).toBeGreaterThan(imposto.indexOf('</COFINS>'))
    expect(imposto).toContain('<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>17757.67</vBC><gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>17.76</vIBSUF></gIBSUF>')
    expect(imposto).toContain('<gCBS><pCBS>0.9000</pCBS><vCBS>159.82</vCBS></gCBS>')
    expect(xml).toContain('</ICMSTot><IBSCBSTot><vBCIBSCBS>17757.67</vBCIBSCBS><gIBS><gIBSUF><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib><vIBSUF>17.76</vIBSUF></gIBSUF>')
    expect(xml).not.toContain('<vNFTot>')
  })

  it('2027: vNFTot = vNF + IBS + CBS', () => {
    const g27 = calcularIbsCbs({ valor: 1000, valorIcms: 120, ano: 2027, cst: '000', cClassTrib: '000001' }, configPadrao('REAL'))!
    const it27 = item({ valorTotal: 1000, icms: { origem: 0, cst: '00', baseCalculo: 1000, aliquota: 12, valor: 120 }, ipi: undefined, pis: undefined, cofins: undefined, ibsCbs: g27 })
    const xml = so(buildNFeXml(nota([it27], { dataEmissao: new Date('2027-02-10T15:00:00Z') })))
    expect(xml).toContain('<vNF>1000.00</vNF>')
    expect(xml).toContain('<vNFTot>1099.44</vNFTot></total>')
  })

  it('sem grupo IBS/CBS (opção desligada) o XML não muda', () => {
    const xml = so(buildNFeXml(nota([item()])))
    expect(xml).not.toContain('IBSCBS')
  })
})
