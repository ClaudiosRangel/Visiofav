import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { authenticate } from '../../../middleware/authenticate'
import { moduloGuard } from '../../../middleware/modulo-guard'
import {
  perfilBodySchema,
  listarPerfis,
  obterPerfil,
  criarPerfil,
  atualizarPerfil,
  excluirPerfil,
  vincularPerfilAoFuncionario,
  listarFuncionariosDoPerfil,
  listarOperadores,
  definirCredencialOperador,
  credencialBodySchema,
} from './perfil-operacional.service'

const idParams = z.object({ id: z.string().uuid() })
const funcionarioParams = z.object({ funcionarioId: z.string().uuid() })
const listaQuery = z.object({
  setor: z.enum(['PCP', 'WMS']).optional(),
  status: z.enum(['true', 'false']).optional(),
  busca: z.string().optional(),
})
const vinculoBody = z.object({ perfilId: z.string().uuid().nullable() })

type Usuario = { id: string; empresaId: string }

/** Escrita é restrita a ADMIN/SUPER_ADMIN (mesmo critério de `PATCH /pcp/configuracao`). */
async function exigirAdmin(user: Usuario, reply: FastifyReply): Promise<boolean> {
  const u = await prisma.usuario.findUnique({ where: { id: user.id }, select: { perfil: true } })
  if (!u || !['SUPER_ADMIN', 'ADMIN'].includes(u.perfil)) {
    reply.status(403).send({ message: 'Apenas administradores podem alterar perfis operacionais' })
    return false
  }
  return true
}

/**
 * Cadastro de Perfil Operacional (prefixo `/api/pcp/perfis-operacionais`).
 * Erros `PerfilOperacionalError` carregam `statusCode` e são respondidos pelo handler global.
 * Sempre filtra por `empresaId` do usuário autenticado, explicitamente.
 */
export async function perfilOperacionalRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  app.get('/', async (request) => {
    const user = request.user as Usuario
    const q = listaQuery.parse(request.query)
    return listarPerfis(user.empresaId, {
      setor: q.setor,
      status: q.status === undefined ? undefined : q.status === 'true',
      busca: q.busca,
    })
  })

  app.get('/:id', async (request) => {
    const user = request.user as Usuario
    const { id } = idParams.parse(request.params)
    return obterPerfil(user.empresaId, id)
  })

  app.get('/:id/funcionarios', async (request) => {
    const user = request.user as Usuario
    const { id } = idParams.parse(request.params)
    return listarFuncionariosDoPerfil(user.empresaId, id)
  })

  app.post('/', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await exigirAdmin(user, reply))) return
    const body = perfilBodySchema.parse(request.body)
    return reply.status(201).send(await criarPerfil(user.empresaId, body))
  })

  app.put('/:id', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await exigirAdmin(user, reply))) return
    const { id } = idParams.parse(request.params)
    const body = perfilBodySchema.parse(request.body)
    return atualizarPerfil(user.empresaId, id, body)
  })

  app.delete('/:id', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await exigirAdmin(user, reply))) return
    const { id } = idParams.parse(request.params)
    await excluirPerfil(user.empresaId, id)
    return reply.status(204).send()
  })

  /** Funcionários da empresa com perfil e situação do login (sem senha nem hash). */
  app.get('/funcionarios', async (request) => {
    const user = request.user as Usuario
    return listarOperadores(user.empresaId)
  })

  /** Cria ou redefine o login do operador com senha TEMPORÁRIA (troca obrigatória no primeiro login). */
  app.put('/funcionarios/:funcionarioId/credencial', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await exigirAdmin(user, reply))) return
    const { funcionarioId } = funcionarioParams.parse(request.params)
    const body = credencialBodySchema.parse(request.body)
    return definirCredencialOperador(user.empresaId, funcionarioId, body)
  })

  /** Liga ou desliga (`perfilId: null`) o perfil de um funcionário da mesma empresa. */
  app.put('/funcionarios/:funcionarioId', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await exigirAdmin(user, reply))) return
    const { funcionarioId } = funcionarioParams.parse(request.params)
    const { perfilId } = vinculoBody.parse(request.body)
    await vincularPerfilAoFuncionario(user.empresaId, funcionarioId, perfilId)
    return { message: 'Perfil do funcionário atualizado' }
  })
}
