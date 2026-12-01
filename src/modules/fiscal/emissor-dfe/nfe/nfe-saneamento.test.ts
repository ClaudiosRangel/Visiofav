import { describe, expect, it } from 'vitest'
import { normalizarIeDestinatario, pendenciasCadastroNFe, sanearDadosNFe } from './nfe-saneamento'
import type { DadosNFe } from './nfe-xml-builder'

const base = (): DadosNFe =>
  ({
    emitente: { cnpj: '23.787.041/0001-75', razaoSocial: 'WEGA', uf: 'RJ', ie: '87.654.321', crt: 3, endereco: { logradouro: 'R', numero: '1', bairro: 'B', codigoMunicipio: '3304557', municipio: 'Rio', uf: 'RJ', cep: '20000-000' } },
    destinatario: {
      cpfCnpj: '12.345.678/0001-95',
      razaoSocial: 'CLIENTE',
      uf: 'SP',
      ie: 'ISENTO',
      endereco: { logradouro: 'Rua A', numero: '', bairro: 'Centro', codigoMunicipio: '3550308', municipio: 'São Paulo', uf: 'sp', cep: '01001-000', telefone: '(11) 9999-0000' },
    },
    itens: [{ nItem: 1, codigoProd: 'P1', descricao: 'X', ncm: '4819.10.00', cfop: '6.101', unidade: 'UN', quantidade: 1, valorUnitario: 1, valorTotal: 1 }],
  }) as unknown as DadosNFe

describe('normalizarIeDestinatario', () => {
  it('ISENTO vira indIEDest 2 sem IE; vazio vira 9; com número vira 1 sem máscara', () => {
    expect(normalizarIeDestinatario('isento')).toEqual({ indIEDest: 2 })
    expect(normalizarIeDestinatario('')).toEqual({ indIEDest: 9 })
    expect(normalizarIeDestinatario('110.042.490.114')).toEqual({ ie: '110042490114', indIEDest: 1 })
  })
})

describe('nota de débito/crédito no ide', () => {
  it('escreve tpNFDebito logo após finNFe só quando finNFe = 6', async () => {
    const { buildNFeXml } = await import('./nfe-xml-builder')
    const d = {
      ...sanearDadosNFe(base()),
      modelo: 55, serie: 1, nNF: 1, cUF: 33, cNF: '12345678', tpEmis: 1, ambiente: 2, cMunFG: '3304557',
      naturezaOp: 'AJUSTE', tipoOperacao: 1, finalidade: 6, tpNFDebito: '04', dataEmissao: new Date('2027-01-10T12:00:00Z'),
    } as unknown as DadosNFe
    const xml = buildNFeXml(d)
    expect(xml).toMatch(/<finNFe>6<\/finNFe>\n<tpNFDebito>04<\/tpNFDebito>\n<indFinal>/)
    expect(xml).not.toContain('<tpNFCredito>')
    const n = buildNFeXml({ ...d, finalidade: 1 } as DadosNFe)
    expect(n).not.toContain('<tpNFDebito>')
  })
})

describe('sanearDadosNFe', () => {
  it('tira máscara de CNPJ, CEP, IE, telefone, NCM e CFOP e completa número S/N', () => {
    const d = sanearDadosNFe(base())
    expect(d.emitente.cnpj).toBe('23787041000175')
    expect(d.emitente.ie).toBe('87654321')
    expect(d.destinatario!.cpfCnpj).toBe('12345678000195')
    expect(d.destinatario!.ie).toBeUndefined()
    expect(d.destinatario!.indIEDest).toBe(2)
    expect(d.destinatario!.endereco!.cep).toBe('01001000')
    expect(d.destinatario!.endereco!.uf).toBe('SP')
    expect(d.destinatario!.endereco!.numero).toBe('S/N')
    expect(d.destinatario!.endereco!.telefone).toBe('1199990000')
    expect(d.itens[0].ncm).toBe('48191000')
    expect(d.itens[0].cfop).toBe('6101')
  })
})

describe('pendenciasCadastroNFe', () => {
  it('sem pendências quando o cadastro está completo', () => {
    expect(pendenciasCadastroNFe(sanearDadosNFe(base()))).toEqual([])
  })
  it('aponta município sem IBGE, CEP curto e NCM zerado', () => {
    const d = base()
    d.destinatario!.endereco!.codigoMunicipio = ''
    d.destinatario!.endereco!.cep = '123'
    d.itens[0].ncm = '00000000'
    const campos = pendenciasCadastroNFe(sanearDadosNFe(d)).map((p) => p.campo)
    expect(campos).toEqual(['destinatario.endereco.codigoMunicipio', 'destinatario.endereco.cep', 'itens[0].ncm'])
  })
})
