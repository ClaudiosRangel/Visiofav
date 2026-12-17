/**
 * Monta o contexto de operação (usuário, motivo, autorização de responsável)
 * a partir da requisição. O motivo/autorização vêm no corpo (`motivo`,
 * `autorizacao: { email, senha }`) — no DELETE, via `data` do axios.
 */
import { z } from 'zod'
import type { FastifyRequest } from 'fastify'
import { ErroFinanceiro } from './conta-financeira.service'
import type { ContextoOperacao } from './controle-financeiro.service'

export const controleBodySchema = z.object({
  motivo: z.string().max(300).optional(),
  autorizacao: z.object({ email: z.string().min(3).max(200), senha: z.string().min(1).max(200) }).optional(),
})

export function contextoDe(request: FastifyRequest, body?: unknown): ContextoOperacao {
  const user = request.user as { id: string }
  const c = controleBodySchema.safeParse(body ?? {})
  return {
    usuarioId: user.id,
    motivo: c.success ? c.data.motivo : undefined,
    autorizacao: c.success ? c.data.autorizacao : undefined,
    ip: request.ip,
  }
}

/** Resposta padrão de erro do financeiro, com `codigo` quando houver. */
export function responderErroFinanceiro(reply: any, err: any) {
  if (err instanceof ErroFinanceiro) {
    return reply.status(err.status).send({ message: err.message, ...((err as any).codigo ? { codigo: (err as any).codigo } : {}) })
  }
  throw err
}
