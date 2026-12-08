import { describe, expect, it } from 'vitest'
import { buildNFeXml, type DadosNFe } from './nfe-xml-builder'
import { indicadorIeFinal, pendenciasCadastroNFe, sanearDadosNFe } from './nfe-saneamento'

const so = (x: string) => x.replace(/\n/g, '')
function nota(p: Partial<DadosNFe> = {}): DadosNFe {
  return {
    modelo: 55, serie: 1, naturezaOp: 'VENDA', dataEmissao: new Date('2026-12-03T15:00:00Z'), tipoOperacao: 1, finalidade: 1,
    cUF: 33, cNF: '12345678', nNF: 1, tpEmis: 1, ambiente: 2, cMunFG: '3304557',
    emitente: {
      cnpj: '23787041000175', razaoSocial: 'EMITENTE', uf: 'RJ', ie: '1', crt: 3,
      endereco: { logradouro: 'R', numero: '1', bairro: 'B', codigoMunicipio: '3304557', municipio: 'RIO', uf: 'RJ', cep: '20000000' },
    },
    destinatario: {
      cpfCnpj: '', razaoSocial: 'ACME INC', uf: 'EX', idEstrangeiro: 'US123',
      endereco: { logradouro: 'Main St', numero: '10', bairro: 'Downtown', codigoMunicipio: '', municipio: 'Miami', uf: 'EX', cep: '', codigoPais: '2496', pais: 'ESTADOS UNIDOS' },
    } as never,
    itens: [{
      nItem: 1, codigoProd: 'X', descricao: 'CARTUCHO', ncm: '48192000', cfop: '7101', unidade: 'MIL',
      quantidade: 1, valorUnitario: 1000, valorTotal: 1000,
      icms: { origem: 0, cst: '41', baseCalculo: 0, aliquota: 0, valor: 0 },
      ipi: { cst: '53', baseCalculo: 0, aliquota: 0, valor: 0 },
      pis: { cst: '08', baseCalculo: 0, aliquota: 0, valor: 0 },
      cofins: { cst: '08', baseCalculo: 0, aliquota: 0, valor: 0 },
    }],
    exportacao: { ufSaidaPais: 'RJ', localExportacao: 'PORTO DO RIO DE JANEIRO' },
    ...p,
  } as DadosNFe
}

describe('NF-e de exportação', () => {
  it('idDest 3, indFinal 0, estrangeiro e grupo exporta depois do infAdic', () => {
    // Produção: em homologação o nome do destinatário é trocado pelo texto exigido pela SEFAZ.
    const xml = so(buildNFeXml(sanearDadosNFe(nota({ informacoesAdicionais: 'OBS', ambiente: 1 }))))
    expect(xml).toContain('<idDest>3</idDest>')
    expect(xml).toContain('<indFinal>0</indFinal>')
    expect(xml).toContain('<dest><idEstrangeiro>US123</idEstrangeiro><xNome>ACME INC</xNome>')
    expect(xml).toContain('<cMun>9999999</cMun><xMun>EXTERIOR</xMun><UF>EX</UF><cPais>2496</cPais><xPais>ESTADOS UNIDOS</xPais>')
    expect(xml).toContain('</enderDest><indIEDest>9</indIEDest></dest>')
    expect(xml).not.toContain('<CEP></CEP>')
    expect(xml).toMatch(/<\/infAdic><exporta><UFSaidaPais>RJ<\/UFSaidaPais><xLocExporta>PORTO DO RIO DE JANEIRO<\/xLocExporta><\/exporta>/)
  })
  it('idEstrangeiro vazio vira tag vazia', () => {
    const d = nota()
    ;(d.destinatario as { idEstrangeiro?: string }).idEstrangeiro = ''
    expect(so(buildNFeXml(sanearDadosNFe(d)))).toContain('<dest><idEstrangeiro/>')
  })
  it('pendências: sem país e sem local de embarque', () => {
    const d = sanearDadosNFe(nota({ exportacao: undefined }))
    d.destinatario!.endereco!.codigoPais = ''
    const campos = pendenciasCadastroNFe(d).map((p) => p.campo)
    expect(campos).toEqual(expect.arrayContaining(['destinatario.endereco.codigoPais', 'exportacao']))
    expect(campos).not.toContain('destinatario.endereco.cep')
  })
})

describe('indicador da IE', () => {
  it('cadastro vence a IE; sem cadastro deduz da IE', () => {
    expect(indicadorIeFinal({ ie: '123', indIEDest: 9, indIEDestInformado: true })).toEqual({ ie: '123', indIEDest: 9 })
    expect(indicadorIeFinal({ ie: '123', indIEDest: 2, indIEDestInformado: true })).toEqual({ indIEDest: 2 })
    expect(indicadorIeFinal({ ie: '123', indIEDest: 9 })).toEqual({ ie: '123', indIEDest: 1 })
    expect(indicadorIeFinal({ ie: 'ISENTO' })).toEqual({ indIEDest: 2 })
  })
})
