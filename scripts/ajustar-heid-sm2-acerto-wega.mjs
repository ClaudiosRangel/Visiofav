// Ajusta o cadastro da Heidelberg SM 2 cores (HEID-SM2) da Carton Wega para o acerto por entrada,
// como na base de referência: produção 6.000 folhas/h, 10 min por cor, 70 min por entrada de cor,
// 35 min pela entrada só de verniz, sem setup fixo.
// Sem --apply só mostra antes/depois. Conexão por DATABASE_URL ou DATABASE_URL_PROD (nunca no arquivo).
//   node --env-file=<arquivo> scripts/ajustar-heid-sm2-acerto-wega.mjs [--apply]
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const CENTRO = '063f2f3c-8ef7-44de-a851-963dc32c1f17'
const NOVO = { velocidade: 6000, acerto_por_cor_min: 10, tempo_setup_min: 0, acerto_por_entrada_min: 70, acerto_entrada_verniz_min: 35 }
const APPLY = process.argv.includes('--apply')
const url = process.env.DATABASE_URL || process.env.DATABASE_URL_PROD
if (!url) throw new Error('Defina DATABASE_URL ou DATABASE_URL_PROD')

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
try {
  const col = await c.query(
    `SELECT count(*)::int n FROM information_schema.columns WHERE table_name='centro_producao' AND column_name IN ('acerto_por_entrada_min','acerto_entrada_verniz_min')`,
  )
  if (col.rows[0].n !== 2) throw new Error('Colunas novas ainda não existem: aguarde o deploy do back end.')
  const sel = `SELECT codigo, descricao, velocidade, unidade_velocidade, acerto_por_cor_min, tempo_setup_min,
    acerto_por_entrada_min, acerto_entrada_verniz_min, fator_operacao_impressao FROM centro_producao WHERE id=$1 AND empresa_id=$2`
  const antes = await c.query(sel, [CENTRO, EMPRESA])
  if (antes.rowCount !== 1) throw new Error('Centro HEID-SM2 não encontrado na Carton Wega')
  console.log('ANTES ', JSON.stringify(antes.rows[0]))
  if (antes.rows[0].fator_operacao_impressao != null) console.log('ATENÇÃO: fator de operação cadastrado — as entradas calculadas não serão usadas.')
  if (!APPLY) {
    console.log('DEPOIS (simulado)', JSON.stringify({ ...antes.rows[0], ...NOVO }))
    console.log('Para gravar, rode com --apply.')
  } else {
    await c.query('BEGIN')
    const r = await c.query(
      `UPDATE centro_producao SET velocidade=$3, acerto_por_cor_min=$4, tempo_setup_min=$5,
         acerto_por_entrada_min=$6, acerto_entrada_verniz_min=$7, atualizado_em=now()
       WHERE id=$1 AND empresa_id=$2`,
      [CENTRO, EMPRESA, NOVO.velocidade, NOVO.acerto_por_cor_min, NOVO.tempo_setup_min, NOVO.acerto_por_entrada_min, NOVO.acerto_entrada_verniz_min],
    )
    if (r.rowCount !== 1) throw new Error(`Esperava 1 linha, atualizou ${r.rowCount}`)
    await c.query('COMMIT')
    console.log('DEPOIS', JSON.stringify((await c.query(sel, [CENTRO, EMPRESA])).rows[0]))
  }
} catch (e) {
  await c.query('ROLLBACK').catch(() => {})
  console.error('ERRO (nada gravado):', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
