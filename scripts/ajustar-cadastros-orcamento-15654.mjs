/**
 * Ajustes de CADASTRO do orçamento gráfico para paridade com o cálculo 15654 (Carton Wega).
 * Fonte: base restaurada do Calcgraf (CalculoAtividades/CalculoSTC/Itc MATRIZ IMPRESSÃO).
 *
 *  1. Laminação maior/menor: no Calcgraf a atividade roda na Plastificadora maior/menor (hora de
 *     máquina, R$ 60/h, 800 folhas/h) e o BOPP é o material dela. No Vizor estavam como material
 *     sem preço → custo 0. Passam a HORA_MAQUINA com os dados da Plastificadora correspondente.
 *  2. Preço da matriz (chapa) por máquina de impressão: KBA 35,20; Heidelberg CD/SM 49,50;
 *     Roland RZU/RVU 110,00 (Itc MATRIZ IMPRESSÃO, tabela de custo vigente).
 *  3. Quebra padrão do orçamento: 0 (88% dos planos do Calcgraf têm quebra 0; o 15654 também).
 *     Antes: 50 folhas fixas + 5%. A quebra continua editável por plano/parâmetro.
 *
 * Só toca a empresa informada. Idempotente. --apply grava; sem ele, só mostra.
 * Uso: DATABASE_URL=... node scripts/ajustar-cadastros-orcamento-15654.mjs --empresa <id> [--apply]
 */
import pg from 'pg'

const args = process.argv.slice(2)
const empresa = args[args.indexOf('--empresa') + 1]
const aplicar = args.includes('--apply')
if (!empresa || !process.env.DATABASE_URL) {
  console.error('Uso: DATABASE_URL=... node scripts/ajustar-cadastros-orcamento-15654.mjs --empresa <id> [--apply]')
  process.exit(1)
}

const MATRIZ = { 'KBA-75-6': 35.2, 'HEID-CD5': 49.5, 'HEID-CD7': 49.5, 'HEID-SM2': 49.5, 'ROLAND-RZU2': 110, 'ROLAND-RVU4': 110 }
const LAMINACAO = { 'Laminação maior': 'Plastificadora maior', 'Laminação menor': 'Plastificadora menor' }

const c = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
await c.connect()
try {
  await c.query('BEGIN')
  for (const [lam, plast] of Object.entries(LAMINACAO)) {
    const p = (await c.query(
      `SELECT custo_hora, producao_hora, unidade_base, quant_acertos, tempo_primeiro_acerto_min, tempo_por_acerto_min, centro_producao_id
         FROM acabamento_grafico WHERE empresa_id=$1 AND nome=$2 LIMIT 1`, [empresa, plast])).rows[0]
    if (!p) { console.log(`- ${plast} não encontrada; ${lam} não alterada`); continue }
    const r = await c.query(
      `UPDATE acabamento_grafico SET natureza_custo='HORA_MAQUINA', custo_hora=$3, producao_hora=$4, unidade_base=$5,
              quant_acertos=$6, tempo_primeiro_acerto_min=$7, tempo_por_acerto_min=$8, centro_producao_id=$9
        WHERE empresa_id=$1 AND nome=$2 AND (natureza_custo <> 'HORA_MAQUINA' OR custo_hora IS DISTINCT FROM $3)`,
      [empresa, lam, p.custo_hora, p.producao_hora, p.unidade_base ?? 'FOLHA', p.quant_acertos ?? 1,
        p.tempo_primeiro_acerto_min ?? 0, p.tempo_por_acerto_min ?? 0, p.centro_producao_id])
    console.log(`- ${lam} → hora de máquina (${plast}: R$ ${p.custo_hora}/h, ${p.producao_hora}/h): ${r.rowCount} alterada(s)`)
  }
  for (const [codigo, preco] of Object.entries(MATRIZ)) {
    const r = await c.query(
      `UPDATE centro_producao SET preco_matriz=$3 WHERE empresa_id=$1 AND codigo=$2 AND preco_matriz IS DISTINCT FROM $3`,
      [empresa, codigo, preco])
    console.log(`- matriz ${codigo} = R$ ${preco}: ${r.rowCount} alterada(s)`)
  }
  // 1º acerto (fixo) da KBA = 35 min (CalculoAtividades.tempoPrimeiroAcerto; 15654: 35 + 5 cores × 20 = 2h15).
  const kba = await c.query(
    `UPDATE centro_producao SET tempo_setup_min=35 WHERE empresa_id=$1 AND codigo='KBA-75-6' AND tempo_setup_min IS DISTINCT FROM 35`,
    [empresa])
  console.log(`- KBA-75-6 1º acerto 35 min: ${kba.rowCount} alterada(s)`)
  const q = await c.query(
    `UPDATE parametro_perda SET perda_fixa_folhas=0, perda_variavel=0
      WHERE empresa_id=$1 AND centro_producao_id IS NULL AND tipo_processo_id IS NULL
        AND (perda_fixa_folhas <> 0 OR perda_variavel <> 0)
      RETURNING id`, [empresa])
  console.log(`- quebra padrão 0 (antes 50 folhas + 5%): ${q.rowCount} alterada(s)`)
  await c.query(aplicar ? 'COMMIT' : 'ROLLBACK')
  console.log(aplicar ? 'GRAVADO' : 'SIMULAÇÃO (nada gravado) — use --apply')
} catch (e) {
  await c.query('ROLLBACK')
  console.error('ERRO', e.message)
  process.exitCode = 1
} finally {
  await c.end()
}
