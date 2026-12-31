/**
 * Variações de produção (PCP > Pedidos em Andamento).
 *
 * O operador cria novos "cálculos" derivados do item aprovado (outra quantidade, outro código de acabado, outro plano),
 * cada um com a sua OP, SEM tocar no orçamento aprovado, no preço nem no pedido. É o equivalente a copiar um cálculo
 * no Calcgraf (o campo "Gerado a partir do cálculo").
 *
 * Como funciona:
 *  - A variação é um ItemOrcamentoGrafico COMPLETO (planos, folhas, atividades, seleções de material), copiado para um
 *    orçamento de PRODUÇÃO escondido do Comercial (`tipo = 'PRODUCAO'`, `status = 'PRODUCAO'`, sem pedido/proposta).
 *    Assim o editor do orçamento serve sem alteração e o fechamento do orçamento original nunca muda.
 *  - `item_variacao_producao` amarra a variação ao pedido de origem (e ao item de que foi copiada), inclusive depois que
 *    a OP é gerada.
 *  - O custo da variação é visível ao PCP/Gerencial; o Comercial não a enxerga (as listagens comerciais ignoram `PRODUCAO`).
 *
 * Isolamento por empresaId explícito em toda consulta.
 * Spec: .kiro/specs/pcp-variacao-producao/
 */
import { Prisma } from '@prisma/client'
import { prisma } from '../../../lib/prisma'
import { copiarItemEntreOrcamentos } from '../../orcamento-grafico/hierarquia/item-copia.service'

export class VariacaoProducaoError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'VariacaoProducaoError'
  }
}

export const TIPO_ORCAMENTO_PRODUCAO = 'PRODUCAO'

const JSON_FOLHA = ['suporteNc', 'impressao', 'opcoes', 'camposManuais', 'resultadoCalculo'] as const
const JSON_ATIVIDADE = ['detalhes', 'camposManuais', 'materiais'] as const

/** Linha lida do banco → dados de criação (JSON nulo vira DbNull; ids e datas saem). */
function paraCriacao<T extends Record<string, unknown>>(linha: T, jsons: readonly string[], fora: readonly string[]) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(linha)) {
    if (fora.includes(k)) continue
    out[k] = jsons.includes(k) && v === null ? Prisma.DbNull : v
  }
  return out
}

/**
 * A variação com quantidade diferente da origem precisa ser recalculada no editor antes de gerar a OP (os materiais da OP
 * vêm do cálculo). Sinal: o item só foi tocado na criação (atualizadoEm não passou do criadoEm da variação).
 */
export function variacaoPrecisaCalcular(v: { quantidadeOrigem: number; criadoEm: Date }, item: { quantidade: number; atualizadoEm: Date }): boolean {
  if (item.quantidade === v.quantidadeOrigem) return false
  return item.atualizadoEm.getTime() <= v.criadoEm.getTime() + 500
}

/** Número do orçamento de produção: negativo e sequencial por empresa (-1, -2...). Fica fora da série comercial. */
async function proximoNumeroProducao(tx: Prisma.TransactionClient, empresaId: string): Promise<number> {
  const menor = await tx.orcamentoGrafico.findFirst({
    where: { empresaId, tipo: TIPO_ORCAMENTO_PRODUCAO },
    orderBy: { numero: 'asc' },
    select: { numero: true },
  })
  return Math.min(menor?.numero ?? 0, 0) - 1
}

async function carregarPedido(empresaId: string, pedidoId: string) {
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId, orcamentoConcluidoEm: { not: null } },
    select: { id: true, orcamentoGraficoId: true },
  })
  if (!pedido) throw new VariacaoProducaoError(404, 'Pedido não encontrado entre os pedidos em andamento.', 'NAO_ENCONTRADO')
  if (!pedido.orcamentoGraficoId) throw new VariacaoProducaoError(409, 'Pedido sem orçamento vinculado.', 'SEM_ORCAMENTO')
  return { id: pedido.id, orcamentoGraficoId: pedido.orcamentoGraficoId }
}

// ─────────────────────────────────────────────────────────────────────────────
// Listagem
// ─────────────────────────────────────────────────────────────────────────────

export async function listarVariacoes(empresaId: string, pedidoId: string) {
  const pedido = await carregarPedido(empresaId, pedidoId)
  const rows = await prisma.itemVariacaoProducao.findMany({
    where: { empresaId, pedidoPropostaId: pedido.id, versaoProducao: false },
    orderBy: { criadoEm: 'asc' },
  })
  const idsVar = rows.map((r) => r.itemId)
  const [itensOrc, itensVar] = await Promise.all([
    prisma.itemOrcamentoGrafico.findMany({
      where: { empresaId, orcamentoId: pedido.orcamentoGraficoId },
      orderBy: { sequencia: 'asc' },
      select: { id: true, sequencia: true, descricao: true, quantidade: true, siglaAcabado: true },
    }),
    idsVar.length
      ? prisma.itemOrcamentoGrafico.findMany({
          where: { empresaId, id: { in: idsVar } },
          select: { id: true, orcamentoId: true, sequencia: true, descricao: true, quantidade: true, siglaAcabado: true, custoProducao: true, atualizadoEm: true },
        })
      : [],
  ])
  const ops = idsVar.length
    ? await prisma.ordemProducao.findMany({
        where: { empresaId, orcamentoItemId: { in: idsVar }, status: { not: 'CANCELADA' } },
        select: { id: true, numero: true, status: true, orcamentoItemId: true },
      })
    : []
  const porId = new Map(itensVar.map((i) => [i.id, i]))
  const rotuloItem = new Map<string, string>()
  for (const i of itensOrc) rotuloItem.set(i.id, `Item ${i.sequencia}`)
  for (const i of itensVar) rotuloItem.set(i.id, `Variação ${i.sequencia}`)

  return {
    origens: [
      ...itensOrc.map((i) => ({ id: i.id, rotulo: `Item ${i.sequencia}`, descricao: i.descricao, quantidade: i.quantidade, siglaAcabado: i.siglaAcabado, variacao: false })),
      ...itensVar.map((i) => ({ id: i.id, rotulo: `Variação ${i.sequencia}`, descricao: i.descricao, quantidade: i.quantidade, siglaAcabado: i.siglaAcabado, variacao: true })),
    ],
    variacoes: rows.flatMap((r) => {
      const it = porId.get(r.itemId)
      if (!it) return []
      const op = ops.find((o) => o.orcamentoItemId === r.itemId) ?? null
      return [{
        id: r.id,
        itemId: r.itemId,
        orcamentoProducaoId: r.orcamentoProducaoId,
        rotulo: `Variação ${it.sequencia}`,
        descricao: it.descricao,
        quantidade: it.quantidade,
        siglaAcabado: it.siglaAcabado,
        custoProducao: it.custoProducao == null ? null : Number(it.custoProducao),
        origemId: r.itemOrigemId,
        origemRotulo: rotuloItem.get(r.itemOrigemId) ?? 'Item',
        observacao: r.observacao,
        precisaCalcular: !op && variacaoPrecisaCalcular(r, { quantidade: it.quantidade, atualizadoEm: it.atualizadoEm }),
        op: op ? { id: op.id, numero: op.numero, status: op.status } : null,
        criadoEm: r.criadoEm,
      }]
    }),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Criação
// ─────────────────────────────────────────────────────────────────────────────

export interface CriarVariacaoParams {
  empresaId: string
  usuarioId: string
  pedidoId: string
  itemOrigemId: string
  quantidade: number
  siglaAcabado?: string | null
  descricao?: string | null
  observacao?: string | null
}

export async function criarVariacao(p: CriarVariacaoParams) {
  const { empresaId, usuarioId } = p
  if (!Number.isInteger(p.quantidade) || p.quantidade <= 0) {
    throw new VariacaoProducaoError(400, 'Informe a quantidade da variação (número inteiro maior que zero).', 'QUANTIDADE_INVALIDA')
  }
  const pedido = await carregarPedido(empresaId, p.pedidoId)

  const origem = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: p.itemOrigemId, empresaId },
    select: { id: true, orcamentoId: true, quantidade: true, resultadoCalculo: true, planos: { select: { id: true } } },
  })
  if (!origem) throw new VariacaoProducaoError(404, 'Item de origem não encontrado.', 'ORIGEM_NAO_ENCONTRADA')
  const ehItemDoPedido = origem.orcamentoId === pedido.orcamentoGraficoId
  const ehVariacaoDoPedido = !ehItemDoPedido
    ? !!(await prisma.itemVariacaoProducao.findFirst({ where: { empresaId, pedidoPropostaId: pedido.id, itemId: origem.id }, select: { id: true } }))
    : false
  if (!ehItemDoPedido && !ehVariacaoDoPedido) {
    throw new VariacaoProducaoError(409, 'O item de origem não pertence a este pedido.', 'ORIGEM_INVALIDA')
  }
  if (origem.resultadoCalculo == null && origem.planos.length === 0) {
    throw new VariacaoProducaoError(409, 'O item de origem ainda não foi calculado.', 'ORIGEM_NAO_CALCULADA')
  }

  const orcOrigem = await prisma.orcamentoGrafico.findFirst({
    where: { id: pedido.orcamentoGraficoId, empresaId },
    select: {
      id: true, numero: true, tipoEmbalagemId: true, medidas: true, quantidade: true, clienteId: true, clienteNome: true,
      vendedorId: true, linhaProdutoId: true,
    },
  })
  if (!orcOrigem) throw new VariacaoProducaoError(404, 'Orçamento do pedido não encontrado.', 'SEM_ORCAMENTO')

  const sigla = p.siglaAcabado?.trim() ? p.siglaAcabado.trim().slice(0, 60) : null
  const descricao = p.descricao?.trim() ? p.descricao.trim().slice(0, 200) : null

  return prisma.$transaction(
    async (tx) => {
      // Orçamento de produção do pedido (um só; reaproveitado nas próximas variações).
      const existente = await tx.itemVariacaoProducao.findFirst({
        where: { empresaId, pedidoPropostaId: pedido.id },
        select: { orcamentoProducaoId: true },
      })
      let orcProducaoId = existente?.orcamentoProducaoId
      if (!orcProducaoId) {
        const criado = await tx.orcamentoGrafico.create({
          data: {
            empresaId,
            numero: await proximoNumeroProducao(tx, empresaId), // negativo e próprio: nunca colide com os orçamentos comerciais
            tipo: TIPO_ORCAMENTO_PRODUCAO,
            status: 'PRODUCAO',
            tipoEmbalagemId: orcOrigem.tipoEmbalagemId,
            medidas: (orcOrigem.medidas ?? {}) as Prisma.InputJsonValue,
            quantidade: orcOrigem.quantidade,
            clienteId: orcOrigem.clienteId,
            clienteNome: orcOrigem.clienteNome,
            vendedorId: orcOrigem.vendedorId,
            linhaProdutoId: orcOrigem.linhaProdutoId,
            criadoPorId: usuarioId,
          },
          select: { id: true },
        })
        orcProducaoId = criado.id
      }

      // Cópia completa do item (planos, seleções de material, cálculo próprio).
      const copia = await copiarItemEntreOrcamentos(tx, orcProducaoId, origem.orcamentoId, origem.id, empresaId, usuarioId)
      const novoItemId = copia.itemId

      // Folhas e atividades do Editor de Cálculo (a cópia padrão não leva).
      const [planosOrigem, planosNovos] = await Promise.all([
        tx.planoCalculoGrafico.findMany({ where: { itemId: origem.id, empresaId }, select: { id: true, sequencia: true } }),
        tx.planoCalculoGrafico.findMany({ where: { itemId: novoItemId, empresaId }, select: { id: true, sequencia: true } }),
      ])
      const novoPlanoPorSeq = new Map(planosNovos.map((x) => [x.sequencia, x.id]))
      const mapaPlano = new Map(planosOrigem.map((x) => [x.id, novoPlanoPorSeq.get(x.sequencia) ?? null]))
      const folhas = await tx.folhaCalculoGrafico.findMany({ where: { itemId: origem.id, empresaId }, orderBy: { sequencia: 'asc' } })
      const mapaFolha = new Map<string, string>()
      for (const f of folhas) {
        const dados = paraCriacao(f as unknown as Record<string, unknown>, JSON_FOLHA, ['id', 'itemId', 'planoId', 'criadoEm', 'atualizadoEm'])
        const nova = await tx.folhaCalculoGrafico.create({
          data: { ...(dados as object), itemId: novoItemId, planoId: f.planoId ? mapaPlano.get(f.planoId) ?? null : null } as never,
          select: { id: true },
        })
        mapaFolha.set(f.id, nova.id)
      }
      const atividades = await tx.atividadeFolhaGrafico.findMany({ where: { itemId: origem.id, empresaId }, orderBy: { sequencia: 'asc' } })
      for (const a of atividades) {
        const dados = paraCriacao(a as unknown as Record<string, unknown>, JSON_ATIVIDADE, ['id', 'itemId', 'folhaId', 'criadoEm', 'atualizadoEm'])
        await tx.atividadeFolhaGrafico.create({
          data: { ...(dados as object), itemId: novoItemId, folhaId: a.folhaId ? mapaFolha.get(a.folhaId) ?? null : null } as never,
        })
      }

      // Quantidade, código de acabado e descrição próprios da variação.
      await tx.itemOrcamentoGrafico.update({
        where: { id: novoItemId, empresaId },
        data: {
          quantidade: p.quantidade,
          ...(sigla !== null ? { siglaAcabado: sigla } : {}),
          ...(descricao !== null ? { descricao } : {}),
        },
      })

      const variacao = await tx.itemVariacaoProducao.create({
        data: {
          empresaId,
          pedidoPropostaId: pedido.id,
          orcamentoProducaoId: orcProducaoId,
          itemId: novoItemId,
          itemOrigemId: origem.id,
          quantidadeOrigem: origem.quantidade,
          observacao: p.observacao?.trim() ? p.observacao.trim().slice(0, 1000) : null,
          criadoPorId: usuarioId,
          criadoEm: new Date(), // depois das escritas acima: serve de referência para "precisa recalcular"
        },
        select: { id: true },
      })
      return {
        id: variacao.id,
        itemId: novoItemId,
        orcamentoProducaoId: orcProducaoId,
        precisaCalcular: p.quantidade !== origem.quantidade,
      }
    },
    { timeout: 120_000, maxWait: 15_000 },
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Exclusão (só sem OP)
// ─────────────────────────────────────────────────────────────────────────────

export async function excluirVariacao(empresaId: string, pedidoId: string, itemId: string): Promise<void> {
  const pedido = await carregarPedido(empresaId, pedidoId)
  const v = await prisma.itemVariacaoProducao.findFirst({ where: { empresaId, pedidoPropostaId: pedido.id, itemId } })
  if (!v) throw new VariacaoProducaoError(404, 'Variação não encontrada.', 'NAO_ENCONTRADA')
  const op = await prisma.ordemProducao.findFirst({ where: { empresaId, orcamentoItemId: itemId, status: { not: 'CANCELADA' } }, select: { numero: true } })
  if (op) throw new VariacaoProducaoError(409, `A variação já tem a OP ${op.numero}. Cancele a OP antes de excluir.`, 'VARIACAO_COM_OP')
  const filha = await prisma.itemVariacaoProducao.findFirst({ where: { empresaId, itemOrigemId: itemId }, select: { id: true } })
  if (filha) throw new VariacaoProducaoError(409, 'Há outra variação criada a partir desta. Exclua-a primeiro.', 'VARIACAO_TEM_FILHAS')
  await prisma.$transaction(async (tx) => {
    await tx.ajusteProducaoOp.deleteMany({ where: { empresaId, itemOrcamentoId: itemId } })
    await tx.itemVariacaoProducao.delete({ where: { id: v.id } })
    await tx.itemOrcamentoGrafico.delete({ where: { id: itemId, empresaId } })
    const restantes = await tx.itemVariacaoProducao.count({ where: { empresaId, orcamentoProducaoId: v.orcamentoProducaoId } })
    if (restantes === 0) await tx.orcamentoGrafico.delete({ where: { id: v.orcamentoProducaoId, empresaId } })
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// Comparação com a origem
// ─────────────────────────────────────────────────────────────────────────────

function fmtNum(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n.toLocaleString('pt-BR', { maximumFractionDigits: 4 }) : String(v)
}

export async function compararVariacao(empresaId: string, pedidoId: string, itemId: string) {
  const pedido = await carregarPedido(empresaId, pedidoId)
  const v = await prisma.itemVariacaoProducao.findFirst({ where: { empresaId, pedidoPropostaId: pedido.id, itemId } })
  if (!v) throw new VariacaoProducaoError(404, 'Variação não encontrada.', 'NAO_ENCONTRADA')
  const SEL = {
    descricao: true, quantidade: true, siglaAcabado: true, gramatura: true, numCores: true, formatoCorteLarguraMm: true,
    formatoCorteAlturaMm: true, custoProducao: true, papelDescricao: true,
    planos: { select: { nome: true, formatoLarguraMm: true, formatoAlturaMm: true, gramatura: true, numCores: true }, orderBy: { sequencia: 'asc' as const } },
  } as const
  const [orig, varia] = await Promise.all([
    prisma.itemOrcamentoGrafico.findFirst({ where: { id: v.itemOrigemId, empresaId }, select: SEL }),
    prisma.itemOrcamentoGrafico.findFirst({ where: { id: itemId, empresaId }, select: SEL }),
  ])
  if (!orig || !varia) throw new VariacaoProducaoError(404, 'Item não encontrado.', 'NAO_ENCONTRADA')
  const formato = (i: typeof orig) =>
    i.formatoCorteLarguraMm != null && i.formatoCorteAlturaMm != null ? `${fmtNum(i.formatoCorteLarguraMm)} x ${fmtNum(i.formatoCorteAlturaMm)}` : null
  const planos = (i: typeof orig) =>
    i.planos.length ? i.planos.map((p) => `${p.nome} (${fmtNum(p.formatoLarguraMm)} x ${fmtNum(p.formatoAlturaMm)}, ${p.numCores} cor(es))`).join('; ') : null
  const linhas: Array<[string, string, string | null, string | null]> = [
    ['quantidade', 'Quantidade', fmtNum(orig.quantidade), fmtNum(varia.quantidade)],
    ['siglaAcabado', 'Código de acabado', orig.siglaAcabado, varia.siglaAcabado],
    ['descricao', 'Descrição', orig.descricao, varia.descricao],
    ['papel', 'Papel / suporte', orig.papelDescricao, varia.papelDescricao],
    ['gramatura', 'Gramatura', fmtNum(orig.gramatura), fmtNum(varia.gramatura)],
    ['numCores', 'Cores', fmtNum(orig.numCores), fmtNum(varia.numCores)],
    ['formato', 'Formato de corte', formato(orig), formato(varia)],
    ['planos', 'Planos', planos(orig), planos(varia)],
    ['custoProducao', 'Custo de produção', fmtNum(orig.custoProducao), fmtNum(varia.custoProducao)],
  ]
  return linhas.map(([campo, rotulo, origem, variacao]) => ({ campo, rotulo, origem, variacao, diferente: (origem ?? '') !== (variacao ?? '') }))
}

// ─────────────────────────────────────────────────────────────────────────────
// Emissão da OP da variação
// ─────────────────────────────────────────────────────────────────────────────

/** Bloqueia a OP de uma variação com quantidade diferente da origem que ainda não foi recalculada no editor. */
export async function exigirVariacaoCalculada(empresaId: string, itemId: string): Promise<void> {
  const v = await prisma.itemVariacaoProducao.findFirst({ where: { empresaId, itemId } })
  if (!v) return
  const item = await prisma.itemOrcamentoGrafico.findFirst({ where: { id: itemId, empresaId }, select: { quantidade: true, atualizadoEm: true } })
  if (!item) return
  if (variacaoPrecisaCalcular(v, item)) {
    throw new VariacaoProducaoError(
      409,
      'A quantidade desta variação é diferente da origem. Abra o editor, recalcule e salve antes de gerar a OP.',
      'VARIACAO_PRECISA_CALCULAR',
    )
  }
}

/** Itens de variação do pedido (para a listagem "Gerar OP" e o ajuste de produção). */
export async function itensDeVariacaoDoPedido(empresaId: string, pedidoId: string) {
  const rows = await prisma.itemVariacaoProducao.findMany({ where: { empresaId, pedidoPropostaId: pedidoId }, orderBy: { criadoEm: 'asc' } })
  if (!rows.length) return []
  const itens = await prisma.itemOrcamentoGrafico.findMany({
    where: { empresaId, id: { in: rows.map((r) => r.itemId) } },
    select: { id: true, sequencia: true, descricao: true, quantidade: true, atualizadoEm: true },
  })
  const porId = new Map(itens.map((i) => [i.id, i]))
  return rows.flatMap((r) => {
    const i = porId.get(r.itemId)
    return i ? [{ ...i, variacao: r, precisaCalcular: variacaoPrecisaCalcular(r, i) }] : []
  })
}
