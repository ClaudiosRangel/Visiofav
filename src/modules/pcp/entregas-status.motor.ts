/**
 * Status DERIVADO das entregas programadas da OP (não grava nada no banco).
 *
 * Regra do cliente: a produção que vale é a da ÚLTIMA etapa da OP. Como a tiragem
 * pode ser quebrada (ex.: OP de 80.000 com 4 entregas; produz-se 40.000 para
 * atender a 1ª e a 2ª), as entregas são atendidas em ORDEM DE DATA, acumulando a
 * quantidade produzida na última etapa (somando as partes quebradas/saldo).
 *
 * O status gravado manualmente (PRODUZIDO/EXPEDIDO) é respeitado e prevalece.
 */

export type StatusEntregaCalculado = 'PENDENTE' | 'PARCIAL' | 'PRODUZIDA' | 'EXPEDIDO'

export interface EntregaEntrada {
  id: string
  dataEntrega: Date | string
  quantidade: number
  status: string
}

export interface EntregaCalculada {
  id: string
  statusCalculado: StatusEntregaCalculado
  /** Quantidade (unidades) da entrega já coberta pela produção da última etapa. */
  atendido: number
}

const TOLERANCIA = 0.5

export function calcularStatusEntregas(entregas: EntregaEntrada[], produzidoUnidades: number): EntregaCalculada[] {
  const ordenadas = [...entregas].sort((a, b) => new Date(a.dataEntrega).getTime() - new Date(b.dataEntrega).getTime())
  let restante = Math.max(0, Number.isFinite(produzidoUnidades) ? produzidoUnidades : 0)
  const resultado = new Map<string, EntregaCalculada>()

  for (const e of ordenadas) {
    const qtd = Math.max(0, Number(e.quantidade) || 0)
    if (e.status === 'EXPEDIDO') {
      restante = Math.max(0, restante - qtd)
      resultado.set(e.id, { id: e.id, statusCalculado: 'EXPEDIDO', atendido: qtd })
      continue
    }
    const atendido = Math.min(restante, qtd)
    restante -= atendido
    let statusCalculado: StatusEntregaCalculado
    if (e.status === 'PRODUZIDO' || (qtd > 0 && atendido >= qtd - TOLERANCIA)) statusCalculado = 'PRODUZIDA'
    else if (atendido > 0) statusCalculado = 'PARCIAL'
    else statusCalculado = 'PENDENTE'
    resultado.set(e.id, { id: e.id, statusCalculado, atendido: e.status === 'PRODUZIDO' ? qtd : atendido })
  }
  return entregas.map((e) => resultado.get(e.id)!)
}

export interface EtapaFinalEntrada {
  /** Posição do tipo de processo (ordem do fluxo produtivo). */
  posicaoProcesso: number
  sequencia: number
  descricao: string
  base: 'UNIDADE' | 'TIRAGEM'
  /** Produzido bruto (folhas se TIRAGEM, unidades se UNIDADE). */
  produzido: number
  cancelada?: boolean
}

/**
 * Soma o produzido da ÚLTIMA etapa (maior processo, maior sequência), incluindo o
 * saldo gerado por quebra em produção ("[saldo ...]", mesma sequência), convertendo
 * folhas em unidades pela razão quantidade da OP / tiragem da OP.
 */
export function produzidoUltimaEtapaEmUnidades(etapas: EtapaFinalEntrada[], qtdOp: number, tiragemOp: number): number {
  const ativas = etapas.filter((e) => !e.cancelada)
  if (!ativas.length) return 0
  const maxPos = Math.max(...ativas.map((e) => e.posicaoProcesso))
  const doUltimoProcesso = ativas.filter((e) => e.posicaoProcesso === maxPos)
  const maxSeq = Math.max(...doUltimoProcesso.map((e) => e.sequencia))
  const finais = doUltimoProcesso.filter((e) => e.sequencia === maxSeq)
  const fator = tiragemOp > 0 && qtdOp > 0 ? qtdOp / tiragemOp : 1
  return finais.reduce((acc, e) => acc + (e.base === 'TIRAGEM' ? e.produzido * fator : e.produzido), 0)
}
