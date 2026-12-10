/**
 * Visão Geral da Programação — SOMENTE CONSULTA.
 *
 * Replica, com os dados reais do Vizor (OPs importadas + Programação + Apontamentos),
 * as consultas do antigo app "Controle de Produção" (planilha de programação):
 *  - Painel (KPIs, carga por semana de entrega, lista de OS com filtros/visões)
 *  - Programação das máquinas (fila por máquina, previsão de início/término, etapa anterior)
 *  - Consulta de OP (etapas, posição na fila, feito/tiragem, histórico)
 *  - Carga das máquinas (horas por dia nas próximas 2 semanas)
 *
 * Nenhuma ação de escrita: as filas/datas vêm da Programação e do motor de agenda
 * do Gantt (`calcularAgenda`), e o feito vem dos apontamentos.
 * Isolamento multi-tenant: `empresaId` explícito em todas as queries.
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'
import { calcularAgenda, janelaDoDia, type EtapaAgenda, type ExcecaoCalendario, type TurnoAgenda } from './timeline-agenda.service'
import { baseContagem, tiragemDaEtapa } from './base-contagem.service'
import { programacaoDaEtapa } from './tempo-programacao.service'
import { nomeEtapaPelaMaquina } from './nome-etapa'
import { minutosDentroDoTurno } from './tempo-trabalhavel.service'
import { getPermissoes, verificarAcessoMenu } from './permissoes-pcp.routes'

const MENU = 'visao-geral-programacao'

const velocidadeSchema = z.number().positive().max(10_000_000).nullable()
const centroEdicaoSchema = z.object({
  velocidade: velocidadeSchema.optional(),
  tempoPorVelocidade: z.boolean().optional(),
  horasDia: z.number().min(1).max(24).optional(),
})
const etapaEdicaoSchema = z.object({
  velocidade: velocidadeSchema.optional(),
  setupMin: z.number().min(0).max(100_000).optional(),
})
const simulacaoSchema = z.object({
  centros: z.record(z.string().uuid(), centroEdicaoSchema).optional(),
  etapas: z.record(z.string().uuid(), etapaEdicaoSchema.extend({ tiragem: z.number().positive().max(100_000_000).optional() })).optional(),
})
type Simulacao = z.infer<typeof simulacaoSchema>

/**
 * Editar a programação (velocidade, setup, horas/dia) muda o Gantt e a Programação de todos.
 * Por isso exige liberação explícita da ação "editar" em PCP > Permissões > Acesso a menus;
 * administrador sempre pode. (Visualizar segue a regra padrão: sem configuração = liberado.)
 */
async function podeEditarProgramacao(user: { id: string; empresaId: string; perfil?: string }): Promise<boolean> {
  if (user.perfil === 'SUPER_ADMIN' || user.perfil === 'ADMIN') return true
  const permissoes = await getPermissoes(user.empresaId, user.id)
  const cfg = ((permissoes as any).acessoMenus as Record<string, { habilitado?: boolean; acoes?: string[] }> | undefined)?.[MENU]
  return !!cfg && cfg.habilitado !== false && Array.isArray(cfg.acoes) && cfg.acoes.includes('editar')
}

type TurnoBase = { horaInicio: string; horaFim: string; diasSemana: number[]; duracaoMinutos: number }
/** Turno com N horas/dia a partir do início atual (sem turno: 07:00, segunda a sexta). */
function turnoComHoras(turno: TurnoBase | null, horas: number): TurnoBase {
  const inicio = turno?.horaInicio ?? '07:00'
  const [h, m] = inicio.split(':').map(Number)
  const fimMin = Math.min(h * 60 + m + Math.round(horas * 60), 24 * 60 - 1)
  const horaFim = `${String(Math.floor(fimMin / 60)).padStart(2, '0')}:${String(fimMin % 60).padStart(2, '0')}`
  return { horaInicio: inicio, horaFim, diasSemana: turno?.diasSemana?.length ? turno.diasSemana : [1, 2, 3, 4, 5], duracaoMinutos: fimMin - (h * 60 + m) }
}

const STATUS_FILA = ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO']
const ETAPA_ATIVA = ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA']

function tag(obs: string | null | undefined, nome: string): string | null {
  if (!obs) return null
  const m = obs.match(new RegExp(`\\[${nome}\\]\\s*(.+?)(?:\\n|$)`))
  return m ? m[1].trim() : null
}

function chaveDia(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Horas de [inicio, fim] dentro da janela trabalhável de cada dia (mesma regra do motor de agenda). */
function segmentosPorDia(inicio: Date, fim: Date, turno: TurnoAgenda | null, excecoes: ExcecaoCalendario[]) {
  const out: Array<{ dia: string; horas: number }> = []
  if (!(fim > inicio)) return out
  let dia = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate())
  for (let i = 0; i < 400 && dia < fim; i++) {
    const jan = janelaDoDia(dia, turno, excecoes)
    let ini: Date
    let fi: Date
    if (jan === null) {
      ini = dia
      fi = new Date(dia.getTime() + 24 * 3600000)
    } else if (!jan.trabalha) {
      dia = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate() + 1)
      continue
    } else {
      ini = new Date(dia.getTime() + jan.inicioMin * 60000)
      fi = new Date(dia.getTime() + jan.fimMin * 60000)
    }
    const a = Math.max(ini.getTime(), inicio.getTime())
    const b = Math.min(fi.getTime(), fim.getTime())
    if (b > a) out.push({ dia: chaveDia(dia), horas: Math.round(((b - a) / 3600000) * 100) / 100 })
    dia = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate() + 1)
  }
  return out
}

/**
 * Horas por dia do trabalho que falta, contando para trás a partir do término previsto
 * (assim a OS pausada que volta depois de outra não aparece ocupando a máquina antes da hora).
 */
function segmentosAteFim(fim: Date, minutos: number, turno: TurnoAgenda | null, excecoes: ExcecaoCalendario[]) {
  const out: Array<{ dia: string; horas: number }> = []
  let resto = Math.max(0, minutos)
  let dia = new Date(fim.getFullYear(), fim.getMonth(), fim.getDate())
  for (let i = 0; i < 400 && resto > 0.5; i++) {
    const jan = janelaDoDia(dia, turno, excecoes)
    if (jan === null || jan.trabalha) {
      const ini = jan === null ? dia.getTime() : dia.getTime() + jan.inicioMin * 60000
      const fimJan = jan === null ? dia.getTime() + 86400000 : dia.getTime() + jan.fimMin * 60000
      const ate = Math.min(fimJan, fim.getTime())
      const disponivel = Math.max(0, (ate - ini) / 60000)
      const usa = Math.min(disponivel, resto)
      if (usa > 0) { out.unshift({ dia: chaveDia(dia), horas: Math.round((usa / 60) * 100) / 100 }); resto -= usa }
    }
    dia = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate() - 1)
  }
  return out
}

function temEncomendado(obs: string | null, itens: Array<{ descricaoProduto: string }>): boolean {
  return (!!obs && /encomendad/i.test(obs)) || itens.some((i) => /encomendad/i.test(i.descricaoProduto))
}

function cartaoDaOp(obs: string | null, itens: Array<{ descricaoProduto: string; tipoMaterial: string | null }>): string | null {
  const papel =
    itens.find((i) => i.tipoMaterial === 'PAPEL' && !/micro\s*(pardo|maculado|ondulad)/i.test(i.descricaoProduto)) ||
    itens.find((i) => i.tipoMaterial === 'PAPEL')
  if (papel) return papel.descricaoProduto
  const bob = tag(obs, 'Bobina')
  return bob ? bob.replace(/\s*-\s*(em estoque|encomendad[oa]).*$/i, '').trim() : null
}

function pantonesDaOp(itens: Array<{ descricaoProduto: string; tipoMaterial: string | null }>): string {
  const out: string[] = []
  for (const i of itens) {
    if (i.tipoMaterial !== 'TINTA') continue
    const m = i.descricaoProduto.match(/\(([^)]+)\)\s*\(\d+%\)/)
    const cor = m ? m[1].trim() : null
    if (cor && !/^C[YM][YM]K$/i.test(cor)) out.push(cor)
  }
  return out.join(' · ')
}

/**
 * Carrega a programação da empresa e calcula a agenda (o mesmo motor do Gantt). Fonte ÚNICA
 * da previsão: usada pela Visão Geral e pelo painel de Programação, para as duas telas
 * mostrarem exatamente as mesmas datas. `desde` só filtra OPs concluídas (consulta).
 */
export async function carregarProgramacao(empresaId: string, desde: Date, sim?: Simulacao) {
    const agora = new Date()

    const centrosDb = await prisma.centroProducao.findMany({
      where: { empresaId, status: true, disponivelProgramacao: true },
      select: {
        id: true, codigo: true, descricao: true, posicao: true, velocidade: true, unidadeVelocidade: true, tempoPorVelocidade: true,
        tipoProcesso: { select: { codigo: true, descricao: true, posicao: true } },
        turnoProducao: { select: { horaInicio: true, horaFim: true, diasSemana: true, duracaoMinutos: true } },
      },
      orderBy: [{ posicao: 'asc' }, { codigo: 'asc' }],
    })
    // Simulação: sobrepõe velocidade, "calcular pela velocidade" e horas/dia (só em memória).
    const centros = centrosDb.map((c) => {
      const s = sim?.centros?.[c.id]
      if (!s) return { ...c, velocidadeNum: c.velocidade != null ? Number(c.velocidade) : null }
      const velocidadeNum = s.velocidade !== undefined ? s.velocidade : c.velocidade != null ? Number(c.velocidade) : null
      return {
        ...c,
        velocidadeNum,
        tempoPorVelocidade: s.tempoPorVelocidade ?? (s.velocidade != null ? true : c.tempoPorVelocidade),
        turnoProducao: s.horasDia != null ? turnoComHoras(c.turnoProducao, s.horasDia) : c.turnoProducao,
      }
    })
    const centroMap = new Map(centros.map((c) => [c.id, c]))

    const excecoesRows = await prisma.excecaoTurno.findMany({
      where: { empresaId },
      select: { centroProducaoId: true, data: true, tipo: true, horaInicio: true, horaFim: true },
    })
    const excecoesPorCentro: Record<string, ExcecaoCalendario[]> = {}
    for (const ex of excecoesRows) {
      const d = new Date(ex.data)
      const chave = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
      ;(excecoesPorCentro[ex.centroProducaoId] ??= []).push({ data: chave, tipo: ex.tipo as ExcecaoCalendario['tipo'], horaInicio: ex.horaInicio, horaFim: ex.horaFim })
    }

    // OPs: abertas (qualquer entrega) + finalizadas com entrega a partir de `desde`.
    const ops = await prisma.ordemProducao.findMany({
      where: {
        empresaId,
        status: { not: 'CANCELADA' },
        OR: [
          { status: { not: 'CONCLUIDA' } },
          { dataEntregaPrevista: { gte: desde } },
        ],
      },
      select: {
        id: true, numero: true, referenciaExterna: true, status: true, quantidade: true, quantidadeProduzida: true,
        dataEntregaPrevista: true, dataFimReal: true, observacoes: true, clienteId: true, produtoId: true, cartaoLiberadoEm: true,
        itens: { where: { tipoMaterial: { in: ['PAPEL', 'TINTA'] } }, select: { descricaoProduto: true, tipoMaterial: true } },
        etapas: {
          orderBy: { sequencia: 'asc' },
          select: {
            id: true, sequencia: true, descricao: true, status: true, posicaoFila: true, centroProducaoId: true,
            tempoSetupMinutos: true, tempoOperacaoCalculado: true, tempoEsperaMinutos: true,
            dataInicioReal: true, dataFimReal: true, quantidadePrevista: true, quantidadeProduzida: true, quantidadePerda: true,
            agendaTravada: true, inicioAgendadoManual: true, velocidadeProgramada: true, tiragemPrevista: true,
        terceirizada: true, terceiroEnviadoEm: true, terceiroRetornoEm: true, terceiroNome: true,
            plano: { select: { tiragem: true } },
          },
        },
      },
    })

    // Tempo efetivo, planejado e fração restante por etapa (com as sobreposições da simulação).
    const prog = new Map<string, ReturnType<typeof programacaoDaEtapa> & { setupMin: number; velocidadeOs: number | null }>()
    for (const op of ops) {
      for (const e of op.etapas) {
        const c = e.centroProducaoId ? centroMap.get(e.centroProducaoId) : undefined
        const s = sim?.etapas?.[e.id]
        const velocidadeOs = s && s.velocidade !== undefined ? s.velocidade : e.velocidadeProgramada != null ? Number(e.velocidadeProgramada) : null
        const p = programacaoDaEtapa(
          {
            tipoProcessoCodigo: c?.tipoProcesso?.codigo ?? null,
            quantidadePrevista: Number(e.quantidadePrevista) || 0,
            quantidadeProduzida: Number(e.quantidadeProduzida) || 0,
            tempoOperacaoCalculado: Number(e.tempoOperacaoCalculado) || 0,
            velocidadeProgramada: velocidadeOs,
            tiragemPlano: e.tiragemPrevista != null ? Number(e.tiragemPrevista) : e.plano?.tiragem != null ? Number(e.plano.tiragem) : null,
            tiragemInformada: s?.tiragem ?? null,
          },
          c ? { velocidade: c.velocidadeNum, tempoPorVelocidade: !!c.tempoPorVelocidade } : null,
          { quantidade: Number(op.quantidade) || 0, observacoes: op.observacoes },
        )
        prog.set(e.id, { ...p, setupMin: s?.setupMin ?? (Number(e.tempoSetupMinutos) || 0), velocidadeOs })
      }
    }

    const clienteIds = [...new Set(ops.map((o) => o.clienteId).filter(Boolean))] as string[]
    const produtoIds = [...new Set(ops.map((o) => o.produtoId).filter(Boolean))] as string[]
    const [clientes, produtos] = await Promise.all([
      clienteIds.length ? prisma.cliente.findMany({ where: { id: { in: clienteIds }, empresaId }, select: { id: true, razaoSocial: true, nomeFantasia: true } }) : [],
      produtoIds.length ? prisma.produto.findMany({ where: { id: { in: produtoIds }, empresaId }, select: { id: true, nome: true } }) : [],
    ])
    const clienteMap = new Map(clientes.map((c) => [c.id, c.nomeFantasia || c.razaoSocial]))
    const produtoMap = new Map(produtos.map((p) => [p.id, p.nome]))

    // Motor de agenda (o mesmo do Gantt) só para OPs na fila e centros visíveis.
    const etapasAgenda: EtapaAgenda[] = []
    for (const op of ops) {
      if (!STATUS_FILA.includes(op.status)) continue
      for (const e of op.etapas) {
        if (!e.centroProducaoId || !centroMap.has(e.centroProducaoId)) continue
        const c = centroMap.get(e.centroProducaoId)!
        const p = prog.get(e.id)!
        etapasAgenda.push({
          id: e.id, ordemProducaoId: op.id, centroProducaoId: e.centroProducaoId, posicaoFila: e.posicaoFila, sequencia: e.sequencia,
          fracaoRestante: p.fracaoRestante, ordemProcesso: c.tipoProcesso?.posicao ?? 999,
          tempoSetupMinutos: p.setupMin, tempoOperacaoMinutos: p.operacaoMin,
          tempoEsperaMinutos: Number(e.tempoEsperaMinutos) || 0, status: e.status,
          dataInicioReal: e.dataInicioReal, dataFimReal: e.dataFimReal,
          turno: c.turnoProducao || null, excecoes: excecoesPorCentro[e.centroProducaoId],
          agendaTravada: Boolean(e.agendaTravada), inicioAgendadoManual: e.inicioAgendadoManual,
          terceirizada: Boolean(e.terceirizada), terceiroEnviadoEm: e.terceiroEnviadoEm, terceiroRetornoEm: e.terceiroRetornoEm,
        })
      }
    }
    const agenda = calcularAgenda(etapasAgenda, agora)

    return { agora, centros, centroMap, excecoesPorCentro, ops, clienteMap, produtoMap, agenda, prog }
}

export async function visaoGeralProgramacaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))
  // Acesso por menu (PCP > Permissões > Acesso a menus). Sem configuração = liberado, como os demais.
  app.addHook('preHandler', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await verificarAcessoMenu(user.empresaId, user.id, user.perfil, MENU, 'visualizar'))) {
      return reply.status(403).send({ message: 'Sem permissão para a Visão Geral da Programação.', code: 'PERMISSAO_NEGADA' })
    }
  })

  const carregar = carregarProgramacao

  const desdeDe = (v?: string) => {
    const [ano, mes] = (v ?? `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`).split('-').map(Number)
    return new Date(Date.UTC(ano, mes - 1, 1))
  }

  app.get('/visao-geral-programacao', async (request) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const q = z.object({ desde: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(request.query)
    const podeEditar = await podeEditarProgramacao(user)
    return { ...(await montar(user.empresaId, desdeDe(q.desde))), podeEditar, simulado: false }
  })

  /**
   * Simulação ("e se"): recalcula tudo com velocidades, setup, tiragem e horas/dia informados,
   * SEM gravar nada. O resultado só existe nesta resposta (consulta estimada).
   */
  app.post('/visao-geral-programacao/simular', async (request) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const body = z.object({ desde: z.string().regex(/^\d{4}-\d{2}$/).optional(), simulacao: simulacaoSchema }).parse(request.body)
    const podeEditar = await podeEditarProgramacao(user)
    return { ...(await montar(user.empresaId, desdeDe(body.desde), body.simulacao)), podeEditar, simulado: true }
  })

  /** Edição de verdade da máquina: velocidade padrão, calcular pela velocidade e horas/dia. */
  app.patch('/visao-geral-programacao/maquina/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await podeEditarProgramacao(user))) {
      return reply.status(403).send({ message: 'Sem permissão para editar a programação.', code: 'PERMISSAO_NEGADA' })
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = centroEdicaoSchema.parse(request.body)
    const centro = await prisma.centroProducao.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true, codigo: true, descricao: true, turnoProducaoId: true, turnoProducao: true },
    })
    if (!centro) return reply.status(404).send({ message: 'Máquina não encontrada' })

    const data: Record<string, unknown> = {}
    if (body.velocidade !== undefined) data.velocidade = body.velocidade
    if (body.tempoPorVelocidade !== undefined) data.tempoPorVelocidade = body.tempoPorVelocidade
    else if (body.velocidade != null) data.tempoPorVelocidade = true

    if (body.horasDia != null) {
      const novo = turnoComHoras(centro.turnoProducao, body.horasDia)!
      const compartilhado = centro.turnoProducaoId
        ? await prisma.centroProducao.count({ where: { empresaId: user.empresaId, turnoProducaoId: centro.turnoProducaoId, id: { not: id } } })
        : 0
      if (centro.turnoProducaoId && compartilhado === 0) {
        await prisma.turnoProducao.update({ where: { id: centro.turnoProducaoId }, data: { horaFim: novo.horaFim, duracaoMinutos: novo.duracaoMinutos } })
      } else {
        // Turno usado por outras máquinas (ou sem turno): cria um turno só desta máquina, para
        // não mudar as horas das demais.
        const turno = await prisma.turnoProducao.create({
          data: {
            empresaId: user.empresaId,
            codigo: `M${Date.now().toString(36).slice(-8).toUpperCase()}`.slice(0, 10),
            descricao: `${centro.descricao} (${body.horasDia}h/dia)`.slice(0, 100),
            horaInicio: novo.horaInicio, horaFim: novo.horaFim, diasSemana: novo.diasSemana, duracaoMinutos: novo.duracaoMinutos,
          },
        })
        data.turnoProducaoId = turno.id
      }
    }
    if (Object.keys(data).length) await prisma.centroProducao.update({ where: { id }, data: data as never })
    request.log.info({ usuario: user.id, centro: id, alteracao: body }, '[PCP] Visão Geral: máquina alterada')
    return { ok: true }
  })

  /** Edição de verdade de uma OS na fila: velocidade da OS e setup. */
  app.patch('/visao-geral-programacao/etapa/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await podeEditarProgramacao(user))) {
      return reply.status(403).send({ message: 'Sem permissão para editar a programação.', code: 'PERMISSAO_NEGADA' })
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = etapaEdicaoSchema.parse(request.body)
    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      select: { id: true, ordemProducaoId: true, descricao: true, status: true, velocidadeProgramada: true, tempoSetupMinutos: true, ordemProducao: { select: { status: true } } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })
    if (etapa.status === 'CONCLUIDA') return reply.status(400).send({ message: 'Etapa concluída não pode ser alterada' })

    const data: Record<string, unknown> = {}
    if (body.velocidade !== undefined) data.velocidadeProgramada = body.velocidade
    if (body.setupMin !== undefined) data.tempoSetupMinutos = body.setupMin
    if (!Object.keys(data).length) return { ok: true }
    await prisma.etapaOrdemProducao.update({ where: { id }, data: data as never })
    const partes: string[] = []
    if (body.velocidade !== undefined) partes.push(`velocidade ${etapa.velocidadeProgramada != null ? Number(etapa.velocidadeProgramada) : 'padrão'} → ${body.velocidade ?? 'padrão'}`)
    if (body.setupMin !== undefined) partes.push(`setup ${Number(etapa.tempoSetupMinutos)} → ${body.setupMin} min`)
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducaoId, statusAnterior: etapa.ordemProducao.status, statusNovo: etapa.ordemProducao.status, usuarioId: user.id,
        observacao: `Programação (Visão Geral): etapa "${etapa.descricao}" — ${partes.join(', ')}.`,
      },
    })
    return { ok: true }
  })

  // ── Cenários salvos (simulações com nome) ────────────────────────────────────
  // Qualquer pessoa com acesso à tela pode salvar e abrir cenários (não mexem na produção).
  // Excluir: quem criou ou quem tem "editar". Aplicar de verdade continua exigindo "editar".
  const cenarioBodySchema = z.object({
    nome: z.string().trim().min(1).max(120),
    descricao: z.string().max(2000).optional().nullable(),
    simulacao: simulacaoSchema,
  })

  app.get('/visao-geral-programacao/cenarios', async (request) => {
    const user = request.user as { empresaId: string }
    const lista = await prisma.cenarioProgramacao.findMany({
      where: { empresaId: user.empresaId },
      orderBy: { atualizadoEm: 'desc' },
      take: 100,
    })
    const ids = [...new Set(lista.flatMap((c) => [c.criadoPorId, c.aplicadoPorId]).filter(Boolean))] as string[]
    const usuarios = ids.length ? await prisma.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true } }) : []
    const nomes = new Map(usuarios.map((u) => [u.id, u.nome]))
    return lista.map((c) => {
      const s = (c.simulacao ?? {}) as Simulacao
      return {
        id: c.id, nome: c.nome, descricao: c.descricao, simulacao: s,
        alteracoes: Object.keys(s.centros ?? {}).length + Object.keys(s.etapas ?? {}).length,
        criadoPor: nomes.get(c.criadoPorId) ?? null, criadoPorId: c.criadoPorId,
        criadoEm: c.criadoEm.toISOString(), atualizadoEm: c.atualizadoEm.toISOString(),
        aplicadoEm: c.aplicadoEm?.toISOString() ?? null, aplicadoPor: c.aplicadoPorId ? nomes.get(c.aplicadoPorId) ?? null : null,
      }
    })
  })

  app.post('/visao-geral-programacao/cenarios', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = cenarioBodySchema.parse(request.body)
    const c = await prisma.cenarioProgramacao.create({
      data: { empresaId: user.empresaId, nome: body.nome, descricao: body.descricao ?? null, simulacao: body.simulacao as never, criadoPorId: user.id },
    })
    return reply.status(201).send({ id: c.id })
  })

  app.put('/visao-geral-programacao/cenarios/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = cenarioBodySchema.parse(request.body)
    const atual = await prisma.cenarioProgramacao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!atual) return reply.status(404).send({ message: 'Cenário não encontrado' })
    if (atual.criadoPorId !== user.id && !(await podeEditarProgramacao(user))) {
      return reply.status(403).send({ message: 'Só quem criou o cenário pode alterá-lo.' })
    }
    await prisma.cenarioProgramacao.update({ where: { id }, data: { nome: body.nome, descricao: body.descricao ?? null, simulacao: body.simulacao as never } })
    return { ok: true }
  })

  app.delete('/visao-geral-programacao/cenarios/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const atual = await prisma.cenarioProgramacao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!atual) return reply.status(404).send({ message: 'Cenário não encontrado' })
    if (atual.criadoPorId !== user.id && !(await podeEditarProgramacao(user))) {
      return reply.status(403).send({ message: 'Só quem criou o cenário pode excluí-lo.' })
    }
    await prisma.cenarioProgramacao.delete({ where: { id } })
    return { ok: true }
  })

  /** Marca o cenário como aplicado (a gravação em si é feita pelas rotas de máquina/etapa). */
  app.post('/visao-geral-programacao/cenarios/:id/aplicado', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await podeEditarProgramacao(user))) return reply.status(403).send({ message: 'Sem permissão para aplicar.' })
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const atual = await prisma.cenarioProgramacao.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!atual) return reply.status(404).send({ message: 'Cenário não encontrado' })
    await prisma.cenarioProgramacao.update({ where: { id }, data: { aplicadoEm: new Date(), aplicadoPorId: user.id } })
    return { ok: true }
  })

  async function montar(empresaId: string, desde: Date, sim?: Simulacao) {
    const { agora, centros, centroMap, excecoesPorCentro, ops, clienteMap, produtoMap, agenda, prog } = await carregar(empresaId, desde, sim)

    const filas = new Map<string, any[]>()
    const aguardando: any[] = []
    const opsSaida = ops.map((op) => {
      const os = op.referenciaExterna || String(op.numero)
      const obs = op.observacoes
      const cliente = tag(obs, 'Cliente') || (op.clienteId && clienteMap.get(op.clienteId)) || null
      const produto = tag(obs, 'Produto') || (op.produtoId && produtoMap.get(op.produtoId)) || null
      const aberta = op.status !== 'CONCLUIDA'
      const naFila = STATUS_FILA.includes(op.status)
      const encomendado = naFila && !op.cartaoLiberadoEm && temEncomendado(obs, op.itens)
      const temEstoque = !!obs && /em estoque/i.test(obs)
      const retidaTotal = encomendado && !temEstoque

      const etapaImpressao = op.etapas.find((e) => e.centroProducaoId && centroMap.get(e.centroProducaoId)?.tipoProcesso?.codigo === 'IMPRESSAO')
      const maquina = etapaImpressao?.centroProducaoId ? centroMap.get(etapaImpressao.centroProducaoId)?.descricao ?? null : null

      // Feito: OP concluída usa o total da OP; aberta usa o apontado da última etapa.
      const ultima = op.etapas[op.etapas.length - 1]
      const produzido = !aberta ? Number(op.quantidadeProduzida) || Number(ultima?.quantidadeProduzida) || 0 : Number(ultima?.quantidadeProduzida) || 0

      let previsao: Date | null = null
      let programada = encomendado
      let previsaoPausadaTerceiro = false
      for (const e of op.etapas) {
        if (!naFila || !ETAPA_ATIVA.includes(e.status) || !e.centroProducaoId) continue
        const c = centroMap.get(e.centroProducaoId)
        if (!c) continue
        programada = true
        if (retidaTotal) continue
        const ag = agenda.get(e.id)
        const pausadaTerceiro = !!(ag?.emTerceiro || ag?.aguardandoTerceiro)
        if (pausadaTerceiro) previsaoPausadaTerceiro = true
        if (ag && !pausadaTerceiro && (!previsao || ag.fimPrevisto > previsao)) previsao = ag.fimPrevisto
        const contagem = prog.get(e.id)!
        const turno = c.turnoProducao || null
        // Horas de TRABALHO que faltam (não o intervalo de calendário): já iniciada não refaz setup.
        const minRest = ag ? (e.dataInicioReal ? 0 : contagem.setupMin) + contagem.operacaoMin * contagem.fracaoRestante : 0
        // Etapa anterior = etapas do tipo de processo imediatamente anterior (ordem dos tipos, como na
        // Programação), não a sequência da OP — a sequência do PDF nem sempre segue o processo.
        const posAtual = c.tipoProcesso?.posicao ?? 999
        const posAnteriores = op.etapas
          .map((x) => (x.centroProducaoId ? centroMap.get(x.centroProducaoId)?.tipoProcesso?.posicao : undefined))
          .filter((p): p is number => p != null && p < posAtual)
        const posAnterior = posAnteriores.length ? Math.max(...posAnteriores) : null
        const anteriores = op.etapas
          .filter((x) => posAnterior != null && x.centroProducaoId && centroMap.get(x.centroProducaoId)?.tipoProcesso?.posicao === posAnterior)
          .map((x) => {
            const cx = centroMap.get(x.centroProducaoId!)!
            const ct = prog.get(x.id)!
            const agx = agenda.get(x.id)
            return {
              maquina: cx.descricao, status: x.status, produzido: ct.produzido, planejado: ct.planejado, progresso: ct.progresso,
              fimPrevisto: x.status === 'CONCLUIDA' ? (x.dataFimReal?.toISOString() ?? null) : (agx?.fimPrevisto.toISOString() ?? null),
            }
          })
        const lista = filas.get(c.id) ?? []
        lista.push({
          etapaId: e.id, opId: op.id, os, cliente, produto, descricao: e.descricao, status: e.status, posicaoFila: e.posicaoFila, sequencia: e.sequencia,
          entrega: op.dataEntregaPrevista?.toISOString() ?? null,
          base: contagem.base, planejado: contagem.planejado, produzido: contagem.produzido, progresso: contagem.progresso,
          setupMin: contagem.setupMin, operacaoMin: contagem.operacaoMin,
          velocidadeOs: contagem.velocidadeOs, velocidadeUsada: contagem.velocidade, origemTempo: contagem.origemTempo,
          // Por que começa mais tarde: espera a etapa anterior do processo desta OS (máquina dela).
          aguardando: (() => {
            const id = ag?.aguardandoEtapaId
            if (!id) return null
            const ant = op.etapas.find((x) => x.id === id)
            return ant?.centroProducaoId ? centroMap.get(ant.centroProducaoId)?.descricao ?? 'etapa anterior' : 'etapa anterior'
          })(),
          ultrapassada: !!ag?.ultrapassada,
          horasRestantes: Math.round((minRest / 60) * 10) / 10,
          terceiro: ag?.emTerceiro ? 'NO_TERCEIRO' : ag?.aguardandoTerceiro ? 'AGUARDANDO_TERCEIRO' : null,
          inicioPrevisto: pausadaTerceiro ? null : ag?.inicioPrevisto.toISOString() ?? null, fimPrevisto: pausadaTerceiro ? null : ag?.fimPrevisto.toISOString() ?? null,
          segmentos: ag && !pausadaTerceiro ? segmentosAteFim(ag.fimPrevisto, minRest, turno, excecoesPorCentro[c.id] ?? []) : [],
          etapaAnterior: anteriores,
          // Cascata da OS (todas as etapas na ordem do processo) para o hover no nº da OP.
          cascata: [...op.etapas]
            .sort((a, b) =>
              (a.centroProducaoId ? centroMap.get(a.centroProducaoId)?.tipoProcesso?.posicao ?? 999 : 999) -
                (b.centroProducaoId ? centroMap.get(b.centroProducaoId)?.tipoProcesso?.posicao ?? 999 : 999) || a.sequencia - b.sequencia)
            .map((x) => {
              const cx = x.centroProducaoId ? centroMap.get(x.centroProducaoId) : undefined
              const agx = agenda.get(x.id)
              const pausada = !!(agx?.emTerceiro || agx?.aguardandoTerceiro)
              return {
                etapaId: x.id,
                descricao: nomeEtapaPelaMaquina(x.descricao, { descricao: cx?.descricao, tipoProcessoCodigo: cx?.tipoProcesso?.codigo }),
                maquina: cx?.descricao ?? null,
                status: x.status,
                atual: x.id === e.id,
                terceiro: agx?.emTerceiro ? 'NO_TERCEIRO' : agx?.aguardandoTerceiro ? 'AGUARDANDO_TERCEIRO' : null,
                inicio: x.dataInicioReal?.toISOString() ?? (pausada ? null : agx?.inicioPrevisto.toISOString() ?? null),
                fim: x.dataFimReal?.toISOString() ?? (pausada ? null : agx?.fimPrevisto.toISOString() ?? null),
              }
            }),
        })
        filas.set(c.id, lista)
      }
      if (encomendado) {
        aguardando.push({ opId: op.id, os, cliente, produto, entrega: op.dataEntregaPrevista?.toISOString() ?? null, cartao: cartaoDaOp(obs, op.itens), parcial: temEstoque })
      }

      return {
        id: op.id, os, cliente, produto,
        quantidade: Number(op.quantidade) || 0,
        produzido,
        entrega: op.dataEntregaPrevista?.toISOString() ?? null,
        status: op.status,
        aberta,
        tipoOp: tag(obs, 'TipoOp')?.toUpperCase() ?? null,
        maquina,
        cartao: cartaoDaOp(obs, op.itens),
        matriz: tag(obs, 'Matriz'),
        montagem: tag(obs, 'Montagem'),
        formato: tag(obs, 'Formato'),
        cores: tag(obs, 'Cores'),
        pantones: pantonesDaOp(op.itens),
        programada,
        aguardandoCartao: encomendado,
        previsao: previsaoPausadaTerceiro ? null : previsao?.toISOString() ?? null,
        previsaoPausadaTerceiro,
        concluidaEm: op.dataFimReal?.toISOString() ?? null,
      }
    })

    // Capacidade (horas/dia) das próximas 2 semanas por máquina, para a Carga das máquinas.
    const hoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate())
    const dias = Array.from({ length: 14 }, (_, i) => new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + i))

    const maquinas = centros.map((c) => {
      const fila = (filas.get(c.id) ?? []).sort((a, b) =>
        (a.posicaoFila ?? 1e9) - (b.posicaoFila ?? 1e9) || String(a.inicioPrevisto ?? '').localeCompare(String(b.inicioPrevisto ?? '')),
      )
      const turno = c.turnoProducao || null
      const capacidade = dias.map((d) => {
        const jan = janelaDoDia(d, turno, excecoesPorCentro[c.id] ?? [])
        return { dia: chaveDia(d), horas: jan === null ? 24 : jan.trabalha ? Math.round(((jan.fimMin - jan.inicioMin) / 60) * 10) / 10 : 0 }
      })
      return {
        id: c.id, codigo: c.codigo, nome: c.descricao,
        grupo: c.tipoProcesso?.descricao ?? 'Sem tipo', grupoCodigo: c.tipoProcesso?.codigo ?? null, grupoPosicao: c.tipoProcesso?.posicao ?? 999,
        posicao: c.posicao ?? 999,
        unidade: baseContagem(c.tipoProcesso?.codigo) === 'UNIDADE' ? 'unid.' : 'folhas',
        velocidade: c.velocidadeNum,
        tempoPorVelocidade: !!c.tempoPorVelocidade,
        horasDia: turno ? Math.round((turno.duracaoMinutos / 60) * 10) / 10 : null,
        capacidade,
        fila,
      }
    })

    return {
      geradoEm: agora.toISOString(),
      desde: desde.toISOString(),
      dias: dias.map(chaveDia),
      ops: opsSaida,
      maquinas,
      aguardandoCartao: aguardando,
    }
  }

  /** Consulta de OP: todas as etapas (inclusive concluídas), posição na fila e histórico. */
  app.get('/visao-geral-programacao/op/:os', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { os } = z.object({ os: z.string().min(1) }).parse(request.params)
    const numero = Number(os)
    const op = await prisma.ordemProducao.findFirst({
      where: {
        empresaId: user.empresaId,
        OR: [{ referenciaExterna: os }, ...(Number.isInteger(numero) ? [{ numero }] : [])],
      },
      orderBy: { criadoEm: 'desc' },
      select: { id: true },
    })
    if (!op) return reply.status(404).send({ message: `OS ${os} não encontrada` })

    const { agora, centroMap, ops, clienteMap, produtoMap, agenda, prog } = await carregar(user.empresaId, new Date(Date.UTC(2000, 0, 1)))
    const alvo = ops.find((o) => o.id === op.id)
    if (!alvo) return reply.status(404).send({ message: `OS ${os} não encontrada` })
    const obs = alvo.observacoes

    // Posição na fila: mesma ordem da Programação (posicaoFila) entre as etapas ativas do centro.
    const filaPorCentro = new Map<string, Array<{ id: string; pos: number | null }>>()
    for (const o of ops) {
      if (!STATUS_FILA.includes(o.status)) continue
      for (const e of o.etapas) {
        if (!e.centroProducaoId || !ETAPA_ATIVA.includes(e.status)) continue
        const l = filaPorCentro.get(e.centroProducaoId) ?? []
        l.push({ id: e.id, pos: e.posicaoFila })
        filaPorCentro.set(e.centroProducaoId, l)
      }
    }
    for (const l of filaPorCentro.values()) l.sort((a, b) => (a.pos ?? 1e9) - (b.pos ?? 1e9))

    // Ordem do processo (posição do tipo de processo) e, dentro dele, a sequência da OP.
    const posTipo = (id: string | null) => (id ? centroMap.get(id)?.tipoProcesso?.posicao ?? 999 : 999)
    const etapasOrdenadas = [...alvo.etapas].sort((a, b) => posTipo(a.centroProducaoId) - posTipo(b.centroProducaoId) || a.sequencia - b.sequencia)
    // Quebra em produção: a etapa original é encerrada com o que fez e o saldo vira outra etapa
    // "<descrição> [saldo ...]". Enquanto o saldo não termina, a original é PARCIAL (não concluída por inteiro).
    const baseDescricao = (d: string) => d.replace(/\s*\[saldo[^\]]*\]\s*$/i, '').trim()
    const saldosAbertos = alvo.etapas.filter((s) => /\[saldo/i.test(s.descricao) && s.status !== 'CONCLUIDA')
    const etapas = etapasOrdenadas.map((e) => {
      const parcial =
        e.status === 'CONCLUIDA' &&
        !/\[saldo/i.test(e.descricao) &&
        saldosAbertos.some((s) => s.id !== e.id && s.sequencia === e.sequencia && baseDescricao(s.descricao) === baseDescricao(e.descricao))
      const c = e.centroProducaoId ? centroMap.get(e.centroProducaoId) : undefined
      const ct = prog.get(e.id)!
      const fila = e.centroProducaoId ? filaPorCentro.get(e.centroProducaoId) : undefined
      const idx = fila ? fila.findIndex((x) => x.id === e.id) : -1
      const ag = agenda.get(e.id)
      return {
        id: e.id, sequencia: e.sequencia,
        descricao: nomeEtapaPelaMaquina(e.descricao, { descricao: c?.descricao, tipoProcessoCodigo: c?.tipoProcesso?.codigo }),
        status: e.status, parcial,
        grupo: c?.tipoProcesso?.descricao ?? null, maquina: c?.descricao ?? null,
        posicaoFila: idx >= 0 ? `${idx + 1}/${fila!.length}` : null,
        base: ct.base, planejado: ct.planejado, produzido: ct.produzido, perda: Number(e.quantidadePerda) || 0, progresso: ct.progresso,
        terceiro: ag?.emTerceiro ? 'NO_TERCEIRO' : ag?.aguardandoTerceiro ? 'AGUARDANDO_TERCEIRO' : null,
        terceiroNome: (e as any).terceiroNome ?? null,
        terceiroEnviadoEm: (e as any).terceiroEnviadoEm?.toISOString?.() ?? null,
        inicio: e.dataInicioReal?.toISOString() ?? (ag?.emTerceiro ? ag.inicioPrevisto.toISOString() : ag?.aguardandoTerceiro ? null : ag?.inicioPrevisto.toISOString()) ?? null,
        fim: e.dataFimReal?.toISOString() ?? (ag?.emTerceiro || ag?.aguardandoTerceiro ? null : ag?.fimPrevisto.toISOString()) ?? null,
        inicioReal: !!e.dataInicioReal, fimReal: !!e.dataFimReal,
      }
    })

    const [logs, apontamentos] = await Promise.all([
      prisma.logOrdemProducao.findMany({
        where: { ordemProducaoId: alvo.id, ordemProducao: { empresaId: user.empresaId } },
        orderBy: { criadoEm: 'desc' }, take: 200,
        select: { criadoEm: true, statusAnterior: true, statusNovo: true, observacao: true, usuarioId: true },
      }),
      prisma.apontamentoEtapa.findMany({
        where: { empresaId: user.empresaId, etapaOrdemProducao: { ordemProducaoId: alvo.id } },
        orderBy: { dataHora: 'desc' }, take: 300,
        select: {
          dataHora: true, tipo: true, quantidadeProduzida: true, quantidadePerda: true, motivoPerda: true, motivoParada: true, observacao: true,
          etapaOrdemProducao: { select: { centroProducao: { select: { descricao: true } } } },
        },
      }),
    ])
    const usuarioIds = [...new Set(logs.map((l) => l.usuarioId).filter(Boolean))] as string[]
    const usuarios = usuarioIds.length ? await prisma.usuario.findMany({ where: { id: { in: usuarioIds } }, select: { id: true, nome: true } }) : []
    const nomes = new Map(usuarios.map((u) => [u.id, u.nome]))

    const historico = [
      ...logs.map((l) => ({
        data: l.criadoEm.toISOString(),
        texto: l.observacao || (l.statusAnterior !== l.statusNovo ? `Status ${l.statusAnterior} → ${l.statusNovo}` : 'Registro'),
        usuario: nomes.get(l.usuarioId) ?? null,
      })),
      ...apontamentos.map((a) => {
        const maq = a.etapaOrdemProducao?.centroProducao?.descricao ?? ''
        const t =
          a.tipo === 'PRODUCAO' ? `Produção apontada: ${Number(a.quantidadeProduzida).toLocaleString('pt-BR')}`
          : a.tipo === 'PERDA' ? `Perda apontada: ${Number(a.quantidadePerda).toLocaleString('pt-BR')}${a.motivoPerda ? ` (${a.motivoPerda})` : ''}`
          : a.tipo === 'PARADA' ? `Parada${a.motivoParada ? `: ${a.motivoParada}` : ''}`
          : a.tipo === 'RETOMADA' ? 'Retomada' : a.tipo
        return { data: a.dataHora.toISOString(), texto: `${maq ? maq + ': ' : ''}${t}${a.observacao ? ` — ${a.observacao}` : ''}`, usuario: null }
      }),
    ].sort((a, b) => b.data.localeCompare(a.data))

    return {
      geradoEm: agora.toISOString(),
      op: {
        id: alvo.id, os: alvo.referenciaExterna || String(alvo.numero), status: alvo.status,
        cliente: tag(obs, 'Cliente') || (alvo.clienteId && clienteMap.get(alvo.clienteId)) || null,
        produto: tag(obs, 'Produto') || (alvo.produtoId && produtoMap.get(alvo.produtoId)) || null,
        quantidade: Number(alvo.quantidade) || 0,
        tiragem: tiragemDaEtapa(obs, Number(alvo.quantidade) || 0, null),
        entrega: alvo.dataEntregaPrevista?.toISOString() ?? null,
        produzido: Number(alvo.quantidadeProduzida) || 0,
        aguardandoCartao: STATUS_FILA.includes(alvo.status) && !alvo.cartaoLiberadoEm && temEncomendado(obs, alvo.itens),
      },
      etapas,
      historico,
    }
  })
}
