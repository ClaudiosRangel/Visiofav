/**
 * Devolução do saldo faturado do pedido quando a NF-e é cancelada.
 *
 * O faturamento parcial consome `ItemPedidoVenda.quantidadeFaturada`. Antes, ao
 * cancelar a nota, o saldo ficava consumido e o pedido não podia ser faturado
 * de novo. Aqui o saldo volta pelos itens da nota (produto × quantidade) e, se
 * o pedido tinha sido fechado pelo parcial (EFETIVADO), ele volta a CONFIRMADO.
 *
 * Idempotente: a venda efetivada é marcada `statusEntrega = 'CANCELADA'` numa
 * atualização condicional; uma segunda chamada não devolve de novo.
 */
import type { PrismaClient } from '@prisma/client'

/** Distribui `qtd` entre itens com saldo faturado (função pura, exportada p/ teste). */
export function distribuirDevolucao(
  itens: Array<{ id: string; faturado: number }>,
  qtd: number,
): Array<{ id: string; devolver: number }> {
  const out: Array<{ id: string; devolver: number }> = []
  let resta = qtd
  for (const it of itens) {
    if (resta <= 0) break
    const d = Math.min(it.faturado, resta)
    if (d > 0) {
      out.push({ id: it.id, devolver: d })
      resta -= d
    }
  }
  return out
}

export async function devolverSaldoFaturadoDaNota(prisma: PrismaClient, empresaId: string, documentoFiscalId: string) {
  const doc = await prisma.documentoFiscal.findFirst({
    where: { id: documentoFiscalId, empresaId },
    select: { vendaEfetivadaId: true, numero: true },
  })
  if (!doc?.vendaEfetivadaId) return { devolvido: false }

  const marcada = await prisma.vendaEfetivada.updateMany({
    where: { id: doc.vendaEfetivadaId, empresaId, NOT: { statusEntrega: 'CANCELADA' } },
    data: { statusEntrega: 'CANCELADA', motivoReversao: `NF-e nº ${doc.numero} cancelada` },
  })
  if (marcada.count === 0) return { devolvido: false }

  const venda = await prisma.vendaEfetivada.findFirst({
    where: { id: doc.vendaEfetivadaId, empresaId },
    select: { pedidoVendaId: true },
  })
  if (!venda) return { devolvido: false }

  const [itensNota, itensPedido, pedido] = await Promise.all([
    prisma.itemDocumentoFiscal.findMany({
      where: { documentoFiscalId, produtoId: { not: null } },
      select: { produtoId: true, quantidade: true },
    }),
    prisma.itemPedidoVenda.findMany({
      where: { pedidoVendaId: venda.pedidoVendaId },
      select: { id: true, produtoId: true, quantidadeFaturada: true },
    }),
    prisma.pedidoVenda.findFirst({ where: { id: venda.pedidoVendaId, empresaId }, select: { status: true } }),
  ])

  // Só há o que devolver se o pedido usou o controle de saldo (faturamento parcial)
  if (!itensPedido.some((i) => Number(i.quantidadeFaturada) > 0)) return { devolvido: false }

  await prisma.$transaction(async (tx) => {
    for (const nota of itensNota) {
      const candidatos = itensPedido
        .filter((i) => i.produtoId === nota.produtoId)
        .map((i) => ({ id: i.id, faturado: Number(i.quantidadeFaturada) }))
      for (const d of distribuirDevolucao(candidatos, Number(nota.quantidade))) {
        await tx.itemPedidoVenda.update({
          where: { id: d.id },
          data: { quantidadeFaturada: { decrement: d.devolver } },
        })
        const c = candidatos.find((x) => x.id === d.id)!
        c.faturado -= d.devolver
        const orig = itensPedido.find((x) => x.id === d.id)!
        orig.quantidadeFaturada = (Number(orig.quantidadeFaturada) - d.devolver) as any
      }
    }
    if (pedido?.status === 'EFETIVADO') {
      await tx.pedidoVenda.update({ where: { id: venda.pedidoVendaId }, data: { status: 'CONFIRMADO' } })
    }
  })
  return { devolvido: true }
}
