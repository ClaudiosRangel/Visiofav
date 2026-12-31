/**
 * Orçamento em modo produção (PCP > Pedidos em Andamento).
 *
 * Cada item aprovado ganha uma VERSÃO DE PRODUÇÃO: uma cópia completa do item (planos, folhas, atividades) no
 * orçamento de produção do pedido (o mesmo mecanismo das variações, `item_variacao_producao.versao_producao`).
 * O PCP edita a versão nas telas normais do orçamento; o orçamento aprovado, o preço e o pedido não mudam.
 * Quando existe, a OP sai da versão, não do item aprovado. A OP já gerada (e ainda não iniciada) passa a
 * pertencer à versão; OP em produção não é tocada.
 *
 * Isolamento por empresaId explícito em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { criarVariacao, VariacaoProducaoError } from '../variacao-producao/variacao-producao.service'

export class VersaoProducaoError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'VersaoProducaoError'
  }
}

const OP_AMPLIAVEL = ['RASCUNHO', 'PLANEJADA', 'PROGRAMADA', 'LIBERADA']

/** origemItemId -> itemId da versão de produção, para os itens de um pedido. */
export async function versoesDoPedido(empresaId: string, pedidoId: string): Promise<Map<string, string>> {
  const rows = await prisma.itemVariacaoProducao.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId, versaoProducao: true },
    select: { itemOrigemId: true, itemId: true },
  })
  return new Map(rows.map((r) => [r.itemOrigemId, r.itemId]))
}

/** Itens que geram OP: a versão de produção, quando existe, no lugar do item aprovado. */
export async function itensParaOp(empresaId: string, pedidoId: string, itemIds: string[]): Promise<string[]> {
  const mapa = await versoesDoPedido(empresaId, pedidoId)
  return itemIds.map((id) => mapa.get(id) ?? id)
}

/** OP iniciada = passou de LIBERADA, tem apontamento ou alguma etapa saiu de PENDENTE. */
async function opIniciada(empresaId: string, opId: string): Promise<boolean> {
  const op = await prisma.ordemProducao.findFirst({ where: { id: opId, empresaId }, select: { status: true } })
  if (!op) return false
  if (!OP_AMPLIAVEL.includes(op.status)) return true
  const [etapa, apont] = await Promise.all([
    prisma.etapaOrdemProducao.findFirst({ where: { ordemProducaoId: opId, status: { not: 'PENDENTE' } }, select: { id: true } }),
    prisma.apontamentoEtapa.findFirst({ where: { etapaOrdemProducao: { ordemProducaoId: opId } }, select: { id: true } }),
  ])
  return !!etapa || !!apont
}

async function carregarPedido(empresaId: string, pedidoId: string) {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { id: true, numero: true, orcamentoGraficoId: true, orcamentoConcluidoEm: true, estado: true },
  })
  if (!p) throw new VersaoProducaoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  if (!p.orcamentoGraficoId || !p.orcamentoConcluidoEm) {
    throw new VersaoProducaoError(409, 'O orçamento deste pedido ainda não foi concluído.', 'ORCAMENTO_NAO_CONCLUIDO')
  }
  if (['CANCELADO', 'PERDIDO'].includes(p.estado)) throw new VersaoProducaoError(409, 'O pedido está encerrado.', 'PEDIDO_ENCERRADO')
  return { ...p, orcamentoGraficoId: p.orcamentoGraficoId }
}

/** Situação do modo produção: uma linha por item aprovado, com o custo orçado e o da versão. */
export async function resumoModoProducao(empresaId: string, pedidoId: string) {
  const p = await carregarPedido(empresaId, pedidoId)
  const [orc, itens, rows] = await Promise.all([
    prisma.orcamentoGrafico.findFirst({
      where: { id: p.orcamentoGraficoId, empresaId },
      select: { numero: true, valorTotalConsolidado: true, precoVenda: true, custoProducaoConsolidado: true, custoTotal: true },
    }),
    prisma.itemOrcamentoGrafico.findMany({
      where: { empresaId, orcamentoId: p.orcamentoGraficoId },
      orderBy: { sequencia: 'asc' },
      select: { id: true, sequencia: true, descricao: true, quantidade: true, custoProducao: true },
    }),
    prisma.itemVariacaoProducao.findMany({
      where: { empresaId, pedidoPropostaId: pedidoId, versaoProducao: true },
      select: { itemOrigemId: true, itemId: true, orcamentoProducaoId: true, criadoEm: true },
    }),
  ])
  const versoes = rows.length
    ? await prisma.itemOrcamentoGrafico.findMany({
        where: { empresaId, id: { in: rows.map((r) => r.itemId) } },
        select: { id: true, quantidade: true, custoProducao: true, atualizadoEm: true },
      })
    : []
  const idsOp = [...itens.map((i) => i.id), ...rows.map((r) => r.itemId)]
  const ops = idsOp.length
    ? await prisma.ordemProducao.findMany({
        where: { empresaId, orcamentoItemId: { in: idsOp }, status: { not: 'CANCELADA' } },
        select: { id: true, numero: true, status: true, orcamentoItemId: true },
      })
    : []
  const porVersao = new Map(rows.map((r) => [r.itemOrigemId, r]))
  const itemVersao = new Map(versoes.map((v) => [v.id, v]))
  const num = (v: unknown) => (v == null ? null : Number(v))
  const linhas = itens.map((i) => {
    const r = porVersao.get(i.id)
    const v = r ? itemVersao.get(r.itemId) : undefined
    const op = ops.find((o) => o.orcamentoItemId === (r?.itemId ?? i.id)) ?? ops.find((o) => o.orcamentoItemId === i.id) ?? null
    const custoOrcado = num(i.custoProducao)
    const custoProducao = v ? num(v.custoProducao) : null
    return {
      origemId: i.id,
      sequencia: i.sequencia,
      descricao: i.descricao,
      quantidade: i.quantidade,
      versaoItemId: r?.itemId ?? null,
      alterada: !!v && !!r && v.atualizadoEm.getTime() > r.criadoEm.getTime() + 500,
      custoOrcado,
      custoProducao,
      diferenca: custoOrcado != null && custoProducao != null ? Math.round((custoProducao - custoOrcado) * 100) / 100 : null,
      op: op ? { id: op.id, numero: op.numero, status: op.status, daVersao: op.orcamentoItemId !== i.id } : null,
    }
  })
  return {
    pedidoId: p.id,
    orcamentoAprovado: { id: p.orcamentoGraficoId, numero: orc?.numero ?? null },
    orcamentoProducaoId: rows[0]?.orcamentoProducaoId ?? null,
    valorVenda: num(orc?.valorTotalConsolidado ?? orc?.precoVenda) ?? 0,
    linhas,
  }
}

/**
 * Abre o modo produção: cria a versão de produção de cada item que ainda não tem, copia os Dados da OP e
 * passa para a versão a OP já gerada (se ainda não começou). Idempotente.
 */
export async function abrirModoProducao(empresaId: string, pedidoId: string, usuarioId: string) {
  const p = await carregarPedido(empresaId, pedidoId)
  const itens = await prisma.itemOrcamentoGrafico.findMany({
    where: { empresaId, orcamentoId: p.orcamentoGraficoId },
    orderBy: { sequencia: 'asc' },
    select: { id: true, sequencia: true, quantidade: true },
  })
  if (!itens.length) throw new VersaoProducaoError(409, 'O orçamento não tem itens.', 'SEM_ITENS')
  const existentes = await versoesDoPedido(empresaId, pedidoId)
  const avisos: string[] = []
  for (const it of itens) {
    if (existentes.has(it.id)) continue
    let novo: { id: string; itemId: string }
    try {
      novo = await criarVariacao({ empresaId, usuarioId, pedidoId, itemOrigemId: it.id, quantidade: it.quantidade, observacao: 'Versão de produção (modo produção).' })
    } catch (e) {
      if (e instanceof VariacaoProducaoError) throw new VersaoProducaoError(e.statusCode, `Item ${it.sequencia}: ${e.message}`, e.code)
      throw e
    }
    await prisma.itemVariacaoProducao.updateMany({ where: { id: novo.id, empresaId }, data: { versaoProducao: true } })
    // Dados da OP do item aprovado valem para a versão (entrega, prioridade, faca, cartão...).
    const dados = await prisma.dadosProgramacaoOp.findFirst({ where: { empresaId, orcamentoItemId: it.id } })
    if (dados) {
      const { id: _id, orcamentoItemId: _o, criadoEm: _c, atualizadoEm: _a, ...resto } = dados
      await prisma.dadosProgramacaoOp.upsert({
        where: { empresaId_orcamentoItemId: { empresaId, orcamentoItemId: novo.itemId } },
        update: {},
        create: { ...(resto as never as object), empresaId, orcamentoItemId: novo.itemId } as never,
      })
    }
    // OP já gerada do item aprovado: passa para a versão se ainda não começou.
    const op = await prisma.ordemProducao.findFirst({
      where: { empresaId, orcamentoItemId: it.id, status: { not: 'CANCELADA' } },
      select: { id: true, numero: true },
    })
    if (op) {
      if (await opIniciada(empresaId, op.id)) {
        avisos.push(`Item ${it.sequencia}: a OP ${op.numero} já está em produção e continua com o orçamento aprovado.`)
      } else {
        await prisma.ordemProducao.updateMany({ where: { id: op.id, empresaId }, data: { orcamentoItemId: novo.itemId } })
        avisos.push(`Item ${it.sequencia}: a OP ${op.numero} passa a sair da versão de produção. Reemita a OP depois de ajustar.`)
      }
    }
  }
  await registrarLog(empresaId, pedidoId, usuarioId, 'MODO_PRODUCAO_ABERTO', 'Orçamento aberto em modo produção.')
  return { ...(await resumoModoProducao(empresaId, pedidoId)), avisos }
}

/**
 * Voltar ao orçado: descarta a versão de produção do item. A OP da versão (não iniciada) volta para o item
 * aprovado e precisa ser reemitida. OP em produção bloqueia.
 */
export async function voltarAoOrcado(empresaId: string, pedidoId: string, origemItemId: string, usuarioId: string) {
  await carregarPedido(empresaId, pedidoId)
  const v = await prisma.itemVariacaoProducao.findFirst({
    where: { empresaId, pedidoPropostaId: pedidoId, itemOrigemId: origemItemId, versaoProducao: true },
  })
  if (!v) throw new VersaoProducaoError(404, 'Este item não tem versão de produção.', 'SEM_VERSAO')
  const filha = await prisma.itemVariacaoProducao.findFirst({ where: { empresaId, itemOrigemId: v.itemId }, select: { id: true } })
  if (filha) throw new VersaoProducaoError(409, 'Há variações criadas a partir da versão de produção. Exclua-as antes.', 'VERSAO_TEM_VARIACOES')
  const op = await prisma.ordemProducao.findFirst({
    where: { empresaId, orcamentoItemId: v.itemId, status: { not: 'CANCELADA' } },
    select: { id: true, numero: true },
  })
  if (op && (await opIniciada(empresaId, op.id))) {
    throw new VersaoProducaoError(409, `A OP ${op.numero} já está em produção com a versão de produção. Não é possível voltar ao orçado.`, 'OP_JA_INICIADA')
  }
  await prisma.$transaction(async (tx) => {
    if (op) await tx.ordemProducao.updateMany({ where: { id: op.id, empresaId }, data: { orcamentoItemId: origemItemId } })
    await tx.dadosProgramacaoOp.deleteMany({ where: { empresaId, orcamentoItemId: v.itemId } })
    await tx.ajusteProducaoOp.deleteMany({ where: { empresaId, itemOrcamentoId: v.itemId } })
    await tx.itemVariacaoProducao.delete({ where: { id: v.id } })
    await tx.itemOrcamentoGrafico.delete({ where: { id: v.itemId, empresaId } })
    const restantes = await tx.itemVariacaoProducao.count({ where: { empresaId, orcamentoProducaoId: v.orcamentoProducaoId } })
    if (restantes === 0) await tx.orcamentoGrafico.delete({ where: { id: v.orcamentoProducaoId, empresaId } })
  })
  await registrarLog(empresaId, pedidoId, usuarioId, 'MODO_PRODUCAO_VOLTAR', `Versão de produção descartada; o item volta ao orçado.${op ? ` OP ${op.numero} volta para o item aprovado (reemita).` : ''}`)
  return resumoModoProducao(empresaId, pedidoId)
}

async function registrarLog(empresaId: string, pedidoId: string, usuarioId: string, tipoEvento: string, motivo: string) {
  const p = await prisma.pedidoProposta.findFirst({ where: { id: pedidoId, empresaId }, select: { estado: true } })
  if (!p) return
  await prisma.logPedidoProposta.create({
    data: {
      pedidoPropostaId: pedidoId, empresaId, estadoAnterior: p.estado, estadoNovo: p.estado, usuarioId,
      tipoEvento, setorOrigem: 'PCP', origem: `usuario:${usuarioId}`, motivo,
    } as never,
  }).catch(() => undefined)
}

/**
 * Para as telas do orçamento: o orçamento é de produção? De qual pedido e orçamento aprovado? E, por item,
 * qual item aprovado a versão substitui (para comparar com o orçado).
 */
export async function modoProducaoDoOrcamento(empresaId: string, orcamentoId: string) {
  const orc = await prisma.orcamentoGrafico.findFirst({ where: { id: orcamentoId, empresaId }, select: { tipo: true } })
  if (!orc || orc.tipo !== 'PRODUCAO') return { producao: false as const }
  const rows = await prisma.itemVariacaoProducao.findMany({
    where: { empresaId, orcamentoProducaoId: orcamentoId },
    select: { itemId: true, itemOrigemId: true, versaoProducao: true, pedidoPropostaId: true },
  })
  const pedidoId = rows[0]?.pedidoPropostaId ?? null
  const pedido = pedidoId
    ? await prisma.pedidoProposta.findFirst({ where: { id: pedidoId, empresaId }, select: { id: true, numero: true, orcamentoGraficoId: true } })
    : null
  const aprovado = pedido?.orcamentoGraficoId
    ? await prisma.orcamentoGrafico.findFirst({ where: { id: pedido.orcamentoGraficoId, empresaId }, select: { id: true, numero: true } })
    : null
  return {
    producao: true as const,
    pedidoId: pedido?.id ?? null,
    pedidoNumero: pedido?.numero ?? null,
    orcamentoAprovado: aprovado,
    itens: rows.map((r) => ({ itemId: r.itemId, itemOrigemId: r.itemOrigemId, versaoProducao: r.versaoProducao })),
  }
}

/** Para o Gerencial: custo da versão de produção por orçamento aprovado (soma das versões; sem versão = o orçado). */
export async function custoAjustadoPorOrcamento(empresaId: string, orcamentoIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!orcamentoIds.length) return out
  const itens = await prisma.itemOrcamentoGrafico.findMany({
    where: { empresaId, orcamentoId: { in: orcamentoIds } },
    select: { id: true, orcamentoId: true, custoProducao: true },
  })
  const rows = itens.length
    ? await prisma.itemVariacaoProducao.findMany({
        where: { empresaId, versaoProducao: true, itemOrigemId: { in: itens.map((i) => i.id) } },
        select: { itemOrigemId: true, itemId: true },
      })
    : []
  const versoes = rows.length
    ? await prisma.itemOrcamentoGrafico.findMany({ where: { empresaId, id: { in: rows.map((r) => r.itemId) } }, select: { id: true, custoProducao: true } })
    : []
  const custoVersao = new Map(versoes.map((v) => [v.id, Number(v.custoProducao ?? 0)]))
  const versaoDe = new Map(rows.map((r) => [r.itemOrigemId, r.itemId]))
  const comVersao = new Set<string>()
  for (const i of itens) {
    const vid = versaoDe.get(i.id)
    if (vid) comVersao.add(i.orcamentoId)
    const c = vid ? custoVersao.get(vid) ?? 0 : Number(i.custoProducao ?? 0)
    out.set(i.orcamentoId, (out.get(i.orcamentoId) ?? 0) + c)
  }
  // Só devolve orçamentos que têm ao menos uma versão (sem versão, o ajustado é igual ao orçado).
  for (const id of [...out.keys()]) if (!comVersao.has(id)) out.delete(id)
  return out
}
