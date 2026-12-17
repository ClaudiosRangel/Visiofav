/**
 * Adiantamentos (reunião 16/12/2026).
 *
 * - CLIENTE: o cliente pagou antes da entrega. É uma obrigação (passivo) com o
 *   cliente até a entrega/faturamento. O saldo é consumido quando o título a
 *   receber da nota é compensado com o adiantamento.
 * - FORNECEDOR: pagamos antes de a nota chegar. É um direito (ativo) até a nota
 *   chegar; o saldo é consumido compensando o título a pagar da nota.
 *
 * O dinheiro entra/sai do banco por um lançamento de caixa (natureza
 * ADIANTAMENTO) quando a conta financeira é informada. A compensação baixa o
 * título com forma "ADIANTAMENTO" (baixa parcial quando o saldo não cobre tudo).
 *
 * Alertas: adiantamento aberto além da data prevista, e fornecedor/cliente com
 * adiantamento aberto E título em aberto (nota chegou, falta compensar).
 */
import type { PrismaClient } from '@prisma/client'
import { ErroFinanceiro } from './conta-financeira.service'
import { baixarTitulo } from './titulo.service'
import type { ContextoOperacao } from './controle-financeiro.service'
import { contabilizarLiquidacao } from './contabilizacao.service'

export type TipoAdiantamento = 'CLIENTE' | 'FORNECEDOR'

export interface CriarAdiantamentoInput {
  tipo: TipoAdiantamento
  clienteId?: string | null
  fornecedorId?: string | null
  parceiroNome?: string | null
  parceiroDoc?: string | null
  descricao: string
  valor: number
  data?: Date
  dataPrevista?: Date | null
  contaFinanceiraId?: string | null
  referencia?: string | null
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

/** Quanto compensar (função pura, exportada p/ teste). */
export function valorCompensavel(saldoAdiantamento: number, valorTitulo: number, pedido?: number) {
  const max = Math.min(saldoAdiantamento, valorTitulo)
  const v = pedido === undefined ? max : Math.min(pedido, max)
  return r2(Math.max(0, v))
}

export async function criarAdiantamento(prisma: PrismaClient, empresaId: string, input: CriarAdiantamentoInput, ctx: ContextoOperacao) {
  if (!(input.valor > 0)) throw new ErroFinanceiro(422, 'Valor do adiantamento deve ser maior que zero')
  if (input.tipo === 'CLIENTE' && !input.clienteId && !input.parceiroNome) throw new ErroFinanceiro(422, 'Informe o cliente do adiantamento')
  if (input.tipo === 'FORNECEDOR' && !input.fornecedorId && !input.parceiroNome) throw new ErroFinanceiro(422, 'Informe o fornecedor do adiantamento')
  if (input.clienteId) {
    const c = await prisma.cliente.findFirst({ where: { id: input.clienteId, empresaId }, select: { id: true } })
    if (!c) throw new ErroFinanceiro(404, 'Cliente não encontrado')
  }
  if (input.fornecedorId) {
    const f = await prisma.fornecedor.findFirst({ where: { id: input.fornecedorId, empresaId }, select: { id: true } })
    if (!f) throw new ErroFinanceiro(404, 'Fornecedor não encontrado')
  }
  if (input.contaFinanceiraId) {
    const cf = await prisma.contaFinanceira.findFirst({ where: { id: input.contaFinanceiraId, empresaId }, select: { id: true } })
    if (!cf) throw new ErroFinanceiro(404, 'Conta financeira não encontrada')
  }
  const data = input.data ?? new Date()
  return prisma.$transaction(async (tx) => {
    let lancamentoCaixaId: string | null = null
    if (input.contaFinanceiraId) {
      const lc = await tx.lancamentoCaixa.create({
        data: {
          empresaId,
          contaFinanceiraId: input.contaFinanceiraId,
          tipo: input.tipo === 'CLIENTE' ? 'ENTRADA' : 'SAIDA',
          valor: r2(input.valor),
          data,
          dataCompetencia: data,
          descricao: `Adiantamento ${input.tipo === 'CLIENTE' ? 'de cliente' : 'a fornecedor'}: ${input.descricao}`.substring(0, 300),
          natureza: 'ADIANTAMENTO',
          usuarioId: ctx.usuarioId,
        },
      })
      lancamentoCaixaId = lc.id
    }
    return tx.adiantamentoFinanceiro.create({
      data: {
        empresaId,
        tipo: input.tipo,
        clienteId: input.tipo === 'CLIENTE' ? input.clienteId ?? null : null,
        fornecedorId: input.tipo === 'FORNECEDOR' ? input.fornecedorId ?? null : null,
        parceiroNome: input.parceiroNome ?? null,
        parceiroDoc: input.parceiroDoc?.replace(/\D/g, '') || null,
        descricao: input.descricao.substring(0, 300),
        valor: r2(input.valor),
        saldo: r2(input.valor),
        data,
        dataPrevista: input.dataPrevista ?? null,
        contaFinanceiraId: input.contaFinanceiraId ?? null,
        lancamentoCaixaId,
        referencia: input.referencia ?? null,
        usuarioId: ctx.usuarioId,
      },
    })
  }).then(async (ad) => {
    // Contábil: adiantamento de cliente = passivo; a fornecedor = ativo. Sem de/para fica PENDENTE
    // para a contabilidade classificar (conta de adiantamentos do plano de contas).
    await contabilizarLiquidacao(prisma, empresaId, {
      categoriaId: null,
      valor: Number(ad.valor),
      data,
      historico: `Adiantamento ${input.tipo === 'CLIENTE' ? 'recebido de cliente (passivo)' : 'pago a fornecedor (ativo)'}: ${input.parceiroNome ?? input.descricao}`.substring(0, 300),
      refTipo: 'ADIANTAMENTO',
      refId: ad.id,
    })
    return ad
  })
}

export async function listarAdiantamentos(
  prisma: PrismaClient,
  empresaId: string,
  f: { tipo?: TipoAdiantamento; status?: string; parceiroId?: string },
) {
  const lista = await prisma.adiantamentoFinanceiro.findMany({
    where: {
      empresaId,
      ...(f.tipo ? { tipo: f.tipo } : {}),
      ...(f.status ? { status: f.status } : {}),
      ...(f.parceiroId ? { OR: [{ clienteId: f.parceiroId }, { fornecedorId: f.parceiroId }] } : {}),
    },
    include: { compensacoes: { orderBy: { criadoEm: 'asc' } } },
    orderBy: { data: 'desc' },
    take: 500,
  })
  const clienteIds = [...new Set(lista.map((a) => a.clienteId).filter(Boolean))] as string[]
  const fornecedorIds = [...new Set(lista.map((a) => a.fornecedorId).filter(Boolean))] as string[]
  const [clientes, fornecedores] = await Promise.all([
    clienteIds.length ? prisma.cliente.findMany({ where: { empresaId, id: { in: clienteIds } }, select: { id: true, razaoSocial: true, cpfCnpj: true } }) : [],
    fornecedorIds.length ? prisma.fornecedor.findMany({ where: { empresaId, id: { in: fornecedorIds } }, select: { id: true, razaoSocial: true, cnpj: true } as any }) : [],
  ])
  const nome = new Map<string, string>([
    ...clientes.map((c) => [c.id, c.razaoSocial] as [string, string]),
    ...(fornecedores as any[]).map((x) => [x.id, x.razaoSocial] as [string, string]),
  ])
  return lista.map((a) => ({
    ...a,
    valor: Number(a.valor),
    saldo: Number(a.saldo),
    parceiro: (a.clienteId && nome.get(a.clienteId)) || (a.fornecedorId && nome.get(a.fornecedorId)) || a.parceiroNome,
    compensacoes: a.compensacoes.map((c) => ({ ...c, valor: Number(c.valor) })),
  }))
}

/** Resumo por parceiro: quanto há de adiantamento em aberto (relatório da tesouraria). */
export async function resumoAdiantamentos(prisma: PrismaClient, empresaId: string) {
  const abertos = await listarAdiantamentos(prisma, empresaId, { status: 'ABERTO' })
  const porTipo = { CLIENTE: 0, FORNECEDOR: 0 } as Record<string, number>
  const porParceiro = new Map<string, { tipo: string; parceiro: string | null; valor: number; saldo: number; quantidade: number }>()
  for (const a of abertos) {
    porTipo[a.tipo] = r2((porTipo[a.tipo] ?? 0) + a.saldo)
    const k = `${a.tipo}:${a.clienteId ?? a.fornecedorId ?? a.parceiroDoc ?? a.parceiroNome}`
    const atual = porParceiro.get(k) ?? { tipo: a.tipo, parceiro: a.parceiro ?? null, valor: 0, saldo: 0, quantidade: 0 }
    atual.valor = r2(atual.valor + a.valor)
    atual.saldo = r2(atual.saldo + a.saldo)
    atual.quantidade++
    porParceiro.set(k, atual)
  }
  return { totalClientes: porTipo.CLIENTE, totalFornecedores: porTipo.FORNECEDOR, parceiros: [...porParceiro.values()] }
}

/**
 * Compensa um adiantamento com um título (receber p/ cliente, pagar p/
 * fornecedor) do MESMO parceiro. Baixa o título (parcial quando o saldo não
 * cobre tudo) com forma ADIANTAMENTO e consome o saldo.
 */
export async function compensarAdiantamento(
  prisma: PrismaClient,
  empresaId: string,
  adiantamentoId: string,
  p: { tituloId: string; valor?: number },
  ctx: ContextoOperacao,
) {
  const ad = await prisma.adiantamentoFinanceiro.findFirst({ where: { id: adiantamentoId, empresaId } })
  if (!ad) throw new ErroFinanceiro(404, 'Adiantamento não encontrado')
  if (ad.status !== 'ABERTO') throw new ErroFinanceiro(409, 'Adiantamento não está em aberto')
  const tipoTitulo = ad.tipo === 'CLIENTE' ? 'RECEBER' : 'PAGAR'
  const titulo: any = tipoTitulo === 'RECEBER'
    ? await prisma.contaReceber.findFirst({ where: { id: p.tituloId, empresaId } })
    : await prisma.contaPagar.findFirst({ where: { id: p.tituloId, empresaId } })
  if (!titulo) throw new ErroFinanceiro(404, 'Título não encontrado')
  if (titulo.status !== 'ABERTA') throw new ErroFinanceiro(409, 'Só títulos em aberto podem ser compensados')
  const parceiroTitulo = tipoTitulo === 'RECEBER' ? titulo.clienteId : titulo.fornecedorId
  const parceiroAd = ad.clienteId ?? ad.fornecedorId
  const docAd = ad.parceiroDoc ?? ''
  const docTit = String(titulo.parceiroDocLivre ?? '').replace(/\D/g, '')
  const mesmo = (parceiroAd && parceiroAd === parceiroTitulo) || (!parceiroAd && docAd && docAd === docTit)
  if (!mesmo) throw new ErroFinanceiro(422, 'O título é de outro parceiro')

  const valor = valorCompensavel(Number(ad.saldo), Number(titulo.valor), p.valor)
  if (valor <= 0) throw new ErroFinanceiro(422, 'Nada a compensar')

  // Reserva o saldo de forma condicional (evita compensar duas vezes em paralelo)
  const reservado = await prisma.adiantamentoFinanceiro.updateMany({
    where: { id: ad.id, empresaId, status: 'ABERTO', saldo: { gte: valor } },
    data: { saldo: { decrement: valor } },
  })
  if (reservado.count !== 1) throw new ErroFinanceiro(409, 'Saldo do adiantamento mudou; tente de novo')
  try {
    await baixarTitulo(
      prisma, empresaId, tipoTitulo, titulo.id,
      { valor, formaPagamento: 'ADIANTAMENTO', parcial: valor < Number(titulo.valor) - 0.004 },
      { ...ctx, motivo: ctx.motivo ?? `Compensação do adiantamento ${ad.id}` },
    )
  } catch (e) {
    await prisma.adiantamentoFinanceiro.update({ where: { id: ad.id }, data: { saldo: { increment: valor } } })
    throw e
  }
  await prisma.compensacaoAdiantamento.create({
    data: { empresaId, adiantamentoId: ad.id, tipoTitulo, tituloId: titulo.id, valor, usuarioId: ctx.usuarioId },
  })
  // Contábil: baixa o título contra a conta de adiantamentos (sem banco). Fica PENDENTE para classificar.
  await contabilizarLiquidacao(prisma, empresaId, {
    categoriaId: null,
    valor,
    data: new Date(),
    historico: `Compensação de adiantamento ${ad.tipo === 'CLIENTE' ? 'de cliente' : 'a fornecedor'} com o título "${titulo.descricao}"`.substring(0, 300),
    refTipo: 'ADIANTAMENTO',
    refId: ad.id,
  })
  const atualizado = await prisma.adiantamentoFinanceiro.findFirst({ where: { id: ad.id } })
  if (atualizado && Number(atualizado.saldo) <= 0.004) {
    await prisma.adiantamentoFinanceiro.update({ where: { id: ad.id }, data: { status: 'COMPENSADO', saldo: 0 } })
  }
  return { compensado: valor, saldoRestante: Math.max(0, r2(Number(atualizado?.saldo ?? 0))) }
}

/** Devolução do saldo ao parceiro (sai/entra dinheiro) — encerra o adiantamento. */
export async function devolverAdiantamento(
  prisma: PrismaClient,
  empresaId: string,
  adiantamentoId: string,
  p: { contaFinanceiraId?: string | null; data?: Date },
  ctx: ContextoOperacao,
) {
  if (!ctx.motivo || ctx.motivo.trim().length < 5) throw new ErroFinanceiro(422, 'Informe o motivo da devolução')
  const ad = await prisma.adiantamentoFinanceiro.findFirst({ where: { id: adiantamentoId, empresaId } })
  if (!ad) throw new ErroFinanceiro(404, 'Adiantamento não encontrado')
  if (ad.status !== 'ABERTO') throw new ErroFinanceiro(409, 'Adiantamento não está em aberto')
  const saldo = Number(ad.saldo)
  const data = p.data ?? new Date()
  await prisma.$transaction(async (tx) => {
    if (p.contaFinanceiraId && saldo > 0) {
      await tx.lancamentoCaixa.create({
        data: {
          empresaId, contaFinanceiraId: p.contaFinanceiraId, tipo: ad.tipo === 'CLIENTE' ? 'SAIDA' : 'ENTRADA',
          valor: saldo, data, dataCompetencia: data, descricao: `Devolução de adiantamento: ${ad.descricao}`.substring(0, 300),
          natureza: 'ADIANTAMENTO', usuarioId: ctx.usuarioId,
        },
      })
    }
    await tx.compensacaoAdiantamento.create({
      data: { empresaId, adiantamentoId: ad.id, tipoTitulo: 'DEVOLUCAO', valor: saldo, usuarioId: ctx.usuarioId },
    })
    await tx.adiantamentoFinanceiro.update({ where: { id: ad.id }, data: { status: 'DEVOLVIDO', saldo: 0 } })
  })
  await contabilizarLiquidacao(prisma, empresaId, {
    categoriaId: null,
    valor: saldo,
    data,
    historico: `Devolução de adiantamento ${ad.tipo === 'CLIENTE' ? 'ao cliente' : 'pelo fornecedor'}: ${ad.descricao}`.substring(0, 300),
    refTipo: 'ADIANTAMENTO',
    refId: ad.id,
  })
  return { devolvido: saldo }
}

/** Alertas: vencidos (data prevista passou) e com título em aberto para compensar. */
export async function alertasAdiantamentos(prisma: PrismaClient, empresaId: string, hoje = new Date()) {
  const abertos = await listarAdiantamentos(prisma, empresaId, { status: 'ABERTO' })
  const alertas: Array<{ adiantamentoId: string; tipo: string; parceiro: string | null; saldo: number; motivo: string; titulosParaCompensar?: number }> = []
  for (const a of abertos) {
    const diasAberto = Math.floor((hoje.getTime() - new Date(a.data).getTime()) / 86400000)
    if (a.dataPrevista && new Date(a.dataPrevista).getTime() < hoje.getTime()) {
      alertas.push({ adiantamentoId: a.id, tipo: a.tipo, parceiro: a.parceiro ?? null, saldo: a.saldo, motivo: 'Data prevista de entrega/nota já passou' })
    } else if (!a.dataPrevista && diasAberto > 30) {
      alertas.push({ adiantamentoId: a.id, tipo: a.tipo, parceiro: a.parceiro ?? null, saldo: a.saldo, motivo: `Aberto há ${diasAberto} dias` })
    }
    const parceiroId = a.clienteId ?? a.fornecedorId
    if (parceiroId) {
      const n = a.tipo === 'CLIENTE'
        ? await prisma.contaReceber.count({ where: { empresaId, clienteId: parceiroId, status: 'ABERTA' } })
        : await prisma.contaPagar.count({ where: { empresaId, fornecedorId: parceiroId, status: 'ABERTA' } })
      if (n > 0) {
        alertas.push({
          adiantamentoId: a.id, tipo: a.tipo, parceiro: a.parceiro ?? null, saldo: a.saldo,
          motivo: a.tipo === 'FORNECEDOR' ? 'Fornecedor tem título em aberto: compense o adiantamento antes de pagar' : 'Cliente tem título em aberto: compense o adiantamento',
          titulosParaCompensar: n,
        })
      }
    }
  }
  return alertas
}
