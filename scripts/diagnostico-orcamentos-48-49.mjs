// Diagnóstico SOMENTE LEITURA dos orçamentos 48 e 49 (Carton Wega).
// Uso: defina DATABASE_URL no ambiente (não colar senha no arquivo) e rode:
//   node scripts/diagnostico-orcamentos-48-49.mjs > diag-orc.json
// A transação é READ ONLY: o banco recusa qualquer escrita.
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const NUMEROS = [48, 49]

const url = process.env.DATABASE_URL
if (!url) {
  console.error('Defina DATABASE_URL no ambiente.')
  process.exit(1)
}
const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
await c.query('BEGIN READ ONLY')

const out = {}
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

await q('orcamentos', `SELECT * FROM orcamento_grafico WHERE empresa_id=$1 AND numero = ANY($2)`, [EMPRESA, NUMEROS])
const ids = Array.isArray(out.orcamentos) ? out.orcamentos.map((o) => o.id) : []

// O resultado_calculo é grande: mantido inteiro para a análise.
await q('itens', `SELECT * FROM item_orcamento_grafico WHERE empresa_id=$1 AND orcamento_id = ANY($2)`, [EMPRESA, ids])
const itemIds = Array.isArray(out.itens) ? out.itens.map((i) => i.id) : []

await q('agentes', `SELECT * FROM orcamento_grafico_agente WHERE empresa_id=$1 AND orcamento_grafico_id = ANY($2)`, [EMPRESA, ids])
await q('planos', `SELECT * FROM plano_calculo_grafico WHERE item_id = ANY($1)`, [itemIds])
await q('tiragensItem', `SELECT * FROM item_tiragem_orcamento_grafico WHERE item_id = ANY($1)`, [itemIds])

await q('tabelasMargem', `SELECT * FROM tabela_margem WHERE empresa_id=$1`, [EMPRESA])
await q('tributacoes', `SELECT * FROM tributacao_grafica WHERE empresa_id=$1`, [EMPRESA])
await q('parametrosOrc', `SELECT chave, valor FROM parametro WHERE empresa_id=$1 AND chave LIKE 'orc.%'`, [EMPRESA])

// Máquinas usadas pelos itens + máquinas do orçamento (para comparar preço de matriz/faixas)
await q(
  'maquinasImpressao',
  `SELECT cp.id, cp.codigo, cp.descricao, cp.preco_matriz, cp.velocidade, cp.formato_largura, cp.formato_altura,
          cp.custo_hora, cp.status, cp.disponivel_programacao, cp.producao_por_tiragem, tp.codigo AS tipo
     FROM centro_producao cp JOIN tipo_processo tp ON tp.id = cp.tipo_processo_id
    WHERE cp.empresa_id=$1 AND (tp.codigo IN ('IMPRESSAO','COLAGEM') OR cp.producao_por_tiragem IS NOT NULL)`,
  [EMPRESA],
)
await q(
  'acabamentos',
  `SELECT id, codigo, nome, natureza_custo, plano_produto, centro_producao_id, preco_unitario, custo_hora,
          producao_hora, unidade_base, materiais, acondicionamento, status
     FROM acabamento_grafico WHERE empresa_id=$1`,
  [EMPRESA],
)

await c.query('ROLLBACK')
await c.end()
console.log(JSON.stringify(out, null, 2))
