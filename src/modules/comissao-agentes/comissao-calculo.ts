/**
 * Motor PURO de comissão de agentes (sem banco).
 *
 * Dado o estado de uma venda (pedido aprovado, NF-e, entrega, títulos e devoluções) e a regra de
 * pagamento congelada no pedido, devolve quanto de comissão está LIBERADO em cada evento (`chave`).
 * A reconciliação compara esse alvo com o que já foi lançado e grava só a diferença (liberação
 * ou estorno), o que torna o processo idempotente: rodar de novo não duplica nada.
 */

export type MomentoComissao =
  | 'PEDIDO_APROVADO'
  | 'FATURAMENTO'
  | 'ENTREGA'
  | 'LIQUIDACAO_PARCELA'
  | 'LIQUIDACAO_TOTAL'

export const MOMENTOS_COMISSAO: Record<MomentoComissao, string> = {
  PEDIDO_APROVADO: 'Na aprovação do pedido',
  FATURAMENTO: 'No faturamento (NF-e autorizada)',
  ENTREGA: 'Na entrega',
  LIQUIDACAO_PARCELA: 'Na liquidação, proporcional a cada parcela recebida',
  LIQUIDACAO_TOTAL: 'Na liquidação total (todas as parcelas recebidas)',
}

export interface RegraComissao {
  momento: MomentoComissao
  /** % da comissão liberado já no faturamento; o restante segue o momento. */
  percentualAntecipado: number
  incluiIpi: boolean
  incluiIcmsSt: boolean
  incluiFrete: boolean
  incluiSeguroOutras: boolean
  descontaDesconto: boolean
  incluiJurosRecebidos: boolean
  estornaDevolucao: boolean
  diasPagamento: number
}

/** Padrão quando a empresa não cadastrou regra: liquidação proporcional por parcela. */
export const REGRA_PADRAO: RegraComissao = {
  momento: 'LIQUIDACAO_PARCELA',
  percentualAntecipado: 0,
  incluiIpi: false,
  incluiIcmsSt: false,
  incluiFrete: false,
  incluiSeguroOutras: false,
  descontaDesconto: true,
  incluiJurosRecebidos: false,
  estornaDevolucao: true,
  diasPagamento: 10,
}

export interface TotaisVenda {
  valorProdutos: number
  valorDesconto: number
  valorFrete: number
  valorSeguro: number
  valorOutras: number
  valorIpi: number
  valorIcmsSt: number
}

export interface TituloVenda {
  id: string
  parcela: number
  valor: number
  status: string // ABERTA | RECEBIDA | CANCELADA ...
  valorRecebido: number | null
  juros: number | null
  multa: number | null
  dataRecebimento: Date | null
}

export interface EstadoVenda {
  /** Pedido aprovado/confirmado e não cancelado. */
  pedidoAtivo: boolean
  dataPedido: Date
  /** Totais do pedido (base enquanto não há NF-e). */
  totaisPedido: TotaisVenda
  /** NF-e autorizada e não cancelada. Null = ainda não faturado (ou cancelado). */
  faturamento: { data: Date; totais: TotaisVenda } | null
  entrega: { data: Date } | null
  titulos: TituloVenda[]
  /** Valor de mercadoria devolvida (devoluções processadas). */
  valorDevolvido: number
}

export interface AlvoComissao {
  chave: string
  descricao: string
  base: number
  valor: number
  data: Date
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

export function baseComissionavel(t: TotaisVenda, regra: RegraComissao): number {
  let b = t.valorProdutos
  if (regra.descontaDesconto) b -= t.valorDesconto
  if (regra.incluiIpi) b += t.valorIpi
  if (regra.incluiIcmsSt) b += t.valorIcmsSt
  if (regra.incluiFrete) b += t.valorFrete
  if (regra.incluiSeguroOutras) b += t.valorSeguro + t.valorOutras
  return Math.max(0, r2(b))
}

/** Fração de mercadoria que continua vendida depois das devoluções (0..1). */
export function fatorDevolucao(valorProdutos: number, valorDevolvido: number, regra: RegraComissao): number {
  if (!regra.estornaDevolucao || valorDevolvido <= 0 || valorProdutos <= 0) return 1
  return Math.max(0, Math.min(1, 1 - valorDevolvido / valorProdutos))
}

/** Valor do título que conta como recebido para a comissão (sem juros/multa, salvo configuração). */
function recebidoDoTitulo(t: TituloVenda, regra: RegraComissao): number {
  if (t.status !== 'RECEBIDA' && t.status !== 'PAGA') return 0
  const recebido = t.valorRecebido ?? t.valor
  if (regra.incluiJurosRecebidos) return Math.max(0, recebido)
  return Math.max(0, recebido - (t.juros ?? 0) - (t.multa ?? 0))
}

/**
 * Comissão liberada por evento, para um agente com `percentual` sobre a venda.
 * Venda cancelada (pedido inativo e sem NF-e) → nenhum alvo (tudo que foi lançado será estornado).
 */
export function alvosComissao(estado: EstadoVenda, regra: RegraComissao, percentual: number): AlvoComissao[] {
  if (percentual <= 0) return []
  const p = percentual / 100
  const alvos: AlvoComissao[] = []

  if (regra.momento === 'PEDIDO_APROVADO') {
    if (!estado.pedidoAtivo) return []
    const totais = estado.faturamento?.totais ?? estado.totaisPedido
    const base = r2(baseComissionavel(totais, regra) * fatorDevolucao(totais.valorProdutos, estado.valorDevolvido, regra))
    return [{ chave: 'PEDIDO', descricao: 'Comissão na aprovação do pedido', base, valor: r2(base * p), data: estado.dataPedido }]
  }

  const fat = estado.faturamento
  if (!fat) return []
  const base = r2(baseComissionavel(fat.totais, regra) * fatorDevolucao(fat.totais.valorProdutos, estado.valorDevolvido, regra))
  const total = r2(base * p)

  if (regra.momento === 'FATURAMENTO') {
    return [{ chave: 'FAT', descricao: 'Comissão no faturamento', base, valor: total, data: fat.data }]
  }

  const antecipado = Math.max(0, Math.min(100, regra.percentualAntecipado)) / 100
  if (antecipado > 0) {
    alvos.push({ chave: 'FAT', descricao: `Antecipação de ${regra.percentualAntecipado}% no faturamento`, base, valor: r2(total * antecipado), data: fat.data })
  }
  const restante = r2(total * (1 - antecipado))
  const baseRestante = r2(base * (1 - antecipado))

  if (regra.momento === 'ENTREGA') {
    if (estado.entrega) alvos.push({ chave: 'ENT', descricao: 'Comissão na entrega', base: baseRestante, valor: restante, data: estado.entrega.data })
    return alvos
  }

  const titulos = estado.titulos.filter((t) => t.status !== 'CANCELADA')
  const somaTitulos = titulos.reduce((s, t) => s + t.valor, 0)

  // Venda faturada sem títulos (ex.: à vista sem duplicata) → libera como no faturamento.
  if (titulos.length === 0 || somaTitulos <= 0) {
    alvos.push({ chave: 'LIQ', descricao: 'Comissão (venda sem títulos a receber)', base: baseRestante, valor: restante, data: fat.data })
    return alvos
  }

  if (regra.momento === 'LIQUIDACAO_TOTAL') {
    const todos = titulos.every((t) => t.status === 'RECEBIDA' || t.status === 'PAGA')
    if (todos) {
      const data = titulos.reduce<Date>((d, t) => (t.dataRecebimento && t.dataRecebimento > d ? t.dataRecebimento : d), fat.data)
      alvos.push({ chave: 'LIQ', descricao: 'Comissão na liquidação total', base: baseRestante, valor: restante, data })
    }
    return alvos
  }

  // LIQUIDACAO_PARCELA: cada parcela recebida libera a sua fração.
  for (const t of titulos) {
    const recebido = recebidoDoTitulo(t, regra)
    if (recebido <= 0) continue
    const fracao = recebido / somaTitulos
    alvos.push({
      chave: `PARC:${t.id}`,
      descricao: `Comissão da parcela ${t.parcela} recebida`,
      base: r2(baseRestante * fracao),
      valor: r2(restante * fracao),
      data: t.dataRecebimento ?? fat.data,
    })
  }
  return alvos
}

export interface LancamentoExistente {
  chave: string
  valor: number
}

export interface Delta {
  chave: string
  tipo: 'LIBERACAO' | 'ESTORNO'
  descricao: string
  base: number
  valor: number
  data: Date
}

/** Diferença entre o alvo e o que já foi lançado, por chave (só o que muda ≥ R$ 0,01). */
export function deltasComissao(alvos: AlvoComissao[], existentes: LancamentoExistente[], hoje: Date): Delta[] {
  const lancado = new Map<string, number>()
  for (const e of existentes) lancado.set(e.chave, r2((lancado.get(e.chave) ?? 0) + e.valor))
  const alvoPorChave = new Map(alvos.map((a) => [a.chave, a]))
  const chaves = new Set([...lancado.keys(), ...alvoPorChave.keys()])
  const deltas: Delta[] = []
  for (const chave of chaves) {
    const alvo = alvoPorChave.get(chave)
    const diff = r2((alvo?.valor ?? 0) - (lancado.get(chave) ?? 0))
    if (Math.abs(diff) < 0.01) continue
    if (diff > 0) {
      deltas.push({ chave, tipo: 'LIBERACAO', descricao: alvo!.descricao, base: alvo!.base, valor: diff, data: alvo!.data })
    } else {
      deltas.push({
        chave,
        tipo: 'ESTORNO',
        descricao: alvo ? `Ajuste: ${alvo.descricao}` : 'Estorno (cancelamento, estorno de baixa ou devolução)',
        base: alvo?.base ?? 0,
        valor: diff,
        data: hoje,
      })
    }
  }
  return deltas
}

/** Percentual total dos agentes (entra no CEV do orçamento como "comissões"). */
export function somaPercentuais(agentes: Array<{ percentual: number }>): number {
  return Math.round(agentes.reduce((s, a) => s + (Number(a.percentual) || 0), 0) * 10000) / 10000
}
