/**
 * Controles do financeiro (reunião de implantação 16/12/2026):
 *
 * - Operações sensíveis (estornar baixa, excluir título, desfazer conciliação,
 *   cancelar título que veio de documento, estornar lançamento de caixa) só com
 *   AUTORIZAÇÃO de um responsável: o próprio usuário se for ADMIN/SUPER_ADMIN,
 *   senão as credenciais (e-mail + senha) de OUTRO usuário da empresa com
 *   perfil ADMIN, SUPER_ADMIN ou SUPERVISOR. Sempre com motivo.
 * - Histórico de cada título (quem, quando, o quê, antes → depois, motivo,
 *   quem autorizou), gravado em `audit_log` (entidade CONTA_RECEBER/CONTA_PAGAR).
 * - Alerta de pagamento possivelmente duplicado.
 * - Relatório de lançamentos manuais (que não vieram de outro módulo).
 *
 * Multi-tenant: `empresaId` explícito em toda query.
 */
import type { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { ErroFinanceiro } from './conta-financeira.service'

export type TipoTituloCtrl = 'RECEBER' | 'PAGAR'

export const PERFIS_AUTORIZADORES = ['ADMIN', 'SUPER_ADMIN', 'SUPERVISOR']
const PERFIS_AUTONOMOS = ['ADMIN', 'SUPER_ADMIN']

export interface AutorizacaoInput {
  email: string
  senha: string
}

export interface ContextoOperacao {
  usuarioId: string
  motivo?: string
  autorizacao?: AutorizacaoInput
  ip?: string
}

export const ENTIDADE_TITULO: Record<TipoTituloCtrl, string> = { RECEBER: 'CONTA_RECEBER', PAGAR: 'CONTA_PAGAR' }

/** Regra pura: quem pode autorizar e se precisa de segundo usuário (exportada p/ teste). */
export function precisaDeAutorizador(perfilSolicitante: string | null | undefined): boolean {
  return !PERFIS_AUTONOMOS.includes(String(perfilSolicitante ?? ''))
}

/**
 * Exige motivo e autorização para operação sensível. Retorna o id de quem
 * autorizou. Lança 403 com `codigo: AUTORIZACAO_NECESSARIA` quando falta.
 */
export async function exigirAutorizacao(
  prisma: PrismaClient,
  empresaId: string,
  ctx: ContextoOperacao,
  operacao: string,
): Promise<{ autorizadoPorId: string; motivo: string }> {
  const motivo = (ctx.motivo ?? '').trim()
  if (motivo.length < 5) {
    throw Object.assign(new ErroFinanceiro(422, `Informe o motivo (mínimo 5 caracteres) para ${operacao}.`), {
      codigo: 'MOTIVO_OBRIGATORIO',
    })
  }
  const solicitante = await prisma.usuario.findUnique({ where: { id: ctx.usuarioId }, select: { id: true, perfil: true } })
  if (solicitante && !precisaDeAutorizador(solicitante.perfil)) {
    return { autorizadoPorId: solicitante.id, motivo }
  }
  if (!ctx.autorizacao?.email || !ctx.autorizacao?.senha) {
    throw Object.assign(
      new ErroFinanceiro(403, `${operacao[0].toUpperCase()}${operacao.slice(1)} exige autorização de um responsável (e-mail e senha).`),
      { codigo: 'AUTORIZACAO_NECESSARIA' },
    )
  }
  const autorizador = await prisma.usuario.findUnique({ where: { email: ctx.autorizacao.email.trim().toLowerCase() } })
    ?? await prisma.usuario.findUnique({ where: { email: ctx.autorizacao.email.trim() } })
  const negar = () => Object.assign(new ErroFinanceiro(403, 'Autorização recusada: credenciais inválidas ou sem permissão.'), { codigo: 'AUTORIZACAO_RECUSADA' })
  if (!autorizador || !PERFIS_AUTORIZADORES.includes(autorizador.perfil)) throw negar()
  if (autorizador.id === ctx.usuarioId) {
    throw Object.assign(new ErroFinanceiro(403, 'A autorização deve ser dada por outra pessoa.'), { codigo: 'AUTORIZACAO_RECUSADA' })
  }
  if (autorizador.perfil !== 'SUPER_ADMIN') {
    const vinculo = await prisma.usuarioEmpresa.findFirst({ where: { usuarioId: autorizador.id, empresaId }, select: { usuarioId: true } })
    if (!vinculo) throw negar()
  }
  const ok = await bcrypt.compare(ctx.autorizacao.senha, autorizador.senha)
  if (!ok) throw negar()
  return { autorizadoPorId: autorizador.id, motivo }
}

/** Campos comparados no histórico (sem anexos/base64). */
const CAMPOS_HISTORICO = [
  'descricao', 'valor', 'dataVencimento', 'status', 'valorPago', 'valorRecebido', 'dataPagamento', 'dataRecebimento',
  'formaPagamento', 'jurosBaixa', 'multaBaixa', 'descontoBaixa', 'tarifaBaixa', 'categoriaId', 'centroCustoId',
  'contaFinanceiraId', 'numeroDocumento', 'fornecedorId', 'clienteId', 'parceiroNomeLivre', 'observacao',
  'substituidoPorId', 'tituloOrigemId',
]

function normalizar(v: unknown): unknown {
  if (v === undefined) return null
  if (v instanceof Date) return v.toISOString()
  if (v && typeof v === 'object' && 'toString' in (v as any) && (v as any).constructor?.name === 'Decimal') return Number(String(v))
  return v
}

/** Diferença campo a campo entre dois estados do título (função pura, exportada p/ teste). */
export function diferencas(antes: Record<string, unknown> | null, depois: Record<string, unknown> | null) {
  const out: Record<string, { de: unknown; para: unknown }> = {}
  for (const c of CAMPOS_HISTORICO) {
    const a = normalizar(antes?.[c])
    const d = normalizar(depois?.[c])
    if (JSON.stringify(a) !== JSON.stringify(d)) out[c] = { de: a, para: d }
  }
  return out
}

export async function registrarHistoricoTitulo(
  prisma: PrismaClient,
  p: {
    empresaId: string
    tipo: TipoTituloCtrl
    tituloId: string
    acao: string
    usuarioId: string
    descricao: string
    antes?: Record<string, unknown> | null
    depois?: Record<string, unknown> | null
    motivo?: string
    autorizadoPorId?: string
    extra?: Record<string, unknown>
    ip?: string
  },
) {
  // Histórico nunca derruba a operação de negócio
  if (!(prisma as any)?.auditLog?.create) return
  await prisma.auditLog
    .create({
      data: {
        empresaId: p.empresaId,
        entidade: ENTIDADE_TITULO[p.tipo],
        entidadeId: p.tituloId,
        acao: p.acao.substring(0, 30),
        descricao: p.descricao.substring(0, 2000),
        usuarioId: p.usuarioId,
        ip: p.ip?.substring(0, 45),
        dados: JSON.stringify({
          alteracoes: diferencas(p.antes ?? null, p.depois ?? null),
          motivo: p.motivo ?? null,
          autorizadoPorId: p.autorizadoPorId ?? null,
          ...(p.extra ?? {}),
        }),
      },
    })
    .catch(() => {})
}

export async function listarHistoricoTitulo(prisma: PrismaClient, empresaId: string, tipo: TipoTituloCtrl, tituloId: string) {
  const logs = await prisma.auditLog.findMany({
    where: { empresaId, entidade: ENTIDADE_TITULO[tipo], entidadeId: tituloId },
    orderBy: { criadoEm: 'asc' },
  })
  const ids = [...new Set(logs.flatMap((l) => {
    const d = safeJson(l.dados)
    return [l.usuarioId, d?.autorizadoPorId].filter(Boolean) as string[]
  }))]
  const usuarios = ids.length
    ? await prisma.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true, email: true } })
    : []
  const nome = new Map(usuarios.map((u) => [u.id, u.nome || u.email]))
  return logs.map((l) => {
    const d = safeJson(l.dados) ?? {}
    return {
      id: l.id,
      data: l.criadoEm,
      acao: l.acao,
      descricao: l.descricao,
      usuario: nome.get(l.usuarioId) ?? l.usuarioId,
      autorizadoPor: d.autorizadoPorId ? nome.get(d.autorizadoPorId) ?? d.autorizadoPorId : null,
      motivo: d.motivo ?? null,
      alteracoes: d.alteracoes ?? {},
    }
  })
}

function safeJson(s: string | null): any {
  if (!s) return null
  try { return JSON.parse(s) } catch { return null }
}

/**
 * Títulos que parecem o mesmo pagamento: mesmo parceiro e mesmo valor com
 * vencimento a até 5 dias, ou mesmo número de documento do mesmo parceiro.
 * Ignora cancelados/substituídos.
 */
export async function buscarPossiveisDuplicados(
  prisma: PrismaClient,
  empresaId: string,
  tipo: TipoTituloCtrl,
  p: { parceiroId?: string | null; parceiroDoc?: string | null; valor: number; dataVencimento: Date; numeroDocumento?: string | null; ignorarId?: string },
) {
  const campoParceiro = tipo === 'PAGAR' ? 'fornecedorId' : 'clienteId'
  const parceiro: any[] = []
  if (p.parceiroId) parceiro.push({ [campoParceiro]: p.parceiroId })
  if (p.parceiroDoc) parceiro.push({ parceiroDocLivre: p.parceiroDoc })
  if (parceiro.length === 0) return []
  const janela = 5 * 86400000
  const criterios: any[] = [
    {
      valor: p.valor,
      dataVencimento: { gte: new Date(p.dataVencimento.getTime() - janela), lte: new Date(p.dataVencimento.getTime() + janela) },
    },
  ]
  if (p.numeroDocumento?.trim()) criterios.push({ numeroDocumento: p.numeroDocumento.trim() })
  const d: any = tipo === 'PAGAR' ? prisma.contaPagar : prisma.contaReceber
  return d.findMany({
    where: {
      empresaId,
      status: { notIn: ['CANCELADA', 'SUBSTITUIDA'] },
      ...(p.ignorarId ? { id: { not: p.ignorarId } } : {}),
      AND: [{ OR: parceiro }, { OR: criterios }],
    },
    select: { id: true, descricao: true, valor: true, dataVencimento: true, status: true, numeroDocumento: true },
    take: 10,
  })
}

/** Varredura: grupos de títulos a pagar possivelmente duplicados (aberto + pago). */
export async function varrerDuplicidadesPagar(prisma: PrismaClient, empresaId: string, desde?: Date) {
  const titulos = await prisma.contaPagar.findMany({
    where: {
      empresaId,
      status: { notIn: ['CANCELADA', 'SUBSTITUIDA'] },
      ...(desde ? { dataVencimento: { gte: desde } } : {}),
    },
    select: {
      id: true, descricao: true, valor: true, dataVencimento: true, status: true, numeroDocumento: true,
      fornecedorId: true, parceiroDocLivre: true, parceiroNomeLivre: true,
      fornecedor: { select: { razaoSocial: true } },
    },
    orderBy: { dataVencimento: 'asc' },
    take: 5000,
  })
  return agruparDuplicados(
    titulos.map((t) => ({
      ...t,
      valor: Number(t.valor),
      parceiro: t.fornecedorId ?? t.parceiroDocLivre ?? null,
      parceiroNome: t.fornecedor?.razaoSocial ?? t.parceiroNomeLivre ?? null,
    })),
  )
}

/** Agrupamento puro de duplicidade (exportado p/ teste). */
export function agruparDuplicados<T extends { id: string; parceiro: string | null; valor: number; dataVencimento: Date; numeroDocumento?: string | null }>(
  titulos: T[],
  janelaDias = 5,
): T[][] {
  const grupos: T[][] = []
  const usados = new Set<string>()
  const porParceiro = new Map<string, T[]>()
  for (const t of titulos) {
    if (!t.parceiro) continue
    const l = porParceiro.get(t.parceiro) ?? []
    l.push(t)
    porParceiro.set(t.parceiro, l)
  }
  for (const lista of porParceiro.values()) {
    for (let i = 0; i < lista.length; i++) {
      const a = lista[i]
      if (usados.has(a.id)) continue
      const grupo = [a]
      for (let j = i + 1; j < lista.length; j++) {
        const b = lista[j]
        if (usados.has(b.id)) continue
        const mesmoDoc = !!a.numeroDocumento && a.numeroDocumento === b.numeroDocumento
        const mesmoValorPerto =
          Math.abs(a.valor - b.valor) < 0.005 &&
          Math.abs(a.dataVencimento.getTime() - b.dataVencimento.getTime()) <= janelaDias * 86400000
        if (mesmoDoc || mesmoValorPerto) grupo.push(b)
      }
      if (grupo.length > 1) {
        grupo.forEach((g) => usados.add(g.id))
        grupos.push(grupo)
      }
    }
  }
  return grupos
}

/**
 * Lançamentos MANUAIS (não vieram de nota, compra, venda, CT-e, folha ou
 * contrato) num período, para investigação (ex.: despesa sem nota).
 */
export async function relatorioLancamentosManuais(
  prisma: PrismaClient,
  empresaId: string,
  p: { de?: Date; ate?: Date; tipo?: TipoTituloCtrl | 'CAIXA' },
) {
  const periodo = (campo: string) =>
    p.de || p.ate ? { [campo]: { ...(p.de ? { gte: p.de } : {}), ...(p.ate ? { lte: p.ate } : {}) } } : {}
  const out: any[] = []
  if (!p.tipo || p.tipo === 'PAGAR') {
    const pagar = await prisma.contaPagar.findMany({
      where: {
        empresaId,
        compraEfetivadaId: null,
        documentoFiscalId: null,
        contratoId: null,
        OR: [{ origemLancamento: null }, { origemLancamento: { notIn: ['AGRUPAMENTO', 'BAIXA_PARCIAL'] } }],
        ...periodo('criadoEm'),
      },
      select: { id: true, descricao: true, valor: true, dataVencimento: true, status: true, criadoEm: true, criadoPorId: true, origemLancamento: true, parceiroNomeLivre: true, fornecedor: { select: { razaoSocial: true } } },
      orderBy: { criadoEm: 'desc' },
      take: 2000,
    })
    // Títulos gerados pela folha de pagamento não são manuais
    const ids = pagar.map((t) => t.id)
    const [itensFolha, encargos] = ids.length
      ? await Promise.all([
          prisma.itemFolha.findMany({ where: { contaPagarId: { in: ids } }, select: { contaPagarId: true } }),
          prisma.encargoFolha.findMany({ where: { contaPagarId: { in: ids } }, select: { contaPagarId: true } }),
        ])
      : [[], []]
    const daFolha = new Set([...itensFolha, ...encargos].map((x: any) => x.contaPagarId))
    out.push(
      ...pagar
        .filter((t) => !daFolha.has(t.id))
        .map((t) => ({ tipo: 'PAGAR', ...t, valor: Number(t.valor), parceiro: t.fornecedor?.razaoSocial ?? t.parceiroNomeLivre ?? null })),
    )
  }
  if (!p.tipo || p.tipo === 'RECEBER') {
    const receber = await prisma.contaReceber.findMany({
      where: {
        empresaId,
        vendaEfetivadaId: null,
        documentoFiscalId: null,
        cteId: null,
        OR: [{ origemLancamento: null }, { origemLancamento: { notIn: ['AGRUPAMENTO', 'BAIXA_PARCIAL'] } }],
        ...periodo('criadoEm'),
      },
      select: { id: true, descricao: true, valor: true, dataVencimento: true, status: true, criadoEm: true, criadoPorId: true, origemLancamento: true, parceiroNomeLivre: true, cliente: { select: { razaoSocial: true } } },
      orderBy: { criadoEm: 'desc' },
      take: 2000,
    })
    out.push(...receber.map((t) => ({ tipo: 'RECEBER', ...t, valor: Number(t.valor), parceiro: t.cliente?.razaoSocial ?? t.parceiroNomeLivre ?? null })))
  }
  if (!p.tipo || p.tipo === 'CAIXA') {
    const caixa = await prisma.lancamentoCaixa.findMany({
      where: { empresaId, ...periodo('data') },
      orderBy: { data: 'desc' },
      take: 2000,
    })
    out.push(...caixa.map((c) => ({
      tipo: 'CAIXA', id: c.id, descricao: c.descricao, valor: Number(c.valor), dataVencimento: c.data, status: c.estornado ? 'ESTORNADO' : c.tipo,
      criadoEm: c.criadoEm, criadoPorId: c.usuarioId, origemLancamento: c.natureza, parceiro: null,
    })))
  }
  const ids = [...new Set(out.map((o) => o.criadoPorId).filter(Boolean))]
  const usuarios = ids.length ? await prisma.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true, email: true } }) : []
  const nome = new Map(usuarios.map((u) => [u.id, u.nome || u.email]))
  const linhas = out.map((o) => ({ ...o, criadoPor: o.criadoPorId ? nome.get(o.criadoPorId) ?? o.criadoPorId : null }))
  return {
    linhas,
    totais: {
      quantidade: linhas.length,
      pagar: linhas.filter((l) => l.tipo === 'PAGAR').reduce((s, l) => s + l.valor, 0),
      receber: linhas.filter((l) => l.tipo === 'RECEBER').reduce((s, l) => s + l.valor, 0),
      caixa: linhas.filter((l) => l.tipo === 'CAIXA').reduce((s, l) => s + l.valor, 0),
    },
  }
}
