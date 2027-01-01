/**
 * Pedido/Proposta (RFQ) — CRUD + transição de estado (spec comercial-pedido-proposta).
 *
 * Isolamento multi-tenant por `empresaId` EXPLÍCITO em TODA query (não confiar
 * só no prismaScoped — bypass SUPER_ADMIN). A máquina de estados é delegada ao
 * módulo puro `pedido-proposta-estado.service.ts`. Cada transição grava um
 * `LogPedidoProposta` (auditoria).
 */
import { prisma } from '../../../lib/prisma'
import type { Prisma } from '@prisma/client'
import { garantirPrazoLivreNoPedido, PrazoOrcamentoError } from '../prazo-orcamento.service'
import { DataEntregaError, parseDataEntrega } from './data-entrega'
import { aplicarEstadoTerminal, podeConferirCalculo } from './pedido-derivados'
import {
  podeSolicitarConferencia,
  situacaoDaConferencia,
  situacaoParaExibir,
} from '../handoff-comercial/conferencia-calculo.motor'
import { encaminharAutomaticoSeFluxoIniciaNoOrcamento } from '../fluxo-operacao/orcamento-automatico.service'
import {
  validarTransicao,
  type EstadoProposta,
  PedidoPropostaError,
} from './pedido-proposta-estado.service'
import { situacaoComercial } from './situacao-comercial.motor'
import {
  situacaoDeEstadoLegado,
  statusMacroDe,
  setorDe,
  converterTipoLegado,
  derivarTipoPedido,
  type EstadoLegado,
} from './status-fiel.motor'

const ORIGENS = ['REPRESENTANTE', 'VENDEDOR', 'INTERNA'] as const
const TIPOS_PEDIDO = ['REPETICAO', 'MOSTRUARIO', 'NOVO'] as const

export type OrigemProposta = (typeof ORIGENS)[number]
export type TipoPedido = (typeof TIPOS_PEDIDO)[number]

export interface CriarPedidoPropostaInput {
  origem: OrigemProposta
  representanteId?: string | null
  vendedorId?: string | null
  tipoPedido: TipoPedido
  clienteId?: string | null
  clienteNome?: string | null
  clienteCpfCnpj?: string | null
  clienteTelefone?: string | null
  jaCliente?: boolean
  mercado: string
  ufOrigem?: string | null
  cidade?: string | null
  tipoEntrega?: 'UNICA' | 'FRACIONADA' | null
  entregaFracionadaDias?: string | null
  prazoPagamento?: string | null
  produtoNome?: string | null
  tipoEmbalagem?: string | null
  quantidade?: number | null
  cartao?: string | null
  gramatura?: string | null
  medidasTexto?: string | null
  cartaoFsc?: boolean
  corteInternoVerso?: boolean
  passtime?: boolean
  acabamentos?: string | null
  matriz?: string | null
  acabamentoManual?: boolean
  quantidadePorVolume?: string | null
  variacoesArte?: string | null
  exportacao?: 'COMUM' | 'EXPORTACAO' | null
  dataValidade?: string | null
  /** Data de entrega desejada (AAAA-MM-DD). */
  dataEntrega?: string | null
  discriminacao?: string | null
  observacoes?: string | null
  exigeAmostra?: boolean
  // Revisão 3: produto do cadastro, prazo cadastrado e checklist de acabamentos.
  produtoId?: string | null
  prazoPagamentoId?: string | null
  acabamentosSelecionados?: Array<{ acabamentoId?: string | null; nome: string; marcado: boolean; detalhe?: string | null }> | null
  tiragensTexto?: string | null
  // Imagem da FACA do produto (dataURL/base64). Opcional. null limpa.
  imagemFaca?: string | null
  // Respostas_Pedido (status fiel)
  situacaoCliente?: 'NOVO' | 'EXISTENTE' | null
  situacaoFaca?: 'NOVA' | 'EXISTENTE' | 'NAO_INFORMADA' | null
  numeroMatriz?: string | null
  situacaoArte?: 'CRIAR' | 'CLIENTE_ENVIA' | 'EXISTENTE_SEM_ALTERACAO' | 'EXISTENTE_COM_ALTERACAO' | 'NAO_INFORMADA' | null
  exigeProva?: boolean
  referenciaOrigemTipo?: 'CALCULO' | 'PROPOSTA' | 'OP' | 'PEDIDO' | null
  referenciaOrigemNumero?: string | null
  // Alinhamento Portal Rep x Pedidos/Propostas (reunião 24/11/2026)
  materiaPrimaCamadas?: Array<{ funcao: string; suporte: string; gramatura?: string | null }> | null
  entregaMesmoEndereco?: boolean
  entregaEndereco?: string | null
  alteracaoImpressao?: string | null
  explicacaoArte?: string | null
  numeroCompraCliente?: string | null
  /** Entrega fracionada com várias datas: [{ data: AAAA-MM-DD, quantidade }]. */
  entregasProgramadas?: Array<{ data: string; quantidade: number }> | null
  acondicionamento?: string | null
  /** Solicita alteracao de arte ou faca (operacao ALTERACAO do fluxo). */
  solicitaAlteracao?: boolean
  /** Quem envia o orçamento ao cliente: REPRESENTANTE | EMPRESA (informado no portal). */
  quemEnviaProposta?: 'REPRESENTANTE' | 'EMPRESA' | null
}

/** Valida regras de negócio da criação/edição (origem, tipo, obrigatórios). */
function validarCampos(input: Partial<CriarPedidoPropostaInput>, criando: boolean): void {
  if (criando || input.origem !== undefined) {
    if (!input.origem || !ORIGENS.includes(input.origem)) {
      throw new PedidoPropostaError(400, 'Origem inválida.', 'VALIDACAO')
    }
    if (input.origem === 'REPRESENTANTE' && !input.representanteId) {
      throw new PedidoPropostaError(400, 'Informe o representante.', 'REPRESENTANTE_OBRIGATORIO')
    }
    if (input.origem === 'VENDEDOR' && !input.vendedorId) {
      throw new PedidoPropostaError(400, 'Informe o vendedor.', 'VENDEDOR_OBRIGATORIO')
    }
  }
  if (criando || input.tipoPedido !== undefined) {
    if (!input.tipoPedido || !TIPOS_PEDIDO.includes(input.tipoPedido)) {
      throw new PedidoPropostaError(400, 'Tipo de pedido inválido.', 'VALIDACAO')
    }
  }
  if (criando || input.mercado !== undefined) {
    if (!input.mercado || !input.mercado.trim()) {
      throw new PedidoPropostaError(400, 'O campo Mercado é obrigatório.', 'VALIDACAO')
    }
  }
  if (input.tipoEntrega === 'FRACIONADA' && !input.entregaFracionadaDias?.trim() && !(input.entregasProgramadas?.length)) {
    throw new PedidoPropostaError(
      400,
      'Informe o intervalo de dias para entrega fracionada.',
      'ENTREGA_FRACIONADA_DIAS_OBRIGATORIO',
    )
  }
}

/** Monta o objeto de dados para create/update (normaliza booleanos e INTERNA). */
function montarDados(input: Partial<CriarPedidoPropostaInput>) {
  const dados: Record<string, unknown> = {}
  const set = <K extends keyof CriarPedidoPropostaInput>(k: K) => {
    if (input[k] !== undefined) dados[k as string] = input[k]
  }
  ;([
    'origem', 'tipoPedido', 'clienteId', 'clienteNome', 'clienteCpfCnpj', 'clienteTelefone',
    'mercado', 'ufOrigem', 'cidade', 'tipoEntrega', 'entregaFracionadaDias',
    'prazoPagamento', 'produtoNome', 'tipoEmbalagem', 'quantidade', 'cartao',
    'gramatura', 'medidasTexto', 'acabamentos', 'matriz', 'quantidadePorVolume',
    'variacoesArte', 'exportacao', 'dataValidade', 'discriminacao', 'observacoes',
    'produtoId', 'prazoPagamentoId', 'acabamentosSelecionados', 'tiragensTexto',
    'imagemFaca',
    'situacaoCliente', 'situacaoFaca', 'numeroMatriz', 'situacaoArte',
    'referenciaOrigemTipo', 'referenciaOrigemNumero',
    'materiaPrimaCamadas', 'entregaMesmoEndereco', 'entregaEndereco',
    'alteracaoImpressao', 'explicacaoArte', 'acondicionamento', 'quemEnviaProposta', 'entregasProgramadas', 'numeroCompraCliente',
  ] as (keyof CriarPedidoPropostaInput)[]).forEach(set)

  // Booleanos: default false quando não informados na criação.
  for (const b of ['jaCliente', 'cartaoFsc', 'corteInternoVerso', 'passtime', 'acabamentoManual', 'exigeAmostra', 'solicitaAlteracao'] as const) {
    if (input[b] !== undefined) dados[b] = !!input[b]
  }

  // Data de entrega: texto AAAA-MM-DD -> coluna DATE (vazio limpa).
  if (input.dataEntrega !== undefined) {
    try {
      dados.dataEntrega = parseDataEntrega(input.dataEntrega)
    } catch (e) {
      if (e instanceof DataEntregaError) throw new PedidoPropostaError(400, e.message, 'DATA_ENTREGA_INVALIDA')
      throw e
    }
  }
  // Representante/vendedor: obrigatorio so em REPRESENTANTE/VENDEDOR. Na proposta INTERNA (direta) e opcional
  // e pode ser escolhido/alterado (quem atende internamente).
  if (input.representanteId !== undefined) dados.representanteId = input.representanteId
  if (input.vendedorId !== undefined) dados.vendedorId = input.vendedorId

  // Entrega única ignora os dias.
  if (input.tipoEntrega === 'UNICA') dados.entregaFracionadaDias = null

  return dados
}

export async function criarPedidoProposta(
  empresaId: string,
  usuarioId: string,
  input: CriarPedidoPropostaInput,
): Promise<{ id: string; numero: number }> {
  validarCampos(input, true)

  const ultimo = await prisma.pedidoProposta.findFirst({
    where: { empresaId },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  const numero = (ultimo?.numero ?? 0) + 1

  const dados = montarDados(input)

  // Status fiel inicial (Req 13.10). Se vierem Respostas_Pedido, DERIVA o tipo
  // pelo motor (fonte da verdade). Senão, converte o tipoPedido legado.
  const temRespostas = !!(input.situacaoFaca || input.situacaoArte)
  const deriv = temRespostas
    ? derivarTipoPedido({
        situacaoFaca: (input.situacaoFaca as never) ?? null,
        situacaoArte: (input.situacaoArte as never) ?? null,
        exigeProva: input.exigeProva ?? false,
      })
    : null
  const conv = converterTipoLegado(input.tipoPedido)
  const tipoDerivado = deriv ? deriv.tipo : conv.tipo
  const aConfirmar = deriv ? deriv.aConfirmar : conv.aConfirmar
  const exigeProvaInicial = input.exigeProva ?? conv.exigeProva

  const criado = await prisma.pedidoProposta.create({
    data: {
      empresaId,
      numero,
      estado: 'NOVO',
      criadoPorId: usuarioId,
      // defaults dos booleanos quando ausentes
      jaCliente: !!input.jaCliente,
      cartaoFsc: !!input.cartaoFsc,
      corteInternoVerso: !!input.corteInternoVerso,
      passtime: !!input.passtime,
      acabamentoManual: !!input.acabamentoManual,
      exigeAmostra: !!input.exigeAmostra,
      // status fiel inicial
      situacaoInterna: 'TRIAGEM',
      statusMacro: 'RECEBIDO',
      setorResponsavel: 'COMERCIAL',
      responsavelDesde: new Date(),
      rodada: 1,
      versao: 0,
      situacaoCliente: input.situacaoCliente ?? (input.jaCliente ? 'EXISTENTE' : 'NOVO'),
      situacaoFaca: input.situacaoFaca ?? null,
      numeroMatriz: input.situacaoFaca === 'EXISTENTE' ? (input.numeroMatriz ?? null) : null,
      situacaoArte: input.situacaoArte ?? 'NAO_INFORMADA',
      exigeProva: exigeProvaInicial,
      tipoPedidoDerivado: tipoDerivado,
      tipoPedidoManual: false,
      classificacaoAConfirmar: aConfirmar,
      ...(dados as object),
    } as never,
    select: { id: true, numero: true },
  })

  // Fluxo "Orçamento primeiro": o pedido do representante já chega ao Orçamento (A orçar), junto com o
  // Pedido/Proposta. Pedidos internos seguem pela lista "aguardando orçamento" (podem ser editados após criar).
  if (input.origem === 'REPRESENTANTE') {
    await encaminharAutomaticoSeFluxoIniciaNoOrcamento(empresaId, criado.id, usuarioId)
  }
  return criado
}

export async function atualizarPedidoProposta(
  empresaId: string,
  id: string,
  input: Partial<CriarPedidoPropostaInput>,
): Promise<void> {
  const existente = await prisma.pedidoProposta.findFirst({
    where: { id, empresaId },
    select: { id: true, origem: true, tipoEntrega: true },
  })
  if (!existente) throw new PedidoPropostaError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')

  // Para a validação de entrega fracionada, considerar o tipoEntrega resultante.
  validarCampos(
    {
      ...input,
      origem: input.origem ?? (existente.origem as OrigemProposta),
      tipoEntrega: input.tipoEntrega ?? (existente.tipoEntrega as 'UNICA' | 'FRACIONADA' | null),
    },
    false,
  )

  // Com o orçamento vinculado já calculado, o prazo só muda no orçamento (e exige recalcular).
  try {
    await garantirPrazoLivreNoPedido(empresaId, existente.id, {
      prazoPagamentoId: input.prazoPagamentoId,
      prazoPagamento: input.prazoPagamento,
    })
  } catch (e) {
    if (e instanceof PrazoOrcamentoError) throw new PedidoPropostaError(e.statusCode, e.message, e.code)
    throw e
  }

  await prisma.pedidoProposta.update({
    where: { id: existente.id },
    data: montarDados(input) as never,
  })
}

/** Campos do orcamento necessarios para derivar a conferencia do calculo no pedido. */
const selectOrcParaConferencia = {
  status: true,
  pedidoVendaId: true,
  valorTotalConsolidado: true,
  conferenciaCalculoStatus: true,
  conferenciaCalculoValor: true,
  conferenciaSolicitadaEm: true,
  conferenciaCalculoEm: true,
  conferenciaCalculoPorId: true,
} as const

/**
 * Conferencia do calculo vista pelo Comercial: `conferenciaCalculo` = EM_CONFERENCIA | CONCLUIDA | null,
 * `conferenciaInvalidada` (o total mudou depois de conferido) e `podeSolicitarConferencia`.
 */
function camposConferencia(
  estadoPedido: string,
  orc: {
    status: string
    valorTotalConsolidado: unknown
    conferenciaCalculoStatus: string | null
    conferenciaCalculoValor: unknown
    conferenciaSolicitadaEm: Date | null
    conferenciaCalculoEm: Date | null
    conferenciaCalculoPorId: string | null
  } | null,
) {
  if (!orc) {
    return { conferenciaCalculo: null, conferenciaInvalidada: false, podeSolicitarConferencia: false, conferenciaCalculoEm: null }
  }
  const bruta = situacaoDaConferencia({
    status: orc.conferenciaCalculoStatus,
    valorAtual: orc.valorTotalConsolidado as number | string | null,
    valorConferido: orc.conferenciaCalculoValor as number | string | null,
  })
  return {
    conferenciaCalculo: situacaoParaExibir(bruta),
    conferenciaInvalidada: bruta === 'INVALIDADA',
    podeSolicitarConferencia: podeSolicitarConferencia({ estadoPedido, statusOrcamento: orc.status, situacao: bruta }),
    conferenciaCalculoEm: bruta === 'CONCLUIDA' ? orc.conferenciaCalculoEm : null,
  }
}

/** Campos retornados em detalhe/listagem — NUNCA inclui bytea dos anexos. */
const anexoMetaSelect = {
  id: true,
  nome: true,
  tipo: true,
  tamanho: true,
  criadoEm: true,
} as const

/** Pedidos (dos informados) que já têm OP não cancelada: pelo Pedido de Venda, pelos itens do orçamento ou pelas variações. */
async function pedidosComOp(
  empresaId: string,
  pedidos: Array<{ id: string; orcamentoGraficoId: string | null; pedidoVendaId: string | null }>,
): Promise<Set<string>> {
  const out = new Set<string>()
  if (!pedidos.length) return out
  const orcIds = pedidos.map((p) => p.orcamentoGraficoId).filter((x): x is string => !!x)
  const [itens, variacoes] = await Promise.all([
    orcIds.length
      ? prisma.itemOrcamentoGrafico.findMany({ where: { empresaId, orcamentoId: { in: orcIds } }, select: { id: true, orcamentoId: true } })
      : [],
    prisma.itemVariacaoProducao.findMany({ where: { empresaId, pedidoPropostaId: { in: pedidos.map((p) => p.id) } }, select: { itemId: true, pedidoPropostaId: true } })
      .catch(() => [] as Array<{ itemId: string; pedidoPropostaId: string }>),
  ])
  const pedidoPorOrc = new Map(pedidos.filter((p) => p.orcamentoGraficoId).map((p) => [p.orcamentoGraficoId as string, p.id]))
  const pedidoPorItem = new Map<string, string>()
  for (const i of itens) { const pid = pedidoPorOrc.get(i.orcamentoId); if (pid) pedidoPorItem.set(i.id, pid) }
  for (const v of variacoes) pedidoPorItem.set(v.itemId, v.pedidoPropostaId)
  const pedidoPorPv = new Map(pedidos.filter((p) => p.pedidoVendaId).map((p) => [p.pedidoVendaId as string, p.id]))
  const ou: Prisma.OrdemProducaoWhereInput[] = []
  if (pedidoPorItem.size) ou.push({ orcamentoItemId: { in: [...pedidoPorItem.keys()] } })
  if (pedidoPorPv.size) ou.push({ pedidoVendaId: { in: [...pedidoPorPv.keys()] } })
  if (!ou.length) return out
  const ops = await prisma.ordemProducao.findMany({
    where: { empresaId, status: { not: 'CANCELADA' }, OR: ou },
    select: { orcamentoItemId: true, pedidoVendaId: true },
  })
  for (const o of ops) {
    const pid = (o.orcamentoItemId && pedidoPorItem.get(o.orcamentoItemId)) || (o.pedidoVendaId && pedidoPorPv.get(o.pedidoVendaId))
    if (pid) out.add(pid)
  }
  return out
}

/** Dados extras da situação comercial: liberação para faturamento, OP gerada e status do Pedido de Venda. Isolado por empresa. */
async function extrasSituacao(
  empresaId: string,
  pedidoIds: string[],
  pedidoVendaIds: string[],
  liberados: Array<{ id: string; orcamentoGraficoId: string | null; pedidoVendaId: string | null }> = [],
) {
  const [fat, pvs, comOp] = await Promise.all([
    pedidoIds.length
      ? prisma.liberacaoEntregaPedido.findMany({
          where: { empresaId, pedidoPropostaId: { in: pedidoIds }, destino: 'FATURAMENTO' },
          select: { pedidoPropostaId: true }, distinct: ['pedidoPropostaId'],
        }).catch(() => [] as Array<{ pedidoPropostaId: string }>)
      : [],
    pedidoVendaIds.length
      ? prisma.pedidoVenda.findMany({ where: { empresaId, id: { in: pedidoVendaIds } }, select: { id: true, status: true } })
      : [],
    pedidosComOp(empresaId, liberados),
  ])
  return { comFaturamento: new Set(fat.map((f) => f.pedidoPropostaId)), statusPv: new Map(pvs.map((v) => [v.id, v.status as string])), comOp }
}

function montarSituacao(
  l: { id: string; estado: string; statusMacro?: string | null; orcamentoGraficoId?: string | null; orcamentoConcluidoEm?: Date | null; liberadoPcpEm?: Date | null },
  o: { status: string; pedidoVendaId: string | null } | null,
  conferencia: 'EM_CONFERENCIA' | 'CONCLUIDA' | null,
  extras: Awaited<ReturnType<typeof extrasSituacao>>,
) {
  return situacaoComercial({
    estado: l.estado, statusMacro: l.statusMacro, orcamentoGraficoId: l.orcamentoGraficoId,
    orcamentoConcluidoEm: l.orcamentoConcluidoEm, orcamentoStatus: o?.status ?? null, conferencia,
    liberadoPcpEm: l.liberadoPcpEm, faturamentoLiberado: extras.comFaturamento.has(l.id), temOp: extras.comOp.has(l.id),
    pedidoVendaStatus: o?.pedidoVendaId ? extras.statusPv.get(o.pedidoVendaId) ?? null : null,
  })
}

export async function obterPedidoProposta(empresaId: string, id: string) {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id, empresaId },
    include: { anexos: { select: anexoMetaSelect, orderBy: { criadoEm: 'asc' } } },
  })
  if (!p) throw new PedidoPropostaError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')
  const orc = p.orcamentoGraficoId
    ? await prisma.orcamentoGrafico.findFirst({ where: { id: p.orcamentoGraficoId, empresaId }, select: selectOrcParaConferencia })
    : null
  const conf = camposConferencia(p.estado, orc)
  const extras = await extrasSituacao(
    empresaId, [p.id], orc?.pedidoVendaId ? [orc.pedidoVendaId] : [],
    p.liberadoPcpEm ? [{ id: p.id, orcamentoGraficoId: p.orcamentoGraficoId, pedidoVendaId: orc?.pedidoVendaId ?? null }] : [],
  )
  return {
    ...aplicarEstadoTerminal(p),
    podeConferirCalculo: podeConferirCalculo(p, orc?.status ?? null),
    orcamentoStatus: orc?.status ?? null,
    ...conf,
    situacaoComercial: montarSituacao(p, orc, conf.conferenciaCalculo, extras),
  }
}

export interface ListarFiltros {
  estado?: string
  origem?: string
  tipoPedido?: string
  busca?: string
  // Status fiel (aditivos)
  statusMacro?: string
  setorResponsavel?: string
  refOrigemTipo?: string
  refOrigemNumero?: string
  ordenarPorTempoParado?: boolean
}

export async function listarPedidosProposta(empresaId: string, filtros: ListarFiltros) {
  const where: Record<string, unknown> = { empresaId }
  if (filtros.estado) where.estado = filtros.estado
  if (filtros.origem) where.origem = filtros.origem
  if (filtros.tipoPedido) where.tipoPedido = filtros.tipoPedido
  if (filtros.statusMacro) where.statusMacro = filtros.statusMacro
  if (filtros.setorResponsavel) where.setorResponsavel = filtros.setorResponsavel
  if (filtros.refOrigemTipo) where.referenciaOrigemTipo = filtros.refOrigemTipo
  if (filtros.refOrigemNumero) where.referenciaOrigemNumero = filtros.refOrigemNumero
  if (filtros.busca?.trim()) {
    const q = filtros.busca.trim()
    where.OR = [
      { clienteNome: { contains: q, mode: 'insensitive' } },
      { produtoNome: { contains: q, mode: 'insensitive' } },
    ]
  }
  // Ordenar por tempo parado = responsavelDesde ascendente (mais antigo = mais
  // tempo parado no setor). Default = mais recentes primeiro (comportamento atual).
  const orderBy = filtros.ordenarPorTempoParado
    ? ({ responsavelDesde: 'asc' } as const)
    : ({ criadoEm: 'desc' } as const)
  const linhas = await prisma.pedidoProposta.findMany({
    where: where as never,
    orderBy,
    select: {
      id: true, numero: true, origem: true, representanteId: true, vendedorId: true,
      tipoPedido: true, clienteNome: true, produtoNome: true, tipoEmbalagem: true,
      quantidade: true, estado: true, exigeAmostra: true, orcamentoGraficoId: true,
      criadoEm: true,
      // Status fiel (aditivo — Req 13.1). Front antigo ignora; novo usa.
      situacaoInterna: true, statusMacro: true, setorResponsavel: true,
      responsavelDesde: true, rodada: true, tipoPedidoDerivado: true,
      tipoPedidoManual: true, tipoPedidoDivergente: true, classificacaoAConfirmar: true,
      exigeProva: true,
      orcamentoConcluidoEm: true,
      liberadoPcpEm: true, preImpressaoVerificadaEm: true,
    },
  })
  // Orçamentos vinculados (status) para saber se o cálculo já pode ser conferido. Isolado por empresa.
  const idsOrc = [...new Set(linhas.map((l) => l.orcamentoGraficoId).filter((x): x is string => !!x))]
  const orcamentos = idsOrc.length
    ? await prisma.orcamentoGrafico.findMany({ where: { empresaId, id: { in: idsOrc } }, select: { id: true, ...selectOrcParaConferencia } })
    : []
  const porOrc = new Map(orcamentos.map((o) => [o.id, o]))
  const extras = await extrasSituacao(
    empresaId,
    linhas.filter((l) => l.liberadoPcpEm).map((l) => l.id),
    orcamentos.map((o) => o.pedidoVendaId).filter((x): x is string => !!x),
    linhas.filter((l) => l.liberadoPcpEm).map((l) => ({
      id: l.id, orcamentoGraficoId: l.orcamentoGraficoId ?? null,
      pedidoVendaId: (l.orcamentoGraficoId && porOrc.get(l.orcamentoGraficoId)?.pedidoVendaId) || null,
    })),
  )
  return linhas.map((l) => {
    const o = l.orcamentoGraficoId ? porOrc.get(l.orcamentoGraficoId) ?? null : null
    const conf = camposConferencia(l.estado, o)
    return {
      ...aplicarEstadoTerminal(l),
      podeConferirCalculo: podeConferirCalculo(l, o?.status ?? null),
      orcamentoStatus: o?.status ?? null,
      ...conf,
      situacaoComercial: montarSituacao(l, o, conf.conferenciaCalculo, extras),
    }
  })
}

/**
 * Transiciona o estado do RFQ (usa a máquina pura) e grava o log. Isolado por
 * empresaId. Opcionalmente atualiza campos auxiliares (ex.: motivo persistido).
 */
export async function transicionarEstado(
  empresaId: string,
  id: string,
  usuarioId: string,
  novoEstado: EstadoProposta,
  motivo?: string,
): Promise<{ id: string; estado: EstadoProposta }> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id, empresaId },
    select: { id: true, estado: true, situacaoInterna: true, setorResponsavel: true },
  })
  if (!p) throw new PedidoPropostaError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')

  const atual = p.estado as EstadoProposta
  validarTransicao(atual, novoEstado, motivo)

  // Não-regressão (Req 13.2): mantém o status fiel coerente quando o pedido já
  // foi migrado (tem situacaoInterna). A máquina linear legada é a fonte aqui;
  // só espelhamos a situacao/status/setor equivalentes do novo `estado`.
  const jaMigrado = !!p.situacaoInterna
  const sincronia: Record<string, unknown> = {}
  if (jaMigrado) {
    const novaSituacao = situacaoDeEstadoLegado(novoEstado as EstadoLegado)
    const novoSetor = setorDe(novaSituacao)
    sincronia.situacaoInterna = novaSituacao
    sincronia.statusMacro = statusMacroDe(novaSituacao)
    sincronia.setorResponsavel = novoSetor
    if (novoSetor !== p.setorResponsavel) sincronia.responsavelDesde = new Date()
  }

  await prisma.$transaction([
    prisma.pedidoProposta.update({
      where: { id: p.id },
      data: {
        estado: novoEstado,
        ...(motivo ? { motivo: motivo.trim() } : {}),
        ...sincronia,
      } as never,
    }),
    prisma.logPedidoProposta.create({
      data: {
        pedidoPropostaId: p.id,
        empresaId,
        estadoAnterior: atual,
        estadoNovo: novoEstado,
        usuarioId,
        motivo: motivo?.trim() ?? null,
      } as never,
    }),
  ])

  return { id: p.id, estado: novoEstado }
}
