/**
 * Cancelamento pelo representante.
 * - PENDENTE, EM_ORCAMENTO e PRECIFICADA: a solicitação é cancelada, o Pedido/Proposta espelhado vai para
 *   CANCELADO (com o motivo) e o Comercial é avisado no Orçamento e no Pedido/Proposta.
 * - CONVERTIDA (cliente já aprovou, pedido gerado): não cancela sozinho; registra um PEDIDO DE CANCELAMENTO
 *   que o Comercial analisa (o pedido pode já estar em produção).
 * Isolamento: empresa + vendedor do token.
 */
import { prisma } from '../../../lib/prisma'
import { PortalRepUser } from '../auth/portal-rep-auth.middleware'
import { criarNotificacaoComercial } from '../../orcamento-grafico/handoff-comercial/notificacao-comercial.service'

export const STATUS_CANCELAVEIS = ['PENDENTE', 'EM_ORCAMENTO', 'PRECIFICADA'] as const

export type ResultadoCancelamento =
  | { resultado: 'CANCELADA' }
  | { resultado: 'CANCELAMENTO_SOLICITADO' }

export function validarMotivo(motivo: string | null | undefined): string {
  const m = (motivo ?? '').trim()
  if (m.length < 5) throw { statusCode: 400, message: 'Informe o motivo do cancelamento (mínimo 5 caracteres).', code: 'MOTIVO_OBRIGATORIO' }
  return m.slice(0, 500)
}

export async function cancelarSolicitacaoRep(
  id: string,
  motivoBruto: string | null | undefined,
  user: PortalRepUser,
  ip?: string,
): Promise<ResultadoCancelamento> {
  const { empresaId, vendedorId, representanteId } = user
  const motivo = validarMotivo(motivoBruto)
  const sol = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { id, empresaId, vendedorId },
    select: { id: true, status: true, clienteNome: true, orcamentoGraficoId: true },
  })
  if (!sol) throw { statusCode: 404, message: 'Solicitação não encontrada' }

  const cancelavel = (STATUS_CANCELAVEIS as readonly string[]).includes(sol.status)
  if (!cancelavel && sol.status !== 'CONVERTIDA') {
    throw { statusCode: 409, message: 'Esta solicitação já está encerrada.', code: 'STATUS_INVALIDO' }
  }

  const pedido = await prisma.pedidoProposta.findFirst({
    where: { empresaId, representanteId, observacoes: { contains: id } },
    select: { id: true, numero: true, estado: true },
  })
  let numeroOrc: number | null = null
  if (sol.orcamentoGraficoId) {
    const o = await prisma.orcamentoGrafico.findFirst({ where: { id: sol.orcamentoGraficoId, empresaId }, select: { numero: true } })
    numeroOrc = o?.numero ?? null
  }
  const cliente = sol.clienteNome ? ` (${sol.clienteNome})` : ''

  if (cancelavel) {
    // Condição no where evita corrida com a aprovação/avanço de status.
    const r = await prisma.solicitacaoOrcamentoRep.updateMany({
      where: { id: sol.id, empresaId, vendedorId, status: sol.status },
      data: { status: 'CANCELADA', motivoRecusa: `Cancelado pelo representante: ${motivo}` },
    })
    if (r.count === 0) throw { statusCode: 409, message: 'O status mudou. Atualize a tela e tente novamente.', code: 'STATUS_MUDOU' }
    if (pedido && !['ACEITO', 'PERDIDO', 'CANCELADO'].includes(pedido.estado)) {
      await prisma.pedidoProposta.updateMany({
        where: { id: pedido.id, empresaId },
        data: { estado: 'CANCELADO', motivo: `Cancelado pelo representante: ${motivo}` } as never,
      })
    }
  }

  const titulo = cancelavel ? 'cancelado pelo representante' : 'cancelamento solicitado pelo representante'
  const msg = cancelavel ? `Motivo: ${motivo}` : `O cliente já aprovou e o pedido foi gerado. Motivo: ${motivo}. Verifique se já está em produção antes de cancelar.`
  try {
    await criarNotificacaoComercial({
      empresaId,
      tipo: cancelavel ? 'SOLICITACAO_CANCELADA_ORCAMENTO' : 'CANCELAMENTO_SOLICITADO_ORCAMENTO',
      titulo: `Orçamento ${titulo}${numeroOrc ? ` · nº ${numeroOrc}` : ''}${cliente}`,
      mensagem: msg.slice(0, 1000),
      referenciaTipo: sol.orcamentoGraficoId ? 'ORCAMENTO_GRAFICO' : 'SOLICITACAO_REP',
      referenciaId: sol.orcamentoGraficoId ?? sol.id,
    })
    await criarNotificacaoComercial({
      empresaId,
      tipo: cancelavel ? 'SOLICITACAO_CANCELADA_PEDIDO' : 'CANCELAMENTO_SOLICITADO_PEDIDO',
      titulo: `Pedido/Proposta ${titulo}${pedido ? ` · nº ${pedido.numero}` : ''}${cliente}`,
      mensagem: msg.slice(0, 1000),
      referenciaTipo: pedido ? 'PEDIDO_PROPOSTA' : 'SOLICITACAO_REP',
      referenciaId: pedido?.id ?? sol.id,
    })
  } catch (e) {
    console.error('[portal-rep] aviso de cancelamento ao Comercial falhou (ignorado):', (e as Error)?.message)
  }

  await prisma.logAuditoriaRep.create({
    data: {
      empresaId,
      representanteId,
      acao: cancelavel ? 'SOLICITACAO_CANCELADA' : 'CANCELAMENTO_SOLICITADO',
      detalhes: `Solicitação ${id}: ${motivo}`.slice(0, 1000),
      ip: ip || null,
    },
  })
  return { resultado: cancelavel ? 'CANCELADA' : 'CANCELAMENTO_SOLICITADO' }
}
