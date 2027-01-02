/**
 * Dados de programação da OP por item de orçamento (acesso ao banco).
 * empresaId EXPLÍCITO em toda query (o prismaScoped não isola SUPER_ADMIN).
 */
import { itensDeVariacaoDoPedido } from '../variacao-producao/variacao-producao.service'
import { normalizarEntregas } from '../../orcamento-grafico/pedido-proposta/entrega-pedido'
import { prisma } from '../../../lib/prisma'
import { calcularSaldo } from '../analise-producao/verificacao-estoque.service'
import { operacaoDoPedido } from '../../orcamento-grafico/fluxo-operacao/fluxo-operacao.motor'
import {
  DadosOpError, PASTAS, type Pasta, avisosNaoBloqueantes, chaveAcabamento, normalizarDados, normalizarObsAcabamentos, pendenciasBloqueantes, sugerirCartao,
  type DadosOp, type DadosOpEntrada, type SugestaoCartao, type TipoOp,
} from './dados-op.motor'

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function diaIso(d: Date | null | undefined): string | null {
  return d ? d.toISOString().slice(0, 10) : null
}

/** Linha do banco → DadosOp. */
export function linhaParaDados(r: {
  prioridade: string; dataEntrega: Date | null; entregas: unknown; tipoOp: string | null; facaSituacao: string
  numeroMatriz: string | null; cartaoSituacao: string; cartaoDescricao: string | null
  cartaoKgEstoque: unknown; cartaoKgEncomendado: unknown; cartaoOrigem: string; excedentePerc: unknown
  opReserva: boolean; tipoColagem: string | null; pasta?: string | null; observacoes: string | null
  obsImpressao?: string | null; obsAcabamentos?: string | null; obsMateriais?: string | null; obsPorAcabamento?: unknown; obsPorMaterial?: unknown
}): DadosOp {
  const entregas = Array.isArray(r.entregas)
    ? (r.entregas as Array<{ data?: string; quantidade?: number }>)
        .filter((x) => typeof x?.data === 'string' && Number(x?.quantidade) > 0)
        .map((x) => ({ data: x.data as string, quantidade: Number(x.quantidade) }))
    : []
  return {
    prioridade: r.prioridade as DadosOp['prioridade'],
    dataEntrega: diaIso(r.dataEntrega),
    entregas,
    tipoOp: (r.tipoOp as TipoOp | null) ?? null,
    facaSituacao: r.facaSituacao as DadosOp['facaSituacao'],
    numeroMatriz: r.numeroMatriz,
    cartaoSituacao: r.cartaoSituacao as DadosOp['cartaoSituacao'],
    cartaoDescricao: r.cartaoDescricao,
    cartaoKgEstoque: num(r.cartaoKgEstoque),
    cartaoKgEncomendado: num(r.cartaoKgEncomendado),
    cartaoOrigem: r.cartaoOrigem === 'WMS' ? 'WMS' : 'MANUAL',
    excedentePerc: num(r.excedentePerc),
    opReserva: r.opReserva,
    tipoColagem: r.tipoColagem,
    pasta: (PASTAS as readonly string[]).includes(String(r.pasta)) ? (r.pasta as Pasta) : null,
    observacoes: r.observacoes,
    obsImpressao: r.obsImpressao ?? null,
    obsAcabamentos: r.obsAcabamentos ?? null,
    obsMateriais: r.obsMateriais ?? null,
    obsPorAcabamento: normalizarObsAcabamentos(Array.isArray(r.obsPorAcabamento) ? (r.obsPorAcabamento as never) : []),
    obsPorMaterial: normalizarObsAcabamentos(Array.isArray(r.obsPorMaterial) ? (r.obsPorMaterial as never) : []),
  }
}

/** Dados salvos do item (ou null). Usado pela emissão da OP. */
export async function carregarDadosParaEmissao(empresaId: string, itemId: string): Promise<DadosOp | null> {
  const r = await prisma.dadosProgramacaoOp.findFirst({ where: { empresaId, orcamentoItemId: itemId } })
  return r ? linhaParaDados(r as never) : null
}

async function carregarItem(empresaId: string, itemId: string) {
  const item = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: itemId, empresaId },
    select: {
      id: true, sequencia: true, descricao: true, quantidade: true, papelId: true, suporteProducaoId: true,
      suporteId: true, resultadoCalculo: true, orcamentoId: true,
      orcamento: { select: { id: true, numero: true, clienteNome: true } },
    },
  })
  if (!item) throw new DadosOpError(404, 'Item de orçamento não encontrado.', 'NAO_ENCONTRADO')
  return item
}

function pesoPapelKg(resultado: unknown): number | null {
  const kg = (resultado as { papel?: { pesoKg?: unknown } } | null)?.papel?.pesoKg
  const n = num(kg)
  return n != null && n > 0 ? n : null
}

const PADRAO: DadosOp = {
  prioridade: 'NORMAL', dataEntrega: null, entregas: [], tipoOp: null, facaSituacao: 'NAO_INFORMADA', numeroMatriz: null,
  cartaoSituacao: 'NAO_INFORMADO', cartaoDescricao: null, cartaoKgEstoque: null, cartaoKgEncomendado: null,
  cartaoOrigem: 'MANUAL', excedentePerc: null, opReserva: false, tipoColagem: null, pasta: null, observacoes: null,
  obsImpressao: null, obsAcabamentos: null, obsMateriais: null, obsPorAcabamento: [], obsPorMaterial: [],
}

const TIPO_POR_OPERACAO: Record<string, TipoOp> = { NOVO: 'NOVO', REPETICAO: 'REPETICAO', ALTERACAO: 'ALTERACAO', MOSTRUARIO: 'PILOTO' }

export interface VisaoDadosOp {
  item: { id: string; sequencia: number; descricao: string | null; quantidade: number; orcamentoNumero: number | null; clienteNome: string | null }
  dados: DadosOp
  salvo: boolean
  pendencias: string[]
  avisos: string[]
  /** Sugestões vindas do pedido/orçamento (o operador confere). */
  sugestoes: {
    tipoOp: TipoOp | null
    facaSituacao: DadosOp['facaSituacao'] | null
    numeroMatriz: string | null
    cartaoDescricao: string | null
    necessarioKg: number | null
    /** De onde veio cada dado pré-preenchido (pedido, ficha master, pré-impressão), para o operador conferir. */
    origens: string[]
  }
  op: { id: string; numero: number; status: string } | null
  /** Acabamentos desta OP (ou que a OP vai ter), na ordem da folha, para a observação de cada um. */
  acabamentos: Array<{ chave: string; rotulo: string }>
  /** Texto que o sistema monta para "Observações para impressão" (só com a OP gerada). */
  obsImpressaoAutomatica: string | null
  /** Materiais desta OP (ou que a OP vai ter), na ordem da folha, para a observação de cada um. */
  materiais: Array<{ chave: string; rotulo: string }>
}

type ResAcab = { acabamentosCentros?: { detalhePorEtapa?: Array<{ etapa?: string | null }> } } | null

/** Rótulo como sai na folha: "Acabamento (Plano)". */
function rotuloAcabamento(descricao: string, planoNome: string | null): string {
  const nome = descricao.includes(' / ') ? descricao.split(' / ').slice(1).join(' / ') : descricao
  return planoNome ? `${nome} (${planoNome})` : nome
}

/**
 * Acabamentos da OP: os da OP já gerada (etapas que não são impressão) ou, antes de gerar, os do cálculo do
 * item (mesma descrição que a emissão grava: "<plano> / <acabamento>"). empresaId explícito.
 */
async function acabamentosDoItem(
  empresaId: string,
  item: { id: string; sequencia: number; descricao: string | null; resultadoCalculo: unknown },
  opId: string | null,
): Promise<Array<{ chave: string; rotulo: string }>> {
  const vistos = new Set<string>()
  const out: Array<{ chave: string; rotulo: string }> = []
  const add = (descricao: string, planoNome: string | null) => {
    const chave = chaveAcabamento(descricao)
    if (!chave || vistos.has(chave)) return
    vistos.add(chave)
    out.push({ chave, rotulo: rotuloAcabamento(descricao, planoNome) })
  }
  if (opId) {
    const etapas = await prisma.etapaOrdemProducao.findMany({
      where: { ordemProducaoId: opId, ordemProducao: { empresaId } },
      orderBy: { sequencia: 'asc' },
      select: { descricao: true, plano: { select: { nome: true } }, centroProducao: { select: { tipoProcesso: { select: { codigo: true } } } } },
    })
    for (const e of etapas) {
      const impressao = e.centroProducao?.tipoProcesso?.codigo === 'IMPRESSAO' || /impress/i.test(e.descricao.split(' / ').pop() ?? '')
      if (!impressao) add(e.descricao, e.plano?.nome ?? null)
    }
    if (out.length) return out
  }
  const planos = await prisma.planoCalculoGrafico.findMany({
    where: { empresaId, itemId: item.id }, orderBy: { sequencia: 'asc' }, select: { nome: true, resultadoCalculo: true },
  })
  const fontes = planos.length
    ? planos.map((p) => ({ nome: p.nome, res: p.resultadoCalculo as ResAcab }))
    : [{ nome: item.descricao ?? `Item ${item.sequencia}`, res: item.resultadoCalculo as ResAcab }]
  for (const f of fontes) {
    for (const et of f.res?.acabamentosCentros?.detalhePorEtapa ?? []) {
      add(`${f.nome} / ${et.etapa ?? 'Acabamento'}`.slice(0, 200), planos.length ? f.nome : null)
    }
  }
  return out
}

/** Texto de um campo do JSON da Ficha Master em rascunho (tolerante a ausência). */
function campoFicha(ficha: unknown, chave: string): string | null {
  const v = ficha && typeof ficha === 'object' ? (ficha as Record<string, unknown>)[chave] : null
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/**
 * Pedido/Proposta do item. O item pode ser do orçamento aprovado ou da versão/variação de produção
 * (orçamento de produção, número negativo): nesse caso o pedido vem pelo vínculo da variação.
 */
async function pedidoDoItem(empresaId: string, itemId: string, orcamentoId: string) {
  const select = {
    id: true, orcamentoGraficoId: true, tipoPedido: true, tipoPedidoDerivado: true, exigeAmostra: true, exigeProva: true,
    situacaoArte: true, alteracaoImpressao: true, solicitaAlteracao: true, situacaoFaca: true, numeroMatriz: true,
    matriz: true, dataEntrega: true, entregasProgramadas: true, fichaRascunho: true, cartao: true, gramatura: true,
  } as const
  const direto = await prisma.pedidoProposta.findFirst({ where: { empresaId, orcamentoGraficoId: orcamentoId }, select })
  if (direto) return direto
  const v = await prisma.itemVariacaoProducao.findFirst({ where: { empresaId, itemId }, select: { pedidoPropostaId: true } })
  return v ? prisma.pedidoProposta.findFirst({ where: { empresaId, id: v.pedidoPropostaId }, select }) : null
}

export async function obterDadosOp(empresaId: string, itemId: string): Promise<VisaoDadosOp> {
  const item = await carregarItem(empresaId, itemId)
  const [row, op, pedido, papel] = await Promise.all([
    prisma.dadosProgramacaoOp.findFirst({ where: { empresaId, orcamentoItemId: itemId } }),
    prisma.ordemProducao.findFirst({ where: { empresaId, orcamentoItemId: itemId }, select: { id: true, numero: true, status: true } }),
    pedidoDoItem(empresaId, itemId, item.orcamentoId),
    item.papelId
      ? prisma.precoMateriaPrima.findFirst({ where: { id: item.papelId, empresaId }, select: { descricao: true } })
      : Promise.resolve(null),
  ])
  // Orçamento de produção tem número negativo: mostra o número do orçamento aprovado do pedido.
  let orcamentoNumero = item.orcamento.numero ?? null
  if (orcamentoNumero != null && orcamentoNumero < 0 && pedido?.orcamentoGraficoId) {
    const orig = await prisma.orcamentoGrafico.findFirst({ where: { id: pedido.orcamentoGraficoId, empresaId }, select: { numero: true } })
    orcamentoNumero = orig?.numero ?? Math.abs(orcamentoNumero)
  }
  const entregasPedido = normalizarEntregas(pedido?.entregasProgramadas)
  const faca = pedido?.situacaoFaca
  const tipoSugerido = pedido ? TIPO_POR_OPERACAO[operacaoDoPedido(pedido as never)] ?? null : null
  const facaSugerida = faca === 'NOVA' || faca === 'EXISTENTE' ? faca : null
  const matrizSugerida = pedido?.numeroMatriz?.trim() || pedido?.matriz?.trim() || null
  const cartaoFicha = [campoFicha(pedido?.fichaRascunho, 'cartao'), campoFicha(pedido?.fichaRascunho, 'gramatura')].filter(Boolean).join(' ')
  const cartaoPedido = [pedido?.cartao?.trim(), pedido?.gramatura?.trim()].filter(Boolean).join(' ')
  const cartaoSugerido = papel?.descricao ?? (cartaoFicha || cartaoPedido || null)
  const obsFicha = campoFicha(pedido?.fichaRascunho, 'observacoes')
  const acabFicha = campoFicha(pedido?.fichaRascunho, 'acabamentos')
  const origens: string[] = []
  if (!row && pedido) {
    if (pedido.dataEntrega || entregasPedido.length) origens.push('Entrega: do pedido')
    if (tipoSugerido) origens.push('Tipo da OP: da operação do pedido')
    if (facaSugerida) origens.push(`Faca: da pré-impressão${matrizSugerida ? ` (matriz ${matrizSugerida})` : ''}`)
    if (cartaoSugerido) origens.push(papel ? 'Cartão: do papel do orçamento' : 'Cartão: da Ficha Master')
    if (obsFicha) origens.push('Observações: da Ficha Master')
    if (acabFicha) origens.push('Obs. de acabamentos: da Ficha Master')
  }
  const dados: DadosOp = row
    ? linhaParaDados(row as never)
    : {
        ...PADRAO,
        dataEntrega: diaIso(pedido?.dataEntrega ?? null),
        entregas: entregasPedido,
        tipoOp: tipoSugerido,
        facaSituacao: facaSugerida ?? 'NAO_INFORMADA',
        numeroMatriz: facaSugerida === 'EXISTENTE' ? matrizSugerida : null,
        cartaoDescricao: cartaoSugerido,
        observacoes: obsFicha,
        obsAcabamentos: acabFicha,
      }
  return {
    item: {
      id: item.id, sequencia: item.sequencia, descricao: item.descricao, quantidade: Number(item.quantidade),
      orcamentoNumero, clienteNome: item.orcamento.clienteNome ?? null,
    },
    dados,
    salvo: !!row,
    pendencias: pendenciasBloqueantes(row ? dados : null),
    avisos: avisosNaoBloqueantes(row ? dados : null),
    sugestoes: {
      tipoOp: tipoSugerido,
      facaSituacao: facaSugerida,
      numeroMatriz: matrizSugerida,
      cartaoDescricao: cartaoSugerido,
      necessarioKg: pesoPapelKg(item.resultadoCalculo),
      origens,
    },
    op: op ?? null,
    acabamentos: await acabamentosDoItem(empresaId, item, op?.id ?? null),
    obsImpressaoAutomatica: op ? await textoAutomaticoImpressao(empresaId, op.id) : null,
    materiais: await materiaisDoItem(empresaId, item.id, op?.id ?? null),
  }
}

/**
 * Materiais da OP: os da OP já gerada ou, antes de gerar, a mesma lista que a emissão vai gravar.
 * Rótulo = descrição + quantidade. Falha não impede abrir o formulário. empresaId explícito.
 */
async function materiaisDoItem(empresaId: string, itemId: string, opId: string | null): Promise<Array<{ chave: string; rotulo: string }>> {
  const fmt = (q: number, u: string) => `${q.toLocaleString('pt-BR', { maximumFractionDigits: u === 'KG' ? 2 : 0 })} ${u}`
  const vistos = new Set<string>()
  const out: Array<{ chave: string; rotulo: string }> = []
  const add = (descricao: string, quantidade: number, unidade: string) => {
    const chave = chaveAcabamento(descricao)
    if (!chave || vistos.has(chave)) return
    vistos.add(chave)
    out.push({ chave, rotulo: `${descricao} (${fmt(quantidade, unidade)})` })
  }
  try {
    if (opId) {
      const itens = await prisma.itemOrdemProducao.findMany({
        where: { ordemProducaoId: opId, ordemProducao: { empresaId } },
        orderBy: { descricaoProduto: 'asc' },
        select: { descricaoProduto: true, quantidade: true, unidadeMedida: true },
      })
      for (const i of itens) add(i.descricaoProduto, Number(i.quantidade), i.unidadeMedida)
      if (out.length) return out
    }
    const item = await prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, empresaId },
      include: { planos: { where: { empresaId }, orderBy: { sequencia: 'asc' } } },
    })
    if (!item) return out
    // Import dinâmico: a emissão da OP importa este serviço.
    const { listarMateriaisDaOp } = await import('../../orcamento-grafico/orcamento-grafico-op.service')
    const lista = await listarMateriaisDaOp(prisma as never, { empresaId, item: item as never, planos: item.planos as never })
    for (const m of [...lista].sort((a, b) => a.descricao.localeCompare(b.descricao))) add(m.descricao, m.quantidade, m.unidade)
  } catch (e) {
    console.error('[dados-op] lista de materiais falhou (ignorado):', (e as Error)?.message)
  }
  return out
}

/** Linhas automáticas da folha da OP, sem o que foi digitado. Falha não impede abrir o formulário. */
async function textoAutomaticoImpressao(empresaId: string, opId: string): Promise<string | null> {
  try {
    // Import dinâmico: a folha da OP importa este serviço.
    const { carregarDadosFolhaOp } = await import('../folha-op/folha-op.service')
    const { linhasAutomaticasImpressao } = await import('../folha-op/folha-op.motor')
    const folha = await carregarDadosFolhaOp(empresaId, opId)
    if (!folha) return null
    const linhas = linhasAutomaticasImpressao(folha).map((l) => l.texto)
    return linhas.length ? linhas.join('\n') : null
  } catch (e) {
    console.error('[dados-op] texto automático da impressão falhou (ignorado):', (e as Error)?.message)
    return null
  }
}

export async function salvarDadosOp(empresaId: string, itemId: string, usuarioId: string, entrada: DadosOpEntrada): Promise<VisaoDadosOp> {
  await carregarItem(empresaId, itemId)
  const d = normalizarDados(entrada)
  const data = {
    prioridade: d.prioridade,
    dataEntrega: d.dataEntrega ? new Date(`${d.dataEntrega}T12:00:00.000Z`) : null,
    entregas: d.entregas.length ? d.entregas : null,
    tipoOp: d.tipoOp,
    facaSituacao: d.facaSituacao,
    numeroMatriz: d.numeroMatriz,
    cartaoSituacao: d.cartaoSituacao,
    cartaoDescricao: d.cartaoDescricao,
    cartaoKgEstoque: d.cartaoKgEstoque,
    cartaoKgEncomendado: d.cartaoKgEncomendado,
    cartaoOrigem: d.cartaoOrigem,
    cartaoConsultadoEm: d.cartaoOrigem === 'WMS' ? new Date() : null,
    excedentePerc: d.excedentePerc,
    opReserva: d.opReserva,
    tipoColagem: d.tipoColagem,
    pasta: d.pasta,
    observacoes: d.observacoes,
    obsImpressao: d.obsImpressao,
    obsAcabamentos: d.obsAcabamentos,
    obsMateriais: d.obsMateriais,
    obsPorAcabamento: d.obsPorAcabamento.length ? d.obsPorAcabamento : null,
    obsPorMaterial: d.obsPorMaterial.length ? d.obsPorMaterial : null,
    atualizadoPorId: usuarioId,
  }
  const existente = await prisma.dadosProgramacaoOp.findFirst({ where: { empresaId, orcamentoItemId: itemId }, select: { id: true } })
  if (existente) {
    await prisma.dadosProgramacaoOp.update({ where: { id: existente.id }, data: data as never })
  } else {
    await prisma.dadosProgramacaoOp.create({ data: { empresaId, orcamentoItemId: itemId, ...data } as never })
  }
  return obterDadosOp(empresaId, itemId)
}

export interface SaldoCartao {
  encontrado: boolean
  mensagem: string | null
  origem: 'WMS' | 'ERP' | 'NENHUM' | null
  fisicoKg: number | null
  reservadoKg: number | null
  disponivelKg: number | null
  necessarioKg: number | null
  produto: string | null
  sugestao: SugestaoCartao | null
}

/** Busca o saldo do cartão do item no WMS/estoque (mesma regra do PCP: WMS se houver saldo endereçado, senão ERP). */
export async function consultarSaldoCartao(empresaId: string, itemId: string): Promise<SaldoCartao> {
  const item = await carregarItem(empresaId, itemId)
  const vazio = (mensagem: string, extra: Partial<SaldoCartao> = {}): SaldoCartao => ({
    encontrado: false, mensagem, origem: null, fisicoKg: null, reservadoKg: null, disponivelKg: null,
    necessarioKg: pesoPapelKg(item.resultadoCalculo), produto: null, sugestao: null, ...extra,
  })
  if (!item.papelId) return vazio('O item não tem papel definido. Informe o estoque manualmente.')
  const papel = await prisma.precoMateriaPrima.findFirst({
    where: { id: item.papelId, empresaId }, select: { descricao: true, produtoId: true },
  })
  if (!papel?.produtoId) {
    return vazio('Este papel não está vinculado a um produto de estoque. Vincule em Preços de Materiais ou informe manualmente.', { produto: papel?.descricao ?? null })
  }
  const produto = await prisma.produto.findFirst({
    where: { id: papel.produtoId, empresaId }, select: { codigo: true, nome: true, unidade: true },
  })
  if (!produto) return vazio('Produto de estoque do papel não encontrado.', { produto: papel.descricao })
  const nomeProduto = `${produto.codigo} - ${produto.nome}`
  const saldo = await calcularSaldo(empresaId, papel.produtoId)
  const necessarioKg = pesoPapelKg(item.resultadoCalculo)
  if (saldo.origem === 'NENHUM') {
    return vazio('Nenhum saldo registrado no WMS nem no estoque para este cartão. Informe manualmente.', { produto: nomeProduto, origem: 'NENHUM', necessarioKg })
  }
  if (produto.unidade.toUpperCase() !== 'KG') {
    return vazio(`O produto de estoque está em ${produto.unidade}, não em KG. Informe manualmente.`, { produto: nomeProduto, origem: saldo.origem, necessarioKg })
  }
  const disponivel = Math.max(0, saldo.fisico - saldo.reservado)
  return {
    encontrado: true, mensagem: null, origem: saldo.origem,
    fisicoKg: saldo.fisico, reservadoKg: saldo.reservado, disponivelKg: disponivel, necessarioKg, produto: nomeProduto,
    sugestao: necessarioKg ? sugerirCartao(necessarioKg, disponivel) : null,
  }
}

export interface ItemDoPedido {
  itemId: string
  sequencia: number
  descricao: string | null
  quantidade: number
  dadosInformados: boolean
  pendencias: string[]
  op: { id: string; numero: number; status: string } | null
  /** Item derivado so para producao (nao e do orcamento aprovado). */
  variacao?: boolean
  /** Versao de producao (modo producao): substitui o item aprovado na OP. */
  versaoProducao?: boolean
  /** Variacao com quantidade diferente da origem ainda nao recalculada no editor. */
  precisaCalcular?: boolean
}

/** Itens do orçamento do Pedido/Proposta, com a situação dos dados da OP (tela de Pedidos em Andamento). */
export async function listarItensDoPedido(empresaId: string, pedidoPropostaId: string): Promise<{ orcamentoId: string | null; itens: ItemDoPedido[] }> {
  const ped = await prisma.pedidoProposta.findFirst({ where: { id: pedidoPropostaId, empresaId }, select: { orcamentoGraficoId: true } })
  if (!ped) throw new DadosOpError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  if (!ped.orcamentoGraficoId) return { orcamentoId: null, itens: [] }
  const itens = await prisma.itemOrcamentoGrafico.findMany({
    where: { empresaId, orcamentoId: ped.orcamentoGraficoId },
    orderBy: { sequencia: 'asc' },
    select: { id: true, sequencia: true, descricao: true, quantidade: true },
  })
  // Variacoes de producao do pedido (itens derivados, so para producao) entram na mesma lista.
  const variacoes = await itensDeVariacaoDoPedido(empresaId, pedidoPropostaId)
  const idsVariacao = new Set(variacoes.map((v) => v.id))
  // Item aprovado com versão de produção (modo produção): quem gera a OP é a versão.
  const comVersao = new Set(variacoes.filter((v) => v.variacao.versaoProducao).map((v) => v.variacao.itemOrigemId))
  const idsVersao = new Set(variacoes.filter((v) => v.variacao.versaoProducao).map((v) => v.id))
  for (let i = itens.length - 1; i >= 0; i--) if (comVersao.has(itens[i].id)) itens.splice(i, 1)
  const precisaCalcular = new Map(variacoes.map((v) => [v.id, v.precisaCalcular]))
  itens.push(...variacoes.map((v) => ({ id: v.id, sequencia: v.sequencia, descricao: v.descricao, quantidade: v.quantidade })))
  const ids = itens.map((i) => i.id)
  const [dados, ops] = ids.length
    ? await Promise.all([
        prisma.dadosProgramacaoOp.findMany({ where: { empresaId, orcamentoItemId: { in: ids } } }),
        prisma.ordemProducao.findMany({ where: { empresaId, orcamentoItemId: { in: ids } }, select: { id: true, numero: true, status: true, orcamentoItemId: true } }),
      ])
    : [[], []]
  const dadosPorItem = new Map(dados.map((d) => [d.orcamentoItemId, linhaParaDados(d as never)]))
  const opPorItem = new Map(ops.map((o) => [o.orcamentoItemId as string, { id: o.id, numero: o.numero, status: o.status }]))
  return {
    orcamentoId: ped.orcamentoGraficoId,
    itens: itens.map((i) => {
      const d = dadosPorItem.get(i.id) ?? null
      return {
        itemId: i.id, sequencia: i.sequencia, descricao: i.descricao, quantidade: Number(i.quantidade),
        dadosInformados: !!d, pendencias: pendenciasBloqueantes(d), op: opPorItem.get(i.id) ?? null,
        variacao: idsVariacao.has(i.id) && !idsVersao.has(i.id), versaoProducao: idsVersao.has(i.id), precisaCalcular: precisaCalcular.get(i.id) ?? false,
      }
    }),
  }
}
