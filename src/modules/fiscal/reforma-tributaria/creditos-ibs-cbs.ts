/**
 * Créditos de IBS/CBS nas compras (Fase 5.1) — leitura do XML da NF-e de entrada, função PURA.
 *
 * O crédito de cada item é o IBS (UF + município) e a CBS destacados pelo fornecedor no grupo IBSCBS
 * (NT 2025.002). Regras de status (LC 214/2025):
 *  - INFORMATIVO: notas de 2026 (ano de teste: o valor não é cobrado nem gera crédito efetivo).
 *  - A_CONFIRMAR: 2027 em diante; o crédito só é aproveitado quando o imposto do fornecedor for pago
 *    (arts. 47 e 48 — split payment, recolhimento do fornecedor ou pelo adquirente; Fase 5.3).
 *  - SEM_DESTAQUE: o fornecedor não informou o grupo IBSCBS no item (sem crédito a apropriar).
 *  - SEM_DIREITO: marcado pelo usuário (ex.: uso ou consumo pessoal) ou nota não reconhecida.
 */
import { XMLParser } from 'fast-xml-parser'

export type StatusCredito = 'INFORMATIVO' | 'A_CONFIRMAR' | 'LIBERADO' | 'SEM_DESTAQUE' | 'SEM_DIREITO'

export interface ItemCredito {
  nItem: number
  descricao: string
  ncm: string | null
  cfop: string | null
  cst: string
  cClassTrib: string
  valorBase: number
  valorIbsUf: number
  valorIbsMun: number
  valorCbs: number
  status: StatusCredito
}

export interface NotaCredito {
  chaveAcesso: string
  emitenteCnpj: string
  emitenteRazao: string
  destinatarioCnpj: string
  dataEmissao: Date
  competencia: string
  /** 0 = entrada emitida pelo próprio fornecedor ao contrário? (tpNF do documento). */
  tpNF: number
  finNFe: number
  itens: ItemCredito[]
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, parseTagValue: false, trimValues: true })
const lista = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v])
const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

/** Competência (AAAA-MM) pelo horário de Brasília. */
export function competenciaDe(data: Date): string {
  const br = new Date(data.getTime() - 3 * 60 * 60 * 1000)
  return `${br.getUTCFullYear()}-${String(br.getUTCMonth() + 1).padStart(2, '0')}`
}

export function statusInicial(ano: number, temGrupo: boolean): StatusCredito {
  if (!temGrupo) return 'SEM_DESTAQUE'
  return ano <= 2026 ? 'INFORMATIVO' : 'A_CONFIRMAR'
}

/** Lê o XML (nfeProc ou NFe) e devolve a nota com o crédito de cada item. Null se não for NF-e. */
export function extrairCreditosDoXml(xml: string): NotaCredito | null {
  const doc = parser.parse(xml)
  const nfe = doc?.nfeProc?.NFe ?? doc?.NFe
  const inf = nfe?.infNFe
  if (!inf) return null
  const id = String(inf['@_Id'] ?? '')
  const chave = id.replace(/^NFe/, '') || String(doc?.nfeProc?.protNFe?.infProt?.chNFe ?? '')
  const dhEmi = String(inf.ide?.dhEmi ?? inf.ide?.dEmi ?? '')
  const dataEmissao = new Date(dhEmi)
  if (!/^\d{44}$/.test(chave) || Number.isNaN(dataEmissao.getTime())) return null
  const ano = new Date(dataEmissao.getTime() - 3 * 60 * 60 * 1000).getUTCFullYear()

  const itens: ItemCredito[] = lista(inf.det).map((det: any, i: number) => {
    const ib = det?.imposto?.IBSCBS
    const g = ib?.gIBSCBS
    const temGrupo = !!ib && !!g
    return {
      nItem: Number(det?.['@_nItem'] ?? i + 1),
      descricao: String(det?.prod?.xProd ?? '').slice(0, 200),
      ncm: det?.prod?.NCM ? String(det.prod.NCM).slice(0, 8) : null,
      cfop: det?.prod?.CFOP ? String(det.prod.CFOP).slice(0, 4) : null,
      cst: ib?.CST ? String(ib.CST).padStart(3, '0') : '-',
      cClassTrib: ib?.cClassTrib ? String(ib.cClassTrib).padStart(6, '0') : '-',
      valorBase: num(g?.vBC),
      valorIbsUf: num(g?.gIBSUF?.vIBSUF),
      valorIbsMun: num(g?.gIBSMun?.vIBSMun),
      valorCbs: num(g?.gCBS?.vCBS),
      status: statusInicial(ano, temGrupo),
    }
  })

  return {
    chaveAcesso: chave,
    emitenteCnpj: String(inf.emit?.CNPJ ?? inf.emit?.CPF ?? '').replace(/\D/g, ''),
    emitenteRazao: String(inf.emit?.xNome ?? '').slice(0, 200),
    destinatarioCnpj: String(inf.dest?.CNPJ ?? inf.dest?.CPF ?? '').replace(/\D/g, ''),
    dataEmissao,
    competencia: competenciaDe(dataEmissao),
    tpNF: Number(inf.ide?.tpNF ?? 1),
    finNFe: Number(inf.ide?.finNFe ?? 1),
    itens,
  }
}

/**
 * Modalidades de extinção do débito do fornecedor que liberam o crédito (LC 214, arts. 27 e 47):
 * pagamento pelo fornecedor, recolhimento na liquidação financeira (split payment), recolhimento pelo
 * adquirente, compensação com créditos do fornecedor e pagamento por responsável.
 */
export const MODOS_LIBERACAO = ['PAGAMENTO_FORNECEDOR', 'SPLIT_PAYMENT', 'RECOLHIMENTO_ADQUIRENTE', 'COMPENSACAO', 'RESPONSAVEL'] as const
export type ModoLiberacao = (typeof MODOS_LIBERACAO)[number]

/** O crédito é apropriado na competência da extinção do débito, nunca antes da emissão da nota. */
export function competenciaApropriacao(competenciaNota: string, dataExtincao: Date): string {
  const c = competenciaDe(dataExtincao)
  return c < competenciaNota ? competenciaNota : c
}

/** Número da NF-e (nNF) a partir da chave de acesso. */
export function numeroDaChave(chave: string): number {
  return Number(chave.slice(25, 34)) || 0
}

/** O número do título (ex.: "000123", "123/1", "NF 123-2") corresponde ao nNF da nota? */
export function tituloCorrespondeNota(numeroDocumento: string | null | undefined, nNF: number): boolean {
  if (!numeroDocumento || !nNF) return false
  const principal = numeroDocumento.split(/[/-]/)[0]
  const digitos = principal.replace(/\D/g, '')
  return digitos.length > 0 && Number(digitos) === nNF
}

export interface ResumoCreditos {
  itens: number
  valorBase: number
  valorIbs: number
  valorCbs: number
  porStatus: Record<StatusCredito, { itens: number; valorIbs: number; valorCbs: number }>
}

/** Totais por status (valores de crédito = IBS UF + IBS município e CBS). */
export function resumirCreditos(
  linhas: ReadonlyArray<{ status: string; valorBase: number; valorIbsUf: number; valorIbsMun: number; valorCbs: number }>,
): ResumoCreditos {
  const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
  const vazio = () => ({ itens: 0, valorIbs: 0, valorCbs: 0 })
  const porStatus: ResumoCreditos['porStatus'] = {
    INFORMATIVO: vazio(), A_CONFIRMAR: vazio(), LIBERADO: vazio(), SEM_DESTAQUE: vazio(), SEM_DIREITO: vazio(),
  }
  const t: ResumoCreditos = { itens: 0, valorBase: 0, valorIbs: 0, valorCbs: 0, porStatus }
  for (const l of linhas) {
    const s = (porStatus[l.status as StatusCredito] ?? porStatus.SEM_DESTAQUE)
    const ibs = l.valorIbsUf + l.valorIbsMun
    s.itens++
    s.valorIbs = r2(s.valorIbs + ibs)
    s.valorCbs = r2(s.valorCbs + l.valorCbs)
    t.itens++
    t.valorBase = r2(t.valorBase + l.valorBase)
    t.valorIbs = r2(t.valorIbs + ibs)
    t.valorCbs = r2(t.valorCbs + l.valorCbs)
  }
  return t
}
