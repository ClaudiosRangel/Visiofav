/**
 * Preenche o cadastro fiscal dos produtos da empresa a partir do faturamento real (Calcgraf + XMLs autorizados).
 * Padrão = SIMULAÇÃO (não grava). Só com --apply. Só preenche campo VAZIO (nunca sobrescreve ajuste manual).
 *
 *  - NCM: 1º do item de estoque do Calcgraf (EstItensEstoque.Codigo ou CodExterno = código do produto);
 *         2º do XML autorizado mais recente com o mesmo cProd.
 *  - CFOP padrão de venda: o mais usado nas notas para o produto (estadual 5xxx e interestadual 6xxx); sem nota,
 *    o da indústria de embalagem (5101 / 6101), que é o padrão das notas da Wega.
 *  - Unidade comercial: a das notas, quando o produto não tem.
 *
 * Entradas (fora do git): cartoon/export/calcgraf-ncm-itens.json e cartoon/xml-emitidas/*.xml
 * Uso:
 *   $env:DATABASE_URL="<conexão>"; node scripts/preencher-fiscal-produtos.mjs --empresa <empresaId>           (simula)
 *   $env:DATABASE_URL="<conexão>"; node scripts/preencher-fiscal-produtos.mjs --empresa <empresaId> --apply   (grava)
 */
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { XMLParser } from 'fast-xml-parser'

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
const dig = (v) => String(v ?? '').replace(/\D/g, '')
const vazio = (v) => !String(v ?? '').trim()

// 1. NCM do Calcgraf por código
const itens = JSON.parse(fs.readFileSync(path.join('cartoon', 'export', 'calcgraf-ncm-itens.json'), 'utf8').replace(/^\uFEFF/, ''))
const ncmCalcgraf = new Map()
for (const i of itens) {
  const ncm = dig(i.ncm)
  if (ncm.length !== 8) continue
  if (i.codExterno) ncmCalcgraf.set(String(i.codExterno).trim(), ncm)
  if (!ncmCalcgraf.has(String(i.codigo).trim())) ncmCalcgraf.set(String(i.codigo).trim(), ncm)
}

// 2. Notas autorizadas: NCM, CFOP e unidade por cProd
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false })
const doXml = new Map()
const dir = path.join('cartoon', 'xml-emitidas')
for (const f of fs.readdirSync(dir).filter((x) => x.toLowerCase().endsWith('.xml'))) {
  const inf = parser.parse(fs.readFileSync(path.join(dir, f), 'utf8'))?.nfeProc?.NFe?.infNFe
  if (!inf || String(inf.ide?.tpNF) !== '1' || String(inf.ide?.finNFe) !== '1') continue
  const data = String(inf.ide?.dhEmi ?? '')
  for (const d of [].concat(inf.det ?? [])) {
    const k = String(d.prod?.cProd ?? '').trim()
    if (!k) continue
    const x = doXml.get(k) ?? { ncm: null, data: '', cfop: new Map(), uCom: null }
    if (data >= x.data) {
      x.ncm = dig(d.prod.NCM)
      x.data = data
      x.uCom = String(d.prod.uCom ?? '').trim() || x.uCom
    }
    const cfop = dig(d.prod.CFOP)
    // Só CFOPs de venda de produção própria/revenda entram como padrão do produto.
    if (/^[56](101|102|116|122)$/.test(cfop)) x.cfop.set(cfop, (x.cfop.get(cfop) ?? 0) + 1)
    doXml.set(k, x)
  }
}
const mais = (m, prefixo) => [...m.entries()].filter(([c]) => c.startsWith(prefixo)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null

const url = process.env.DATABASE_URL.replace(/[?&]channel_binding=[^&]*/g, '')
const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })

async function main() {
  await client.connect()
  const emp = (await client.query('SELECT razao_social FROM empresa WHERE id = $1', [empresaId])).rows[0]
  if (!emp) throw new Error(`Empresa ${empresaId} não encontrada`)
  console.log(`Empresa: ${emp.razao_social} — ${aplicar ? 'GRAVANDO' : 'SIMULAÇÃO (nada será gravado)'}`)
  const prods = (
    await client.query(
      'SELECT id, codigo, nome, unidade, ncm, cfop_estadual, cfop_interest FROM produto WHERE empresa_id = $1 AND status = TRUE',
      [empresaId],
    )
  ).rows
  const cont = { ncmCalcgraf: 0, ncmXml: 0, semNcm: 0, cfopNota: 0, cfopPadrao: 0, unidade: 0, atualizados: 0 }
  const semNcm = []
  if (aplicar) await client.query('BEGIN')
  for (const p of prods) {
    const cod = String(p.codigo).trim()
    const x = doXml.get(cod)
    const set = {}
    if (dig(p.ncm).length !== 8) {
      const n1 = ncmCalcgraf.get(cod)
      const n2 = x?.ncm && x.ncm.length === 8 ? x.ncm : null
      if (n1) {
        set.ncm = n1
        cont.ncmCalcgraf++
      } else if (n2) {
        set.ncm = n2
        cont.ncmXml++
      } else {
        cont.semNcm++
        semNcm.push(`${cod} ${p.nome}`)
      }
    }
    if (vazio(p.cfop_estadual)) {
      const c = x ? mais(x.cfop, '5') : null
      set.cfop_estadual = c ?? '5101'
      c ? cont.cfopNota++ : cont.cfopPadrao++
    }
    if (vazio(p.cfop_interest)) {
      const c = x ? mais(x.cfop, '6') : null
      set.cfop_interest = c ?? '6101'
    }
    if (vazio(p.unidade) && x?.uCom) {
      set.unidade = x.uCom.slice(0, 6)
      cont.unidade++
    }
    const cols = Object.keys(set)
    if (cols.length === 0) continue
    cont.atualizados++
    if (aplicar) {
      await client.query(
        `UPDATE produto SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}, atualizado_em = NOW() WHERE id = $1 AND empresa_id = $2`,
        [p.id, empresaId, ...cols.map((c) => set[c])],
      )
    }
  }
  if (aplicar) await client.query('COMMIT')
  console.log(`Produtos ativos: ${prods.length} → ${cont.atualizados} ${aplicar ? 'atualizados' : 'a atualizar'}`)
  console.log(`  NCM pelo Calcgraf: ${cont.ncmCalcgraf} | NCM pelas notas: ${cont.ncmXml} | continuam sem NCM: ${cont.semNcm}`)
  console.log(`  CFOP estadual pelas notas: ${cont.cfopNota} | CFOP padrão 5101/6101: ${cont.cfopPadrao} | unidade pelas notas: ${cont.unidade}`)
  if (semNcm.length) console.log(`  Sem NCM (preencher à mão): ${semNcm.slice(0, 30).join(' | ')}${semNcm.length > 30 ? ' …' : ''}`)
}
main()
  .catch(async (e) => {
    if (aplicar) await client.query('ROLLBACK').catch(() => {})
    console.error('ERRO', e.message)
    process.exitCode = 1
  })
  .finally(() => client.end())
