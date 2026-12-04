/**
 * Preenche o código IBGE do município (cliente.codigo_municipio) pelo nome da cidade + UF,
 * usando a lista oficial do IBGE (servicodados.ibge.gov.br). Exigido na NF-e.
 *
 * Padrão = SIMULAÇÃO (não grava). Só com --apply. Só preenche cliente com código vazio ou inválido
 * (≠ 7 dígitos); nunca sobrescreve código válido. Casamento por nome normalizado (sem acento,
 * maiúsculas, sem pontuação); nome ambíguo ou inexistente fica de fora e é listado.
 * Também corrige a grafia da cidade para o nome oficial quando casar só por normalização.
 *
 * Uso:
 *   $env:DATABASE_URL="<conexão>"; node scripts/preencher-municipio-ibge-clientes.mjs --empresa <id> [--apply]
 */
import pg from 'pg'

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const empresaId = arg('empresa')
const aplicar = process.argv.includes('--apply')
if (!empresaId || !process.env.DATABASE_URL) {
  console.error('Informe --empresa <empresaId> e DATABASE_URL')
  process.exit(1)
}
const norm = (s) =>
  String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

const cacheUf = new Map()
async function municipiosDaUf(uf) {
  if (cacheUf.has(uf)) return cacheUf.get(uf)
  const r = await fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${uf}/municipios`)
  if (!r.ok) throw new Error(`IBGE ${uf}: HTTP ${r.status}`)
  const lista = await r.json()
  const porNome = new Map()
  for (const m of lista) {
    const k = norm(m.nome)
    porNome.set(k, porNome.has(k) ? null : { codigo: String(m.id), nome: m.nome })
  }
  cacheUf.set(uf, porNome)
  return porNome
}

const urlBanco = String(process.env.DATABASE_URL).trim().replace(/^["'<]+|["'>]+$/g, '')
const db = new pg.Client({ connectionString: urlBanco, ssl: urlBanco.includes('localhost') ? false : { rejectUnauthorized: false } })
await db.connect()
console.log(`Banco: ${new URL(urlBanco).hostname}`)
try {
  const { rows } = await db.query(
    `SELECT id, razao_social, cidade, uf, codigo_municipio FROM cliente
      WHERE empresa_id = $1 AND (codigo_municipio IS NULL OR codigo_municipio !~ '^[0-9]{7}$')`,
    [empresaId],
  )
  const updates = []
  const semCidade = []
  const naoCasou = []
  for (const c of rows) {
    const uf = String(c.uf ?? '').trim().toUpperCase()
    if (!c.cidade || !/^[A-Z]{2}$/.test(uf)) { semCidade.push(c); continue }
    let mun = null
    try {
      const porNome = await municipiosDaUf(uf)
      mun = porNome.get(norm(c.cidade)) ?? null
      // variações comuns: "S." → "SAO", "STA" → "SANTA"
      if (!mun) mun = porNome.get(norm(c.cidade).replace(/^S /, 'SAO ').replace(/^STA /, 'SANTA ').replace(/^STO /, 'SANTO ')) ?? null
    } catch (e) {
      console.error(String(e.message))
    }
    if (!mun) { naoCasou.push(c); continue }
    updates.push({ id: c.id, codigo: mun.codigo, nome: mun.nome, nomeAntes: c.cidade })
  }
  console.log({
    clientesSemCodigo: rows.length,
    preencher: updates.length,
    grafiaCorrigida: updates.filter((u) => u.nome !== u.nomeAntes).length,
    semCidadeOuUf: semCidade.length,
    cidadeNaoEncontrada: naoCasou.length,
  })
  for (const c of naoCasou.slice(0, 25)) console.log(`  ? ${c.cidade}/${c.uf} — ${c.razao_social}`)
  if (!aplicar) {
    console.log('SIMULAÇÃO: nada gravado. Use --apply para gravar.')
  } else {
    await db.query('BEGIN')
    for (const u of updates) {
      await db.query(`UPDATE cliente SET codigo_municipio = $1, cidade = $2 WHERE id = $3 AND empresa_id = $4`, [u.codigo, u.nome, u.id, empresaId])
    }
    await db.query('COMMIT')
    console.log(`GRAVADO: ${updates.length} cliente(s) com código IBGE.`)
  }
} catch (e) {
  await db.query('ROLLBACK').catch(() => {})
  throw e
} finally {
  await db.end()
}
