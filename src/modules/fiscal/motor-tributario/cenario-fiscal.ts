/**
 * Cenário fiscal (motor por NATUREZA DE OPERAÇÃO) — funções PURAS.
 *
 * Como no sistema de referência (docs/fiscal-analise-calcgraf-vs-vizor.md): a natureza de operação define
 * CFOP e CSTs; o produto define IPI, CEST e origem; o destinatário define a alíquota de ICMS e o perfil
 * (contribuinte, isento, não contribuinte, Simples, Suframa, exterior). O NCM não é chave da regra: é
 * só uma das condições possíveis de uma EXCEÇÃO.
 *
 * Exceções: cada uma tem condições opcionais (produto, prefixo de NCM, UF de destino, perfil do
 * destinatário). Todas as condições preenchidas precisam casar. Aplicam-se da menos para a mais específica
 * (produto > NCM mais longo > UF > perfil), e cada exceção só sobrescreve os campos que preencheu.
 */
import { RegimeTributario, type RegraTributaria } from './tipos'

export type PerfilDestinatario = 'CONTRIBUINTE' | 'ISENTO' | 'NAO_CONTRIBUINTE' | 'SIMPLES' | 'SUFRAMA' | 'EXTERIOR'

export const PERFIS_DESTINATARIO: readonly PerfilDestinatario[] = [
  'CONTRIBUINTE', 'ISENTO', 'NAO_CONTRIBUINTE', 'SIMPLES', 'SUFRAMA', 'EXTERIOR',
]

/** Campos tributários que a natureza define e que uma exceção pode sobrescrever. */
export interface CamposTributarios {
  cfop?: string | null
  icmsCst?: string | null
  icmsCsosn?: string | null
  /** Alíquota fixa de ICMS. Vazia = automática (interna da natureza ou interestadual pela UF/origem). */
  icmsAliquota?: number | null
  icmsReducao?: number | null
  fcpAliquota?: number | null
  icmsStMva?: number | null
  icmsStAliqInterna?: number | null
  ipiCst?: string | null
  /** Alíquota fixa de IPI. Vazia = a do produto (ou do NCM). */
  ipiAliquota?: number | null
  ipiEnquadramento?: string | null
  pisCst?: string | null
  pisAliquota?: number | null
  cofinsCst?: string | null
  cofinsAliquota?: number | null
  cBenef?: string | null
}

export interface NaturezaFiscal extends CamposTributarios {
  id: string
  descricao: string
  /** 1 normal, 2 complementar, 3 ajuste, 4 devolução. */
  finalidade: number
  cfopInterno?: string | null
  cfopInterestadual?: string | null
  cfopExterior?: string | null
  /** Alíquota interna (mesma UF). Vazia = usa `icmsAliquota`. */
  icmsAliquotaInterna?: number | null
}

export interface ExcecaoFiscal extends CamposTributarios {
  id: string
  prioridade?: number | null
  produtoId?: string | null
  ncmPrefixo?: string | null
  ufDestino?: string | null
  perfil?: PerfilDestinatario | null
}

export interface ProdutoFiscal {
  id?: string | null
  ncm: string
  cest?: string | null
  /** 0 nacional … 8. */
  origem?: number | null
  ipiAliquota?: number | null
  ipiCst?: string | null
  ipiEnquadramento?: string | null
  cBenef?: string | null
}

export interface DestinatarioFiscal {
  uf: string
  perfis: readonly PerfilDestinatario[]
  /** Alíquota de ICMS própria do cliente (vazia = automática). */
  aliquotaIcmsPropria?: number | null
}

export interface EntradaCenario {
  natureza: NaturezaFiscal
  excecoes: readonly ExcecaoFiscal[]
  produto: ProdutoFiscal
  destinatario: DestinatarioFiscal
  ufOrigem: string
  regime: RegimeTributario
  /** Alíquota de IPI do NCM no cadastro (fallback quando o produto não tem a sua). */
  ipiAliquotaNcm?: number | null
}

export interface ResultadoCenario {
  regra: RegraTributaria
  cfop: string
  idDest: 1 | 2 | 3
  cest: string | null
  cBenef: string | null
  ipiEnquadramento: string | null
  /** Origem da mercadoria (tag orig), do produto. */
  origem: number
  excecoesAplicadas: string[]
  avisos: string[]
}

const SUL_SUDESTE_MENOS_ES = new Set(['SP', 'RJ', 'MG', 'PR', 'SC', 'RS'])
const ORIGENS_IMPORTADAS = new Set([1, 2, 3, 8])
/** CSTs de ICMS sem destaque do imposto. */
const CST_SEM_ICMS = new Set(['40', '41', '50'])

/**
 * Alíquota interestadual de ICMS (Resolução do Senado 22/1989 e 13/2012):
 * 4% para mercadoria importada (origem 1, 2, 3, 8); 7% saindo do Sul/Sudeste (menos ES) para N, NE, CO e ES;
 * 12% nos demais casos. Mesma UF ou exterior não usam esta tabela (retorna null).
 */
export function aliquotaInterestadual(ufOrigem: string, ufDestino: string, origem?: number | null): number | null {
  const o = ufOrigem.toUpperCase()
  const d = ufDestino.toUpperCase()
  if (!o || !d || o === d || d === 'EX') return null
  if (origem != null && ORIGENS_IMPORTADAS.has(origem)) return 4
  if (SUL_SUDESTE_MENOS_ES.has(o) && !SUL_SUDESTE_MENOS_ES.has(d)) return 7
  return 12
}

/** Perfis do destinatário a partir do cadastro. Puro. */
export function perfisDoDestinatario(c: {
  uf?: string | null
  indicadorIe?: number | null
  inscEstadual?: string | null
  optanteSimples?: boolean | null
  inscricaoSuframa?: string | null
  exterior?: boolean | null
}): PerfilDestinatario[] {
  const perfis: PerfilDestinatario[] = []
  const ehExterior = c.exterior === true || (c.uf ?? '').toUpperCase() === 'EX'
  if (ehExterior) perfis.push('EXTERIOR')
  else {
    const ie = (c.inscEstadual ?? '').trim().toUpperCase()
    const ind = c.indicadorIe ?? (ie.startsWith('ISENT') ? 2 : ie ? 1 : 9)
    perfis.push(ind === 1 ? 'CONTRIBUINTE' : ind === 2 ? 'ISENTO' : 'NAO_CONTRIBUINTE')
  }
  if (c.optanteSimples) perfis.push('SIMPLES')
  if ((c.inscricaoSuframa ?? '').trim()) perfis.push('SUFRAMA')
  return perfis
}

/** Pontos de especificidade de uma exceção (maior = mais específica, aplicada por último). */
function especificidade(e: ExcecaoFiscal): number {
  return (
    (e.produtoId ? 1000 : 0) +
    (e.ncmPrefixo ? 100 + Math.min(8, e.ncmPrefixo.replace(/\D/g, '').length) * 10 : 0) +
    (e.ufDestino ? 5 : 0) +
    (e.perfil ? 3 : 0) +
    Math.max(0, Math.min(2, Number(e.prioridade ?? 0)))
  )
}

/** A exceção vale para este item? Todas as condições preenchidas precisam casar. Puro. */
export function excecaoCasa(e: ExcecaoFiscal, produto: ProdutoFiscal, dest: DestinatarioFiscal): boolean {
  if (e.produtoId && e.produtoId !== produto.id) return false
  if (e.ncmPrefixo) {
    const p = e.ncmPrefixo.replace(/\D/g, '')
    if (p && !produto.ncm.replace(/\D/g, '').startsWith(p)) return false
  }
  if (e.ufDestino && e.ufDestino.toUpperCase() !== dest.uf.toUpperCase()) return false
  if (e.perfil && !dest.perfis.includes(e.perfil)) return false
  return true
}

const CAMPOS: (keyof CamposTributarios)[] = [
  'cfop', 'icmsCst', 'icmsCsosn', 'icmsAliquota', 'icmsReducao', 'fcpAliquota', 'icmsStMva', 'icmsStAliqInterna',
  'ipiCst', 'ipiAliquota', 'ipiEnquadramento', 'pisCst', 'pisAliquota', 'cofinsCst', 'cofinsAliquota', 'cBenef',
]
const preenchido = (v: unknown) => v !== null && v !== undefined && v !== ''

/** Resolve a tributação de um item. Puro e determinístico. */
export function resolverCenario(e: EntradaCenario): ResultadoCenario {
  const { natureza, produto, destinatario: dest } = e
  const avisos: string[] = []
  const ufO = e.ufOrigem.toUpperCase()
  const ufD = dest.uf.toUpperCase()
  const exterior = dest.perfis.includes('EXTERIOR') || ufD === 'EX'
  const idDest: 1 | 2 | 3 = exterior ? 3 : ufO === ufD ? 1 : 2

  // CFOP pela localização do destinatário.
  const cfopLocal = idDest === 1 ? natureza.cfopInterno : idDest === 2 ? natureza.cfopInterestadual : natureza.cfopExterior

  // Natureza + exceções, da menos para a mais específica.
  const campos: CamposTributarios = { ...natureza, cfop: cfopLocal ?? natureza.cfop ?? null }
  const aplicadas = e.excecoes
    .filter((x) => excecaoCasa(x, produto, dest))
    .sort((a, b) => especificidade(a) - especificidade(b))
  for (const x of aplicadas) {
    for (const k of CAMPOS) if (preenchido(x[k])) (campos as Record<string, unknown>)[k] = x[k]
  }

  const cfop = String(campos.cfop ?? '').replace(/\D/g, '')
  if (!/^\d{4}$/.test(cfop)) avisos.push(`Natureza "${natureza.descricao}" sem CFOP para ${idDest === 1 ? 'operação interna' : idDest === 2 ? 'operação interestadual' : 'exterior'}.`)

  // ICMS.
  const cst = String(campos.icmsCst ?? '').padStart(2, '0')
  const simples = e.regime !== RegimeTributario.NORMAL
  let icmsAliquota: number
  const fixaExcecao = aplicadas.some((x) => preenchido(x.icmsAliquota))
  if (!simples && CST_SEM_ICMS.has(cst)) icmsAliquota = 0
  else if (exterior) icmsAliquota = 0
  else if (fixaExcecao) icmsAliquota = Number(campos.icmsAliquota)
  else if (preenchido(dest.aliquotaIcmsPropria)) icmsAliquota = Number(dest.aliquotaIcmsPropria)
  else if (idDest === 1) icmsAliquota = Number(natureza.icmsAliquotaInterna ?? campos.icmsAliquota ?? 0)
  else icmsAliquota = aliquotaInterestadual(ufO, ufD, produto.origem) ?? Number(campos.icmsAliquota ?? 0)
  // FCP é da UF de origem só nas operações internas (o da UF de destino vai pelo DIFAL).
  const fcp = idDest === 1 && icmsAliquota > 0 ? Number(campos.fcpAliquota ?? 0) : 0

  // IPI: exceção ou natureza com alíquota fixa; senão a do produto e por fim a do NCM.
  const ipiFixo = preenchido(campos.ipiAliquota)
  const ipiAliquota = ipiFixo
    ? Number(campos.ipiAliquota)
    : Number(produto.ipiAliquota ?? e.ipiAliquotaNcm ?? 0)
  // Precedência: exceção > produto > natureza.
  const daExcecao = <K extends keyof CamposTributarios>(k: K) => [...aplicadas].reverse().find((x) => preenchido(x[k]))?.[k]
  const ipiCstBase = String(daExcecao('ipiCst') ?? (produto.ipiCst || null) ?? natureza.ipiCst ?? '')
  // IPI da natureza "50 - saída tributada" com alíquota zero na TIPI (ex.: 4911, 4821): a Wega emite
  // "53 - saída não tributada". CST definido na exceção ou no produto é respeitado.
  const ipiCst = ipiCstBase === '50' && ipiAliquota === 0 && !daExcecao('ipiCst') && !produto.ipiCst ? '53' : ipiCstBase
  const cBenef = (daExcecao('cBenef') as string | undefined) ?? (produto.cBenef || null) ?? natureza.cBenef ?? null
  const ipiEnquadramento = (daExcecao('ipiEnquadramento') as string | undefined) ?? (produto.ipiEnquadramento || null) ?? natureza.ipiEnquadramento ?? null

  const regra: RegraTributaria = {
    id: `natureza:${natureza.id}`,
    ncm: produto.ncm,
    cfop,
    ufOrigem: ufO,
    ufDestino: ufD,
    regimeTributario: e.regime,
    icms: {
      aliquota: icmsAliquota,
      cst: simples ? String(campos.icmsCsosn ?? '') : cst,
      baseCalculo: 100,
      reducao: Number(campos.icmsReducao ?? 0),
    },
    pis: { aliquota: Number(campos.pisAliquota ?? 0), cst: String(campos.pisCst ?? '') },
    cofins: { aliquota: Number(campos.cofinsAliquota ?? 0), cst: String(campos.cofinsCst ?? '') },
    ipi: { aliquota: ipiAliquota, cst: ipiCst },
    ...(fcp > 0 ? { fcp: { aliquota: fcp } } : {}),
    ...(Number(campos.icmsStMva ?? 0) > 0 && Number(campos.icmsStAliqInterna ?? 0) > 0
      ? { icmsSt: { mva: Number(campos.icmsStMva), aliquotaInterna: Number(campos.icmsStAliqInterna) } }
      : {}),
  }

  return {
    regra,
    cfop,
    idDest,
    cest: produto.cest?.replace(/\D/g, '') || null,
    cBenef: cBenef || null,
    ipiEnquadramento: ipiEnquadramento || null,
    origem: Number(produto.origem ?? 0),
    excecoesAplicadas: aplicadas.map((x) => x.id),
    avisos,
  }
}
