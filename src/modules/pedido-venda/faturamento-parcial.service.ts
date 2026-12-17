/**
 * Serviço de Faturamento Parcial (Backorder)
 *
 * Processa faturamento parcial ou total de um pedido CONFIRMADO: emite a NF-e
 * só dos itens/quantidades escolhidos e consome o saldo do pedido.
 *
 * Ordem (corrigida em 12/2026):
 * 1. Valida pedido, saldo e certificado (sem gravar nada).
 * 2. Emite a NF-e FORA de transação do banco (a SEFAZ pode demorar mais que o
 *    timeout de transação do Prisma, e uma nota autorizada não pode ser
 *    desfeita por rollback).
 * 3. Rejeitada → 422, nada consumido. Homologação → nota de teste, nada
 *    consumido (igual ao /vendas/efetivar).
 * 4. Autorizada/contingência → transação curta: cria a venda, vincula a nota,
 *    consome o saldo (revalidando) e fecha o pedido quando tudo foi faturado.
 * 5. Fora da transação: título + estoque + comissão pelo ponto único.
 *
 * O cancelamento da nota devolve o saldo (`saldo-faturado.service.ts`).
 */

import { prisma } from '../../lib/prisma'
import { vendaFiscalService } from '../fiscal/integracao/venda-fiscal.service'
import { ErroFiscal } from '../fiscal/erros'
import { variantesCnpj } from '../fiscal/certificado/certificado.service'
import { calcularValorTotalItem } from './pedido-calculo.service'
import { amarrarPosAutorizacaoNfe } from '../financeiro/gerar-titulo-de-documento.service'

// === Tipos ===

export interface ItemFaturamento {
  itemId: string
  quantidade: number
}

export interface ResultadoFaturamento {
  vendaEfetivada: any
  documentoFiscalId?: string
  chaveAcesso?: string
  protocolo?: string
  statusPedido: string
  homologacao?: boolean
  contingencia?: boolean
}

const erro = (statusCode: number, message: string, body?: Record<string, unknown>) =>
  Object.assign(new Error(message), { statusCode, body: { message, ...(body ?? {}) } })

/** Saldo a faturar de um item (função pura, exportada p/ teste). */
export function saldoDoItem(item: { quantidade: unknown; quantidadeFaturada: unknown }): number {
  return Number(item.quantidade) - Number(item.quantidadeFaturada ?? 0)
}

// === Serviço ===

export class FaturamentoParcialService {
  async processar(
    empresaId: string,
    pedidoId: string,
    itensFaturamento: ItemFaturamento[],
  ): Promise<ResultadoFaturamento> {
    if (!itensFaturamento.length) throw erro(400, 'Informe ao menos um item para faturar')

    // 1. Pedido + validações (sem gravar)
    const pedido = await prisma.pedidoVenda.findFirst({
      where: { id: pedidoId, empresaId },
      include: {
        itens: {
          include: {
            produto: {
              select: { id: true, nome: true, codigo: true, ncm: true, unidade: true, cfopEstadual: true, cfopInterest: true },
            },
          },
        },
        transportadora: true,
      },
    })
    if (!pedido) throw erro(404, 'Pedido não encontrado')
    if (pedido.status !== 'CONFIRMADO') {
      throw erro(422, 'Apenas pedidos CONFIRMADO podem ser faturados', { statusAtual: pedido.status })
    }

    const itensMap = new Map(pedido.itens.map((i) => [i.id, i]))
    const vistos = new Set<string>()
    for (const itemFat of itensFaturamento) {
      const itemPedido = itensMap.get(itemFat.itemId)
      if (!itemPedido) throw erro(422, 'Item não encontrado no pedido', { item: itemFat.itemId })
      if (vistos.has(itemFat.itemId)) throw erro(400, 'Item repetido na lista de faturamento', { item: itemFat.itemId })
      vistos.add(itemFat.itemId)
      if (!(itemFat.quantidade > 0)) throw erro(400, 'Quantidade deve ser maior que zero', { item: itemPedido.id })
      const saldoDisponivel = saldoDoItem(itemPedido)
      if (itemFat.quantidade > saldoDisponivel + 1e-9) {
        throw erro(422, 'Quantidade solicitada excede saldo disponível do item', {
          item: itemPedido.id,
          produtoNome: itemPedido.produto.nome,
          saldoDisponivel,
          quantidadeSolicitada: itemFat.quantidade,
        })
      }
    }

    const empresa = await prisma.empresa.findUnique({
      where: { id: empresaId },
      select: { cnpj: true, ambienteNFe: true },
    })
    if (!empresa) throw erro(404, 'Empresa não encontrada')
    const certificado = await prisma.certificadoDigital.findFirst({
      where: { empresaId, cnpj: { in: variantesCnpj(empresa.cnpj) }, ativo: true, validoAte: { gt: new Date() } },
      select: { id: true },
    })
    if (!certificado) {
      throw erro(422, 'Emissão fiscal requer certificado digital configurado. Cadastre um certificado A1 válido para a empresa.')
    }

    // Valores proporcionais (frete/seguro/outras rateados pela quantidade)
    let valorTotalVenda = 0
    const itensParaNFe = itensFaturamento.map((itemFat) => {
      const itemPedido = itensMap.get(itemFat.itemId)!
      const proporcao = itemFat.quantidade / Number(itemPedido.quantidade)
      const frete = Number(itemPedido.frete) * proporcao
      const seguro = Number(itemPedido.seguro) * proporcao
      const outrasDespesas = Number(itemPedido.outrasDespesas) * proporcao
      const valorItem = calcularValorTotalItem({
        precoFinal: Number(itemPedido.precoFinal),
        quantidade: itemFat.quantidade,
        frete,
        seguro,
        outrasDespesas,
      })
      valorTotalVenda += valorItem
      return {
        produtoId: itemPedido.produtoId,
        quantidade: itemFat.quantidade,
        precoFinal: Number(itemPedido.precoFinal),
        valorTotal: valorItem,
        frete: Math.round(frete * 100) / 100,
        seguro: Math.round(seguro * 100) / 100,
        outrasDespesas: Math.round(outrasDespesas * 100) / 100,
        unidade: itemPedido.unidade,
        produto: itemPedido.produto,
      }
    })
    valorTotalVenda = Math.round(valorTotalVenda * 100) / 100

    // 2. Emissão FORA da transação
    let resultadoNFe: Awaited<ReturnType<typeof vendaFiscalService.emitirParaVenda>>
    try {
      resultadoNFe = await vendaFiscalService.emitirParaVenda({
        empresaId,
        pedidoVenda: {
          id: pedido.id,
          numero: pedido.numero,
          clienteId: pedido.clienteId,
          valorTotal: valorTotalVenda,
          modalidadeFrete: pedido.modalidadeFrete,
          observacaoNota: pedido.observacaoNota,
          numeroPedidoCliente: pedido.numeroPedidoCliente,
          enderecoEntrega: pedido.enderecoEntrega,
          transportadora: pedido.transportadora,
          itens: itensParaNFe,
        } as any,
      })
    } catch (e) {
      if (e instanceof ErroFiscal) throw erro(422, e.message, { codigo: (e as any).codigo })
      throw e
    }

    // 3. Rejeição e homologação não consomem saldo
    if (resultadoNFe.status === 'REJEITADO') {
      throw erro(
        422,
        `NF-e rejeitada pela SEFAZ${resultadoNFe.codigoRejeicao ? ` (${resultadoNFe.codigoRejeicao})` : ''}${resultadoNFe.motivoRejeicao ? `: ${resultadoNFe.motivoRejeicao}` : ''}`,
        { cStat: resultadoNFe.codigoRejeicao, xMotivo: resultadoNFe.motivoRejeicao },
      )
    }
    const contingencia = (resultadoNFe as any).contingencia === true || resultadoNFe.status === 'CONTINGENCIA'
    if (Number(empresa.ambienteNFe) === 2) {
      return {
        vendaEfetivada: null,
        documentoFiscalId: resultadoNFe.documentoFiscalId,
        chaveAcesso: resultadoNFe.chaveAcesso,
        protocolo: resultadoNFe.protocolo,
        statusPedido: pedido.status,
        homologacao: true,
        contingencia,
      }
    }

    // 4. Transação curta: venda + vínculo + saldo
    const resultado = await prisma.$transaction(async (tx) => {
      const vendaEfetivada = await tx.vendaEfetivada.create({
        data: { empresaId, pedidoVendaId: pedidoId, valorTotal: valorTotalVenda, statusEntrega: 'PENDENTE' },
      })
      if (resultadoNFe.documentoFiscalId) {
        await tx.documentoFiscal.update({
          where: { id: resultadoNFe.documentoFiscalId },
          data: { vendaEfetivadaId: vendaEfetivada.id },
        })
      }
      for (const itemFat of itensFaturamento) {
        await tx.itemPedidoVenda.update({
          where: { id: itemFat.itemId },
          data: { quantidadeFaturada: { increment: itemFat.quantidade } },
        })
      }
      const itensAtualizados = await tx.itemPedidoVenda.findMany({ where: { pedidoVendaId: pedidoId } })
      const todosFaturados = itensAtualizados.every((i) => Number(i.quantidadeFaturada) >= Number(i.quantidade) - 1e-9)
      let statusFinal = 'CONFIRMADO'
      if (todosFaturados) {
        statusFinal = 'EFETIVADO'
        await tx.pedidoVenda.update({ where: { id: pedidoId }, data: { status: 'EFETIVADO' } })
      }
      return {
        vendaEfetivada,
        documentoFiscalId: resultadoNFe.documentoFiscalId,
        chaveAcesso: resultadoNFe.chaveAcesso,
        protocolo: resultadoNFe.protocolo,
        statusPedido: statusFinal,
        contingencia,
      }
    })

    // 5. Ponto único pós-autorização (contingência amarra ao autorizar)
    if (resultado.documentoFiscalId && !contingencia) {
      await amarrarPosAutorizacaoNfe(prisma, resultado.documentoFiscalId)
    }
    return resultado
  }
}

export const faturamentoParcialService = new FaturamentoParcialService()
