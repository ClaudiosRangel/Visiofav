/**
 * PCP > Pedidos em Andamento > Variações de produção. Prefixo /api/pcp/pedidos-andamento (rotas /:id/variacoes...).
 *
 * Permissões (menu "pedidos-andamento"): visualizar (ver) e gerenciar-variacao (criar, excluir).
 * A OP da variação é gerada pelo mesmo caminho dos demais itens (/pcp/dados-op/item/:itemId/gerar-op).
 */
import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { moduloGuard } from '../../../middleware/modulo-guard'
import { verificarAcessoMenu } from '../permissoes-pcp.routes'
import { acaoDeAjusteLiberada } from '../ajuste-producao/ajuste-producao.service'
import {
  compararVariacao,
  criarVariacao,
  excluirVariacao,
  listarVariacoes,
  VariacaoProducaoError,
} from './variacao-producao.service'

type Usuario = { id: string; empresaId: string; perfil?: string }

function tratarErro(err: unknown, reply: FastifyReply) {
  if (err instanceof VariacaoProducaoError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof z.ZodError) {
    const msg = err.issues.map((i) => `${i.path.join('.') || 'dados'}: ${i.message}`).join('; ')
    return reply.status(400).send({ message: `Dados inválidos — ${msg}`, code: 'DADOS_INVALIDOS' })
  }
  throw err
}

async function negarVer(u: Usuario, reply: FastifyReply) {
  if (await verificarAcessoMenu(u.empresaId, u.id, u.perfil, 'pedidos-andamento', 'visualizar')) return false
  reply.status(403).send({ message: 'Sem permissão para ver Pedidos em Andamento.', code: 'PERMISSAO_NEGADA' })
  return true
}

async function negarGerenciar(u: Usuario, reply: FastifyReply) {
  if (await acaoDeAjusteLiberada(u.empresaId, u.id, u.perfil, 'gerenciar-variacao')) return false
  reply.status(403).send({ message: 'Sem permissão para criar ou excluir variações de produção.', code: 'PERMISSAO_NEGADA' })
  return true
}

const idPedido = z.object({ id: z.string().uuid() })
const idPedidoItem = z.object({ id: z.string().uuid(), itemId: z.string().uuid() })
const corpoCriar = z.object({
  itemOrigemId: z.string().uuid(),
  quantidade: z.coerce.number().int().positive().max(2_000_000_000),
  siglaAcabado: z.string().max(60).nullable().optional(),
  descricao: z.string().max(200).nullable().optional(),
  observacao: z.string().max(1000).nullable().optional(),
})

export async function variacaoProducaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  app.get('/:id/variacoes', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarVer(user, reply)) return
    try {
      const { id } = idPedido.parse(request.params)
      return await listarVariacoes(user.empresaId, id)
    } catch (e) { return tratarErro(e, reply) }
  })

  app.post('/:id/variacoes', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarGerenciar(user, reply)) return
    try {
      const { id } = idPedido.parse(request.params)
      const body = corpoCriar.parse(request.body)
      const r = await criarVariacao({ empresaId: user.empresaId, usuarioId: user.id, pedidoId: id, ...body })
      return reply.status(201).send(r)
    } catch (e) { return tratarErro(e, reply) }
  })

  app.get('/:id/variacoes/:itemId/comparar', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarVer(user, reply)) return
    try {
      const { id, itemId } = idPedidoItem.parse(request.params)
      return await compararVariacao(user.empresaId, id, itemId)
    } catch (e) { return tratarErro(e, reply) }
  })

  app.delete('/:id/variacoes/:itemId', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarGerenciar(user, reply)) return
    try {
      const { id, itemId } = idPedidoItem.parse(request.params)
      await excluirVariacao(user.empresaId, id, itemId)
      return reply.status(204).send()
    } catch (e) { return tratarErro(e, reply) }
  })
}
