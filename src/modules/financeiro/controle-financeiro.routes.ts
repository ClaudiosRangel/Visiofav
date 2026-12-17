/**
 * Rotas de controle do financeiro (prefixo /api/financeiro/controle):
 * histórico de título, duplicidade, lançamentos manuais, agrupamento de
 * títulos (fatura), adiantamentos e importação de títulos em aberto.
 *
 * Multi-tenant: `user.empresaId` explícito em todos os services.
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'
import { contextoDe, responderErroFinanceiro } from './contexto-request'
import {
  listarHistoricoTitulo,
  buscarPossiveisDuplicados,
  varrerDuplicidadesPagar,
  relatorioLancamentosManuais,
} from './controle-financeiro.service'
import { agruparTitulos, desfazerAgrupamento, listarOriginaisDaFatura } from './agrupamento-titulos.service'
import {
  criarAdiantamento,
  listarAdiantamentos,
  resumoAdiantamentos,
  compensarAdiantamento,
  devolverAdiantamento,
  alertasAdiantamentos,
} from './adiantamento.service'
import { importarTitulosEmAberto } from './importacao-titulos.service'
import { ACOES_FINANCEIRO, ROTULO_ACAO, acoesDoUsuario, gravarAcoes, normalizarAcoes } from './financeiro-permissoes.service'
import { financeiroAcaoGuard } from './financeiro-permissoes.service'

const tipoTitulo = z.enum(['RECEBER', 'PAGAR'])
const idParams = z.object({ id: z.string().uuid() })

function tratar(reply: any, err: any) {
  if (err?.name === 'ZodError') return reply.status(422).send({ message: 'Dados inválidos', issues: err.issues })
  return responderErroFinanceiro(reply, err)
}

export async function controleFinanceiroRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('FINANCEIRO'))
  // Permissão por ação (quem pode lançar, baixar, estornar…)
  app.addHook('preHandler', financeiroAcaoGuard)

  // ---- Histórico de um título ----
  app.get('/titulos/:tipo/:id/historico', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { tipo, id } = z.object({ tipo: tipoTitulo, id: z.string().uuid() }).parse(request.params)
      return await listarHistoricoTitulo(prisma, user.empresaId, tipo, id)
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Duplicidade ----
  app.post('/duplicidade/verificar', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const b = z.object({
        tipo: tipoTitulo,
        parceiroId: z.string().uuid().nullable().optional(),
        parceiroDoc: z.string().max(20).nullable().optional(),
        valor: z.number().positive(),
        dataVencimento: z.string(),
        numeroDocumento: z.string().max(60).nullable().optional(),
        ignorarId: z.string().uuid().optional(),
      }).parse(request.body)
      return await buscarPossiveisDuplicados(prisma, user.empresaId, b.tipo, {
        ...b,
        parceiroDoc: b.parceiroDoc?.replace(/\D/g, '') || null,
        dataVencimento: new Date(b.dataVencimento),
      })
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/duplicidade/pagar', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const q = z.object({ desde: z.string().optional() }).parse(request.query)
      return await varrerDuplicidadesPagar(prisma, user.empresaId, q.desde ? new Date(q.desde) : undefined)
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Lançamentos manuais ----
  app.get('/lancamentos-manuais', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const q = z.object({
        de: z.string().optional(),
        ate: z.string().optional(),
        tipo: z.enum(['RECEBER', 'PAGAR', 'CAIXA']).optional(),
      }).parse(request.query)
      return await relatorioLancamentosManuais(prisma, user.empresaId, {
        de: q.de ? new Date(q.de) : undefined,
        ate: q.ate ? new Date(`${q.ate.slice(0, 10)}T23:59:59.999Z`) : undefined,
        tipo: q.tipo,
      })
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Agrupamento (fatura) ----
  app.post('/agrupar', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const b = z.object({
        tipo: tipoTitulo,
        ids: z.array(z.string().uuid()).min(2).max(500),
        dataVencimento: z.string(),
        descricao: z.string().max(300).optional(),
        numeroDocumento: z.string().max(60).optional(),
        formaPagamento: z.string().max(30).optional(),
        codigoBarras: z.string().max(60).optional(),
        motivo: z.string().max(300).optional(),
      }).parse(request.body)
      const r = await agruparTitulos(prisma, user.empresaId, b.tipo, { ...b, dataVencimento: new Date(b.dataVencimento) }, contextoDe(request, request.body))
      return reply.status(201).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/agrupamento/:tipo/:id/desfazer', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { tipo, id } = z.object({ tipo: tipoTitulo, id: z.string().uuid() }).parse(request.params)
      return await desfazerAgrupamento(prisma, user.empresaId, tipo, id, contextoDe(request, request.body))
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/agrupamento/:tipo/:id/originais', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { tipo, id } = z.object({ tipo: tipoTitulo, id: z.string().uuid() }).parse(request.params)
      return await listarOriginaisDaFatura(prisma, user.empresaId, tipo, id)
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Adiantamentos ----
  app.get('/adiantamentos', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const q = z.object({
        tipo: z.enum(['CLIENTE', 'FORNECEDOR']).optional(),
        status: z.enum(['ABERTO', 'COMPENSADO', 'DEVOLVIDO', 'CANCELADO']).optional(),
        parceiroId: z.string().uuid().optional(),
      }).parse(request.query)
      return await listarAdiantamentos(prisma, user.empresaId, q)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/adiantamentos/resumo', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      return await resumoAdiantamentos(prisma, user.empresaId)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/adiantamentos/alertas', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      return await alertasAdiantamentos(prisma, user.empresaId)
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/adiantamentos', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const b = z.object({
        tipo: z.enum(['CLIENTE', 'FORNECEDOR']),
        clienteId: z.string().uuid().nullable().optional(),
        fornecedorId: z.string().uuid().nullable().optional(),
        parceiroNome: z.string().max(200).nullable().optional(),
        parceiroDoc: z.string().max(20).nullable().optional(),
        descricao: z.string().min(1).max(300),
        valor: z.number().positive(),
        data: z.string().optional(),
        dataPrevista: z.string().nullable().optional(),
        contaFinanceiraId: z.string().uuid().nullable().optional(),
        referencia: z.string().max(60).nullable().optional(),
      }).parse(request.body)
      const r = await criarAdiantamento(prisma, user.empresaId, {
        ...b,
        data: b.data ? new Date(b.data) : undefined,
        dataPrevista: b.dataPrevista ? new Date(b.dataPrevista) : null,
      }, contextoDe(request, request.body))
      return reply.status(201).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/adiantamentos/:id/compensar', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = z.object({ tituloId: z.string().uuid(), valor: z.number().positive().optional() }).parse(request.body)
      return await compensarAdiantamento(prisma, user.empresaId, id, b, contextoDe(request, request.body))
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/adiantamentos/:id/devolver', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = z.object({ contaFinanceiraId: z.string().uuid().nullable().optional(), data: z.string().optional() }).parse(request.body ?? {})
      return await devolverAdiantamento(prisma, user.empresaId, id, { contaFinanceiraId: b.contaFinanceiraId, data: b.data ? new Date(b.data) : undefined }, contextoDe(request, request.body))
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Permissões por ação ----
  app.get('/permissoes/minhas', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId: string; perfil?: string }
      const perfil = user.perfil ?? (await prisma.usuario.findUnique({ where: { id: user.id }, select: { perfil: true } }))?.perfil
      return await acoesDoUsuario(user.empresaId, user.id, perfil)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/permissoes/usuarios', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId: string; perfil?: string }
      const perfil = user.perfil ?? (await prisma.usuario.findUnique({ where: { id: user.id }, select: { perfil: true } }))?.perfil
      if (perfil !== 'ADMIN' && perfil !== 'SUPER_ADMIN') return reply.status(403).send({ message: 'Só administradores gerenciam permissões' })
      const vinculos = await prisma.usuarioEmpresa.findMany({
        where: { empresaId: user.empresaId },
        select: { usuario: { select: { id: true, nome: true, email: true, perfil: true, status: true } } } as any,
      })
      const usuarios = (vinculos as any[]).map((v) => v.usuario).filter(Boolean)
      const lista = []
      for (const u of usuarios) {
        const r = await acoesDoUsuario(user.empresaId, u.id, u.perfil)
        lista.push({ id: u.id, nome: u.nome, email: u.email, perfil: u.perfil, ativo: u.status !== false, ...r })
      }
      return { acoes: ACOES_FINANCEIRO.map((a) => ({ codigo: a, rotulo: ROTULO_ACAO[a] })), usuarios: lista }
    } catch (e) { return tratar(reply, e) }
  })

  app.put('/permissoes/:usuarioId', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId: string; perfil?: string }
      const perfil = user.perfil ?? (await prisma.usuario.findUnique({ where: { id: user.id }, select: { perfil: true } }))?.perfil
      if (perfil !== 'ADMIN' && perfil !== 'SUPER_ADMIN') return reply.status(403).send({ message: 'Só administradores gerenciam permissões' })
      const { usuarioId } = z.object({ usuarioId: z.string().uuid() }).parse(request.params)
      const b = z.object({ acoes: z.array(z.string()).nullable() }).parse(request.body)
      const vinculo = await prisma.usuarioEmpresa.findFirst({ where: { usuarioId, empresaId: user.empresaId }, select: { usuarioId: true } })
      if (!vinculo) return reply.status(404).send({ message: 'Usuário não pertence a esta empresa' })
      await gravarAcoes(user.empresaId, usuarioId, b.acoes === null ? null : normalizarAcoes(b.acoes))
      await prisma.auditLog.create({
        data: {
          empresaId: user.empresaId, entidade: 'PERMISSAO_FINANCEIRO', entidadeId: usuarioId, acao: 'ALTERAR',
          descricao: b.acoes === null ? 'Permissões do financeiro voltaram ao padrão (tudo liberado)' : `Permissões do financeiro: ${normalizarAcoes(b.acoes).join(', ') || 'nenhuma ação'}`,
          usuarioId: user.id,
        },
      }).catch(() => {})
      return { ok: true }
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Importação de títulos em aberto (data de corte) ----
  app.post('/importar-titulos', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId: string }
      const b = z.object({
        conteudo: z.string().min(1).max(20_000_000),
        dataCorte: z.string(),
        simular: z.boolean().default(true),
        tipoPadrao: tipoTitulo.optional(),
      }).parse(request.body)
      return await importarTitulosEmAberto(prisma, user.empresaId, {
        conteudo: b.conteudo,
        dataCorte: new Date(b.dataCorte),
        simular: b.simular,
        tipoPadrao: b.tipoPadrao,
        usuarioId: user.id,
      })
    } catch (e) { return tratar(reply, e) }
  })
}
