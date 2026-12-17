/**
 * Derivados de leitura do Pedido/Proposta (puro, sem Prisma).
 *
 * - Estado terminal vence: pedido CANCELADO/PERDIDO mostra esse status macro e nenhum setor com relógio
 *   correndo, mesmo que a situação interna tenha ficado parada por outro caminho de gravação.
 * - "Conferir cálculo" só vale com o orçamento vinculado CONCLUÍDO (e não recusado) em pedido ativo.
 */

const ESTADOS_TERMINAIS = ['CANCELADO', 'PERDIDO'] as const

export interface PedidoParaDerivar {
  estado: string
  statusMacro?: string | null
  setorResponsavel?: string | null
  responsavelDesde?: Date | null
}

/** Estado terminal prevalece sobre uma situação interna desatualizada. */
export function aplicarEstadoTerminal<T extends PedidoParaDerivar>(p: T): T {
  if (!(ESTADOS_TERMINAIS as readonly string[]).includes(p.estado)) return p
  return { ...p, statusMacro: p.estado, setorResponsavel: null, responsavelDesde: null }
}

export interface PedidoParaConferir {
  estado: string
  orcamentoGraficoId?: string | null
  orcamentoConcluidoEm?: Date | string | null
}

/** O orçamento foi concluído, não foi recusado e o pedido segue ativo. */
export function podeConferirCalculo(p: PedidoParaConferir, statusOrcamento?: string | null): boolean {
  if (!p.orcamentoGraficoId || !p.orcamentoConcluidoEm) return false
  if ((ESTADOS_TERMINAIS as readonly string[]).includes(p.estado)) return false
  return statusOrcamento !== 'RECUSADO'
}
