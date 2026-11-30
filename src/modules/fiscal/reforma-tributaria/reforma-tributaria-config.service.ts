/**
 * Configuração tributária da empresa (enquadramento + Reforma Tributária), gravada na tabela `Parametro`
 * (chaves `fiscal.enquadramento` e `fiscal.rtc.*`). Sem mudança de schema. empresaId explícito em toda query.
 */
import { prisma } from '../../../lib/prisma'
import {
  configPadrao,
  crtDoEnquadramento,
  enquadramentoEfetivo,
  ENQUADRAMENTOS,
  regimeTributarioDoEnquadramento,
  validarClassificacao,
  type AliquotasAno,
  type ConfigReforma,
  type Enquadramento,
} from './reforma-tributaria'

const CHAVE_ENQ = 'fiscal.enquadramento'
const CHAVE_CBENEF = 'fiscal.cBenefPorCst'
const PREFIXO = 'fiscal.rtc.'

const CAMPOS_BOOL = [
  'simplesRegular',
  'informarEm2026',
  'baseExcluiIcms',
  'baseExcluiPisCofins',
  'orcAplicar',
  'orcRemoverPisCofins',
  'orcCreditoMateriais',
] as const
const CAMPOS_TEXTO = ['cteCst', 'cteCClassTrib', 'nfeCst', 'nfeCClassTrib'] as const

export class ConfigReformaError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

/** Configuração efetiva (padrões preenchidos). */
export async function carregarConfigReforma(empresaId: string): Promise<ConfigReforma> {
  const [empresa, params] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { regimeTributario: true } }),
    prisma.parametro.findMany({
      where: { empresaId, OR: [{ chave: CHAVE_ENQ }, { chave: CHAVE_CBENEF }, { chave: { startsWith: PREFIXO } }] },
      select: { chave: true, valor: true },
    }),
  ])
  const mapa = new Map(params.map((p) => [p.chave, p.valor]))
  const enq = enquadramentoEfetivo(mapa.get(CHAVE_ENQ), empresa?.regimeTributario)
  const cfg = configPadrao(enq)
  for (const c of CAMPOS_BOOL) {
    const v = mapa.get(PREFIXO + c)
    if (v === 'true' || v === 'false') cfg[c] = v === 'true'
  }
  for (const c of CAMPOS_TEXTO) {
    const v = mapa.get(PREFIXO + c)
    if (v && v.trim()) cfg[c] = v.trim()
  }
  const orcAno = Number(mapa.get(PREFIXO + 'orcAno'))
  if (Number.isInteger(orcAno) && orcAno >= 2026 && orcAno <= 2040) cfg.orcAno = orcAno
  const orcIcms = Number(mapa.get(PREFIXO + 'orcIcmsPerc'))
  if (mapa.has(PREFIXO + 'orcIcmsPerc') && Number.isFinite(orcIcms) && orcIcms >= 0 && orcIcms <= 100) cfg.orcIcmsPerc = orcIcms
  const perc = Number(mapa.get(PREFIXO + 'pisCofinsPerc'))
  if (mapa.has(PREFIXO + 'pisCofinsPerc') && Number.isFinite(perc) && perc >= 0) cfg.pisCofinsPerc = perc
  const al = mapa.get(PREFIXO + 'aliquotas')
  if (al) {
    try {
      const obj = JSON.parse(al) as Record<string, Partial<AliquotasAno>>
      if (obj && typeof obj === 'object') cfg.aliquotas = obj
    } catch {
      /* ignora ajuste inválido */
    }
  }
  const cb = mapa.get(CHAVE_CBENEF)
  if (cb) {
    try {
      const obj = JSON.parse(cb) as Record<string, string>
      if (obj && typeof obj === 'object') cfg.cBenefPorCst = obj
    } catch {
      /* ignora */
    }
  }
  return cfg
}

/** CRT da empresa (1 Simples, 2 Simples excesso, 3 Regime normal, 4 MEI). Falha de leitura = campo antigo. */
export async function crtDaEmpresa(empresaId: string, regimeTributario?: number | null): Promise<1 | 2 | 3 | 4> {
  try {
    const p = await prisma.parametro.findFirst({ where: { empresaId, chave: CHAVE_ENQ }, select: { valor: true } })
    let regime = regimeTributario
    if (!p?.valor && regime == null) {
      const e = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { regimeTributario: true } })
      regime = e?.regimeTributario ?? null
    }
    return crtDoEnquadramento(enquadramentoEfetivo(p?.valor, regime))
  } catch {
    return crtDoEnquadramento(enquadramentoEfetivo(null, regimeTributario))
  }
}

export interface AtualizacaoConfigReforma extends Partial<Omit<ConfigReforma, 'enquadramento' | 'aliquotas' | 'cBenefPorCst'>> {
  enquadramento?: Enquadramento
  aliquotas?: Record<string, Partial<AliquotasAno>> | null
  cBenefPorCst?: Record<string, string> | null
}

/** Grava a configuração (só os campos enviados). Mantém `Empresa.regimeTributario` coerente. */
export async function salvarConfigReforma(empresaId: string, dados: AtualizacaoConfigReforma): Promise<ConfigReforma> {
  if (dados.enquadramento && !(ENQUADRAMENTOS as readonly string[]).includes(dados.enquadramento)) {
    throw new ConfigReformaError(400, 'Enquadramento inválido')
  }
  for (const [cst, cls] of [[dados.cteCst, dados.cteCClassTrib], [dados.nfeCst, dados.nfeCClassTrib]] as const) {
    if (cst != null || cls != null) {
      const erro = validarClassificacao(cst ?? '', cls ?? '')
      if (erro) throw new ConfigReformaError(400, erro)
    }
  }
  const gravar: Array<[string, string]> = []
  if (dados.enquadramento) gravar.push([CHAVE_ENQ, dados.enquadramento])
  for (const c of CAMPOS_BOOL) if (typeof dados[c] === 'boolean') gravar.push([PREFIXO + c, String(dados[c])])
  for (const c of CAMPOS_TEXTO) if (typeof dados[c] === 'string') gravar.push([PREFIXO + c, String(dados[c]).trim()])
  if (typeof dados.pisCofinsPerc === 'number') {
    if (!(dados.pisCofinsPerc >= 0 && dados.pisCofinsPerc <= 100)) throw new ConfigReformaError(400, 'PIS/Cofins deve estar entre 0 e 100')
    gravar.push([PREFIXO + 'pisCofinsPerc', String(dados.pisCofinsPerc)])
  }
  if (dados.orcAno !== undefined) {
    if (dados.orcAno !== null && !(Number.isInteger(dados.orcAno) && dados.orcAno >= 2026 && dados.orcAno <= 2040)) {
      throw new ConfigReformaError(400, 'Ano do orçamento deve estar entre 2026 e 2040')
    }
    gravar.push([PREFIXO + 'orcAno', dados.orcAno === null ? '' : String(dados.orcAno)])
  }
  if (typeof dados.orcIcmsPerc === 'number') {
    if (!(dados.orcIcmsPerc >= 0 && dados.orcIcmsPerc <= 100)) throw new ConfigReformaError(400, 'ICMS do orçamento deve estar entre 0 e 100')
    gravar.push([PREFIXO + 'orcIcmsPerc', String(dados.orcIcmsPerc)])
  }
  if (dados.aliquotas !== undefined) {
    const limpo: Record<string, Partial<AliquotasAno>> = {}
    for (const [ano, v] of Object.entries(dados.aliquotas ?? {})) {
      if (!/^20\d{2}$/.test(ano) || !v) continue
      const item: Partial<AliquotasAno> = {}
      for (const k of ['cbs', 'ibsUf', 'ibsMun'] as const) {
        const n = v[k]
        if (typeof n === 'number' && Number.isFinite(n)) {
          if (n < 0 || n > 100) throw new ConfigReformaError(400, `Alíquota de ${ano} fora da faixa (0 a 100)`)
          item[k] = n
        }
      }
      if (Object.keys(item).length > 0) limpo[ano] = item
    }
    gravar.push([PREFIXO + 'aliquotas', JSON.stringify(limpo)])
  }
  if (dados.cBenefPorCst !== undefined) {
    const limpo: Record<string, string> = {}
    for (const [cst, cod] of Object.entries(dados.cBenefPorCst ?? {})) {
      const c = String(cst).trim().padStart(2, '0')
      const v = String(cod ?? '').trim().toUpperCase()
      if (!v) continue
      if (!/^\d{2}$/.test(c)) throw new ConfigReformaError(400, `CST de ICMS inválido: ${cst}`)
      if (!/^[A-Z]{2}[A-Z0-9]{6,8}$/.test(v)) throw new ConfigReformaError(400, `Código de benefício inválido para o CST ${c}: ${cod}`)
      limpo[c] = v
    }
    gravar.push([CHAVE_CBENEF, JSON.stringify(limpo)])
  }

  await prisma.$transaction(async (tx) => {
    for (const [chave, valor] of gravar) {
      await tx.parametro.upsert({
        where: { empresaId_chave: { empresaId, chave } },
        create: { empresaId, chave, valor },
        update: { valor },
      })
    }
    if (dados.enquadramento) {
      await tx.empresa.update({
        where: { id: empresaId },
        data: { regimeTributario: regimeTributarioDoEnquadramento(dados.enquadramento) },
      })
    }
  })
  return carregarConfigReforma(empresaId)
}
