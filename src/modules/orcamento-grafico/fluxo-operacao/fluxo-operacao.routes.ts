import { FastifyInstance, FastifyReply } from 'fastify'
import { authenticate } from '../../../middleware/authenticate'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import { FluxoOperacaoError, ehOperacao } from './fluxo-operacao.motor'
import { listarFluxos, obterFluxo, restaurarPadrao, salvarFluxo } from './fluxo-operacao.service'
import { concluirEtapaAtual, obterContextoFluxo, pedidoIdDoOrcamento } from './fluxo-pedido.service'
import { z } from 'zod'
import { obterConfiguracaoComercial, salvarConfiguracaoComercial } from './configuracao-comercial.service'
import { iniciarOrcamentoDoPedido, listarPedidosAguardandoOrcamento } from './orcamento-automatico.service'

type Usuario = { id: string; empresaId: string; perfil: string }

function erro(reply: FastifyReply, e: unknown) {
  if (e instanceof FluxoOperacaoError) {
    return reply.status(e.statusCode).send({ error: e.message, message: e.message, code: e.code, erros: e.erros })
  }
  throw e
}

/** Configuração do fluxo por operação (Comercial). Prefixo: /api/orcamento-grafico/comercial */
export async function fluxoOperacaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  app.get('/fluxos', async (request) => {
    const user = request.user as Usuario
    return { fluxos: await listarFluxos(user.empresaId) }
  })

  app.get<{ Params: { operacao: string } }>('/fluxos/:operacao', async (request, reply) => {
    const user = request.user as Usuario
    if (!ehOperacao(request.params.operacao)) return reply.status(404).send({ error: 'Operação desconhecida.' })
    return obterFluxo(user.empresaId, request.params.operacao)
  })

  app.put<{ Params: { operacao: string }; Body: { etapas?: unknown } }>('/fluxos/:operacao', async (request, reply) => {
    const user = request.user as Usuario
    if (!ehOperacao(request.params.operacao)) return reply.status(404).send({ error: 'Operação desconhecida.' })
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarCadastros'))) {
      return reply.status(403).send({ error: 'Sem permissão para editar fluxos.' })
    }
    try {
      return await salvarFluxo(user.empresaId, request.params.operacao, request.body?.etapas)
    } catch (e) {
      return erro(reply, e)
    }
  })

  app.post<{ Params: { operacao: string } }>('/fluxos/:operacao/restaurar', async (request, reply) => {
    const user = request.user as Usuario
    if (!ehOperacao(request.params.operacao)) return reply.status(404).send({ error: 'Operação desconhecida.' })
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarCadastros'))) {
      return reply.status(403).send({ error: 'Sem permissão para editar fluxos.' })
    }
    return restaurarPadrao(user.empresaId, request.params.operacao)
  })

  // ── Configuração do fluxo Comercial (flags por empresa) ───────────────────────────────────────

  app.get('/configuracao', async (request) => {
    const user = request.user as Usuario
    return obterConfiguracaoComercial(user.empresaId)
  })

  app.put('/configuracao', async (request, reply) => {
    const user = request.user as Usuario
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarCadastros'))) {
      return reply.status(403).send({ error: 'Sem permissão para editar a configuração.', message: 'Sem permissão para editar a configuração.' })
    }
    const body = z.object({ preOrcamentoVisivel: z.boolean().optional(), exigirConferenciaCalculo: z.boolean().optional() }).parse(request.body)
    return salvarConfiguracaoComercial(user.empresaId, body)
  })

  // ── Orçamento primeiro: pedidos que chegaram ao Orçamento e ainda não viraram orçamento ────────

  app.get('/pedidos-a-orcar', async (request, reply) => {
    const user = request.user as Usuario
    try {
      return { data: await listarPedidosAguardandoOrcamento(user.empresaId) }
    } catch (e) {
      return erro(reply, e)
    }
  })

  app.post('/pedidos/:id/iniciar-orcamento', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ tipoEmbalagemIdOverride: z.string().uuid().optional() }).parse(request.body ?? {})
    try {
      const r = await iniciarOrcamentoDoPedido(user.empresaId, id, user.id, user.perfil, body.tipoEmbalagemIdOverride)
      return reply.status(201).send(r)
    } catch (e) {
      const err = e as { statusCode?: number; code?: string; message?: string; name?: string }
      if (e instanceof FluxoOperacaoError) return erro(reply, e)
      if (err?.name === 'PedidoPropostaError' || typeof err?.statusCode === 'number') {
        return reply.status(err.statusCode ?? 400).send({ message: err.message, error: err.message, code: err.code })
      }
      throw e
    }
  })

  // ── Etapa atual do fluxo no pedido (banner "Concluir Orçamento" etc.) ──────────────────────────

  /** Contexto do fluxo de um Pedido/Proposta. */
  app.get('/pedidos/:id/fluxo', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await obterContextoFluxo(user.empresaId, id)
    } catch (e) {
      return erro(reply, e)
    }
  })

  /** Conclui a etapa atual do pedido e avança para a próxima etapa ativa. */
  app.post('/pedidos/:id/fluxo/concluir', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await concluirEtapaAtual(user.empresaId, id, user.id, user.perfil)
    } catch (e) {
      return erro(reply, e)
    }
  })

  /** Contexto do fluxo a partir do orçamento. `fluxo: null` quando o orçamento não tem pedido vinculado. */
  app.get('/orcamentos/:id/fluxo', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      const pedidoId = await pedidoIdDoOrcamento(user.empresaId, id)
      if (!pedidoId) return { fluxo: null }
      return { fluxo: await obterContextoFluxo(user.empresaId, pedidoId) }
    } catch (e) {
      return erro(reply, e)
    }
  })
}
