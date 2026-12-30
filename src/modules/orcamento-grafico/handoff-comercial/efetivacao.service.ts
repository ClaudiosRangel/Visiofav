/**
 * Efetivacao do pedido e proposta direta (spec comercial-efetivacao-liberacao-pedido, fase 1).
 *
 * - `efetivarPedidoDeProposta`: no Pedido/Proposta, cria o Pedido de Venda (Vendas > Pedidos) a partir do
 *   orcamento APROVADO. O pedido nasce "Produzindo" (ainda nao liberado para faturamento pelo Comercial).
 * - `transformarOrcamentoEmProposta`: o orcamento em rascunho vira um Pedido/Proposta interno ("direto"),
 *   com representante/vendedor escolhido (e alteravel depois).
 * - `responsaveisDoOrcamento`: quem fez o orcamento (para a trava do percentual de comissao).
 *
 * empresaId EXPLICITO em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { converterOrcamentoEmPedido } from './converter-orcamento.service'
import { avaliarEfetivacao, avaliarTransformacao } from './efetivacao.motor'
import { criarPedidoProposta } from '../pedido-proposta/pedido-proposta.service'
import { aoCriarOrcamento } from '../pedido-proposta/pedido-integracoes.service'

export class EfetivacaoError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'EfetivacaoError'
  }
}

export const SITUACAO_LIBERACAO_INICIAL = 'PRODUZINDO'

async function registrarLog(params: {
  empresaId: string
  pedidoId: string
  estado: string
  usuarioId: string
  tipoEvento: string
  motivo: string
  dados?: Record<string, unknown>
}) {
  await prisma.logPedidoProposta.create({
    data: {
      pedidoPropostaId: params.pedidoId,
      empresaId: params.empresaId,
      estadoAnterior: params.estado,
      estadoNovo: params.estado,
      usuarioId: params.usuarioId,
      motivo: params.motivo,
      tipoEvento: params.tipoEvento,
      origem: `usuario:${params.usuarioId}`,
      dados: (params.dados ?? {}) as never,
    } as never,
  })
}

// ---------------------------------------------------------------------------
// Efetivar (Pedido/Proposta -> Pedido de Venda)
// ---------------------------------------------------------------------------
export interface OpcoesEfetivar {
  descontoPercent?: number
  gateAprovado?: boolean
}

export async function efetivarPedidoDeProposta(empresaId: string, pedidoId: string, usuarioId: string, opcoes?: OpcoesEfetivar) {
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { id: true, numero: true, estado: true, orcamentoGraficoId: true },
  })
  if (!pedido) throw new EfetivacaoError(404, 'Pedido/Proposta nao encontrado.', 'PEDIDO_NAO_ENCONTRADO')

  const orc = pedido.orcamentoGraficoId
    ? await prisma.orcamentoGrafico.findFirst({
        where: { id: pedido.orcamentoGraficoId, empresaId },
        select: { id: true, numero: true, status: true, pedidoVendaId: true },
      })
    : null

  const av = avaliarEfetivacao({ estadoPedido: pedido.estado, statusOrcamento: orc?.status ?? null })
  if (!av.ok) {
    throw new EfetivacaoError(409, av.motivo, av.code)
  }

  // converterOrcamentoEmPedido valida cliente, tabela de preco, amostra e a conferencia do calculo (se exigida).
  const conv = await converterOrcamentoEmPedido(empresaId, orc!.id, usuarioId, {
    descontoPercent: opcoes?.descontoPercent,
    gateAprovado: opcoes?.gateAprovado,
  })

  await prisma.pedidoVenda.updateMany({
    where: { id: conv.pedidoVendaId, empresaId },
    data: { situacaoLiberacao: SITUACAO_LIBERACAO_INICIAL } as never,
  })

  await registrarLog({
    empresaId,
    pedidoId: pedido.id,
    estado: pedido.estado,
    usuarioId,
    tipoEvento: 'PEDIDO_EFETIVADO',
    motivo: `Pedido efetivado: Pedido de Venda ${conv.numeroPedido} criado (aguardando liberacao do Comercial para faturamento).`,
    dados: { pedidoVendaId: conv.pedidoVendaId, numeroPedido: conv.numeroPedido, orcamentoId: orc!.id },
  })

  return {
    pedidoVendaId: conv.pedidoVendaId,
    numeroPedido: conv.numeroPedido,
    situacaoLiberacao: SITUACAO_LIBERACAO_INICIAL,
  }
}

/** Pedido de Venda ligado ao Pedido/Proposta (quando ja efetivado), para a tela mostrar o numero e o atalho. */
export async function pedidoVendaDoPedidoProposta(empresaId: string, pedidoId: string) {
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { orcamentoGraficoId: true },
  })
  if (!pedido?.orcamentoGraficoId) return null
  const pv = await prisma.pedidoVenda.findFirst({
    where: { empresaId, orcamentoOrigemId: pedido.orcamentoGraficoId },
    orderBy: { numero: 'desc' },
    select: { id: true, numero: true, status: true, situacaoLiberacao: true },
  })
  return pv
    ? { id: pv.id, numero: pv.numero, status: pv.status, situacaoLiberacao: pv.situacaoLiberacao ?? null }
    : null
}

// ---------------------------------------------------------------------------
// Orcamento rascunho -> proposta direta
// ---------------------------------------------------------------------------
export interface TransformarInput {
  /** Responsavel pela proposta: um representante do portal OU um vendedor (internamente). Opcionais. */
  representanteId?: string | null
  vendedorId?: string | null
}

export async function transformarOrcamentoEmProposta(
  empresaId: string,
  orcamentoId: string,
  usuarioId: string,
  input: TransformarInput,
) {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: {
      id: true,
      numero: true,
      status: true,
      pedidoPropostaId: true,
      clienteId: true,
      clienteNome: true,
      quantidade: true,
      papelDescricao: true,
      tipoEmbalagem: { select: { descricao: true } },
      itens: { orderBy: { sequencia: 'asc' }, take: 1, select: { descricao: true, quantidade: true } },
    },
  })
  if (!orc) throw new EfetivacaoError(404, 'Orcamento nao encontrado.', 'ORCAMENTO_NAO_ENCONTRADO')

  const av = avaliarTransformacao({
    statusOrcamento: orc.status,
    pedidoPropostaId: orc.pedidoPropostaId,
    temCliente: !!(orc.clienteId || orc.clienteNome?.trim()),
  })
  if (!av.ok) throw new EfetivacaoError(409, av.motivo, av.code)

  let vendedorId: string | null = null
  if (input.vendedorId) {
    const v = await prisma.vendedor.findFirst({
      where: { id: input.vendedorId, empresaId, status: true },
      select: { id: true },
    })
    if (!v) throw new EfetivacaoError(404, 'Vendedor nao encontrado ou inativo.', 'VENDEDOR_NAO_ENCONTRADO')
    vendedorId = v.id
  }
  let representanteId: string | null = null
  if (input.representanteId) {
    const r = await prisma.representanteCredencial.findFirst({
      where: { id: input.representanteId, empresaId, status: 'ATIVO' },
      select: { id: true },
    })
    if (!r) throw new EfetivacaoError(404, 'Representante nao encontrado ou inativo.', 'REPRESENTANTE_NAO_ENCONTRADO')
    representanteId = r.id
  }

  const primeiro = orc.itens[0]
  const produtoNome = primeiro?.descricao ?? orc.tipoEmbalagem?.descricao ?? orc.papelDescricao ?? null
  const quantidade = Number(primeiro?.quantidade ?? orc.quantidade) || null

  const criado = await criarPedidoProposta(empresaId, usuarioId, {
    origem: 'INTERNA',
    vendedorId,
    representanteId,
    tipoPedido: 'NOVO',
    clienteId: orc.clienteId ?? null,
    clienteNome: orc.clienteNome ?? null,
    jaCliente: !!orc.clienteId,
    mercado: 'Venda direta',
    produtoNome,
    quantidade,
  })

  // Liga os dois lados. updateMany com `pedidoPropostaId: null` evita corrida (dois cliques).
  const lig = await prisma.orcamentoGrafico.updateMany({
    where: { id: orc.id, empresaId, pedidoPropostaId: null },
    data: { pedidoPropostaId: criado.id } as never,
  })
  if (lig.count === 0) {
    await prisma.pedidoProposta.deleteMany({ where: { id: criado.id, empresaId } })
    throw new EfetivacaoError(409, 'Este orcamento ja esta ligado a um Pedido/Proposta.', 'JA_VINCULADO')
  }
  await prisma.pedidoProposta.updateMany({
    where: { id: criado.id, empresaId },
    data: { orcamentoGraficoId: orc.id, estado: 'ENVIADO_ORCAMENTO' } as never,
  })
  await registrarLog({
    empresaId,
    pedidoId: criado.id,
    estado: 'ENVIADO_ORCAMENTO',
    usuarioId,
    tipoEvento: 'PROPOSTA_DIRETA_CRIADA',
    motivo: `Proposta direta criada a partir do orcamento ${orc.numero}.`,
    dados: { orcamentoId: orc.id, vendedorId, representanteId },
  })
  // Sincroniza o status fiel (pedido passa a "em orcamento"). Best-effort.
  await aoCriarOrcamento(empresaId, criado.id, orc.id).catch(() => undefined)

  return { pedidoPropostaId: criado.id, numero: criado.numero }
}

/** Proposta (Pedido/Proposta) ligada ao orcamento, para a tela decidir entre "Transformar" e "Ver proposta". */
export async function propostaDoOrcamento(empresaId: string, orcamentoId: string) {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: { pedidoPropostaId: true },
  })
  if (!orc?.pedidoPropostaId) return null
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: orc.pedidoPropostaId, empresaId },
    select: { id: true, numero: true },
  })
  return p ? { id: p.id, numero: p.numero } : null
}

// ---------------------------------------------------------------------------
// Responsaveis pelo orcamento (trava de comissao)
// ---------------------------------------------------------------------------
export async function responsaveisDoOrcamento(empresaId: string, orcamentoId: string): Promise<string[] | null> {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: { criadoPorId: true, validadoPorId: true },
  })
  if (!orc) return null
  return [orc.criadoPorId, orc.validadoPorId].filter((x): x is string => !!x)
}
