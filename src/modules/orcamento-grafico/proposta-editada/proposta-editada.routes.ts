/**
 * Rotas da proposta comercial editada (prefixo /api/orcamento-grafico).
 * Ler/visualizar: qualquer usuário autenticado do Comercial. Criar, editar, ativar e excluir:
 * só quem tem a permissão `podeEditarProposta` (ADMIN sempre pode).
 */
import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import { blocosSchema, PropostaEditadaError } from './proposta-editada.types'
import {
  atualizarPropostaEditada, criarPropostaEditada, excluirPropostaEditada, gerarBufferPropostaEditada,
  listarPropostasEditadas, obterPropostaEditada, rascunhoInicial, renderizarPrevia,
} from './proposta-editada.service'

type Usuario = { id: string; empresaId: string; perfil: string; nome?: string }

export async function propostaEditadaRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  const paramsId = z.object({ id: z.string().uuid() })
  const paramsProp = z.object({ id: z.string().uuid(), propId: z.string().uuid() })

  async function exigirEdicao(user: Usuario, reply: FastifyReply): Promise<boolean> {
    const ok = await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarProposta')
    if (!ok) reply.status(403).send({ message: 'Sem permissão para editar a proposta.', code: 'PERMISSAO_NEGADA' })
    return ok
  }
  function tratar(e: unknown, reply: FastifyReply) {
    if (e instanceof PropostaEditadaError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
    throw e
  }

  app.get('/:id/propostas-editadas', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = paramsId.parse(request.params)
    try { return await listarPropostasEditadas(user.empresaId, id) } catch (e) { return tratar(e, reply) }
  })

  // Blocos iniciais gerados do orçamento (não grava): ponto de partida do editor.
  app.get('/:id/propostas-editadas/rascunho', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = paramsId.parse(request.params)
    if (!(await exigirEdicao(user, reply))) return
    try { return await rascunhoInicial(user.empresaId, id) } catch (e) { return tratar(e, reply) }
  })

  // Prévia em PDF do que está na tela (não grava).
  app.post('/:id/propostas-editadas/previa', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = paramsId.parse(request.params)
    if (!(await exigirEdicao(user, reply))) return
    const body = z.object({ blocos: blocosSchema, propostaId: z.string().uuid().optional() }).parse(request.body)
    try {
      const pdf = await renderizarPrevia(user.empresaId, id, body.blocos, body.propostaId)
      reply.header('Content-Type', 'application/pdf')
      reply.header('Content-Disposition', 'inline; filename="previa-proposta.pdf"')
      return reply.send(pdf)
    } catch (e) { return tratar(e, reply) }
  })

  app.get('/:id/propostas-editadas/:propId', async (request, reply) => {
    const user = request.user as Usuario
    const { id, propId } = paramsProp.parse(request.params)
    try { return await obterPropostaEditada(user.empresaId, id, propId) } catch (e) { return tratar(e, reply) }
  })

  app.get('/:id/propostas-editadas/:propId/pdf', async (request, reply) => {
    const user = request.user as Usuario
    const { id, propId } = paramsProp.parse(request.params)
    try {
      const pdf = await gerarBufferPropostaEditada(user.empresaId, id, propId)
      if (!pdf) return reply.status(404).send({ message: 'Proposta editada não encontrada.' })
      reply.header('Content-Type', 'application/pdf')
      reply.header('Content-Disposition', 'inline; filename="proposta-editada.pdf"')
      return reply.send(pdf)
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/:id/propostas-editadas', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = paramsId.parse(request.params)
    if (!(await exigirEdicao(user, reply))) return
    const body = z.object({
      nome: z.string().trim().min(1, 'Informe o nome da proposta').max(120),
      blocos: blocosSchema,
      ativa: z.boolean().default(true),
    }).parse(request.body)
    try {
      const r = await criarPropostaEditada(user.empresaId, id, { id: user.id, nome: user.nome }, body)
      return reply.status(201).send(r)
    } catch (e) { return tratar(e, reply) }
  })

  app.put('/:id/propostas-editadas/:propId', async (request, reply) => {
    const user = request.user as Usuario
    const { id, propId } = paramsProp.parse(request.params)
    if (!(await exigirEdicao(user, reply))) return
    const body = z.object({
      nome: z.string().trim().min(1).max(120).optional(),
      blocos: blocosSchema.optional(),
      ativa: z.boolean().optional(),
      atualizarValores: z.boolean().optional(),
    }).parse(request.body)
    try { return await atualizarPropostaEditada(user.empresaId, id, propId, body) } catch (e) { return tratar(e, reply) }
  })

  app.delete('/:id/propostas-editadas/:propId', async (request, reply) => {
    const user = request.user as Usuario
    const { id, propId } = paramsProp.parse(request.params)
    if (!(await exigirEdicao(user, reply))) return
    try { await excluirPropostaEditada(user.empresaId, id, propId); return reply.status(204).send() } catch (e) { return tratar(e, reply) }
  })
}
