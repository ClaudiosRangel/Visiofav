/**
 * Notas de crédito e de débito de IBS/CBS (Fase 5.7, NT 2025.002) — funções PURAS.
 *
 * - Nota de débito: finNFe 6, tpNF 1 (saída), tpNFDebito 01..08 — aumenta o imposto devido pelo emitente.
 * - Nota de crédito: finNFe 5, tpNF 0 (entrada), tpNFCredito 01..06 — reduz o imposto devido pelo emitente.
 * A nota é montada a partir da NF-e original autorizada (referenciada em NFref), com os itens proporcionais ao
 * ajuste e SÓ o grupo IBSCBS (sem ICMS, IPI, PIS e Cofins — rejeição 1001). CST e classificação tributária são
 * informados pelo usuário (devem ser compatíveis com o tipo — rejeições 1200 a 1202).
 */
import { XMLParser } from 'fast-xml-parser'
import type { DadosNFe, DadosItemNFe } from '../emissor-dfe/nfe/nfe-xml-builder'
import type { GrupoIbsCbs } from './reforma-tributaria'

export const TIPOS_NOTA_DEBITO: Record<string, string> = {
  '01': 'Transferência de créditos para cooperativas',
  '02': 'Anulação de crédito por saídas imunes ou isentas',
  '03': 'Débitos de notas não processadas na apuração',
  '04': 'Multa e juros',
  '05': 'Transferência de crédito na sucessão',
  '06': 'Pagamento antecipado',
  '07': 'Perda em estoque',
  '08': 'Desenquadramento do Simples Nacional',
}
export const TIPOS_NOTA_CREDITO: Record<string, string> = {
  '01': 'Multa e juros',
  '02': 'Apropriação de crédito presumido de IBS na ZFM',
  '03': 'Retorno por recusa total ou não localização',
  '04': 'Redução de valores',
  '05': 'Transferência de crédito na sucessão',
  '06': 'Retorno por recusa parcial',
}

export class NotaAjusteError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

export interface OpcoesNotaAjuste {
  tipo: 'CREDITO' | 'DEBITO'
  codigo: string
  /** Fração do valor original (0 < fator ≤ 1 no crédito). Ex.: 0,1 = 10% da nota. */
  fator: number
  cst: string
  cClassTrib: string
  /** Itens da original a ajustar (nItem). Vazio = todos. */
  itens?: number[]
  serie: number
  nNF: number
  cNF: string
  ambiente: number
  dataEmissao: Date
  infAdicionais?: string
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, parseTagValue: false, trimValues: true })
const lista = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v])
const n = (v: unknown) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/** Monta a nota de crédito/débito a partir do XML autorizado da NF-e original. */
export function montarNotaAjuste(xmlOriginal: string, o: OpcoesNotaAjuste): DadosNFe {
  const tabela = o.tipo === 'DEBITO' ? TIPOS_NOTA_DEBITO : TIPOS_NOTA_CREDITO
  if (!tabela[o.codigo]) throw new NotaAjusteError(400, `Tipo ${o.codigo} inválido para nota de ${o.tipo === 'DEBITO' ? 'débito' : 'crédito'}`)
  if (!/^\d{3}$/.test(o.cst) || !/^\d{6}$/.test(o.cClassTrib)) throw new NotaAjusteError(400, 'Informe o CST (3 dígitos) e a classificação tributária (6 dígitos)')
  if (!(o.fator > 0) || (o.tipo === 'CREDITO' && o.fator > 1)) throw new NotaAjusteError(400, 'Fator do ajuste inválido')

  const doc = parser.parse(xmlOriginal)
  const inf = doc?.nfeProc?.NFe?.infNFe ?? doc?.NFe?.infNFe
  if (!inf) throw new NotaAjusteError(400, 'XML da NF-e original inválido')
  const chave = String(inf['@_Id'] ?? '').replace(/^NFe/, '')
  if (!/^\d{44}$/.test(chave)) throw new NotaAjusteError(400, 'Chave da NF-e original não encontrada')
  if (String(inf.ide?.mod) !== '55') throw new NotaAjusteError(400, 'A nota referenciada precisa ser NF-e modelo 55 (rejeição 1003)')

  const e = inf.emit ?? {}
  const ee = e.enderEmit ?? {}
  const d = inf.dest ?? {}
  const de = d.enderDest ?? {}
  const filtro = new Set(o.itens ?? [])
  const itens: DadosItemNFe[] = []
  for (const det of lista(inf.det) as any[]) {
    const nItem = Number(det['@_nItem'])
    if (filtro.size && !filtro.has(nItem)) continue
    const pr = det.prod ?? {}
    const g = det.imposto?.IBSCBS?.gIBSCBS
    if (!g) continue
    const pIBSUF = n(g.gIBSUF?.pIBSUF)
    const pIBSMun = n(g.gIBSMun?.pIBSMun)
    const pCBS = n(g.gCBS?.pCBS)
    const vBC = r2(n(g.vBC) * o.fator)
    const vIBSUF = r2(n(g.gIBSUF?.vIBSUF) * o.fator)
    const vIBSMun = r2(n(g.gIBSMun?.vIBSMun) * o.fator)
    const vCBS = r2(n(g.gCBS?.vCBS) * o.fator)
    const grupo: GrupoIbsCbs = { cst: o.cst, cClassTrib: o.cClassTrib, vBC, pIBSUF, vIBSUF, pIBSMun, vIBSMun, vIBS: r2(vIBSUF + vIBSMun), pCBS, vCBS }
    const qtd = n(pr.qCom)
    const vProd = r2(n(pr.vProd) * o.fator)
    itens.push({
      nItem: itens.length + 1,
      codigoProd: String(pr.cProd ?? ''),
      descricao: String(pr.xProd ?? ''),
      ncm: String(pr.NCM ?? ''),
      cfop: String(pr.CFOP ?? ''),
      unidade: String(pr.uCom ?? 'UN'),
      quantidade: qtd,
      valorUnitario: qtd > 0 ? Math.round((vProd / qtd) * 1e10) / 1e10 : vProd,
      valorTotal: vProd,
      ibsCbs: grupo,
      somenteIbsCbs: true,
    } as DadosItemNFe)
  }
  if (itens.length === 0) throw new NotaAjusteError(400, 'A NF-e original não tem itens com IBS/CBS para ajustar')

  const end = (x: any) => ({
    logradouro: String(x.xLgr ?? ''),
    numero: String(x.nro ?? 'S/N'),
    complemento: x.xCpl ? String(x.xCpl) : undefined,
    bairro: String(x.xBairro ?? ''),
    codigoMunicipio: String(x.cMun ?? ''),
    municipio: String(x.xMun ?? ''),
    uf: String(x.UF ?? ''),
    cep: String(x.CEP ?? ''),
    telefone: x.fone ? String(x.fone) : undefined,
  })

  const nome = tabela[o.codigo]
  return {
    modelo: 55,
    serie: o.serie,
    nNF: o.nNF,
    cUF: Number(inf.ide?.cUF ?? 33),
    cNF: o.cNF,
    tpEmis: 1,
    ambiente: o.ambiente,
    cMunFG: String(inf.ide?.cMunFG ?? ee.cMun ?? ''),
    naturezaOp: (o.tipo === 'DEBITO' ? `NOTA DE DEBITO - ${nome}` : `NOTA DE CREDITO - ${nome}`).toUpperCase().slice(0, 60),
    tipoOperacao: o.tipo === 'DEBITO' ? 1 : 0,
    finalidade: o.tipo === 'DEBITO' ? 6 : 5,
    tpNFDebito: o.tipo === 'DEBITO' ? o.codigo : undefined,
    tpNFCredito: o.tipo === 'CREDITO' ? o.codigo : undefined,
    dataEmissao: o.dataEmissao,
    nfesReferenciadas: [chave],
    emitente: {
      cnpj: String(e.CNPJ ?? ''),
      razaoSocial: String(e.xNome ?? ''),
      nomeFantasia: e.xFant ? String(e.xFant) : undefined,
      uf: String(ee.UF ?? ''),
      ie: e.IE ? String(e.IE) : undefined,
      crt: Number(e.CRT ?? 3),
      endereco: end(ee),
    },
    destinatario: {
      cpfCnpj: String(d.CNPJ ?? d.CPF ?? ''),
      razaoSocial: String(d.xNome ?? ''),
      uf: String(de.UF ?? ''),
      ie: d.IE ? String(d.IE) : undefined,
      indIEDest: Number(d.indIEDest ?? 9),
      email: d.email ? String(d.email) : undefined,
      endereco: end(de),
    },
    itens,
    transporte: { modalidadeFrete: 9 },
    pagamento: [{ formaPagamento: '90', valor: 0 }],
    informacoesAdicionais: [`${o.tipo === 'DEBITO' ? 'Nota de debito' : 'Nota de credito'} de IBS/CBS (${o.codigo} - ${nome}) referente a NF-e ${chave}`, o.infAdicionais]
      .filter(Boolean)
      .join('. ')
      .slice(0, 5000),
  } as unknown as DadosNFe
}
