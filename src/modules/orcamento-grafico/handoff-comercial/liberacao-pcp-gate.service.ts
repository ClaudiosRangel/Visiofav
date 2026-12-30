/**
 * A OP so e gerada depois que o Comercial libera o pedido para o PCP (Pedido/Proposta).
 * Usado pelas telas que geram OP: PCP > Pedidos em Andamento ("Gerar OP") e o orcamento ("Emitir OP").
 *
 * O item pode ser do orcamento do pedido ou uma variacao de producao (orcamento escondido, ligada ao
 * pedido por `item_variacao_producao`). empresaId EXPLICITO.
 */
import { prisma } from '../../../lib/prisma'

export class LiberacaoPcpPendenteError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'LiberacaoPcpPendenteError'
  }
}

/** Pedido/Proposta do item (orcamento do pedido ou variacao). null = item sem Pedido/Proposta. */
export async function pedidoPropostaDoItem(empresaId: string, itemId: string) {
  const variacao = await prisma.itemVariacaoProducao.findFirst({
    where: { itemId, empresaId },
    select: { pedidoPropostaId: true },
  })
  let pedidoId: string | null = variacao?.pedidoPropostaId ?? null
  if (!pedidoId) {
    const item = await prisma.itemOrcamentoGrafico.findFirst({ where: { id: itemId, empresaId }, select: { orcamentoId: true } })
    if (!item) return null
    const orc = await prisma.orcamentoGrafico.findFirst({ where: { id: item.orcamentoId, empresaId }, select: { id: true, pedidoPropostaId: true } })
    if (!orc) return null
    if (orc.pedidoPropostaId) pedidoId = orc.pedidoPropostaId
    else {
      const p = await prisma.pedidoProposta.findFirst({ where: { empresaId, orcamentoGraficoId: orc.id }, select: { id: true } })
      pedidoId = p?.id ?? null
    }
  }
  if (!pedidoId) return null
  return prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { id: true, numero: true, liberadoPcpEm: true },
  })
}

export async function exigirLiberacaoPcp(empresaId: string, itemId: string): Promise<void> {
  const pedido = await pedidoPropostaDoItem(empresaId, itemId)
  if (!pedido) {
    throw new LiberacaoPcpPendenteError(
      409,
      'A OP só é gerada a partir de um Pedido/Proposta liberado para o PCP. Transforme o orçamento em proposta e libere pelo Comercial.',
      'SEM_PEDIDO_PROPOSTA',
    )
  }
  if (!pedido.liberadoPcpEm) {
    throw new LiberacaoPcpPendenteError(
      409,
      `O Pedido/Proposta nº ${pedido.numero} ainda não foi liberado para o PCP. A liberação é feita pelo Comercial, em Pedidos/Propostas.`,
      'PCP_NAO_LIBERADO',
    )
  }
}
