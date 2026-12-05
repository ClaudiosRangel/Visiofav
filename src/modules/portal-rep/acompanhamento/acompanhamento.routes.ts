/**
 * Rotas de acompanhamento do Portal do Representante (prefixo /acompanhamento).
 *  - GET /acompanhamento          → workflow de cada solicitação (filtros de/ate)
 *  - GET /acompanhamento/estatisticas → enviados, aprovados, rejeitados, motivos, conversão
 * Protegidas por portalRepAuth; sempre filtram por empresaId + vendedorId do token.
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { portalRepAuth } from '../auth/portal-rep-auth.middleware'
import { estatisticasAcompanhamento, listarAcompanhamento } from './acompanhamento.service'

const filtros = z.object({
  de: z.coerce.date().optional(),
  ate: z.coerce.date().optional(),
})

export async function portalRepAcompanhamentoRoutes(app: FastifyInstance) {
  app.get('/', { preHandler: [portalRepAuth] }, async (request, reply) => {
    const parsed = filtros.safeParse(request.query)
    if (!parsed.success) return reply.status(400).send({ message: 'Período inválido.', code: 'DADOS_INVALIDOS' })
    return reply.status(200).send(await listarAcompanhamento(request.portalRepUser, parsed.data))
  })

  app.get('/estatisticas', { preHandler: [portalRepAuth] }, async (request, reply) => {
    const parsed = filtros.safeParse(request.query)
    if (!parsed.success) return reply.status(400).send({ message: 'Período inválido.', code: 'DADOS_INVALIDOS' })
    return reply.status(200).send(await estatisticasAcompanhamento(request.portalRepUser, parsed.data))
  })
}
