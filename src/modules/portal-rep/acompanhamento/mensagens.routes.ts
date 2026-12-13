/**
 * Chat representante x Comercial.
 *  Portal (portalRepAuth, prefixo /acompanhamento):
 *    GET  /mensagens/resumo                               conversas + não lidas do representante
 *    GET/POST /:solicitacaoId/mensagens                   lista (marca lidas) / envia
 *    PATCH/DELETE /:solicitacaoId/mensagens/:mensagemId   edita/exclui (só o autor, antes de ser vista)
 *    POST /:solicitacaoId/mensagens/:mensagemId/reacao    reage (AMEI | JOIA | BELEZA | null)
 *  ERP (authenticate, prefixo /api/orcamento-grafico):
 *    GET/POST /pedidos-proposta/:id/mensagens-rep         (compatível com a tela do pedido)
 *    GET  /mensagens-rep/resumo                           conversas + não lidas do Comercial
 *    GET  /mensagens-rep/orcamento/:orcamentoId           solicitação ligada ao orçamento + não lidas
 *    GET  /mensagens-rep/pedido/:id/nao-lidas             não lidas do pedido/proposta
 *    GET/POST /mensagens-rep/solicitacao/:solicitacaoId
 *    PATCH/DELETE /mensagens-rep/solicitacao/:solicitacaoId/:mensagemId
 *    POST /mensagens-rep/solicitacao/:solicitacaoId/:mensagemId/reacao
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { authenticate } from '../../../middleware/authenticate'
import { verificarPermissaoComercial } from '../../orcamento-grafico/permissoes-comercial.routes'
import { portalRepAuth } from '../auth/portal-rep-auth.middleware'
import {
  type Ator, type ArquivoMensagem, MensagemError, obterAnexoMensagem, REACOES, editarMensagem, enviarDoComercial, enviarDoRepresentante, excluirMensagem,
  exigirSolicitacao, listarMensagens, listarMensagensDoRepresentante, naoLidasDaSolicitacao, reagirMensagem,
  resumoConversas, solicitacaoDoOrcamento, solicitacaoDoPedido,
} from './mensagens.service'

function tratar(err: unknown, reply: any) {
  if (err instanceof MensagemError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof z.ZodError) return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  throw err
}

const corpo = z.object({ texto: z.string().max(4000).optional().default('') })
const pAnexo = z.object({ solicitacaoId: z.string().uuid(), mensagemId: z.string().uuid(), anexoId: z.string().uuid() })

/**
 * Lê o envio de uma mensagem: JSON { texto } ou multipart (campos "texto"/"duracaoSeg" ANTES do arquivo).
 */
async function lerEnvio(request: any): Promise<{ texto: string; anexo: ArquivoMensagem | null }> {
  if (typeof request.isMultipart === 'function' && request.isMultipart()) {
    let texto = ''
    let duracaoSeg: number | null = null
    let anexo: ArquivoMensagem | null = null
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        const buffer = await part.toBuffer()
        anexo = { nome: part.filename || 'anexo', mime: part.mimetype || '', buffer, duracaoSeg }
      } else if (part.fieldname === 'texto') {
        texto = String(part.value ?? '').slice(0, 4000)
      } else if (part.fieldname === 'duracaoSeg') {
        const n = Number(part.value)
        duracaoSeg = Number.isFinite(n) && n > 0 ? n : null
        if (anexo) anexo.duracaoSeg = duracaoSeg
      }
    }
    return { texto, anexo }
  }
  const { texto } = corpo.parse(request.body ?? {})
  return { texto, anexo: null }
}

function enviarBinario(reply: any, a: { nome: string; tipo: string; dados: Buffer }) {
  return reply
    .header('Content-Type', a.tipo)
    .header('Content-Length', a.dados.length)
    .header('Content-Disposition', `inline; filename="${encodeURIComponent(a.nome)}"`)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Cache-Control', 'private, max-age=3600')
    .send(a.dados)
}
const corpoReacao = z.object({ reacao: z.enum(REACOES).nullable() })
const pSol = z.object({ solicitacaoId: z.string().uuid() })
const pMsg = z.object({ solicitacaoId: z.string().uuid(), mensagemId: z.string().uuid() })

// ============================================================================
// Portal do Representante
// ============================================================================

export async function portalRepMensagensRoutes(app: FastifyInstance) {
  async function atorRep(request: any): Promise<Ator> {
    const { empresaId, vendedorId } = request.portalRepUser
    const v = await prisma.vendedor.findFirst({ where: { id: vendedorId, empresaId }, select: { nome: true } })
    return { tipo: 'REPRESENTANTE', autorId: vendedorId, nome: v?.nome ?? 'Representante' }
  }

  app.get('/mensagens/resumo', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { empresaId, vendedorId } = request.portalRepUser
      return await resumoConversas(empresaId, 'REPRESENTANTE', vendedorId)
    } catch (e) { return tratar(e, reply) }
  })

  app.get('/:solicitacaoId/mensagens', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { solicitacaoId } = pSol.parse(request.params)
      const { empresaId, vendedorId } = request.portalRepUser
      return await listarMensagensDoRepresentante(empresaId, vendedorId, solicitacaoId, await atorRep(request))
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/:solicitacaoId/mensagens', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { solicitacaoId } = pSol.parse(request.params)
      const { texto, anexo } = await lerEnvio(request)
      const u = request.portalRepUser
      return reply.status(201).send(await enviarDoRepresentante(u.empresaId, u.vendedorId, solicitacaoId, texto, anexo))
    } catch (e) { return tratar(e, reply) }
  })

  app.get('/:solicitacaoId/mensagens/:mensagemId/anexos/:anexoId', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { solicitacaoId, mensagemId, anexoId } = pAnexo.parse(request.params)
      const { empresaId, vendedorId } = request.portalRepUser
      await listarMensagensDoRepresentanteGuard(empresaId, vendedorId, solicitacaoId)
      return enviarBinario(reply, await obterAnexoMensagem(empresaId, solicitacaoId, mensagemId, anexoId))
    } catch (e) { return tratar(e, reply) }
  })
  app.patch('/:solicitacaoId/mensagens/:mensagemId', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { solicitacaoId, mensagemId } = pMsg.parse(request.params)
      const { texto } = corpo.parse(request.body)
      const { empresaId, vendedorId } = request.portalRepUser
      await listarMensagensDoRepresentanteGuard(empresaId, vendedorId, solicitacaoId)
      return await editarMensagem(empresaId, solicitacaoId, mensagemId, await atorRep(request), texto)
    } catch (e) { return tratar(e, reply) }
  })

  app.delete('/:solicitacaoId/mensagens/:mensagemId', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { solicitacaoId, mensagemId } = pMsg.parse(request.params)
      const { empresaId, vendedorId } = request.portalRepUser
      await listarMensagensDoRepresentanteGuard(empresaId, vendedorId, solicitacaoId)
      return await excluirMensagem(empresaId, solicitacaoId, mensagemId, await atorRep(request))
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/:solicitacaoId/mensagens/:mensagemId/reacao', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { solicitacaoId, mensagemId } = pMsg.parse(request.params)
      const { reacao } = corpoReacao.parse(request.body)
      const { empresaId, vendedorId } = request.portalRepUser
      await listarMensagensDoRepresentanteGuard(empresaId, vendedorId, solicitacaoId)
      return await reagirMensagem(empresaId, solicitacaoId, mensagemId, await atorRep(request), reacao)
    } catch (e) { return tratar(e, reply) }
  })
}

/** O representante só mexe em conversas de solicitações do próprio vendedor. */
async function listarMensagensDoRepresentanteGuard(empresaId: string, vendedorId: string, solicitacaoId: string) {
  const s = await prisma.solicitacaoOrcamentoRep.findFirst({ where: { id: solicitacaoId, empresaId, vendedorId }, select: { id: true } })
  if (!s) throw new MensagemError(404, 'Solicitação não encontrada.', 'NAO_ENCONTRADO')
}

// ============================================================================
// ERP (Comercial)
// ============================================================================

type Usuario = { id: string; empresaId: string; perfil?: string; nome?: string }

export async function erpMensagensRepRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  const atorErp = (user: Usuario): Ator => ({ tipo: 'COMERCIAL', autorId: user.id, nome: user.nome ?? 'Comercial' })

  async function permitido(user: Usuario, reply: any): Promise<boolean> {
    if (await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial')) return true
    reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
    return false
  }

  // --- por Pedido/Proposta (tela do pedido) ---
  app.get('/pedidos-proposta/:id/mensagens-rep', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      if (!(await permitido(user, reply))) return
      return await listarMensagens(user.empresaId, await solicitacaoDoPedido(user.empresaId, id), atorErp(user))
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/pedidos-proposta/:id/mensagens-rep', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      if (!(await permitido(user, reply))) return
      const { texto, anexo } = await lerEnvio(request)
      const solicitacaoId = await solicitacaoDoPedido(user.empresaId, id)
      return reply.status(201).send(await enviarDoComercial(user.empresaId, solicitacaoId, atorErp(user), texto, anexo))
    } catch (e) { return tratar(e, reply) }
  })

  // --- resumo e atalhos ---
  app.get('/mensagens-rep/resumo', async (request, reply) => {
    const user = request.user as Usuario
    try {
      if (!(await permitido(user, reply))) return
      return await resumoConversas(user.empresaId, 'COMERCIAL')
    } catch (e) { return tratar(e, reply) }
  })

  app.get('/mensagens-rep/orcamento/:orcamentoId', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { orcamentoId } = z.object({ orcamentoId: z.string().uuid() }).parse(request.params)
      if (!(await permitido(user, reply))) return
      const solicitacaoId = await solicitacaoDoOrcamento(user.empresaId, orcamentoId)
      return { solicitacaoId, naoLidas: solicitacaoId ? await naoLidasDaSolicitacao(user.empresaId, solicitacaoId, 'COMERCIAL') : 0 }
    } catch (e) { return tratar(e, reply) }
  })

  app.get('/mensagens-rep/pedido/:id/nao-lidas', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      if (!(await permitido(user, reply))) return
      const solicitacaoId = await solicitacaoDoPedido(user.empresaId, id)
      return { solicitacaoId, naoLidas: await naoLidasDaSolicitacao(user.empresaId, solicitacaoId, 'COMERCIAL') }
    } catch (e) { return tratar(e, reply) }
  })

  // --- por solicitação ---
  app.get('/mensagens-rep/solicitacao/:solicitacaoId', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { solicitacaoId } = pSol.parse(request.params)
      if (!(await permitido(user, reply))) return
      await exigirSolicitacao(user.empresaId, solicitacaoId)
      return await listarMensagens(user.empresaId, solicitacaoId, atorErp(user))
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/mensagens-rep/solicitacao/:solicitacaoId', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { solicitacaoId } = pSol.parse(request.params)
      if (!(await permitido(user, reply))) return
      const { texto, anexo } = await lerEnvio(request)
      return reply.status(201).send(await enviarDoComercial(user.empresaId, solicitacaoId, atorErp(user), texto, anexo))
    } catch (e) { return tratar(e, reply) }
  })

  app.get('/mensagens-rep/solicitacao/:solicitacaoId/:mensagemId/anexos/:anexoId', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { solicitacaoId, mensagemId, anexoId } = pAnexo.parse(request.params)
      if (!(await permitido(user, reply))) return
      await exigirSolicitacao(user.empresaId, solicitacaoId)
      return enviarBinario(reply, await obterAnexoMensagem(user.empresaId, solicitacaoId, mensagemId, anexoId))
    } catch (e) { return tratar(e, reply) }
  })
  app.patch('/mensagens-rep/solicitacao/:solicitacaoId/:mensagemId', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { solicitacaoId, mensagemId } = pMsg.parse(request.params)
      const { texto } = corpo.parse(request.body)
      if (!(await permitido(user, reply))) return
      return await editarMensagem(user.empresaId, solicitacaoId, mensagemId, atorErp(user), texto)
    } catch (e) { return tratar(e, reply) }
  })

  app.delete('/mensagens-rep/solicitacao/:solicitacaoId/:mensagemId', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { solicitacaoId, mensagemId } = pMsg.parse(request.params)
      if (!(await permitido(user, reply))) return
      return await excluirMensagem(user.empresaId, solicitacaoId, mensagemId, atorErp(user))
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/mensagens-rep/solicitacao/:solicitacaoId/:mensagemId/reacao', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { solicitacaoId, mensagemId } = pMsg.parse(request.params)
      const { reacao } = corpoReacao.parse(request.body)
      if (!(await permitido(user, reply))) return
      return await reagirMensagem(user.empresaId, solicitacaoId, mensagemId, atorErp(user), reacao)
    } catch (e) { return tratar(e, reply) }
  })
}
