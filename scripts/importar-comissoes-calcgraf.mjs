/**
 * Importa os agentes de comissão da base de referência para o Vizor:
 *   - agentes (vendedores/representantes) com o % padrão;
 *   - vínculo cliente × agente × papel (V1, V2, P1, P2, A, C...), como no sistema antigo;
 *   - % por linha de produto quando o agente tem taxa própria para a linha;
 *   - regra de pagamento padrão da empresa = liquidação por parcela (só se ainda não existir).
 *
 * Padrão = SIMULAÇÃO (não grava). Só com --apply. Idempotente: refaz só os vínculos de origem
 * IMPORTACAO (vínculos manuais são preservados). Agente sem CPF casa pelo nome; se não existir no
 * Vizor, é criado com CPF provisório "CG<código>" (corrigir depois no cadastro).
 *
 * Uso:
 *   node scripts/importar-comissoes-calcgraf.mjs --exportar          (lê o SQL Server local → cartoon/export)
 *   $env:DATABASE_URL="<conexão>"; node scripts/importar-comissoes-calcgraf.mjs --empresa <id> [--apply]
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const OUT = path.join('cartoon', 'export')
const ARQ = path.join(OUT, 'calcgraf-comissoes.json')
const BASE = process.env.CALCGRAF_DB || 'CalcgrafCartonWega2026'
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const dig = (v) => String(v ?? '').replace(/\D/g, '')
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toUpperCase()

function queryJson(sql) {
  fs.mkdirSync(OUT, { recursive: true })
  const tmp = path.join(OUT, `_raw-${Date.now()}.tmp`)
  execFileSync('sqlcmd', ['-S', 'localhost', '-E', '-C', '-d', BASE, '-y', '0', '-u', '-Q', `SET NOCOUNT ON; ${sql} FOR JSON PATH`, '-o', tmp], {
    maxBuffer: 256 * 1024 * 1024,
  })
  const txt = fs.readFileSync(tmp).toString('utf16le').replace(/^\uFEFF/, '').replace(/\r?\n/g, '').trim()
  fs.rmSync(tmp, { force: true })
  return !txt || txt === 'NULL' ? [] : JSON.parse(txt)
}

if (process.argv.includes('--exportar')) {
  const dados = {
    agentes: queryJson(`SELECT DISTINCT a.CodAgente AS codigo, n.RazaoSocial AS nome, n.CNPJCPF AS doc
      FROM NomesxClientesxAgentes a JOIN Nomes n ON n.Codigo = a.CodAgente`),
    taxas: queryJson(`SELECT CodNome AS cliente, CodAgente AS agente, TipoAgente AS papel, CodLinhaProduto AS linha,
      FlagComissaoEspecifica AS especifica, AliqComissaoEspecifica AS aliq, FlagConformeGrupo AS conformeGrupo
      FROM NomesxClientesxComissoes`),
    vinculos: queryJson(`SELECT a.CodNome AS cliente, n.CNPJCPF AS clienteDoc, a.TipoAgente AS papel, a.CodAgente AS agente
      FROM NomesxClientesxAgentes a JOIN Nomes n ON n.Codigo = a.CodNome`),
  }
  fs.writeFileSync(ARQ, JSON.stringify(dados), 'utf8')
  console.log(`Exportado: ${dados.agentes.length} agentes, ${dados.vinculos.length} vínculos, ${dados.taxas.length} taxas → ${ARQ}`)
  process.exit(0)
}

const empresaId = arg('empresa')
const aplicar = process.argv.includes('--apply')
if (!empresaId || !process.env.DATABASE_URL) {
  console.error('Informe --empresa <empresaId> e DATABASE_URL (ou rode antes com --exportar)')
  process.exit(1)
}
const dados = JSON.parse(fs.readFileSync(ARQ, 'utf8'))

// % padrão do agente = taxa geral (cliente 0, linha 0); % por linha = taxa própria (não "conforme grupo").
const padraoAgente = new Map()
const linhaAgente = new Map() // agente -> Map(linha -> %)
const especificaCliente = new Map() // `${cliente}|${agente}` -> %
for (const t of dados.taxas) {
  const aliq = Number(t.aliq ?? 0)
  if (Number(t.cliente) === 0) {
    if (Number(t.linha) === 0) padraoAgente.set(t.agente, aliq)
    else if (Number(t.linha) > 0 && Number(t.conformeGrupo) === 0) {
      if (!linhaAgente.has(t.agente)) linhaAgente.set(t.agente, new Map())
      linhaAgente.get(t.agente).set(Number(t.linha), aliq)
    }
  } else if (Number(t.especifica) !== 0 && Number(t.linha) <= 0) {
    especificaCliente.set(`${t.cliente}|${t.agente}`, aliq)
  }
}

const urlBanco = String(process.env.DATABASE_URL ?? '').trim().replace(/^["'<]+|["'>]+$/g, '')
const db = new pg.Client({ connectionString: urlBanco, ssl: urlBanco.includes('localhost') ? false : { rejectUnauthorized: false } })
await db.connect()
console.log(`Banco: ${new URL(urlBanco).hostname}`)
try {
  const { rows: vendedores } = await db.query(`SELECT id, nome, cpf, comissao FROM vendedor WHERE empresa_id = $1`, [empresaId])
  const vPorDoc = new Map(vendedores.filter((v) => dig(v.cpf).length >= 11).map((v) => [dig(v.cpf), v]))
  const vPorNome = new Map()
  for (const v of vendedores) {
    const k = norm(v.nome)
    vPorNome.set(k, vPorNome.has(k) ? null : v) // nome repetido = ambíguo
  }
  const vPorProvisorio = new Map(vendedores.map((v) => [String(v.cpf), v]))
  const { rows: clientes } = await db.query(`SELECT id, cpf_cnpj FROM cliente WHERE empresa_id = $1`, [empresaId])
  const cPorDoc = new Map(clientes.filter((c) => dig(c.cpf_cnpj).length >= 11).map((c) => [dig(c.cpf_cnpj), c.id]))
  const { rows: linhas } = await db.query(`SELECT id, codigo_origem FROM linha_produto WHERE empresa_id = $1 AND codigo_origem IS NOT NULL`, [empresaId])
  const lPorOrigem = new Map(linhas.map((l) => [Number(l.codigo_origem), l.id]))

  // Agentes
  const agenteVizor = new Map()
  const novos = []
  const ajustarPercentual = []
  for (const a of dados.agentes) {
    const doc = dig(a.doc)
    const provisorio = `CG${a.codigo}`
    let v = (doc.length >= 11 && vPorDoc.get(doc)) || vPorNome.get(norm(a.nome)) || vPorProvisorio.get(provisorio)
    const perc = padraoAgente.get(a.codigo) ?? 0
    if (!v) {
      v = { id: null, nome: String(a.nome).trim().slice(0, 150), cpf: doc.length === 11 || doc.length === 14 ? doc : provisorio, comissao: perc, codigo: a.codigo }
      novos.push(v)
    } else if (Number(v.comissao) === 0 && perc > 0) {
      ajustarPercentual.push({ id: v.id, perc })
    }
    agenteVizor.set(a.codigo, v)
  }

  // Vínculos
  const vinculos = []
  let semCliente = 0
  for (const l of dados.vinculos) {
    const clienteId = cPorDoc.get(dig(l.clienteDoc))
    if (!clienteId) { semCliente++; continue }
    const ag = agenteVizor.get(l.agente)
    if (!ag) continue
    const esp = especificaCliente.get(`${l.cliente}|${l.agente}`)
    vinculos.push({ clienteId, ag, papel: String(l.papel || 'V').trim().toUpperCase().slice(0, 10), linhaProdutoId: null, percentual: esp ?? null })
    const porLinha = linhaAgente.get(l.agente)
    if (porLinha) {
      for (const [linha, perc] of porLinha) {
        const lid = lPorOrigem.get(linha)
        if (lid && perc !== (padraoAgente.get(l.agente) ?? 0)) {
          vinculos.push({ clienteId, ag, papel: String(l.papel || 'V').trim().toUpperCase().slice(0, 10), linhaProdutoId: lid, percentual: perc })
        }
      }
    }
  }

  const tabelas = await db.query(`SELECT to_regclass('regra_pagamento_comissao') AS r, to_regclass('cliente_agente_comissao') AS c`)
  const tabelasProntas = !!tabelas.rows[0].r && !!tabelas.rows[0].c
  if (!tabelasProntas && aplicar) throw new Error('Tabelas de comissão ainda não existem: faça o deploy do backend (migrate-prod) antes do --apply.')
  const { rows: regra } = tabelasProntas
    ? await db.query(`SELECT id FROM regra_pagamento_comissao WHERE empresa_id = $1 AND vendedor_id IS NULL`, [empresaId])
    : { rows: [] }
  console.log({
    agentesBase: dados.agentes.length,
    agentesCasados: dados.agentes.length - novos.length,
    agentesNovos: novos.length,
    percentualPadraoAjustado: ajustarPercentual.length,
    vinculosBase: dados.vinculos.length,
    vinculosGravar: vinculos.length,
    vinculosSemClienteNoVizor: semCliente,
    regraPadraoExistente: regra.length > 0,
  })
  for (const n of novos.slice(0, 15)) console.log(`  + agente novo: ${n.nome} (${n.cpf}) ${n.comissao}%`)

  if (!aplicar) {
    console.log('SIMULAÇÃO: nada gravado. Use --apply para gravar.')
  } else {
    await db.query('BEGIN')
    for (const n of novos) {
      const r = await db.query(
        `INSERT INTO vendedor (id, empresa_id, nome, cpf, comissao, status, criado_em, atualizado_em)
         VALUES (gen_random_uuid()::text, $1, $2, $3, $4, true, now(), now()) RETURNING id`,
        [empresaId, n.nome, n.cpf, n.comissao],
      )
      n.id = r.rows[0].id
    }
    for (const a of ajustarPercentual) await db.query(`UPDATE vendedor SET comissao = $1, atualizado_em = now() WHERE id = $2 AND empresa_id = $3`, [a.perc, a.id, empresaId])
    await db.query(`DELETE FROM cliente_agente_comissao WHERE empresa_id = $1 AND origem = 'IMPORTACAO'`, [empresaId])
    for (const v of vinculos) {
      await db.query(
        `INSERT INTO cliente_agente_comissao (id, empresa_id, cliente_id, vendedor_id, papel, linha_produto_id, percentual, ativo, origem, criado_em, atualizado_em)
         VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, true, 'IMPORTACAO', now(), now())`,
        [empresaId, v.clienteId, v.ag.id, v.papel, v.linhaProdutoId, v.percentual],
      )
    }
    if (!regra.length) {
      await db.query(
        `INSERT INTO regra_pagamento_comissao (id, empresa_id, vendedor_id, momento, criado_em, atualizado_em)
         VALUES (gen_random_uuid()::text, $1, NULL, 'LIQUIDACAO_PARCELA', now(), now())`,
        [empresaId],
      )
    }
    await db.query('COMMIT')
    console.log(`GRAVADO: ${novos.length} agente(s) novo(s), ${vinculos.length} vínculo(s)${regra.length ? '' : ', regra padrão = liquidação por parcela'}.`)
  }
} catch (e) {
  await db.query('ROLLBACK').catch(() => {})
  throw e
} finally {
  await db.end()
}
