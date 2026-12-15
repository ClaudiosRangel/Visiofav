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

/**
 * Área impressa de UMA peça (mm²) para o consumo de tinta, como no sistema de referência (tiragem ×
 * área da peça, não a folha inteira):
 *  - peça plana (sem altura P): L × A (formato aberto). Conferido nos cálculos 15720, 15724, 15729, 15732.
 *  - cartucho (com altura P): área da planificação recortada — corpo P × (2L + 2A + aba de cola) mais,
 *    em cada extremidade, a tampa L × (A + aba de fechamento) e duas orelhas A × (A/2 + aba de fechamento).
 *    Conferido no cálculo 15654 (130 × 38 × 145, aba 12/1 → 63.640 mm²).
 * Sem medidas → null (o motor usa a área da folha, como antes).
 */
export function areaImpressaPecaMm2(m: {
  L?: number | null
  A?: number | null
  P?: number | null
  abaColaMm?: number | null
  abaFechamentoMm?: number | null
}): number | null {
  const L = Number(m.L)
  const A = Number(m.A)
  if (!(L > 0) || !(A > 0)) return null
  const P = Number(m.P)
  if (!(P > 0)) return L * A
  const aba = Number(m.abaColaMm) > 0 ? Number(m.abaColaMm) : 0
  const fec = Number(m.abaFechamentoMm) > 0 ? Number(m.abaFechamentoMm) : 0
  return P * (2 * L + 2 * A + aba) + 2 * (L * (A + fec) + 2 * A * (A / 2 + fec))
}

/**
 * Formato aberto da peça (Formato (A) do plano), o retângulo que contém a planificação:
 *  - peça plana: L × A;
 *  - cartucho: (2L + 2A + aba de cola) × (P + 2 × (A + aba de fechamento)).
 * Conferido no cálculo 15308 (280 × 1 × 560, abas 1/1 → 563 × 564). Sem medidas → null.
 */
export function formatoAbertoDaPeca(m: {
  L?: number | null
  A?: number | null
  P?: number | null
  abaColaMm?: number | null
  abaFechamentoMm?: number | null
}): { largura: number; altura: number } | null {
  const L = Number(m.L)
  const A = Number(m.A)
  if (!(L > 0) || !(A > 0)) return null
  const P = Number(m.P)
  if (!(P > 0)) return { largura: L, altura: A }
  const aba = Number(m.abaColaMm) > 0 ? Number(m.abaColaMm) : 0
  const fec = Number(m.abaFechamentoMm) > 0 ? Number(m.abaFechamentoMm) : 0
  return { largura: 2 * L + 2 * A + aba, altura: P + 2 * (A + fec) }
}

/** Nº de cores (unidades) da máquina pelo nome do cadastro ("Heidelberg SM 2cores" → 2). Sem número → null. */
export function coresDaMaquinaPeloNome(descricao: string | null | undefined): number | null {
  const m = /(\d+)\s*cores?\b/i.exec(String(descricao ?? ''))
  const n = m ? Number(m[1]) : 0
  return n > 0 ? n : null
}

/**
 * Entradas (passadas) da folha na máquina, como no sistema de referência: cores impressas mais o
 * verniz feito na própria máquina, divididas pelas unidades da máquina, arredondando para cima
 * (4 cores + verniz numa máquina de 2 cores = 3 entradas). Sem nº de cores da máquina → 1.
 */
export function entradasDaImpressao(cores: number, vernizesNaMaquina: number, coresMaquina: number | null | undefined): number {
  const total = Math.max(0, Math.round(cores)) + Math.max(0, Math.round(vernizesNaMaquina))
  const unidades = Number(coresMaquina)
  if (!(unidades > 0) || total <= 0) return 1
  return Math.max(1, Math.ceil(total / unidades))
}

/** Nome normalizado para casar acondicionamento × material do cadastro. */
export function normalizarNome(s: string | null | undefined): string {
  return (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}
