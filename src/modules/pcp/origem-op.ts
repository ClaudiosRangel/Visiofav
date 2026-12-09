/**
 * Origem da OP: fonte ÚNICA para o PCP saber se a OP nasceu no Vizor ou veio do Calcgraf.
 *
 * `OrdemProducao.origemImportacao` guarda valores diferentes conforme o caminho de criação:
 *   Calcgraf  → 'PDF_GPRINT' (importação do PDF) e 'AGENTE_CALCGRAF' (agente de sincronização)
 *   Vizor     → 'NATIVA_CALCULO' (item do orçamento), 'ORCAMENTO_GRAFICO' (Análise de Produção),
 *               'AVULSA', 'MANUAL' e OP sem origem registrada (criada direto no ERP)
 *
 * Decisão do negócio: Avulsa e Manual fazem parte do grupo Vizor. Qualquer valor que não seja um
 * dos dois do Calcgraf é Vizor.
 */

export type GrupoOrigemOp = 'VIZOR' | 'CALCGRAF_PDF' | 'CALCGRAF_AGENTE'

export const ORIGENS_CALCGRAF: readonly string[] = ['PDF_GPRINT', 'AGENTE_CALCGRAF']

export interface OrigemOp {
  grupo: GrupoOrigemOp
  /** Texto curto para selo/coluna. */
  rotulo: string
  /** Detalhe de como a OP nasceu (tooltip e histórico). */
  detalhe: string
  nasceuNoVizor: boolean
  /** Valor bruto gravado em `origemImportacao`. */
  valor: string | null
}

const DETALHE_VIZOR: Record<string, string> = {
  NATIVA_CALCULO: 'Emitida no Vizor a partir do item do orçamento',
  ORCAMENTO_GRAFICO: 'Gerada no Vizor a partir do pedido (Análise de Produção)',
  AVULSA: 'OP avulsa criada no Vizor',
  MANUAL: 'OP criada manualmente no Vizor',
}

export function classificarOrigemOp(origemImportacao: string | null | undefined): OrigemOp {
  const valor = origemImportacao ?? null
  if (valor === 'PDF_GPRINT') {
    return { grupo: 'CALCGRAF_PDF', rotulo: 'Calcgraf', detalhe: 'Importada do PDF do Calcgraf', nasceuNoVizor: false, valor }
  }
  if (valor === 'AGENTE_CALCGRAF') {
    return { grupo: 'CALCGRAF_AGENTE', rotulo: 'Calcgraf', detalhe: 'Sincronizada do Calcgraf pelo agente', nasceuNoVizor: false, valor }
  }
  return {
    grupo: 'VIZOR',
    rotulo: 'Vizor',
    detalhe: (valor && DETALHE_VIZOR[valor]) || 'Criada no Vizor',
    nasceuNoVizor: true,
    valor,
  }
}

/**
 * Filtro Prisma das OPs que nasceram no Vizor. Inclui `null` (OP sem origem registrada): `notIn` sozinho
 * excluiria os nulos, porque NOT IN com NULL não é verdadeiro em SQL.
 */
export function filtroOrigemVizor(): { OR: Array<{ origemImportacao: null } | { origemImportacao: { notIn: string[] } }> } {
  return { OR: [{ origemImportacao: null }, { origemImportacao: { notIn: [...ORIGENS_CALCGRAF] } }] }
}

/** Filtro Prisma das OPs vindas do Calcgraf (PDF ou agente). */
export function filtroOrigemCalcgraf(): { origemImportacao: { in: string[] } } {
  return { origemImportacao: { in: [...ORIGENS_CALCGRAF] } }
}
