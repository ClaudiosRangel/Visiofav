/**
 * Board da Pré-Impressão — I/O (spec comercial-pre-impressao-board).
 * Cria/garante as etapas por pedido, muda status (com datas e eventos) e expõe
 * consultas. Reusa o Servico_Eventos da Fundação (best-effort). empresaId
 * explícito em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { dataOrcamentoHoje, proximoNumeroOrcamentoLivre } from '../cadastros/serie-documento.service'
import { registrarEvento } from './servico-eventos.service'
import { gramaturaPrincipal } from './encaminhar-orcamento.service'
import { dataEntregaParaTexto } from './data-entrega'
import { resumirAcabamentos } from './pedido-resumo.service'
import { operacaoDoPedido } from '../fluxo-operacao/fluxo-operacao.motor'
import { caminhoPreImpressao, setorDe, isTerminal, type Situacao, type TipoPedido } from './status-fiel.motor'
import {
  ETAPAS,
  etapasRelevantes,
  boardConcluido,
  resumoEtapasTooltip,
  validarEtapa,
  validarStatus,
  PreImpressaoError,
  type EtapaPre,
  type StatusEtapa,
  type Caminho,
  type EtapaResumoTooltip,
} from './pre-impressao.motor'

function tipoDoPedido(p: { tipoPedidoDerivado: string | null; tipoPedido: string | null }): TipoPedido {
  const t = p.tipoPedidoDerivado as TipoPedido | null
  if (t === 'REPETICAO' || t === 'ALTERACAO' || t === 'PRODUTO_NOVO') return t
  return p.tipoPedido === 'REPETICAO' ? 'REPETICAO' : 'PRODUTO_NOVO'
}

async function carregarPedido(empresaId: string, pedidoId: string) {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { id: true, tipoPedidoDerivado: true, tipoPedido: true },
  })
  if (!p) throw new PreImpressaoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  return p
}

function caminhoDoPedido(p: { tipoPedidoDerivado: string | null; tipoPedido: string | null }): Caminho {
  return caminhoPreImpressao(tipoDoPedido(p))
}

/** Cria as 4 etapas que faltarem (idempotente). Registra BOARD_CRIADO se criou. */
export async function garantirBoard(empresaId: string, pedidoId: string): Promise<{ criadas: number }> {
  await carregarPedido(empresaId, pedidoId)
  const existentes = await prisma.etapaPreImpressao.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId },
    select: { etapa: true },
  })
  const jaTem = new Set(existentes.map((e) => e.etapa))
  const aCriar = ETAPAS.filter((e) => !jaTem.has(e))
  if (aCriar.length === 0) return { criadas: 0 }

  await prisma.etapaPreImpressao.createMany({
    data: aCriar.map((etapa) => ({
      empresaId,
      pedidoPropostaId: pedidoId,
      etapa,
      status: 'PENDENTE',
      ordem: ETAPAS.indexOf(etapa),
    })),
    skipDuplicates: true,
  })

  try {
    await registrarEvento({
      empresaId,
      pedidoId,
      tipoEvento: 'BOARD_CRIADO',
      origem: 'modulo:pre-impressao',
      dados: { criadas: aCriar.length },
      idempotenciaChave: `board-${pedidoId}`,
    })
  } catch (e) {
    console.error('⚠️ [pre-impressao] evento BOARD_CRIADO falhou (ignorado):', (e as Error)?.message)
  }

  return { criadas: aCriar.length }
}

export interface EtapaView {
  etapa: EtapaPre
  status: StatusEtapa
  ordem: number
  relevante: boolean
  observacao: string | null
  dataInicio: Date | null
  dataConclusao: Date | null
}

export async function obterBoard(empresaId: string, pedidoId: string): Promise<{
  etapas: EtapaView[]
  caminho: Caminho
  concluido: boolean
}> {
  const p = await carregarPedido(empresaId, pedidoId)
  // Garante o board para pedidos que entraram em pré-impressão antes do gancho.
  await garantirBoard(empresaId, pedidoId).catch(() => {})
  const caminho = caminhoDoPedido(p)
  const relevantes = new Set(etapasRelevantes(caminho))
  const linhas = await prisma.etapaPreImpressao.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId, etapa: { in: ETAPAS } },
    orderBy: { ordem: 'asc' },
  })
  const statusPorEtapa: Partial<Record<EtapaPre, StatusEtapa>> = {}
  const etapas: EtapaView[] = linhas.map((l) => {
    const etapa = l.etapa as EtapaPre
    statusPorEtapa[etapa] = l.status as StatusEtapa
    return {
      etapa,
      status: l.status as StatusEtapa,
      ordem: l.ordem,
      relevante: relevantes.has(etapa),
      observacao: l.observacao,
      dataInicio: l.dataInicio,
      dataConclusao: l.dataConclusao,
    }
  })
  return { etapas, caminho, concluido: boardConcluido(caminho, statusPorEtapa) }
}

export interface ResumoPedidoBoard {
  pedidoId: string
  numero: number
  clienteNome: string | null
  produtoNome: string | null
  caminho: Caminho
  concluidas: number
  totalRelevantes: number
  setorResponsavel: string | null
  tempoParadoMinutos: number | null
  etapasResumo: EtapaResumoTooltip[] // para o tooltip (concluídas/atual/faltam)
  preCalculoStatus: string | null
  // Detalhes tecnicos para a tela principal (sem valores financeiros).
  tipoEmbalagem: string | null
  quantidade: number | null
  tiragens: string | null
  cartao: string | null
  gramatura: string | null
  medidas: string | null
  acabamentos: string | null
  siglaAcabado: string | null
  dataEntrega: string | null
  operacao: string
  orcamentoNumero: number | null
  etapaCalculo: string | null
  /** O que o representante pediu (texto livre), para a pré-impressão ver de cara. */
  notasRepresentante: Array<{ rotulo: string; texto: string }>
  /** A Pré-impressão já deu o ok (faca e arte verificadas). */
  preImpressaoVerificada: boolean
  /** Quando a Pré-impressão deu o ok (ISO). */
  preImpressaoVerificadaEm: string | null
  /** Alguma etapa do board já começou (em andamento ou concluída). */
  iniciado: boolean
  statusMacro: string | null
}

/** ATIVOS = fila de trabalho (padrão); CONFERIDOS = já com o ok da Pré-impressão; TODOS = os dois. */
export type VisaoPreImpressao = 'ATIVOS' | 'CONFERIDOS' | 'TODOS'
export const VISOES_PRE_IMPRESSAO = ['ATIVOS', 'CONFERIDOS', 'TODOS'] as const
/** Conferidos listados por consulta (os mais recentes). */
const LIMITE_CONFERIDOS = 200

/** Lista pedidos da Pré-impressão com resumo do board. empresaId explícito. */
export async function listarPedidosEmPreImpressao(
  empresaId: string,
  visao: VisaoPreImpressao = 'ATIVOS',
): Promise<ResumoPedidoBoard[]> {
  const selectLista = {
    id: true, numero: true, clienteNome: true, produtoNome: true,
    tipoEmbalagem: true, tipoPedidoDerivado: true, tipoPedido: true,
    setorResponsavel: true, responsavelDesde: true, situacaoInterna: true,
    preCalculoStatus: true,
    quantidade: true, tiragensTexto: true, cartao: true, gramatura: true, medidasTexto: true,
    acabamentos: true, acabamentosSelecionados: true, siglaAcabado: true, dataEntrega: true,
    orcamentoGraficoId: true,
    exigeAmostra: true, exigeProva: true, situacaoArte: true, alteracaoImpressao: true, solicitaAlteracao: true,
    observacoes: true, discriminacao: true, explicacaoArte: true,
    preImpressaoVerificadaEm: true, statusMacro: true,
  } as const
  const emPreImpressao = await prisma.pedidoProposta.findMany({
    where: { empresaId, statusMacro: 'EM_PRE_IMPRESSAO' },
    orderBy: { responsavelDesde: 'asc' },
    select: selectLista,
  })
  // Mostruário e Alteração (arte ou faca) de QUALQUER origem aparecem na Pré-Impressão em paralelo ao
  // Orçamento/Comercial, desde o início, até a pré-impressão ser concluída (ou o pedido encerrar).
  const candidatos = await prisma.pedidoProposta.findMany({
    where: { empresaId, statusMacro: { in: ['RECEBIDO', 'EM_ORCAMENTO', 'EM_APROVACAO', 'APROVADO'] } },
    orderBy: { responsavelDesde: 'asc' },
    select: {
      ...selectLista,
      exigeAmostra: true, exigeProva: true, situacaoArte: true, alteracaoImpressao: true, solicitaAlteracao: true,
    },
  })
  const jaListados = new Set(emPreImpressao.map((p) => p.id))
  const paralelos = candidatos.filter((p) => {
    if (jaListados.has(p.id)) return false
    // Verificacao obrigatoria: toda proposta ativa fica na fila ate a Pre-impressao dar o ok.
    if (!p.preImpressaoVerificadaEm) return true
    if (p.statusMacro === 'APROVADO') return false
    const op = operacaoDoPedido(p as never)
    return op === 'MOSTRUARIO' || op === 'ALTERACAO'
  })
  let pedidos: typeof emPreImpressao = [...emPreImpressao, ...paralelos]
  if (pedidos.length === 0 && visao === 'ATIVOS') return []

  const ids = pedidos.map((p) => p.id)
  // Garante o board dos pedidos que ainda não têm (entraram antes do gancho).
  const comBoard = await prisma.etapaPreImpressao.findMany({
    where: { empresaId, pedidoPropostaId: { in: ids } },
    select: { pedidoPropostaId: true },
    distinct: ['pedidoPropostaId'],
  })
  const jaComBoard = new Set(comBoard.map((e) => e.pedidoPropostaId))
  for (const p of pedidos) {
    if (!jaComBoard.has(p.id)) await garantirBoard(empresaId, p.id).catch(() => {})
  }

  const etapas = await prisma.etapaPreImpressao.findMany({
    where: { empresaId, pedidoPropostaId: { in: ids } },
    select: { pedidoPropostaId: true, etapa: true, status: true },
  })
  const porPedido = new Map<string, Partial<Record<EtapaPre, StatusEtapa>>>()
  for (const e of etapas) {
    const m = porPedido.get(e.pedidoPropostaId) ?? {}
    m[e.etapa as EtapaPre] = e.status as StatusEtapa
    porPedido.set(e.pedidoPropostaId, m)
  }

  const agora = Date.now()
  // Pedidos em paralelo saem da lista quando o board deles já foi concluído.
  const idsParalelos = new Set(paralelos.map((p) => p.id))
  pedidos = pedidos.filter((p) => {
    if (!idsParalelos.has(p.id)) return true
    if (!p.preImpressaoVerificadaEm) return true
    return !boardConcluido(caminhoDoPedido(p), porPedido.get(p.id) ?? {})
  })
  if (visao !== 'ATIVOS') {
    const conferidos = await prisma.pedidoProposta.findMany({
      where: { empresaId, preImpressaoVerificadaEm: { not: null } },
      orderBy: { preImpressaoVerificadaEm: 'desc' },
      take: LIMITE_CONFERIDOS,
      select: selectLista,
    })
    const base = visao === 'TODOS' ? pedidos : []
    const vistos = new Set(base.map((p) => p.id))
    const novos = conferidos.filter((p) => !vistos.has(p.id))
    pedidos = [...base, ...novos]
    const semEtapas = novos.map((p) => p.id).filter((pid) => !porPedido.has(pid))
    if (semEtapas.length) {
      const extras = await prisma.etapaPreImpressao.findMany({
        where: { empresaId, pedidoPropostaId: { in: semEtapas } },
        select: { pedidoPropostaId: true, etapa: true, status: true },
      })
      for (const e of extras) {
        const m = porPedido.get(e.pedidoPropostaId) ?? {}
        m[e.etapa as EtapaPre] = e.status as StatusEtapa
        porPedido.set(e.pedidoPropostaId, m)
      }
    }
    if (pedidos.length === 0) return []
  }
  const orcIds = pedidos.map((p) => p.orcamentoGraficoId).filter((v): v is string => !!v)
  const orcs = orcIds.length
    ? await prisma.orcamentoGrafico.findMany({
        where: { empresaId, id: { in: orcIds } },
        select: {
          id: true, numero: true, etapaCalculo: true,
          // Nome do produto quando o pedido não tem: a descrição do 1º item do orçamento.
          itens: { orderBy: { sequencia: 'asc' }, take: 1, select: { descricao: true } },
        },
      })
    : []
  const orcPorId = new Map(orcs.map((o) => [o.id, o]))
  return pedidos.map((p) => {
    const caminho = caminhoDoPedido(p)
    const relevantes = etapasRelevantes(caminho)
    const st = porPedido.get(p.id) ?? {}
    const concluidas = relevantes.filter((e) => st[e] === 'CONCLUIDA').length
    const sit = (p.situacaoInterna as Situacao) ?? null
    const terminal = sit ? isTerminal(sit) : false
    const tempo = terminal || !p.responsavelDesde ? null : Math.floor((agora - new Date(p.responsavelDesde).getTime()) / 60000)
    return {
      pedidoId: p.id,
      numero: p.numero,
      clienteNome: p.clienteNome,
      produtoNome:
        p.produtoNome?.trim() ||
        (p.orcamentoGraficoId ? orcPorId.get(p.orcamentoGraficoId)?.itens?.[0]?.descricao?.trim() : null) ||
        p.tipoEmbalagem,
      caminho,
      concluidas,
      totalRelevantes: relevantes.length,
      setorResponsavel: terminal ? null : (p.setorResponsavel ?? (sit ? setorDe(sit) : null)),
      tempoParadoMinutos: tempo,
      etapasResumo: resumoEtapasTooltip(caminho, st),
      preCalculoStatus: (p as { preCalculoStatus?: string | null }).preCalculoStatus ?? null,
      tipoEmbalagem: p.tipoEmbalagem,
      quantidade: p.quantidade,
      tiragens: p.tiragensTexto,
      cartao: p.cartao,
      gramatura: p.gramatura,
      medidas: p.medidasTexto,
      acabamentos: resumirAcabamentos(p.acabamentosSelecionados, p.acabamentos),
      siglaAcabado: p.siglaAcabado,
      dataEntrega: dataEntregaParaTexto(p.dataEntrega),
      operacao: operacaoDoPedido(p as never),
      orcamentoNumero: p.orcamentoGraficoId ? (orcPorId.get(p.orcamentoGraficoId)?.numero ?? null) : null,
      etapaCalculo: p.orcamentoGraficoId ? (orcPorId.get(p.orcamentoGraficoId)?.etapaCalculo ?? null) : null,
      notasRepresentante: notasDoRepresentante(p),
      preImpressaoVerificada: !!p.preImpressaoVerificadaEm,
      preImpressaoVerificadaEm: p.preImpressaoVerificadaEm ? new Date(p.preImpressaoVerificadaEm).toISOString() : null,
      iniciado: relevantes.some((e) => st[e] === 'CONCLUIDA' || st[e] === 'EM_ANDAMENTO'),
      statusMacro: p.statusMacro ?? null,
    }
  })
}

/**
 * O que o representante escreveu para a pré-impressão (observações, discriminação, explicação da arte,
 * alteração de impressão), sem as linhas técnicas que o sistema grava (vínculo com a solicitação). Puro.
 */
export function notasDoRepresentante(p: {
  observacoes?: string | null
  discriminacao?: string | null
  explicacaoArte?: string | null
  alteracaoImpressao?: string | null
}): Array<{ rotulo: string; texto: string }> {
  const limpar = (t: string | null | undefined) =>
    String(t ?? '')
      .split(/\r?\n/)
      .filter((l) => !/solicita[cç][aã]o do portal|^origem:/i.test(l.trim()))
      .join('\n')
      .trim()
  const saida: Array<{ rotulo: string; texto: string }> = []
  const add = (rotulo: string, t: string | null | undefined) => {
    const texto = limpar(t)
    if (texto && !saida.some((s) => s.texto === texto)) saida.push({ rotulo, texto: texto.slice(0, 2000) })
  }
  add('Observações', p.observacoes)
  add('Discriminação', p.discriminacao)
  add('Explicação da arte', p.explicacaoArte)
  add('Alteração na impressão', p.alteracaoImpressao)
  return saida
}

// ── Pré-cálculo (auxiliar da fase de pré-impressão) ──────────────────────────
// É um RECURSO opcional da pré-impressão; NÃO substitui o envio ao orçamento.

export interface PreCalculoView {
  status: 'NENHUM' | 'SOLICITADO' | 'CONCLUIDO'
  solicitadoEm: Date | null
  observacao: string | null
}

export async function obterPreCalculo(empresaId: string, pedidoId: string): Promise<PreCalculoView> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { preCalculoStatus: true, preCalculoSolicitadoEm: true, preCalculoObs: true },
  })
  if (!p) throw new PreImpressaoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  return {
    status: (p.preCalculoStatus as PreCalculoView['status']) ?? 'NENHUM',
    solicitadoEm: p.preCalculoSolicitadoEm,
    observacao: p.preCalculoObs,
  }
}

/** Normaliza texto p/ comparação: minúsculas, sem acento, trim. */
function normalizarTexto(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

/** Resolve o tipoEmbalagemId por match único de código/descrição (normalizado). */
async function resolverTipoEmbalagemPorTexto(empresaId: string, textoTipo: string | null): Promise<string | null> {
  const alvo = normalizarTexto(textoTipo ?? '')
  if (!alvo) return null
  const tipos = await prisma.tipoEmbalagem.findMany({
    where: { empresaId, status: true },
    select: { id: true, codigo: true, descricao: true },
  })
  const matches = tipos.filter((t) => normalizarTexto(t.codigo) === alvo || normalizarTexto(t.descricao) === alvo)
  return matches.length === 1 ? matches[0].id : null
}

/** Parse de "C x L x A" (mm) em {P,L,A}. */
function parseMedidasPreCalc(texto: string | null): Record<string, number> {
  if (!texto) return {}
  const nums = (texto.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(',', '.'))).filter((n) => Number.isFinite(n) && n > 0)
  const m: Record<string, number> = {}
  if (nums[0] != null) { m.P = nums[0]; m.comprimento = nums[0] }
  if (nums[1] != null) { m.L = nums[1]; m.largura = nums[1] }
  if (nums[2] != null) { m.A = nums[2]; m.altura = nums[2] }
  return m
}

/**
 * Solicita um pré-cálculo: cria um ORÇAMENTO GRÁFICO em RASCUNHO/AGUARDANDO
 * (entra no grid "A orçar", marcado como PRE_CALCULO) e vincula ao pedido. O
 * pedido CONTINUA na pré-impressão (o pré-cálculo é auxiliar e não substitui o
 * encaminhamento oficial). Idempotente: se já há orçamento de pré-cálculo
 * vinculado, reusa.
 */
export async function solicitarPreCalculo(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
  observacao?: string,
): Promise<PreCalculoView> {
  const rfq = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: {
      id: true, numero: true, clienteId: true, clienteNome: true, vendedorId: true,
      tipoEmbalagem: true, medidasTexto: true, quantidade: true, acabamentos: true,
      produtoNome: true, produtoId: true, cartao: true, gramatura: true,
      preCalculoOrcamentoId: true,
    } as never,
  })
  if (!rfq) throw new PreImpressaoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  const r = rfq as Record<string, any>

  // Idempotência: já existe orçamento de pré-cálculo para este pedido?
  if (r.preCalculoOrcamentoId) {
    const existe = await prisma.orcamentoGrafico.findFirst({
      where: { id: r.preCalculoOrcamentoId, empresaId }, select: { id: true },
    })
    if (existe) {
      await prisma.pedidoProposta.update({
        where: { id: pedidoId },
        data: { preCalculoStatus: 'SOLICITADO', preCalculoSolicitadoEm: new Date(), preCalculoObs: observacao?.slice(0, 2000) ?? undefined } as never,
      })
      return obterPreCalculo(empresaId, pedidoId)
    }
  }

  const tipoEmbalagemId = await resolverTipoEmbalagemPorTexto(empresaId, r.tipoEmbalagem)
  if (!tipoEmbalagemId) {
    throw new PreImpressaoError(
      400,
      `Não foi possível identificar o Tipo de Embalagem${r.tipoEmbalagem ? ` para "${r.tipoEmbalagem}"` : ''}. Selecione um Tipo de Embalagem cadastrado no pedido antes de solicitar o pré-cálculo.`,
      'TIPO_EMBALAGEM_NAO_RESOLVIDO',
    )
  }

  const medidas = parseMedidasPreCalc(r.medidasTexto)
  const gramaturaNum = gramaturaPrincipal(r.gramatura)
  const descricaoProduto = (r.produtoNome && String(r.produtoNome).trim()) ? String(r.produtoNome).trim() : (r.tipoEmbalagem ?? null)

  const obsPartes: string[] = [`Pré-cálculo (rascunho) do Pedido/Proposta nº ${r.numero} (${r.id})`]
  if (descricaoProduto) obsPartes.push(`Produto: ${descricaoProduto}`)
  if (r.cartao) obsPartes.push(`Cartão: ${r.cartao}`)
  if (r.gramatura) obsPartes.push(`Gramatura: ${r.gramatura}`)
  if (r.medidasTexto) obsPartes.push(`Medidas: ${r.medidasTexto}`)
  if (r.acabamentos) obsPartes.push(`Acabamentos solicitados: ${r.acabamentos}`)
  if (observacao) obsPartes.push(`Observação da solicitação: ${observacao}`)

  const agora = new Date()
  await prisma.$transaction(async (tx) => {
    const reserva = await proximoNumeroOrcamentoLivre(tx, empresaId, null)

    const orc = await tx.orcamentoGrafico.create({
      data: {
        empresaId,
        numero: reserva.numero,
        versao: 1,
        serieId: reserva.serieId,
        serie: reserva.serie || null,
        dataOrcamento: dataOrcamentoHoje(),
        clienteId: r.clienteId ?? null,
        clienteNome: r.clienteNome ?? null,
        vendedorId: r.vendedorId ?? null,
        tipoEmbalagemId,
        medidas,
        quantidade: r.quantidade ?? 0,
        status: 'RASCUNHO',
        etapaCalculo: 'AGUARDANDO',
        tipo: 'PRE_CALCULO',
        papelDescricao: r.cartao ?? null,
        gramatura: gramaturaNum && Number.isFinite(gramaturaNum) && gramaturaNum > 0 ? gramaturaNum : null,
        observacoes: obsPartes.join('\n'),
        pedidoPropostaId: r.id,
        criadoPorId: usuarioId,
      } as never,
      select: { id: true },
    })

    await tx.pedidoProposta.update({
      where: { id: pedidoId },
      data: {
        preCalculoStatus: 'SOLICITADO',
        preCalculoSolicitadoEm: agora,
        preCalculoObs: observacao?.slice(0, 2000) ?? null,
        preCalculoOrcamentoId: orc.id,
      } as never,
    })
  })

  try {
    await registrarEvento({
      empresaId, pedidoId,
      tipoEvento: 'PRE_CALCULO_SOLICITADO',
      origem: `usuario:${usuarioId}`,
      motivo: observacao,
      idempotenciaChave: `pre-calc-sol-${pedidoId}-${Date.now()}`,
    })
  } catch (e) {
    console.error('⚠️ [pre-impressao] evento PRE_CALCULO_SOLICITADO falhou (ignorado):', (e as Error)?.message)
  }
  return obterPreCalculo(empresaId, pedidoId)
}

/** Marca o pré-cálculo como concluído (resposta do Orçamento à pré-impressão). */
export async function concluirPreCalculo(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
  observacao?: string,
): Promise<PreCalculoView> {
  await carregarPedido(empresaId, pedidoId)
  await prisma.pedidoProposta.update({
    where: { id: pedidoId },
    data: {
      preCalculoStatus: 'CONCLUIDO',
      preCalculoObs: observacao?.slice(0, 2000) ?? undefined,
    },
  })
  try {
    await registrarEvento({
      empresaId, pedidoId,
      tipoEvento: 'PRE_CALCULO_CONCLUIDO',
      origem: `usuario:${usuarioId}`,
      motivo: observacao,
      idempotenciaChave: `pre-calc-con-${pedidoId}-${Date.now()}`,
    })
  } catch (e) {
    console.error('⚠️ [pre-impressao] evento PRE_CALCULO_CONCLUIDO falhou (ignorado):', (e as Error)?.message)
  }
  return obterPreCalculo(empresaId, pedidoId)
}

/** Muda o status de uma etapa; grava datas, evento e PRE_IMPRESSAO_CONCLUIDA. */
export async function mudarStatusEtapa(
  empresaId: string,
  pedidoId: string,
  etapaRaw: string,
  statusRaw: string,
  usuarioId: string,
  observacao?: string,
): Promise<{ etapa: EtapaPre; status: StatusEtapa; boardConcluido: boolean }> {
  const p = await carregarPedido(empresaId, pedidoId)
  const etapa = validarEtapa(etapaRaw)
  const status = validarStatus(statusRaw)

  const atual = await prisma.etapaPreImpressao.findFirst({
    where: { empresaId, pedidoPropostaId: pedidoId, etapa },
    select: { id: true, status: true, dataInicio: true },
  })
  if (!atual) {
    // board ainda não existe → garante e relê
    await garantirBoard(empresaId, pedidoId)
  }
  const etapaRow = atual ?? (await prisma.etapaPreImpressao.findFirstOrThrow({
    where: { empresaId, pedidoPropostaId: pedidoId, etapa },
    select: { id: true, status: true, dataInicio: true },
  }))

  // Só conclui a etapa que a Pré-Impressão iniciou (recebeu e começou a trabalhar).
  if (status === 'CONCLUIDA' && etapaRow.status !== 'EM_ANDAMENTO' && etapaRow.status !== 'CONCLUIDA') {
    throw new PreImpressaoError(
      409,
      'A Pré-Impressão ainda não iniciou esta etapa. Só é possível concluir depois que ela for iniciada.',
      'ETAPA_NAO_INICIADA',
    )
  }
  const agora = new Date()
  const data: Record<string, unknown> = { status, observacao: observacao?.slice(0, 500) ?? undefined }
  if (status === 'EM_ANDAMENTO' && !etapaRow.dataInicio) data.dataInicio = agora
  if (status === 'CONCLUIDA') data.dataConclusao = agora
  if (status !== 'CONCLUIDA') data.dataConclusao = null // retorno limpa a conclusão

  await prisma.etapaPreImpressao.update({ where: { id: etapaRow.id }, data })

  try {
    await registrarEvento({
      empresaId,
      pedidoId,
      tipoEvento: `ETAPA_BOARD_${etapa}_${status}`,
      origem: `usuario:${usuarioId}`,
      motivo: observacao,
      dados: { etapa, status },
      idempotenciaChave: `board-${pedidoId}-${etapa}-${status}-${agora.getTime()}`,
    })
  } catch (e) {
    console.error('⚠️ [pre-impressao] evento de etapa falhou (ignorado):', (e as Error)?.message)
  }

  // Board concluído? (relevantes do caminho) → sinaliza (sem forçar transição).
  const board = await obterBoard(empresaId, pedidoId)
  if (board.concluido) {
    try {
      await registrarEvento({
        empresaId,
        pedidoId,
        tipoEvento: 'PRE_IMPRESSAO_CONCLUIDA',
        origem: 'modulo:pre-impressao',
        dados: { caminho: board.caminho },
        idempotenciaChave: `pre-concluida-${pedidoId}`,
      })
    } catch (e) {
      console.error('⚠️ [pre-impressao] evento PRE_IMPRESSAO_CONCLUIDA falhou (ignorado):', (e as Error)?.message)
    }
  }

  return { etapa, status, boardConcluido: board.concluido }
}

// ── Faca do pedido (preenchida pela Pré-Impressão) ───────────────────────────

export interface FacaPedido {
  imagemFaca: string | null
  numeroMatriz: string | null
  produtoId: string | null
}

/** Lê a imagem da faca e o nº da matriz do pedido. empresaId explícito. */
export async function obterFacaPedido(empresaId: string, pedidoId: string): Promise<FacaPedido> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { imagemFaca: true, numeroMatriz: true, produtoId: true },
  })
  if (!p) throw new PreImpressaoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  return { imagemFaca: p.imagemFaca, numeroMatriz: p.numeroMatriz, produtoId: p.produtoId }
}

/**
 * Grava a faca (imagem + nº da matriz) feita pela Pré-Impressão:
 *  - no pedido; nos orçamentos vinculados (para aparecer no detalhe do orçamento);
 *  - na Ficha Master do produto (quando o pedido tem produto), para valer nos
 *    próximos pedidos de repetição.
 * Campos `undefined` não são alterados; `null` limpa.
 */
export async function salvarFacaPedido(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
  dados: { imagemFaca?: string | null; numeroMatriz?: string | null },
): Promise<FacaPedido & { fichaAtualizada: boolean }> {
  const atual = await obterFacaPedido(empresaId, pedidoId)

  const dataPedido: Record<string, unknown> = {}
  if (dados.imagemFaca !== undefined) dataPedido.imagemFaca = dados.imagemFaca
  if (dados.numeroMatriz !== undefined) dataPedido.numeroMatriz = dados.numeroMatriz?.trim() || null
  if (Object.keys(dataPedido).length === 0) return { ...atual, fichaAtualizada: false }

  let fichaAtualizada = false
  await prisma.$transaction(async (tx) => {
    await tx.pedidoProposta.update({ where: { id: pedidoId }, data: dataPedido })

    if (dados.imagemFaca !== undefined) {
      await tx.orcamentoGrafico.updateMany({
        where: { empresaId, pedidoPropostaId: pedidoId },
        data: { imagemFaca: dados.imagemFaca },
      })
    }

    // A Ficha Master do produto NÃO é alterada aqui: só recebe os dados depois
    // que o cliente aprova a arte (ver publicarFichaDoPedido).
  })

  try {
    await registrarEvento({
      empresaId,
      pedidoId,
      tipoEvento: 'FACA_ATUALIZADA',
      origem: `usuario:${usuarioId}`,
      dados: {
        imagem: dados.imagemFaca === undefined ? 'inalterada' : dados.imagemFaca ? 'definida' : 'removida',
        numeroMatriz: dados.numeroMatriz ?? null,
        fichaAtualizada,
      },
      idempotenciaChave: `faca-${pedidoId}-${Date.now()}`,
    })
  } catch (e) {
    console.error('⚠️ [pre-impressao] evento FACA_ATUALIZADA falhou (ignorado):', (e as Error)?.message)
  }

  const novo = await obterFacaPedido(empresaId, pedidoId)
  return { ...novo, fichaAtualizada }
}

// ── Ficha Master em RASCUNHO (Pré-Impressão) ─────────────────────────────────
// A Pré-Impressão preenche a ficha do produto no pedido. Ela só é publicada no
// cadastro do produto (FichaGraficaProduto) quando o cliente aprova a arte.

export interface DimensaoRascunho {
  tipo: 'PRODUTO_FINAL' | 'PLANIFICADO' | 'FOLHA'
  larguraMm: number | null
  alturaMm: number | null
  profundidadeMm: number | null
}

export interface FichaRascunho {
  cartao: string | null
  gramatura: string | null
  numCores: number | null
  coresDescricao: string | null
  acabamentos: string | null
  observacoes: string | null
  dimensoes: DimensaoRascunho[]
}

export interface FichaRascunhoView {
  rascunho: FichaRascunho
  imagemFaca: string | null
  numeroMatriz: string | null
  produtoId: string | null
  produtoProvisorio: boolean
  artePorClienteAprovada: boolean
  publicadaEm: Date | null
  siglaAcabado: string | null
}

const TIPOS_DIM = ['PRODUTO_FINAL', 'PLANIFICADO', 'FOLHA']

function txt(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, max) : null
}
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** Normaliza o JSON do rascunho (tolerante a lixo/ausência de campos). */
export function normalizarRascunho(raw: unknown): FichaRascunho {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const dims = Array.isArray(r.dimensoes) ? r.dimensoes : []
  return {
    cartao: txt(r.cartao, 200),
    gramatura: txt(r.gramatura, 60),
    numCores: (() => { const n = num(r.numCores); return n === null ? null : Math.min(20, Math.round(n)) })(),
    coresDescricao: txt(r.coresDescricao, 2000),
    acabamentos: txt(r.acabamentos, 4000),
    observacoes: txt(r.observacoes, 4000),
    dimensoes: dims
      .map((d) => d as Record<string, unknown>)
      .filter((d) => TIPOS_DIM.includes(String(d.tipo)))
      .slice(0, 10)
      .map((d) => ({
        tipo: d.tipo as DimensaoRascunho['tipo'],
        larguraMm: num(d.larguraMm),
        alturaMm: num(d.alturaMm),
        profundidadeMm: num(d.profundidadeMm),
      })),
  }
}

/**
 * Garante que o pedido tenha um PRODUTO (provisório quando criado aqui). Se o
 * pedido já tem produtoId, retorna. Senão cria um Produto PROVISORIO (inativo,
 * fora do uso normal), vincula ao pedido e retorna o id. Mantém histórico — o
 * provisório nunca é apagado; só é promovido a DEFINITIVO na aprovação da arte.
 */
async function garantirProdutoProvisorio(
  empresaId: string,
  pedido: { id: string; produtoId: string | null; numero: number; produtoNome: string | null; tipoEmbalagem: string | null },
): Promise<string> {
  if (pedido.produtoId) return pedido.produtoId
  const nome = (pedido.produtoNome || pedido.tipoEmbalagem || `Pedido ${pedido.numero}`).slice(0, 200)
  const codigo = `PROV-${pedido.numero}`
  const agora = new Date()

  const produtoId = await prisma.$transaction(async (tx) => {
    // Reaproveita um provisório já criado para este pedido (idempotência).
    const existente = await tx.produto.findFirst({
      where: { empresaId, pedidoPropostaOrigemId: pedido.id },
      select: { id: true },
    })
    if (existente) return existente.id
    // Evita colisão de código (PROV-<numero> único por empresa).
    const colisao = await tx.produto.findFirst({ where: { empresaId, codigo }, select: { id: true } })
    const codigoFinal = colisao ? `PROV-${pedido.numero}-${Date.now().toString().slice(-5)}` : codigo
    const prod = await tx.produto.create({
      data: {
        empresaId, codigo: codigoFinal, nome,
        status: false, // inativo enquanto provisório
        situacaoCadastro: 'PROVISORIO',
        pedidoPropostaOrigemId: pedido.id,
        provisorioDesde: agora,
        classificacaoPcp: 'PRODUTO_ACABADO',
      } as never,
      select: { id: true },
    })
    await tx.pedidoProposta.update({ where: { id: pedido.id }, data: { produtoId: prod.id } })
    return prod.id
  })

  try {
    await registrarEvento({
      empresaId, pedidoId: pedido.id,
      tipoEvento: 'PRODUTO_PROVISORIO_CRIADO',
      origem: 'modulo:pre-impressao',
      dados: { produtoId, codigo },
      idempotenciaChave: `prod-prov-${pedido.id}`,
    })
  } catch (e) {
    console.error('⚠️ [pre-impressao] evento PRODUTO_PROVISORIO_CRIADO falhou (ignorado):', (e as Error)?.message)
  }
  return produtoId
}

/** Lê o rascunho; se vazio, pré-preenche com o que o vendedor informou no pedido. */
export async function obterFichaRascunho(empresaId: string, pedidoId: string): Promise<FichaRascunhoView> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: {
      fichaRascunho: true, fichaPublicadaEm: true, imagemFaca: true, numeroMatriz: true,
      produtoId: true, aprovacaoArteEm: true, siglaAcabado: true,
      cartao: true, gramatura: true, acabamentos: true, matriz: true,
    },
  })
  if (!p) throw new PreImpressaoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')

  const rascunho = p.fichaRascunho
    ? normalizarRascunho(p.fichaRascunho)
    : normalizarRascunho({ cartao: p.cartao, gramatura: p.gramatura, acabamentos: p.acabamentos })

  let produtoProvisorio = false
  if (p.produtoId) {
    const prod = await prisma.produto.findFirst({
      where: { id: p.produtoId, empresaId },
      select: { situacaoCadastro: true },
    })
    produtoProvisorio = prod?.situacaoCadastro === 'PROVISORIO'
  }

  return {
    rascunho,
    imagemFaca: p.imagemFaca,
    numeroMatriz: p.numeroMatriz ?? p.matriz ?? null,
    produtoId: p.produtoId,
    produtoProvisorio,
    artePorClienteAprovada: !!p.aprovacaoArteEm,
    publicadaEm: p.fichaPublicadaEm,
    siglaAcabado: p.siglaAcabado,
  }
}

/**
 * Salva o rascunho no pedido (e a imagem da faca nos orçamentos vinculados).
 * NÃO escreve na Ficha Master do produto.
 */
export async function salvarFichaRascunho(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
  dados: { rascunho?: unknown; imagemFaca?: string | null; numeroMatriz?: string | null },
): Promise<FichaRascunhoView> {
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    // PedidoProposta não tem "descricao": pedir esse campo derrubava todo salvamento da Ficha Master (500).
    select: { id: true, produtoId: true, numero: true, produtoNome: true, tipoEmbalagem: true },
  })
  if (!pedido) throw new PreImpressaoError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')

  // Garante um produto PROVISÓRIO para este pedido (fica na tabela, inativo).
  const produtoId = await garantirProdutoProvisorio(empresaId, pedido)

  const data: Record<string, unknown> = {}
  if (dados.rascunho !== undefined) data.fichaRascunho = normalizarRascunho(dados.rascunho)
  if (dados.imagemFaca !== undefined) data.imagemFaca = dados.imagemFaca
  if (dados.numeroMatriz !== undefined) data.numeroMatriz = dados.numeroMatriz?.trim() || null

  const rascunhoNorm = dados.rascunho !== undefined ? normalizarRascunho(dados.rascunho) : null

  await prisma.$transaction(async (tx) => {
    if (Object.keys(data).length > 0) {
      await tx.pedidoProposta.update({ where: { id: pedidoId }, data })
      if (dados.imagemFaca !== undefined) {
        await tx.orcamentoGrafico.updateMany({
          where: { empresaId, pedidoPropostaId: pedidoId },
          data: { imagemFaca: dados.imagemFaca },
        })
      }
    }
    // Reflete a ficha no PRODUTO PROVISÓRIO (FichaGraficaProduto + dimensões).
    // Enquanto provisório, o produto está inativo e fora do uso normal.
    if (rascunhoNorm) {
      const fichaData = {
        cartao: rascunhoNorm.cartao, gramatura: rascunhoNorm.gramatura, numCores: rascunhoNorm.numCores,
        coresDescricao: rascunhoNorm.coresDescricao, acabamentos: rascunhoNorm.acabamentos,
        matrizManual: dados.numeroMatriz !== undefined ? (dados.numeroMatriz?.trim() || null) : undefined,
        imagemFaca: dados.imagemFaca !== undefined ? dados.imagemFaca : undefined,
        observacoes: rascunhoNorm.observacoes,
      }
      const ficha = await tx.fichaGraficaProduto.findFirst({ where: { empresaId, produtoId }, select: { id: true } })
      if (ficha) await tx.fichaGraficaProduto.update({ where: { id: ficha.id }, data: fichaData })
      else await tx.fichaGraficaProduto.create({ data: { empresaId, produtoId, ...fichaData } })

      await tx.dimensaoProduto.deleteMany({ where: { empresaId, produtoId } })
      if (rascunhoNorm.dimensoes.length > 0) {
        await tx.dimensaoProduto.createMany({
          data: rascunhoNorm.dimensoes.map((d) => ({ empresaId, produtoId, ...d })),
        })
      }
    }
  }, { timeout: 30000, maxWait: 10000 })

  try {
    await registrarEvento({
      empresaId,
      pedidoId,
      tipoEvento: 'FICHA_RASCUNHO_ATUALIZADA',
      origem: `usuario:${usuarioId}`,
      idempotenciaChave: `ficha-rascunho-${pedidoId}-${Date.now()}`,
    })
  } catch (e) {
    console.error('⚠️ [pre-impressao] evento FICHA_RASCUNHO_ATUALIZADA falhou (ignorado):', (e as Error)?.message)
  }
  return obterFichaRascunho(empresaId, pedidoId)
}

export interface ResultadoPublicacao {
  publicada: boolean
  motivo?: 'SEM_PRODUTO' | 'ARTE_NAO_APROVADA'
}

/**
 * Publica o rascunho na Ficha Master do produto (FichaGraficaProduto +
 * dimensões). Só quando a arte foi aprovada pelo cliente e o pedido tem produto.
 * Chamada pela aprovação do cliente (best-effort) e pelo botão manual.
 */
export async function publicarFichaDoPedido(
  empresaId: string,
  pedidoId: string,
  usuarioId?: string,
): Promise<ResultadoPublicacao> {
  const v = await obterFichaRascunho(empresaId, pedidoId)
  if (!v.artePorClienteAprovada) return { publicada: false, motivo: 'ARTE_NAO_APROVADA' }
  if (!v.produtoId) return { publicada: false, motivo: 'SEM_PRODUTO' }

  const produtoId = v.produtoId
  const r = v.rascunho
  const agora = new Date()
  await prisma.$transaction(async (tx) => {
    // A ficha já foi gravada no produto (provisório) a cada salvamento do board.
    // Garante que a versão aprovada esteja consolidada (idempotente).
    const fichaData = {
      cartao: r.cartao,
      gramatura: r.gramatura,
      numCores: r.numCores,
      coresDescricao: r.coresDescricao,
      acabamentos: r.acabamentos,
      matrizManual: v.numeroMatriz,
      imagemFaca: v.imagemFaca,
      observacoes: r.observacoes,
    }
    const ficha = await tx.fichaGraficaProduto.findFirst({
      where: { empresaId, produtoId },
      select: { id: true },
    })
    if (ficha) await tx.fichaGraficaProduto.update({ where: { id: ficha.id }, data: fichaData })
    else await tx.fichaGraficaProduto.create({ data: { empresaId, produtoId, ...fichaData } })

    if (r.dimensoes.length > 0) {
      await tx.dimensaoProduto.deleteMany({ where: { empresaId, produtoId } })
      await tx.dimensaoProduto.createMany({
        data: r.dimensoes.map((d) => ({ empresaId, produtoId, ...d })),
      })
    }

    // PROMOVE o produto provisório → DEFINITIVO e o ativa (entra no uso normal).
    // O histórico (provisorioDesde, pedido de origem) é preservado.
    await tx.produto.updateMany({
      where: { id: produtoId, empresaId, situacaoCadastro: 'PROVISORIO' },
      data: { situacaoCadastro: 'DEFINITIVO', status: true, definitivoEm: agora } as never,
    })
    await tx.pedidoProposta.update({ where: { id: pedidoId }, data: { fichaPublicadaEm: agora } })
  })

  try {
    await registrarEvento({
      empresaId,
      pedidoId,
      tipoEvento: 'FICHA_PUBLICADA',
      origem: usuarioId ? `usuario:${usuarioId}` : 'modulo:aprovacao-cliente',
      idempotenciaChave: `ficha-publicada-${pedidoId}-${Date.now()}`,
    })
  } catch (e) {
    console.error('⚠️ [pre-impressao] evento FICHA_PUBLICADA falhou (ignorado):', (e as Error)?.message)
  }
  return { publicada: true }
}
