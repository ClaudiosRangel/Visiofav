/**
 * Domínios do cadastro de endereços (painel de parametrização da consultoria).
 * Fonte única dos valores aceitos pelas rotas e pelo frontend.
 */
import { z } from 'zod'

/** Status/situação do endereço (coluna `endereco.tipo`). */
export const SITUACOES_ENDERECO = [
  'ARMAZENAGEM', 'PICKING', 'DOCA', 'TRANSIT_POINT', 'CROSS_DOCKING', 'STAGE',
] as const

/** Estratégia do endereço. */
export const ESTRATEGIAS_ENDERECO = ['FIXO', 'DINAMICO'] as const

/** Tipo de endereço (fração da posição física). */
export const TIPOS_ENDERECO = [
  'INTEIRO', 'MEIO', 'TERCO', 'ESCANINHO', 'PRAT_FRACIONADO', 'DUPLO', 'BLOCADO',
] as const

export const zSituacao = z.enum(SITUACOES_ENDERECO)
export const zEstrategia = z.enum(ESTRATEGIAS_ENDERECO)
export const zTipoEndereco = z.enum(TIPOS_ENDERECO)

/**
 * Filtro de faixa de um segmento numérico do endereço (rua/prédio/nível/apto).
 * Os segmentos são texto com zeros à esquerda ("001"); a comparação é numérica.
 * Retorna true quando o código está dentro de [ini, fim] (limites opcionais).
 */
export function dentroDaFaixa(codigo: string | null | undefined, ini?: number, fim?: number): boolean {
  if (ini == null && fim == null) return true
  const m = String(codigo ?? '').match(/\d+/)
  if (!m) return false
  const n = parseInt(m[0], 10)
  if (ini != null && n < ini) return false
  if (fim != null && n > fim) return false
  return true
}

/** Paridade do prédio (lado do corredor). */
export function atendeParidade(codigoPredio: string | null | undefined, lado?: 'PAR' | 'IMPAR' | 'TODOS'): boolean {
  if (!lado || lado === 'TODOS') return true
  const m = String(codigoPredio ?? '').match(/\d+/)
  if (!m) return false
  const par = parseInt(m[0], 10) % 2 === 0
  return lado === 'PAR' ? par : !par
}
