/**
 * Financeiro Operacional F1 — lançamentos manuais de caixa (tesouraria).
 *
 * Entrada/saída manual não originada de venda/compra (tarifa bancária, despesa
 * sem nota, etc.). Atualiza o saldo da conta (derivado em
 * `listarContasComSaldo`) e respeita período fechado. Rateio opcional entre
 * centros de custo, validado por `validarRateio`.
 *
 * Implantação 12/2026: grava QUEM lançou (`usuarioId`) e a natureza; o estorno
 * exige autorização de responsável + motivo e registra quem estornou.
 */
import type { PrismaClient } from '@prisma/client'
import { ErroFinanceiro } from './conta-financeira.service'
import { assertPeriodoAberto } from './fechamento.service'
import { validarRateio } from './financeiro-calculo'
import type { TipoLancamento, ParteRateio } from './financeiro.types'
import { exigirAutorizacao, type ContextoOperacao } from './controle-financeiro.service'
import { contabilizarLiquidacao, contabilizarEstornoLiquidacao } from './contabilizacao.service'

export const NATUREZAS_CAIXA = ['TARIFA_BANCARIA', 'DESPESA_SEM_NOTA', 'RECEITA_SEM_NOTA', 'TRANSFERENCIA', 'ADIANTAMENTO', 'OUTROS'] as const

export interface CriarLancamentoInput {
  contaFinanceiraId: string
  tipo: TipoLancamento
  valor: number
  data: Date
  dataCompetencia?: Date
  descricao: string
  categoriaId?: string
  rateio?: ParteRateio[]
  natureza?: string
  usuarioId?: string
}

export async function criarLancamento(prisma: PrismaClient, empresaId: string, input: CriarLancamentoInput) {
  if (input.valor <= 0) throw new ErroFinanceiro(422, 'valor: deve ser maior que zero')

  const conta = await prisma.contaFinanceira.findFirst({ where: { id: input.contaFinanceiraId, empresaId } })
  if (!conta) throw new ErroFinanceiro(404, 'Conta financeira não encontrada')

  const competencia = input.dataCompetencia ?? input.data
  await assertPeriodoAberto(prisma, empresaId, competencia)

  if (input.rateio && input.rateio.length > 0 && !validarRateio(input.valor, input.rateio)) {
    throw new ErroFinanceiro(422, 'rateio: a soma das partes deve ser igual ao valor do lançamento')
  }

  return prisma.$transaction(async (tx) => {
    const lancamento = await tx.lancamentoCaixa.create({
      data: {
        empresaId,
        contaFinanceiraId: input.contaFinanceiraId,
        tipo: input.tipo,
        valor: input.valor,
        data: input.data,
        dataCompetencia: competencia,
        descricao: input.descricao,
        categoriaId: input.categoriaId,
        natureza: input.natureza ?? 'OUTROS',
        usuarioId: input.usuarioId ?? null,
      },
    })
    if (input.rateio && input.rateio.length > 0) {
      await tx.rateioCentroCusto.createMany({
        data: input.rateio.map((p) => ({ lancamentoId: lancamento.id, centroCustoId: p.centroCustoId, valor: p.valor })),
      })
    }
    return lancamento
  }).then(async (lancamento) => {
    // Tesouraria (tarifa, despesa sem nota…): contabiliza pela categoria; sem de/para fica PENDENTE
    await contabilizarLiquidacao(prisma, empresaId, {
      categoriaId: input.categoriaId ?? null,
      valor: input.valor,
      data: input.data,
      historico: `Caixa (${input.natureza ?? 'OUTROS'}): ${input.descricao}`.substring(0, 300),
      refTipo: 'LANCAMENTO_CAIXA',
      refId: lancamento.id,
    })
    return lancamento
  })
}

/** Estorna um lançamento: marca `estornado` (reverte efeito no saldo) e
 * preserva o registro original para auditoria. Com `ctx`, exige autorização. */
export async function estornarLancamento(prisma: PrismaClient, empresaId: string, id: string, ctx?: ContextoOperacao) {
  const lancamento = await prisma.lancamentoCaixa.findFirst({ where: { id, empresaId } })
  if (!lancamento) throw new ErroFinanceiro(404, 'Lançamento não encontrado')
  if (lancamento.estornado) throw new ErroFinanceiro(409, 'Lançamento já estornado')

  await assertPeriodoAberto(prisma, empresaId, lancamento.dataCompetencia)
  const aut = ctx ? await exigirAutorizacao(prisma, empresaId, ctx, 'estornar lançamento de caixa') : null
  const r = await prisma.lancamentoCaixa.update({
    where: { id },
    data: {
      estornado: true,
      estornadoEm: new Date(),
      estornadoPorId: ctx?.usuarioId ?? null,
      motivoEstorno: aut?.motivo?.substring(0, 300) ?? null,
    },
  })
  await contabilizarEstornoLiquidacao(prisma, empresaId, {
    categoriaId: lancamento.categoriaId ?? null,
    valor: Number(lancamento.valor),
    data: new Date(),
    historico: `Caixa: ${lancamento.descricao}`,
    refTipo: 'LANCAMENTO_CAIXA',
    refId: id,
  })
  if (ctx) {
    await prisma.auditLog
      .create({
        data: {
          empresaId,
          entidade: 'LANCAMENTO_CAIXA',
          entidadeId: id,
          acao: 'ESTORNO',
          descricao: `Estorno: ${lancamento.descricao} (R$ ${Number(lancamento.valor).toFixed(2)})`,
          usuarioId: ctx.usuarioId,
          dados: JSON.stringify({ motivo: aut?.motivo, autorizadoPorId: aut?.autorizadoPorId }),
          ip: ctx.ip?.substring(0, 45),
        },
      })
      .catch(() => {})
  }
  return r
}

export async function listarLancamentos(prisma: PrismaClient, empresaId: string, filtros?: { contaFinanceiraId?: string }) {
  const lista = await prisma.lancamentoCaixa.findMany({
    where: { empresaId, ...(filtros?.contaFinanceiraId ? { contaFinanceiraId: filtros.contaFinanceiraId } : {}) },
    orderBy: { data: 'desc' },
  })
  const ids = [...new Set(lista.flatMap((l) => [l.usuarioId, l.estornadoPorId]).filter(Boolean))] as string[]
  const usuarios = ids.length ? await prisma.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true, email: true } }) : []
  const nome = new Map(usuarios.map((u) => [u.id, u.nome || u.email]))
  return lista.map((l) => ({
    ...l,
    usuarioNome: l.usuarioId ? nome.get(l.usuarioId) ?? null : null,
    estornadoPorNome: l.estornadoPorId ? nome.get(l.estornadoPorId) ?? null : null,
  }))
}
