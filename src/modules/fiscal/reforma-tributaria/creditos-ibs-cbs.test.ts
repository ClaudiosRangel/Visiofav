import { describe, expect, it } from 'vitest'
import { competenciaApropriacao, competenciaDe, extrairCreditosDoXml, numeroDaChave, resumirCreditos, statusInicial, tituloCorrespondeNota } from './creditos-ibs-cbs'

const chave = '33261112345678000190550010000001231000000010'
function xml(dhEmi: string, comGrupo = true) {
  const grupo = comGrupo
    ? `<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>1000.00</vBC>
        <gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>1.00</vIBSUF></gIBSUF>
        <gIBSMun><pIBSMun>0.0000</pIBSMun><vIBSMun>0.00</vIBSMun></gIBSMun><vIBS>1.00</vIBS>
        <gCBS><pCBS>0.9000</pCBS><vCBS>9.00</vCBS></gCBS></gIBSCBS></IBSCBS>`
    : ''
  return `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${chave}" versao="4.00">
    <ide><tpNF>1</tpNF><finNFe>1</finNFe><dhEmi>${dhEmi}</dhEmi></ide>
    <emit><CNPJ>12345678000190</CNPJ><xNome>FORNECEDOR DE PAPEL</xNome></emit>
    <dest><CNPJ>98765432000110</CNPJ></dest>
    <det nItem="1"><prod><xProd>PAPEL CARTAO 300G</xProd><NCM>48105290</NCM><CFOP>6101</CFOP></prod>
      <imposto><ICMS/>${grupo}</imposto></det>
    <det nItem="2"><prod><xProd>FRETE</xProd><NCM>00000000</NCM><CFOP>6101</CFOP></prod><imposto><ICMS/></imposto></det>
  </infNFe></NFe></nfeProc>`
}

describe('créditos de IBS/CBS das compras', () => {
  it('lê o crédito de cada item e marca 2026 como informativo', () => {
    const n = extrairCreditosDoXml(xml('2026-11-10T10:00:00-03:00'))!
    expect(n.chaveAcesso).toBe(chave)
    expect(n.emitenteCnpj).toBe('12345678000190')
    expect(n.competencia).toBe('2026-11')
    expect(n.itens[0]).toMatchObject({ nItem: 1, cst: '000', cClassTrib: '000001', valorBase: 1000, valorIbsUf: 1, valorCbs: 9, status: 'INFORMATIVO' })
    expect(n.itens[1]).toMatchObject({ nItem: 2, status: 'SEM_DESTAQUE', valorCbs: 0 })
  })

  it('2027: crédito aguarda o pagamento do imposto pelo fornecedor', () => {
    const n = extrairCreditosDoXml(xml('2027-02-01T10:00:00-03:00'))!
    expect(n.itens[0].status).toBe('A_CONFIRMAR')
    expect(statusInicial(2027, false)).toBe('SEM_DESTAQUE')
  })

  it('competência pelo horário de Brasília', () => {
    expect(competenciaDe(new Date('2026-12-01T02:00:00Z'))).toBe('2026-11')
    expect(competenciaDe(new Date('2026-12-01T03:00:00Z'))).toBe('2026-12')
  })

  it('XML que não é NF-e devolve null', () => {
    expect(extrairCreditosDoXml('<cteProc><CTe/></cteProc>')).toBeNull()
  })

  it('resumo soma IBS (UF + município) e CBS por status', () => {
    const r = resumirCreditos([
      { status: 'A_CONFIRMAR', valorBase: 1000, valorIbsUf: 0.5, valorIbsMun: 0.5, valorCbs: 112 },
      { status: 'A_CONFIRMAR', valorBase: 500, valorIbsUf: 0.25, valorIbsMun: 0.25, valorCbs: 56 },
      { status: 'SEM_DIREITO', valorBase: 100, valorIbsUf: 0.05, valorIbsMun: 0.05, valorCbs: 11.2 },
    ])
    expect(r.valorCbs).toBe(179.2)
    expect(r.porStatus.A_CONFIRMAR).toEqual({ itens: 2, valorIbs: 1.5, valorCbs: 168 })
    expect(r.porStatus.SEM_DIREITO.itens).toBe(1)
  })
})

describe('liberação do crédito (Fase 5.3)', () => {
  it('apropria na competência da extinção, nunca antes da nota', () => {
    expect(competenciaApropriacao('2027-03', new Date('2027-05-10T12:00:00-03:00'))).toBe('2027-05')
    expect(competenciaApropriacao('2027-03', new Date('2027-02-10T12:00:00-03:00'))).toBe('2027-03')
  })
  it('extrai o nNF da chave', () => {
    expect(numeroDaChave('33261112345678000190550010000001231000000010')).toBe(123)
  })
  it('casa o número do título com a nota', () => {
    expect(tituloCorrespondeNota('000123', 123)).toBe(true)
    expect(tituloCorrespondeNota('NF 123/2', 123)).toBe(true)
    expect(tituloCorrespondeNota('123-1', 123)).toBe(true)
    expect(tituloCorrespondeNota('1234', 123)).toBe(false)
    expect(tituloCorrespondeNota(null, 123)).toBe(false)
  })
})