/**
 * Rotas PCP > Pedidos em Andamento. Prefixo /api/pcp/pedidos-andamento.
 * Acesso por menu do PCP ("pedidos-andamento": visualizar / observar / editar), configurável em
 * PCP > Permissões > Acesso a menus. Sem configuração = liberado (mesmo padrão dos demais menus).
 */
import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { moduloGuard } from '../../../middleware/modulo-guard'
import { verificarAcessoMenu } from '../permissoes-pcp.routes'
import { ehSituacao } from './pedidos-andamento.motor'
import {
  alterarFicha,
  detalharPedidoEmAndamento,
  listarObservacoes,
  listarPedidosEmAndamento,
  PedidosAndamentoError,
  registrarObservacao,
} from './pedidos-andamento.service'

type Usuario = { id: string; empresaId: string; perfil?: string }
const MENU = 'pedidos-andamento'

function tratarErro(err: unknown, reply: FastifyReply) {
  if (err instanceof PedidosAndamentoError) {
    return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  }
  if (err instanceof z.ZodError) {
    return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  }
  throw err
}

async function negar(user: Usuario, acao: 'visualizar' | 'observar' | 'editar', reply: FastifyReply) {
  if (await verificarAcessoMenu(user.empresaId, user.id, user.perfil, MENU, acao)) return false
  reply.status(403).send({ message: 'Sem permissão para esta ação em Pedidos em Andamento.', code: 'PERMISSAO_NEGADA' })
  return true
}

export async function pedidosAndamentoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  app.get('/', async (request, reply) => {
    const user = request.user as Usuario
    if (await negar(user, 'visualizar', reply)) return
    const q = z.object({
      situacao: z.string().optional(),
      operacao: z.enum(['NOVO', 'REPETICAO', 'MOSTRUARIO', 'ALTERACAO']).optional(),
      busca: z.string().max(120).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    }).safeParse(request.query)
    if (!q.success) return reply.status(400).send({ message: 'Parâmetros inválidos.', code: 'DADOS_INVALIDOS' })
    const { situacao, ...resto } = q.data
    if (situacao && !ehSituacao(situacao)) return reply.status(400).send({ message: 'Situação inválida.', code: 'SITUACAO_INVALIDA' })
    return listarPedidosEmAndamento(user.empresaId, { ...resto, situacao: situacao && ehSituacao(situacao) ? situacao : undefined })
  })

  app.get('/:id', async (request, reply) => {
    const user = request.user as Usuario
    if (await negar(user, 'visualizar', reply)) return
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      return await detalharPedidoEmAndamento(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  app.get('/:id/observacoes', async (request, reply) => {
    const user = request.user as Usuario
    if (await negar(user, 'visualizar', reply)) return
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      return await listarObservacoes(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  app.post('/:id/observacoes', async (request, reply) => {
    const user = request.user as Usuario
    if (await negar(user, 'observar', reply)) return
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      const body = z.object({ texto: z.string().min(1).max(1000) }).parse(request.body)
      return reply.status(201).send(await registrarObservacao(user.empresaId, id, user.id, body.texto))
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Alteração de dados (Ficha Master): só com cliente aprovado e OP gerada.
  app.put('/:id/ficha', async (request, reply) => {
    const user = request.user as Usuario
    if (await negar(user, 'editar', reply)) return
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      const body = z.object({
        rascunho: z.any().optional(),
        numeroMatriz: z.string().max(200).nullable().optional(),
        justificativa: z.string().max(1000).nullable().optional(),
      }).parse(request.body)
      return await alterarFicha(user.empresaId, id, user.id, body)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })
}
