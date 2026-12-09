/**
 * Dados reais da proposta comercial a partir dos ITENS do orçamento (hierarquia
 * Orçamento → Item → Plano), no formato da proposta ao cliente:
 *  - 1 item: bloco Produto/Descrição/Formato/Especificações/Acabamentos + tabela por tiragem;
 *  - vários itens: uma linha por tiragem com a descrição completa do item e o nº do cálculo.
 * Também resolve quem envia a proposta ao cliente (representante ou empresa) a partir
 * da solicitação do Portal do Representante / Pedido-Proposta de origem.
 * Somente leitura; empresaId explícito em todas as consultas.
 */
import { prisma } from '../../lib/prisma'

export type QuemEnvia = 'REPRESENTANTE' | 'EMPRESA'

export interface TiragemProposta { quantidade: number; precoUnitario: number; precoTotal: number }

export interface ItemProposta {
  sequencia: number
  produto: string | null
  descricao: string | null
  formatoFinal: string | null
  especificacoes: string | null
  acabamentos: string[]
  calculo: number | null
  /** Descrição numa linha (tabela de vários itens). */
  descricaoCompleta: string
  tiragens: TiragemProposta[]
}

export interface DadosPropostaItens {
  itens: ItemProposta[]
  /** Soma do primeiro preço de cada item (para o total do PDF padrão). */
  valorTotal: number | null
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

const txt = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

function lista(json: unknown): Array<Record<string, unknown>> {
  return Array.isArray(json) ? json.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []
}

export function fmtMedida(n: number): string {
  const r = Math.round(n * 10) / 10
  return Number.isInteger(r) ? String(r) : String(r).replace('.', ',')
}

/** "290 x 1 x 300 mm" a partir das medidas do item (comprimento, largura, altura). */
export function formatoDoItem(item: {
  comprimentoMm?: unknown; larguraMm?: unknown; alturaMm?: unknown
  formatoFinalLarguraMm?: unknown; formatoFinalAlturaMm?: unknown
}): string | null {
  const ff = [num(item.formatoFinalLarguraMm), num(item.formatoFinalAlturaMm)].filter((x): x is number => x != null && x > 0)
  const partes = [num(item.comprimentoMm), num(item.larguraMm), num(item.alturaMm)].filter((x): x is number => x != null && x > 0)
  const usar = partes.length ? partes : ff
  return usar.length ? `${usar.map(fmtMedida).join('x')} mm` : null
}

/** "4x0 cores" (frente x verso) quando as cores dizem o lado; senão "N cores". */
export function coresDoItem(numCores: unknown, cores: unknown): string | null {
  const cs = lista(cores)
  const n = num(numCores) ?? cs.length
  if (!n || n <= 0) return null
  const verso = cs.filter((c) => /verso|costa/i.test(String(c.lado ?? c.face ?? ''))).length
  if (verso > 0 && verso < n) return `${n - verso}x${verso} cores`
  return `${n}x0 cores`
}

/** Uma linha de descrição no padrão da proposta ao cliente. Função pura. */
export function descricaoCompleta(i: Omit<ItemProposta, 'descricaoCompleta' | 'tiragens' | 'sequencia'>): string {
  const partes: string[] = []
  const titulo = [i.produto, i.descricao].filter(Boolean).join(' ')
  if (titulo) partes.push(titulo)
  if (i.formatoFinal) partes.push(`Form. ${i.formatoFinal}`)
  if (i.especificacoes) partes.push(i.especificacoes)
  if (i.acabamentos.length) partes.push(i.acabamentos.join(', '))
  let s = partes.join(', ')
  if (i.calculo) s += ` - Cálculo ${i.calculo.toLocaleString('pt-BR')}`
  return s || 'Item'
}

export async function montarItensProposta(empresaId: string, orcamentoId: string): Promise<DadosPropostaItens> {
  const itens = await prisma.itemOrcamentoGrafico.findMany({
    where: { orcamentoId, empresaId },
    orderBy: { sequencia: 'asc' },
    select: {
      id: true, sequencia: true, descricao: true, quantidade: true, valorTotal: true,
      tipoEmbalagemId: true, produtoGraficoId: true, calculoGraficoId: true, calculoGraficoOrigemId: true,
      papelDescricao: true, gramatura: true, numCores: true, cores: true, acabamentosRicos: true,
      comprimentoMm: true, larguraMm: true, alturaMm: true, formatoFinalLarguraMm: true, formatoFinalAlturaMm: true,
      tiragens: { where: { empresaId }, orderBy: { ordem: 'asc' }, select: { quantidade: true, valorTotal: true } },
      planos: {
        orderBy: { sequencia: 'asc' },
        select: { nome: true, suporteId: true, gramatura: true, numCores: true, cores: true, acabamentosRicos: true },
      },
    },
  })
  if (itens.length === 0) return { itens: [], valorTotal: null }

  const unicos = (xs: Array<string | null | undefined>) => [...new Set(xs.filter((x): x is string => !!x))]
  const idsCalc = unicos(itens.flatMap((i) => [i.calculoGraficoId, i.calculoGraficoOrigemId]))
  const idsEmb = unicos(itens.map((i) => i.tipoEmbalagemId))
  const idsProd = unicos(itens.map((i) => i.produtoGraficoId))
  const idsSup = unicos(itens.flatMap((i) => i.planos.map((p) => p.suporteId)))
  const idsAcab = unicos(itens.flatMap((i) => [
    ...lista(i.acabamentosRicos), ...i.planos.flatMap((p) => lista(p.acabamentosRicos)),
  ].map((a) => txt(a.acabamentoId))))

  const [calcs, embs, prods, sups, acabs] = await Promise.all([
    idsCalc.length ? prisma.calculoGrafico.findMany({ where: { empresaId, id: { in: idsCalc } }, select: { id: true, numero: true, numeroCalcgraf: true } }) : [],
    idsEmb.length ? prisma.tipoEmbalagem.findMany({ where: { empresaId, id: { in: idsEmb } }, select: { id: true, descricao: true } }) : [],
    idsProd.length ? prisma.produtoGrafico.findMany({ where: { empresaId, id: { in: idsProd } }, select: { id: true, nome: true } }) : [],
    idsSup.length ? prisma.suporteGrafico.findMany({ where: { empresaId, id: { in: idsSup } }, select: { id: true, descricao: true } }) : [],
    idsAcab.length ? prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: idsAcab } }, select: { id: true, nome: true } }) : [],
  ])
  const mCalc = new Map(calcs.map((c) => [c.id, c.numeroCalcgraf ?? c.numero ?? null]))
  const mEmb = new Map(embs.map((e) => [e.id, e.descricao]))
  const mProd = new Map(prods.map((p) => [p.id, p.nome]))
  const mSup = new Map(sups.map((s) => [s.id, s.descricao]))
  const mAcab = new Map(acabs.map((a) => [a.id, a.nome]))

  const nomesAcab = (xs: Array<Record<string, unknown>>) =>
    xs.map((a) => txt(a.nome) ?? (txt(a.acabamentoId) ? mAcab.get(String(a.acabamentoId)) ?? null : null))
      .filter((x): x is string => !!x)

  const resultado: ItemProposta[] = itens.map((i) => {
    const produto = (i.produtoGraficoId ? mProd.get(i.produtoGraficoId) : null) ?? mEmb.get(i.tipoEmbalagemId) ?? null
    const tipo = mEmb.get(i.tipoEmbalagemId) ?? produto ?? ''
    const gram = num(i.gramatura)
    // Plano único: suporte/cores/acabamentos do próprio item. Multi-plano: um trecho por plano.
    let especificacoes: string | null
    if (i.planos.length > 1) {
      especificacoes = i.planos.map((p) => {
        const sup = p.suporteId ? mSup.get(p.suporteId) : null
        const g = num(p.gramatura)
        const c = coresDoItem(p.numCores, p.cores)
        return [`${p.nome}${sup ? ` em ${sup}` : ''}${g ? ` ${fmtMedida(g)} g/m2` : ''}`, c].filter(Boolean).join(', ')
      }).join(', ')
    } else {
      const sup = txt(i.papelDescricao) ?? (i.planos[0]?.suporteId ? mSup.get(i.planos[0].suporteId) ?? null : null)
      const c = coresDoItem(i.numCores, i.cores)
      especificacoes = [sup ? `${tipo} em ${sup}${gram ? ` ${fmtMedida(gram)} g/m2` : ''}` : null, c].filter(Boolean).join(', ') || null
    }
    const acabamentos = [...new Set([...nomesAcab(lista(i.acabamentosRicos)), ...i.planos.flatMap((p) => nomesAcab(lista(p.acabamentosRicos)))])]
    const calculo = (i.calculoGraficoId ? mCalc.get(i.calculoGraficoId) : null) ?? (i.calculoGraficoOrigemId ? mCalc.get(i.calculoGraficoOrigemId) : null) ?? null

    const linhas = i.tiragens.length
      ? i.tiragens.map((t) => ({ quantidade: t.quantidade, total: num(t.valorTotal) ?? 0 }))
      : [{ quantidade: i.quantidade, total: num(i.valorTotal) ?? 0 }]
    const tiragens = linhas
      .filter((l) => l.quantidade > 0)
      .map((l) => ({ quantidade: l.quantidade, precoTotal: l.total, precoUnitario: l.quantidade > 0 ? l.total / l.quantidade : 0 }))

    const base = { produto, descricao: txt(i.descricao), formatoFinal: formatoDoItem(i), especificacoes, acabamentos, calculo }
    return { sequencia: i.sequencia, ...base, descricaoCompleta: descricaoCompleta(base), tiragens }
  })

  const valorTotal = resultado.reduce((s, it) => s + (it.tiragens[0]?.precoTotal ?? 0), 0)
  return { itens: resultado, valorTotal: valorTotal > 0 ? valorTotal : null }
}

/**
 * Campos do PDF vindos dos itens (sobrepõem os do cabeçalho antigo do orçamento, que
 * ficam vazios em orçamento com itens). Sem itens → objeto vazio (layout antigo intacto).
 */
export function camposPdfDosItens(dados: DadosPropostaItens, orc: { prazoPagamento?: string | null }) {
  const extras: Record<string, unknown> = {}
  if (orc.prazoPagamento) extras.condicaoPagamento = orc.prazoPagamento
  const itens = dados.itens.filter((i) => i.tiragens.length > 0)
  if (itens.length === 0) return extras

  if (itens.length === 1) {
    const it = itens[0]
    const primeira = it.tiragens[0]
    return {
      ...extras,
      tipoEmbalagem: it.produto ?? undefined,
      descricao: it.descricao,
      formatoFinal: it.formatoFinal,
      especificacoes: it.especificacoes,
      acabamentos: it.acabamentos.map((tipo) => ({ tipo })),
      numeroCalcgraf: it.calculo,
      variacoes: it.tiragens,
      itens: null,
      quantidade: primeira.quantidade,
      precoUnitario: primeira.precoUnitario,
      precoVenda: primeira.precoTotal,
    }
  }

  const linhas = itens.flatMap((it) =>
    it.tiragens.map((t) => ({ descricao: it.descricaoCompleta, quantidade: t.quantidade, precoUnitario: t.precoUnitario, precoTotal: t.precoTotal })))
  return {
    ...extras,
    itens: linhas,
    variacoes: linhas.map((l) => ({ quantidade: l.quantidade, precoUnitario: l.precoUnitario, precoTotal: l.precoTotal })),
    numeroCalcgraf: null,
    precoVenda: dados.valorTotal,
  }
}

export interface EnvioProposta {
  quemEnvia: QuemEnvia | null
  /** De onde veio a definição (solicitação do portal / pedido-proposta). */
  origem: 'SOLICITACAO' | 'PEDIDO_PROPOSTA' | null
  solicitacaoId: string | null
  pedidoPropostaId: string | null
  representante: { nome: string; email: string | null } | null
  clienteEmail: string | null
}

const normQuem = (v: unknown): QuemEnvia | null => (v === 'REPRESENTANTE' || v === 'EMPRESA' ? v : null)

/** Quem envia a proposta ao cliente e os e-mails de cada destino. */
export async function resolverEnvioProposta(empresaId: string, orcamentoId: string): Promise<EnvioProposta> {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: { id: true, clienteId: true, vendedorId: true, pedidoPropostaId: true },
  })
  if (!orc) throw Object.assign(new Error('Orçamento não encontrado'), { statusCode: 404 })

  const [sol, ped, cliente] = await Promise.all([
    prisma.solicitacaoOrcamentoRep.findFirst({
      where: { empresaId, orcamentoGraficoId: orcamentoId },
      orderBy: { criadoEm: 'desc' },
      select: { id: true, quemEnviaProposta: true, vendedorId: true, representanteId: true },
    }),
    prisma.pedidoProposta.findFirst({
      where: { empresaId, OR: [{ orcamentoGraficoId: orcamentoId }, ...(orc.pedidoPropostaId ? [{ id: orc.pedidoPropostaId }] : [])] },
      orderBy: { criadoEm: 'desc' },
      select: { id: true, quemEnviaProposta: true, vendedorId: true, representanteId: true },
    }),
    orc.clienteId ? prisma.cliente.findFirst({ where: { id: orc.clienteId, empresaId }, select: { email: true } }) : null,
  ])

  const quemPed = normQuem(ped?.quemEnviaProposta)
  const quemSol = normQuem(sol?.quemEnviaProposta)
  const quemEnvia = quemPed ?? quemSol
  const origem = quemPed ? 'PEDIDO_PROPOSTA' : quemSol ? 'SOLICITACAO' : null

  const vendedorId = sol?.vendedorId ?? ped?.vendedorId ?? orc.vendedorId ?? null
  const representanteId = sol?.representanteId ?? ped?.representanteId ?? null
  let representante: EnvioProposta['representante'] = null
  if (vendedorId || representanteId) {
    const [vend, cred] = await Promise.all([
      vendedorId ? prisma.vendedor.findFirst({ where: { id: vendedorId, empresaId }, select: { nome: true } }) : null,
      prisma.representanteCredencial.findFirst({
        where: { empresaId, ...(representanteId ? { id: representanteId } : { vendedorId: vendedorId! }) },
        select: { email: true },
      }),
    ])
    if (vend || cred) representante = { nome: vend?.nome ?? 'Representante', email: cred?.email ?? null }
  }

  return {
    quemEnvia,
    origem,
    solicitacaoId: sol?.id ?? null,
    pedidoPropostaId: ped?.id ?? null,
    representante,
    clienteEmail: cliente?.email ?? null,
  }
}
