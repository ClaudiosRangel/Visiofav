/**
 * Vincula representantes e clientes do Vizor aos do Calcgraf.
 *
 * 1. Vendedor.codigo = codigo do representante no Calcgraf (NomesxVendedores.Codigo).
 *    Casamento: CPF provisorio SEM-DOC-<codigo>, depois CPF real, depois nome (so se unico).
 * 2. Cliente.vendedor_id = representante do cliente no Calcgraf (NomesxClientesxAgentes).
 *    Casamento do cliente: codigo_calcgraf, depois CNPJ/CPF.
 *
 * So preenche o que esta vazio. Nunca apaga nada. Clientes que ja tem representante so mudam
 * com --sobrescrever. Sem --apply roda em simulacao e so mostra o relatorio.
 *
 * Le o Calcgraf do SQL Server local restaurado (sqlcmd, banco CalcgrafCartonWega).
 * Precisa da coluna vendedor.codigo (criada pelo migrate-prod no deploy).
 *
 * Uso (PowerShell):
 *   node --env-file=C:\Users\caioe\.visiofab-prod.env scripts/vincular-representantes-calcgraf.mjs --empresa <id>
 *   node --env-file=C:\Users\caioe\.visiofab-prod.env scripts/vincular-representantes-calcgraf.mjs --empresa <id> --apply
 * A connection string vem de DATABASE_URL_PROD ou DATABASE_URL.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import pg from 'pg'

const args = process.argv.slice(2)
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const empresaId = arg('--empresa')
const aplicar = args.includes('--apply')
const sobrescrever = args.includes('--sobrescrever')
if (!empresaId) { console.error('Informe --empresa <id>'); process.exit(1) }

const connectionString = process.env.DATABASE_URL_PROD || process.env.DATABASE_URL
if (!connectionString) { console.error('Defina DATABASE_URL_PROD ou DATABASE_URL.'); process.exit(1) }

function queryJson(sql) {
  const tmp = join(tmpdir(), `calcgraf-${Date.now()}.tmp`)
  execFileSync('sqlcmd', ['-S', 'localhost', '-E', '-C', '-d', 'CalcgrafCartonWega', '-y', '0', '-u',
    '-Q', `SET NOCOUNT ON; ${sql} FOR JSON PATH`, '-o', tmp], { maxBuffer: 256 * 1024 * 1024 })
  const txt = readFileSync(tmp).toString('utf16le').replace(/^\uFEFF/, '').replace(/\r?\n/g, '').trim()
  rmSync(tmp, { force: true })
  return !txt || txt === 'NULL' ? [] : JSON.parse(txt)
}

const digitos = (v) => String(v ?? '').replace(/\D/g, '')
const docValido = (d) => d.length === 11 || d.length === 14
const normNome = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

console.log('Lendo o Calcgraf (SQL Server local)...')
const repsCg = queryJson(`SELECT v.Codigo, n.RazaoSocial, n.NomePrincipal, n.CNPJCPF
  FROM NomesxVendedores v JOIN Nomes n ON n.Codigo = v.Codigo`)
const vinculosCg = queryJson(`SELECT x.CodNome, x.CodAgente, x.TipoAgente, n.CNPJCPF
  FROM NomesxClientesxAgentes x JOIN Nomes n ON n.Codigo = x.CodNome WHERE x.CodAgente > 0`)
const nomeRepCg = new Map(repsCg.map((r) => [r.Codigo, (r.RazaoSocial || r.NomePrincipal || '').trim()]))
console.log(`  ${repsCg.length} representantes, ${vinculosCg.length} vinculos cliente-representante`)

const client = new pg.Client({ connectionString, ssl: /@localhost|@127\.0\.0\.1/.test(connectionString) ? false : { rejectUnauthorized: false } })
await client.connect()
console.log(`Banco: ${new URL(connectionString).host}`)

const col = await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'vendedor' AND column_name = 'codigo'`)
if (col.rowCount === 0) {
  console.error('A coluna vendedor.codigo nao existe. Aguarde o deploy do backend (migrate-prod) e rode de novo.')
  process.exit(1)
}
const emp = await client.query(`SELECT razao_social FROM empresa WHERE id = $1`, [empresaId])
if (emp.rowCount === 0) { console.error('Empresa nao encontrada.'); process.exit(1) }
console.log(`Empresa: ${emp.rows[0].razao_social}`)
console.log(aplicar ? '*** GRAVANDO ***' : '*** SIMULACAO (nada sera gravado; use --apply) ***')

// ── 1. Codigo dos vendedores ──────────────────────────────────────────────────────────────────
const vend = (await client.query(`SELECT id, nome, cpf, codigo FROM vendedor WHERE empresa_id = $1`, [empresaId])).rows
const porCodigo = new Map(vend.filter((v) => v.codigo != null).map((v) => [v.codigo, v]))
const porCpf = new Map(); const porNome = new Map()
for (const v of vend) {
  const d = digitos(v.cpf); if (docValido(d) && !String(v.cpf).startsWith('SEM-DOC')) porCpf.set(d, v)
  const n = normNome(v.nome); porNome.set(n, porNome.has(n) ? null : v)
}
const updVend = []; const semPar = []; const conflitos = []
for (const r of repsCg) {
  if (porCodigo.has(r.Codigo)) continue
  const d = digitos(r.CNPJCPF)
  let v = vend.find((x) => x.cpf === `SEM-DOC-${r.Codigo}`.slice(0, 14))
    ?? (docValido(d) ? porCpf.get(d) : undefined)
    ?? porNome.get(normNome(r.RazaoSocial || r.NomePrincipal)) ?? undefined
  if (!v) { semPar.push(`${r.Codigo} ${nomeRepCg.get(r.Codigo)}`); continue }
  if (v.codigo != null) { if (v.codigo !== r.Codigo) conflitos.push(`${v.nome}: Vizor ${v.codigo}, Calcgraf ${r.Codigo}`); continue }
  v.codigo = r.Codigo; porCodigo.set(r.Codigo, v); updVend.push(v)
}
console.log(`\nVendedores: ${updVend.length} recebem codigo, ${porCodigo.size} com codigo no total.`)
for (const v of updVend) console.log(`  ${String(v.codigo).padStart(5)}  ${v.nome}`)
if (semPar.length) console.log(`  Sem vendedor no Vizor (${semPar.length}): ${semPar.join('; ')}`)
if (conflitos.length) console.log(`  Codigo divergente, nao alterado: ${conflitos.join('; ')}`)

// ── 2. Representante dos clientes ─────────────────────────────────────────────────────────────
const agentePorCliente = new Map() // CodNome -> { agentes:Set, tipo, doc }
for (const x of vinculosCg) {
  const atual = agentePorCliente.get(x.CodNome)
  if (!atual || x.TipoAgente < atual.tipo) agentePorCliente.set(x.CodNome, { tipo: x.TipoAgente, agentes: new Set([x.CodAgente]), doc: digitos(x.CNPJCPF) })
  else if (x.TipoAgente === atual.tipo) atual.agentes.add(x.CodAgente)
}
const cli = (await client.query(`SELECT id, razao_social, cpf_cnpj, codigo_calcgraf, vendedor_id FROM cliente WHERE empresa_id = $1`, [empresaId])).rows
const cliPorCod = new Map(cli.filter((c) => c.codigo_calcgraf != null).map((c) => [c.codigo_calcgraf, c]))
const cliPorDoc = new Map(cli.map((c) => [digitos(c.cpf_cnpj), c]))
const updCli = []; let jaOk = 0, mantidos = 0, semCliente = 0, ambiguos = 0, semVendedor = 0
const faltaVendedor = new Map()
for (const [codNome, info] of agentePorCliente) {
  if (info.agentes.size > 1) { ambiguos++; continue }
  const codAgente = [...info.agentes][0]
  const c = cliPorCod.get(codNome) ?? (docValido(info.doc) ? cliPorDoc.get(info.doc) : undefined)
  if (!c) { semCliente++; continue }
  const v = porCodigo.get(codAgente)
  if (!v) { semVendedor++; faltaVendedor.set(codAgente, (faltaVendedor.get(codAgente) ?? 0) + 1); continue }
  if (c.vendedor_id === v.id) { jaOk++; continue }
  if (c.vendedor_id && !sobrescrever) { mantidos++; continue }
  updCli.push({ c, v })
}
const porRep = new Map()
for (const { v } of updCli) porRep.set(v.nome, (porRep.get(v.nome) ?? 0) + 1)
console.log(`\nClientes: ${updCli.length} recebem representante, ${jaOk} ja estavam certos.`)
for (const [n, q] of [...porRep].sort((a, b) => b[1] - a[1])) console.log(`  ${String(q).padStart(4)}  ${n}`)
console.log(`  Ja tinham outro representante (mantidos; use --sobrescrever): ${mantidos}`)
console.log(`  Cliente nao encontrado no Vizor: ${semCliente}`)
console.log(`  Mais de um representante no Calcgraf (nao alterado): ${ambiguos}`)
if (semVendedor) console.log(`  Representante sem vendedor no Vizor: ${semVendedor} (${[...faltaVendedor].map(([k, q]) => `${k} ${nomeRepCg.get(k)}: ${q}`).join('; ')})`)

const relatorio = join(tmpdir(), `vincular-representantes-${Date.now()}.csv`)
writeFileSync(relatorio, ['cliente;cnpj;representante;codigo',
  ...updCli.map(({ c, v }) => `${c.razao_social};${c.cpf_cnpj};${v.nome};${v.codigo}`)].join('\n'), 'utf8')
console.log(`\nLista dos clientes alterados: ${relatorio}`)

if (aplicar) {
  await client.query('BEGIN')
  try {
    for (const v of updVend) await client.query(`UPDATE vendedor SET codigo = $1, atualizado_em = now() WHERE id = $2 AND empresa_id = $3 AND codigo IS NULL`, [v.codigo, v.id, empresaId])
    for (const { c, v } of updCli) await client.query(`UPDATE cliente SET vendedor_id = $1, atualizado_em = now() WHERE id = $2 AND empresa_id = $3`, [v.id, c.id, empresaId])
    await client.query('COMMIT')
    console.log('Gravado.')
  } catch (e) {
    await client.query('ROLLBACK'); console.error('Erro, nada gravado:', e.message); process.exitCode = 1
  }
} else {
  console.log('Simulacao concluida. Rode de novo com --apply para gravar.')
}
await client.end()
