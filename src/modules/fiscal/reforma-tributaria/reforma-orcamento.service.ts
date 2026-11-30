/**
 * Configuração efetiva da Reforma Tributária para o orçamento gráfico da empresa (null = desligada).
 * Lê a mesma configuração da empresa (Configurador → Empresa → aba Fiscal).
 */
import { aliquotasDoAno, anoBrasilia } from './reforma-tributaria'
import { carregarConfigReforma } from './reforma-tributaria-config.service'
import type { ConfigReformaOrcamento } from './reforma-orcamento'

export async function configReformaOrcamento(empresaId: string): Promise<ConfigReformaOrcamento | null> {
  try {
    const cfg = await carregarConfigReforma(empresaId)
    if (!cfg.orcAplicar) return null
    const ano = cfg.orcAno ?? anoBrasilia()
    const al = aliquotasDoAno(ano, cfg.aliquotas)
    if (!al) return null
    return {
      ano,
      cbs: al.cbs,
      ibsUf: al.ibsUf,
      ibsMun: al.ibsMun,
      pisCofinsPerc: cfg.pisCofinsPerc,
      removerPisCofins: cfg.orcRemoverPisCofins,
      creditoMateriais: cfg.orcCreditoMateriais,
      icmsPerc: cfg.baseExcluiIcms ? cfg.orcIcmsPerc : 0,
    }
  } catch {
    // Falha ao ler a configuração não pode travar o orçamento: segue sem reforma.
    return null
  }
}
