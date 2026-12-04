/**
 * Carrega na tabela de NCM do Vizor (ncm.aliq_ipi) a alíquota de IPI dos NCMs usados pela empresa,
 * lida da base de referência (ClassFiscal). Não é a TIPI inteira: só os NCMs cadastrados lá.
 * Isento de IPI → 0. Só preenche NCM com IPI vazio, salvo --sobrescrever.
 *
 * Padrão = SIMULAÇÃO. Só com --apply.
 * Uso:
 *   node scripts/carregar-ipi-ncm-calcgraf.mjs --exportar
 *   $env:DATABASE_URL="<conexão>"; node scripts/carregar-ipi-ncm-calcgraf.mjs [--apply] [--sobrescrever]
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const OUT = path.join('cartoon', 'export')
const ARQ = path.join(OUT, 'calcgraf-ipi-ncm.json')
const BASE = process.env.CALCGRAF_DB || 'CalcgrafCartonWega2026'

if (process.argv.includes('--exportar')) {
  fs.mkdirSync(OUT, { recursive: true })
  const tmp = path.join(OUT, `_raw-${Date.now()}.tmp`)
  execFileSync('sqlcmd', ['-S', 'localhost', '-E', '-C', '-d', BASE, '-y', '0', '-u', '-Q',
    'SET NOCOUNT ON; SELECT ClassFiscal AS ncm, Nome AS nome, AliquotaIpi AS ipi, IsentoIpi AS isento FROM ClassFiscal FOR JSON PATH', '-o', tmp])
  const t = fs.readFileSync(tmp).toString('utf16le').replace(/^\uFEFF/, '').replace(/\r?\n/g, '').trim()
  fs.rmSync(tmp, { force: true })
  const linhas = !t || t === 'NULL' ? [] : JSON.parse(t)
  fs.writeFileSync(ARQ, JSON.stringify(linhas), 'utf8')
  console.log(`Exportado: ${linhas.length} NCMs → ${ARQ}`)
  process.exit(0)
}

const aplicar = process.argv.includes('--apply')
const sobrescrever = process.argv.includes('--sobrescrever')
if (!process.env.DATABASE_URL) {
  console.error('Informe DATABASE_URL (ou rode antes com --exportar)')
  process.exit(1)
}
const base = JSON.parse(fs.readFileSync(ARQ, 'utf8'))
const porNcm = new Map()
for (const l of base) {
  const ncm = String(l.ncm ?? '').replace(/\D/g, '')
  if (ncm.length !== 8) continue
  const ipi = Number(l.isento) !== 0 ? 0 : Math.max(0, Number(l.ipi ?? 0))
  if (!porNcm.has(ncm)) porNcm.set(ncm, ipi)
}
const url = String(process.env.DATABASE_URL).trim().replace(/^["'<]+|["'>]+$/g, '')
const db = new pg.Client({ connectionString: url, ssl: url.includes('localhost') ? false : { rejectUnauthorized: false } })
await db.connect()
console.log(`Banco: ${new URL(url).hostname}`)
try {
  const { rows } = await db.query(`SELECT codigo, aliq_ipi FROM ncm WHERE codigo = ANY($1)`, [[...porNcm.keys()]])
  const existentes = new Map(rows.map((r) => [r.codigo, r.aliq_ipi]))
  const atualizar = []
  const divergentes = []
  for (const [ncm, ipi] of porNcm) {
    if (!existentes.has(ncm)) continue
    const atual = existentes.get(ncm)
    if (atual == null || sobrescrever) atualizar.push({ ncm, ipi })
    else if (Number(atual) !== ipi) divergentes.push(`${ncm}: Vizor ${Number(atual)}% · base ${ipi}%`)
  }
  console.log({
    ncmsNaBase: porNcm.size,
    encontradosNaTabelaVizor: existentes.size,
    naoExistemNoVizor: porNcm.size - existentes.size,
    atualizar: atualizar.length,
    comIpi: atualizar.filter((a) => a.ipi > 0).length,
    jaPreenchidosDiferentes: divergentes.length,
  })
  for (const d of divergentes.slice(0, 10)) console.log('  ≠', d)
  for (const n of [...porNcm.keys()].filter((k) => !existentes.has(k)).slice(0, 10)) console.log('  ? NCM não está na tabela do Vizor:', n)
  if (!aplicar) {
    console.log('SIMULAÇÃO: nada gravado. Use --apply para gravar.')
  } else {
    await db.query('BEGIN')
    for (const a of atualizar) await db.query(`UPDATE ncm SET aliq_ipi = $1 WHERE codigo = $2`, [a.ipi, a.ncm])
    await db.query('COMMIT')
    console.log(`GRAVADO: IPI em ${atualizar.length} NCM(s).`)
  }
} catch (e) {
  await db.query('ROLLBACK').catch(() => {})
  throw e
} finally {
  await db.end()
}
