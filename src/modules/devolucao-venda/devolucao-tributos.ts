/**
 * Tributos da NF-e de devolução de venda emitida pela própria empresa — função PURA.
 *
 * Como no sistema de referência (DadosFiscaisItensDevolucao): a devolução repete, item a item, a
 * tributação da nota de venda original, proporcional à quantidade devolvida (mesmos CST, alíquotas e
 * redução; bases e valores na proporção). Vale também quando o cliente é micro empresa (Simples): a nota
 * original foi tributada pela Wega no regime normal, e é esse crédito que a devolução estorna.
 */
import type { DadosItemNFe } from '../fiscal/emissor-dfe/nfe/nfe-xml-builder'

export interface ItemOriginal {
  produtoId: string | null
  quantidade: number
  icmsOrigem: number | null
  icmsCst: string | null
  icmsCsosn: string | null
  icmsBase: number
  icmsAliquota: number
  icmsValor: number
  icmsReducao: number
  fcpAliquota: number | null
  fcpValor: number | null
  ipiCst: string | null
  ipiBase: number
  ipiAliquota: number
  ipiValor: number
  pisCst: string | null
  pisBase: number
  pisAliquota: number
  pisValor: number
  cofinsCst: string | null
  cofinsBase: number
  cofinsAliquota: number
  cofinsValor: number
}

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/** Tributos do item devolvido, proporcionais à quantidade. `null` quando o item não está na nota original. */
export function tributosDaDevolucao(
  original: ItemOriginal | undefined,
  quantidadeDevolvida: number,
): Pick<DadosItemNFe, 'icms' | 'ipi' | 'pis' | 'cofins' | 'origem'> | null {
  if (!original || !(original.quantidade > 0) || !(quantidadeDevolvida > 0)) return null
  const f = Math.min(1, quantidadeDevolvida / original.quantidade)
  const fcp = Number(original.fcpAliquota ?? 0) > 0
  return {
    origem: original.icmsOrigem ?? 0,
    icms: {
      origem: original.icmsOrigem ?? 0,
      cst: original.icmsCst || original.icmsCsosn || '00',
      ...(original.icmsCsosn ? { csosn: original.icmsCsosn } : {}),
      baseCalculo: r2(original.icmsBase * f),
      aliquota: original.icmsAliquota,
      valor: r2(original.icmsValor * f),
      ...(original.icmsReducao > 0 ? { percentualReducao: original.icmsReducao } : {}),
      ...(fcp ? { fcpAliquota: Number(original.fcpAliquota), fcpBase: r2(original.icmsBase * f), fcpValor: r2(Number(original.fcpValor ?? 0) * f) } : {}),
    },
    ipi: { cst: original.ipiCst || '53', baseCalculo: r2(original.ipiBase * f), aliquota: original.ipiAliquota, valor: r2(original.ipiValor * f) },
    pis: { cst: original.pisCst || '08', baseCalculo: r2(original.pisBase * f), aliquota: original.pisAliquota, valor: r2(original.pisValor * f) },
    cofins: { cst: original.cofinsCst || '08', baseCalculo: r2(original.cofinsBase * f), aliquota: original.cofinsAliquota, valor: r2(original.cofinsValor * f) },
  }
}

/** CFOP de entrada da devolução a partir do CFOP da venda: 5.101→1.201, 6.101→2.201, 5.102→1.202… Puro. */
export function cfopDevolucaoDeVenda(cfopVenda: string | null | undefined, interestadual: boolean): string {
  const c = String(cfopVenda ?? '').replace(/\D/g, '')
  const mapa: Record<string, string> = { '101': '201', '102': '202', '122': '201', '116': '201', '118': '201' }
  const sufixo = mapa[c.slice(1)] ?? '201'
  return `${interestadual ? '2' : '1'}${sufixo}`
}
