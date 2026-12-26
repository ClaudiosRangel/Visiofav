import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { camposOrigem, type OrigemApontamento } from './origem-apontamento'
import {
  apontarProducao as apontarProducaoEtapa,
  concluirEtapa as concluirEtapaOperacional,
  pausarEtapa as pausarEtapaOperacional,
} from '../pcp/etapa-operacional.service'
import { SessaoTerminalError, validarCredenciaisSupervisorTerminal } from './sessao-terminal.service'
import {
  derivarInicial,
  calcularQuantidade,
  dataCivilBrasilia,
  ContadorError,
  type DerivarInicialResultado,
} from './contador-maquina.service'
import { resolverPlanejadoDaEtapa, tiragemDaEtapa, type ContagemResolvida } from '../pcp/base-contagem.service'
import { minutosDentroDoTurno } from '../pcp/tempo-trabalhavel.service'

/**
 * Regras de negócio exclusivas do Checkout de Apontamento (task 10 do spec
 * `checkout-apontamento`).
 *
 * Este service é a camada de validação do Checkout que roda **antes** de
 * delegar para `etapa-operacional.service.ts` (`iniciarEtapa`,
 * `pausarEtapa`, `apontarProducao`, `concluirEtapa`) — nunca duplicando
 * essas 4 operações. As funções aqui implementam apenas o que o painel
 * interno do PCP não resolve: filtro de etapa por Terminal, setup como
 * evento próprio, bloqueio de sequência entre etapas dependentes,
 * múltiplos operadores simultâneos, apontamento retroativo auditável,
 * pendência de material e alerta de parada prolongada (ver design.md,
 * seção "Components and Interfaces" > "Rotas novas do Checkout").
 *
 * Padrão de erro: classe de erro customizada `CheckoutError` com
 * `statusCode` + `message`, seguindo o mesmo padrão idiomático já usado
 * neste spec em `EtapaOperacionalError` (`etapa-operacional.service.ts`),
 * `PinOperadorError` (`pin-operador.service.ts`) e `SessaoTerminalError`
 * (`sessao-terminal.service.ts`). É a classe de erro única para TODO este
 * `checkout.service.ts` — as demais funções deste arquivo (setup,
 * apontamento, parada, bloqueio de sequência, operadores ativos,
 * retroativo, pendência de material, alerta) devem reutilizá-la, nunca
 * criar uma nova classe de erro por subtarefa. Quem chama estas funções
 * (rotas de `checkout.routes.ts`) deve envolver a chamada em `try/catch`,
 * capturar `CheckoutError` e responder com `err.statusCode` +
 * `{ message: err.message }`.
 *
 * IMPORTANTE — regra central de isolamento multi-tenant (Requirements
 * 5.2, 17.1, 17.2): toda função deste service que recebe um `etapaId`
 * SEMPRE deve resolvê-lo através de `buscarEtapaDoTerminal`, nunca com uma
 * query direta a `prisma.etapaOrdemProducao` sem os dois filtros
 * (`centroProducaoId` da sessão do Terminal **e**
 * `ordemProducao.empresaId` da empresa do Token_Checkout). Os dois
 * filtros são ADITIVOS, não alternativos — ver design.md, seção
 * "Isolamento Multi-tenant", item 2. Etapa inexistente e etapa existente
 * mas de outro centro/empresa devem resultar exatamente no mesmo erro 404
 * (`CheckoutError`), propositalmente indistinguível (Property 5 do
 * design.md).
 */

export class CheckoutError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
    this.name = 'CheckoutError'
  }
}

/**
 * Resolve uma `EtapaOrdemProducao` restrita ao Terminal do
 * `Token_Checkout` da requisição — filtrando simultaneamente por
 * `centroProducaoId` (Centro_Producao vinculado à Sessão_Terminal) e por
 * `ordemProducao.empresaId` (empresa do token). Os dois filtros são
 * aditivos: uma etapa que pertença à empresa correta mas a outro centro
 * (ou vice-versa) não é encontrada.
 *
 * Retorna a etapa com a `ordemProducao` relacionada incluída (campos
 * `id`, `empresaId`, `status` e `quantidade`, úteis para os consumidores
 * futuros deste service — ex.: bloqueio de sequência precisa saber se a
 * OP está `CANCELADA`, apontamentos precisam da quantidade planejada da
 * OP).
 *
 * Lança `CheckoutError` 404 tanto quando a etapa não existe quanto quando
 * existe mas pertence a outro centro/empresa — a resposta é
 * propositalmente idêntica nos dois casos, para não revelar a existência
 * de uma etapa fora do escopo do Terminal (Requirement 5.2, 17.1, 17.2;
 * Property 5 do design.md).
 *
 * Usada por todas as demais funções deste service que recebem um
 * `etapaId` — nunca fazer uma query direta a `etapaOrdemProducao` sem os
 * dois filtros abaixo.
 */
export async function buscarEtapaDoTerminal(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
) {
  const etapa = await prisma.etapaOrdemProducao.findFirst({
    where: {
      id: etapaId,
      centroProducaoId: checkoutUser.centroProducaoId,
      ordemProducao: { empresaId: checkoutUser.empresaId },
    },
    include: {
      ordemProducao: {
        select: { id: true, empresaId: true, status: true, quantidade: true },
      },
    },
  })

  if (!etapa) {
    throw new CheckoutError(404, 'Etapa não encontrada')
  }

  return etapa
}

/**
 * Extrai o nome do produto das observações da OP (tag `[Produto]`), mesmo
 * padrão/prioridade já usado em `etapa-operacional.routes.ts` >
 * `GET /programacao/painel` (`extrairProdutoObs`) — a tag das observações
 * tem prioridade sobre o relacionamento formal `produtoId`, pois OPs
 * importadas via PDF frequentemente não têm `produtoId` vinculado a
 * cadastro (ver `pcp-modulo.md`, seção 1.6).
 */
function extrairProdutoObsPainel(obs: string | null): string | null {
  if (!obs) return null
  const m = obs.match(/\[Produto\]\s*(.+?)(?:\n|$)/)
  return m ? m[1].trim() : null
}

export interface EtapaPainelCheckout {
  id: string
  ordemProducaoId: string
  opNumero: string
  produtoNome: string | null
  descricao: string
  sequencia: number
  status: string
  posicaoFila: number | null
  quantidade: number
  unidade: string
  quantidadeProduzida: number
  quantidadePerda: number
  prioridade: string
  /** Base de contagem por Tipo de Processo (COLAGEM→Unidade; demais→Tiragem). */
  contagem: ContagemResolvida
}

/**
 * Lista as Etapas do painel do Checkout, restritas ao `Centro_Producao`
 * vinculado à Sessão_Terminal ativa (Requirement 5.4) e à empresa do
 * Token_Checkout (Requirement 17.1) — os mesmos dois filtros aditivos de
 * `buscarEtapaDoTerminal`, aqui aplicados a uma consulta de MÚLTIPLAS
 * etapas em vez de uma única.
 *
 * Reaproveita os mesmos status/ordenação já usados pelo painel de
 * Programação do PCP (`GET /pcp/programacao/painel`, documentado em
 * `pcp-modulo.md`, seção 4.1): etapas com `status` em `PENDENTE`,
 * `EM_ANDAMENTO` ou `PAUSADA`, ordenadas por `posicaoFila` (asc, nulls
 * last), depois prioridade da OP (desc) e sequência (asc).
 *
 * Retorna apenas os campos necessários para o card da etapa na tela do
 * Operador (Requirement 14.3 — mínimo de campos por tela): identificação
 * da OP/produto, descrição da etapa, status, posição na fila e
 * quantidade produzida/prevista.
 */
/** Requisição de Corte (RC) exibida no painel do checkout da Cortadeira/Guilhotina. */
export interface RcPainelCheckout {
  id: string
  numero: string           // "2/2026"
  numeroExibicao: string   // "RC-002"
  status: string
  nomeProduto: string
  fabricanteCartao: string
  estagio: 'CORTE' | 'GUILHOTINA'
  qtdFolhasCortadeira: number | null
  qtdFolhasGuilhotina: number | null
  dataInicioCorte: Date | null
  dataFimCorte: Date | null
  dataInicioGuilhotina: Date | null
  // Base de contagem (RC = corte → sempre Tiragem/folhas).
  contagem: ContagemResolvida
}

/** Formata "NN/AAAA" como "RC-NNN" (mesma regra da lista de OPs). */
function formatarNumeroRc(numero: string): string {
  const seq = String(numero || '').split('/')[0].replace(/\D/g, '')
  return `RC-${seq.padStart(3, '0')}`
}

/**
 * Lista as Requisições de Corte (RC) que estão na fila DO CENTRO do terminal.
 * - Estágio CORTE: a RC aparece no seu `centroProducaoId` (a cortadeira).
 * - Estágio GUILHOTINA: aparece no `guilhotinaDestinoId` (o refile).
 * Só RCs LIBERADA/EM_PRODUCAO. Isolamento por empresaId da sessão.
 * A base de contagem da RC é sempre TIRAGEM (corte conta folhas).
 */
export async function listarRcsDoCheckout(
  checkoutUser: { empresaId: string; centroProducaoId: string },
): Promise<RcPainelCheckout[]> {
  const rcs = await prisma.requisicaoCorte.findMany({
    where: {
      empresaId: checkoutUser.empresaId,
      status: { in: ['LIBERADA', 'EM_PRODUCAO'] },
    },
    orderBy: [{ posicaoFila: { sort: 'asc', nulls: 'last' } }, { criadoEm: 'asc' }],
  })

  return rcs
    .map((rc) => {
      const r = rc as any
      const estagio: 'CORTE' | 'GUILHOTINA' =
        r.dataFimCorte && r.guilhotinaDestinoId && !r.dataFimGuilhotina ? 'GUILHOTINA' : 'CORTE'
      // Em CORTE a RC pertence à cortadeira (centroProducaoId); em GUILHOTINA,
      // ao centro guilhotina destino.
      const centroDaFila = estagio === 'GUILHOTINA' ? r.guilhotinaDestinoId : r.centroProducaoId
      return { rc, r, estagio, centroDaFila }
    })
    .filter(({ centroDaFila }) => centroDaFila === checkoutUser.centroProducaoId)
    .map(({ rc, r, estagio }) => {
      // Base TIRAGEM: planejado = folhas (da etapa de corte ou guilhotina).
      const planejadoFolhas = estagio === 'GUILHOTINA'
        ? Number(r.qtdFolhasGuilhotina) || Number(r.qtdFolhasCortadeira) || 0
        : Number(r.qtdFolhasCortadeira) || 0
      const contagem = resolverPlanejadoDaEtapa(
        { tipoProcessoCodigo: 'CORTADEIRA', quantidadePrevista: 0, quantidadeProduzida: 0 },
        { tiragem: planejadoFolhas },
        { quantidade: planejadoFolhas },
      )
      return {
        id: rc.id,
        numero: rc.numero,
        numeroExibicao: formatarNumeroRc(rc.numero),
        status: rc.status,
        nomeProduto: rc.nomeProduto,
        fabricanteCartao: rc.fabricanteCartao,
        estagio,
        qtdFolhasCortadeira: r.qtdFolhasCortadeira != null ? Number(r.qtdFolhasCortadeira) : null,
        qtdFolhasGuilhotina: r.qtdFolhasGuilhotina != null ? Number(r.qtdFolhasGuilhotina) : null,
        dataInicioCorte: r.dataInicioCorte ?? null,
        dataFimCorte: r.dataFimCorte ?? null,
        dataInicioGuilhotina: r.dataInicioGuilhotina ?? null,
        contagem,
      }
    })
}

/**
 * Resolve uma RC garantindo que ela pertence à empresa do terminal e que o
 * centro do terminal é o centro CORRENTE da RC (cortadeira em CORTE, ou
 * guilhotina destino em GUILHOTINA). Lança CheckoutError 404 caso contrário.
 */
async function buscarRcDoTerminal(
  rcId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
) {
  const rc = await prisma.requisicaoCorte.findFirst({
    where: { id: rcId, empresaId: checkoutUser.empresaId },
  })
  if (!rc) throw new CheckoutError(404, 'Requisição de corte não encontrada')
  const r = rc as any
  const estagio: 'CORTE' | 'GUILHOTINA' =
    r.dataFimCorte && r.guilhotinaDestinoId && !r.dataFimGuilhotina ? 'GUILHOTINA' : 'CORTE'
  const centroDaFila = estagio === 'GUILHOTINA' ? r.guilhotinaDestinoId : r.centroProducaoId
  if (centroDaFila !== checkoutUser.centroProducaoId) {
    throw new CheckoutError(404, 'Requisição de corte não pertence à fila deste terminal')
  }
  return { rc, estagio }
}

/** Iniciar o corte da RC no checkout (dataInicioCorte; status EM_PRODUCAO). */
export async function iniciarCorteRc(rcId: string, checkoutUser: { empresaId: string; centroProducaoId: string }) {
  await buscarRcDoTerminal(rcId, checkoutUser)
  return prisma.requisicaoCorte.update({
    where: { id: rcId },
    data: { status: 'EM_PRODUCAO', dataInicioCorte: new Date() } as any,
  })
}

/**
 * Concluir o corte da RC. Se houver guilhotina destino, a RC segue para a fila
 * da guilhotina (continua EM_PRODUCAO, estágio GUILHOTINA pelas datas). Sem
 * guilhotina destino, encerra como CONCLUIDA. `qtdFolhasCortadeira` opcional
 * registra a quantidade real cortada (base Tiragem).
 */
export async function concluirCorteRc(
  rcId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
  dados?: { qtdFolhasCortadeira?: number },
) {
  const { rc } = await buscarRcDoTerminal(rcId, checkoutUser)
  const temGuilhotina = Boolean((rc as any).guilhotinaDestinoId)
  const posicaoGuilhotina = temGuilhotina
    ? await proximaPosicaoFilaCheckout(checkoutUser.empresaId, (rc as any).guilhotinaDestinoId)
    : null
  return prisma.requisicaoCorte.update({
    where: { id: rcId },
    data: {
      dataFimCorte: new Date(),
      ...(dados?.qtdFolhasCortadeira != null ? { qtdFolhasCortadeira: dados.qtdFolhasCortadeira } : {}),
      ...(temGuilhotina
        ? { status: 'EM_PRODUCAO', posicaoFila: posicaoGuilhotina }
        : { status: 'CONCLUIDA' }),
    } as any,
  })
}

/** Iniciar o refile na guilhotina (dataInicioGuilhotina). */
export async function iniciarGuilhotinaRc(rcId: string, checkoutUser: { empresaId: string; centroProducaoId: string }) {
  await buscarRcDoTerminal(rcId, checkoutUser)
  return prisma.requisicaoCorte.update({
    where: { id: rcId },
    data: { dataInicioGuilhotina: new Date() } as any,
  })
}

/** Concluir o refile na guilhotina: RC vira CONCLUIDA. */
export async function concluirGuilhotinaRc(
  rcId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
  dados?: { qtdFolhasGuilhotina?: number },
) {
  await buscarRcDoTerminal(rcId, checkoutUser)
  return prisma.requisicaoCorte.update({
    where: { id: rcId },
    data: {
      dataFimGuilhotina: new Date(),
      status: 'CONCLUIDA',
      ...(dados?.qtdFolhasGuilhotina != null ? { qtdFolhasGuilhotina: dados.qtdFolhasGuilhotina } : {}),
    } as any,
  })
}

/** Próxima posição no fim da fila de um centro (RCs + etapas), p/ a guilhotina. */
async function proximaPosicaoFilaCheckout(empresaId: string, centroProducaoId: string): Promise<number> {
  const [maxRc, maxEtapa] = await Promise.all([
    prisma.requisicaoCorte.aggregate({
      where: { empresaId, status: { in: ['LIBERADA', 'EM_PRODUCAO'] }, guilhotinaDestinoId: centroProducaoId },
      _max: { posicaoFila: true },
    }),
    prisma.etapaOrdemProducao.aggregate({
      where: {
        status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] },
        centroProducaoId,
        ordemProducao: { empresaId, status: { in: ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO'] } },
      },
      _max: { posicaoFila: true },
    }),
  ])
  return Math.max(maxRc._max.posicaoFila || 0, maxEtapa._max.posicaoFila || 0) + 1
}

/**
 * Dados do Centro de Produção (máquina) vinculado à Sessão_Terminal — para o
 * checkout exibir claramente em qual máquina o terminal está logado.
 * Isolamento por empresaId da sessão.
 */
export async function dadosDaSessaoCheckout(
  checkoutUser: { empresaId: string; centroProducaoId: string },
): Promise<{ centroId: string; codigo: string; descricao: string; tipoProcesso: string | null }> {
  const centro = await prisma.centroProducao.findFirst({
    where: { id: checkoutUser.centroProducaoId, empresaId: checkoutUser.empresaId },
    select: {
      id: true,
      codigo: true,
      descricao: true,
      tipoProcesso: { select: { descricao: true } },
    },
  })
  if (!centro) {
    throw new CheckoutError(404, 'Centro de produção da sessão não encontrado.')
  }
  return {
    centroId: centro.id,
    codigo: centro.codigo,
    descricao: centro.descricao,
    tipoProcesso: centro.tipoProcesso?.descricao ?? null,
  }
}

export async function listarPainelCheckout(
  checkoutUser: { empresaId: string; centroProducaoId: string },
): Promise<EtapaPainelCheckout[]> {
  const etapas = await prisma.etapaOrdemProducao.findMany({
    where: {
      centroProducaoId: checkoutUser.centroProducaoId,
      status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] },
      // Mesma regra do painel de Programação do ERP: só etapas de OPs nos
      // status que entram na fila (PROGRAMADA/LIBERADA/EM_PRODUCAO). Sem isso,
      // o checkout listava OPs de outros status (RASCUNHO/PLANEJADA), em ordem
      // diferente da programação da máquina — reportado pelo Caio.
      ordemProducao: {
        empresaId: checkoutUser.empresaId,
        status: { in: ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO'] },
      },
    },
    include: {
      ordemProducao: {
        select: {
          numero: true,
          referenciaExterna: true,
          produtoId: true,
          quantidade: true,
          unidadeMedida: true,
          prioridade: true,
          observacoes: true,
        },
      },
      // Base de contagem: código do tipo de processo do centro + tiragem do plano.
      centroProducao: { select: { tipoProcesso: { select: { codigo: true } } } },
      plano: { select: { tiragem: true } },
    },
    orderBy: [
      { posicaoFila: { sort: 'asc', nulls: 'last' } },
      { ordemProducao: { prioridade: 'desc' } },
      { sequencia: 'asc' },
    ],
  })

  if (etapas.length === 0) {
    return []
  }

  const produtoIds = [
    ...new Set(etapas.map((e) => e.ordemProducao.produtoId).filter((id): id is string => id !== null)),
  ]
  const produtos =
    produtoIds.length > 0
      ? await prisma.produto.findMany({ where: { id: { in: produtoIds } }, select: { id: true, codigo: true, nome: true } })
      : []
  const produtoMap = new Map(produtos.map((p) => [p.id, `${p.codigo} - ${p.nome}`]))

  return etapas.map((etapa) => {
    const quantidade =
      Number(etapa.quantidadePrevista) > 0 ? Number(etapa.quantidadePrevista) : Number(etapa.ordemProducao.quantidade)

    return {
      id: etapa.id,
      ordemProducaoId: etapa.ordemProducaoId,
      opNumero: etapa.ordemProducao.referenciaExterna || String(etapa.ordemProducao.numero),
      produtoNome:
        extrairProdutoObsPainel(etapa.ordemProducao.observacoes) ||
        (etapa.ordemProducao.produtoId ? produtoMap.get(etapa.ordemProducao.produtoId) ?? null : null),
      descricao: etapa.descricao,
      sequencia: etapa.sequencia,
      status: etapa.status,
      posicaoFila: etapa.posicaoFila,
      quantidade,
      unidade: etapa.ordemProducao.unidadeMedida,
      quantidadeProduzida: Number(etapa.quantidadeProduzida),
      quantidadePerda: Number(etapa.quantidadePerda),
      prioridade: etapa.ordemProducao.prioridade,
      contagem: resolverPlanejadoDaEtapa(
        {
          tipoProcessoCodigo: etapa.centroProducao?.tipoProcesso?.codigo ?? null,
          quantidadePrevista: Number(etapa.quantidadePrevista) || 0,
          quantidadeProduzida: Number(etapa.quantidadeProduzida) || 0,
          tiragemPrevista: (etapa as any).tiragemPrevista != null ? Number((etapa as any).tiragemPrevista) : null,
        },
        {
          tiragem: tiragemDaEtapa(
            etapa.ordemProducao.observacoes,
            Number(etapa.quantidadePrevista) > 0 ? Number(etapa.quantidadePrevista) : Number(etapa.ordemProducao.quantidade) || 0,
            (etapa as any).tiragemPrevista != null ? Number((etapa as any).tiragemPrevista) : etapa.plano?.tiragem != null ? Number(etapa.plano.tiragem) : null,
          ),
        },
        { quantidade: Number(etapa.ordemProducao.quantidade) || 0 },
      ),
    }
  })
}

/**
 * Verifica se há um `ApontamentoEtapa` tipo `SETUP` em aberto (setupInicio
 * preenchido e setupFim ainda nulo) para a etapa informada.
 *
 * Exportada para ser reutilizada por `registrarApontamentoProducao`
 * (task 10.5), que deve bloquear apontamento de tipo `PRODUCAO` enquanto
 * houver um setup em aberto para a etapa (Requirement 6.4).
 */
export async function existeSetupEmAberto(etapaId: string): Promise<boolean> {
  const setupAberto = await prisma.apontamentoEtapa.findFirst({
    where: {
      etapaOrdemProducaoId: etapaId,
      tipo: 'SETUP',
      setupInicio: { not: null },
      setupFim: null,
    },
  })

  return setupAberto !== null
}

/**
 * Inicia o setup de uma Etapa como um evento próprio, distinto da
 * produção (Requirement 6.1).
 *
 * Exige que a etapa esteja `PENDENTE` ou `PAUSADA` e que não haja um
 * setup já em aberto para ela (Requirement 6.2). O `empresaId` gravado no
 * `ApontamentoEtapa` é sempre o da Ordem de Produção real (resolvida via
 * `buscarEtapaDoTerminal`), nunca o `empresaId` do usuário que autenticou
 * a Sessão_Terminal (design.md, seção "Isolamento Multi-tenant", item 3).
 */
export async function iniciarSetup(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string; origem?: OrigemApontamento },
) {
  const etapa = await buscarEtapaDoTerminal(etapaId, checkoutUser)

  if (!['PENDENTE', 'PAUSADA'].includes(etapa.status)) {
    throw new CheckoutError(400, `Setup não pode ser iniciado. Status atual da etapa: ${etapa.status}`)
  }

  if (await existeSetupEmAberto(etapaId)) {
    throw new CheckoutError(400, 'Já existe um setup em aberto para esta etapa')
  }

  return prisma.apontamentoEtapa.create({
    data: {
      etapaOrdemProducaoId: etapaId,
      empresaId: etapa.ordemProducao.empresaId,
      tipo: 'SETUP',
      setupInicio: new Date(),
      ...(checkoutUser.origem?.funcionarioId ? { funcionarioId: checkoutUser.origem.funcionarioId } : {}),
      ...camposOrigem(checkoutUser.origem),
    },
  })
}

/**
 * Finaliza o setup em aberto de uma Etapa, gravando `setupFim` e
 * calculando `setupDuracaoMinutos` (Requirement 6.3).
 */
export async function finalizarSetup(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
) {
  await buscarEtapaDoTerminal(etapaId, checkoutUser)

  const setupAberto = await prisma.apontamentoEtapa.findFirst({
    where: {
      etapaOrdemProducaoId: etapaId,
      tipo: 'SETUP',
      setupInicio: { not: null },
      setupFim: null,
    },
    orderBy: { setupInicio: 'desc' },
  })

  if (!setupAberto || !setupAberto.setupInicio) {
    throw new CheckoutError(400, 'Não há setup em aberto para esta etapa')
  }

  const setupFim = new Date()
  const setupDuracaoMinutos = Math.round(
    (setupFim.getTime() - setupAberto.setupInicio.getTime()) / 60000,
  )

  return prisma.apontamentoEtapa.update({
    where: { id: setupAberto.id },
    data: { setupFim, setupDuracaoMinutos },
  })
}

/**
 * Schema de validação do payload de `registrarApontamentoProducao`
 * (Requirement 7.5) — usado tanto pela função quanto por
 * `checkout.routes.ts` (task 12.3, futura) para validar o corpo da
 * requisição antes de chegar aqui.
 *
 * `quantidade` não pode ser negativa. A checagem roda via `.parse()` no
 * início da função, antes de qualquer leitura/escrita no banco — nenhuma
 * persistência ocorre se a validação falhar.
 */
export const registrarApontamentoProducaoSchema = z.object({
  tipo: z.enum(['PRODUCAO', 'PERDA', 'RETRABALHO']),
  quantidade: z.number().min(0, 'Quantidade não pode ser negativa'),
  motivoPerda: z.enum(['ACERTO', 'REFUGO', 'DEFEITO', 'APARA']).optional(),
  funcionarioId: z.string().uuid().optional(),
  observacao: z.string().optional(),
  fotoUrl: z.string().optional(),
})

export type RegistrarApontamentoProducaoInput = z.infer<typeof registrarApontamentoProducaoSchema>

/**
 * Registra um apontamento de produção, perda ou retrabalho para uma Etapa
 * do Terminal (Requirement 7.2, 7.3, 7.4, 7.5).
 *
 * - `PRODUCAO`: delega para `etapaOperacionalService.apontarProducao()`
 *   (nunca duplicando a criação do `ApontamentoEtapa` nem o incremento de
 *   `EtapaOrdemProducao.quantidadeProduzida`). Reaproveita a mesma rota de
 *   negócio usada por `POST /pcp/etapas/:id/apontar` — decisão central do
 *   design (ver checkout.service.ts, cabeçalho do arquivo).
 * - `PERDA`: cria o `ApontamentoEtapa` diretamente aqui (tipo `PERDA`),
 *   pois o service compartilhado só aceita perda combinada com produção
 *   numa única chamada (`apontarProducao` decide o `tipo` a partir de
 *   `quantidadePerda > 0`) — o Checkout precisa de um apontamento de perda
 *   isolado, sem produção associada. Exige `motivoPerda`.
 * - `RETRABALHO`: cria o `ApontamentoEtapa` diretamente aqui (tipo
 *   `RETRABALHO`), usando exclusivamente `quantidadeRetrabalho` — NUNCA
 *   `quantidadePerda`, para não confundir retrabalho (reprocessamento) com
 *   perda (descarte definitivo). `EtapaOrdemProducao` não possui campo
 *   próprio de retrabalho acumulado; a reconciliação de totais é feita via
 *   soma dos `ApontamentoEtapa` (Property 2 do design.md), então nenhum
 *   incremento na etapa é necessário para este tipo.
 *
 * Em todos os casos, o `empresaId` gravado é sempre o da Ordem de Produção
 * real (resolvida via `buscarEtapaDoTerminal`), nunca o `empresaId` do
 * usuário que autenticou a Sessão_Terminal (Requirement 17.3).
 */
export async function registrarApontamentoProducao(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string; origem?: OrigemApontamento },
  dadosRecebidos: RegistrarApontamentoProducaoInput,
) {
  // Requirement 7.5 — valida quantidade não-negativa (e o restante do
  // payload) via Zod ANTES de qualquer consulta/persistência. Esta função
  // é a barreira de validação final: mesmo que `checkout.routes.ts` (task
  // 12.3, futura) já valide o corpo da requisição, `registrarApontamentoProducao`
  // pode ser chamada diretamente (testes/reuso futuro) sem passar pela
  // rota, então nunca confia apenas na validação do chamador.
  const resultado = registrarApontamentoProducaoSchema.safeParse(dadosRecebidos)
  if (!resultado.success) {
    throw new CheckoutError(400, resultado.error.errors[0]?.message ?? 'Dados inválidos para o apontamento')
  }
  const dados = resultado.data

  const etapa = await buscarEtapaDoTerminal(etapaId, checkoutUser)

  // Requirement 6.4 — bloqueia apontamento de produção enquanto houver
  // setup em aberto para a etapa.
  if (dados.tipo === 'PRODUCAO' && (await existeSetupEmAberto(etapaId))) {
    throw new CheckoutError(400, 'Finalize o setup em aberto antes de apontar produção')
  }

  if (dados.tipo === 'PRODUCAO') {
    return apontarProducaoEtapa(etapaId, checkoutUser.empresaId, {
      quantidadeProduzida: dados.quantidade,
      quantidadePerda: 0,
      funcionarioId: dados.funcionarioId,
      observacao: dados.observacao,
      fotoUrl: dados.fotoUrl,
    }, checkoutUser.origem)
  }

  if (dados.tipo === 'PERDA') {
    if (!dados.motivoPerda) {
      throw new CheckoutError(400, 'motivoPerda é obrigatório para apontamento de perda')
    }

    const apontamento = await prisma.apontamentoEtapa.create({
      data: {
        etapaOrdemProducaoId: etapaId,
        empresaId: etapa.ordemProducao.empresaId,
        funcionarioId: dados.funcionarioId,
        tipo: 'PERDA',
        quantidadePerda: dados.quantidade,
        motivoPerda: dados.motivoPerda,
        ...camposOrigem(checkoutUser.origem),
        observacao: dados.observacao,
        fotoUrl: dados.fotoUrl,
      },
    })

    await prisma.etapaOrdemProducao.update({
      where: { id: etapaId },
      data: { quantidadePerda: { increment: dados.quantidade } },
    })

    return apontamento
  }

  // dados.tipo === 'RETRABALHO'
  // Usa quantidadeRetrabalho (nunca quantidadePerda — Requirement 7.3,
  // Property 11 do design.md). EtapaOrdemProducao não tem campo próprio
  // de retrabalho acumulado, então não há incremento de etapa aqui: a
  // reconciliação de totais é feita via soma dos ApontamentoEtapa.
  return prisma.apontamentoEtapa.create({
    data: {
      etapaOrdemProducaoId: etapaId,
      empresaId: etapa.ordemProducao.empresaId,
      funcionarioId: dados.funcionarioId,
      tipo: 'RETRABALHO',
      quantidadeRetrabalho: dados.quantidade,
      ...camposOrigem(checkoutUser.origem),
      observacao: dados.observacao,
      fotoUrl: dados.fotoUrl,
    },
  })
}

/**
 * Schema de validação do payload de `pausarEtapaComMotivo` (Requirement
 * 8.1) — usado tanto pela função quanto por `checkout.routes.ts` (task
 * 12.3, futura) para validar o corpo da requisição antes de chegar aqui.
 *
 * `motivoParada` e `paradaPlanejada` são obrigatórios: o Checkout, ao
 * contrário da rota interna `PATCH /pcp/etapas/:id/pausar` (que aceita
 * `paradaPlanejada` como opcional, para não quebrar chamadores
 * existentes), sempre exige os dois campos do Operador antes de aceitar a
 * pausa.
 */
export const pausarEtapaComMotivoSchema = z.object({
  // O Checkout agora usa o CÓDIGO DE PARADA (cadastrável) como campo principal.
  // O enum `motivoParada` virou OPCIONAL com default 'OUTRO' (compat.: o
  // ApontamentoEtapa e o Pareto continuam tendo o enum preenchido), e
  // `paradaPlanejada` default false — assim o operador informa só o código.
  motivoParada: z.enum(['MANUTENCAO', 'FALTA_MATERIAL', 'ACERTO_MAQUINA', 'TROCA_TURNO', 'OUTRO']).optional().default('OUTRO'),
  paradaPlanejada: z.boolean().optional().default(false),
  observacao: z.string().optional(),
  // Código de parada customizado da empresa — mesma lista do painel de
  // Programação do ERP. Quando informado, é gravado no ApontamentoEtapa e
  // usado no Pareto do relatório. Lista cadastrada em PCP → Gerencial →
  // Códigos de Parada.
  codigoParadaId: z.string().uuid().optional(),
})

export type PausarEtapaComMotivoInput = z.infer<typeof pausarEtapaComMotivoSchema>

/**
 * Resultado de `pausarEtapaComMotivo` — estende o retorno de
 * `etapaOperacionalService.pausarEtapa()` com o indicador de candidata a
 * ordem de manutenção (Requirement 8.3), calculado aqui e não persistido
 * em nenhum novo campo/tabela: o schema do Checkout não modela uma
 * entidade "ordem de manutenção" (não existe no `schema.prisma` — ver
 * design.md/requirements.md desta spec), então a sinalização é apenas
 * informativa, devolvida no retorno da função para quem for exibi-la
 * (tela de Supervisor, log, etc.).
 */
export interface PausarEtapaComMotivoResultado {
  message: string
  motivo: PausarEtapaComMotivoInput['motivoParada']
  paradaPlanejada: boolean
  candidataOrdemManutencao: boolean
}

/**
 * Pausa uma Etapa do Terminal exigindo motivo de parada e indicador de
 * parada planejada/não planejada (Requirement 8.1), delegando para
 * `etapaOperacionalService.pausarEtapa()` (Requirement 8.4) — nunca
 * duplicando a transição de status da etapa nem a criação do
 * `ApontamentoEtapa` tipo `PARADA`.
 *
 * - Requirement 8.2: quando `paradaPlanejada` é `true`, o `paradaPlanejada`
 *   é gravado no `ApontamentoEtapa` correspondente (repassado para
 *   `pausarEtapa`, que agora aceita o campo — ver
 *   `etapa-operacional.service.ts`).
 * - Requirement 8.3: quando `paradaPlanejada` é `false` e `motivoParada`
 *   é `MANUTENCAO`, a parada é sinalizada como candidata a abertura de
 *   ordem de manutenção — apenas uma flag no retorno (`candidataOrdemManutencao`),
 *   já que não existe entidade "ordem de manutenção" no modelo de dados.
 *
 * O `empresaId` usado é o da `checkoutUser` (empresa do Token_Checkout),
 * já resolvido a partir da entidade de negócio real na autenticação da
 * Sessão_Terminal — `buscarEtapaDoTerminal` é chamada implicitamente
 * dentro de `pausarEtapaOperacional` (via filtro por `ordemProducao.empresaId`),
 * mas aqui validamos primeiro via `buscarEtapaDoTerminal` para aplicar o
 * filtro adicional de `centroProducaoId` do Terminal (Requirement 5.2,
 * 17.1, 17.2), antes de delegar.
 */
export async function pausarEtapaComMotivo(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string; origem?: OrigemApontamento },
  dadosRecebidos: PausarEtapaComMotivoInput,
): Promise<PausarEtapaComMotivoResultado> {
  const resultado = pausarEtapaComMotivoSchema.safeParse(dadosRecebidos)
  if (!resultado.success) {
    throw new CheckoutError(400, resultado.error.errors[0]?.message ?? 'Dados inválidos para a parada')
  }
  const dados = resultado.data

  // Requirement 5.2, 17.1, 17.2 — garante que a etapa pertence ao
  // Terminal (centro + empresa) antes de delegar para o service
  // compartilhado, que só filtra por empresa.
  await buscarEtapaDoTerminal(etapaId, checkoutUser)

  const paradaResultado = await pausarEtapaOperacional(etapaId, checkoutUser.empresaId, {
    motivoParada: dados.motivoParada,
    observacao: dados.observacao,
    paradaPlanejada: dados.paradaPlanejada,
    codigoParadaId: dados.codigoParadaId,
  }, checkoutUser.origem)

  const candidataOrdemManutencao = !dados.paradaPlanejada && dados.motivoParada === 'MANUTENCAO'

  return {
    message: paradaResultado.message,
    motivo: dados.motivoParada,
    paradaPlanejada: dados.paradaPlanejada,
    candidataOrdemManutencao,
  }
}

/**
 * Deriva a "sequência original" de uma Etapa a partir de `sequencia`,
 * revertendo a fórmula de desmembramento documentada em
 * `pcp-modulo.md` (seção 4.5): `sequencia = sequenciaOriginal * 10 +
 * índice + 1`. Etapas nunca desmembradas têm `quantidadePrevista === 0`
 * (marcador de desmembramento) e sua própria `sequencia` já é a
 * "original" (não passaram pela fórmula).
 *
 * Usada por `verificarSequenciaConcluivel` para identificar quais etapas
 * de sequência "menor" são, na verdade, partes-irmãs do mesmo
 * desmembramento da etapa que está sendo concluída (Requirement 9.3,
 * Property 4 do design.md) — essas nunca devem bloquear a conclusão umas
 * das outras, independente do valor numérico de `sequencia` resultante da
 * fórmula.
 */
function sequenciaOriginalDe(etapa: { sequencia: number; quantidadePrevista: unknown }): number {
  const desmembrada = Number(etapa.quantidadePrevista) > 0
  return desmembrada ? Math.floor(etapa.sequencia / 10) : etapa.sequencia
}

export interface VerificarSequenciaConcluivelResultado {
  concluivel: boolean
  etapaBloqueadoraId?: string
  etapaBloqueadoraSequencia?: number
  etapaBloqueadoraDescricao?: string
}

/**
 * Verifica se uma Etapa pode ser concluída sem violar a ordem de
 * sequência da Ordem de Produção (Requirement 9.1, 9.2, 9.3).
 *
 * Busca todas as etapas da mesma `OrdemProducao` com `sequencia` menor que
 * a da etapa avaliada e status diferente de `CONCLUIDA`, EXCETO as que são
 * partes-irmãs do mesmo desmembramento da etapa avaliada (mesma sequência
 * original, ambas com `quantidadePrevista > 0` — Requirement 9.3, Property
 * 4 do design.md): essas nunca bloqueiam a conclusão umas das outras,
 * independentemente do status das demais partes.
 *
 * Retorna `{ concluivel: true }` se nenhuma etapa bloqueadora for
 * encontrada, ou `{ concluivel: false, etapaBloqueadoraId, ... }` com os
 * dados da primeira etapa pendente encontrada (para a mensagem de erro
 * indicar qual etapa anterior está pendente — Requirement 9.2).
 */
export async function verificarSequenciaConcluivel(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
): Promise<VerificarSequenciaConcluivelResultado> {
  const etapa = await buscarEtapaDoTerminal(etapaId, checkoutUser)

  const sequenciaOriginalEtapa = sequenciaOriginalDe(etapa)

  // A ORDEM REAL de produção é a ordem dos TIPOS DE PROCESSO (CentroProducao.
  // tipoProcesso.posicao): Cortadeira (0) → Impressão (1) → Acabamento →
  // Corte/Vinco → Colagem. A `sequencia` numérica da etapa NÃO reflete essa
  // ordem (a importação do PDF numera na ordem textual da OS do GPrint, que
  // lista a Impressão antes dos acabamentos/corte). Por isso o bloqueio compara
  // pela POSIÇÃO do tipo de processo, não só pela sequência.
  //
  // Uma etapa só é bloqueada por etapas ANTERIORES NO FLUXO (posição de tipo de
  // processo MENOR), do MESMO plano (ou legado/sem plano), ainda não concluídas.
  // Dentro do mesmo tipo de processo (mesma posição), a ordem é pela sequência.
  const etapaFull = await prisma.etapaOrdemProducao.findUnique({
    where: { id: etapa.id },
    select: {
      sequencia: true,
      planoId: true,
      centroProducao: { select: { tipoProcesso: { select: { posicao: true } } } },
    },
  })
  const posEtapa = etapaFull?.centroProducao?.tipoProcesso?.posicao ?? 0
  const planoEtapa = etapaFull?.planoId ?? null

  const todasEtapasDaOp = await prisma.etapaOrdemProducao.findMany({
    where: { ordemProducaoId: etapa.ordemProducaoId },
    select: {
      id: true,
      sequencia: true,
      status: true,
      quantidadePrevista: true,
      descricao: true,
      planoId: true,
      centroProducao: { select: { tipoProcesso: { select: { posicao: true } } } },
    },
  })

  const etapaBloqueadora = todasEtapasDaOp.find((etapaAnterior) => {
    if (etapaAnterior.id === etapa.id) return false
    if (etapaAnterior.status === 'CONCLUIDA') return false

    // Só considera etapas do MESMO plano (ou ambas sem plano/legado). Planos
    // distintos (CARTUCHO vs BERÇO, FRENTE vs COSTA) correm independentes.
    if ((etapaAnterior.planoId ?? null) !== planoEtapa) return false

    const posAnterior = etapaAnterior.centroProducao?.tipoProcesso?.posicao ?? 0

    // Está ANTES no fluxo? (posição de tipo de processo menor) → bloqueia.
    // Mesma posição (mesmo tipo de processo): usa a sequência como desempate.
    const anteriorNoFluxo =
      posAnterior < posEtapa ||
      (posAnterior === posEtapa && etapaAnterior.sequencia < etapaFull!.sequencia)
    if (!anteriorNoFluxo) return false

    // Requirement 9.3 / Property 4 — etapas irmãs do mesmo desmembramento
    // (mesma sequência original, ambas resultantes de desmembramento) nunca
    // bloqueiam a conclusão uma da outra.
    const ambasDesmembradas = Number(etapaAnterior.quantidadePrevista) > 0 && Number(etapa.quantidadePrevista) > 0
    if (ambasDesmembradas && sequenciaOriginalDe(etapaAnterior) === sequenciaOriginalEtapa) {
      return false
    }

    return true
  })

  if (!etapaBloqueadora) {
    return { concluivel: true }
  }

  return {
    concluivel: false,
    etapaBloqueadoraId: etapaBloqueadora.id,
    etapaBloqueadoraSequencia: etapaBloqueadora.sequencia,
    etapaBloqueadoraDescricao: etapaBloqueadora.descricao,
  }
}

/**
 * Payload de autorização explícita de Supervisor para concluir uma Etapa
 * fora da ordem de sequência (Requirement 9.4) — mesmas credenciais
 * (email/senha) validadas pelo mesmo fluxo já usado em
 * `criarSessaoTerminal`/`trocarCentroSessao`
 * (`validarCredenciaisSupervisorTerminal`, `sessao-terminal.service.ts`),
 * para não introduzir um segundo padrão de autenticação de Supervisor
 * dentro do mesmo módulo.
 */
export const autorizacaoSupervisorSchema = z.object({
  email: z.string().email(),
  senha: z.string().min(1),
})

export type AutorizacaoSupervisorInput = z.infer<typeof autorizacaoSupervisorSchema>

/**
 * Conclui uma Etapa do Terminal aplicando o bloqueio de sequência entre
 * etapas dependentes (Requirement 9.1, 9.2, 9.3, 9.4, 9.6).
 *
 * Fluxo:
 * 1. Resolve a etapa via `buscarEtapaDoTerminal` (isolamento multi-tenant).
 * 2. Requirement 9.6 — se a `OrdemProducao` estiver `CANCELADA`, bloqueia
 *    IMEDIATAMENTE sem chamar `verificarSequenciaConcluivel` nem a rota
 *    interna de conclusão, mantendo a etapa no status atual.
 * 3. Requirement 9.1, 9.2, 9.3 — chama `verificarSequenciaConcluivel`. Se
 *    concluível, delega direto para
 *    `etapaOperacionalService.concluirEtapa()` (Requirement 9.5).
 * 4. Requirement 9.4 — se bloqueada e `autorizacaoSupervisor` foi
 *    informada, valida as credenciais do Supervisor
 *    (`validarCredenciaisSupervisorTerminal`), registra a
 *    `EtapaAutorizacaoSequencia` vinculando a etapa bloqueadora, e só
 *    então delega para `etapaOperacionalService.concluirEtapa()`.
 * 5. Se bloqueada e sem autorização (ou autorização com credenciais
 *    inválidas), lança `CheckoutError` e NÃO chama a rota interna de
 *    conclusão — a etapa permanece no status atual (Requirement 9.6).
 *
 * O `empresaId` gravado na `EtapaAutorizacaoSequencia` é sempre o da Ordem
 * de Produção real (`etapa.ordemProducao.empresaId`), nunca o `empresaId`
 * do usuário que autenticou a Sessão_Terminal (Requirement 17.3).
 */
export async function concluirEtapaComBloqueio(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string; autenticadaPorUsuarioId: string },
  autorizacaoSupervisor?: AutorizacaoSupervisorInput,
) {
  const etapa = await buscarEtapaDoTerminal(etapaId, checkoutUser)

  // Requirement 9.6 — OP cancelada: nunca chamar a rota interna de
  // conclusão, etapa permanece no status atual.
  if (etapa.ordemProducao.status === 'CANCELADA') {
    throw new CheckoutError(400, 'Ordem de Produção está cancelada. A etapa não pode ser concluída.')
  }

  const verificacao = await verificarSequenciaConcluivel(etapaId, checkoutUser)

  if (verificacao.concluivel) {
    // usuarioId gravado em LogOrdemProducao (quando esta for a última
    // etapa da OP) é o Usuario que autenticou a Sessão_Terminal — não há
    // supervisor autorizando nesse caminho (sequência já concluível).
    return concluirEtapaOperacional(etapaId, checkoutUser.empresaId, checkoutUser.autenticadaPorUsuarioId)
  }

  // Etapa bloqueada por sequência pendente — Requirement 9.2.
  if (!autorizacaoSupervisor) {
    throw new CheckoutError(
      400,
      `Conclusão bloqueada: a etapa de sequência ${verificacao.etapaBloqueadoraSequencia} ` +
        `(${verificacao.etapaBloqueadoraDescricao}) ainda não está concluída. ` +
        'É necessária autorização de um Supervisor para concluir fora de sequência.',
    )
  }

  const resultado = autorizacaoSupervisorSchema.safeParse(autorizacaoSupervisor)
  if (!resultado.success) {
    throw new CheckoutError(400, resultado.error.errors[0]?.message ?? 'Autorização de Supervisor inválida')
  }

  // Requirement 9.4 — valida credenciais de Supervisor (mesmo fluxo de
  // sessao-terminal.service.ts). Credenciais inválidas → nunca chama a
  // rota interna de conclusão (Requirement 9.6).
  let usuarioAutorizador
  try {
    usuarioAutorizador = await validarCredenciaisSupervisorTerminal(
      resultado.data,
      checkoutUser.empresaId,
      'unknown',
      'unknown',
    )
  } catch (err) {
    if (err instanceof SessaoTerminalError) {
      throw new CheckoutError(err.statusCode, err.message)
    }
    throw err
  }

  // Registra a autorização no histórico da Etapa (Requirement 9.4) —
  // empresaId sempre da OP real, nunca do usuário autenticado.
  await prisma.etapaAutorizacaoSequencia.create({
    data: {
      empresaId: etapa.ordemProducao.empresaId,
      etapaOrdemProducaoId: etapaId,
      etapaBloqueadoraId: verificacao.etapaBloqueadoraId as string,
      autorizadoPorUsuarioId: usuarioAutorizador.id,
    },
  })

  return concluirEtapaOperacional(etapaId, checkoutUser.empresaId, usuarioAutorizador.id)
}

/**
 * Schema de validação do `funcionarioId` recebido por
 * `registrarEntradaOperador`/`registrarSaidaOperador` (Requirement 10.1,
 * 10.2, 10.3) — mesmo padrão de validação via Zod já usado no restante
 * deste arquivo (`registrarApontamentoProducaoSchema`,
 * `pausarEtapaComMotivoSchema`), rodando ANTES de qualquer consulta/
 * persistência no banco.
 */
const funcionarioIdSchema = z.string().uuid('funcionarioId inválido')

/**
 * Registra a entrada de um Operador numa Etapa, suportando múltiplos
 * Operadores simultâneos trabalhando na mesma Etapa (Requirement 10.1,
 * 10.2) — ex.: coladeira operada por 2-3 pessoas.
 *
 * Decisão de design (idempotência): se já existir um `OperadorAtivoEtapa`
 * ativo (sem `saidaEm`) para o mesmo `funcionarioId` nesta Etapa, a função
 * NÃO cria um registro duplicado — apenas retorna o registro já ativo.
 * Isso evita duas "entradas" abertas simultâneas para o mesmo Operador na
 * mesma Etapa (o que quebraria a leitura de `listarOperadoresAtivos`, que
 * passaria a listar o mesmo Operador duas vezes) — por exemplo, se o
 * cliente reenviar a requisição por instabilidade de rede, ou se o
 * Operador tocar "entrar" novamente sem ter saído. Um Operador que queira
 * "reiniciar" sua contagem de tempo ativo deve primeiro registrar saída
 * (`registrarSaidaOperador`) e depois entrada novamente.
 *
 * O `empresaId` gravado é sempre o da Ordem de Produção real (resolvida
 * via `buscarEtapaDoTerminal`), nunca o `empresaId` do usuário que
 * autenticou a Sessão_Terminal (Requirement 17.3).
 */
export async function registrarEntradaOperador(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
  funcionarioId: string,
) {
  const resultado = funcionarioIdSchema.safeParse(funcionarioId)
  if (!resultado.success) {
    throw new CheckoutError(400, resultado.error.errors[0]?.message ?? 'funcionarioId inválido')
  }

  const etapa = await buscarEtapaDoTerminal(etapaId, checkoutUser)

  const operadorJaAtivo = await prisma.operadorAtivoEtapa.findFirst({
    where: {
      etapaOrdemProducaoId: etapaId,
      funcionarioId: resultado.data,
      saidaEm: null,
    },
  })

  if (operadorJaAtivo) {
    // Idempotente — não duplica a entrada de um Operador já ativo na
    // Etapa (ver decisão de design no cabeçalho desta função).
    return operadorJaAtivo
  }

  return prisma.operadorAtivoEtapa.create({
    data: {
      empresaId: etapa.ordemProducao.empresaId,
      etapaOrdemProducaoId: etapaId,
      funcionarioId: resultado.data,
    },
  })
}

/**
 * Registra a saída de um Operador de uma Etapa sem concluí-la (ex.: fim de
 * turno), preservando os demais Operadores que permanecerem ativos
 * (Requirement 10.3) — grava `saidaEm` apenas no `OperadorAtivoEtapa`
 * daquele `funcionarioId`, nunca tocando nos registros dos demais
 * Operadores ativos na mesma Etapa (Property 14 do design.md).
 *
 * Lança `CheckoutError` 404 se não houver um `OperadorAtivoEtapa` ativo
 * (sem `saidaEm`) para o `funcionarioId` informado nesta Etapa — nada é
 * gravado nesse caso.
 */
export async function registrarSaidaOperador(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
  funcionarioId: string,
) {
  const resultado = funcionarioIdSchema.safeParse(funcionarioId)
  if (!resultado.success) {
    throw new CheckoutError(400, resultado.error.errors[0]?.message ?? 'funcionarioId inválido')
  }

  await buscarEtapaDoTerminal(etapaId, checkoutUser)

  const operadorAtivo = await prisma.operadorAtivoEtapa.findFirst({
    where: {
      etapaOrdemProducaoId: etapaId,
      funcionarioId: resultado.data,
      saidaEm: null,
    },
  })

  if (!operadorAtivo) {
    throw new CheckoutError(404, 'Operador não está ativo nesta etapa')
  }

  // Update por `id` (não por `funcionarioId`/`etapaOrdemProducaoId`) —
  // afeta exclusivamente este registro, preservando os demais
  // `OperadorAtivoEtapa` ativos da mesma Etapa (Requirement 10.3).
  return prisma.operadorAtivoEtapa.update({
    where: { id: operadorAtivo.id },
    data: { saidaEm: new Date() },
  })
}

export interface OperadorAtivoResultado {
  id: string
  funcionarioId: string
  nome: string
  entradaEm: Date
}

/**
 * Lista todos os Operadores atualmente ativos (sem `saidaEm`) numa Etapa
 * `EM_ANDAMENTO` (Requirement 10.4), enriquecendo cada registro com o
 * nome do `Funcionario` para exibição na tela — não há relação Prisma
 * declarada entre `OperadorAtivoEtapa` e `Funcionario` no schema, então o
 * enriquecimento é feito com uma segunda consulta e um `Map`, mesmo padrão
 * já usado em outras rotas do projeto (ex.:
 * `relatorios-wms.routes.ts`, `onda-separacao.routes.ts`).
 */
export async function listarOperadoresAtivos(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
): Promise<OperadorAtivoResultado[]> {
  await buscarEtapaDoTerminal(etapaId, checkoutUser)

  const operadoresAtivos = await prisma.operadorAtivoEtapa.findMany({
    where: {
      etapaOrdemProducaoId: etapaId,
      saidaEm: null,
    },
    orderBy: { entradaEm: 'asc' },
  })

  if (operadoresAtivos.length === 0) {
    return []
  }

  const funcionarioIds = [...new Set(operadoresAtivos.map((o) => o.funcionarioId))]
  const funcionarios = await prisma.funcionario.findMany({
    where: { id: { in: funcionarioIds } },
    select: { id: true, nome: true },
  })
  const nomeporFuncionarioId = new Map(funcionarios.map((f) => [f.id, f.nome]))

  return operadoresAtivos.map((operador) => ({
    id: operador.id,
    funcionarioId: operador.funcionarioId,
    nome: nomeporFuncionarioId.get(operador.funcionarioId) ?? 'Desconhecido',
    entradaEm: operador.entradaEm,
  }))
}

/**
 * Schema de validação do payload de `registrarApontamentoRetroativo`
 * (Requirement 11.2) — `motivo` é obrigatório (grava em
 * `motivoRetroativo`); `quantidade` acompanha o mesmo tipo do
 * `ApontamentoEtapa` original (produção/perda/retrabalho) e segue a mesma
 * regra de não-negatividade já usada em
 * `registrarApontamentoProducaoSchema` (Requirement 7.5).
 *
 * Nota de design: a task 10.15 descreve a assinatura da função como
 * `registrarApontamentoRetroativo(apontamentoOrigemId, checkoutUser,
 * motivo, autorizacaoSupervisor)`, mas o registro retroativo de um
 * apontamento de produção/perda/retrabalho não tem sentido sem uma
 * quantidade (é exatamente o que alimenta o recálculo de totais do
 * Requirement 11.4 / Property 2 do design.md). Por isso `quantidade` foi
 * agrupado junto de `motivo` num único objeto `dados`, seguindo o mesmo
 * padrão já usado por `registrarApontamentoProducao`
 * (`dadosRecebidos: RegistrarApontamentoProducaoInput`) em vez de um
 * parâmetro posicional solto.
 */
export const registrarApontamentoRetroativoSchema = z.object({
  motivo: z.string().min(1, 'motivo é obrigatório'),
  quantidade: z.number().min(0, 'Quantidade não pode ser negativa').default(0),
  observacao: z.string().optional(),
  fotoUrl: z.string().optional(),
})

export type RegistrarApontamentoRetroativoInput = z.infer<typeof registrarApontamentoRetroativoSchema>

/**
 * Recalcula `EtapaOrdemProducao.quantidadeProduzida`/`quantidadePerda`
 * somando TODOS os `ApontamentoEtapa` da etapa (originais + retroativos)
 * do tipo correspondente — nunca incrementando, sempre recalculando a
 * soma total, para garantir que os totais da etapa permaneçam
 * reconciliáveis com a soma dos apontamentos mesmo após a inclusão de um
 * `Apontamento_Retroativo` (Requirement 11.4, Property 2 do design.md).
 *
 * Exportada para ser reaproveitada por `listarHistoricoApontamentos`
 * (task 10.24, futura) e por qualquer outro fluxo que precise reconciliar
 * os totais da etapa a partir do zero.
 */
export async function recalcularTotaisEtapa(etapaId: string) {
  const [totalProduzida, totalPerda] = await Promise.all([
    prisma.apontamentoEtapa.aggregate({
      where: { etapaOrdemProducaoId: etapaId, tipo: 'PRODUCAO' },
      _sum: { quantidadeProduzida: true },
    }),
    prisma.apontamentoEtapa.aggregate({
      where: { etapaOrdemProducaoId: etapaId, tipo: 'PERDA' },
      _sum: { quantidadePerda: true },
    }),
  ])

  return prisma.etapaOrdemProducao.update({
    where: { id: etapaId },
    data: {
      quantidadeProduzida: totalProduzida._sum.quantidadeProduzida ?? 0,
      quantidadePerda: totalPerda._sum.quantidadePerda ?? 0,
    },
  })
}

/**
 * Registra um Apontamento_Retroativo vinculado a um `ApontamentoEtapa`
 * original, exigindo autorização explícita de Supervisor (Requirement
 * 11.2, 11.3) e sem NUNCA apagar ou sobrescrever o registro original
 * (Requirement 11.1, Property 1 do design.md).
 *
 * Fluxo:
 * 1. Valida `dadosRecebidos` (`motivo` obrigatório, `quantidade`
 *    não-negativa) via Zod — Requirement 11.2.
 * 2. Requirement 11.3 — exige `autorizacaoSupervisor`; sem ela, bloqueia
 *    ANTES de qualquer leitura/escrita de negócio (mesmo padrão de
 *    `concluirEtapaComBloqueio`, Requirement 9.4/9.6). Com ela, reutiliza
 *    `validarCredenciaisSupervisorTerminal` (mesmo fluxo de autenticação
 *    de Supervisor já usado em `criarSessaoTerminal`/
 *    `concluirEtapaComBloqueio`) — credenciais inválidas também bloqueiam
 *    o registro.
 * 3. Busca o `ApontamentoEtapa` original filtrando por `empresaId` do
 *    Token_Checkout (isolamento multi-tenant) — não encontrado é 404.
 * 4. Resolve a etapa do apontamento original via `buscarEtapaDoTerminal`
 *    (Centro_Producao da Sessão_Terminal + empresa), garantindo que a
 *    correção só pode ser feita a partir do mesmo Terminal/empresa da
 *    etapa original (Requirement 17.1, 17.2, Property 5 do design.md).
 * 5. Cria o novo `ApontamentoEtapa` com `apontamentoOrigemId` preenchido,
 *    MESMO `tipo` do original (Requirement 11.1 — nunca um apontamento
 *    "novo" desvinculado do tipo que está sendo corrigido/complementado),
 *    `motivoRetroativo` e `autorizadoPorUsuarioId` gravados (Requirement
 *    11.2), e `empresaId` sempre da Ordem de Produção real (Requirement
 *    17.3) — nunca lê, apaga ou sobrescreve o `ApontamentoEtapa` original.
 * 6. Requirement 11.4/Property 2 — recalcula os totais da etapa via
 *    `recalcularTotaisEtapa`, somando TODOS os apontamentos (originais +
 *    retroativos) do tipo correspondente.
 *
 * O `apontamentoOrigemId` preenchido no registro criado é o que permite
 * distinguir apontamento original de retroativo no histórico (Requirement
 * 11.5), responsabilidade de leitura de `listarHistoricoApontamentos`
 * (task 10.24, futura) — esta função apenas garante que o dado necessário
 * para essa distinção seja gravado corretamente.
 */
export async function registrarApontamentoRetroativo(
  apontamentoOrigemId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
  dadosRecebidos: RegistrarApontamentoRetroativoInput,
  autorizacaoSupervisor?: AutorizacaoSupervisorInput,
) {
  const resultadoDados = registrarApontamentoRetroativoSchema.safeParse(dadosRecebidos)
  if (!resultadoDados.success) {
    throw new CheckoutError(400, resultadoDados.error.errors[0]?.message ?? 'Dados inválidos para o apontamento retroativo')
  }
  const dados = resultadoDados.data

  // Requirement 11.3 — sem autorização de Supervisor, bloqueia ANTES de
  // qualquer leitura/escrita de negócio. Nenhum ApontamentoEtapa é criado
  // neste caminho.
  if (!autorizacaoSupervisor) {
    throw new CheckoutError(400, 'Apontamento retroativo requer autorização de Supervisor')
  }

  const resultadoAutorizacao = autorizacaoSupervisorSchema.safeParse(autorizacaoSupervisor)
  if (!resultadoAutorizacao.success) {
    throw new CheckoutError(400, resultadoAutorizacao.error.errors[0]?.message ?? 'Autorização de Supervisor inválida')
  }

  let usuarioAutorizador
  try {
    usuarioAutorizador = await validarCredenciaisSupervisorTerminal(
      resultadoAutorizacao.data,
      checkoutUser.empresaId,
      'unknown',
      'unknown',
    )
  } catch (err) {
    if (err instanceof SessaoTerminalError) {
      throw new CheckoutError(err.statusCode, err.message)
    }
    throw err
  }

  // Requirement 17.1, 17.2 — busca o apontamento original restrito à
  // empresa do Token_Checkout. Não encontrado (inexistente OU de outra
  // empresa) resulta no mesmo erro 404 abaixo.
  const apontamentoOriginal = await prisma.apontamentoEtapa.findFirst({
    where: { id: apontamentoOrigemId, empresaId: checkoutUser.empresaId },
  })

  if (!apontamentoOriginal) {
    throw new CheckoutError(404, 'Apontamento original não encontrado')
  }

  // Requirement 5.2, 17.1, 17.2 — resolve a etapa do apontamento original
  // via buscarEtapaDoTerminal, garantindo o filtro aditivo de
  // Centro_Producao da Sessão_Terminal + empresa (Property 5 do
  // design.md). Lança 404 (mesma mensagem) se a etapa não pertencer ao
  // Terminal atual.
  const etapa = await buscarEtapaDoTerminal(apontamentoOriginal.etapaOrdemProducaoId, checkoutUser)

  // Requirement 11.1 — o novo ApontamentoEtapa é sempre criado (nunca
  // atualiza/apaga o original). MESMO tipo do apontamento original: se
  // original é PRODUCAO, o retroativo também é PRODUCAO, apenas
  // complementando/corrigindo — nunca um tipo diferente do que está sendo
  // corrigido.
  const dadosPorTipo: {
    quantidadeProduzida?: number
    quantidadePerda?: number
    quantidadeRetrabalho?: number
    motivoPerda?: string | null
  } = {}

  if (apontamentoOriginal.tipo === 'PRODUCAO') {
    dadosPorTipo.quantidadeProduzida = dados.quantidade
  } else if (apontamentoOriginal.tipo === 'PERDA') {
    dadosPorTipo.quantidadePerda = dados.quantidade
    dadosPorTipo.motivoPerda = apontamentoOriginal.motivoPerda
  } else if (apontamentoOriginal.tipo === 'RETRABALHO') {
    dadosPorTipo.quantidadeRetrabalho = dados.quantidade
  }
  // Demais tipos (SETUP, PARADA, RETOMADA): o retroativo preserva o tipo
  // original e o vínculo de auditoria, sem quantidade associada — não há
  // campo de quantidade aplicável a esses tipos no modelo de dados.

  const apontamentoRetroativo = await prisma.apontamentoEtapa.create({
    data: {
      etapaOrdemProducaoId: apontamentoOriginal.etapaOrdemProducaoId,
      empresaId: etapa.ordemProducao.empresaId,
      funcionarioId: apontamentoOriginal.funcionarioId,
      tipo: apontamentoOriginal.tipo,
      ...dadosPorTipo,
      fonteApontamento: 'MANUAL_OPERADOR',
      observacao: dados.observacao,
      fotoUrl: dados.fotoUrl,
      apontamentoOrigemId: apontamentoOriginal.id,
      motivoRetroativo: dados.motivo,
      autorizadoPorUsuarioId: usuarioAutorizador.id,
    },
  })

  // Requirement 11.4, Property 2 — recalcula os totais da etapa somando
  // TODOS os ApontamentoEtapa (originais + retroativos), nunca apenas
  // incrementando.
  await recalcularTotaisEtapa(apontamentoOriginal.etapaOrdemProducaoId)

  return apontamentoRetroativo
}

/**
 * Schema de validação do payload de `registrarPendenciaMaterial`
 * (Requirement 12.1) — `descricao` é opcional (texto livre do Operador
 * sobre o material em falta), seguindo o mesmo padrão de validação via
 * Zod já usado no restante deste arquivo, rodando ANTES de qualquer
 * consulta/persistência no banco.
 */
export const registrarPendenciaMaterialSchema = z.object({
  descricao: z.string().optional(),
})

export type RegistrarPendenciaMaterialInput = z.infer<typeof registrarPendenciaMaterialSchema>

/**
 * Registra falta de material identificada durante a execução de uma Etapa
 * `EM_ANDAMENTO`, sem exigir navegação para outra tela (Requirement 12.1):
 * cria uma `PendenciaMaterial` vinculada à Etapa e, na mesma chamada, um
 * `ApontamentoEtapa` tipo `PARADA` com `motivoParada='FALTA_MATERIAL'`
 * (Requirement 12.3), vinculando os dois registros entre si.
 *
 * Fluxo:
 * 1. Resolve a etapa via `buscarEtapaDoTerminal` (isolamento
 *    multi-tenant — Requirement 5.2, 17.1, 17.2).
 * 2. Exige que a etapa esteja `EM_ANDAMENTO` — é justamente o caso que o
 *    painel interno não resolve hoje: falta de material percebida DEPOIS
 *    de a etapa já estar em produção, não antes de iniciá-la.
 * 3. Delega para `etapaOperacionalService.pausarEtapa()` (nunca
 *    duplicando a transição de status da etapa para `PAUSADA` nem a
 *    criação do `ApontamentoEtapa` tipo `PARADA` — mesmo princípio já
 *    aplicado em `pausarEtapaComMotivo`), com `motivoParada='FALTA_MATERIAL'`
 *    e `paradaPlanejada=false` (falta de material percebida em produção é,
 *    por definição, não planejada).
 * 4. Cria a `PendenciaMaterial` com `apontamentoParadaId` apontando para o
 *    `ApontamentoEtapa` tipo `PARADA` recém-criado (Requirement 12.3) e
 *    `status='PENDENTE'` — dado que permite a consulta futura por PCP/
 *    almoxarifado (Requirement 12.2), fora do escopo desta função (não é
 *    responsabilidade do Checkout expor uma nova rota de listagem para
 *    esses perfis nesta tarefa).
 *
 * O `empresaId` gravado na `PendenciaMaterial` é sempre o da Ordem de
 * Produção real (`etapa.ordemProducao.empresaId`, resolvida via
 * `buscarEtapaDoTerminal`), nunca o `empresaId` do usuário que autenticou
 * a Sessão_Terminal (Requirement 17.3).
 */
export async function registrarPendenciaMaterial(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string; origem?: OrigemApontamento },
  dadosRecebidos?: RegistrarPendenciaMaterialInput,
) {
  const resultado = registrarPendenciaMaterialSchema.safeParse(dadosRecebidos ?? {})
  if (!resultado.success) {
    throw new CheckoutError(400, resultado.error.errors[0]?.message ?? 'Dados inválidos para a pendência de material')
  }
  const dados = resultado.data

  const etapa = await buscarEtapaDoTerminal(etapaId, checkoutUser)

  if (etapa.status !== 'EM_ANDAMENTO') {
    throw new CheckoutError(400, `Pendência de material só pode ser registrada com a etapa em andamento. Status atual: ${etapa.status}`)
  }

  // Requirement 12.3 — cria o ApontamentoEtapa tipo PARADA delegando para
  // o service compartilhado (pausa a etapa e grava o apontamento numa
  // única operação, nunca duplicada aqui).
  const paradaResultado = await pausarEtapaOperacional(etapaId, checkoutUser.empresaId, {
    motivoParada: 'FALTA_MATERIAL',
    observacao: dados.descricao,
    paradaPlanejada: false,
  }, checkoutUser.origem)

  // Requirement 12.1, 12.2 — cria a PendenciaMaterial vinculando o
  // apontamento de parada recém-criado, com empresaId sempre da Ordem de
  // Produção real (Requirement 17.3).
  return prisma.pendenciaMaterial.create({
    data: {
      empresaId: etapa.ordemProducao.empresaId,
      etapaOrdemProducaoId: etapaId,
      apontamentoParadaId: paradaResultado.apontamento.id,
      descricao: dados.descricao,
      status: 'PENDENTE',
    },
  })
}

/**
 * Resolve uma `PendenciaMaterial` restrita à empresa do Token_Checkout da
 * requisição — mesmo padrão de isolamento multi-tenant de
 * `buscarEtapaDoTerminal` (Requirement 17.1, 17.2), mas sem o filtro
 * adicional de `centroProducaoId`: uma `PendenciaMaterial` pode ser
 * resolvida por um Supervisor a partir de qualquer Terminal da mesma
 * empresa, não apenas do Terminal que a originou (a etapa já foi
 * validada por `centroProducaoId` no momento da criação da pendência —
 * ver `registrarPendenciaMaterial`).
 *
 * Lança `CheckoutError` 404 tanto quando a pendência não existe quanto
 * quando existe mas pertence a outra empresa — mesma resposta idêntica
 * nos dois casos, seguindo o padrão já usado em
 * `registrarApontamentoRetroativo` para o apontamento original
 * (Property 5 do design.md).
 */
async function buscarPendenciaMaterialDaEmpresa(pendenciaId: string, empresaId: string) {
  const pendencia = await prisma.pendenciaMaterial.findFirst({
    where: { id: pendenciaId, empresaId },
  })

  if (!pendencia) {
    throw new CheckoutError(404, 'Pendência de material não encontrada')
  }

  return pendencia
}

/**
 * Resolve uma `PendenciaMaterial`, marcando `resolvidaEm`/
 * `resolvidaPorUsuarioId` e transicionando `status` para `RESOLVIDA`
 * (Requirement 12.4).
 *
 * "Permitir a retomada normal da etapa" (Requirement 12.4) não significa
 * reabrir a Etapa aqui — a Etapa permanece `PAUSADA` e a retomada é feita
 * pela rota normal de iniciar/retomar etapa já existente
 * (`etapaOperacionalService.iniciarEtapa()`); esta função apenas
 * desbloqueia a pendência em si, que é o dado consultado por PCP/
 * almoxarifado (Requirement 12.2).
 *
 * `resolvidaPorUsuarioId` é gravado com
 * `checkoutUser.autenticadaPorUsuarioId` (o Usuario que autenticou a
 * Sessão_Terminal do Token_Checkout da requisição) — mesmo padrão já
 * usado em `concluirEtapaComBloqueio` para identificar quem autenticou a
 * sessão do Terminal quando não há autorização explícita de Supervisor
 * envolvida na operação.
 */
export async function resolverPendenciaMaterial(
  pendenciaId: string,
  checkoutUser: { empresaId: string; autenticadaPorUsuarioId: string },
) {
  const pendencia = await buscarPendenciaMaterialDaEmpresa(pendenciaId, checkoutUser.empresaId)

  if (pendencia.status === 'RESOLVIDA') {
    throw new CheckoutError(400, 'Pendência de material já está resolvida')
  }

  return prisma.pendenciaMaterial.update({
    where: { id: pendencia.id },
    data: {
      status: 'RESOLVIDA',
      resolvidaEm: new Date(),
      resolvidaPorUsuarioId: checkoutUser.autenticadaPorUsuarioId,
    },
  })
}

export interface EtapaEmAlertaParadaProlongada {
  etapaId: string
  ordemProducaoNumero: number
  sequencia: number
  centroProducaoId: string | null
  minutosParada: number
  motivoParada: string | null
}

/**
 * Limite, em minutos, a partir do qual uma Etapa `PAUSADA` passa a ser
 * sinalizada como alerta de parada prolongada (Requirement 13.1).
 */
const LIMITE_MINUTOS_ALERTA_PARADA_PROLONGADA = 60

/**
 * Lista as Etapas em alerta de parada prolongada para a visão de
 * Supervisor (Requirement 13.1, 13.2, 13.3).
 *
 * Diferente das demais funções deste service, que operam sobre uma única
 * Etapa resolvida via `buscarEtapaDoTerminal` (Requirement 5.2), esta é
 * uma consulta agregada sobre MÚLTIPLAS Etapas: filtra apenas por
 * `ordemProducao.empresaId` (empresa do Token_Checkout), sem restringir
 * por `centroProducaoId` da Sessão_Terminal — um Supervisor pode
 * monitorar Etapas de qualquer Centro_Producao da empresa, não somente do
 * Centro do Terminal em que autenticou (design.md, seção "Isolamento
 * Multi-tenant": o filtro por centro é uma regra do Operador no Terminal,
 * não uma regra geral de toda consulta do Checkout).
 *
 * Fluxo:
 * 1. Busca todas as `EtapaOrdemProducao` com `status='PAUSADA'` da
 *    empresa.
 * 2. Busca, numa única query, todos os `ApontamentoEtapa` tipo `PARADA`
 *    dessas Etapas ordenados por `dataHora` desc — como a ordenação já é
 *    decrescente, a primeira ocorrência encontrada para cada
 *    `etapaOrdemProducaoId` na iteração é o último apontamento de parada
 *    daquela Etapa (evita N+1 queries, uma por Etapa).
 * 3. Calcula `minutosParada` (diferença entre `new Date()` e a
 *    `dataHora` do último apontamento tipo `PARADA`) e mantém no
 *    resultado apenas as Etapas com `minutosParada` maior que
 *    `LIMITE_MINUTOS_ALERTA_PARADA_PROLONGADA` (Requirement 13.1).
 *
 * Requirement 13.3 — o alerta deixa de ser retornado quando a Etapa é
 * retomada (`status` volta a `EM_ANDAMENTO`) ou concluída (`status` passa
 * a `CONCLUIDA`): não há lógica extra além do filtro `status='PAUSADA'`
 * do passo 1, já que nesses dois casos a Etapa simplesmente deixa de
 * aparecer no resultado da busca inicial.
 *
 * Retorna os dados úteis para exibição no painel de Supervisor
 * (`GET /checkout/supervisor/alertas`, task 12.7, futura): `etapaId`,
 * `ordemProducaoNumero`, `sequencia`, `centroProducaoId`, `minutosParada`
 * (calculado) e `motivoParada` (do último `ApontamentoEtapa` tipo
 * `PARADA`).
 */
export async function listarEtapasEmAlertaParadaProlongada(
  checkoutUser: { empresaId: string },
): Promise<EtapaEmAlertaParadaProlongada[]> {
  const etapasPausadas = await prisma.etapaOrdemProducao.findMany({
    where: {
      status: 'PAUSADA',
      ordemProducao: { empresaId: checkoutUser.empresaId },
    },
    select: {
      id: true,
      sequencia: true,
      centroProducaoId: true,
      ordemProducao: { select: { numero: true } },
      // Turno do centro — para descontar o tempo fora do turno do alerta de
      // parada prolongada (spec pcp-pausa-fim-turno): a parada no fim do turno
      // não deve gerar falso alerta de "parada longa" pela madrugada.
      centroProducao: { select: { turnoProducao: { select: { horaInicio: true, horaFim: true, diasSemana: true } } } },
    },
  })

  if (etapasPausadas.length === 0) {
    return []
  }

  const etapaIds = etapasPausadas.map((etapa) => etapa.id)

  const apontamentosParada = await prisma.apontamentoEtapa.findMany({
    where: {
      etapaOrdemProducaoId: { in: etapaIds },
      tipo: 'PARADA',
    },
    orderBy: { dataHora: 'desc' },
    select: { etapaOrdemProducaoId: true, dataHora: true, motivoParada: true },
  })

  // A query acima já vem ordenada por dataHora desc — a primeira
  // ocorrência de cada etapaOrdemProducaoId encontrada na iteração é o
  // último ApontamentoEtapa tipo PARADA daquela etapa.
  const ultimaParadaPorEtapaId = new Map<string, { dataHora: Date; motivoParada: string | null }>()
  for (const apontamento of apontamentosParada) {
    if (!ultimaParadaPorEtapaId.has(apontamento.etapaOrdemProducaoId)) {
      ultimaParadaPorEtapaId.set(apontamento.etapaOrdemProducaoId, {
        dataHora: apontamento.dataHora,
        motivoParada: apontamento.motivoParada,
      })
    }
  }

  const agora = new Date()
  const alertas: EtapaEmAlertaParadaProlongada[] = []

  for (const etapa of etapasPausadas) {
    const ultimaParada = ultimaParadaPorEtapaId.get(etapa.id)
    if (!ultimaParada) {
      // Etapa PAUSADA sem nenhum ApontamentoEtapa tipo PARADA registrado
      // (situação anômala/dado legado) — sem horário de referência, não
      // há como calcular minutosParada, então não entra no alerta.
      continue
    }

    // Minutos de parada DENTRO do turno (spec pcp-pausa-fim-turno): a parada
    // que atravessa o fim do turno não acumula a madrugada → sem falso alerta.
    // Sem turno = corrido (legado).
    const minutosParada = minutosDentroDoTurno(
      ultimaParada.dataHora,
      agora,
      (etapa as any).centroProducao?.turnoProducao || null,
    )

    if (minutosParada > LIMITE_MINUTOS_ALERTA_PARADA_PROLONGADA) {
      alertas.push({
        etapaId: etapa.id,
        ordemProducaoNumero: etapa.ordemProducao.numero,
        sequencia: etapa.sequencia,
        centroProducaoId: etapa.centroProducaoId,
        minutosParada,
        motivoParada: ultimaParada.motivoParada,
      })
    }
  }

  return alertas
}

export interface ApontamentoHistoricoResultado {
  id: string
  tipo: string
  quantidade: number
  motivo: string | null
  funcionarioId: string | null
  operadorNome: string | null
  dataHora: Date
  observacao: string | null
  fotoUrl: string | null
  ehRetroativo: boolean
  apontamentoOrigemId: string | null
  motivoRetroativo: string | null
  autorizadoPorUsuarioId: string | null
  cancelado: boolean
  canceladoEm: Date | null
  canceladoPorUsuarioId: string | null
  motivoCancelamento: string | null
}

/**
 * Lista o histórico cronológico de `ApontamentoEtapa` de uma Etapa, com
 * Operador, tipo, quantidade, motivo, horário e o vínculo original/
 * retroativo distinguível (Requirement 16.1, 16.3).
 *
 * Decisão de design — filtro por empresa, não por Centro_Producao do
 * Terminal (Requirement 16.4): "Checkout SHALL permitir a um Supervisor
 * consultar o histórico de apontamentos de qualquer Etapa da empresa
 * vinculada à sua Sessão_Terminal ou ao seu Usuario" exige que o filtro
 * seja por EMPRESA, não pelo `centroProducaoId` do Terminal em que a
 * Sessão_Terminal está autenticada no momento — um Supervisor deve
 * conseguir consultar o histórico de uma Etapa de qualquer centro da
 * empresa, não somente do centro do Terminal atual. Por isso esta função
 * NÃO usa `buscarEtapaDoTerminal` (que filtra também por
 * `centroProducaoId` da sessão, adequado para o Operador no chão de
 * fábrica) — segue o mesmo padrão já adotado por
 * `listarEtapasEmAlertaParadaProlongada` (task 10.22), que também é uma
 * consulta de visão de Supervisor filtrada apenas por
 * `ordemProducao.empresaId`.
 *
 * Continua isolado por empresa (Requirement 17.1, 17.2): uma Etapa que
 * não pertença à empresa do `Token_Checkout` resulta no mesmo erro 404
 * de "Etapa não encontrada", sem revelar sua existência em outra empresa.
 *
 * Fluxo:
 * 1. Resolve a Etapa filtrando apenas por `ordemProducao.empresaId`.
 * 2. Busca todos os `ApontamentoEtapa` da Etapa ordenados por `dataHora`
 *    ascendente (ordem cronológica, do mais antigo para o mais recente —
 *    Requirement 16.1).
 * 3. Enriquece cada apontamento com o nome do `Funcionario` autor (quando
 *    houver `funcionarioId` — pode ser nulo para `Fonte_Apontamento
 *    INTEGRACAO_MAQUINA`, Requirement 15.4), reaproveitando o mesmo padrão
 *    de busca em lote + `Map` já usado em `listarOperadoresAtivos` (não
 *    há relação Prisma declarada entre `ApontamentoEtapa` e
 *    `Funcionario`).
 * 4. Resolve `quantidade`/`motivo` de acordo com o `tipo` do apontamento:
 *    `PRODUCAO` usa `quantidadeProduzida`; `PERDA` usa `quantidadePerda` +
 *    `motivoPerda`; `RETRABALHO` usa `quantidadeRetrabalho`; `PARADA` usa
 *    `motivoParada` (sem quantidade aplicável); `SETUP`/`RETOMADA` não têm
 *    quantidade nem motivo aplicáveis (permanecem `0`/`null`).
 * 5. Calcula `ehRetroativo` a partir de `apontamentoOrigemId !== null`
 *    (Requirement 11.5) e inclui `apontamentoOrigemId`,
 *    `motivoRetroativo` e `autorizadoPorUsuarioId` já persistidos pelo
 *    registro (task 10.15), tornando o vínculo original/retroativo
 *    distinguível no retorno (Requirement 16.3).
 */
export async function listarHistoricoApontamentos(
  etapaId: string,
  checkoutUser: { empresaId: string },
): Promise<ApontamentoHistoricoResultado[]> {
  const etapa = await prisma.etapaOrdemProducao.findFirst({
    where: { id: etapaId, ordemProducao: { empresaId: checkoutUser.empresaId } },
    select: { id: true },
  })

  if (!etapa) {
    throw new CheckoutError(404, 'Etapa não encontrada')
  }

  const apontamentos = await prisma.apontamentoEtapa.findMany({
    where: { etapaOrdemProducaoId: etapaId, empresaId: checkoutUser.empresaId },
    orderBy: { dataHora: 'asc' },
  })

  if (apontamentos.length === 0) {
    return []
  }

  const funcionarioIds = [
    ...new Set(apontamentos.map((a) => a.funcionarioId).filter((id): id is string => id !== null)),
  ]
  const funcionarios =
    funcionarioIds.length > 0
      ? await prisma.funcionario.findMany({
          where: { id: { in: funcionarioIds } },
          select: { id: true, nome: true },
        })
      : []
  const nomePorFuncionarioId = new Map(funcionarios.map((f) => [f.id, f.nome]))

  return apontamentos.map((apontamento) => {
    let quantidade = 0
    let motivo: string | null = null

    if (apontamento.tipo === 'PRODUCAO') {
      quantidade = Number(apontamento.quantidadeProduzida)
    } else if (apontamento.tipo === 'PERDA') {
      quantidade = Number(apontamento.quantidadePerda)
      motivo = apontamento.motivoPerda
    } else if (apontamento.tipo === 'RETRABALHO') {
      quantidade = Number(apontamento.quantidadeRetrabalho)
    } else if (apontamento.tipo === 'PARADA') {
      motivo = apontamento.motivoParada
    }
    // SETUP e RETOMADA não têm quantidade nem motivo aplicáveis —
    // permanecem 0/null.

    return {
      id: apontamento.id,
      tipo: apontamento.tipo,
      quantidade,
      motivo,
      funcionarioId: apontamento.funcionarioId,
      operadorNome: apontamento.funcionarioId
        ? nomePorFuncionarioId.get(apontamento.funcionarioId) ?? 'Desconhecido'
        : null,
      dataHora: apontamento.dataHora,
      observacao: apontamento.observacao,
      fotoUrl: apontamento.fotoUrl,
      ehRetroativo: apontamento.apontamentoOrigemId !== null,
      apontamentoOrigemId: apontamento.apontamentoOrigemId,
      motivoRetroativo: apontamento.motivoRetroativo,
      autorizadoPorUsuarioId: apontamento.autorizadoPorUsuarioId,
      // Cancelamento com autorização do gerente (spec checkout-cancelar-apontamento-gerente).
      cancelado: apontamento.cancelado,
      canceladoEm: apontamento.canceladoEm,
      canceladoPorUsuarioId: apontamento.canceladoPorUsuarioId,
      motivoCancelamento: apontamento.motivoCancelamento,
    }
  })
}

// ============================================================================
// Contagem por Contador de Máquina (spec checkout-contagem-por-contador)
// Camada de I/O sobre o motor puro `contador-maquina.service.ts`.
// ============================================================================

/** Config de contagem do Centro de Produção de uma etapa. */
export interface ModoContagemCentro {
  modo: 'QUANTIDADE' | 'CONTADOR'
  zeraDiariamente: boolean
  centroProducaoId: string
}

/**
 * Resolve o modo de contagem do Centro de Produção da etapa (isolado por
 * empresa via `buscarEtapaDoTerminal`). Centro sem o campo (legado) = QUANTIDADE.
 */
export async function obterModoContagemDaEtapa(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
): Promise<ModoContagemCentro> {
  const etapa = await buscarEtapaDoTerminal(etapaId, checkoutUser)
  const centro = await prisma.centroProducao.findFirst({
    where: { id: etapa.centroProducaoId, empresaId: etapa.ordemProducao.empresaId },
    select: { id: true, modoContagem: true, contadorZeraDiariamente: true },
  })
  return {
    modo: (centro?.modoContagem as 'QUANTIDADE' | 'CONTADOR') === 'CONTADOR' ? 'CONTADOR' : 'QUANTIDADE',
    zeraDiariamente: Boolean(centro?.contadorZeraDiariamente),
    centroProducaoId: etapa.centroProducaoId,
  }
}

/**
 * Deriva a leitura inicial do próximo apontamento de Produção em modo CONTADOR,
 * consultando a última `LeituraContador` do centro e se já houve leitura HOJE
 * (data civil Brasília). Delega a regra para o motor puro `derivarInicial`.
 */
export async function derivarInicialDoCentro(
  centro: ModoContagemCentro,
  empresaId: string,
): Promise<DerivarInicialResultado> {
  const ultima = await prisma.leituraContador.findFirst({
    where: { empresaId, centroProducaoId: centro.centroProducaoId },
    orderBy: { dataHora: 'desc' },
    select: { leituraFinal: true },
  })
  // "Tem leitura hoje?" — existe LeituraContador do centro na data civil local.
  const hojeInicioUtc = new Date(`${dataCivilBrasilia()}T03:00:00.000Z`) // 00:00 Brasília = 03:00Z
  const temHoje = await prisma.leituraContador.count({
    where: { empresaId, centroProducaoId: centro.centroProducaoId, dataHora: { gte: hojeInicioUtc } },
  })
  return derivarInicial({
    ultimaLeituraFinalDoCentro: ultima ? Number(ultima.leituraFinal) : null,
    zeraDiariamente: centro.zeraDiariamente,
    jaTemLeituraHoje: temHoje > 0,
  })
}

/** Retorno de `GET /checkout/etapas/:id/contador`. */
export interface EstadoContadorEtapa {
  modo: 'QUANTIDADE' | 'CONTADOR'
  zeraDiariamente: boolean
  leituraInicial: number
  resetDoDia: boolean
  // Há uma leitura anterior do centro (a inicial foi herdada dela). Quando
  // true, a inicial é uma SUGESTÃO editável no terminal (pedido do Caio —
  // corrigir OP que virou o dia em máquina acumulativa).
  temLeituraAnterior: boolean
}

/**
 * Estado do contador para a tela de apontar: modo do centro + leitura inicial
 * derivada (quando CONTADOR). Para QUANTIDADE, devolve inicial 0 (a tela ignora).
 */
export async function estadoContadorDaEtapa(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string },
): Promise<EstadoContadorEtapa> {
  const centro = await obterModoContagemDaEtapa(etapaId, checkoutUser)
  if (centro.modo !== 'CONTADOR') {
    return { modo: 'QUANTIDADE', zeraDiariamente: false, leituraInicial: 0, resetDoDia: false, temLeituraAnterior: false }
  }
  const inicial = await derivarInicialDoCentro(centro, checkoutUser.empresaId)
  // Existe leitura anterior do centro? (a inicial foi herdada dela, logo é
  // uma sugestão editável). Se a inicial > 0 ou não é reset, veio de uma final.
  const ultima = await prisma.leituraContador.findFirst({
    where: { empresaId: checkoutUser.empresaId, centroProducaoId: centro.centroProducaoId },
    select: { id: true },
  })
  return {
    modo: 'CONTADOR',
    zeraDiariamente: centro.zeraDiariamente,
    leituraInicial: inicial.leituraInicial,
    resetDoDia: inicial.resetDoDia,
    temLeituraAnterior: ultima != null,
  }
}

/**
 * Lista os Códigos de Parada ATIVOS da empresa do terminal (para o operador
 * escolher ao pausar). Mesma lista do painel do ERP (PCP → Gerencial →
 * Códigos de Parada). Isolada por empresaId do checkoutUser.
 */
export async function listarCodigosParadaDoCheckout(
  checkoutUser: { empresaId: string },
): Promise<Array<{ id: string; codigo: string; descricao: string }>> {
  const rows = await prisma.codigoParada.findMany({
    where: { empresaId: checkoutUser.empresaId, status: true },
    orderBy: { codigo: 'asc' },
    select: { id: true, codigo: true, descricao: true },
  })
  return rows
}

/**
 * Registra um apontamento de PRODUÇÃO em modo CONTADOR: deriva a inicial
 * (NUNCA confia numa inicial vinda do cliente), calcula a quantidade
 * (`leituraFinal − inicial`), cria o `ApontamentoEtapa` de PRODUCAO e a
 * `LeituraContador` vinculada. `empresaId` sempre o da OP real.
 */
export async function registrarApontamentoContador(
  etapaId: string,
  checkoutUser: { empresaId: string; centroProducaoId: string; origem?: OrigemApontamento },
  dados: { leituraFinal: number; leituraInicialManual?: number; funcionarioId?: string; observacao?: string; fotoUrl?: string },
) {
  const etapa = await buscarEtapaDoTerminal(etapaId, checkoutUser)
  const empresaId = etapa.ordemProducao.empresaId

  if (await existeSetupEmAberto(etapaId)) {
    throw new CheckoutError(400, 'Finalize o setup em aberto antes de apontar produção')
  }

  const centro = await obterModoContagemDaEtapa(etapaId, checkoutUser)
  const inicialDerivada = await derivarInicialDoCentro(centro, empresaId)
  // Leitura inicial: por padrão a DERIVADA (última final / 0 no reset). Quando
  // o operador informa `leituraInicialManual` (pedido do Caio — corrigir a
  // inicial 0 numa OP que virou o dia em máquina acumulativa), usamos a manual,
  // validando 0 ≤ manual ≤ final. O ajuste some do reset (não é 1º-do-dia) e é
  // registrado em LogLeituraContador para auditoria.
  const usouManual = dados.leituraInicialManual != null
  const leituraInicial = usouManual ? Number(dados.leituraInicialManual) : inicialDerivada.leituraInicial
  if (usouManual && leituraInicial < 0) {
    throw new ContadorError(400, 'A leitura inicial informada não pode ser negativa.')
  }
  const resetDoDia = usouManual ? false : inicialDerivada.resetDoDia
  // calcularQuantidade lança ContadorError(400) se final < inicial.
  const quantidade = calcularQuantidade(leituraInicial, dados.leituraFinal)

  // Envio repetido (duplo toque, rede lenta, reenvio após erro): mesma etapa, mesmas leituras
  // inicial e final em até 5 minutos = o MESMO apontamento. Devolve o já gravado, sem contar de novo.
  const repetida = await prisma.leituraContador.findFirst({
    where: {
      empresaId, etapaOrdemProducaoId: etapaId, leituraInicial, leituraFinal: dados.leituraFinal,
      dataHora: { gte: new Date(Date.now() - 5 * 60 * 1000) },
    },
    orderBy: { dataHora: 'desc' },
  })
  if (repetida) {
    return {
      apontamento: repetida.apontamentoEtapaId ? { id: repetida.apontamentoEtapaId } : null,
      leituraInicial, leituraFinal: dados.leituraFinal, quantidade, resetDoDia: repetida.resetDoDia,
      inicialAjustadaManualmente: usouManual, jaRegistrado: true,
    }
  }

  // Cria o apontamento de produção (reusa o caminho operacional existente,
  // que incrementa quantidadeProduzida da etapa).
  const apontamento = await apontarProducaoEtapa(etapaId, empresaId, {
    quantidadeProduzida: quantidade,
    quantidadePerda: 0,
    funcionarioId: dados.funcionarioId,
    observacao: dados.observacao,
    fotoUrl: dados.fotoUrl,
  }, checkoutUser.origem)

  // Persiste a LeituraContador (histórico + base da próxima inicial).
  const leitura = await prisma.leituraContador.create({
    data: {
      empresaId,
      centroProducaoId: centro.centroProducaoId,
      etapaOrdemProducaoId: etapaId,
      apontamentoEtapaId: (apontamento as { id?: string })?.id ?? null,
      leituraInicial,
      leituraFinal: dados.leituraFinal,
      quantidade,
      resetDoDia,
      funcionarioId: dados.funcionarioId ?? null,
    },
  })

  // Auditoria do override manual da inicial (pedido do Caio): registra o valor
  // derivado (anterior) → o valor informado (novo) em LogLeituraContador, a
  // mesma tabela usada pela correção no ERP (seção 11 do steering).
  if (usouManual && leituraInicial !== inicialDerivada.leituraInicial) {
    // Auditoria é complementar: o apontamento JÁ foi gravado. Uma falha aqui não pode
    // virar "erro interno" na tela (o operador repetiria e o valor seria contado de novo).
    try {
      await prisma.logLeituraContador.create({
        data: {
          empresaId,
          leituraContadorId: leitura.id,
          campo: 'leituraInicial',
          valorAnterior: inicialDerivada.leituraInicial,
          valorNovo: leituraInicial,
          usuarioId: dados.funcionarioId ?? null,
        },
      })
    } catch (err) {
      console.error('[Checkout] Falha ao registrar auditoria da leitura inicial (apontamento mantido):', err)
    }
  }

  return { apontamento, leituraInicial, leituraFinal: dados.leituraFinal, quantidade, resetDoDia, inicialAjustadaManualmente: usouManual }
}

// ============================================================================
// Cancelamento de apontamento com autorização do gerente
// (spec checkout-cancelar-apontamento-gerente).
//
// Soft-cancel + estorno: o apontamento NÃO é apagado (preserva auditoria e o
// vínculo com retroativos). Marca-se `cancelado` + autor/motivo/data e reverte-
// se o efeito nos totais da etapa, com piso 0. Reutiliza a autorização de
// supervisor já existente (`validarCredenciaisSupervisorTerminal`).
// ============================================================================

/** Tipos de apontamento que afetam contagem e podem ser cancelados. */
const TIPOS_CANCELAVEIS = new Set(['PRODUCAO', 'PERDA', 'RETRABALHO'])

export const cancelarApontamentoSchema = z.object({
  motivo: z.string().min(1, 'motivo é obrigatório'),
})

export type CancelarApontamentoInput = z.infer<typeof cancelarApontamentoSchema>

/**
 * Estorno de um total da etapa: nunca negativo (piso 0). Função PURA.
 * `calcularEstorno(totalAtual, apontado) = max(0, totalAtual − apontado)`.
 */
export function calcularEstorno(totalAtual: number, apontado: number): number {
  const t = Number.isFinite(totalAtual) ? totalAtual : 0
  const a = Number.isFinite(apontado) ? apontado : 0
  const r = t - a
  return r > 0 ? r : 0
}

/**
 * Cancela (estorna) um apontamento de PRODUCAO/PERDA/RETRABALHO mediante
 * autorização de um gerente/supervisor (e-mail+senha), revertendo o efeito nos
 * totais da etapa e gravando a trilha de auditoria.
 *
 * - Autorização validada ANTES de qualquer escrita (`validarCredenciaisSupervisorTerminal`).
 * - `empresaId` da ENTIDADE REAL (a OP da etapa) — apontamento de outra empresa
 *   resulta em 404 indistinguível (Property 4).
 * - Guardas: já cancelado → 400; tipo não-cancelável → 400 (Req 3).
 * - Estorno com piso 0 (`calcularEstorno`) + marcação, em transação atômica.
 * NÃO altera OP nem o apontamento retroativo vinculado.
 */
export async function cancelarApontamento(
  apontamentoId: string,
  checkoutUser: { empresaId: string },
  dadosRecebidos: CancelarApontamentoInput,
  autorizacaoSupervisor?: AutorizacaoSupervisorInput,
) {
  const resultadoDados = cancelarApontamentoSchema.safeParse(dadosRecebidos)
  if (!resultadoDados.success) {
    throw new CheckoutError(400, resultadoDados.error.errors[0]?.message ?? 'Dados inválidos para o cancelamento')
  }
  const dados = resultadoDados.data

  const resultadoAutorizacao = autorizacaoSupervisorSchema.safeParse(autorizacaoSupervisor)
  if (!resultadoAutorizacao.success) {
    throw new CheckoutError(400, resultadoAutorizacao.error.errors[0]?.message ?? 'Autorização do gerente inválida')
  }

  let usuarioAutorizador
  try {
    usuarioAutorizador = await validarCredenciaisSupervisorTerminal(
      resultadoAutorizacao.data,
      checkoutUser.empresaId,
    )
  } catch (err) {
    if (err instanceof SessaoTerminalError) {
      throw new CheckoutError(err.statusCode, err.message)
    }
    throw err
  }

  // Resolve o apontamento pela empresa REAL da OP (isolamento multi-tenant).
  const apontamento = await prisma.apontamentoEtapa.findFirst({
    where: {
      id: apontamentoId,
      empresaId: checkoutUser.empresaId,
      etapaOrdemProducao: { ordemProducao: { empresaId: checkoutUser.empresaId } },
    },
  })
  if (!apontamento) {
    throw new CheckoutError(404, 'Apontamento não encontrado')
  }

  if (apontamento.cancelado) {
    throw new CheckoutError(400, 'Este apontamento já foi cancelado.')
  }
  if (!TIPOS_CANCELAVEIS.has(apontamento.tipo)) {
    throw new CheckoutError(400, 'Apenas apontamentos de produção, perda ou retrabalho podem ser cancelados.')
  }

  const etapa = await prisma.etapaOrdemProducao.findFirst({
    where: { id: apontamento.etapaOrdemProducaoId, ordemProducao: { empresaId: checkoutUser.empresaId } },
    select: { id: true, quantidadeProduzida: true, quantidadePerda: true, quantidadeRetrabalho: true },
  })
  if (!etapa) {
    throw new CheckoutError(404, 'Etapa do apontamento não encontrada')
  }

  // Estorno simétrico, com piso 0 (nunca negativo).
  const dataEtapa: {
    quantidadeProduzida?: number
    quantidadePerda?: number
    quantidadeRetrabalho?: number
  } = {}
  if (apontamento.tipo === 'PRODUCAO') {
    dataEtapa.quantidadeProduzida = calcularEstorno(
      Number(etapa.quantidadeProduzida),
      Number(apontamento.quantidadeProduzida),
    )
  } else if (apontamento.tipo === 'PERDA') {
    dataEtapa.quantidadePerda = calcularEstorno(
      Number(etapa.quantidadePerda),
      Number(apontamento.quantidadePerda),
    )
  } else if (apontamento.tipo === 'RETRABALHO') {
    dataEtapa.quantidadeRetrabalho = calcularEstorno(
      Number(etapa.quantidadeRetrabalho),
      Number(apontamento.quantidadeRetrabalho),
    )
  }

  const agora = new Date()
  const [apontamentoCancelado, etapaAtualizada] = await prisma.$transaction([
    prisma.apontamentoEtapa.update({
      where: { id: apontamento.id },
      data: {
        cancelado: true,
        canceladoEm: agora,
        canceladoPorUsuarioId: usuarioAutorizador.id,
        motivoCancelamento: dados.motivo,
      },
    }),
    prisma.etapaOrdemProducao.update({
      where: { id: etapa.id },
      data: dataEtapa,
      select: {
        id: true,
        quantidadeProduzida: true,
        quantidadePerda: true,
        quantidadeRetrabalho: true,
      },
    }),
  ])

  return {
    message: 'Apontamento cancelado e totais estornados.',
    apontamento: {
      id: apontamentoCancelado.id,
      cancelado: apontamentoCancelado.cancelado,
      canceladoEm: apontamentoCancelado.canceladoEm,
      canceladoPorUsuarioId: apontamentoCancelado.canceladoPorUsuarioId,
      motivoCancelamento: apontamentoCancelado.motivoCancelamento,
    },
    etapa: {
      id: etapaAtualizada.id,
      quantidadeProduzida: Number(etapaAtualizada.quantidadeProduzida),
      quantidadePerda: Number(etapaAtualizada.quantidadePerda),
      quantidadeRetrabalho: Number(etapaAtualizada.quantidadeRetrabalho),
    },
  }
}
