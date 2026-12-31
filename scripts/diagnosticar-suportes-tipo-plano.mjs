/**
 * Diagnóstico (SOMENTE LEITURA): por que um papel não aparece no Suporte de um tipo de plano.
 *
 * Mostra, para os tipos de plano com o nome informado (ex.: "Cartão"), as famílias de suporte permitidas
 * (relação PLANO -> SUPORTE do cadastro) e, para os papéis que contêm o texto buscado (ex.: "stora"),
 * a família de cada um e se ela está entre as permitidas. Não grava nada.
 *
 * Uso (PowerShell):
 *   node --env-file=C:\Users\caioe\.visiofab-prod.env scripts/diagnosticar-suportes-tipo-plano.mjs --empresa <id> --plano "Cartão" --papel stora
 */
import pg from 'pg'

const args = process.argv.slice(2)
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const empresaId = arg('--empresa')
const plano = arg('--plano') ?? 'Cartão'
const papel = arg('--papel') ?? 'stora'
const url = process.env.DATABASE_URL_PROD || process.env.DATABASE_URL
if (!empresaId || !url) { console.error('Informe --empresa e defina DATABASE_URL_PROD ou DATABASE_URL.'); process.exit(1) }

const c = new pg.Client({ connectionString: url, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : { rejectUnauthorized: false } })
await c.connect()
try {
  await c.query('BEGIN READ ONLY')
  const tipos = (await c.query(`SELECT id, nome FROM tipo_plano_grafico WHERE empresa_id=$1 AND nome ILIKE $2`, [empresaId, plano])).rows
  if (!tipos.length) console.log(`Nenhum tipo de plano "${plano}".`)
  const permitidas = new Set()
  for (const t of tipos) {
    const fam = (await c.query(
      `SELECT s.id, s.descricao FROM relacao_cadastro_grafico r JOIN suporte_grafico s ON s.id = r.id_destino
        WHERE r.empresa_id=$1 AND r.tipo_origem='PLANO' AND r.id_origem=$2 AND r.tipo_destino='SUPORTE' ORDER BY s.descricao`,
      [empresaId, t.id],
    )).rows
    console.log(`\nTipo de plano "${t.nome}" (${t.id}): ${fam.length} famílias de suporte permitidas${fam.length ? '' : ' (sem restrição)'}`)
    for (const f of fam) { permitidas.add(f.id); console.log(`  - ${f.descricao.trim()}  [${f.id}]`) }
  }
  const papeis = (await c.query(
    `SELECT p.descricao, p.gramatura, p.preco_unitario, p.suporte_id, s.descricao AS familia
       FROM preco_materia_prima p LEFT JOIN suporte_grafico s ON s.id = p.suporte_id
      WHERE p.empresa_id=$1 AND p.tipo='PAPEL' AND p.status AND p.descricao ILIKE $2 ORDER BY p.descricao, p.gramatura LIMIT 60`,
    [empresaId, `%${papel}%`],
  )).rows
  console.log(`\nPapéis com "${papel}": ${papeis.length}`)
  for (const p of papeis) {
    const ok = p.suporte_id && permitidas.has(p.suporte_id)
    console.log(`  ${ok ? 'PERMITIDO ' : 'FORA      '} ${p.descricao.trim()} ${p.gramatura ?? ''} · R$ ${Number(p.preco_unitario).toFixed(2)}/kg · família: ${p.familia ? p.familia.trim() : '(sem família)'}`)
  }
  await c.query('ROLLBACK')
} finally {
  await c.end()
}
