/**
 * Dados de programação da OP por item de orçamento. Prefixo /api/pcp/dados-op.
 *
 * Usado pela tela de Pedidos em Andamento (PCP) e pela tela do orçamento: as duas gravam e leem o MESMO
 * registro, e a emissão da OP (por qualquer caminho) lê dele para preencher entrega, prioridade, tags
 * e programação de entrega.
 *
 *  GET  /item/:itemId              dados salvos + sugestões + pendências + OP vinculada
 *  PUT  /item/:itemId              salva os dados
 *  GET  /item/:itemId/saldo-cartao busca o saldo do cartão no WMS/estoque
 *  POST /item/:itemId/gerar-op     (salva, se vierem dados) e emite a OP do item
 *  GET  /pedido/:pedidoId/itens    itens do orçamento do pedido, com a situação dos dados da OP
 */
import { exigirVariacaoCalculada, VariacaoProducaoError } from '../variacao-producao/variacao-producao.service'
import { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { verificarAcessoMenu } from '../permissoes-pcp.routes'
import { verificarPermissaoComercial } from '../../orcamento-grafico/permissoes-comercial.routes'
import { emitirOpDoCalculo, EmissaoOpError } from '../../orcamento-grafico/orcamento-grafico-op.service'
import { DadosOpError } from './dados-op.motor'
import { exigirLiberacaoPcp, LiberacaoPcpPendenteError } from '../../orcamento-grafico/handoff-comercial/liberacao-pcp-gate.service'
import { consultarSaldoCartao, listarItensDoPedido, obterDadosOp, salvarDadosOp } from './dados-op.service'

type Usuario = { id: string; empresaId: string; perfil?: string }

function tratarErro(err: unknown, reply: FastifyReply) {
  if (err instanceof DadosOpError) return reply.status(err.statusCode).send({ message: err.message, code: err.code, erros: err.erros })
  if (err instanceof EmissaoOpError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof VariacaoProducaoError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof LiberacaoPcpPendenteError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof z.ZodError) return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  throw err
}

/** Quem pode gravar: editar em Pedidos em Andamento (PCP) ou criar orçamento no Comercial. */
async function podeEscrever(u: Usuario): Promise<boolean> {
  if (await verificarAcessoMenu(u.empresaId, u.id, u.perfil, 'pedidos-andamento', 'editar')) return true
  return verificarPermissaoComercial(u.empresaId, u.id, u.perfil, 'podeCriarOrcamento')
}

async function podeVer(u: Usuario): Promise<boolean> {
  if (await verificarAcessoMenu(u.empresaId, u.id, u.perfil, 'pedidos-andamento', 'visualizar')) return true
  return verificarPermissaoComercial(u.empresaId, u.id, u.perfil, 'podeVerComercial')
}

const dadosSchema = z.object({
  prioridade: z.string().optional(),
  dataEntrega: z.string().nullable().optional(),
  entregas: z.array(z.object({ data: z.string(), quantidade: z.coerce.number() })).max(60).nullable().optional(),
  tipoOp: z.string().nullable().optional(),
  facaSituacao: z.string().optional(),
  numeroMatriz: z.string().nullable().optional(),
  cartaoSituacao: z.string().optional(),
  cartaoDescricao: z.string().nullable().optional(),
  cartaoKgEstoque: z.coerce.number().nullable().optional(),
  cartaoKgEncomendado: z.coerce.number().nullable().optional(),
  cartaoOrigem: z.string().optional(),
  excedentePerc: z.coerce.number().nullable().optional(),
  opReserva: z.boolean().optional(),
  tipoColagem: z.string().nullable().optional(),
  pasta: z.string().nullable().optional(),
  observacoes: z.string().nullable().optional(),
  obsImpressao: z.string().max(2000).nullable().optional(),
  obsAcabamentos: z.string().max(2000).nullable().optional(),
  obsMateriais: z.string().max(2000).nullable().optional(),
  obsPorAcabamento: z.array(z.object({ chave: z.string().max(300), texto: z.string().max(500) })).max(120).nullable().optional(),
  obsPorMaterial: z.array(z.object({ chave: z.string().max(300), texto: z.string().max(500) })).max(120).nullable().optional(),
})

const idItem = z.object({ itemId: z.string().uuid() })

export async function dadosOpRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  app.get('/item/:itemId', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { itemId } = idItem.parse(request.params)
      if (!(await podeVer(user))) return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      return await obterDadosOp(user.empresaId, itemId)
    } catch (e) { return tratarErro(e, reply) }
  })

  app.put('/item/:itemId', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { itemId } = idItem.parse(request.params)
      if (!(await podeEscrever(user))) return reply.status(403).send({ message: 'Sem permissão para alterar os dados da OP.', code: 'PERMISSAO_NEGADA' })
      return await salvarDadosOp(user.empresaId, itemId, user.id, dadosSchema.parse(request.body))
    } catch (e) { return tratarErro(e, reply) }
  })

  app.get('/item/:itemId/saldo-cartao', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { itemId } = idItem.parse(request.params)
      if (!(await podeVer(user))) return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      return await consultarSaldoCartao(user.empresaId, itemId)
    } catch (e) { return tratarErro(e, reply) }
  })

  app.post('/item/:itemId/gerar-op', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { itemId } = idItem.parse(request.params)
      if (!(await podeEscrever(user))) return reply.status(403).send({ message: 'Sem permissão para gerar a OP.', code: 'PERMISSAO_NEGADA' })
      const body = z.object({ dados: dadosSchema.optional(), opReserva: z.boolean().optional() }).parse(request.body ?? {})
      await exigirLiberacaoPcp(user.empresaId, itemId)
      await exigirVariacaoCalculada(user.empresaId, itemId)
      if (body.dados) await salvarDadosOp(user.empresaId, itemId, user.id, body.dados)
      const r = await emitirOpDoCalculo(itemId, { opReserva: body.opReserva }, user.id, user.empresaId)
      return reply.status(201).send({ op: r.op, avisos: r.avisos })
    } catch (e) { return tratarErro(e, reply) }
  })

  app.get('/pedido/:pedidoId/itens', async (request, reply) => {
    const user = request.user as Usuario
    try {
      const { pedidoId } = z.object({ pedidoId: z.string().uuid() }).parse(request.params)
      if (!(await podeVer(user))) return reply.status(403).send({ message: 'Sem permissão.', code: 'PERMISSAO_NEGADA' })
      return await listarItensDoPedido(user.empresaId, pedidoId)
    } catch (e) { return tratarErro(e, reply) }
  })
}
