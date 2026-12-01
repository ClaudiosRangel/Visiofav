/**
 * SIMULAÇÃO das regras do motor tributário (RegraTributaria: NCM × CFOP × UF origem × UF destino) a partir do
 * faturamento real do Calcgraf. SOMENTE LEITURA do SQL Server local; NÃO grava nada no Vizor.
 *
 * Uso: npx tsx scripts/gerar-regras-tributarias-calcgraf.ts [--ano 2026] [--banco CalcgrafCartonWega2026] [--uf-origem RJ]
 * Saída: cartoon/export/regras-tributarias-simulacao.json (fora do git) + resumo no console.
 *
 * Regras de montagem (por combinação NCM × CFOP × UF destino):
 *  - Alíquotas de ICMS/IPI/PIS/Cofins = a mais usada nas notas; outras alíquotas vistas são listadas como "variações"
 *    (ex.: ICMS 4% de conteúdo importado) para decisão manual.
 *  - CSTs = cadastro do CFOP no Calcgraf (FatCfop); CST ausente ou incoerente com a alíquota vira pendência.
 *  - Códigos internos do Calcgraf que não são CFOP oficial (5000, 6000, 6001) ficam de fora.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { XMLParser } from 'fast-xml-parser'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const arg = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : d
}
const ano = Number(arg('ano', '2026'))
const banco = arg('banco', 'CalcgrafCartonWega2026')
const ufOrigem = arg('uf-origem', 'RJ')

const sql = `SET NOCOUNT ON;
SELECT f.Cfop AS cfop, LEFT(f.Nome, 60) AS nomeCfop, f.CstIcms AS cstIcms, f.SituacaoTribIpi AS cstIpi, f.CstPis AS cstPis,
  f.CstCofins AS cstCofins, f.IcmsReducaoBase AS redCfop, c.ClassFiscal AS ncm, e.UF AS ufDest,
  CAST(i.AliqIcms AS decimal(6,2)) AS pIcms, CAST(i.AliqIpi AS decimal(6,2)) AS pIpi, CAST(i.AliqPis AS decimal(6,2)) AS pPis,
  CAST(i.AliqCofins AS decimal(6,2)) AS pCof, CAST(ISNULL(i.IcmsReducaoBase,0) AS decimal(6,2)) AS red, COUNT(*) AS itens
FROM DadosFiscaisItens i
JOIN DadosFiscais d ON d.Codigo = i.CodDadosFiscais
JOIN FatCfop f ON f.Codigo = i.CodCfop
LEFT JOIN ClassFiscal c ON c.Codigo = i.CodClassificacaoFiscal
OUTER APPLY (SELECT TOP 1 x.UF FROM Enderecos x WHERE x.Tabela = 'Nomes' AND x.Codigo = d.CodNomeNota ORDER BY x.flagDefault DESC) e
WHERE d.Tipo = 'S' AND YEAR(d.DataEmissao) = ${ano}
GROUP BY f.Cfop, f.Nome, f.CstIcms, f.SituacaoTribIpi, f.CstPis, f.CstCofins, f.IcmsReducaoBase, c.ClassFiscal, e.UF,
  i.AliqIcms, i.AliqIpi, i.AliqPis, i.AliqCofins, i.IcmsReducaoBase
FOR JSON PATH`

const dir = mkdtempSync(join(tmpdir(), 'regras-'))
const sqlFile = join(dir, 'q.sql')
const outFile = join(dir, 'q.out')
writeFileSync(sqlFile, sql, 'utf8')
execFileSync('sqlcmd', ['-S', 'localhost', '-E', '-C', '-d', banco, '-y', '0', '-u', '-i', sqlFile, '-o', outFile], { stdio: 'ignore' })
const bruto = readFileSync(outFile).toString('utf16le').replace(/^\uFEFF/, '').replace(/\r?\n/g, '')
type Linha = Record<string, string | number | null>
const linhas: Linha[] = JSON.parse(bruto.slice(bruto.indexOf('[')))

const so = (v: unknown) => String(v ?? '').replace(/\D/g, '')
const cst2 = (v: unknown) => {
  const s = so(v)
  return s === '' ? null : s.padStart(2, '0').slice(-2)
}
const CFOP_INTERNO = new Set(['5000', '6000', '6001'])

interface Agrupado {
  ncm: string
  cfop: string
  nomeCfop: string
  ufDestino: string
  cstIcms: string | null
  cstIpi: string | null
  cstPis: string | null
  cstCofins: string | null
  itens: number
  icms: Map<number, number>
  ipi: Map<number, number>
  pis: Map<number, number>
  cof: Map<number, number>
  red: Map<number, number>
}
const grupos = new Map<string, Agrupado>()
const soma = (m: Map<number, number>, k: number, n: number) => m.set(k, (m.get(k) ?? 0) + n)

for (const l of linhas) {
  const cfop = so(l.cfop)
  const ncm = so(l.ncm)
  if (cfop.length !== 4 || CFOP_INTERNO.has(cfop) || ncm.length !== 8) continue
  const uf = String(l.ufDest ?? '').trim().toUpperCase() || ufOrigem
  const chave = `${ncm}|${cfop}|${uf}`
  const g =
    grupos.get(chave) ??
    {
      ncm, cfop, nomeCfop: String(l.nomeCfop ?? '').trim(), ufDestino: uf,
      cstIcms: cst2(l.cstIcms), cstIpi: cst2(l.cstIpi), cstPis: cst2(l.cstPis), cstCofins: cst2(l.cstCofins),
      itens: 0, icms: new Map(), ipi: new Map(), pis: new Map(), cof: new Map(), red: new Map(),
    }
  const n = Number(l.itens ?? 0)
  g.itens += n
  soma(g.icms, Number(l.pIcms ?? 0), n)
  soma(g.ipi, Number(l.pIpi ?? 0), n)
  soma(g.pis, Number(l.pPis ?? 0), n)
  soma(g.cof, Number(l.pCof ?? 0), n)
  soma(g.red, Number(l.red ?? 0), n)
  grupos.set(chave, g)
}

const moda = (m: Map<number, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0

// ---------------------------------------------------------------------------------------------------------
// XMLs autorizados (fonte de verdade de CST, FCP e cBenef): por CFOP + destaque de ICMS (com/sem alíquota).
// ---------------------------------------------------------------------------------------------------------
const pastaXml = arg('xmls', join('cartoon', 'xml-emitidas'))
interface DoXml { cstIcms: Map<string, number>; cstIpiTrib: Map<string, number>; cstIpiNt: Map<string, number>; cstPis: Map<string, number>; fcp: Map<number, number>; cBenef: Map<string, number> }
const doXml = new Map<string, DoXml>()
const contar = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1)
const modaK = <K>(m: Map<K, number> | undefined): K | undefined => (m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] : undefined)
if (existsSync(pastaXml)) {
  const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false })
  const lista = <T>(v: T | T[] | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v])
  for (const f of readdirSync(pastaXml).filter((x) => x.toLowerCase().endsWith('.xml'))) {
    const inf = parser.parse(readFileSync(join(pastaXml, f), 'utf8')).nfeProc?.NFe?.infNFe
    if (!inf || String(inf.ide?.tpNF) !== '1') continue
    for (const d of lista(inf.det) as any[]) {
      const ic = d.imposto?.ICMS ?? {}
      const g = ic[Object.keys(ic)[0]] ?? {}
      const comIcms = Number(g.pICMS ?? 0) > 0
      const k = `${d.prod.CFOP}|${comIcms ? 'T' : 'Z'}`
      const x = doXml.get(k) ?? { cstIcms: new Map(), cstIpiTrib: new Map(), cstIpiNt: new Map(), cstPis: new Map(), fcp: new Map(), cBenef: new Map() }
      contar(x.cstIcms, String(g.CST))
      if (d.imposto?.IPI?.IPITrib) contar(x.cstIpiTrib, String(d.imposto.IPI.IPITrib.CST))
      if (d.imposto?.IPI?.IPINT) contar(x.cstIpiNt, String(d.imposto.IPI.IPINT.CST))
      const pis = d.imposto?.PIS ?? {}
      contar(x.cstPis, String(pis[Object.keys(pis)[0]]?.CST))
      contar(x.fcp, Number(g.pFCP ?? 0))
      contar(x.cBenef, `${g.CST}:${d.prod.cBenef ?? ''}`)
      doXml.set(k, x)
    }
  }
}
// Regra EXATA por NCM × CFOP × UF destino tirada da nota autorizada mais recente: quando existe, vale mais que
// a média do faturamento do Calcgraf (que mistura notas de alíquotas diferentes).
interface Exato { data: string; nNF: string; cstIcms: string; pIcms: number; pRed: number; pFcp: number; cstIpi: string | null; pIpi: number; cstPis: string; pPis: number; cstCof: string; pCof: number }
const exato = new Map<string, Exato>()
const exatoTodas = new Map<string, Exato[]>()
if (existsSync(pastaXml)) {
  const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false })
  const lista = <T>(v: T | T[] | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v])
  const n = (v: unknown) => Number(v ?? 0) || 0
  for (const f of readdirSync(pastaXml).filter((x) => x.toLowerCase().endsWith('.xml'))) {
    const inf = parser.parse(readFileSync(join(pastaXml, f), 'utf8')).nfeProc?.NFe?.infNFe
    if (!inf || String(inf.ide?.tpNF) !== '1') continue
    const uf = String(inf.dest?.enderDest?.UF ?? '')
    const data = String(inf.ide?.dhEmi ?? '')
    for (const d of lista(inf.det) as any[]) {
      const ic = d.imposto?.ICMS ?? {}
      const g = ic[Object.keys(ic)[0]] ?? {}
      const ipi = d.imposto?.IPI ?? {}
      const ipiG = ipi.IPITrib ?? ipi.IPINT ?? {}
      const pis = d.imposto?.PIS ?? {}
      const pg = pis[Object.keys(pis)[0]] ?? {}
      const cof = d.imposto?.COFINS ?? {}
      const cg = cof[Object.keys(cof)[0]] ?? {}
      const k = `${String(d.prod.NCM)}|${String(d.prod.CFOP)}|${uf}`
      // CST 51 = diferimento do cliente (tratado no cadastro do cliente), não é regra da operação.
      if (String(g.CST ?? '') === '51') continue
      const lista2 = exatoTodas.get(k) ?? []
      exatoTodas.set(k, lista2)
      lista2.push({
        data,
        nNF: String(inf.ide?.nNF ?? ''),
        cstIcms: String(g.CST ?? g.CSOSN ?? '00').padStart(2, '0'),
        pIcms: n(g.pICMS),
        pRed: n(g.pRedBC),
        pFcp: n(g.pFCP),
        cstIpi: ipiG.CST != null ? String(ipiG.CST).padStart(2, '0') : null,
        pIpi: n(ipiG.pIPI),
        cstPis: String(pg.CST ?? '08').padStart(2, '0'),
        pPis: n(pg.pPIS),
        cstCof: String(cg.CST ?? pg.CST ?? '08').padStart(2, '0'),
        pCof: n(cg.pCOFINS),
      })
    }
  }
}
// Por operação: o conjunto de tributos mais frequente (empate → nota mais recente).
for (const [k, ls] of exatoTodas) {
  const cont = new Map<string, { n: number; e: Exato }>()
  for (const e of ls) {
    const t = JSON.stringify([e.cstIcms, e.pIcms, e.pRed, e.pFcp, e.cstIpi, e.pIpi, e.cstPis, e.pPis, e.cstCof, e.pCof])
    const c = cont.get(t)
    if (!c) cont.set(t, { n: 1, e })
    else {
      c.n++
      if (e.data > c.e.data) c.e = e
    }
  }
  const melhor = [...cont.values()].sort((a, b) => b.n - a.n || (b.e.data > a.e.data ? 1 : -1))[0]
  if (melhor) exato.set(k, melhor.e)
}

const cBenefPorCst = new Map<string, Map<string, number>>()
for (const x of doXml.values()) {
  for (const [k, n] of x.cBenef) {
    const [cst, cod] = k.split(':')
    if (!cod) continue
    const m = cBenefPorCst.get(cst) ?? new Map<string, number>()
    m.set(cod, (m.get(cod) ?? 0) + n)
    cBenefPorCst.set(cst, m)
  }
}
const variacoes = (m: Map<number, number>) =>
  [...m.entries()].length > 1 ? [...m.entries()].sort((a, b) => b[1] - a[1]).map(([v, n]) => `${v}% (${n})`) : []

const regras = [...grupos.values()].map((g) => {
  const pIcms = moda(g.icms)
  const pIpi = moda(g.ipi)
  const pPis = moda(g.pis)
  const pCof = moda(g.cof)
  const red = moda(g.red)
  const pendencias: string[] = []
  const origem: string[] = []
  const xml = doXml.get(`${g.cfop}|${pIcms > 0 ? 'T' : 'Z'}`)
  let cstIcms = modaK(xml?.cstIcms) ?? g.cstIcms ?? '00'
  if (xml) origem.push('CST pelos XMLs autorizados')
  if (!xml && pIcms === 0 && cstIcms === '00') {
    pendencias.push('CST ICMS 00 sem destaque de ICMS e sem XML de exemplo (confirmar 40/41/50/90)')
  }
  if (pIcms > 0 && ['40', '41', '50', '60'].includes(cstIcms)) pendencias.push(`CST ICMS ${cstIcms} com alíquota ${pIcms}%`)
  if (red > 0 && cstIcms === '00') cstIcms = '20'
  // IPI: nos XMLs, alíquota > 0 sai como IPITrib (50); alíquota zero como IPINT (51/53).
  let cstIpi: string | null
  let ipiAliq = pIpi
  if (xml) {
    const trib = modaK(xml.cstIpiTrib)
    const nt = modaK(xml.cstIpiNt)
    cstIpi = pIpi > 0 && trib ? trib : nt ?? trib ?? null
    if (cstIpi && !['00', '49', '50', '99'].includes(cstIpi)) ipiAliq = 0
  } else {
    cstIpi = g.cstIpi ?? (pIpi > 0 ? '50' : null)
    if (pIpi > 0 && !g.cstIpi) pendencias.push(`IPI ${pIpi}% sem CST no cadastro do CFOP e sem XML de exemplo`)
  }
  const cstPisXml = modaK(xml?.cstPis)
  if ((pPis > 0 || pCof > 0) && !g.cstPis && !cstPisXml) pendencias.push('PIS/Cofins sem CST no cadastro do CFOP')
  const fcpXml = modaK(xml?.fcp) ?? 0
  const fcpAliquota = fcpXml > 0 && g.ufDestino === ufOrigem ? fcpXml : null
  if (!xml && ufOrigem === 'RJ' && g.ufDestino === 'RJ' && pIcms === 20) pendencias.push('FECP do RJ: sem XML de exemplo desta operação')
  const v = [...variacoes(g.icms).map((x) => `ICMS ${x}`), ...variacoes(g.ipi).map((x) => `IPI ${x}`)]
  // Operação com pendência e com nota real da mesma NCM × CFOP × UF: os tributos da nota resolvem a pendência.
  // (Sem pendência a regra pela média do faturamento continua, já conferida contra os XMLs.)
  // Remessas, bonificações, devoluções e outras saídas (CFOP x2xx/x9xx) variam por operação: também seguem a
  // nota real da mesma NCM × CFOP × UF (o conjunto de tributos mais frequente).
  const operacaoEspecial = /^[56][29]/.test(g.cfop)
  const ex = pendencias.length > 0 || operacaoEspecial ? exato.get(`${g.ncm}|${g.cfop}|${g.ufDestino}`) : undefined
  if (ex) {
    return {
      ncm: g.ncm,
      cfop: g.cfop,
      operacao: g.nomeCfop,
      ufOrigem,
      ufDestino: g.ufDestino,
      regimeTributario: 3,
      itensNoPeriodo: g.itens,
      icmsAliquota: ex.pIcms,
      icmsCst: ex.cstIcms,
      icmsReducao: ex.pRed,
      fcpAliquota: ex.pFcp > 0 ? ex.pFcp : null,
      ipiAliquota: ex.cstIpi && ['00', '49', '50', '99'].includes(ex.cstIpi) ? ex.pIpi : 0,
      ipiCst: ex.cstIpi,
      pisAliquota: ex.pPis,
      pisCst: ex.cstPis,
      cofinsAliquota: ex.pCof,
      cofinsCst: ex.cstCof,
      variacoes: v,
      origem: [`Tributos da NF-e ${ex.nNF} (${ex.data.slice(0, 10)}), mesma NCM, CFOP e UF`],
      pendencias: [] as string[],
    }
  }
  return {
    ncm: g.ncm,
    cfop: g.cfop,
    operacao: g.nomeCfop,
    ufOrigem,
    ufDestino: g.ufDestino,
    regimeTributario: 3,
    itensNoPeriodo: g.itens,
    icmsAliquota: pIcms,
    icmsCst: cstIcms,
    icmsReducao: red,
    fcpAliquota,
    ipiAliquota: ipiAliq,
    ipiCst: cstIpi,
    pisAliquota: pPis,
    pisCst: cstPisXml ?? g.cstPis ?? (pPis > 0 ? '01' : '08'),
    cofinsAliquota: pCof,
    cofinsCst: cstPisXml ?? g.cstCofins ?? g.cstPis ?? (pCof > 0 ? '01' : '08'),
    variacoes: v,
    origem,
    pendencias,
  }
}).sort((a, b) => b.itensNoPeriodo - a.itensNoPeriodo)

mkdirSync(join(process.cwd(), 'cartoon', 'export'), { recursive: true })
const destino = join(process.cwd(), 'cartoon', 'export', 'regras-tributarias-simulacao.json')
const cBenef = Object.fromEntries([...cBenefPorCst.entries()].map(([cst, m]) => [cst.padStart(2, '0'), modaK(m)]))
writeFileSync(destino, JSON.stringify({ ano, ufOrigem, geradoEm: new Date().toISOString(), cBenefPorCst: cBenef, regras }, null, 2), 'utf8')
console.log(`cBenef por CST (dos XMLs): ${JSON.stringify(cBenef)}`)

const porCfop = new Map<string, { regras: number; itens: number; pend: number }>()
for (const r of regras) {
  const x = porCfop.get(r.cfop) ?? { regras: 0, itens: 0, pend: 0 }
  x.regras++
  x.itens += r.itensNoPeriodo
  if (r.pendencias.length) x.pend++
  porCfop.set(r.cfop, x)
}
console.log(`Regras simuladas: ${regras.length} (NCM × CFOP × UF destino), ${ano}, origem ${ufOrigem}`)
console.log(`Com pendência: ${regras.filter((r) => r.pendencias.length).length} | Com variação de alíquota: ${regras.filter((r) => r.variacoes.length).length}`)
console.log('CFOP   regras  itens  c/pendência')
for (const [c, x] of [...porCfop.entries()].sort((a, b) => b[1].itens - a[1].itens)) {
  console.log(`${c}   ${String(x.regras).padStart(5)} ${String(x.itens).padStart(6)} ${String(x.pend).padStart(8)}`)
}
const tiposPend = new Map<string, number>()
for (const r of regras) for (const p of r.pendencias) {
  const k = p.replace(/\d+(\.\d+)?%/g, 'X%').replace(/CST ICMS \d+/g, 'CST ICMS NN')
  tiposPend.set(k, (tiposPend.get(k) ?? 0) + 1)
}
console.log('\nPendências (tipo → regras):')
for (const [k, n] of [...tiposPend.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${k}`)
console.log(`\nArquivo: ${destino}`)
