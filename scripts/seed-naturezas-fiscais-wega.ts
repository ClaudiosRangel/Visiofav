/**
 * Naturezas de operação com cenário fiscal (motor por operação) para a empresa, a partir do que ela emite
 * de verdade (notas da base de referência 2025-2026 — docs/fiscal-analise-calcgraf-vs-vizor.md §1.1) —
 * e conferência de EQUIVALÊNCIA com as regras por NCM já cadastradas (regra_tributaria).
 *
 * Padrão = SIMULAÇÃO: só mostra a conferência regra a regra. Com --apply cria as naturezas que ainda não
 * existem (pela descrição) DESLIGADAS (`usa_cenario_fiscal = false`) e as exceções. Com --ligar, liga o
 * cenário das naturezas criadas/encontradas (a NF-e de venda passa a usar o motor novo).
 *
 * Uso:
 *   $env:DATABASE_URL="<conexão>"; npx tsx scripts/seed-naturezas-fiscais-wega.ts --empresa <id>
 *   $env:DATABASE_URL="<conexão>"; npx tsx scripts/seed-naturezas-fiscais-wega.ts --empresa <id> --apply [--ligar]
 */
import pg from 'pg'
import { resolverCenario, type ExcecaoFiscal, type NaturezaFiscal } from '../src/modules/fiscal/motor-tributario/cenario-fiscal'
import { RegimeTributario } from '../src/modules/fiscal/motor-tributario/tipos'

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const empresaId = arg('empresa')
const aplicar = process.argv.includes('--apply')
const ligar = process.argv.includes('--ligar')
if (!empresaId || !process.env.DATABASE_URL) {
  console.error('Informe --empresa <empresaId> e DATABASE_URL')
  process.exit(1)
}

type Def = Omit<NaturezaFiscal, 'id'> & { tipoOperacao: string; excecoes?: Array<Omit<ExcecaoFiscal, 'id'> & { descricao: string }> }
const SEM_TRIBUTO = { icmsCst: '41', ipiCst: '53', pisCst: '08', pisAliquota: 0, cofinsCst: '08', cofinsAliquota: 0 }
const TRIBUTADO = { icmsCst: '00', icmsAliquotaInterna: 20, fcpAliquota: 2, ipiCst: '50', pisCst: '01', pisAliquota: 1.65, cofinsCst: '01', cofinsAliquota: 7.6 }
const EXTERIOR = { descricao: 'Exportação: ICMS não tributado, IPI e PIS/COFINS sem incidência', perfil: 'EXTERIOR' as const, ...SEM_TRIBUTO, ipiAliquota: 0, cstIbsCbs: '410', cClassTrib: '410004' }

const DEFS: Def[] = [
  {
    descricao: 'Venda de produção do estabelecimento', tipoOperacao: 'VENDA', finalidade: 1,
    cfopInterno: '5101', cfopInterestadual: '6101', cfopExterior: '7101', ...TRIBUTADO,
    excecoes: [
      EXTERIOR,
      { descricao: 'Papel 4811.10.90 em operação interna com 4% (regra já cadastrada)', ncmPrefixo: '48111090', ufDestino: 'RJ', icmsAliquota: 4 },
      { descricao: 'Papel 4810.92.90 para MG com 4% (regra já cadastrada)', ncmPrefixo: '48109290', ufDestino: 'MG', icmsAliquota: 4 },
    ],
  },
  { descricao: 'Venda de produção remetida por conta e ordem', tipoOperacao: 'VENDA', finalidade: 1, cfopInterno: '5122', cfopInterestadual: '6122', ...TRIBUTADO },
  { descricao: 'Remessa por conta e ordem do adquirente', tipoOperacao: 'REMESSA', finalidade: 1, cfopInterno: '5924', cfopInterestadual: '6924', ...SEM_TRIBUTO },
  { descricao: 'Remessa de vasilhame ou sacaria', tipoOperacao: 'REMESSA', finalidade: 1, cfopInterno: '5920', cfopInterestadual: '6920', ...SEM_TRIBUTO },
  { descricao: 'Remessa para conserto ou reparo', tipoOperacao: 'CONSERTO', finalidade: 1, cfopInterno: '5915', cfopInterestadual: '6915', ...SEM_TRIBUTO },
  { descricao: 'Remessa para industrialização por encomenda', tipoOperacao: 'INDUSTRIALIZACAO', finalidade: 1, cfopInterno: '5901', cfopInterestadual: '6901', ...SEM_TRIBUTO },
  { descricao: 'Remessa para depósito fechado ou armazém geral', tipoOperacao: 'REMESSA', finalidade: 1, cfopInterno: '5905', cfopInterestadual: '6905', ...SEM_TRIBUTO },
  {
    descricao: 'Outra saída de mercadoria', tipoOperacao: 'OUTRAS', finalidade: 1, cfopInterno: '5949', cfopInterestadual: '6949', ...SEM_TRIBUTO,
    excecoes: [
      // Venda de tubetes de papelão usados: tributada como nas notas já emitidas (ICMS 20% + FCP 2%).
      // Confirmar com o contador se cabe o diferimento de sucata do RJ (Livro XII), que mudaria para CST 51.
      { descricao: 'Venda de tubetes de papelão usados (NCM 4822): ICMS tributado', ncmPrefixo: '4822', icmsCst: '00', icmsAliquota: 20, fcpAliquota: 2 },
    ],
  },
]

async function main() {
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
  const { rows: emp } = await db.query(`SELECT uf FROM empresa WHERE id = $1`, [empresaId])
  const ufOrigem = String(emp[0]?.uf ?? 'RJ')

  // ── Conferência com as regras por NCM ──────────────────────────────────────
  const { rows: regras } = await db.query(
    `SELECT ncm, cfop, uf_destino, icms_cst, icms_aliquota, fcp_aliquota, ipi_cst, ipi_aliquota, pis_cst, pis_aliquota, cofins_cst, cofins_aliquota
       FROM regra_tributaria WHERE empresa_id = $1 AND ativo ORDER BY cfop, uf_destino, ncm`,
    [empresaId],
  )
  let iguais = 0
  const divergencias: string[] = []
  const semNatureza = new Map<string, number>()
  for (const r of regras) {
    const def = DEFS.find((d) => d.cfopInterno === r.cfop || d.cfopInterestadual === r.cfop)
    if (!def) {
      semNatureza.set(r.cfop, (semNatureza.get(r.cfop) ?? 0) + 1)
      continue
    }
    const res = resolverCenario({
      natureza: { ...def, id: 'x' },
      excecoes: (def.excecoes ?? []).map((x, i) => ({ ...x, id: String(i) })),
      // IPI do produto = o da regra (o produto recebe a alíquota da TIPI pelo script preencher-fiscal-calcgraf).
      produto: { id: null, ncm: r.ncm, origem: 0, ipiAliquota: Number(r.ipi_aliquota) > 0 ? Number(r.ipi_aliquota) : null },
      destinatario: { uf: r.uf_destino, perfis: ['CONTRIBUINTE'] },
      ufOrigem,
      regime: RegimeTributario.NORMAL,
    })
    const esperado = [r.icms_cst, Number(r.icms_aliquota), Number(r.fcp_aliquota ?? 0), r.ipi_cst, Number(r.ipi_aliquota), r.pis_cst, Number(r.pis_aliquota), r.cofins_cst, Number(r.cofins_aliquota)]
    const obtido = [res.regra.icms.cst, res.regra.icms.aliquota, res.regra.fcp?.aliquota ?? 0, res.regra.ipi.cst, res.regra.ipi.aliquota, res.regra.pis.cst, res.regra.pis.aliquota, res.regra.cofins.cst, res.regra.cofins.aliquota]
    const nomes = ['CST ICMS', 'ICMS %', 'FCP %', 'CST IPI', 'IPI %', 'CST PIS', 'PIS %', 'CST COFINS', 'COFINS %']
    const dif = nomes.filter((_, i) => String(esperado[i] ?? '') !== String(obtido[i] ?? ''))
    if (dif.length === 0) iguais++
    else divergencias.push(`${r.cfop} ${r.uf_destino} NCM ${r.ncm}: ${dif.map((n) => `${n} regra=${esperado[nomes.indexOf(n)]} cenário=${obtido[nomes.indexOf(n)]}`).join('; ')}`)
  }
  console.log(`Regras por NCM: ${regras.length} · iguais no cenário: ${iguais} · divergentes: ${divergencias.length}`)
  for (const d of divergencias) console.log('  ≠', d)
  if (semNatureza.size > 0) console.log('  Sem natureza definida (continuam no motor por NCM):', Object.fromEntries(semNatureza))

  if (!aplicar) {
    console.log('SIMULAÇÃO: nada gravado. Use --apply para criar as naturezas (desligadas) e --ligar para ligar o cenário.')
  } else {
    await db.query('BEGIN')
    for (const d of DEFS) {
      const { rows: ex } = await db.query(`SELECT id FROM natureza_operacao WHERE empresa_id = $1 AND descricao = $2`, [empresaId, d.descricao])
      let id = ex[0]?.id as string | undefined
      if (!id) {
        const r = await db.query(
          `INSERT INTO natureza_operacao (id, empresa_id, descricao, cfop_saida, tipo_operacao, ativo, usa_cenario_fiscal, finalidade,
             cfop_interno, cfop_interestadual, cfop_exterior, icms_cst, icms_aliquota_interna, fcp_aliquota, ipi_cst,
             pis_cst, pis_aliquota, cofins_cst, cofins_aliquota, exportacao)
           VALUES (gen_random_uuid()::text, $1, $2, $3, $4, true, false, $5, $3, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
          [empresaId, d.descricao, d.cfopInterno, d.tipoOperacao, d.finalidade, d.cfopInterestadual ?? null, d.cfopExterior ?? null,
            d.icmsCst ?? null, d.icmsAliquotaInterna ?? null, d.fcpAliquota ?? null, d.ipiCst ?? null, d.pisCst ?? null,
            d.pisAliquota ?? null, d.cofinsCst ?? null, d.cofinsAliquota ?? null, !!d.cfopExterior],
        )
        id = r.rows[0].id as string
        for (const x of d.excecoes ?? []) {
          await db.query(
            `INSERT INTO excecao_fiscal_natureza (id, empresa_id, natureza_operacao_id, descricao, ncm_prefixo, uf_destino, perfil,
               icms_cst, icms_aliquota, ipi_cst, ipi_aliquota, pis_cst, pis_aliquota, cofins_cst, cofins_aliquota, cst_ibs_cbs, c_class_trib, fcp_aliquota)
             VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
            [empresaId, id, x.descricao, x.ncmPrefixo ?? null, x.ufDestino ?? null, x.perfil ?? null, x.icmsCst ?? null,
              x.icmsAliquota ?? null, x.ipiCst ?? null, x.ipiAliquota ?? null, x.pisCst ?? null, x.pisAliquota ?? null,
              x.cofinsCst ?? null, x.cofinsAliquota ?? null, x.cstIbsCbs ?? null, x.cClassTrib ?? null, x.fcpAliquota ?? null],
          )
        }
        console.log(`  + ${d.descricao}`)
      } else {
        console.log(`  = ${d.descricao} (já existe)`)
      }
      if (ligar) await db.query(`UPDATE natureza_operacao SET usa_cenario_fiscal = true WHERE id = $1 AND empresa_id = $2`, [id, empresaId])
    }
    await db.query('COMMIT')
    console.log(ligar ? 'GRAVADO e LIGADO.' : 'GRAVADO (desligado). Rode de novo com --ligar depois de conferir.')
  }
} catch (e) {
  await db.query('ROLLBACK').catch(() => {})
  throw e
} finally {
  await db.end()
}
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
