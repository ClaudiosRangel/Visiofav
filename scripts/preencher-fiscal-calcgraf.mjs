/**
 * Completa o cadastro FISCAL de produtos e clientes da empresa com os dados da base de referência
 * (docs/fiscal-analise-calcgraf-vs-vizor.md §3.2 e §3.3).
 * Padrão = SIMULAÇÃO (não grava). Só com --apply. Só preenche campo VAZIO ou zerado (nunca sobrescreve).
 *
 * Produtos (casados pelo código: EstItensEstoque.CodExterno ou Codigo = produto.codigo):
 *   - aliq_ipi: do item; senão da classificação fiscal (NCM). Só quando o produto está com 0 e não é isento.
 *   - origem_prod (quando 0), cest, c_ean (GTIN válido), numero_fci, percentual_importado.
 * Clientes (casados pelo CNPJ/CPF só com dígitos):
 *   - optante_simples, indicador_ie (9 não contribuinte sem IE; 2 IE "ISENTO"), inscricao_suframa,
 *     inscricao_municipal, aliquota_icms (só quando a base tem alíquota fixa > 0).
 *
 * Entradas (fora do git): cartoon/export/calcgraf-fiscal-itens.json e calcgraf-fiscal-clientes.json
 * Uso:
 *   $env:DATABASE_URL="<conexão>"; node scripts/preencher-fiscal-calcgraf.mjs --empresa <empresaId>           (simula)
 *   $env:DATABASE_URL="<conexão>"; node scripts/preencher-fiscal-calcgraf.mjs --empresa <empresaId> --apply   (grava)
 */
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const empresaId = arg('empresa')
const aplicar = process.argv.includes('--apply')
if (!empresaId || !process.env.DATABASE_URL) {
  console.error('Informe --empresa <empresaId> e DATABASE_URL')
  process.exit(1)
}
const ler = (f) => JSON.parse(fs.readFileSync(path.join('cartoon', 'export', f), 'utf8').replace(/^\uFEFF/, ''))
const dig = (v) => String(v ?? '').replace(/\D/g, '')
const vazio = (v) => !String(v ?? '').trim()
const gtinValido = (g) => [8, 12, 13, 14].includes(dig(g).length) && !/^0+$/.test(dig(g))

// Produtos da base, por código
const itens = ler('calcgraf-fiscal-itens.json')
const porCodigo = new Map()
for (const i of itens) {
  for (const k of [i.codExterno, i.codigo]) {
    const c = String(k ?? '').trim()
    if (c && !porCodigo.has(c)) porCodigo.set(c, i)
  }
}
// Clientes da base, por documento
const clientesBase = ler('calcgraf-fiscal-clientes.json')
const porDoc = new Map()
for (const c of clientesBase) {
  const d = dig(c.doc)
  if (d.length >= 11 && !porDoc.has(d)) porDoc.set(d, c)
}

const urlBanco = String(process.env.DATABASE_URL ?? '').trim().replace(/^["'<]+|["'>]+$/g, '')
try {
  const u = new URL(urlBanco)
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error('protocolo')
  console.log(`Banco: ${u.hostname}`)
} catch {
  console.error('DATABASE_URL inválida. Use: $env:DATABASE_URL="postgresql://usuario:senha@host/banco?sslmode=require" (sem < >).')
  process.exit(1)
}
const db = new pg.Client({ connectionString: urlBanco, ssl: urlBanco.includes('localhost') ? false : { rejectUnauthorized: false } })
await db.connect()
try {
  // ── Produtos ─────────────────────────────────────────────────────────────
  const { rows: produtos } = await db.query(
    `SELECT id, codigo, aliq_ipi, origem_prod, cest, c_ean, numero_fci, percentual_importado FROM produto WHERE empresa_id = $1`,
    [empresaId],
  )
  const contP = { produtos: produtos.length, casados: 0, ipi: 0, origem: 0, cest: 0, gtin: 0, fci: 0 }
  const updP = []
  for (const p of produtos) {
    const b = porCodigo.get(String(p.codigo).trim())
    if (!b) continue
    contP.casados++
    const set = {}
    const isento = Number(b.ipiIsento) === -1 || Number(b.ncmIsento) === -1
    const ipi = Number(b.aliqIpiItem) > 0 ? Number(b.aliqIpiItem) : Number(b.aliqIpiNcm) > 0 ? Number(b.aliqIpiNcm) : 0
    if (Number(p.aliq_ipi) === 0 && ipi > 0 && !isento) { set.aliq_ipi = ipi; contP.ipi++ }
    if (Number(p.origem_prod) === 0 && Number(b.origem) > 0 && Number(b.origem) <= 8) { set.origem_prod = Number(b.origem); contP.origem++ }
    if (vazio(p.cest) && dig(b.cest).length === 7) { set.cest = dig(b.cest); contP.cest++ }
    if (vazio(p.c_ean) && gtinValido(b.gtin)) { set.c_ean = dig(b.gtin); contP.gtin++ }
    if (vazio(p.numero_fci) && !vazio(b.fci)) {
      set.numero_fci = String(b.fci).trim().slice(0, 36)
      if (p.percentual_importado == null && Number(b.percImportado) > 0) set.percentual_importado = Number(b.percImportado)
      contP.fci++
    }
    if (Object.keys(set).length > 0) updP.push({ id: p.id, set })
  }
  console.log('Produtos:', contP)

  // ── Clientes ─────────────────────────────────────────────────────────────
  const { rows: clientes } = await db.query(
    `SELECT id, cpf_cnpj, insc_estadual, indicador_ie, optante_simples, inscricao_suframa, inscricao_municipal, aliquota_icms
       FROM cliente WHERE empresa_id = $1`,
    [empresaId],
  )
  const contC = { clientes: clientes.length, casados: 0, simples: 0, indicadorIe: 0, suframa: 0, im: 0, aliquota: 0 }
  const updC = []
  for (const c of clientes) {
    const b = porDoc.get(dig(c.cpf_cnpj))
    if (!b) continue
    contC.casados++
    const set = {}
    if (!c.optante_simples && Number(b.simples) === -1) { set.optante_simples = true; contC.simples++ }
    if (c.indicador_ie == null) {
      const ie = String(b.ie ?? '').trim().toUpperCase()
      const ind = ie.startsWith('ISENT') ? 2 : Number(b.naoContribuinte) === -1 && !dig(ie) ? 9 : null
      if (ind) { set.indicador_ie = ind; contC.indicadorIe++ }
    }
    if (vazio(c.inscricao_suframa) && dig(b.suframa)) { set.inscricao_suframa = dig(b.suframa).slice(0, 12); contC.suframa++ }
    if (vazio(c.inscricao_municipal) && String(b.im ?? '').trim()) { set.inscricao_municipal = String(b.im).trim().slice(0, 20); contC.im++ }
    if (c.aliquota_icms == null && Number(b.aliqIcms) > 0) { set.aliquota_icms = Number(b.aliqIcms); contC.aliquota++ }
    if (Object.keys(set).length > 0) updC.push({ id: c.id, set })
  }
  console.log('Clientes:', contC)

  if (!aplicar) {
    console.log(`SIMULAÇÃO: ${updP.length} produto(s) e ${updC.length} cliente(s) seriam atualizados. Use --apply para gravar.`)
  } else {
    await db.query('BEGIN')
    for (const [tabela, lista] of [['produto', updP], ['cliente', updC]]) {
      for (const u of lista) {
        const cols = Object.keys(u.set)
        const sql = `UPDATE ${tabela} SET ${cols.map((k, i) => `"${k}" = $${i + 3}`).join(', ')} WHERE id = $1 AND empresa_id = $2`
        await db.query(sql, [u.id, empresaId, ...cols.map((k) => u.set[k])])
      }
    }
    await db.query('COMMIT')
    console.log(`GRAVADO: ${updP.length} produto(s) e ${updC.length} cliente(s).`)
  }
} catch (e) {
  await db.query('ROLLBACK').catch(() => {})
  throw e
} finally {
  await db.end()
}
