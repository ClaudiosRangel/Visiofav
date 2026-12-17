/**
 * Substituição/agrupamento de títulos (reunião 16/12/2026): ex. a transportadora
 * emitiu 20 CT-e e mandou UMA fatura com um boleto. Os 20 títulos originais
 * ficam com status SUBSTITUIDA (e `substituidoPorId` = fatura) e nasce um único
 * título com a soma, que é o que se paga/recebe. O histórico dos originais é
 * preservado e o agrupamento pode ser desfeito enquanto a fatura não foi baixada.
 *
 * Multi-tenant: `empresaId` explícito em toda query.
 */
import type { PrismaClient } from '@prisma/client'
import { ErroFinanceiro } from './conta-financeira.service'
import { registrarHistoricoTitulo, type ContextoOperacao, type TipoTituloCtrl } from './controle-financeiro.service'

export interface AgruparInput {
  ids: string[]
  dataVencimento: Date
  descricao?: string
  numeroDocumento?: string
  formaPagamento?: string
  codigoBarras?: string
}

/** Chave do parceiro de um título (função pura, exportada p/ teste). */
export function chaveParceiro(tipo: TipoTituloCtrl, t: any): string | null {
  const id = tipo === 'PAGAR' ? t.fornecedorId : t.clienteId
  if (id) return `ID:${id}`
  const doc = String(t.parceiroDocLivre ?? '').replace(/\D/g, '')
  return doc ? `DOC:${doc}` : null
}

/** Validação pura do agrupamento (exportada p/ teste). */
export function validarAgrupamento(tipo: TipoTituloCtrl, titulos: any[], idsPedidos: string[]) {
  const unicos = [...new Set(idsPedidos)]
  if (unicos.length < 2) return 'Selecione ao menos 2 títulos para agrupar'
  if (titulos.length !== unicos.length) return 'Algum título não foi encontrado nesta empresa'
  const naoAbertos = titulos.filter((t) => t.status !== 'ABERTA')
  if (naoAbertos.length) return `Só títulos em aberto podem ser agrupados (${naoAbertos.length} fora de aberto)`
  const chaves = new Set(titulos.map((t) => chaveParceiro(tipo, t)))
  if (chaves.has(null)) return 'Todos os títulos precisam ter o mesmo parceiro identificado'
  if (chaves.size > 1) return 'Os títulos são de parceiros diferentes'
  return null
}

function d(prisma: PrismaClient | any, tipo: TipoTituloCtrl): any {
  return tipo === 'PAGAR' ? prisma.contaPagar : prisma.contaReceber
}

export async function agruparTitulos(prisma: PrismaClient, empresaId: string, tipo: TipoTituloCtrl, input: AgruparInput, ctx: ContextoOperacao) {
  const ids = [...new Set(input.ids)]
  const titulos = await d(prisma, tipo).findMany({ where: { empresaId, id: { in: ids } } })
  const erro = validarAgrupamento(tipo, titulos, ids)
  if (erro) throw new ErroFinanceiro(422, erro)

  const total = Number(titulos.reduce((s: number, t: any) => s + Number(t.valor), 0).toFixed(2))
  const primeiro = titulos[0]
  const descricao =
    input.descricao?.trim() ||
    `Fatura ${input.numeroDocumento ? `nº ${input.numeroDocumento} ` : ''}agrupando ${titulos.length} títulos`

  const fatura = await prisma.$transaction(async (tx) => {
    const nova = await d(tx, tipo).create({
      data: {
        empresaId,
        descricao: descricao.substring(0, 300),
        valor: total,
        dataVencimento: input.dataVencimento,
        dataCompetencia: primeiro.dataCompetencia ?? new Date(),
        dataEmissao: new Date(),
        status: 'ABERTA',
        numeroDocumento: input.numeroDocumento ?? null,
        formaPagamento: input.formaPagamento ?? primeiro.formaPagamento ?? null,
        categoriaId: primeiro.categoriaId ?? null,
        centroCustoId: primeiro.centroCustoId ?? null,
        contaFinanceiraId: primeiro.contaFinanceiraId ?? null,
        parceiroNomeLivre: primeiro.parceiroNomeLivre ?? null,
        parceiroDocLivre: primeiro.parceiroDocLivre ?? null,
        tipoDocumento: 'FATURA',
        origemLancamento: 'AGRUPAMENTO',
        criadoPorId: ctx.usuarioId,
        ...(tipo === 'PAGAR'
          ? { fornecedorId: primeiro.fornecedorId ?? null, ...(input.codigoBarras ? { codigoBarras: input.codigoBarras } : {}) }
          : { clienteId: primeiro.clienteId ?? null }),
      },
    })
    const r = await d(tx, tipo).updateMany({
      where: { empresaId, id: { in: ids }, status: 'ABERTA' },
      data: { status: 'SUBSTITUIDA', substituidoPorId: nova.id },
    })
    if (r.count !== ids.length) throw new ErroFinanceiro(409, 'Algum título mudou de situação durante o agrupamento; tente de novo')
    return nova
  })

  await registrarHistoricoTitulo(prisma, {
    empresaId, tipo, tituloId: fatura.id, acao: 'AGRUPAMENTO', usuarioId: ctx.usuarioId,
    descricao: `Fatura criada agrupando ${ids.length} títulos (R$ ${total.toFixed(2)})`,
    antes: null, depois: fatura, motivo: ctx.motivo, extra: { originais: ids }, ip: ctx.ip,
  })
  for (const t of titulos) {
    await registrarHistoricoTitulo(prisma, {
      empresaId, tipo, tituloId: t.id, acao: 'SUBSTITUIDO', usuarioId: ctx.usuarioId,
      descricao: `Substituído pela fatura ${fatura.id}`, antes: t, depois: { ...t, status: 'SUBSTITUIDA', substituidoPorId: fatura.id },
      motivo: ctx.motivo, ip: ctx.ip,
    })
  }
  return { fatura, originais: ids.length, total }
}

export async function desfazerAgrupamento(prisma: PrismaClient, empresaId: string, tipo: TipoTituloCtrl, faturaId: string, ctx: ContextoOperacao) {
  if (!ctx.motivo || ctx.motivo.trim().length < 5) {
    throw Object.assign(new ErroFinanceiro(422, 'Informe o motivo para desfazer o agrupamento.'), { codigo: 'MOTIVO_OBRIGATORIO' })
  }
  const fatura = await d(prisma, tipo).findFirst({ where: { id: faturaId, empresaId } })
  if (!fatura) throw new ErroFinanceiro(404, 'Fatura não encontrada')
  if (fatura.status !== 'ABERTA') throw new ErroFinanceiro(409, 'Só é possível desfazer agrupamento de fatura em aberto (estorne a baixa antes)')
  const originais = await d(prisma, tipo).findMany({ where: { empresaId, substituidoPorId: faturaId } })
  if (!originais.length) throw new ErroFinanceiro(422, 'Este título não é uma fatura de agrupamento')

  await prisma.$transaction(async (tx) => {
    await d(tx, tipo).updateMany({ where: { empresaId, substituidoPorId: faturaId }, data: { status: 'ABERTA', substituidoPorId: null } })
    await d(tx, tipo).update({ where: { id: faturaId }, data: { status: 'CANCELADA', canceladoEm: new Date() } })
  })
  await registrarHistoricoTitulo(prisma, {
    empresaId, tipo, tituloId: faturaId, acao: 'DESAGRUPAMENTO', usuarioId: ctx.usuarioId,
    descricao: `Agrupamento desfeito; ${originais.length} títulos voltaram a aberto`, antes: fatura,
    depois: { ...fatura, status: 'CANCELADA' }, motivo: ctx.motivo, ip: ctx.ip,
  })
  return { reabertos: originais.length }
}

export async function listarOriginaisDaFatura(prisma: PrismaClient, empresaId: string, tipo: TipoTituloCtrl, faturaId: string) {
  return d(prisma, tipo).findMany({
    where: { empresaId, substituidoPorId: faturaId },
    select: { id: true, descricao: true, valor: true, dataVencimento: true, numeroDocumento: true, documentoFiscalId: true, status: true },
    orderBy: { dataVencimento: 'asc' },
  })
}
