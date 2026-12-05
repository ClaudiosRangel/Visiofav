/**
 * Motor PURO do acompanhamento do Portal do Representante (reunião 02/02/2026).
 * Sem Prisma/IO. Deriva, de dados já existentes, o workflow de uma solicitação
 * (cálculo → validação → comercial → pré-impressão → cliente → pedido → produção) e as estatísticas.
 *
 * REGRA DE SEGURANÇA: o representante só vê o VALOR DE VENDA. Nenhum custo/margem entra aqui.
 */

export type EstagioChave =
  | 'SOLICITADA' | 'CALCULO' | 'VALIDACAO' | 'COMERCIAL' | 'PRE_IMPRESSAO'
  | 'CLIENTE' | 'PEDIDO' | 'PRODUCAO' | 'CONCLUIDO'

export const ROTULO_ESTAGIO: Record<EstagioChave, string> = {
  SOLICITADA: 'Solicitação enviada',
  CALCULO: 'Orçamento em cálculo',
  VALIDACAO: 'Aguardando aprovação do cálculo',
  COMERCIAL: 'No Comercial',
  PRE_IMPRESSAO: 'Pré-impressão',
  CLIENTE: 'Aguardando o cliente',
  PEDIDO: 'Pedido gerado',
  PRODUCAO: 'Em produção',
  CONCLUIDO: 'Produção concluída',
}

const ORDEM: EstagioChave[] = ['SOLICITADA', 'CALCULO', 'VALIDACAO', 'COMERCIAL', 'PRE_IMPRESSAO', 'CLIENTE', 'PEDIDO', 'PRODUCAO', 'CONCLUIDO']

export type Desfecho = 'EM_ANDAMENTO' | 'APROVADO' | 'REJEITADO' | 'CANCELADO'
export type SituacaoEstagio = 'CONCLUIDO' | 'ATUAL' | 'PENDENTE' | 'ENCERRADO'

export interface EntradaFluxo {
  solicitacaoStatus: string
  solicitacaoMotivoRecusa?: string | null
  orcamento?: {
    status: string
    etapaCalculo: string | null
    motivoRecusa?: string | null
    /** Valor de VENDA (nunca custo). */
    valor: number | null
  } | null
  pedido?: { situacaoInterna: string | null; estado: string | null; motivo?: string | null; etapaFluxo: string | null } | null
  /** true se o pedido passa pela Pré-impressão (Mostruário/Alteração ou já tem etapa em andamento). */
  passaPorPreImpressao: boolean
  preImpressao?: Array<{ etapa: string; status: string; relevante: boolean }> | null
  producao?: { temPedidoVenda: boolean; totalOps: number; opsConcluidas: number } | null
}

export interface EstagioView { chave: EstagioChave; rotulo: string; situacao: SituacaoEstagio }
export interface FluxoView {
  estagios: EstagioView[]
  etapaAtual: { chave: EstagioChave; rotulo: string }
  desfecho: Desfecho
  motivo: string | null
  /** Valor de venda exibido ao representante (só após o cálculo validado). */
  valor: number | null
  preImpressao: Array<{ etapa: string; status: string }> | null
}

const SIT_APROVADA = new Set(['APROVADO', 'EM_PRODUCAO', 'FATURADO'])
const SIT_CLIENTE = new Set(['PROPOSTA_ENVIADA_AGUARDA_CLIENTE', 'APROVACAO_ARTE_PENDENTE', 'PROVA_PENDENTE'])
const STATUS_SOL_APROVADA = new Set(['APROVADA', 'CONVERTIDA', 'LIBERADA_PEDIDO'])
const CALCULO_ABERTO = new Set(['AGUARDANDO', 'EM_CALCULO'])

export function desfechoDe(e: EntradaFluxo): { desfecho: Desfecho; motivo: string | null } {
  const sit = e.pedido?.situacaoInterna ?? null
  const orc = e.orcamento
  if (e.solicitacaoStatus === 'CANCELADA' || sit === 'CANCELADO' || e.pedido?.estado === 'CANCELADO') {
    return { desfecho: 'CANCELADO', motivo: e.pedido?.motivo?.trim() || null }
  }
  const rejeitado =
    e.solicitacaoStatus === 'RECUSADA' || sit === 'PERDIDO' || e.pedido?.estado === 'PERDIDO' || orc?.status === 'RECUSADO'
  if (rejeitado) {
    const motivo = e.solicitacaoMotivoRecusa?.trim() || orc?.motivoRecusa?.trim() || e.pedido?.motivo?.trim() || null
    return { desfecho: 'REJEITADO', motivo }
  }
  if (STATUS_SOL_APROVADA.has(e.solicitacaoStatus) || orc?.status === 'APROVADO' || (sit && SIT_APROVADA.has(sit))) {
    return { desfecho: 'APROVADO', motivo: null }
  }
  return { desfecho: 'EM_ANDAMENTO', motivo: null }
}

function estagioAtual(e: EntradaFluxo, desfecho: Desfecho): EstagioChave {
  const p = e.producao
  if (p?.temPedidoVenda) {
    if (p.totalOps > 0 && p.opsConcluidas >= p.totalOps) return 'CONCLUIDO'
    if (p.totalOps > 0) return 'PRODUCAO'
    return 'PEDIDO'
  }
  if (desfecho === 'APROVADO') return 'PEDIDO'
  const sit = e.pedido?.situacaoInterna ?? null
  const orc = e.orcamento
  if (orc?.status === 'ENVIADO' || (sit && SIT_CLIENTE.has(sit))) return 'CLIENTE'
  if (e.passaPorPreImpressao && e.pedido?.etapaFluxo === 'PRE_IMPRESSAO') return 'PRE_IMPRESSAO'
  if (orc) {
    if (orc.etapaCalculo && CALCULO_ABERTO.has(orc.etapaCalculo)) return 'CALCULO'
    if (orc.etapaCalculo === 'VALIDAR') return 'VALIDACAO'
    return 'COMERCIAL'
  }
  return e.solicitacaoStatus === 'EM_ORCAMENTO' ? 'CALCULO' : 'SOLICITADA'
}

/** Valor de venda só aparece depois de o cálculo ser validado (nunca um número ainda em cálculo). */
export function valorVisivel(e: EntradaFluxo): number | null {
  const orc = e.orcamento
  if (!orc || !(Number(orc.valor ?? 0) > 0)) return null
  if (orc.etapaCalculo && (CALCULO_ABERTO.has(orc.etapaCalculo) || orc.etapaCalculo === 'VALIDAR')) return null
  return Number(orc.valor)
}

export function calcularFluxo(e: EntradaFluxo): FluxoView {
  const { desfecho, motivo } = desfechoDe(e)
  const atual = estagioAtual(e, desfecho)
  const iAtual = ORDEM.indexOf(atual)
  const estagios: EstagioView[] = ORDEM
    .filter((c) => c !== 'PRE_IMPRESSAO' || e.passaPorPreImpressao)
    .map((chave) => {
      const i = ORDEM.indexOf(chave)
      let situacao: SituacaoEstagio = i < iAtual ? 'CONCLUIDO' : i === iAtual ? 'ATUAL' : 'PENDENTE'
      if (i === iAtual && (desfecho === 'REJEITADO' || desfecho === 'CANCELADO')) situacao = 'ENCERRADO'
      if (chave === 'CONCLUIDO' && i === iAtual) situacao = 'CONCLUIDO'
      return { chave, rotulo: ROTULO_ESTAGIO[chave], situacao }
    })
  return {
    estagios,
    etapaAtual: { chave: atual, rotulo: ROTULO_ESTAGIO[atual] },
    desfecho,
    motivo,
    valor: valorVisivel(e),
    preImpressao: e.passaPorPreImpressao && e.preImpressao ? e.preImpressao.filter((x) => x.relevante).map(({ etapa, status }) => ({ etapa, status })) : null,
  }
}

// ── Estatísticas ─────────────────────────────────────────────────────────────

export interface LinhaEstatistica {
  desfecho: Desfecho
  valor: number | null
  /** A proposta chegou a ser enviada ao cliente (ou já foi decidida). */
  enviada: boolean
  motivo: string | null
}

export interface Estatisticas {
  total: number
  enviados: number
  emAndamento: number
  aprovados: number
  rejeitados: number
  cancelados: number
  valorOrcado: number
  valorAprovado: number
  valorRejeitado: number
  /** aprovados / (aprovados + rejeitados), 0..100; null sem decididos. */
  taxaConversao: number | null
  motivos: Array<{ motivo: string; quantidade: number }>
}

function normMotivo(m: string): string {
  return m.trim().replace(/\s+/g, ' ')
}

export function calcularEstatisticas(linhas: LinhaEstatistica[]): Estatisticas {
  const r: Estatisticas = {
    total: linhas.length, enviados: 0, emAndamento: 0, aprovados: 0, rejeitados: 0, cancelados: 0,
    valorOrcado: 0, valorAprovado: 0, valorRejeitado: 0, taxaConversao: null, motivos: [],
  }
  const motivos = new Map<string, { motivo: string; quantidade: number }>()
  for (const l of linhas) {
    const v = Number(l.valor ?? 0) || 0
    if (l.enviada) r.enviados += 1
    r.valorOrcado += v
    if (l.desfecho === 'EM_ANDAMENTO') r.emAndamento += 1
    else if (l.desfecho === 'APROVADO') { r.aprovados += 1; r.valorAprovado += v }
    else if (l.desfecho === 'CANCELADO') r.cancelados += 1
    else {
      r.rejeitados += 1; r.valorRejeitado += v
      const texto = l.motivo ? normMotivo(l.motivo) : 'Sem motivo informado'
      const chave = texto.toLowerCase()
      const cur = motivos.get(chave) ?? { motivo: texto, quantidade: 0 }
      cur.quantidade += 1
      motivos.set(chave, cur)
    }
  }
  const decididos = r.aprovados + r.rejeitados
  r.taxaConversao = decididos > 0 ? Math.round((r.aprovados / decididos) * 1000) / 10 : null
  r.motivos = [...motivos.values()].sort((a, b) => b.quantidade - a.quantidade).slice(0, 10)
  return r
}
