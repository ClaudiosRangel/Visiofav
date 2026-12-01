/**
 * Produção por máquina igual ao Calcgraf (etapa 2 da paridade do cálculo 15654):
 *  1. Faixas de produção/hora por tiragem (CentrosProducaoxTiragensProdHora) → centro_producao.producao_por_tiragem,
 *     casando pelo nome do centro (sem acento/caixa). Fonte: cartoon/export/calcgraf-faixas-producao.json
 *     (exportado da base restaurada; não versionado).
 *  2. Cortadeiras (Grande/Pequena) com velocidade em METROS_HORA (o Calcgraf mede metros lineares da bobina).
 * Só a empresa informada. Idempotente. --apply grava; sem ele, só mostra.
 * Uso: DATABASE_URL=... node scripts/importar-faixas-producao-calcgraf.mjs --empresa <id> [--apply]
 */
import fs from 'node:fs'
import pg from 'pg'

const args = process.argv.slice(2)
const empresa = args[args.indexOf('--empresa') + 1]
const aplicar = args.includes('--apply')
if (!empresa || !process.env.DATABASE_URL) {
  console.error('Uso: DATABASE_URL=... node scripts/importar-faixas-producao-calcgraf.mjs --empresa <id> [--apply]')
  process.exit(1)
}
const ARQ = 'cartoon/export/calcgraf-faixas-producao.json'
const dados = JSON.parse(fs.readFileSync(ARQ, 'utf8'))
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const CORTADEIRAS = ['cortadeira (grande)', 'cortadeira (pequena)']

const c = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
await c.connect()
try {
  await c.query('BEGIN')
  const centros = (await c.query(`SELECT id, codigo, descricao FROM centro_producao WHERE empresa_id=$1`, [empresa])).rows
  for (const d of dados) {
    const alvo = centros.filter((x) => norm(x.descricao) === norm(d.nome))
    if (alvo.length === 0) { console.log(`- ${d.nome}: sem centro com esse nome`); continue }
    const faixas = JSON.stringify(d.faixas.map((f) => ({ tiragem: f.tiragem, producaoHora: f.producaoHora })))
    for (const x of alvo) {
      const r = await c.query(
        `UPDATE centro_producao SET producao_por_tiragem=$3::jsonb
          WHERE empresa_id=$1 AND id=$2 AND producao_por_tiragem IS DISTINCT FROM $3::jsonb`, [empresa, x.id, faixas])
      console.log(`- ${d.nome} (${x.codigo}): ${d.faixas.length} faixas — ${r.rowCount} alterada(s)`)
    }
  }
  for (const x of centros.filter((y) => CORTADEIRAS.includes(norm(y.descricao)))) {
    const r = await c.query(
      `UPDATE centro_producao SET unidade_velocidade='METROS_HORA'
        WHERE empresa_id=$1 AND id=$2 AND unidade_velocidade IS DISTINCT FROM 'METROS_HORA'`, [empresa, x.id])
    console.log(`- ${x.descricao} (${x.codigo}): metros por hora — ${r.rowCount} alterada(s)`)
  }
  await c.query(aplicar ? 'COMMIT' : 'ROLLBACK')
  console.log(aplicar ? 'GRAVADO' : 'SIMULAÇÃO (nada gravado) — use --apply')
} catch (e) {
  await c.query('ROLLBACK')
  console.error('ERRO', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
