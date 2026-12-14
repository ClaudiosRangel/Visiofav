/**
 * Calculos PUROS do modulo Gerencial (spec gerencial-executivo). Sem Prisma.
 */

/** Status de orcamento que ja passaram pelo envio ao cliente. */
const STATUS_ENVIADOS = ['ENVIADO', 'APROVADO', 'CONVERTIDO', 'RECUSADO', 'VENCIDO']
/** Status que contam como fechado (ganho). */
const STATUS_GANHOS = ['APROVADO', 'CONVERTIDO']

export interface OrcamentoFunilEntrada {
  status: string
  valor: number
}

export interface FunilOrcamentos {
  criados: number
  enviados: number
  aprovados: number
  recusados: number
  vencidos: number
  valorCriados: number
  valorEnviados: number
  valorAprovados: number
  valorRecusados: number
  /** aprovados / enviados (0..100). 0 quando nada foi enviado. */
  conversaoQtdPerc: number
  /** valorAprovados / valorEnviados (0..100). */
  conversaoValorPerc: number
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

function arred2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

export function ehGanho(status: string): boolean {
  return STATUS_GANHOS.includes(status)
}

export function calcularFunil(itens: OrcamentoFunilEntrada[]): FunilOrcamentos {
  const f: FunilOrcamentos = {
    criados: 0, enviados: 0, aprovados: 0, recusados: 0, vencidos: 0,
    valorCriados: 0, valorEnviados: 0, valorAprovados: 0, valorRecusados: 0,
    conversaoQtdPerc: 0, conversaoValorPerc: 0,
  }
  for (const o of itens) {
    const v = Math.max(0, num(o.valor))
    f.criados++
    f.valorCriados += v
    if (STATUS_ENVIADOS.includes(o.status)) {
      f.enviados++
      f.valorEnviados += v
    }
    if (ehGanho(o.status)) {
      f.aprovados++
      f.valorAprovados += v
    } else if (o.status === 'RECUSADO') {
      f.recusados++
      f.valorRecusados += v
    } else if (o.status === 'VENCIDO') {
      f.vencidos++
    }
  }
  f.conversaoQtdPerc = f.enviados > 0 ? arred2((f.aprovados / f.enviados) * 100) : 0
  f.conversaoValorPerc = f.valorEnviados > 0 ? arred2((f.valorAprovados / f.valorEnviados) * 100) : 0
  f.valorCriados = arred2(f.valorCriados)
  f.valorEnviados = arred2(f.valorEnviados)
  f.valorAprovados = arred2(f.valorAprovados)
  f.valorRecusados = arred2(f.valorRecusados)
  return f
}

export interface MotivoAgrupado {
  motivo: string
  quantidade: number
  valor: number
  percentual: number
}

const SEM_MOTIVO = 'Sem motivo informado'

/** Agrupa motivos de recusa ignorando caixa/espacos; ordena por quantidade desc. */
export function agruparMotivos(itens: Array<{ motivo: string | null | undefined; valor?: number }>): MotivoAgrupado[] {
  const mapa = new Map<string, MotivoAgrupado>()
  for (const it of itens) {
    const bruto = (it.motivo ?? '').trim()
    const rotulo = bruto.length > 0 ? bruto : SEM_MOTIVO
    const chave = rotulo.toLowerCase().replace(/\s+/g, ' ')
    const atual = mapa.get(chave) ?? { motivo: rotulo, quantidade: 0, valor: 0, percentual: 0 }
    atual.quantidade++
    atual.valor += Math.max(0, num(it.valor))
    mapa.set(chave, atual)
  }
  const lista = [...mapa.values()]
  const total = lista.reduce((s, m) => s + m.quantidade, 0)
  for (const m of lista) {
    m.valor = arred2(m.valor)
    m.percentual = total > 0 ? arred2((m.quantidade / total) * 100) : 0
  }
  return lista.sort((a, b) => b.quantidade - a.quantidade || b.valor - a.valor)
}

/** Margem bruta % = (preco - custo) / preco. null quando preco <= 0. */
export function margemBrutaPerc(preco: number, custo: number): number | null {
  if (!Number.isFinite(preco) || preco <= 0) return null
  return arred2(((preco - num(custo)) / preco) * 100)
}

/** Desvio % de real contra orcado. null quando orcado <= 0. Positivo = real acima do orcado. */
export function desvioPerc(orcado: number, real: number): number | null {
  if (!Number.isFinite(orcado) || orcado <= 0) return null
  return arred2(((num(real) - orcado) / orcado) * 100)
}

export type FaixaAtraso = '0-30' | '31-60' | '61-90' | '90+'

export function faixaAtraso(diasAtraso: number): FaixaAtraso {
  if (diasAtraso <= 30) return '0-30'
  if (diasAtraso <= 60) return '31-60'
  if (diasAtraso <= 90) return '61-90'
  return '90+'
}

export interface LinhaRanking {
  chave: string
  rotulo: string
  quantidade: number
  valor: number
}

/** Agrupa itens por chave somando quantidade e valor; ordena por valor desc. */
export function rankingPor<T>(
  itens: T[],
  chaveDe: (i: T) => string | null | undefined,
  rotuloDe: (chave: string) => string,
  valorDe: (i: T) => number,
  limite = 15,
): LinhaRanking[] {
  const mapa = new Map<string, LinhaRanking>()
  for (const it of itens) {
    const chave = chaveDe(it) ?? '__sem__'
    const atual = mapa.get(chave) ?? {
      chave,
      rotulo: chave === '__sem__' ? 'Não informado' : rotuloDe(chave),
      quantidade: 0,
      valor: 0,
    }
    atual.quantidade++
    atual.valor += Math.max(0, num(valorDe(it)))
    mapa.set(chave, atual)
  }
  return [...mapa.values()]
    .map((l) => ({ ...l, valor: arred2(l.valor) }))
    .sort((a, b) => b.valor - a.valor)
    .slice(0, limite)
}

/** Media ponderada pelo peso; ignora entradas sem valor ou sem peso positivo. null se nada. */
export function mediaPonderada(itens: Array<{ valor: number | null | undefined; peso: number }>): number | null {
  let soma = 0
  let pesos = 0
  for (const i of itens) {
    if (i.valor == null || !Number.isFinite(i.valor)) continue
    if (!Number.isFinite(i.peso) || i.peso <= 0) continue
    soma += i.valor * i.peso
    pesos += i.peso
  }
  return pesos > 0 ? arred2(soma / pesos) : null
}

/** Dias inteiros entre duas datas (b - a), nunca negativo. */
export function diasEntre(a: Date, b: Date): number {
  return Math.max(0, Math.floor((b.getTime() - a.getTime()) / 86_400_000))
}
