/**
 * MDF-e 3.00 — núcleo PURO (sem Prisma, sem rede): monta o XML do manifesto,
 * a chave de acesso, o QR Code, os eventos e os envelopes SOAP, e lê os
 * retornos da SEFAZ.
 *
 * Referências: MOC MDF-e 3.00a, NT 2025.001 (grupo de pagamento do frete
 * `infPag` obrigatório em vários casos) e NT 2026.001 (rejeição 684: CIOT
 * obrigatório no rodoviário de carga de terceiros, produção desde 23/11/2026).
 *
 * Autorizador: SVRS para todas as UFs. Autorização SÍNCRONA (MDFeRecepcaoSinc),
 * conteúdo GZip+Base64 dentro de <mdfeDadosMsg>, igual ao padrão já validado
 * no CT-e 4.00. Eventos e consultas vão em texto puro.
 *
 * ⚠️ Ordem dos grupos segue o XSD; qualquer ajuste aqui deve ser conferido em
 * homologação (`ambiente = 2`) antes de produção.
 */
import { gzipSync } from 'node:zlib'

export const NS_MDFE = 'http://www.portalfiscal.inf.br/mdfe'
export const VERSAO_MDFE = '3.00'

export const UF_CODIGO: Record<string, number> = {
  RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17, MA: 21, PI: 22, CE: 23, RN: 24, PB: 25, PE: 26, AL: 27,
  SE: 28, BA: 29, MG: 31, ES: 32, RJ: 33, SP: 35, PR: 41, SC: 42, RS: 43, MS: 50, MT: 51, GO: 52, DF: 53,
}

// ─── Tipos de entrada ────────────────────────────────────────────────────────

export interface EnderecoEmit {
  logradouro: string
  numero: string
  complemento?: string
  bairro: string
  codigoMunicipio: string
  municipio: string
  cep?: string
  uf: string
  telefone?: string
  email?: string
}

export interface CondutorMdfe { nome: string; cpf: string }

export interface VeiculoTracaoMdfe {
  codigoInterno?: string
  placa: string
  renavam?: string
  tara: number
  capKG?: number
  capM3?: number
  /** Proprietário quando o veículo NÃO é do emitente */
  proprietario?: { cpfCnpj: string; rntrc?: string; nome: string; ie?: string; uf: string; tpProp: 0 | 1 | 2 }
  condutores: CondutorMdfe[]
  /** 01 Truck, 02 Toco, 03 Cavalo Mecânico, 04 VAN, 05 Utilitário, 06 Outros */
  tpRod: string
  /** 00 não aplicável, 01 Aberta, 02 Fechada/Baú, 03 Granelera, 04 Porta Container, 05 Sider */
  tpCar: string
  uf: string
}

export interface VeiculoReboqueMdfe {
  codigoInterno?: string
  placa: string
  renavam?: string
  tara: number
  capKG: number
  capM3?: number
  proprietario?: VeiculoTracaoMdfe['proprietario']
  tpCar: string
  uf: string
}

export interface CiotMdfe { ciot: string; cpfCnpj: string }

export interface ValePedagioMdfe {
  cnpjFornecedor: string
  cpfCnpjPagador?: string
  numeroCompra: string
  valor: number
  /** 01 TAG, 02 Cupom, 03 Cartão */
  tipo?: string
}

export interface ContratanteMdfe { nome?: string; cpfCnpj: string }

export interface ComponentePagamento {
  /** 01 Vale Pedágio, 02 Impostos/taxas/contribuições, 03 Despesas (bancárias, meios de pagamento, outras), 04 Frete, 99 Outros */
  tipo: string
  valor: number
  descricao?: string
}

export interface PagamentoFreteMdfe {
  nome?: string
  cpfCnpj: string
  componentes: ComponentePagamento[]
  valorContrato: number
  /** 0 = à vista, 1 = a prazo */
  indPag: 0 | 1
  valorAdiantamento?: number
  parcelas?: Array<{ numero: string; vencimento: string; valor: number }>
  /** Banco: código do banco + agência, OU CNPJ da IPEF, OU chave PIX */
  banco?: { codigoBanco?: string; agencia?: string; cnpjIpef?: string; pix?: string }
  /** Operação de alto desempenho (NT 2025.001) */
  altoDesempenho?: boolean
}

export interface DocumentoDescarga {
  codigoMunicipio: string
  municipio: string
  nfe?: string[]
  cte?: string[]
}

export interface SeguroMdfe {
  /** 1 = emitente, 2 = contratante */
  responsavel: 1 | 2
  cpfCnpjResponsavel?: string
  seguradora?: { nome: string; cnpj: string }
  apolice?: string
  averbacoes?: string[]
}

export interface ProdutoPredominante {
  /** 01 Granel sólido, 02 Granel líquido, 03 Frigorificada, 04 Conteinerizada, 05 Carga Geral, 06 Neogranel, 07 Perigosa granel sólido, 08 Perigosa granel líquido, 09 Perigosa frigorificada, 10 Perigosa conteinerizada, 11 Perigosa carga geral */
  tpCarga: string
  descricao: string
  ean?: string
  ncm?: string
  /** Carga lotação (1 documento): CEP de carregamento e descarregamento */
  lotacao?: { cepCarrega?: string; latCarrega?: string; lonCarrega?: string; cepDescarrega?: string; latDescarrega?: string; lonDescarrega?: string }
}

export interface DadosMdfeV3 {
  uf: string
  ambiente: 1 | 2
  /** 1 = prestador de serviço de transporte; 2 = transporte de carga própria; 3 = prestador com CT-e globalizado */
  tpEmit: 1 | 2 | 3
  /** 1 ETC, 2 TAC, 3 CTC (só quando tpEmit = 1 e o veículo é de terceiros) */
  tpTransp?: 1 | 2 | 3
  serie: number
  numero: number
  codigoNumerico: string
  tpEmis?: 1 | 2
  dataEmissao: Date
  ufInicio: string
  ufFim: string
  municipiosCarregamento: Array<{ codigo: string; nome: string }>
  ufsPercurso?: string[]
  dataInicioViagem?: Date
  carregamentoPosterior?: boolean
  emitente: { cnpj: string; ie: string; razaoSocial: string; nomeFantasia?: string; endereco: EnderecoEmit }
  rntrc?: string
  ciot?: CiotMdfe[]
  valePedagio?: ValePedagioMdfe[]
  contratantes?: ContratanteMdfe[]
  pagamentos?: PagamentoFreteMdfe[]
  veiculo: VeiculoTracaoMdfe
  reboques?: VeiculoReboqueMdfe[]
  lacresRodo?: string[]
  descargas: DocumentoDescarga[]
  seguros?: SeguroMdfe[]
  produto: ProdutoPredominante
  totais: { valorCarga: number; unidade: 'KG' | 'TON'; pesoCarga: number }
  lacres?: string[]
  autorizadosXml?: string[]
  infAdFisco?: string
  infCpl?: string
  responsavelTecnico?: { cnpj: string; contato: string; email: string; fone: string }
}

// ─── Utilidades ──────────────────────────────────────────────────────────────

export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
}

const dig = (v: unknown) => String(v ?? '').replace(/\D/g, '')
const dec2 = (n: number) => (Math.round((Number(n) + Number.EPSILON) * 100) / 100).toFixed(2)
const dec4 = (n: number) => (Math.round((Number(n) + Number.EPSILON) * 10000) / 10000).toFixed(4)
const tag = (nome: string, v: unknown) => (v === undefined || v === null || v === '' ? '' : `<${nome}>${esc(v)}</${nome}>`)
const docTag = (doc: string) => {
  const d = dig(doc)
  return d.length === 11 ? `<CPF>${d}</CPF>` : `<CNPJ>${d}</CNPJ>`
}

/** Data/hora no fuso de Brasília (-03:00), sem o bug de UTC (ver CT-e, cStat 228). */
export function fmtDataHoraBrasilia(d: Date): string {
  const br = new Date(d.getTime() - 3 * 60 * 60 * 1000)
  return `${br.toISOString().slice(0, 19)}-03:00`
}

export function fmtDataBrasilia(d: Date): string {
  return new Date(d.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/** Dígito verificador mod 11 (mesma regra da NF-e/CT-e). */
export function digitoVerificador(chave43: string): number {
  let soma = 0
  let peso = 2
  for (let i = chave43.length - 1; i >= 0; i--) {
    soma += Number(chave43[i]) * peso
    peso = peso === 9 ? 2 : peso + 1
  }
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

/** Chave de acesso de 44 dígitos do MDF-e (modelo 58). */
export function chaveAcessoMdfe(d: Pick<DadosMdfeV3, 'uf' | 'dataEmissao' | 'serie' | 'numero' | 'codigoNumerico' | 'tpEmis'> & { cnpj: string }): string {
  const cUF = UF_CODIGO[d.uf]
  if (!cUF) throw new Error(`UF inválida: ${d.uf}`)
  const br = new Date(d.dataEmissao.getTime() - 3 * 60 * 60 * 1000)
  const aamm = `${String(br.getUTCFullYear()).slice(2)}${String(br.getUTCMonth() + 1).padStart(2, '0')}`
  const base =
    String(cUF).padStart(2, '0') +
    aamm +
    dig(d.cnpj).padStart(14, '0') +
    '58' +
    String(d.serie).padStart(3, '0') +
    String(d.numero).padStart(9, '0') +
    String(d.tpEmis ?? 1) +
    dig(d.codigoNumerico).padStart(8, '0').slice(-8)
  return base + digitoVerificador(base)
}

export function urlQrCodeMdfe(chave: string, ambiente: number): string {
  return `https://dfe-portal.svrs.rs.gov.br/mdfe/qrCode?chMDFe=${chave}&amp;tpAmb=${ambiente}`
}

/** Código numérico aleatório de 8 dígitos diferente do número (regra da SEFAZ). */
export function gerarCodigoNumerico(numero: number): string {
  let c = ''
  do {
    c = String(Math.floor(Math.random() * 99999999)).padStart(8, '0')
  } while (c === String(numero).padStart(8, '0'))
  return c
}

// ─── Validação de negócio (antes de transmitir) ──────────────────────────────

export function validarDadosMdfe(d: DadosMdfeV3): string[] {
  const erros: string[] = []
  if (!UF_CODIGO[d.ufInicio]) erros.push('UF de início inválida')
  if (!UF_CODIGO[d.ufFim]) erros.push('UF de fim inválida')
  if (!d.municipiosCarregamento.length) erros.push('Informe ao menos um município de carregamento')
  for (const m of d.municipiosCarregamento) if (!/^\d{7}$/.test(m.codigo)) erros.push(`Código IBGE de carregamento inválido: ${m.codigo}`)
  if (!d.descargas.length) erros.push('Informe ao menos um município de descarregamento com documentos')
  let qNFe = 0
  let qCTe = 0
  for (const x of d.descargas) {
    if (!/^\d{7}$/.test(x.codigoMunicipio)) erros.push(`Código IBGE de descarregamento inválido: ${x.codigoMunicipio}`)
    for (const c of x.nfe ?? []) { qNFe++; if (!/^\d{44}$/.test(c)) erros.push(`Chave de NF-e inválida: ${c}`) }
    for (const c of x.cte ?? []) { qCTe++; if (!/^\d{44}$/.test(c)) erros.push(`Chave de CT-e inválida: ${c}`) }
    if (!(x.nfe?.length || x.cte?.length)) erros.push(`Município ${x.municipio}: sem documento vinculado`)
  }
  if (d.tpEmit === 2 && qCTe > 0) erros.push('Transporte de carga própria (tpEmit 2) vincula NF-e, não CT-e')
  if (d.tpEmit === 1 && qNFe > 0 && qCTe === 0) erros.push('Prestador de serviço de transporte (tpEmit 1) vincula CT-e')
  const placa = d.veiculo.placa.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(placa)) erros.push(`Placa inválida: ${d.veiculo.placa}`)
  if (!d.veiculo.condutores.length) erros.push('Informe ao menos um condutor')
  for (const c of d.veiculo.condutores) if (dig(c.cpf).length !== 11) erros.push(`CPF do condutor inválido: ${c.nome}`)
  if (!(d.veiculo.tara > 0)) erros.push('Tara do veículo deve ser maior que zero')
  if (!d.produto?.descricao || !/^\d{2}$/.test(d.produto.tpCarga)) erros.push('Produto predominante obrigatório (tipo de carga com 2 dígitos e descrição)')
  if (!(d.totais.valorCarga > 0)) erros.push('Valor total da carga deve ser maior que zero')
  if (!(d.totais.pesoCarga > 0)) erros.push('Peso da carga deve ser maior que zero')
  // NT 2026.001 (rejeição 684): rodoviário de carga de TERCEIROS exige CIOT
  if (d.tpEmit !== 2 && !(d.ciot?.length)) erros.push('CIOT obrigatório para transporte de carga de terceiros (NT 2026.001, rejeição 684)')
  if (d.tpEmit !== 2 && !d.rntrc) erros.push('RNTRC do transportador obrigatório no transporte de carga de terceiros')
  // NT 2025.001: carga lotação (um único documento) exige o grupo de pagamento do frete
  const totalDocs = qNFe + qCTe
  if (d.tpEmit !== 2 && totalDocs === 1 && !(d.pagamentos?.length)) {
    erros.push('Carga lotação: informe o pagamento do frete (NT 2025.001)')
  }
  for (const p of d.pagamentos ?? []) {
    const soma = p.componentes.reduce((s, c) => s + c.valor, 0)
    if (Math.abs(soma - p.valorContrato) > 0.01) erros.push('Pagamento do frete: soma dos componentes difere do valor do contrato')
    if (p.indPag === 1 && !(p.parcelas?.length)) erros.push('Pagamento a prazo exige as parcelas')
    if (!p.banco || !(p.banco.pix || p.banco.cnpjIpef || (p.banco.codigoBanco && p.banco.agencia))) erros.push('Pagamento do frete: informe banco/agência, CNPJ da IPEF ou chave PIX')
  }
  return erros
}

// ─── XML do manifesto ────────────────────────────────────────────────────────

function proprietarioXml(p?: VeiculoTracaoMdfe['proprietario']): string {
  if (!p) return ''
  return `<prop>${docTag(p.cpfCnpj)}${tag('RNTRC', p.rntrc ? dig(p.rntrc).padStart(8, '0') : '')}${tag('xNome', p.nome)}${tag('IE', p.ie ?? '')}<UF>${esc(p.uf)}</UF><tpProp>${p.tpProp}</tpProp></prop>`
}

function infPagXml(p: PagamentoFreteMdfe): string {
  const comp = p.componentes
    .map((c) => `<Comp><tpComp>${esc(c.tipo.padStart(2, '0'))}</tpComp><vComp>${dec2(c.valor)}</vComp>${tag('xComp', c.descricao)}</Comp>`)
    .join('')
  const prazo = p.indPag === 1
    ? (p.parcelas ?? []).map((x) => `<infPrazo><nParcela>${esc(x.numero.padStart(3, '0'))}</nParcela><dVenc>${esc(x.vencimento)}</dVenc><vParcela>${dec2(x.valor)}</vParcela></infPrazo>`).join('')
    : ''
  const b = p.banco ?? {}
  const banco = b.pix
    ? `<infBanc><PIX>${esc(b.pix)}</PIX></infBanc>`
    : b.cnpjIpef
      ? `<infBanc><CNPJIPEF>${dig(b.cnpjIpef)}</CNPJIPEF></infBanc>`
      : `<infBanc><codBanco>${esc(b.codigoBanco)}</codBanco><codAgencia>${esc(b.agencia)}</codAgencia></infBanc>`
  return (
    `<infPag>${tag('xNome', p.nome)}${docTag(p.cpfCnpj)}${comp}<vContrato>${dec2(p.valorContrato)}</vContrato>` +
    `${p.altoDesempenho ? '<indAltoDesemp>1</indAltoDesemp>' : ''}<indPag>${p.indPag}</indPag>` +
    `${p.valorAdiantamento ? `<vAdiant>${dec2(p.valorAdiantamento)}</vAdiant>` : ''}${prazo}${banco}</infPag>`
  )
}

export function montarXmlMdfe(d: DadosMdfeV3): { xml: string; chave: string } {
  const cnpj = dig(d.emitente.cnpj)
  const chave = chaveAcessoMdfe({ ...d, cnpj })
  const cDV = chave.slice(-1)
  const placa = (p: string) => p.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const e = d.emitente.endereco

  const ide =
    `<ide><cUF>${UF_CODIGO[d.uf]}</cUF><tpAmb>${d.ambiente}</tpAmb><tpEmit>${d.tpEmit}</tpEmit>` +
    `${d.tpTransp ? `<tpTransp>${d.tpTransp}</tpTransp>` : ''}<mod>58</mod><serie>${d.serie}</serie><nMDF>${d.numero}</nMDF>` +
    `<cMDF>${dig(d.codigoNumerico).padStart(8, '0').slice(-8)}</cMDF><cDV>${cDV}</cDV><modal>1</modal>` +
    `<dhEmi>${fmtDataHoraBrasilia(d.dataEmissao)}</dhEmi><tpEmis>${d.tpEmis ?? 1}</tpEmis><procEmi>0</procEmi><verProc>VIZOR-1.0</verProc>` +
    `<UFIni>${d.ufInicio}</UFIni><UFFim>${d.ufFim}</UFFim>` +
    d.municipiosCarregamento.map((m) => `<infMunCarrega><cMunCarrega>${m.codigo}</cMunCarrega><xMunCarrega>${esc(m.nome)}</xMunCarrega></infMunCarrega>`).join('') +
    (d.ufsPercurso ?? []).filter((u) => u !== d.ufInicio && u !== d.ufFim).map((u) => `<infPercurso><UFPer>${u}</UFPer></infPercurso>`).join('') +
    (d.dataInicioViagem ? `<dhIniViagem>${fmtDataHoraBrasilia(d.dataInicioViagem)}</dhIniViagem>` : '') +
    (d.carregamentoPosterior ? '<indCarregaPosterior>1</indCarregaPosterior>' : '') +
    `</ide>`

  const emit =
    `<emit><CNPJ>${cnpj}</CNPJ><IE>${dig(d.emitente.ie) || esc(d.emitente.ie)}</IE><xNome>${esc(d.emitente.razaoSocial)}</xNome>${tag('xFant', d.emitente.nomeFantasia)}` +
    `<enderEmit><xLgr>${esc(e.logradouro)}</xLgr><nro>${esc(e.numero || 'S/N')}</nro>${tag('xCpl', e.complemento)}<xBairro>${esc(e.bairro)}</xBairro>` +
    `<cMun>${e.codigoMunicipio}</cMun><xMun>${esc(e.municipio)}</xMun>${tag('CEP', dig(e.cep))}<UF>${e.uf}</UF>${tag('fone', dig(e.telefone))}${tag('email', e.email)}</enderEmit></emit>`

  const temAntt = !!(d.rntrc || d.ciot?.length || d.valePedagio?.length || d.contratantes?.length || d.pagamentos?.length)
  const infANTT = temAntt
    ? `<infANTT>${tag('RNTRC', d.rntrc ? dig(d.rntrc).padStart(8, '0') : '')}` +
      (d.ciot ?? []).map((c) => `<infCIOT><CIOT>${dig(c.ciot)}</CIOT>${docTag(c.cpfCnpj)}</infCIOT>`).join('') +
      (d.valePedagio?.length
        ? `<valePed>${d.valePedagio.map((v) => `<disp><CNPJForn>${dig(v.cnpjFornecedor)}</CNPJForn>${v.cpfCnpjPagador ? (dig(v.cpfCnpjPagador).length === 11 ? `<CPFPg>${dig(v.cpfCnpjPagador)}</CPFPg>` : `<CNPJPg>${dig(v.cpfCnpjPagador)}</CNPJPg>`) : ''}<nCompra>${esc(v.numeroCompra)}</nCompra><vValePed>${dec2(v.valor)}</vValePed>${tag('tpValePed', v.tipo)}</disp>`).join('')}</valePed>`
        : '') +
      (d.contratantes ?? []).map((c) => `<infContratante>${tag('xNome', c.nome)}${docTag(c.cpfCnpj)}</infContratante>`).join('') +
      (d.pagamentos ?? []).map(infPagXml).join('') +
      `</infANTT>`
    : ''

  const v = d.veiculo
  const veicTracao =
    `<veicTracao>${tag('cInt', v.codigoInterno)}<placa>${placa(v.placa)}</placa>${tag('RENAVAM', dig(v.renavam))}<tara>${Math.round(v.tara)}</tara>` +
    `${v.capKG ? `<capKG>${Math.round(v.capKG)}</capKG>` : ''}${v.capM3 ? `<capM3>${Math.round(v.capM3)}</capM3>` : ''}${proprietarioXml(v.proprietario)}` +
    v.condutores.map((c) => `<condutor><xNome>${esc(c.nome)}</xNome><CPF>${dig(c.cpf)}</CPF></condutor>`).join('') +
    `<tpRod>${v.tpRod.padStart(2, '0')}</tpRod><tpCar>${v.tpCar.padStart(2, '0')}</tpCar><UF>${v.uf}</UF></veicTracao>`

  const reboques = (d.reboques ?? [])
    .map((r) =>
      `<veicReboque>${tag('cInt', r.codigoInterno)}<placa>${placa(r.placa)}</placa>${tag('RENAVAM', dig(r.renavam))}<tara>${Math.round(r.tara)}</tara>` +
      `<capKG>${Math.round(r.capKG)}</capKG>${r.capM3 ? `<capM3>${Math.round(r.capM3)}</capM3>` : ''}${proprietarioXml(r.proprietario)}<tpCar>${r.tpCar.padStart(2, '0')}</tpCar><UF>${r.uf}</UF></veicReboque>`,
    )
    .join('')

  const lacRodo = (d.lacresRodo ?? []).map((l) => `<lacRodo><nLacre>${esc(l)}</nLacre></lacRodo>`).join('')
  const infModal = `<infModal versaoModal="${VERSAO_MDFE}"><rodo>${infANTT}${veicTracao}${reboques}${lacRodo}</rodo></infModal>`

  let qNFe = 0
  let qCTe = 0
  const infDoc =
    `<infDoc>` +
    d.descargas
      .map((x) => {
        const ctes = (x.cte ?? []).map((c) => { qCTe++; return `<infCTe><chCTe>${c}</chCTe></infCTe>` }).join('')
        const nfes = (x.nfe ?? []).map((c) => { qNFe++; return `<infNFe><chNFe>${c}</chNFe></infNFe>` }).join('')
        return `<infMunDescarga><cMunDescarga>${x.codigoMunicipio}</cMunDescarga><xMunDescarga>${esc(x.municipio)}</xMunDescarga>${ctes}${nfes}</infMunDescarga>`
      })
      .join('') +
    `</infDoc>`

  const seg = (d.seguros ?? [])
    .map((s) =>
      `<seg><infResp><respSeg>${s.responsavel}</respSeg>${s.cpfCnpjResponsavel ? docTag(s.cpfCnpjResponsavel) : ''}</infResp>` +
      `${s.seguradora ? `<infSeg><xSeg>${esc(s.seguradora.nome)}</xSeg><CNPJ>${dig(s.seguradora.cnpj)}</CNPJ></infSeg>` : ''}` +
      `${tag('nApol', s.apolice)}${(s.averbacoes ?? []).map((a) => `<nAver>${esc(a)}</nAver>`).join('')}</seg>`,
    )
    .join('')

  const p = d.produto
  const lot = p.lotacao
  const local = (cep?: string, lat?: string, lon?: string) =>
    cep ? `<CEP>${dig(cep).padStart(8, '0')}</CEP>` : `<latitude>${esc(lat)}</latitude><longitude>${esc(lon)}</longitude>`
  const infLotacao = lot && (lot.cepCarrega || lot.latCarrega) && (lot.cepDescarrega || lot.latDescarrega)
    ? `<infLotacao><infLocalCarrega>${local(lot.cepCarrega, lot.latCarrega, lot.lonCarrega)}</infLocalCarrega><infLocalDescarrega>${local(lot.cepDescarrega, lot.latDescarrega, lot.lonDescarrega)}</infLocalDescarrega></infLotacao>`
    : ''
  const prodPred = `<prodPred><tpCarga>${p.tpCarga}</tpCarga><xProd>${esc(p.descricao).substring(0, 120)}</xProd>${tag('cEAN', p.ean)}${tag('NCM', dig(p.ncm))}${infLotacao}</prodPred>`

  const tot =
    `<tot>${qCTe ? `<qCTe>${qCTe}</qCTe>` : ''}${qNFe ? `<qNFe>${qNFe}</qNFe>` : ''}<vCarga>${dec2(d.totais.valorCarga)}</vCarga>` +
    `<cUnid>${d.totais.unidade === 'TON' ? '02' : '01'}</cUnid><qCarga>${dec4(d.totais.pesoCarga)}</qCarga></tot>`

  const lacres = (d.lacres ?? []).map((l) => `<lacres><nLacre>${esc(l)}</nLacre></lacres>`).join('')
  const autXML = (d.autorizadosXml ?? []).map((x) => `<autXML>${docTag(x)}</autXML>`).join('')
  const infAdic = d.infAdFisco || d.infCpl ? `<infAdic>${tag('infAdFisco', d.infAdFisco)}${tag('infCpl', d.infCpl)}</infAdic>` : ''
  const rt = d.responsavelTecnico
  const infRespTec = rt
    ? `<infRespTec><CNPJ>${dig(rt.cnpj)}</CNPJ><xContato>${esc(rt.contato)}</xContato><email>${esc(rt.email)}</email><fone>${dig(rt.fone)}</fone></infRespTec>`
    : ''

  const xml =
    `<MDFe xmlns="${NS_MDFE}"><infMDFe versao="${VERSAO_MDFE}" Id="MDFe${chave}">` +
    ide + emit + infModal + infDoc + seg + prodPred + tot + lacres + autXML + infAdic + infRespTec +
    `</infMDFe><infMDFeSupl><qrCodMDFe>${urlQrCodeMdfe(chave, d.ambiente)}</qrCodMDFe></infMDFeSupl></MDFe>`
  return { xml, chave }
}

// ─── Eventos ────────────────────────────────────────────────────────────────

export const TP_EVENTO = {
  CANCELAMENTO: '110111',
  ENCERRAMENTO: '110112',
  INCLUSAO_CONDUTOR: '110114',
  INCLUSAO_DFE: '110115',
  PAGAMENTO_OPERACAO: '110116',
} as const

export function detEncerramento(p: { protocolo: string; dataEncerramento: Date; uf: string; codigoMunicipio: string }) {
  return `<evEncMDFe><descEvento>Encerramento</descEvento><nProt>${dig(p.protocolo)}</nProt><dtEnc>${fmtDataBrasilia(p.dataEncerramento)}</dtEnc><cUF>${UF_CODIGO[p.uf]}</cUF><cMun>${p.codigoMunicipio}</cMun></evEncMDFe>`
}

export function detCancelamento(p: { protocolo: string; justificativa: string }) {
  return `<evCancMDFe><descEvento>Cancelamento</descEvento><nProt>${dig(p.protocolo)}</nProt><xJust>${esc(p.justificativa)}</xJust></evCancMDFe>`
}

export function detInclusaoCondutor(p: { nome: string; cpf: string }) {
  return `<evIncCondutorMDFe><descEvento>Inclusao Condutor</descEvento><condutor><xNome>${esc(p.nome)}</xNome><CPF>${dig(p.cpf)}</CPF></condutor></evIncCondutorMDFe>`
}

export function detInclusaoDFe(p: { protocolo: string; codigoMunicipioCarrega: string; municipioCarrega: string; descargas: Array<{ codigoMunicipio: string; municipio: string; chaveNFe: string }> }) {
  return (
    `<evIncDFeMDFe><descEvento>Inclusao DF-e</descEvento><nProt>${dig(p.protocolo)}</nProt><cMunCarrega>${p.codigoMunicipioCarrega}</cMunCarrega><xMunCarrega>${esc(p.municipioCarrega)}</xMunCarrega>` +
    p.descargas.map((x) => `<infDoc><cMunDescarga>${x.codigoMunicipio}</cMunDescarga><xMunDescarga>${esc(x.municipio)}</xMunDescarga><chNFe>${x.chaveNFe}</chNFe></infDoc>`).join('') +
    `</evIncDFeMDFe>`
  )
}

export function detPagamentoOperacao(p: { protocolo: string; qtdViagens: number; numeroViagem: number; pagamentos: PagamentoFreteMdfe[] }) {
  return (
    `<evPagtoOperMDFe><descEvento>Pagamento Operacao MDF-e</descEvento><nProt>${dig(p.protocolo)}</nProt>` +
    `<infViagens><qtdViagens>${String(p.qtdViagens).padStart(5, '0')}</qtdViagens><nroViagem>${String(p.numeroViagem).padStart(5, '0')}</nroViagem></infViagens>` +
    p.pagamentos.map(infPagXml).join('') +
    `</evPagtoOperMDFe>`
  )
}

export function montarXmlEvento(p: { chave: string; cnpj: string; ambiente: number; tpEvento: string; sequencia: number; det: string; data?: Date }) {
  // Id = "ID" + tpEvento + chave + nSeqEvento com 2 dígitos (padrão MDF-e 3.00; conferir na homologação)
  const id = `ID${p.tpEvento}${p.chave}${String(p.sequencia).padStart(2, '0')}`
  return (
    `<eventoMDFe xmlns="${NS_MDFE}" versao="${VERSAO_MDFE}"><infEvento Id="${id}"><cOrgao>${p.chave.slice(0, 2)}</cOrgao><tpAmb>${p.ambiente}</tpAmb>` +
    `<CNPJ>${dig(p.cnpj)}</CNPJ><chMDFe>${p.chave}</chMDFe><dhEvento>${fmtDataHoraBrasilia(p.data ?? new Date())}</dhEvento><tpEvento>${p.tpEvento}</tpEvento>` +
    `<nSeqEvento>${p.sequencia}</nSeqEvento><detEvento versaoEvento="${VERSAO_MDFE}">${p.det}</detEvento></infEvento></eventoMDFe>`
  )
}

// ─── Consultas ──────────────────────────────────────────────────────────────

export const xmlConsultaNaoEncerrados = (ambiente: number, cnpj: string) =>
  `<consMDFeNaoEnc xmlns="${NS_MDFE}" versao="${VERSAO_MDFE}"><tpAmb>${ambiente}</tpAmb><xServ>CONSULTAR NÃO ENCERRADOS</xServ><CNPJ>${dig(cnpj)}</CNPJ></consMDFeNaoEnc>`

export const xmlConsultaSituacao = (ambiente: number, chave: string) =>
  `<consSitMDFe xmlns="${NS_MDFE}" versao="${VERSAO_MDFE}"><tpAmb>${ambiente}</tpAmb><xServ>CONSULTAR</xServ><chMDFe>${chave}</chMDFe></consSitMDFe>`

export const xmlStatusServico = (ambiente: number) =>
  `<consStatServMDFe xmlns="${NS_MDFE}" versao="${VERSAO_MDFE}"><tpAmb>${ambiente}</tpAmb><xServ>STATUS</xServ></consStatServMDFe>`

// ─── Webservices (SVRS) e SOAP ──────────────────────────────────────────────

export type ServicoMdfe = 'RECEPCAO_SINC' | 'EVENTO' | 'CONSULTA' | 'NAO_ENCERRADOS' | 'STATUS'

const WS: Record<ServicoMdfe, { caminho: string; ns: string; acao: string }> = {
  RECEPCAO_SINC: { caminho: 'MDFeRecepcaoSinc/MDFeRecepcaoSinc.asmx', ns: 'MDFeRecepcaoSinc', acao: 'mdfeRecepcao' },
  EVENTO: { caminho: 'MDFeRecepcaoEvento/MDFeRecepcaoEvento.asmx', ns: 'MDFeRecepcaoEvento', acao: 'mdfeRecepcaoEvento' },
  CONSULTA: { caminho: 'MDFeConsulta/MDFeConsulta.asmx', ns: 'MDFeConsulta', acao: 'mdfeConsultaMDF' },
  NAO_ENCERRADOS: { caminho: 'MDFeConsNaoEnc/MDFeConsNaoEnc.asmx', ns: 'MDFeConsNaoEnc', acao: 'mdfeConsNaoEnc' },
  STATUS: { caminho: 'MDFeStatusServico/MDFeStatusServico.asmx', ns: 'MDFeStatusServico', acao: 'mdfeStatusServicoMDF' },
}

export function urlWebserviceMdfe(servico: ServicoMdfe, ambiente: number): string {
  const host = ambiente === 1 ? 'https://mdfe.svrs.rs.gov.br' : 'https://mdfe-homologacao.svrs.rs.gov.br'
  return `${host}/ws/${WS[servico].caminho}`
}

export function soapActionMdfe(servico: ServicoMdfe): string {
  return `http://www.portalfiscal.inf.br/mdfe/wsdl/${WS[servico].ns}/${WS[servico].acao}`
}

/** Envelope SOAP 1.2. Autorização síncrona vai GZip+Base64; o resto em texto. */
export function envelopeSoapMdfe(servico: ServicoMdfe, xml: string): string {
  const ns = `http://www.portalfiscal.inf.br/mdfe/wsdl/${WS[servico].ns}`
  const semDecl = xml.replace(/^\uFEFF?\s*<\?xml[^>]*\?>\s*/i, '').trim()
  const conteudo = servico === 'RECEPCAO_SINC' ? gzipSync(Buffer.from(semDecl, 'utf-8')).toString('base64') : semDecl
  return (
    `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
    `xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>` +
    `<mdfeDadosMsg xmlns="${ns}">${conteudo}</mdfeDadosMsg></soap12:Body></soap12:Envelope>`
  )
}

// ─── Leitura de retornos ────────────────────────────────────────────────────

function lerTag(xml: string, nome: string): string | null {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${nome}>`))
  return m ? m[1].trim() : null
}

export interface RetornoMdfe {
  cStat: number | null
  xMotivo: string | null
  protocolo: string | null
  dataRecebimento: string | null
  /** cStat/xMotivo do protocolo (protMDFe/retEventoMDFe), quando houver */
  cStatProt: number | null
  xMotivoProt: string | null
  xmlProtocolo: string | null
}

export function lerRetornoMdfe(xmlRetorno: string): RetornoMdfe {
  const prot = xmlRetorno.match(/<(?:\w+:)?(protMDFe|retEventoMDFe)[\s\S]*?<\/(?:\w+:)?\1>/)?.[0] ?? null
  const inf = prot ? lerTag(prot, 'infProt') ?? lerTag(prot, 'infEvento') ?? prot : null
  const cStatGeral = lerTag(xmlRetorno, 'cStat')
  return {
    cStat: cStatGeral ? Number(cStatGeral) : null,
    xMotivo: lerTag(xmlRetorno, 'xMotivo'),
    protocolo: inf ? lerTag(inf, 'nProt') : lerTag(xmlRetorno, 'nProt'),
    dataRecebimento: inf ? lerTag(inf, 'dhRecbto') ?? lerTag(inf, 'dhRegEvento') : null,
    cStatProt: inf && lerTag(inf, 'cStat') ? Number(lerTag(inf, 'cStat')) : null,
    xMotivoProt: inf ? lerTag(inf, 'xMotivo') : null,
    xmlProtocolo: prot,
  }
}

/** Lista de MDF-e não encerrados do retorno de consMDFeNaoEnc. */
export function lerNaoEncerrados(xmlRetorno: string): Array<{ chave: string; protocolo: string }> {
  const out: Array<{ chave: string; protocolo: string }> = []
  const re = /<(?:\w+:)?infMDFe>([\s\S]*?)<\/(?:\w+:)?infMDFe>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xmlRetorno))) {
    const chave = lerTag(m[1], 'chMDFe')
    if (chave) out.push({ chave, protocolo: lerTag(m[1], 'nProt') ?? '' })
  }
  return out
}

/** XML de distribuição: <mdfeProc> = manifesto assinado + protocolo. */
export function montarMdfeProc(xmlAssinado: string, xmlProtocolo: string): string {
  const mdfe = xmlAssinado.replace(/^\uFEFF?\s*<\?xml[^>]*\?>\s*/i, '').trim()
  return `<?xml version="1.0" encoding="UTF-8"?><mdfeProc xmlns="${NS_MDFE}" versao="${VERSAO_MDFE}">${mdfe}${xmlProtocolo}</mdfeProc>`
}

export function montarProcEvento(xmlEventoAssinado: string, xmlRetEvento: string): string {
  const ev = xmlEventoAssinado.replace(/^\uFEFF?\s*<\?xml[^>]*\?>\s*/i, '').trim()
  return `<?xml version="1.0" encoding="UTF-8"?><procEventoMDFe xmlns="${NS_MDFE}" versao="${VERSAO_MDFE}">${ev}${xmlRetEvento}</procEventoMDFe>`
}
