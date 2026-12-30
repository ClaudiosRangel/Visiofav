import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../../../middleware/authenticate'
import { obterComissoes } from './comissoes.service'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import { podeAlterarComissao } from '../handoff-comercial/efetivacao.motor'
import { responsaveisDoOrcamento } from '../handoff-comercial/efetivacao.service'
import { prisma } from '../../../lib/prisma'
import { ComissaoError, recarregarAgentesDoCliente, salvarAgentesDoOrcamento } from '../../comissao-agentes/comissao-agentes.service'
import { obterDadosItem } from './dados-item.service'
import { marcarPrecisaRecalcular } from '../prazo-orcamento.service'
import { obterFechamentoTotalizador } from './fechamento-totalizador.service'
import { margemMinimaPerc, margemSobrePreco, situacaoMargem } from '../margem-minima'
import { z } from 'zod'
import { HierarquiaError, paramsItemSchema, paramsOrcamentoSchema, paramsPlanoSchema } from './hierarquia-common'
import { copiarItem, obterItemHidratado } from './item-copia.service'
import { listarItensResumo } from './item-resumo.service'
import { criarSuporteNc } from './suporte-nc.service'
import { LIMITE_PLANOS_POR_ITEM, listarPlanosDoItem, obterPlanoDoItem, reordenarPlanos } from './planos-ordem.service'

/** Corpo do PATCH .../planos/reordenar. */
const reordenarBodySchema = z.object({
  ordem: z.array(z.string().uuid()).min(1).max(LIMITE_PLANOS_POR_ITEM * 5),
})

/**
 * Rotas da hierarquia Orçamento → Item → Plano (spec orcamento-grafico-hierarquia-item-plano).
 * Registradas em server.ts com o prefixo /api/orcamento-grafico.
 *
 * Regras:
 *  - `authenticate` + empresaId EXPLÍCITO em toda consulta (SUPER_ADMIN não isola);
 *  - 404 idêntico para inexistente e de outra empresa, sem eco de campos;
 *  - NENHUMA rota chama o motor (`calcularOrcamentoGrafico`) nem `ancorarCustoCalcgraf`.
 */

type UsuarioToken = { id: string; empresaId: string }

async function tratar<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof HierarquiaError) {
      return reply.status(err.statusCode).send({ message: err.message, ...(err.detalhes ?? {}) })
    }
    throw err
  }
}

async function tratarComissao<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await tratar(reply, fn)
  } catch (err) {
    if (err instanceof ComissaoError) return reply.status(err.statusCode).send({ message: err.message })
    throw err
  }
}

/**
 * O percentual de comissao so muda pelo responsavel pelo orcamento, por admins ou por quem tiver a permissao
 * "Alterar comissao" (supervisores autorizados). Devolve a resposta de erro, ou null quando pode seguir.
 */
async function usuarioPodeAlterarComissao(request: FastifyRequest, orcamentoId: string): Promise<boolean | null> {
  const user = request.user as UsuarioToken & { perfil?: string }
  const responsaveis = await responsaveisDoOrcamento(user.empresaId, orcamentoId)
  if (!responsaveis) return null
  const temPermissao = await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeAlterarComissao')
  return podeAlterarComissao({ usuarioId: user.id, responsaveisIds: responsaveis, perfil: user.perfil, temPermissao })
}

async function negarSeSemPermissaoComissao(request: FastifyRequest, reply: FastifyReply, orcamentoId: string) {
  const pode = await usuarioPodeAlterarComissao(request, orcamentoId)
  if (pode === null) return reply.status(404).send({ message: 'Orçamento não encontrado' })
  if (pode) return null
  return reply.status(403).send({
    message: 'O percentual de comissão só pode ser alterado pelo responsável pelo orçamento, por supervisor autorizado ou por administrador.',
    code: 'COMISSAO_PROTEGIDA',
  })
}

function empresaDe(request: FastifyRequest): string {
  return (request.user as UsuarioToken).empresaId
}

export async function hierarquiaRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // Grid_Itens (leve, sem resultadoCalculo).
  app.get('/:id/itens-resumo', async (request, reply) => {
    const { id } = paramsOrcamentoSchema.parse(request.params)
    return tratar(reply, async () => ({ itens: await listarItensResumo(id, empresaDe(request)) }))
  })

  // Painel_Dados_Item (somente leitura).
  app.get('/:id/itens/:itemId/dados-item', async (request, reply) => {
    const { id, itemId } = paramsItemSchema.parse(request.params)
    return tratar(reply, () => obterDadosItem(id, itemId, empresaDe(request)))
  })

  // Aba Fechamento (totalizador; lê só o persistido).
  app.get('/:id/fechamento-totalizador', async (request, reply) => {
    const { id } = paramsOrcamentoSchema.parse(request.params)
    return tratar(reply, async () => {
      const empresaId = empresaDe(request)
      const [fechamento, minima] = await Promise.all([
        obterFechamentoTotalizador(id, empresaId),
        margemMinimaPerc(empresaId).catch(() => 0),
      ])
      // Margem entre custo e preço de cada tiragem frente à mínima configurada (spec orcamento-prazos-cliente-margem R5).
      return {
        ...fechamento,
        margemMinima: minima,
        linhas: fechamento.linhas.map((l) => {
          const margemSobre = margemSobrePreco(l.valorTotal, l.custoProducao)
          return { ...l, margemSobrePreco: margemSobre, situacaoMargem: situacaoMargem(margemSobre, minima) }
        }),
      }
    })
  })

  // Aba Comissões.
  app.get('/:id/comissoes', async (request, reply) => {
    const { id } = paramsOrcamentoSchema.parse(request.params)
    return tratar(reply, async () => {
      const dados = await obterComissoes(id, empresaDe(request))
      const pode = await usuarioPodeAlterarComissao(request, id)
      return { ...dados, podeAlterarPercentual: pode !== false }
    })
  })

  // Aba Comissões: grava os agentes do orçamento (% editável). Recalcule os itens para o preço refletir.
  app.put('/:id/comissoes', async (request, reply) => {
    const { id } = paramsOrcamentoSchema.parse(request.params)
    const body = z
      .object({
        agentes: z
          .array(z.object({ vendedorId: z.string().uuid(), papel: z.string().min(1).max(10), percentual: z.number().min(0).max(100) }))
          .max(20),
      })
      .parse(request.body)
    const negado = await negarSeSemPermissaoComissao(request, reply, id)
    if (negado) return negado
    return tratarComissao(reply, async () => {
      await salvarAgentesDoOrcamento(prisma, empresaDe(request), id, body.agentes)
      // A comissão entra no CEV: o preço já calculado fica desatualizado até recalcular.
      await marcarPrecisaRecalcular(empresaDe(request), id)
      return obterComissoes(id, empresaDe(request))
    })
  })

  // Aba Comissões: recarrega os agentes do cadastro do cliente (descarta ajustes).
  app.post('/:id/comissoes/recarregar', async (request, reply) => {
    const { id } = paramsOrcamentoSchema.parse(request.params)
    const negado = await negarSeSemPermissaoComissao(request, reply, id)
    if (negado) return negado
    return tratarComissao(reply, async () => {
      await recarregarAgentesDoCliente(prisma, empresaDe(request), id)
      await marcarPrecisaRecalcular(empresaDe(request), id)
      return obterComissoes(id, empresaDe(request))
    })
  })

  // Item hidratado (ITEM_SELECT_HIDRATACAO + aproveitamentoManual).
  app.get('/:id/itens/:itemId', async (request, reply) => {
    const { id, itemId } = paramsItemSchema.parse(request.params)
    return tratar(reply, () => obterItemHidratado(id, itemId, empresaDe(request)))
  })

  // Planos do item (select do GET /:id + especificacao).
  app.get('/:id/itens/:itemId/planos', async (request, reply) => {
    const { id, itemId } = paramsItemSchema.parse(request.params)
    return tratar(reply, () => listarPlanosDoItem(id, itemId, empresaDe(request)))
  })

  app.get('/:id/itens/:itemId/planos/:planoId', async (request, reply) => {
    const { id, itemId, planoId } = paramsPlanoSchema.parse(request.params)
    return tratar(reply, () => obterPlanoDoItem(id, itemId, planoId, empresaDe(request)))
  })

  // Reordenar planos (permutação exata; duas fases; sem reconsolidar custo).
  app.patch('/:id/itens/:itemId/planos/reordenar', async (request, reply) => {
    const { id, itemId } = paramsItemSchema.parse(request.params)
    const { ordem } = reordenarBodySchema.parse(request.body)
    return tratar(reply, () => reordenarPlanos(id, itemId, empresaDe(request), ordem))
  })

  // Suporte Não Cadastrado (Fase 4, R12): SuporteGrafico + PrecoMateriaPrima provisório numa transação.
  // 201 = criado; 200 = DUPLICADO ou CRIADO reaproveitando o existente (`confirmarExistente`).
  app.post('/suportes-nao-cadastrados', async (request, reply) => {
    return tratar(reply, async () => {
      const { status, corpo } = await criarSuporteNc(empresaDe(request), request.body)
      return reply.status(status).send(corpo)
    })
  })

  // Copiar item (sem recálculo).
  app.post('/:id/itens/:itemId/copiar', async (request, reply) => {
    const { id, itemId } = paramsItemSchema.parse(request.params)
    return tratar(reply, async () => {
      const copia = await copiarItem(id, itemId, empresaDe(request), undefined, (request.user as UsuarioToken).id)
      return reply.status(201).send(copia)
    })
  })
}
