/**
 * Preenchimento automático de campos tributários a partir de regra encontrada.
 * Função pura que calcula valores sem persistir no banco — permite override manual antes da emissão.
 *
 * Validates: Requirements 7.5
 */

import { NivelFallback, RegimeTributario } from './tipos'
import { motorTributarioService, ResultadoBuscaRegra } from './motor-tributario.service'
import { calcularFCP } from './calculo-fcp'
import { calcularICMSSTCompleto } from './calculo-icms-st'

// === Interfaces de entrada e saída ===

export interface DadosItemParaPreenchimento {
  ncm: string
  cfop: string
  ufOrigem: string
  ufDestino: string
  regimeTributario: RegimeTributario
  empresaId: string
  valorProduto: number
  valorFrete: number
  valorSeguro: number
  valorOutras: number
  valorDesconto: number
  quantidade: number
  /** Cliente com diferimento total do ICMS: em venda interna, CST 00 vira 51 (vICMS = 0). */
  diferimentoIcms?: boolean
  /** Regra já resolvida (cenário fiscal por natureza). Presente = não busca regra por NCM. */
  regraResolvida?: ResultadoBuscaRegra
}

export interface ItemTributadoPreenchido {
  // CST/CSOSN
  icmsCst?: string
  icmsCsosn?: string
  // ICMS
  icmsAliquota: number
  icmsBase: number
  icmsValor: number
  icmsReducao: number
  // CST 51: ICMS da operação e parte diferida (icmsValor = destacado = 0 no diferimento total)
  icmsValorOperacao?: number
  icmsPercentualDiferimento?: number
  icmsValorDiferido?: number
  // FCP/FECP sobre a base do ICMS (quando a regra tem alíquota de FCP)
  fcpAliquota?: number
  fcpBase?: number
  fcpValor?: number
  // ICMS-ST (quando a regra tem MVA e alíquota interna)
  icmsStMva?: number
  icmsStBase?: number
  icmsStAliquota?: number
  icmsStValor?: number
  // PIS
  pisAliquota: number
  pisBase: number
  pisValor: number
  pisCst: string
  // COFINS
  cofinsAliquota: number
  cofinsBase: number
  cofinsValor: number
  cofinsCst: string
  // IPI
  ipiAliquota: number
  ipiBase: number
  ipiValor: number
  ipiCst: string
  // Rastreabilidade
  regraTributariaId: string
  nivelFallback: NivelFallback
}

/**
 * Arredondamento ABNT NBR 5891 (half-up) com 2 casas decimais.
 */
function arredondar2(valor: number): number {
  return Math.round((valor + Number.EPSILON) * 100) / 100
}

/**
 * Preenche automaticamente os campos tributários de um item de documento fiscal
 * a partir da regra tributária encontrada via fallback hierárquico.
 *
 * Fluxo:
 * 1. Chama buscarRegraComFallback para obter a regra aplicável
 * 2. Calcula base de ICMS = valorProduto + valorFrete + valorSeguro + valorOutras - valorDesconto
 * 3. Aplica alíquotas da regra para calcular valores de cada imposto
 * 4. Retorna todos os campos preenchidos com regraTributariaId e nivelFallback
 *
 * NÃO persiste no banco — o chamador pode sobrescrever campos antes de salvar.
 *
 * @throws ErroFiscal(REGRA_NAO_ENCONTRADA) se nenhuma regra for encontrada em nenhum nível
 */
export async function preencherCamposTributarios(
  dados: DadosItemParaPreenchimento,
): Promise<ItemTributadoPreenchido> {
  // 1. Buscar regra com fallback hierárquico
  const resultado: ResultadoBuscaRegra = dados.regraResolvida ?? await motorTributarioService.buscarRegraComFallback({
    ncm: dados.ncm,
    cfop: dados.cfop,
    ufOrigem: dados.ufOrigem,
    ufDestino: dados.ufDestino,
    regimeTributario: dados.regimeTributario,
    empresaId: dados.empresaId,
  })

  const regra = resultado.regra!

  // 2. Calcular base de ICMS (vProd + vFrete + vSeg + vOutras - vDesc)
  const baseCalculoBruta =
    dados.valorProduto +
    dados.valorFrete +
    dados.valorSeguro +
    dados.valorOutras -
    dados.valorDesconto

  // Aplicar percentual de base de cálculo e redução da regra
  const percentualBase = regra.icms.baseCalculo / 100
  const percentualReducao = regra.icms.reducao / 100
  const icmsBase = arredondar2(baseCalculoBruta * percentualBase * (1 - percentualReducao))

  // 3. Calcular valores dos impostos
  const icmsAliquota = regra.icms.aliquota
  const icmsValor = arredondar2(icmsBase * icmsAliquota / 100)

  // FCP/FECP: mesma base do ICMS.
  const fcpAliquota = regra.fcp?.aliquota ?? 0
  const fcp = fcpAliquota > 0 && icmsBase > 0 ? calcularFCP(icmsBase, fcpAliquota) : null

  // ICMS-ST por MVA (base = (valor + IPI) × (1 + MVA); ST = base × alíquota interna − ICMS próprio).
  let st: { base: number; aliquota: number; valor: number; mva: number } | null = null
  if (regra.icmsSt && regra.icmsSt.aliquotaInterna > 0 && (regra.icmsSt.mva > 0 || (regra.icmsSt.mvaAjustado ?? 0) > 0)) {
    const ipiPrevio = arredondar2((dados.valorProduto + dados.valorFrete + dados.valorSeguro + dados.valorOutras) * regra.ipi.aliquota / 100)
    const r = calcularICMSSTCompleto({
      valorOperacao: baseCalculoBruta + ipiPrevio,
      aliquotaInterna: regra.icmsSt.aliquotaInterna,
      icmsProprio: icmsValor,
      mva: regra.icmsSt.mva,
      mvaAjustado: regra.icmsSt.mvaAjustado,
    })
    st = {
      base: r.baseST,
      aliquota: r.aliquotaInterna,
      valor: r.valorICMSST,
      mva: (regra.icmsSt.mvaAjustado ?? 0) > 0 ? (regra.icmsSt.mvaAjustado as number) : regra.icmsSt.mva,
    }
  }

  // CST 51 (diferimento total, como nas notas da Wega com cBenefRBC RJ818377): o ICMS da operação fica
  // diferido — não é destacado (vICMS = 0).
  const cstRegra = String(regra.icms.cst ?? '').padStart(2, '0')
  // Diferimento pela regra (CST 51) ou pelo cliente (marcação no cadastro), só em operação interna tributada.
  const diferidoPeloCliente =
    dados.diferimentoIcms === true && cstRegra === '00' && dados.ufOrigem === dados.ufDestino && icmsValor > 0
  const diferido = cstRegra === '51' || diferidoPeloCliente
  const icmsDestacado = diferido ? 0 : icmsValor

  // PIS/Cofins: base sem o ICMS destacado (exclusão do ICMS da base — STF, Tema 69), como no
  // faturamento real da Wega: 22.236,00 − 2.668,32 de ICMS → PIS 1,65% = 322,87.
  const basePisCofins = arredondar2(Math.max(0, baseCalculoBruta - icmsDestacado))
  const pisBase = basePisCofins
  const pisAliquota = regra.pis.aliquota
  const pisValor = arredondar2(pisBase * pisAliquota / 100)

  // COFINS - mesma base do PIS
  const cofinsBase = basePisCofins
  const cofinsAliquota = regra.cofins.aliquota
  const cofinsValor = arredondar2(cofinsBase * cofinsAliquota / 100)

  // IPI - base = vProd + vFrete + vSeg + vOutras (sem desconto)
  const ipiBase = arredondar2(
    dados.valorProduto + dados.valorFrete + dados.valorSeguro + dados.valorOutras,
  )
  const ipiAliquota = regra.ipi.aliquota
  const ipiValor = arredondar2(ipiBase * ipiAliquota / 100)

  // 4. Montar resultado
  const itemPreenchido: ItemTributadoPreenchido = {
    // CST/CSOSN - usar CST para regimes normais, CSOSN para Simples Nacional
    icmsCst: dados.regimeTributario === RegimeTributario.NORMAL
      ? (diferidoPeloCliente ? '51' : regra.icms.cst || undefined)
      : undefined,
    icmsCsosn: (dados.regimeTributario === RegimeTributario.SIMPLES_NACIONAL ||
      dados.regimeTributario === RegimeTributario.SIMPLES_NACIONAL_EXCESSO)
      ? regra.icms.cst || undefined
      : undefined,
    // ICMS
    icmsAliquota,
    icmsBase,
    icmsValor: icmsDestacado,
    icmsReducao: regra.icms.reducao,
    ...(diferido ? { icmsValorOperacao: icmsValor, icmsPercentualDiferimento: 100, icmsValorDiferido: icmsValor } : {}),
    ...(fcp ? { fcpAliquota: fcp.aliquota, fcpBase: fcp.base, fcpValor: fcp.valor } : {}),
    ...(st ? { icmsStMva: st.mva, icmsStBase: st.base, icmsStAliquota: st.aliquota, icmsStValor: st.valor } : {}),
    // PIS
    pisAliquota,
    pisBase,
    pisValor,
    pisCst: regra.pis.cst,
    // COFINS
    cofinsAliquota,
    cofinsBase,
    cofinsValor,
    cofinsCst: regra.cofins.cst,
    // IPI
    ipiAliquota,
    ipiBase,
    ipiValor,
    ipiCst: regra.ipi.cst,
    // Rastreabilidade
    regraTributariaId: regra.id,
    nivelFallback: resultado.nivelFallback,
  }

  return itemPreenchido
}
