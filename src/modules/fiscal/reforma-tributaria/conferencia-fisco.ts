/**
 * Conferência com a apuração assistida da CBS (Fase 5.4) — funções PURAS.
 *
 * A Receita Federal entrega débitos e créditos de CBS por documento em arquivos JSON (APIs v2 da apuração
 * assistida, docs.receitafederal.gov.br/apuracao-cbs — débito e crédito, versão 1.3 de 13/11/2026). As
 * consultas são incrementais (só o que mudou desde a última), então cada arquivo atualiza o que já foi
 * importado. A apuração assistida do IBS (Comitê Gestor) ainda não tem API; a conferência é só da CBS.
 *
 * Campos de valor ausentes no JSON valem zero (a RFB omite os zerados, exceto apurado e saldo).
 */

export type TipoArquivoFisco = 'DEBITO' | 'CREDITO'

export interface LinhaFisco {
  tipo: TipoArquivoFisco
  competencia: string
  chave: string
  origem: number
  documento: number
  emissao: Date | null
  atualizacao: Date | null
  apurado: number
  /** Débito: saldoDevedor. Crédito: saldoCredor. */
  saldo: number
  /** Débito: extinto (+ pgtoAntecipado). Crédito: apropriado. */
  realizado: number
  /** Crédito: aApropriar (aguarda extinção do débito do fornecedor). Débito: 0. */
  aApropriar: number
  suspenso: number
  /** Débito: inexigível. Crédito: inapropriável + prescrito + inutilizável. */
  perdido: number
  excedente: number
}

export interface ArquivoFisco {
  tipo: TipoArquivoFisco
  ni: string
  geradoEm: Date | null
  linhas: LinhaFisco[]
}

export class ConferenciaFiscoError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
const n = (v: unknown) => {
  const x = Number(v)
  return Number.isFinite(x) ? r2(x) : 0
}
const data = (v: unknown) => {
  if (typeof v !== 'string' || !v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

/** "06/2026" → "2026-06". */
export function paParaCompetencia(pa: string): string {
  const m = /^(\d{2})\/(\d{4})$/.exec(String(pa ?? '').trim())
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) throw new ConferenciaFiscoError(400, `Período de apuração inválido no arquivo: ${pa}`)
  return `${m[2]}-${m[1]}`
}

/** Lê o arquivo de retorno (débitos ou créditos) baixado pela urlAssinada. */
export function lerArquivoFisco(conteudo: unknown): ArquivoFisco {
  let doc: any = conteudo
  if (typeof conteudo === 'string') {
    try {
      doc = JSON.parse(conteudo.replace(/^\uFEFF/, ''))
    } catch {
      throw new ConferenciaFiscoError(400, 'Arquivo não é um JSON válido')
    }
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.apuracao)) {
    throw new ConferenciaFiscoError(400, 'Arquivo não é um retorno da apuração assistida da CBS (falta o campo "apuracao")')
  }
  const ni = String(doc.ni ?? '').replace(/\D/g, '')
  if (ni.length !== 8) throw new ConferenciaFiscoError(400, 'Arquivo sem o CNPJ base (campo "ni")')

  const temDeb = doc.apuracao.some((a: any) => Array.isArray(a?.debitos))
  const temCred = doc.apuracao.some((a: any) => Array.isArray(a?.creditos))
  if (temDeb && temCred) throw new ConferenciaFiscoError(400, 'Arquivo mistura débitos e créditos')
  // Sem movimento, a RFB devolve apuracao: [] — o tipo não pode ser deduzido; trata como débito vazio.
  const tipo: TipoArquivoFisco = temCred ? 'CREDITO' : 'DEBITO'

  const linhas: LinhaFisco[] = []
  for (const a of doc.apuracao) {
    const competencia = paParaCompetencia(a?.pa)
    const itens = (tipo === 'DEBITO' ? a?.debitos : a?.creditos) ?? []
    for (const it of itens) {
      const chave = String(it?.chave ?? '').trim()
      if (!chave) continue
      const c = it?.cbs ?? {}
      if (tipo === 'DEBITO') {
        linhas.push({
          tipo,
          competencia,
          chave,
          origem: Number(it?.origem ?? 0),
          documento: Number(it?.documento ?? 0),
          emissao: data(it?.emissao),
          atualizacao: data(it?.atualizacao),
          apurado: n(c.apurado),
          saldo: n(c.saldoDevedor),
          realizado: r2(n(c.extinto) + n(c.pgtoAntecipado)),
          aApropriar: 0,
          suspenso: n(c.suspenso),
          perdido: n(c.inexigivel),
          excedente: n(c.excedente),
        })
      } else {
        const ap = c.apropriacao ?? {}
        const ut = ap.utilizacao ?? {}
        linhas.push({
          tipo,
          competencia,
          chave,
          origem: Number(it?.origem ?? 0),
          documento: Number(it?.documento ?? 0),
          emissao: data(it?.emissao),
          atualizacao: data(it?.atualizacao),
          apurado: n(c.apurado),
          saldo: n(ut.naoUtilizado?.saldoCredor),
          realizado: n(ap.apropriado),
          aApropriar: n(ap.aApropriar),
          suspenso: n(ap.suspenso),
          perdido: r2(n(ap.inapropriavel) + n(ap.prescrito) + n(ut.inutilizavel)),
          excedente: n(c.excedente),
        })
      }
    }
  }
  return { tipo, ni, geradoEm: data(doc.geradoEm), linhas }
}

/** Origem 0 = NORMAL; as demais são devoluções, cancelamentos, perecimento etc. */
export const ORIGEM_NORMAL = 0

export type SituacaoConferencia = 'CONFERE' | 'DIVERGE' | 'SO_VIZOR' | 'SO_FISCO'

export interface ItemConferencia {
  chave: string
  situacao: SituacaoConferencia
  vizor: number
  fisco: number
  diferenca: number
  /** Débito: valor extinto pelo Fisco. Crédito: valor apropriado pelo Fisco. */
  fiscoRealizado: number
  fiscoAApropriar: number
  fiscoSaldo: number
  /** Linhas do Fisco com origem diferente de NORMAL (devolução, cancelamento...). */
  outrasOrigens: number
}

export interface ResumoConferencia {
  vizor: number
  fisco: number
  diferenca: number
  porSituacao: Record<SituacaoConferencia, number>
}

/**
 * Compara por chave o valor de CBS do Vizor com o apurado pelo Fisco. Tolerância de R$ 0,01 por documento
 * (arredondamento por item). Linhas do Fisco com origem não NORMAL somam no valor do documento.
 */
export function conferir(
  vizor: ReadonlyArray<{ chave: string; cbs: number }>,
  fisco: ReadonlyArray<Pick<LinhaFisco, 'chave' | 'origem' | 'apurado' | 'realizado' | 'aApropriar' | 'saldo'>>,
  tolerancia = 0.01,
): { itens: ItemConferencia[]; resumo: ResumoConferencia } {
  const v = new Map<string, number>()
  for (const d of vizor) v.set(d.chave, r2((v.get(d.chave) ?? 0) + d.cbs))
  const f = new Map<string, { apurado: number; realizado: number; aApropriar: number; saldo: number; outras: number }>()
  for (const l of fisco) {
    const a = f.get(l.chave) ?? { apurado: 0, realizado: 0, aApropriar: 0, saldo: 0, outras: 0 }
    a.apurado = r2(a.apurado + l.apurado)
    a.realizado = r2(a.realizado + l.realizado)
    a.aApropriar = r2(a.aApropriar + l.aApropriar)
    a.saldo = r2(a.saldo + l.saldo)
    if (l.origem !== ORIGEM_NORMAL) a.outras++
    f.set(l.chave, a)
  }
  const chaves = new Set([...v.keys(), ...f.keys()])
  const itens: ItemConferencia[] = []
  const porSituacao: Record<SituacaoConferencia, number> = { CONFERE: 0, DIVERGE: 0, SO_VIZOR: 0, SO_FISCO: 0 }
  let tv = 0
  let tf = 0
  for (const chave of chaves) {
    const vv = v.get(chave)
    const ff = f.get(chave)
    const vizorV = vv ?? 0
    const fiscoV = ff?.apurado ?? 0
    const dif = r2(vizorV - fiscoV)
    const situacao: SituacaoConferencia = vv === undefined ? 'SO_FISCO' : !ff ? 'SO_VIZOR' : Math.abs(dif) <= tolerancia ? 'CONFERE' : 'DIVERGE'
    porSituacao[situacao]++
    tv += vizorV
    tf += fiscoV
    itens.push({
      chave,
      situacao,
      vizor: vizorV,
      fisco: fiscoV,
      diferenca: dif,
      fiscoRealizado: ff?.realizado ?? 0,
      fiscoAApropriar: ff?.aApropriar ?? 0,
      fiscoSaldo: ff?.saldo ?? 0,
      outrasOrigens: ff?.outras ?? 0,
    })
  }
  const ordem: Record<SituacaoConferencia, number> = { DIVERGE: 0, SO_FISCO: 1, SO_VIZOR: 2, CONFERE: 3 }
  itens.sort((a, b) => ordem[a.situacao] - ordem[b.situacao] || Math.abs(b.diferenca) - Math.abs(a.diferenca) || a.chave.localeCompare(b.chave))
  return { itens, resumo: { vizor: r2(tv), fisco: r2(tf), diferenca: r2(tv - tf), porSituacao } }
}
