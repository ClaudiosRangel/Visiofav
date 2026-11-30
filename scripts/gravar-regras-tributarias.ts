/**
 * Grava no Vizor as regras tributárias simuladas a partir do faturamento real (Calcgraf + XMLs autorizados),
 * o cBenef por CST e a marcação de diferimento dos clientes. Padrão = SIMULAÇÃO (não grava). Só com --apply.
 *
 * Entradas (fora do git): cartoon/export/regras-tributarias-simulacao.json e cartoon/export/clientes-diferimento.json
 * Uso:
 *   DATABASE_URL="<conexão>" npx tsx scripts/gravar-regras-tributarias.ts --empresa <empresaId>            (simula)
 *   DATABASE_URL="<conexão>" npx tsx scripts/gravar-regras-tributarias.ts --empresa <empresaId> --apply    (grava)
 *
 * Regras de segurança:
 *  - Regra só é criada se não existir outra com a mesma chave (empresa, NCM, CFOP, UF origem, UF destino, regime).
 *    Regra existente NUNCA é alterada (aparece no relatório como "já existe").
 *  - Regras com pendência ficam de fora.
 *  - cBenef por CST só é gravado se a empresa ainda não tiver configuração.
 *  - Diferimento: só marca clientes da própria empresa encontrados pelo CNPJ.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const empresaId = arg('empresa')
const aplicar = process.argv.includes('--apply')
if (!empresaId) {
  console.error('Informe --empresa <empresaId>')
  process.exit(1)
}

interface RegraSim {
  ncm: string; cfop: string; ufOrigem: string; ufDestino: string; regimeTributario: number; operacao: string
  icmsAliquota: number; icmsCst: string; icmsReducao: number; fcpAliquota: number | null
  ipiAliquota: number; ipiCst: string | null; pisAliquota: number; pisCst: string; cofinsAliquota: number; cofinsCst: string
  pendencias: string[]
}
const sim = JSON.parse(readFileSync(join('cartoon', 'export', 'regras-tributarias-simulacao.json'), 'utf8')) as {
  regras: RegraSim[]; cBenefPorCst: Record<string, string>
}
const clientesDif = JSON.parse(readFileSync(join('cartoon', 'export', 'clientes-diferimento.json'), 'utf8')) as Array<{ doc: string; nome: string }>

const prisma = new PrismaClient()

async function main() {
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { razaoSocial: true, uf: true } })
  if (!empresa) throw new Error(`Empresa ${empresaId} não encontrada`)
  console.log(`Empresa: ${empresa.razaoSocial} (${empresa.uf}) — ${aplicar ? 'GRAVANDO' : 'SIMULAÇÃO (nada será gravado)'}`)

  // 1. Regras
  const candidatas = sim.regras.filter((r) => r.pendencias.length === 0)
  let criadas = 0
  let existentes = 0
  for (const r of candidatas) {
    const ja = await prisma.regraTributaria.findFirst({
      where: { empresaId, ncm: r.ncm, cfop: r.cfop, ufOrigem: r.ufOrigem, ufDestino: r.ufDestino, regimeTributario: r.regimeTributario },
      select: { id: true },
    })
    if (ja) {
      existentes++
      continue
    }
    criadas++
    if (!aplicar) continue
    await prisma.regraTributaria.create({
      data: {
        empresaId: empresaId!, ncm: r.ncm, cfop: r.cfop, ufOrigem: r.ufOrigem, ufDestino: r.ufDestino,
        regimeTributario: r.regimeTributario,
        icmsAliquota: r.icmsAliquota, icmsCst: r.icmsCst, icmsReducao: r.icmsReducao,
        fcpAliquota: r.fcpAliquota ?? null,
        ipiAliquota: r.ipiAliquota, ipiCst: r.ipiCst,
        pisAliquota: r.pisAliquota, pisCst: r.pisCst, cofinsAliquota: r.cofinsAliquota, cofinsCst: r.cofinsCst,
        ativo: true,
      },
    })
  }
  console.log(`Regras: ${candidatas.length} sem pendência → ${criadas} ${aplicar ? 'criadas' : 'a criar'}, ${existentes} já existem (não alteradas); ${sim.regras.length - candidatas.length} com pendência ficaram de fora`)

  // 2. cBenef por CST
  const cb = await prisma.parametro.findFirst({ where: { empresaId, chave: 'fiscal.cBenefPorCst' }, select: { valor: true } })
  if (cb) {
    console.log(`cBenef por CST: a empresa já tem configuração (${cb.valor}) — não alterado`)
  } else {
    console.log(`cBenef por CST: ${aplicar ? 'gravado' : 'a gravar'} ${JSON.stringify(sim.cBenefPorCst)}`)
    if (aplicar) await prisma.parametro.create({ data: { empresaId: empresaId!, chave: 'fiscal.cBenefPorCst', valor: JSON.stringify(sim.cBenefPorCst) } })
  }

  // 3. Clientes com diferimento (CNPJ comparado só pelos dígitos)
  for (const c of clientesDif) {
    const rows = await prisma.$queryRawUnsafe<Array<{ id: string; razao_social: string; icms_diferimento: boolean }>>(
      `SELECT id, razao_social, icms_diferimento FROM cliente WHERE empresa_id = $1 AND regexp_replace(cpf_cnpj, '\\D', '', 'g') = $2`,
      empresaId,
      c.doc,
    )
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
      if (aplicar) await prisma.$executeRawUnsafe(`UPDATE cliente SET icms_diferimento = TRUE WHERE id = $1 AND empresa_id = $2`, row.id, empresaId)
    }
  }
}

main()
  .catch((e) => {
    console.error('Erro:', e.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
