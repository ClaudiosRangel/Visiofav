/**
 * Liga um saldo de endereço à Ordem de Produção que o gerou, pelo lote.
 * A entrada de produção grava `lote = ordemProducao.lote`; lotes no formato
 * "OP <n>" também são aceitos (referência externa ou número interno da OP).
 * Funções PURAS (a consulta ao banco fica na rota).
 */

/** Motivo de bloqueio usado pelos saldos do script de demonstração do mapa 3D. */
export const MOTIVO_DEMONSTRACAO_3D = 'DEMONSTRACAO_3D'

/** "OP 3274", "op-3274", "OP:4-101" → "3274" / "4-101". null se não for desse formato. */
export function referenciaDoLote(lote: string | null | undefined): string | null {
  const m = String(lote ?? '').trim().match(/^OP[\s\-:#]*([A-Za-z0-9][\w\-./]*)$/i)
  return m ? m[1] : null
}

/** Valor de uma tag "[Nome] valor" nas observações da OP (padrão da importação de PDF). */
export function tagObservacao(obs: string | null | undefined, tag: string): string | null {
  if (!obs) return null
  const re = new RegExp(`\\[${tag}\\]\\s*(.+?)(?:\\r?\\n|$)`)
  const m = obs.match(re)
  return m ? m[1].trim() : null
}

export interface OpResumo {
  id: string
  numero: number
  referenciaExterna: string | null
  lote: string | null
  observacoes: string | null
  clienteNome: string | null
  status: string
  quantidade: number
  dataEntregaPrevista: Date | null
}

export interface OpDoSaldo {
  id: string
  numero: number
  referencia: string
  cliente: string | null
  produtoOp: string | null
  status: string
  quantidade: number
  entrega: Date | null
}

/** Monta o índice lote → OP. Prioridade: lote exato da OP; depois "OP <ref>" / "OP <numero>". */
export function indexarOps(ops: OpResumo[]) {
  const porLote = new Map<string, OpResumo>()
  const porRef = new Map<string, OpResumo>()
  for (const op of ops) {
    if (op.lote) porLote.set(op.lote.trim().toUpperCase(), op)
    if (op.referenciaExterna) porRef.set(op.referenciaExterna.trim().toUpperCase(), op)
    if (!porRef.has(String(op.numero))) porRef.set(String(op.numero), op)
  }
  return (lote: string | null | undefined): OpDoSaldo | null => {
    if (!lote) return null
    const op = porLote.get(lote.trim().toUpperCase()) ?? porRef.get((referenciaDoLote(lote) ?? '').toUpperCase())
    if (!op) return null
    return {
      id: op.id,
      numero: op.numero,
      referencia: op.referenciaExterna ?? String(op.numero),
      // Nome real do cliente fica na tag [Cliente] (OPs importadas); o cadastro é fallback.
      cliente: tagObservacao(op.observacoes, 'Cliente') ?? op.clienteNome,
      produtoOp: tagObservacao(op.observacoes, 'Produto'),
      status: op.status,
      quantidade: op.quantidade,
      entrega: op.dataEntregaPrevista,
    }
  }
}
