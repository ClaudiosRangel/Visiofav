/**
 * Chat representante x Comercial.
 *  Portal (portalRepAuth, prefixo /acompanhamento): GET/POST /:solicitacaoId/mensagens
 *  ERP (authenticate, prefixo /api/orcamento-grafico): GET/POST /pedidos-proposta/:id/mensagens-rep
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { verificarPermissaoComercial } from '../../orcamento-grafico/permissoes-comercial.routes'
import { portalRepAuth } from '../auth/portal-rep-auth.middleware'
import {
  MensagemError, enviarDoComercial, enviarDoRepresentante, listarMensagens, listarMensagensDoRepresentante, solicitacaoDoPedido,
} from './mensagens.service'

function tratar(err: unknown, reply: any) {
  if (err instanceof MensagemError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof z.ZodError) return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  throw err
}

const corpo = z.object({ texto: z.string().max(4000) })

export async function portalRepMensagensRoutes(app: FastifyInstance) {
  app.get('/:solicitacaoId/mensagens', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { solicitacaoId } = z.object({ solicitacaoId: z.string().uuid() }).parse(request.params)
      const { empresaId, vendedorId } = request.portalRepUser
      return await listarMensagensDoRepresentante(empresaId, vendedorId, solicitacaoId)
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/:solicitacaoId/mensagens', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { solicitacaoId } = z.object({ solicitacaoId: z.string().uuid() }).parse(request.params)
      const { texto } = corpo.parse(request.body)
      const u = request.portalRepUser
      return reply.status(201).send(await enviarDoRepresentante(u.empresaId, u.vendedorId, solicitacaoId, 'Representante', texto))
    } catch (e) { return tratar(e, reply) }
  })
}

type Usuario = { id: string; empresaId: string; perfil?: string; nome?: string }

export async function erpMensagensRepRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  app.get('/pedidos-proposta/:id/mensagens-rep', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      return await listarMensagens(user.empresaId, await solicitacaoDoPedido(user.empresaId, id))
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/pedidos-proposta/:id/mensagens-rep', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      const { texto } = corpo.parse(request.body)
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      const solicitacaoId = await solicitacaoDoPedido(user.empresaId, id)
      return reply.status(201).send(await enviarDoComercial(user.empresaId, solicitacaoId, user.nome ?? 'Comercial', texto))
    } catch (e) { return tratar(e, reply) }
  })
}
