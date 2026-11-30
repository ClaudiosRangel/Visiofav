/**
 * Preenche o grupo IBS/CBS de cada item da NF-e (NT 2025.002), conforme a configuração tributária da empresa.
 * Base do item = produto + frete + seguro + outras − desconto, sem o ICMS próprio e, até 2026, sem PIS/Cofins
 * (mesma regra do faturamento real da Wega). Itens que já trazem o grupo são mantidos.
 */
import type { DadosNFe } from '../emissor-dfe/nfe/nfe-xml-builder'
import { anoBrasilia, calcularIbsCbs, deveInformarIbsCbs } from './reforma-tributaria'
import { carregarConfigReforma } from './reforma-tributaria-config.service'

/** CSTs de ICMS (regime normal) com ICMS próprio destacado. */
const CST_ICMS_DESTACADO = new Set(['00', '10', '20', '51', '70', '90'])

export async function aplicarReformaNaNFe(empresaId: string, dados: DadosNFe): Promise<DadosNFe> {
  let cfg: Awaited<ReturnType<typeof carregarConfigReforma>>
  try {
    cfg = await carregarConfigReforma(empresaId)
  } catch (err) {
    // Sem configuração legível a nota segue sem o grupo (aceito em 2026); o erro fica no log.
    console.error('[reforma-tributaria] configuração não lida; NF-e sem grupo IBS/CBS', err)
    return dados
  }
  const ano = anoBrasilia(dados.dataEmissao)
  if (!deveInformarIbsCbs(cfg, ano)) return dados
  for (const item of dados.itens) {
    if (item.ibsCbs) continue
    const valor = (item.valorTotal || 0) + (item.valorFrete || 0) + (item.valorSeguro || 0) + (item.valorOutras || 0) - (item.valorDesconto || 0)
    const cstIcms = (item.icms?.cst ?? '').trim().padStart(2, '0')
    const valorIcms = item.icms && !item.icms.csosn && CST_ICMS_DESTACADO.has(cstIcms) ? item.icms.valor : 0
    const valorPisCofins = (item.pis?.valor ?? 0) + (item.cofins?.valor ?? 0)
    item.ibsCbs = calcularIbsCbs(
      // Na NF-e o PIS/Cofins do item é conhecido: usa o valor real (0 quando o item não tem PIS/Cofins).
      { valor, valorIcms, valorPisCofins, ano, cst: cfg.nfeCst, cClassTrib: cfg.nfeCClassTrib },
      cfg,
    )
  }
  return dados
}
