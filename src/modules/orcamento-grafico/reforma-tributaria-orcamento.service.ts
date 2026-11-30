/**
 * Reforma Tributária no orçamento gráfico: grava em `orcamento_grafico.reforma_tributaria` o IBS/CBS de cada
 * item (e de cada tiragem) por cima dos valores do item, conforme a configuração da empresa. Os itens, o
 * motor e a ancoragem não mudam; com a configuração desligada a coluna fica nula. empresaId explícito.
 */
import { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma'
import {
  aplicarReformaNoOrcamento,
  somarReformaOrcamento,
  type ConfigReformaOrcamento,
  type ResultadoReformaOrcamento,
} from '../fiscal/reforma-tributaria/reforma-orcamento'
import { configReformaOrcamento } from '../fiscal/reforma-tributaria/reforma-orcamento.service'

type Db = typeof prisma | Prisma.TransactionClient

const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** Status em que o orçamento ainda pode mudar de preço. */
export const STATUS_ORCAMENTO_ABERTO = ['RASCUNHO', 'ENVIADO']

export interface ReformaItem extends ResultadoReformaOrcamento {
  itemId: string
  sequencia: number
  tiragens: Array<ResultadoReformaOrcamento & { quantidade: number }>
}

export interface ReformaOrcamentoGravada {
  config: ConfigReformaOrcamento
  totais: ReturnType<typeof somarReformaOrcamento>
  itens: ReformaItem[]
  calculadoEm: string
}

function cevDoResultado(r: unknown): number {
  const x = r as { cevPerc?: unknown } | null
  return num(x?.cevPerc)
}
function mdDoResultado(r: unknown): number {
  const x = r as { materialDireto?: unknown } | null
  return num(x?.materialDireto)
}

/** Calcula (sem gravar) a reforma do orçamento. null quando a configuração está desligada. */
export async function calcularReformaDoOrcamento(
  orcamentoId: string,
  empresaId: string,
  db: Db = prisma,
  cfgPronta?: ConfigReformaOrcamento | null,
): Promise<ReformaOrcamentoGravada | null> {
  const cfg = cfgPronta !== undefined ? cfgPronta : await configReformaOrcamento(empresaId)
  if (!cfg) return null
  const itens = await db.itemOrcamentoGrafico.findMany({
    where: { orcamentoId, empresaId },
    orderBy: { sequencia: 'asc' },
    select: { id: true, sequencia: true, custoProducao: true, valorTotal: true, resultadoCalculo: true },
  })
  const tiragens = await db.itemTiragemOrcamentoGrafico.findMany({
    where: { empresaId, itemId: { in: itens.map((i) => i.id) } },
    orderBy: [{ itemId: 'asc' }, { quantidade: 'asc' }],
    select: { itemId: true, quantidade: true, custoProducao: true, valorTotal: true, materialDireto: true, contexto: true },
  })
  const resultado: ReformaItem[] = itens.map((i) => {
    const cev = cevDoResultado(i.resultadoCalculo)
    const r = aplicarReformaNoOrcamento(
      { custo: num(i.custoProducao), valorTotal: num(i.valorTotal), materialDireto: mdDoResultado(i.resultadoCalculo), cevPerc: cev },
      cfg,
    )
    const linhas = tiragens
      .filter((t) => t.itemId === i.id)
      .map((t) => ({
        quantidade: t.quantidade,
        ...aplicarReformaNoOrcamento(
          {
            custo: num(t.custoProducao),
            valorTotal: num(t.valorTotal),
            materialDireto: num(t.materialDireto),
            cevPerc: num((t.contexto as { cevPerc?: unknown } | null)?.cevPerc) || cev,
          },
          cfg,
        ),
      }))
    return { itemId: i.id, sequencia: i.sequencia, ...r, tiragens: linhas }
  })
  return { config: cfg, totais: somarReformaOrcamento(resultado), itens: resultado, calculadoEm: new Date().toISOString() }
}

/** Recalcula e grava a reforma do orçamento (chamado em toda reconsolidação). Falha não derruba a gravação. */
export async function atualizarReformaDoOrcamento(orcamentoId: string, empresaId: string, db: Db = prisma, cfg?: ConfigReformaOrcamento | null) {
  try {
    const r = await calcularReformaDoOrcamento(orcamentoId, empresaId, db, cfg)
    await db.orcamentoGrafico.updateMany({
      where: { id: orcamentoId, empresaId },
      data: { reformaTributaria: r ? (r as unknown as Prisma.InputJsonValue) : Prisma.DbNull },
    })
    return r
  } catch {
    return null
  }
}

/** Reaplica a reforma em todos os orçamentos em aberto da empresa (ex.: depois de mudar a configuração). */
export async function reaplicarReformaNosOrcamentosAbertos(empresaId: string) {
  const cfg = await configReformaOrcamento(empresaId)
  const abertos = await prisma.orcamentoGrafico.findMany({
    where: { empresaId, status: { in: STATUS_ORCAMENTO_ABERTO } },
    select: { id: true },
  })
  for (const o of abertos) await atualizarReformaDoOrcamento(o.id, empresaId, prisma, cfg)
  return { orcamentos: abertos.length, aplicada: !!cfg }
}

/**
 * Valor por item para o pedido de venda: com a reforma aplicada, o pedido recebe o valor SEM o IBS/CBS
 * (a NF-e acrescenta o tributo por fora, vNFTot), já sem o PIS/Cofins e com o crédito dos materiais.
 */
export function valorDoItemParaPedido(reforma: unknown, itemId: string, valorItem: number): number {
  const r = reforma as ReformaOrcamentoGravada | null
  const it = r?.itens?.find((i) => i.itemId === itemId)
  return it?.aplicado ? it.valorSemTributo : valorItem
}
