/**
 * Reforma Tributária no orçamento gráfico — funções PURAS (Fase 3 do orçamento).
 *
 * Fica POR CIMA do resultado do motor (o motor `calcularOrcamentoGrafico` e a ancoragem no Calcgraf não
 * mudam). Com a configuração ligada, a partir de 2027:
 *  1. O PIS/Cofins sai do CEV (os tributos são extintos e substituídos pela CBS — LC 214, art. 544).
 *  2. O crédito de IBS/CBS embutido no material comprado é abatido do custo (crédito amplo, art. 47).
 *  3. O IBS/CBS é calculado "por fora" sobre o preço (base sem o próprio tributo e sem o ICMS na transição)
 *     e SOMADO ao custo e ao valor do orçamento.
 * Em 2026 (ano de teste) o valor é só informativo: não muda custo nem preço.
 */

export interface ConfigReformaOrcamento {
  ano: number
  cbs: number
  ibsUf: number
  ibsMun: number
  pisCofinsPerc: number
  removerPisCofins: boolean
  creditoMateriais: boolean
  /** ICMS (%) excluído da base (0 = não exclui). */
  icmsPerc: number
}

export interface EntradaReformaOrcamento {
  /** Custo de produção (ou custo total) que gerou o preço. */
  custo: number
  /** Valor total sem reforma (o que o motor, a âncora ou o usuário definiu). */
  valorTotal: number
  materialDireto: number
  /** CEV (%) usado na formação do preço. */
  cevPerc: number
}

export interface ResultadoReformaOrcamento {
  aplicado: boolean
  informativo: boolean
  ano: number
  aliquota: number
  creditoMateriais: number
  reducaoCevPerc: number
  /** Preço refeito com o CEV reduzido e o custo líquido do crédito, sem o IBS/CBS. */
  valorSemTributo: number
  base: number
  cbs: number
  ibs: number
  tributo: number
  /** Custo com o crédito abatido e o IBS/CBS somado. */
  custo: number
  /** Valor final (sem tributo + IBS/CBS). */
  valorTotal: number
  /** Antes da reforma, para comparação. */
  custoAnterior: number
  valorAnterior: number
}

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/** Aplica a reforma a um item (ou tiragem). Valor ou custo zerados → nada a aplicar. */
export function aplicarReformaNoOrcamento(e: EntradaReformaOrcamento, cfg: ConfigReformaOrcamento): ResultadoReformaOrcamento {
  const custo = Math.max(0, e.custo || 0)
  const valor = Math.max(0, e.valorTotal || 0)
  const aliq = (cfg.cbs + cfg.ibsUf + cfg.ibsMun) / 100
  const informativo = cfg.ano <= 2026
  const vazio: ResultadoReformaOrcamento = {
    aplicado: false,
    informativo,
    ano: cfg.ano,
    aliquota: Math.round(aliq * 1_000_000) / 10_000,
    creditoMateriais: 0,
    reducaoCevPerc: 0,
    valorSemTributo: valor,
    base: 0,
    cbs: 0,
    ibs: 0,
    tributo: 0,
    custo,
    valorTotal: valor,
    custoAnterior: custo,
    valorAnterior: valor,
  }
  if (custo <= 0 || valor <= 0 || aliq <= 0) return vazio

  // Fator (margem + CEV) que o preço atual embute: vale para preço do motor, âncora ou valor digitado.
  const fatorAtual = Math.min(0.95, Math.max(0, 1 - custo / valor))
  const reducaoCev = !informativo && cfg.removerPisCofins ? Math.min(Math.max(0, cfg.pisCofinsPerc), Math.max(0, e.cevPerc)) / 100 : 0
  const fatorNovo = Math.max(0, fatorAtual - reducaoCev)
  const credito = !informativo && cfg.creditoMateriais ? (Math.max(0, e.materialDireto) * aliq) / (1 + aliq) : 0
  const custoLiquido = Math.max(0, custo - credito)
  const valorSemTributo = informativo ? valor : custoLiquido / (1 - fatorNovo)
  const base = valorSemTributo * (1 - Math.min(100, Math.max(0, cfg.icmsPerc)) / 100)
  const cbs = r2((base * cfg.cbs) / 100)
  const ibs = r2((base * (cfg.ibsUf + cfg.ibsMun)) / 100)
  const tributo = r2(cbs + ibs)

  if (informativo) {
    return { ...vazio, base: r2(base), cbs, ibs, tributo }
  }
  return {
    aplicado: true,
    informativo: false,
    ano: cfg.ano,
    aliquota: vazio.aliquota,
    creditoMateriais: r2(credito),
    reducaoCevPerc: r2(reducaoCev * 100),
    valorSemTributo: r2(valorSemTributo),
    base: r2(base),
    cbs,
    ibs,
    tributo,
    custo: r2(custoLiquido + tributo),
    valorTotal: r2(valorSemTributo + tributo),
    custoAnterior: r2(custo),
    valorAnterior: r2(valor),
  }
}

/** Soma os resultados de vários itens (cabeçalho do orçamento). */
export function somarReformaOrcamento(rs: ReadonlyArray<ResultadoReformaOrcamento>) {
  const t = { custo: 0, valorTotal: 0, custoAnterior: 0, valorAnterior: 0, cbs: 0, ibs: 0, tributo: 0, creditoMateriais: 0 }
  for (const r of rs) {
    t.custo += r.custo
    t.valorTotal += r.valorTotal
    t.custoAnterior += r.custoAnterior
    t.valorAnterior += r.valorAnterior
    t.cbs += r.cbs
    t.ibs += r.ibs
    t.tributo += r.tributo
    t.creditoMateriais += r.creditoMateriais
  }
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, r2(v)])) as typeof t
}
