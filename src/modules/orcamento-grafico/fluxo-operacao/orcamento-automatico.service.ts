/**
 * Fluxo "Orçamento primeiro": quando a etapa inicial do Fluxo de Operação do pedido é o Orçamento, o
 * pedido chega ao Orçamento junto com o Pedido/Proposta (sem o Comercial precisar encaminhar).
 *
 *  - `encaminharAutomaticoSeFluxoIniciaNoOrcamento`: chamada na criação do pedido (best-effort). Cria o
 *    orçamento em "A orçar" quando o tipo de embalagem é reconhecido; caso contrário o pedido fica na
 *    lista "aguardando orçamento" para escolher o tipo.
 *  - `listarPedidosAguardandoOrcamento`: pedidos cuja etapa atual é o Orçamento e ainda sem orçamento.
 *  - `iniciarOrcamentoDoPedido`: ação manual do Orçamento (aceita o tipo de embalagem escolhido).
 *
 * empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import { criarOrcamentoDePedidoProposta, type EncaminharResult } from '../pedido-proposta/encaminhar-orcamento.service'
import { FluxoOperacaoError, operacaoDoPedido, type Operacao } from './fluxo-operacao.motor'
import { obterFluxo } from './fluxo-operacao.service'
import { normalizarEtapaAtual, obterContextoFluxo } from './fluxo-pedido.service'

const ESTADOS_ABERTOS = ['NOVO', 'EM_ANALISE']
const LIMITE_LISTA = 200

export interface PedidoAguardandoOrcamento {
  id: string
  numero: number
  clienteNome: string | null
  produtoNome: string | null
  tipoEmbalagem: string | null
  quantidade: number | null
  origem: string
  criadoEm: Date
  /** REPRESENTANTE (ele envia ao cliente) | EMPRESA (o Orçamento envia) | null (não informado). */
  quemEnviaProposta: string | null
}

/** Pedidos (ainda sem orçamento) cuja etapa atual do fluxo é o Orçamento. */
export async function listarPedidosAguardandoOrcamento(empresaId: string): Promise<PedidoAguardandoOrcamento[]> {
  const candidatos = await prisma.pedidoProposta.findMany({
    where: {
      empresaId,
      orcamentoGraficoId: null,
      estado: { in: ESTADOS_ABERTOS },
      OR: [{ etapaFluxo: null }, { etapaFluxo: 'ORCAMENTO' }],
    },
    orderBy: { criadoEm: 'asc' },
    take: LIMITE_LISTA,
    select: {
      id: true, numero: true, clienteNome: true, produtoNome: true, tipoEmbalagem: true, quantidade: true,
      origem: true, criadoEm: true, etapaFluxo: true, quemEnviaProposta: true,
      tipoPedido: true, tipoPedidoDerivado: true, exigeAmostra: true, exigeProva: true,
      situacaoArte: true, alteracaoImpressao: true, solicitaAlteracao: true,
    },
  })
  const fluxos = new Map<Operacao, Awaited<ReturnType<typeof obterFluxo>>>()
  const saida: PedidoAguardandoOrcamento[] = []
  for (const p of candidatos) {
    const op = operacaoDoPedido(p)
    let fluxo = fluxos.get(op)
    if (!fluxo) { fluxo = await obterFluxo(empresaId, op); fluxos.set(op, fluxo) }
    if (normalizarEtapaAtual(fluxo.etapas, p.etapaFluxo) !== 'ORCAMENTO') continue
    saida.push({
      id: p.id, numero: p.numero, clienteNome: p.clienteNome, produtoNome: p.produtoNome,
      tipoEmbalagem: p.tipoEmbalagem, quantidade: p.quantidade, origem: p.origem, criadoEm: p.criadoEm,
      quemEnviaProposta: p.quemEnviaProposta ?? null,
    })
  }
  return saida
}

/** Ação do Orçamento: cria o orçamento (A orçar) do pedido. Só quando a etapa atual do fluxo é o Orçamento. */
export async function iniciarOrcamentoDoPedido(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
  perfil: string | undefined,
  tipoEmbalagemIdOverride?: string,
): Promise<EncaminharResult> {
  if (!(await verificarPermissaoComercial(empresaId, usuarioId, perfil, 'podeCriarOrcamento'))) {
    throw new FluxoOperacaoError(403, 'Sem permissão para iniciar orçamento.', 'SEM_PERMISSAO')
  }
  const ctx = await obterContextoFluxo(empresaId, pedidoId)
  if (ctx.etapaAtual !== 'ORCAMENTO') {
    throw new FluxoOperacaoError(409, 'O fluxo deste pedido não está na etapa Orçamento.', 'FLUXO_FORA_DO_ORCAMENTO')
  }
  return criarOrcamentoDePedidoProposta(empresaId, pedidoId, usuarioId, tipoEmbalagemIdOverride, { aceitarNovo: true })
}

/**
 * Best-effort na criação do pedido: se o fluxo começa no Orçamento, já cria o orçamento em "A orçar".
 * Nunca lança (não pode derrubar a criação do pedido). Retorna true quando criou.
 */
export async function encaminharAutomaticoSeFluxoIniciaNoOrcamento(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
): Promise<boolean> {
  try {
    const ctx = await obterContextoFluxo(empresaId, pedidoId)
    if (ctx.etapaAtual !== 'ORCAMENTO') return false
    await criarOrcamentoDePedidoProposta(empresaId, pedidoId, usuarioId, undefined, { aceitarNovo: true })
    return true
  } catch (e) {
    // Esperado quando o tipo de embalagem não casa: o pedido segue em "aguardando orçamento".
    console.warn('[orcamento-automatico] não encaminhou automaticamente:', (e as Error)?.message)
    return false
  }
}
