/**
 * Informações complementares (infCpl) da NF-e de venda, na ordem usada pela empresa:
 *   Local de Cobrança … // Valor Total Aproximado dos Impostos da NFe R$… // textos legais da natureza e das
 *   exceções aplicadas // observação da nota (pedido).
 * Partes separadas por " // ". Texto que já está na observação não se repete. Puro.
 */

export interface EntradaInfCpl {
  localCobranca?: string | null
  valorTributos?: number | null
  mensagens?: Array<string | null | undefined>
  observacao?: string | null
}

const LIMITE = 5000
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const moeda = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function comporInformacoesComplementares(e: EntradaInfCpl): string | undefined {
  const observacao = (e.observacao ?? '').trim()
  const obsNorm = norm(observacao)
  const jaNaObs = (t: string) => !!obsNorm && obsNorm.includes(norm(t))
  const partes: string[] = []
  const usados = new Set<string>()
  const por = (t: string | null | undefined) => {
    const x = (t ?? '').trim()
    if (!x) return
    const k = norm(x)
    if (!k || usados.has(k) || jaNaObs(x)) return
    usados.add(k)
    partes.push(x)
  }
  if (e.localCobranca?.trim()) por(`Local de Cobrança ${e.localCobranca.trim()}`)
  if ((e.valorTributos ?? 0) > 0 && !/APROXIMAD/.test(obsNorm)) {
    por(`Valor Total Aproximado dos Impostos da NFe R$${moeda(Number(e.valorTributos))}`)
  }
  for (const m of e.mensagens ?? []) por(m)
  if (observacao) partes.push(observacao)
  const texto = partes.join(' // ')
  return texto ? texto.slice(0, LIMITE) : undefined
}

/** Endereço em uma linha: "RUA X, 456, SALA 2, BAIRRO, Cidade, UF, 00000-000". */
export function enderecoEmLinha(e: {
  logradouro?: string | null
  numero?: string | null
  complemento?: string | null
  bairro?: string | null
  cidade?: string | null
  uf?: string | null
  cep?: string | null
}): string {
  const cep = (e.cep ?? '').replace(/\D/g, '')
  return [e.logradouro, e.numero, e.complemento, e.bairro, e.cidade, e.uf, cep.length === 8 ? `${cep.slice(0, 5)}-${cep.slice(5)}` : e.cep]
    .map((x) => (x ?? '').trim())
    .filter(Boolean)
    .join(', ')
}
