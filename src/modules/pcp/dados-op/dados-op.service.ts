/**
 * Dados de programação da OP por item de orçamento (acesso ao banco).
 * empresaId EXPLÍCITO em toda query (o prismaScoped não isola SUPER_ADMIN).
 */
import { itensDeVariacaoDoPedido } from '../variacao-producao/variacao-producao.service'
import { normalizarEntregas } from '../../orcamento-grafico/pedido-proposta/entrega-pedido'
import { prisma } from '../../../lib/prisma'
import { calcularSaldo } from '../analise-producao/verificacao-estoque.service'
import { operacaoDoPedido } from '../../orcamento-grafico/fluxo-operacao/fluxo-operacao.motor'
import {
  DadosOpError, PASTAS, type Pasta, avisosNaoBloqueantes, normalizarDados, pendenciasBloqueantes, sugerirCartao,
  type DadosOp, type DadosOpEntrada, type SugestaoCartao, type TipoOp,
} from './dados-op.motor'

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function diaIso(d: Date | null | undefined): string | null {
  return d ? d.toISOString().slice(0, 10) : null
}

/** Linha do banco → DadosOp. */
export function linhaParaDados(r: {
  prioridade: string; dataEntrega: Date | null; entregas: unknown; tipoOp: string | null; facaSituacao: string
  numeroMatriz: string | null; cartaoSituacao: string; cartaoDescricao: string | null
  cartaoKgEstoque: unknown; cartaoKgEncomendado: unknown; cartaoOrigem: string; excedentePerc: unknown
  opReserva: boolean; tipoColagem: string | null; pasta?: string | null; observacoes: string | null
}): DadosOp {
  const entregas = Array.isArray(r.entregas)
    ? (r.entregas as Array<{ data?: string; quantidade?: number }>)
        .filter((x) => typeof x?.data === 'string' && Number(x?.quantidade) > 0)
        .map((x) => ({ data: x.data as string, quantidade: Number(x.quantidade) }))
    : []
  return {
    prioridade: r.prioridade as DadosOp['prioridade'],
    dataEntrega: diaIso(r.dataEntrega),
    entregas,
    tipoOp: (r.tipoOp as TipoOp | null) ?? null,
    facaSituacao: r.facaSituacao as DadosOp['facaSituacao'],
    numeroMatriz: r.numeroMatriz,
    cartaoSituacao: r.cartaoSituacao as DadosOp['cartaoSituacao'],
    cartaoDescricao: r.cartaoDescricao,
    cartaoKgEstoque: num(r.cartaoKgEstoque),
    cartaoKgEncomendado: num(r.cartaoKgEncomendado),
    cartaoOrigem: r.cartaoOrigem === 'WMS' ? 'WMS' : 'MANUAL',
    excedentePerc: num(r.excedentePerc),
    opReserva: r.opReserva,
    tipoColagem: r.tipoColagem,
    pasta: (PASTAS as readonly string[]).includes(String(r.pasta)) ? (r.pasta as Pasta) : null,
    observacoes: r.observacoes,
  }
}

/** Dados salvos do item (ou null). Usado pela emissão da OP. */
export async function carregarDadosParaEmissao(empresaId: string, itemId: string): Promise<DadosOp | null> {
  const r = await prisma.dadosProgramacaoOp.findFirst({ where: { empresaId, orcamentoItemId: itemId } })
  return r ? linhaParaDados(r as never) : null
}

async function carregarItem(empresaId: string, itemId: string) {
  const item = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: itemId, empresaId },
    select: {
      id: true, sequencia: true, descricao: true, quantidade: true, papelId: true, suporteProducaoId: true,
      suporteId: true, resultadoCalculo: true, orcamentoId: true,
      orcamento: { select: { id: true, numero: true, clienteNome: true } },
    },
  })
  if (!item) throw new DadosOpError(404, 'Item de orçamento não encontrado.', 'NAO_ENCONTRADO')
  return item
}

function pesoPapelKg(resultado: unknown): number | null {
  const kg = (resultado as { papel?: { pesoKg?: unknown } } | null)?.papel?.pesoKg
  const n = num(kg)
  return n != null && n > 0 ? n : null
}

const PADRAO: DadosOp = {
  prioridade: 'NORMAL', dataEntrega: null, entregas: [], tipoOp: null, facaSituacao: 'NAO_INFORMADA', numeroMatriz: null,
  cartaoSituacao: 'NAO_INFORMADO', cartaoDescricao: null, cartaoKgEstoque: null, cartaoKgEncomendado: null,
  cartaoOrigem: 'MANUAL', excedentePerc: null, opReserva: false, tipoColagem: null, pasta: null, observacoes: null,
}

const TIPO_POR_OPERACAO: Record<string, TipoOp> = { NOVO: 'NOVO', REPETICAO: 'REPETICAO', ALTERACAO: 'ALTERACAO', MOSTRUARIO: 'PILOTO' }

export interface VisaoDadosOp {
  item: { id: string; sequencia: number; descricao: string | null; quantidade: number; orcamentoNumero: number | null; clienteNome: string | null }
  dados: DadosOp
  salvo: boolean
  pendencias: string[]
  avisos: string[]
  /** Sugestões vindas do pedido/orçamento (o operador confere). */
  sugestoes: {
    tipoOp: TipoOp | null
    facaSituacao: DadosOp['facaSituacao'] | null
    numeroMatriz: string | null
    cartaoDescricao: string | null
    necessarioKg: number | null
  }
  op: { id: string; numero: number; status: string } | null
}

export async function obterDadosOp(empresaId: string, itemId: string): Promise<VisaoDadosOp> {
  const item = await carregarItem(empresaId, itemId)
  const [row, op, pedido, papel] = await Promise.all([
    prisma.dadosProgramacaoOp.findFirst({ where: { empresaId, orcamentoItemId: itemId } }),
    prisma.ordemProducao.findFirst({ where: { empresaId, orcamentoItemId: itemId }, select: { id: true, numero: true, status: true } }),
    prisma.pedidoProposta.findFirst({
      where: { empresaId, orcamentoGraficoId: item.orcamentoId },
      select: {
        tipoPedido: true, tipoPedidoDerivado: true, exigeAmostra: true, exigeProva: true, situacaoArte: true,
        alteracaoImpressao: true, solicitaAlteracao: true, situacaoFaca: true, numeroMatriz: true,
        dataEntrega: true, entregasProgramadas: true,
      },
    }),
    item.papelId
      ? prisma.precoMateriaPrima.findFirst({ where: { id: item.papelId, empresaId }, select: { descricao: true } })
      : Promise.resolve(null),
  ])
  const entregasPedido = normalizarEntregas(pedido?.entregasProgramadas)
  const dados = row
    ? linhaParaDados(row as never)
    : { ...PADRAO, dataEntrega: diaIso(pedido?.dataEntrega ?? null), entregas: entregasPedido }
  const faca = pedido?.situacaoFaca
  return {
    item: {
      id: item.id, sequencia: item.sequencia, descricao: item.descricao, quantidade: Number(item.quantidade),
      orcamentoNumero: item.orcamento.numero ?? null, clienteNome: item.orcamento.clienteNome ?? null,
    },
    dados,
    salvo: !!row,
    pendencias: pendenciasBloqueantes(row ? dados : null),
    avisos: avisosNaoBloqueantes(row ? dados : null),
    sugestoes: {
      tipoOp: pedido ? TIPO_POR_OPERACAO[operacaoDoPedido(pedido as never)] ?? null : null,
      facaSituacao: faca === 'NOVA' || faca === 'EXISTENTE' ? faca : null,
      numeroMatriz: pedido?.numeroMatriz ?? null,
      cartaoDescricao: papel?.descricao ?? null,
      necessarioKg: pesoPapelKg(item.resultadoCalculo),
    },
    op: op ?? null,
  }
}

export async function salvarDadosOp(empresaId: string, itemId: string, usuarioId: string, entrada: DadosOpEntrada): Promise<VisaoDadosOp> {
  await carregarItem(empresaId, itemId)
  const d = normalizarDados(entrada)
  const data = {
    prioridade: d.prioridade,
    dataEntrega: d.dataEntrega ? new Date(`${d.dataEntrega}T12:00:00.000Z`) : null,
    entregas: d.entregas.length ? d.entregas : null,
    tipoOp: d.tipoOp,
    facaSituacao: d.facaSituacao,
    numeroMatriz: d.numeroMatriz,
    cartaoSituacao: d.cartaoSituacao,
    cartaoDescricao: d.cartaoDescricao,
    cartaoKgEstoque: d.cartaoKgEstoque,
    cartaoKgEncomendado: d.cartaoKgEncomendado,
    cartaoOrigem: d.cartaoOrigem,
    cartaoConsultadoEm: d.cartaoOrigem === 'WMS' ? new Date() : null,
    excedentePerc: d.excedentePerc,
    opReserva: d.opReserva,
    tipoColagem: d.tipoColagem,
    pasta: d.pasta,
    observacoes: d.observacoes,
    atualizadoPorId: usuarioId,
  }
  const existente = await prisma.dadosProgramacaoOp.findFirst({ where: { empresaId, orcamentoItemId: itemId }, select: { id: true } })
  if (existente) {
    await prisma.dadosProgramacaoOp.update({ where: { id: existente.id }, data: data as never })
  } else {
    await prisma.dadosProgramacaoOp.create({ data: { empresaId, orcamentoItemId: itemId, ...data } as never })
  }
  return obterDadosOp(empresaId, itemId)
}

export interface SaldoCartao {
  encontrado: boolean
  mensagem: string | null
  origem: 'WMS' | 'ERP' | 'NENHUM' | null
  fisicoKg: number | null
  reservadoKg: number | null
  disponivelKg: number | null
  necessarioKg: number | null
  produto: string | null
  sugestao: SugestaoCartao | null
}

/** Busca o saldo do cartão do item no WMS/estoque (mesma regra do PCP: WMS se houver saldo endereçado, senão ERP). */
export async function consultarSaldoCartao(empresaId: string, itemId: string): Promise<SaldoCartao> {
  const item = await carregarItem(empresaId, itemId)
  const vazio = (mensagem: string, extra: Partial<SaldoCartao> = {}): SaldoCartao => ({
    encontrado: false, mensagem, origem: null, fisicoKg: null, reservadoKg: null, disponivelKg: null,
    necessarioKg: pesoPapelKg(item.resultadoCalculo), produto: null, sugestao: null, ...extra,
  })
  if (!item.papelId) return vazio('O item não tem papel definido. Informe o estoque manualmente.')
  const papel = await prisma.precoMateriaPrima.findFirst({
    where: { id: item.papelId, empresaId }, select: { descricao: true, produtoId: true },
  })
  if (!papel?.produtoId) {
    return vazio('Este papel não está vinculado a um produto de estoque. Vincule em Preços de Materiais ou informe manualmente.', { produto: papel?.descricao ?? null })
  }
  const produto = await prisma.produto.findFirst({
    where: { id: papel.produtoId, empresaId }, select: { codigo: true, nome: true, unidade: true },
  })
  if (!produto) return vazio('Produto de estoque do papel não encontrado.', { produto: papel.descricao })
  const nomeProduto = `${produto.codigo} - ${produto.nome}`
  const saldo = await calcularSaldo(empresaId, papel.produtoId)
  const necessarioKg = pesoPapelKg(item.resultadoCalculo)
  if (saldo.origem === 'NENHUM') {
    return vazio('Nenhum saldo registrado no WMS nem no estoque para este cartão. Informe manualmente.', { produto: nomeProduto, origem: 'NENHUM', necessarioKg })
  }
  if (produto.unidade.toUpperCase() !== 'KG') {
    return vazio(`O produto de estoque está em ${produto.unidade}, não em KG. Informe manualmente.`, { produto: nomeProduto, origem: saldo.origem, necessarioKg })
  }
  const disponivel = Math.max(0, saldo.fisico - saldo.reservado)
  return {
    encontrado: true, mensagem: null, origem: saldo.origem,
    fisicoKg: saldo.fisico, reservadoKg: saldo.reservado, disponivelKg: disponivel, necessarioKg, produto: nomeProduto,
    sugestao: necessarioKg ? sugerirCartao(necessarioKg, disponivel) : null,
  }
}

export interface ItemDoPedido {
  itemId: string
  sequencia: number
  descricao: string | null
  quantidade: number
  dadosInformados: boolean
  pendencias: string[]
  op: { id: string; numero: number; status: string } | null
  /** Item derivado so para producao (nao e do orcamento aprovado). */
  variacao?: boolean
  /** Versao de producao (modo producao): substitui o item aprovado na OP. */
  versaoProducao?: boolean
  /** Variacao com quantidade diferente da origem ainda nao recalculada no editor. */
  precisaCalcular?: boolean
}

/** Itens do orçamento do Pedido/Proposta, com a situação dos dados da OP (tela de Pedidos em Andamento). */
export async function listarItensDoPedido(empresaId: string, pedidoPropostaId: string): Promise<{ orcamentoId: string | null; itens: ItemDoPedido[] }> {
  const ped = await prisma.pedidoProposta.findFirst({ where: { id: pedidoPropostaId, empresaId }, select: { orcamentoGraficoId: true } })
  if (!ped) throw new DadosOpError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  if (!ped.orcamentoGraficoId) return { orcamentoId: null, itens: [] }
  const itens = await prisma.itemOrcamentoGrafico.findMany({
    where: { empresaId, orcamentoId: ped.orcamentoGraficoId },
    orderBy: { sequencia: 'asc' },
    select: { id: true, sequencia: true, descricao: true, quantidade: true },
  })
  // Variacoes de producao do pedido (itens derivados, so para producao) entram na mesma lista.
  const variacoes = await itensDeVariacaoDoPedido(empresaId, pedidoPropostaId)
  const idsVariacao = new Set(variacoes.map((v) => v.id))
  // Item aprovado com versão de produção (modo produção): quem gera a OP é a versão.
  const comVersao = new Set(variacoes.filter((v) => v.variacao.versaoProducao).map((v) => v.variacao.itemOrigemId))
  const idsVersao = new Set(variacoes.filter((v) => v.variacao.versaoProducao).map((v) => v.id))
  for (let i = itens.length - 1; i >= 0; i--) if (comVersao.has(itens[i].id)) itens.splice(i, 1)
  const precisaCalcular = new Map(variacoes.map((v) => [v.id, v.precisaCalcular]))
  itens.push(...variacoes.map((v) => ({ id: v.id, sequencia: v.sequencia, descricao: v.descricao, quantidade: v.quantidade })))
  const ids = itens.map((i) => i.id)
  const [dados, ops] = ids.length
    ? await Promise.all([
        prisma.dadosProgramacaoOp.findMany({ where: { empresaId, orcamentoItemId: { in: ids } } }),
        prisma.ordemProducao.findMany({ where: { empresaId, orcamentoItemId: { in: ids } }, select: { id: true, numero: true, status: true, orcamentoItemId: true } }),
      ])
    : [[], []]
  const dadosPorItem = new Map(dados.map((d) => [d.orcamentoItemId, linhaParaDados(d as never)]))
  const opPorItem = new Map(ops.map((o) => [o.orcamentoItemId as string, { id: o.id, numero: o.numero, status: o.status }]))
  return {
    orcamentoId: ped.orcamentoGraficoId,
    itens: itens.map((i) => {
      const d = dadosPorItem.get(i.id) ?? null
      return {
        itemId: i.id, sequencia: i.sequencia, descricao: i.descricao, quantidade: Number(i.quantidade),
        dadosInformados: !!d, pendencias: pendenciasBloqueantes(d), op: opPorItem.get(i.id) ?? null,
        variacao: idsVariacao.has(i.id) && !idsVersao.has(i.id), versaoProducao: idsVersao.has(i.id), precisaCalcular: precisaCalcular.get(i.id) ?? false,
      }
    }),
  }
}
