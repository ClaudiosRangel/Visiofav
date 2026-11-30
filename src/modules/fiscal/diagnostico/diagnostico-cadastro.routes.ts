/** GET /api/fiscal/diagnostico-cadastro — pendências do cadastro que impedem ou alteram a emissão da NF-e. */
import type { FastifyInstance } from 'fastify'
import { diagnosticoCadastro } from './diagnostico-cadastro.service'

export async function diagnosticoCadastroRoutes(app: FastifyInstance) {
  app.get('/', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    return diagnosticoCadastro(user.empresaId)
  })
}
