// Traz os ajustes de produtividade das restrições (base restaurada do sistema de referência,
// tabela AjustesProdutividade, função "Restrição Manual") para restricao_acabamento do Vizor:
//   DadoAjustar "Produção/Hora" → fator_producao;  "Acerto" → fator_acerto.
// Também grava o tempo de troca de jogo de chapa por cor nas máquinas de impressão.
// Casa a atividade pelo código CG-ACAB-<CodAtividade> e a restrição pelo nome (sem acento/caixa).
// Só preenche campo vazio. Uso:
//   DATABASE_URL_PROD=... node scripts/importar-fatores-restricao-calcgraf.mjs --empresa <id> [--apply]
import { execFileSync } from 'node:child_process'
import { readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'

const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined }
const EMPRESA = arg('--empresa')
const apply = process.argv.includes('--apply')
const url = process.env.DATABASE_URL_PROD
if (!EMPRESA || !url) { console.error('Uso: DATABASE_URL_PROD=... node scripts/importar-fatores-restricao-calcgraf.mjs --empresa <id> [--apply]'); process.exit(1) }

// Tempo de troca de chapa por cor a cada jogo a mais, levantado na base (moda dos cálculos com 2+ jogos).
const TROCA_POR_MAQUINA = [
  { padrao: /kba.*75|kba.*6/i, minutos: 14 },
  { padrao: /cd\s*-?\s*5|cd5/i, minutos: 16 },
  { padrao: /cd\s*-?\s*7|cd7/i, minutos: 20 },
  { padrao: /rvu/i, minutos: 25 },
  { padrao: /\bsm\s*-?\s*2|sm2|heidelberg sm/i, minutos: 12 },
]

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

// 1) Lê a base restaurada (somente leitura).
const saida = join(tmpdir(), `ajustes-${Date.now()}.txt`)
execFileSync('sqlcmd', [
  '-S', 'localhost', '-E', '-C', '-d', process.env.CALCGRAF_DB || 'CalcgrafCartonWega2026', '-y', '0', '-s', '~', '-u', '-o', saida,
  '-Q', "SET NOCOUNT ON; SELECT CodAtividade, DadoAjustar, Valor, Fator FROM AjustesProdutividade WHERE Funcao = 'Restrição Manual' AND DadoAjustar IN ('Acerto','Produção/Hora') AND Fator > 0",
])
const linhas = readFileSync(saida, 'utf16le').split(/\r?\n/).map((l) => l.split('~').map((x) => x.trim())).filter((r) => r.length >= 4 && /^\d+$/.test(r[0]))
unlinkSync(saida)
const todosAjustes = linhas.map(([cod, dado, valor, fator]) => ({ cod, codigo: `CG-ACAB-${cod}`, dado, restricao: valor, fator: Number(fator) }))

// O sistema de referência só aplica o ajuste quando o nome da restrição da atividade é EXATAMENTE o do ajuste
// (ex.: "Normal Repetição " com espaço no fim nunca casa com "Normal Repetição": o fator 0,2 não é aplicado
// — conferido nos cálculos 15673..15730, acerto da Bobst E fica 150 min). Lê os nomes crus com marcador.
const saidaR = join(tmpdir(), `restricoes-${Date.now()}.txt`)
execFileSync('sqlcmd', [
  '-S', 'localhost', '-E', '-C', '-d', process.env.CALCGRAF_DB || 'CalcgrafCartonWega2026', '-y', '0', '-s', '~', '-u', '-o', saidaR,
  '-Q', "SET NOCOUNT ON; SELECT CodAtividade, '[' + Nome + ']' FROM RestricoesManuais",
])
const nomesCrus = new Set(
  readFileSync(saidaR, 'utf16le').split(/\r?\n/).map((l) => l.split('~')).filter((r) => r.length >= 2 && /^\s*\d+\s*$/.test(r[0]))
    .map((r) => `${r[0].trim()}|${r[1].trim().replace(/^\[/, '').replace(/\]$/, '')}`),
)
unlinkSync(saidaR)
const ajustes = todosAjustes.filter((a) => nomesCrus.has(`${a.cod}|${a.restricao}`))
const ignorados = todosAjustes.filter((a) => !nomesCrus.has(`${a.cod}|${a.restricao}`))
console.log(`Ajustes na base restaurada: ${todosAjustes.length} (aplicados no sistema de referência: ${ajustes.length})`)
if (ignorados.length) console.log('Sem efeito no sistema de referência (nome da restrição não bate exatamente):\n  ' + ignorados.map((a) => `${a.codigo} · ${a.restricao} (${a.dado} ${a.fator})`).join('\n  '))

const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await c.connect()
await c.query('BEGIN')
try {
  const { rows: restr } = await c.query(
    `SELECT r.id, r.nome, r.fator_producao, r.fator_acerto, a.codigo FROM restricao_acabamento r
       JOIN acabamento_grafico a ON a.id = r.acabamento_grafico_id AND a.empresa_id = r.empresa_id
      WHERE r.empresa_id = $1`,
    [EMPRESA],
  )
  let gravados = 0
  const semPar = []
  for (const aj of ajustes) {
    const alvo = restr.filter((r) => r.codigo === aj.codigo && norm(r.nome) === norm(aj.restricao))
    if (alvo.length === 0) { semPar.push(`${aj.codigo} · ${aj.restricao}`); continue }
    const coluna = aj.dado === 'Acerto' ? 'fator_acerto' : 'fator_producao'
    for (const r of alvo) {
      if (r[coluna] != null) continue
      console.log(`  ${aj.codigo} · ${r.nome}: ${coluna} = ${aj.fator}`)
      await c.query(`UPDATE restricao_acabamento SET ${coluna} = $1 WHERE id = $2 AND empresa_id = $3`, [aj.fator, r.id, EMPRESA])
      gravados++
    }
  }
  console.log(`Fatores gravados: ${gravados}`)
  if (semPar.length) console.log(`Sem restrição correspondente no Vizor (${semPar.length}):\n  ` + semPar.join('\n  '))

  // 2) Tempo de troca de jogo nas máquinas de impressão (só onde está vazio).
  const { rows: maquinas } = await c.query(
    `SELECT cp.id, cp.codigo, cp.descricao, cp.tempo_troca_jogo_por_cor_min FROM centro_producao cp
       LEFT JOIN tipo_processo tp ON tp.id = cp.tipo_processo_id
      WHERE cp.empresa_id = $1 AND (tp.codigo = 'IMPRESSAO' OR cp.acerto_por_cor_min IS NOT NULL)`,
    [EMPRESA],
  )
  let maqGravadas = 0
  for (const m of maquinas) {
    const texto = `${m.codigo} ${m.descricao}`
    const regra = TROCA_POR_MAQUINA.find((t) => t.padrao.test(texto))
    if (!regra || m.tempo_troca_jogo_por_cor_min != null) continue
    console.log(`  ${texto}: troca de jogo ${regra.minutos} min por cor`)
    await c.query('UPDATE centro_producao SET tempo_troca_jogo_por_cor_min = $1 WHERE id = $2 AND empresa_id = $3', [regra.minutos, m.id, EMPRESA])
    maqGravadas++
  }
  console.log(`Máquinas gravadas: ${maqGravadas}`)
  if (apply) { await c.query('COMMIT'); console.log('GRAVADO.') } else { await c.query('ROLLBACK'); console.log('SIMULAÇÃO (nada gravado). Use --apply para gravar.') }
} catch (e) {
  await c.query('ROLLBACK')
  throw e
} finally {
  await c.end()
}
