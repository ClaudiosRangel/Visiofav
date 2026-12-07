/**
 * Corrige atividades de acabamento que a importação classificou como MATERIAL só pelo nome
 * ("verniz", "laminação"), mas que na base de referência são ATIVIDADES de hora de máquina:
 * no pré-cálculo saem em ACABAMENTO (h:mm × custo-hora) e o material (Verniz UV F100, BOPP...)
 * vem à parte, pela seleção de material da atividade.
 *
 * Valores da base de referência (CalculoAtividades + Tabela de Custos 2, centro mais usado):
 *   Verniz UV Total / UV Total 02 / UV Local Wega / p/Blister → 155,00/h, 5.000 folhas/h
 *   Laminação maior → 60,00/h, 4.000 folhas/h · Laminação menor → 60,00/h, 800 folhas/h
 *   SG (Laminadora) → 60,00/h, 4.000 folhas/h
 *
 * Padrão = SIMULAÇÃO. Grava só com --apply. Só altera atividades que hoje NÃO são hora de máquina;
 * custo-hora/produção só são preenchidos quando vazios (não sobrescreve ajuste manual).
 *
 * Uso: node scripts/corrigir-atividades-verniz-hora.mjs --empresa <id> [--apply]
 *      (conexão em DATABASE_URL_PROD ou DATABASE_URL)
 */
import pg from 'pg'

const ALVOS = [
  { codigo: 9, nome: 'Verniz UV Total', custoHora: 155, producaoHora: 5000 },
  { codigo: 69, nome: 'Verniz UV Total 02', custoHora: 155, producaoHora: 5000 },
  { codigo: 60, nome: 'Verniz UV Local Wega', custoHora: 155, producaoHora: 5000 },
  { codigo: 65, nome: 'Verniz p/Blister', custoHora: 155, producaoHora: 5000 },
  { codigo: 37, nome: 'Laminação maior', custoHora: 60, producaoHora: 4000 },
  { codigo: 38, nome: 'Laminação menor', custoHora: 60, producaoHora: 800 },
  { codigo: 68, nome: 'SG (Laminadora)', custoHora: 60, producaoHora: 4000 },
]

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const empresaId = arg('empresa')
const apply = process.argv.includes('--apply')
const url = process.env.DATABASE_URL_PROD || process.env.DATABASE_URL
if (!empresaId || !url) {
  console.error('Informe --empresa <id> e a conexão em DATABASE_URL_PROD (ou DATABASE_URL).')
  process.exit(1)
}
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '')

const db = new pg.Client({ connectionString: url, ssl: url.includes('localhost') ? false : { rejectUnauthorized: false } })
await db.connect()
try {
  await db.query('BEGIN')
  const { rows } = await db.query(
    `SELECT id, codigo, nome, natureza_custo, custo_hora, producao_hora, unidade_base
       FROM acabamento_grafico WHERE empresa_id = $1`,
    [empresaId],
  )
  let alterados = 0
  for (const alvo of ALVOS) {
    const a =
      rows.find((r) => r.codigo === `CG-ACAB-${alvo.codigo}`) ??
      rows.find((r) => norm(r.nome) === norm(alvo.nome))
    if (!a) {
      console.log(`  - ${alvo.nome}: não encontrada no cadastro`)
      continue
    }
    if (a.natureza_custo === 'HORA_MAQUINA') {
      console.log(`  = ${a.nome} (${a.codigo}): já é hora de máquina (custo ${a.custo_hora ?? '—'}/h)`)
      continue
    }
    const custo = Number(a.custo_hora) > 0 ? Number(a.custo_hora) : alvo.custoHora
    const prod = Number(a.producao_hora) > 0 ? Number(a.producao_hora) : alvo.producaoHora
    console.log(`  * ${a.nome} (${a.codigo}): ${a.natureza_custo} → HORA_MAQUINA, ${custo}/h, ${prod} folhas/h`)
    await db.query(
      `UPDATE acabamento_grafico
          SET natureza_custo = 'HORA_MAQUINA', custo_hora = $1, producao_hora = $2,
              unidade_base = COALESCE(unidade_base, 'FOLHA'), atualizado_em = now()
        WHERE id = $3 AND empresa_id = $4`,
      [custo, prod, a.id, empresaId],
    )
    alterados++
  }
  console.log(`Atividades corrigidas: ${alterados}.`)
  if (apply) {
    await db.query('COMMIT')
    console.log('GRAVADO. Recalcule os itens que usam essas atividades.')
  } else {
    await db.query('ROLLBACK')
    console.log('SIMULAÇÃO (nada gravado). Use --apply para gravar.')
  }
} catch (e) {
  await db.query('ROLLBACK').catch(() => {})
  throw e
} finally {
  await db.end()
}
