/**
 * Importa as transportadoras da base de referência (os nomes usados como transportador no cadastro
 * dos clientes) e vincula cada cliente à sua transportadora padrão (Cliente.transportadoraId).
 *
 * Padrão = SIMULAÇÃO. Só grava com --apply. Casa por CNPJ: transportadora existente não é alterada;
 * cliente que já tem transportadora no Vizor não é alterado.
 *
 * Uso:
 *   node scripts/importar-transportadoras-calcgraf.mjs --exportar
 *   node scripts/importar-transportadoras-calcgraf.mjs --empresa <id> [--apply]   (conexão em DATABASE_URL_PROD ou DATABASE_URL)
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const OUT = path.join('cartoon', 'export')
const ARQ = path.join(OUT, 'calcgraf-transportadoras.json')
const BASE = process.env.CALCGRAF_DB || 'CalcgrafCartonWega2026'
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const dig = (v) => String(v ?? '').replace(/\D/g, '')
const txt = (v, n) => {
  const s = String(v ?? '').trim()
  return s ? s.slice(0, n) : null
}

function queryJson(sql) {
  fs.mkdirSync(OUT, { recursive: true })
  const tmp = path.join(OUT, `_raw-${Date.now()}.tmp`)
  execFileSync('sqlcmd', ['-S', 'localhost', '-E', '-C', '-d', BASE, '-y', '0', '-u', '-Q', `SET NOCOUNT ON; ${sql} FOR JSON PATH`, '-o', tmp], { maxBuffer: 256 * 1024 * 1024 })
  const t = fs.readFileSync(tmp).toString('utf16le').replace(/^\uFEFF/, '').replace(/\r?\n/g, '').trim()
  fs.rmSync(tmp, { force: true })
  return !t || t === 'NULL' ? [] : JSON.parse(t)
}

if (process.argv.includes('--exportar')) {
  const transportadoras = queryJson(`SELECT n.Codigo AS codigo, n.RazaoSocial AS razao, n.NomePrincipal AS fantasia, n.CNPJCPF AS doc,
      n.IE AS ie, n.Fone AS fone, n.Ativo AS ativo
    FROM Nomes n WHERE n.Codigo IN (SELECT DISTINCT x.CodTransportador FROM NomesxClientes x WHERE x.CodTransportador IS NOT NULL AND x.CodTransportador <> 0)`)
  const vinculos = queryJson(`SELECT c.CNPJCPF AS clienteDoc, x.CodTransportador AS codTransp
    FROM NomesxClientes x JOIN Nomes c ON c.Codigo = x.codEmpresa
    WHERE x.CodTransportador IS NOT NULL AND x.CodTransportador <> 0`)
  fs.writeFileSync(ARQ, JSON.stringify({ transportadoras, vinculos }, null, 1))
  console.log(`Exportado: ${transportadoras.length} transportadoras, ${vinculos.length} clientes com transportador → ${ARQ}`)
  process.exit(0)
}

const empresaId = arg('empresa')
const apply = process.argv.includes('--apply')
const url = process.env.DATABASE_URL_PROD || process.env.DATABASE_URL
if (!empresaId || !url) {
  console.error('Informe --empresa <id> e a conexão em DATABASE_URL_PROD (ou DATABASE_URL).')
  process.exit(1)
}
if (!fs.existsSync(ARQ)) {
  console.error(`Rode antes: node scripts/importar-transportadoras-calcgraf.mjs --exportar`)
  process.exit(1)
}
const { transportadoras, vinculos } = JSON.parse(fs.readFileSync(ARQ, 'utf8'))

const db = new pg.Client({ connectionString: url, ssl: url.includes('localhost') ? false : { rejectUnauthorized: false } })
await db.connect()
try {
  await db.query('BEGIN')
  const { rows: existentes } = await db.query('SELECT id, cnpj FROM transportadora WHERE empresa_id = $1', [empresaId])
  const porDoc = new Map(existentes.map((t) => [dig(t.cnpj), t.id]))
  const porCodigo = new Map()
  let criadas = 0
  let jaExistiam = 0
  let semCnpj = 0
  for (const t of transportadoras) {
    const doc = dig(t.doc)
    if (!doc) { semCnpj++; continue }
    let id = porDoc.get(doc)
    if (id) jaExistiam++
    else {
      const r = await db.query(
        `INSERT INTO transportadora (id, empresa_id, razao_social, nome_fantasia, cnpj, insc_estadual, telefone, status, criado_em, atualizado_em)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, now(), now()) RETURNING id`,
        [empresaId, txt(t.razao, 200) ?? doc, txt(t.fantasia, 200), doc, txt(t.ie, 20), txt(t.fone, 20), t.ativo !== false && t.ativo !== 0],
      )
      id = r.rows[0].id
      porDoc.set(doc, id)
      criadas++
      console.log(`  + ${t.razao} (${doc})`)
    }
    porCodigo.set(t.codigo, id)
  }

  const { rows: clientes } = await db.query('SELECT id, cpf_cnpj, transportadora_id FROM cliente WHERE empresa_id = $1', [empresaId])
  const clientePorDoc = new Map(clientes.map((c) => [dig(c.cpf_cnpj), c]))
  let vinculados = 0
  let jaTinham = 0
  let semCliente = 0
  for (const v of vinculos) {
    const c = clientePorDoc.get(dig(v.clienteDoc))
    const tId = porCodigo.get(v.codTransp)
    if (!c || !tId) { semCliente++; continue }
    if (c.transportadora_id) { jaTinham++; continue }
    await db.query('UPDATE cliente SET transportadora_id = $1, atualizado_em = now() WHERE id = $2 AND empresa_id = $3', [tId, c.id, empresaId])
    vinculados++
  }

  console.log(`Transportadoras: ${criadas} criadas, ${jaExistiam} já existiam, ${semCnpj} sem CNPJ (ignoradas).`)
  console.log(`Clientes: ${vinculados} vinculados, ${jaTinham} já tinham transportadora, ${semCliente} sem cliente/transportadora correspondente.`)
  if (apply) {
    await db.query('COMMIT')
    console.log('GRAVADO.')
  } else {
    await db.query('ROLLBACK')
    console.log('SIMULAÇÃO (nada gravado). Use --apply para gravar.')
  }
} catch (e) {
  await db.query('ROLLBACK').catch(() => {})
  throw e
} finally {
  await db.end()
}
