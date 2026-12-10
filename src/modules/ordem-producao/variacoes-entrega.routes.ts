import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'
import { baseContagem, tiragemDaEtapa } from '../pcp/base-contagem.service'
import { calcularStatusEntregas, produzidoUltimaEtapaEmUnidades } from '../pcp/entregas-status.motor'

const idParamsSchema = z.object({ id: z.string().uuid() })

const variacaoSchema = z.object({
  codigoProduto: z.string().min(1).max(60),
  descricao: z.string().min(1).max(200),
  quantidade: z.number().positive(),
  cor: z.string().max(50).optional().nullable(),
  observacao: z.string().optional().nullable(),
  sequencia: z.number().int().positive().optional().default(1),
})

const programacaoSchema = z.object({
  dataEntrega: z.string(),
  quantidade: z.number().positive(),
  codigoPedido: z.string().max(30).optional().nullable(),
  status: z.enum(['PENDENTE', 'PRODUZIDO', 'EXPEDIDO']).optional().default('PENDENTE'),
  observacao: z.string().optional().nullable(),
})

/**
 * Data de entrega da OP = a da próxima programação de entrega ainda não expedida. Aplica o
 * mesmo registro da alteração pelo cabeçalho: guarda a data original na 1ª mudança, conta as
 * remarcações e grava log. Sem entregas pendentes, não mexe na OP.
 */
export async function sincronizarEntregaDaOp(opId: string, usuarioId: string) {
  const op = await prisma.ordemProducao.findUnique({
    where: { id: opId },
    select: { id: true, status: true, dataEntregaPrevista: true, dataEntregaOriginal: true, vezesPostergada: true },
  })
  if (!op || ['CONCLUIDA', 'CANCELADA'].includes(op.status)) return
  const proxima = await prisma.programacaoEntrega.findFirst({
    where: { ordemProducaoId: opId, status: { not: 'EXPEDIDO' } },
    orderBy: { dataEntrega: 'asc' },
    select: { dataEntrega: true },
  })
  if (!proxima?.dataEntrega) return
  const nova = new Date(proxima.dataEntrega)
  const antiga = op.dataEntregaPrevista
  if (antiga && new Date(antiga).toISOString().slice(0, 10) === nova.toISOString().slice(0, 10)) return
  await prisma.ordemProducao.update({
    where: { id: opId },
    data: {
      dataEntregaPrevista: nova,
      dataEntregaOriginal: op.dataEntregaOriginal || antiga || nova,
      vezesPostergada: (op.vezesPostergada || 0) + 1,
    },
  })
  await prisma.logOrdemProducao.create({
    data: {
      ordemProducaoId: opId, statusAnterior: op.status, statusNovo: op.status, usuarioId,
      observacao: `Data de entrega alterada pela programação de entrega: ${antiga ? new Date(antiga).toLocaleDateString('pt-BR') : '—'} → ${nova.toLocaleDateString('pt-BR')} (${(op.vezesPostergada || 0) + 1}ª alteração)`,
    },
  })
}

export async function variacoesEntregaRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  // =========================================================================
  // VARIAÇÕES (Multi-item por OP)
  // =========================================================================

  /** GET /api/ordens-producao/:id/variacoes */
  app.get('/:id/variacoes', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)

    const op = await prisma.ordemProducao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    const variacoes = await prisma.variacaoOrdemProducao.findMany({
      where: { ordemProducaoId: id },
      orderBy: { sequencia: 'asc' },
    })

    return { ordemProducaoId: id, variacoes, total: variacoes.length }
  })

  /** POST /api/ordens-producao/:id/variacoes */
  app.post('/:id/variacoes', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)
    const body = variacaoSchema.parse(request.body)

    const op = await prisma.ordemProducao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    const variacao = await prisma.variacaoOrdemProducao.create({
      data: { ordemProducaoId: id, ...body },
    })

    return reply.status(201).send(variacao)
  })

  /** DELETE /api/ordens-producao/:id/variacoes/:variacaoId */
  app.delete('/:id/variacoes/:variacaoId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)
    const { variacaoId } = z.object({ variacaoId: z.string().uuid() }).parse(request.params)

    const op = await prisma.ordemProducao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    await prisma.variacaoOrdemProducao.delete({ where: { id: variacaoId } })
    return reply.status(204).send()
  })

  // =========================================================================
  // PLANOS / COMPONENTES (PlanoOrdemProducao — TAMPA/CAIXA/FACE FRENTE/VERSO)
  //
  // Diferente de VariacaoOrdemProducao (acima, model legado), estes são os
  // planos reais gravados pelo agente Calcgraf e pelo importador de PDF. A aba
  // "Planos" do detalhe da OP consome esta rota. Leitura pura, isolada por
  // empresa VIA a OP (não há empresaId direto na query — a OP já é validada).
  // Spec pcp-visualizacao-planos-gantt (Req 2).
  // =========================================================================

  /** GET /api/ordens-producao/:id/planos */
  app.get('/:id/planos', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)

    const op = await prisma.ordemProducao.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    const planos = await prisma.planoOrdemProducao.findMany({
      where: { ordemProducaoId: id },
      orderBy: { sequencia: 'asc' },
      select: {
        id: true,
        nome: true,
        tipo: true,
        formato: true,
        cores: true,
        tiragem: true,
        montagem: true,
        material: true,
        gramatura: true,
        pesoKg: true,
        aproveitamento: true,
        matriz: true,
        faceDeId: true,
        sequencia: true,
      },
    })

    return { ordemProducaoId: id, planos, total: planos.length }
  })

  // =========================================================================
  // PROGRAMAÇÃO DE ENTREGAS PARCIAIS
  // =========================================================================

  /** GET /api/ordens-producao/:id/programacao-entrega */
  app.get('/:id/programacao-entrega', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)

    const op = await prisma.ordemProducao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    const programacoes = await prisma.programacaoEntrega.findMany({
      where: { ordemProducaoId: id },
      orderBy: { dataEntrega: 'asc' },
    })

    const totalProgramado = programacoes.reduce((acc, p) => acc + Number(p.quantidade), 0)

    // Status derivado da produção da ÚLTIMA etapa (só leitura; não grava).
    let produzidoFinalUnidades = 0
    try {
      const opDados = await prisma.ordemProducao.findFirst({
        where: { id, empresaId: user.empresaId },
        select: {
          quantidade: true,
          observacoes: true,
          etapas: {
            select: {
              sequencia: true, descricao: true, quantidadeProduzida: true,
              centroProducao: { select: { tipoProcesso: { select: { codigo: true, posicao: true } } } },
            },
          },
        },
      })
      const qtdOp = Number(opDados?.quantidade) || 0
      const tiragemOp = tiragemDaEtapa(opDados?.observacoes ?? null, qtdOp, null)
      produzidoFinalUnidades = produzidoUltimaEtapaEmUnidades(
        (opDados?.etapas ?? []).map((e) => ({
          posicaoProcesso: e.centroProducao?.tipoProcesso?.posicao ?? 999,
          sequencia: e.sequencia,
          descricao: e.descricao,
          base: baseContagem(e.centroProducao?.tipoProcesso?.codigo ?? null),
          produzido: Number(e.quantidadeProduzida) || 0,
        })),
        qtdOp,
        tiragemOp,
      )
    } catch {
      produzidoFinalUnidades = 0
    }
    const calculadas = new Map(
      calcularStatusEntregas(
        programacoes.map((p) => ({ id: p.id, dataEntrega: p.dataEntrega, quantidade: Number(p.quantidade), status: p.status })),
        produzidoFinalUnidades,
      ).map((c) => [c.id, c]),
    )
    const programacoesComStatus = programacoes.map((p) => ({
      ...p,
      statusCalculado: calculadas.get(p.id)?.statusCalculado ?? 'PENDENTE',
      atendido: calculadas.get(p.id)?.atendido ?? 0,
    }))

    return {
      ordemProducaoId: id, programacoes: programacoesComStatus, total: programacoes.length, totalProgramado,
      produzidoFinalUnidades: Math.round(produzidoFinalUnidades),
    }
  })

  /** POST /api/ordens-producao/:id/programacao-entrega */
  app.post('/:id/programacao-entrega', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)
    const body = programacaoSchema.parse(request.body)

    const op = await prisma.ordemProducao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    const programacao = await prisma.programacaoEntrega.create({
      data: {
        ordemProducaoId: id,
        dataEntrega: new Date(body.dataEntrega),
        quantidade: body.quantidade,
        codigoPedido: body.codigoPedido ?? undefined,
        status: body.status,
        observacao: body.observacao ?? undefined,
      },
    })

    return reply.status(201).send(programacao)
  })

  /** PATCH /api/ordens-producao/:id/programacao-entrega/:progId/status */
  app.patch('/:id/programacao-entrega/:progId/status', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)
    const { progId } = z.object({ progId: z.string().uuid() }).parse(request.params)
    const { status } = z.object({ status: z.enum(['PENDENTE', 'PRODUZIDO', 'EXPEDIDO']) }).parse(request.body)

    const op = await prisma.ordemProducao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    const atualizada = await prisma.programacaoEntrega.update({
      where: { id: progId },
      data: { status },
    })

    return atualizada
  })

  /**
   * PATCH /api/ordens-producao/:id/programacao-entrega/:progId
   * Edita a programação de entrega (data, quantidade, pedido, observação).
   * Todos os campos opcionais — só o que vier é atualizado. Valida que a
   * programação pertence à OP da empresa (isolamento explícito).
   */
  app.patch('/:id/programacao-entrega/:progId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)
    const { progId } = z.object({ progId: z.string().uuid() }).parse(request.params)
    const body = z
      .object({
        dataEntrega: z.coerce.date().optional(),
        quantidade: z.number().positive().optional(),
        codigoPedido: z.string().max(60).optional().nullable(),
        observacao: z.string().max(500).optional().nullable(),
      })
      .parse(request.body)

    const op = await prisma.ordemProducao.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    // Garante que a programação é DESTA OP (evita editar entrega de outra OP).
    const prog = await prisma.programacaoEntrega.findFirst({
      where: { id: progId, ordemProducaoId: id },
      select: { id: true },
    })
    if (!prog) return reply.status(404).send({ message: 'Programação de entrega não encontrada' })

    const atualizada = await prisma.programacaoEntrega.update({
      where: { id: progId },
      data: {
        ...(body.dataEntrega !== undefined ? { dataEntrega: body.dataEntrega } : {}),
        ...(body.quantidade !== undefined ? { quantidade: body.quantidade } : {}),
        ...(body.codigoPedido !== undefined ? { codigoPedido: body.codigoPedido ?? null } : {}),
        ...(body.observacao !== undefined ? { observacao: body.observacao ?? null } : {}),
      },
    })

    // Mudou a data: a entrega da OP (usada na Programação, Gantt e Visão Geral) passa a ser a
    // da próxima entrega ainda não expedida — mesmo efeito de alterar a data no cabeçalho.
    if (body.dataEntrega !== undefined) {
      await sincronizarEntregaDaOp(id, user.id)
    }

    return atualizada
  })

  /** DELETE /api/ordens-producao/:id/programacao-entrega/:progId */
  app.delete('/:id/programacao-entrega/:progId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)
    const { progId } = z.object({ progId: z.string().uuid() }).parse(request.params)

    const op = await prisma.ordemProducao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    await prisma.programacaoEntrega.delete({ where: { id: progId } })
    return reply.status(204).send()
  })
}
