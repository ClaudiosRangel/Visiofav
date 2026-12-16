/**
 * Rotas do Comercial para decidir alterações do representante (prefixo /api/orcamento-grafico).
 *   GET  /alteracoes-rep?status=PENDENTE        lista (todas se sem status)
 *   GET  /alteracoes-rep/total-pendentes        contador
 *   GET  /alteracoes-rep/por-pedido/:id         alterações do Pedido/Proposta
 *   GET  /alteracoes-rep/por-orcamento/:id      alterações do orçamento
 *   GET  /alteracoes-rep/:id/logs               trilha de logs
 *   POST /alteracoes-rep/:id/decidir            { decisao: ACEITAR | RECUSAR, motivo? }
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { authenticate } from '../../../middleware/authenticate'
import { verificarPermissaoComercial } from '../../orcamento-grafico/permissoes-comercial.routes'
import {
  AlteracaoError, alteracoesDoOrcamento, alteracoesDoPedido, decidirAlteracao, listarAlteracoes, logsDaAlteracao, pendentesTotal,
} from './alteracao-solicitacao.service'

type Usuario = { id: string; empresaId: string; perfil?: string; nome?: string }

function tratar(err: unknown, reply: any) {
  if (err instanceof AlteracaoError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof z.ZodError) return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  throw err
}

export async function erpAlteracoesRepRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  async function permitido(user: Usuario, reply: any): Promise<boolean> {
    if (await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial')) return true
    reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
    return false
  }
  const pId = z.object({ id: z.string().uuid() })

  app.get('/alteracoes-rep', async (request, reply) => {
    const user = request.user as Usuario
    try {
      if (!(await permitido(user, reply))) return
      const { status } = z.object({ status: z.enum(['PENDENTE', 'ACEITA', 'RECUSADA', 'CANCELADA']).optional() }).parse(request.query)
      return await listarAlteracoes(user.empresaId, status)
    } catch (e) { return tratar(e, reply) }
  })
  app.get('/alteracoes-rep/total-pendentes', async (request, reply) => {
    const user = request.user as Usuario
    try {
      if (!(await permitido(user, reply))) return
      return { total: await pendentesTotal(user.empresaId) }
    } catch (e) { return tratar(e, reply) }
  })
  app.get('/alteracoes-rep/por-pedido/:id', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = pId.parse(request.params)
      if (!(await permitido(user, reply))) return
      return await alteracoesDoPedido(user.empresaId, id)
    } catch (e) { return tratar(e, reply) }
  })
  app.get('/alteracoes-rep/por-orcamento/:id', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = pId.parse(request.params)
      if (!(await permitido(user, reply))) return
      return await alteracoesDoOrcamento(user.empresaId, id)
    } catch (e) { return tratar(e, reply) }
  })
  app.get('/alteracoes-rep/:id/logs', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = pId.parse(request.params)
      if (!(await permitido(user, reply))) return
      return await logsDaAlteracao(user.empresaId, id)
    } catch (e) { return tratar(e, reply) }
  })
  app.post('/alteracoes-rep/:id/decidir', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = pId.parse(request.params)
      const body = z.object({ decisao: z.enum(['ACEITAR', 'RECUSAR']), motivo: z.string().max(500).optional().nullable() }).parse(request.body)
      if (!(await permitido(user, reply))) return
      const u = await prisma.usuario.findUnique({ where: { id: user.id }, select: { nome: true } })
      return await decidirAlteracao(user.empresaId, id, body.decisao, body.motivo, { id: user.id, nome: u?.nome ?? user.nome ?? 'Comercial' })
    } catch (e) { return tratar(e, reply) }
  })
}
