/**
 * Rotas do Board da Pré-Impressão (spec comercial-pre-impressao-board).
 * Prefixo /api/orcamento-grafico. authenticate + permissão + empresaId explícito.
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { guardaSetorPedido, guardaSetorPedidoPorQuery } from '../fluxo-operacao/fluxo-guard'
import { definirSiglaPedido, SiglaAcabadoError } from './sigla-acabado.service'
import { obterResumoTecnicoPedido } from './pedido-resumo.service'
import { preOrcamentoVisivel } from '../fluxo-operacao/configuracao-comercial.service'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import {
  garantirBoard,
  obterBoard,
  listarPedidosEmPreImpressao,
  mudarStatusEtapa,
  obterFacaPedido,
  salvarFacaPedido,
  obterFichaRascunho,
  salvarFichaRascunho,
  publicarFichaDoPedido,
  obterPreCalculo,
  solicitarPreCalculo,
  concluirPreCalculo,
} from './pre-impressao.service'
import { PreImpressaoError, ETAPAS, STATUS_VALIDOS } from './pre-impressao.motor'

type Usuario = { id: string; empresaId: string; perfil?: string }

function tratarErro(err: unknown, reply: any) {
  if (err instanceof PreImpressaoError) {
    return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  }
  if (err instanceof z.ZodError) {
    return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  }
  throw err
}

export async function preImpressaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // Lista pedidos em pré-impressão com resumo do board.
  app.get('/pre-impressao/pedidos', async (request, reply) => {
    const user = request.user as Usuario
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      return await listarPedidosEmPreImpressao(user.empresaId)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Board de um pedido.
  // Resumo tecnico compacto do pedido + orcamento (sem valores), para a Pre-impressao.
  app.get('/pedidos-proposta/:id/resumo-tecnico', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      return await obterResumoTecnicoPedido(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })
  app.get('/pedidos-proposta/:id/board', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await obterBoard(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Cria/garante o board (pedidos antigos).
  app.post('/pedidos-proposta/:id/board/garantir', { preHandler: guardaSetorPedido('PRE_IMPRESSAO') }, async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      return await garantirBoard(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Faca do pedido (imagem + nº da matriz) — preenchida pela Pré-Impressão.
  app.get('/pedidos-proposta/:id/faca', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await obterFacaPedido(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  app.put('/pedidos-proposta/:id/faca', { preHandler: guardaSetorPedido('PRE_IMPRESSAO') }, async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      imagemFaca: z.string().max(11_000_000).nullable().optional(),
      numeroMatriz: z.string().max(200).nullable().optional(),
    }).parse(request.body)
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      return await salvarFacaPedido(user.empresaId, id, user.id, body)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Ficha Master em rascunho (Pré-Impressão). Só vai ao cadastro do produto
  // depois da aprovação da arte pelo cliente.
  app.get('/pedidos-proposta/:id/ficha-rascunho', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await obterFichaRascunho(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Ficha Master em rascunho: Orçamento, Pedido/Proposta e Pré-impressão alimentam (?setor=...; padrão
  // PRE_IMPRESSAO). A imagem da faca atual continua exclusiva da Pré-impressão.
  app.put('/pedidos-proposta/:id/ficha-rascunho', { preHandler: guardaSetorPedidoPorQuery('PRE_IMPRESSAO') }, async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { setor } = z.object({ setor: z.enum(['COMERCIAL', 'ORCAMENTO', 'PRE_IMPRESSAO']).default('PRE_IMPRESSAO') }).parse(request.query)
    const body = z.object({
      rascunho: z.any().optional(),
      imagemFaca: z.string().max(11_000_000).nullable().optional(),
      numeroMatriz: z.string().max(200).nullable().optional(),
    }).parse(request.body)
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      if (setor !== 'PRE_IMPRESSAO' && body.imagemFaca !== undefined) {
        return reply.status(403).send({ message: 'Somente a Pré-impressão altera a imagem da faca.', code: 'FACA_SOMENTE_PRE_IMPRESSAO' })
      }
      return await salvarFichaRascunho(user.empresaId, id, user.id, body)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })
  // Sigla Acabado do pedido: grava no pedido, nos itens do orçamento e na ficha (?setor=...).
  app.put('/pedidos-proposta/:id/sigla', { preHandler: guardaSetorPedidoPorQuery('COMERCIAL') }, async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ siglaAcabado: z.string().max(60).nullable() }).parse(request.body)
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      return await definirSiglaPedido(user.empresaId, id, body.siglaAcabado)
    } catch (err) {
      if (err instanceof SiglaAcabadoError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
      return tratarErro(err, reply)
    }
  })

  // Publicação manual (quando a aprovação da arte foi registrada manualmente).
  app.post('/pedidos-proposta/:id/ficha-rascunho/publicar', { preHandler: guardaSetorPedido('PRE_IMPRESSAO') }, async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      const r = await publicarFichaDoPedido(user.empresaId, id, user.id)
      if (!r.publicada) {
        const msg = r.motivo === 'SEM_PRODUTO'
          ? 'Este pedido não tem produto cadastrado vinculado. Vincule um produto para publicar a ficha.'
          : 'A arte ainda não foi aprovada pelo cliente.'
        return reply.status(409).send({ message: msg, code: r.motivo })
      }
      return r
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Pré-cálculo (auxiliar da pré-impressão; não substitui o envio ao orçamento).
  app.get('/pedidos-proposta/:id/pre-calculo', async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await obterPreCalculo(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  app.post('/pedidos-proposta/:id/pre-calculo/solicitar', { preHandler: guardaSetorPedido('PRE_IMPRESSAO') }, async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ observacao: z.string().max(2000).optional() }).parse(request.body ?? {})
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      if (!(await preOrcamentoVisivel(user.empresaId))) {
        return reply.status(409).send({ message: 'O pré-orçamento está desativado. Ative em Comercial > Configuração para voltar a usar.', code: 'PRE_ORCAMENTO_DESATIVADO' })
      }
      return await solicitarPreCalculo(user.empresaId, id, user.id, body.observacao)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  app.post('/pedidos-proposta/:id/pre-calculo/concluir', { preHandler: guardaSetorPedido('PRE_IMPRESSAO') }, async (request, reply) => {
    const user = request.user as Usuario
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ observacao: z.string().max(2000).optional() }).parse(request.body ?? {})
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      return await concluirPreCalculo(user.empresaId, id, user.id, body.observacao)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // Muda o status de uma etapa do board. A Pré-impressão inicia/volta a etapa (?setor=PRE_IMPRESSAO, padrão);
  // a CONCLUSÃO é do operador do Pedido/Proposta (?setor=COMERCIAL) e exige a permissão podeConcluirEtapas.
  app.patch('/pedidos-proposta/:id/board/:etapa', { preHandler: guardaSetorPedidoPorQuery('PRE_IMPRESSAO') }, async (request, reply) => {
    const user = request.user as Usuario
    const { id, etapa } = z.object({
      id: z.string().uuid(),
      etapa: z.enum(ETAPAS as [string, ...string[]]),
    }).parse(request.params)
    const { setor } = z.object({ setor: z.enum(['COMERCIAL', 'ORCAMENTO', 'PRE_IMPRESSAO']).default('PRE_IMPRESSAO') }).parse(request.query)
    const body = z.object({
      status: z.enum(STATUS_VALIDOS as [string, ...string[]]),
      observacao: z.string().max(500).optional(),
    }).parse(request.body)
    try {
      if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeVerComercial'))) {
        return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      }
      if (body.status === 'CONCLUIDA') {
        if (setor === 'PRE_IMPRESSAO') {
          return reply.status(403).send({ message: 'A conclusão das etapas é feita pelo operador do Pedido/Proposta.', code: 'CONCLUSAO_SOMENTE_PEDIDO' })
        }
        if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeConcluirEtapas'))) {
          return reply.status(403).send({ message: 'Sem permissão para concluir etapas.', code: 'PERMISSAO_NEGADA' })
        }
      }
      return await mudarStatusEtapa(user.empresaId, id, etapa, body.status, user.id, body.observacao)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })
}
