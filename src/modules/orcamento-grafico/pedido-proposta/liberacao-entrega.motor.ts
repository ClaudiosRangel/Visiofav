/**
 * Liberação por entrega (Pedido/Proposta > Liberar). Funções PURAS.
 *
 * O Comercial libera a programação de entrega para o PCP (gera/amplia a OP) e para o Faturamento
 * (autoriza faturar), toda de uma vez ou só as entregas escolhidas. Cada entrega (data ou mês, e a
 * variação quando houver) tem um saldo por destino: programado − já liberado.
 */
import type { EntregaProgramada } from './entrega-pedido'

export type DestinoLiberacao = 'PCP' | 'FATURAMENTO'
export const DESTINOS: readonly DestinoLiberacao[] = ['PCP', 'FATURAMENTO']

export interface LiberacaoGravada {
  destino: string
  data: string
  porMes: boolean
  sigla: string | null
  descricao: string | null
  quantidade: number
}

export interface LinhaSaldo {
  chave: string
  data: string
  porMes: boolean
  variacao: { sigla: string; descricao: string } | null
  programado: number
  liberadoPcp: number
  liberadoFaturamento: number
  saldoPcp: number
  saldoFaturamento: number
}

export interface Selecao { chave: string; quantidade?: number }

export class LiberacaoEntregaError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'LiberacaoEntregaError'
  }
}

/** Chave da entrega: data + modo + variação (Sigla, ou a descrição quando não há Sigla). */
export function chaveEntrega(e: { data: string; porMes?: boolean | null; sigla?: string | null; descricao?: string | null }): string {
  const v = (e.sigla || e.descricao || '').trim().toUpperCase()
  return `${e.data}|${e.porMes ? 'M' : 'D'}|${v}`
}

const chaveDaProgramada = (e: EntregaProgramada) =>
  chaveEntrega({ data: e.data, porMes: e.porMes, sigla: e.variacao?.sigla, descricao: e.variacao?.descricao })

/** Saldo de cada entrega programada por destino. Liberações de entregas que saíram da programação são ignoradas. */
export function saldoPorEntrega(programadas: EntregaProgramada[], liberacoes: LiberacaoGravada[]): LinhaSaldo[] {
  const lib = new Map<string, { PCP: number; FATURAMENTO: number }>()
  for (const l of liberacoes) {
    const k = chaveEntrega(l)
    const a = lib.get(k) ?? { PCP: 0, FATURAMENTO: 0 }
    if (l.destino === 'PCP' || l.destino === 'FATURAMENTO') a[l.destino] += Number(l.quantidade) || 0
    lib.set(k, a)
  }
  return programadas.map((e) => {
    const chave = chaveDaProgramada(e)
    const a = lib.get(chave) ?? { PCP: 0, FATURAMENTO: 0 }
    return {
      chave,
      data: e.data,
      porMes: !!e.porMes,
      variacao: e.variacao ? { sigla: e.variacao.sigla, descricao: e.variacao.descricao } : null,
      programado: e.quantidade,
      liberadoPcp: a.PCP,
      liberadoFaturamento: a.FATURAMENTO,
      saldoPcp: Math.max(0, e.quantidade - a.PCP),
      saldoFaturamento: Math.max(0, e.quantidade - a.FATURAMENTO),
    }
  })
}

/**
 * Resolve a seleção do Comercial contra o saldo do destino. `todas` = todas as entregas com saldo.
 * Quantidade omitida = o saldo inteiro da entrega. Nunca libera além do saldo.
 */
export function resolverSelecao(
  linhas: LinhaSaldo[],
  destino: DestinoLiberacao,
  pedido: { todas?: boolean; entregas?: Selecao[] },
): Array<LinhaSaldo & { quantidade: number }> {
  const saldo = (l: LinhaSaldo) => (destino === 'PCP' ? l.saldoPcp : l.saldoFaturamento)
  if (pedido.todas) {
    const r = linhas.filter((l) => saldo(l) > 0).map((l) => ({ ...l, quantidade: saldo(l) }))
    if (!r.length) throw new LiberacaoEntregaError(409, 'Não há saldo para liberar: toda a programação já foi liberada.', 'SEM_SALDO')
    return r
  }
  const sel = pedido.entregas ?? []
  if (!sel.length) throw new LiberacaoEntregaError(400, 'Escolha ao menos uma entrega para liberar.', 'SELECAO_VAZIA')
  const porChave = new Map(linhas.map((l) => [l.chave, l]))
  const vistos = new Set<string>()
  const r: Array<LinhaSaldo & { quantidade: number }> = []
  for (const s of sel) {
    if (vistos.has(s.chave)) continue
    vistos.add(s.chave)
    const l = porChave.get(s.chave)
    if (!l) throw new LiberacaoEntregaError(400, 'Uma das entregas escolhidas não existe mais na programação. Atualize a tela.', 'ENTREGA_INEXISTENTE')
    const q = s.quantidade == null ? saldo(l) : Math.round(s.quantidade)
    if (!(q > 0)) continue
    if (q > saldo(l)) {
      throw new LiberacaoEntregaError(409, `A entrega de ${l.data}${l.variacao ? ` (${l.variacao.descricao || l.variacao.sigla})` : ''} tem saldo de ${saldo(l)}.`, 'ACIMA_DO_SALDO')
    }
    r.push({ ...l, quantidade: q })
  }
  if (!r.length) throw new LiberacaoEntregaError(400, 'Escolha ao menos uma entrega com quantidade para liberar.', 'SELECAO_VAZIA')
  return r
}

/** Entregas da OP: soma por data (a variação não muda a data de entrega da OP). */
export function entregasParaOp(liberadas: Array<{ data: string; quantidade: number }>): Array<{ data: string; quantidade: number }> {
  const m = new Map<string, number>()
  for (const l of liberadas) m.set(l.data, (m.get(l.data) ?? 0) + l.quantidade)
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([data, quantidade]) => ({ data, quantidade }))
}
