// Desfaz a efetivação de um pedido cuja NF-e foi emitida em HOMOLOGAÇÃO (sem valor fiscal),
// gerada antes da regra "homologação não efetiva venda".
// Mantém a NF-e de homologação em Fiscal → NF-e (só desvincula da venda).
// Remove: títulos em aberto da venda/NF-e e a venda efetivada. Volta o pedido para CONFIRMADO.
// Recusa se houver NF-e de PRODUÇÃO, título recebido, devolução ou movimentação de estoque.
//
// Uso (diagnóstico, só leitura):
//   $env:DATABASE_URL_PROD='...'; node scripts/reverter-efetivacao-homologacao.mjs --pedido 1
// Aplicar:
//   $env:DATABASE_URL_PROD='...'; node scripts/reverter-efetivacao-homologacao.mjs --pedido 1 --apply
import pg from 'pg'

const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined }
const EMPRESA = arg('--empresa') || '75848e24-742e-461d-b913-1642c5b83ae9'
const NUMERO = Number(arg('--pedido'))
const apply = process.argv.includes('--apply')
const url = process.env.DATABASE_URL_PROD
if (!url) { console.error('Defina DATABASE_URL_PROD'); process.exit(1) }
if (!NUMERO) { console.error('Informe --pedido <numero>'); process.exit(1) }

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
const q = async (sql, p = []) => (await c.query(sql, p)).rows

try {
  const [pedido] = await q(`SELECT id, numero, status FROM pedido_venda WHERE empresa_id = $1 AND numero = $2`, [EMPRESA, NUMERO])
  if (!pedido) { console.log(`Pedido ${NUMERO} não encontrado`); process.exit(0) }
  console.log('PEDIDO', pedido)

  const vendas = await q(`SELECT id, valor_total, data_efetivacao FROM venda_efetivada WHERE empresa_id = $1 AND pedido_venda_id = $2`, [EMPRESA, pedido.id])
  const vendaIds = vendas.map((v) => v.id)
  console.log('VENDAS EFETIVADAS', vendas)

  const docs = await q(
    `SELECT id, numero, serie, status, ambiente, chave_acesso, venda_efetivada_id, codigo_rejeicao, motivo_rejeicao, criado_em
       FROM documento_fiscal WHERE empresa_id = $1 AND venda_efetivada_id = ANY($2::text[]) ORDER BY criado_em`,
    [EMPRESA, vendaIds],
  )
  console.log('NF-e DA VENDA', docs)
  const docIds = docs.map((d) => d.id)

  const recentes = await q(
    `SELECT id, numero, serie, status, ambiente, venda_efetivada_id, criado_em FROM documento_fiscal
      WHERE empresa_id = $1 AND tipo = 'NFE' ORDER BY criado_em DESC LIMIT 5`,
    [EMPRESA],
  )
  console.log('ÚLTIMAS NF-e DA EMPRESA', recentes)

  const titulos = await q(
    `SELECT id, valor, status, valor_recebido, data_vencimento, documento_fiscal_id, venda_efetivada_id FROM conta_receber
      WHERE empresa_id = $1 AND (venda_efetivada_id = ANY($2::text[]) OR documento_fiscal_id = ANY($3::text[]))`,
    [EMPRESA, vendaIds, docIds],
  )
  console.log('TÍTULOS', titulos)

  const movs = await q(
    `SELECT id, tipo, produto_id, quantidade, origem_id FROM movimentacao_estoque
      WHERE empresa_id = $1 AND (origem_id = ANY($2::text[]) OR origem_id = $3)`,
    [EMPRESA, docIds.flatMap((d) => [d, `${d}:ESTORNO`]), pedido.id],
  )
  console.log('MOVIMENTAÇÕES DE ESTOQUE', movs)

  const devol = await q(`SELECT id FROM devolucao_venda WHERE venda_efetivada_id = ANY($1::text[])`, [vendaIds]).catch(() => [])
  console.log('DEVOLUÇÕES', devol.length)

  // Outras tabelas que referenciam o pedido (WMS: onda/separação etc.) — só para conferência.
  const tabs = await q(`SELECT table_name FROM information_schema.columns WHERE column_name = 'pedido_venda_id' AND table_schema = 'public'`)
  for (const { table_name } of tabs) {
    if (['venda_efetivada', 'item_pedido_venda'].includes(table_name)) continue
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM "${table_name}" WHERE pedido_venda_id = $1`, [pedido.id])
    if (n > 0) console.log(`REFERÊNCIA: ${table_name} = ${n}`)
  }

  // Travas
  const bloqueios = []
  if (vendas.length === 0) bloqueios.push('Pedido não tem venda efetivada (nada a desfazer).')
  if (docs.some((d) => Number(d.ambiente) !== 2)) bloqueios.push('Há NF-e de PRODUÇÃO vinculada: não desfazer por script.')
  if (titulos.some((t) => t.status !== 'ABERTA' && t.status !== 'CANCELADA')) bloqueios.push('Há título baixado/recebido.')
  if (titulos.some((t) => Number(t.valor_recebido || 0) > 0)) bloqueios.push('Há título com valor recebido.')
  if (movs.length > 0) bloqueios.push('Há movimentação de estoque ligada à NF-e/pedido: tratar à parte.')
  if (devol.length > 0) bloqueios.push('Há devolução registrada.')
  if (!['EM_SEPARACAO', 'FATURADO'].includes(pedido.status)) bloqueios.push(`Status do pedido inesperado: ${pedido.status}.`)

  if (bloqueios.length) { console.log('\nNÃO APLICÁVEL:\n- ' + bloqueios.join('\n- ')); process.exit(0) }

  console.log(`\nPLANO: remover ${titulos.length} título(s) e ${vendas.length} venda(s); desvincular ${docs.length} NF-e de homologação; pedido ${pedido.status} → CONFIRMADO.`)
  if (!apply) { console.log('Diagnóstico apenas. Rode com --apply para aplicar.'); process.exit(0) }

  await c.query('BEGIN')
  await c.query(`DELETE FROM conta_receber WHERE empresa_id = $1 AND id = ANY($2::text[])`, [EMPRESA, titulos.map((t) => t.id)])
  await c.query(`UPDATE documento_fiscal SET venda_efetivada_id = NULL WHERE empresa_id = $1 AND id = ANY($2::text[])`, [EMPRESA, docIds])
  await c.query(`DELETE FROM venda_efetivada WHERE empresa_id = $1 AND id = ANY($2::text[])`, [EMPRESA, vendaIds])
  await c.query(`UPDATE pedido_venda SET status = 'CONFIRMADO' WHERE empresa_id = $1 AND id = $2`, [EMPRESA, pedido.id])
  await c.query('COMMIT')
  console.log('APLICADO.')
} catch (e) {
  await c.query('ROLLBACK').catch(() => {})
  console.error('ERRO (nada foi alterado):', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
