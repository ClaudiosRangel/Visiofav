import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { checkoutLoginAuth, checkoutLoginAuthTrocaSenha, validarOperadorLogin } from './checkout-login-auth'
import {
  ClaimsOperador,
  loginOperador,
  registrarLogout,
  trocarSenhaOperador,
} from './login-operador.service'
import { resolverMaquinasDoPerfil } from '../pcp/perfil-operacional/perfil-operacional.service'
import { lerInfoDispositivo, registrarDispositivo } from './dispositivo.service'

const EXPIRACAO_TOKEN = '12h'

const loginBodySchema = z.object({
  email: z.string().trim().min(1, 'Informe o usuário').max(200),
  senha: z.string().min(1, 'Informe a senha').max(200),
})
const trocarSenhaBodySchema = z.object({
  senhaAtual: z.string().max(200).optional(),
  novaSenha: z.string().min(1).max(200),
})

/** Reconstrói as claims a partir do payload JWT já verificado pelo middleware. */
function claimsDoToken(payload: Record<string, unknown>): ClaimsOperador {
  return {
    scope: 'CHECKOUT_LOGIN',
    usuarioId: payload.usuarioId as string,
    empresaId: payload.empresaId as string,
    funcionarioId: payload.funcionarioId as string,
    perfilOperacionalId: payload.perfilOperacionalId as string,
    trocaSenhaPendente: payload.trocaSenhaPendente === true,
  }
}

/**
 * Rotas do Modo Login do Checkout (prefixo `/api/checkout`). O token emitido aqui tem escopo
 * `CHECKOUT_LOGIN`: vale só para o Checkout e é recusado pelas rotas do ERP.
 * Erros `LoginOperadorError` carregam `statusCode` e são respondidos pelo handler global.
 */
export async function loginOperadorRoutes(app: FastifyInstance) {
  // POST /login/operador — e-mail + senha → token do Checkout.
  app.post('/login/operador', async (request, reply) => {
    const body = loginBodySchema.parse(request.body)
    const resultado = await loginOperador({
      email: body.email,
      senha: body.senha,
      ip: request.ip,
      userAgent: request.headers['user-agent'],
      resolverDispositivo: async (empresaId) => {
        const info = lerInfoDispositivo(request)
        return info ? registrarDispositivo(empresaId, info) : undefined
      },
    })
    const token = app.jwt.sign(resultado.claims, { expiresIn: EXPIRACAO_TOKEN })
    return reply.status(200).send({
      token,
      operador: resultado.operador,
      trocaSenhaPendente: resultado.trocaSenhaPendente,
    })
  })

  // POST /login/operador/trocar-senha — obrigatória no primeiro login (senha temporária).
  app.post('/login/operador/trocar-senha', { preHandler: [checkoutLoginAuthTrocaSenha] }, async (request, reply) => {
    const body = trocarSenhaBodySchema.parse(request.body)
    const claims = await trocarSenhaOperador(
      claimsDoToken(request.user as Record<string, unknown>),
      { senhaAtual: body.senhaAtual, novaSenha: body.novaSenha },
      request.ip,
    )
    const token = app.jwt.sign(claims, { expiresIn: EXPIRACAO_TOKEN })
    return reply.status(200).send({ token, trocaSenhaPendente: false })
  })

  // GET /login/operador/me — quem sou, o que meu perfil libera e em quais máquinas posso trabalhar.
  app.get('/login/operador/me', { preHandler: [checkoutLoginAuth] }, async (request) => {
    const u = request.checkoutUser
    const funcionario = await prisma.funcionario.findFirst({
      where: { id: u.funcionarioId, empresaId: u.empresaId },
      select: { nome: true },
    })
    const validacao = await validarOperadorLogin({
      usuarioId: u.autenticadaPorUsuarioId,
      empresaId: u.empresaId,
      funcionarioId: u.funcionarioId,
      perfilOperacionalId: u.perfilOperacionalId,
    })
    const maquinas = await resolverMaquinasDoPerfil(u.empresaId, u.perfilOperacionalId as string)
    return {
      operador: {
        funcionarioId: u.funcionarioId,
        nome: funcionario?.nome ?? '',
        perfilNome: validacao.ok ? validacao.perfilNome : '',
      },
      acoes: u.acoes,
      maquinas,
    }
  })

  // GET /maquinas — máquinas liberadas pelo perfil (mesma lista do /me, para a tela de escolha).
  app.get('/maquinas', { preHandler: [checkoutLoginAuth] }, async (request) => {
    const u = request.checkoutUser
    return resolverMaquinasDoPerfil(u.empresaId, u.perfilOperacionalId as string)
  })

  // DELETE /login/operador — logout (o token expira sozinho; aqui só fica o registro).
  app.delete('/login/operador', { preHandler: [checkoutLoginAuth] }, async (request, reply) => {
    await registrarLogout(claimsDoToken(request.user as Record<string, unknown>), request.ip)
    return reply.status(204).send()
  })
}
