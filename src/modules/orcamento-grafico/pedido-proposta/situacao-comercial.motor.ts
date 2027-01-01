/**
 * Situação comercial do pedido, em palavras do dia a dia (lista e cabeçalho do Pedido/Proposta). Função PURA.
 *
 * Segue o andamento real: Recebido → Em pré-impressão → Em orçamento → Envio de proposta → Proposta enviada →
 * Aprovado pelo cliente / Rejeitado → Conferindo cálculo → Cálculo conferido → Produzindo → Faturando → Faturado.
 * Cancelado e perdido valem sobre todo o resto.
 *
 * "Produzindo" só vale com OP gerada: liberar para o PCP sem OP ainda mantém a última etapa comercial
 * (aprovado / cálculo conferido), porque nada está sendo produzido.
 */
export type CodigoSituacaoComercial =
  | 'RECEBIDO' | 'EM_PRE_IMPRESSAO' | 'EM_ORCAMENTO' | 'ENVIO_PROPOSTA' | 'PROPOSTA_ENVIADA'
  | 'APROVADO' | 'REJEITADO' | 'CONFERINDO_CALCULO' | 'CALCULO_CONFERIDO'
  | 'PRODUZINDO' | 'FATURANDO' | 'FATURADO' | 'PERDIDO' | 'CANCELADO'

export const ROTULO_SITUACAO_COMERCIAL: Record<CodigoSituacaoComercial, string> = {
  RECEBIDO: 'Recebido',
  EM_PRE_IMPRESSAO: 'Em pré-impressão',
  EM_ORCAMENTO: 'Em orçamento',
  ENVIO_PROPOSTA: 'Envio de proposta',
  PROPOSTA_ENVIADA: 'Proposta enviada',
  APROVADO: 'Aprovado pelo cliente',
  REJEITADO: 'Rejeitado pelo cliente',
  CONFERINDO_CALCULO: 'Conferindo cálculo',
  CALCULO_CONFERIDO: 'Cálculo conferido',
  PRODUZINDO: 'Produzindo',
  FATURANDO: 'Faturando',
  FATURADO: 'Faturado',
  PERDIDO: 'Perdido',
  CANCELADO: 'Cancelado',
}

export const COR_SITUACAO_COMERCIAL: Record<CodigoSituacaoComercial, string> = {
  RECEBIDO: 'gray', EM_PRE_IMPRESSAO: 'blue', EM_ORCAMENTO: 'cyan', ENVIO_PROPOSTA: 'yellow', PROPOSTA_ENVIADA: 'grape',
  APROVADO: 'teal', REJEITADO: 'red', CONFERINDO_CALCULO: 'orange', CALCULO_CONFERIDO: 'lime',
  PRODUZINDO: 'indigo', FATURANDO: 'violet', FATURADO: 'green', PERDIDO: 'red', CANCELADO: 'dark',
}

export interface EntradaSituacaoComercial {
  estado: string
  statusMacro?: string | null
  orcamentoGraficoId?: string | null
  orcamentoConcluidoEm?: Date | string | null
  orcamentoStatus?: string | null
  /** situacaoParaExibir da conferência: EM_CONFERENCIA (inclui invalidada) | CONCLUIDA | null. */
  conferencia?: 'EM_CONFERENCIA' | 'CONCLUIDA' | null
  liberadoPcpEm?: Date | string | null
  /** Há OP (não cancelada) gerada para o pedido. Ausente = considera que há (compatibilidade). */
  temOp?: boolean
  /** Há liberação de entrega para o Faturamento. */
  faturamentoLiberado?: boolean
  /** Status do Pedido de Venda ligado (EFETIVADO = faturado em Vendas). */
  pedidoVendaStatus?: string | null
}

export function situacaoComercial(e: EntradaSituacaoComercial): { codigo: CodigoSituacaoComercial; rotulo: string; cor: string } {
  const r = (codigo: CodigoSituacaoComercial) => ({ codigo, rotulo: ROTULO_SITUACAO_COMERCIAL[codigo], cor: COR_SITUACAO_COMERCIAL[codigo] })
  if (e.estado === 'CANCELADO') return r('CANCELADO')
  if (e.estado === 'PERDIDO') return r('PERDIDO')
  if (e.pedidoVendaStatus === 'EFETIVADO' || e.pedidoVendaStatus === 'FATURADO') return r('FATURADO')
  if (e.faturamentoLiberado) return r('FATURANDO')
  if (e.liberadoPcpEm && e.temOp !== false) return r('PRODUZINDO')
  const st = e.orcamentoStatus ?? null
  if (st === 'RECUSADO') return r('REJEITADO')
  if (st === 'APROVADO' || st === 'CONVERTIDO') {
    if (e.conferencia === 'EM_CONFERENCIA') return r('CONFERINDO_CALCULO')
    if (e.conferencia === 'CONCLUIDA') return r('CALCULO_CONFERIDO')
    return r('APROVADO')
  }
  if (st === 'ENVIADO') return r('PROPOSTA_ENVIADA')
  if (e.orcamentoGraficoId && e.orcamentoConcluidoEm) return r('ENVIO_PROPOSTA')
  if (e.orcamentoGraficoId) return r('EM_ORCAMENTO')
  if (e.statusMacro === 'EM_PRE_IMPRESSAO') return r('EM_PRE_IMPRESSAO')
  return r('RECEBIDO')
}
