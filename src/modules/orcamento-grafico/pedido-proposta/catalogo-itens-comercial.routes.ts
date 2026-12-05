/**
 * Rotas do cadastro comercial de itens do portal/pedido (acabamentos, cartões, acondicionamento).
 * Prefixo /api/orcamento-grafico/comercial. Leitura: podeVerComercial. Escrita: podeEditarCadastros.
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import {
  CatalogoItemError, atualizarItem, criarItem, criarItensSugeridos, excluirItem, listarItens, validarTipo,
} from './catalogo-itens-comercial.service'

type Usuario = { id: string; empresaId: string; perfil?: string }

function tratar(err: unknown, reply: any) {
  if (err instanceof CatalogoItemError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof z.ZodError) return reply.status(400).send({ message: err.issues[0]?.message || 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  throw err
}

const corpo = z.object({
  nome: z.string().max(120),
  ordem: z.coerce.number().int().min(0).max(9999).optional(),
  status: z.boolean().optional(),
  vinculos: z.array(z.string().uuid()).max(200).optional(),
})

export async function catalogoItensComercialRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  async function exigir(user: Usuario, reply: any, escrita: boolean) {
    const perm = escrita ? 'podeEditarCadastros' : 'podeVerComercial'
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, perm))) {
      reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      return false
    }
    return true
  }

  app.get('/catalogo-itens/:tipo', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { tipo } = z.object({ tipo: z.string() }).parse(request.params)
      if (!(await exigir(user, reply, false))) return
      return await listarItens(user.empresaId, validarTipo(tipo))
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/catalogo-itens/:tipo', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { tipo } = z.object({ tipo: z.string() }).parse(request.params)
      if (!(await exigir(user, reply, true))) return
      return reply.status(201).send(await criarItem(user.empresaId, tipo, corpo.parse(request.body)))
    } catch (e) { return tratar(e, reply) }
  })

  app.put('/catalogo-itens/item/:id', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      if (!(await exigir(user, reply, true))) return
      return await atualizarItem(user.empresaId, id, corpo.partial().parse(request.body))
    } catch (e) { return tratar(e, reply) }
  })

  app.delete('/catalogo-itens/item/:id', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
      if (!(await exigir(user, reply, true))) return
      await excluirItem(user.empresaId, id)
      return reply.status(204).send()
    } catch (e) { return tratar(e, reply) }
  })

  // Carga inicial com os itens da reunião de 02/02/2026 (idempotente).
  app.post('/catalogo-itens/sugeridos', async (request, reply) => {
    const user = request.user as Usuario
    try {
      if (!(await exigir(user, reply, true))) return
      return await criarItensSugeridos(user.empresaId)
    } catch (e) { return tratar(e, reply) }
  })
}
