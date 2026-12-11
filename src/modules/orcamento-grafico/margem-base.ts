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

/** Faixas de margem do relatório: sempre 10/20/30 + a margem usada no preço (sem repetir). */
export function faixasDeMargemPadrao(markupCalc: number): number[] {
  const m = Math.round((Number(markupCalc) || 0) * 100) / 100
  const base = [10, 20, 30]
  return [...new Set(m > 0 ? [...base, m] : base)].sort((a, b) => a - b)
}
