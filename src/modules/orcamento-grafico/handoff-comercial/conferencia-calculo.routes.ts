/**
 * Rotas da conferencia do calculo e do PIN de aprovacao (spec comercial-conferencia-calculo).
 *
 * - `conferenciaCalculoRoutes`: registrado em `/api/orcamento-grafico/comercial` (fora do plugin do
 *   orcamento, cujo hook bloqueia escrita por setor enquanto o pedido esta na etapa do Comercial).
 * - `pinAprovacaoRoutes`: registrado em `/api/usuarios` (cadastro do PIN pelo proprio usuario ou pelo ADMIN).
 */
import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { authenticate } from '../../../middleware/authenticate'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import {
  ConferenciaCalculoError,
  LOCAL_CADASTRO_PIN,
  conferirCalculo,
  definirPinAprovacao,
  obterConferenciaDoOrcamento,
  removerPinAprovacao,
  senhaDoUsuarioConfere,
  solicitarConferencia,
  usuarioTemPinAprovacao,
} from './conferencia-calculo.service'

type UsuarioToken = { id: string; empresaId: string; perfil?: string }

function tratarErro(err: unknown, reply: FastifyReply) {
  if (err instanceof ConferenciaCalculoError) {
    return reply.status(err.statusCode).send({ message: err.message, error: err.message, code: err.code })
  }
  throw err
}

export async function conferenciaCalculoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // Situacao da conferencia do orcamento + o que o usuario logado pode fazer.
  app.get('/orcamentos/:id/conferencia-calculo', async (request, reply) => {
    const user = request.user as UsuarioToken
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await obterConferenciaDoOrcamento(user.empresaId, id, user)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // O orcamentista confere o calculo assinando com o PIN de aprovacao.
  app.post('/orcamentos/:id/conferencia-calculo/conferir', async (request, reply) => {
    const user = request.user as UsuarioToken
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ pin: z.string().max(20) }).parse(request.body)
    try {
      return await conferirCalculo(user.empresaId, id, user, body.pin)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // O Comercial, com o aceite do cliente, pede a conferencia do calculo.
  app.post('/pedidos-proposta/:id/conferencia-calculo/solicitar', async (request, reply) => {
    const user = request.user as UsuarioToken
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeConcluirEtapas'))) {
      return reply.status(403).send({ message: 'Sem permissao para pedir a conferencia do calculo.', code: 'PERMISSAO_NEGADA' })
    }
    try {
      return await solicitarConferencia(user.empresaId, id, user.id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })
}

async function usuarioDaEmpresa(usuarioId: string, empresaId: string): Promise<boolean> {
  const v = await prisma.usuarioEmpresa.findUnique({
    where: { usuarioId_empresaId: { usuarioId, empresaId } },
    select: { usuarioId: true },
  })
  return !!v
}

export async function pinAprovacaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // O proprio usuario consulta se ja tem PIN e onde cadastrar.
  app.get('/me/pin-aprovacao', async (request) => {
    const user = request.user as UsuarioToken
    return { definido: await usuarioTemPinAprovacao(user.id), local: LOCAL_CADASTRO_PIN }
  })

  // O proprio usuario cria/troca o PIN (confirmando a senha de login).
  app.put('/me/pin-aprovacao', async (request, reply) => {
    const user = request.user as UsuarioToken
    const body = z.object({ senhaAtual: z.string().min(1).max(200), pin: z.string().max(20) }).parse(request.body)
    if (!(await senhaDoUsuarioConfere(user.id, body.senhaAtual))) {
      return reply.status(401).send({ message: 'Senha incorreta.', code: 'SENHA_INVALIDA' })
    }
    try {
      await definirPinAprovacao(user.id, body.pin)
      return { ok: true }
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ADMIN define/remove o PIN de um usuario da propria empresa.
  app.get('/:id/pin-aprovacao', async (request, reply) => {
    const user = request.user as UsuarioToken
    if (!['ADMIN', 'SUPER_ADMIN'].includes(user.perfil ?? '')) {
      return reply.status(403).send({ message: 'Apenas administradores.', code: 'PERMISSAO_NEGADA' })
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await usuarioDaEmpresa(id, user.empresaId))) return reply.status(404).send({ message: 'Usuario nao encontrado.' })
    return { definido: await usuarioTemPinAprovacao(id) }
  })

  app.put('/:id/pin-aprovacao', async (request, reply) => {
    const user = request.user as UsuarioToken
    if (!['ADMIN', 'SUPER_ADMIN'].includes(user.perfil ?? '')) {
      return reply.status(403).send({ message: 'Apenas administradores.', code: 'PERMISSAO_NEGADA' })
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ pin: z.string().max(20) }).parse(request.body)
    if (!(await usuarioDaEmpresa(id, user.empresaId))) return reply.status(404).send({ message: 'Usuario nao encontrado.' })
    try {
      await definirPinAprovacao(id, body.pin)
      return { ok: true }
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  app.delete('/:id/pin-aprovacao', async (request, reply) => {
    const user = request.user as UsuarioToken
    if (!['ADMIN', 'SUPER_ADMIN'].includes(user.perfil ?? '')) {
      return reply.status(403).send({ message: 'Apenas administradores.', code: 'PERMISSAO_NEGADA' })
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await usuarioDaEmpresa(id, user.empresaId))) return reply.status(404).send({ message: 'Usuario nao encontrado.' })
    await removerPinAprovacao(id)
    return { ok: true }
  })
}
