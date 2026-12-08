/**
 * Motor PURO de custo do Almoxarifado (sem Prisma). Mantém DOIS métodos ao mesmo
 * tempo, como o Calcgraf: custo médio móvel (CMP) e PEPS/FIFO (camadas).
 * Valores monetários e quantidades em `number` com arredondamento explícito.
 */

export const TIPOS_ENTRADA = [
  'ENTRADA_COMPRA',
  'ENTRADA_DEVOLUCAO',
  'ENTRADA_AJUSTE',
  'SALDO_INICIAL',
  'TRANSF_ENTRADA',
] as const

export const TIPOS_SAIDA = [
  'SAIDA_OP',
  'SAIDA_REQUISICAO',
  'SAIDA_SETOR',
  'SAIDA_AJUSTE',
  'SAIDA_PERDA',
  'TRANSF_SAIDA',
] as const

export type TipoMovimento = (typeof TIPOS_ENTRADA)[number] | (typeof TIPOS_SAIDA)[number] | 'ESTORNO'

export function ehEntrada(tipo: string): boolean {
  return (TIPOS_ENTRADA as readonly string[]).includes(tipo)
}

export function ehSaida(tipo: string): boolean {
  return (TIPOS_SAIDA as readonly string[]).includes(tipo)
}

export const arred4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000
export const arred6 = (n: number) => Math.round((n + Number.EPSILON) * 1000000) / 1000000

/** Novo custo médio após uma entrada. Saldo negativo/zero conta como zero. */
export function custoMedioAposEntrada(
  saldoQtd: number,
  custoMedio: number,
  qtdEntrada: number,
  custoEntrada: number,
): number {
  const base = Math.max(saldoQtd, 0)
  const total = base + qtdEntrada
  if (total <= 0) return arred6(custoEntrada)
  return arred6((base * custoMedio + qtdEntrada * custoEntrada) / total)
}

export interface CamadaCusto {
  id: string
  restante: number
  custo: number
}

export interface ConsumoCamada {
  camadaId: string
  quantidade: number
  custo: number
}

export interface ResultadoPeps {
  consumos: ConsumoCamada[]
  /** Quantidade que as camadas não cobriram (saldo sem camada, ex.: saldo negativo permitido). */
  semCamada: number
  /** Custo unitário médio PEPS da saída. */
  custoPeps: number
  valorPeps: number
}

/**
 * Consome as camadas da mais antiga para a mais nova (a lista JÁ vem ordenada por
 * data de entrada). A parte sem camada é valorizada ao `custoFallback`.
 */
export function consumirCamadasPeps(
  camadas: CamadaCusto[],
  qtdSaida: number,
  custoFallback: number,
): ResultadoPeps {
  let falta = qtdSaida
  let valor = 0
  const consumos: ConsumoCamada[] = []
  for (const c of camadas) {
    if (falta <= 0) break
    if (c.restante <= 0) continue
    const usa = Math.min(c.restante, falta)
    consumos.push({ camadaId: c.id, quantidade: arred4(usa), custo: c.custo })
    valor += usa * c.custo
    falta = arred4(falta - usa)
  }
  if (falta > 0) valor += falta * custoFallback
  const custoPeps = qtdSaida > 0 ? arred6(valor / qtdSaida) : 0
  return { consumos, semCamada: falta > 0 ? falta : 0, custoPeps, valorPeps: arred4(valor) }
}

export type MetodoCusto = 'MEDIO' | 'PEPS'

/** Valor "oficial" de um movimento conforme o método configurado pela empresa. */
export function valorPorMetodo(metodo: MetodoCusto, valorMedio: number, valorPeps: number): number {
  return metodo === 'PEPS' ? valorPeps : valorMedio
}

export interface RegraAprovacao {
  modo: 'NUNCA' | 'SEMPRE' | 'POR_REGRA'
  valorMax: number
  qtdMax: number
}

export interface ItemParaAprovacao {
  quantidade: number
  valor: number
}

/** Decide se a requisição precisa de aprovação e explica o motivo. */
export function exigeAprovacao(
  regra: RegraAprovacao,
  itens: ItemParaAprovacao[],
): { exige: boolean; motivo: string | null } {
  if (regra.modo === 'NUNCA') return { exige: false, motivo: null }
  if (regra.modo === 'SEMPRE') return { exige: true, motivo: 'Toda requisição exige aprovação' }
  const total = itens.reduce((s, i) => s + i.valor, 0)
  if (regra.valorMax > 0 && total > regra.valorMax) {
    return { exige: true, motivo: `Valor estimado acima do limite de ${regra.valorMax.toFixed(2)}` }
  }
  if (regra.qtdMax > 0 && itens.some((i) => i.quantidade > regra.qtdMax)) {
    return { exige: true, motivo: `Quantidade de um item acima do limite de ${regra.qtdMax}` }
  }
  return { exige: false, motivo: null }
}

/** Cobertura em dias: quantos dias o saldo dura no ritmo médio de consumo. */
export function coberturaDias(saldo: number, consumoPeriodo: number, diasPeriodo: number): number | null {
  if (consumoPeriodo <= 0 || diasPeriodo <= 0) return null
  const porDia = consumoPeriodo / diasPeriodo
  return Math.floor(Math.max(saldo, 0) / porDia)
}
