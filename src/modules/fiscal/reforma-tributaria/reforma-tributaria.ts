/**
 * Reforma Tributária do Consumo (EC 132/2023, LC 214/2025) — regras PURAS (sem banco).
 *
 * - Enquadramento da empresa (MEI, Simples, Simples com excesso de sublimite, Lucro Presumido, Lucro Real)
 *   e o CRT que vai para os documentos fiscais.
 * - Alíquotas de IBS/CBS por ano (padrões da lei, com ajuste por empresa).
 * - Cálculo do grupo IBSCBS de um documento (CT-e hoje; NF-e/NFS-e usam o mesmo cálculo).
 *
 * Fontes: LC 214/2025; NT 2025.001 (CT-e) e NT 2025.002 (NF-e). 2026 é ano de teste (CBS 0,9% + IBS 0,1%,
 * informativo). Em 2027 e 2028 a CBS é cobrada (alíquota de referência fixada pelo Senado − 0,1) e o IBS fica
 * em 0,05% estadual + 0,05% municipal. Os valores de 2027 em diante podem ser ajustados por empresa.
 */

export type Enquadramento = 'MEI' | 'SIMPLES' | 'SIMPLES_EXCESSO' | 'PRESUMIDO' | 'REAL'

export const ENQUADRAMENTOS: readonly Enquadramento[] = ['MEI', 'SIMPLES', 'SIMPLES_EXCESSO', 'PRESUMIDO', 'REAL']

export const ROTULO_ENQUADRAMENTO: Record<Enquadramento, string> = {
  MEI: 'MEI (Microempreendedor Individual)',
  SIMPLES: 'Simples Nacional (ME/EPP)',
  SIMPLES_EXCESSO: 'Simples Nacional — excesso de sublimite',
  PRESUMIDO: 'Lucro Presumido',
  REAL: 'Lucro Real',
}

/**
 * Enquadramento efetivo. Sem enquadramento gravado, usa o campo antigo `Empresa.regimeTributario` com o
 * significado da tela de empresa (1 = Simples/MEI, 2 = Lucro Presumido, 3 = Lucro Real).
 */
export function enquadramentoEfetivo(enquadramento: unknown, regimeTributario: number | null | undefined): Enquadramento {
  if (typeof enquadramento === 'string' && (ENQUADRAMENTOS as readonly string[]).includes(enquadramento)) {
    return enquadramento as Enquadramento
  }
  if (regimeTributario === 1) return 'SIMPLES'
  if (regimeTributario === 2) return 'PRESUMIDO'
  return 'REAL'
}

/** `regimeTributario` (1/2/3) que acompanha o enquadramento, para quem ainda lê o campo antigo. */
export function regimeTributarioDoEnquadramento(e: Enquadramento): 1 | 2 | 3 {
  if (e === 'PRESUMIDO') return 2
  if (e === 'REAL') return 3
  return 1
}

/**
 * CRT dos documentos fiscais: 1 = Simples Nacional, 2 = Simples com excesso de sublimite,
 * 3 = Regime Normal (Lucro Presumido ou Real), 4 = MEI.
 */
export function crtDoEnquadramento(e: Enquadramento): 1 | 2 | 3 | 4 {
  switch (e) {
    case 'MEI': return 4
    case 'SIMPLES': return 1
    case 'SIMPLES_EXCESSO': return 2
    default: return 3
  }
}

export const ehSimples = (e: Enquadramento) => e === 'MEI' || e === 'SIMPLES' || e === 'SIMPLES_EXCESSO'

/** Percentual de PIS+Cofins do regime (só existe até 2026). Simples recolhe no DAS (0 aqui). */
export function pisCofinsPadrao(e: Enquadramento): number {
  if (e === 'REAL') return 9.25
  if (e === 'PRESUMIDO') return 3.65
  return 0
}

// ============================================================================
// Alíquotas por ano
// ============================================================================

export interface AliquotasAno {
  /** CBS (%) */
  cbs: number
  /** IBS estadual (%) */
  ibsUf: number
  /** IBS municipal (%) */
  ibsMun: number
}

/**
 * Padrões da lei. 2027/2028: CBS = 11,3% (cálculo do TCU, a confirmar pelo Senado) − 0,1 = 11,2%.
 * De 2029 em diante a lei reduz ICMS/ISS e sobe o IBS aos poucos: a empresa informa as alíquotas.
 */
export const ALIQUOTAS_PADRAO: Readonly<Record<number, AliquotasAno>> = {
  2026: { cbs: 0.9, ibsUf: 0.1, ibsMun: 0 },
  2027: { cbs: 11.2, ibsUf: 0.05, ibsMun: 0.05 },
  2028: { cbs: 11.2, ibsUf: 0.05, ibsMun: 0.05 },
}

export function aliquotasDoAno(ano: number, ajustes?: Record<string, Partial<AliquotasAno>> | null): AliquotasAno | null {
  const padrao = ALIQUOTAS_PADRAO[ano] ?? null
  const ajuste = ajustes?.[String(ano)] ?? null
  if (!padrao && !ajuste) return null
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d)
  return {
    cbs: num(ajuste?.cbs, padrao?.cbs ?? 0),
    ibsUf: num(ajuste?.ibsUf, padrao?.ibsUf ?? 0),
    ibsMun: num(ajuste?.ibsMun, padrao?.ibsMun ?? 0),
  }
}

// ============================================================================
// Configuração da empresa
// ============================================================================

export interface ConfigReforma {
  enquadramento: Enquadramento
  /** Simples Nacional: a partir de 2027 recolher IBS/CBS por fora do DAS (regime regular). */
  simplesRegular: boolean
  /** Informar o grupo IBS/CBS no ano de teste (2026). */
  informarEm2026: boolean
  /** CST e classificação tributária padrão do frete (CT-e). */
  cteCst: string
  cteCClassTrib: string
  /** CST e classificação tributária padrão da venda (NF-e). */
  nfeCst: string
  nfeCClassTrib: string
  /** A base do IBS/CBS exclui o ICMS (LC 214/2025, transição). */
  baseExcluiIcms: boolean
  /** Até 2026: a base exclui PIS/Cofins pelo percentual do regime. */
  baseExcluiPisCofins: boolean
  pisCofinsPerc: number
  /** Ajustes das alíquotas por ano (vazio = padrão da lei). */
  aliquotas: Record<string, Partial<AliquotasAno>>
  /**
   * Código de benefício fiscal (cBenef) por CST de ICMS, exigido por algumas UFs no item da NF-e.
   * Ex. (RJ, notas da Wega): { "00": "RJ822377", "51": "RJ818377" }. CST sem código não leva cBenef.
   */
  cBenefPorCst: Record<string, string>
  /** Orçamento gráfico: aplicar a Reforma Tributária no custo e no preço (desligado = como hoje). */
  orcAplicar: boolean
  /** Ano de referência do orçamento (null = ano corrente). */
  orcAno: number | null
  /** De 2027 em diante tira o PIS/Cofins do CEV (os tributos deixam de existir). */
  orcRemoverPisCofins: boolean
  /** Abate do custo o crédito de IBS/CBS embutido no material direto comprado. */
  orcCreditoMateriais: boolean
  /** ICMS (%) excluído da base do IBS/CBS no orçamento (transição até 2032). */
  orcIcmsPerc: number
}

/** cBenef do item conforme o CST de ICMS (null quando não configurado). Formato: 2 letras da UF + 6 dígitos ou letras. */
export function cBenefDoCst(cfg: Pick<ConfigReforma, 'cBenefPorCst'>, cst: string | null | undefined): string | null {
  const k = String(cst ?? '').trim().padStart(2, '0')
  const v = cfg.cBenefPorCst?.[k]
  return v && /^[A-Z]{2}[A-Z0-9]{6,8}$/.test(v) ? v : null
}

export function configPadrao(enquadramento: Enquadramento): ConfigReforma {
  return {
    enquadramento,
    simplesRegular: false,
    // Desligado por padrão: em 2026 o grupo é opcional; liga-se depois de validar em homologação.
    informarEm2026: false,
    cteCst: '000',
    cteCClassTrib: '000001',
    nfeCst: '000',
    nfeCClassTrib: '000001',
    baseExcluiIcms: true,
    baseExcluiPisCofins: true,
    pisCofinsPerc: pisCofinsPadrao(enquadramento),
    aliquotas: {},
    cBenefPorCst: {},
    orcAplicar: false,
    orcAno: null,
    orcRemoverPisCofins: true,
    orcCreditoMateriais: true,
    orcIcmsPerc: 0,
  }
}

/**
 * O documento leva o grupo IBS/CBS?
 * - Regime normal (Presumido/Real) e Simples com excesso de sublimite: 2026 conforme `informarEm2026`; 2027+ sempre.
 * - Simples/MEI: em 2026 conforme `informarEm2026`; de 2027 em diante só se optou pelo regime regular
 *   (senão o IBS/CBS vai no DAS e não é destacado).
 */
export function deveInformarIbsCbs(cfg: ConfigReforma, ano: number): boolean {
  if (ano < 2026) return false
  if (ano === 2026) return cfg.informarEm2026
  if (cfg.enquadramento === 'MEI' || cfg.enquadramento === 'SIMPLES') return cfg.simplesRegular
  return true
}

// ============================================================================
// Cálculo
// ============================================================================

export interface GrupoIbsCbs {
  cst: string
  cClassTrib: string
  vBC: number
  pIBSUF: number
  vIBSUF: number
  pIBSMun: number
  vIBSMun: number
  vIBS: number
  pCBS: number
  vCBS: number
}

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/** CSTs que levam alíquotas e valores (tributação integral / com redução). Os demais só levam CST + classificação. */
export const CST_COM_VALORES = new Set(['000', '200'])

export interface EntradaCalculo {
  /** Valor da operação (prestação do frete ou valor do item). */
  valor: number
  /** ICMS destacado no documento. */
  valorIcms?: number
  /** PIS + Cofins do documento, quando já calculados (NF-e). Sem ele, usa o percentual do regime. */
  valorPisCofins?: number
  ano: number
  cst: string
  cClassTrib: string
}

/**
 * Calcula o grupo IBS/CBS. Retorna null quando não há alíquota para o ano. CST sem valores (isenção,
 * suspensão, etc.) devolve o grupo com base e valores zerados.
 */
export function calcularIbsCbs(entrada: EntradaCalculo, cfg: ConfigReforma): GrupoIbsCbs | null {
  const al = aliquotasDoAno(entrada.ano, cfg.aliquotas)
  if (!al) return null
  const cst = (entrada.cst || '000').padStart(3, '0').slice(0, 3)
  const cClassTrib = (entrada.cClassTrib || '000001').padStart(6, '0').slice(0, 6)
  if (!CST_COM_VALORES.has(cst)) {
    return { cst, cClassTrib, vBC: 0, pIBSUF: 0, vIBSUF: 0, pIBSMun: 0, vIBSMun: 0, vIBS: 0, pCBS: 0, vCBS: 0 }
  }
  const valor = Math.max(0, entrada.valor || 0)
  const icms = Math.max(0, entrada.valorIcms ?? 0)
  let base = valor
  if (cfg.baseExcluiIcms) base -= icms
  // PIS/Cofins só existem até 2026. Como no faturamento da Wega (e pela exclusão do ICMS da base do
  // PIS/Cofins), o PIS/Cofins é calculado sobre o valor sem o ICMS: 22.236 − 2.668,32 ICMS → PIS/Cofins
  // 1.810,01 → base IBS/CBS 17.757,67 (nota real de 6.101 de 2026).
  if (entrada.ano <= 2026 && cfg.baseExcluiPisCofins && cfg.pisCofinsPerc > 0) {
    const pisCofins = entrada.valorPisCofins ?? r2(Math.max(0, valor - icms) * (cfg.pisCofinsPerc / 100))
    base -= Math.max(0, pisCofins)
  }
  const vBC = r2(Math.max(0, base))
  const vIBSUF = r2(vBC * (al.ibsUf / 100))
  const vIBSMun = r2(vBC * (al.ibsMun / 100))
  const vCBS = r2(vBC * (al.cbs / 100))
  return {
    cst,
    cClassTrib,
    vBC,
    pIBSUF: al.ibsUf,
    vIBSUF,
    pIBSMun: al.ibsMun,
    vIBSMun,
    vIBS: r2(vIBSUF + vIBSMun),
    pCBS: al.cbs,
    vCBS,
  }
}

/**
 * Valor total do documento com IBS/CBS (vTotDFe). Em 2026 (teste) é só o valor da operação; de 2027 em
 * diante o IBS e a CBS são somados por fora.
 */
export function valorTotalDocumento(valor: number, grupo: GrupoIbsCbs | null, ano: number): number {
  if (!grupo || ano <= 2026) return r2(valor)
  return r2(valor + grupo.vIBS + grupo.vCBS)
}

/** Ano civil de Brasília (UTC−3). */
export function anoBrasilia(data: Date = new Date()): number {
  return new Date(data.getTime() - 3 * 60 * 60 * 1000).getUTCFullYear()
}

/** Valida CST (3 dígitos) e classificação tributária (6 dígitos, começando pelo CST). */
export function validarClassificacao(cst: string, cClassTrib: string): string | null {
  if (!/^\d{3}$/.test(cst)) return 'CST do IBS/CBS deve ter 3 dígitos'
  if (!/^\d{6}$/.test(cClassTrib)) return 'Classificação tributária deve ter 6 dígitos'
  if (!cClassTrib.startsWith(cst)) return 'A classificação tributária deve começar pelo CST'
  return null
}
