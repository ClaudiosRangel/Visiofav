/**
 * Rotas da efetivacao do pedido e da proposta direta (spec comercial-efetivacao-liberacao-pedido, fase 1).
 * Registradas em `/api/orcamento-grafico`.
 */
import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { guardaSetorPedido } from '../fluxo-operacao/fluxo-guard'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import { PedidoPropostaError } from '../pedido-proposta/pedido-proposta-estado.service'
import { ConversaoError } from './converter-orcamento.service'
import {
  EfetivacaoError,
  efetivarPedidoDeProposta,
  pedidoVendaDoPedidoProposta,
  propostaDoOrcamento,
  transformarOrcamentoEmProposta,
} from './efetivacao.service'

type UsuarioToken = { id: string; empresaId: string; perfil?: string }

function tratarErro(err: unknown, reply: FastifyReply) {
  if (err instanceof EfetivacaoError || err instanceof ConversaoError || err instanceof PedidoPropostaError) {
    const code = (err as { code?: string }).code
    return reply.status(err.statusCode).send({ message: err.message, error: err.message, code })
  }
  throw err
}

export async function efetivacaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // Pedido de Venda ligado ao Pedido/Proposta (numero e situacao), quando ja efetivado.
  app.get('/pedidos-proposta/:id/pedido-venda', async (request) => {
    const user = request.user as UsuarioToken
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    return { pedidoVenda: await pedidoVendaDoPedidoProposta(user.empresaId, id) }
  })

  // Efetivar: cria o Pedido de Venda (nao liberado para faturamento) a partir do orcamento aprovado.
  app.post('/pedidos-proposta/:id/efetivar', { preHandler: guardaSetorPedido('COMERCIAL') }, async (request, reply) => {
    const user = request.user as UsuarioToken
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      descontoPercent: z.coerce.number().min(0).max(100).optional(),
      gateAprovado: z.boolean().optional(),
    }).parse(request.body ?? {})
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeConverterPedido'))) {
      return reply.status(403).send({ message: 'Sem permissao para efetivar o pedido.', code: 'PERMISSAO_NEGADA' })
    }
    if ((body.descontoPercent ?? 0) > 0 && !(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeAplicarDesconto'))) {
      return reply.status(403).send({ message: 'Sem permissao para aplicar desconto.', code: 'PERMISSAO_NEGADA' })
    }
    try {
      return await efetivarPedidoDeProposta(user.empresaId, id, user.id, {
        descontoPercent: body.descontoPercent,
        gateAprovado: body.gateAprovado,
      })
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Proposta ligada ao orcamento (ou null).
  app.get('/comercial/orcamentos/:id/proposta', async (request) => {
    const user = request.user as UsuarioToken
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    return { proposta: await propostaDoOrcamento(user.empresaId, id) }
  })

  // Orcamento em rascunho -> proposta direta (Pedido/Proposta interno), com o responsavel escolhido.
  app.post('/comercial/orcamentos/:id/transformar-em-proposta', async (request, reply) => {
    const user = request.user as UsuarioToken
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z
      .object({ vendedorId: z.string().uuid().nullable().optional(), representanteId: z.string().uuid().nullable().optional() })
      .parse(request.body ?? {})
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissao para transformar o orcamento em proposta.', code: 'PERMISSAO_NEGADA' })
    }
    try {
      return await transformarOrcamentoEmProposta(user.empresaId, id, user.id, {
        vendedorId: body.vendedorId ?? null,
        representanteId: body.representanteId ?? null,
      })
    } catch (err) {
      return tratarErro(err, reply)
    }
  })
}
