/**
 * Ajuste de Produção da OP (PCP > Pedidos em Andamento).
 *
 * O PCP adapta a OP ao estoque e ao processo do momento SEM tocar no orçamento aprovado. Os ajustes ficam em
 * `ajuste_producao_op` (camada de sobreposição) e só a DIFERENÇA entre a produção antes e depois do ajuste é
 * aplicada à OP (etapas, planos, materiais, quantidade). Tudo gera log (`log_ajuste_producao_op`).
 *
 * Isolamento multiempresa: empresaId explícito em toda consulta; o empresaId gravado é o da OP real.
 * Spec: .kiro/specs/pcp-ajuste-producao-op/
 */
import { Prisma } from '@prisma/client'
import { prisma } from '../../../lib/prisma'
import { criarFilhasDaOp, type Tx } from '../../orcamento-grafico/orcamento-grafico-op.service'
import { carregarDadosParaEmissao } from '../dados-op/dados-op.service'
import { calcularSaldo } from '../analise-producao/verificacao-estoque.service'
import { validarCredenciaisSupervisor } from '../../conferencia-entrada/validar-supervisor.service'
import { getPermissoes } from '../permissoes-pcp.routes'
import {
  AjusteInvalidoError,
  aplicarAjustes,
  camposFixosDoAlvo,
  campoPermitido,
  catalogoDeCampos,
  diffPorChave,
  indexarPorChave,
  lerValor,
  listarLinhasDinamicas,
  normalizarValor,
  resolverCampo,
  statusOpPermiteAjuste,
  travaDaEtapa,
  travaDoMaterial,
  valoresIguais,
  type AjusteAplicavel,
  type Escopo,
} from './ajuste-producao.motor'

export class AjusteProducaoError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'AjusteProducaoError'
  }
}

export type AcaoAjuste = 'ajustar-producao' | 'reverter-producao' | 'autorizar-falta-estoque' | 'gerenciar-variacao'
const MENU = 'pedidos-andamento'

/**
 * Ações novas do menu `pedidos-andamento`: NEGADAS por padrão (diferente das ações antigas, liberadas quando o menu
 * não está configurado). Só ADMIN/SUPER_ADMIN ou quem recebeu a ação em PCP > Permissões > Acesso.
 */
export async function acaoDeAjusteLiberada(
  empresaId: string,
  usuarioId: string,
  perfil: string | undefined,
  acao: AcaoAjuste,
): Promise<boolean> {
  if (perfil === 'ADMIN' || perfil === 'SUPER_ADMIN') return true
  const p = (await getPermissoes(empresaId, usuarioId)) as unknown as { acessoMenus?: Record<string, { habilitado?: boolean; acoes?: string[] }> }
  const cfg = p.acessoMenus?.[MENU]
  return !!cfg && cfg.habilitado !== false && Array.isArray(cfg.acoes) && cfg.acoes.includes(acao)
}

async function parametroBool(empresaId: string, chave: string, padrao: boolean): Promise<boolean> {
  const p = await prisma.parametro.findUnique({ where: { empresaId_chave: { empresaId, chave } }, select: { valor: true } })
  if (!p) return padrao
  return !['false', '0', 'nao', 'não'].includes(p.valor.trim().toLowerCase())
}

function toNum(v: unknown, def = 0): number {
  if (v === null || v === undefined) return def
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : def
}

// ─────────────────────────────────────────────────────────────────────────────
// Contexto (pedido → OP → item de orçamento + ajustes ativos)
// ─────────────────────────────────────────────────────────────────────────────

const INCLUDE_ITEM = {
  orcamento: true,
  planos: true,
} as const

interface Selecao {
  opId?: string
  itemId?: string
}

/**
 * Resolve pedido → item de orçamento → (OP, se já existir) → ajustes ativos. O ajuste é do ITEM: vale antes da OP
 * (a OP já nasce com ele, ver emitirOpDoCalculo) e depois dela (a diferença é aplicada na OP existente).
 */
async function carregarContexto(empresaId: string, pedidoId: string, sel: Selecao = {}) {
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId, orcamentoConcluidoEm: { not: null } },
    select: { id: true, orcamentoGraficoId: true },
  })
  if (!pedido) throw new AjusteProducaoError(404, 'Pedido não encontrado entre os pedidos em andamento.', 'NAO_ENCONTRADO')
  if (!pedido.orcamentoGraficoId) throw new AjusteProducaoError(409, 'Pedido sem orçamento vinculado.', 'SEM_ORCAMENTO')

  const itensOrc = await prisma.itemOrcamentoGrafico.findMany({
    where: { empresaId, orcamentoId: pedido.orcamentoGraficoId },
    select: { id: true, sequencia: true, descricao: true },
    orderBy: { sequencia: 'asc' },
  })
  // Variacoes de producao (itens derivados) tambem podem ser ajustadas.
  const variacoesRows = await prisma.itemVariacaoProducao.findMany({ where: { empresaId, pedidoPropostaId: pedido.id }, select: { itemId: true } })
  const itensVar = variacoesRows.length
    ? await prisma.itemOrcamentoGrafico.findMany({
        where: { empresaId, id: { in: variacoesRows.map((v) => v.itemId) } },
        select: { id: true, sequencia: true, descricao: true },
        orderBy: { sequencia: 'asc' },
      })
    : []
  const idsVariacao = new Set(itensVar.map((i) => i.id))
  const itensLista = [...itensOrc, ...itensVar]
  if (!itensLista.length) throw new AjusteProducaoError(409, 'O orçamento do pedido não tem itens.', 'SEM_ITEM')
  const ops = await prisma.ordemProducao.findMany({
    where: { empresaId, status: { not: 'CANCELADA' }, orcamentoItemId: { in: itensLista.map((i) => i.id) } },
    select: { id: true, empresaId: true, numero: true, status: true, orcamentoItemId: true, quantidade: true },
    orderBy: { numero: 'asc' },
  })

  let itemId = sel.itemId
  if (!itemId && sel.opId) {
    itemId = ops.find((o) => o.id === sel.opId)?.orcamentoItemId ?? undefined
    if (!itemId) throw new AjusteProducaoError(404, 'OP não pertence a este pedido.', 'OP_NAO_ENCONTRADA')
  }
  if (!itemId) itemId = itensLista[0].id
  if (!itensLista.some((i) => i.id === itemId)) throw new AjusteProducaoError(404, 'Item não pertence a este pedido.', 'ITEM_NAO_ENCONTRADO')
  const op = ops.find((o) => o.orcamentoItemId === itemId) ?? null

  const item = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: itemId, empresaId },
    include: { orcamento: true, planos: { where: { empresaId }, orderBy: { sequencia: 'asc' } } },
  })
  if (!item) throw new AjusteProducaoError(404, 'Item de orçamento não encontrado.', 'ITEM_NAO_ENCONTRADO')
  const ativos = await prisma.ajusteProducaoOp.findMany({
    where: { empresaId, itemOrcamentoId: itemId, ativo: true },
    orderBy: { criadoEm: 'asc' },
  })
  const itens = itensLista.map((i) => ({
    id: i.id,
    sequencia: i.sequencia,
    descricao: i.descricao,
    variacao: idsVariacao.has(i.id),
    opNumero: ops.find((o) => o.orcamentoItemId === i.id)?.numero ?? null,
  }))
  return { empresaId, pedido, itens, op, item, ativos }
}

type Contexto = Awaited<ReturnType<typeof carregarContexto>>
type AjusteRow = Contexto['ativos'][number]

function chaveAjuste(escopo: string, alvoId: string, campo: string): string {
  return `${escopo}|${alvoId}|${campo}`
}

interface AjusteDef {
  escopo: Escopo
  alvoId: string
  campo: string
  valorOrcado: unknown
  valorProducao: unknown
  justificativa: string | null
}

function paraAplicavel(defs: Iterable<AjusteDef | AjusteRow>): AjusteAplicavel[] {
  return [...defs].map((d) => ({ escopo: d.escopo as Escopo, alvoId: d.alvoId, campo: d.campo, valorProducao: d.valorProducao }))
}

function rotuloDoCampo(campo: string): string {
  const r = resolverCampo(campo)
  if (!r) return campo
  if (r.kind === 'fixo') return r.def.rotulo
  const prefixo = r.familia === 'tinta' ? 'Tinta' : r.familia === 'impressao' ? 'Impressão' : 'Acabamento'
  return `${prefixo}: ${r.nome}`
}

// ─────────────────────────────────────────────────────────────────────────────
// Geração da produção (mesma regra da emissão da OP, numa OP descartável)
// ─────────────────────────────────────────────────────────────────────────────

interface GeradoPlano {
  sequencia: number
  nome: string
  tipo: string
  formato: string | null
  cores: string | null
  tiragem: number | null
  montagem: string | null
  matriz: string | null
  material: string | null
  gramatura: number | null
  pesoKg: number | null
  aproveitamento: number | null
}
interface GeradoEtapa {
  descricao: string
  centroProducaoId: string | null
  tempoSetupMinutos: number
  tempoOperacaoCalculado: number
  planoSeq: number | null
  tipoColagem: string | null
}
interface GeradoMaterial {
  descricaoProduto: string
  tipoMaterial: string | null
  unidadeMedida: string
  quantidade: number
}
interface Gerado {
  quantidade: number
  planos: GeradoPlano[]
  etapas: GeradoEtapa[]
  materiais: GeradoMaterial[]
}

/**
 * Gera, na transação, o que a OP teria para o conjunto de ajustes informado. Usa `criarFilhasDaOp` (a mesma regra da
 * emissão) numa OP descartável que é apagada em seguida. Nada fica no banco.
 */
async function gerarProducao(tx: Tx, ctx: Contexto, ajustes: AjusteAplicavel[], dadosOp: Awaited<ReturnType<typeof carregarDadosParaEmissao>>): Promise<Gerado> {
  const empresaId = ctx.empresaId
  const visao = aplicarAjustes(ctx.item as never, ctx.item.planos as never, ajustes) as unknown as {
    item: typeof ctx.item
    planos: typeof ctx.item.planos
  }
  const quantidade = toNum(visao.item.quantidade)
  const scratch = await tx.ordemProducao.create({
    data: {
      empresaId,
      numero: -Math.floor(1 + Math.random() * 2_000_000_000),
      quantidade,
      unidadeMedida: 'UN',
      origemImportacao: 'AJUSTE_SIMULACAO',
    },
    select: { id: true },
  })
  try {
    await criarFilhasDaOp(tx, {
      opId: scratch.id,
      empresaId,
      item: { ...visao.item, planos: visao.planos } as never,
      planos: visao.planos,
      quantidade,
      descricaoItem: visao.item.descricao ?? `Item ${visao.item.sequencia}`,
      avisos: [],
      dadosOp,
    })
    const [planos, etapas, materiais] = await Promise.all([
      tx.planoOrdemProducao.findMany({ where: { ordemProducaoId: scratch.id }, orderBy: { sequencia: 'asc' } }),
      tx.etapaOrdemProducao.findMany({ where: { ordemProducaoId: scratch.id }, orderBy: { sequencia: 'asc' }, include: { plano: { select: { sequencia: true } } } }),
      tx.itemOrdemProducao.findMany({ where: { ordemProducaoId: scratch.id }, orderBy: { descricaoProduto: 'asc' } }),
    ])
    return {
      quantidade,
      planos: planos.map((p) => ({
        sequencia: p.sequencia, nome: p.nome, tipo: p.tipo, formato: p.formato, cores: p.cores,
        tiragem: p.tiragem == null ? null : Number(p.tiragem), montagem: p.montagem, matriz: p.matriz, material: p.material,
        gramatura: p.gramatura == null ? null : Number(p.gramatura), pesoKg: p.pesoKg == null ? null : Number(p.pesoKg),
        aproveitamento: p.aproveitamento,
      })),
      etapas: etapas.map((e) => ({
        descricao: e.descricao, centroProducaoId: e.centroProducaoId,
        tempoSetupMinutos: Number(e.tempoSetupMinutos), tempoOperacaoCalculado: Number(e.tempoOperacaoCalculado),
        planoSeq: e.plano?.sequencia ?? null, tipoColagem: e.tipoColagem,
      })),
      materiais: materiais.map((m) => ({
        descricaoProduto: m.descricaoProduto, tipoMaterial: m.tipoMaterial, unidadeMedida: m.unidadeMedida, quantidade: Number(m.quantidade),
      })),
    }
  } finally {
    await tx.programacaoEntrega.deleteMany({ where: { ordemProducaoId: scratch.id } })
    await tx.ordemProducao.delete({ where: { id: scratch.id } })
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Diferença e aplicação na OP real
// ─────────────────────────────────────────────────────────────────────────────

const chaveMaterial = (m: GeradoMaterial) => `${m.tipoMaterial ?? ''}|${m.descricaoProduto}`

interface ResumoDiferenca {
  quantidade: { antes: number; depois: number } | null
  planos: { adicionados: number; alterados: number; removidos: number }
  etapas: { adicionadas: string[]; removidas: string[]; alteradas: string[] }
  materiais: { adicionados: string[]; removidos: string[]; alterados: Array<{ descricao: string; de: number; para: number; unidade: string }> }
}

function calcularDiferenca(antes: Gerado, depois: Gerado) {
  const planos = diffPorChave(antes.planos, depois.planos, (p) => String(p.sequencia), (a, b) =>
    a.nome === b.nome && a.formato === b.formato && a.cores === b.cores && valoresIguais(a.tiragem, b.tiragem) &&
    a.montagem === b.montagem && a.matriz === b.matriz && a.material === b.material && valoresIguais(a.gramatura, b.gramatura) &&
    valoresIguais(a.pesoKg, b.pesoKg) && a.aproveitamento === b.aproveitamento)
  const etapas = diffPorChave(antes.etapas, depois.etapas, (e) => e.descricao, (a, b) =>
    a.centroProducaoId === b.centroProducaoId && valoresIguais(a.tempoSetupMinutos, b.tempoSetupMinutos) &&
    valoresIguais(a.tempoOperacaoCalculado, b.tempoOperacaoCalculado) && a.planoSeq === b.planoSeq)
  const materiais = diffPorChave(antes.materiais, depois.materiais, chaveMaterial, (a, b) => valoresIguais(a.quantidade, b.quantidade) && a.unidadeMedida === b.unidadeMedida)
  const quantidade = valoresIguais(antes.quantidade, depois.quantidade) ? null : { antes: antes.quantidade, depois: depois.quantidade }
  return { planos, etapas, materiais, quantidade }
}

type Diferenca = ReturnType<typeof calcularDiferenca>

function resumir(d: Diferenca): ResumoDiferenca {
  return {
    quantidade: d.quantidade,
    planos: { adicionados: d.planos.adicionados.length, alterados: d.planos.alterados.length, removidos: d.planos.removidos.length },
    etapas: {
      adicionadas: d.etapas.adicionados.map((x) => x.depois.descricao),
      removidas: d.etapas.removidos.map((x) => x.antes.descricao),
      alteradas: d.etapas.alterados.map((x) => x.depois.descricao),
    },
    materiais: {
      adicionados: d.materiais.adicionados.map((x) => `${x.depois.descricaoProduto} (${x.depois.quantidade} ${x.depois.unidadeMedida})`),
      removidos: d.materiais.removidos.map((x) => x.antes.descricaoProduto),
      alterados: d.materiais.alterados.map((x) => ({ descricao: x.depois.descricaoProduto, de: x.antes.quantidade, para: x.depois.quantidade, unidade: x.depois.unidadeMedida })),
    },
  }
}

export interface FaltaEstoque {
  descricao: string
  unidade: string
  necessario: number
  disponivel: number
  falta: number
  produtoId: string
}

/** Papel: liga ao produto de estoque pelo suporte (PrecoMateriaPrima.produtoId). Demais materiais: sem vínculo (aviso). */
async function conferirEstoque(ctx: Contexto, diff: Diferenca, avisos: string[]): Promise<FaltaEstoque[]> {
  const empresaId = ctx.empresaId
  const precisam: Array<{ m: GeradoMaterial; necessario: number }> = []
  const itensReais = await prisma.itemOrdemProducao.findMany({
    where: { ordemProducaoId: ctx.op?.id ?? '' },
    select: { descricaoProduto: true, tipoMaterial: true, quantidadeLiberada: true },
  })
  const liberadoPor = new Map<string, number>()
  for (const i of itensReais) {
    const k = `${i.tipoMaterial ?? ''}|${i.descricaoProduto}`
    liberadoPor.set(k, (liberadoPor.get(k) ?? 0) + Number(i.quantidadeLiberada))
  }
  for (const x of diff.materiais.adicionados) {
    precisam.push({ m: x.depois, necessario: Math.max(0, x.depois.quantidade - (liberadoPor.get(chaveMaterial(x.depois)) ?? 0)) })
  }
  for (const x of diff.materiais.alterados) {
    if (x.depois.quantidade <= x.antes.quantidade) continue
    precisam.push({ m: x.depois, necessario: Math.max(0, x.depois.quantidade - (liberadoPor.get(chaveMaterial(x.depois)) ?? 0)) })
  }
  if (!precisam.length) return []

  const suportes = await prisma.suporteGrafico.findMany({ where: { empresaId }, select: { id: true, codigo: true, descricao: true } })
  const suportePorDescricao = new Map(suportes.map((s) => [`${s.codigo} - ${s.descricao}`.slice(0, 200), s.id]))
  const faltas: FaltaEstoque[] = []
  const semVinculo: string[] = []
  for (const { m, necessario } of precisam) {
    if (necessario <= 0) continue
    const suporteId = m.tipoMaterial === 'PAPEL' ? suportePorDescricao.get(m.descricaoProduto) : undefined
    const preco = suporteId
      ? await prisma.precoMateriaPrima.findFirst({
          where: { empresaId, suporteId, tipo: 'PAPEL', status: true, produtoId: { not: null } },
          orderBy: { dataVigencia: 'desc' },
          select: { produtoId: true },
        })
      : null
    if (!preco?.produtoId) {
      semVinculo.push(m.descricaoProduto)
      continue
    }
    const saldo = await calcularSaldo(empresaId, preco.produtoId, ctx.op?.id)
    const disponivel = Math.max(0, saldo.fisico - saldo.reservado)
    if (disponivel + 1e-9 < necessario) {
      faltas.push({
        descricao: m.descricaoProduto, unidade: m.unidadeMedida, produtoId: preco.produtoId,
        necessario: round4(necessario), disponivel: round4(disponivel), falta: round4(necessario - disponivel),
      })
    }
  }
  if (semVinculo.length) avisos.push(`Sem vínculo com produto de estoque (saldo não conferido): ${[...new Set(semVinculo)].join('; ')}.`)
  return faltas
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

const STATUS_FILA = ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA']

async function proximaPosicaoFila(tx: Tx, empresaId: string, centroId: string): Promise<number> {
  const r = await tx.etapaOrdemProducao.aggregate({
    where: { centroProducaoId: centroId, status: { in: STATUS_FILA }, ordemProducao: { empresaId } },
    _max: { posicaoFila: true },
  })
  return (r._max.posicaoFila ?? 0) + 1
}

/** Aplica à OP real só a diferença. Respeita as travas (etapa/material) e devolve avisos do que ficou de fora. */
async function aplicarDiferencaNaOp(tx: Tx, ctx: Contexto, diff: Diferenca, avisos: string[]): Promise<void> {
  const empresaId = ctx.empresaId
  const opId = ctx.op!.id

  // Quantidade da OP.
  if (diff.quantidade) {
    await tx.ordemProducao.update({ where: { id: opId }, data: { quantidade: diff.quantidade.depois } })
  }

  // Planos (por sequência).
  const planosReais = await tx.planoOrdemProducao.findMany({ where: { ordemProducaoId: opId } })
  const planoPorSeq = new Map(planosReais.map((p) => [p.sequencia, p]))
  const dadosPlano = (p: GeradoPlano) => ({
    nome: p.nome, tipo: p.tipo, formato: p.formato, cores: p.cores, tiragem: p.tiragem, montagem: p.montagem,
    matriz: p.matriz, material: p.material, gramatura: p.gramatura, pesoKg: p.pesoKg, aproveitamento: p.aproveitamento,
  })
  for (const x of diff.planos.alterados) {
    const real = planoPorSeq.get(x.depois.sequencia)
    if (real) await tx.planoOrdemProducao.update({ where: { id: real.id }, data: dadosPlano(x.depois) })
  }
  for (const x of diff.planos.adicionados) {
    if (planoPorSeq.has(x.depois.sequencia)) continue
    const criado = await tx.planoOrdemProducao.create({ data: { ordemProducaoId: opId, empresaId, sequencia: x.depois.sequencia, ...dadosPlano(x.depois) } })
    planoPorSeq.set(criado.sequencia, criado)
  }

  // Etapas (por descrição).
  const etapasReais = await tx.etapaOrdemProducao.findMany({
    where: { ordemProducaoId: opId },
    orderBy: { sequencia: 'asc' },
    select: {
      id: true, sequencia: true, descricao: true, centroProducaoId: true, status: true, quantidadePrevista: true,
      _count: { select: { apontamentosEtapa: true } },
    },
  })
  const indiceReal = indexarPorChave(etapasReais, (e) => e.descricao)
  const trava = (e: (typeof etapasReais)[number]) =>
    travaDaEtapa({ status: e.status, temApontamento: e._count.apontamentosEtapa > 0, desmembrada: Number(e.quantidadePrevista) > 0 })

  for (const x of diff.etapas.removidos) {
    const real = indiceReal.get(x.chave)
    if (!real) continue
    if (trava(real) === 'LIVRE') await tx.etapaOrdemProducao.delete({ where: { id: real.id } })
    else avisos.push(`Etapa "${real.descricao}" não foi removida: já foi iniciada, desmembrada ou concluída.`)
  }
  for (const x of diff.etapas.alterados) {
    const real = indiceReal.get(x.chave)
    if (!real) continue
    const t = trava(real)
    if (t === 'TRAVADA') {
      avisos.push(`Etapa "${real.descricao}" já foi concluída: nada foi alterado nela.`)
      continue
    }
    const data: Record<string, unknown> = {}
    if (!valoresIguais(x.antes.tempoSetupMinutos, x.depois.tempoSetupMinutos)) data.tempoSetupMinutos = x.depois.tempoSetupMinutos
    if (!valoresIguais(x.antes.tempoOperacaoCalculado, x.depois.tempoOperacaoCalculado)) data.tempoOperacaoCalculado = x.depois.tempoOperacaoCalculado
    if (x.antes.centroProducaoId !== x.depois.centroProducaoId && x.depois.centroProducaoId) {
      if (t === 'LIVRE') {
        data.centroProducaoId = x.depois.centroProducaoId
        data.posicaoFila = await proximaPosicaoFila(tx, empresaId, x.depois.centroProducaoId)
        data.ordemManual = false
      } else {
        avisos.push(`Etapa "${real.descricao}" já está em andamento: o tempo foi ajustado, mas a máquina não mudou.`)
      }
    }
    if (Object.keys(data).length) await tx.etapaOrdemProducao.update({ where: { id: real.id }, data: data as never })
  }
  const maxSeq = etapasReais.reduce((m, e) => Math.max(m, e.sequencia), 0)
  let seq = maxSeq
  for (const x of diff.etapas.adicionados) {
    if (!x.depois.centroProducaoId) continue
    seq += 1
    await tx.etapaOrdemProducao.create({
      data: {
        ordemProducaoId: opId,
        sequencia: seq,
        descricao: x.depois.descricao,
        centroProducaoId: x.depois.centroProducaoId,
        tempoSetupMinutos: x.depois.tempoSetupMinutos,
        tempoOperacaoCalculado: x.depois.tempoOperacaoCalculado,
        status: 'PENDENTE',
        planoId: x.depois.planoSeq != null ? planoPorSeq.get(x.depois.planoSeq)?.id ?? null : null,
        posicaoFila: await proximaPosicaoFila(tx, empresaId, x.depois.centroProducaoId),
        ...(x.depois.tipoColagem ? { tipoColagem: x.depois.tipoColagem } : {}),
      },
    })
  }

  // Planos removidos: só se não sobrou etapa vinculada.
  for (const x of diff.planos.removidos) {
    const real = planoPorSeq.get(x.antes.sequencia)
    if (!real) continue
    const vinculadas = await tx.etapaOrdemProducao.count({ where: { ordemProducaoId: opId, planoId: real.id } })
    if (vinculadas === 0) await tx.planoOrdemProducao.delete({ where: { id: real.id } })
    else avisos.push(`Plano "${real.nome}" foi mantido: ainda tem etapas já iniciadas.`)
  }

  // Materiais (tipo + descrição).
  const itensReais = await tx.itemOrdemProducao.findMany({ where: { ordemProducaoId: opId } })
  const indiceItens = indexarPorChave(itensReais, (m) => `${m.tipoMaterial ?? ''}|${m.descricaoProduto}`)
  const travaItem = (m: (typeof itensReais)[number]) => travaDoMaterial({ liberada: Number(m.quantidadeLiberada), consumida: Number(m.quantidadeConsumida) })
  for (const x of diff.materiais.removidos) {
    const real = indiceItens.get(x.chave)
    if (!real) continue
    if (travaItem(real) === 'LIVRE') await tx.itemOrdemProducao.delete({ where: { id: real.id } })
    else avisos.push(`Material "${real.descricaoProduto}" não foi removido: já foi liberado ou consumido. Devolva o material antes.`)
  }
  for (const x of diff.materiais.alterados) {
    const real = indiceItens.get(x.chave)
    if (!real) continue
    const t = travaItem(real)
    const nova = x.depois.quantidade
    if (t === 'TRAVADO' || (t === 'SO_AUMENTO' && nova < Number(real.quantidadeLiberada))) {
      avisos.push(`Material "${real.descricaoProduto}" não foi alterado: já tem ${Number(real.quantidadeLiberada)} liberado(s) ou consumo registrado.`)
      continue
    }
    await tx.itemOrdemProducao.update({ where: { id: real.id }, data: { quantidade: nova } })
  }
  for (const x of diff.materiais.adicionados) {
    await tx.itemOrdemProducao.create({
      data: {
        ordemProducaoId: opId,
        empresaId,
        descricaoProduto: x.depois.descricaoProduto,
        quantidade: x.depois.quantidade,
        unidadeMedida: x.depois.unidadeMedida,
        tipoMaterial: x.depois.tipoMaterial,
        status: 'PENDENTE',
      },
    })
  }
  if (diff.materiais.adicionados.length || diff.materiais.alterados.length || diff.materiais.removidos.length) {
    const reservas = await tx.reservaProducao.count({ where: { empresaId, ordemProducaoId: opId, status: 'ATIVA' } })
    if (reservas > 0) avisos.push('A OP tem reservas de material ativas. Revise as reservas na Análise de Produção.')
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Validação das alterações pedidas
// ─────────────────────────────────────────────────────────────────────────────

export interface EntradaAjuste {
  escopo: Escopo
  alvoId?: string
  campo: string
  valor?: unknown
}

async function validarReferencias(empresaId: string, campo: string, valor: unknown, orcado: unknown): Promise<void> {
  const r = resolverCampo(campo)
  if (!r || valor === null) return
  if (r.kind === 'fixo' && campo === 'suporteProducaoId') {
    const s = await prisma.suporteGrafico.findFirst({ where: { id: String(valor), empresaId }, select: { id: true } })
    if (!s) throw new AjusteInvalidoError('Suporte inválido.', 'REFERENCIA_INVALIDA')
  }
  if (r.kind === 'fixo' && campo === 'maquinaId') {
    const c = await prisma.centroProducao.findFirst({ where: { id: String(valor), empresaId }, select: { id: true } })
    if (!c) throw new AjusteInvalidoError('Máquina inválida.', 'REFERENCIA_INVALIDA')
  }
  if (r.kind === 'dinamico' && r.familia === 'acabamento' && orcado === null) {
    const c = await prisma.centroProducao.findFirst({ where: { empresaId, descricao: { equals: r.nome, mode: 'insensitive' } }, select: { id: true } })
    if (!c) throw new AjusteInvalidoError(`Não há centro de produção chamado "${r.nome}" para criar a etapa.`, 'REFERENCIA_INVALIDA')
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline comum: ajustar, reverter, simular
// ─────────────────────────────────────────────────────────────────────────────

interface LogDraft {
  acao: 'AJUSTAR' | 'REVERTER_CAMPO' | 'REVERTER_TUDO'
  ajusteId?: string | null
  escopo: string
  alvoId: string
  campo: string
  valorAntes: unknown
  valorDepois: unknown
  valorOrcado: unknown
}

export interface Autorizacao {
  email: string
  senha: string
}

export interface ResultadoAjuste {
  simulado: boolean
  diferenca: ResumoDiferenca
  avisos: string[]
  faltas: FaltaEstoque[]
  autorizadoPor: string | null
  ajustesAtivos: number
}

class SimulacaoConcluida extends Error {
  constructor(public resultado: ResultadoAjuste) {
    super('simulacao')
  }
}

const json = (v: unknown) => (v === undefined || v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue))

async function validarAutorizacao(ctx: Contexto, auth: Autorizacao): Promise<string> {
  const v = await validarCredenciaisSupervisor({ usuario: auth.email, senha: auth.senha, empresaId: ctx.empresaId })
  if (!v.valido || !v.supervisorId) throw new AjusteProducaoError(401, v.erro ?? 'Credenciais inválidas.', 'AUTORIZACAO_INVALIDA')
  const u = await prisma.usuario.findUnique({ where: { id: v.supervisorId }, select: { perfil: true } })
  if (!(await acaoDeAjusteLiberada(ctx.empresaId, v.supervisorId, u?.perfil, 'autorizar-falta-estoque'))) {
    throw new AjusteProducaoError(403, 'Este supervisor não tem permissão para autorizar produção com falta de material.', 'AUTORIZACAO_SEM_PERMISSAO')
  }
  return v.supervisorId
}

async function executar(params: {
  ctx: Contexto
  usuarioId: string
  depois: Map<string, AjusteDef>
  logs: LogDraft[]
  justificativa: string | null
  autorizacao?: Autorizacao
  simular: boolean
}): Promise<ResultadoAjuste> {
  const { ctx, usuarioId, depois, logs, justificativa, autorizacao, simular } = params
  const empresaId = ctx.empresaId
  if (ctx.op && !statusOpPermiteAjuste(ctx.op.status)) {
    throw new AjusteProducaoError(409, `A OP está ${ctx.op.status === 'CONCLUIDA' ? 'concluída' : 'cancelada'} e não pode mais ser ajustada.`, 'OP_ENCERRADA')
  }
  const dadosOp = await carregarDadosParaEmissao(empresaId, ctx.item.id)
  const avisos: string[] = []
  let autorizadoPor: string | null = null

  try {
    const resultado = await prisma.$transaction(
      async (tx) => {
        const antes = await gerarProducao(tx, ctx, paraAplicavel(ctx.ativos), dadosOp)
        const apos = await gerarProducao(tx, ctx, paraAplicavel(depois.values()), dadosOp)
        const diff = calcularDiferenca(antes, apos)
        const faltas = await conferirEstoque(ctx, diff, avisos)

        if (faltas.length && !simular) {
          if (!autorizacao) {
            throw new AjusteProducaoError(409, 'Há falta de material em estoque. Peça a autorização de um supervisor para seguir.', 'FALTA_ESTOQUE', { faltas })
          }
          autorizadoPor = await validarAutorizacao(ctx, autorizacao)
        }

        if (!simular) {
          if (ctx.op) await aplicarDiferencaNaOp(tx, ctx, diff, avisos)
          else avisos.push('A OP ainda não foi gerada: o ajuste será usado quando a OP for emitida.')
          await persistirAjustes(tx, ctx, usuarioId, depois, logs, justificativa, faltas, autorizadoPor)
        } else if (faltas.length) {
          avisos.push('Há falta de material: para aplicar, será exigida a autorização de um supervisor.')
        }

        const out: ResultadoAjuste = {
          simulado: simular,
          diferenca: resumir(diff),
          avisos,
          faltas,
          autorizadoPor,
          ajustesAtivos: depois.size,
        }
        if (simular) throw new SimulacaoConcluida(out)
        return out
      },
      { timeout: 60_000, maxWait: 15_000 },
    )
    return resultado
  } catch (err) {
    if (err instanceof SimulacaoConcluida) return err.resultado
    throw err
  }
}

async function persistirAjustes(
  tx: Tx,
  ctx: Contexto,
  usuarioId: string,
  depois: Map<string, AjusteDef>,
  logs: LogDraft[],
  justificativa: string | null,
  faltas: FaltaEstoque[],
  autorizadoPor: string | null,
): Promise<void> {
  const empresaId = ctx.empresaId
  const ativosPorChave = new Map(ctx.ativos.map((a) => [chaveAjuste(a.escopo, a.alvoId, a.campo), a]))
  const idPorChave = new Map<string, string>()

  for (const [chave, a] of ativosPorChave) {
    if (!depois.has(chave)) {
      await tx.ajusteProducaoOp.update({ where: { id: a.id }, data: { ativo: false, revertidoPorId: usuarioId, revertidoEm: new Date() } })
    } else {
      idPorChave.set(chave, a.id)
    }
  }
  for (const [chave, d] of depois) {
    const existente = ativosPorChave.get(chave)
    if (existente) {
      if (!valoresIguais(existente.valorProducao, d.valorProducao)) {
        await tx.ajusteProducaoOp.update({ where: { id: existente.id }, data: { valorProducao: json(d.valorProducao), justificativa: d.justificativa } })
      }
    } else {
      const criado = await tx.ajusteProducaoOp.create({
        data: {
          empresaId,
          pedidoPropostaId: ctx.pedido.id,
          ordemProducaoId: ctx.op?.id ?? null,
          itemOrcamentoId: ctx.item.id,
          escopo: d.escopo,
          alvoId: d.alvoId,
          campo: d.campo,
          valorOrcado: json(d.valorOrcado),
          valorProducao: json(d.valorProducao),
          justificativa: d.justificativa,
          criadoPorId: usuarioId,
        },
        select: { id: true },
      })
      idPorChave.set(chave, criado.id)
    }
  }
  for (const l of logs) {
    await tx.logAjusteProducaoOp.create({
      data: {
        empresaId,
        pedidoPropostaId: ctx.pedido.id,
        ordemProducaoId: ctx.op?.id ?? null,
        ajusteId: l.ajusteId ?? idPorChave.get(chaveAjuste(l.escopo, l.alvoId, l.campo)) ?? null,
        acao: l.acao,
        escopo: l.escopo,
        alvoId: l.alvoId,
        campo: l.campo,
        valorAntes: json(l.valorAntes),
        valorDepois: json(l.valorDepois),
        valorOrcado: json(l.valorOrcado),
        justificativa,
        usuarioId,
        autorizadoPorId: autorizadoPor,
      },
    })
  }
  if (faltas.length && autorizadoPor) {
    await tx.logAjusteProducaoOp.create({
      data: {
        empresaId,
        pedidoPropostaId: ctx.pedido.id,
        ordemProducaoId: ctx.op?.id ?? null,
        acao: 'AUTORIZAR_FALTA',
        justificativa,
        faltas: json(faltas),
        autorizadoPorId: autorizadoPor,
        usuarioId,
      },
    })
  }
}

function justificativaValida(texto: string | undefined | null, obrigatoria: boolean): string | null {
  const t = (texto ?? '').trim()
  if (obrigatoria && t.length < 5) {
    throw new AjusteProducaoError(400, 'Informe a justificativa do ajuste (mínimo 5 caracteres).', 'JUSTIFICATIVA_OBRIGATORIA')
  }
  return t.length ? t.slice(0, 1000) : null
}

async function garantirAtivo(empresaId: string): Promise<void> {
  if (!(await parametroBool(empresaId, 'pcp.ajusteProducaoAtivo', true))) {
    throw new AjusteProducaoError(403, 'O ajuste de produção está desativado para esta empresa.', 'AJUSTE_DESATIVADO')
  }
}

function alvoOriginal(ctx: Contexto, escopo: Escopo, alvoId: string) {
  if (escopo === 'ITEM') return { tipo: 'item' as const, alvo: ctx.item as never }
  const plano = ctx.item.planos.find((p) => p.id === alvoId)
  return plano ? { tipo: 'plano' as const, alvo: plano as never } : null
}

export async function ajustarProducao(params: {
  empresaId: string
  usuarioId: string
  pedidoId: string
  opId?: string
  itemId?: string
  alteracoes: EntradaAjuste[]
  justificativa?: string
  autorizacao?: Autorizacao
  simular?: boolean
}): Promise<ResultadoAjuste> {
  const { empresaId, usuarioId, pedidoId, opId, itemId, alteracoes } = params
  await garantirAtivo(empresaId)
  if (!alteracoes.length) throw new AjusteProducaoError(400, 'Nenhuma alteração informada.', 'SEM_ALTERACOES')
  const obrigatoria = await parametroBool(empresaId, 'pcp.ajusteProducaoJustificativa', true)
  const justificativa = justificativaValida(params.justificativa, obrigatoria && !params.simular)
  const ctx = await carregarContexto(empresaId, pedidoId, { opId, itemId })
  const temPlanos = ctx.item.planos.length > 0

  const depois = new Map<string, AjusteDef>()
  for (const a of ctx.ativos) {
    depois.set(chaveAjuste(a.escopo, a.alvoId, a.campo), {
      escopo: a.escopo as Escopo, alvoId: a.alvoId, campo: a.campo, valorOrcado: a.valorOrcado, valorProducao: a.valorProducao, justificativa: a.justificativa,
    })
  }
  const logs: LogDraft[] = []
  try {
    for (const alt of alteracoes) {
      const escopo = alt.escopo
      const alvoId = escopo === 'PLANO' ? alt.alvoId ?? '' : ''
      if (!campoPermitido(alt.campo, escopo, temPlanos)) {
        throw new AjusteInvalidoError(`O campo "${rotuloDoCampo(alt.campo)}" não pode ser ajustado neste alvo.`, 'CAMPO_INVALIDO')
      }
      const origem = alvoOriginal(ctx, escopo, alvoId)
      if (!origem) throw new AjusteInvalidoError('Plano não encontrado neste item.', 'ALVO_INVALIDO')
      const valor = normalizarValor(alt.campo, alt.valor)
      const orcado = lerValor(alt.campo, origem.tipo, origem.alvo)
      await validarReferencias(ctx.empresaId, alt.campo, valor, orcado)
      const chave = chaveAjuste(escopo, alvoId, alt.campo)
      const atual = depois.get(chave)
      const valorAntes = atual ? atual.valorProducao : orcado
      if (valoresIguais(valor, orcado)) {
        // Voltou ao orçado: remove o ajuste.
        if (atual) {
          depois.delete(chave)
          logs.push({ acao: 'REVERTER_CAMPO', escopo, alvoId, campo: alt.campo, valorAntes, valorDepois: orcado, valorOrcado: orcado })
        }
        continue
      }
      if (atual && valoresIguais(atual.valorProducao, valor)) continue
      depois.set(chave, { escopo, alvoId, campo: alt.campo, valorOrcado: orcado, valorProducao: valor, justificativa })
      logs.push({ acao: 'AJUSTAR', escopo, alvoId, campo: alt.campo, valorAntes, valorDepois: valor, valorOrcado: orcado })
    }
  } catch (e) {
    if (e instanceof AjusteInvalidoError) throw new AjusteProducaoError(400, e.message, e.code)
    throw e
  }
  if (!logs.length) throw new AjusteProducaoError(400, 'As alterações não mudam nada em relação ao que já está em produção.', 'SEM_MUDANCA')
  return executar({ ctx, usuarioId, depois, logs, justificativa, autorizacao: params.autorizacao, simular: !!params.simular })
}

export async function reverterAjuste(params: {
  empresaId: string
  usuarioId: string
  pedidoId: string
  opId?: string
  itemId?: string
  ajusteId?: string
  tudo?: boolean
  justificativa?: string
  autorizacao?: Autorizacao
  simular?: boolean
}): Promise<ResultadoAjuste> {
  const { empresaId, usuarioId, pedidoId, opId, itemId } = params
  await garantirAtivo(empresaId)
  const obrigatoria = await parametroBool(empresaId, 'pcp.ajusteProducaoJustificativa', true)
  const justificativa = justificativaValida(params.justificativa, obrigatoria && !params.simular)
  const ctx = await carregarContexto(empresaId, pedidoId, { opId, itemId })
  if (!ctx.ativos.length) throw new AjusteProducaoError(409, 'Esta OP não tem ajustes ativos.', 'SEM_AJUSTES')

  const depois = new Map<string, AjusteDef>()
  for (const a of ctx.ativos) {
    depois.set(chaveAjuste(a.escopo, a.alvoId, a.campo), {
      escopo: a.escopo as Escopo, alvoId: a.alvoId, campo: a.campo, valorOrcado: a.valorOrcado, valorProducao: a.valorProducao, justificativa: a.justificativa,
    })
  }
  const logs: LogDraft[] = []
  const alvos = params.tudo ? ctx.ativos : ctx.ativos.filter((a) => a.id === params.ajusteId)
  if (!alvos.length) throw new AjusteProducaoError(404, 'Ajuste não encontrado nesta OP.', 'AJUSTE_NAO_ENCONTRADO')
  for (const a of alvos) {
    depois.delete(chaveAjuste(a.escopo, a.alvoId, a.campo))
    logs.push({
      acao: params.tudo ? 'REVERTER_TUDO' : 'REVERTER_CAMPO',
      ajusteId: a.id, escopo: a.escopo, alvoId: a.alvoId, campo: a.campo,
      valorAntes: a.valorProducao, valorDepois: a.valorOrcado, valorOrcado: a.valorOrcado,
    })
  }
  return executar({ ctx, usuarioId, depois, logs, justificativa, autorizacao: params.autorizacao, simular: !!params.simular })
}

// ─────────────────────────────────────────────────────────────────────────────
// Consultas: visão (orçado × produção), histórico, catálogo
// ─────────────────────────────────────────────────────────────────────────────

export async function obterVisaoProducao(empresaId: string, pedidoId: string, sel: Selecao = {}) {
  const ctx = await carregarContexto(empresaId, pedidoId, sel)
  const temPlanos = ctx.item.planos.length > 0
  const visao = aplicarAjustes(ctx.item as never, ctx.item.planos as never, paraAplicavel(ctx.ativos)) as unknown as {
    item: typeof ctx.item
    planos: typeof ctx.item.planos
  }
  const ajustado = new Set(ctx.ativos.map((a) => chaveAjuste(a.escopo, a.alvoId, a.campo)))
  const idDoAjuste = new Map(ctx.ativos.map((a) => [chaveAjuste(a.escopo, a.alvoId, a.campo), a.id]))

  const montarAlvo = (escopo: Escopo, alvoId: string, tipo: 'item' | 'plano', orcadoAlvo: unknown, producaoAlvo: unknown) => {
    const fixos = camposFixosDoAlvo(escopo, temPlanos).map((c) => {
      const k = chaveAjuste(escopo, alvoId, c.chave)
      return {
        campo: c.chave, rotulo: c.rotulo, tipo: c.tipo,
        orcado: lerValor(c.chave, tipo, orcadoAlvo as never),
        producao: lerValor(c.chave, tipo, producaoAlvo as never),
        ajustado: ajustado.has(k), ajusteId: idDoAjuste.get(k) ?? null,
      }
    })
    const nomes = new Map<string, string>()
    for (const l of [...listarLinhasDinamicas(orcadoAlvo as never), ...listarLinhasDinamicas(producaoAlvo as never)]) nomes.set(l.campo.toLowerCase(), l.campo)
    const dinamicos = [...nomes.values()].map((campo) => {
      const k = chaveAjuste(escopo, alvoId, campo)
      return {
        campo, rotulo: rotuloDoCampo(campo),
        orcado: lerValor(campo, tipo, orcadoAlvo as never),
        producao: lerValor(campo, tipo, producaoAlvo as never),
        ajustado: ajustado.has(k) || [...ajustado].some((x) => x.toLowerCase() === k.toLowerCase()),
        ajusteId: idDoAjuste.get(k) ?? null,
      }
    })
    return { fixos, dinamicos }
  }

  const alvos: Array<{ escopo: Escopo; alvoId: string; nome: string } & ReturnType<typeof montarAlvo>> = []
  alvos.push({ escopo: 'ITEM', alvoId: '', nome: ctx.item.descricao ?? `Item ${ctx.item.sequencia}`, ...montarAlvo('ITEM', '', 'item', ctx.item, visao.item) })
  ctx.item.planos.forEach((p, i) => {
    alvos.push({ escopo: 'PLANO', alvoId: p.id, nome: p.nome, ...montarAlvo('PLANO', p.id, 'plano', p, visao.planos[i]) })
  })

  return {
    itemId: ctx.item.id,
    itens: ctx.itens,
    op: ctx.op ? { id: ctx.op.id, numero: ctx.op.numero, status: ctx.op.status } : null,
    podeAjustar: ctx.op ? statusOpPermiteAjuste(ctx.op.status) : true,
    alvos,
    ajustesAtivos: ctx.ativos.map((a) => ({
      id: a.id, escopo: a.escopo, alvoId: a.alvoId, campo: a.campo, rotulo: rotuloDoCampo(a.campo),
      valorOrcado: a.valorOrcado, valorProducao: a.valorProducao, justificativa: a.justificativa, criadoEm: a.criadoEm, criadoPorId: a.criadoPorId,
    })),
    catalogo: catalogoDeCampos(),
  }
}

export async function listarHistoricoAjustes(empresaId: string, pedidoId: string, limite = 200) {
  const pedido = await prisma.pedidoProposta.findFirst({ where: { id: pedidoId, empresaId }, select: { id: true } })
  if (!pedido) throw new AjusteProducaoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  const logs = await prisma.logAjusteProducaoOp.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId },
    orderBy: { criadoEm: 'desc' },
    take: Math.min(Math.max(limite, 1), 500),
  })
  const ids = [...new Set(logs.flatMap((l) => [l.usuarioId, l.autorizadoPorId]).filter((x): x is string => !!x))]
  const usuarios = ids.length ? await prisma.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true } }) : []
  const nomes = new Map(usuarios.map((u) => [u.id, u.nome]))
  return logs.map((l) => ({
    id: l.id,
    acao: l.acao,
    ordemProducaoId: l.ordemProducaoId,
    escopo: l.escopo,
    campo: l.campo,
    rotulo: l.campo ? rotuloDoCampo(l.campo) : null,
    valorOrcado: l.valorOrcado,
    valorAntes: l.valorAntes,
    valorDepois: l.valorDepois,
    justificativa: l.justificativa,
    faltas: l.faltas,
    usuario: nomes.get(l.usuarioId) ?? null,
    autorizadoPor: l.autorizadoPorId ? nomes.get(l.autorizadoPorId) ?? null : null,
    criadoEm: l.criadoEm,
  }))
}

/** Registro do antes/depois da Ficha Master (orçado = o que havia antes da primeira alteração). */
export async function registrarLogFicha(params: {
  empresaId: string
  pedidoId: string
  usuarioId: string
  antes: unknown
  depois: unknown
  justificativa?: string | null
}): Promise<void> {
  const primeiro = await prisma.logAjusteProducaoOp.findFirst({
    where: { empresaId: params.empresaId, pedidoPropostaId: params.pedidoId, acao: 'FICHA' },
    orderBy: { criadoEm: 'asc' },
    select: { valorAntes: true },
  })
  await prisma.logAjusteProducaoOp.create({
    data: {
      empresaId: params.empresaId,
      pedidoPropostaId: params.pedidoId,
      acao: 'FICHA',
      campo: 'fichaMaster',
      valorAntes: json(params.antes),
      valorDepois: json(params.depois),
      valorOrcado: json(primeiro ? primeiro.valorAntes : params.antes),
      justificativa: params.justificativa ?? null,
      usuarioId: params.usuarioId,
    },
  })
}
