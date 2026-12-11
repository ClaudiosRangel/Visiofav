/**
 * Cubagem por palete pulmão (função PURA).
 * - CALCULADA: cubagem da posição ÷ paletes que ela comporta.
 * - MANUAL: valor digitado no cadastro (vale mesmo sem as dimensões).
 * Retorna null quando não há base para o valor.
 */
export type ModoCubagemPalete = 'CALCULADA' | 'MANUAL'

export interface EntradaCubagemPalete {
  modo: string | null | undefined
  manual: number | null | undefined
  cubagem: number | null | undefined
  paletesPorPosicao: number | null | undefined
}

export interface CubagemPalete {
  modo: ModoCubagemPalete
  valor: number | null
  calculada: number | null
}

const pos = (v: number | null | undefined) => (v != null && Number.isFinite(v) && v > 0 ? v : null)

export function resolverCubagemPalete(e: EntradaCubagemPalete): CubagemPalete {
  const modo: ModoCubagemPalete = e.modo === 'MANUAL' ? 'MANUAL' : 'CALCULADA'
  const cub = pos(e.cubagem)
  const paletes = Math.max(1, Math.floor(pos(e.paletesPorPosicao) ?? 1))
  const calculada = cub != null ? Number((cub / paletes).toFixed(6)) : null
  const valor = modo === 'MANUAL' ? pos(e.manual) : calculada
  return { modo, valor, calculada }
}

/** Anexa `cubagemPalete` ao registro de Estrutura vindo do Prisma (Decimal → number). */
export function comCubagemPalete<T extends Record<string, any>>(estrutura: T): T & { cubagemPalete: CubagemPalete } {
  const n = (v: unknown) => (v == null ? null : Number(v))
  return {
    ...estrutura,
    cubagemPalete: resolverCubagemPalete({
      modo: estrutura.cubagemPaleteModo,
      manual: n(estrutura.cubagemPaleteManual),
      cubagem: n(estrutura.cubagem),
      paletesPorPosicao: n(estrutura.paletesPorPosicao),
    }),
  }
}
