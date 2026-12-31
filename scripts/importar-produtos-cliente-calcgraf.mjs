/**
 * Importa do Calcgraf os PRODUTOS VENDIDOS a cada cliente e as FAMÍLIAS DE VARIAÇÕES
 * (ex.: Q-odor Floral/Jasmim/Lavanda), para a lista do pedido de Repetição no portal.
 *
 * - Produtos vendidos: pedidos ligados a OP (OpItem -> OpItemxPedidoItem -> PedidoItem -> PedidoHeader),
 *   uma linha por cliente + Sigla, com a última data, a última quantidade e quantas vezes foi pedido.
 * - Famílias: cálculos com 2 ou mais Siglas (CalculoAcabadosEstoque). Cliente = o da solicitação do
 *   cálculo; sem cliente, o cliente que comprou essas Siglas (só quando é um só).
 *
 * Cliente do Vizor: casa por cliente.codigo_calcgraf e, se não houver, por CNPJ/CPF.
 * Idempotente (upsert). Nunca apaga nada. Sem --apply roda em simulação.
 *
 * Uso (PowerShell):
 *   node --env-file=C:\Users\caioe\.visiofab-prod.env scripts/importar-produtos-cliente-calcgraf.mjs --empresa <id>
 *   ... --apply                 grava
 *   ... --desde 2023-01-01      período do histórico (padrão 2023-01-01)
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

const args = process.argv.slice(2)
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const empresaId = arg('--empresa')
const aplicar = args.includes('--apply')
const desde = arg('--desde') ?? '2023-01-01'
if (!empresaId) { console.error('Informe --empresa <id>'); process.exit(1) }
if (!/^\d{4}-\d{2}-\d{2}$/.test(desde)) { console.error('--desde no formato AAAA-MM-DD'); process.exit(1) }
const connectionString = process.env.DATABASE_URL_PROD || process.env.DATABASE_URL
if (!connectionString) { console.error('Defina DATABASE_URL_PROD ou DATABASE_URL.'); process.exit(1) }

function queryJson(sql) {
  const tmp = join(tmpdir(), `calcgraf-${Date.now()}.tmp`)
  execFileSync('sqlcmd', ['-S', 'localhost', '-E', '-C', '-d', 'CalcgrafCartonWega', '-y', '0', '-u',
    '-Q', `SET NOCOUNT ON; ${sql} FOR JSON PATH`, '-o', tmp], { maxBuffer: 512 * 1024 * 1024 })
  const txt = readFileSync(tmp).toString('utf16le').replace(/^\uFEFF/, '').replace(/\r?\n/g, '').trim()
  rmSync(tmp, { force: true })
  if (!txt || txt === 'NULL') return []
  if (!txt.startsWith('[')) throw new Error(`SQL Server: ${txt.slice(0, 300)}`)
  return JSON.parse(txt)
}
const digitos = (v) => String(v ?? '').replace(/\D/g, '')
const limpa = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

console.log(`Lendo o Calcgraf (SQL Server local), desde ${desde}...`)
const vendidos = queryJson(`
  SELECT ph.CodNome, MAX(n.CNPJCPF) AS Doc, oh.Numero AS Op, MAX(ph.DataEmissao) AS Data,
         e.CodExterno AS Sigla, MAX(e.Nome) AS Nome, SUM(ox.Quantidade) AS Qtd
  FROM OpHeader oh
  JOIN OpItem oi ON oi.CodOpHeader = oh.Codigo
  JOIN OpItemxPedidoItem ox ON ox.CodOpItem = oi.Codigo
  JOIN PedidoItem pi ON pi.Codigo = ox.CodPedidoItem
  JOIN PedidoHeader ph ON ph.Codigo = pi.CodPedidoHeader
  JOIN Nomes n ON n.Codigo = ph.CodNome
  JOIN EstItensEstoque e ON e.Codigo = oi.CodItemEstoque
  WHERE ISNULL(oh.Ativo, 'S') <> 'N' AND ph.DataEmissao >= '${desde}' AND e.CodExterno IS NOT NULL
  GROUP BY ph.CodNome, oh.Numero, e.CodExterno`)
const calcs = queryJson(`
  SELECT h.NumCalculo, h.DataHoraGravacao AS Data, s.CodClientePrincipal AS CodNome, n.CNPJCPF AS Doc,
         CAST(a.CodExternoAcabado AS varchar(40)) AS Sigla, a.Descricao, a.Quantidade, a.Ordem
  FROM CalculoHeader h
  JOIN CalculoAcabadosEstoque a ON a.Codigo = h.Codigo
  LEFT JOIN Solicitacao s ON s.Codigo = h.CodSolicitacao
  LEFT JOIN Nomes n ON n.Codigo = s.CodClientePrincipal
  WHERE h.NumCalculo IS NOT NULL AND h.DataHoraGravacao >= '${desde}'
    AND h.Codigo = (SELECT MAX(h2.Codigo) FROM CalculoHeader h2 WHERE h2.NumCalculo = h.NumCalculo)
    AND h.Codigo IN (SELECT a2.Codigo FROM CalculoAcabadosEstoque a2 GROUP BY a2.Codigo HAVING COUNT(*) >= 2)`)
console.log(`  ${vendidos.length} linhas de venda, ${calcs.length} linhas de cálculos com variações`)

const client = new pg.Client({ connectionString, ssl: /@localhost|@127\.0\.0\.1/.test(connectionString) ? false : { rejectUnauthorized: false } })
await client.connect()
console.log(`Banco: ${new URL(connectionString).host}`)
const tab = await client.query(`SELECT to_regclass('public.familia_produto_cliente') AS t`)
if (!tab.rows[0].t) { console.error('Tabelas novas ainda não existem. Aguarde o deploy do backend e rode de novo.'); process.exit(1) }
const emp = await client.query(`SELECT razao_social FROM empresa WHERE id = $1`, [empresaId])
if (emp.rowCount === 0) { console.error('Empresa não encontrada.'); process.exit(1) }
console.log(`Empresa: ${emp.rows[0].razao_social}`)
console.log(aplicar ? '*** GRAVANDO ***' : '*** SIMULAÇÃO (nada será gravado; use --apply) ***')

const clientes = (await client.query(`SELECT id, cpf_cnpj, codigo_calcgraf FROM cliente WHERE empresa_id = $1`, [empresaId])).rows
const porCod = new Map(clientes.filter((c) => c.codigo_calcgraf != null).map((c) => [Number(c.codigo_calcgraf), c.id]))
const porDoc = new Map(clientes.map((c) => [digitos(c.cpf_cnpj), c.id]))
const clienteDe = (cod, doc) => porCod.get(Number(cod)) ?? (digitos(doc).length >= 11 ? porDoc.get(digitos(doc)) : undefined)
const produtos = (await client.query(`SELECT id, codigo FROM produto WHERE empresa_id = $1`, [empresaId])).rows
const produtoPorCodigo = new Map(produtos.map((p) => [String(p.codigo).trim(), p.id]))

// ── Produtos vendidos por cliente ─────────────────────────────────────────────────────────────
const hist = new Map() // clienteId|sigla
const compradores = new Map() // sigla -> Set(clienteId)
let semCliente = 0
for (const v of vendidos) {
  const clienteId = clienteDe(v.CodNome, v.Doc)
  if (!clienteId) { semCliente++; continue }
  const sigla = limpa(v.Sigla, 40)
  if (!sigla) continue
  const k = `${clienteId}|${sigla}`
  const data = v.Data ? new Date(v.Data) : null
  const atual = hist.get(k)
  if (!compradores.has(sigla)) compradores.set(sigla, new Set())
  compradores.get(sigla).add(clienteId)
  if (!atual) {
    hist.set(k, { clienteId, sigla, descricao: limpa(v.Nome, 200) || sigla, data, qtd: Number(v.Qtd) || null, op: String(v.Op), ops: new Set([v.Op]) })
  } else {
    atual.ops.add(v.Op)
    if (data && (!atual.data || data > atual.data)) { atual.data = data; atual.qtd = Number(v.Qtd) || null; atual.op = String(v.Op); atual.descricao = limpa(v.Nome, 200) || atual.descricao }
  }
}

// ── Famílias (cálculos com 2+ Siglas) ─────────────────────────────────────────────────────────
const porCalculo = new Map()
for (const c of calcs) {
  const g = porCalculo.get(c.NumCalculo) ?? { num: c.NumCalculo, data: c.Data ? new Date(c.Data) : null, cod: c.CodNome, doc: c.Doc, itens: [] }
  const sigla = limpa(c.Sigla, 40)
  if (sigla && !g.itens.some((i) => i.sigla === sigla)) {
    g.itens.push({ sigla, descricao: limpa(c.Descricao, 200) || sigla, quantidade: Number(c.Quantidade) || 0, ordem: Number(c.Ordem) || 0 })
  }
  porCalculo.set(c.NumCalculo, g)
}
function nomeFamilia(itens) {
  const nomes = itens.map((i) => i.descricao.toUpperCase())
  let p = nomes[0]
  for (const n of nomes.slice(1)) { let i = 0; while (i < p.length && i < n.length && p[i] === n[i]) i++; p = p.slice(0, i) }
  p = p.replace(/[\s\-/(,.]+$/, '').trim()
  // Final comum (ex.: "- FUNDO AUTOMÁTICO") distingue famílias de mesmo começo.
  let f = nomes[0]
  for (const n of nomes.slice(1)) { let i = 0; while (i < f.length && i < n.length && f[f.length - 1 - i] === n[n.length - 1 - i]) i++; f = f.slice(f.length - i) }
  f = f.replace(/^[^A-Z0-9À-Ú]+/, '').trim()
  const base = p.length >= 8 ? p : itens[0].descricao
  return (f.length >= 4 && !base.endsWith(f) ? `${base} - ${f}` : base).slice(0, 200)
}
const familias = new Map() // clienteId|chave
let famSemCliente = 0
for (const g of porCalculo.values()) {
  if (g.itens.length < 2) continue
  let clienteId = clienteDe(g.cod, g.doc)
  if (!clienteId) {
    const cands = new Set()
    for (const i of g.itens) for (const c of compradores.get(i.sigla) ?? []) cands.add(c)
    if (cands.size === 1) clienteId = [...cands][0]
  }
  if (!clienteId) { famSemCliente++; continue }
  const itens = [...g.itens].sort((a, b) => a.ordem - b.ordem || a.sigla.localeCompare(b.sigla))
  const chave = itens.map((i) => i.sigla).sort().join(',').slice(0, 1000)
  const k = `${clienteId}|${chave}`
  const atual = familias.get(k)
  if (!atual) familias.set(k, { clienteId, chave, nome: nomeFamilia(itens), itens, calc: g.num, data: g.data, vezes: 1 })
  else {
    atual.vezes++
    if (g.data && (!atual.data || g.data > atual.data)) { atual.data = g.data; atual.calc = g.num; atual.itens = itens }
  }
}

// Mesmo nome no mesmo cliente: acrescenta a faixa de Siglas para o representante distinguir.
const nomesPorCliente = new Map()
for (const f of familias.values()) {
  const k = `${f.clienteId}|${f.nome}`
  nomesPorCliente.set(k, (nomesPorCliente.get(k) ?? 0) + 1)
}
for (const f of familias.values()) {
  if ((nomesPorCliente.get(`${f.clienteId}|${f.nome}`) ?? 0) > 1) {
    const s = f.itens.map((i) => i.sigla).sort()
    f.nome = `${f.nome} (${s[0]}${s.length > 1 ? ` a ${s[s.length - 1]}` : ''})`.slice(0, 200)
  }
}

console.log(`\nProdutos vendidos: ${hist.size} (cliente + Sigla) em ${new Set([...hist.values()].map((h) => h.clienteId)).size} clientes`)
console.log(`  Linhas de venda sem cliente no Vizor: ${semCliente}`)
console.log(`Famílias: ${familias.size} em ${new Set([...familias.values()].map((f) => f.clienteId)).size} clientes`)
console.log(`  Cálculos com variações sem cliente identificável: ${famSemCliente}`)
const exemplos = [...familias.values()].sort((a, b) => b.vezes - a.vezes).slice(0, 15)
for (const f of exemplos) console.log(`  ${String(f.vezes).padStart(3)}x  ${f.itens.length} variações  ${f.nome}`)

if (aplicar) {
  await client.query('BEGIN')
  try {
    for (const h of hist.values()) {
      await client.query(`
        INSERT INTO produto_cliente_historico (id, empresa_id, cliente_id, sigla, descricao, produto_id, ultima_data, ultima_quantidade, vezes, ultima_op, origem, atualizado_em)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'CALCGRAF',now())
        ON CONFLICT (empresa_id, cliente_id, sigla) DO UPDATE SET
          descricao = EXCLUDED.descricao, produto_id = COALESCE(produto_cliente_historico.produto_id, EXCLUDED.produto_id),
          ultima_data = GREATEST(produto_cliente_historico.ultima_data, EXCLUDED.ultima_data),
          ultima_quantidade = CASE WHEN produto_cliente_historico.ultima_data IS NULL OR EXCLUDED.ultima_data >= produto_cliente_historico.ultima_data
                                   THEN EXCLUDED.ultima_quantidade ELSE produto_cliente_historico.ultima_quantidade END,
          vezes = GREATEST(produto_cliente_historico.vezes, EXCLUDED.vezes), ultima_op = EXCLUDED.ultima_op, atualizado_em = now()`,
        [randomUUID(), empresaId, h.clienteId, h.sigla, h.descricao, produtoPorCodigo.get(h.sigla) ?? null, h.data, h.qtd, h.ops.size, h.op])
    }
    for (const f of familias.values()) {
      const itens = f.itens.map(({ sigla, descricao, quantidade }) => ({ sigla, descricao, quantidade }))
      await client.query(`
        INSERT INTO familia_produto_cliente (id, empresa_id, cliente_id, nome, chave, itens, ultimo_calculo, ultima_data, vezes, origem, atualizado_em)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,'CALCGRAF',now())
        ON CONFLICT (empresa_id, cliente_id, chave) DO UPDATE SET
          itens = EXCLUDED.itens, ultimo_calculo = EXCLUDED.ultimo_calculo, ultima_data = EXCLUDED.ultima_data,
          vezes = GREATEST(familia_produto_cliente.vezes, EXCLUDED.vezes), atualizado_em = now()`,
        [randomUUID(), empresaId, f.clienteId, f.nome, f.chave, JSON.stringify(itens), f.calc, f.data, f.vezes])
    }
    await client.query('COMMIT')
    console.log('\nGravado.')
  } catch (e) {
    await client.query('ROLLBACK'); console.error('Erro, nada gravado:', e.message); process.exitCode = 1
  }
} else {
  console.log('\nSimulação concluída. Rode de novo com --apply para gravar.')
}
await client.end()
