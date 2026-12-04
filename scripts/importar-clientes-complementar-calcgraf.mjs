/**
 * Importa da base de referência os dados complementares do cadastro de clientes:
 *   - classificação (cliente principal, agência, agrupamento matriz/coligada), código externo;
 *   - celular, fax, site, não contribuinte de IPI;
 *   - endereços de ENTREGA e COBRANÇA (só os diferentes do principal) + CNPJ/IE/contato/telefone;
 *   - Dados Comerciais: condição de pagamento (casa ou cria em "Condições de pagamento"),
 *     transportador, código contábil, prazo de produção, excedentes OP/faturamento, crédito restrito,
 *     validade do crédito, entrega na transportadora, banco de cobrança;
 *   - Dados Faturamento: CST/enquadramento do IPI do cliente, aviso por e-mail da NF-e;
 *   - contatos (e o contato padrão de orçamento, cobrança e NF-e).
 *
 * Padrão = SIMULAÇÃO. Só com --apply. Só preenche campo vazio/padrão do cliente (nunca sobrescreve o
 * que já foi ajustado no Vizor). Endereços/contatos de origem IMPORTACAO são refeitos; os manuais ficam.
 *
 * Uso:
 *   node scripts/importar-clientes-complementar-calcgraf.mjs --exportar
 *   $env:DATABASE_URL="<conexão>"; node scripts/importar-clientes-complementar-calcgraf.mjs --empresa <id> [--apply]
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const OUT = path.join('cartoon', 'export')
const ARQ = path.join(OUT, 'calcgraf-clientes-complementar.json')
const BASE = process.env.CALCGRAF_DB || 'CalcgrafCartonWega2026'
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const dig = (v) => String(v ?? '').replace(/\D/g, '')
const txt = (v, n) => {
  const s = String(v ?? '').trim()
  return s ? s.slice(0, n) : null
}
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '')

function queryJson(sql) {
  fs.mkdirSync(OUT, { recursive: true })
  const tmp = path.join(OUT, `_raw-${Date.now()}.tmp`)
  execFileSync('sqlcmd', ['-S', 'localhost', '-E', '-C', '-d', BASE, '-y', '0', '-u', '-Q', `SET NOCOUNT ON; ${sql} FOR JSON PATH`, '-o', tmp], { maxBuffer: 512 * 1024 * 1024 })
  const t = fs.readFileSync(tmp).toString('utf16le').replace(/^\uFEFF/, '').replace(/\r?\n/g, '').trim()
  fs.rmSync(tmp, { force: true })
  return !t || t === 'NULL' ? [] : JSON.parse(t)
}

if (process.argv.includes('--exportar')) {
  const dados = {
    clientes: queryJson(`SELECT x.codEmpresa AS codigo, n.CNPJCPF AS doc, n.Fax AS fax, n.Celular AS celular, n.Site AS site,
        n.flagNaoContribuinteIpi AS naoContribIpi, x.ClientePrincipal AS principal, x.FlagAgencia AS agencia,
        x.SituacaoAgrupamento AS agrupamento, x.CodAgrupamento AS codMatriz, x.CodExterno AS codExterno,
        x.EntregaCGC AS entCnpj, x.EntregaIE AS entIe, x.EntregaContato AS entContato, x.EntregaTelefone AS entFone,
        x.CobrancaCGC AS cobCnpj, x.CobrancaIE AS cobIe, x.CobrancaContato AS cobContato, x.CobrancaTelefone AS cobFone,
        x.CodCPG AS codCpg, cp.Nome AS cpgNome, x.NomeCondPagto AS cpgLivre, x.NumeroParcelas AS parcelas,
        x.PrazoPrimeiraParcela AS prazo1, x.Periodicidade AS periodicidade,
        x.CodTransportador AS codTransp, tn.CNPJCPF AS transpDoc, x.CodContabil AS contabil, x.PrazoProducaoEntrega AS prazoProd,
        x.PercentualDefaultExcedenteOp AS excOp, x.QuantPercentualFat AS excFat, x.FlagNaoAbaterExcedenteProximaEntrega AS naoAbater,
        x.FlagCreditoRestrito AS credRestrito, x.DataValidadeCredito AS validadeCredito, x.FlagEntregaTransportadora AS entTransp,
        x.NumBanco AS banco, x.FlagSujeitoSuframa AS suframa, x.FlagIncentivoIpi AS incentivoIpi, x.CodCstIpi AS cstIpi, x.cEnqIPI AS enqIpi,
        x.FlagEnviarEmailEmissaoNF AS emailNf, x.FlagNFeNacionalEnviarDanfe AS emailDanfe, x.FlagNFeNacionalEnviarXml AS emailXml,
        x.CodContatoDefault AS contatoOrc, x.CodContatoEmailCobranca AS contatoCob, x.CodContatoEnvioEmailEmissaoNF AS contatoNf,
        lf.Nome AS localidadeFrete
      FROM NomesxClientes x JOIN Nomes n ON n.Codigo = x.codEmpresa
      LEFT JOIN CondPagto cp ON cp.Codigo = x.CodCPG
      LEFT JOIN Nomes tn ON tn.Codigo = x.CodTransportador
      LEFT JOIN Localidades lf ON lf.Codigo = x.CodLocalidadeFrete`),
    enderecos: queryJson(`SELECT e.Codigo AS codigo, e.Tipo AS tipo, e.Logradouro AS logradouro, e.Numero AS numero, e.Complemento AS complemento,
        e.Bairro AS bairro, e.Cidade AS cidade, e.CEP AS cep, e.UF AS uf, e.CodChave AS chave, e.flagDefault AS padrao,
        p.Logradouro AS pLog, p.Numero AS pNum, p.CEP AS pCep
      FROM Enderecos e LEFT JOIN Enderecos p ON p.Tabela = 'Nomes' AND p.Tipo = 'P' AND p.Codigo = e.Codigo
      WHERE e.Tabela = 'NomesxClientes' AND e.Tipo IN ('E', 'C')`),
    contatos: queryJson(`SELECT c.Codigo AS codigo, c.CodEmpresa AS cliente, c.Nome AS nome, cg.Nome AS cargo, c.Telefone AS telefone,
        c.Celular AS celular, c.Email AS email, c.DtAniversario AS aniversario, c.Observacoes AS obs, c.Ativo AS ativo
      FROM Contatos c LEFT JOIN Cargos cg ON cg.Codigo = c.Cargo`),
  }
  fs.writeFileSync(ARQ, JSON.stringify(dados), 'utf8')
  console.log(`Exportado: ${dados.clientes.length} clientes, ${dados.enderecos.length} endereços, ${dados.contatos.length} contatos → ${ARQ}`)
  process.exit(0)
}

const empresaId = arg('empresa')
const aplicar = process.argv.includes('--apply')
if (!empresaId || !process.env.DATABASE_URL) {
  console.error('Informe --empresa <empresaId> e DATABASE_URL (ou rode antes com --exportar)')
  process.exit(1)
}
const dados = JSON.parse(fs.readFileSync(ARQ, 'utf8'))
const urlBanco = String(process.env.DATABASE_URL).trim().replace(/^["'<]+|["'>]+$/g, '')
const db = new pg.Client({ connectionString: urlBanco, ssl: urlBanco.includes('localhost') ? false : { rejectUnauthorized: false } })
await db.connect()
console.log(`Banco: ${new URL(urlBanco).hostname}`)

/**
 * Parcelas e prazo médio pela descrição ("30/60/90" → 3x, 60 dias; "30% + 14+21+28" → entrada + 3).
 * Sem números na descrição ("A vista") → 1x, 0 dias; usa os campos do cliente como último recurso.
 */
function parcelasDoNome(nome, c) {
  const semPerc = String(nome).replace(/\d+(?:[.,]\d+)?\s*%/g, ' ')
  const prazos = (semPerc.match(/\d+/g) ?? []).map(Number).filter((n) => n <= 720)
  const entrada = /%/.test(String(nome)) ? 1 : 0
  if (prazos.length) {
    const todos = [...(entrada ? [0] : []), ...prazos]
    return { parcelas: todos.length, dias: Math.round(todos.reduce((s, n) => s + n, 0) / todos.length) }
  }
  if (/vista/i.test(String(nome))) return { parcelas: 1, dias: 0 }
  const n = Math.max(1, Number(c.parcelas || 1))
  const p1 = Number(c.prazo1 || 0)
  const per = Number(c.periodicidade || 30)
  return { parcelas: n, dias: Math.round(p1 + ((n - 1) * per) / 2) }
}

try {
  const tabelas = await db.query(`SELECT to_regclass('cliente_contato') AS c, to_regclass('cliente_endereco') AS e`)
  const prontas = !!tabelas.rows[0].c && !!tabelas.rows[0].e
  if (!prontas && aplicar) throw new Error('Tabelas novas ainda não existem: faça o deploy do backend (migrate-prod) antes do --apply.')

  const { rows: clientes } = await db.query(`SELECT * FROM cliente WHERE empresa_id = $1`, [empresaId])
  const porCodigo = new Map(clientes.filter((c) => c.codigo_calcgraf != null).map((c) => [Number(c.codigo_calcgraf), c]))
  const porDoc = new Map(clientes.filter((c) => dig(c.cpf_cnpj).length >= 11).map((c) => [dig(c.cpf_cnpj), c]))
  const achar = (codigo, doc) => porCodigo.get(Number(codigo)) ?? porDoc.get(dig(doc)) ?? null
  const docPorCodigo = new Map(dados.clientes.map((c) => [Number(c.codigo), c.doc]))

  const { rows: transps } = await db.query(`SELECT id, cnpj FROM transportadora WHERE empresa_id = $1`, [empresaId])
  const transpPorDoc = new Map(transps.map((t) => [dig(t.cnpj), t.id]))
  const { rows: prazos } = await db.query(`SELECT id, descricao FROM condicao_pagamento_comercial WHERE empresa_id = $1`, [empresaId])
  const prazoPorNome = new Map(prazos.map((p) => [norm(p.descricao), p.id]))
  const prazosCriar = new Map()

  const cont = { casados: 0, semCadastro: 0, campos: 0, prazo: 0, prazoNovo: 0, transportadora: 0, excedente: 0, entregas: 0, cobrancas: 0, contatos: 0, matriz: 0 }
  const updates = []
  for (const c of dados.clientes) {
    const v = achar(c.codigo, c.doc)
    if (!v) { cont.semCadastro++; continue }
    cont.casados++
    const set = {}
    const vazio = (col) => v[col] == null || v[col] === ''
    const put = (col, val, cond = vazio(col)) => { if (val != null && val !== '' && cond) set[col] = val }
    put('fax', txt(c.fax, 20)); put('celular', txt(c.celular, 20)); put('site', txt(c.site, 200))
    put('codigo_externo', txt(c.codExterno, 40)); put('codigo_contabil', txt(c.contabil, 40))
    if (Number(c.naoContribIpi) !== 0 && !v.nao_contribuinte_ipi) set.nao_contribuinte_ipi = true
    if (Number(c.principal) === 0 && v.cliente_principal) set.cliente_principal = false
    if (Number(c.agencia) !== 0 && !v.agencia) set.agencia = true
    if (Number(c.prazoProd) > 0) put('prazo_producao_dias', Number(c.prazoProd))
    if (Number(c.excOp) > 0) { put('excedente_op_perc', Number(c.excOp)); cont.excedente++ }
    if (Number(c.excFat) > 0) put('excedente_fat_perc', Number(c.excFat))
    if (Number(c.naoAbater) !== 0 && !v.nao_abater_excedente) set.nao_abater_excedente = true
    if (Number(c.credRestrito) !== 0 && !v.credito_restrito) set.credito_restrito = true
    if (c.validadeCredito) put('validade_credito', new Date(c.validadeCredito))
    if (Number(c.entTransp) !== 0 && !v.entrega_na_transportadora) set.entrega_na_transportadora = true
    if (Number(c.banco) > 0) put('banco_cobranca', String(c.banco).padStart(3, '0'))
    if (Number(c.incentivoIpi) !== 0 && !v.incentivo_suframa_ipi) set.incentivo_suframa_ipi = true
    if (Number(c.cstIpi) > 0) put('ipi_cst', String(c.cstIpi).padStart(2, '0').slice(0, 2))
    if (Number(c.enqIpi) > 0) put('ipi_enquadramento', String(c.enqIpi).padStart(3, '0').slice(0, 3))
    if (Number(c.emailNf) !== 0 && !v.enviar_email_nfe) set.enviar_email_nfe = true
    put('localidade_frete', txt(c.localidadeFrete, 80))
    // Transportador
    const tId = c.transpDoc ? transpPorDoc.get(dig(c.transpDoc)) : null
    if (tId) { put('transportadora_id', tId); if (set.transportadora_id) cont.transportadora++ }
    // Condição de pagamento: nome do cadastro, senão a condição própria do cliente
    const nomePrazo = txt(c.cpgNome, 120) || txt(c.cpgLivre, 120)
    if (nomePrazo && vazio('prazo_pagamento_padrao_id')) {
      let pid = prazoPorNome.get(norm(nomePrazo)) ?? prazosCriar.get(norm(nomePrazo))?.id
      if (!pid) {
        pid = `novo:${norm(nomePrazo)}`
        prazosCriar.set(norm(nomePrazo), { id: pid, descricao: nomePrazo, ...parcelasDoNome(nomePrazo, c) })
        cont.prazoNovo++
      }
      set.prazo_pagamento_padrao_id = pid
      cont.prazo++
    }
    // Agrupamento (matriz/coligada)
    if (Number(c.agrupamento) === 1 && v.agrupamento === 'SEM') set.agrupamento = 'MATRIZ'
    if (Number(c.agrupamento) === 2 && v.agrupamento === 'SEM') {
      const m = Number(c.codMatriz) > 0 ? achar(c.codMatriz, docPorCodigo.get(Number(c.codMatriz))) : null
      set.agrupamento = 'COLIGADA'
      if (m && m.id !== v.id) { set.cliente_matriz_id = m.id; cont.matriz++ }
    }
    if (Object.keys(set).length) { cont.campos++; updates.push({ id: v.id, set, contatoRef: c }) }
    else updates.push({ id: v.id, set: null, contatoRef: c })
  }

  // Endereços diferentes do principal (ou com CNPJ/contato próprio)
  const dadosPorCodigo = new Map(dados.clientes.map((c) => [Number(c.codigo), c]))
  const enderecos = []
  for (const e of dados.enderecos) {
    const c = dadosPorCodigo.get(Number(e.codigo))
    const v = c ? achar(c.codigo, c.doc) : null
    if (!v) continue
    const ent = e.tipo === 'E'
    const cnpj = dig(ent ? c.entCnpj : c.cobCnpj)
    const contato = txt(ent ? c.entContato : c.cobContato, 100)
    const fone = txt(ent ? c.entFone : c.cobFone, 30)
    const temEnd = !!txt(e.logradouro, 200)
    const diferente = temEnd && (txt(e.logradouro, 200) !== txt(e.pLog, 200) || txt(e.numero, 20) !== txt(e.pNum, 20) || dig(e.cep) !== dig(e.pCep))
    if (!diferente && !cnpj && !contato && !fone) continue
    enderecos.push({
      cliente_id: v.id, tipo: ent ? 'ENTREGA' : 'COBRANCA',
      cnpj: cnpj || null, insc_estadual: txt(ent ? c.entIe : c.cobIe, 20), contato, telefone: fone,
      logradouro: diferente ? txt(e.logradouro, 200) : null, numero: diferente ? txt(e.numero, 20) : null,
      complemento: diferente ? txt(e.complemento, 100) : null, bairro: diferente ? txt(e.bairro, 100) : null,
      cidade: diferente ? txt(e.cidade, 100) : null, uf: diferente ? txt(e.uf, 2) : null, cep: diferente ? (dig(e.cep) || null) : null,
      padrao: Number(e.padrao) !== 0,
    })
    if (ent) cont.entregas++
    else cont.cobrancas++
  }

  // Contatos
  const contatos = []
  for (const k of dados.contatos) {
    const c = dadosPorCodigo.get(Number(k.cliente))
    const v = c ? achar(c.codigo, c.doc) : porCodigo.get(Number(k.cliente))
    if (!v || !txt(k.nome, 120)) continue
    contatos.push({
      cliente_id: v.id, codigo_origem: Number(k.codigo), nome: txt(k.nome, 120), cargo: txt(k.cargo, 80),
      telefone: txt(k.telefone, 30), celular: txt(k.celular, 30), email: txt(k.email, 200), aniversario: txt(k.aniversario, 10),
      observacao: txt(k.obs, 300), ativo: String(k.ativo ?? 'ATIVO').toUpperCase() !== 'INATIVO',
    })
  }
  cont.contatos = contatos.length

  console.log({ clientesBase: dados.clientes.length, ...cont, tabelasProntas: prontas })
  for (const p of [...prazosCriar.values()].slice(0, 12)) console.log(`  + condição de pagamento nova: ${p.descricao} (${p.parcelas}x, ${p.dias} dias)`)

  if (!aplicar) {
    console.log('SIMULAÇÃO: nada gravado. Use --apply para gravar.')
  } else {
    await db.query('BEGIN')
    const idReal = new Map()
    for (const p of prazosCriar.values()) {
      const r = await db.query(
        `INSERT INTO condicao_pagamento_comercial (id, empresa_id, descricao, dias, parcelas, status, criado_em, atualizado_em)
         VALUES (gen_random_uuid()::text, $1, $2, $3, $4, true, now(), now())
         ON CONFLICT (empresa_id, descricao) DO UPDATE SET atualizado_em = now() RETURNING id`,
        [empresaId, p.descricao, p.dias, p.parcelas],
      )
      idReal.set(p.id, r.rows[0].id)
    }
    await db.query(`DELETE FROM cliente_endereco WHERE empresa_id = $1 AND origem = 'IMPORTACAO'`, [empresaId])
    for (const e of enderecos) {
      const cols = Object.keys(e)
      await db.query(
        `INSERT INTO cliente_endereco (id, empresa_id, ${cols.join(', ')}, origem, criado_em, atualizado_em)
         VALUES (gen_random_uuid()::text, $1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, 'IMPORTACAO', now(), now())`,
        [empresaId, ...cols.map((c) => e[c])],
      )
    }
    // Contatos: refaz os importados (por codigo_origem), preservando os criados no Vizor.
    const { rows: jaContatos } = await db.query(`SELECT id, cliente_id, codigo_origem FROM cliente_contato WHERE empresa_id = $1 AND codigo_origem IS NOT NULL`, [empresaId])
    const contatoExistente = new Map(jaContatos.map((k) => [Number(k.codigo_origem), k.id]))
    const contatoIdPorOrigem = new Map()
    for (const k of contatos) {
      const existente = contatoExistente.get(k.codigo_origem)
      const cols = Object.keys(k)
      if (existente) {
        await db.query(`UPDATE cliente_contato SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}, atualizado_em = now() WHERE id = $1 AND empresa_id = $2`, [existente, empresaId, ...cols.map((c) => k[c])])
        contatoIdPorOrigem.set(k.codigo_origem, existente)
      } else {
        const r = await db.query(
          `INSERT INTO cliente_contato (id, empresa_id, ${cols.join(', ')}, criado_em, atualizado_em)
           VALUES (gen_random_uuid()::text, $1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, now(), now()) RETURNING id`,
          [empresaId, ...cols.map((c) => k[c])],
        )
        contatoIdPorOrigem.set(k.codigo_origem, r.rows[0].id)
      }
    }
    // Flags de contato (orçamento/NF-e/cobrança) + campos do cliente
    let atualizados = 0
    for (const u of updates) {
      const set = { ...(u.set ?? {}) }
      if (set.prazo_pagamento_padrao_id?.startsWith?.('novo:')) set.prazo_pagamento_padrao_id = idReal.get(set.prazo_pagamento_padrao_id) ?? null
      const c = u.contatoRef
      for (const [campo, flag, col] of [['contatoOrc', 'recebe_orcamento', 'contato_orcamento_id'], ['contatoCob', 'recebe_cobranca', 'contato_cobranca_id'], ['contatoNf', 'recebe_nfe', 'contato_nfe_id']]) {
        const kid = Number(c[campo]) > 0 ? contatoIdPorOrigem.get(Number(c[campo])) : null
        if (!kid) continue
        await db.query(`UPDATE cliente_contato SET ${flag} = true WHERE id = $1 AND empresa_id = $2`, [kid, empresaId])
        const { rows } = await db.query(`SELECT ${col} AS v FROM cliente WHERE id = $1 AND empresa_id = $2`, [u.id, empresaId])
        if (!rows[0]?.v) set[col] = kid
      }
      const cols = Object.keys(set).filter((k) => set[k] !== null && set[k] !== undefined)
      if (!cols.length) continue
      await db.query(`UPDATE cliente SET ${cols.map((k, i) => `${k} = $${i + 3}`).join(', ')}, atualizado_em = now() WHERE id = $1 AND empresa_id = $2`, [u.id, empresaId, ...cols.map((k) => set[k])])
      atualizados++
    }
    await db.query('COMMIT')
    console.log(`GRAVADO: ${atualizados} cliente(s), ${enderecos.length} endereço(s), ${contatos.length} contato(s), ${prazosCriar.size} condição(ões) de pagamento nova(s).`)
  }
} catch (e) {
  await db.query('ROLLBACK').catch(() => {})
  throw e
} finally {
  await db.end()
}
