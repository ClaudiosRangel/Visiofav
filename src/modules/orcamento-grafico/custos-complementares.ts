/**
 * Custos complementares do item que o sistema de referência cobra no Material Direto e que o motor
 * não calcula sozinho — funções PURAS (sem Prisma). Paridade com o cálculo 15654 (Carton Wega):
 *
 *  - Matriz de impressão: 1 chapa por cor impressa × preço da matriz da máquina
 *    (KBA Rapida 75, 5 cores × R$ 35,20 = R$ 176,00).
 *  - Acondicionamento: caixas = arredonda para cima (tiragem ÷ conteúdo por volume) × preço
 *    (120.000 ÷ 420 = 286 caixas × R$ 7,70 = R$ 2.202,20).
 */

export interface CorParaChapas {
  nome?: string | null
  tipo?: string | null
}

/**
 * Nº de chapas (cores impressas). A "Escala"/CMYK gravada como UMA linha vale 4 cores; demais
 * linhas (Pantone, metálica, ou cada cor de processo gravada separada) valem 1.
 */
export function chapasDeMatriz(cores: readonly CorParaChapas[] | null | undefined): number {
  if (!cores) return 0
  let total = 0
  for (const c of cores) {
    const nome = (c?.nome ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    const escala = String(c?.tipo ?? '').toUpperCase() === 'CMYK' && (nome.includes('escala') || nome.includes('cmyk'))
    total += escala ? 4 : 1
  }
  return total
}

/** Quantidade de volumes (caixas) para a tiragem. Conteúdo ausente ou ≤ 0 = 0 caixas. */
export function quantidadeVolumes(tiragem: number, conteudoPorVolume: number | null | undefined): number {
  const c = Number(conteudoPorVolume)
  const t = Number(tiragem)
  if (!Number.isFinite(c) || c <= 0 || !Number.isFinite(t) || t <= 0) return 0
  return Math.ceil(t / c)
}

/** Nome normalizado para casar acondicionamento × material do cadastro. */
export function normalizarNome(s: string | null | undefined): string {
  return (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}
