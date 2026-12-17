import { describe, it, expect, vi } from 'vitest'
import { gunzipSync } from 'node:zlib'

vi.mock('../../../../lib/prisma', () => ({ prisma: {} }))
import {
  montarXmlMdfe,
  chaveAcessoMdfe,
  validarDadosMdfe,
  fmtDataHoraBrasilia,
  envelopeSoapMdfe,
  lerRetornoMdfe,
  lerNaoEncerrados,
  montarXmlEvento,
  detEncerramento,
  urlWebserviceMdfe,
  type DadosMdfeV3,
} from './mdfe-v3'
import { dadosDaNfeParaMdfe } from './mdfe-v3.service'
import { conferirNotaFornecedor } from '../../importacao/conferencia-nota-fornecedor'

const base = (): DadosMdfeV3 => ({
  uf: 'RJ',
  ambiente: 2,
  tpEmit: 2,
  serie: 1,
  numero: 15,
  codigoNumerico: '12345678',
  dataEmissao: new Date('2027-01-15T13:00:00.000Z'),
  ufInicio: 'RJ',
  ufFim: 'SP',
  municipiosCarregamento: [{ codigo: '3304557', nome: 'Petrópolis' }],
  emitente: {
    cnpj: '23.787.041/0001-75',
    ie: '12345678',
    razaoSocial: 'CARTON WEGA INDUSTRIA DE EMBALAGENS SA',
    endereco: { logradouro: 'Rua A', numero: '10', bairro: 'Centro', codigoMunicipio: '3304557', municipio: 'Petrópolis', uf: 'RJ', cep: '25600-000' },
  },
  veiculo: { placa: 'ABC1D23', tara: 3500, capKG: 6000, condutores: [{ nome: 'João Motorista', cpf: '123.456.789-09' }], tpRod: '02', tpCar: '02', uf: 'RJ' },
  descargas: [{ codigoMunicipio: '3550308', municipio: 'São Paulo', nfe: ['3'.repeat(44)] }],
  produto: { tpCarga: '05', descricao: 'Cartuchos de papelão', ncm: '48191000' },
  totais: { valorCarga: 12500.5, unidade: 'KG', pesoCarga: 850.123 },
})

describe('MDF-e 3.00 — XML', () => {
  it('chave de 44 dígitos com modelo 58 e DV', () => {
    const c = chaveAcessoMdfe({ ...base(), cnpj: '23787041000175' })
    expect(c).toHaveLength(44)
    expect(c.slice(0, 2)).toBe('33')
    expect(c.slice(2, 6)).toBe('2701')
    expect(c.slice(20, 22)).toBe('58')
  })

  it('monta os grupos na ordem do XSD, com QR e sem infANTT na carga própria', () => {
    const { xml, chave } = montarXmlMdfe(base())
    expect(xml).toContain(`Id="MDFe${chave}"`)
    const ordem = ['<ide>', '<emit>', '<infModal', '<infDoc>', '<prodPred>', '<tot>', '</infMDFe>', '<infMDFeSupl>']
    const pos = ordem.map((t) => xml.indexOf(t))
    expect(pos.every((p) => p >= 0)).toBe(true)
    expect([...pos].sort((a, b) => a - b)).toEqual(pos)
    expect(xml).not.toContain('<infANTT>')
    expect(xml).toContain('<qNFe>1</qNFe>')
    expect(xml).toContain('<qCarga>850.1230</qCarga>')
    expect(xml).toContain('<CPF>12345678909</CPF>')
    expect(xml).toContain('<tpEmit>2</tpEmit>')
    expect(xml).toContain('qrCode?chMDFe=')
    expect(xml).toContain('<xMunCarrega>Petrópolis</xMunCarrega>')
  })

  it('carga de terceiros leva RNTRC, CIOT e pagamento dentro de infANTT', () => {
    const d = { ...base(), tpEmit: 1 as const, rntrc: '12345678', ciot: [{ ciot: '123456789012', cpfCnpj: '12345678000190' }],
      descargas: [{ codigoMunicipio: '3550308', municipio: 'São Paulo', cte: ['5'.repeat(44)] }],
      pagamentos: [{ cpfCnpj: '12345678000190', componentes: [{ tipo: '04', valor: 1000 }], valorContrato: 1000, indPag: 0 as const, banco: { pix: 'chave@pix' } }] }
    const { xml } = montarXmlMdfe(d)
    const antt = xml.slice(xml.indexOf('<infANTT>'), xml.indexOf('</infANTT>'))
    expect(antt.indexOf('<RNTRC>')).toBeLessThan(antt.indexOf('<infCIOT>'))
    expect(antt.indexOf('<infCIOT>')).toBeLessThan(antt.indexOf('<infPag>'))
    expect(antt).toContain('<PIX>chave@pix</PIX>')
    expect(validarDadosMdfe(d)).toEqual([])
  })

  it('regras: CIOT obrigatório para carga de terceiros (rejeição 684) e produto predominante', () => {
    const d = { ...base(), tpEmit: 1 as const, descargas: [{ codigoMunicipio: '3550308', municipio: 'SP', cte: ['5'.repeat(44)] }] }
    const erros = validarDadosMdfe(d)
    expect(erros.some((e) => /CIOT/.test(e))).toBe(true)
    expect(erros.some((e) => /RNTRC/.test(e))).toBe(true)
    expect(validarDadosMdfe(base())).toEqual([])
    expect(validarDadosMdfe({ ...base(), veiculo: { ...base().veiculo, placa: 'XX' } }).some((e) => /Placa/.test(e))).toBe(true)
  })

  it('data/hora em Brasília (sem o bug do UTC)', () => {
    expect(fmtDataHoraBrasilia(new Date('2027-01-15T13:00:00.000Z'))).toBe('2027-01-15T10:00:00-03:00')
  })
})

describe('MDF-e — SOAP e retornos', () => {
  it('autorização síncrona vai em GZip+Base64 dentro de mdfeDadosMsg com namespace', () => {
    const env = envelopeSoapMdfe('RECEPCAO_SINC', '<MDFe>x</MDFe>')
    expect(env).toContain('<mdfeDadosMsg xmlns="http://www.portalfiscal.inf.br/mdfe/wsdl/MDFeRecepcaoSinc">')
    const b64 = env.match(/<mdfeDadosMsg[^>]*>([^<]+)</)![1]
    expect(gunzipSync(Buffer.from(b64, 'base64')).toString()).toBe('<MDFe>x</MDFe>')
    expect(envelopeSoapMdfe('EVENTO', '<eventoMDFe/>')).toContain('<eventoMDFe/>')
    expect(urlWebserviceMdfe('RECEPCAO_SINC', 1)).toBe('https://mdfe.svrs.rs.gov.br/ws/MDFeRecepcaoSinc/MDFeRecepcaoSinc.asmx')
  })

  it('lê protocolo de autorização', () => {
    const r = lerRetornoMdfe('<retMDFe><cStat>104</cStat><xMotivo>Lote processado</xMotivo><protMDFe versao="3.00"><infProt><tpAmb>2</tpAmb><chMDFe>1</chMDFe><dhRecbto>2027-01-15T10:00:01-03:00</dhRecbto><nProt>933270000000001</nProt><cStat>100</cStat><xMotivo>Autorizado o uso do MDF-e</xMotivo></infProt></protMDFe></retMDFe>')
    expect(r.cStatProt).toBe(100)
    expect(r.protocolo).toBe('933270000000001')
  })

  it('lista não encerrados', () => {
    expect(lerNaoEncerrados('<retConsMDFeNaoEnc><cStat>111</cStat><infMDFe><chMDFe>abc</chMDFe><nProt>9</nProt></infMDFe></retConsMDFeNaoEnc>')).toEqual([{ chave: 'abc', protocolo: '9' }])
  })

  it('evento de encerramento usa código numérico da UF', () => {
    const det = detEncerramento({ protocolo: '933', dataEncerramento: new Date('2027-01-16T15:00:00Z'), uf: 'SP', codigoMunicipio: '3550308' })
    expect(det).toContain('<cUF>35</cUF>')
    const ev = montarXmlEvento({ chave: '3'.repeat(44), cnpj: '23787041000175', ambiente: 2, tpEvento: '110112', sequencia: 1, det })
    expect(ev).toMatch(/Id="ID1101123{44}01"/)
  })
})

describe('MDF-e — dados da NF-e', () => {
  it('pega município de entrega, peso bruto e produto de maior valor', () => {
    const xml = `<NFe><infNFe><det nItem="1"><prod><xProd>Caixa A</xProd><NCM>48191000</NCM><cEAN>SEM GTIN</cEAN><vProd>100.00</vProd></prod></det><det nItem="2"><prod><xProd>Cartucho B</xProd><NCM>48192000</NCM><vProd>900.00</vProd></prod></det>
<dest><enderDest><cMun>3304557</cMun><xMun>Petropolis</xMun><UF>RJ</UF><CEP>25600000</CEP></enderDest></dest><entrega><cMun>3550308</cMun><xMun>Sao Paulo</xMun><UF>SP</UF></entrega>
<transp><vol><qVol>10</qVol><pesoL>90.5</pesoL><pesoB>100.250</pesoB></vol><vol><pesoB>50</pesoB></vol></transp></infNFe></NFe>`
    const d = dadosDaNfeParaMdfe(xml)
    expect(d).toMatchObject({ codigoMunicipio: '3550308', municipio: 'Sao Paulo', uf: 'SP', pesoKg: 150.25 })
    expect(d.produto).toMatchObject({ xProd: 'Cartucho B', ncm: '48192000' })
  })
})

describe('Conferência da nota do fornecedor', () => {
  it('aponta ICMS e total errados', () => {
    const xml = `<NFe><infNFe><emit><CRT>3</CRT><enderEmit><UF>SP</UF></enderEmit></emit><dest><enderDest><UF>RJ</UF></enderDest></dest><ide><idDest>2</idDest></ide>
<det nItem="1"><prod><CFOP>5101</CFOP><qCom>10</qCom><vUnCom>10</vUnCom><vProd>100.00</vProd></prod><imposto><ICMS><ICMS00><vBC>100.00</vBC><pICMS>12</pICMS><vICMS>18.00</vICMS></ICMS00></ICMS></imposto></det>
<total><ICMSTot><vBC>100.00</vBC><vICMS>18.00</vICMS><vProd>100.00</vProd><vNF>105.00</vNF></ICMSTot></total></infNFe></NFe>`
    const r = conferirNotaFornecedor(xml)
    expect(r.ok).toBe(false)
    expect(r.divergencias.map((d) => d.campo)).toEqual(expect.arrayContaining(['vICMS', 'vNF', 'CFOP']))
  })
  it('nota correta passa', () => {
    const xml = `<NFe><infNFe><emit><CRT>3</CRT><enderEmit><UF>RJ</UF></enderEmit></emit><dest><enderDest><UF>RJ</UF></enderDest></dest>
<det nItem="1"><prod><CFOP>5101</CFOP><qCom>2</qCom><vUnCom>50</vUnCom><vProd>100.00</vProd></prod><imposto><ICMS><ICMS00><vBC>100.00</vBC><pICMS>18</pICMS><vICMS>18.00</vICMS></ICMS00></ICMS></imposto></det>
<total><ICMSTot><vBC>100.00</vBC><vICMS>18.00</vICMS><vProd>100.00</vProd><vNF>100.00</vNF></ICMSTot></total><cobr><dup><nDup>001</nDup><dVenc>2027-02-01</dVenc><vDup>100.00</vDup></dup></cobr></infNFe></NFe>`
    const r = conferirNotaFornecedor(xml)
    expect(r.divergencias).toEqual([])
    expect(r.ok).toBe(true)
  })
})
