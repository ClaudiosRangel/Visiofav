/**
 * Compara, item a item, os tributos das notas de saída do Calcgraf (base restaurada no SQL Server local) com
 * o cálculo do Vizor: PIS/Cofins sobre o valor sem ICMS (motor) e IBS/CBS (reforma-tributaria.ts).
 * SOMENTE LEITURA do SQL Server local. Uso:
 *   npx tsx scripts/comparar-tributos-calcgraf.ts [--ano 2026] [--banco CalcgrafCartonWega2026]
 * Saída: resumo por CFOP (itens, divergências > R$ 0,01) e as 10 maiores diferenças.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { calcularIbsCbs, configPadrao } from '../src/modules/fiscal/reforma-tributaria/reforma-tributaria'

const arg = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : d
}
const ano = Number(arg('ano', '2026'))
const banco = arg('banco', 'CalcgrafCartonWega2026')

const sql = `SET NOCOUNT ON;
SELECT f.Cfop AS cfop, i.ValorMercadoria AS vm, ISNULL(i.ValorDesconto,0) AS vd, ISNULL(i.ValorFreteRateio,0) AS fr,
  ISNULL(i.impostoIcms,0) AS icms, ISNULL(i.AliqPis,0) AS pPis, ISNULL(i.ValorPis,0) AS pis, ISNULL(i.AliqCofins,0) AS pCof,
  ISNULL(i.ValorCofins,0) AS cof, ISNULL(i.CbsIbsBaseCalculo,0) AS base, ISNULL(i.CbsValor,0) AS cbs, ISNULL(i.IbsValor,0) AS ibs,
  ISNULL(i.CbsAliquota,0) AS pCbs
FROM DadosFiscaisItens i JOIN DadosFiscais d ON d.Codigo = i.CodDadosFiscais JOIN FatCfop f ON f.Codigo = i.CodCfop
WHERE d.Tipo = 'S' AND YEAR(d.DataEmissao) = ${ano} AND i.CbsAliquota > 0
FOR JSON PATH`

const dir = mkdtempSync(join(tmpdir(), 'cmp-'))
const sqlFile = join(dir, 'q.sql')
const outFile = join(dir, 'q.out')
writeFileSync(sqlFile, sql, 'utf8')
execFileSync('sqlcmd', ['-S', 'localhost', '-E', '-C', '-d', banco, '-y', '0', '-u', '-i', sqlFile, '-o', outFile], { stdio: 'ignore' })
const bruto = readFileSync(outFile).toString('utf16le').replace(/^\uFEFF/, '').replace(/\r?\n/g, '')
const linhas: Array<Record<string, number | string>> = JSON.parse(bruto.slice(bruto.indexOf('[')))

const cfg = configPadrao('REAL')
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
type Res = { itens: number; pis: number; cof: number; base: number; cbs: number; ibs: number }
const porCfop = new Map<string, Res>()
const piores: Array<{ cfop: string; campo: string; calgraf: number; vizor: number }> = []

for (const l of linhas) {
  const n = (k: string) => Number(l[k] ?? 0)
  const cfop = String(l.cfop)
  const valor = n('vm') - n('vd') + n('fr')
  const basePis = Math.max(0, valor - n('icms'))
  const pisV = r2((basePis * n('pPis')) / 100)
  const cofV = r2((basePis * n('pCof')) / 100)
  const g = calcularIbsCbs({ valor, valorIcms: n('icms'), valorPisCofins: n('pis') + n('cof'), ano, cst: '000', cClassTrib: '000001' }, cfg)!
  const r = porCfop.get(cfop) ?? { itens: 0, pis: 0, cof: 0, base: 0, cbs: 0, ibs: 0 }
  r.itens++
  const conf = (campo: keyof Res, cg: number, vz: number) => {
    if (Math.abs(r2(cg) - vz) > 0.011) {
      ;(r[campo] as number)++
      piores.push({ cfop, campo, calgraf: r2(cg), vizor: vz })
    }
  }
  if (n('pPis') > 0) conf('pis', n('pis'), pisV)
  if (n('pCof') > 0) conf('cof', n('cof'), cofV)
  conf('base', n('base'), g.vBC)
  conf('cbs', n('cbs'), g.vCBS)
  conf('ibs', n('ibs'), g.vIBS)
  porCfop.set(cfop, r)
}

console.log(`Itens comparados (${ano}): ${linhas.length}`)
console.log('CFOP      itens  ≠PIS  ≠COF  ≠base  ≠CBS  ≠IBS')
for (const [cfop, r] of [...porCfop.entries()].sort((a, b) => b[1].itens - a[1].itens)) {
  console.log(`${cfop.padEnd(9)} ${String(r.itens).padStart(5)} ${String(r.pis).padStart(5)} ${String(r.cof).padStart(5)} ${String(r.base).padStart(6)} ${String(r.cbs).padStart(5)} ${String(r.ibs).padStart(5)}`)
}
piores.sort((a, b) => Math.abs(b.calgraf - b.vizor) - Math.abs(a.calgraf - a.vizor))
console.log('\nMaiores diferenças:')
for (const p of piores.slice(0, 10)) console.log(`${p.cfop} ${p.campo}: Calcgraf ${p.calgraf} × Vizor ${p.vizor}`)
