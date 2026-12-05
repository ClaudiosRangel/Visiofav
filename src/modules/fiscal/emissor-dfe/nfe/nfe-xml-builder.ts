/**
 * NF-e XML Builder — Layout 4.00
 * Monta XML completo da NF-e a partir dos dados tipados.
 * Função pura (sem I/O).
 *
 * Validates: Requirements 1.1, 36.3
 */

import {
  DadosDocumentoFiscal,
  DadosEmitente,
  DadosDestinatario,
  DadosItemDocumento,
  DadosTransporte,
  DadosPagamento,
  DadosCobranca,
} from '../tipos'
import type { GrupoIbsCbs } from '../../reforma-tributaria/reforma-tributaria'
import { buildGrupoIBSCBS, buildIBSCBSTot, somarIbsCbs } from '../../reforma-tributaria/ibs-cbs-xml'

// === Tipos auxiliares para o builder ===

export interface DadosNFe extends DadosDocumentoFiscal {
  /** Código UF do emitente (tabela IBGE) */
  cUF: number
  /** Código numérico aleatório (8 dígitos) */
  cNF: string
  /** Número da NF-e (1..999999999) */
  nNF: number
  /** Tipo de emissão (1=Normal, 2=FS-IA, 5=Contingência, 6=SVC-AN, 7=SVC-RS, 9=Offline) */
  tpEmis: number
  /** Ambiente (1=Produção, 2=Homologação) */
  ambiente: number
  /** Código do município do emitente (IBGE 7 dígitos) */
  cMunFG: string
  /** Indicador de presença (0..9) */
  indPres?: number
  /** Emitente completo com endereço */
  emitente: DadosEmitenteNFe
  /** Destinatário completo com endereço */
  destinatario?: DadosDestinatarioNFe
  /** Itens com tributos calculados */
  itens: DadosItemNFe[]
  /** Valores de frete, seguro, outras despesas */
  valorFrete?: number
  valorSeguro?: number
  valorOutras?: number
  valorDesconto?: number
  /** Modalidade do frete (0..9) */
  modalidadeFrete?: number
  /** Informações adicionais de interesse do Fisco */
  infAdicionais?: string
  /** Chaves de acesso de NF-e referenciadas (para devolução finNFe=4) */
  nfesReferenciadas?: string[]
  /** Nota de débito (finNFe 6) e de crédito (finNFe 5) de IBS/CBS: tipo do ajuste (NT 2025.002, 01..09). */
  tpNFDebito?: string
  tpNFCredito?: string
  /** Responsável técnico (grupo infRespTec, obrigatório na 4.00) */
  respTec?: DadosRespTec
  /**
   * Natureza de operação com cenário fiscal: os tributos saem da natureza + exceções (motor por operação),
   * não das regras por NCM. Ausente = motor antigo. Não vai para o XML.
   */
  naturezaOperacaoId?: string
  /** Exportação direta (CFOP 7.xxx): grupo exporta. */
  exportacao?: DadosExportacaoNFe
  /**
   * Partes das informações complementares montadas depois do cálculo dos tributos (local de cobrança,
   * valor aproximado dos tributos, textos legais da natureza/exceções e a observação da nota).
   * Ausente = `informacoesAdicionais` vai como está. Não vai para o XML.
   */
  partesInfCpl?: { localCobranca?: string | null; observacao?: string | null }
}

export interface DadosRespTec {
  cnpj: string
  contato: string
  email: string
  fone: string
}

export interface DadosEmitenteNFe extends DadosEmitente {
  nomeFantasia?: string
  endereco: EnderecoNFe
  crt: number // 1=SN, 2=SN Excesso, 3=Normal
}

export interface DadosDestinatarioNFe extends DadosDestinatario {
  endereco?: EnderecoNFe
  indIEDest?: number // 1=Contribuinte, 2=Isento, 9=Não contribuinte
  /** Cliente com diferimento total do ICMS nas vendas internas (cadastro do cliente). Não vai para o XML. */
  diferimentoIcms?: boolean
  /** Perfil fiscal do cliente para as exceções do cenário (contribuinte, Simples, Suframa…). Não vai para o XML. */
  perfisFiscais?: Array<'CONTRIBUINTE' | 'ISENTO' | 'NAO_CONTRIBUINTE' | 'SIMPLES' | 'SUFRAMA' | 'EXTERIOR'>
  /** Alíquota de ICMS própria do cliente (vazia = automática). Não vai para o XML. */
  aliquotaIcmsPropria?: number | null
  /** Indicador da IE veio do cadastro do cliente: o saneamento mantém o informado em vez de deduzir da IE. */
  indIEDestInformado?: boolean
  /** Consumidor final marcado no cadastro (indFinal = 1). */
  consumidorFinal?: boolean
  /** Destinatário no exterior: documento do estrangeiro (tag idEstrangeiro; pode ser vazio). */
  idEstrangeiro?: string
}

/** Grupo exporta da NF-e (exportação direta): UF e local de embarque; local de despacho opcional. */
export interface DadosExportacaoNFe {
  ufSaidaPais: string
  localExportacao: string
  localDespacho?: string
}

/** Destinatário no exterior (UF "EX"). Puro. */
export function destinatarioNoExterior(dest: Pick<DadosDestinatarioNFe, 'uf' | 'endereco'> | undefined): boolean {
  return !!dest && (dest.uf === 'EX' || dest.endereco?.uf === 'EX')
}

export interface EnderecoNFe {
  logradouro: string
  numero: string
  complemento?: string
  bairro: string
  codigoMunicipio: string
  municipio: string
  uf: string
  cep: string
  codigoPais?: string
  pais?: string
  telefone?: string
}

export interface DadosItemNFe extends DadosItemDocumento {
  /** Tributos calculados do item */
  icms?: TributosICMS
  pis?: TributosPISCOFINS
  cofins?: TributosPISCOFINS
  ipi?: TributosIPI
  /** Partilha do ICMS para consumidor final não contribuinte de outra UF (DIFAL). */
  icmsUfDest?: TributosICMSUFDest
  /** Reforma Tributária (NT 2025.002): grupo IBSCBS do item. */
  ibsCbs?: GrupoIbsCbs | null
  /** Nota de crédito/débito de IBS/CBS: o item leva só o grupo IBSCBS (sem ICMS, IPI, PIS e Cofins — rejeição 1001). */
  somenteIbsCbs?: boolean
  /** Valor aproximado dos tributos do item (Lei 12.741 — tabela IBPT), tag vTotTrib. */
  vTotTrib?: number
  /** CST e cClassTrib de IBS/CBS do cadastro do produto (vazios = os da configuração da empresa). Não vão direto ao XML. */
  cstIbsCbs?: string
  cClassTrib?: string
}

export interface TributosICMS {
  origem: number
  /** CST (2 dígitos, Regime Normal). Para Simples, usar `csosn`. */
  cst: string
  /** CSOSN (3 dígitos, Simples Nacional). Quando presente, prevalece sobre CST. */
  csosn?: string
  baseCalculo: number
  aliquota: number
  valor: number
  /** % de redução da base (CST 20, 51, 70, 90). */
  percentualReducao?: number
  /** FCP (Fundo de Combate à Pobreza / FECP) sobre a base do ICMS. */
  fcpBase?: number
  fcpAliquota?: number
  fcpValor?: number
  /** ICMS-ST */
  mvaST?: number
  baseCalcST?: number
  aliquotaST?: number
  valorST?: number
  fcpSTBase?: number
  fcpSTAliquota?: number
  fcpSTValor?: number
  /** Código de benefício da redução de base / diferimento (cBenefRBC, ex.: RJ818377). */
  cBenefRBC?: string
  /** CST 51: diferimento */
  percentualDiferimento?: number
  valorIcmsOperacao?: number
  valorIcmsDiferido?: number
}

export interface TributosICMSUFDest {
  vBCUFDest: number
  pFCPUFDest: number
  pICMSUFDest: number
  pICMSInter: number
  vFCPUFDest: number
  vICMSUFDest: number
  vICMSUFRemet: number
}

export interface TributosPISCOFINS {
  cst: string
  baseCalculo: number
  aliquota: number
  valor: number
}

export interface TributosIPI {
  cst: string
  baseCalculo: number
  aliquota: number
  valor: number
  /** Código de enquadramento legal do IPI (3 dígitos). Obrigatório no leiaute; padrão 999. */
  cEnq?: string
}

// === Tabela de códigos UF IBGE ===

const UF_CODES: Record<string, number> = {
  RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17,
  MA: 21, PI: 22, CE: 23, RN: 24, PB: 25, PE: 26, AL: 27,
  SE: 28, BA: 29, MG: 31, ES: 32, RJ: 33, SP: 35,
  PR: 41, SC: 42, RS: 43, MS: 50, MT: 51, GO: 52, DF: 53,
}

// === Funções utilitárias ===

/**
 * Calcula dígito verificador módulo 11 (pesos 2-9) da chave de acesso
 * Retorna o dígito (0-9) segundo a regra:
 * - resto 0 ou 1 → DV = 0
 * - caso contrário → DV = 11 - resto
 */
export function calcularDV(chave43: string): number {
  const pesos = [2, 3, 4, 5, 6, 7, 8, 9]
  let soma = 0
  const digitos = chave43.split('').reverse()
  for (let i = 0; i < digitos.length; i++) {
    soma += parseInt(digitos[i], 10) * pesos[i % pesos.length]
  }
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

/**
 * Gera a chave de acesso de 44 dígitos da NF-e.
 * Formato: cUF(2) + AAMM(4) + CNPJ(14) + mod(2) + serie(3) + nNF(9) + tpEmis(1) + cNF(8) + cDV(1)
 */
export function gerarChaveAcesso(params: {
  cUF: number
  dataEmissao: Date
  cnpj: string
  modelo: number
  serie: number
  nNF: number
  tpEmis: number
  cNF: string
}): string {
  const { cUF, dataEmissao, cnpj, modelo, serie, nNF, tpEmis, cNF } = params

  const aamm = String(dataEmissao.getFullYear()).slice(2) +
    String(dataEmissao.getMonth() + 1).padStart(2, '0')

  const chave43 = [
    String(cUF).padStart(2, '0'),
    aamm,
    cnpj.padStart(14, '0'),
    String(modelo).padStart(2, '0'),
    String(serie).padStart(3, '0'),
    String(nNF).padStart(9, '0'),
    String(tpEmis),
    cNF.padStart(8, '0'),
  ].join('')

  const dv = calcularDV(chave43)
  return chave43 + String(dv)
}

/** Escape XML entities */
function escXml(value: string | number | undefined | null): string {
  if (value === undefined || value === null) return ''
  const s = String(value)
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Formata número com casas decimais fixas */
function fmtDec(value: number, decimals: number = 2): string {
  return value.toFixed(decimals)
}

/** Formata data para formato NF-e: YYYY-MM-DD */
function fmtData(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/**
 * Formata data+hora para formato NF-e: YYYY-MM-DDThh:mm:ss-03:00.
 *
 * ATENÇÃO — mesmo bug já corrigido no CT-e (cStat 228 "Data de emissão
 * posterior à data de recebimento"): `toISOString()` retorna UTC; concatenar
 * `-03:00` sem ajustar gera uma hora 3h no futuro. Subtraímos 3h antes de
 * formatar para obter a hora local de Brasília.
 */
function fmtDataHora(date: Date): string {
  const brDate = new Date(date.getTime() - 3 * 60 * 60 * 1000)
  const iso = brDate.toISOString().slice(0, 19)
  return `${iso}-03:00`
}

// === Builder de grupos XML ===

function buildIde(dados: DadosNFe, chaveAcesso: string): string {
  const dv = chaveAcesso.slice(-1)

  // NFref — referência de NF-e (obrigatório para finalidade=4 devolução)
  let nfRefBlock = ''
  if (dados.nfesReferenciadas && dados.nfesReferenciadas.length > 0) {
    nfRefBlock = dados.nfesReferenciadas
      .map(chave => `<NFref><refNFe>${chave}</refNFe></NFref>`)
      .join('\n')
    nfRefBlock = '\n' + nfRefBlock + '\n'
  }

  return `<ide>
<cUF>${dados.cUF}</cUF>
<cNF>${dados.cNF}</cNF>
<natOp>${escXml(dados.naturezaOp || 'VENDA')}</natOp>
<mod>${String(dados.modelo).padStart(2, '0')}</mod>
<serie>${dados.serie}</serie>
<nNF>${dados.nNF}</nNF>
<dhEmi>${fmtDataHora(dados.dataEmissao)}</dhEmi>
${dados.dataSaida ? `<dhSaiEnt>${fmtDataHora(dados.dataSaida)}</dhSaiEnt>\n` : ''}<tpNF>${dados.tipoOperacao}</tpNF>
<idDest>${getIdDest(dados)}</idDest>
<cMunFG>${dados.cMunFG}</cMunFG>
<tpImp>1</tpImp>
<tpEmis>${dados.tpEmis}</tpEmis>
<cDV>${dv}</cDV>
<tpAmb>${dados.ambiente}</tpAmb>
<finNFe>${dados.finalidade}</finNFe>
${dados.finalidade === 6 && dados.tpNFDebito ? `<tpNFDebito>${dados.tpNFDebito}</tpNFDebito>\n` : ''}${dados.finalidade === 5 && dados.tpNFCredito ? `<tpNFCredito>${dados.tpNFCredito}</tpNFCredito>\n` : ''}<indFinal>${indFinal(dados.destinatario)}</indFinal>
<indPres>${dados.indPres ?? 1}</indPres>
<procEmi>0</procEmi>
<verProc>VisioFab-1.0.0</verProc>${nfRefBlock}
</ide>`
}

/** Consumidor final: marcado no cadastro; senão não contribuinte do país (exterior não). */
function indFinal(dest: DadosDestinatarioNFe | undefined): '0' | '1' {
  if (!dest) return '1'
  if (dest.consumidorFinal) return '1'
  if (destinatarioNoExterior(dest)) return '0'
  return dest.indIEDest === 9 ? '1' : '0'
}

function getIdDest(dados: DadosNFe): number {
  if (destinatarioNoExterior(dados.destinatario)) return 3
  if (!dados.destinatario?.uf) return 1
  if (dados.emitente.uf !== dados.destinatario.uf) return 2
  return 1
}

function buildEmit(emit: DadosEmitenteNFe): string {
  const end = emit.endereco
  return `<emit>
<CNPJ>${emit.cnpj}</CNPJ>
<xNome>${escXml(emit.razaoSocial)}</xNome>
${emit.nomeFantasia ? `<xFant>${escXml(emit.nomeFantasia)}</xFant>\n` : ''}<enderEmit>
<xLgr>${escXml(end.logradouro)}</xLgr>
<nro>${escXml(end.numero)}</nro>
${end.complemento ? `<xCpl>${escXml(end.complemento)}</xCpl>\n` : ''}<xBairro>${escXml(end.bairro)}</xBairro>
<cMun>${end.codigoMunicipio}</cMun>
<xMun>${escXml(end.municipio)}</xMun>
<UF>${end.uf}</UF>
<CEP>${end.cep}</CEP>
<cPais>${end.codigoPais || '1058'}</cPais>
<xPais>${escXml(end.pais || 'BRASIL')}</xPais>
${end.telefone ? `<fone>${end.telefone}</fone>\n` : ''}</enderEmit>
${emit.ie ? `<IE>${emit.ie}</IE>\n` : ''}<CRT>${emit.crt}</CRT>
</emit>`
}

function buildDest(dest: DadosDestinatarioNFe | undefined): string {
  if (!dest) return ''
  let xml = '<dest>\n'

  if (destinatarioNoExterior(dest)) {
    // Estrangeiro: idEstrangeiro no lugar de CNPJ/CPF (vazio é aceito), município 9999999, UF EX, sem CEP e sem IE.
    const id = String(dest.idEstrangeiro ?? '').trim()
    xml += id ? `<idEstrangeiro>${escXml(id)}</idEstrangeiro>\n` : `<idEstrangeiro/>\n`
    xml += `<xNome>${escXml(dest.razaoSocial)}</xNome>\n`
    const end = dest.endereco
    xml += `<enderDest>\n`
    xml += `<xLgr>${escXml(end?.logradouro || 'EXTERIOR')}</xLgr>\n`
    xml += `<nro>${escXml(end?.numero || 'S/N')}</nro>\n`
    if (end?.complemento) xml += `<xCpl>${escXml(end.complemento)}</xCpl>\n`
    xml += `<xBairro>${escXml(end?.bairro || 'EXTERIOR')}</xBairro>\n`
    xml += `<cMun>9999999</cMun>\n<xMun>EXTERIOR</xMun>\n<UF>EX</UF>\n`
    xml += `<cPais>${end?.codigoPais || ''}</cPais>\n`
    xml += `<xPais>${escXml(end?.pais || '')}</xPais>\n`
    if (end?.telefone) xml += `<fone>${end.telefone}</fone>\n`
    xml += `</enderDest>\n<indIEDest>9</indIEDest>\n`
    if (dest.email) xml += `<email>${escXml(dest.email)}</email>\n`
    return xml + '</dest>'
  }

  if (dest.cpfCnpj) {
    if (dest.cpfCnpj.length === 11) {
      xml += `<CPF>${dest.cpfCnpj}</CPF>\n`
    } else {
      xml += `<CNPJ>${dest.cpfCnpj}</CNPJ>\n`
    }
  }

  if (dest.razaoSocial) {
    xml += `<xNome>${escXml(dest.razaoSocial)}</xNome>\n`
  }

  if (dest.endereco) {
    const end = dest.endereco
    xml += `<enderDest>\n`
    xml += `<xLgr>${escXml(end.logradouro)}</xLgr>\n`
    xml += `<nro>${escXml(end.numero)}</nro>\n`
    if (end.complemento) xml += `<xCpl>${escXml(end.complemento)}</xCpl>\n`
    xml += `<xBairro>${escXml(end.bairro)}</xBairro>\n`
    xml += `<cMun>${end.codigoMunicipio}</cMun>\n`
    xml += `<xMun>${escXml(end.municipio)}</xMun>\n`
    xml += `<UF>${end.uf}</UF>\n`
    xml += `<CEP>${end.cep}</CEP>\n`
    xml += `<cPais>${end.codigoPais || '1058'}</cPais>\n`
    xml += `<xPais>${escXml(end.pais || 'BRASIL')}</xPais>\n`
    if (end.telefone) xml += `<fone>${end.telefone}</fone>\n`
    xml += `</enderDest>\n`
  }

  xml += `<indIEDest>${dest.indIEDest ?? 9}</indIEDest>\n`
  if (dest.ie) xml += `<IE>${dest.ie}</IE>\n`
  if (dest.email) xml += `<email>${escXml(dest.email)}</email>\n`
  xml += '</dest>'
  return xml
}

function buildDet(itens: DadosItemNFe[]): string {
  return itens.map((item, index) => {
    const nItem = item.nItem || index + 1
    return `<det nItem="${nItem}">
<prod>
<cProd>${escXml(item.codigoProd)}</cProd>
<cEAN>SEM GTIN</cEAN>
<xProd>${escXml(item.descricao)}</xProd>
<NCM>${item.ncm}</NCM>
${item.cest ? `<CEST>${item.cest}</CEST>\n` : ''}${item.cBenef ? `<cBenef>${escXml(item.cBenef)}</cBenef>\n` : ''}<CFOP>${item.cfop}</CFOP>
<uCom>${escXml(item.unidade)}</uCom>
<qCom>${fmtDec(item.quantidade, 4)}</qCom>
<vUnCom>${fmtDec(item.valorUnitario, 4)}</vUnCom>
<vProd>${fmtDec(item.valorTotal)}</vProd>
<cEANTrib>SEM GTIN</cEANTrib>
<uTrib>${escXml(item.unidade)}</uTrib>
<qTrib>${fmtDec(item.quantidade, 4)}</qTrib>
<vUnTrib>${fmtDec(item.valorUnitario, 4)}</vUnTrib>
${item.valorFrete ? `<vFrete>${fmtDec(item.valorFrete)}</vFrete>\n` : ''}${item.valorSeguro ? `<vSeg>${fmtDec(item.valorSeguro)}</vSeg>\n` : ''}${item.valorDesconto ? `<vDesc>${fmtDec(item.valorDesconto)}</vDesc>\n` : ''}${item.valorOutras ? `<vOutro>${fmtDec(item.valorOutras)}</vOutro>\n` : ''}<indTot>1</indTot>
${item.xPed ? `<xPed>${escXml(item.xPed)}</xPed>\n` : ''}</prod>
${buildImposto(item)}
</det>`
  }).join('\n')
}

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/**
 * Rateia frete, seguro e outras despesas do total da nota entre os itens, proporcional ao valor do produto
 * (o último item recebe a sobra de arredondamento). A SEFAZ exige que o total da nota seja a soma dos itens.
 * Itens que já têm o valor informado não são alterados. Função pura.
 */
export function ratearAcessoriasNFe(dados: DadosNFe): DadosItemNFe[] {
  const itens = dados.itens.map((i) => ({ ...i }))
  const ratear = (total: number | undefined, campo: 'valorFrete' | 'valorSeguro' | 'valorOutras') => {
    const t = r2(total ?? 0)
    if (t <= 0 || itens.some((i) => (i[campo] ?? 0) > 0)) return
    const soma = itens.reduce((s, i) => s + (i.valorTotal || 0), 0)
    if (soma <= 0) return
    let distribuido = 0
    itens.forEach((i, idx) => {
      const v = idx === itens.length - 1 ? r2(t - distribuido) : r2((t * (i.valorTotal || 0)) / soma)
      i[campo] = v
      distribuido = r2(distribuido + v)
    })
  }
  ratear(dados.valorFrete, 'valorFrete')
  ratear(dados.valorSeguro, 'valorSeguro')
  ratear(dados.valorOutras, 'valorOutras')
  return itens
}

/** Ordem do leiaute: ICMS, IPI, (II), PIS, COFINS, ICMSUFDest, IBSCBS. */
function buildImposto(item: DadosItemNFe): string {
  let xml = '<imposto>\n'
  if (Number(item.vTotTrib) > 0) xml += `<vTotTrib>${fmtDec(Number(item.vTotTrib))}</vTotTrib>\n`
  if (item.somenteIbsCbs) {
    if (item.ibsCbs) xml += buildGrupoIBSCBS(item.ibsCbs)
    return xml + '</imposto>'
  }
  xml += buildICMS(item.icms)
  if (item.ipi) xml += buildIPI(item.ipi)
  xml += buildPIS(item.pis)
  xml += buildCOFINS(item.cofins)
  if (item.icmsUfDest) xml += buildICMSUFDest(item.icmsUfDest)
  if (item.ibsCbs) xml += buildGrupoIBSCBS(item.ibsCbs)
  xml += '</imposto>'
  return xml
}

function buildICMSUFDest(d: TributosICMSUFDest): string {
  return `<ICMSUFDest>
<vBCUFDest>${fmtDec(d.vBCUFDest)}</vBCUFDest>
<vBCFCPUFDest>${fmtDec(d.vBCUFDest)}</vBCFCPUFDest>
<pFCPUFDest>${fmtDec(d.pFCPUFDest, 4)}</pFCPUFDest>
<pICMSUFDest>${fmtDec(d.pICMSUFDest, 4)}</pICMSUFDest>
<pICMSInter>${fmtDec(d.pICMSInter)}</pICMSInter>
<pICMSInterPart>100.0000</pICMSInterPart>
<vFCPUFDest>${fmtDec(d.vFCPUFDest)}</vFCPUFDest>
<vICMSUFDest>${fmtDec(d.vICMSUFDest)}</vICMSUFDest>
<vICMSUFRemet>${fmtDec(d.vICMSUFRemet)}</vICMSUFRemet>
</ICMSUFDest>
`
}

function buildICMS(icms: TributosICMS | undefined): string {
  if (!icms) {
    return `<ICMS>\n<ICMS00>\n<orig>0</orig>\n<CST>00</CST>\n<modBC>3</modBC>\n<vBC>0.00</vBC>\n<pICMS>0.00</pICMS>\n<vICMS>0.00</vICMS>\n</ICMS00>\n</ICMS>\n`
  }

  // Simples Nacional (CSOSN — 3 dígitos: 101/102/103/201/.../500/900) usa os
  // grupos ICMSSN*, não os grupos CST de Regime Normal.
  const codigoLimpo = (icms.cst || '').trim()
  if (icms.csosn || codigoLimpo.length === 3) {
    return buildICMSSN(icms, icms.csosn || codigoLimpo)
  }

  const cst = codigoLimpo.padStart(2, '0')
  const tag = getICMSTag(cst)
  return `<ICMS>\n<${tag}>\n${montarICMSNormal(icms, cst)}</${tag}>\n</ICMS>\n`
}

/** Campos de cada grupo de ICMS do regime normal, na ordem do leiaute 4.00. */
function montarICMSNormal(icms: TributosICMS, cst: string): string {
  const temFcp = (icms.fcpAliquota ?? 0) > 0
  const temRed = (icms.percentualReducao ?? 0) > 0
  const proprio = (comRed: boolean) => {
    let s = `<modBC>3</modBC>\n`
    if (comRed) s += `<pRedBC>${fmtDec(icms.percentualReducao ?? 0, 4)}</pRedBC>\n`
    s += `<vBC>${fmtDec(icms.baseCalculo)}</vBC>\n<pICMS>${fmtDec(icms.aliquota)}</pICMS>\n<vICMS>${fmtDec(icms.valor)}</vICMS>\n`
    return s
  }
  const fcp = (comBase: boolean) =>
    temFcp
      ? `${comBase ? `<vBCFCP>${fmtDec(icms.fcpBase ?? icms.baseCalculo)}</vBCFCP>\n` : ''}<pFCP>${fmtDec(icms.fcpAliquota ?? 0)}</pFCP>\n<vFCP>${fmtDec(icms.fcpValor ?? 0)}</vFCP>\n`
      : ''
  const st = () => {
    let s = `<modBCST>4</modBCST>\n`
    if ((icms.mvaST ?? 0) > 0) s += `<pMVAST>${fmtDec(icms.mvaST ?? 0, 4)}</pMVAST>\n`
    s += `<vBCST>${fmtDec(icms.baseCalcST ?? 0)}</vBCST>\n<pICMSST>${fmtDec(icms.aliquotaST ?? 0)}</pICMSST>\n<vICMSST>${fmtDec(icms.valorST ?? 0)}</vICMSST>\n`
    if ((icms.fcpSTAliquota ?? 0) > 0) {
      s += `<vBCFCPST>${fmtDec(icms.fcpSTBase ?? icms.baseCalcST ?? 0)}</vBCFCPST>\n<pFCPST>${fmtDec(icms.fcpSTAliquota ?? 0, 4)}</pFCPST>\n<vFCPST>${fmtDec(icms.fcpSTValor ?? 0)}</vFCPST>\n`
    }
    return s
  }

  let inner = `<orig>${icms.origem}</orig>\n<CST>${cst}</CST>\n`
  switch (cst) {
    case '00':
      inner += proprio(false) + fcp(false)
      break
    case '10':
      inner += proprio(false) + fcp(true) + st()
      break
    case '20':
      inner += proprio(true) + fcp(true)
      break
    case '30':
      inner += st()
      break
    case '51':
      // Diferimento: valores informados quando há base.
      if (icms.baseCalculo > 0) {
        inner += `<modBC>3</modBC>\n`
        // Como nas notas autorizadas da Wega: pRedBC (mesmo 0) + cBenefRBC quando há código de benefício.
        if (temRed || icms.cBenefRBC) inner += `<pRedBC>${fmtDec(icms.percentualReducao ?? 0)}</pRedBC>\n`
        if (icms.cBenefRBC) inner += `<cBenefRBC>${escXml(icms.cBenefRBC)}</cBenefRBC>\n`
        inner += `<vBC>${fmtDec(icms.baseCalculo)}</vBC>\n<pICMS>${fmtDec(icms.aliquota)}</pICMS>\n`
        inner += `<vICMSOp>${fmtDec(icms.valorIcmsOperacao ?? r2((icms.baseCalculo * icms.aliquota) / 100))}</vICMSOp>\n`
        inner += `<pDif>${fmtDec(icms.percentualDiferimento ?? 100)}</pDif>\n`
        inner += `<vICMSDif>${fmtDec(icms.valorIcmsDiferido ?? 0)}</vICMSDif>\n<vICMS>${fmtDec(icms.valor)}</vICMS>\n`
        inner += fcp(true)
      }
      break
    case '70':
      inner += proprio(true) + fcp(true) + st()
      break
    case '90':
      if (icms.baseCalculo > 0) inner += proprio(temRed) + fcp(true)
      if ((icms.baseCalcST ?? 0) > 0) inner += st()
      break
    default:
      // 40, 41, 50, 60: só origem e CST.
      break
  }
  return inner
}

/**
 * Monta o grupo ICMS do Simples Nacional (CSOSN). Cobre os cenários comuns:
 * - 101: permite crédito → orig, CSOSN, pCredSN, vCredICMSSN
 * - 102/103/300/400: sem permissão de crédito / isento → orig, CSOSN
 * - 500: ICMS cobrado por ST anteriormente → orig, CSOSN
 * - 900: outros → orig, CSOSN (+ campos de BC/ICMS quando houver)
 */
function buildICMSSN(icms: TributosICMS, csosnRaw: string): string {
  const csosn = (csosnRaw || '').trim()
  let inner = `<orig>${icms.origem}</orig>\n<CSOSN>${csosn}</CSOSN>\n`

  if (csosn === '101') {
    inner += `<pCredSN>${fmtDec(icms.aliquota, 4)}</pCredSN>\n`
    inner += `<vCredICMSSN>${fmtDec(icms.valor)}</vCredICMSSN>\n`
  } else if (csosn === '900') {
    // Cenário "outros": informa BC/alíquota/valor quando existirem
    inner += `<modBC>3</modBC>\n`
    inner += `<vBC>${fmtDec(icms.baseCalculo)}</vBC>\n`
    inner += `<pICMS>${fmtDec(icms.aliquota)}</pICMS>\n`
    inner += `<vICMS>${fmtDec(icms.valor)}</vICMS>\n`
  }
  // 102/103/300/400/500: apenas orig + CSOSN

  const tagSN = getICMSSNTag(csosn)
  return `<ICMS>\n<${tagSN}>\n${inner}</${tagSN}>\n</ICMS>\n`
}

/** Mapeia o CSOSN para o nome do grupo ICMSSN correspondente. */
function getICMSSNTag(csosn: string): string {
  const map: Record<string, string> = {
    '101': 'ICMSSN101',
    '102': 'ICMSSN102', '103': 'ICMSSN102', '300': 'ICMSSN102', '400': 'ICMSSN102',
    '201': 'ICMSSN201', '202': 'ICMSSN202', '203': 'ICMSSN202',
    '500': 'ICMSSN500',
    '900': 'ICMSSN900',
  }
  return map[csosn] || 'ICMSSN102'
}

function getICMSTag(cst: string): string {
  const map: Record<string, string> = {
    '00': 'ICMS00', '10': 'ICMS10', '20': 'ICMS20', '30': 'ICMS30',
    '40': 'ICMS40', '41': 'ICMS40', '50': 'ICMS40',
    '51': 'ICMS51', '60': 'ICMS60', '70': 'ICMS70', '90': 'ICMS90',
  }
  return map[cst] || 'ICMS00'
}

function buildPIS(pis: TributosPISCOFINS | undefined): string {
  if (!pis) {
    return `<PIS>\n<PISOutr>\n<CST>99</CST>\n<vBC>0.00</vBC>\n<pPIS>0.00</pPIS>\n<vPIS>0.00</vPIS>\n</PISOutr>\n</PIS>\n`
  }
  const cst = pis.cst.padStart(2, '0')
  if (['01', '02'].includes(cst)) {
    return `<PIS>\n<PISAliq>\n<CST>${cst}</CST>\n<vBC>${fmtDec(pis.baseCalculo)}</vBC>\n<pPIS>${fmtDec(pis.aliquota, 4)}</pPIS>\n<vPIS>${fmtDec(pis.valor)}</vPIS>\n</PISAliq>\n</PIS>\n`
  }
  if (['04', '05', '06', '07', '08', '09'].includes(cst)) {
    return `<PIS>\n<PISNT>\n<CST>${cst}</CST>\n</PISNT>\n</PIS>\n`
  }
  return `<PIS>\n<PISOutr>\n<CST>${cst}</CST>\n<vBC>${fmtDec(pis.baseCalculo)}</vBC>\n<pPIS>${fmtDec(pis.aliquota, 4)}</pPIS>\n<vPIS>${fmtDec(pis.valor)}</vPIS>\n</PISOutr>\n</PIS>\n`
}

function buildCOFINS(cofins: TributosPISCOFINS | undefined): string {
  if (!cofins) {
    return `<COFINS>\n<COFINSOutr>\n<CST>99</CST>\n<vBC>0.00</vBC>\n<pCOFINS>0.00</pCOFINS>\n<vCOFINS>0.00</vCOFINS>\n</COFINSOutr>\n</COFINS>\n`
  }
  const cst = cofins.cst.padStart(2, '0')
  if (['01', '02'].includes(cst)) {
    return `<COFINS>\n<COFINSAliq>\n<CST>${cst}</CST>\n<vBC>${fmtDec(cofins.baseCalculo)}</vBC>\n<pCOFINS>${fmtDec(cofins.aliquota, 4)}</pCOFINS>\n<vCOFINS>${fmtDec(cofins.valor)}</vCOFINS>\n</COFINSAliq>\n</COFINS>\n`
  }
  if (['04', '05', '06', '07', '08', '09'].includes(cst)) {
    return `<COFINS>\n<COFINSNT>\n<CST>${cst}</CST>\n</COFINSNT>\n</COFINS>\n`
  }
  return `<COFINS>\n<COFINSOutr>\n<CST>${cst}</CST>\n<vBC>${fmtDec(cofins.baseCalculo)}</vBC>\n<pCOFINS>${fmtDec(cofins.aliquota, 4)}</pCOFINS>\n<vCOFINS>${fmtDec(cofins.valor)}</vCOFINS>\n</COFINSOutr>\n</COFINS>\n`
}

/** CSTs de IPI não tributados (grupo IPINT). 00, 49, 50 e 99 vão em IPITrib. */
const CST_IPI_NT = ['01', '02', '03', '04', '05', '51', '52', '53', '54', '55']

function buildIPI(ipi: TributosIPI): string {
  const cst = ipi.cst.padStart(2, '0')
  // cEnq é obrigatório no grupo IPI (999 = tributação normal / sem enquadramento específico).
  const cEnq = /^\d{3}$/.test(ipi.cEnq ?? '') ? ipi.cEnq : '999'
  if (CST_IPI_NT.includes(cst)) {
    return `<IPI>\n<cEnq>${cEnq}</cEnq>\n<IPINT>\n<CST>${cst}</CST>\n</IPINT>\n</IPI>\n`
  }
  return `<IPI>\n<cEnq>${cEnq}</cEnq>\n<IPITrib>\n<CST>${cst}</CST>\n<vBC>${fmtDec(ipi.baseCalculo)}</vBC>\n<pIPI>${fmtDec(ipi.aliquota)}</pIPI>\n<vIPI>${fmtDec(ipi.valor)}</vIPI>\n</IPITrib>\n</IPI>\n`
}

/** CSTs/CSOSN de ICMS cuja base entra no total vBC (há ICMS próprio destacado). */
const CST_COM_BC = new Set(['00', '10', '20', '51', '70', '90', '900'])

export interface TotaisNFe {
  vBC: number; vICMS: number; vFCP: number; vBCST: number; vST: number; vFCPST: number
  vFCPUFDest: number; vICMSUFDest: number; vICMSUFRemet: number
  vProd: number; vFrete: number; vSeg: number; vDesc: number; vIPI: number; vPIS: number; vCOFINS: number; vOutro: number
  vNF: number
  vTotTrib: number
}

/** Totais da nota = soma dos itens (regras de validação W da SEFAZ). Função pura. */
export function calcularTotaisNFe(itens: DadosItemNFe[]): TotaisNFe {
  const t: TotaisNFe = {
    vBC: 0, vICMS: 0, vFCP: 0, vBCST: 0, vST: 0, vFCPST: 0, vFCPUFDest: 0, vICMSUFDest: 0, vICMSUFRemet: 0,
    vProd: 0, vFrete: 0, vSeg: 0, vDesc: 0, vIPI: 0, vPIS: 0, vCOFINS: 0, vOutro: 0, vNF: 0, vTotTrib: 0,
  }
  for (const item of itens) {
    t.vProd += item.valorTotal
    t.vDesc += item.valorDesconto || 0
    t.vFrete += item.valorFrete || 0
    t.vSeg += item.valorSeguro || 0
    t.vOutro += item.valorOutras || 0
    const icms = item.icms
    if (icms) {
      const codigo = (icms.csosn || icms.cst || '').trim()
      const cst = codigo.length === 3 ? codigo : codigo.padStart(2, '0')
      if (CST_COM_BC.has(cst) && icms.baseCalculo > 0) {
        t.vBC += icms.baseCalculo
        t.vICMS += icms.valor
      }
      t.vFCP += icms.fcpValor || 0
      t.vBCST += icms.baseCalcST || 0
      t.vST += icms.valorST || 0
      t.vFCPST += icms.fcpSTValor || 0
    }
    if (item.icmsUfDest) {
      t.vFCPUFDest += item.icmsUfDest.vFCPUFDest
      t.vICMSUFDest += item.icmsUfDest.vICMSUFDest
      t.vICMSUFRemet += item.icmsUfDest.vICMSUFRemet
    }
    if (item.ipi && !CST_IPI_NT.includes(item.ipi.cst.padStart(2, '0'))) t.vIPI += item.ipi.valor
    if (item.pis) t.vPIS += item.pis.valor
    if (item.cofins) t.vCOFINS += item.cofins.valor
    t.vTotTrib += Number(item.vTotTrib) || 0
  }
  for (const k of Object.keys(t) as Array<keyof TotaisNFe>) t[k] = r2(t[k])
  // vNF = vProd − vDesc + vST + vFCPST + vFrete + vSeg + vOutro + vII + vIPI (+ vIPIDevol)
  t.vNF = r2(t.vProd - t.vDesc + t.vST + t.vFCPST + t.vFrete + t.vSeg + t.vOutro + t.vIPI)
  return t
}

function buildTotal(dados: DadosNFe): string {
  const t = calcularTotaisNFe(dados.itens)
  const totIbs = somarIbsCbs(dados.itens.map((i) => i.ibsCbs))
  // vNFTot (valor total com IBS/CBS) só a partir da cobrança efetiva (2027).
  const anoEmissao = new Date(dados.dataEmissao.getTime() - 3 * 60 * 60 * 1000).getUTCFullYear()
  const vNFTot = totIbs && anoEmissao >= 2027 ? r2(t.vNF + totIbs.vIBS + totIbs.vCBS) : null

  return `<total>
<ICMSTot>
<vBC>${fmtDec(t.vBC)}</vBC>
<vICMS>${fmtDec(t.vICMS)}</vICMS>
<vICMSDeson>0.00</vICMSDeson>
<vFCPUFDest>${fmtDec(t.vFCPUFDest)}</vFCPUFDest>
<vICMSUFDest>${fmtDec(t.vICMSUFDest)}</vICMSUFDest>
<vICMSUFRemet>${fmtDec(t.vICMSUFRemet)}</vICMSUFRemet>
<vFCP>${fmtDec(t.vFCP)}</vFCP>
<vBCST>${fmtDec(t.vBCST)}</vBCST>
<vST>${fmtDec(t.vST)}</vST>
<vFCPST>${fmtDec(t.vFCPST)}</vFCPST>
<vFCPSTRet>0.00</vFCPSTRet>
<vProd>${fmtDec(t.vProd)}</vProd>
<vFrete>${fmtDec(t.vFrete)}</vFrete>
<vSeg>${fmtDec(t.vSeg)}</vSeg>
<vDesc>${fmtDec(t.vDesc)}</vDesc>
<vII>0.00</vII>
<vIPI>${fmtDec(t.vIPI)}</vIPI>
<vIPIDevol>0.00</vIPIDevol>
<vPIS>${fmtDec(t.vPIS)}</vPIS>
<vCOFINS>${fmtDec(t.vCOFINS)}</vCOFINS>
<vOutro>${fmtDec(t.vOutro)}</vOutro>
<vNF>${fmtDec(t.vNF)}</vNF>
${t.vTotTrib > 0 ? `<vTotTrib>${fmtDec(t.vTotTrib)}</vTotTrib>\n` : ''}</ICMSTot>
${totIbs ? buildIBSCBSTot(totIbs) : ''}${vNFTot != null ? `<vNFTot>${fmtDec(vNFTot)}</vNFTot>\n` : ''}</total>`
}

function buildTransp(transp: DadosTransporte | undefined): string {
  const modFrete = transp?.modalidadeFrete ?? 9
  let xml = `<transp>\n<modFrete>${modFrete}</modFrete>\n`

  if (transp?.transportadoraCnpj) {
    xml += `<transporta>\n`
    xml += `<CNPJ>${transp.transportadoraCnpj}</CNPJ>\n`
    if (transp.transportadoraRazao) {
      xml += `<xNome>${escXml(transp.transportadoraRazao)}</xNome>\n`
    }
    if (transp.transportadoraIE) {
      xml += `<IE>${transp.transportadoraIE}</IE>\n`
    }
    if (transp.transportadoraEndereco) {
      xml += `<xEnder>${escXml(transp.transportadoraEndereco)}</xEnder>\n`
    }
    if (transp.transportadoraMunicipio) {
      xml += `<xMun>${escXml(transp.transportadoraMunicipio)}</xMun>\n`
    }
    if (transp.transportadoraUF) {
      xml += `<UF>${transp.transportadoraUF}</UF>\n`
    }
    xml += `</transporta>\n`
  }

  if (transp?.volumes && transp.volumes.length > 0) {
    for (const vol of transp.volumes) {
      xml += `<vol>\n`
      xml += `<qVol>${vol.quantidade}</qVol>\n`
      if (vol.especie) xml += `<esp>${escXml(vol.especie)}</esp>\n`
      if (vol.pesoLiquido != null) xml += `<pesoL>${fmtDec(vol.pesoLiquido, 3)}</pesoL>\n`
      if (vol.pesoBruto != null) xml += `<pesoB>${fmtDec(vol.pesoBruto, 3)}</pesoB>\n`
      xml += `</vol>\n`
    }
  }

  xml += '</transp>'
  return xml
}

/**
 * Grupo cobr (fatura + duplicatas), entre transp e pag. Duplicata: nDup de 3 dígitos (001, 002…),
 * dVenc AAAA-MM-DD, vDup > 0. Igual às NF-e da Wega (311 de 417 com duplicatas).
 */
export function buildCobr(cobr: DadosCobranca | undefined): string {
  if (!cobr || !cobr.duplicatas?.length) return ''
  const dia = (d: Date) => {
    const b = new Date(d.getTime() - 3 * 3600_000)
    return b.toISOString().slice(0, 10)
  }
  let xml = '<cobr>\n<fat>\n'
  xml += `<nFat>${escXml(String(cobr.numeroFatura).slice(0, 60))}</nFat>\n`
  xml += `<vOrig>${fmtDec(cobr.valorOriginal)}</vOrig>\n`
  xml += `<vDesc>${fmtDec(cobr.valorDesconto ?? 0)}</vDesc>\n`
  xml += `<vLiq>${fmtDec(cobr.valorLiquido)}</vLiq>\n`
  xml += '</fat>\n'
  for (const d of cobr.duplicatas.slice(0, 120)) {
    if (!(d.valor > 0)) continue
    xml += `<dup>\n<nDup>${escXml(String(d.numero).slice(0, 60))}</nDup>\n<dVenc>${dia(d.vencimento)}</dVenc>\n<vDup>${fmtDec(d.valor)}</vDup>\n</dup>\n`
  }
  xml += '</cobr>'
  return xml
}

function buildPag(pagamentos: DadosPagamento[] | undefined): string {
  let xml = '<pag>\n'
  if (!pagamentos || pagamentos.length === 0) {
    xml += `<detPag>\n<tPag>90</tPag>\n<vPag>0.00</vPag>\n</detPag>\n`
  } else {
    for (const pag of pagamentos) {
      xml += `<detPag>\n`
      xml += `<tPag>${pag.formaPagamento.padStart(2, '0')}</tPag>\n`
      xml += `<vPag>${fmtDec(pag.valor)}</vPag>\n`
      xml += `</detPag>\n`
    }
  }
  xml += '</pag>'
  return xml
}

function buildInfAdic(info: string | undefined): string {
  if (!info) return ''
  return `<infAdic>\n<infCpl>${escXml(info)}</infCpl>\n</infAdic>`
}

/** Grupo exporta (após infAdic): UF e local de embarque/transposição de fronteira. */
export function buildExporta(exp: DadosExportacaoNFe | undefined): string {
  if (!exp) return ''
  return `<exporta>\n<UFSaidaPais>${escXml(exp.ufSaidaPais)}</UFSaidaPais>\n<xLocExporta>${escXml(exp.localExportacao)}</xLocExporta>\n${
    exp.localDespacho ? `<xLocDespacho>${escXml(exp.localDespacho)}</xLocDespacho>\n` : ''
  }</exporta>`
}

/**
 * Grupo infRespTec (responsável técnico) — obrigatório na NF-e/NFC-e 4.00.
 * Só é emitido quando há CNPJ do responsável técnico cadastrado.
 */
function buildInfRespTec(respTec: DadosRespTec | undefined): string {
  if (!respTec || !respTec.cnpj) return ''
  return `<infRespTec>
<CNPJ>${respTec.cnpj}</CNPJ>
<xContato>${escXml(respTec.contato)}</xContato>
<email>${escXml(respTec.email)}</email>
<fone>${respTec.fone}</fone>
</infRespTec>`
}

// === Função principal exportada ===

/**
 * Monta o XML completo da NF-e layout 4.00.
 * Retorna string XML pronta para assinatura digital.
 *
 * @param dados - Dados completos da NF-e
 * @returns XML string com namespace http://www.portalfiscal.inf.br/nfe
 */
export function buildNFeXml(dadosEntrada: DadosNFe): string {
  // Frete/seguro/outras do total vão para os itens (o total da nota é a soma dos itens).
  const dados: DadosNFe = { ...dadosEntrada, itens: ratearAcessoriasNFe(dadosEntrada) }
  // Gera chave de acesso
  const chaveAcesso = gerarChaveAcesso({
    cUF: dados.cUF,
    dataEmissao: dados.dataEmissao,
    cnpj: dados.emitente.cnpj,
    modelo: dados.modelo,
    serie: dados.serie,
    nNF: dados.nNF,
    tpEmis: dados.tpEmis,
    cNF: dados.cNF,
  })

  const infNFe = [
    buildIde(dados, chaveAcesso),
    buildEmit(dados.emitente),
    buildDest(dados.destinatario),
    buildDet(dados.itens),
    buildTotal(dados),
    buildTransp(dados.transporte),
    buildCobr(dados.cobranca),
    buildPag(dados.pagamento),
    buildInfAdic(dados.informacoesAdicionais),
    buildExporta(dados.exportacao),
    buildInfRespTec(dados.respTec),
  ].filter(Boolean).join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<NFe xmlns="http://www.portalfiscal.inf.br/nfe">
<infNFe versao="4.00" Id="NFe${chaveAcesso}">
${infNFe}
</infNFe>
</NFe>`
}

export { UF_CODES }
