/**
 * Origem de um apontamento do Checkout — spec `checkout-perfil-operacional` (Requisitos 6 e 8).
 *
 * Módulo-folha (sem dependências do Checkout) para ser importado também pelo service
 * compartilhado do PCP sem criar ciclo.
 *
 * Sem `origem`, `camposOrigem` devolve exatamente o que os services já gravavam
 * (`fonteApontamento: 'MANUAL_OPERADOR'`), então quem não passa origem (painel do ERP,
 * Gantt) continua gravando igual.
 */
import type { Prisma } from '@prisma/client'

export type FonteApontamento = 'MANUAL_OPERADOR' | 'CHECKOUT_LOGIN'

export interface OrigemApontamento {
  /** MANUAL_OPERADOR no Modo Terminal (como sempre); CHECKOUT_LOGIN no Modo Login. */
  fonte: FonteApontamento
  /** Operador do token (só Modo Login). Usado onde o apontamento não recebe funcionário. */
  funcionarioId?: string
  dispositivoId?: string
  /** userAgent, IP, versão do app, hora do aparelho etc. Vai para `ApontamentoEtapa.metaOrigem`. */
  meta?: Record<string, unknown>
}

export function camposOrigem(origem?: OrigemApontamento) {
  return {
    fonteApontamento: origem?.fonte ?? ('MANUAL_OPERADOR' as FonteApontamento),
    ...(origem?.dispositivoId ? { dispositivoId: origem.dispositivoId } : {}),
    ...(origem?.meta ? { metaOrigem: origem.meta as Prisma.InputJsonObject } : {}),
  }
}
