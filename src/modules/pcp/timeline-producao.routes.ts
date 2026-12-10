import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'
import { calcularAgenda, type EtapaAgenda } from './timeline-agenda.service'
import { programacaoDaEtapa } from './tempo-programacao.service'
import { getPermissoes, verificarPermissaoAcao } from './permissoes-pcp.routes'
import { extrairLinhaObs, type LinhaProduto } from './linha-produto.service'
import { classificarOrigemOp, type OrigemOp } from './origem-op'
import { nomeEtapaPelaMaquina } from './nome-etapa'

const idSchema = z.object({ id: z.string().uuid() })

/**
 * Timeline de Produção — Visão preditiva de cascata de tempos por OP.
 *
 * Para cada OP ativa, calcula quando cada etapa deve começar e terminar
 * com base nos tempos previstos (setup + operação), projetando a cascata
 * a partir do momento em que a primeira etapa iniciou (ou da data atual
 * para OPs ainda não iniciadas).
 *
 * Indicadores:
 * - NO_TEMPO: real ≤ previsto
 * - ADIANTADO: terminando antes do previsto (lacuna para encaixar produção)
 * - ATRASADO: acima do previsto (gargalo)
 * - PARADA: etapa parada, com motivo e duração
 * - RISCO_ENTREGA: previsão de conclusão ultrapassa data de entrega
 */

function extrairClienteObs(obs: string | null): string | null {
  if (!obs) return null
  const m = obs.match(/\[Cliente\]\s*(.+?)(?:\n|$)/)
  return m ? m[1].trim() : null
}

function extrairProdutoObs(obs: string | null): string | null {
  if (!obs) return null
  const m = obs.match(/\[Produto\]\s*(.+?)(?:\n|$)/)
  return m ? m[1].trim() : null
}

interface EtapaTimeline {
  id: string
  sequencia: number
  descricao: string
  centroProducao: string | null
  centroProducaoId: string | null
  tipoProcesso: string | null
  turno: { horaInicio: string; horaFim: string; diasSemana: number[]; duracaoMinutos: number } | null
  status: string
  // Tempos previstos (minutos)
  tempoSetupMinutos: number
  tempoOperacaoMinutos: number
  tempoTotalPrevisto: number
  // Cascata calculada
  inicioPrevistoAt: string | null // ISO datetime
  fimPrevistoAt: string | null
  // Âncora de agenda (spec pcp-gantt-travar-mover): se travada, o início acima
  // é a âncora manual; o front mostra cadeado e permite destravar.
  agendaTravada: boolean
  inicioAgendadoManual: string | null
  // Trava de SEQUÊNCIA (spec gantt-travar-sequencia) — posição fixa na fila.
  sequenciaTravada: boolean
  sequenciaTravadaEm: string | null
  sequenciaTravadaPorNome: string | null
  posicaoFila: number | null
  // Real
  inicioRealAt: string | null
  fimRealAt: string | null
  tempoRealMinutos: number | null
  // Indicador
  indicador: 'NO_TEMPO' | 'ADIANTADO' | 'ATRASADO' | 'PARADA' | 'AGUARDANDO' | 'CONCLUIDO'
  desvioMinutos: number // positivo = atrasado, negativo = adiantado
  desvioPercent: number // % de desvio em relação ao previsto
  // Paradas (se houver)
  paradas: Array<{
    motivo: string
    duracaoMinutos: number
    observacao: string | null
  }>
}

interface OpTimeline {
  opId: string
  opNumero: string
  clienteNome: string | null
  produtoNome: string | null
  quantidade: number
  prioridade: string
  status: string
  dataEntrega: string | null
  // Resumo de tempos
  tempoTotalPrevisto: number // soma de todas etapas (minutos)
  tempoRealAcumulado: number // soma do tempo real já gasto
  previsaoConclusaoAt: string | null // ISO datetime projetado
  riscoEntrega: boolean // true se previsão > data de entrega
  diferencaEntregaMinutos: number | null // positivo = atrasará, negativo = sobrará
  // Indicador geral
  indicadorGeral: 'NO_TEMPO' | 'ADIANTADO' | 'ATRASADO' | 'RISCO_ENTREGA' | 'CONCLUIDO'
  percentualConcluido: number
  // Cor/observação de status do Gantt, por OP (spec pcp-gantt-melhorias).
  // Aditivos: null quando não definidos (aplica a cor padrão no front).
  corGantt: string | null
  statusObs: string | null
  // Linha de Produto (tag [Linha] do PDF) — o front usa para colorir as barras
  // quando a OP não tem cor personalizada. null = OP sem a informação.
  linhaProduto: LinhaProduto | null
  // Origem da OP: nasceu no Vizor ou veio do Calcgraf (PDF/agente).
  origem: OrigemOp
  // Etapas
  etapas: EtapaTimeline[]
}

/**
 * Calcula a data/hora de fim real de uma operação considerando o turno da máquina.
 * "Avança" o cursor no tempo pulando os períodos fora do expediente.
 *
 * Exemplo: turno 07:00-17:00 seg-sex, início segunda 15:00, duração 300min (5h).
 * - Segunda 15:00-17:00 = 120min consumidos, sobram 180min
 * - Terça 07:00-10:00 = 180min → termina terça 10:00
 */
function calcularFimComTurno(
  inicio: Date,
  duracaoMinutos: number,
  turno: { horaInicio: string; horaFim: string; diasSemana: number[]; duracaoMinutos: number },
): Date {
  if (duracaoMinutos <= 0) return new Date(inicio)

  const [hIni, mIni] = turno.horaInicio.split(':').map(Number)
  const [hFim, mFim] = turno.horaFim.split(':').map(Number)
  const turnoInicioMin = hIni * 60 + mIni
  const turnoFimMin = hFim * 60 + mFim

  let restante = duracaoMinutos
  let cursor = new Date(inicio)

  // Limite de segurança: máximo 365 dias de projeção
  const maxIteracoes = 365 * 24
  let iteracoes = 0

  while (restante > 0 && iteracoes < maxIteracoes) {
    iteracoes++
    const diaSemana = cursor.getDay() // 0=dom, 1=seg...
    // Converter para nosso formato (1=seg, 2=ter, ..., 7=dom)
    const diaConvertido = diaSemana === 0 ? 7 : diaSemana

    // Verificar se este dia está no turno
    if (!turno.diasSemana.includes(diaConvertido)) {
      // Pular para o próximo dia útil às horaInicio
      cursor.setDate(cursor.getDate() + 1)
      cursor.setHours(hIni, mIni, 0, 0)
      continue
    }

    // Minuto atual do dia
    const minAtual = cursor.getHours() * 60 + cursor.getMinutes()

    // Se estamos antes do início do turno, avançar para o início
    if (minAtual < turnoInicioMin) {
      cursor.setHours(hIni, mIni, 0, 0)
      continue
    }

    // Se estamos após o fim do turno, pular para o dia seguinte
    if (minAtual >= turnoFimMin) {
      cursor.setDate(cursor.getDate() + 1)
      cursor.setHours(hIni, mIni, 0, 0)
      continue
    }

    // Estamos dentro do turno — quanto tempo resta até o fim do turno?
    const minutosAteFinTurno = turnoFimMin - minAtual

    if (restante <= minutosAteFinTurno) {
      // Cabe neste turno — avança o cursor e termina
      cursor = new Date(cursor.getTime() + restante * 60000)
      restante = 0
    } else {
      // Não cabe — consome até o fim do turno e pula para o próximo dia
      restante -= minutosAteFinTurno
      cursor.setDate(cursor.getDate() + 1)
      cursor.setHours(hIni, mIni, 0, 0)
    }
  }

  return cursor
}

export async function timelineProducaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  /**
   * GET /pcp/timeline
   *
   * Retorna a timeline preditiva de todas as OPs ativas.
   * Query params opcionais: status, prioridade, opNumero (filtros)
   */
  app.get('/timeline', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }

    const querySchema = z.object({
      status: z.string().optional(),
      prioridade: z.string().optional(),
      opNumero: z.string().optional(),
    })
    const filtros = querySchema.parse(request.query)

    const statusFiltro = filtros.status
      ? filtros.status.split(',')
      : ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO']

    const where: any = {
      empresaId: user.empresaId,
      status: { in: statusFiltro },
    }
    if (filtros.prioridade) where.prioridade = filtros.prioridade
    if (filtros.opNumero) {
      where.OR = [
        { numero: isNaN(Number(filtros.opNumero)) ? undefined : Number(filtros.opNumero) },
        { referenciaExterna: { contains: filtros.opNumero, mode: 'insensitive' } },
      ].filter(Boolean)
    }

    const ops = await prisma.ordemProducao.findMany({
      where,
      select: {
        id: true,
        numero: true,
        referenciaExterna: true,
        quantidade: true,
        prioridade: true,
        status: true,
        dataEntregaPrevista: true,
        observacoes: true,
        clienteId: true,
        produtoId: true,
        // Cor/observação de status do Gantt, por OP (spec pcp-gantt-melhorias).
        corGantt: true,
        statusGanttObs: true,
        origemImportacao: true,
        etapas: {
          // Só etapas de centros ATIVOS e DISPONÍVEIS para programação entram
          // no Gantt — mesma regra do painel de Programação e dos demais quadros
          // do PCP. Sem isso, máquinas inativas/fora de programação apareciam
          // como raias no Gantt (bug reportado). Etapas sem centro (raras) são
          // ignoradas depois na montagem (precisam de centroProducao).
          where: {
            centroProducao: { status: true, disponivelProgramacao: true },
          },
          orderBy: { sequencia: 'asc' },
          select: {
            id: true,
            sequencia: true,
            descricao: true,
            status: true,
            tempoSetupMinutos: true,
            tempoOperacaoCalculado: true,
            tempoEsperaMinutos: true,
            dataInicioReal: true,
            dataFimReal: true,
            quantidadePrevista: true,
            quantidadeProduzida: true,
            quantidadePerda: true,
            posicaoFila: true,
            // Âncora de agenda (spec pcp-gantt-travar-mover): quando travada, o
            // motor usa inicioAgendadoManual como ponto fixo.
            agendaTravada: true,
            inicioAgendadoManual: true,
            terceirizada: true,
            terceiroEnviadoEm: true,
            terceiroRetornoEm: true,
            sequenciaTravada: true,
            sequenciaTravadaEm: true,
            sequenciaTravadaPorId: true,
            centroProducaoId: true,
            velocidadeProgramada: true,
            tiragemPrevista: true,
            plano: { select: { tiragem: true } },
            centroProducao: {
              select: {
                codigo: true,
                descricao: true,
                velocidade: true,
                tempoPorVelocidade: true,
                status: true,
                disponivelProgramacao: true,
                posicao: true,
                tipoProcesso: { select: { codigo: true, descricao: true, posicao: true } },
                turnoProducao: { select: { horaInicio: true, horaFim: true, diasSemana: true, duracaoMinutos: true } },
              },
            },
            apontamentosEtapa: {
              where: { tipo: 'PARADA' },
              select: {
                motivoParada: true,
                tempoParadaMinutos: true,
                observacao: true,
                dataHora: true,
              },
              orderBy: { dataHora: 'desc' },
            },
          },
        },
      },
      orderBy: [{ prioridade: 'desc' }, { dataEntregaPrevista: 'asc' }, { numero: 'asc' }],
      take: 100,
    })

    // Buscar nomes de clientes/produtos dos IDs encontrados
    const clienteIds = [...new Set(ops.map(op => op.clienteId).filter(Boolean))] as string[]
    const produtoIds = [...new Set(ops.map(op => op.produtoId).filter(Boolean))] as string[]

    const [clientes, produtos] = await Promise.all([
      clienteIds.length > 0
        ? prisma.cliente.findMany({ where: { id: { in: clienteIds } }, select: { id: true, razaoSocial: true } })
        : [],
      produtoIds.length > 0
        ? prisma.produto.findMany({ where: { id: { in: produtoIds } }, select: { id: true, descricao: true } })
        : [],
    ])
    const clienteMap = new Map(clientes.map(c => [c.id, c.razaoSocial]))
    const produtoMap = new Map(produtos.map(p => [p.id, p.descricao]))

    // Nomes de quem travou a sequência (para o tooltip do Gantt).
    const idsTrava = [
      ...new Set(
        ops.flatMap((op) => op.etapas.map((e) => e.sequenciaTravadaPorId)).filter(Boolean),
      ),
    ] as string[]
    const usuariosTrava = idsTrava.length > 0
      ? await prisma.usuario.findMany({ where: { id: { in: idsTrava } }, select: { id: true, nome: true } })
      : []
    const nomesUsuarioTrava = new Map(usuariosTrava.map((u) => [u.id, u.nome]))

    // Exceções de calendário por centro (spec pcp-excecoes-calendario-gantt).
    // Sobrepõem o turno-base do centro em datas específicas (hora extra / dia
    // extra / não-trabalho). Isolamento multi-tenant por empresaId explícito.
    const excecoesRows = await prisma.excecaoTurno.findMany({
      where: { empresaId: user.empresaId },
      select: { centroProducaoId: true, data: true, tipo: true, horaInicio: true, horaFim: true },
    })
    const excecoesPorCentro: Record<string, Array<{ data: string; tipo: string; horaInicio: string | null; horaFim: string | null }>> = {}
    for (const ex of excecoesRows) {
      const d = new Date(ex.data)
      // Chave de dia civil LOCAL (mesmo formato usado por janelaDoDia no motor).
      const chave = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
      const lista = excecoesPorCentro[ex.centroProducaoId] ?? []
      lista.push({ data: chave, tipo: ex.tipo, horaInicio: ex.horaInicio, horaFim: ex.horaFim })
      excecoesPorCentro[ex.centroProducaoId] = lista
    }

    const agora = new Date()

    // ═══════════════════════════════════════════════════════════════════════
    // MOTOR DE AGENDAMENTO (spec pcp-gantt-travar-mover): delega o cálculo da
    // cascata/fila + turno + ÂNCORAS ao serviço puro `calcularAgenda`. Sem
    // nenhuma etapa travada, o resultado é idêntico ao cálculo anterior
    // (não-regressão garantida por teste). Etapas travadas viram pontos fixos.
    // ═══════════════════════════════════════════════════════════════════════
    const etapasAgenda: EtapaAgenda[] = []
    // Tempo de operação efetivo (velocidade da OS > da máquina > PDF) e fração que falta,
    // calculados uma vez e reaproveitados no motor e na montagem da timeline.
    const progPorEtapa = new Map<string, ReturnType<typeof programacaoDaEtapa>>()
    for (const op of ops) {
      for (const etapa of op.etapas) {
        progPorEtapa.set(etapa.id, programacaoDaEtapa(
          {
            tipoProcessoCodigo: etapa.centroProducao?.tipoProcesso?.codigo ?? null,
            quantidadePrevista: Number(etapa.quantidadePrevista) || 0,
            quantidadeProduzida: Number(etapa.quantidadeProduzida) || 0,
            tempoOperacaoCalculado: Number(etapa.tempoOperacaoCalculado) || 0,
            velocidadeProgramada: etapa.velocidadeProgramada != null ? Number(etapa.velocidadeProgramada) : null,
            tiragemPlano: etapa.tiragemPrevista != null ? Number(etapa.tiragemPrevista) : etapa.plano?.tiragem != null ? Number(etapa.plano.tiragem) : null,
          },
          etapa.centroProducao
            ? { velocidade: etapa.centroProducao.velocidade != null ? Number(etapa.centroProducao.velocidade) : null, tempoPorVelocidade: etapa.centroProducao.tempoPorVelocidade }
            : null,
          { quantidade: Number(op.quantidade) || 0, observacoes: op.observacoes },
        ))
      }
    }
    for (const op of ops) {
      for (const etapa of op.etapas) {
        const prog = progPorEtapa.get(etapa.id)!
        etapasAgenda.push({
          fracaoRestante: prog.fracaoRestante,
          ordemProcesso: etapa.centroProducao?.tipoProcesso?.posicao ?? 999,
          id: etapa.id,
          ordemProducaoId: op.id,
          centroProducaoId: etapa.centroProducaoId,
          posicaoFila: etapa.posicaoFila,
          sequencia: etapa.sequencia,
          tempoSetupMinutos: Number(etapa.tempoSetupMinutos) || 0,
          tempoOperacaoMinutos: prog.operacaoMin,
          tempoEsperaMinutos: Number(etapa.tempoEsperaMinutos) || 0,
          status: etapa.status,
          dataInicioReal: etapa.dataInicioReal ? new Date(etapa.dataInicioReal) : null,
          dataFimReal: etapa.dataFimReal ? new Date(etapa.dataFimReal) : null,
          turno: etapa.centroProducao?.turnoProducao || null,
          excecoes: (etapa.centroProducaoId ? excecoesPorCentro[etapa.centroProducaoId] : undefined) as EtapaAgenda['excecoes'],
          agendaTravada: Boolean(etapa.agendaTravada),
          inicioAgendadoManual: etapa.inicioAgendadoManual ? new Date(etapa.inicioAgendadoManual) : null,
          terceirizada: Boolean(etapa.terceirizada),
          terceiroEnviadoEm: etapa.terceiroEnviadoEm ? new Date(etapa.terceiroEnviadoEm) : null,
          terceiroRetornoEm: etapa.terceiroRetornoEm ? new Date(etapa.terceiroRetornoEm) : null,
        })
      }
    }
    const agendaMap = calcularAgenda(etapasAgenda, agora)

    // ═══════════════════════════════════════════════════════════════════════

    const timeline: OpTimeline[] = ops.map(op => {
      const etapas = op.etapas
      let cascataInicio = agora // ponto de partida da cascata

      // Se a primeira etapa já iniciou, usar como base da cascata
      const primeiraEtapa = etapas[0]
      if (primeiraEtapa?.dataInicioReal) {
        cascataInicio = new Date(primeiraEtapa.dataInicioReal)
      }

      let tempoTotalPrevistoOp = 0
      let tempoRealAcumuladoOp = 0
      let cursorPrevisto = new Date(cascataInicio)

      const etapasTimeline: EtapaTimeline[] = etapas.map((etapa, idx) => {
        const setup = Number(etapa.tempoSetupMinutos) || 0
        const operacao = progPorEtapa.get(etapa.id)?.operacaoMin ?? (Number(etapa.tempoOperacaoCalculado) || 0)
        const espera = Number(etapa.tempoEsperaMinutos) || 0
        const totalPrevisto = setup + operacao // espera é entre etapas

        tempoTotalPrevistoOp += totalPrevisto

        // Início/fim previstos: vêm do motor puro `calcularAgenda` (cascata +
        // fila + turno + ÂNCORAS). Fallback defensivo para a cascata local da
        // OP caso o motor não tenha a etapa (não deve ocorrer).
        const turno = etapa.centroProducao?.turnoProducao || null
        const agendaEtapa = agendaMap.get(etapa.id)
        const inicioPrevisto = agendaEtapa
          ? agendaEtapa.inicioPrevisto
          : new Date(cursorPrevisto)
        const fimPrevisto = agendaEtapa
          ? agendaEtapa.fimPrevisto
          : (turno
            ? calcularFimComTurno(inicioPrevisto, totalPrevisto, turno)
            : new Date(inicioPrevisto.getTime() + totalPrevisto * 60000))
        // Cursor da cascata local mantido só para o fallback.
        cursorPrevisto = turno
          ? calcularFimComTurno(fimPrevisto, espera, turno)
          : new Date(fimPrevisto.getTime() + espera * 60000)

        // Tempo real
        let tempoRealMin: number | null = null
        if (etapa.dataInicioReal && etapa.dataFimReal) {
          tempoRealMin = Math.round(
            (new Date(etapa.dataFimReal).getTime() - new Date(etapa.dataInicioReal).getTime()) / 60000,
          )
          tempoRealAcumuladoOp += tempoRealMin
        } else if (etapa.dataInicioReal && !etapa.dataFimReal) {
          // Em andamento — tempo real até agora
          tempoRealMin = Math.round((agora.getTime() - new Date(etapa.dataInicioReal).getTime()) / 60000)
          tempoRealAcumuladoOp += tempoRealMin
        }

        // Desvio
        let desvioMin = 0
        let desvioPercent = 0
        if (tempoRealMin !== null && totalPrevisto > 0) {
          desvioMin = tempoRealMin - totalPrevisto
          desvioPercent = Math.round((desvioMin / totalPrevisto) * 100)
        }

        // Indicador
        let indicador: EtapaTimeline['indicador'] = 'AGUARDANDO'
        if (etapa.status === 'CONCLUIDA') {
          indicador = 'CONCLUIDO'
          if (desvioMin > 0) indicador = 'ATRASADO'
          else if (desvioMin < -5) indicador = 'ADIANTADO' // tolerância de 5min
          else indicador = 'NO_TEMPO'
        } else if (etapa.status === 'PAUSADA') {
          indicador = 'PARADA'
        } else if (etapa.status === 'EM_ANDAMENTO') {
          if (desvioMin > 0) indicador = 'ATRASADO'
          else if (desvioMin < -5) indicador = 'ADIANTADO'
          else indicador = 'NO_TEMPO'
        }

        // Paradas
        const paradas = etapa.apontamentosEtapa.map(ap => ({
          motivo: ap.motivoParada || 'OUTRO',
          duracaoMinutos: ap.tempoParadaMinutos || 0,
          observacao: ap.observacao,
        }))

        return {
          id: etapa.id,
          sequencia: etapa.sequencia,
          descricao: nomeEtapaPelaMaquina(etapa.descricao, { descricao: etapa.centroProducao?.descricao, tipoProcessoCodigo: etapa.centroProducao?.tipoProcesso?.codigo }),
          centroProducao: etapa.centroProducao?.descricao || null,
          centroProducaoId: etapa.centroProducaoId || null,
          tipoProcesso: etapa.centroProducao?.tipoProcesso?.descricao || null,
          tipoProcessoPosicao: etapa.centroProducao?.tipoProcesso?.posicao ?? 999,
          // Ordem da máquina dentro do tipo (mesma da Programação: CentroProducao.posicao).
          centroProducaoPosicao: etapa.centroProducao?.posicao ?? 999,
          turno: etapa.centroProducao?.turnoProducao || null,
          status: etapa.status,
          tempoSetupMinutos: setup,
          tempoOperacaoMinutos: operacao,
          tempoTotalPrevisto: totalPrevisto,
          agendaTravada: Boolean(etapa.agendaTravada),
          inicioAgendadoManual: etapa.inicioAgendadoManual ? new Date(etapa.inicioAgendadoManual).toISOString() : null,
          // Terceirização: 'NO_TERCEIRO' (enviada, sem retorno) | 'AGUARDANDO_TERCEIRO' (previsão pausada) | null.
          terceiro: agendaEtapa?.emTerceiro ? 'NO_TERCEIRO' : agendaEtapa?.aguardandoTerceiro ? 'AGUARDANDO_TERCEIRO' : null,
          sequenciaTravada: Boolean(etapa.sequenciaTravada),
          sequenciaTravadaEm: etapa.sequenciaTravadaEm ? new Date(etapa.sequenciaTravadaEm).toISOString() : null,
          sequenciaTravadaPorNome: etapa.sequenciaTravadaPorId ? (nomesUsuarioTrava.get(etapa.sequenciaTravadaPorId) ?? null) : null,
          posicaoFila: etapa.posicaoFila ?? null,
          inicioPrevistoAt: inicioPrevisto.toISOString(),
          fimPrevistoAt: fimPrevisto.toISOString(),
          inicioRealAt: etapa.dataInicioReal ? new Date(etapa.dataInicioReal).toISOString() : null,
          fimRealAt: etapa.dataFimReal ? new Date(etapa.dataFimReal).toISOString() : null,
          tempoRealMinutos: tempoRealMin,
          indicador,
          desvioMinutos: desvioMin,
          desvioPercent,
          paradas,
        }
      })

      // Previsão de conclusão total da OP
      const ultimaEtapa = etapasTimeline[etapasTimeline.length - 1]
      let previsaoConclusaoAt: string | null = null
      if (ultimaEtapa) {
        // Se a última etapa já tem fimReal, usa esse
        if (ultimaEtapa.fimRealAt) {
          previsaoConclusaoAt = ultimaEtapa.fimRealAt
        } else {
          // Projetar: para etapas concluídas/em andamento, ajustar a cascata
          // pelo desvio real acumulado
          const desvioTotalMin = etapasTimeline
            .filter(e => e.tempoRealMinutos !== null)
            .reduce((acc, e) => acc + e.desvioMinutos, 0)
          const fimPrevistoOriginal = new Date(ultimaEtapa.fimPrevistoAt || agora)
          previsaoConclusaoAt = new Date(fimPrevistoOriginal.getTime() + desvioTotalMin * 60000).toISOString()
        }
      }

      // Risco de entrega
      let riscoEntrega = false
      let diferencaEntregaMinutos: number | null = null
      if (op.dataEntregaPrevista && previsaoConclusaoAt) {
        const entrega = new Date(op.dataEntregaPrevista)
        const conclusao = new Date(previsaoConclusaoAt)
        diferencaEntregaMinutos = Math.round((entrega.getTime() - conclusao.getTime()) / 60000)
        riscoEntrega = diferencaEntregaMinutos < 0
      }

      // Indicador geral
      let indicadorGeral: OpTimeline['indicadorGeral'] = 'NO_TEMPO'
      const todasConcluidas = etapasTimeline.every(e => e.status === 'CONCLUIDO' || e.indicador === 'CONCLUIDO')
      if (todasConcluidas) {
        indicadorGeral = 'CONCLUIDO'
      } else if (riscoEntrega) {
        indicadorGeral = 'RISCO_ENTREGA'
      } else {
        const temAtrasado = etapasTimeline.some(e => e.indicador === 'ATRASADO')
        const temAdiantado = etapasTimeline.some(e => e.indicador === 'ADIANTADO' && e.status !== 'AGUARDANDO')
        if (temAtrasado) indicadorGeral = 'ATRASADO'
        else if (temAdiantado) indicadorGeral = 'ADIANTADO'
      }

      // Percentual concluído (baseado em tempo)
      const percentualConcluido = tempoTotalPrevistoOp > 0
        ? Math.min(100, Math.round((tempoRealAcumuladoOp / tempoTotalPrevistoOp) * 100))
        : 0

      return {
        opId: op.id,
        opNumero: op.referenciaExterna || String(op.numero),
        clienteNome: extrairClienteObs(op.observacoes) || (op.clienteId && clienteMap.get(op.clienteId)) || null,
        produtoNome: extrairProdutoObs(op.observacoes) || (op.produtoId && produtoMap.get(op.produtoId)) || null,
        quantidade: Number(op.quantidade),
        prioridade: op.prioridade,
        status: op.status,
        dataEntrega: op.dataEntregaPrevista ? new Date(op.dataEntregaPrevista).toISOString() : null,
        tempoTotalPrevisto: tempoTotalPrevistoOp,
        tempoRealAcumulado: tempoRealAcumuladoOp,
        previsaoConclusaoAt,
        riscoEntrega,
        diferencaEntregaMinutos,
        indicadorGeral,
        percentualConcluido,
        corGantt: op.corGantt ?? null,
        statusObs: op.statusGanttObs ?? null,
        linhaProduto: extrairLinhaObs(op.observacoes),
      origem: classificarOrigemOp(op.origemImportacao),
        etapas: etapasTimeline,
      }
    })

    // Resumo geral
    const resumo = {
      totalOps: timeline.length,
      noTempo: timeline.filter(t => t.indicadorGeral === 'NO_TEMPO').length,
      adiantadas: timeline.filter(t => t.indicadorGeral === 'ADIANTADO').length,
      atrasadas: timeline.filter(t => t.indicadorGeral === 'ATRASADO').length,
      riscoEntrega: timeline.filter(t => t.indicadorGeral === 'RISCO_ENTREGA').length,
      concluidas: timeline.filter(t => t.indicadorGeral === 'CONCLUIDO').length,
    }

    // ═══════════════════════════════════════════════════════════════════════
    // DETECÇÃO DE CONFLITOS — duas etapas se sobrepõem na mesma máquina
    // ═══════════════════════════════════════════════════════════════════════
    interface Conflito {
      centroProducao: string
      tipoProcesso: string
      // Gravidade/tipo do conflito (regra por status — pergunta 2):
      //  - NORMAL / NAO_INICIADAS: duas etapas ainda não iniciadas disputam a máquina.
      //  - ALTA / DUAS_EM_ANDAMENTO: duas etapas apontadas como rodando ao mesmo
      //    tempo no mesmo centro (erro de apontamento).
      gravidade: 'NORMAL' | 'ALTA'
      tipoConflito: 'NAO_INICIADAS' | 'DUAS_EM_ANDAMENTO'
      etapa1: { id: string; opNumero: string; descricao: string; inicioAt: string; fimAt: string }
      etapa2: { id: string; opNumero: string; descricao: string; inicioAt: string; fimAt: string }
      sobreposicaoMinutos: number
    }

    const conflitos: Conflito[] = []

    // Coletar todas as etapas com horários previstos, agrupadas por centro.
    // Guardamos o `status` para aplicar a regra de conflito por status (abaixo).
    const etapasPorCentro = new Map<string, Array<{
      id: string; opNumero: string; descricao: string
      centroProducao: string; tipoProcesso: string
      status: string
      inicioMs: number; fimMs: number
    }>>()

    for (const op of timeline) {
      for (const etapa of op.etapas) {
        if (!etapa.centroProducao || !etapa.inicioPrevistoAt || !etapa.fimPrevistoAt) continue
        if (etapa.status === 'CONCLUIDO' || etapa.status === 'CONCLUIDA') continue // ignorar etapas já terminadas

        const key = etapa.centroProducao
        if (!etapasPorCentro.has(key)) etapasPorCentro.set(key, [])
        etapasPorCentro.get(key)!.push({
          id: etapa.id,
          opNumero: op.opNumero,
          descricao: etapa.descricao,
          centroProducao: etapa.centroProducao,
          tipoProcesso: etapa.tipoProcesso || '',
          status: etapa.status,
          inicioMs: new Date(etapa.inicioPrevistoAt).getTime(),
          fimMs: new Date(etapa.fimPrevistoAt).getTime(),
        })
      }
    }

    // Regra de CONFLITO por status (decisão do cliente — pergunta 2):
    //
    // A sobreposição temporal projetada no Gantt NEM SEMPRE é um conflito real.
    // Quando uma etapa já está EM_ANDAMENTO (rodando na máquina agora, ancorada
    // no início real) e a próxima etapa PENDENTE/PAUSADA da fila é projetada
    // para começar antes dela terminar, isso é apenas FILA NORMAL (a de trás
    // está aguardando a vez) — não deve alarmar.
    //
    // Só é conflito REAL quando:
    //  (A) duas etapas AINDA NÃO INICIADAS (PENDENTE/PAUSADA) disputam a mesma
    //      máquina no mesmo horário; ou
    //  (B) duas etapas EM_ANDAMENTO se sobrepõem no mesmo centro — o que indica
    //      erro de apontamento (duas OPs marcadas rodando ao mesmo tempo na
    //      mesma máquina). Esse caso é destacado como gravidade ALTA.
    //
    // A combinação "EM_ANDAMENTO × PENDENTE/PAUSADA" é IGNORADA (fila normal).
    const naoIniciada = (s: string) => s === 'PENDENTE' || s === 'PAUSADA' || s === 'AGUARDANDO'
    const emAndamento = (s: string) => s === 'EM_ANDAMENTO' || s === 'EM_PRODUCAO'
    function classificarConflito(sa: string, sb: string): 'NAO_INICIADAS' | 'DUAS_EM_ANDAMENTO' | null {
      if (naoIniciada(sa) && naoIniciada(sb)) return 'NAO_INICIADAS'
      if (emAndamento(sa) && emAndamento(sb)) return 'DUAS_EM_ANDAMENTO'
      // Qualquer mistura envolvendo uma EM_ANDAMENTO e uma não-iniciada = fila
      // normal → sem conflito.
      return null
    }

    // Detectar sobreposições em cada centro
    for (const [centro, etapas] of etapasPorCentro) {
      // Ordenar por início
      etapas.sort((a, b) => a.inicioMs - b.inicioMs)

      for (let i = 0; i < etapas.length - 1; i++) {
        for (let j = i + 1; j < etapas.length; j++) {
          const a = etapas[i]
          const b = etapas[j]

          // Se B começa depois que A termina, não há conflito com B nem com posteriores
          if (b.inicioMs >= a.fimMs) break

          // Há sobreposição: B começa antes de A terminar
          const sobreposicaoMs = a.fimMs - b.inicioMs
          const sobreposicaoMin = Math.round(sobreposicaoMs / 60000)

          // Ignorar micro-sobreposições (< 5 min) — podem ser arredondamentos
          if (sobreposicaoMin < 5) continue

          // Aplica a regra por status: só registra conflito REAL.
          const tipo = classificarConflito(a.status, b.status)
          if (!tipo) continue

          conflitos.push({
            centroProducao: centro,
            tipoProcesso: a.tipoProcesso,
            gravidade: tipo === 'DUAS_EM_ANDAMENTO' ? 'ALTA' : 'NORMAL',
            tipoConflito: tipo,
            etapa1: { id: a.id, opNumero: a.opNumero, descricao: a.descricao, inicioAt: new Date(a.inicioMs).toISOString(), fimAt: new Date(a.fimMs).toISOString() },
            etapa2: { id: b.id, opNumero: b.opNumero, descricao: b.descricao, inicioAt: new Date(b.inicioMs).toISOString(), fimAt: new Date(b.fimMs).toISOString() },
            sobreposicaoMinutos: sobreposicaoMin,
          })
        }
      }
    }

    return reply.send({ resumo: { ...resumo, conflitos: conflitos.length }, timeline, conflitos, excecoesPorCentro })
  })

  /**
   * PATCH /api/pcp/ordens-producao/:id/gantt
   *
   * Define a cor e/ou a observação de status visual de uma OP no Gantt
   * (spec pcp-gantt-melhorias, Req 3). Campos aditivos e dedicados ao Gantt
   * (`corGantt`/`statusGanttObs`) — NÃO tocam o campo `cor` (impressão gráfica).
   *
   * - Body parcial: só os campos presentes entram no `update` (undefined =
   *   não altera; null = limpa o valor).
   * - `corGantt`: hex #RRGGBB ou #RRGGBBAA (validado por regex), ou null.
   * - `statusGanttObs`: texto curto (≤120), ou null.
   *
   * Permissão: ação `podeMover` (planejador), mesmo nível das demais ações de
   * reorganização de agenda/fila do PCP. ADMIN/SUPER_ADMIN sempre passam.
   *
   * Multi-tenant: `findFirst({ id, empresaId })` — OP de outra empresa (ou
   * inexistente) retorna 404, nunca vaza entre empresas (steering
   * ATENCAO-pontos-verificar §2.1 — não confiar só no prismaScoped).
   */
  app.patch('/ordens-producao/:id/gantt', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)

    const corRegex = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
    const body = z
      .object({
        corGantt: z
          .string()
          .regex(corRegex, 'Cor inválida: use #RRGGBB ou #RRGGBBAA')
          .nullable()
          .optional(),
        statusGanttObs: z.string().max(120).nullable().optional(),
      })
      .parse(request.body)

    // Permissão nível OP: ação `podeMover` (planejador/admin). ADMIN/SUPER_ADMIN
    // bypassam; demais consultam as permissões granulares por tipo de processo
    // (mesma abordagem do helper `verificarPermissaoOp` de etapa-operacional).
    if (user.perfil !== 'SUPER_ADMIN' && user.perfil !== 'ADMIN') {
      const permissoes = await getPermissoes(user.empresaId, user.id)
      const etapa = await prisma.etapaOrdemProducao.findFirst({
        where: { ordemProducaoId: id, ordemProducao: { empresaId: user.empresaId } },
        select: { centroProducao: { select: { tipoProcessoId: true } } },
        orderBy: { sequencia: 'asc' },
      })
      const tipoProcessoId = etapa?.centroProducao?.tipoProcessoId || null
      if (!verificarPermissaoAcao(permissoes, 'podeMover', tipoProcessoId)) {
        return reply.status(403).send({ message: 'Sem permissão para alterar a cor/status do Gantt' })
      }
    }

    // Isolamento multi-tenant: a OP precisa ser da empresa do usuário.
    const op = await prisma.ordemProducao.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true, status: true },
    })
    if (!op) {
      return reply.status(404).send({ message: 'Ordem de produção não encontrada' })
    }

    // Monta o update só com os campos presentes no body (undefined não entra).
    const data: { corGantt?: string | null; statusGanttObs?: string | null } = {}
    if (body.corGantt !== undefined) data.corGantt = body.corGantt
    if (body.statusGanttObs !== undefined) data.statusGanttObs = body.statusGanttObs

    const atualizada = await prisma.ordemProducao.update({
      where: { id: op.id },
      data,
      select: { id: true, corGantt: true, statusGanttObs: true },
    })

    // Auditoria (padrão /agendar): status não muda — registra a mudança visual.
    const partes: string[] = []
    if (body.corGantt !== undefined) {
      partes.push(body.corGantt === null ? 'cor removida' : `cor=${body.corGantt}`)
    }
    if (body.statusGanttObs !== undefined) {
      partes.push(body.statusGanttObs === null ? 'status removido' : `status="${body.statusGanttObs}"`)
    }
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: op.id,
        statusAnterior: op.status,
        statusNovo: op.status,
        usuarioId: user.id,
        observacao: `Gantt visual atualizado: ${partes.join('; ') || 'sem alterações'}`,
      },
    })

    return reply.send({
      id: atualizada.id,
      corGantt: atualizada.corGantt,
      statusGanttObs: atualizada.statusGanttObs,
    })
  })
}
