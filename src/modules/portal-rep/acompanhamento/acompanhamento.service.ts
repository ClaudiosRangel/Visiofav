/**
 * Acompanhamento do Portal do Representante: workflow de cada solicitação e estatísticas.
 * Filtra SEMPRE por empresaId + vendedorId do token. Só expõe valor de venda (sem custo/margem).
 * Cadeia: Solicitação → PedidoProposta (id da solicitação nas observações) → OrcamentoGrafico →
 * PedidoVenda (orcamentoOrigemId) → OrdemProducao.
 */
import { prisma } from '../../../lib/prisma'
import type { PortalRepUser } from '../auth/portal-rep-auth.middleware'
import { operacaoDoPedido } from '../../orcamento-grafico/fluxo-operacao/fluxo-operacao.motor'
import {
  calcularEstatisticas, calcularFluxo, type EntradaFluxo, type FluxoView, type LinhaEstatistica,
} from './acompanhamento.motor'

export interface ItemAcompanhamento {
  id: string
  criadoEm: Date
  clienteNome: string | null
  descricao: string | null
  quantidade: number | null
  numeroOrcamento: number | null
  numeroPedidoProposta: number | null
  pedidoVendaId: string | null
  fluxo: FluxoView
}

interface Filtros { de?: Date; ate?: Date; limite?: number }

const LIMITE_PADRAO = 300

async function montar(user: PortalRepUser, filtros: Filtros) {
  const { empresaId, vendedorId } = user
  const where: Record<string, unknown> = { empresaId, vendedorId }
  if (filtros.de || filtros.ate) {
    where.criadoEm = { ...(filtros.de ? { gte: filtros.de } : {}), ...(filtros.ate ? { lte: filtros.ate } : {}) }
  }
  const sols = await prisma.solicitacaoOrcamentoRep.findMany({
    where: where as never,
    orderBy: { criadoEm: 'desc' },
    take: Math.min(filtros.limite ?? LIMITE_PADRAO, 500),
  })
  if (sols.length === 0) return []

  // Pedido/Proposta espelhado: o id da solicitação fica nas observações.
  const pedidos = new Map<string, any>()
  for (let i = 0; i < sols.length; i += 40) {
    const parte = sols.slice(i, i + 40)
    const achados = await prisma.pedidoProposta.findMany({
      where: { empresaId, OR: parte.map((s) => ({ observacoes: { contains: s.id } })) },
      select: {
        id: true, numero: true, observacoes: true, situacaoInterna: true, estado: true, motivo: true, etapaFluxo: true,
        orcamentoGraficoId: true, tipoPedido: true, tipoPedidoDerivado: true, exigeAmostra: true, exigeProva: true,
        situacaoArte: true, alteracaoImpressao: true, solicitaAlteracao: true, clienteNome: true,
      },
    })
    for (const p of achados) {
      const s = parte.find((x) => p.observacoes?.includes(x.id))
      if (s) pedidos.set(s.id, p)
    }
  }

  const orcIds = [...new Set(sols.map((s) => s.orcamentoGraficoId ?? pedidos.get(s.id)?.orcamentoGraficoId).filter(Boolean) as string[])]
  const orcs = orcIds.length
    ? await prisma.orcamentoGrafico.findMany({
        where: { empresaId, id: { in: orcIds } },
        select: { id: true, numero: true, status: true, etapaCalculo: true, motivoRecusa: true, valorTotalConsolidado: true, precoVenda: true },
      })
    : []
  const orcPorId = new Map(orcs.map((o) => [o.id, o]))

  const pvs = orcIds.length
    ? await prisma.pedidoVenda.findMany({ where: { empresaId, orcamentoOrigemId: { in: orcIds } }, select: { id: true, orcamentoOrigemId: true } })
    : []
  const pvPorOrc = new Map(pvs.map((p) => [p.orcamentoOrigemId as string, p.id]))
  const ops = pvs.length
    ? await prisma.ordemProducao.findMany({
        where: { empresaId, pedidoVendaId: { in: pvs.map((p) => p.id) }, status: { not: 'CANCELADA' } },
        select: { pedidoVendaId: true, status: true },
      })
    : []

  const pedidoIds = [...pedidos.values()].map((p) => p.id)
  const etapas = pedidoIds.length
    ? await prisma.etapaPreImpressao.findMany({
        where: { empresaId, pedidoPropostaId: { in: pedidoIds } },
        select: { pedidoPropostaId: true, etapa: true, status: true },
      })
    : []

  return sols.map((s) => {
    const ped = pedidos.get(s.id) ?? null
    const orcId = s.orcamentoGraficoId ?? ped?.orcamentoGraficoId ?? null
    const orc = orcId ? orcPorId.get(orcId) ?? null : null
    const pvId = orcId ? pvPorOrc.get(orcId) ?? null : null
    const opsDoPv = pvId ? ops.filter((o) => o.pedidoVendaId === pvId) : []
    const etapasPed = ped ? etapas.filter((e) => e.pedidoPropostaId === ped.id) : []
    const operacao = ped ? operacaoDoPedido(ped) : 'NOVO'
    const algumaIniciada = etapasPed.some((e) => e.status !== 'PENDENTE')
    const relevantes = new Set(['ARTE', 'PADRAO', 'FICHA_TECNICA', 'MOCKUP'])
    const entrada: EntradaFluxo = {
      solicitacaoStatus: s.status,
      solicitacaoMotivoRecusa: s.motivoRecusa,
      orcamento: orc
        ? {
            status: orc.status, etapaCalculo: orc.etapaCalculo, motivoRecusa: orc.motivoRecusa,
            valor: Number(orc.valorTotalConsolidado ?? orc.precoVenda ?? 0) || null,
          }
        : null,
      pedido: ped ? { situacaoInterna: ped.situacaoInterna, estado: ped.estado, motivo: ped.motivo, etapaFluxo: ped.etapaFluxo } : null,
      passaPorPreImpressao: operacao === 'MOSTRUARIO' || operacao === 'ALTERACAO' || algumaIniciada || ped?.etapaFluxo === 'PRE_IMPRESSAO',
      preImpressao: etapasPed.map((e) => ({ etapa: e.etapa, status: e.status, relevante: relevantes.has(e.etapa) })),
      producao: pvId ? { temPedidoVenda: true, totalOps: opsDoPv.length, opsConcluidas: opsDoPv.filter((o) => o.status === 'CONCLUIDA').length } : null,
    }
    return { sol: s, ped, orc, pvId, entrada, fluxo: calcularFluxo(entrada) }
  })
}

export async function listarAcompanhamento(user: PortalRepUser, filtros: Filtros = {}): Promise<ItemAcompanhamento[]> {
  const linhas = await montar(user, filtros)
  return linhas.map(({ sol, ped, orc, pvId, fluxo }) => ({
    id: sol.id,
    criadoEm: sol.criadoEm,
    clienteNome: (sol as any).clienteNome ?? ped?.clienteNome ?? null,
    descricao: (sol as any).tipoEmbalagem ?? null,
    quantidade: (sol as any).quantidade ?? null,
    numeroOrcamento: orc?.numero ?? null,
    numeroPedidoProposta: ped?.numero ?? null,
    pedidoVendaId: pvId,
    fluxo,
  }))
}

export async function estatisticasAcompanhamento(user: PortalRepUser, filtros: Filtros = {}) {
  const linhas = await montar(user, filtros)
  const dados: LinhaEstatistica[] = linhas.map(({ entrada, fluxo }) => ({
    desfecho: fluxo.desfecho,
    valor: fluxo.valor ?? (Number(entrada.orcamento?.valor ?? 0) > 0 && fluxo.desfecho !== 'EM_ANDAMENTO' ? Number(entrada.orcamento?.valor) : null),
    enviada: entrada.orcamento?.status === 'ENVIADO' || fluxo.desfecho === 'APROVADO' || fluxo.desfecho === 'REJEITADO',
    motivo: fluxo.motivo,
  }))
  return calcularEstatisticas(dados)
}
