/**
 * Dados de DEMONSTRAÇÃO para o Mapa 3D do WMS.
 *
 * Pega os 3 produtos que a empresa mais fabrica na programação (OPs PROGRAMADA /
 * LIBERADA / EM_PRODUCAO, por quantidade), monta a paletização e ocupa um depósito
 * próprio "DEMONSTRAÇÃO 3D" com 3 a 4 aptos ocupados por prédio/nível. Cada palete
 * leva o lote da OP de origem, então o 3D mostra OP, produto e cliente.
 *
 * Segurança:
 *  - Tudo fica num depósito separado, criado pelo script. Nenhum endereço real é tocado.
 *  - Os saldos são gravados BLOQUEADOS com motivo DEMONSTRACAO_3D: o PCP (verificação
 *    de estoque, reservas, requisições de compra) e a consulta de estoque ignoram
 *    saldo bloqueado, então a demonstração não gera estoque falso.
 *  - SKUs existentes NÃO são alterados. Só cria um SKU "DEMONSTRAÇÃO 3D" para o produto
 *    que não tem paletização completa (lastro, camada e dimensões da caixa).
 *  - Tudo que foi criado fica registrado em parametro `wms.demo3d.manifest` e sai com --limpar.
 *
 * Uso:
 *   node scripts/demo-mapa-3d.mjs --empresa <id>                  (simulação, não grava)
 *   node scripts/demo-mapa-3d.mjs --empresa <id> --apply          (grava; refaz se já existir)
 *   node scripts/demo-mapa-3d.mjs --empresa <id> --limpar         (remove tudo da demonstração)
 * Banco: DATABASE_URL do .env (local). Para outro banco, defina DEMO_DATABASE_URL e passe
 * --confirmo-banco-remoto (o script mostra o host antes de gravar).
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import pg from 'pg'

const MOTIVO = 'DEMONSTRACAO_3D'
const CHAVE_MANIFESTO = 'wms.demo3d.manifest'
const NOME_DEPOSITO = 'DEMONSTRAÇÃO 3D'
const STATUS_PROGRAMACAO = ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO']

// Malha do depósito de demonstração
const RUAS = 3, PREDIOS = 8, NIVEIS = 4, APTOS = 4

// Paletização de demonstração (caixa de embarque de cartuchos), uma por produto.
const PALETIZACOES = [
  { cx: [50, 30, 30], lastro: 6, camada: 5, unCaixa: 1000, pesoCaixa: 12.0 },
  { cx: [40, 30, 25], lastro: 8, camada: 6, unCaixa: 800, pesoCaixa: 9.5 },
  { cx: [60, 40, 35], lastro: 4, camada: 4, unCaixa: 1500, pesoCaixa: 15.0 },
]

// ---------------------------------------------------------------- argumentos
const args = process.argv.slice(2)
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const flag = (n) => args.includes(n)
const empresaId = arg('--empresa')
const aplicar = flag('--apply')
const limpar = flag('--limpar')
if (!empresaId) {
  console.log('Informe --empresa <id>. Carton Wega: produção 75848e24-742e-461d-b913-1642c5b83ae9 / local c8cee26b-a9e3-4628-8ade-3fe61336cf00')
  process.exit(1)
}

function urlBanco() {
  if (process.env.DEMO_DATABASE_URL) return process.env.DEMO_DATABASE_URL
  const env = fs.readFileSync('.env', 'utf8')
  const m = env.match(/^DATABASE_URL="?([^"\n]+)"?/m)
  if (!m) throw new Error('DATABASE_URL não encontrado no .env')
  return m[1]
}
const url = urlBanco()
const host = new URL(url).hostname
const local = /^(localhost|127\.0\.0\.1)$/.test(host)
if (!local && (aplicar || limpar) && !flag('--confirmo-banco-remoto')) {
  console.log(`Banco remoto (${host}). Para gravar, repita com --confirmo-banco-remoto.`)
  process.exit(1)
}
const limpo = url.replace(/[?&](schema|pgbouncer|connection_limit|channel_binding)=[^&]*/g, '').replace(/\?&/, '?').replace(/\?$/, '')
const db = new pg.Client({ connectionString: limpo, ssl: local ? false : { rejectUnauthorized: false } })

// ---------------------------------------------------------------- utilidades
const uuid = () => crypto.randomUUID()
function prng(seed) { // mulberry32: demonstração reproduzível
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rnd = prng(20261124)
const entre = (a, b) => a + Math.floor(rnd() * (b - a + 1))
const pad = (n, d) => String(n).padStart(d, '0')
const tag = (obs, nome) => { const m = String(obs ?? '').match(new RegExp(`\\[${nome}\\]\\s*(.+?)(?:\\r?\\n|$)`)); return m ? m[1].trim() : null }
const dia = 86_400_000

async function inserir(tabela, colunas, linhas) {
  for (let i = 0; i < linhas.length; i += 200) {
    const lote = linhas.slice(i, i + 200)
    const vals = []
    const ph = lote.map((l, r) => `(${colunas.map((_, c) => { vals.push(l[c]); return `$${r * colunas.length + c + 1}` }).join(',')})`)
    await db.query(`INSERT INTO "${tabela}" (${colunas.map((c) => `"${c}"`).join(',')}) VALUES ${ph.join(',')}`, vals)
  }
}

async function lerManifesto() {
  const r = await db.query('SELECT valor FROM parametro WHERE empresa_id=$1 AND chave=$2', [empresaId, CHAVE_MANIFESTO])
  return r.rows[0] ? JSON.parse(r.rows[0].valor) : null
}

async function removerDemonstracao(m) {
  if (!m) return { removido: false }
  const alheios = await db.query(
    `SELECT count(*)::int n FROM saldo_endereco s JOIN endereco e ON e.id=s.endereco_id
      WHERE e.deposito_id=$1 AND coalesce(s.motivo_bloqueio_lote,'') <> $2`, [m.depositoId, MOTIVO])
  if (alheios.rows[0].n > 0) {
    throw new Error(`O depósito de demonstração tem ${alheios.rows[0].n} saldo(s) que não são da demonstração. Nada foi removido; verifique antes.`)
  }
  const s = await db.query(
    `DELETE FROM saldo_endereco WHERE endereco_id IN (SELECT id FROM endereco WHERE deposito_id=$1) AND motivo_bloqueio_lote=$2`, [m.depositoId, MOTIVO])
  const e = await db.query('DELETE FROM endereco WHERE deposito_id=$1 AND empresa_id=$2', [m.depositoId, empresaId])
  await db.query('DELETE FROM parametro WHERE empresa_id=$1 AND chave=$2', [empresaId, `wms.layout3d.${m.depositoId}`])
  await db.query('DELETE FROM deposito WHERE id=$1 AND empresa_id=$2', [m.depositoId, empresaId])
  if (m.estruturaId) await db.query('DELETE FROM estrutura WHERE id=$1 AND empresa_id=$2', [m.estruturaId, empresaId])
  if (m.skuIds?.length) await db.query('DELETE FROM sku WHERE id = ANY($1) AND empresa_id=$2', [m.skuIds, empresaId])
  if (m.cdCriadoId) await db.query('DELETE FROM centro_distribuicao WHERE id=$1 AND empresa_id=$2', [m.cdCriadoId, empresaId])
  await db.query('DELETE FROM parametro WHERE empresa_id=$1 AND chave=$2', [empresaId, CHAVE_MANIFESTO])
  return { removido: true, saldos: s.rowCount, enderecos: e.rowCount, skus: m.skuIds?.length ?? 0 }
}

// ---------------------------------------------------------------- principal
await db.connect()
try {
  const emp = await db.query('SELECT id, razao_social, nome_fantasia FROM empresa WHERE id=$1', [empresaId])
  if (!emp.rows[0]) throw new Error(`Empresa ${empresaId} não encontrada em ${host}`)
  console.log(`Banco: ${host}${local ? ' (local)' : ''}`)
  console.log(`Empresa: ${emp.rows[0].nome_fantasia || emp.rows[0].razao_social}`)

  if (limpar) {
    await db.query('BEGIN')
    const r = await removerDemonstracao(await lerManifesto())
    await db.query('COMMIT')
    console.log(r.removido ? `Demonstração removida: ${r.saldos} saldos, ${r.enderecos} endereços, ${r.skus} SKU(s).` : 'Não há demonstração gravada nesta empresa.')
    process.exit(0)
  }

  // 1) Top 3 produtos da programação (fallback: OPs não canceladas)
  const topSql = `SELECT op.produto_id, sum(op.quantidade)::float q, count(*)::int n, p.codigo, p.nome, p.unidade
      FROM ordem_producao op JOIN produto p ON p.id=op.produto_id
     WHERE op.empresa_id=$1 AND op.produto_id IS NOT NULL AND op.status = ANY($2)
     GROUP BY op.produto_id, p.codigo, p.nome, p.unidade ORDER BY q DESC LIMIT 3`
  let top = (await db.query(topSql, [empresaId, STATUS_PROGRAMACAO])).rows
  let origem = 'programação'
  if (top.length < 3) {
    const extra = (await db.query(topSql.replace('op.status = ANY($2)', "op.status <> 'CANCELADA'"), [empresaId])).rows
    for (const x of extra) if (top.length < 3 && !top.some((t) => t.produto_id === x.produto_id)) top.push(x)
    origem = top.length ? 'programação + histórico de OPs' : origem
  }
  if (!top.length) throw new Error('Nenhuma OP com produto vinculado nesta empresa.')

  // 2) OPs de cada produto (as da programação primeiro) → lotes dos paletes
  const ops = (await db.query(
    `SELECT id, numero, referencia_externa, lote, observacoes, quantidade::float q, status, produto_id
       FROM ordem_producao WHERE empresa_id=$1 AND produto_id = ANY($2) AND status <> 'CANCELADA'
      ORDER BY (status = ANY($3)) DESC, criado_em DESC`, [empresaId, top.map((t) => t.produto_id), STATUS_PROGRAMACAO])).rows
  const opsPorProduto = new Map(top.map((t) => [t.produto_id, ops.filter((o) => o.produto_id === t.produto_id).slice(0, 8)]))
  const loteDaOp = (o) => (o.lote && o.lote.length <= 30 ? o.lote : `OP ${o.referencia_externa ?? o.numero}`).slice(0, 30)

  // 3) SKU: reaproveita paletização completa; senão cria SKU de demonstração.
  // Ignora os SKUs da demonstração anterior (eles são apagados ao refazer).
  const anterior = await lerManifesto()
  const skusDemoAnteriores = anterior?.skuIds ?? []
  const planoSku = []
  for (const [i, t] of top.entries()) {
    const skus = (await db.query(
      `SELECT id, sequencia, lastro, camada, largura::float l, altura::float a, comprimento::float c, qtd_embalagem, peso_bruto::float pb
         FROM sku WHERE produto_id=$1 AND status=true AND NOT (id = ANY($2)) ORDER BY sequencia`, [t.produto_id, skusDemoAnteriores])).rows
    const completo = skus.find((s) => s.lastro && s.camada && s.l && s.a && s.c)
    if (completo) {
      planoSku.push({ produto: t, usar: { unCaixa: completo.qtd_embalagem || 1, lastro: completo.lastro, camada: completo.camada }, criar: null })
    } else {
      const p = PALETIZACOES[i % PALETIZACOES.length]
      planoSku.push({ produto: t, usar: { unCaixa: p.unCaixa, lastro: p.lastro, camada: p.camada }, criar: { ...p, sequencia: (skus.at(-1)?.sequencia ?? 0) + 1 } })
    }
  }

  // 4) Ocupação: 3 a 4 aptos por prédio/nível; rua N com o produto N (75%) e mistura no resto
  const paletes = []
  for (let r = 1; r <= RUAS; r++) {
    for (let pr = 1; pr <= PREDIOS; pr++) {
      for (let nv = 1; nv <= NIVEIS; nv++) {
        const ocupar = entre(3, 4)
        const aptos = [1, 2, 3, 4].sort(() => rnd() - 0.5).slice(0, ocupar).sort()
        for (const ap of aptos) {
          const idx = rnd() < 0.75 ? (r - 1) % top.length : entre(0, top.length - 1)
          const plano = planoSku[idx]
          const porPalete = plano.usar.lastro * plano.usar.camada
          const caixas = rnd() < 0.8 ? porPalete : Math.max(plano.usar.lastro, Math.round(porPalete * (0.3 + rnd() * 0.6)))
          const listaOps = opsPorProduto.get(plano.produto.produto_id)
          const op = listaOps[entre(0, listaOps.length - 1)]
          const sorteio = rnd()
          const diasValidade = sorteio < 0.08 ? -entre(5, 40) : sorteio < 0.23 ? entre(3, 30) : sorteio < 0.48 ? entre(31, 90) : entre(120, 400)
          paletes.push({
            rua: r, predio: pr, nivel: nv, apto: ap, plano, op,
            quantidade: caixas * plano.usar.unCaixa,
            caixas,
            validade: new Date(Date.now() + diasValidade * dia),
            entrada: new Date(Date.now() - entre(1, 150) * dia),
          })
        }
      }
    }
  }

  // ---------------------------------------------------------------- resumo
  console.log(`\nProdutos (${origem}):`)
  for (const [i, t] of top.entries()) {
    const ps = planoSku[i]
    const lista = opsPorProduto.get(t.produto_id)
    const clientes = [...new Set(lista.map((o) => tag(o.observacoes, 'Cliente')).filter(Boolean))]
    console.log(`  ${i + 1}. ${t.codigo} - ${t.nome}`)
    console.log(`     ${t.n} OP(s), ${t.q.toLocaleString('pt-BR')} ${t.unidade} | paletes: ${paletes.filter((p) => p.plano === ps).length}`)
    console.log(`     SKU: ${ps.criar ? `cria SKU de demonstração (${ps.criar.cx.join('x')} cm, ${ps.usar.unCaixa} un/cx, lastro ${ps.usar.lastro} x ${ps.usar.camada} camadas)` : `usa o SKU existente (lastro ${ps.usar.lastro} x ${ps.usar.camada})`}`)
    console.log(`     OPs nos lotes: ${lista.map((o) => o.referencia_externa ?? o.numero).join(', ')}`)
    console.log(`     Clientes: ${clientes.length ? clientes.join(' | ') : '(sem tag [Cliente] nas OPs)'}`)
  }
  const total = RUAS * PREDIOS * NIVEIS * APTOS
  console.log(`\nDepósito "${NOME_DEPOSITO}": ${RUAS} ruas x ${PREDIOS} prédios x ${NIVEIS} níveis x ${APTOS} aptos = ${total} endereços; ${paletes.length} ocupados (${Math.round((paletes.length / total) * 100)}%).`)
  if (anterior) console.log('Já existe uma demonstração nesta empresa: com --apply ela é removida e recriada.')

  if (!aplicar) {
    console.log('\nSimulação: nada foi gravado. Repita com --apply para gravar.')
    process.exit(0)
  }

  // ---------------------------------------------------------------- gravação
  await db.query('BEGIN')
  await removerDemonstracao(anterior)

  let cd = (await db.query('SELECT id FROM centro_distribuicao WHERE empresa_id=$1 ORDER BY criado_em LIMIT 1', [empresaId])).rows[0]?.id
  let cdCriadoId = null
  if (!cd) {
    cd = cdCriadoId = uuid()
    await inserir('centro_distribuicao', ['id', 'empresa_id', 'nome', 'codigo', 'atualizado_em'],
      [[cd, empresaId, 'CD Demonstração 3D', 'DEMO3D', new Date()]])
  }

  const depositoId = uuid()
  await inserir('deposito', ['id', 'centro_distribuicao_id', 'descricao', 'empresa_id'], [[depositoId, cd, NOME_DEPOSITO, empresaId]])

  const estruturaId = uuid()
  await inserir('estrutura',
    ['id', 'descricao', 'tipo', 'capacidade', 'largura', 'altura', 'comprimento', 'cubagem', 'paletes_por_posicao', 'capacidade_palete_kg', 'empresa_id'],
    [[estruturaId, 'DEMONSTRAÇÃO 3D - Porta-palete 4 posições', 'PORTA_PALETE', 4000, 4.9, 1.85, 1.1, 4.9 * 1.85 * 1.1, APTOS, 1000, empresaId]])

  const skuIds = []
  for (const ps of planoSku) {
    if (!ps.criar) continue
    const id = uuid()
    const [l, a, c] = ps.criar.cx
    skuIds.push(id)
    await inserir('sku',
      ['id', 'produto_id', 'sequencia', 'descricao', 'unidade', 'qtd_embalagem', 'largura', 'altura', 'comprimento', 'volume',
        'peso_bruto', 'peso_liquido', 'lastro', 'camada', 'tipo_palete', 'status', 'atualizado_em', 'empresa_id'],
      [[id, ps.produto.produto_id, ps.criar.sequencia, 'DEMONSTRAÇÃO 3D - caixa de embarque', 'CX', ps.criar.unCaixa, l, a, c,
        (l * a * c) / 1_000_000, ps.criar.pesoCaixa, ps.criar.pesoCaixa * 0.92, ps.criar.lastro, ps.criar.camada, 'PBR', true, new Date(), empresaId]])
  }

  const enderecos = []
  const idPorChave = new Map()
  for (let r = 1; r <= RUAS; r++) for (let pr = 1; pr <= PREDIOS; pr++) for (let nv = 1; nv <= NIVEIS; nv++) for (let ap = 1; ap <= APTOS; ap++) {
    const id = uuid()
    const cod = [pad(r, 3), pad(pr, 3), pad(nv, 2), pad(ap, 2)]
    idPorChave.set(`${r}|${pr}|${nv}|${ap}`, id)
    enderecos.push([id, 'DM', '001', ...cod, `DM-${cod.join('-')}`, 'ARMAZENAGEM', nv === 1 ? 'PICKING' : 'PULMAO',
      cd, depositoId, estruturaId, 'DINAMICO', 'INTEIRO', empresaId])
  }
  await inserir('endereco',
    ['id', 'codigo_deposito', 'codigo_zona', 'codigo_rua', 'codigo_predio', 'codigo_nivel', 'codigo_apto', 'endereco_completo',
      'tipo', 'area_armazenagem', 'centro_distribuicao_id', 'deposito_id', 'estrutura_id', 'estrategia', 'tipo_endereco', 'empresa_id'],
    enderecos)

  await inserir('saldo_endereco',
    ['id', 'endereco_id', 'produto_id', 'quantidade', 'lote', 'validade', 'bloqueado', 'motivo_bloqueio_lote', 'atualizado_em', 'empresa_id'],
    paletes.map((p) => [uuid(), idPorChave.get(`${p.rua}|${p.predio}|${p.nivel}|${p.apto}`), p.plano.produto.produto_id, p.quantidade,
      loteDaOp(p.op), p.validade, true, MOTIVO, p.entrada, empresaId]))

  const layout = { larguraCorredorM: 3.2, espacoEntreRuasM: 1.5, larguraBaiaM: 4.9, profundidadeM: 1.1, alturaNivelM: 1.85, margemGalpaoM: 5, alturaGalpaoM: 12 }
  await inserir('parametro', ['id', 'empresa_id', 'chave', 'valor', 'atualizado_em'], [
    [uuid(), empresaId, `wms.layout3d.${depositoId}`, JSON.stringify(layout), new Date()],
    [uuid(), empresaId, CHAVE_MANIFESTO, JSON.stringify({ depositoId, estruturaId, skuIds, cdCriadoId, criadoEm: new Date() }), new Date()],
  ])
  await db.query('COMMIT')
  console.log(`\nGravado: depósito "${NOME_DEPOSITO}" com ${enderecos.length} endereços e ${paletes.length} paletes; ${skuIds.length} SKU(s) de demonstração.`)
  console.log('Abra WMS > Mapa 3D e escolha o depósito. Para remover: --limpar')
} catch (err) {
  await db.query('ROLLBACK').catch(() => {})
  console.error(`\nERRO: ${err.message}\nNada foi gravado (transação desfeita).`)
  process.exitCode = 1
} finally {
  await db.end()
}
