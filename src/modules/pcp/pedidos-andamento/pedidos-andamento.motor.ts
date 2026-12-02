/**
 * Regras PURAS do menu PCP > Pedidos em Andamento (sem Prisma/IO).
 *
 * Mostra ao PCP em que ponto exato cada pedido com orçamento concluído está: com o comercial,
 * na pré-impressão, aguardando o cliente, aprovado, com OP gerada etc. A ordem das etapas pode
 * mudar no Fluxo de Operação; a situação é derivada do que já aconteceu, não da posição na lista.
 */
export const SITUACOES_ANDAMENTO = [
  'NO_COMERCIAL',
  'EM_ORCAMENTO',
  'NA_PRE_IMPRESSAO',
  'AGUARDANDO_CLIENTE',
  'APROVADO_CLIENTE',
  'AGUARDANDO_OP',
  'OP_GERADA',
  'PRODUCAO_CONCLUIDA',
  'EM_FATURAMENTO',
  'CONCLUIDO',
  'ENCERRADO',
] as const
export type SituacaoAndamento = (typeof SITUACOES_ANDAMENTO)[number]

export const ROTULO_SITUACAO: Record<SituacaoAndamento, string> = {
  NO_COMERCIAL: 'No Comercial',
  EM_ORCAMENTO: 'Em Orçamento',
  NA_PRE_IMPRESSAO: 'Na Pré-impressão',
  AGUARDANDO_CLIENTE: 'Aguardando aprovação do cliente',
  APROVADO_CLIENTE: 'Aprovado pelo cliente',
  AGUARDANDO_OP: 'Aguardando geração da OP',
  OP_GERADA: 'OP gerada',
  PRODUCAO_CONCLUIDA: 'Produção concluída',
  EM_FATURAMENTO: 'Em faturamento',
  CONCLUIDO: 'Concluído',
  ENCERRADO: 'Cancelado / perdido',
}

export function ehSituacao(v: unknown): v is SituacaoAndamento {
  return typeof v === 'string' && (SITUACOES_ANDAMENTO as readonly string[]).includes(v)
}

export interface EntradaSituacao {
  /** PedidoProposta.etapaFluxo (null = ainda não iniciado). */
  etapaFluxo: string | null
  /** PedidoProposta.estado (legado): CANCELADO / PERDIDO encerram. */
  estado: string
  /** Existe link de aprovação PENDENTE e não expirado. */
  linkPendente: boolean
  /** O cliente aprovou o orçamento (orçamento APROVADO ou pedido de venda gerado). */
  clienteAprovou: boolean
  /** Existe ao menos uma OP (não cancelada) do pedido. */
  opGerada: boolean
  /** Todas as OPs (não canceladas) estão concluídas. */
  opsConcluidas: boolean
}

/** Situação exata do pedido para o PCP. A mais avançada que já ocorreu vence. */
export function derivarSituacao(e: EntradaSituacao): SituacaoAndamento {
  if (e.estado === 'CANCELADO' || e.estado === 'PERDIDO') return 'ENCERRADO'
  if (e.etapaFluxo === 'CONCLUIDO') return 'CONCLUIDO'
  if (e.etapaFluxo === 'FATURAMENTO') return 'EM_FATURAMENTO'
  if (e.opGerada && e.opsConcluidas) return 'PRODUCAO_CONCLUIDA'
  if (e.opGerada) return 'OP_GERADA'
  if (e.etapaFluxo === 'OP_PCP') return e.clienteAprovou ? 'AGUARDANDO_OP' : 'AGUARDANDO_CLIENTE'
  if (e.clienteAprovou) return 'APROVADO_CLIENTE'
  if (e.linkPendente) return 'AGUARDANDO_CLIENTE'
  if (e.etapaFluxo === 'PRE_IMPRESSAO') return 'NA_PRE_IMPRESSAO'
  if (e.etapaFluxo === 'ORCAMENTO') return 'EM_ORCAMENTO'
  return 'NO_COMERCIAL'
}

/**
 * O PCP só altera dados do pedido depois da aprovação do cliente E da geração da OP.
 * Antes disso, só lê e registra observações.
 */
export function podeAlterarDados(e: Pick<EntradaSituacao, 'clienteAprovou' | 'opGerada'>): boolean {
  return e.clienteAprovou && e.opGerada
}
