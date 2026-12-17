import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../../lib/prisma', () => ({ prisma: {} }))
import { montarXmlMdfe, type DadosMdfeV3 } from './mdfe-v3'
import { extrairDadosDamdfe, gerarDamdfePdf } from './mdfe-damdfe'

const dados = (): DadosMdfeV3 => ({
  uf: 'RJ',
  ambiente: 2,
  tpEmit: 2,
  serie: 1,
  numero: 1,
  codigoNumerico: '12345678',
  dataEmissao: new Date('2026-12-17T21:48:41.000Z'),
  ufInicio: 'RJ',
  ufFim: 'MG',
  municipiosCarregamento: [{ codigo: '3304557', nome: 'Petrópolis' }],
  emitente: {
    cnpj: '23.787.041/0001-75',
    ie: '12345678',
    razaoSocial: 'CARTON WEGA INDUSTRIA DE EMBALAGENS SA',
    endereco: { logradouro: 'Rua A', numero: '10', bairro: 'Centro', codigoMunicipio: '3304557', municipio: 'Petrópolis', uf: 'RJ', cep: '25600-000' },
  },
  veiculo: { placa: 'KMN4896', tara: 3500, capKG: 6000, condutores: [{ nome: 'Paulo', cpf: '123.456.789-09' }], tpRod: '02', tpCar: '02', uf: 'RJ' },
  descargas: [{ codigoMunicipio: '3106200', municipio: 'Belo Horizonte', nfe: ['3'.repeat(44), '4'.repeat(44)] }],
  produto: { tpCarga: '05', descricao: 'Cartuchos', ncm: '48191000' },
  totais: { valorCarga: 1738.75, unidade: 'KG', pesoCarga: 120.5 },
})

describe('DAMDFE', () => {
  it('lê do XML autorizado emitente, veículo, condutor, NF-e, totais e QR Code', () => {
    const { xml, chave } = montarXmlMdfe(dados())
    const x = extrairDadosDamdfe(xml)
    expect(x.chave).toBe(chave)
    expect(x.emit.nome).toBe('CARTON WEGA INDUSTRIA DE EMBALAGENS SA')
    expect(x.ufIni).toBe('RJ')
    expect(x.ufFim).toBe('MG')
    expect(x.tracao?.placa).toBe('KMN4896')
    expect(x.condutores).toEqual([{ nome: 'Paulo', cpf: '12345678909' }])
    expect(x.descargas[0].nfe).toHaveLength(2)
    expect(x.qNFe).toBe(2)
    expect(x.vCarga).toBeCloseTo(1738.75)
    expect(x.qrCode).toContain(chave)
  })

  it('gera um PDF válido em homologação', async () => {
    const { xml, chave } = montarXmlMdfe(dados())
    const pdf = await gerarDamdfePdf({
      id: '1', chaveAcesso: chave, numero: 1, serie: 1, dataEmissao: new Date(), protocolo: '933260000000001',
      dataAutorizacao: new Date(), valorTotal: 1738.75, xmlAutorizado: xml, ambiente: 2, status: 'AUTORIZADO',
    })
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
    expect(pdf.length).toBeGreaterThan(5000)
  }, 60000)
})
