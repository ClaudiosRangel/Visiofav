// Ajusta o acerto por cor da Roland RZU 2 cores (ROLAND-RZU2) da Carton Wega para 90 min, como na base
// de referência (1 cor = 1h30, 2 cores = 3h00 nos cálculos recentes). Era 45 (metade).
// Sem --apply só mostra antes/depois. Conexão por DATABASE_URL ou DATABASE_URL_PROD (nunca no arquivo).
//   node --env-file=<arquivo> scripts/ajustar-roland-rzu2-acerto-wega.mjs [--apply]
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const CODIGO = 'ROLAND-RZU2'
const ACERTO_POR_COR = 90
const APPLY = process.argv.includes('--apply')
const url = process.env.DATABASE_URL || process.env.DATABASE_URL_PROD
if (!url) throw new Error('Defina DATABASE_URL ou DATABASE_URL_PROD')

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
try {
  const sel = `SELECT id, codigo, descricao, velocidade, acerto_por_cor_min, tempo_setup_min FROM centro_producao WHERE empresa_id=$1 AND codigo=$2`
  const antes = await c.query(sel, [EMPRESA, CODIGO])
  if (antes.rowCount !== 1) throw new Error(`Esperava 1 centro ${CODIGO}, achou ${antes.rowCount}`)
  console.log('ANTES ', JSON.stringify(antes.rows[0]))
  if (!APPLY) {
    console.log('DEPOIS (simulado)', JSON.stringify({ ...antes.rows[0], acerto_por_cor_min: ACERTO_POR_COR }))
    console.log('Para gravar, rode com --apply.')
  } else {
    await c.query('BEGIN')
    const r = await c.query(`UPDATE centro_producao SET acerto_por_cor_min=$3, atualizado_em=now() WHERE id=$1 AND empresa_id=$2`, [
      antes.rows[0].id,
      EMPRESA,
      ACERTO_POR_COR,
    ])
    if (r.rowCount !== 1) throw new Error(`Esperava 1 linha, atualizou ${r.rowCount}`)
    await c.query('COMMIT')
    console.log('DEPOIS', JSON.stringify((await c.query(sel, [EMPRESA, CODIGO])).rows[0]))
  }
} catch (e) {
  await c.query('ROLLBACK').catch(() => {})
  console.error('ERRO (nada gravado):', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
