/** Conferência da Sigla do Acabado por item (puro, sem banco). */

export interface ItemSigla {
  id: string
  sequencia: number
  descricao: string | null
  sigla: string | null
}

export interface PendenciaSigla {
  itemId: string
  sequencia: number
  descricao: string | null
  sigla: string | null
  problema: 'SEM_SIGLA' | 'SIGLA_INEXISTENTE'
}

export function avaliarSiglas<P extends { codigo: string }>(itens: ItemSigla[], produtos: P[]) {
  const porCodigo = new Map(produtos.map((p) => [p.codigo, p]))
  const pendencias: PendenciaSigla[] = []
  const produtoPorItem = new Map<string, P>()
  for (const i of itens) {
    const sigla = (i.sigla ?? '').trim()
    if (!sigla) {
      pendencias.push({ itemId: i.id, sequencia: i.sequencia, descricao: i.descricao, sigla: null, problema: 'SEM_SIGLA' })
      continue
    }
    const p = porCodigo.get(sigla)
    if (!p) {
      pendencias.push({ itemId: i.id, sequencia: i.sequencia, descricao: i.descricao, sigla, problema: 'SIGLA_INEXISTENTE' })
      continue
    }
    produtoPorItem.set(i.id, p)
  }
  return { pendencias, produtoPorItem }
}
