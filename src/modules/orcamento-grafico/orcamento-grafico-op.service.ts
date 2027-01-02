// Emissão NATIVA de Ordem de Produção a partir de um Item de Orçamento Gráfico.
//
// TASK 21 (spec orcamento-grafico-op-relatorio-paridade §4.4 — frente D).
//
// Objetivo: a partir de um `ItemOrcamentoGrafico` (com 0..N `PlanoCalculoGrafico`),
// EMITIR (1ª via) ou REEMITIR uma `OrdemProducao` NATIVA do PCP, reusando os models
// existentes do PCP (`OrdemProducao`, `PlanoOrdemProducao`, `ItemOrdemProducao`,
// `EtapaOrdemProducao`, `ProgramacaoEntrega`) — SEM reescrever o PCP. A OP nasce em
// status `PROGRAMADA` para cair no painel de Programação do PCP (Req 9.6), com
// `origemImportacao = 'NATIVA_CALCULO'` e vínculo `orcamentoItemId = itemId` (Req 9.5).
//
// ─────────────────────────────────────────────────────────────────────────────
// MULTI-TENANT (Req 9.8 / steering ATENCAO-pontos-verificar.md): TODA leitura e
// escrita filtra/grava com o `empresaId` DO ORÇAMENTO DE ORIGEM (não o do usuário
// que clicou). O item é carregado por `{ id, empresaId }`; os planos por
// `{ itemId, empresaId }`; a OP (e todas as filhas) são gravadas com esse mesmo
// `empresaId`. Nunca confiamos só no prismaScoped (bypass p/ SUPER_ADMIN).
//
// ─────────────────────────────────────────────────────────────────────────────
// ESTRATÉGIA DE REEMISSÃO / IDEMPOTÊNCIA (Req 9.4 / 16.6) — documentada:
//
//   • 1ª EMISSÃO (não há OP vinculada ao item): cria a OP nova com número
//     sequencial por empresa (padrão `proximoNumeroOp`/adicionar-avulsa),
//     `via = 'PRIMEIRA'`, `revisao = 0`, `emitidaPorId/emitidaEm`.
//
//   • IDEMPOTÊNCIA: se já existe OP vinculada E a emissão NÃO implica mudança
//     (as opções persistentes — hoje só `opReserva` — já batem com a OP atual),
//     retornamos a OP existente SEM criar nada novo e SEM alterar nada
//     (Req 16.6). Isso evita duplicar/incrementar revisão à toa quando o
//     usuário clica "Emitir" 2× sem mudar nada.
//
//   • REEMISSÃO: se já existe OP vinculada E houve mudança (ex.: `opReserva`
//     diferente, ou o chamador força via `forcarReemissao`), tratamos como
//     REEMISSÃO: MANTÉM o número (Req 9.4), `via = 'REEMISSAO'`,
//     `revisao = revisao + 1`, grava `reemitidaPorId/reemitidaEm`. Para
//     simplicidade e segurança (não deixar filhas órfãs/divergentes), as filhas
//     (planos/etapas/itens/programação) são APAGADAS e RECRIADAS do estado atual
//     do item — o número e o histórico de emissão permanecem. Como a OP nativa
//     ainda não entrou em produção (nasce PROGRAMADA e é gerida por esta spec),
//     recriar as filhas é seguro; não há apontamentos a preservar neste fluxo.
//
// ─────────────────────────────────────────────────────────────────────────────
// OPÇÕES (Req 11) — tratamento nesta task:
//   • `opReserva`     → PERSISTE em `OrdemProducao.opReserva` (Req 11.3).
//   • `naoGerarPedido`→ nesta task NENHUM `PedidoVenda` é criado de qualquer
//                       forma (a criação de pedido não faz parte da emissão da
//                       OP aqui); a flag é só registrada como aviso informativo.
//   • `serieAutomatica` / `gerarEmArquivo` / `imprimirTracado` → por ora apenas
//                       registram comportamento (aviso informativo), SEM efeito
//                       colateral destrutivo (Req 11.1/11.4/11.5).
//
// SEÇÕES VAZIAS (Req 10.7): item sem planos / sem materiais / sem programação de
// entrega → a OP é gerada MESMO ASSIM e os `avisos[]` acumulam mensagens APENAS
// informativas (não bloqueia, não exige confirmação).

import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../../lib/prisma'
import { proximoNumeroOp } from '../ordem-producao/ordem-producao.service'
import { consumoMaterialOp } from './consumo-op.service'
import { verificarFolhaNasMaquinas } from '../pcp/formato-maquina.service'
import { carregarDadosParaEmissao } from '../pcp/dados-op/dados-op.service'
import { aplicarAjustes } from '../pcp/ajuste-producao/ajuste-producao.motor'
import {
  dataParaDate, entregasParaOp, montarObservacoesOp, pendenciasBloqueantes, primeiraEntrega, quantidadeExcedente,
  type ContextoTags, type DadosOp,
} from '../pcp/dados-op/dados-op.motor'

// ============================================================================
// TIPOS PÚBLICOS (design §4.4)
// ============================================================================

export interface OpcoesEmissaoOp {
  /** Não gerar PedidoVenda (Req 11.2). Nesta task nenhum pedido é criado — informativo. */
  naoGerarPedido?: boolean
  /** Marca a OP como reserva (Req 11.3) — persiste em OrdemProducao.opReserva. */
  opReserva?: boolean
  /** Imprimir traçado (Req 11.1) — sem efeito colateral nesta task (informativo). */
  imprimirTracado?: boolean
  /** Série automática (Req 11.4) — sem efeito colateral nesta task (informativo). */
  serieAutomatica?: boolean
  /** Gerar em arquivo (Req 11.5) — sem efeito colateral nesta task (informativo). */
  gerarEmArquivo?: boolean
  /**
   * Força o tratamento como REEMISSÃO mesmo quando as opções persistentes não
   * mudaram (usado quando o chamador sabe que o item mudou e quer regenerar a
   * OP). Não faz parte da assinatura do design (default false) — extensão
   * interna para o fluxo de rota/lote.
   */
  forcarReemissao?: boolean
  /**
   * Liberação por entrega (Pedido/Proposta > Liberar para o PCP): a OP sai com a quantidade e a
   * programação das entregas liberadas, em vez da quantidade do item e das entregas dos Dados da OP.
   */
  liberacao?: { quantidade: number; entregas: Array<{ data: string; quantidade: number }> }
}

export interface ResultadoEmissaoOp {
  op: { id: string; numero: number; via: string; revisao: number }
  avisos: string[]
}

/**
 * Erro de regra de negócio da emissão de OP. `statusCode` mapeável pela rota
 * (mesmo padrão de `TrocaSuporteError`/`ItemOrcamentoError`):
 *  - 404 → item não encontrado para a empresa
 *  - 400 → dados inconsistentes
 */
export class EmissaoOpError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    /** Ex.: 'DADOS_OP_INCOMPLETOS' — as telas usam para abrir o formulário de dados da OP. */
    public readonly code?: string,
  ) {
    super(message)
    this.name = 'EmissaoOpError'
  }
}

// Cliente de transação do Prisma (subconjunto usado aqui).
export type Tx = Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>

// ============================================================================
// HELPERS PUROS
// ============================================================================

function toNum(v: unknown, def = 0): number {
  if (v === null || v === undefined) return def
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : def
}

/** Lê o ResultadoOrcamento (Json) de um plano/item com segurança de tipo. */
interface ResultadoCalculoLike {
  encaixe?: {
    folhasNecessarias?: number
    aproveitamento?: number
    layout?: { folhaLarguraMm?: number; folhaAlturaMm?: number }
  }
  papel?: { pesoKg?: number; custo?: number }
  tinta?: { detalhePorCor?: Array<{ cor?: string; consumoKg?: number; custo?: number }> }
  maquinas?: { detalhePorEtapa?: Array<{ etapa?: string; setupMin?: number; operacaoMin?: number; custo?: number }> }
  acabamentosCentros?: { detalhePorEtapa?: Array<{ etapa?: string; setupMin?: number; operacaoMin?: number; custo?: number }> }
  matAcabamento?: { itens?: Array<{ nome?: string; natureza?: string; variavel?: number }> }
}

/** Folhas do item (plano único) e dos planos × máquinas de impressão e de acabamento. */
async function bloqueiosDeFormatoDoItem(
  empresaId: string,
  item: {
    maquinaId?: string | null; formatoCorteLarguraMm?: unknown; formatoCorteAlturaMm?: unknown; acabamentosRicos?: unknown
    planos?: Array<{ nome?: string; maquinaId?: string | null; formatoLarguraMm?: unknown; formatoAlturaMm?: unknown; acabamentosRicos?: unknown }>
  },
): Promise<string[]> {
  const conjuntos: Array<{ largura: number; altura: number; maquinaId: string | null | undefined; acab: unknown }> = []
  const planos = item.planos ?? []
  if (planos.length) {
    for (const p of planos) conjuntos.push({ largura: toNum(p.formatoLarguraMm), altura: toNum(p.formatoAlturaMm), maquinaId: p.maquinaId ?? item.maquinaId, acab: p.acabamentosRicos })
  } else {
    conjuntos.push({ largura: toNum(item.formatoCorteLarguraMm), altura: toNum(item.formatoCorteAlturaMm), maquinaId: item.maquinaId, acab: item.acabamentosRicos })
  }
  const erros: string[] = []
  for (const c of conjuntos) {
    if (!(c.largura > 0) || !(c.altura > 0)) continue
    const idsAcab = Array.isArray(c.acab) ? [...new Set(c.acab.map((x: any) => x?.acabamentoId).filter((x: unknown): x is string => typeof x === 'string'))] : []
    const centrosAcab = idsAcab.length
      ? (await prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: idsAcab } }, select: { centroProducaoId: true } })).map((x) => x.centroProducaoId)
      : []
    erros.push(...(await verificarFolhaNasMaquinas(empresaId, { largura: c.largura, altura: c.altura }, [c.maquinaId, ...centrosAcab])))
  }
  return [...new Set(erros)]
}

function lerResultado(json: unknown): ResultadoCalculoLike | null {
  if (!json || typeof json !== 'object') return null
  return json as ResultadoCalculoLike
}

function descricaoDoItem(item: { descricao: string | null; sequencia: number }): string {
  return item.descricao ?? `Item ${item.sequencia}`
}

/**
 * Contexto das tags da OP (linha, montagem, tiragem em folhas, formato, cores) a partir do item.
 * Em item multi-plano usa o 1º plano como referência das tags globais; cada plano guarda o seu próprio dado.
 */
async function montarContextoTags(
  empresaId: string,
  item: {
    produtoGraficoId: string | null
    numCores: number
    resultadoCalculo: unknown
    descricao: string | null
    sequencia: number
    orcamento: { clienteNome: string | null }
    planos?: Array<{ resultadoCalculo: unknown; formatoLarguraMm: unknown; formatoAlturaMm: unknown; numCores: number }>
    formatoCorteLarguraMm: Prisma.Decimal | null
    formatoCorteAlturaMm: Prisma.Decimal | null
    formatoSupLarguraMm: Prisma.Decimal | null
    formatoSupAlturaMm: Prisma.Decimal | null
  },
  produtoDescricao: string,
): Promise<ContextoTags> {
  let linhaNome: string | null = null
  if (item.produtoGraficoId) {
    const pg = await prisma.produtoGrafico.findFirst({
      where: { id: item.produtoGraficoId, empresaId },
      select: { linhaProdutoId: true },
    })
    if (pg?.linhaProdutoId) {
      const lp = await prisma.linhaProduto.findFirst({ where: { id: pg.linhaProdutoId, empresaId }, select: { nome: true } })
      linhaNome = lp?.nome ?? null
    }
  }
  const plano1 = item.planos?.[0]
  const res = lerResultado(plano1 ? plano1.resultadoCalculo : item.resultadoCalculo)
  const folhas = res?.encaixe?.folhasNecessarias != null ? toNum(res.encaixe.folhasNecessarias) : 0
  const aprov = res?.encaixe?.aproveitamento != null ? Math.round(toNum(res.encaixe.aproveitamento)) : 0
  const formato = plano1 && toNum(plano1.formatoLarguraMm) > 0 && toNum(plano1.formatoAlturaMm) > 0
    ? `${toNum(plano1.formatoLarguraMm)} x ${toNum(plano1.formatoAlturaMm)}`
    : formatoDoItem(item)
  const cores = (plano1 ? plano1.numCores : item.numCores) > 0 ? `${plano1 ? plano1.numCores : item.numCores}x0` : null
  return {
    clienteNome: item.orcamento.clienteNome ?? null,
    produtoDescricao,
    linhaNome,
    montagem: aprov > 0 ? aprov : null,
    tiragemFolhas: folhas > 0 ? folhas : null,
    formato,
    cores,
  }
}

// ============================================================================
// EMISSÃO NATIVA DE OP (Req 9/10/11/16.6)
// ============================================================================

/**
 * Emite (1ª via) ou reemite uma OP NATIVA a partir de um Item de Orçamento Gráfico.
 *
 * Idempotente por `(itemId, mesmas opções)`: a 2ª aplicação sem mudança NÃO
 * duplica nem altera a OP (Req 16.6).
 *
 * @param itemId     Item de Orçamento Gráfico de origem.
 * @param opcoes     Opções de emissão (Req 11).
 * @param usuarioId  Quem está emitindo/reemitindo.
 * @param empresaId  Empresa do ORÇAMENTO de origem (multi-tenant — Req 9.8).
 */
export async function emitirOpDoCalculo(
  itemId: string,
  opcoes: OpcoesEmissaoOp,
  usuarioId: string,
  empresaId: string,
): Promise<ResultadoEmissaoOp> {
  // 1. Carrega item + planos + orçamento pai, SEMPRE por empresaId (Req 9.8).
  const itemOrcado = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: itemId, empresaId },
    include: {
      orcamento: {
        select: {
          id: true,
          empresaId: true,
          numero: true,
          clienteId: true,
          clienteNome: true,
          vendedorId: true,
          pedidoVendaId: true,
          tipo: true,
        },
      },
      planos: { where: { empresaId }, orderBy: { sequencia: 'asc' } },
    },
  })

  if (!itemOrcado) {
    throw new EmissaoOpError('Item de orçamento não encontrado para esta empresa.', 404)
  }

  // Defesa extra de isolamento: o orçamento pai tem de ser da MESMA empresa.
  if (itemOrcado.orcamento.empresaId !== empresaId) {
    throw new EmissaoOpError('Item de orçamento não encontrado para esta empresa.', 404)
  }

  // Ajustes de producao feitos ANTES da emissao (PCP > Pedidos em Andamento): a OP ja nasce com eles.
  // O orcamento nao e alterado; so a copia em memoria usada para gerar a OP (spec pcp-ajuste-producao-op).
  const ajustesDoItem = await prisma.ajusteProducaoOp.findMany({
    where: { empresaId, itemOrcamentoId: itemId, ativo: true },
    select: { escopo: true, alvoId: true, campo: true, valorProducao: true },
  })
  const item = ajustesDoItem.length
    ? (() => {
        const v = aplicarAjustes(itemOrcado as never, itemOrcado.planos as never, ajustesDoItem as never) as unknown as {
          item: typeof itemOrcado
          planos: typeof itemOrcado.planos
        }
        return { ...v.item, planos: v.planos }
      })()
    : itemOrcado
  // Formato da folha × máquinas: bloqueia a emissão (sem liberação) quando alguma folha do item
  // ou dos planos não cabe na máquina de impressão ou nas dos acabamentos.
  const bloqueiosFormato = await bloqueiosDeFormatoDoItem(empresaId, item as any)
  if (bloqueiosFormato.length) {
    throw new EmissaoOpError(`Não é possível emitir a OP. ${bloqueiosFormato.join(' ')}`, 422)
  }

  const avisos: string[] = []

  // Opções apenas informativas nesta task (sem efeito colateral destrutivo).
  if (opcoes.naoGerarPedido) {
    avisos.push('Opção "não gerar pedido" registrada: nenhum pedido de venda é criado nesta emissão.')
  }
  if (opcoes.imprimirTracado) {
    avisos.push('Opção "imprimir traçado" registrada (sem efeito nesta emissão).')
  }
  if (opcoes.serieAutomatica) {
    avisos.push('Opção "série automática" registrada (sem efeito nesta emissão).')
  }
  if (opcoes.gerarEmArquivo) {
    avisos.push('Opção "gerar em arquivo" registrada (sem efeito nesta emissão).')
  }

  // 2. Verifica se JÁ existe OP vinculada ao item (por empresaId — Req 9.8).
  const opExistente = await prisma.ordemProducao.findFirst({
    where: { orcamentoItemId: itemId, empresaId },
    select: { id: true, numero: true, revisao: true, opReserva: true, via: true },
  })

  const opReservaDesejada = opcoes.opReserva ?? false

  // 2a. IDEMPOTÊNCIA (Req 16.6): OP já existe e nada muda → retorna sem alterar.
  if (opExistente && !opcoes.forcarReemissao && opExistente.opReserva === opReservaDesejada) {
    return {
      op: {
        id: opExistente.id,
        numero: opExistente.numero,
        via: opExistente.via ?? 'PRIMEIRA',
        revisao: opExistente.revisao,
      },
      avisos: [
        ...avisos,
        `OP ${opExistente.numero} já existente e sem alterações — emissão idempotente (nada foi duplicado nem alterado).`,
      ],
    }
  }

  // 2b. Dados de programação (entrega, prioridade, faca, cartão...): vêm do formulário "Dados da OP", que
  // substitui o que o PDF do Calcgraf trazia. Na 1ª emissão a data de entrega é obrigatória; na reemissão de
  // OP antiga (sem dados salvos) mantém o comportamento anterior.
  const dadosOp = await carregarDadosParaEmissao(empresaId, itemId)
  if (!opExistente) {
    const faltam = pendenciasBloqueantes(dadosOp)
    if (faltam.length) {
      throw new EmissaoOpError(
        `Informe os dados da OP antes de emitir: ${faltam.join(', ')}.`,
        409,
        'DADOS_OP_INCOMPLETOS',
      )
    }
  }
  if (!dadosOp) {
    avisos.push('Dados de programação não informados: OP reemitida sem alterar entrega, prioridade e tags.')
  }
  const tagsCtx = await montarContextoTags(empresaId, item as never, descricaoDoItem(item))
  const observacoesOp = dadosOp ? montarObservacoesOp(tagsCtx, dadosOp) : montarObservacoes(item, descricaoDoItem(item))
  // O modal de emissão envia opReserva=false por padrão; "reserva" marcada em qualquer um dos dois vale.
  const opReservaFinal = (opcoes.opReserva ?? false) || (dadosOp?.opReserva ?? false)

  // 3. Monta o bloco de faturamento (Req 10.6) a partir do orçamento/item.
  // As colunas de faturamento são curtas (VARCHAR 30): nunca gravar o UUID do cliente/pedido (36 caracteres),
  // senão a emissão estoura com "valor longo demais" assim que o orçamento tem cliente cadastrado.
  const pedidoInterno = await numeroDoPedidoDoItem(empresaId, item.id, item.orcamentoId)
  const faturamento = {
    faturamentoRazaoSocial: item.orcamento.clienteNome ? item.orcamento.clienteNome.slice(0, 200) : null,
    faturamentoCodCliente: null,
    faturamentoPedidoInterno: pedidoInterno,
    faturamentoFichaTecnica: item.siglaAcabado ? item.siglaAcabado.slice(0, 60) : null,
    // Prisma aceita number diretamente em campo Decimal (converte internamente).
    faturamentoQtdPorAcabado: item.conteudoVolume != null ? item.conteudoVolume : null,
  }

  const quantidade = opcoes.liberacao && opcoes.liberacao.quantidade > 0 ? opcoes.liberacao.quantidade : toNum(item.quantidade, 0)
  const descricaoItem = descricaoDoItem(item)
  const primeira = opcoes.liberacao?.entregas.length
    ? [...opcoes.liberacao.entregas].sort((a, b) => a.data.localeCompare(b.data))[0].data
    : dadosOp ? primeiraEntrega(dadosOp) : null
  // Sem dados (reemissão de OP antiga) cai no "agora" só na criação; na reemissão a data existente é preservada.
  const dataEntregaDaOp = primeira ? dataParaDate(primeira) : opExistente ? undefined : new Date()

  // 4. Executa tudo numa transação única (atômica), filtrada por empresaId.
  const resultado = await prisma.$transaction(async (tx) => {
    let opId: string
    let numero: number
    let via: string
    let revisao: number

    if (!opExistente) {
      // ── 1ª EMISSÃO ──────────────────────────────────────────────────────
      numero = await proximoNumeroOpTx(tx, empresaId)
      via = 'PRIMEIRA'
      revisao = 0
      const op = await tx.ordemProducao.create({
        data: {
          empresaId,
          numero,
          origemImportacao: 'NATIVA_CALCULO',
          orcamentoItemId: itemId,
          via,
          revisao,
          opReserva: opReservaFinal,
          emitidaPorId: usuarioId,
          emitidaEm: new Date(),
          status: 'PROGRAMADA', // cai no painel do PCP (Req 9.6)
          prioridade: dadosOp?.prioridade ?? 'NORMAL',
          quantidade,
          quantidadeExcedente: quantidadeExcedente(quantidade, dadosOp?.excedentePerc ?? null),
          unidadeMedida: 'UN',
          clienteId: item.orcamento.clienteId ?? undefined,
          referenciaExterna: `${item.orcamento.tipo === 'PRODUCAO' ? 'OGV' : 'OG'}-${Math.abs(item.orcamento.numero)}-${item.sequencia}`,
          observacoes: observacoesOp,
          dataEmissao: new Date(),
          dataEntregaPrevista: dataEntregaDaOp,
          dataEntregaOriginal: dataEntregaDaOp,
          criadoPorId: usuarioId,
          ...faturamento,
        },
        select: { id: true },
      })
      opId = op.id
    } else {
      // ── REEMISSÃO (mantém número, incrementa revisão) ─────────────────────
      numero = opExistente.numero
      via = 'REEMISSAO'
      revisao = opExistente.revisao + 1
      opId = opExistente.id

      // Apaga as filhas e recria do estado atual do item (estratégia documentada
      // no cabeçalho). A OP nativa nasce PROGRAMADA e é gerida por esta spec —
      // não há apontamentos a preservar neste fluxo.
      await tx.apontamentoEtapa.deleteMany({ where: { etapaOrdemProducao: { ordemProducaoId: opId } } })
      await tx.etapaOrdemProducao.deleteMany({ where: { ordemProducaoId: opId } })
      await tx.itemOrdemProducao.deleteMany({ where: { ordemProducaoId: opId } })
      await tx.programacaoEntrega.deleteMany({ where: { ordemProducaoId: opId } })
      await tx.planoOrdemProducao.deleteMany({ where: { ordemProducaoId: opId } })

      await tx.ordemProducao.update({
        where: { id: opId },
        data: {
          via,
          revisao,
          opReserva: opReservaFinal,
          reemitidaPorId: usuarioId,
          reemitidaEm: new Date(),
          quantidade,
          observacoes: observacoesOp,
          // Só sobrescreve entrega/prioridade/excedente quando há dados informados (OP antiga sem dados preserva o que tem).
          ...(dadosOp
            ? {
                prioridade: dadosOp.prioridade,
                quantidadeExcedente: quantidadeExcedente(quantidade, dadosOp.excedentePerc),
                ...(dataEntregaDaOp ? { dataEntregaPrevista: dataEntregaDaOp } : {}),
              }
            : {}),
          ...faturamento,
        },
      })
    }

    // ── Filhas: planos de produção, etapas, materiais, programação ──────────
    await criarFilhasDaOp(tx, {
      opId,
      empresaId,
      item,
      planos: item.planos,
      quantidade,
      descricaoItem,
      avisos,
      dadosOp,
      ...(opcoes.liberacao?.entregas.length ? { entregasOverride: opcoes.liberacao.entregas } : {}),
    })

    // Ajustes feitos antes da OP passam a apontar para ela (rastreio; o vinculo real e o item).
    await tx.ajusteProducaoOp.updateMany({
      where: { empresaId, itemOrcamentoId: itemId, ativo: true, ordemProducaoId: null },
      data: { ordemProducaoId: opId },
    })

    return { opId, numero, via, revisao }
  })

  return {
    op: { id: resultado.opId, numero: resultado.numero, via: resultado.via, revisao: resultado.revisao },
    avisos,
  }
}

/** Número do pedido/proposta do item (variação de produção usa o pedido de origem). Curto, para caber na coluna. */
async function numeroDoPedidoDoItem(empresaId: string, itemId: string, orcamentoId: string): Promise<string | null> {
  const variacao = await prisma.itemVariacaoProducao.findFirst({ where: { empresaId, itemId }, select: { pedidoPropostaId: true } })
  const pedido = await prisma.pedidoProposta.findFirst({
    where: variacao ? { id: variacao.pedidoPropostaId, empresaId } : { empresaId, orcamentoGraficoId: orcamentoId },
    select: { numero: true },
  })
  return pedido ? String(pedido.numero).slice(0, 30) : null
}

// ============================================================================
// NUMERAÇÃO SEQUENCIAL DENTRO DA TRANSAÇÃO
// ============================================================================

/**
 * Próximo número sequencial de OP por empresa (max + 1), DENTRO da transação —
 * mesmo padrão de `proximoNumeroOp`/`adicionar-avulsa`, mas usando o cliente
 * transacional para que a leitura e a criação sejam consistentes.
 */
async function proximoNumeroOpTx(tx: Tx, empresaId: string): Promise<number> {
  const ultima = await tx.ordemProducao.findFirst({
    where: { empresaId },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  return (ultima?.numero ?? 0) + 1
}

// ============================================================================
// OBSERVAÇÕES (tags, mesmo padrão do PCP — seção 1.6 do steering pcp-modulo)
// ============================================================================

/**
 * Monta as `observacoes` da OP com as tags estruturadas que o PCP já consome
 * (`[Cliente]`, `[Produto]`, etc.), para a OP nativa aparecer corretamente no
 * painel de Programação (que prioriza as tags sobre o relacionamento formal).
 */
function montarObservacoes(
  item: { orcamento: { clienteNome: string | null }; descricao: string | null },
  descricaoItem: string,
): string {
  const tags: string[] = []
  if (item.orcamento.clienteNome) tags.push(`[Cliente] ${item.orcamento.clienteNome}`)
  tags.push(`[Produto] ${descricaoItem}`)
  tags.push('[TipoOp] NATIVA_CALCULO')
  return tags.join('\n')
}

// ============================================================================
// CRIAÇÃO DAS FILHAS DA OP (planos / etapas / materiais / programação)
// ============================================================================

export interface CriarFilhasParams {
  opId: string
  empresaId: string
  item: Prisma.ItemOrcamentoGraficoGetPayload<{
    include: { planos: true; orcamento: true }
  }>
  planos: Prisma.PlanoCalculoGraficoGetPayload<{}>[]
  quantidade: number
  descricaoItem: string
  avisos: string[]
  /** Dados informados no formulário "Dados da OP" (null = não informados). */
  dadosOp: DadosOp | null
  /** Entregas liberadas pelo Comercial (substituem as dos Dados da OP). */
  entregasOverride?: Array<{ data: string; quantidade: number }>
}

/**
 * Cria as entidades-filhas da OP a partir do item e seus planos:
 *   • 1 `PlanoOrdemProducao` por `PlanoCalculoGrafico` (ou 1 implícito do item
 *     quando o item não tem planos);
 *   • `EtapaOrdemProducao` por plano com tempos Fixo/Variável de impressão e
 *     acabamento, extraídos do `resultadoCalculo` quando disponível;
 *   • `ItemOrdemProducao` por material (suporte/papel em KG via `consumoMaterialOp`
 *     com o suporte de PRODUÇÃO + tintas/pantones quando disponíveis);
 *   • `ProgramacaoEntrega` por entrega (quando houver dados de entrega).
 *
 * Seções vazias acumulam avisos informativos (Req 10.7) e NÃO bloqueiam.
 */
export async function criarFilhasDaOp(tx: Tx, p: CriarFilhasParams): Promise<void> {
  const { opId, empresaId, item, planos, quantidade, descricaoItem, avisos, dadosOp } = p

  // ── 1. Planos de produção ──────────────────────────────────────────────
  // Mapa planoCalculoId → planoOrdemProducaoId (para vincular etapas ao plano).
  const planoProducaoIdPorSeq = new Map<number, string>()

  if (planos.length > 0) {
    for (const plano of planos) {
      const res = lerResultado(plano.resultadoCalculo)
      const aproveitamento = res?.encaixe?.aproveitamento != null ? Math.round(toNum(res.encaixe.aproveitamento)) : null
      const pesoKg = res?.papel?.pesoKg != null ? toNum(res.papel.pesoKg) : null
      const suporteNome = await resolverNomeSuporte(tx, empresaId, plano.suporteProducaoId ?? plano.suporteId)

      const pop = await tx.planoOrdemProducao.create({
        data: {
          ordemProducaoId: opId,
          empresaId,
          nome: plano.nome,
          tipo: 'COMPONENTE',
          formato: `${toNum(plano.formatoLarguraMm)} x ${toNum(plano.formatoAlturaMm)}`,
          cores: plano.numCores > 0 ? `${plano.numCores}x0` : null,
          // A Programação conta em FOLHAS (tiragem); sem o dado do cálculo cai na quantidade.
          tiragem: res?.encaixe?.folhasNecessarias != null && toNum(res.encaixe.folhasNecessarias) > 0
            ? toNum(res.encaixe.folhasNecessarias)
            : quantidade,
          montagem: aproveitamento != null && aproveitamento > 0 ? String(aproveitamento) : null,
          matriz: dadosOp?.facaSituacao === 'EXISTENTE' ? dadosOp.numeroMatriz : null,
          material: suporteNome,
          gramatura: plano.gramatura != null ? toNum(plano.gramatura) : null,
          pesoKg,
          aproveitamento,
          sequencia: plano.sequencia,
        },
        select: { id: true },
      })
      planoProducaoIdPorSeq.set(plano.sequencia, pop.id)
    }
  } else {
    // Item SEM planos → cria 1 PlanoOrdemProducao IMPLÍCITO a partir do próprio
    // item (plano único). Escolha documentada: criar o plano implícito (em vez de
    // pular) mantém a OP consistente no painel (um subitem) e dá âncora às etapas.
    const res = lerResultado(item.resultadoCalculo)
    const aproveitamento = res?.encaixe?.aproveitamento != null ? Math.round(toNum(res.encaixe.aproveitamento)) : null
    const pesoKg = res?.papel?.pesoKg != null ? toNum(res.papel.pesoKg) : null
    const suporteNome = await resolverNomeSuporte(tx, empresaId, item.suporteProducaoId ?? item.suporteId)

    const pop = await tx.planoOrdemProducao.create({
      data: {
        ordemProducaoId: opId,
        empresaId,
        nome: descricaoItem.slice(0, 60),
        tipo: 'COMPONENTE',
        formato: formatoDoItem(item),
        cores: item.numCores > 0 ? `${item.numCores}x0` : null,
        tiragem: res?.encaixe?.folhasNecessarias != null && toNum(res.encaixe.folhasNecessarias) > 0
          ? toNum(res.encaixe.folhasNecessarias)
          : quantidade,
        montagem: aproveitamento != null && aproveitamento > 0 ? String(aproveitamento) : null,
        matriz: dadosOp?.facaSituacao === 'EXISTENTE' ? dadosOp.numeroMatriz : null,
        material: suporteNome,
        gramatura: item.gramatura != null ? toNum(item.gramatura) : null,
        pesoKg,
        aproveitamento,
        sequencia: 1,
      },
      select: { id: true },
    })
    planoProducaoIdPorSeq.set(1, pop.id)
    avisos.push('Item sem planos: 1 plano de produção implícito foi criado a partir do item.')
  }

  // ── 2. Etapas de produção (impressão + acabamento) por plano ────────────
  await criarEtapas(tx, { opId, empresaId, item, planos, planoProducaoIdPorSeq, avisos, tipoColagem: dadosOp?.tipoColagem ?? null })

  // ── 3. Materiais consumidos (ItemOrdemProducao) ─────────────────────────
  await criarMateriais(tx, { opId, empresaId, item, planos, quantidade, avisos })

  // ── 4. Programação de entrega ───────────────────────────────────────────
  // Vem do formulário "Dados da OP": as entregas parciais ou, sem elas, uma entrega com o total.
  const entregas = p.entregasOverride?.length ? p.entregasOverride : dadosOp ? entregasParaOp(dadosOp, quantidade) : []
  if (entregas.length === 0) {
    avisos.push('Sem programação de entrega informada: nenhuma entrega foi gerada na OP.')
  } else {
    await tx.programacaoEntrega.createMany({
      data: entregas.map((e) => ({
        ordemProducaoId: opId,
        dataEntrega: dataParaDate(e.data),
        quantidade: e.quantidade,
        status: 'PENDENTE',
      })),
    })
  }
}

/** Formato "L x A" a partir do formato de corte/suporte do item (ou null). */
function formatoDoItem(item: {
  formatoCorteLarguraMm: Prisma.Decimal | null
  formatoCorteAlturaMm: Prisma.Decimal | null
  formatoSupLarguraMm: Prisma.Decimal | null
  formatoSupAlturaMm: Prisma.Decimal | null
}): string | null {
  if (item.formatoCorteLarguraMm != null && item.formatoCorteAlturaMm != null) {
    return `${toNum(item.formatoCorteLarguraMm)} x ${toNum(item.formatoCorteAlturaMm)}`
  }
  if (item.formatoSupLarguraMm != null && item.formatoSupAlturaMm != null) {
    return `${toNum(item.formatoSupLarguraMm)} x ${toNum(item.formatoSupAlturaMm)}`
  }
  return null
}

/** Resolve o nome do suporte (descrição) para gravar em PlanoOrdemProducao.material. */
async function resolverNomeSuporte(tx: Tx, empresaId: string, suporteId: string | null): Promise<string | null> {
  return (await resolverSuporte(tx, empresaId, suporteId)).nome
}

/**
 * Nome e dados do papel do plano. O id pode ser do cadastro de suportes (SuporteGrafico) ou do cadastro de
 * preços de material (PrecoMateriaPrima, o que o combo "Suporte" do plano grava). empresaId explícito.
 */
async function resolverSuporte(
  tx: Tx,
  empresaId: string,
  suporteId: string | null,
): Promise<{ nome: string | null; suporteGraficoId: string | null; gramatura: number | null; precoKg: number | null }> {
  const vazio = { nome: null, suporteGraficoId: null, gramatura: null, precoKg: null }
  if (!suporteId) return vazio
  const sup = await tx.suporteGrafico.findFirst({ where: { id: suporteId, empresaId }, select: { id: true, codigo: true, descricao: true } })
  if (sup) return { ...vazio, nome: `${sup.codigo} - ${sup.descricao}`, suporteGraficoId: sup.id }
  const preco = await tx.precoMateriaPrima.findFirst({
    where: { id: suporteId, empresaId },
    select: { descricao: true, gramatura: true, precoUnitario: true },
  })
  if (!preco) return vazio
  return {
    nome: preco.descricao,
    suporteGraficoId: null,
    gramatura: preco.gramatura != null ? toNum(preco.gramatura) : null,
    precoKg: preco.precoUnitario != null ? toNum(preco.precoUnitario) : null,
  }
}

// ============================================================================
// ETAPAS (impressão + acabamento) por plano
// ============================================================================

interface CriarEtapasParams {
  opId: string
  empresaId: string
  item: CriarFilhasParams['item']
  planos: CriarFilhasParams['planos']
  planoProducaoIdPorSeq: Map<number, string>
  avisos: string[]
  /** Texto do tipo de colagem informado no formulário (gravado só nas etapas de centro COLAGEM). */
  tipoColagem: string | null
}

/**
 * Cria `EtapaOrdemProducao` por plano a partir do `resultadoCalculo`:
 *   • impressão (`maquinas.detalhePorEtapa`) com tempos Fixo (setup) / Variável
 *     (operação);
 *   • acabamento (`acabamentosCentros.detalhePorEtapa`).
 *
 * Cada etapa precisa de `centroProducaoId`. Usamos o `maquinaId` do plano/item
 * quando houver (para a etapa de impressão) — se não houver centro resolvível,
 * registramos aviso e NÃO criamos a etapa (Req 10.7, não bloqueia).
 */
async function criarEtapas(tx: Tx, p: CriarEtapasParams): Promise<void> {
  const { opId, empresaId, item, planos, planoProducaoIdPorSeq, avisos, tipoColagem } = p

  let sequenciaGlobal = 0

  const criarEtapasDeUmResultado = async (
    res: ResultadoCalculoLike | null,
    planoNome: string,
    planoOrdemProducaoId: string | undefined,
    maquinaId: string | null,
  ) => {
    if (!res) {
      avisos.push(`Plano "${planoNome}" sem resultado de cálculo: nenhuma etapa de produção foi gerada.`)
      return
    }

    // Resolve o centro de impressão (maquinaId do plano/item).
    let centroImpressaoId: string | null = null
    if (maquinaId) {
      const centro = await tx.centroProducao.findFirst({
        where: { id: maquinaId, empresaId },
        select: { id: true },
      })
      centroImpressaoId = centro?.id ?? null
      if (!centro) {
        avisos.push(`Plano "${planoNome}": máquina de impressão não encontrada para a empresa — etapa de impressão sem centro não foi criada.`)
      }
    }

    // Impressão.
    const impressao = res.maquinas?.detalhePorEtapa ?? []
    for (const et of impressao) {
      if (!centroImpressaoId) {
        avisos.push(`Plano "${planoNome}": etapa "${et.etapa ?? 'Impressão'}" sem centro de produção — não foi criada (Req 10.7).`)
        continue
      }
      sequenciaGlobal += 1
      await tx.etapaOrdemProducao.create({
        data: {
          ordemProducaoId: opId,
          sequencia: sequenciaGlobal,
          descricao: `${planoNome} / ${et.etapa ?? 'Impressão'}`.slice(0, 200),
          centroProducaoId: centroImpressaoId,
          tempoSetupMinutos: toNum(et.setupMin),
          tempoOperacaoCalculado: toNum(et.operacaoMin),
          status: 'PENDENTE',
          planoId: planoOrdemProducaoId ?? null,
        },
      })
    }

    // Acabamento (centros de acabamento ricos). Sem centroProducaoId resolvível
    // pelo nome → registra aviso e não cria (Req 10.7).
    const acab = res.acabamentosCentros?.detalhePorEtapa ?? []
    for (const et of acab) {
      const nome = et.etapa ?? 'Acabamento'
      // CentroProducao não tem campo `nome`: o nome da máquina é `descricao`.
      const centro = await tx.centroProducao.findFirst({
        where: { empresaId, descricao: { equals: nome, mode: 'insensitive' } },
        select: { id: true, tipoProcesso: { select: { codigo: true } } },
        orderBy: { codigo: 'asc' },
      })
      if (!centro) {
        avisos.push(`Plano "${planoNome}": etapa de acabamento "${nome}" sem centro de produção correspondente — não foi criada (Req 10.7).`)
        continue
      }
      sequenciaGlobal += 1
      await tx.etapaOrdemProducao.create({
        data: {
          ordemProducaoId: opId,
          sequencia: sequenciaGlobal,
          descricao: `${planoNome} / ${nome}`.slice(0, 200),
          centroProducaoId: centro.id,
          tempoSetupMinutos: toNum(et.setupMin),
          tempoOperacaoCalculado: toNum(et.operacaoMin),
          status: 'PENDENTE',
          planoId: planoOrdemProducaoId ?? null,
          ...(tipoColagem && centro.tipoProcesso?.codigo === 'COLAGEM' ? { tipoColagem } : {}),
        },
      })
    }
  }

  if (planos.length > 0) {
    for (const plano of planos) {
      await criarEtapasDeUmResultado(
        lerResultado(plano.resultadoCalculo),
        plano.nome,
        planoProducaoIdPorSeq.get(plano.sequencia),
        plano.maquinaId,
      )
    }
  } else {
    await criarEtapasDeUmResultado(
      lerResultado(item.resultadoCalculo),
      item.descricao ?? `Item ${item.sequencia}`,
      planoProducaoIdPorSeq.get(1),
      item.maquinaId,
    )
  }

  if (sequenciaGlobal === 0) {
    avisos.push('Nenhuma etapa de produção foi gerada (sem máquinas/acabamentos resolvíveis). A OP foi criada mesmo assim.')
  }
}

// ============================================================================
// MATERIAIS (ItemOrdemProducao) — suporte (KG) + tintas/pantones
// ============================================================================

interface CriarMateriaisParams {
  opId: string
  empresaId: string
  item: CriarFilhasParams['item']
  planos: CriarFilhasParams['planos']
  quantidade: number
  avisos: string[]
}

/**
 * Cria `ItemOrdemProducao` por material:
 *   • suporte/papel como material em KG — consumo calculado com o SUPORTE DE
 *     PRODUÇÃO via `consumoMaterialOp` (frente C), usando a geometria/folhas do
 *     `resultadoCalculo` e gramatura/preço do suporte real;
 *   • tintas/pantones a partir de `tinta.detalhePorCor` do resultado (quando
 *     disponível), em KG.
 */
async function criarMateriais(tx: Tx, p: CriarMateriaisParams): Promise<void> {
  const { opId, empresaId, item, planos, avisos } = p
  const materiais = await listarMateriaisDaOp(tx, { empresaId, item, planos })
  for (const m of materiais) {
    await tx.itemOrdemProducao.create({
      data: {
        ordemProducaoId: opId,
        empresaId,
        descricaoProduto: m.descricao.slice(0, 200),
        quantidade: m.quantidade,
        unidadeMedida: m.unidade,
        tipoMaterial: m.tipo,
        status: 'PENDENTE',
      },
    })
  }
  if (!materiais.length) {
    avisos.push('Nenhum material (suporte/tinta) foi gerado para a OP. A OP foi criada mesmo assim (Req 10.7).')
  }
}

/** Material que a OP consome (papel, tinta, chapa, material de acabamento). */
export interface MaterialDaOp {
  descricao: string
  quantidade: number
  unidade: string
  tipo: 'PAPEL' | 'TINTA' | 'VERNIZ' | 'COLA' | 'FACA' | 'OUTRO'
}

interface FonteMaterial {
  nome: string
  resultadoCalculo: unknown
  suporteProducaoId: string | null
  suporteId: string | null
  gramatura: unknown
  numCores: number
  maquinaId: string | null
}

function tipoDoMaterial(nome: string): MaterialDaOp['tipo'] {
  if (/verniz/i.test(nome)) return 'VERNIZ'
  if (/\bcola\b|adesiv/i.test(nome)) return 'COLA'
  if (/\bfaca\b/i.test(nome)) return 'FACA'
  return 'OUTRO'
}

/**
 * Materiais da OP a partir do cálculo de cada plano (ou do item, no plano único): papel do plano em KG,
 * tintas por cor, chapas da máquina de impressão (uma por cor) e materiais de acabamento do cálculo
 * (cola, verniz, filme...). Itens iguais em planos diferentes são somados. Só leitura; empresaId explícito.
 */
export async function listarMateriaisDaOp(
  db: Tx,
  p: {
    empresaId: string
    item: Omit<FonteMaterial, 'nome'> & { descricao: string | null; sequencia: number }
    planos: Array<FonteMaterial>
  },
): Promise<MaterialDaOp[]> {
  const { empresaId, item, planos } = p
  const porChave = new Map<string, MaterialDaOp>()
  const somar = (m: MaterialDaOp) => {
    if (!(m.quantidade > 0)) return
    const chave = `${m.descricao.toLowerCase()}|${m.unidade}`
    const atual = porChave.get(chave)
    if (atual) atual.quantidade = Math.round((atual.quantidade + m.quantidade) * 10000) / 10000
    else porChave.set(chave, { ...m })
  }

  const daFonte = async (f: FonteMaterial) => {
    const res = lerResultado(f.resultadoCalculo)
    if (!res) return

    // ── Papel do plano (KG) ──
    const folhas = res.encaixe?.folhasNecessarias != null ? toNum(res.encaixe.folhasNecessarias) : 0
    const idSuporte = f.suporteProducaoId ?? f.suporteId
    if (folhas > 0) {
      const sup = await resolverSuporte(db, empresaId, idSuporte)
      const preco = sup.suporteGraficoId
        ? await db.precoMateriaPrima.findFirst({
            where: { empresaId, suporteId: sup.suporteGraficoId, tipo: 'PAPEL', status: true },
            orderBy: { dataVigencia: 'desc' },
            select: { precoUnitario: true, gramatura: true },
          })
        : null
      const gramatura = preco?.gramatura != null ? toNum(preco.gramatura) : sup.gramatura ?? (f.gramatura != null ? toNum(f.gramatura) : 0)
      const precoKg = preco?.precoUnitario != null ? toNum(preco.precoUnitario) : sup.precoKg ?? 0
      const layout = res.encaixe?.layout
      const larguraFolhaM = layout?.folhaLarguraMm != null ? toNum(layout.folhaLarguraMm) / 1000 : 0
      const alturaFolhaM = layout?.folhaAlturaMm != null ? toNum(layout.folhaAlturaMm) / 1000 : 0
      let kg = 0
      if (larguraFolhaM > 0 && alturaFolhaM > 0 && gramatura > 0) {
        kg = consumoMaterialOp({ folhasNecessarias: folhas, larguraFolhaM, alturaFolhaM, gramatura, precoKg }).pesoKg
      } else if (res.papel?.pesoKg != null) {
        kg = toNum(res.papel.pesoKg)
      }
      somar({ descricao: sup.nome ?? `Suporte ${f.nome}`, quantidade: kg, unidade: 'KG', tipo: 'PAPEL' })
    }

    // ── Tintas por cor (KG) ──
    for (const t of res.tinta?.detalhePorCor ?? []) {
      somar({ descricao: `Tinta ${t.cor ?? ''}`.trim(), quantidade: toNum(t.consumoKg), unidade: 'KG', tipo: 'TINTA' })
    }

    // ── Chapas da impressão: uma por cor, identificadas pela máquina ──
    const temImpressao = (res.maquinas?.detalhePorEtapa ?? []).length > 0
    if (temImpressao && f.numCores > 0) {
      const maq = f.maquinaId
        ? await db.centroProducao.findFirst({ where: { id: f.maquinaId, empresaId }, select: { descricao: true } })
        : null
      somar({ descricao: `Chapa ${maq?.descricao ?? 'de impressão'}`, quantidade: f.numCores, unidade: 'PC', tipo: 'OUTRO' })
    }

    // ── Materiais de acabamento do cálculo (cola, verniz, filme, caixa...) ──
    for (const m of res.matAcabamento?.itens ?? []) {
      const nome = String(m.nome ?? '').trim()
      if (!nome) continue
      if (m.natureza === 'MATERIAL_KG') somar({ descricao: nome, quantidade: toNum(m.variavel), unidade: 'KG', tipo: tipoDoMaterial(nome) })
      else if (m.natureza === 'MATERIAL_UN') somar({ descricao: nome, quantidade: toNum(m.variavel), unidade: 'UN', tipo: tipoDoMaterial(nome) })
    }
  }

  if (planos.length > 0) for (const pl of planos) await daFonte(pl)
  else await daFonte({ ...item, nome: item.descricao ?? `Item ${item.sequencia}` })
  return [...porChave.values()]
}

// ============================================================================
// EMISSÃO EM LOTE (Req 11.7 / 11.8 — design §4.4)
// ============================================================================

export interface ResultadoItemLote {
  itemId: string
  status: 'ok' | 'erro'
  numero?: number
  via?: string
  revisao?: number
  motivo?: string
}

/**
 * Emite OP em lote para vários itens, aplicando as MESMAS opções a todos.
 * Conclui os sucessos; NÃO gera os que falharem (Req 11.8). Retorna o resultado
 * por item (ok/erro + número/motivo). Cada item é emitido independentemente —
 * a falha de um não interrompe os demais.
 *
 * Cada `emitirOpDoCalculo` já roda em sua PRÓPRIA transação (`prisma.$transaction`
 * interno), então um item que falha não corrompe/reverte os itens já concluídos.
 */
export async function emitirOpEmLote(
  itemIds: string[],
  opcoes: OpcoesEmissaoOp,
  usuarioId: string,
  empresaId: string,
): Promise<ResultadoItemLote[]> {
  const resultados: ResultadoItemLote[] = []
  for (const itemId of itemIds) {
    try {
      const r = await emitirOpDoCalculo(itemId, opcoes, usuarioId, empresaId)
      resultados.push({
        itemId,
        status: 'ok',
        numero: r.op.numero,
        via: r.op.via,
        revisao: r.op.revisao,
      })
    } catch (err) {
      const motivo =
        err instanceof EmissaoOpError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'erro desconhecido'
      resultados.push({ itemId, status: 'erro', motivo })
    }
  }
  return resultados
}
