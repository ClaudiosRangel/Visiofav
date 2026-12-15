/**
 * Regras puras da margem base do orçamento gráfico (sem acesso a banco).
 * CEV como no sistema de referência: impostos = ICMS + PIS/COFINS da tributação.
 */

export type MargemBase = { impostos: number; comissao: number; despAdm: number; markup: number }

export const MARGEM_DEFAULT_LEGADO: MargemBase = { impostos: 15, comissao: 5, despAdm: 5, markup: 30 }

/**
 * Monta a margem a partir da tabela de margem (ou do default) e da tributação.
 * Com tributação, os impostos do CEV = ICMS + PIS/COFINS da tributação (substituem os da tabela).
 */
export function margemComTributacao(
  tabela: { impostos: unknown; comissao: unknown; despAdm: unknown; markup: unknown } | null,
  tributacao: { aliquotaImposto: unknown; pisCofinsPercent: unknown } | null,
): MargemBase {
  const m: MargemBase = tabela
    ? {
        impostos: Number(tabela.impostos) || 0,
        comissao: Number(tabela.comissao) || 0,
        despAdm: Number(tabela.despAdm) || 0,
        markup: Number(tabela.markup) || 0,
      }
    : { ...MARGEM_DEFAULT_LEGADO }
  if (tributacao) {
    m.impostos =
      Math.round(((Number(tributacao.aliquotaImposto) || 0) + (Number(tributacao.pisCofinsPercent) || 0)) * 10000) / 10000
  }
  return m
}

/** Alíquota padrão do crédito de IPI do suporte (%), quando o papel não informa a sua. */
export const CREDITO_IPI_SUPORTE_PADRAO = 3

/** Fator de consumo de tinta do papel avulso (cartão), como no sistema de referência. */
export const COEF_TINTA_PAPEL_AVULSO = 1.5

/**
 * Encargo financeiro da produção (%): juros bancários ao mês × prazo de produção (dias) ÷ 30,
 * arredondado em 2 casas (2% a.m. × 2 dias = 0,13%). Sem juros ou prazo → 0. Puro.
 */
export function encargoFinanceiroDaProducao(jurosMes: number | null | undefined, dias: number | null | undefined): number {
  const j = Number(jurosMes)
  const d = Number(dias)
  if (!(j > 0) || !(d > 0)) return 0
  return Math.round(((j * d) / 30) * 100) / 100
}

/** Crédito de IPI do suporte: custo × alíquota ÷ (100 + alíquota) (IPI "por dentro"). Puro. */
export function creditoIpiDoSuporte(custoSuporte: number, aliquotaPerc: number): number {
  const c = Number(custoSuporte)
  const a = Number(aliquotaPerc)
  if (!(c > 0) || !(a > 0)) return 0
  return Math.round(((c * a) / (100 + a)) * 100) / 100
}

/**
 * Custo base do preço como no sistema de referência: (custo de produção − créditos) × (1 + encargo%).
 * Preço = custo base ÷ (1 − (CEV + margem)/100). Puro.
 */
export function custoBaseDoPreco(custoProducao: number, creditos: number, encargoPerc: number): number {
  return Math.round((custoProducao - creditos) * (1 + encargoPerc / 100) * 100) / 100
}

/** Faixas de margem do relatório: sempre 10/20/30 + a margem usada no preço (sem repetir). */
export function faixasDeMargemPadrao(markupCalc: number): number[] {
  const m = Math.round((Number(markupCalc) || 0) * 100) / 100
  const base = [10, 20, 30]
  return [...new Set(m > 0 ? [...base, m] : base)].sort((a, b) => a - b)
}
