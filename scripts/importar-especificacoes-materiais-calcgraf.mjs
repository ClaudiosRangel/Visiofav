/**
 * Especificações dos Materiais de Acabamento (tela "Materiais de Acabamento" do Calcgraf, tabela
 * ItensDiversosxCTE + _CTE) → colunas do material_acabamento do Vizor, casando por codigo_origem.
 *   GRA035 Consumo em g/m²            → consumo_g_m2
 *   GRA036 Consumo em g/m linear      → consumo_g_m_linear
 *   GRA034 Quantidade por unidade     → quantidade_por_unidade
 *   GRA116 Qtd. por unidade informada → quantidade_unidade_informada
 *   GRA060 Área informada             → area_informada
 *   GRA082 Medida linear informada    → medida_linear
 *   GRA039 Uso obrigatório            → uso_obrigatorio
 *   GRA100 Conteúdo do rolo em metros → conteudo_rolo_metros
 *   GRA142 Percentual default frente  → percentual_default_frente
 * Todas também ficam em `especificacoes` (JSON). Fonte: cartoon/export/calcgraf-especificacoes-materiais.json
 * (exportado da base restaurada; não versionado). Só a empresa informada. Idempotente.
 * Uso: DATABASE_URL=... node scripts/importar-especificacoes-materiais-calcgraf.mjs --empresa <id> [--apply]
 */
import fs from 'node:fs'
import pg from 'pg'

const args = process.argv.slice(2)
const empresa = args[args.indexOf('--empresa') + 1]
const aplicar = args.includes('--apply')
if (!empresa || !process.env.DATABASE_URL) {
  console.error('Uso: DATABASE_URL=... node scripts/importar-especificacoes-materiais-calcgraf.mjs --empresa <id> [--apply]')
  process.exit(1)
}
const dados = JSON.parse(fs.readFileSync('cartoon/export/calcgraf-especificacoes-materiais.json', 'utf8'))

const numero = (s) => {
  const v = Number(String(s ?? '').trim().replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(v) ? v : null
}
const simNao = (s) => /^s/i.test(String(s ?? '').trim())
const COLUNAS = {
  GRA035: ['consumo_g_m2', numero],
  GRA036: ['consumo_g_m_linear', numero],
  GRA034: ['quantidade_por_unidade', numero],
  GRA116: ['quantidade_unidade_informada', simNao],
  GRA060: ['area_informada', simNao],
  GRA082: ['medida_linear', simNao],
  GRA039: ['uso_obrigatorio', simNao],
  GRA100: ['conteudo_rolo_metros', numero],
  GRA142: ['percentual_default_frente', numero],
}

const c = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
await c.connect()
try {
  await c.query('BEGIN')
  let alterados = 0
  let semMaterial = 0
  for (const m of dados) {
    const lista = Array.isArray(m.especificacoes) ? m.especificacoes : [m.especificacoes]
    const sets = []
    const valores = [empresa, m.codigoOrigem]
    for (const e of lista) {
      const col = COLUNAS[e.cte]
      if (!col) continue
      const v = col[1](e.conteudo)
      if (v === null) continue
      valores.push(v)
      sets.push(`${col[0]} = $${valores.length}`)
    }
    valores.push(JSON.stringify(lista.map((e) => ({ codigo: e.cte, nome: e.especificacao, conteudo: e.conteudo }))))
    sets.push(`especificacoes = $${valores.length}::jsonb`)
    const r = await c.query(
      `UPDATE material_acabamento SET ${sets.join(', ')} WHERE empresa_id = $1 AND codigo_origem = $2`, valores)
    if (r.rowCount === 0) { semMaterial++; console.log(`- ${m.codigoOrigem} ${m.nome}: sem material no Vizor`) }
    else { alterados += r.rowCount; console.log(`- ${m.codigoOrigem} ${m.nome}: ${lista.map((e) => `${e.especificacao}=${e.conteudo}`).join('; ')}`) }
  }
  console.log(`Materiais atualizados: ${alterados} · sem correspondente: ${semMaterial}`)
  await c.query(aplicar ? 'COMMIT' : 'ROLLBACK')
  console.log(aplicar ? 'GRAVADO' : 'SIMULAÇÃO (nada gravado) — use --apply')
} catch (e) {
  await c.query('ROLLBACK')
  console.error('ERRO', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
