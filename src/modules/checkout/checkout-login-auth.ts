/**
 * Autenticação do operador no Modo Login (escopo `CHECKOUT_LOGIN`) — spec
 * `checkout-perfil-operacional`, Requisitos 4, 5 e 6.
 *
 * A cada requisição o servidor revalida o que o token afirma (funcionário ativo, perfil ativo,
 * flag do modo ligada) e, quando a rota é de uma máquina, confere se a máquina informada em
 * `x-centro-id` está liberada pelo perfil. Assim, mudar o perfil ou inativar o funcionário vale
 * imediatamente, sem esperar o token expirar.
 */
import { FastifyReply, FastifyRequest } from 'fastify'
import { prisma } from '../../lib/prisma'
import { checkoutModoLoginAtivo } from '../pcp/configuracao-pcp.routes'
import { montarOrigem } from './dispositivo.service'
import {
  AcaoPcp,
  lerAcoesPcp,
  resolverMaquinasDoPerfil,
} from '../pcp/perfil-operacional/perfil-operacional.service'

export const HEADER_CENTRO = 'x-centro-id'

interface OpcoesAutenticacao {
  /** Rotas de máquina exigem `x-centro-id` liberado pelo perfil. */
  exigeCentro: boolean
  /** Só a rota de troca de senha aceita token com senha temporária. */
  permitirTrocaPendente: boolean
}

export type ResultadoValidacao =
  | { ok: true; acoes: Record<AcaoPcp, boolean>; perfilNome: string }
  | { ok: false; status: number; message: string }

/** Revalida no banco o que o token do operador afirma. */
export async function validarOperadorLogin(claims: {
  usuarioId?: unknown
  empresaId?: unknown
  funcionarioId?: unknown
  perfilOperacionalId?: unknown
}): Promise<ResultadoValidacao> {
  const { usuarioId, empresaId, funcionarioId, perfilOperacionalId } = claims
  if (
    typeof usuarioId !== 'string' ||
    typeof empresaId !== 'string' ||
    typeof funcionarioId !== 'string' ||
    typeof perfilOperacionalId !== 'string'
  ) {
    return { ok: false, status: 403, message: 'Token do Checkout incompleto' }
  }

  const funcionario = await prisma.funcionario.findFirst({
    where: { id: funcionarioId, empresaId, usuarioId, status: true, perfilOperacionalId },
    select: { perfilOperacional: { select: { nome: true, status: true, setor: true, configuracao: true } } },
  })
  const perfil = funcionario?.perfilOperacional
  if (!perfil || !perfil.status || perfil.setor !== 'PCP') {
    return { ok: false, status: 403, message: 'Acesso do operador não está mais habilitado' }
  }
  const usuario = await prisma.usuario.findUnique({ where: { id: usuarioId }, select: { status: true } })
  if (!usuario?.status) {
    return { ok: false, status: 401, message: 'Usuário inativo' }
  }
  if (!(await checkoutModoLoginAtivo(empresaId))) {
    return { ok: false, status: 403, message: 'O Checkout desta empresa não está no modo de login do operador' }
  }
  return { ok: true, acoes: lerAcoesPcp(perfil.configuracao), perfilNome: perfil.nome }
}

function cabecalhoCentro(request: FastifyRequest): string | undefined {
  const valor = request.headers[HEADER_CENTRO]
  return typeof valor === 'string' && valor.trim() ? valor.trim() : undefined
}

export async function autenticarOperadorLogin(
  request: FastifyRequest,
  reply: FastifyReply,
  payload: Record<string, unknown>,
  opcoes: OpcoesAutenticacao,
) {
  const validacao = await validarOperadorLogin(payload)
  if (!validacao.ok) {
    return reply.status(validacao.status).send({ message: validacao.message })
  }
  if (payload.trocaSenhaPendente === true && !opcoes.permitirTrocaPendente) {
    return reply.status(403).send({ message: 'É necessário trocar a senha temporária antes de continuar' })
  }

  const empresaId = payload.empresaId as string
  const perfilOperacionalId = payload.perfilOperacionalId as string
  let centroProducaoId = ''
  if (opcoes.exigeCentro) {
    const centroInformado = cabecalhoCentro(request)
    if (!centroInformado) {
      return reply.status(400).send({ message: 'Informe a máquina (cabeçalho x-centro-id)' })
    }
    const maquinas = await resolverMaquinasDoPerfil(empresaId, perfilOperacionalId)
    if (!maquinas.some((m) => m.id === centroInformado)) {
      return reply.status(403).send({ message: 'Esta máquina não está liberada para o seu perfil' })
    }
    centroProducaoId = centroInformado
  }

  request.checkoutUser = {
    scope: 'CHECKOUT_LOGIN',
    modo: 'LOGIN',
    // Sem sessão de terminal no Modo Login.
    sessaoTerminalId: '',
    empresaId,
    centroProducaoId,
    // Fallbacks que usam este campo passam a registrar o Usuario real do operador.
    autenticadaPorUsuarioId: payload.usuarioId as string,
    funcionarioId: payload.funcionarioId as string,
    perfilOperacionalId,
    acoes: validacao.acoes,
  }
  request.checkoutUser.origem = await montarOrigem(
    request,
    empresaId,
    'CHECKOUT_LOGIN',
    payload.funcionarioId as string,
  )
}

async function verificarToken(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify()
  } catch {
    reply.status(401).send({ message: 'Token inválido ou expirado' })
    return null
  }
  const payload = request.user as Record<string, unknown>
  if (payload.scope !== 'CHECKOUT_LOGIN') {
    reply.status(403).send({ message: 'Acesso negado — token sem permissão para o login do operador' })
    return null
  }
  return payload
}

/** Rotas do operador que não dependem de uma máquina (me, máquinas, logout). */
export async function checkoutLoginAuth(request: FastifyRequest, reply: FastifyReply) {
  const payload = await verificarToken(request, reply)
  if (!payload) return
  return autenticarOperadorLogin(request, reply, payload, { exigeCentro: false, permitirTrocaPendente: false })
}

/** Rota de troca de senha: aceita token com senha temporária. */
export async function checkoutLoginAuthTrocaSenha(request: FastifyRequest, reply: FastifyReply) {
  const payload = await verificarToken(request, reply)
  if (!payload) return
  return autenticarOperadorLogin(request, reply, payload, { exigeCentro: false, permitirTrocaPendente: true })
}

/**
 * Guard de ação do perfil. No Modo Terminal não faz nada (comportamento atual preservado).
 * No Modo Login responde 403 quando o perfil não libera a ação, mesmo em chamada direta à API.
 */
export function exigirAcao(acao: AcaoPcp) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const usuario = request.checkoutUser
    if (usuario?.modo !== 'LOGIN') return
    if (!usuario.acoes?.[acao]) {
      return reply.status(403).send({ message: `Seu perfil não permite a ação "${acao}"` })
    }
  }
}

/** Rotas que só fazem sentido com sessão de terminal (PIN, trocar de máquina, encerrar sessão). */
export async function exigirModoTerminal(request: FastifyRequest, reply: FastifyReply) {
  if (request.checkoutUser?.modo === 'LOGIN') {
    return reply.status(403).send({ message: 'Disponível apenas no modo terminal' })
  }
}
