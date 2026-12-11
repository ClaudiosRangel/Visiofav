/**
 * Comissões de agentes: regras de pagamento, agentes do cliente/orçamento, congelamento no pedido,
 * reconciliação do extrato (idempotente) e fechamento com conta a pagar.
 *
 * Multi-tenant: empresaId explícito em toda consulta (não depende de prismaScoped).
 */
import type { PrismaClient } from '@prisma/client'
import { prisma as prismaGlobal } from '../../lib/prisma'
import {
  REGRA_PADRAO,
  alvosComissao,
  deltasComissao,
  somaPercentuais,
  type EstadoVenda,
  type MomentoComissao,
  type RegraComissao,
  type TotaisVenda,
} from './comissao-calculo'

type Db = PrismaClient
const num = (v: unknown): number => (v == null ? 0 : Number(v))
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

export class ComissaoError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

const MOMENTOS: MomentoComissao[] = ['PEDIDO_APROVADO', 'FATURAMENTO', 'ENTREGA', 'LIQUIDACAO_PARCELA', 'LIQUIDACAO_TOTAL']

// ─── Regras de pagamento ─────────────────────────────────────────────────────────

function regraDoRegistro(r: any): RegraComissao {
  return {
    momento: (MOMENTOS.includes(r.momento) ? r.momento : REGRA_PADRAO.momento) as MomentoComissao,
    percentualAntecipado: num(r.percentualAntecipado),
    incluiIpi: !!r.incluiIpi,
    incluiIcmsSt: !!r.incluiIcmsSt,
    incluiFrete: !!r.incluiFrete,
    incluiSeguroOutras: !!r.incluiSeguroOutras,
    descontaDesconto: r.descontaDesconto !== false,
    incluiJurosRecebidos: !!r.incluiJurosRecebidos,
    estornaDevolucao: r.estornaDevolucao !== false,
    diasPagamento: Number(r.diasPagamento ?? REGRA_PADRAO.diasPagamento),
  }
}

/** Regra do agente → padrão da empresa → padrão do sistema (liquidação por parcela). */
export async function resolverRegra(db: Db, empresaId: string, vendedorId: string | null): Promise<RegraComissao> {
  const regras = await db.regraPagamentoComissao.findMany({
    where: { empresaId, ativo: true, OR: [{ vendedorId: null }, ...(vendedorId ? [{ vendedorId }] : [])] },
  })
  const doAgente = vendedorId ? regras.find((r) => r.vendedorId === vendedorId) : undefined
  const daEmpresa = regras.find((r) => r.vendedorId == null)
  const r = doAgente ?? daEmpresa
  return r ? regraDoRegistro(r) : { ...REGRA_PADRAO }
}

export async function listarRegras(db: Db, empresaId: string) {
  const regras = await db.regraPagamentoComissao.findMany({ where: { empresaId }, orderBy: { criadoEm: 'asc' } })
  const vendedores = await db.vendedor.findMany({
    where: { empresaId, id: { in: regras.map((r) => r.vendedorId).filter((x): x is string => !!x) } },
    select: { id: true, nome: true },
  })
  const nome = new Map(vendedores.map((v) => [v.id, v.nome]))
  const padrao = regras.find((r) => r.vendedorId == null)
  return {
    padrao: padrao ? { id: padrao.id, ...regraDoRegistro(padrao) } : { id: null, ...REGRA_PADRAO },
    excecoes: regras
      .filter((r) => r.vendedorId != null)
      .map((r) => ({ id: r.id, vendedorId: r.vendedorId, vendedorNome: nome.get(r.vendedorId!) ?? null, ativo: r.ativo, ...regraDoRegistro(r) })),
  }
}

export async function salvarRegra(db: Db, empresaId: string, vendedorId: string | null, dados: RegraComissao & { ativo?: boolean }) {
  if (!MOMENTOS.includes(dados.momento)) throw new ComissaoError(400, 'Momento de pagamento inválido')
  if (vendedorId) {
    const v = await db.vendedor.findFirst({ where: { id: vendedorId, empresaId }, select: { id: true } })
    if (!v) throw new ComissaoError(404, 'Agente não encontrado')
  }
  const campos = {
    momento: dados.momento,
    percentualAntecipado: Math.max(0, Math.min(100, dados.percentualAntecipado ?? 0)),
    incluiIpi: dados.incluiIpi,
    incluiIcmsSt: dados.incluiIcmsSt,
    incluiFrete: dados.incluiFrete,
    incluiSeguroOutras: dados.incluiSeguroOutras,
    descontaDesconto: dados.descontaDesconto,
    incluiJurosRecebidos: dados.incluiJurosRecebidos,
    estornaDevolucao: dados.estornaDevolucao,
    diasPagamento: Math.max(0, Math.round(dados.diasPagamento ?? 10)),
    ativo: dados.ativo ?? true,
  }
  const existente = await db.regraPagamentoComissao.findFirst({ where: { empresaId, vendedorId } })
  if (existente) return db.regraPagamentoComissao.update({ where: { id: existente.id }, data: campos })
  return db.regraPagamentoComissao.create({ data: { empresaId, vendedorId, ...campos } })
}

export async function excluirRegraDoAgente(db: Db, empresaId: string, id: string) {
  const r = await db.regraPagamentoComissao.findFirst({ where: { id, empresaId } })
  if (!r) throw new ComissaoError(404, 'Regra não encontrada')
  if (r.vendedorId == null) throw new ComissaoError(409, 'A regra padrão da empresa não pode ser excluída; altere-a')
  await db.regraPagamentoComissao.delete({ where: { id } })
  return { ok: true }
}

// ─── Agentes do cliente ──────────────────────────────────────────────────────────

export interface AgenteResolvido {
  vendedorId: string
  vendedorNome: string
  papel: string
  percentual: number
}

export async function listarAgentesDoCliente(db: Db, empresaId: string, clienteId: string) {
  const linhas = await db.clienteAgenteComissao.findMany({ where: { empresaId, clienteId }, orderBy: [{ papel: 'asc' }, { criadoEm: 'asc' }] })
  const ids = [...new Set(linhas.map((l) => l.vendedorId))]
  const lpIds = [...new Set(linhas.map((l) => l.linhaProdutoId).filter((x): x is string => !!x))]
  const [vendedores, linhasProduto] = await Promise.all([
    db.vendedor.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true, comissao: true } }),
    lpIds.length ? db.linhaProduto.findMany({ where: { empresaId, id: { in: lpIds } }, select: { id: true, nome: true } }) : Promise.resolve([]),
  ])
  const vend = new Map(vendedores.map((v) => [v.id, v]))
  const lp = new Map(linhasProduto.map((l) => [l.id, l.nome]))
  return linhas.map((l) => ({
    id: l.id,
    vendedorId: l.vendedorId,
    vendedorNome: vend.get(l.vendedorId)?.nome ?? '(agente removido)',
    papel: l.papel,
    linhaProdutoId: l.linhaProdutoId,
    linhaProdutoNome: l.linhaProdutoId ? lp.get(l.linhaProdutoId) ?? null : null,
    percentual: l.percentual == null ? null : num(l.percentual),
    percentualAgente: num(vend.get(l.vendedorId)?.comissao),
    ativo: l.ativo,
  }))
}

export async function salvarAgentesDoCliente(
  db: Db,
  empresaId: string,
  clienteId: string,
  agentes: Array<{ vendedorId: string; papel: string; linhaProdutoId?: string | null; percentual?: number | null; ativo?: boolean }>,
) {
  const cliente = await db.cliente.findFirst({ where: { id: clienteId, empresaId }, select: { id: true } })
  if (!cliente) throw new ComissaoError(404, 'Cliente não encontrado')
  const ids = [...new Set(agentes.map((a) => a.vendedorId))]
  const validos = await db.vendedor.count({ where: { empresaId, id: { in: ids } } })
  if (validos !== ids.length) throw new ComissaoError(400, 'Há agente que não pertence à empresa')
  await db.$transaction([
    db.clienteAgenteComissao.deleteMany({ where: { empresaId, clienteId } }),
    db.clienteAgenteComissao.createMany({
      data: agentes.map((a) => ({
        empresaId,
        clienteId,
        vendedorId: a.vendedorId,
        papel: (a.papel || 'V').toUpperCase().slice(0, 10),
        linhaProdutoId: a.linhaProdutoId || null,
        percentual: a.percentual == null ? null : a.percentual,
        ativo: a.ativo ?? true,
        origem: 'MANUAL',
      })),
    }),
  ])
  return listarAgentesDoCliente(db, empresaId, clienteId)
}

/**
 * Agentes do cliente para uma linha de produto: o vínculo da linha substitui o genérico do mesmo
 * agente/papel; vínculo de outra linha não vale. % vazio = % do cadastro do agente.
 */
export async function agentesResolvidosDoCliente(db: Db, empresaId: string, clienteId: string, linhaProdutoId: string | null): Promise<AgenteResolvido[]> {
  const lista = (await listarAgentesDoCliente(db, empresaId, clienteId)).filter((a) => a.ativo)
  const porChave = new Map<string, (typeof lista)[number]>()
  for (const a of lista) {
    if (a.linhaProdutoId && a.linhaProdutoId !== linhaProdutoId) continue
    const k = `${a.vendedorId}|${a.papel}`
    const atual = porChave.get(k)
    if (!atual || (a.linhaProdutoId && !atual.linhaProdutoId)) porChave.set(k, a)
  }
  return [...porChave.values()].map((a) => ({
    vendedorId: a.vendedorId,
    vendedorNome: a.vendedorNome,
    papel: a.papel,
    percentual: a.percentual ?? a.percentualAgente,
  }))
}

// ─── Agentes do orçamento ────────────────────────────────────────────────────────

async function orcamentoDaEmpresa(db: Db, empresaId: string, orcamentoId: string) {
  const orc = await db.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: { id: true, clienteId: true, vendedorId: true, linhaProdutoId: true, status: true },
  })
  if (!orc) throw new ComissaoError(404, 'Orçamento não encontrado')
  return orc
}

async function agentesCarregados(db: Db, orcamentoId: string): Promise<boolean> {
  const o = await db.orcamentoGrafico.findUnique({ where: { id: orcamentoId }, select: { comissaoAgentesCarregados: true } })
  return !!o?.comissaoAgentesCarregados
}

async function marcarCarregados(db: Db, orcamentoId: string) {
  await db.orcamentoGrafico.update({ where: { id: orcamentoId }, data: { comissaoAgentesCarregados: true } })
}

/** Sugestão de agentes: os do cliente; sem agentes no cliente, o vendedor do orçamento com o % dele. */
async function sugestaoDoOrcamento(db: Db, empresaId: string, orc: { clienteId: string | null; vendedorId: string | null; linhaProdutoId?: string | null }) {
  const doCliente = orc.clienteId ? await agentesResolvidosDoCliente(db, empresaId, orc.clienteId, orc.linhaProdutoId ?? null) : []
  if (doCliente.length) return doCliente
  if (!orc.vendedorId) return []
  const v = await db.vendedor.findFirst({ where: { id: orc.vendedorId, empresaId }, select: { id: true, nome: true, comissao: true } })
  return v && num(v.comissao) > 0 ? [{ vendedorId: v.id, vendedorNome: v.nome, papel: 'V', percentual: num(v.comissao) }] : []
}

export async function listarAgentesDoOrcamento(db: Db, empresaId: string, orcamentoId: string) {
  const orc = await orcamentoDaEmpresa(db, empresaId, orcamentoId)
  // Primeira abertura: carrega os agentes do cliente (como o sistema de referência).
  if (!(await agentesCarregados(db, orcamentoId))) {
    const sugestao = await sugestaoDoOrcamento(db, empresaId, orc)
    if (sugestao.length) {
      await db.orcamentoGraficoAgente.createMany({
        data: sugestao.map((a) => ({ empresaId, orcamentoGraficoId: orcamentoId, vendedorId: a.vendedorId, papel: a.papel, percentual: a.percentual })),
      })
      await marcarCarregados(db, orcamentoId)
    }
  }
  const rows = await db.orcamentoGraficoAgente.findMany({ where: { empresaId, orcamentoGraficoId: orcamentoId }, orderBy: { criadoEm: 'asc' } })
  const vend = new Map(
    (await db.vendedor.findMany({ where: { empresaId, id: { in: rows.map((r) => r.vendedorId) } }, select: { id: true, nome: true } })).map((v) => [v.id, v.nome]),
  )
  return rows.map((r) => ({ id: r.id, vendedorId: r.vendedorId, vendedorNome: vend.get(r.vendedorId) ?? '(agente removido)', papel: r.papel, percentual: num(r.percentual), manual: r.manual }))
}

export async function salvarAgentesDoOrcamento(
  db: Db,
  empresaId: string,
  orcamentoId: string,
  agentes: Array<{ vendedorId: string; papel: string; percentual: number }>,
) {
  await orcamentoDaEmpresa(db, empresaId, orcamentoId)
  const ids = [...new Set(agentes.map((a) => a.vendedorId))]
  const validos = await db.vendedor.count({ where: { empresaId, id: { in: ids } } })
  if (validos !== ids.length) throw new ComissaoError(400, 'Há agente que não pertence à empresa')
  await db.$transaction([
    db.orcamentoGraficoAgente.deleteMany({ where: { empresaId, orcamentoGraficoId: orcamentoId } }),
    db.orcamentoGraficoAgente.createMany({
      data: agentes.map((a) => ({
        empresaId,
        orcamentoGraficoId: orcamentoId,
        vendedorId: a.vendedorId,
        papel: (a.papel || 'V').toUpperCase().slice(0, 10),
        percentual: Math.max(0, Math.min(100, a.percentual)),
        manual: true,
      })),
    }),
  ])
  await marcarCarregados(db, orcamentoId)
  return listarAgentesDoOrcamento(db, empresaId, orcamentoId)
}

/** Recarrega os agentes a partir do cadastro do cliente (descarta os ajustes manuais). */
export async function recarregarAgentesDoCliente(db: Db, empresaId: string, orcamentoId: string) {
  const orc = await orcamentoDaEmpresa(db, empresaId, orcamentoId)
  const sugestao = await sugestaoDoOrcamento(db, empresaId, orc)
  await db.$transaction([
    db.orcamentoGraficoAgente.deleteMany({ where: { empresaId, orcamentoGraficoId: orcamentoId } }),
    db.orcamentoGraficoAgente.createMany({
      data: sugestao.map((a) => ({ empresaId, orcamentoGraficoId: orcamentoId, vendedorId: a.vendedorId, papel: a.papel, percentual: a.percentual })),
    }),
  ])
  await marcarCarregados(db, orcamentoId)
  return listarAgentesDoOrcamento(db, empresaId, orcamentoId)
}

/**
 * % de comissão que entra no preço (CEV) do orçamento: a soma dos agentes, quando os agentes já
 * foram carregados. Null = orçamento sem agentes definidos (usa o % da tabela de margem).
 */
export async function percentualComissaoDoOrcamento(empresaId: string, orcamentoId: string, db: Db = prismaGlobal): Promise<number | null> {
  try {
    // Agentes ainda não carregados (aba Comissões não aberta): carrega os do cliente agora, para o
    // cálculo usar a mesma comissão que a aba vai mostrar. Sem sugestão → usa a tabela de margem.
    if (!(await agentesCarregados(db, orcamentoId))) {
      const orc = await orcamentoDaEmpresa(db, empresaId, orcamentoId)
      const sugestao = await sugestaoDoOrcamento(db, empresaId, orc)
      if (!sugestao.length) return null
      await db.orcamentoGraficoAgente.createMany({
        data: sugestao.map((a) => ({ empresaId, orcamentoGraficoId: orcamentoId, vendedorId: a.vendedorId, papel: a.papel, percentual: a.percentual })),
      })
      await marcarCarregados(db, orcamentoId)
    }
    const rows = await db.orcamentoGraficoAgente.findMany({ where: { empresaId, orcamentoGraficoId: orcamentoId }, select: { percentual: true } })
    return somaPercentuais(rows.map((r) => ({ percentual: num(r.percentual) })))
  } catch {
    return null
  }
}

// ─── Congelamento no pedido ──────────────────────────────────────────────────────

/**
 * Grava no pedido os agentes, % e regra de pagamento vigentes (uma vez). Origem: agentes do
 * orçamento de origem → agentes do cliente → vendedor do pedido.
 */
export async function congelarComissoesDoPedido(db: Db, empresaId: string, pedidoVendaId: string, orcamentoGraficoId?: string | null) {
  const ja = await db.pedidoVendaComissao.count({ where: { empresaId, pedidoVendaId } })
  if (ja > 0) return
  const pedido = await db.pedidoVenda.findFirst({
    where: { id: pedidoVendaId, empresaId },
    select: { id: true, clienteId: true, vendedorId: true, orcamentoOrigemId: true },
  })
  if (!pedido) return

  let agentes: Array<{ vendedorId: string; papel: string; percentual: number }> = []
  const orcId = orcamentoGraficoId ?? (await orcamentoGraficoDoPedido(db, empresaId, pedido.id, pedido.orcamentoOrigemId))
  if (orcId && (await agentesCarregados(db, orcId))) {
    const rows = await db.orcamentoGraficoAgente.findMany({ where: { empresaId, orcamentoGraficoId: orcId } })
    agentes = rows.map((r) => ({ vendedorId: r.vendedorId, papel: r.papel, percentual: num(r.percentual) }))
  } else {
    const doCliente = await agentesResolvidosDoCliente(db, empresaId, pedido.clienteId, null)
    agentes = doCliente.length
      ? doCliente
      : pedido.vendedorId
        ? await db.vendedor
            .findFirst({ where: { id: pedido.vendedorId, empresaId }, select: { id: true, comissao: true } })
            .then((v) => (v && num(v.comissao) > 0 ? [{ vendedorId: v.id, papel: 'V', percentual: num(v.comissao) }] : []))
        : []
  }
  agentes = agentes.filter((a) => a.percentual > 0)
  if (!agentes.length) return
  for (const a of agentes) {
    const regra = await resolverRegra(db, empresaId, a.vendedorId)
    await db.pedidoVendaComissao.create({
      data: { empresaId, pedidoVendaId, vendedorId: a.vendedorId, papel: a.papel, percentual: a.percentual, regra: regra as never },
    })
  }
}

async function orcamentoGraficoDoPedido(db: Db, empresaId: string, pedidoVendaId: string, orcamentoOrigemId: string | null) {
  if (orcamentoOrigemId) {
    const o = await db.orcamentoGrafico.findFirst({ where: { id: orcamentoOrigemId, empresaId }, select: { id: true } })
    if (o) return o.id
  }
  const o = await db.orcamentoGrafico.findFirst({ where: { empresaId, pedidoVendaId }, select: { id: true } })
  return o?.id ?? null
}

// ─── Reconciliação do extrato ────────────────────────────────────────────────────

const ZERO: TotaisVenda = { valorProdutos: 0, valorDesconto: 0, valorFrete: 0, valorSeguro: 0, valorOutras: 0, valorIpi: 0, valorIcmsSt: 0 }

async function estadoDaVenda(db: Db, empresaId: string, pedidoVendaId: string): Promise<EstadoVenda | null> {
  const pedido = await db.pedidoVenda.findFirst({
    where: { id: pedidoVendaId, empresaId },
    select: {
      status: true,
      criadoEm: true,
      descontoGeral: true,
      itens: { select: { valorTotal: true, frete: true, seguro: true, outrasDespesas: true } },
      vendasEfetivadas: {
        select: {
          id: true,
          dataEfetivacao: true,
          statusEntrega: true,
          dataEntrega: true,
          documentosFiscais: {
            select: {
              status: true, tipo: true, dataEmissao: true, valorProdutos: true, valorDesconto: true, valorFrete: true,
              valorSeguro: true, valorOutras: true, valorIpi: true, valorIcmsSt: true,
            },
          },
          contasReceber: {
            select: { id: true, parcela: true, valor: true, status: true, valorRecebido: true, jurosBaixa: true, multaBaixa: true, dataRecebimento: true },
          },
          devolucoesVenda: { select: { valorTotal: true, status: true } },
        },
      },
    },
  } as never) as any
  if (!pedido) return null

  const totaisPedido: TotaisVenda = {
    ...ZERO,
    valorProdutos: pedido.itens.reduce((s: number, i: any) => s + num(i.valorTotal), 0),
    valorDesconto: num(pedido.descontoGeral),
    valorFrete: pedido.itens.reduce((s: number, i: any) => s + num(i.frete), 0),
    valorSeguro: pedido.itens.reduce((s: number, i: any) => s + num(i.seguro), 0),
    valorOutras: pedido.itens.reduce((s: number, i: any) => s + num(i.outrasDespesas), 0),
  }

  const fat: TotaisVenda = { ...ZERO }
  let dataFat: Date | null = null
  let entrega: Date | null = null
  let todasEntregues = pedido.vendasEfetivadas.length > 0
  const titulos: EstadoVenda['titulos'] = []
  let devolvido = 0
  for (const v of pedido.vendasEfetivadas) {
    const docs = v.documentosFiscais.filter((d: any) => (d.tipo === 'NFE' || d.tipo === 'NFCE') && d.status === 'AUTORIZADO')
    for (const d of docs) {
      fat.valorProdutos += num(d.valorProdutos)
      fat.valorDesconto += num(d.valorDesconto)
      fat.valorFrete += num(d.valorFrete)
      fat.valorSeguro += num(d.valorSeguro)
      fat.valorOutras += num(d.valorOutras)
      fat.valorIpi += num(d.valorIpi)
      fat.valorIcmsSt += num(d.valorIcmsSt)
      const dt = d.dataEmissao ?? v.dataEfetivacao
      if (!dataFat || dt < dataFat) dataFat = dt
    }
    if (docs.length === 0) continue
    if (v.statusEntrega === 'ENTREGUE') {
      const dt = v.dataEntrega ?? v.dataEfetivacao
      if (!entrega || dt > entrega) entrega = dt
    } else todasEntregues = false
    for (const t of v.contasReceber) {
      if (num(t.valor) <= 0) continue // crédito de devolução não é parcela
      titulos.push({
        id: t.id, parcela: t.parcela, valor: num(t.valor), status: t.status, valorRecebido: t.valorRecebido == null ? null : num(t.valorRecebido),
        juros: t.jurosBaixa == null ? null : num(t.jurosBaixa), multa: t.multaBaixa == null ? null : num(t.multaBaixa), dataRecebimento: t.dataRecebimento,
      })
    }
    devolvido += v.devolucoesVenda.filter((d: any) => d.status !== 'CANCELADA').reduce((s: number, d: any) => s + num(d.valorTotal), 0)
  }

  return {
    pedidoAtivo: pedido.status !== 'CANCELADO' && pedido.status !== 'RASCUNHO',
    dataPedido: pedido.criadoEm,
    totaisPedido,
    faturamento: dataFat ? { data: dataFat, totais: fat } : null,
    entrega: entrega && todasEntregues ? { data: entrega } : null,
    titulos,
    valorDevolvido: devolvido,
  }
}

/** Reconcilia o extrato de comissão de um pedido. Idempotente e protegido (nunca lança). */
export async function reconciliarComissoesDoPedido(empresaId: string, pedidoVendaId: string, db: Db = prismaGlobal) {
  try {
    await congelarComissoesDoPedido(db, empresaId, pedidoVendaId)
    const comissoes = await db.pedidoVendaComissao.findMany({ where: { empresaId, pedidoVendaId } })
    if (!comissoes.length) return { lancamentos: 0 }
    const estado = await estadoDaVenda(db, empresaId, pedidoVendaId)
    if (!estado) return { lancamentos: 0 }
    const hoje = new Date()
    let criados = 0
    for (const c of comissoes) {
      const regra = { ...REGRA_PADRAO, ...(c.regra as object) } as RegraComissao
      const alvos = alvosComissao(estado, regra, num(c.percentual))
      const existentes = await db.lancamentoComissao.findMany({ where: { empresaId, pedidoComissaoId: c.id }, select: { chave: true, valor: true } })
      const deltas = deltasComissao(alvos, existentes.map((e) => ({ chave: e.chave, valor: num(e.valor) })), hoje)
      for (const d of deltas) {
        await db.lancamentoComissao.create({
          data: {
            empresaId, vendedorId: c.vendedorId, pedidoVendaId, pedidoComissaoId: c.id, chave: d.chave, tipo: d.tipo,
            descricao: d.descricao.slice(0, 200), base: d.base, percentual: num(c.percentual), valor: d.valor, dataReferencia: d.data,
          },
        })
        criados++
      }
    }
    return { lancamentos: criados }
  } catch (e) {
    console.error('[comissao] falha ao reconciliar pedido', pedidoVendaId, e)
    return { lancamentos: 0, erro: String((e as Error)?.message ?? e) }
  }
}

export async function reconciliarPorVenda(empresaId: string, vendaEfetivadaId: string | null | undefined, db: Db = prismaGlobal) {
  if (!vendaEfetivadaId) return
  const v = await db.vendaEfetivada.findFirst({ where: { id: vendaEfetivadaId, empresaId }, select: { pedidoVendaId: true } }).catch(() => null)
  if (v) await reconciliarComissoesDoPedido(empresaId, v.pedidoVendaId, db)
}

export async function reconciliarPorTitulo(empresaId: string, contaReceberId: string, db: Db = prismaGlobal) {
  const t = await db.contaReceber.findFirst({ where: { id: contaReceberId, empresaId }, select: { vendaEfetivadaId: true } }).catch(() => null)
  await reconciliarPorVenda(empresaId, t?.vendaEfetivadaId, db)
}

export async function reconciliarPorDocumento(documentoFiscalId: string, db: Db = prismaGlobal) {
  const d = await db.documentoFiscal.findUnique({ where: { id: documentoFiscalId }, select: { empresaId: true, vendaEfetivadaId: true } }).catch(() => null)
  if (d) await reconciliarPorVenda(d.empresaId, d.vendaEfetivadaId, db)
}

// ─── Extrato e fechamento ────────────────────────────────────────────────────────

export async function resumoPorAgente(db: Db, empresaId: string) {
  const grupos = await db.lancamentoComissao.groupBy({
    by: ['vendedorId'],
    where: { empresaId, fechamentoId: null },
    _sum: { valor: true },
    _count: { _all: true },
  })
  const vendedores = await db.vendedor.findMany({ where: { empresaId }, select: { id: true, nome: true, comissao: true, status: true } })
  const aberto = new Map(grupos.map((g) => [g.vendedorId, { valor: num(g._sum.valor), quantidade: g._count._all }]))
  return vendedores
    .map((v) => ({ vendedorId: v.id, nome: v.nome, percentualPadrao: num(v.comissao), ativo: v.status, saldoAberto: r2(aberto.get(v.id)?.valor ?? 0), lancamentosAbertos: aberto.get(v.id)?.quantidade ?? 0 }))
    .filter((v) => v.ativo || v.lancamentosAbertos > 0)
    .sort((a, b) => b.saldoAberto - a.saldoAberto || a.nome.localeCompare(b.nome))
}

export async function extratoDoAgente(db: Db, empresaId: string, vendedorId: string, filtro: { de?: Date; ate?: Date; situacao?: 'ABERTO' | 'FECHADO' | 'TODOS' }) {
  const where: any = { empresaId, vendedorId }
  if (filtro.de || filtro.ate) where.dataReferencia = { ...(filtro.de ? { gte: filtro.de } : {}), ...(filtro.ate ? { lte: filtro.ate } : {}) }
  if (filtro.situacao === 'ABERTO') where.fechamentoId = null
  if (filtro.situacao === 'FECHADO') where.fechamentoId = { not: null }
  const lancs = await db.lancamentoComissao.findMany({ where, orderBy: [{ dataReferencia: 'desc' }, { criadoEm: 'desc' }], take: 1000 })
  const pedidos = await db.pedidoVenda.findMany({
    where: { empresaId, id: { in: [...new Set(lancs.map((l) => l.pedidoVendaId))] } },
    select: { id: true, numero: true, cliente: { select: { razaoSocial: true, nomeFantasia: true } } },
  })
  const ped = new Map(pedidos.map((p) => [p.id, p]))
  const fechamentos = await db.fechamentoComissao.findMany({ where: { empresaId, vendedorId }, orderBy: { criadoEm: 'desc' }, take: 50 })
  return {
    lancamentos: lancs.map((l) => ({
      id: l.id, data: l.dataReferencia, tipo: l.tipo, descricao: l.descricao, base: num(l.base), percentual: num(l.percentual), valor: num(l.valor),
      pedidoNumero: ped.get(l.pedidoVendaId)?.numero ?? null,
      cliente: ped.get(l.pedidoVendaId)?.cliente?.nomeFantasia || ped.get(l.pedidoVendaId)?.cliente?.razaoSocial || null,
      fechamentoId: l.fechamentoId,
    })),
    fechamentos: fechamentos.map((f) => ({ id: f.id, periodoFim: f.periodoFim, valorTotal: num(f.valorTotal), quantidade: f.quantidade, status: f.status, contaPagarId: f.contaPagarId, criadoEm: f.criadoEm })),
  }
}

/** Fecha os lançamentos em aberto até a data e gera a conta a pagar do agente. */
export async function fecharComissao(db: Db, empresaId: string, vendedorId: string, ate: Date, usuarioId: string | null, gerarContaPagar = true) {
  const vendedor = await db.vendedor.findFirst({ where: { id: vendedorId, empresaId }, select: { id: true, nome: true, cpf: true } })
  if (!vendedor) throw new ComissaoError(404, 'Agente não encontrado')
  const fimDoDia = new Date(ate)
  fimDoDia.setUTCHours(23, 59, 59, 999)
  const abertos = await db.lancamentoComissao.findMany({ where: { empresaId, vendedorId, fechamentoId: null, dataReferencia: { lte: fimDoDia } }, select: { id: true, valor: true } })
  const total = r2(abertos.reduce((s, l) => s + num(l.valor), 0))
  if (!abertos.length) throw new ComissaoError(409, 'Não há lançamentos em aberto até esta data')
  if (total <= 0) throw new ComissaoError(409, 'O saldo em aberto não é positivo (há mais estornos que liberações); nada a pagar')
  const regra = await resolverRegra(db, empresaId, vendedorId)

  return db.$transaction(async (tx) => {
    const fech = await tx.fechamentoComissao.create({
      data: { empresaId, vendedorId, periodoFim: fimDoDia, valorTotal: total, quantidade: abertos.length, usuarioId },
    })
    await tx.lancamentoComissao.updateMany({ where: { id: { in: abertos.map((l) => l.id) }, empresaId }, data: { fechamentoId: fech.id } })
    let contaPagarId: string | null = null
    if (gerarContaPagar) {
      const venc = new Date()
      venc.setDate(venc.getDate() + regra.diasPagamento)
      const cp = await tx.contaPagar.create({
        data: {
          empresaId,
          descricao: `Comissão ${vendedor.nome} até ${fimDoDia.toLocaleDateString('pt-BR', { timeZone: 'UTC' })}`.slice(0, 300),
          valor: total,
          dataVencimento: venc,
          dataEmissao: new Date(),
          tipoDocumento: 'COMISSAO',
          parceiroNomeLivre: vendedor.nome.slice(0, 200),
          parceiroDocLivre: (vendedor.cpf ?? '').replace(/\D/g, '').slice(0, 20) || null,
          observacao: `Fechamento de comissão com ${abertos.length} lançamento(s).`,
        } as never,
      })
      contaPagarId = cp.id
      await tx.fechamentoComissao.update({ where: { id: fech.id }, data: { contaPagarId } })
    }
    return { id: fech.id, valorTotal: total, quantidade: abertos.length, contaPagarId }
  })
}

/** Desfaz um fechamento cuja conta a pagar ainda não foi paga. */
export async function cancelarFechamento(db: Db, empresaId: string, fechamentoId: string) {
  const f = await db.fechamentoComissao.findFirst({ where: { id: fechamentoId, empresaId } })
  if (!f) throw new ComissaoError(404, 'Fechamento não encontrado')
  if (f.status === 'CANCELADO') throw new ComissaoError(409, 'Fechamento já cancelado')
  if (f.contaPagarId) {
    const cp = await db.contaPagar.findFirst({ where: { id: f.contaPagarId, empresaId }, select: { status: true } })
    if (cp && cp.status === 'PAGA') throw new ComissaoError(409, 'A conta a pagar desta comissão já foi paga; estorne o pagamento antes')
  }
  await db.$transaction(async (tx) => {
    if (f.contaPagarId) await tx.contaPagar.updateMany({ where: { id: f.contaPagarId, empresaId, status: { not: 'PAGA' } }, data: { status: 'CANCELADA', canceladoEm: new Date() } as never })
    await tx.lancamentoComissao.updateMany({ where: { empresaId, fechamentoId }, data: { fechamentoId: null } })
    await tx.fechamentoComissao.update({ where: { id: fechamentoId }, data: { status: 'CANCELADO' } })
  })
  return { ok: true }
}

/** Reprocessa o extrato de todos os pedidos com comissão congelada (correção/importação). */
export async function reprocessarTudo(db: Db, empresaId: string) {
  const pedidos = await db.pedidoVendaComissao.findMany({ where: { empresaId }, select: { pedidoVendaId: true }, distinct: ['pedidoVendaId'] })
  let lancamentos = 0
  for (const p of pedidos) lancamentos += (await reconciliarComissoesDoPedido(empresaId, p.pedidoVendaId, db)).lancamentos
  return { pedidos: pedidos.length, lancamentos }
}
