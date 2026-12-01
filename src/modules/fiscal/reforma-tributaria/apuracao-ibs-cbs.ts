/**
 * Apuração mensal de IBS e CBS (Fase 5.2) — funções PURAS.
 *
 * LC 214/2025:
 *  - art. 45: IBS e CBS são apurados SEPARADAMENTE. Saldo = débitos do período − créditos apropriados
 *    (incluindo o saldo a recuperar de períodos anteriores). Saldo positivo = a pagar; negativo = a recuperar.
 *  - art. 39: o saldo a recuperar pode ter ressarcimento integral ou parcial; o que não for ressarcido segue
 *    como crédito para compensar nos períodos seguintes. Prazo de análise (§ 3º): 30 dias (programa de
 *    conformidade), 60 dias (casos do art. 40: ativo imobilizado ou pedido até 150% da média) e 180 dias
 *    (demais casos); sem manifestação do Fisco, o ressarcimento ocorre em até 15 dias após o prazo.
 *  - 2026 é ano de teste: os valores são informativos (não há recolhimento nem saldo transportado).
 */
import { XMLParser } from 'fast-xml-parser'
import { competenciaDe } from './creditos-ibs-cbs'

export type ModeloDoc = '55' | '65' | '57'

/** IBS/CBS destacados num documento emitido pela própria empresa. */
export interface DocumentoIbsCbs {
  chaveAcesso: string
  modelo: ModeloDoc
  /** 1 = saída (débito); 0 = entrada emitida pela empresa (ex.: devolução de venda — estorno do débito). */
  tpNF: number
  finNFe: number
  dataEmissao: Date
  competencia: string
  valorBase: number
  valorIbsUf: number
  valorIbsMun: number
  valorCbs: number
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, parseTagValue: false, trimValues: true })
const lista = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v])
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? r2(n) : 0
}

function somarGrupo(acc: { base: number; uf: number; mun: number; cbs: number }, ib: any) {
  const g = ib?.gIBSCBS
  if (!g) return
  acc.base += num(g.vBC)
  acc.uf += num(g.gIBSUF?.vIBSUF)
  acc.mun += num(g.gIBSMun?.vIBSMun)
  acc.cbs += num(g.gCBS?.vCBS)
}

/** Lê NF-e/NFC-e (grupo IBSCBS por item) ou CT-e (grupo IBSCBS em imp). Null se não reconhecer. */
export function extrairIbsCbsDoDocumento(xml: string): DocumentoIbsCbs | null {
  const doc = parser.parse(xml)
  const nfe = doc?.nfeProc?.NFe ?? doc?.NFe
  const cte = doc?.cteProc?.CTe ?? doc?.CTe
  const inf = nfe?.infNFe ?? cte?.infCte
  if (!inf) return null
  const chave = String(inf['@_Id'] ?? '').replace(/^(NFe|CTe)/, '')
  const dataEmissao = new Date(String(inf.ide?.dhEmi ?? ''))
  if (!/^\d{44}$/.test(chave) || Number.isNaN(dataEmissao.getTime())) return null
  const acc = { base: 0, uf: 0, mun: 0, cbs: 0 }
  let modelo: ModeloDoc
  let tpNF = 1
  let finNFe = 1
  if (nfe) {
    modelo = String(inf.ide?.mod ?? '55') === '65' ? '65' : '55'
    tpNF = Number(inf.ide?.tpNF ?? 1)
    finNFe = Number(inf.ide?.finNFe ?? 1)
    for (const det of lista(inf.det)) somarGrupo(acc, (det as any)?.imposto?.IBSCBS)
  } else {
    modelo = '57'
    somarGrupo(acc, inf.imp?.IBSCBS)
  }
  return {
    chaveAcesso: chave,
    modelo,
    tpNF,
    finNFe,
    dataEmissao,
    competencia: competenciaDe(dataEmissao),
    valorBase: r2(acc.base),
    valorIbsUf: r2(acc.uf),
    valorIbsMun: r2(acc.mun),
    valorCbs: r2(acc.cbs),
  }
}

export interface Valores {
  ibs: number
  cbs: number
}

export interface EntradaApuracao {
  ano: number
  /** IBS/CBS das saídas do período. */
  debitos: Valores
  /** IBS/CBS das notas de entrada emitidas pela empresa (devoluções de venda): estornam o débito. */
  estornos: Valores
  /** Créditos apropriáveis das compras (LIBERADO; em 2026, os informativos). */
  creditos: Valores
  /** Saldo a recuperar transportado da competência anterior. */
  saldoAnterior: Valores
  /** Ressarcimento solicitado nesta competência (limitado ao saldo a recuperar). */
  ressarcimento?: Valores
  /** Saldo credor de PIS/Cofins (até 2026) usado para pagar CBS nesta competência (LC 214, art. 378). */
  compensacaoPisCofins?: number
}

export interface ResultadoTributo {
  debito: number
  estorno: number
  credito: number
  saldoAnterior: number
  /** debito − estorno − credito − saldoAnterior (positivo = a pagar, negativo = a recuperar). */
  saldo: number
  aPagar: number
  saldoCredor: number
  ressarcimento: number
  /** Saldo credor que segue para a próxima competência. */
  saldoTransportar: number
  /** CBS: parte do valor a pagar compensada com saldo de PIS/Cofins até 2026 (art. 378). IBS: sempre 0. */
  compensacaoPisCofins?: number
}

export interface ResultadoApuracao {
  informativo: boolean
  ibs: ResultadoTributo
  cbs: ResultadoTributo
}

export class ApuracaoError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

function apurarTributo(debito: number, estorno: number, credito: number, saldoAnterior: number, ressarcimento: number, informativo: boolean): ResultadoTributo {
  const anterior = informativo ? 0 : saldoAnterior
  const saldo = r2(debito - estorno - credito - anterior)
  const aPagar = saldo > 0 ? saldo : 0
  const saldoCredor = saldo < 0 ? r2(-saldo) : 0
  const ress = informativo ? 0 : r2(Math.min(Math.max(0, ressarcimento), saldoCredor))
  return {
    debito: r2(debito),
    estorno: r2(estorno),
    credito: r2(credito),
    saldoAnterior: r2(anterior),
    saldo,
    aPagar,
    saldoCredor,
    ressarcimento: ress,
    saldoTransportar: informativo ? 0 : r2(saldoCredor - ress),
  }
}

/** Apura IBS e CBS separadamente (art. 45). Valida que o ressarcimento não excede o saldo a recuperar. */
export function calcularApuracao(e: EntradaApuracao): ResultadoApuracao {
  const informativo = e.ano <= 2026
  const ress = e.ressarcimento ?? { ibs: 0, cbs: 0 }
  if (ress.ibs < 0 || ress.cbs < 0) throw new ApuracaoError(400, 'Ressarcimento não pode ser negativo')
  if (informativo && (ress.ibs > 0 || ress.cbs > 0)) throw new ApuracaoError(400, 'Em 2026 (ano de teste) não há ressarcimento')
  const ibs = apurarTributo(e.debitos.ibs, e.estornos.ibs, e.creditos.ibs, e.saldoAnterior.ibs, ress.ibs, informativo)
  const cbs = apurarTributo(e.debitos.cbs, e.estornos.cbs, e.creditos.cbs, e.saldoAnterior.cbs, ress.cbs, informativo)
  if (r2(ress.ibs) > ibs.saldoCredor) throw new ApuracaoError(400, `Ressarcimento de IBS maior que o saldo a recuperar (${ibs.saldoCredor.toFixed(2)})`)
  if (r2(ress.cbs) > cbs.saldoCredor) throw new ApuracaoError(400, `Ressarcimento de CBS maior que o saldo a recuperar (${cbs.saldoCredor.toFixed(2)})`)
  // Saldo credor de PIS/Cofins até 2026 compensa só a CBS a pagar (art. 378); nunca o IBS.
  const comp = r2(Math.max(0, e.compensacaoPisCofins ?? 0))
  if (comp > 0) {
    if (informativo) throw new ApuracaoError(400, 'O saldo de PIS/Cofins só compensa CBS a partir de 2027')
    if (comp > cbs.aPagar) throw new ApuracaoError(400, `Compensação de PIS/Cofins maior que a CBS a pagar (${cbs.aPagar.toFixed(2)})`)
  }
  cbs.compensacaoPisCofins = comp
  cbs.aPagar = r2(cbs.aPagar - comp)
  ibs.compensacaoPisCofins = 0
  return { informativo, ibs, cbs }
}

/** Quanto do saldo de PIS/Cofins pode compensar nesta competência (menor entre o saldo e a CBS a pagar). */
export function compensacaoMaxima(saldoDisponivel: number, cbsAPagar: number): number {
  return r2(Math.max(0, Math.min(saldoDisponivel, cbsAPagar)))
}

/** Soma os documentos emitidos: saídas viram débito; entradas emitidas pela empresa estornam o débito. */
export function totalizarDocumentos(docs: ReadonlyArray<Pick<DocumentoIbsCbs, 'tpNF' | 'valorIbsUf' | 'valorIbsMun' | 'valorCbs'>>) {
  const debitos = { ibs: 0, cbs: 0 }
  const estornos = { ibs: 0, cbs: 0 }
  for (const d of docs) {
    const alvo = d.tpNF === 0 ? estornos : debitos
    alvo.ibs += d.valorIbsUf + d.valorIbsMun
    alvo.cbs += d.valorCbs
  }
  return {
    debitos: { ibs: r2(debitos.ibs), cbs: r2(debitos.cbs) },
    estornos: { ibs: r2(estornos.ibs), cbs: r2(estornos.cbs) },
  }
}

export type EnquadramentoRessarcimento = 'CONFORMIDADE' | 'ART40' | 'DEMAIS'

/** Prazo de análise do pedido de ressarcimento (art. 39, § 3º). */
export const PRAZO_RESSARCIMENTO_DIAS: Record<EnquadramentoRessarcimento, number> = { CONFORMIDADE: 30, ART40: 60, DEMAIS: 180 }

/** Data limite da análise e data limite do pagamento (+15 dias se o Fisco não se manifestar). */
export function prazosRessarcimento(dataPedido: Date, enq: EnquadramentoRessarcimento) {
  const dia = 24 * 60 * 60 * 1000
  const analise = new Date(dataPedido.getTime() + PRAZO_RESSARCIMENTO_DIAS[enq] * dia)
  return { prazoDias: PRAZO_RESSARCIMENTO_DIAS[enq], limiteAnalise: analise, limitePagamento: new Date(analise.getTime() + 15 * dia) }
}

export function validarCompetencia(c: string): void {
  const m = /^(\d{4})-(\d{2})$/.exec(c)
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw new ApuracaoError(400, 'Competência no formato AAAA-MM')
}

export function competenciaAnterior(c: string): string {
  validarCompetencia(c)
  const [a, m] = c.split('-').map(Number)
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`
}

export function competenciaSeguinte(c: string): string {
  validarCompetencia(c)
  const [a, m] = c.split('-').map(Number)
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`
}

/** Intervalo [início, fim) da competência em UTC, considerando o horário de Brasília (−3h). */
export function intervaloCompetencia(c: string): { inicio: Date; fim: Date } {
  validarCompetencia(c)
  const [a, m] = c.split('-').map(Number)
  const tres = 3 * 60 * 60 * 1000
  return { inicio: new Date(Date.UTC(a, m - 1, 1) + tres), fim: new Date(Date.UTC(a, m, 1) + tres) }
}
