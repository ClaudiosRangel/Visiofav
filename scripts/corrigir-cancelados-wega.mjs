// Pedidos/Propostas CANCELADOS (ou PERDIDOS) da Carton Wega cuja situação interna ficou parada
// (ex.: estado CANCELADO, status macro "Em orçamento", setor com relógio correndo).
// Acerta situação interna, status macro e setor para o estado terminal. Sem --apply só lista.
// Conexão por DATABASE_URL ou DATABASE_URL_PROD (nunca no arquivo).
//   node --env-file=<arquivo> scripts/corrigir-cancelados-wega.mjs [--apply]
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const APPLY = process.argv.includes('--apply')
const url = process.env.DATABASE_URL || process.env.DATABASE_URL_PROD
if (!url) throw new Error('Defina DATABASE_URL ou DATABASE_URL_PROD')

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
const sel = `SELECT id, numero, estado, situacao_interna, status_macro, setor_responsavel FROM pedido_proposta
  WHERE empresa_id=$1 AND estado IN ('CANCELADO','PERDIDO') AND (situacao_interna IS DISTINCT FROM estado OR status_macro IS DISTINCT FROM estado OR setor_responsavel IS NOT NULL)
  ORDER BY numero`
try {
  const r = await c.query(sel, [EMPRESA])
  for (const x of r.rows) console.log('ANTES ', JSON.stringify(x), '->', `situacao/macro=${x.estado}, setor=null`)
  console.log(`${r.rowCount} pedido(s)`)
  if (!APPLY) {
    console.log('Para gravar, rode com --apply.')
  } else if (r.rowCount > 0) {
    await c.query('BEGIN')
    const u = await c.query(
      `UPDATE pedido_proposta SET situacao_interna=estado, status_macro=estado, setor_responsavel=NULL, atualizado_em=now()
        WHERE empresa_id=$1 AND id = ANY($2)`,
      [EMPRESA, r.rows.map((x) => x.id)],
    )
    if (u.rowCount !== r.rowCount) throw new Error(`Esperava ${r.rowCount}, atualizou ${u.rowCount}`)
    await c.query('COMMIT')
    console.log('Gravado:', u.rowCount)
  }
} catch (e) {
  await c.query('ROLLBACK').catch(() => {})
  console.error('ERRO (nada gravado):', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
