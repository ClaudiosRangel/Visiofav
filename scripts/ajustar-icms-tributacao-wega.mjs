// Ajusta o ICMS da tributação "ICMS + IPI" da Carton Wega para 3% (valor do sistema de referência).
// Padrão = simulação (só mostra). Para gravar: node scripts/ajustar-icms-tributacao-wega.mjs --apply
// Conexão lida de DATABASE_URL (não colar senha no arquivo).
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const NOME = 'ICMS + IPI'
const ICMS = 3
const apply = process.argv.includes('--apply')

if (!(process.env.DATABASE_URL || process.env.DATABASE_URL_PROD)) {
  console.error('Defina DATABASE_URL no ambiente.')
  process.exit(1)
}
const c = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_PROD, ssl: { rejectUnauthorized: false } })
await c.connect()
const antes = await c.query(
  `SELECT id, nome, aliquota_imposto, pis_cofins_percent FROM tributacao_grafica WHERE empresa_id=$1 AND nome=$2`,
  [EMPRESA, NOME],
)
console.log('Antes:', antes.rows)
if (antes.rows.length !== 1) {
  console.error(`Esperava 1 tributação "${NOME}", achei ${antes.rows.length}. Nada alterado.`)
} else if (!apply) {
  console.log(`Simulação: ICMS ${antes.rows[0].aliquota_imposto} → ${ICMS}. Rode com --apply para gravar.`)
} else {
  await c.query(`UPDATE tributacao_grafica SET aliquota_imposto=$1, atualizado_em=now() WHERE id=$2 AND empresa_id=$3`, [
    ICMS,
    antes.rows[0].id,
    EMPRESA,
  ])
  const depois = await c.query(`SELECT nome, aliquota_imposto, pis_cofins_percent FROM tributacao_grafica WHERE id=$1`, [antes.rows[0].id])
  console.log('Depois:', depois.rows)
}
await c.end()
