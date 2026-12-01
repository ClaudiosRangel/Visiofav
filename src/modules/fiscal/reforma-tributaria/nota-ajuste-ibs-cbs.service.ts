/**
 * Emissão de nota de crédito/débito de IBS/CBS a partir de uma NF-e autorizada do Vizor (Fase 5.7).
 * empresaId explícito; a NF-e original precisa ser da empresa, autorizada e com o grupo IBSCBS.
 */
import { prisma } from '../../../lib/prisma'
import { montarNotaAjuste, NotaAjusteError, type OpcoesNotaAjuste } from './nota-ajuste-ibs-cbs'
import { nfeEmissaoService } from '../emissor-dfe/nfe/nfe-emissao.service'

export interface PedidoNotaAjuste {
  documentoFiscalId: string
  tipo: OpcoesNotaAjuste['tipo']
  codigo: string
  /** Percentual do valor original (0 < p ≤ 100 no crédito). */
  percentual: number
  cst: string
  cClassTrib: string
  itens?: number[]
  infAdicionais?: string
  /** true = só monta e devolve os dados (sem transmitir). */
  previa?: boolean
}

export async function emitirNotaAjuste(empresaId: string, p: PedidoNotaAjuste) {
  const original = await prisma.documentoFiscal.findFirst({
    where: { id: p.documentoFiscalId, empresaId, tipo: 'NFE' },
    select: { id: true, status: true, xmlAutorizado: true, serie: true, ambiente: true, chaveAcesso: true },
  })
  if (!original) throw new NotaAjusteError(404, 'NF-e original não encontrada')
  if (!['AUTORIZADO', 'AUTORIZADA'].includes(original.status) || !original.xmlAutorizado) {
    throw new NotaAjusteError(400, 'A NF-e original precisa estar autorizada')
  }
  const ultimo = await prisma.documentoFiscal.findFirst({
    where: { empresaId, tipo: 'NFE', serie: original.serie },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  const dados = montarNotaAjuste(original.xmlAutorizado, {
    tipo: p.tipo,
    codigo: p.codigo,
    fator: p.percentual / 100,
    cst: p.cst,
    cClassTrib: p.cClassTrib,
    itens: p.itens,
    serie: original.serie,
    nNF: (ultimo?.numero ?? 0) + 1,
    cNF: String(Math.floor(Math.random() * 1e8)).padStart(8, '0'),
    ambiente: original.ambiente,
    dataEmissao: new Date(),
    infAdicionais: p.infAdicionais,
  })
  if (p.previa) {
    const t = dados.itens.reduce(
      (s, i) => ({ base: s.base + (i.ibsCbs?.vBC ?? 0), ibs: s.ibs + (i.ibsCbs?.vIBS ?? 0), cbs: s.cbs + (i.ibsCbs?.vCBS ?? 0) }),
      { base: 0, ibs: 0, cbs: 0 },
    )
    return { previa: true, referencia: original.chaveAcesso, numero: dados.nNF, itens: dados.itens.length, totais: t }
  }
  return nfeEmissaoService.emitir({ empresaId, dadosNFe: dados })
}
