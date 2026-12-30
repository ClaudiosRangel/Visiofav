/**
 * Motor PURO da efetivacao do pedido e da proposta direta (spec comercial-efetivacao-liberacao-pedido, fase 1).
 * Sem Prisma e sem relogio.
 *
 * - O Orcamento NAO converte em pedido: so transforma o rascunho em proposta (Pedido/Proposta interna, "direta").
 * - Efetivar acontece no Pedido/Proposta e cria o Pedido de Venda, ainda nao liberado para faturamento.
 * - O percentual de comissao so muda pelo responsavel pelo orcamento, admins ou quem tiver a permissao.
 */
const ESTADOS_ENCERRADOS = ['CANCELADO', 'PERDIDO']

export type CodigoBloqueio =
  | 'SEM_ORCAMENTO'
  | 'PEDIDO_ENCERRADO'
  | 'JA_EFETIVADO'
  | 'ORCAMENTO_RECUSADO'
  | 'ORCAMENTO_NAO_APROVADO'
  | 'ORCAMENTO_NAO_RASCUNHO'
  | 'JA_VINCULADO'
  | 'SEM_CLIENTE'

export type Avaliacao = { ok: true } | { ok: false; code: CodigoBloqueio; motivo: string }

export interface EntradaEfetivar {
  estadoPedido: string
  /** Status do orcamento vinculado; null/undefined = sem orcamento. */
  statusOrcamento: string | null | undefined
}

/** Efetivar exige orcamento vinculado e APROVADO (o cliente aceitou) em pedido ativo e ainda nao efetivado. */
export function avaliarEfetivacao(e: EntradaEfetivar): Avaliacao {
  if (ESTADOS_ENCERRADOS.includes(e.estadoPedido)) {
    return { ok: false, code: 'PEDIDO_ENCERRADO', motivo: 'O pedido esta encerrado (perdido ou cancelado).' }
  }
  if (!e.statusOrcamento) {
    return { ok: false, code: 'SEM_ORCAMENTO', motivo: 'O pedido ainda nao tem orcamento vinculado.' }
  }
  if (e.statusOrcamento === 'CONVERTIDO') {
    return { ok: false, code: 'JA_EFETIVADO', motivo: 'O pedido ja foi efetivado.' }
  }
  if (e.statusOrcamento === 'RECUSADO') {
    return { ok: false, code: 'ORCAMENTO_RECUSADO', motivo: 'O orcamento foi recusado.' }
  }
  if (e.statusOrcamento !== 'APROVADO') {
    return { ok: false, code: 'ORCAMENTO_NAO_APROVADO', motivo: 'O cliente ainda nao aceitou o orcamento.' }
  }
  return { ok: true }
}

export interface EntradaTransformar {
  statusOrcamento: string
  pedidoPropostaId: string | null | undefined
  temCliente: boolean
}

/** So um orcamento RASCUNHO, sem proposta e com cliente vira proposta direta. */
export function avaliarTransformacao(e: EntradaTransformar): Avaliacao {
  if (e.pedidoPropostaId) {
    return { ok: false, code: 'JA_VINCULADO', motivo: 'Este orcamento ja esta ligado a um Pedido/Proposta.' }
  }
  if (e.statusOrcamento !== 'RASCUNHO') {
    return { ok: false, code: 'ORCAMENTO_NAO_RASCUNHO', motivo: 'Somente um orcamento em rascunho pode virar proposta.' }
  }
  if (!e.temCliente) {
    return { ok: false, code: 'SEM_CLIENTE', motivo: 'Informe o cliente do orcamento antes de transformar em proposta.' }
  }
  return { ok: true }
}

export interface EntradaComissao {
  usuarioId: string
  /** Quem fez o orcamento: criador e quem concluiu o calculo. */
  responsaveisIds: Array<string | null | undefined>
  perfil: string | undefined
  /** Permissao `podeAlterarComissao` (supervisores/usuarios autorizados). */
  temPermissao: boolean
}

export function podeAlterarComissao(e: EntradaComissao): boolean {
  if (e.perfil === 'ADMIN' || e.perfil === 'SUPER_ADMIN') return true
  if (e.responsaveisIds.some((id) => !!id && id === e.usuarioId)) return true
  return e.temPermissao
}
