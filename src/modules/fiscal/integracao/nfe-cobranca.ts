/**
 * Fatura, duplicatas e volumes da NF-e de venda — funções PURAS.
 *
 * Padrões das 417 NF-e autorizadas da Wega (set–nov/2026): 311 com duplicatas; prazos mais comuns 60, 45, 30,
 * 30/45/60, 120, 90, 45/60/75/90 e 28/35/42 dias; nDup "001", "002"…; a última parcela absorve o
 * arredondamento (ex.: 22.773,56 ×3 + 22.773,55). 366 com volumes (qVol, esp, pesoL, pesoB).
 */
import type { DadosCobranca, DadosTransporte } from '../emissor-dfe/tipos'

/** "28/35/42", "30 60", "30;45" → [28, 35, 42]. Texto vazio ou inválido → []. */
export function diasDosVencimentos(texto: string | null | undefined): number[] {
  const t = String(texto ?? '').trim()
  if (!t) return []
  const partes = t.split(/[\s/;,]+/).filter(Boolean)
  const dias = partes.map((p) => Number(p))
  if (dias.some((d) => !Number.isInteger(d) || d < 0 || d > 999)) return []
  return dias.slice(0, 120)
}

/** Dias padrão: N parcelas de 30 em 30 dias (1 parcela = 30 dias). */
export function diasPadrao(parcelas: number): number[] {
  const n = Math.max(1, Math.min(120, Math.floor(parcelas || 1)))
  return Array.from({ length: n }, (_, i) => 30 * (i + 1))
}

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/**
 * Monta fatura + duplicatas. Prazo 0 (à vista) em todas as parcelas = sem duplicata (só o pag).
 * A soma das duplicatas é sempre igual ao valor da nota.
 */
export function montarCobranca(valorNota: number, dias: number[], numeroFatura: string, emissao: Date): DadosCobranca | undefined {
  const valor = r2(valorNota)
  if (!(valor > 0) || dias.length === 0 || dias.every((d) => d === 0)) return undefined
  // Cada duplicata precisa de ao menos R$ 0,01.
  dias = dias.slice(0, Math.max(1, Math.round(valor * 100)))
  const n = dias.length
  // Arredonda a parcela e a última absorve a diferença (igual às notas da Wega); se a última ficaria ≤ 0
  // (valor muito pequeno), usa o truncamento.
  let parcela = Math.round((valor / n) * 100) / 100
  if (r2(valor - parcela * (n - 1)) <= 0) parcela = Math.floor((valor / n) * 100) / 100
  const dia = 24 * 3600_000
  const duplicatas = dias.map((d, i) => ({
    numero: String(i + 1).padStart(3, '0'),
    vencimento: new Date(emissao.getTime() + d * dia),
    valor: i === n - 1 ? r2(valor - parcela * (n - 1)) : parcela,
  }))
  return { numeroFatura, valorOriginal: valor, valorDesconto: 0, valorLiquido: valor, duplicatas }
}

/** Volumes do pedido (grupo vol). Sem quantidade e sem pesos → nenhum volume. */
export function montarVolumes(p: {
  volumeQuantidade?: number | null
  volumeEspecie?: string | null
  pesoLiquido?: unknown
  pesoBruto?: unknown
}): DadosTransporte['volumes'] {
  const qtd = Number(p.volumeQuantidade ?? 0)
  const pl = p.pesoLiquido != null ? Number(p.pesoLiquido) : null
  const pb = p.pesoBruto != null ? Number(p.pesoBruto) : null
  if (!(qtd > 0) && !(pl && pl > 0) && !(pb && pb > 0)) return undefined
  return [
    {
      quantidade: qtd > 0 ? Math.floor(qtd) : 1,
      especie: p.volumeEspecie?.trim() || undefined,
      pesoLiquido: pl != null && Number.isFinite(pl) ? pl : undefined,
      pesoBruto: pb != null && Number.isFinite(pb) ? pb : undefined,
    },
  ]
}
