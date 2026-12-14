/**
 * Semaforo PURO dos indicadores do Gerencial (spec gerencial-executivo, design secao 7).
 * - sentido 'maior': quanto maior melhor (faturamento, margem, conversao, prazo).
 *   verde >= meta; ambar >= 90% da meta; vermelho abaixo.
 * - sentido 'menor': quanto menor melhor (inadimplencia, desvio).
 *   verde <= meta; ambar <= 110% da meta; vermelho acima.
 * Sem meta (null/undefined/NaN) -> 'neutro'.
 */
export type Semaforo = 'verde' | 'ambar' | 'vermelho' | 'neutro'
export type SentidoIndicador = 'maior' | 'menor'

export function semaforo(
  valor: number | null | undefined,
  meta: number | null | undefined,
  sentido: SentidoIndicador = 'maior',
): Semaforo {
  if (valor == null || !Number.isFinite(valor)) return 'neutro'
  if (meta == null || !Number.isFinite(meta)) return 'neutro'
  if (sentido === 'maior') {
    if (meta <= 0) return 'neutro'
    if (valor >= meta) return 'verde'
    if (valor >= meta * 0.9) return 'ambar'
    return 'vermelho'
  }
  if (valor <= meta) return 'verde'
  if (meta > 0 && valor <= meta * 1.1) return 'ambar'
  return 'vermelho'
}
