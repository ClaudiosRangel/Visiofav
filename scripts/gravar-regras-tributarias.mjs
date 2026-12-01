/**
 * Grava no Vizor as regras tributárias simuladas a partir do faturamento real (Calcgraf + XMLs autorizados),
 * o cBenef por CST e a marcação de diferimento dos clientes. Padrão = SIMULAÇÃO (não grava). Só com --apply.
 * Usa `pg` direto (o tsx + Prisma trava contra o pooler do Neon nesta máquina).
 *
 * Entradas (fora do git): cartoon/export/regras-tributarias-simulacao.json e cartoon/export/clientes-diferimento.json
 * Uso:
 *   $env:DATABASE_URL="<conexão>"; node scripts/gravar-regras-tributarias.mjs --empresa <empresaId>           (simula)
 *   $env:DATABASE_URL="<conexão>"; node scripts/gravar-regras-tributarias.mjs --empresa <empresaId> --apply   (grava)
 *
 * Segurança: regra existente (mesma empresa/NCM/CFOP/UF origem/UF destino/regime) só é alterada com --atualizar, e
 * apenas quando veio de nota real ("Tributos da NF-e …") e diverge; regras com pendência ficam de fora; cBenef só é
 * gravado se a empresa não tiver configuração; tudo numa transação.
 *   … --apply --atualizar   (grava e corrige as regras divergentes das notas reais)
 */
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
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
const sim = JSON.parse(readFileSync(join('cartoon', 'export', 'regras-tributarias-simulacao.json'), 'utf8'))
const clientesDif = JSON.parse(readFileSync(join('cartoon', 'export', 'clientes-diferimento.json'), 'utf8'))

const url = process.env.DATABASE_URL.replace(/[?&]channel_binding=[^&]*/g, '').replace(/[?&]pgbouncer=[^&]*/g, '').replace(/[?&]connection_limit=[^&]*/g, '')
const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })

async function main() {
  await client.connect()
  const emp = (await client.query('SELECT razao_social, uf FROM empresa WHERE id = $1', [empresaId])).rows[0]
  if (!emp) throw new Error(`Empresa ${empresaId} não encontrada`)
  console.log(`Empresa: ${emp.razao_social} (${emp.uf}) — ${aplicar ? 'GRAVANDO' : 'SIMULAÇÃO (nada será gravado)'}`)
  const col = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'cliente' AND column_name = 'icms_diferimento'`)).rowCount
  if (!col) throw new Error('Coluna cliente.icms_diferimento ainda não existe em produção (aguarde o deploy do Render rodar o migrate-prod).')

  await client.query('BEGIN')
  try {
    // 1. Regras
    const candidatas = sim.regras.filter((r) => r.pendencias.length === 0)
    const linhasExist = (
      await client.query(
        `SELECT id, ncm, cfop, uf_origem, uf_destino, regime_tributario, icms_aliquota, icms_cst, icms_reducao, fcp_aliquota,
                pis_aliquota, pis_cst, cofins_aliquota, cofins_cst, ipi_aliquota, ipi_cst
           FROM regra_tributaria WHERE empresa_id = $1`,
        [empresaId],
      )
    ).rows
    const existentes = new Map(linhasExist.map((r) => [`${r.ncm}|${r.cfop}|${r.uf_origem}|${r.uf_destino}|${r.regime_tributario}`, r]))
    const atualizar = process.argv.includes('--atualizar')
    const num = (v) => (v == null ? null : Number(v))
    let criadas = 0
    let jaExistem = 0
    let atualizadas = 0
    for (const r of candidatas) {
      const k = `${r.ncm}|${r.cfop}|${r.ufOrigem}|${r.ufDestino}|${r.regimeTributario}`
      const ex = existentes.get(k)
      if (ex) {
        jaExistem++
        // --atualizar: corrige SÓ as regras tiradas de nota real (origem "Tributos da NF-e …") que divergem.
        const daNota = (r.origem ?? []).some((o) => String(o).startsWith('Tributos da NF-e'))
        const pares = [
          ['icms_aliquota', num(ex.icms_aliquota), r.icmsAliquota], ['icms_cst', ex.icms_cst, r.icmsCst],
          ['icms_reducao', num(ex.icms_reducao) ?? 0, r.icmsReducao ?? 0], ['fcp_aliquota', num(ex.fcp_aliquota), r.fcpAliquota ?? null],
          ['pis_aliquota', num(ex.pis_aliquota), r.pisAliquota], ['pis_cst', ex.pis_cst, r.pisCst],
          ['cofins_aliquota', num(ex.cofins_aliquota), r.cofinsAliquota], ['cofins_cst', ex.cofins_cst, r.cofinsCst],
          ['ipi_aliquota', num(ex.ipi_aliquota), r.ipiAliquota], ['ipi_cst', ex.ipi_cst, r.ipiCst],
        ]
        const dif = pares.filter(([, a, b]) => String(a ?? '') !== String(b ?? ''))
        if (daNota && dif.length) {
          console.log(`Regra ${r.ncm} ${r.cfop} ${r.ufDestino}: ${dif.map(([c, a, b]) => `${c} ${a}→${b}`).join(', ')} (${r.origem[0]})`)
          if (atualizar) {
            atualizadas++
            if (aplicar) {
              await client.query(
                `UPDATE regra_tributaria SET ${dif.map(([c], i) => `${c} = $${i + 3}`).join(', ')}, atualizado_em = NOW()
                  WHERE id = $1 AND empresa_id = $2`,
                [ex.id, empresaId, ...dif.map(([, , b]) => b)],
              )
            }
          }
        }
        continue
      }
      criadas++
      if (!aplicar) continue
      await client.query(
        `INSERT INTO regra_tributaria (id, empresa_id, ncm, cfop, uf_origem, uf_destino, regime_tributario,
           icms_aliquota, icms_cst, icms_base_calculo, icms_reducao, fcp_aliquota, pis_aliquota, pis_cst, cofins_aliquota, cofins_cst,
           ipi_aliquota, ipi_cst, ativo, criado_em, atualizado_em)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,100,$10,$11,$12,$13,$14,$15,$16,$17,TRUE,NOW(),NOW())`,
        [randomUUID(), empresaId, r.ncm, r.cfop, r.ufOrigem, r.ufDestino, r.regimeTributario,
          r.icmsAliquota, r.icmsCst, r.icmsReducao ?? 0, r.fcpAliquota ?? null, r.pisAliquota, r.pisCst, r.cofinsAliquota, r.cofinsCst,
          r.ipiAliquota, r.ipiCst],
      )
    }
    console.log(`Regras: ${candidatas.length} sem pendência → ${criadas} ${aplicar ? 'criadas' : 'a criar'}, ${jaExistem} já existem (${atualizar ? `${atualizadas} ${aplicar ? 'corrigidas' : 'a corrigir'}` : 'não alteradas; use --atualizar para corrigir as divergentes'}); ${sim.regras.length - candidatas.length} com pendência ficaram de fora`)

    // 2. cBenef por CST
    const cb = (await client.query(`SELECT valor FROM parametro WHERE empresa_id = $1 AND chave = 'fiscal.cBenefPorCst'`, [empresaId])).rows[0]
    if (cb) console.log(`cBenef por CST: já configurado (${cb.valor}) — não alterado`)
    else {
      console.log(`cBenef por CST: ${aplicar ? 'gravado' : 'a gravar'} ${JSON.stringify(sim.cBenefPorCst)}`)
      if (aplicar) {
        await client.query(
          `INSERT INTO parametro (id, empresa_id, chave, valor, criado_em, atualizado_em) VALUES ($1,$2,'fiscal.cBenefPorCst',$3,NOW(),NOW())`,
          [randomUUID(), empresaId, JSON.stringify(sim.cBenefPorCst)],
        )
      }
    }

    // 3. Clientes com diferimento
    for (const c of clientesDif) {
      const rows = (await client.query(
        `SELECT id, razao_social, icms_diferimento FROM cliente WHERE empresa_id = $1 AND regexp_replace(cpf_cnpj, '\\D', '', 'g') = $2`,
        [empresaId, c.doc],
      )).rows
      if (rows.length === 0) {
        console.log(`Cliente ${c.doc.slice(0, 8)}… ${c.nome}: não encontrado no Vizor`)
        continue
      }
      for (const row of rows) {
        if (row.icms_diferimento) {
          console.log(`Cliente ${row.razao_social}: já marcado`)
          continue
        }
        console.log(`Cliente ${row.razao_social}: ${aplicar ? 'marcado' : 'a marcar'} com diferimento`)
        if (aplicar) await client.query('UPDATE cliente SET icms_diferimento = TRUE WHERE id = $1 AND empresa_id = $2', [row.id, empresaId])
      }
    }
    await client.query(aplicar ? 'COMMIT' : 'ROLLBACK')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  }
}

main()
  .catch((e) => {
    console.error('Erro:', e.message)
    process.exitCode = 1
  })
  .finally(() => client.end())
