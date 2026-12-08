// Atualiza o preço/kg do Billerud Board 251 da Carton Wega para o valor atual da tabela de referência (6,65).
// Uso: DATABASE_URL_PROD=... node scripts/atualizar-preco-billerud-251.mjs [--apply]
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const PRECO = 6.65
const apply = process.argv.includes('--apply')
const url = process.env.DATABASE_URL_PROD
if (!url) { console.error('Defina DATABASE_URL_PROD'); process.exit(1) }

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
const { rows } = await c.query(
  `SELECT p.id, p.descricao, p.gramatura, p.preco_unitario FROM preco_materia_prima p
     JOIN suporte_grafico s ON s.id = p.suporte_id AND s.empresa_id = p.empresa_id
    WHERE p.empresa_id = $1 AND s.descricao ILIKE 'Billerud Board' AND p.gramatura = 251`,
  [EMPRESA],
)
for (const r of rows) console.log(`${r.descricao}: ${r.preco_unitario} -> ${PRECO}`)
if (apply && rows.length) {
  const r = await c.query(
    `UPDATE preco_materia_prima SET preco_unitario = $1 WHERE empresa_id = $2 AND id = ANY($3::text[])`,
    [PRECO, EMPRESA, rows.map((x) => x.id)],
  )
  console.log(`Atualizados: ${r.rowCount}`)
} else console.log(apply ? 'Nada a atualizar.' : 'SIMULAÇÃO. Use --apply para gravar.')
await c.end()
