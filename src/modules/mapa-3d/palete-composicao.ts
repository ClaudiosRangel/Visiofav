/**
 * Composição física de um saldo de endereço (função PURA, sem Prisma).
 *
 * Converte a quantidade do saldo (unidades base) em caixas e paletes usando os
 * dados logísticos do SKU: qtdEmbalagem (un/caixa), lastro (caixas por camada)
 * e camada (camadas por palete). Medidas do SKU em cm, pesos em kg.
 */

export interface SkuLogistico {
  qtdEmbalagem: number | null
  lastro: number | null
  camada: number | null
  larguraCm: number | null
  alturaCm: number | null
  comprimentoCm: number | null
  pesoBrutoKg: number | null
  pesoPaleteKg: number | null
  tipoPalete: string | null
}

export interface PaleteParcial {
  caixas: number
  camadasCheias: number
  caixasUltimaCamada: number
}

export interface ComposicaoSaldo {
  quantidadeUnidades: number
  unidadesPorCaixa: number
  caixasTotal: number
  /** null quando o SKU não tem lastro/camada cadastrados */
  caixasPorPalete: number | null
  lastro: number | null
  camadas: number | null
  paletesCheios: number
  paleteParcial: PaleteParcial | null
  totalPaletes: number
  /** true quando faltam dados para montar o palete exato */
  semPaletizacao: boolean
  pesoCaixaKg: number | null
  pesoTotalKg: number | null
  caixaCm: { largura: number; altura: number; comprimento: number } | null
  alturaPaleteCheioM: number | null
}

/** Altura do palete PBR de madeira (m). */
export const ALTURA_PALETE_PBR_M = 0.14
/** Tara padrão de um palete PBR de madeira (kg). */
export const TARA_PALETE_PBR_KG = 20

const num = (v: number | null | undefined): number | null =>
  v != null && Number.isFinite(v) && v > 0 ? v : null

export function calcularComposicao(quantidade: number, sku: SkuLogistico | null): ComposicaoSaldo {
  const qtd = Math.max(0, Number.isFinite(quantidade) ? quantidade : 0)
  const unPorCaixa = Math.max(1, Math.floor(num(sku?.qtdEmbalagem) ?? 1))
  const caixasTotal = qtd > 0 ? Math.ceil(qtd / unPorCaixa) : 0

  const lastro = num(sku?.lastro) ? Math.floor(num(sku?.lastro)!) : null
  const camadas = num(sku?.camada) ? Math.floor(num(sku?.camada)!) : null
  const caixasPorPalete = lastro && camadas ? lastro * camadas : null

  let paletesCheios = 0
  let paleteParcial: PaleteParcial | null = null
  if (caixasPorPalete && caixasTotal > 0) {
    paletesCheios = Math.floor(caixasTotal / caixasPorPalete)
    const resto = caixasTotal - paletesCheios * caixasPorPalete
    if (resto > 0) {
      paleteParcial = {
        caixas: resto,
        camadasCheias: Math.floor(resto / lastro!),
        caixasUltimaCamada: resto % lastro!,
      }
    }
  }
  const totalPaletes = caixasPorPalete ? paletesCheios + (paleteParcial ? 1 : 0) : 0

  const pesoCaixa = num(sku?.pesoBrutoKg)
  const pesoCaixas = pesoCaixa != null ? pesoCaixa * caixasTotal : null
  const pesoTotal = pesoCaixas != null ? pesoCaixas + totalPaletes * TARA_PALETE_PBR_KG : null

  const l = num(sku?.larguraCm), a = num(sku?.alturaCm), c = num(sku?.comprimentoCm)
  const caixaCm = l && a && c ? { largura: l, altura: a, comprimento: c } : null

  return {
    quantidadeUnidades: qtd,
    unidadesPorCaixa: unPorCaixa,
    caixasTotal,
    caixasPorPalete,
    lastro,
    camadas,
    paletesCheios,
    paleteParcial,
    totalPaletes,
    semPaletizacao: caixasPorPalete == null,
    pesoCaixaKg: pesoCaixa,
    pesoTotalKg: pesoTotal,
    caixaCm,
    alturaPaleteCheioM: caixaCm && camadas ? ALTURA_PALETE_PBR_M + (caixaCm.altura / 100) * camadas : null,
  }
}

/** Dias até a validade (negativo = vencido). null sem validade. */
export function diasParaVencer(validade: Date | null, agora: Date = new Date()): number | null {
  if (!validade) return null
  return Math.floor((validade.getTime() - agora.getTime()) / 86_400_000)
}
