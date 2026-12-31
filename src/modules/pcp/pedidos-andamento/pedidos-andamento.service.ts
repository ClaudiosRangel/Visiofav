/**
 * PCP > Pedidos em Andamento.
 *
 * Visão do PCP sobre os pedidos cujo orçamento foi concluído ("Concluir Orçamento"): onde cada um
 * está (comercial, pré-impressão, aguardando o cliente, aprovado, OP gerada...), com acesso à Ficha
 * Master, ao orçamento e a observações. Os dados só podem ser alterados depois da aprovação do
 * cliente e da geração da OP.
 *
 * Isolamento por empresaId EXPLÍCITO em toda query (o prismaScoped não isola SUPER_ADMIN).
 * Nunca seleciona campos binários/volumosos (imagemFaca, anexos.dados) na listagem.
 */
import { prisma } from '../../../lib/prisma'
import { operacaoDoPedido, ROTULO_OPERACAO } from '../../orcamento-grafico/fluxo-operacao/fluxo-operacao.motor'
import { listarEnviosDoPedido } from '../../orcamento-grafico/pedido-proposta/envio-cliente.service'
import { dataEntregaParaTexto } from '../../orcamento-grafico/pedido-proposta/data-entrega'
import {
  obterFichaRascunho,
  salvarFichaRascunho,
} from '../../orcamento-grafico/pedido-proposta/pre-impressao.service'
import { registrarLogFicha } from '../ajuste-producao/ajuste-producao.service'
import {
  derivarSituacao,
  ehSituacao,
  podeAlterarDados,
  ROTULO_SITUACAO,
  type SituacaoAndamento,
} from './pedidos-andamento.motor'

export class PedidosAndamentoError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'PedidosAndamentoError'
  }
}

const TIPO_OBSERVACAO = 'OBSERVACAO_PCP'
/** Teto de pedidos avaliados por consulta (a situação é derivada em memória). */
const LIMITE_AVALIACAO = 500

const SELECT_LISTA = {
  id: true,
  numero: true,
  estado: true,
  etapaFluxo: true,
  setorResponsavel: true,
  responsavelDesde: true,
  clienteNome: true,
  produtoNome: true,
  tipoEmbalagem: true,
  quantidade: true,
  tiragensTexto: true,
  siglaAcabado: true,
  origem: true,
  orcamentoGraficoId: true,
  orcamentoConcluidoEm: true,
  dataEntrega: true,
  aprovacaoArteEm: true,
  tipoPedido: true,
  tipoPedidoDerivado: true,
  exigeAmostra: true,
  exigeProva: true,
  situacaoArte: true,
  alteracaoImpressao: true,
  solicitaAlteracao: true,
} as const

type LinhaPedido = {
  id: string
  numero: number
  estado: string
  etapaFluxo: string | null
  setorResponsavel: string | null
  responsavelDesde: Date | null
  clienteNome: string | null
  produtoNome: string | null
  tipoEmbalagem: string | null
  quantidade: number | null
  tiragensTexto: string | null
  siglaAcabado: string | null
  origem: string
  orcamentoGraficoId: string | null
  orcamentoConcluidoEm: Date | null
  dataEntrega: Date | null
  aprovacaoArteEm: Date | null
  tipoPedido: string
  tipoPedidoDerivado: string | null
  exigeAmostra: boolean
  exigeProva: boolean
  situacaoArte: string | null
  alteracaoImpressao: string | null
  solicitaAlteracao: boolean
}

interface ContextoDerivado {
  linkPendente: Set<string>
  orcamentos: Map<string, { numero: number | null; status: string; valor: number | null }>
  ops: Map<string, Array<{ id: string; numero: number; status: string }>>
  pedidosVenda: Set<string>
}

/** Carrega, em lote (sem N+1), o que é preciso para derivar a situação dos pedidos. */
async function carregarContexto(empresaId: string, pedidos: LinhaPedido[]): Promise<ContextoDerivado> {
  const pedidoIds = pedidos.map((p) => p.id)
  const orcIds = pedidos.map((p) => p.orcamentoGraficoId).filter((v): v is string => !!v)

  const [links, orcs, pvs] = await Promise.all([
    pedidoIds.length
      ? prisma.linkAprovacaoArte.findMany({
          where: { empresaId, pedidoPropostaId: { in: pedidoIds }, status: 'PENDENTE', expiraEm: { gt: new Date() } },
          select: { pedidoPropostaId: true },
        })
      : [],
    orcIds.length
      ? prisma.orcamentoGrafico.findMany({
          where: { empresaId, id: { in: orcIds } },
          select: { id: true, numero: true, status: true, valorTotalConsolidado: true },
        })
      : [],
    orcIds.length
      ? prisma.pedidoVenda.findMany({
          where: { empresaId, orcamentoOrigemId: { in: orcIds } },
          select: { id: true, orcamentoOrigemId: true },
        })
      : [],
  ])

  const pvPorOrc = new Map<string, string[]>()
  for (const pv of pvs) {
    if (!pv.orcamentoOrigemId) continue
    const arr = pvPorOrc.get(pv.orcamentoOrigemId) ?? []
    arr.push(pv.id)
    pvPorOrc.set(pv.orcamentoOrigemId, arr)
  }
  const ops = pvs.length
    ? await prisma.ordemProducao.findMany({
        where: { empresaId, pedidoVendaId: { in: pvs.map((p) => p.id) }, status: { not: 'CANCELADA' } },
        select: { id: true, numero: true, status: true, pedidoVendaId: true },
        orderBy: { numero: 'asc' },
      })
    : []

  const opsPorOrc = new Map<string, Array<{ id: string; numero: number; status: string }>>()
  for (const [orcId, pvIds] of pvPorOrc) {
    opsPorOrc.set(
      orcId,
      ops.filter((o) => o.pedidoVendaId && pvIds.includes(o.pedidoVendaId)).map((o) => ({ id: o.id, numero: o.numero, status: o.status })),
    )
  }

  // OPs das variacoes de producao (itens derivados) continuam amarradas ao pedido de origem.
  const variacoes = pedidoIds.length
    ? await prisma.itemVariacaoProducao.findMany({ where: { empresaId, pedidoPropostaId: { in: pedidoIds } }, select: { pedidoPropostaId: true, itemId: true } })
    : []
  if (variacoes.length) {
    const extras = await prisma.ordemProducao.findMany({
      where: { empresaId, orcamentoItemId: { in: variacoes.map((v) => v.itemId) }, status: { not: 'CANCELADA' } },
      select: { id: true, numero: true, status: true, orcamentoItemId: true },
      orderBy: { numero: 'asc' },
    })
    for (const op of extras) {
      const v = variacoes.find((x) => x.itemId === op.orcamentoItemId)
      const orcId = v ? pedidos.find((p) => p.id === v.pedidoPropostaId)?.orcamentoGraficoId : null
      if (!orcId) continue
      const lista = opsPorOrc.get(orcId) ?? []
      if (!lista.some((o) => o.id === op.id)) lista.push({ id: op.id, numero: op.numero, status: op.status })
      opsPorOrc.set(orcId, lista)
    }
  }

  return {
    linkPendente: new Set(links.map((l) => l.pedidoPropostaId)),
    orcamentos: new Map(
      orcs.map((o) => [o.id, { numero: (o as { numero?: number | null }).numero ?? null, status: o.status, valor: o.valorTotalConsolidado == null ? null : Number(o.valorTotalConsolidado) }]),
    ),
    ops: opsPorOrc,
    pedidosVenda: new Set([...pvPorOrc.keys()]),
  }
}

function avaliar(p: LinhaPedido, ctx: ContextoDerivado) {
  const orc = p.orcamentoGraficoId ? ctx.orcamentos.get(p.orcamentoGraficoId) : undefined
  const ops = (p.orcamentoGraficoId ? ctx.ops.get(p.orcamentoGraficoId) : undefined) ?? []
  const clienteAprovou = orc?.status === 'APROVADO' || (!!p.orcamentoGraficoId && ctx.pedidosVenda.has(p.orcamentoGraficoId))
  const opGerada = ops.length > 0
  const opsConcluidas = opGerada && ops.every((o) => o.status === 'CONCLUIDA')
  const situacao = derivarSituacao({
    etapaFluxo: p.etapaFluxo,
    estado: p.estado,
    linkPendente: ctx.linkPendente.has(p.id),
    clienteAprovou,
    opGerada,
    opsConcluidas,
  })
  return { situacao, clienteAprovou, opGerada, opsConcluidas, orc, ops, podeAlterar: podeAlterarDados({ clienteAprovou, opGerada }) }
}

export interface FiltrosAndamento {
  situacao?: SituacaoAndamento
  operacao?: string
  busca?: string
  page: number
  limit: number
}

export async function listarPedidosEmAndamento(empresaId: string, f: FiltrosAndamento) {
  const where: Record<string, unknown> = { empresaId, orcamentoConcluidoEm: { not: null } }
  const busca = f.busca?.trim()
  if (busca) {
    const num = /^\d+$/.test(busca) ? Number(busca) : null
    where.OR = [
      { clienteNome: { contains: busca, mode: 'insensitive' } },
      { produtoNome: { contains: busca, mode: 'insensitive' } },
      { siglaAcabado: { contains: busca, mode: 'insensitive' } },
      ...(num !== null && num < 2_000_000_000 ? [{ numero: num }] : []),
    ]
  }
  const pedidos = (await prisma.pedidoProposta.findMany({
    where,
    select: SELECT_LISTA,
    orderBy: { orcamentoConcluidoEm: 'desc' },
    take: LIMITE_AVALIACAO,
  })) as unknown as LinhaPedido[]

  const ctx = await carregarContexto(empresaId, pedidos)
  const agora = Date.now()
  let linhas = pedidos.map((p) => {
    const a = avaliar(p, ctx)
    const operacao = operacaoDoPedido(p)
    const desde = p.responsavelDesde ?? p.orcamentoConcluidoEm
    return {
      id: p.id,
      numero: p.numero,
      cliente: p.clienteNome,
      produto: p.produtoNome || p.tipoEmbalagem,
      quantidade: p.quantidade,
      tiragens: p.tiragensTexto,
      siglaAcabado: p.siglaAcabado,
      operacao,
      rotuloOperacao: ROTULO_OPERACAO[operacao],
      situacao: a.situacao,
      rotuloSituacao: ROTULO_SITUACAO[a.situacao],
      etapaFluxo: p.etapaFluxo,
      setorResponsavel: p.setorResponsavel,
      clienteAprovou: a.clienteAprovou,
      opGerada: a.opGerada,
      ops: a.ops,
      orcamentoId: p.orcamentoGraficoId,
      orcamentoNumero: a.orc?.numero ?? null,
      valor: a.orc?.valor ?? null,
      orcamentoConcluidoEm: p.orcamentoConcluidoEm,
      dataEntrega: dataEntregaParaTexto(p.dataEntrega),
      paradoHaDias: desde ? Math.max(0, Math.floor((agora - desde.getTime()) / 86_400_000)) : null,
      podeAlterar: a.podeAlterar,
    }
  })
  if (f.situacao) linhas = linhas.filter((l) => l.situacao === f.situacao)
  if (f.operacao) linhas = linhas.filter((l) => l.operacao === f.operacao)

  const total = linhas.length
  const resumo: Record<string, number> = {}
  for (const l of linhas) resumo[l.situacao] = (resumo[l.situacao] ?? 0) + 1
  const inicio = (f.page - 1) * f.limit
  return {
    data: linhas.slice(inicio, inicio + f.limit),
    total,
    page: f.page,
    totalPages: Math.max(1, Math.ceil(total / f.limit)),
    resumo,
  }
}

async function carregarPedido(empresaId: string, id: string) {
  const p = await prisma.pedidoProposta.findFirst({ where: { id, empresaId, orcamentoConcluidoEm: { not: null } }, select: SELECT_LISTA })
  if (!p) throw new PedidosAndamentoError(404, 'Pedido não encontrado entre os pedidos em andamento.', 'NAO_ENCONTRADO')
  return p as unknown as LinhaPedido
}

export async function listarObservacoes(empresaId: string, pedidoId: string) {
  const logs = await prisma.logPedidoProposta.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId, tipoEvento: TIPO_OBSERVACAO },
    orderBy: { criadoEm: 'desc' },
    take: 200,
    select: { id: true, motivo: true, criadoEm: true, usuarioId: true },
  })
  const ids = [...new Set(logs.map((l) => l.usuarioId))]
  const usuarios = ids.length
    ? await prisma.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true } })
    : []
  const nomes = new Map(usuarios.map((u) => [u.id, u.nome]))
  return logs.map((l) => ({ id: l.id, texto: l.motivo ?? '', criadoEm: l.criadoEm, autor: nomes.get(l.usuarioId) ?? null }))
}

export async function detalharPedidoEmAndamento(empresaId: string, id: string) {
  const p = await carregarPedido(empresaId, id)
  const ctx = await carregarContexto(empresaId, [p])
  const a = avaliar(p, ctx)
  const operacao = operacaoDoPedido(p)

  const [ficha, envios, anexos, observacoes, eventos, etapasPre, verificacaoPre] = await Promise.all([
    obterFichaRascunho(empresaId, id),
    listarEnviosDoPedido(empresaId, id),
    prisma.anexoPedidoProposta.findMany({
      where: { empresaId, pedidoPropostaId: id, envioId: null },
      select: { id: true, nome: true, tipo: true, categoria: true },
      orderBy: { criadoEm: 'asc' },
    }),
    listarObservacoes(empresaId, id),
    prisma.logPedidoProposta.findMany({
      where: { empresaId, pedidoPropostaId: id, tipoEvento: { not: TIPO_OBSERVACAO } },
      orderBy: { criadoEm: 'desc' },
      take: 30,
      select: { id: true, tipoEvento: true, setorOrigem: true, setorDestino: true, motivo: true, criadoEm: true },
    }),
    // Fases da Pré-impressão (o PCP só acompanha). A antiga fase Ficha Técnica não aparece mais.
    prisma.etapaPreImpressao.findMany({
      where: { empresaId, pedidoPropostaId: id, etapa: { not: 'FICHA_TECNICA' } },
      orderBy: { ordem: 'asc' },
      select: {
        etapa: true, status: true, ordem: true, observacao: true, dataInicio: true, dataConclusao: true,
        aprovacaoStatus: true, aprovacaoForma: true, aprovacaoPor: true, aprovacaoEm: true, aprovacaoMotivo: true,
      },
    }),
    prisma.pedidoProposta.findFirst({
      where: { id, empresaId },
      select: { preImpressaoVerificadaEm: true, preImpressaoVerificadaPorId: true },
    }),
  ])

  const verificadorId = verificacaoPre?.preImpressaoVerificadaPorId ?? null
  const verificador = verificadorId
    ? await prisma.usuario.findFirst({
        where: { id: verificadorId, empresas: { some: { empresaId } } },
        select: { nome: true },
      }).catch(() => null)
    : null

  return {
    id: p.id,
    numero: p.numero,
    cliente: p.clienteNome,
    produto: p.produtoNome || p.tipoEmbalagem,
    quantidade: p.quantidade,
    tiragens: p.tiragensTexto,
    siglaAcabado: p.siglaAcabado,
    operacao,
    rotuloOperacao: ROTULO_OPERACAO[operacao],
    situacao: a.situacao,
    rotuloSituacao: ROTULO_SITUACAO[a.situacao],
    etapaFluxo: p.etapaFluxo,
    setorResponsavel: p.setorResponsavel,
    clienteAprovou: a.clienteAprovou,
    opGerada: a.opGerada,
    ops: a.ops,
    orcamento: p.orcamentoGraficoId ? { id: p.orcamentoGraficoId, ...(a.orc ?? { numero: null, status: '', valor: null }) } : null,
    orcamentoConcluidoEm: p.orcamentoConcluidoEm,
    dataEntrega: dataEntregaParaTexto(p.dataEntrega),
    podeAlterar: a.podeAlterar,
    ficha,
    envios,
    anexos,
    observacoes,
    eventos,
    preImpressao: {
      etapas: etapasPre,
      verificadaEm: verificacaoPre?.preImpressaoVerificadaEm ?? null,
      verificadaPor: verificador?.nome ?? null,
    },
  }
}

export async function registrarObservacao(empresaId: string, pedidoId: string, usuarioId: string, texto: string) {
  const t = texto.trim()
  if (t.length < 1) throw new PedidosAndamentoError(400, 'Escreva a observação.', 'TEXTO_OBRIGATORIO')
  if (t.length > 1000) throw new PedidosAndamentoError(400, 'A observação passou de 1000 caracteres.', 'TEXTO_GRANDE')
  const p = await prisma.pedidoProposta.findFirst({ where: { id: pedidoId, empresaId }, select: { id: true, estado: true } })
  if (!p) throw new PedidosAndamentoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  await prisma.logPedidoProposta.create({
    data: {
      pedidoPropostaId: pedidoId,
      empresaId,
      estadoAnterior: p.estado,
      estadoNovo: p.estado,
      usuarioId,
      motivo: t,
      tipoEvento: TIPO_OBSERVACAO,
      setorOrigem: 'PCP',
      origem: `usuario:${usuarioId}`,
    } as never,
  })
  return listarObservacoes(empresaId, pedidoId)
}

/** Altera a Ficha Master (rascunho) do pedido. Só com cliente aprovado e OP gerada. A faca atual não muda aqui. */
export async function alterarFicha(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
  dados: { rascunho?: unknown; numeroMatriz?: string | null; justificativa?: string | null },
) {
  const p = await carregarPedido(empresaId, pedidoId)
  const ctx = await carregarContexto(empresaId, [p])
  const a = avaliar(p, ctx)
  if (!a.podeAlterar) {
    throw new PedidosAndamentoError(
      409,
      'Os dados só podem ser alterados depois da aprovação do cliente e da geração da OP.',
      'ALTERACAO_BLOQUEADA',
    )
  }
  const antes = await obterFichaRascunho(empresaId, pedidoId)
  await salvarFichaRascunho(empresaId, pedidoId, usuarioId, { rascunho: dados.rascunho, numeroMatriz: dados.numeroMatriz })
  const depois = await obterFichaRascunho(empresaId, pedidoId)
  // Histórico "orçado × utilizado" da Ficha Master (sem a imagem da faca, que é binária).
  await registrarLogFicha({
    empresaId,
    pedidoId,
    usuarioId,
    antes: { rascunho: antes.rascunho, numeroMatriz: antes.numeroMatriz },
    depois: { rascunho: depois.rascunho, numeroMatriz: depois.numeroMatriz },
    justificativa: dados.justificativa,
  })
  return depois
}

export { ehSituacao }
