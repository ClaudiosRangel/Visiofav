/**
 * Liberar para o PCP (Pedido/Proposta, Comercial). Spec comercial-efetivacao-liberacao-pedido.
 *
 * Liberar para o PCP e efetivar a venda sao acoes DISTINTAS:
 *   - efetivar (efetivacao.service) cria o Pedido de Venda;
 *   - liberar para o PCP GERA AS OPs dos itens do orcamento e destrava a geracao de OP no PCP
 *     (variacoes, reemissao). Sem a liberacao, nenhuma tela gera OP (ver liberacao-pcp-gate.service).
 *
 * So libera quando as fases estao resolvidas:
 *   1. orcamento vinculado aprovado pelo cliente (APROVADO, ou ja efetivado = CONVERTIDO);
 *   2. calculo validado (etapaCalculo VALIDADO);
 *   3. conferencia do calculo concluida (quando a empresa exige);
 *   4. Pre-impressao verificada (faca e arte);
 *   5. amostra aprovada, quando exigida.
 * + perfil Supervisor_Comercial (ADMIN/SUPER_ADMIN/SUPERVISOR) e assinatura com a senha (quando a empresa exige).
 *
 * Isolamento por empresaId EXPLICITO.
 */
import { prisma } from '../../../lib/prisma'
import { PedidoPropostaError } from './pedido-proposta-estado.service'
import {
  LiberacaoError,
  exigeAssinaturaLiberacao,
  validarAssinaturaSetor,
} from '../handoff-comercial/liberar-pedido-pcp.service'
import { liberacaoPermitidaPorAmostra } from '../handoff-comercial/amostra.service'
import { avaliarConferenciaParaEfetivar } from '../handoff-comercial/conferencia-calculo.service'
import { emitirOpEmLote } from '../orcamento-grafico-op.service'
import { itensParaOp } from '../../pcp/versao-producao/versao-producao.service'

const PERFIS_SUPERVISOR = ['ADMIN', 'SUPER_ADMIN', 'SUPERVISOR']
const ENCERRADOS = ['CANCELADO', 'PERDIDO']

export interface FasePendente {
  fase: string
  motivo: string
}

export interface LiberarResult {
  /** Pedido de Venda ligado, quando a venda ja foi efetivada (pode ser null: sao acoes distintas). */
  pedidoVendaId: string | null
  numeroPedido: number | null
  opsEmitidas: Array<{ itemId: string; status: string; numero?: number; motivo?: string }>
  /** Itens do orçamento (a liberação por entrega usa para gravar o vínculo com a OP). */
  itemIds?: string[]
}

export async function liberarPedidoDePedidoProposta(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
  perfil: string | undefined,
  opcoes?: {
    senha?: string
    /** Liberação parcial por entrega: a OP sai só com estas entregas (exige orçamento de um item). */
    liberacao?: { quantidade: number; entregas: Array<{ data: string; quantidade: number }> }
  },
): Promise<LiberarResult> {
  if (!perfil || !PERFIS_SUPERVISOR.includes(perfil)) {
    throw new PedidoPropostaError(403, 'Apenas supervisor/comercial pode liberar o pedido para o PCP.', 'SEM_PERMISSAO_LIBERACAO')
  }

  const rfq = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: {
      id: true, numero: true, estado: true, exigeAmostra: true, orcamentoGraficoId: true,
      liberadoPcpEm: true, preImpressaoVerificadaEm: true,
    },
  })
  if (!rfq) throw new PedidoPropostaError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')
  if (ENCERRADOS.includes(rfq.estado)) {
    throw new PedidoPropostaError(409, 'O pedido está encerrado (perdido ou cancelado).', 'PEDIDO_ENCERRADO')
  }
  if (rfq.liberadoPcpEm) {
    throw new PedidoPropostaError(409, 'Este pedido já foi liberado para o PCP.', 'JA_LIBERADO')
  }

  const pendentes: FasePendente[] = []

  let orcamento: { id: string; status: string; etapaCalculo: string | null; pedidoVendaId: string | null } | null = null
  if (!rfq.orcamentoGraficoId) {
    pendentes.push({ fase: 'ORCAMENTO', motivo: 'Pedido ainda não foi encaminhado ao orçamento.' })
  } else {
    orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id: rfq.orcamentoGraficoId, empresaId },
      select: { id: true, status: true, etapaCalculo: true, pedidoVendaId: true },
    })
    if (!orcamento) {
      pendentes.push({ fase: 'ORCAMENTO', motivo: 'Orçamento vinculado não encontrado.' })
    } else if (orcamento.status !== 'APROVADO' && orcamento.status !== 'CONVERTIDO') {
      pendentes.push({ fase: 'ACEITE_CLIENTE', motivo: 'O cliente ainda não aprovou o orçamento.' })
    }
  }

  if (orcamento && orcamento.etapaCalculo && orcamento.etapaCalculo !== 'VALIDADO') {
    pendentes.push({ fase: 'CALCULO', motivo: 'O cálculo do orçamento ainda não foi validado (assinado).' })
  }

  if (orcamento) {
    const conf = await avaliarConferenciaParaEfetivar(empresaId, orcamento.id)
    if (!conf.liberada) pendentes.push({ fase: 'CONFERENCIA_CALCULO', motivo: conf.motivo ?? 'Cálculo ainda não conferido.' })
  }

  if (!rfq.preImpressaoVerificadaEm) {
    pendentes.push({ fase: 'PRE_IMPRESSAO', motivo: 'A Pré-impressão ainda não verificou a faca e a arte.' })
  }

  if (rfq.exigeAmostra && rfq.orcamentoGraficoId) {
    const amostra = await liberacaoPermitidaPorAmostra(empresaId, {
      id: rfq.orcamentoGraficoId,
      exigeAmostra: true,
      orcamentoOrigemId: rfq.orcamentoGraficoId,
    })
    if (!amostra.permitido) {
      throw new PedidoPropostaError(409, amostra.motivo || 'Amostra pendente.', 'AMOSTRA_PENDENTE')
    }
  }

  if (pendentes.length > 0) {
    const err = new PedidoPropostaError(409, 'Há fases pendentes para liberar o pedido para o PCP.', 'FASES_PENDENTES') as PedidoPropostaError & {
      fasesPendentes?: FasePendente[]
    }
    err.fasesPendentes = pendentes
    throw err
  }

  // Assinatura do setor (senha do proprio usuario), quando a empresa exige.
  let assinadoPor: string | null = null
  if (await exigeAssinaturaLiberacao(empresaId)) {
    try {
      assinadoPor = await validarAssinaturaSetor(empresaId, usuarioId, opcoes?.senha)
    } catch (e) {
      if (e instanceof LiberacaoError) throw new PedidoPropostaError(e.statusCode, e.message, e.code ?? 'ASSINATURA_INVALIDA')
      throw e
    }
  }

  // Marca a liberacao (condicional: evita liberacao dupla em cliques simultaneos).
  const marcado = await prisma.pedidoProposta.updateMany({
    where: { id: rfq.id, empresaId, liberadoPcpEm: null },
    data: { liberadoPcpEm: new Date(), liberadoPcpPorId: usuarioId } as never,
  })
  if (marcado.count === 0) {
    throw new PedidoPropostaError(409, 'Este pedido já foi liberado para o PCP.', 'JA_LIBERADO')
  }
  // Liberado com o cliente aprovado: as etapas de Comercial/Pré-impressão ainda abertas ficam concluídas.
  await prisma.pedidoProposta.updateMany({
    where: { id: rfq.id, empresaId, OR: [{ etapaFluxo: null }, { etapaFluxo: { in: ['COMERCIAL', 'ORCAMENTO', 'PRE_IMPRESSAO'] } }] },
    data: { etapaFluxo: 'OP_PCP' } as never,
  })

  // Gera as OPs dos itens do orcamento (idempotente por item: OP existente nao e duplicada).
  const itens = await prisma.itemOrcamentoGrafico.findMany({
    where: { orcamentoId: orcamento!.id, empresaId },
    orderBy: { sequencia: 'asc' },
    select: { id: true },
  })
  if (opcoes?.liberacao && itens.length > 1) {
    // Desfaz a marcação: a liberação parcial não pode ser aplicada a vários itens.
    await prisma.pedidoProposta.updateMany({ where: { id: rfq.id, empresaId }, data: { liberadoPcpEm: null, liberadoPcpPorId: null } as never })
    throw new PedidoPropostaError(400, 'A liberação de parte das entregas só vale para orçamento de um item. Libere toda a programação.', 'PARCIAL_VARIOS_ITENS')
  }
  // Item com versão de produção (modo produção): a OP sai da versão, não do item aprovado.
  const idsOp = await itensParaOp(empresaId, rfq.id, itens.map((i) => i.id))
  const r = itens.length
    ? await emitirOpEmLote(idsOp, opcoes?.liberacao ? { liberacao: opcoes.liberacao } : {}, usuarioId, empresaId)
    : []
  const opsEmitidas = r.map((x) => ({ itemId: x.itemId, status: x.status, numero: x.numero, motivo: x.motivo }))

  const ok = opsEmitidas.filter((o) => o.status === 'ok').map((o) => o.numero)
  await prisma.logPedidoProposta.create({
    data: {
      pedidoPropostaId: rfq.id,
      empresaId,
      estadoAnterior: rfq.estado,
      estadoNovo: rfq.estado,
      usuarioId,
      tipoEvento: 'LIBERADO_PCP',
      origem: `usuario:${usuarioId}`,
      motivo: `Liberado para o PCP${assinadoPor ? ` (assinado por ${assinadoPor})` : ''}. OP(s): ${ok.length ? ok.join(', ') : 'nenhuma emitida'}.`,
      dados: { opsEmitidas } as never,
    } as never,
  })

  const pv = orcamento!.pedidoVendaId
    ? await prisma.pedidoVenda.findFirst({ where: { id: orcamento!.pedidoVendaId, empresaId }, select: { id: true, numero: true } })
    : null

  return { pedidoVendaId: pv?.id ?? null, numeroPedido: pv?.numero ?? null, opsEmitidas, itemIds: idsOp }
}

/** Expõe a lista de fases pendentes p/ a rota montar o corpo do 409. */
export { PERFIS_SUPERVISOR }
