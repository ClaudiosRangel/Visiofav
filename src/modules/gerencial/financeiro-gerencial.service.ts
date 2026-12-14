import { prisma } from '../../lib/prisma'
import { faixaAtraso, type FaixaAtraso } from './gerencial-calculo'
import { diasDoPeriodo, type Periodo } from './gerencial-periodo'

const DIA_MS = 86_400_000
const TIPOS_FATURAVEIS = ['NFE', 'NFSE', 'NFCE']

export interface FaturamentoDia {
  data: string
  valor: number
  acumulado: number
}

export interface FaturamentoDTO {
  total: number
  documentos: number
  serieDiaria: FaturamentoDia[]
}

export interface FaixaInadimplencia {
  faixa: FaixaAtraso
  quantidade: number
  valor: number
}

export interface SemanaFluxo {
  semana: string
  receber: number
  pagar: number
  saldo: number
  saldoAcumulado: number
}

export interface FinanceiroGerencialDTO {
  faturamento: FaturamentoDTO
  receber: { aberto: number; vencido: number; aVencer30: number; recebidoNoPeriodo: number; quantidadeVencida: number }
  pagar: { aberto: number; vencido: number; aVencer30: number; pagoNoPeriodo: number; quantidadeVencida: number }
  posicaoLiquida: number
  inadimplenciaPerc: number | null
  inadimplenciaPorFaixa: FaixaInadimplencia[]
  maioresDevedores: Array<{ clienteId: string; cliente: string; valor: number; titulos: number }>
  fluxoSemanal: SemanaFluxo[]
  pontoEquilibrio: { custoFixo: number | null; competencia: string | null; cmPerc: number | null; faturamentoNecessario: number | null }
}

function arred2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

function inicioDoDia(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

/**
 * Faturamento = notas de saida AUTORIZADAS (NF-e/NFS-e/NFC-e, finalidade normal) emitidas no periodo.
 * Ressalva: remessas e outras saidas sem venda tambem sao notas de saida; o criterio de natureza fica para evolucao.
 */
export async function calcularFaturamento(empresaId: string, periodo: Periodo): Promise<FaturamentoDTO> {
  const docs = await prisma.documentoFiscal.findMany({
    where: {
      empresaId,
      tipoOperacao: 1,
      finalidade: 1,
      status: 'AUTORIZADO',
      tipo: { in: TIPOS_FATURAVEIS },
      dataEmissao: { gte: periodo.inicio, lte: periodo.fim },
    },
    select: { dataEmissao: true, valorTotal: true },
  })
  const porDia = new Map<string, number>()
  let total = 0
  for (const d of docs) {
    const v = Number(d.valorTotal ?? 0)
    total += v
    const chave = d.dataEmissao.toISOString().slice(0, 10)
    porDia.set(chave, (porDia.get(chave) ?? 0) + v)
  }
  const serie: FaturamentoDia[] = []
  let acum = 0
  const dias = diasDoPeriodo(periodo)
  for (let i = 0; i < dias; i++) {
    const chave = new Date(inicioDoDia(periodo.inicio) + i * DIA_MS).toISOString().slice(0, 10)
    const v = porDia.get(chave) ?? 0
    acum += v
    serie.push({ data: chave, valor: arred2(v), acumulado: arred2(acum) })
  }
  return { total: arred2(total), documentos: docs.length, serieDiaria: serie }
}

export async function obterFinanceiroGerencial(
  empresaId: string,
  periodo: Periodo,
  cmPerc: number | null,
  agora: Date = new Date(),
): Promise<FinanceiroGerencialDTO> {
  const hoje = inicioDoDia(agora)
  const [faturamento, receberAbertas, pagarAbertas, recebidos, pagos, mapa] = await Promise.all([
    calcularFaturamento(empresaId, periodo),
    prisma.contaReceber.findMany({
      where: { empresaId, status: 'ABERTA' },
      select: { valor: true, dataVencimento: true, clienteId: true },
    }),
    prisma.contaPagar.findMany({
      where: { empresaId, status: 'ABERTA' },
      select: { valor: true, dataVencimento: true },
    }),
    prisma.contaReceber.aggregate({
      where: { empresaId, status: 'RECEBIDA', dataRecebimento: { gte: periodo.inicio, lte: periodo.fim } },
      _sum: { valorRecebido: true },
    }),
    prisma.contaPagar.aggregate({
      where: { empresaId, status: 'PAGA', dataPagamento: { gte: periodo.inicio, lte: periodo.fim } },
      _sum: { valorPago: true },
    }),
    prisma.mapaCusto.findFirst({
      where: { empresaId },
      orderBy: { competencia: 'desc' },
      select: { competencia: true, custoFixoTotal: true },
    }),
  ])

  const resumir = (titulos: Array<{ valor: unknown; dataVencimento: Date }>) => {
    let aberto = 0, vencido = 0, aVencer30 = 0, qtdVencida = 0
    for (const t of titulos) {
      const v = Number(t.valor ?? 0)
      const venc = inicioDoDia(t.dataVencimento)
      aberto += v
      if (venc < hoje) {
        vencido += v
        qtdVencida++
      } else if (venc <= hoje + 30 * DIA_MS) {
        aVencer30 += v
      }
    }
    return { aberto: arred2(aberto), vencido: arred2(vencido), aVencer30: arred2(aVencer30), quantidadeVencida: qtdVencida }
  }
  const r = resumir(receberAbertas)
  const p = resumir(pagarAbertas)

  // Inadimplencia por faixa e maiores devedores (so vencidos).
  const faixas = new Map<FaixaAtraso, FaixaInadimplencia>(
    (['0-30', '31-60', '61-90', '90+'] as FaixaAtraso[]).map((f) => [f, { faixa: f, quantidade: 0, valor: 0 }]),
  )
  const devedores = new Map<string, { valor: number; titulos: number }>()
  for (const t of receberAbertas) {
    const venc = inicioDoDia(t.dataVencimento)
    if (venc >= hoje) continue
    const v = Number(t.valor ?? 0)
    const f = faixas.get(faixaAtraso(Math.floor((hoje - venc) / DIA_MS)))!
    f.quantidade++
    f.valor += v
    if (t.clienteId) {
      const d = devedores.get(t.clienteId) ?? { valor: 0, titulos: 0 }
      d.valor += v
      d.titulos++
      devedores.set(t.clienteId, d)
    }
  }
  const topIds = [...devedores.entries()].sort((a, b) => b[1].valor - a[1].valor).slice(0, 5)
  const clientes = topIds.length
    ? await prisma.cliente.findMany({ where: { empresaId, id: { in: topIds.map(([id]) => id) } }, select: { id: true, razaoSocial: true } })
    : []
  const nomes = new Map(clientes.map((c) => [c.id, c.razaoSocial]))

  // Fluxo semanal projetado (8 semanas) de titulos abertos; vencidos entram na 1a semana.
  const semanas: SemanaFluxo[] = []
  for (let i = 0; i < 8; i++) {
    semanas.push({ semana: new Date(hoje + i * 7 * DIA_MS).toISOString().slice(0, 10), receber: 0, pagar: 0, saldo: 0, saldoAcumulado: 0 })
  }
  const indiceSemana = (d: Date): number => {
    const dias = Math.floor((inicioDoDia(d) - hoje) / DIA_MS)
    if (dias < 0) return 0
    return Math.floor(dias / 7)
  }
  for (const t of receberAbertas) {
    const i = indiceSemana(t.dataVencimento)
    if (i < 8) semanas[i].receber += Number(t.valor ?? 0)
  }
  for (const t of pagarAbertas) {
    const i = indiceSemana(t.dataVencimento)
    if (i < 8) semanas[i].pagar += Number(t.valor ?? 0)
  }
  let acum = 0
  for (const s of semanas) {
    s.receber = arred2(s.receber)
    s.pagar = arred2(s.pagar)
    s.saldo = arred2(s.receber - s.pagar)
    acum += s.saldo
    s.saldoAcumulado = arred2(acum)
  }

  const custoFixo = mapa ? Number(mapa.custoFixoTotal ?? 0) : null
  return {
    faturamento,
    receber: { ...r, recebidoNoPeriodo: arred2(Number(recebidos._sum.valorRecebido ?? 0)) },
    pagar: { ...p, pagoNoPeriodo: arred2(Number(pagos._sum.valorPago ?? 0)) },
    posicaoLiquida: arred2(r.aberto - p.aberto),
    inadimplenciaPerc: r.aberto > 0 ? arred2((r.vencido / r.aberto) * 100) : null,
    inadimplenciaPorFaixa: [...faixas.values()].map((f) => ({ ...f, valor: arred2(f.valor) })),
    maioresDevedores: topIds.map(([id, d]) => ({
      clienteId: id,
      cliente: nomes.get(id) ?? 'Cliente',
      valor: arred2(d.valor),
      titulos: d.titulos,
    })),
    fluxoSemanal: semanas,
    pontoEquilibrio: {
      custoFixo,
      competencia: mapa?.competencia ?? null,
      cmPerc,
      faturamentoNecessario: custoFixo != null && cmPerc != null && cmPerc > 0 ? arred2(custoFixo / (cmPerc / 100)) : null,
    },
  }
}
