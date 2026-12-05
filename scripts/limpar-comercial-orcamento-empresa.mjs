/**
 * Limpa, de UMA empresa, os dados de teste do Comercial e do Orçamento Gráfico:
 *  - pedido_proposta (+ anexos, logs, etapas de Pré-Impressão e links de aprovação de arte, por CASCADE);
 *  - solicitacao_orcamento_rep (Portal do Representante);
 *  - orcamento_grafico (+ itens, planos, tiragens e histórico de troca de suporte, por CASCADE).
 * NÃO toca: calculo_grafico (Biblioteca de Cálculos), clientes, produtos (nem fichas/dimensões),
 * cadastros do orçamento, pedidos de venda e OPs.
 *
 * Segurança: sem --apply só conta (transação somente leitura). Com --apply grava antes um backup JSON de
 * todas as linhas afetadas em cartoon/backups/ (pasta fora do git) e apaga numa transação única, conferindo
 * que nada restou. A conexão vem de DATABASE_URL_PROD (nunca no arquivo).
 *
 *   $env:DATABASE_URL_PROD="postgres://..."; node scripts/limpar-comercial-orcamento-empresa.mjs --empresa <id> [--apply]
 */
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const args = process.argv.slice(2)
const empresaId = args[args.indexOf('--empresa') + 1]
const APPLY = args.includes('--apply')
const url = process.env.DATABASE_URL_PROD
if (!url) throw new Error('Defina DATABASE_URL_PROD')
if (!empresaId || !/^[0-9a-f-]{36}$/i.test(empresaId)) throw new Error('Informe --empresa <uuid>')

/** Tabelas afetadas: nome, SQL de seleção (por empresa, $1). A ordem do backup segue esta lista. */
const TABELAS = [
  ['solicitacao_orcamento_rep', `SELECT * FROM solicitacao_orcamento_rep WHERE empresa_id=$1`],
  ['pedido_proposta', `SELECT * FROM pedido_proposta WHERE empresa_id=$1`],
  ['anexo_pedido_proposta', `SELECT a.* FROM anexo_pedido_proposta a JOIN pedido_proposta p ON p.id=a.pedido_proposta_id WHERE p.empresa_id=$1`],
  ['log_pedido_proposta', `SELECT a.* FROM log_pedido_proposta a JOIN pedido_proposta p ON p.id=a.pedido_proposta_id WHERE p.empresa_id=$1`],
  ['etapa_pre_impressao', `SELECT a.* FROM etapa_pre_impressao a JOIN pedido_proposta p ON p.id=a.pedido_proposta_id WHERE p.empresa_id=$1`],
  ['link_aprovacao_arte', `SELECT a.* FROM link_aprovacao_arte a JOIN pedido_proposta p ON p.id=a.pedido_proposta_id WHERE p.empresa_id=$1`],
  ['orcamento_grafico', `SELECT * FROM orcamento_grafico WHERE empresa_id=$1`],
  ['item_orcamento_grafico', `SELECT i.* FROM item_orcamento_grafico i JOIN orcamento_grafico o ON o.id=i.orcamento_id WHERE o.empresa_id=$1`],
  ['plano_calculo_grafico', `SELECT pl.* FROM plano_calculo_grafico pl JOIN item_orcamento_grafico i ON i.id=pl.item_id JOIN orcamento_grafico o ON o.id=i.orcamento_id WHERE o.empresa_id=$1`],
  ['item_tiragem_orcamento_grafico', `SELECT t.* FROM item_tiragem_orcamento_grafico t JOIN item_orcamento_grafico i ON i.id=t.item_id JOIN orcamento_grafico o ON o.id=i.orcamento_id WHERE o.empresa_id=$1`],
  ['historico_troca_suporte', `SELECT h.* FROM historico_troca_suporte h JOIN item_orcamento_grafico i ON i.id=h.item_id JOIN orcamento_grafico o ON o.id=i.orcamento_id WHERE o.empresa_id=$1`],
  ['folha_calculo_grafico', `SELECT f.* FROM folha_calculo_grafico f JOIN item_orcamento_grafico i ON i.id=f.item_id JOIN orcamento_grafico o ON o.id=i.orcamento_id WHERE o.empresa_id=$1`],
  ['atividade_folha_grafico', `SELECT a.* FROM atividade_folha_grafico a JOIN item_orcamento_grafico i ON i.id=a.item_id JOIN orcamento_grafico o ON o.id=i.orcamento_id WHERE o.empresa_id=$1`],
  // Sem FK: apagados explicitamente.
  ['orcamento_grafico_agente', `SELECT * FROM orcamento_grafico_agente WHERE empresa_id=$1`],
  ['log_valor_orcamento_grafico', `SELECT l.* FROM log_valor_orcamento_grafico l JOIN orcamento_grafico o ON o.id=l.orcamento_id WHERE o.empresa_id=$1`],
]

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
try {
  const emp = await c.query(`SELECT razao_social FROM empresa WHERE id=$1`, [empresaId])
  if (!emp.rowCount) throw new Error('Empresa não encontrada')
  console.log(`Empresa: ${emp.rows[0].razao_social} (${empresaId})${APPLY ? '' : ' — SIMULAÇÃO, nada será apagado'}`)

  await c.query(APPLY ? 'BEGIN' : 'BEGIN READ ONLY')
  const dados = {}
  for (const [t, sql] of TABELAS) {
    dados[t] = (await c.query(sql, [empresaId])).rows
    console.log(`  ${t.padEnd(32)} ${dados[t].length}`)
  }
  if (!APPLY) {
    await c.query('ROLLBACK')
    console.log('Para apagar, rode de novo com --apply.')
    process.exit(0)
  }

  const pasta = path.join(process.cwd(), 'cartoon', 'backups')
  fs.mkdirSync(pasta, { recursive: true })
  const arquivo = path.join(pasta, `limpeza-comercial-orcamento-${empresaId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  fs.writeFileSync(arquivo, JSON.stringify({ empresaId, geradoEm: new Date().toISOString(), dados }, null, 1))
  console.log(`Backup: ${arquivo}`)

  // Referências cruzadas sem FK entre as três raízes: soltar antes de apagar.
  await c.query(`UPDATE pedido_proposta SET orcamento_grafico_id=NULL, pre_calculo_orcamento_id=NULL WHERE empresa_id=$1`, [empresaId])
  await c.query(`UPDATE orcamento_grafico SET pedido_proposta_id=NULL WHERE empresa_id=$1`, [empresaId])
  const r1 = await c.query(`DELETE FROM solicitacao_orcamento_rep WHERE empresa_id=$1`, [empresaId])
  const r2 = await c.query(`DELETE FROM pedido_proposta WHERE empresa_id=$1`, [empresaId])
  await c.query(`DELETE FROM orcamento_grafico_agente WHERE empresa_id=$1`, [empresaId])
  await c.query(`DELETE FROM log_valor_orcamento_grafico WHERE orcamento_id IN (SELECT id FROM orcamento_grafico WHERE empresa_id=$1)`, [empresaId])
  const r3 = await c.query(`DELETE FROM orcamento_grafico WHERE empresa_id=$1`, [empresaId])
  console.log(`Apagados: solicitações ${r1.rowCount}, pedidos/propostas ${r2.rowCount}, orçamentos ${r3.rowCount}`)

  for (const [t, sql] of TABELAS) {
    const n = (await c.query(sql, [empresaId])).rowCount
    if (n !== 0) throw new Error(`Sobrou ${n} em ${t}; transação desfeita`)
  }
  await c.query('COMMIT')
  console.log('Concluído: nada restou nas tabelas da limpeza.')
} catch (e) {
  await c.query('ROLLBACK').catch(() => {})
  console.error('ERRO (nada foi apagado):', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
