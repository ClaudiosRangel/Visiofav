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
  return passadasDaImpressao(cores, vernizesNaMaquina, coresMaquina).entradas
}

export interface PassadasImpressao {
  /** Total de entradas (passadas) da folha na máquina. */
  entradas: number
  /** Passadas que levam cor. */
  entradasCor: number
  /** Vernizes que vão junto com cor (ocupam unidade livre numa passada de cor). */
  vernizEmPassadaDeCor: number
  /** Passadas só de verniz. */
  passadasSoVerniz: number
}

/**
 * Passadas da folha na máquina: as cores ocupam ceil(cores ÷ unidades) passadas; o verniz feito na
 * máquina usa a unidade que sobrar nessas passadas e, sem sobra, uma passada só dele.
 * 4 cores + 1 verniz na SM 2 cores → 2 passadas de cor + 1 só de verniz (cálculo 15308).
 */
export function passadasDaImpressao(cores: number, vernizes: number, coresMaquina: number | null | undefined): PassadasImpressao {
  const c = Math.max(0, Math.round(cores))
  const v = Math.max(0, Math.round(vernizes))
  const k = Number(coresMaquina)
  if (!(k > 0) || c + v <= 0) return { entradas: 1, entradasCor: c > 0 ? 1 : 0, vernizEmPassadaDeCor: c > 0 ? v : 0, passadasSoVerniz: c > 0 ? 0 : v > 0 ? 1 : 0 }
  const entradasCor = Math.ceil(c / k)
  const sobra = entradasCor * k - c
  const vernizEmPassadaDeCor = Math.min(v, sobra)
  const passadasSoVerniz = Math.ceil((v - vernizEmPassadaDeCor) / k)
  return { entradas: Math.max(1, entradasCor + passadasSoVerniz), entradasCor, vernizEmPassadaDeCor, passadasSoVerniz }
}

/**
 * Acerto da impressão que depende das passadas (cadastro da máquina, opcional): o verniz que vai numa
 * passada de cor conta como mais uma unidade (acerto por cor), cada passada de cor soma o acerto por
 * entrada e cada passada só de verniz soma o acerto de entrada de verniz. O acerto por chapa das cores
 * o motor já conta (cores × acerto por cor). Máquina sem acerto por entrada cadastrado → 0.
 * SM 2 cores (10 / 70 / 35), 4 cores + verniz: 0 × 10 + 2 × 70 + 1 × 35 = 175 (+ 4 × 10 do motor = 215).
 */
export function acertoDasPassadasMin(
  maquina: { acertoPorCorMin?: unknown; acertoPorEntradaMin?: unknown; acertoEntradaVernizMin?: unknown },
  p: PassadasImpressao,
): number {
  const porEntrada = Number(maquina.acertoPorEntradaMin ?? 0)
  if (!(porEntrada > 0)) return 0
  const porCor = Number(maquina.acertoPorCorMin ?? 0) > 0 ? Number(maquina.acertoPorCorMin) : 0
  const verniz = Number(maquina.acertoEntradaVernizMin ?? 0) > 0 ? Number(maquina.acertoEntradaVernizMin) : porEntrada
  return p.vernizEmPassadaDeCor * porCor + p.entradasCor * porEntrada + p.passadasSoVerniz * verniz
}

/**
 * Produção por hora que respeita o tempo mínimo de produção do centro (sistema de referência: "Tempo
 * mínimo (minutos)"): se `unidades ÷ produção` der menos que o mínimo, a produção vira `unidades ÷ mínimo`.
 * Sem mínimo, sem unidades ou já acima do mínimo → null (não mexe).
 * Ex.: CD 5 cores, 3.334 folhas a 5.500/h = 36 min < 60 → 3.334/h (1:00, cálculo 15821).
 */
export function producaoComTempoMinimo(unidades: number | null | undefined, producaoHora: number, tempoMinimoMin: number): number | null {
  const u = Number(unidades)
  if (!(tempoMinimoMin > 0) || !(u > 0) || !(producaoHora > 0)) return null
  const minutos = (u / producaoHora) * 60
  if (minutos >= tempoMinimoMin) return null
  return (u * 60) / tempoMinimoMin
}

/** Nome normalizado para casar acondicionamento × material do cadastro. */
export function normalizarNome(s: string | null | undefined): string {
  return (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}
