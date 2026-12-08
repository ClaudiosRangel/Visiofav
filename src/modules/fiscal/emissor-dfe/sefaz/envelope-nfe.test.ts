import { describe, expect, it } from 'vitest'
import { criarEnvelopeSoap, loteEnviNFe, semDeclaracaoXml } from './sefaz-client'
import { ServicoSefaz } from './tipos'
import { compactarXmlNfe, NOME_DEST_HOMOLOGACAO, sanearDadosNFe } from '../nfe/nfe-saneamento'

const nfe = '<?xml version="1.0" encoding="UTF-8"?>\n<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe1"/></NFe>'

describe('envelope da NF-e 4.00', () => {
  it('autorização: NFe dentro do lote enviNFe, sem declaração xml no corpo', () => {
    const env = criarEnvelopeSoap(nfe, ServicoSefaz.AUTORIZACAO)
    expect(env).toContain('<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4"><enviNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><idLote>')
    expect(env).toContain('<indSinc>1</indSinc><NFe xmlns=')
    // Só a declaração do próprio envelope.
    expect(env.match(/<\?xml/g)?.length).toBe(1)
  })

  it('lote já montado passa como está', () => {
    const lote = '<enviNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><idLote>7</idLote></enviNFe>'
    expect(loteEnviNFe(lote)).toBe(lote)
  })

  it('cada serviço usa o seu namespace', () => {
    expect(criarEnvelopeSoap('<consStatServ/>', ServicoSefaz.STATUS_SERVICO)).toContain('wsdl/NFeStatusServico4"')
    expect(criarEnvelopeSoap('<envEvento/>', ServicoSefaz.RECEPCAO_EVENTO)).toContain('wsdl/NFeRecepcaoEvento4"')
    expect(criarEnvelopeSoap('<consSitNFe/>', ServicoSefaz.CONSULTA_PROTOCOLO)).toContain('wsdl/NFeConsultaProtocolo4"')
  })

  it('tira a declaração xml', () => {
    expect(semDeclaracaoXml(nfe).startsWith('<NFe')).toBe(true)
  })
})

describe('XML da NF-e antes de assinar', () => {
  it('sem quebras/espaços entre as tags e sem declaração (cStat 588)', () => {
    expect(compactarXmlNfe('<?xml version="1.0"?>\n<NFe>\n  <a>texto com  espaço</a>\n</NFe>\n')).toBe('<NFe><a>texto com  espaço</a></NFe>')
  })

  it('homologação: destinatário com o nome exigido pela SEFAZ (598); produção mantém o nome', () => {
    const base = { ambiente: 2, emitente: { cnpj: '1', endereco: null }, destinatario: { razaoSocial: 'NATIVITA', cpfCnpj: '1' }, itens: [] } as never
    expect(sanearDadosNFe(base).destinatario?.razaoSocial).toBe(NOME_DEST_HOMOLOGACAO)
    const prod = { ...(base as object), ambiente: 1 } as never
    expect(sanearDadosNFe(prod).destinatario?.razaoSocial).toBe('NATIVITA')
  })
})
