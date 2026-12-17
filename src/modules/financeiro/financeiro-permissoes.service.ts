/**
 * Permissão por AÇÃO no financeiro (segregação de funções pedida na reunião de
 * 16/12/2026: quem lança não precisa ser quem paga, e quem paga não estorna).
 *
 * Guardada em `Parametro` (chave `financeiro.permissoes.<usuarioId>`, valor
 * `{ acoes: [...] }`), mesmo padrão do Gerencial e do PCP.
 *
 * Regras:
 * - ADMIN e SUPER_ADMIN: todas as ações.
 * - Usuário SEM configuração: todas as ações (não muda nada para quem já usa).
 *   As operações sensíveis continuam exigindo a autorização de responsável.
 * - Usuário COM configuração: só as ações marcadas.
 * - Consultar (GET) é sempre liberado para quem tem o módulo FINANCEIRO.
 */
import type { FastifyReply, FastifyRequest } from 'fastify'
import { prisma } from '../../lib/prisma'

export const ACOES_FINANCEIRO = [
  'INCLUIR', // lançar título manual
  'EDITAR', // alterar título em aberto (vencimento, valor, dados)
  'BAIXAR', // registrar pagamento/recebimento (individual e em lote)
  'ESTORNAR', // estornar baixa, lançamento de caixa ou conciliação
  'CANCELAR', // cancelar título
  'EXCLUIR', // excluir título
  'CONCILIAR', // importar extrato e conciliar
  'TESOURARIA', // lançamento de caixa e transferência entre contas
  'AGRUPAR', // agrupar títulos em fatura / desfazer
  'ADIANTAMENTO', // registrar, compensar e devolver adiantamento
  'IMPORTAR', // importar títulos em aberto (data de corte)
] as const
export type AcaoFinanceiro = (typeof ACOES_FINANCEIRO)[number]

export const ROTULO_ACAO: Record<AcaoFinanceiro, string> = {
  INCLUIR: 'Lançar títulos',
  EDITAR: 'Editar títulos em aberto',
  BAIXAR: 'Baixar (pagar/receber)',
  ESTORNAR: 'Estornar baixa, caixa e conciliação',
  CANCELAR: 'Cancelar títulos',
  EXCLUIR: 'Excluir títulos',
  CONCILIAR: 'Conciliação bancária',
  TESOURARIA: 'Tesouraria (caixa e transferências)',
  AGRUPAR: 'Agrupar títulos em fatura',
  ADIANTAMENTO: 'Adiantamentos',
  IMPORTAR: 'Importar títulos em aberto',
}

const chave = (usuarioId: string) => `financeiro.permissoes.${usuarioId}`
const ehAdmin = (perfil?: string | null) => perfil === 'ADMIN' || perfil === 'SUPER_ADMIN'

export function normalizarAcoes(lista: unknown): AcaoFinanceiro[] {
  if (!Array.isArray(lista)) return []
  return [...new Set(lista.filter((a): a is AcaoFinanceiro => typeof a === 'string' && (ACOES_FINANCEIRO as readonly string[]).includes(a)))]
}

/**
 * Ação exigida por uma rota (método + padrão da URL, já com o prefixo).
 * `null` = rota livre (consulta). Função pura, exportada p/ teste.
 */
export function acaoDaRota(metodo: string, url: string): AcaoFinanceiro | null {
  const m = metodo.toUpperCase()
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return null
  const u = url.replace(/\/+$/, '')
  // Contas a pagar / a receber
  const titulo = u.match(/^\/api\/contas-(pagar|receber)(\/.*)?$/)
  if (titulo) {
    const resto = titulo[2] ?? ''
    if (resto === '' && m === 'POST') return 'INCLUIR'
    if (resto === '/interpretar-boleto') return null
    if (/^\/:id\/(pagar|receber)$/.test(resto) || resto === '/baixar-lote') return 'BAIXAR'
    if (/^\/:id\/estornar$/.test(resto)) return 'ESTORNAR'
    if (/^\/:id\/cancelar$/.test(resto)) return 'CANCELAR'
    if (resto === '/:id' && m === 'DELETE') return 'EXCLUIR'
    if (resto === '/:id' && (m === 'PUT' || m === 'PATCH')) return 'EDITAR'
    return 'EDITAR'
  }
  // Rotas gerais do financeiro
  if (u === '/api/financeiro/lancamentos' || u === '/api/financeiro/contas/transferir') return 'TESOURARIA'
  if (u === '/api/financeiro/lancamentos/:id/estornar' || u === '/api/financeiro/conciliacao/:id/desfazer') return 'ESTORNAR'
  if (u.startsWith('/api/financeiro/conciliacao')) return 'CONCILIAR'
  // Controles
  if (u === '/api/financeiro/controle/agrupar' || u.startsWith('/api/financeiro/controle/agrupamento')) return 'AGRUPAR'
  if (u.startsWith('/api/financeiro/controle/adiantamentos')) return 'ADIANTAMENTO'
  if (u === '/api/financeiro/controle/importar-titulos') return 'IMPORTAR'
  if (u === '/api/financeiro/controle/duplicidade/verificar') return null
  return null
}

/** Ações liberadas ao usuário; `null` = sem configuração (tudo liberado). */
export async function acoesConfiguradas(empresaId: string, usuarioId: string): Promise<AcaoFinanceiro[] | null> {
  const p = await prisma.parametro.findUnique({
    where: { empresaId_chave: { empresaId, chave: chave(usuarioId) } },
    select: { valor: true },
  })
  if (!p?.valor) return null
  try {
    return normalizarAcoes((JSON.parse(p.valor) as { acoes?: unknown }).acoes)
  } catch {
    return null
  }
}

export async function acoesDoUsuario(empresaId: string, usuarioId: string, perfil?: string | null) {
  if (ehAdmin(perfil)) return { acoes: [...ACOES_FINANCEIRO], configurado: false, admin: true }
  const conf = await acoesConfiguradas(empresaId, usuarioId)
  return { acoes: conf ?? [...ACOES_FINANCEIRO], configurado: conf !== null, admin: false }
}

export async function gravarAcoes(empresaId: string, usuarioId: string, acoes: AcaoFinanceiro[] | null) {
  if (acoes === null) {
    await prisma.parametro.deleteMany({ where: { empresaId, chave: chave(usuarioId) } })
    return
  }
  const valor = JSON.stringify({ acoes: normalizarAcoes(acoes) })
  await prisma.parametro.upsert({
    where: { empresaId_chave: { empresaId, chave: chave(usuarioId) } },
    update: { valor },
    create: { empresaId, chave: chave(usuarioId), valor },
  })
}

/** preHandler: bloqueia a escrita quando o usuário não tem a ação. Use depois de authenticate. */
export async function financeiroAcaoGuard(request: FastifyRequest, reply: FastifyReply) {
  const url = (request as any).routeOptions?.url ?? (request as any).routerPath ?? request.url.split('?')[0]
  const acao = acaoDaRota(request.method, url)
  if (!acao) return
  const user = request.user as { id: string; empresaId?: string; perfil?: string }
  if (!user?.empresaId) return
  const perfil = user.perfil ?? (await prisma.usuario.findUnique({ where: { id: user.id }, select: { perfil: true } }))?.perfil
  const { acoes } = await acoesDoUsuario(user.empresaId, user.id, perfil)
  if (!acoes.includes(acao)) {
    return reply.status(403).send({
      message: `Sem permissão para: ${ROTULO_ACAO[acao]}. Peça ao administrador para liberar em Financeiro → Permissões.`,
      codigo: 'SEM_PERMISSAO_ACAO',
      acao,
    })
  }
}
