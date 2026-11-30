/**
 * Preenche no CT-e o CRT da empresa e o grupo IBS/CBS (NT 2025.001), conforme a configuração tributária.
 * Chamado na emissão, na transmissão e na prévia do XML. Se o documento já trouxer o grupo, ele é mantido.
 */
import type { DadosCTe } from '../emissor-dfe/cte/cte-xml-builder'
import { anoBrasilia, calcularIbsCbs, crtDoEnquadramento, deveInformarIbsCbs, valorTotalDocumento } from './reforma-tributaria'
import { carregarConfigReforma } from './reforma-tributaria-config.service'

/** CSTs de ICMS do CT-e cujo valor é destacado no documento. */
const CST_ICMS_DESTACADO = new Set(['00', '20', '90'])

export async function aplicarReformaNoCTe(empresaId: string, dados: DadosCTe, dataEmissao: Date = new Date()): Promise<DadosCTe> {
  let cfg: Awaited<ReturnType<typeof carregarConfigReforma>>
  try {
    cfg = await carregarConfigReforma(empresaId)
  } catch (err) {
    console.error('[reforma-tributaria] configuração não lida; CT-e sem grupo IBS/CBS', err)
    return dados
  }
  dados.emitente.CRT = crtDoEnquadramento(cfg.enquadramento)

  const imp = dados.impostos
  if (!imp || imp.ibsCbs) return dados
  const ano = anoBrasilia(dataEmissao)
  if (!deveInformarIbsCbs(cfg, ano)) {
    imp.ibsCbs = null
    return dados
  }
  const cstIcms = String(imp.icms?.cst ?? '').toUpperCase().padStart(2, '0')
  const valorIcms = CST_ICMS_DESTACADO.has(cstIcms) ? Number(imp.icms?.valor ?? 0) : 0
  const valor = Number(dados.vPrest?.vTPrest ?? 0)
  const grupo = calcularIbsCbs({ valor, valorIcms, ano, cst: cfg.cteCst, cClassTrib: cfg.cteCClassTrib }, cfg)
  imp.ibsCbs = grupo
  if (grupo) imp.vTotDFe = valorTotalDocumento(valor, grupo, ano)
  return dados
}
