// Orçamento 54 (Cotherpack, cálculo 15388) da Carton Wega: na atividade "Bobst 68 (Coladeira)" ficaram digitados
// Repetições 3x1 e Formato corte 880x580 (valores da folha, numa atividade por produto), o que divide o tempo
// de produção por 3 (0:51 em vez de 2:33). O script tira esses dois campos digitados e escolhe a restrição
// "Lateral Cartucho Simples" (sem fator; só dá o nome da linha, como no sistema de referência).
// Depois de gravar, clicar em "Atualizar" no Editor do orçamento 54 para recalcular.
// Sem --apply só mostra antes/depois. Conexão por DATABASE_URL ou DATABASE_URL_PROD (nunca no arquivo).
//   node --env-file=<arquivo> scripts/ajustar-bobst68-orc54-wega.mjs [--apply]
import pg from 'pg'

const EMPRESA = '75848e24-742e-461d-b913-1642c5b83ae9'
const NUMERO_ORC = 54
const RESTRICAO_LATERAL_CARTUCHO_SIMPLES = '859b965d-1d59-4e4e-9829-ad510fa7629c'
const APPLY = process.argv.includes('--apply')
const url = process.env.DATABASE_URL || process.env.DATABASE_URL_PROD
if (!url) throw new Error('Defina DATABASE_URL ou DATABASE_URL_PROD')

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
const sel = `SELECT af.id, af.detalhes, af.campos_manuais
  FROM atividade_folha_grafico af
  JOIN item_orcamento_grafico i ON i.id = af.item_id AND i.empresa_id = af.empresa_id
  JOIN orcamento_grafico o ON o.id = i.orcamento_id AND o.empresa_id = af.empresa_id
  JOIN acabamento_grafico a ON a.id = af.acabamento_id AND a.empresa_id = af.empresa_id
  WHERE af.empresa_id = $1 AND o.numero = $2 AND a.nome ILIKE 'Bobst 68%'`
try {
  const antes = await c.query(sel, [EMPRESA, NUMERO_ORC])
  if (antes.rowCount !== 1) throw new Error(`Esperava 1 atividade Bobst 68 no orçamento ${NUMERO_ORC}, achou ${antes.rowCount}`)
  const linha = antes.rows[0]
  const detalhes = { ...(linha.detalhes ?? {}) }
  delete detalhes.repeticoes
  delete detalhes.formatoCorte
  detalhes.restricaoIds = [RESTRICAO_LATERAL_CARTUCHO_SIMPLES]
  const manuais = [...new Set([...(Array.isArray(linha.campos_manuais) ? linha.campos_manuais : []).filter((k) => k !== 'repeticoes' && k !== 'formatoCorte'), 'restricaoIds'])]
  console.log('ANTES ', JSON.stringify({ detalhes: linha.detalhes, campos_manuais: linha.campos_manuais }))
  console.log('DEPOIS', JSON.stringify({ detalhes, campos_manuais: manuais }), APPLY ? '' : '(simulado)')
  if (!APPLY) {
    console.log('Para gravar, rode com --apply. Depois clique em "Atualizar" no Editor do orçamento 54.')
  } else {
    await c.query('BEGIN')
    const r = await c.query(
      `UPDATE atividade_folha_grafico SET detalhes = $3::jsonb, campos_manuais = $4::jsonb, atualizado_em = now() WHERE id = $1 AND empresa_id = $2`,
      [linha.id, EMPRESA, JSON.stringify(detalhes), JSON.stringify(manuais)],
    )
    if (r.rowCount !== 1) throw new Error(`Esperava 1 linha, atualizou ${r.rowCount}`)
    await c.query('COMMIT')
    console.log('Gravado. Agora clique em "Atualizar" no Editor do orçamento 54.')
  }
} catch (e) {
  await c.query('ROLLBACK').catch(() => {})
  console.error('ERRO (nada gravado):', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
