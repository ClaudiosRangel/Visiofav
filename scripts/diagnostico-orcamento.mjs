// Diagnóstico SOMENTE LEITURA de orçamentos gráficos (Carton Wega), com itens, planos, folhas do Editor,
// atividades, tiragens, papéis usados e cadastros de preço/CEV.
// Uso: defina DATABASE_URL no ambiente (não colar senha no arquivo) e rode:
//   node scripts/diagnostico-orcamento.mjs 44 [45 ...] > diag-orc44.json
// A transação é READ ONLY: o banco recusa qualquer escrita.
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const NUMEROS = process.argv.slice(2).map(Number).filter((n) => Number.isInteger(n) && n > 0)
if (NUMEROS.length === 0) {
  console.error('Informe o(s) número(s) do orçamento. Ex.: node scripts/diagnostico-orcamento.mjs 44')
  process.exit(1)
}
const url = process.env.DATABASE_URL || process.env.DATABASE_URL_PROD
if (!url) {
  console.error('Defina DATABASE_URL no ambiente.')
  process.exit(1)
}
const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
await c.query('BEGIN READ ONLY')

const out = { numeros: NUMEROS }
const q = async (nome, sql, params = []) => {
  await c.query('SAVEPOINT sp')
  try {
    out[nome] = (await c.query(sql, params)).rows
    await c.query('RELEASE SAVEPOINT sp')
  } catch (e) {
    out[nome] = { erro: e.message }
    await c.query('ROLLBACK TO SAVEPOINT sp')
  }
}
const ids = (nome) => (Array.isArray(out[nome]) ? out[nome].map((r) => r.id) : [])

await q('orcamentos', `SELECT * FROM orcamento_grafico WHERE empresa_id=$1 AND numero = ANY($2)`, [EMPRESA, NUMEROS])
const orcIds = ids('orcamentos')
await q('itens', `SELECT * FROM item_orcamento_grafico WHERE empresa_id=$1 AND orcamento_id = ANY($2) ORDER BY sequencia`, [EMPRESA, orcIds])
const itemIds = ids('itens')
await q('agentes', `SELECT * FROM orcamento_grafico_agente WHERE empresa_id=$1 AND orcamento_grafico_id = ANY($2)`, [EMPRESA, orcIds])
await q('planos', `SELECT * FROM plano_calculo_grafico WHERE item_id = ANY($1) ORDER BY sequencia`, [itemIds])
await q('folhas', `SELECT * FROM folha_calculo_grafico WHERE empresa_id=$1 AND item_id = ANY($2) ORDER BY sequencia`, [EMPRESA, itemIds])
await q('atividadesFolha', `SELECT * FROM atividade_folha_grafico WHERE empresa_id=$1 AND item_id = ANY($2) ORDER BY sequencia`, [EMPRESA, itemIds])
await q('tiragensItem', `SELECT * FROM item_tiragem_orcamento_grafico WHERE item_id = ANY($1) ORDER BY ordem`, [itemIds])
await q('selecoesMaterial', `SELECT * FROM selecao_material_acabamento WHERE empresa_id=$1 AND item_id = ANY($2)`, [EMPRESA, itemIds])

// Papéis/suportes citados pelos itens e folhas.
const papelIds = new Set()
for (const r of Array.isArray(out.itens) ? out.itens : []) if (r.papel_id) papelIds.add(r.papel_id)
for (const r of Array.isArray(out.folhas) ? out.folhas : []) if (r.suporte_id) papelIds.add(r.suporte_id)
for (const r of Array.isArray(out.planos) ? out.planos : []) if (r.suporte_id) papelIds.add(r.suporte_id)
await q('papeis', `SELECT * FROM preco_materia_prima WHERE empresa_id=$1 AND id = ANY($2)`, [EMPRESA, [...papelIds]])
await q('suportesItem', `SELECT * FROM suporte_grafico WHERE empresa_id=$1 AND id = ANY($2)`, [
  EMPRESA,
  [...new Set([...(Array.isArray(out.itens) ? out.itens.map((r) => r.suporte_id) : []), ...(Array.isArray(out.papeis) ? out.papeis.map((p) => p.suporte_id) : [])].filter(Boolean))],
])
// Papéis provisórios (NC) criados recentemente: mostra se o "avulso" virou cadastro.
await q('papeisProvisorios', `SELECT id, descricao, gramatura, preco_unitario, suporte_id, provisorio, criado_em FROM preco_materia_prima WHERE empresa_id=$1 AND provisorio = true ORDER BY criado_em DESC LIMIT 30`, [EMPRESA])

// Centros de produção citados (máquina do item/folhas e centros escolhidos nas atividades) + atividades.
const centroIds = new Set()
const acabIds = new Set()
for (const r of Array.isArray(out.itens) ? out.itens : []) {
  if (r.maquina_id) centroIds.add(r.maquina_id)
  for (const a of Array.isArray(r.acabamentos_ricos) ? r.acabamentos_ricos : []) if (a?.acabamentoId) acabIds.add(a.acabamentoId)
}
for (const f of Array.isArray(out.folhas) ? out.folhas : []) for (const i of Array.isArray(f.impressao) ? f.impressao : []) if (i?.maquinaId) centroIds.add(i.maquinaId)
for (const a of Array.isArray(out.atividadesFolha) ? out.atividadesFolha : []) {
  if (a.detalhes?.centroProducaoId) centroIds.add(a.detalhes.centroProducaoId)
  if (a.acabamento_id) acabIds.add(a.acabamento_id)
}
await q('acabamentos', `SELECT id, codigo, nome, natureza_custo, centro_producao_id, producao_hora, custo_hora, unidade_base FROM acabamento_grafico WHERE empresa_id=$1 AND id = ANY($2)`, [EMPRESA, [...acabIds]])
for (const a of Array.isArray(out.acabamentos) ? out.acabamentos : []) if (a.centro_producao_id) centroIds.add(a.centro_producao_id)
await q('centros', `SELECT id, codigo, descricao, custo_hora, velocidade, unidade_velocidade, producao_por_tiragem, preco_matriz, status FROM centro_producao WHERE empresa_id=$1 AND id = ANY($2)`, [EMPRESA, [...centroIds]])

await q('tabelasMargem', `SELECT * FROM tabela_margem WHERE empresa_id=$1`, [EMPRESA])
await q('tributacoes', `SELECT * FROM tributacao_grafica WHERE empresa_id=$1`, [EMPRESA])
await q('parametrosOrc', `SELECT chave, valor FROM parametro WHERE empresa_id=$1 AND chave LIKE 'orc.%'`, [EMPRESA])
await q('prazos', `SELECT * FROM prazo_pagamento WHERE empresa_id=$1`, [EMPRESA])

await c.query('ROLLBACK')
await c.end()
console.log(JSON.stringify(out, null, 2))
