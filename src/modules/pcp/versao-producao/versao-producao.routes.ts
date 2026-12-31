/**
 * PCP > Pedidos em Andamento > Orçamento em modo produção. Prefixo /api/pcp/pedidos-andamento.
 *   GET  /:id/modo-producao                     situação (itens, custo orçado × produção, OP)
 *   POST /:id/modo-producao                     abre o modo produção (cria as versões que faltam)
 *   POST /:id/modo-producao/:itemId/voltar      descarta a versão do item (volta ao orçado)
 * Permissões do menu "pedidos-andamento": visualizar, ajustar-producao (abrir) e reverter-producao (voltar).
 */
import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { moduloGuard } from '../../../middleware/modulo-guard'
import { verificarAcessoMenu } from '../permissoes-pcp.routes'
import { acaoDeAjusteLiberada } from '../ajuste-producao/ajuste-producao.service'
import { abrirModoProducao, modoProducaoDoOrcamento, resumoModoProducao, voltarAoOrcado, VersaoProducaoError } from './versao-producao.service'

type Usuario = { id: string; empresaId: string; perfil?: string }

function tratarErro(err: unknown, reply: FastifyReply) {
  if (err instanceof VersaoProducaoError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof z.ZodError) return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  throw err
}

export async function versaoProducaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  app.get('/:id/modo-producao', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await verificarAcessoMenu(user.empresaId, user.id, user.perfil, 'pedidos-andamento', 'visualizar'))) {
      return reply.status(403).send({ message: 'Sem permissão para ver Pedidos em Andamento.', code: 'PERMISSAO_NEGADA' })
    }
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      return await resumoModoProducao(user.empresaId, id)
    } catch (e) { return tratarErro(e, reply) }
  })

  app.post('/:id/modo-producao', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await acaoDeAjusteLiberada(user.empresaId, user.id, user.perfil, 'ajustar-producao'))) {
      return reply.status(403).send({ message: 'Sem permissão para ajustar a produção.', code: 'PERMISSAO_NEGADA' })
    }
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      return await abrirModoProducao(user.empresaId, id, user.id)
    } catch (e) { return tratarErro(e, reply) }
  })

  // Faixa "MODO PRODUÇÃO" das telas do orçamento: diz se o orçamento é de produção e de qual pedido.
  app.get('/orcamento/:orcamentoId/modo-producao', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { orcamentoId } = z.object({ orcamentoId: z.string().uuid() }).parse(request.params)
      return await modoProducaoDoOrcamento(user.empresaId, orcamentoId)
    } catch (e) { return tratarErro(e, reply) }
  })

  app.post('/:id/modo-producao/:itemId/voltar', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await acaoDeAjusteLiberada(user.empresaId, user.id, user.perfil, 'reverter-producao'))) {
      return reply.status(403).send({ message: 'Sem permissão para voltar ao orçado.', code: 'PERMISSAO_NEGADA' })
    }
    try {
      const { id, itemId } = z.object({ id: z.string().uuid(), itemId: z.string().uuid() }).parse(request.params)
      return await voltarAoOrcado(user.empresaId, id, itemId, user.id)
    } catch (e) { return tratarErro(e, reply) }
  })
}
