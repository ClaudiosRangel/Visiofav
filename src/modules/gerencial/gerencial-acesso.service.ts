import { FastifyReply, FastifyRequest } from 'fastify'
import { prisma } from '../../lib/prisma'

/**
 * Permissao por TELA do modulo Gerencial (spec gerencial-executivo, R1).
 * Guardada em `Parametro` (chave `gerencial.permissoes.<usuarioId>`), mesmo padrao do PCP.
 *
 * Regras:
 * - SUPER_ADMIN e ADMIN: todas as telas (o modulo GERENCIAL continua exigido pelo moduloGuard).
 * - Demais: so as telas gravadas. Sem registro, vale o padrao (todas, exceto "metas").
 * - "metas" (editar metas) e a gestao de permissoes sao exclusivas de ADMIN/SUPER_ADMIN.
 */
export const TELAS_GERENCIAL = [
  'executiva',
  'comercial',
  'rentabilidade',
  'producao-orcado',
  'producao',
  'financeiro',
  'alertas',
  'metas',
] as const

export type TelaGerencial = (typeof TELAS_GERENCIAL)[number]

export const TELAS_PADRAO: TelaGerencial[] = TELAS_GERENCIAL.filter((t) => t !== 'metas')

export function ehTelaValida(valor: string): valor is TelaGerencial {
  return (TELAS_GERENCIAL as readonly string[]).includes(valor)
}

function chave(usuarioId: string): string {
  return `gerencial.permissoes.${usuarioId}`
}

export function ehAdmin(perfil?: string | null): boolean {
  return perfil === 'ADMIN' || perfil === 'SUPER_ADMIN'
}

/** Normaliza uma lista vinda do banco/corpo: so telas validas, sem duplicatas. */
export function normalizarTelas(lista: unknown): TelaGerencial[] {
  if (!Array.isArray(lista)) return []
  const vistas = new Set<TelaGerencial>()
  for (const t of lista) {
    if (typeof t === 'string' && ehTelaValida(t)) vistas.add(t)
  }
  return [...vistas]
}

/** Telas que o usuario enxerga. Admin: todas. */
export async function telasDoUsuario(empresaId: string, usuarioId: string, perfil?: string | null): Promise<TelaGerencial[]> {
  if (ehAdmin(perfil)) return [...TELAS_GERENCIAL]
  const param = await prisma.parametro.findUnique({
    where: { empresaId_chave: { empresaId, chave: chave(usuarioId) } },
    select: { valor: true },
  })
  if (!param?.valor) return [...TELAS_PADRAO]
  try {
    const dados = JSON.parse(param.valor) as { telas?: unknown }
    // "metas" nunca vem de config: so admin edita metas.
    return normalizarTelas(dados.telas).filter((t) => t !== 'metas')
  } catch {
    return [...TELAS_PADRAO]
  }
}

export async function gravarTelasDoUsuario(empresaId: string, usuarioId: string, telas: TelaGerencial[]): Promise<void> {
  const valor = JSON.stringify({ telas: telas.filter((t) => t !== 'metas') })
  await prisma.parametro.upsert({
    where: { empresaId_chave: { empresaId, chave: chave(usuarioId) } },
    update: { valor },
    create: { empresaId, chave: chave(usuarioId), valor },
  })
}

/** preHandler que exige acesso a uma tela. Deve vir depois de authenticate + moduloGuard('GERENCIAL'). */
export function telaGuard(tela: TelaGerencial) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user as { id: string; empresaId?: string; perfil?: string }
    if (!user.empresaId) return reply.status(403).send({ message: 'Nenhuma empresa selecionada' })
    const telas = await telasDoUsuario(user.empresaId, user.id, user.perfil)
    if (!telas.includes(tela)) {
      return reply.status(403).send({ message: 'Sem acesso a esta tela do Gerencial' })
    }
  }
}
