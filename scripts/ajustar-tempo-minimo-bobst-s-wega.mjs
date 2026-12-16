// Cadastro da Carton Wega conforme o sistema de referência (prints de 15/12/2026, cálculo 15821):
//  - tempo mínimo de produção 60 min: Heidelberg CD 5 cores (HEID-CD5), AFT70 (centro da atividade AFT70)
//    e Bobst S (BOBST-S);
//  - BOBST-S: custo/hora 300, produção por tiragem (folhas) 3.000 → 2.800/h, 10.000 → 3.800/h,
//    20.000 → 4.600/h, 38.000 → 5.250/h;
//  - atividade "Bobst S (Corte e Vi": 1º acerto 150 min e ligada ao centro BOBST-S (faixas e mínimo).
// Sem --apply só mostra antes/depois. Conexão por DATABASE_URL ou DATABASE_URL_PROD (nunca no arquivo).
//   node --env-file=<arquivo> scripts/ajustar-tempo-minimo-bobst-s-wega.mjs [--apply]
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const CD5 = 'ff2c2b81-9dbf-4074-9e3f-49110c5916f5'
const AFT70 = 'ad94c220-0010-442b-a8f2-bc67a4e2353b'
const BOBST_S = 'b355fb44-0ab4-435e-972a-3ddccedb38ad'
const ATIV_BOBST_S = '47a70141-799e-4c39-91a8-d8fba707b004'
const FAIXAS_BOBST_S = [
  { tiragem: 3000, producaoHora: 2800 },
  { tiragem: 10000, producaoHora: 3800 },
  { tiragem: 20000, producaoHora: 4600 },
  { tiragem: 38000, producaoHora: 5250 },
]
const APPLY = process.argv.includes('--apply')
const url = process.env.DATABASE_URL || process.env.DATABASE_URL_PROD
if (!url) throw new Error('Defina DATABASE_URL ou DATABASE_URL_PROD')

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
const selC = `SELECT id, codigo, descricao, custo_hora, velocidade, unidade_velocidade, tempo_minimo_producao_min, producao_por_tiragem
  FROM centro_producao WHERE empresa_id=$1 AND id = ANY($2) ORDER BY codigo`
const selA = `SELECT id, nome, centro_producao_id, custo_hora, producao_hora, tempo_primeiro_acerto_min FROM acabamento_grafico WHERE empresa_id=$1 AND id=$2`
try {
  const ids = [CD5, AFT70, BOBST_S]
  const antesC = await c.query(selC, [EMPRESA, ids])
  const antesA = await c.query(selA, [EMPRESA, ATIV_BOBST_S])
  if (antesC.rowCount !== 3 || antesA.rowCount !== 1) throw new Error('Centros ou atividade não encontrados na Carton Wega')
  for (const r of antesC.rows) console.log('ANTES ', JSON.stringify(r))
  console.log('ANTES ', JSON.stringify(antesA.rows[0]))
  if (!APPLY) {
    console.log('Para gravar, rode com --apply.')
  } else {
    await c.query('BEGIN')
    const r1 = await c.query(
      `UPDATE centro_producao SET tempo_minimo_producao_min=60, atualizado_em=now() WHERE empresa_id=$1 AND id = ANY($2)`,
      [EMPRESA, ids],
    )
    const r2 = await c.query(
      `UPDATE centro_producao SET custo_hora=300, unidade_velocidade='FOLHAS_HORA', producao_por_tiragem=$3::jsonb, atualizado_em=now()
        WHERE empresa_id=$1 AND id=$2`,
      [EMPRESA, BOBST_S, JSON.stringify(FAIXAS_BOBST_S)],
    )
    const r3 = await c.query(
      `UPDATE acabamento_grafico SET centro_producao_id=$3, tempo_primeiro_acerto_min=150, atualizado_em=now() WHERE empresa_id=$1 AND id=$2`,
      [EMPRESA, ATIV_BOBST_S, BOBST_S],
    )
    if (r1.rowCount !== 3 || r2.rowCount !== 1 || r3.rowCount !== 1) throw new Error('Quantidade de linhas inesperada')
    await c.query('COMMIT')
    for (const r of (await c.query(selC, [EMPRESA, ids])).rows) console.log('DEPOIS', JSON.stringify(r))
    console.log('DEPOIS', JSON.stringify((await c.query(selA, [EMPRESA, ATIV_BOBST_S])).rows[0]))
  }
} catch (e) {
  await c.query('ROLLBACK').catch(() => {})
  console.error('ERRO (nada gravado):', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
