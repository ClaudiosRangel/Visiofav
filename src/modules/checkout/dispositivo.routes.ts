import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'
import { listarDispositivos, renomearDispositivo, ultimosApontamentosDoDispositivo } from './dispositivo.service'

const idParams = z.object({ id: z.string().uuid() })
const renomearBody = z.object({ nome: z.string().max(100).nullable() })
const limiteQuery = z.object({ limite: z.coerce.number().int().min(1).max(200).default(50) })

/**
 * Dispositivos (aparelhos) que apontaram pelo Checkout — prefixo `/api/pcp/dispositivos`.
 * Só consulta e renomeia: o dispositivo nunca bloqueia acesso. Sempre filtra pela empresa do usuário.
 * Erros `DispositivoError` carregam `statusCode` e são respondidos pelo handler global.
 */
export async function dispositivoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  app.get('/', async (request) => {
    const user = request.user as { empresaId: string }
    return listarDispositivos(user.empresaId)
  })

  app.get('/:id/apontamentos', async (request) => {
    const user = request.user as { empresaId: string }
    const { id } = idParams.parse(request.params)
    const { limite } = limiteQuery.parse(request.query)
    return ultimosApontamentosDoDispositivo(user.empresaId, id, limite)
  })

  app.patch('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const u = await prisma.usuario.findUnique({ where: { id: user.id }, select: { perfil: true } })
    if (!u || !['SUPER_ADMIN', 'ADMIN'].includes(u.perfil)) {
      return reply.status(403).send({ message: 'Apenas administradores podem renomear dispositivos' })
    }
    const { id } = idParams.parse(request.params)
    const { nome } = renomearBody.parse(request.body)
    return renomearDispositivo(user.empresaId, id, nome)
  })
}
