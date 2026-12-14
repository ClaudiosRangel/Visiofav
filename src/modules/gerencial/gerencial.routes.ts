import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'
import {
  ehAdmin, gravarTelasDoUsuario, normalizarTelas, TELAS_GERENCIAL, telaGuard, telasDoUsuario,
  type TelaGerencial,
} from './gerencial-acesso.service'
import { paraIsoData, periodoDaMeta, resolverPeriodo, type Periodo } from './gerencial-periodo'
import { copiarMeta, gravarMeta, listarMetasDoAno, obterMeta } from './metas.service'
import { obterExecutiva } from './executiva.service'
import { obterComercial } from './comercial.service'
import { obterRentabilidade } from './rentabilidade.service'
import { obterProducaoOrcado } from './producao-orcado.service'
import { obterProducao } from './producao.service'
import { obterFinanceiroGerencial } from './financeiro-gerencial.service'
import { obterAlertas } from './alertas.service'
import { cmPorOrcamento, carregarOrcamentos } from './orcamentos-base'
import { ehGanho, mediaPonderada } from './gerencial-calculo'
import { gerarGerencialPdf } from './gerencial-pdf.service'
import {
  pdfAlertas, pdfComercial, pdfExecutiva, pdfFinanceiro, pdfProducao, pdfProducaoOrcado, pdfRentabilidade,
} from './gerencial-pdf-telas'

/**
 * Rotas do modulo Gerencial (spec gerencial-executivo). Prefixo: /api/gerencial.
 * Camada de leitura/agregacao. empresaId SEMPRE explicito (steering ATENCAO: o prismaScoped
 * nao isola SUPER_ADMIN). Acesso: moduloGuard('GERENCIAL') + telaGuard por tela.
 */
type User = { id: string; empresaId: string; perfil?: string }

const periodoSchema = z.object({
  inicio: z.string().optional(),
  fim: z.string().optional(),
})

function periodoDaQuery(query: unknown): Periodo {
  const q = periodoSchema.safeParse(query)
  return resolverPeriodo(q.success ? q.data.inicio : undefined, q.success ? q.data.fim : undefined)
}

function rotuloPeriodo(p: Periodo): string {
  const f = (d: Date) => d.toISOString().slice(0, 10).split('-').reverse().join('/')
  return `${f(p.inicio)} a ${f(p.fim)}`
}

const metaSchema = z.object({
  metaFaturamento: z.number().min(0).max(1e12),
  margemMinimaPerc: z.number().min(0).max(100).nullable().optional(),
  conversaoAlvoPerc: z.number().min(0).max(100).nullable().optional(),
  entregaNoPrazoPerc: z.number().min(0).max(100).nullable().optional(),
  limiteDesvioPerc: z.number().min(0).max(1000).nullable().optional(),
})

const periodoMetaSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)

async function exigirAdmin(request: FastifyRequest, reply: FastifyReply) {
  const user = request.user as User
  if (!ehAdmin(user.perfil)) {
    return reply.status(403).send({ message: 'Apenas administradores podem executar esta ação' })
  }
}

export async function gerencialRoutes(app: FastifyInstance) {
  // PDFs abrem em nova aba: aceita ?token= (mesmo padrao do Relatorio Mensal do PCP).
  app.addHook('onRequest', async (request) => {
    const q = request.query as { token?: string } | undefined
    if (q?.token && !request.headers.authorization) request.headers.authorization = `Bearer ${q.token}`
  })
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('GERENCIAL'))

  // ── Permissoes por tela ──────────────────────────────────────────────────
  app.get('/permissoes/minhas', async (request) => {
    const user = request.user as User
    const telas = await telasDoUsuario(user.empresaId, user.id, user.perfil)
    return { telas, admin: ehAdmin(user.perfil), todasAsTelas: TELAS_GERENCIAL }
  })

  app.get('/permissoes/usuarios', { preHandler: exigirAdmin }, async (request) => {
    const user = request.user as User
    const vinculos = await prisma.usuarioEmpresa.findMany({
      where: { empresaId: user.empresaId, modulos: { contains: 'GERENCIAL' } },
      select: { usuario: { select: { id: true, nome: true, email: true, perfil: true, status: true } } },
    })
    const usuarios = await Promise.all(
      vinculos.map(async (v) => ({
        id: v.usuario.id,
        nome: v.usuario.nome,
        email: v.usuario.email,
        perfil: v.usuario.perfil,
        ativo: v.usuario.status,
        telas: await telasDoUsuario(user.empresaId, v.usuario.id, v.usuario.perfil),
      })),
    )
    return { usuarios, todasAsTelas: TELAS_GERENCIAL }
  })

  app.put('/permissoes/:usuarioId', { preHandler: exigirAdmin }, async (request, reply) => {
    const user = request.user as User
    const params = z.object({ usuarioId: z.string().min(1) }).safeParse(request.params)
    const body = z.object({ telas: z.array(z.string()) }).safeParse(request.body)
    if (!params.success || !body.success) return reply.status(400).send({ message: 'Dados inválidos' })
    const vinculo = await prisma.usuarioEmpresa.findUnique({
      where: { usuarioId_empresaId: { usuarioId: params.data.usuarioId, empresaId: user.empresaId } },
      select: { modulos: true },
    })
    if (!vinculo) return reply.status(404).send({ message: 'Usuário não pertence a esta empresa' })
    const telas = normalizarTelas(body.data.telas)
    await gravarTelasDoUsuario(user.empresaId, params.data.usuarioId, telas)
    return { telas: telas.filter((t) => t !== 'metas') }
  })

  // ── Telas ────────────────────────────────────────────────────────────────
  app.get('/executiva', { preHandler: telaGuard('executiva') }, async (request) => {
    const user = request.user as User
    return obterExecutiva(user.empresaId, periodoDaQuery(request.query))
  })

  app.get('/comercial', { preHandler: telaGuard('comercial') }, async (request) => {
    const user = request.user as User
    return obterComercial(user.empresaId, periodoDaQuery(request.query))
  })

  app.get('/rentabilidade', { preHandler: telaGuard('rentabilidade') }, async (request) => {
    const user = request.user as User
    const periodo = periodoDaQuery(request.query)
    const meta = await obterMeta(user.empresaId, periodoDaMeta(periodo))
    return obterRentabilidade(user.empresaId, periodo, meta?.margemMinimaPerc ?? null)
  })

  app.get('/producao-orcado', { preHandler: telaGuard('producao-orcado') }, async (request) => {
    const user = request.user as User
    const periodo = periodoDaQuery(request.query)
    const meta = await obterMeta(user.empresaId, periodoDaMeta(periodo))
    return obterProducaoOrcado(user.empresaId, periodo, meta?.limiteDesvioPerc ?? null)
  })

  app.get('/producao', { preHandler: telaGuard('producao') }, async (request) => {
    const user = request.user as User
    return obterProducao(user.empresaId, periodoDaQuery(request.query))
  })

  app.get('/financeiro', { preHandler: telaGuard('financeiro') }, async (request) => {
    const user = request.user as User
    const periodo = periodoDaQuery(request.query)
    const orcs = await carregarOrcamentos(user.empresaId, periodo, ['APROVADO', 'CONVERTIDO'])
    const cms = await cmPorOrcamento(user.empresaId, orcs.map((o) => o.id), 400)
    const cmMedia = mediaPonderada(orcs.filter((o) => ehGanho(o.status)).slice(0, 400).map((o) => ({ valor: cms.get(o.id) ?? null, peso: o.valor })))
    return obterFinanceiroGerencial(user.empresaId, periodo, cmMedia)
  })

  app.get('/alertas', { preHandler: telaGuard('alertas') }, async (request) => {
    const user = request.user as User
    const alertas = await obterAlertas(user.empresaId, periodoDaQuery(request.query))
    return { alertas }
  })

  // ── Metas (cadastro novo) ────────────────────────────────────────────────
  app.get('/metas', { preHandler: telaGuard('metas') }, async (request, reply) => {
    const user = request.user as User
    const q = z.object({ ano: z.coerce.number().int().min(2000).max(2100).default(new Date().getUTCFullYear()) }).safeParse(request.query)
    if (!q.success) return reply.status(400).send({ message: 'Ano inválido' })
    return { ano: q.data.ano, metas: await listarMetasDoAno(user.empresaId, q.data.ano) }
  })

  app.put('/metas/:periodo', { preHandler: [telaGuard('metas'), exigirAdmin] }, async (request, reply) => {
    const user = request.user as User
    const periodo = periodoMetaSchema.safeParse((request.params as { periodo?: string }).periodo)
    const body = metaSchema.safeParse(request.body)
    if (!periodo.success || !body.success) return reply.status(400).send({ message: 'Dados da meta inválidos' })
    return gravarMeta(user.empresaId, {
      periodo: periodo.data,
      metaFaturamento: body.data.metaFaturamento,
      margemMinimaPerc: body.data.margemMinimaPerc ?? null,
      conversaoAlvoPerc: body.data.conversaoAlvoPerc ?? null,
      entregaNoPrazoPerc: body.data.entregaNoPrazoPerc ?? null,
      limiteDesvioPerc: body.data.limiteDesvioPerc ?? null,
    })
  })

  app.post('/metas/copiar', { preHandler: [telaGuard('metas'), exigirAdmin] }, async (request, reply) => {
    const user = request.user as User
    const body = z.object({ de: periodoMetaSchema, para: periodoMetaSchema }).safeParse(request.body)
    if (!body.success) return reply.status(400).send({ message: 'Períodos inválidos (AAAA-MM)' })
    const copia = await copiarMeta(user.empresaId, body.data.de, body.data.para)
    if (!copia) return reply.status(404).send({ message: 'Não há meta cadastrada no mês de origem' })
    return copia
  })

  // ── PDF ──────────────────────────────────────────────────────────────────
  app.get('/pdf/:tela', async (request, reply) => {
    const user = request.user as User
    const tela = (request.params as { tela?: string }).tela as TelaGerencial | undefined
    const permitidas: TelaGerencial[] = ['executiva', 'comercial', 'rentabilidade', 'producao-orcado', 'producao', 'financeiro', 'alertas']
    if (!tela || !permitidas.includes(tela)) return reply.status(404).send({ message: 'Tela sem exportação em PDF' })
    const telasUsuario = await telasDoUsuario(user.empresaId, user.id, user.perfil)
    if (!telasUsuario.includes(tela)) return reply.status(403).send({ message: 'Sem acesso a esta tela do Gerencial' })

    const periodo = periodoDaQuery(request.query)
    const rotulo = rotuloPeriodo(periodo)
    const meta = await obterMeta(user.empresaId, periodoDaMeta(periodo))
    let dados
    switch (tela) {
      case 'executiva':
        dados = pdfExecutiva(await obterExecutiva(user.empresaId, periodo), rotulo)
        break
      case 'comercial':
        dados = pdfComercial(await obterComercial(user.empresaId, periodo), rotulo)
        break
      case 'rentabilidade':
        dados = pdfRentabilidade(await obterRentabilidade(user.empresaId, periodo, meta?.margemMinimaPerc ?? null), rotulo)
        break
      case 'producao-orcado':
        dados = pdfProducaoOrcado(await obterProducaoOrcado(user.empresaId, periodo, meta?.limiteDesvioPerc ?? null), rotulo)
        break
      case 'producao':
        dados = pdfProducao(await obterProducao(user.empresaId, periodo), rotulo)
        break
      case 'financeiro':
        dados = pdfFinanceiro(await obterFinanceiroGerencial(user.empresaId, periodo, null), rotulo)
        break
      default:
        dados = pdfAlertas(await obterAlertas(user.empresaId, periodo), rotulo)
    }
    const pdf = await gerarGerencialPdf(user.empresaId, dados)
    reply.header('Content-Type', 'application/pdf')
    reply.header('Content-Disposition', `inline; filename="gerencial-${tela}-${paraIsoData(periodo.inicio)}.pdf"`)
    return reply.send(pdf)
  })
}
