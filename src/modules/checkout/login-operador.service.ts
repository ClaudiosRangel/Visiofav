/**
 * Login do operador no Checkout (Modo Login) — spec `checkout-perfil-operacional`, Requisito 4.
 *
 * A credencial é o `Usuario` existente (e-mail + senha), ligado ao `Funcionario` por
 * `Funcionario.usuarioId` (campo único: cada usuário tem no máximo um funcionário, logo uma
 * empresa). Não há senha nova no Funcionário.
 *
 * Segurança:
 *  - usuário inexistente e senha errada respondem exatamente igual (mesma mensagem, mesmo
 *    custo de bcrypt), para não revelar se o e-mail existe;
 *  - tentativas falhas por e-mail são limitadas (5 em 15 min) via `SecurityAuditLog`, no
 *    mesmo padrão do PIN;
 *  - o token só vale para o Checkout (escopo `CHECKOUT_LOGIN`) e nunca para o ERP;
 *  - toda consulta filtra `empresaId` explícito.
 */
import bcrypt from 'bcryptjs'
import { prisma } from '../../lib/prisma'
import { checkoutModoLoginAtivo } from '../pcp/configuracao-pcp.routes'

export class LoginOperadorError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
    this.name = 'LoginOperadorError'
  }
}

export const MSG_CREDENCIAIS_INVALIDAS = 'Usuário ou senha inválidos'
export const MSG_ACESSO_NAO_HABILITADO =
  'Seu acesso ao Checkout não está habilitado. Fale com o supervisor.'
export const SENHA_MINIMA = 6

const TIPO_FALHA = 'CHECKOUT_LOGIN_FALHA'
const LIMITE_TENTATIVAS = 5
const JANELA_BLOQUEIO_MS = 15 * 60 * 1000
// Hash válido e descartável, para igualar o custo de bcrypt quando o usuário não existe.
const HASH_FALSO = bcrypt.hashSync('checkout-usuario-inexistente', 10)

export interface ClaimsOperador {
  scope: 'CHECKOUT_LOGIN'
  usuarioId: string
  empresaId: string
  funcionarioId: string
  perfilOperacionalId: string
  trocaSenhaPendente: boolean
}

export interface ResultadoLogin {
  claims: ClaimsOperador
  operador: { funcionarioId: string; nome: string; perfilNome: string }
  trocaSenhaPendente: boolean
}

function normalizarEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** Menor valor = tentado primeiro: e-mail igual ao digitado, depois o em minúsculas, depois os demais. */
function prioridadeEmail(emailDoUsuario: string, digitado: string, minusculo: string): number {
  if (emailDoUsuario === digitado) return 0
  if (emailDoUsuario === minusculo) return 1
  return 2
}

async function tentativasFalhasRecentes(email: string): Promise<{ total: number; maisAntiga: Date | null }> {
  const inicio = new Date(Date.now() - JANELA_BLOQUEIO_MS)
  const registros = await prisma.securityAuditLog.findMany({
    where: { tipo: TIPO_FALHA, criadoEm: { gte: inicio } },
    select: { criadoEm: true, detalhes: true },
    orderBy: { criadoEm: 'asc' },
  })
  const doEmail = registros.filter((r) => {
    try {
      return (JSON.parse(r.detalhes ?? '{}') as { email?: string }).email === email
    } catch {
      return false
    }
  })
  return { total: doEmail.length, maisAntiga: doEmail[0]?.criadoEm ?? null }
}

async function registrarFalha(email: string, ip: string, userAgent?: string): Promise<void> {
  try {
    await prisma.securityAuditLog.create({
      data: { tipo: TIPO_FALHA, ip, userAgent, detalhes: JSON.stringify({ email }) },
    })
  } catch (err) {
    console.error('[Checkout] Erro ao registrar falha de login do operador:', err)
  }
}

async function registrarLog(data: {
  empresaId: string
  funcionarioId?: string | null
  perfilId?: string | null
  dispositivoId?: string | null
  acao: string
  detalhe?: string
  ip?: string
}): Promise<void> {
  try {
    await prisma.logOperadorCheckout.create({ data })
  } catch (err) {
    console.error('[Checkout] Erro ao gravar log do operador:', err)
  }
}

export async function loginOperador(input: {
  email: string
  senha: string
  ip: string
  userAgent?: string
  /** Registra o aparelho da empresa já conhecida e devolve o id. Nunca bloqueia o login. */
  resolverDispositivo?: (empresaId: string) => Promise<string | undefined>
}): Promise<ResultadoLogin> {
  const email = normalizarEmail(input.email)

  const { total, maisAntiga } = await tentativasFalhasRecentes(email)
  if (total >= LIMITE_TENTATIVAS && maisAntiga) {
    const liberaEm = maisAntiga.getTime() + JANELA_BLOQUEIO_MS
    const minutos = Math.max(1, Math.ceil((liberaEm - Date.now()) / 60000))
    throw new LoginOperadorError(429, `Muitas tentativas. Tente novamente em ${minutos} minuto(s).`)
  }

  // O e-mail é único só com diferença de maiúsculas (ex.: `Caio@x.com` ADMIN e `caio@x.com` OPERADOR podem
  // coexistir). Por isso busca TODOS os candidatos e fica com o que tem a senha informada, tentando primeiro
  // o e-mail exatamente como foi digitado. Quem acerta a senha de uma conta que não é de operador cai no 403
  // de acesso não habilitado logo abaixo (a conta não tem funcionário com perfil).
  const digitado = input.email.trim()
  const candidatos = (
    await prisma.usuario.findMany({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, nome: true, email: true, senha: true, status: true, senhaAlterada: true },
      take: 5,
    })
  ).sort((a, b) => prioridadeEmail(a.email, digitado, email) - prioridadeEmail(b.email, digitado, email))
  // Sempre gasta um bcrypt (mesmo sem candidatos) para o tempo de resposta não revelar se o e-mail existe.
  let usuario: (typeof candidatos)[number] | undefined
  if (candidatos.length === 0) bcrypt.compareSync(input.senha, HASH_FALSO)
  for (const candidato of candidatos) {
    if (bcrypt.compareSync(input.senha, candidato.senha) && candidato.status) {
      usuario = candidato
      break
    }
  }
  if (!usuario) {
    await registrarFalha(email, input.ip, input.userAgent)
    throw new LoginOperadorError(401, MSG_CREDENCIAIS_INVALIDAS)
  }

  // Funcionario.usuarioId é único: no máximo um funcionário (e uma empresa) por usuário.
  const funcionario = await prisma.funcionario.findFirst({
    where: { usuarioId: usuario.id, status: true, empresaId: { not: null } },
    select: {
      id: true,
      nome: true,
      empresaId: true,
      perfilOperacionalId: true,
      perfilOperacional: { select: { id: true, nome: true, status: true, setor: true } },
    },
  })
  const empresaId = funcionario?.empresaId ?? null
  const perfil = funcionario?.perfilOperacional ?? null

  let habilitado = !!(funcionario && empresaId && perfil && perfil.status && perfil.setor === 'PCP')
  if (habilitado && empresaId) {
    const vinculo = await prisma.usuarioEmpresa.findUnique({
      where: { usuarioId_empresaId: { usuarioId: usuario.id, empresaId } },
      select: { usuarioId: true },
    })
    habilitado = !!vinculo && (await checkoutModoLoginAtivo(empresaId))
  }
  const dispositivoId = empresaId ? await input.resolverDispositivo?.(empresaId) : undefined
  if (!habilitado || !funcionario || !empresaId || !perfil) {
    if (empresaId) {
      await registrarLog({
        empresaId,
        funcionarioId: funcionario?.id,
        perfilId: perfil?.id,
        dispositivoId,
        acao: 'LOGIN_NEGADO',
        ip: input.ip,
      })
    }
    throw new LoginOperadorError(403, MSG_ACESSO_NAO_HABILITADO)
  }

  await registrarLog({
    empresaId,
    funcionarioId: funcionario.id,
    perfilId: perfil.id,
    dispositivoId,
    acao: 'LOGIN',
    ip: input.ip,
  })

  const trocaSenhaPendente = !usuario.senhaAlterada
  return {
    claims: {
      scope: 'CHECKOUT_LOGIN',
      usuarioId: usuario.id,
      empresaId,
      funcionarioId: funcionario.id,
      perfilOperacionalId: perfil.id,
      trocaSenhaPendente,
    },
    operador: { funcionarioId: funcionario.id, nome: funcionario.nome, perfilNome: perfil.nome },
    trocaSenhaPendente,
  }
}

/**
 * Troca a senha do operador. No primeiro login (senha temporária) o token acabou de ser emitido
 * a partir da senha correta, então a senha atual não é pedida de novo; nas trocas voluntárias é.
 */
export async function trocarSenhaOperador(
  claims: ClaimsOperador,
  input: { senhaAtual?: string; novaSenha: string },
  ip?: string,
): Promise<ClaimsOperador> {
  if (input.novaSenha.length < SENHA_MINIMA) {
    throw new LoginOperadorError(400, `A nova senha deve ter ao menos ${SENHA_MINIMA} caracteres`)
  }
  const usuario = await prisma.usuario.findUnique({
    where: { id: claims.usuarioId },
    select: { senha: true, status: true },
  })
  if (!usuario || !usuario.status) throw new LoginOperadorError(401, MSG_CREDENCIAIS_INVALIDAS)

  if (!claims.trocaSenhaPendente) {
    if (!input.senhaAtual || !bcrypt.compareSync(input.senhaAtual, usuario.senha)) {
      throw new LoginOperadorError(401, 'Senha atual incorreta')
    }
  }
  if (bcrypt.compareSync(input.novaSenha, usuario.senha)) {
    throw new LoginOperadorError(400, 'A nova senha deve ser diferente da atual')
  }

  await prisma.usuario.update({
    where: { id: claims.usuarioId },
    data: { senha: bcrypt.hashSync(input.novaSenha, 10), senhaAlterada: true },
  })
  await registrarLog({
    empresaId: claims.empresaId,
    funcionarioId: claims.funcionarioId,
    perfilId: claims.perfilOperacionalId,
    acao: 'SENHA_ALTERADA',
    ip,
  })
  return { ...claims, trocaSenhaPendente: false }
}

export async function registrarLogout(claims: ClaimsOperador, ip?: string): Promise<void> {
  await registrarLog({
    empresaId: claims.empresaId,
    funcionarioId: claims.funcionarioId,
    perfilId: claims.perfilOperacionalId,
    acao: 'LOGOUT',
    ip,
  })
}
