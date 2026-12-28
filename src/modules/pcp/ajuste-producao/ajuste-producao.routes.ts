/**
 * PCP > Pedidos em Andamento > Ajuste de Produção. Prefixo /api/pcp/pedidos-andamento (rotas /:id/producao/...).
 *
 * Permissões (menu "pedidos-andamento"): visualizar (ver), ajustar-producao, reverter-producao.
 * `autorizar-falta-estoque` é conferida no supervisor que informa e-mail e senha, não em quem está logado.
 */
import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { moduloGuard } from '../../../middleware/modulo-guard'
import { verificarAcessoMenu } from '../permissoes-pcp.routes'
import {
  acaoDeAjusteLiberada,
  AjusteProducaoError,
  ajustarProducao,
  listarHistoricoAjustes,
  obterVisaoProducao,
  reverterAjuste,
  type AcaoAjuste,
} from './ajuste-producao.service'

type Usuario = { id: string; empresaId: string; perfil?: string }

function tratarErro(err: unknown, reply: FastifyReply) {
  if (err instanceof AjusteProducaoError) {
    return reply.status(err.statusCode).send({ message: err.message, code: err.code, ...(err.extra ?? {}) })
  }
  if (err instanceof z.ZodError) {
    const msg = err.issues.map((i) => `${i.path.join('.') || 'dados'}: ${i.message}`).join('; ')
    return reply.status(400).send({ message: `Dados inválidos — ${msg}`, code: 'DADOS_INVALIDOS' })
  }
  throw err
}

async function negarVer(user: Usuario, reply: FastifyReply) {
  if (await verificarAcessoMenu(user.empresaId, user.id, user.perfil, 'pedidos-andamento', 'visualizar')) return false
  reply.status(403).send({ message: 'Sem permissão para ver Pedidos em Andamento.', code: 'PERMISSAO_NEGADA' })
  return true
}

async function negarAcao(user: Usuario, acao: AcaoAjuste, reply: FastifyReply) {
  if (await acaoDeAjusteLiberada(user.empresaId, user.id, user.perfil, acao)) return false
  reply.status(403).send({ message: 'Sem permissão para esta ação de ajuste de produção.', code: 'PERMISSAO_NEGADA' })
  return true
}

const idSchema = z.object({ id: z.string().uuid() })
const autorizacaoSchema = z.object({ email: z.string().email(), senha: z.string().min(1) })
const alteracaoSchema = z.object({
  escopo: z.enum(['ITEM', 'PLANO']),
  alvoId: z.string().uuid().optional(),
  campo: z.string().min(1).max(120),
  valor: z.any(),
})
const corpoAjusteSchema = z.object({
  opId: z.string().uuid().optional(),
  itemId: z.string().uuid().optional(),
  alteracoes: z.array(alteracaoSchema).min(1).max(50),
  justificativa: z.string().max(1000).optional(),
  autorizacao: autorizacaoSchema.optional(),
})
const corpoReverterSchema = z.object({
  opId: z.string().uuid().optional(),
  itemId: z.string().uuid().optional(),
  ajusteId: z.string().uuid(),
  justificativa: z.string().max(1000).optional(),
  autorizacao: autorizacaoSchema.optional(),
  simular: z.boolean().optional(),
})
const corpoReverterTudoSchema = z.object({
  opId: z.string().uuid().optional(),
  itemId: z.string().uuid().optional(),
  justificativa: z.string().max(1000).optional(),
  autorizacao: autorizacaoSchema.optional(),
  simular: z.boolean().optional(),
})

export async function ajusteProducaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  // Visão: valor orçado × valor de produção por campo, e ajustes ativos.
  app.get('/:id/producao', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarVer(user, reply)) return
    try {
      const { id } = idSchema.parse(request.params)
      const sel = z.object({ opId: z.string().uuid().optional(), itemId: z.string().uuid().optional() }).parse(request.query)
      return await obterVisaoProducao(user.empresaId, id, sel)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  app.get('/:id/producao/historico', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarVer(user, reply)) return
    try {
      const { id } = idSchema.parse(request.params)
      return await listarHistoricoAjustes(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Simula: devolve diferenças, avisos e faltas sem gravar nada.
  app.post('/:id/producao/simular', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarAcao(user, 'ajustar-producao', reply)) return
    try {
      const { id } = idSchema.parse(request.params)
      const body = corpoAjusteSchema.parse(request.body)
      return await ajustarProducao({ empresaId: user.empresaId, usuarioId: user.id, pedidoId: id, ...body, simular: true })
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  app.post('/:id/producao/aplicar', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarAcao(user, 'ajustar-producao', reply)) return
    try {
      const { id } = idSchema.parse(request.params)
      const body = corpoAjusteSchema.parse(request.body)
      return await ajustarProducao({ empresaId: user.empresaId, usuarioId: user.id, pedidoId: id, ...body })
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // "Voltar ao orçado" de um campo.
  app.post('/:id/producao/reverter', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarAcao(user, 'reverter-producao', reply)) return
    try {
      const { id } = idSchema.parse(request.params)
      const body = corpoReverterSchema.parse(request.body)
      return await reverterAjuste({ empresaId: user.empresaId, usuarioId: user.id, pedidoId: id, ...body })
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // "Voltar ao orçado" da OP inteira.
  app.post('/:id/producao/reverter-tudo', async (request, reply) => {
    const user = request.user as Usuario
    if (await negarAcao(user, 'reverter-producao', reply)) return
    try {
      const { id } = idSchema.parse(request.params)
      const body = corpoReverterTudoSchema.parse(request.body)
      return await reverterAjuste({ empresaId: user.empresaId, usuarioId: user.id, pedidoId: id, ...body, tudo: true })
    } catch (err) {
      return tratarErro(err, reply)
    }
  })
}
