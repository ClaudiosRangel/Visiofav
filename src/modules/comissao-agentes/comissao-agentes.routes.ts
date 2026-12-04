import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../middleware/authenticate'
import { prisma } from '../../lib/prisma'
import { MOMENTOS_COMISSAO } from './comissao-calculo'
import {
  ComissaoError,
  cancelarFechamento,
  excluirRegraDoAgente,
  extratoDoAgente,
  fecharComissao,
  listarAgentesDoCliente,
  listarRegras,
  reconciliarComissoesDoPedido,
  reprocessarTudo,
  resumoPorAgente,
  salvarAgentesDoCliente,
  salvarRegra,
} from './comissao-agentes.service'

type Usuario = { id: string; empresaId: string }

const regraSchema = z.object({
  momento: z.enum(['PEDIDO_APROVADO', 'FATURAMENTO', 'ENTREGA', 'LIQUIDACAO_PARCELA', 'LIQUIDACAO_TOTAL']),
  percentualAntecipado: z.number().min(0).max(100).default(0),
  incluiIpi: z.boolean().default(false),
  incluiIcmsSt: z.boolean().default(false),
  incluiFrete: z.boolean().default(false),
  incluiSeguroOutras: z.boolean().default(false),
  descontaDesconto: z.boolean().default(true),
  incluiJurosRecebidos: z.boolean().default(false),
  estornaDevolucao: z.boolean().default(true),
  diasPagamento: z.number().int().min(0).max(365).default(10),
  ativo: z.boolean().optional(),
})

const agentesClienteSchema = z.object({
  agentes: z
    .array(
      z.object({
        vendedorId: z.string().uuid(),
        papel: z.string().min(1).max(10),
        linhaProdutoId: z.string().uuid().nullable().optional(),
        percentual: z.number().min(0).max(100).nullable().optional(),
        ativo: z.boolean().optional(),
      }),
    )
    .max(50),
})

const extratoQuery = z.object({
  de: z.coerce.date().optional(),
  ate: z.coerce.date().optional(),
  situacao: z.enum(['ABERTO', 'FECHADO', 'TODOS']).default('TODOS'),
})

async function tratar<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ComissaoError) return reply.status(e.statusCode).send({ message: e.message })
    throw e
  }
}

/** Rotas de comissão de agentes (prefixo /api/comissoes-agentes). empresaId sempre do token. */
export async function comissaoAgentesRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  app.get('/momentos', async () => Object.entries(MOMENTOS_COMISSAO).map(([value, label]) => ({ value, label })))

  // Regras de pagamento
  app.get('/regras', async (request) => listarRegras(prisma, (request.user as Usuario).empresaId))
  app.put('/regras/padrao', async (request, reply) =>
    tratar(reply, () => salvarRegra(prisma, (request.user as Usuario).empresaId, null, regraSchema.parse(request.body))),
  )
  app.put('/regras/agente/:vendedorId', async (request, reply) => {
    const { vendedorId } = z.object({ vendedorId: z.string().uuid() }).parse(request.params)
    return tratar(reply, () => salvarRegra(prisma, (request.user as Usuario).empresaId, vendedorId, regraSchema.parse(request.body)))
  })
  app.delete('/regras/:id', async (request, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    return tratar(reply, () => excluirRegraDoAgente(prisma, (request.user as Usuario).empresaId, id))
  })

  // Agentes do cliente
  app.get('/clientes/:clienteId/agentes', async (request) => {
    const { clienteId } = z.object({ clienteId: z.string().uuid() }).parse(request.params)
    return listarAgentesDoCliente(prisma, (request.user as Usuario).empresaId, clienteId)
  })
  app.put('/clientes/:clienteId/agentes', async (request, reply) => {
    const { clienteId } = z.object({ clienteId: z.string().uuid() }).parse(request.params)
    const { agentes } = agentesClienteSchema.parse(request.body)
    return tratar(reply, () => salvarAgentesDoCliente(prisma, (request.user as Usuario).empresaId, clienteId, agentes))
  })

  // Extrato e fechamento
  app.get('/resumo', async (request) => resumoPorAgente(prisma, (request.user as Usuario).empresaId))
  app.get('/agentes/:vendedorId/extrato', async (request) => {
    const { vendedorId } = z.object({ vendedorId: z.string().uuid() }).parse(request.params)
    return extratoDoAgente(prisma, (request.user as Usuario).empresaId, vendedorId, extratoQuery.parse(request.query))
  })
  app.post('/agentes/:vendedorId/fechar', async (request, reply) => {
    const user = request.user as Usuario
    const { vendedorId } = z.object({ vendedorId: z.string().uuid() }).parse(request.params)
    const body = z.object({ ate: z.coerce.date(), gerarContaPagar: z.boolean().default(true) }).parse(request.body)
    return tratar(reply, async () => reply.status(201).send(await fecharComissao(prisma, user.empresaId, vendedorId, body.ate, user.id, body.gerarContaPagar)))
  })
  app.post('/fechamentos/:id/cancelar', async (request, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    return tratar(reply, () => cancelarFechamento(prisma, (request.user as Usuario).empresaId, id))
  })

  // Reprocessamento (corrige o extrato a partir do estado atual das vendas)
  app.post('/pedidos/:pedidoVendaId/reconciliar', async (request, reply) => {
    const user = request.user as Usuario
    const { pedidoVendaId } = z.object({ pedidoVendaId: z.string().uuid() }).parse(request.params)
    const pedido = await prisma.pedidoVenda.findFirst({ where: { id: pedidoVendaId, empresaId: user.empresaId }, select: { id: true } })
    if (!pedido) return reply.status(404).send({ message: 'Pedido não encontrado' })
    return reconciliarComissoesDoPedido(user.empresaId, pedidoVendaId)
  })
  app.post('/reprocessar', async (request) => reprocessarTudo(prisma, (request.user as Usuario).empresaId))
}
