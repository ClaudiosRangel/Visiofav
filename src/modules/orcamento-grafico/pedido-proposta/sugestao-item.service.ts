/**
 * Sugestão do primeiro item do orçamento a partir do Pedido/Proposta que o originou.
 *
 * Quando o orçamento nasce de um pedido do representante, o item novo já abre com o que o
 * representante informou: descrição, tiragens, medidas (C x L x A, mm), cores (NxM), papel
 * (cartão + gramatura, só quando casa com um único preço de papel cadastrado), acabamentos
 * escolhidos e a sigla do produto (repetição). Nada é gravado aqui: o usuário confere e salva.
 */
import { prisma } from '../../../lib/prisma'

export interface SugestaoItemPedido {
  pedidoPropostaNumero: number
  descricao: string | null
  tiragens: number[]
  comprimentoMm: number | null
  larguraMm: number | null
  alturaMm: number | null
  /** Cores no formato `NxM` (frente x verso), quando o pedido informa. */
  cores: string | null
  papel: {
    papelId: string
    papelDescricao: string
    gramatura: number
    precoKg: number
    suporteId: string | null
  } | null
  /** Texto do cartão do pedido (exibido quando o papel não foi identificado). */
  cartaoTexto: string | null
  gramaturaTexto: number | null
  acabamentos: Array<{ acabamentoId: string; nome: string; naturezaCusto: string }>
  siglaAcabado: string | null
}

/** Números positivos de um texto ("10 x 10 x 5", "1.000, 2.000"). Ponto = milhar quando `milhar`. */
function numerosDoTexto(texto: string | null | undefined, milhar: boolean): number[] {
  if (!texto) return []
  const limpo = milhar ? texto.replace(/(\d)\.(?=\d{3}(\D|$))/g, '$1') : texto
  return (limpo.match(/\d+(?:[.,]\d+)?/g) ?? [])
    .map((n) => Number(n.replace(',', '.')))
    .filter((n) => Number.isFinite(n) && n > 0)
}

/** Tiragens do pedido: `tiragensTexto` (várias) ou a quantidade. Inteiras, sem repetição, crescentes. */
export function tiragensDoPedido(tiragensTexto: string | null | undefined, quantidade: number | null | undefined): number[] {
  const lista = numerosDoTexto(tiragensTexto, true).map((n) => Math.trunc(n)).filter((n) => n >= 1)
  const base = lista.length ? lista : quantidade && quantidade > 0 ? [Math.trunc(quantidade)] : []
  return Array.from(new Set(base)).sort((a, b) => a - b).slice(0, 20)
}

/** Cores `NxM` a partir do texto de variações/cores do pedido ("4x0", "4 X 1 + verniz"). */
export function coresDoPedido(texto: string | null | undefined): string | null {
  const m = texto?.match(/(\d{1,2})\s*[x×X]\s*(\d{1,2})/)
  if (!m) return null
  const n = Number(m[1])
  const v = Number(m[2])
  return n <= 12 && v <= 12 ? `${n}x${v}` : null
}

export function gramaturaDoPedido(texto: string | null | undefined): number | null {
  const n = numerosDoTexto(texto, false)[0]
  return n && n > 0 ? n : null
}

export async function sugestaoItemDoPedidoProposta(
  empresaId: string,
  pedidoPropostaId: string,
): Promise<SugestaoItemPedido | null> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoPropostaId, empresaId },
    select: {
      numero: true,
      produtoNome: true,
      tipoEmbalagem: true,
      quantidade: true,
      tiragensTexto: true,
      medidasTexto: true,
      variacoesArte: true,
      cartao: true,
      gramatura: true,
      acabamentosSelecionados: true,
      produtoId: true,
    },
  })
  if (!p) return null

  const medidas = numerosDoTexto(p.medidasTexto, false)
  const gramatura = gramaturaDoPedido(p.gramatura)
  const cartao = p.cartao?.trim() || null

  // Papel: só quando o cartão + gramatura casam com UM preço de papel ativo da empresa.
  let papel: SugestaoItemPedido['papel'] = null
  if (cartao && gramatura) {
    const candidatos = await prisma.precoMateriaPrima.findMany({
      where: {
        empresaId,
        tipo: 'PAPEL',
        status: true,
        gramatura,
        descricao: { contains: cartao, mode: 'insensitive' },
      },
      select: { id: true, descricao: true, gramatura: true, precoUnitario: true, suporteId: true },
      take: 2,
    })
    if (candidatos.length === 1) {
      const c = candidatos[0]
      papel = {
        papelId: c.id,
        papelDescricao: c.descricao,
        gramatura: Number(c.gramatura ?? gramatura),
        precoKg: Number(c.precoUnitario),
        suporteId: c.suporteId ?? null,
      }
    }
  }

  // Acabamentos escolhidos no pedido (só os que existem no cadastro da empresa).
  const brutos = Array.isArray(p.acabamentosSelecionados) ? (p.acabamentosSelecionados as Array<Record<string, unknown>>) : []
  const ids = Array.from(new Set(brutos.map((a) => (typeof a?.acabamentoId === 'string' ? a.acabamentoId : null)).filter((v): v is string => !!v)))
  const acabamentos = ids.length
    ? (
        await prisma.acabamentoGrafico.findMany({
          where: { empresaId, id: { in: ids } },
          select: { id: true, nome: true, naturezaCusto: true },
        })
      ).map((a) => ({ acabamentoId: a.id, nome: a.nome, naturezaCusto: a.naturezaCusto }))
    : []

  // Sigla: na repetição o pedido aponta o produto acabado; o código dele é a sigla.
  let siglaAcabado: string | null = null
  if (p.produtoId) {
    const prod = await prisma.produto.findFirst({ where: { id: p.produtoId, empresaId }, select: { codigo: true } })
    siglaAcabado = prod?.codigo?.trim() || null
  }

  const descricao = p.produtoNome?.trim() || p.tipoEmbalagem?.trim() || null
  return {
    pedidoPropostaNumero: p.numero,
    descricao: descricao ? descricao.slice(0, 200) : null,
    tiragens: tiragensDoPedido(p.tiragensTexto, p.quantidade),
    comprimentoMm: medidas[0] ?? null,
    larguraMm: medidas[1] ?? null,
    alturaMm: medidas[2] ?? null,
    cores: coresDoPedido(p.variacoesArte),
    papel,
    cartaoTexto: cartao,
    gramaturaTexto: gramatura,
    acabamentos,
    siglaAcabado,
  }
}
