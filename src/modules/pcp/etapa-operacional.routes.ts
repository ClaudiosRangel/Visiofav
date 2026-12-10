import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import bcrypt from 'bcryptjs'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'
import { perfilGuard } from '../../middleware/perfil-guard'
import { extrairTextoPdf } from './importacao-op/pdf-extractor.service'
import { isGprintPdf, parseGprintPdf } from './importacao-op/parsers/gprint-parser'
import { getOpPdfPath, carregarOpPdf } from '../../lib/storage'
import { proximoNumeroOp } from '../ordem-producao/ordem-producao.service'
import { reordenarFilaAutomaticamente } from './fila-ordenacao.service'
import { minutosDentroDoTurno } from './tempo-trabalhavel.service'
import {
  iniciarEtapa,
  pausarEtapa,
  apontarProducao,
  concluirEtapa,
  EtapaOperacionalError,
} from './etapa-operacional.service'
import { getPermissoes, verificarPermissaoAcao, PermissoesPorProcesso } from './permissoes-pcp.routes'
import { codigoDeposito } from '../deposito/deposito.routes'
import { baseContagem, resolverPlanejadoDaEtapa, tiragemDaEtapa } from './base-contagem.service'
import { programacaoDaEtapa } from './tempo-programacao.service'
import { carregarProgramacao } from './visao-geral-programacao.routes'
import { nomeEtapaPelaMaquina } from './nome-etapa'
import { exigirEtapaNaMaquina, exigirEtapaNaMaquinaVarias, exigirFolhaNasMaquinas, folhaDaEtapa, FormatoMaquinaError } from './formato-maquina.service'
import { montarResumoProducao } from './resumo-producao-op.service'
import { classificarOrigemOp } from './origem-op'

const idSchema = z.object({ id: z.string().uuid() })

export async function etapaOperacionalRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  /**
   * Helper: verifica se o usuário tem permissão para executar uma ação em
   * determinada etapa. Busca o tipoProcessoId do centro da etapa e consulta
   * as permissões configuradas. ADMIN/SUPER_ADMIN sempre passam.
   */
  async function verificarPermissaoEtapa(
    user: { id: string; empresaId: string; perfil?: string },
    etapaId: string,
    acao: keyof PermissoesPorProcesso,
  ): Promise<{ permitido: boolean; tipoProcessoId?: string | null }> {
    // ADMIN/SUPER_ADMIN bypass
    if (user.perfil === 'SUPER_ADMIN' || user.perfil === 'ADMIN') {
      return { permitido: true }
    }
    const permissoes = await getPermissoes(user.empresaId, user.id)
    // Busca o tipoProcessoId do centro associado à etapa
    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id: etapaId, ordemProducao: { empresaId: user.empresaId } },
      select: { centroProducao: { select: { tipoProcessoId: true } } },
    })
    const tipoProcessoId = etapa?.centroProducao?.tipoProcessoId || null
    const permitido = verificarPermissaoAcao(permissoes, acao, tipoProcessoId)
    return { permitido, tipoProcessoId }
  }

  /**
   * Helper: verifica permissão para ações no nível da OP (postergar, prioridade).
   * Busca o tipoProcessoId a partir das etapas da OP (usa o da primeira etapa ativa).
   */
  async function verificarPermissaoOp(
    user: { id: string; empresaId: string; perfil?: string },
    opId: string,
    acao: keyof PermissoesPorProcesso,
  ): Promise<boolean> {
    if (user.perfil === 'SUPER_ADMIN' || user.perfil === 'ADMIN') return true
    const permissoes = await getPermissoes(user.empresaId, user.id)
    // Busca a primeira etapa da OP para determinar o tipo de processo
    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { ordemProducaoId: opId },
      select: { centroProducao: { select: { tipoProcessoId: true } } },
      orderBy: { sequencia: 'asc' },
    })
    const tipoProcessoId = etapa?.centroProducao?.tipoProcessoId || null
    return verificarPermissaoAcao(permissoes, acao, tipoProcessoId)
  }

  // -------------------------------------------------------------------------
  // Trava de SEQUÊNCIA (spec gantt-travar-sequencia) — helpers
  // -------------------------------------------------------------------------

  const STATUS_ATIVOS_FILA = ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA']

  /** Pode alterar a trava de sequência de etapas deste centro? (admin ou permissão). */
  async function podeAlterarSequenciaNoCentro(
    user: { id: string; empresaId: string; perfil?: string },
    centroProducaoId: string | null,
  ): Promise<boolean> {
    if (user.perfil === 'SUPER_ADMIN' || user.perfil === 'ADMIN') return true
    const permissoes = await getPermissoes(user.empresaId, user.id)
    let tipoProcessoId: string | null = null
    if (centroProducaoId) {
      const centro = await prisma.centroProducao.findFirst({
        where: { id: centroProducaoId, empresaId: user.empresaId },
        select: { tipoProcessoId: true },
      })
      tipoProcessoId = centro?.tipoProcessoId ?? null
    }
    return verificarPermissaoAcao(permissoes, 'podeTravarSequencia', tipoProcessoId)
  }

  async function logTravaOp(opId: string, usuarioId: string, observacao: string) {
    await prisma.logOrdemProducao.create({
      data: { ordemProducaoId: opId, statusAnterior: '', statusNovo: '', usuarioId, observacao },
    })
  }

  /**
   * Se a etapa está travada por sequência e o usuário NÃO é autorizado, responde
   * 403 (e registra a recusa no log). Retorna true quando a operação deve parar.
   */
  async function recusarSeTravadaSemPermissao(
    user: { id: string; empresaId: string; perfil?: string },
    etapa: { id: string; ordemProducaoId: string; descricao: string; centroProducaoId: string | null; sequenciaTravada: boolean },
    reply: { status: (c: number) => { send: (b: unknown) => unknown } },
    operacao: string,
  ): Promise<boolean> {
    if (!etapa.sequenciaTravada) return false
    if (await podeAlterarSequenciaNoCentro(user, etapa.centroProducaoId)) return false
    await logTravaOp(etapa.ordemProducaoId, user.id, `Operação recusada (${operacao}): etapa "${etapa.descricao}" está com a sequência travada`)
    reply.status(403).send({
      message: `A sequência desta etapa está travada. Só quem tem a permissão "Travar sequência" pode ${operacao}.`,
      etapasTravadas: [{ id: etapa.id, descricao: etapa.descricao }],
    })
    return true
  }

  // =========================================================================
  // PATCH /api/pcp/etapas/reordenar — Reordena etapas na fila de uma máquina
  // =========================================================================
  app.patch('/etapas/reordenar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const body = z.object({
      centroProducaoId: z.string().uuid(),
      etapaIds: z.array(z.string().uuid()).min(1),
      // ID da etapa que o usuário efetivamente arrastou (dnd-kit `active.id`)
      // — só ela é marcada como `ordemManual=true` (posição fixa, sobrepõe
      // os critérios automáticos). As demais etapas apenas têm sua
      // `posicaoFila` atualizada para refletir o novo array, mas continuam
      // participando da ordenação automática normalmente quando uma nova
      // etapa entrar na fila. Opcional por compatibilidade com chamadas
      // antigas — se omitido, nenhuma etapa é marcada como manual.
      etapaMovidaId: z.string().uuid().optional(),
    }).parse(request.body)

    // Verificar permissão de reordenar fila
    if (user.perfil !== 'SUPER_ADMIN' && user.perfil !== 'ADMIN') {
      const permissoes = await getPermissoes(user.empresaId, user.id)
      if (!permissoes.podeReordenarFila) {
        return reply.status(403).send({ message: 'Sem permissão para reordenar a fila' })
      }
    }

    // Verify all etapas belong to this empresa and centro
    const etapas = await prisma.etapaOrdemProducao.findMany({
      where: {
        id: { in: body.etapaIds },
        centroProducaoId: body.centroProducaoId,
        ordemProducao: { empresaId: user.empresaId },
      },
    })

    if (etapas.length !== body.etapaIds.length) {
      return reply.status(400).send({ message: 'Uma ou mais etapas não pertencem ao centro informado' })
    }

    // Trava de SEQUÊNCIA: se alguma etapa travada mudaria de posição, só quem
    // tem a permissão "Travar sequência" (ou admin) pode reordenar.
    const travadasAfetadas = etapas.filter(
      (e) => e.sequenciaTravada && e.posicaoFila !== body.etapaIds.indexOf(e.id) + 1,
    )
    const autorizadoSequencia = travadasAfetadas.length === 0
      ? true
      : await podeAlterarSequenciaNoCentro(user, body.centroProducaoId)
    if (!autorizadoSequencia) {
      for (const e of travadasAfetadas) {
        await logTravaOp(e.ordemProducaoId, user.id, `Reordenação recusada: etapa "${e.descricao}" tem a sequência travada (posição ${e.posicaoFila})`)
      }
      return reply.status(403).send({
        message: 'Reordenação bloqueada: há etapas com a sequência travada. Só quem tem a permissão "Travar sequência" pode alterá-las.',
        etapasTravadas: travadasAfetadas.map((e) => ({ id: e.id, descricao: e.descricao, posicaoFila: e.posicaoFila })),
      })
    }

    // Update posicaoFila for each etapa based on array order.
    // TODAS as etapas da fila são marcadas como ordemManual=true — o usuário
    // definiu a ordem inteira ao arrastar, não apenas a etapa individual.
    // Isso garante que `reordenarFilaAutomaticamente` (chamada por importação
    // de PDF, adicionar OS, mover etapa, etc.) NUNCA mexe numa fila que já
    // foi organizada manualmente pelo usuário.
    const updates = body.etapaIds.map((id, index) =>
      prisma.etapaOrdemProducao.update({
        where: { id },
        data: {
          posicaoFila: index + 1,
          ordemManual: true,
        },
      })
    )
    await prisma.$transaction(updates)

    // Auditoria: autorizado alterou a posição de etapa(s) travada(s) por sequência.
    for (const e of travadasAfetadas) {
      await logTravaOp(
        e.ordemProducaoId,
        user.id,
        `Etapa "${e.descricao}" (sequência travada) mudou da posição ${e.posicaoFila} para ${body.etapaIds.indexOf(e.id) + 1} por usuário autorizado`,
      )
    }

    // Log de auditoria — reordenação de fila
    // Loga apenas na OP da etapa efetivamente arrastada (se informada),
    // senão loga para cada OP distinta envolvida.
    if (body.etapaMovidaId) {
      const etapaMovida = etapas.find(e => e.id === body.etapaMovidaId)
      if (etapaMovida) {
        const novaPosicao = body.etapaIds.indexOf(body.etapaMovidaId) + 1
        await prisma.logOrdemProducao.create({
          data: {
            ordemProducaoId: etapaMovida.ordemProducaoId,
            statusAnterior: '',
            statusNovo: '',
            usuarioId: user.id,
            observacao: `Fila reordenada: etapa movida para posição ${novaPosicao}`,
          },
        })
      }
    } else {
      // Sem etapaMovidaId, loga para cada OP única
      const opsUnicas = [...new Set(etapas.map(e => e.ordemProducaoId))]
      for (const opId of opsUnicas) {
        await prisma.logOrdemProducao.create({
          data: {
            ordemProducaoId: opId,
            statusAnterior: '',
            statusNovo: '',
            usuarioId: user.id,
            observacao: `Fila reordenada manualmente`,
          },
        })
      }
    }

    return { success: true, reordenadas: body.etapaIds.length }
  })

  // =========================================================================
  // PATCH /api/pcp/programacao/reordenar-fila-cortadeira — Reordena a fila
  // COMBINADA de um centro CORTADEIRA, onde etapas de OP e Requisições de
  // Corte (RC) convivem no MESMO espaço de posição. Recebe a lista ordenada
  // de itens heterogêneos e grava `posicaoFila` sequencial (1..N) em cada um
  // no seu respectivo model. Spec pcp-planos-frente-costa-rc (Fase A).
  // =========================================================================
  app.patch('/programacao/reordenar-fila-cortadeira', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const body = z.object({
      centroProducaoId: z.string().uuid(),
      itens: z.array(z.object({
        tipo: z.enum(['etapa', 'rc']),
        id: z.string().uuid(),
      })).min(1),
    }).parse(request.body)

    // Permissão: mesma regra de reordenar fila.
    if (user.perfil !== 'SUPER_ADMIN' && user.perfil !== 'ADMIN') {
      const permissoes = await getPermissoes(user.empresaId, user.id)
      if (!permissoes.podeReordenarFila) {
        return reply.status(403).send({ message: 'Sem permissão para reordenar a fila' })
      }
    }

    const etapaIds = body.itens.filter(i => i.tipo === 'etapa').map(i => i.id)
    const rcIds = body.itens.filter(i => i.tipo === 'rc').map(i => i.id)

    // Validar propriedade: etapas no centro informado + empresa; RCs da empresa.
    const etapas = etapaIds.length > 0 ? await prisma.etapaOrdemProducao.findMany({
      where: { id: { in: etapaIds }, centroProducaoId: body.centroProducaoId, ordemProducao: { empresaId: user.empresaId } },
      select: { id: true, ordemProducaoId: true, descricao: true, posicaoFila: true, sequenciaTravada: true },
    }) : []
    const rcs = rcIds.length > 0 ? await prisma.requisicaoCorte.findMany({
      where: { id: { in: rcIds }, empresaId: user.empresaId },
      select: { id: true },
    }) : []
    const etapasValidas = new Set(etapas.map(e => e.id))
    const rcsValidas = new Set(rcs.map(r => r.id))

    // Trava de SEQUÊNCIA: mesma regra do /etapas/reordenar, considerando a
    // posição combinada (etapas + RCs) que será gravada.
    const posNova = new Map<string, number>()
    {
      let p = 1
      for (const item of body.itens) {
        if (item.tipo === 'etapa' ? etapasValidas.has(item.id) : rcsValidas.has(item.id)) {
          if (item.tipo === 'etapa') posNova.set(item.id, p)
          p++
        }
      }
    }
    const travadasAfetadas = etapas.filter((e) => e.sequenciaTravada && e.posicaoFila !== posNova.get(e.id))
    if (travadasAfetadas.length > 0 && !(await podeAlterarSequenciaNoCentro(user, body.centroProducaoId))) {
      for (const e of travadasAfetadas) {
        await logTravaOp(e.ordemProducaoId, user.id, `Reordenação recusada: etapa "${e.descricao}" tem a sequência travada (posição ${e.posicaoFila})`)
      }
      return reply.status(403).send({
        message: 'Reordenação bloqueada: há etapas com a sequência travada. Só quem tem a permissão "Travar sequência" pode alterá-las.',
        etapasTravadas: travadasAfetadas.map((e) => ({ id: e.id, descricao: e.descricao, posicaoFila: e.posicaoFila })),
      })
    }

    // Grava posicaoFila sequencial (1..N) seguindo a ordem combinada recebida.
    const updates: any[] = []
    let pos = 1
    for (const item of body.itens) {
      if (item.tipo === 'etapa') {
        if (!etapasValidas.has(item.id)) continue
        updates.push(prisma.etapaOrdemProducao.update({ where: { id: item.id }, data: { posicaoFila: pos++, ordemManual: true } }))
      } else {
        if (!rcsValidas.has(item.id)) continue
        updates.push(prisma.requisicaoCorte.update({ where: { id: item.id }, data: { posicaoFila: pos++ } }))
      }
    }
    await prisma.$transaction(updates)

    return { success: true, reordenados: updates.length }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/iniciar — Operador inicia a etapa
  // =========================================================================
  app.patch('/etapas/:id/iniciar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)
    const body = z.object({ funcionarioId: z.string().uuid().optional() }).parse(request.body)

    // Verificar permissão
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeIniciar')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para iniciar etapas neste tipo de processo' })
    }

    try {
      return await iniciarEtapa(id, user.empresaId, body.funcionarioId || user.id)
    } catch (err) {
      if (err instanceof EtapaOperacionalError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      throw err
    }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/pausar — Pausa a etapa (parada de máquina)
  // =========================================================================
  app.patch('/etapas/:id/pausar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)
    const body = z.object({
      motivoParada: z.enum(['MANUTENCAO', 'FALTA_MATERIAL', 'ACERTO_MAQUINA', 'TROCA_TURNO', 'OUTRO']),
      observacao: z.string().optional(),
      codigoParadaId: z.string().uuid().optional(),
    }).parse(request.body)

    // Verificar permissão
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podePausar')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para pausar etapas neste tipo de processo' })
    }

    try {
      return await pausarEtapa(id, user.empresaId, body)
    } catch (err) {
      if (err instanceof EtapaOperacionalError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      throw err
    }
  })

  // =========================================================================
  // POST /api/pcp/etapas/:id/apontar — Registra produção parcial
  //
  // Aceita tanto JSON puro (Content-Type: application/json, sem foto — mantém
  // 100% compatível com chamadas antigas) quanto multipart/form-data (quando
  // o operador anexa a foto da contagem produzida). No multipart, os campos
  // numéricos chegam como string e precisam ser convertidos antes do parse.
  // =========================================================================
  app.post('/etapas/:id/apontar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)

    // Verificar permissão de apontar
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeApontar')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para apontar produção neste tipo de processo' })
    }

    const bodySchema = z.object({
      quantidadeProduzida: z.coerce.number().min(0).default(0),
      quantidadePerda: z.coerce.number().min(0).default(0),
      motivoPerda: z.enum(['ACERTO', 'REFUGO', 'DEFEITO', 'APARA']).optional(),
      funcionarioId: z.string().uuid().optional(),
      observacao: z.string().optional(),
      posterior: z.preprocess((v) => v === true || v === 'true', z.boolean()).optional(),
    })

    let body: z.infer<typeof bodySchema>
    let fotoUrl: string | undefined

    if (request.isMultipart()) {
      const camposRecebidos: Record<string, string> = {}
      const parts = request.parts()
      for await (const part of parts) {
        if (part.type === 'file') {
          const allowedMimes = ['image/jpeg', 'image/png', 'image/webp']
          if (!allowedMimes.includes(part.mimetype)) {
            return reply.status(400).send({ message: 'Formato de foto inválido. Use JPEG, PNG ou WebP.' })
          }
          const buffer = await part.toBuffer()
          if (buffer.length > 5 * 1024 * 1024) {
            return reply.status(400).send({ message: 'Foto muito grande. Máximo 5MB.' })
          }
          fotoUrl = `data:${part.mimetype};base64,${buffer.toString('base64')}`
        } else {
          camposRecebidos[part.fieldname] = part.value as string
        }
      }
      body = bodySchema.parse(camposRecebidos)
    } else {
      body = bodySchema.parse(request.body)
    }

    try {
      const apontamento = await apontarProducao(id, user.empresaId, { ...body, fotoUrl, usuarioId: user.id })
      return reply.status(201).send(apontamento)
    } catch (err) {
      if (err instanceof EtapaOperacionalError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      throw err
    }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/terceirizar — Marca/desmarca a etapa como terceirizada.
  // Enquanto enviada e sem retorno, não ocupa a fila da máquina e a previsão das
  // etapas seguintes da OS fica pausada (ver agendarCapacidadeFinita).
  // =========================================================================
  app.patch('/etapas/:id/terceirizar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)
    const body = z.object({
      terceirizada: z.boolean(),
      nome: z.string().trim().max(120).nullable().optional(),
      enviadoEm: z.string().datetime().nullable().optional(),
    }).parse(request.body)

    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeEditarObservacao')
    if (!permitido) return reply.status(403).send({ message: 'Sem permissão para terceirizar etapas neste tipo de processo' })

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      select: { id: true, status: true, descricao: true, ordemProducaoId: true, terceirizada: true, terceiroRetornoEm: true, ordemProducao: { select: { status: true } } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })
    if (etapa.status === 'CONCLUIDA') return reply.status(400).send({ message: 'Etapa já concluída' })
    if (etapa.terceirizada && etapa.terceiroRetornoEm) return reply.status(400).send({ message: 'O retorno do terceiro já foi informado' })

    const enviadoEm = body.terceirizada ? (body.enviadoEm ? new Date(body.enviadoEm) : new Date()) : null
    const atualizada = await prisma.etapaOrdemProducao.update({
      where: { id },
      data: body.terceirizada
        ? { terceirizada: true, terceiroEnviadoEm: enviadoEm, terceiroRetornoEm: null, terceiroNome: body.nome || null }
        : { terceirizada: false, terceiroEnviadoEm: null, terceiroRetornoEm: null, terceiroNome: null },
      select: { id: true, terceirizada: true, terceiroEnviadoEm: true, terceiroRetornoEm: true, terceiroNome: true },
    })
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducaoId, statusAnterior: etapa.ordemProducao.status, statusNovo: etapa.ordemProducao.status, usuarioId: user.id,
        observacao: body.terceirizada
          ? `Etapa "${etapa.descricao}" enviada ao terceiro${body.nome ? ` (${body.nome})` : ''}: previsão das etapas seguintes pausada até o retorno.`
          : `Etapa "${etapa.descricao}" voltou a ser produzida internamente (terceirização desfeita).`,
      },
    })
    return atualizada
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/terceiro-retorno — Informa que a etapa voltou do terceiro.
  // Conclui a etapa (aceita a quantidade recebida) e retoma a previsão das seguintes.
  // =========================================================================
  app.patch('/etapas/:id/terceiro-retorno', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)
    const body = z.object({
      retornoEm: z.string().datetime().nullable().optional(),
      quantidadeProduzida: z.coerce.number().min(0).optional(),
    }).parse(request.body ?? {})

    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeFinalizar')
    if (!permitido) return reply.status(403).send({ message: 'Sem permissão para finalizar etapas neste tipo de processo' })

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      select: { id: true, status: true, descricao: true, ordemProducaoId: true, terceirizada: true, terceiroRetornoEm: true, terceiroNome: true, ordemProducao: { select: { status: true } } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })
    if (!etapa.terceirizada) return reply.status(400).send({ message: 'A etapa não está terceirizada' })
    if (etapa.terceiroRetornoEm) return reply.status(400).send({ message: 'O retorno do terceiro já foi informado' })

    try {
      const resultado = await concluirEtapa(id, user.empresaId, user.id, {
        encerrarSemInicio: etapa.status === 'PENDENTE',
        quantidadeProduzida: body.quantidadeProduzida,
      })
      await prisma.etapaOrdemProducao.update({ where: { id }, data: { terceiroRetornoEm: body.retornoEm ? new Date(body.retornoEm) : new Date() } })
      await prisma.logOrdemProducao.create({
        data: {
          ordemProducaoId: etapa.ordemProducaoId, statusAnterior: etapa.ordemProducao.status, statusNovo: etapa.ordemProducao.status, usuarioId: user.id,
          observacao: `Etapa "${etapa.descricao}" retornou do terceiro${etapa.terceiroNome ? ` (${etapa.terceiroNome})` : ''}: previsão das etapas seguintes retomada.`,
        },
      })
      return resultado
    } catch (err) {
      if (err instanceof EtapaOperacionalError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/concluir — Finaliza a etapa
  // =========================================================================
  app.patch('/etapas/:id/concluir', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)

    // Verificar permissão
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeFinalizar')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para finalizar etapas neste tipo de processo' })
    }

    // Corpo opcional (Gantt → "Encerrar split"): permite encerrar etapa PENDENTE
    // informando a quantidade produzida (aceita zero).
    const opcoes = z.object({
      encerrarSemInicio: z.boolean().optional(),
      quantidadeProduzida: z.coerce.number().min(0).optional(),
    }).parse(request.body ?? {})

    try {
      return await concluirEtapa(id, user.empresaId, user.id, opcoes)
    } catch (err) {
      if (err instanceof EtapaOperacionalError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      throw err
    }
  })

  // =========================================================================
  // POST /api/pcp/etapas/:id/desmembrar — Divide quantidade entre máquinas
  // =========================================================================
  app.post('/etapas/:id/desmembrar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)

    // Verificar permissão
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeDesmembrar')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para desmembrar etapas neste tipo de processo' })
    }

    const body = z.object({
      // Base da divisão:
      //  - QUANTIDADE (unidades da OP, padrão/legado) — valida só a soma de qtd.
      //  - TIRAGEM (folhas/passagens) — valida só a soma de tiragem.
      //  - QTD_TIRAGEM (spec pcp-desmembrar-qtd-e-tiragem) — cada parte informa
      //    quantidade E tiragem; valida AS DUAS somas. Default QUANTIDADE para
      //    não quebrar chamadas antigas.
      base: z.enum(['QUANTIDADE', 'TIRAGEM', 'QTD_TIRAGEM']).optional().default('QUANTIDADE'),
      partes: z.array(z.object({
        centroProducaoId: z.string().uuid(),
        quantidade: z.number().positive(),
        // Tiragem da parte (folhas) — obrigatória só no modo QTD_TIRAGEM.
        tiragem: z.number().positive().optional(),
        observacao: z.string().optional(),
      })).min(2, 'Informe pelo menos 2 partes para desmembrar'),
    }).parse(request.body)

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id },
      include: {
        ordemProducao: { select: { empresaId: true, quantidade: true, observacoes: true } },
        plano: { select: { tiragem: true } },
      },
    })

    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })
    if (etapa.ordemProducao.empresaId !== user.empresaId) return reply.status(403).send({ message: 'Sem acesso' })

    if (etapa.status !== 'PENDENTE') {
      return reply.status(400).send({ message: 'Só é possível desmembrar etapas com status PENDENTE' })
    }
    if (await recusarSeTravadaSemPermissao(user, etapa, reply, 'desmembrar a etapa')) return

    // Totais de referência. qtd = quantidade da OP; tiragem = tiragem resolvida
    // da etapa (plano → [Tiragem] → Qtd/Montagem → quantidade), mesma fonte da
    // regra de Base de Contagem (não diverge).
    const qtdOp = Number(etapa.ordemProducao.quantidade)
    const totalTiragem = tiragemDaEtapa(
      etapa.ordemProducao.observacoes,
      Number(etapa.quantidadePrevista) > 0 ? Number(etapa.quantidadePrevista) : qtdOp,
      etapa.tiragemPrevista != null ? Number(etapa.tiragemPrevista) : etapa.plano?.tiragem != null ? Number(etapa.plano.tiragem) : null,
    )

    // Modo QTD_TIRAGEM: valida as DUAS somas (qtd e tiragem) — spec
    // pcp-desmembrar-qtd-e-tiragem. Cada parte precisa ter quantidade E tiragem.
    if (body.base === 'QTD_TIRAGEM') {
      const semTiragem = body.partes.findIndex((p) => p.tiragem == null || p.tiragem <= 0)
      if (semTiragem >= 0) {
        return reply.status(400).send({ message: `Informe a tiragem (folhas) da parte ${semTiragem + 1}` })
      }
      const somaQtd = body.partes.reduce((acc, p) => acc + p.quantidade, 0)
      const somaTir = body.partes.reduce((acc, p) => acc + (p.tiragem || 0), 0)
      if (Math.abs(somaQtd - qtdOp) > 0.01) {
        return reply.status(400).send({
          message: `A soma das quantidades (${somaQtd}) deve ser igual ao total da etapa (${qtdOp} un)`,
        })
      }
      if (Math.abs(somaTir - totalTiragem) > 0.01) {
        return reply.status(400).send({
          message: `A soma das tiragens (${somaTir}) deve ser igual ao total da etapa (${totalTiragem} folhas)`,
        })
      }
    }

    // Base ÚNICA (QUANTIDADE | TIRAGEM): total de referência conforme a base.
    const totalReferencia = body.base === 'TIRAGEM' ? totalTiragem : qtdOp
    const unidadeLabel = body.base === 'TIRAGEM' ? 'folhas' : 'un'

    if (body.base !== 'QTD_TIRAGEM') {
      const somaPartes = body.partes.reduce((acc, p) => acc + p.quantidade, 0)
      if (Math.abs(somaPartes - totalReferencia) > 0.01) {
        return reply.status(400).send({
          message: `A soma das partes (${somaPartes}) deve ser igual ao total da etapa (${totalReferencia} ${unidadeLabel}, base ${body.base})`,
        })
      }
    }

    // Folha da OP precisa caber no formato de cada máquina das partes (bloqueio, sem liberação).
    try {
      await exigirEtapaNaMaquinaVarias(user.empresaId, id, body.partes.map((p) => p.centroProducaoId))
    } catch (err) {
      if (err instanceof FormatoMaquinaError) return reply.status(422).send({ message: err.message, code: err.code })
      throw err
    }

    // Base TIRAGEM: o usuário informou FOLHAS. Elas vão para a tiragem da parte; a quantidade
    // (unidades) é a proporção correspondente da OP — antes as folhas iam para a quantidade.
    // A última parte fecha a soma exata (sem perder unidade no arredondamento).
    const qtdPorParte: number[] = body.partes.map((p) => p.quantidade)
    if (body.base === 'TIRAGEM') {
      let acumulado = 0
      body.partes.forEach((p, i) => {
        if (i === body.partes.length - 1) { qtdPorParte[i] = Math.max(0, Math.round((qtdOp - acumulado) * 10000) / 10000); return }
        const q = totalTiragem > 0 ? Math.round(qtdOp * (p.quantidade / totalTiragem)) : 0
        qtdPorParte[i] = q
        acumulado += q
      })
    }

    // Remove a etapa original
    await prisma.etapaOrdemProducao.delete({ where: { id } })

    // Cria as novas etapas (uma por parte)
    const novasEtapas = []
    for (let i = 0; i < body.partes.length; i++) {
      const parte = body.partes[i]

      // Busca nome do centro
      const centro = await prisma.centroProducao.findFirst({
        where: { id: parte.centroProducaoId, empresaId: user.empresaId },
        select: { codigo: true, descricao: true },
      })

      // Rateio do tempo de operação proporcional à fração da parte. No modo
      // QTD_TIRAGEM a tiragem dita o tempo de máquina → rateia por tiragem
      // (fallback quantidade se não houver tiragem total). Nas bases únicas,
      // rateia pela própria base (comportamento legado preservado).
      const fracao =
        body.base === 'QTD_TIRAGEM'
          ? (totalTiragem > 0 ? (parte.tiragem || 0) / totalTiragem : (qtdOp > 0 ? parte.quantidade / qtdOp : 0))
          : (totalReferencia > 0 ? parte.quantidade / totalReferencia : 0)

      // Rótulo da descrição conforme o modo (no QTD_TIRAGEM mostra os dois).
      const rotuloParte =
        body.base === 'QTD_TIRAGEM'
          ? `${parte.quantidade} un / ${parte.tiragem} folhas`
          : body.base === 'TIRAGEM'
            ? `${qtdPorParte[i]} un / ${parte.quantidade} folhas`
            : `${parte.quantidade} ${unidadeLabel}`

      const nova = await prisma.etapaOrdemProducao.create({
        data: {
          ordemProducaoId: etapa.ordemProducaoId,
          sequencia: etapa.sequencia * 10 + i + 1, // ex: seq 3 vira 31, 32
          descricao: `${etapa.descricao} [${centro?.codigo || 'PARTE'}${i + 1}] (${rotuloParte})`,
          centroProducaoId: parte.centroProducaoId,
          tempoSetupMinutos: Number(etapa.tempoSetupMinutos),
          tempoOperacaoCalculado: Math.round(Number(etapa.tempoOperacaoCalculado) * fracao * 100) / 100,
          tempoEsperaMinutos: Number(etapa.tempoEsperaMinutos),
          quantidadePrevista: qtdPorParte[i],
          // Tiragem prevista (folhas): no QTD_TIRAGEM é a informada; na base TIRAGEM é o próprio
          // valor da parte (folhas). Na base QUANTIDADE fica null (legado: deriva da quantidade).
          tiragemPrevista: body.base === 'QTD_TIRAGEM' ? parte.tiragem : body.base === 'TIRAGEM' ? parte.quantidade : null,
          status: 'PENDENTE',
          observacaoOperador: parte.observacao || null,
        },
      })

      novasEtapas.push(nova)
    }

    // Log de auditoria — desmembramento (registra a base para rastreabilidade)
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducaoId,
        statusAnterior: etapa.status,
        statusNovo: etapa.status,
        usuarioId: user.id,
        observacao:
          body.base === 'QTD_TIRAGEM'
            ? `Etapa "${etapa.descricao}" desmembrada (qtd+tiragem) em ${novasEtapas.length} partes: ${novasEtapas.map(e => `${Number(e.quantidadePrevista)} un / ${e.tiragemPrevista != null ? Number(e.tiragemPrevista) : '—'} folhas`).join(', ')}`
            : `Etapa "${etapa.descricao}" desmembrada (base ${body.base}) em ${novasEtapas.length} partes: ${novasEtapas.map(e => `${Number(e.quantidadePrevista)} ${unidadeLabel}`).join(', ')}`,
      },
    })

    return reply.status(201).send({
      message: `Etapa desmembrada em ${novasEtapas.length} partes`,
      etapaOriginalId: id,
      novasEtapas: novasEtapas.map(e => ({ id: e.id, descricao: e.descricao, quantidade: Number(e.quantidadePrevista) })),
    })
  })

  // =========================================================================
  // POST /api/pcp/etapas/:id/quebrar-em-producao — Quebra de etapa JÁ INICIADA.
  // Lança a produção até o momento, encerra a etapa no que ela fez (nada se perde:
  // apontamentos e leituras continuam nela) e o SALDO vira um novo split PENDENTE
  // no FINAL da fila da máquina (a mesma, por padrão, ou outra escolhida).
  // =========================================================================
  app.post('/etapas/:id/quebrar-em-producao', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)

    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeDesmembrar')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para desmembrar etapas neste tipo de processo' })
    }

    const body = z.object({
      quantidadeProduzida: z.number().min(0).default(0),
      quantidadePerda: z.number().min(0).default(0),
      centroProducaoId: z.string().uuid().optional(),
      observacao: z.string().max(500).optional(),
    }).parse(request.body ?? {})

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      include: {
        ordemProducao: { select: { quantidade: true, observacoes: true, status: true } },
        plano: { select: { tiragem: true } },
        centroProducao: { select: { codigo: true, descricao: true, tipoProcesso: { select: { codigo: true } } } },
      },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })
    if (!['EM_ANDAMENTO', 'PAUSADA'].includes(etapa.status)) {
      return reply.status(400).send({ message: 'A quebra em produção vale só para etapa iniciada (em andamento ou pausada)' })
    }
    if (await recusarSeTravadaSemPermissao(user, etapa, reply, 'quebrar a etapa')) return

    const destinoId = body.centroProducaoId || etapa.centroProducaoId
    if (!destinoId) return reply.status(400).send({ message: 'Informe a máquina do saldo' })
    const destino = await prisma.centroProducao.findFirst({
      where: { id: destinoId, empresaId: user.empresaId },
      select: { id: true, codigo: true, descricao: true },
    })
    if (!destino) return reply.status(404).send({ message: 'Máquina do saldo não encontrada' })
    if (destinoId !== etapa.centroProducaoId) {
      try {
        await exigirEtapaNaMaquina(user.empresaId, id, destinoId)
      } catch (err) {
        if (err instanceof FormatoMaquinaError) return reply.status(422).send({ message: err.message, code: err.code })
        throw err
      }
    }

    // Totais da etapa (unidades e folhas) e base de contagem do processo.
    const base = baseContagem(etapa.centroProducao?.tipoProcesso?.codigo ?? null)
    const qtdTotal = Number(etapa.quantidadePrevista) > 0 ? Number(etapa.quantidadePrevista) : Number(etapa.ordemProducao.quantidade)
    const tirTotal = tiragemDaEtapa(
      etapa.ordemProducao.observacoes,
      qtdTotal,
      etapa.tiragemPrevista != null ? Number(etapa.tiragemPrevista) : etapa.plano?.tiragem != null ? Number(etapa.plano.tiragem) : null,
    )
    const planejadoBase = base === 'TIRAGEM' ? tirTotal : qtdTotal
    const produzidoBase = Number(etapa.quantidadeProduzida) + body.quantidadeProduzida
    const saldoBase = Math.round((planejadoBase - produzidoBase) * 10000) / 10000
    const unidade = base === 'TIRAGEM' ? 'folhas' : 'un'
    if (!(planejadoBase > 0) || saldoBase <= 0) {
      return reply.status(400).send({
        message: `Não há saldo para quebrar: produzido ${produzidoBase} de ${planejadoBase} ${unidade}. Conclua a etapa.`,
      })
    }

    // 1) Lança a produção até o momento (fica na etapa original).
    if (body.quantidadeProduzida > 0 || body.quantidadePerda > 0) {
      await apontarProducao(id, user.empresaId, {
        quantidadeProduzida: body.quantidadeProduzida,
        quantidadePerda: body.quantidadePerda,
        observacao: 'Produção até a quebra',
      })
    }

    // 2) Divide unidades/folhas/tempo entre o feito e o saldo.
    const fracaoSaldo = saldoBase / planejadoBase
    const saldoQtd = base === 'TIRAGEM' ? Math.round(qtdTotal * fracaoSaldo) : saldoBase
    const saldoTir = base === 'TIRAGEM' ? saldoBase : Math.round(tirTotal * fracaoSaldo)
    const tempoOp = Number(etapa.tempoOperacaoCalculado)

    const ultima = await prisma.etapaOrdemProducao.aggregate({
      where: { centroProducaoId: destinoId, status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] }, ordemProducao: { empresaId: user.empresaId } },
      _max: { posicaoFila: true },
    })
    const descricaoBase = etapa.descricao.replace(/\s*\[saldo[^\]]*\]$/i, '')
    const rotulo = base === 'TIRAGEM' ? `${saldoTir} folhas / ${saldoQtd} un` : `${saldoQtd} un / ${saldoTir} folhas`

    // 3) Cria o saldo no final da fila (mesma sequência do roteiro: o próximo processo continua esperando por ele).
    const saldo = await prisma.etapaOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducaoId,
        sequencia: etapa.sequencia,
        descricao: `${descricaoBase} [saldo ${rotulo}]`.slice(0, 200),
        centroProducaoId: destinoId,
        recursoId: etapa.recursoId,
        planoId: etapa.planoId,
        planosNomes: etapa.planosNomes,
        tipoColagem: etapa.tipoColagem,
        tempoSetupMinutos: Number(etapa.tempoSetupMinutos),
        tempoOperacaoCalculado: Math.round(tempoOp * fracaoSaldo * 100) / 100,
        tempoEsperaMinutos: Number(etapa.tempoEsperaMinutos),
        velocidadeProgramada: etapa.velocidadeProgramada,
        quantidadePrevista: saldoQtd,
        tiragemPrevista: saldoTir,
        status: 'PENDENTE',
        posicaoFila: (ultima._max.posicaoFila ?? 0) + 1,
        observacaoOperador: body.observacao || null,
      },
    })

    // 4) Ajusta a etapa original para o que ela fez e encerra.
    await prisma.etapaOrdemProducao.update({
      where: { id },
      data: {
        quantidadePrevista: Math.max(0, Math.round((qtdTotal - saldoQtd) * 10000) / 10000),
        tiragemPrevista: Math.max(0, Math.round((tirTotal - saldoTir) * 10000) / 10000),
        tempoOperacaoCalculado: Math.round(tempoOp * (1 - fracaoSaldo) * 100) / 100,
      },
    })
    try {
      await concluirEtapa(id, user.empresaId, user.id)
    } catch (err) {
      // Não deixa o saldo órfão se o encerramento falhar.
      await prisma.etapaOrdemProducao.delete({ where: { id: saldo.id } }).catch(() => undefined)
      throw err
    }

    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducaoId,
        statusAnterior: etapa.ordemProducao.status,
        statusNovo: etapa.ordemProducao.status,
        usuarioId: user.id,
        observacao:
          `Quebra em produção da etapa "${descricaoBase}" (${etapa.centroProducao?.codigo ?? 'sem centro'}): ` +
          `produzido ${produzidoBase} de ${planejadoBase} ${unidade}; saldo ${rotulo} no final da fila de ${destino.codigo} - ${destino.descricao}.`,
      },
    })

    return reply.status(201).send({
      message: `Etapa quebrada: saldo de ${rotulo} no final da fila de ${destino.codigo}`,
      etapaOriginalId: id,
      saldo: { id: saldo.id, centroProducaoId: destinoId, quantidade: saldoQtd, tiragem: saldoTir, posicaoFila: saldo.posicaoFila },
    })
  })

  // =========================================================================
  // DELETE /api/pcp/etapas/:id/reverter-parte — Remove parte desmembrada e soma qtd na irmã
  // =========================================================================
  app.delete('/etapas/:id/reverter-parte', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idSchema.parse(request.params)

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })
    if (etapa.status !== 'PENDENTE') return reply.status(400).send({ message: 'Só é possível reverter etapas PENDENTES' })
    if (Number(etapa.quantidadePrevista) <= 0) return reply.status(400).send({ message: 'Esta etapa não é resultado de desmembramento' })
    if (await recusarSeTravadaSemPermissao(user as { id: string; empresaId: string; perfil?: string }, etapa, reply, 'reverter o desmembramento')) return

    // Buscar etapa "irmã" (mesma OP, quantidadePrevista > 0, diferente desta)
    const irma = await prisma.etapaOrdemProducao.findFirst({
      where: {
        ordemProducaoId: etapa.ordemProducaoId,
        id: { not: id },
        quantidadePrevista: { gt: 0 },
        status: 'PENDENTE',
      },
    })

    if (irma) {
      // Soma a quantidade na irmã
      await prisma.etapaOrdemProducao.update({
        where: { id: irma.id },
        data: { quantidadePrevista: Number(irma.quantidadePrevista) + Number(etapa.quantidadePrevista) },
      })
    }

    // Remove a etapa
    await prisma.etapaOrdemProducao.delete({ where: { id } })

    return { message: 'Parte removida', quantidadeDevolvida: Number(etapa.quantidadePrevista), etapaIrmaId: irma?.id || null }
  })

  // =========================================================================
  // GET /api/pcp/etapas/:id/apontamentos — Histórico de apontamentos
  // =========================================================================
  app.get('/etapas/:id/apontamentos', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idSchema.parse(request.params)

    const apontamentos = await prisma.apontamentoEtapa.findMany({
      where: { etapaOrdemProducaoId: id, empresaId: user.empresaId },
      orderBy: { dataHora: 'desc' },
    })

    const totais = {
      totalProduzido: apontamentos.reduce((acc, a) => acc + Number(a.quantidadeProduzida), 0),
      totalPerda: apontamentos.reduce((acc, a) => acc + Number(a.quantidadePerda), 0),
      totalParadas: apontamentos.filter(a => a.tipo === 'PARADA').length,
      tempoParadaTotal: apontamentos.reduce((acc, a) => acc + (a.tempoParadaMinutos || 0), 0),
    }

    // Base de contagem por Tipo de Processo (spec base-contagem-por-tipo-processo).
    // Filtro empresaId explícito pela OP real (multi-tenant). `contagem` usa o
    // total produzido acumulado da etapa como apontado.
    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      select: {
        quantidadePrevista: true,
        quantidadeProduzida: true,
        tiragemPrevista: true,
        centroProducao: { select: { tipoProcesso: { select: { codigo: true } } } },
        plano: { select: { tiragem: true } },
        ordemProducao: { select: { quantidade: true, observacoes: true } },
      },
    })
    const contagem = etapa
      ? resolverPlanejadoDaEtapa(
          {
            tipoProcessoCodigo: etapa.centroProducao?.tipoProcesso?.codigo ?? null,
            quantidadePrevista: Number(etapa.quantidadePrevista) || 0,
            quantidadeProduzida: Number(etapa.quantidadeProduzida) || 0,
            tiragemPrevista: (etapa as any).tiragemPrevista != null ? Number((etapa as any).tiragemPrevista) : null,
          },
          {
            tiragem: tiragemDaEtapa(
              etapa.ordemProducao?.observacoes,
              Number(etapa.quantidadePrevista) > 0 ? Number(etapa.quantidadePrevista) : Number(etapa.ordemProducao?.quantidade) || 0,
              (etapa as any).tiragemPrevista != null ? Number((etapa as any).tiragemPrevista) : etapa.plano?.tiragem != null ? Number(etapa.plano.tiragem) : null,
            ),
          },
          { quantidade: Number(etapa.ordemProducao?.quantidade) || 0 },
        )
      : null

    return { etapaId: id, apontamentos, totais, contagem }
  })

  // =========================================================================
  // GET /api/pcp/ordens-producao/:opId/apontamentos — Histórico de apontamentos
  // de TODAS as etapas da OP (inclusive concluídas), para a tela da OP.
  // =========================================================================
  app.get('/ordens-producao/:opId/apontamentos', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { opId } = z.object({ opId: z.string().uuid() }).parse(request.params)

    const op = await prisma.ordemProducao.findFirst({
      where: { id: opId, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    const apontamentos = await prisma.apontamentoEtapa.findMany({
      where: { empresaId: user.empresaId, etapaOrdemProducao: { ordemProducaoId: opId } },
      orderBy: { dataHora: 'desc' },
      take: 1000,
      select: {
        id: true,
        tipo: true,
        dataHora: true,
        quantidadeProduzida: true,
        quantidadePerda: true,
        quantidadeRetrabalho: true,
        motivoPerda: true,
        motivoParada: true,
        tempoParadaMinutos: true,
        observacao: true,
        cancelado: true,
        funcionarioId: true,
        etapaOrdemProducao: {
          select: {
            id: true,
            sequencia: true,
            descricao: true,
            status: true,
            centroProducao: { select: { codigo: true, descricao: true } },
          },
        },
      },
    })

    const idsFunc = [...new Set(apontamentos.map((a) => a.funcionarioId).filter(Boolean))] as string[]
    const usuarios = idsFunc.length
      ? await prisma.usuario.findMany({ where: { id: { in: idsFunc } }, select: { id: true, nome: true } })
      : []
    const nomes = new Map(usuarios.map((u) => [u.id, u.nome]))

    const validos = apontamentos.filter((a) => !a.cancelado)
    return {
      apontamentos: apontamentos.map((a) => ({
        id: a.id,
        tipo: a.tipo,
        dataHora: a.dataHora,
        quantidadeProduzida: Number(a.quantidadeProduzida),
        quantidadePerda: Number(a.quantidadePerda),
        quantidadeRetrabalho: Number(a.quantidadeRetrabalho ?? 0),
        motivoPerda: a.motivoPerda,
        motivoParada: a.motivoParada,
        tempoParadaMinutos: a.tempoParadaMinutos,
        observacao: a.observacao,
        cancelado: a.cancelado,
        operador: a.funcionarioId ? (nomes.get(a.funcionarioId) ?? null) : null,
        etapa: {
          id: a.etapaOrdemProducao.id,
          sequencia: a.etapaOrdemProducao.sequencia,
          descricao: a.etapaOrdemProducao.descricao,
          status: a.etapaOrdemProducao.status,
          centro: a.etapaOrdemProducao.centroProducao
            ? `${a.etapaOrdemProducao.centroProducao.codigo} - ${a.etapaOrdemProducao.centroProducao.descricao}`
            : null,
        },
      })),
      totais: {
        totalProduzido: validos.reduce((s, a) => s + Number(a.quantidadeProduzida), 0),
        totalPerda: validos.reduce((s, a) => s + Number(a.quantidadePerda), 0),
        totalParadas: validos.filter((a) => a.tipo === 'PARADA').length,
        tempoParadaTotal: validos.reduce((s, a) => s + (a.tempoParadaMinutos || 0), 0),
      },
    }
  })

  // =========================================================================
  // GET /api/pcp/ordens-producao/:opId/resumo-producao — Visão geral da produção
  // da OP: por onde passou, tempo real x previsto, perdas, paradas, ocorrências.
  // =========================================================================
  app.get('/ordens-producao/:opId/resumo-producao', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { opId } = z.object({ opId: z.string().uuid() }).parse(request.params)

    const op = await prisma.ordemProducao.findFirst({
      where: { id: opId, empresaId: user.empresaId },
      select: {
        status: true, quantidade: true, dataEntregaPrevista: true, dataEntregaOriginal: true,
        dataInicioReal: true, dataFimReal: true, vezesPostergada: true,
        etapas: {
          select: {
            id: true, sequencia: true, descricao: true, status: true,
            tempoSetupMinutos: true, tempoOperacaoCalculado: true,
            dataInicioReal: true, dataFimReal: true, quantidadeProduzida: true, quantidadePerda: true,
            centroProducao: { select: { codigo: true, descricao: true } },
          },
        },
        logs: {
          select: { criadoEm: true, observacao: true, statusNovo: true, usuarioId: true },
          orderBy: { criadoEm: 'asc' },
          take: 2000,
        },
      },
    })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    const apontamentos = await prisma.apontamentoEtapa.findMany({
      where: { empresaId: user.empresaId, etapaOrdemProducao: { ordemProducaoId: opId } },
      select: {
        etapaOrdemProducaoId: true, tipo: true, dataHora: true, quantidadeProduzida: true, quantidadePerda: true,
        motivoPerda: true, motivoParada: true, tempoParadaMinutos: true, funcionarioId: true, cancelado: true,
      },
      take: 5000,
    })
    const idsUsuarios = [...new Set([
      ...apontamentos.map((a) => a.funcionarioId),
      ...op.logs.map((l) => l.usuarioId),
    ].filter(Boolean))] as string[]
    const usuarios = idsUsuarios.length
      ? await prisma.usuario.findMany({ where: { id: { in: idsUsuarios } }, select: { id: true, nome: true } })
      : []
    const nome = new Map(usuarios.map((u) => [u.id, u.nome]))

    return montarResumoProducao(
      {
        status: op.status,
        quantidade: Number(op.quantidade),
        dataEntregaPrevista: op.dataEntregaPrevista,
        dataEntregaOriginal: op.dataEntregaOriginal,
        dataInicioReal: op.dataInicioReal,
        dataFimReal: op.dataFimReal,
        vezesPostergada: op.vezesPostergada ?? 0,
      },
      op.etapas.map((e) => ({
        id: e.id,
        sequencia: e.sequencia,
        descricao: e.descricao,
        status: e.status,
        centro: e.centroProducao ? `${e.centroProducao.codigo} - ${e.centroProducao.descricao}` : null,
        tempoSetupMinutos: Number(e.tempoSetupMinutos),
        tempoOperacaoMinutos: Number(e.tempoOperacaoCalculado),
        dataInicioReal: e.dataInicioReal,
        dataFimReal: e.dataFimReal,
        quantidadeProduzida: Number(e.quantidadeProduzida),
        quantidadePerda: Number(e.quantidadePerda),
      })),
      apontamentos.map((a) => ({
        etapaId: a.etapaOrdemProducaoId,
        tipo: a.tipo,
        dataHora: a.dataHora,
        quantidadeProduzida: Number(a.quantidadeProduzida),
        quantidadePerda: Number(a.quantidadePerda),
        motivoPerda: a.motivoPerda,
        motivoParada: a.motivoParada,
        tempoParadaMinutos: a.tempoParadaMinutos,
        operador: a.funcionarioId ? (nome.get(a.funcionarioId) ?? null) : null,
        cancelado: a.cancelado,
      })),
      op.logs.map((l) => ({
        criadoEm: l.criadoEm,
        observacao: l.observacao,
        statusNovo: l.statusNovo,
        usuario: l.usuarioId ? (nome.get(l.usuarioId) ?? null) : null,
      })),
      new Date(),
    )
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/observacao — Atualiza observação do operador (inline)
  // =========================================================================
  app.patch('/etapas/:id/observacao', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)
    const body = z.object({ observacaoOperador: z.string().max(500) }).parse(request.body)

    // Verificar permissão
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeEditarObservacao')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para editar observação neste tipo de processo' })
    }

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      select: { id: true, observacaoOperador: true },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })

    // Preservar tags internas ([PREIMPRESS:*], [MATRIZ_OK]) ao atualizar
    // a observação do operador — o usuário edita só o texto livre, não as tags
    const tagsExistentes: string[] = []
    if (etapa.observacaoOperador) {
      const matchPreimpress = etapa.observacaoOperador.match(/\[PREIMPRESS:\w+\]/)
      if (matchPreimpress) tagsExistentes.push(matchPreimpress[0])
      if (etapa.observacaoOperador.includes('[MATRIZ_OK]')) tagsExistentes.push('[MATRIZ_OK]')
    }
    const textoLimpo = body.observacaoOperador.replace(/\[PREIMPRESS:\w+\]/g, '').replace(/\[MATRIZ_OK\]/g, '').trim()
    const novaObs = tagsExistentes.length > 0
      ? (textoLimpo ? `${textoLimpo} ${tagsExistentes.join(' ')}` : tagsExistentes.join(' '))
      : textoLimpo

    const atualizada = await prisma.etapaOrdemProducao.update({
      where: { id },
      data: { observacaoOperador: novaObs || null },
    })

    return { id: atualizada.id, observacaoOperador: atualizada.observacaoOperador }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/enviar — Registra envio de material da
  // Cortadeira para um depósito do WMS (coluna "Enviado" do painel).
  // Grava depositoId + quantidade; retorna o código formatado (DEP-001) e a
  // string de exibição (ex: "DEP-001 1500"). Passar depositoId=null limpa o
  // envio.
  // =========================================================================
  app.patch('/etapas/:id/enviar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)
    const body = z.object({
      depositoId: z.string().uuid().nullable().optional(),
      quantidade: z.coerce.number().min(0).nullable().optional(),
    }).parse(request.body)

    // Reusa a permissão de edição de observação (mesma natureza: dado
    // operacional editável na linha do painel).
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeEditarObservacao')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para registrar envio neste tipo de processo' })
    }

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      select: { id: true },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })

    // Limpar envio quando depositoId vem null/vazio
    if (!body.depositoId) {
      const atualizada = await prisma.etapaOrdemProducao.update({
        where: { id },
        data: { enviadoDepositoId: null, enviadoQuantidade: null },
      })
      return { id: atualizada.id, enviado: null }
    }

    // Valida que o depósito pertence à empresa do usuário
    const deposito = await prisma.deposito.findFirst({
      where: { id: body.depositoId, empresaId: user.empresaId },
      select: { id: true, descricao: true },
    })
    if (!deposito) return reply.status(400).send({ message: 'Depósito não encontrado' })

    const atualizada = await prisma.etapaOrdemProducao.update({
      where: { id },
      data: {
        enviadoDepositoId: deposito.id,
        enviadoQuantidade: body.quantidade ?? null,
      },
      select: { id: true, enviadoDepositoId: true, enviadoQuantidade: true },
    })

    const codigo = await codigoDeposito(user.empresaId, deposito.id)
    const quantidade = atualizada.enviadoQuantidade != null ? Number(atualizada.enviadoQuantidade) : null
    return {
      id: atualizada.id,
      enviado: {
        depositoId: deposito.id,
        depositoDescricao: deposito.descricao,
        codigo,
        quantidade,
        display: quantidade != null ? `${codigo} ${quantidade.toLocaleString('pt-BR')}` : codigo,
      },
    }
  })

  // =========================================================================
  // DELETE /api/pcp/etapas/:id — Exclui etapa manual
  // =========================================================================
  app.delete('/etapas/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idSchema.parse(request.params)

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })
    if (etapa.status !== 'PENDENTE') return reply.status(400).send({ message: 'Só é possível excluir etapas PENDENTES' })
    if (await recusarSeTravadaSemPermissao(user as { id: string; empresaId: string; perfil?: string }, etapa, reply, 'excluir a etapa')) return

    // Só permite excluir manuais ou desmembradas
    const isManual = etapa.descricao.includes('[MANUAL]') || etapa.descricao.startsWith('Lançamento manual')
    const isDesmembramento = Number(etapa.quantidadePrevista) > 0
    if (!isManual && !isDesmembramento) {
      return reply.status(400).send({ message: 'Só é possível excluir etapas adicionadas manualmente ou desmembradas' })
    }

    await prisma.etapaOrdemProducao.delete({ where: { id } })
    return { message: 'Etapa excluída' }
  })

  // =========================================================================
  // DELETE /api/pcp/etapas/:id/reverter-desmembramento — Remove parte desmembrada e soma quantidade na irmã
  // =========================================================================
  app.delete('/etapas/:id/reverter-desmembramento', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idSchema.parse(request.params)

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })
    if (Number(etapa.quantidadePrevista) <= 0) {
      return reply.status(400).send({ message: 'Esta etapa não é um desmembramento' })
    }
    if (etapa.status !== 'PENDENTE') {
      return reply.status(400).send({ message: 'Só é possível reverter etapas PENDENTES' })
    }
    if (await recusarSeTravadaSemPermissao(user as { id: string; empresaId: string; perfil?: string }, etapa, reply, 'reverter o desmembramento')) return

    const quantidadeDevolvida = Number(etapa.quantidadePrevista)

    // Buscar etapas irmãs (mesma OP, mesmo centro, com quantidadePrevista > 0, exceto esta)
    const irmas = await prisma.etapaOrdemProducao.findMany({
      where: {
        ordemProducaoId: etapa.ordemProducaoId,
        id: { not: id },
        quantidadePrevista: { gt: 0 },
        status: 'PENDENTE',
      },
      orderBy: { sequencia: 'asc' },
    })

    if (irmas.length === 0) {
      return reply.status(400).send({ message: 'Não há etapa irmã para receber a quantidade. Não é possível reverter.' })
    }

    // Soma a quantidade na primeira etapa irmã encontrada
    const irmaDestino = irmas[0]
    await prisma.etapaOrdemProducao.update({
      where: { id: irmaDestino.id },
      data: { quantidadePrevista: Number(irmaDestino.quantidadePrevista) + quantidadeDevolvida },
    })

    // Remove a etapa excluída
    await prisma.etapaOrdemProducao.delete({ where: { id } })

    return { success: true, quantidadeDevolvida, etapaDestinoId: irmaDestino.id }
  })

  // =========================================================================
  // PATCH /api/pcp/programacao/postergar-entrega — Posterga data de entrega da OP
  // =========================================================================
  app.patch('/programacao/postergar-entrega', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const body = z.object({
      opId: z.string().uuid(),
      novaDataEntrega: z.string(),
    }).parse(request.body)

    // Verificar permissão
    const permitido = await verificarPermissaoOp(user, body.opId, 'podePostergarEntrega')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para postergar entrega' })
    }

    const op = await prisma.ordemProducao.findFirst({
      where: { id: body.opId, empresaId: user.empresaId },
    })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    // Se é a primeira postergação, salvar a data original
    const dataOriginal = op.dataEntregaOriginal || op.dataEntregaPrevista

    const atualizada = await prisma.ordemProducao.update({
      where: { id: body.opId },
      data: {
        dataEntregaPrevista: new Date(body.novaDataEntrega),
        dataEntregaOriginal: dataOriginal,
        vezesPostergada: (op.vezesPostergada || 0) + 1,
      },
    })

    // Log de auditoria
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: body.opId,
        statusAnterior: op.status,
        statusNovo: op.status,
        usuarioId: user.id,
        observacao: `Entrega postergada: ${op.dataEntregaPrevista ? new Date(op.dataEntregaPrevista).toLocaleDateString('pt-BR') : '—'} → ${new Date(body.novaDataEntrega).toLocaleDateString('pt-BR')} (${(op.vezesPostergada || 0) + 1}ª vez)`,
      },
    })

    return {
      id: atualizada.id,
      dataEntregaPrevista: atualizada.dataEntregaPrevista,
      dataEntregaOriginal: atualizada.dataEntregaOriginal,
      vezesPostergada: atualizada.vezesPostergada,
    }
  })

  // =========================================================================
  // POST /api/pcp/programacao/liberar-cartao/:opId — Libera o "cartão"
  // (bobina/cartão encomendado) de uma OP aguardando material para entrar na
  // fila de corte (R8 — pedido #8 do Caio). ACESSO RESTRITO: só gestão
  // (ADMIN/SUPERVISOR; SUPER_ADMIN bypassa). OPERADOR → 403. Auditável.
  // =========================================================================
  app.post('/programacao/liberar-cartao/:opId', { preHandler: [perfilGuard('ADMIN', 'SUPERVISOR')] }, async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { opId } = z.object({ opId: z.string().uuid() }).parse(request.params)

    const op = await prisma.ordemProducao.findFirst({
      where: { id: opId, empresaId: user.empresaId },
      select: { id: true, numero: true, status: true, cartaoLiberadoEm: true },
    })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    if (op.cartaoLiberadoEm) {
      return reply.status(409).send({ message: 'Cartão desta OP já foi liberado' })
    }

    const agora = new Date()
    await prisma.ordemProducao.update({
      where: { id: opId },
      data: { cartaoLiberadoEm: agora, cartaoLiberadoPorId: user.id },
    })

    // Auditoria no log da OP.
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: opId,
        statusAnterior: op.status,
        statusNovo: op.status,
        usuarioId: user.id,
        observacao: 'Cartão (bobina/cartão encomendado) liberado para corte pela gestão',
      },
    })

    return { id: op.id, cartaoLiberadoEm: agora, cartaoLiberadoPorId: user.id }
  })

  // =========================================================================
  // POST /api/pcp/programacao/aguardar-cartao/:opId — Envia a OP para
  // "Aguardando Cartão" manualmente (botão direito na Programação). Só ADMIN ou
  // quem tem a permissão `podeAguardarCartao`. Grava uma linha [Bobina] com
  // "encomendado" nas observações (mesma regra que o painel já usa para reter a
  // OP) e tira a marca [CartaoRecebido]. "Cartão Recebido" desfaz normalmente.
  // =========================================================================
  app.post('/programacao/aguardar-cartao/:opId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { opId } = z.object({ opId: z.string().uuid() }).parse(request.params)
    const body = z.object({ motivo: z.string().trim().max(200).optional() }).parse(request.body ?? {})

    if (user.perfil !== 'SUPER_ADMIN' && user.perfil !== 'ADMIN') {
      const permissoes = await getPermissoes(user.empresaId, user.id)
      if (!permissoes.podeAguardarCartao) {
        return reply.status(403).send({ message: 'Sem permissão para enviar OP para Aguardando Cartão' })
      }
    }

    const op = await prisma.ordemProducao.findFirst({
      where: { id: opId, empresaId: user.empresaId },
      select: { id: true, numero: true, referenciaExterna: true, status: true, observacoes: true },
    })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })
    if (['CONCLUIDA', 'CANCELADA'].includes(op.status)) {
      return reply.status(409).send({ message: `A OP está ${op.status === 'CONCLUIDA' ? 'concluída' : 'cancelada'}.` })
    }
    const obs = op.observacoes || ''
    if (/encomendad/i.test(obs)) {
      return reply.status(409).send({ message: 'Esta OP já está em Aguardando Cartão.' })
    }
    const emAndamento = await prisma.etapaOrdemProducao.count({
      where: { ordemProducaoId: op.id, status: 'EM_ANDAMENTO' },
    })
    if (emAndamento > 0) {
      return reply.status(409).send({ message: 'A OP tem etapa em andamento. Pause ou finalize antes de enviar para Aguardando Cartão.' })
    }

    const quem = await prisma.usuario.findFirst({ where: { id: user.id }, select: { nome: true } })
    const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
    const linha = `[Bobina] Aguardando cartão - encomendado (marcado manualmente por ${quem?.nome ?? 'usuário'} em ${quando}${body.motivo ? `: ${body.motivo}` : ''})`
    const novaObs = (obs.replace(/\[CartaoRecebido\]\s*\n?/gi, '').trim() + '\n' + linha).trim()

    await prisma.ordemProducao.update({
      where: { id: op.id },
      data: { observacoes: novaObs, cartaoLiberadoEm: null, cartaoLiberadoPorId: null },
    })
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: op.id,
        statusAnterior: op.status,
        statusNovo: op.status,
        usuarioId: user.id,
        observacao: `OP enviada para Aguardando Cartão manualmente${body.motivo ? `. Motivo: ${body.motivo}` : ''}`,
      },
    })

    return { id: op.id, opNumero: op.referenciaExterna || String(op.numero), aguardandoCartao: true }
  })

  // =========================================================================
  // POST /api/pcp/programacao/reextrair-pdf — Re-extrai Matriz e Formato do PDF salvo
  // =========================================================================
  app.post('/programacao/reextrair-pdf', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const body = z.object({ opId: z.string().uuid() }).parse(request.body)

    // Verificar permissão
    const permitido = await verificarPermissaoOp(user, body.opId, 'podeReextrair')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para re-extrair PDF' })
    }

    const op = await prisma.ordemProducao.findFirst({
      where: { id: body.opId, empresaId: user.empresaId },
      select: { id: true, numero: true, observacoes: true, referenciaExterna: true },
    })
    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    // Importar o parser
    const buffer = await carregarOpPdf(op.id)

    if (!buffer) {
      return reply.status(404).send({ message: 'PDF não encontrado para esta OP. Reimporte o PDF.' })
    }

    const extracao = await extrairTextoPdf(buffer)

    if (!extracao.temTexto || !isGprintPdf(extracao.texto)) {
      return reply.status(422).send({ message: 'PDF não contém texto válido ou não é do sistema GPrint.' })
    }

    const dados = parseGprintPdf(extracao.texto)

    // Atualizar observações: remover tags antigas e adicionar novas
    let obsAtual = op.observacoes || ''
    obsAtual = obsAtual.replace(/\[Linha\].*\n?/g, '').replace(/\[Matriz\].*\n?/g, '').replace(/\[FormatoMicro\].*\n?/g, '').replace(/\[FormatoCartao\].*\n?/g, '').replace(/\[Formato\].*\n?/g, '').replace(/\[TipoOp\].*\n?/g, '').replace(/\[Cores\].*\n?/g, '').trim()

    const novasTags: string[] = []
    if (dados.cabecalho.produto) novasTags.push(`[Linha] ${dados.cabecalho.produto}`)
    if (dados.observacoes.tipoOp) novasTags.push(`[TipoOp] ${dados.observacoes.tipoOp}`)
    if (dados.observacoes.matriz) novasTags.push(`[Matriz] ${dados.observacoes.matriz}`)
    if (dados.observacoes.formatoPlano) novasTags.push(`[Formato] ${dados.observacoes.formatoPlano}`)
    if (dados.observacoes.coresPlano) novasTags.push(`[Cores] ${dados.observacoes.coresPlano}`)
    if (dados.observacoes.formatoMicro) novasTags.push(`[FormatoMicro] ${dados.observacoes.formatoMicro}`)
    if (dados.observacoes.formatoCartao) novasTags.push(`[FormatoCartao] ${dados.observacoes.formatoCartao}`)
    // Tiragem: regravada quando o PDF a traz (ex.: "20.000 x 2" da OP 3239,
    // que versões antigas do parser não liam e caía em Qtd/Montagem). Se o
    // parser não achar, mantém a tag antiga (não piora o que já existe).
    if (dados.tiragem) {
      obsAtual = obsAtual.replace(/\[Tiragem\].*\n?/g, '').trim()
      novasTags.push(`[Tiragem] ${dados.tiragem}`)
    }

    // ── Material ENCOMENDADO ("Aguardando Cartão") ────────────────────────────
    // OPs como a 3221 são alteradas no Calcgraf DEPOIS da 1ª importação (a
    // bobina passa a constar como "encomendado"). Na reimportação por cima, a
    // heurística de "material já recebido" apagava essa linha, e a OP nunca ia
    // para "Aguardando Cartão". Aqui o Re-extrair relê o PDF salvo e reaplica
    // as linhas [Bobina] ... encomendado, SALVO quando há evidência de que o
    // cartão já chegou:
    //   - marca [CartaoRecebido] (gravada pelo botão "Cartão Recebido"), ou
    //   - alguma etapa da OP já saiu de PENDENTE (produção já começou).
    const bobinasEncomendadas = (dados.observacoes.bobinas || []).filter((b) => /encomendad/i.test(b))
    const obsJaTemEncomendado = /encomendad/i.test(obsAtual)
    let aguardandoCartaoAplicado = false
    const avisosEncomenda: string[] = []
    if (bobinasEncomendadas.length > 0 && !obsJaTemEncomendado) {
      const recebidoMarcado = /\[CartaoRecebido\]/i.test(obsAtual)
      const etapasEmAndamento = await prisma.etapaOrdemProducao.count({
        where: { ordemProducaoId: op.id, status: { not: 'PENDENTE' } },
      })
      if (recebidoMarcado) {
        avisosEncomenda.push('O PDF cita material encomendado, mas o cartão desta OP já foi marcado como recebido. Nada foi alterado.')
      } else if (etapasEmAndamento > 0) {
        avisosEncomenda.push('O PDF cita material encomendado, mas a produção desta OP já começou. Nada foi alterado.')
      } else {
        obsAtual = (obsAtual + '\n' + bobinasEncomendadas.map((b) => `[Bobina] ${b}`).join('\n')).trim()
        aguardandoCartaoAplicado = true
      }
    } else if (bobinasEncomendadas.length === 0 && /encomendad/i.test(extracao.texto) && !obsJaTemEncomendado) {
      avisosEncomenda.push('O PDF cita material encomendado, mas não foi possível identificar a bobina (kg). Confira a observação da OS.')
    }

    const obsAtualizada = novasTags.length > 0
      ? obsAtual + '\n' + novasTags.join('\n')
      : obsAtual

    await prisma.ordemProducao.update({
      where: { id: op.id },
      data: { observacoes: obsAtualizada.trim() },
    })

    // Re-extrair a programação de entrega (ex.: lista que o PDF quebrou em 2 linhas).
    // Só refaz se nenhuma entrega foi produzida/expedida (preserva o histórico).
    {
      const novas = dados.cabecalho.programacaoEntrega || []
      const atuais = await prisma.programacaoEntrega.findMany({ where: { ordemProducaoId: op.id }, select: { id: true, status: true } })
      if (novas.length > atuais.length && !atuais.some((a) => a.status !== 'PENDENTE')) {
        const parseData = (s: string) => {
          const m = s.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/)
          if (!m) return null
          const ano = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])
          return new Date(ano, Number(m[2]) - 1, Number(m[1]))
        }
        await prisma.programacaoEntrega.deleteMany({ where: { ordemProducaoId: op.id } })
        for (const p of novas) {
          const d = parseData(p.data)
          if (d) {
            await prisma.programacaoEntrega.create({
              data: { ordemProducaoId: op.id, dataEntrega: d, quantidade: p.quantidade, codigoPedido: dados.cabecalho.pedido || undefined, status: 'PENDENTE' },
            })
          }
        }
      }
    }

    // Re-extrair materiais (papel, tintas/Pantone, verniz, cola, etc.) — corrige
    // dados perdidos por bugs antigos de extração de PDF (ex: Pantone não
    // reconhecido). Por segurança, só apaga/recria os itens se NENHUM material
    // já teve liberação ou consumo registrado — nesse caso a OP já está em
    // produção real e sobrescrever a lista mudaria histórico de rastreabilidade.
    let materiaisAtualizados = false
    let materiaisAvisos: string[] = []
    if (dados.materiais.length > 0) {
      const itensExistentes = await prisma.itemOrdemProducao.findMany({
        where: { ordemProducaoId: op.id },
        select: { id: true, produtoComponenteId: true, descricaoProduto: true, quantidadeLiberada: true, quantidadeConsumida: true },
      })

      const temMovimentacao = itensExistentes.some(
        (i) => Number(i.quantidadeLiberada) > 0 || Number(i.quantidadeConsumida) > 0,
      )

      if (temMovimentacao) {
        materiaisAvisos.push('Materiais não foram atualizados: já há liberação/consumo registrado para esta OP. Ajuste manualmente se necessário.')
      } else {
        // Preserva o vínculo com produto (produtoComponenteId) por descrição,
        // já que o novo parse não sabe a qual produto cadastrado cada material
        // corresponde — mantém o de/para já feito na importação original.
        const vinculoPorDescricao = new Map(itensExistentes.map((i) => [i.descricaoProduto, i.produtoComponenteId]))

        await prisma.itemOrdemProducao.deleteMany({ where: { ordemProducaoId: op.id } })

        for (const mat of dados.materiais) {
          await prisma.itemOrdemProducao.create({
            data: {
              ordemProducaoId: op.id,
              empresaId: user.empresaId,
              produtoComponenteId: vinculoPorDescricao.get(mat.descricao) ?? undefined,
              descricaoProduto: mat.descricao,
              descricaoExterna: mat.descricao,
              quantidade: mat.quantidade,
              unidadeMedida: mat.unidade,
              tipoMaterial: mat.tipo,
              status: 'PENDENTE',
            },
          })
        }
        materiaisAtualizados = true
      }
    }

    // Tipo de colagem: preenche o campo dedicado nas etapas de COLAGEM já
    // existentes desta OP, sem recriar etapas (preserva apontamentos/fila).
    // Só ATUALIZA o campo escalar tipoColagem — nunca apaga/recria a etapa.
    // Casa cada etapa de colagem do PDF reparseado com a etapa existente de
    // mesma sequência; se não houver match por sequência, aplica o primeiro
    // tipo de colagem encontrado no PDF a todas as etapas de colagem sem tipo.
    let tipoColagemAtualizado = 0
    const etapasColagemPdf = dados.etapas.filter((e) => e.tipo === 'COLAGEM' && e.tipoColagem)
    if (etapasColagemPdf.length > 0) {
      const etapasColagemExistentes = await prisma.etapaOrdemProducao.findMany({
        where: {
          ordemProducaoId: op.id,
          centroProducao: { tipoProcesso: { codigo: 'COLAGEM' } },
        },
        select: { id: true, sequencia: true },
      })

      const tipoPorSequencia = new Map(etapasColagemPdf.map((e) => [e.sequencia, e.tipoColagem]))
      const primeiroTipo = etapasColagemPdf[0].tipoColagem

      for (const etapaExistente of etapasColagemExistentes) {
        const novoTipo = tipoPorSequencia.get(etapaExistente.sequencia) ?? primeiroTipo
        if (novoTipo) {
          await prisma.etapaOrdemProducao.update({
            where: { id: etapaExistente.id },
            data: { tipoColagem: novoTipo },
          })
          tipoColagemAtualizado++
        }
      }
    }

    // Log de auditoria — re-extração de PDF
    if (novasTags.length > 0 || materiaisAtualizados || tipoColagemAtualizado > 0 || aguardandoCartaoAplicado) {
      await prisma.logOrdemProducao.create({
        data: {
          ordemProducaoId: op.id,
          statusAnterior: '',
          statusNovo: '',
          usuarioId: user.id,
          observacao: `Re-extração de PDF: ${novasTags.length} tags atualizadas${materiaisAtualizados ? `, ${dados.materiais.length} materiais reprocessados` : ''}${tipoColagemAtualizado > 0 ? `, ${tipoColagemAtualizado} etapa(s) de colagem com tipo preenchido` : ''}${aguardandoCartaoAplicado ? ', material ENCOMENDADO detectado (OS enviada para Aguardando Cartão)' : ''}`,
        },
      })
    }

    return {
      opNumero: op.referenciaExterna || op.numero,
      tipoOp: dados.observacoes.tipoOp || null,
      matriz: dados.observacoes.matriz || null,
      formato: dados.observacoes.formatoPlano || null,
      cores: dados.observacoes.coresPlano || null,
      atualizado: novasTags.length > 0 || materiaisAtualizados || tipoColagemAtualizado > 0 || aguardandoCartaoAplicado,
      materiaisAtualizados,
      totalMateriais: dados.materiais.length,
      tipoColagemAtualizado,
      aguardandoCartao: aguardandoCartaoAplicado,
      avisos: [...materiaisAvisos, ...avisosEncomenda],
    }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/mover — Move etapa para outro centro de produção
  // =========================================================================
  app.patch('/etapas/:id/mover', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)
    const body = z.object({
      centroProducaoId: z.string().uuid(),
      // Enviado pelo "Mover p/ Grupo" da Programação: total de etapas do lote (só para o log).
      loteTotal: z.coerce.number().int().min(1).max(1000).optional(),
    }).parse(request.body)

    // Verificar permissão
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeMover')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para mover etapas neste tipo de processo' })
    }

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })

    // Verifica se o centro destino existe
    const centro = await prisma.centroProducao.findFirst({
      where: { id: body.centroProducaoId, empresaId: user.empresaId },
    })
    if (!centro) return reply.status(404).send({ message: 'Centro de destino não encontrado' })

    // Folha da OP precisa caber no formato da máquina destino (bloqueio, sem liberação).
    try {
      await exigirEtapaNaMaquina(user.empresaId, id, body.centroProducaoId)
    } catch (err) {
      if (err instanceof FormatoMaquinaError) return reply.status(422).send({ message: err.message, code: err.code })
      throw err
    }

    const centroOrigemId = etapa.centroProducaoId
    const centroOrigem = centroOrigemId
      ? await prisma.centroProducao.findFirst({ where: { id: centroOrigemId, empresaId: user.empresaId }, select: { codigo: true, descricao: true } })
      : null
    const origemLabel = centroOrigem ? (centroOrigem.codigo || centroOrigem.descricao) : null

    // Trava de SEQUÊNCIA: mover etapa travada exige permissão; ao mover, a
    // trava é removida (a posição na fila de origem deixa de valer).
    if (await recusarSeTravadaSemPermissao(user, etapa, reply, 'mover a etapa')) return
    const destravarSequencia = etapa.sequenciaTravada

    // Etapa entra no final da fila do centro destino (não interfere na ordem
    // existente). Sem posicionamento manual prévio.
    const maxPos = await prisma.etapaOrdemProducao.aggregate({
      where: { centroProducaoId: body.centroProducaoId, status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] } },
      _max: { posicaoFila: true },
    })

    const atualizada = await prisma.etapaOrdemProducao.update({
      where: { id },
      data: {
        centroProducaoId: body.centroProducaoId,
        ordemManual: false,
        posicaoFila: (maxPos._max.posicaoFila || 0) + 1,
        ...(destravarSequencia ? { sequenciaTravada: false, sequenciaTravadaEm: null, sequenciaTravadaPorId: null } : {}),
      },
    })

    // Log de auditoria — mover etapa entre centros
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducaoId,
        statusAnterior: etapa.status,
        statusNovo: etapa.status,
        usuarioId: user.id,
        observacao: `Etapa "${etapa.descricao}" movida para centro ${centro.codigo || centro.descricao}${origemLabel ? ` (de ${origemLabel})` : ''}${body.loteTotal ? ` — mover em lote (${body.loteTotal} etapa(s))` : ''}${destravarSequencia ? ' (trava de sequência removida ao mudar de máquina)' : ''}`,
      },
    })

    return { id: atualizada.id, centroProducaoId: atualizada.centroProducaoId }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/agendar — TRAVA a etapa numa data de início (e,
  // opcionalmente, move de centro). É a rota chamada pelo drag & drop do Gantt
  // (spec pcp-gantt-travar-mover). Mover = fixar naquela data.
  // =========================================================================
  app.patch('/etapas/:id/agendar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)
    const body = z.object({
      // Data/hora de início (ISO). Obrigatória ao travar/mover (Req 2.5).
      inicio: z.string().datetime({ offset: true }).or(z.string().min(10)),
      // Opcional: mover para outro centro no mesmo gesto (Req 3.2).
      centroProducaoId: z.string().uuid().optional(),
    }).parse(request.body)

    // Mesma permissão de reorganização da fila (mover). ADMIN/SUPER_ADMIN passam.
    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeMover')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para agendar etapas neste tipo de processo' })
    }

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      include: { ordemProducao: { select: { status: true } } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })

    // Proteção (Req 2.3): não agendar etapa/OP finalizada.
    if (etapa.status === 'CONCLUIDA') {
      return reply.status(409).send({ message: 'Etapa concluída não pode ser reagendada' })
    }
    if (['CONCLUIDA', 'CANCELADA'].includes(etapa.ordemProducao.status)) {
      return reply.status(409).send({ message: 'OP finalizada não pode ter a agenda alterada' })
    }

    // Trava de SEQUÊNCIA: trocar de centro (mover) uma etapa travada exige
    // permissão e remove a trava. Só reagendar a data NÃO mexe na sequência.
    const trocaDeCentro = !!body.centroProducaoId && body.centroProducaoId !== etapa.centroProducaoId
    if (trocaDeCentro && (await recusarSeTravadaSemPermissao(user, etapa, reply, 'mover a etapa'))) return

    const inicio = new Date(body.inicio)
    if (Number.isNaN(inicio.getTime())) {
      return reply.status(400).send({ message: 'Data de início inválida' })
    }

    // Se vier troca de centro, valida e aplica (reusa a regra do /mover:
    // append no fim da fila do destino).
    const dados: Record<string, unknown> = {
      inicioAgendadoManual: inicio,
      agendaTravada: true,
    }
    let centroInfo = ''
    if (body.centroProducaoId && body.centroProducaoId !== etapa.centroProducaoId) {
      const centro = await prisma.centroProducao.findFirst({
        where: { id: body.centroProducaoId, empresaId: user.empresaId },
        select: { id: true, codigo: true, descricao: true },
      })
      if (!centro) return reply.status(404).send({ message: 'Centro de destino não encontrado' })
      const maxPos = await prisma.etapaOrdemProducao.aggregate({
        where: { centroProducaoId: body.centroProducaoId, status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] } },
        _max: { posicaoFila: true },
      })
      dados.centroProducaoId = body.centroProducaoId
      dados.ordemManual = false
      dados.posicaoFila = (maxPos._max.posicaoFila || 0) + 1
      if (etapa.sequenciaTravada) {
        dados.sequenciaTravada = false
        dados.sequenciaTravadaEm = null
        dados.sequenciaTravadaPorId = null
      }
      centroInfo = ` e movida para ${centro.codigo || centro.descricao}`
    }

    const atualizada = await prisma.etapaOrdemProducao.update({ where: { id }, data: dados })

    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducaoId,
        statusAnterior: etapa.status,
        statusNovo: etapa.status,
        usuarioId: user.id,
        observacao: `Etapa "${etapa.descricao}" travada em ${inicio.toISOString()}${centroInfo}`,
      },
    })

    return {
      id: atualizada.id,
      centroProducaoId: atualizada.centroProducaoId,
      inicioAgendadoManual: atualizada.inicioAgendadoManual,
      agendaTravada: atualizada.agendaTravada,
    }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/travar-sequencia — fixa a posição da etapa na
  // fila da máquina (spec gantt-travar-sequencia). Idempotente. Só ADMIN ou
  // quem tem `podeTravarSequencia`. Independente da trava de data.
  // =========================================================================
  app.patch('/etapas/:id/travar-sequencia', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      include: { ordemProducao: { select: { status: true } } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })

    if (!(await podeAlterarSequenciaNoCentro(user, etapa.centroProducaoId))) {
      return reply.status(403).send({ message: 'Sem permissão para travar a sequência (permissão "Travar sequência")' })
    }
    if (etapa.status === 'CONCLUIDA' || ['CONCLUIDA', 'CANCELADA'].includes(etapa.ordemProducao.status)) {
      return reply.status(409).send({ message: 'Etapa/OP finalizada não pode ter a sequência travada' })
    }
    if (!etapa.centroProducaoId) {
      return reply.status(409).send({ message: 'Etapa sem máquina definida não pode ter a sequência travada' })
    }
    if (etapa.sequenciaTravada) {
      return { id: etapa.id, sequenciaTravada: true, posicaoFila: etapa.posicaoFila }
    }

    // Garante uma posição definida: se a etapa ainda não tem posição, vai para
    // o fim da fila do centro (a trava fixa o que está visível).
    let posicaoFila = etapa.posicaoFila
    if (posicaoFila == null) {
      const max = await prisma.etapaOrdemProducao.aggregate({
        where: { centroProducaoId: etapa.centroProducaoId, status: { in: STATUS_ATIVOS_FILA } },
        _max: { posicaoFila: true },
      })
      posicaoFila = (max._max.posicaoFila ?? 0) + 1
    }

    const agora = new Date()
    const atualizada = await prisma.etapaOrdemProducao.update({
      where: { id },
      data: {
        sequenciaTravada: true,
        sequenciaTravadaEm: agora,
        sequenciaTravadaPorId: user.id,
        posicaoFila,
        ordemManual: true,
      },
    })
    await logTravaOp(
      etapa.ordemProducaoId,
      user.id,
      `Sequência da etapa "${etapa.descricao}" TRAVADA na posição ${posicaoFila} da fila`,
    )
    return { id: atualizada.id, sequenciaTravada: true, posicaoFila: atualizada.posicaoFila }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/destravar-sequencia — remove a trava de sequência.
  // =========================================================================
  app.patch('/etapas/:id/destravar-sequencia', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })

    if (!(await podeAlterarSequenciaNoCentro(user, etapa.centroProducaoId))) {
      return reply.status(403).send({ message: 'Sem permissão para destravar a sequência (permissão "Travar sequência")' })
    }
    if (!etapa.sequenciaTravada) {
      return { id: etapa.id, sequenciaTravada: false }
    }

    await prisma.etapaOrdemProducao.update({
      where: { id },
      data: { sequenciaTravada: false, sequenciaTravadaEm: null, sequenciaTravadaPorId: null },
    })
    await logTravaOp(etapa.ordemProducaoId, user.id, `Sequência da etapa "${etapa.descricao}" DESTRAVADA`)
    return { id: etapa.id, sequenciaTravada: false }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/destravar — remove a âncora de agenda (volta ao
  // cálculo automático pela fila). Spec pcp-gantt-travar-mover.
  // =========================================================================
  app.patch('/etapas/:id/destravar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = idSchema.parse(request.params)

    const { permitido } = await verificarPermissaoEtapa(user, id, 'podeMover')
    if (!permitido) {
      return reply.status(403).send({ message: 'Sem permissão para destravar etapas neste tipo de processo' })
    }

    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
    })
    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })

    const atualizada = await prisma.etapaOrdemProducao.update({
      where: { id },
      data: { agendaTravada: false, inicioAgendadoManual: null },
    })

    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducaoId,
        statusAnterior: etapa.status,
        statusNovo: etapa.status,
        usuarioId: user.id,
        observacao: `Etapa "${etapa.descricao}" destravada (agenda volta ao cálculo automático)`,
      },
    })

    return { id: atualizada.id, agendaTravada: false, inicioAgendadoManual: null }
  })

  // =========================================================================
  // POST /api/pcp/etapas/destravar-todas — remove as travas de data (âncoras) de todas as
  // etapas ativas da empresa (ou de um centro). Cada etapa só é destravada se o usuário tem
  // "mover" no tipo de processo dela; cada uma grava log na OP.
  // =========================================================================
  app.post('/etapas/destravar-todas', async (request) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const body = z.object({ centroProducaoId: z.string().uuid().optional() }).parse(request.body ?? {})
    const travadas = await prisma.etapaOrdemProducao.findMany({
      where: {
        agendaTravada: true,
        status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] },
        ordemProducao: { empresaId: user.empresaId },
        ...(body.centroProducaoId ? { centroProducaoId: body.centroProducaoId } : {}),
      },
      select: { id: true, ordemProducaoId: true, status: true, descricao: true },
    })
    let destravadas = 0
    let semPermissao = 0
    for (const e of travadas) {
      const { permitido } = await verificarPermissaoEtapa(user, e.id, 'podeMover')
      if (!permitido) { semPermissao++; continue }
      await prisma.etapaOrdemProducao.update({ where: { id: e.id }, data: { agendaTravada: false, inicioAgendadoManual: null } })
      await prisma.logOrdemProducao.create({
        data: {
          ordemProducaoId: e.ordemProducaoId, statusAnterior: e.status, statusNovo: e.status, usuarioId: user.id,
          observacao: `Etapa "${e.descricao}" destravada em lote (agenda volta ao cálculo automático)`,
        },
      })
      destravadas++
    }
    return { destravadas, semPermissao }
  })

  // =========================================================================
  // POST /api/pcp/etapas/adicionar-manual — Adiciona OP manualmente à fila de um centro
  // =========================================================================
  app.post('/etapas/adicionar-manual', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z.object({
      opNumero: z.number(),
      centroProducaoId: z.string().uuid(),
      descricao: z.string().max(200).optional(),
    }).parse(request.body)

    // Find the OP
    const op = await prisma.ordemProducao.findFirst({
      where: { empresaId: user.empresaId, numero: body.opNumero },
      include: { itens: { where: { tipoMaterial: 'PAPEL' }, take: 1 } },
    })
    if (!op) return reply.status(404).send({ message: `OP #${body.opNumero} não encontrada` })

    // Folha da OP precisa caber no formato da máquina escolhida (bloqueio, sem liberação).
    try {
      await exigirFolhaNasMaquinas(user.empresaId, folhaDaEtapa(null, op.observacoes), [body.centroProducaoId])
    } catch (err) {
      if (err instanceof FormatoMaquinaError) return reply.status(422).send({ message: err.message, code: err.code })
      throw err
    }

    const descricaoEtapa = body.descricao ? `[MANUAL] ${body.descricao}` : `[MANUAL] Lançamento manual - OP #${body.opNumero}`

    // Guarda contra duplo clique/duplo submit (rede lenta, cliques repetidos):
    // já existe uma etapa manual idêntica (mesma OP + mesmo centro + mesma
    // descrição) ainda pendente/em fila? Se sim, não duplica — bug real
    // encontrado na OP 2898, grupo "Serviços Manuais - Produção" (duas
    // linhas idênticas na fila).
    const etapaDuplicada = await prisma.etapaOrdemProducao.findFirst({
      where: {
        ordemProducaoId: op.id,
        centroProducaoId: body.centroProducaoId,
        descricao: descricaoEtapa,
        status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] },
      },
    })
    if (etapaDuplicada) {
      return reply.status(409).send({ message: `OP #${body.opNumero} já está na fila deste centro com a mesma descrição. Evite adicionar duplicado.` })
    }

    // Find max sequencia for this OP
    const maxSeq = await prisma.etapaOrdemProducao.aggregate({
      where: { ordemProducaoId: op.id },
      _max: { sequencia: true },
    })

    // Get max posicaoFila for this centro
    const maxPos = await prisma.etapaOrdemProducao.aggregate({
      where: { centroProducaoId: body.centroProducaoId, status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] } },
      _max: { posicaoFila: true },
    })

    const etapa = await prisma.etapaOrdemProducao.create({
      data: {
        ordemProducaoId: op.id,
        sequencia: (maxSeq._max.sequencia || 0) + 1,
        descricao: descricaoEtapa,
        centroProducaoId: body.centroProducaoId,
        status: 'PENDENTE',
        posicaoFila: (maxPos._max.posicaoFila || 0) + 1,
      },
    })

    // Log de auditoria — adição manual à fila
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: op.id,
        statusAnterior: op.status,
        statusNovo: op.status,
        usuarioId: user.id,
        observacao: `Etapa adicionada manualmente à fila: "${descricaoEtapa}"`,
      },
    })

    return reply.status(201).send(etapa)
  })

  // =========================================================================
  // POST /api/pcp/etapas/adicionar-avulsa — Cria uma OP avulsa (sem número de
  // fábrica, apenas referência AV-1, AV-2...) e já a adiciona à fila do centro
  // =========================================================================
  app.post('/etapas/adicionar-avulsa', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    let body: {
      centroProducaoId: string
      produtoId?: string | null
      produtoNomeLivre?: string | null
      clienteId?: string | null
      clienteNomeLivre?: string | null
      quantidade: number
      descricao?: string
    }
    try {
      body = z.object({
        centroProducaoId: z.string().uuid(),
        produtoId: z.string().uuid().optional().nullable(),
        // Descrição de produto sem cadastro formal — vira tag [Produto] nas
        // observações, mesmo padrão usado para clienteNomeLivre e na importação de PDF.
        produtoNomeLivre: z.string().max(200).optional().nullable(),
        clienteId: z.string().uuid().optional().nullable(),
        // Nome de cliente sem cadastro formal (a maioria das OPs importadas via
        // PDF só têm o nome extraído como texto, sem clienteId real) — vira tag
        // [Cliente] nas observações, mesmo padrão usado na importação de PDF.
        clienteNomeLivre: z.string().max(200).optional().nullable(),
        // Coluna no banco é Decimal(12,4) — máximo 8 dígitos inteiros (99.999.999)
        quantidade: z.number().positive('Quantidade deve ser maior que zero').max(99_999_999, 'Quantidade máxima permitida é 99.999.999'),
        descricao: z.string().max(200).optional(),
      }).parse(request.body)
    } catch (err: any) {
      if (err.name === 'ZodError') {
        const primeiraMsg = err.errors?.[0]?.message || 'Dados inválidos'
        return reply.status(400).send({ message: primeiraMsg, erros: err.errors })
      }
      throw err
    }

    const centro = await prisma.centroProducao.findFirst({
      where: { id: body.centroProducaoId, empresaId: user.empresaId },
    })
    if (!centro) return reply.status(404).send({ message: 'Centro de produção não encontrado' })

    // Gera a próxima referência avulsa sequencial (AV-1, AV-2, ...) por empresa,
    // olhando o maior sufixo numérico já usado em referenciaExterna com esse padrão.
    const avulsasExistentes = await prisma.ordemProducao.findMany({
      where: { empresaId: user.empresaId, origemImportacao: 'AVULSA' },
      select: { referenciaExterna: true },
    })
    let maiorSeq = 0
    for (const av of avulsasExistentes) {
      const m = av.referenciaExterna?.match(/^AV-(\d+)$/)
      if (m) maiorSeq = Math.max(maiorSeq, parseInt(m[1]))
    }
    const referenciaAvulsa = `AV-${maiorSeq + 1}`

    // A OP avulsa ainda precisa de um `numero` interno (constraint única da
    // tabela), mas ele nunca é exibido — a UI sempre usa referenciaExterna.
    const proximoNumero = await proximoNumeroOp(user.empresaId)

    const tagsObs: string[] = []
    if (body.clienteNomeLivre) tagsObs.push(`[Cliente] ${body.clienteNomeLivre.trim()}`)
    if (body.produtoNomeLivre) tagsObs.push(`[Produto] ${body.produtoNomeLivre.trim()}`)
    if (body.descricao) tagsObs.push(`[Descricao] ${body.descricao}`)

    const op = await prisma.ordemProducao.create({
      data: {
        empresaId: user.empresaId,
        numero: proximoNumero,
        referenciaExterna: referenciaAvulsa,
        origemImportacao: 'AVULSA',
        produtoId: body.produtoId ?? undefined,
        clienteId: body.clienteId ?? undefined,
        quantidade: body.quantidade,
        unidadeMedida: 'UN',
        status: 'PROGRAMADA',
        prioridade: 'NORMAL',
        dataEntregaPrevista: new Date(),
        dataEntregaOriginal: new Date(),
        observacoes: tagsObs.length > 0 ? tagsObs.join('\n') : undefined,
        criadoPorId: user.id,
      },
    })

    // Get max posicaoFila for this centro
    const maxPos = await prisma.etapaOrdemProducao.aggregate({
      where: { centroProducaoId: body.centroProducaoId, status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] } },
      _max: { posicaoFila: true },
    })

    const etapa = await prisma.etapaOrdemProducao.create({
      data: {
        ordemProducaoId: op.id,
        sequencia: 1,
        descricao: body.descricao || `Lançamento avulso ${referenciaAvulsa}`,
        centroProducaoId: body.centroProducaoId,
        status: 'PENDENTE',
        posicaoFila: (maxPos._max.posicaoFila || 0) + 1,
      },
    })

    return reply.status(201).send({ op, etapa, referenciaAvulsa })
  })

  // =========================================================================
  // DELETE /api/pcp/ordens-avulsas/:opId — Exclui uma OP avulsa (a qualquer momento)
  // =========================================================================
  app.delete('/ordens-avulsas/:opId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { opId } = z.object({ opId: z.string().uuid() }).parse(request.params)

    const op = await prisma.ordemProducao.findFirst({
      where: { id: opId, empresaId: user.empresaId, origemImportacao: 'AVULSA' },
    })
    if (!op) return reply.status(404).send({ message: 'OP avulsa não encontrada' })

    // OP avulsa pode ser excluída a qualquer instante — remove dependências
    // em cascata (etapas, apontamentos, itens, logs) e a própria OP.
    await prisma.$transaction([
      prisma.apontamentoEtapa.deleteMany({ where: { etapaOrdemProducao: { ordemProducaoId: opId } } }),
      prisma.etapaOrdemProducao.deleteMany({ where: { ordemProducaoId: opId } }),
      prisma.itemOrdemProducao.deleteMany({ where: { ordemProducaoId: opId } }),
      prisma.logOrdemProducao.deleteMany({ where: { ordemProducaoId: opId } }),
      prisma.programacaoEntrega.deleteMany({ where: { ordemProducaoId: opId } }),
      prisma.ordemProducao.delete({ where: { id: opId } }),
    ])

    return { message: `OP avulsa ${op.referenciaExterna} excluída` }
  })

  // =========================================================================
  // GET /api/pcp/logs — Logs de auditoria do módulo PCP (só ADMIN)
  // =========================================================================
  app.get('/logs', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil: string }
    // Apenas ADMIN/SUPER_ADMIN pode acessar logs
    if (!['SUPER_ADMIN', 'ADMIN'].includes(user.perfil)) {
      return reply.status(403).send({ message: 'Apenas administradores podem acessar os logs' })
    }
    const query = z.object({
      opId: z.string().uuid().optional(),
      opNumero: z.string().optional(),
      acoes: z.string().optional(), // CSV de tipos de ação: transicao,postergar,mover,desmembrar,preimpressao,reordenar,editar,reextrair,manual,producao,cancelamento
      page: z.coerce.number().min(1).default(1),
      limit: z.coerce.number().min(1).max(100).default(50),
    }).parse(request.query)

    const where: any = {
      ordemProducao: { empresaId: user.empresaId },
    }
    if (query.opId) {
      where.ordemProducaoId = query.opId
    }
    if (query.opNumero) {
      where.ordemProducao = {
        ...where.ordemProducao,
        OR: [
          { numero: isNaN(Number(query.opNumero)) ? undefined : Number(query.opNumero) },
          { referenciaExterna: { contains: query.opNumero, mode: 'insensitive' } },
        ].filter(Boolean),
      }
    }

    // Filtro por tipo de ação (baseado no conteúdo da observação e statusAnterior/statusNovo)
    if (query.acoes) {
      const acoesList = query.acoes.split(',').map(a => a.trim().toLowerCase())
      const orConditions: any[] = []

      for (const acao of acoesList) {
        switch (acao) {
          case 'transicao':
            orConditions.push({ statusAnterior: { not: '' }, statusNovo: { not: '' }, observacao: { not: { contains: 'forçad' } } })
            break
          case 'postergar':
            orConditions.push({ observacao: { contains: 'postergada', mode: 'insensitive' } })
            break
          case 'mover':
            orConditions.push({ observacao: { contains: 'movida para centro', mode: 'insensitive' } })
            break
          case 'desmembrar':
            orConditions.push({ observacao: { contains: 'desmembrada', mode: 'insensitive' } })
            break
          case 'preimpressao':
            orConditions.push({ observacao: { contains: 'Pré-impressão', mode: 'insensitive' } })
            break
          case 'reordenar':
            orConditions.push({ observacao: { contains: 'Fila reordenada', mode: 'insensitive' } })
            break
          case 'editar':
            orConditions.push({ observacao: { contains: 'Campos alterados', mode: 'insensitive' } })
            break
          case 'reextrair':
            orConditions.push({ observacao: { contains: 'Re-extração', mode: 'insensitive' } })
            break
          case 'manual':
            orConditions.push({ observacao: { contains: 'adicionada manualmente', mode: 'insensitive' } })
            break
          case 'producao':
            orConditions.push({ observacao: { contains: 'Quantidade produzida', mode: 'insensitive' } })
            break
          case 'cancelamento':
            orConditions.push({ statusNovo: 'CANCELADA' })
            break
        }
      }

      if (orConditions.length > 0) {
        where.OR = orConditions
      }
    }

    const skip = (query.page - 1) * query.limit

    const [logs, total] = await Promise.all([
      prisma.logOrdemProducao.findMany({
        where,
        include: {
          ordemProducao: { select: { numero: true, referenciaExterna: true } },
        },
        orderBy: { criadoEm: 'desc' },
        skip,
        take: query.limit,
      }),
      prisma.logOrdemProducao.count({ where }),
    ])

    // Buscar nomes de usuários
    const usuarioIds = [...new Set(logs.map(l => l.usuarioId).filter(Boolean))]
    const usuarios = usuarioIds.length > 0
      ? await prisma.usuario.findMany({ where: { id: { in: usuarioIds } }, select: { id: true, nome: true } })
      : []
    const usuarioMap = new Map(usuarios.map(u => [u.id, u.nome]))

    return {
      data: logs.map(l => ({
        id: l.id,
        opNumero: l.ordemProducao.referenciaExterna || String(l.ordemProducao.numero),
        statusAnterior: l.statusAnterior,
        statusNovo: l.statusNovo,
        usuario: usuarioMap.get(l.usuarioId) || 'Sistema',
        observacao: l.observacao,
        criadoEm: l.criadoEm,
      })),
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
    }
  })

  // =========================================================================
  // GET /api/pcp/programacao/concluidas — Lista etapas CONCLUÍDAS por processo
  // (para visualização no painel de programação, com opção de retornar)
  // =========================================================================
  app.get('/programacao/concluidas', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const query = z.object({
      tipoProcessoId: z.string().uuid().optional(),
      limite: z.coerce.number().min(1).max(200).default(50),
    }).parse(request.query)

    // Só admin ou quem tem `podeRetornarEtapa` (global ou em algum tipo de
    // processo) enxerga as concluídas. Nos demais casos, 403.
    const ehAdmin = user.perfil === 'SUPER_ADMIN' || user.perfil === 'ADMIN'
    const permissoesConcl = ehAdmin ? null : await getPermissoes(user.empresaId, user.id)
    if (permissoesConcl) {
      const algumProcesso = Object.values(permissoesConcl.permissoesPorProcesso ?? {})
        .some((p) => p?.podeRetornarEtapa === true)
      if (permissoesConcl.podeRetornarEtapa !== true && !algumProcesso) {
        return reply.status(403).send({ message: 'Sem permissão para visualizar etapas concluídas' })
      }
    }

    const where: any = {
      status: 'CONCLUIDA',
      ordemProducao: { empresaId: user.empresaId },
    }

    // Não-admin: restringe JÁ NA CONSULTA aos tipos de processo em que pode
    // retornar etapa. Antes o filtro era aplicado depois do `take`, então
    // quando as N últimas concluídas eram de processos sem permissão, a lista
    // vinha vazia mesmo havendo concluídas dos processos permitidos.
    let tiposPermitidos: string[] | null = null
    if (permissoesConcl) {
      const tiposEmpresa = await prisma.tipoProcesso.findMany({
        where: { empresaId: user.empresaId },
        select: { id: true },
      })
      tiposPermitidos = tiposEmpresa
        .filter((t) => verificarPermissaoAcao(permissoesConcl, 'podeRetornarEtapa', t.id))
        .map((t) => t.id)
    }

    // Filtrar por tipo de processo (via centro de produção)
    if (query.tipoProcessoId) {
      if (tiposPermitidos && !tiposPermitidos.includes(query.tipoProcessoId)) {
        return []
      }
      where.centroProducao = { tipoProcessoId: query.tipoProcessoId }
    } else if (tiposPermitidos) {
      where.centroProducao = { tipoProcessoId: { in: tiposPermitidos } }
    }

    const etapas = await prisma.etapaOrdemProducao.findMany({
      where,
      include: {
        ordemProducao: {
          select: {
            id: true, numero: true, referenciaExterna: true, quantidade: true,
            unidadeMedida: true, prioridade: true, observacoes: true,
            clienteId: true, produtoId: true, dataEntregaPrevista: true,
          },
        },
        centroProducao: { select: { id: true, codigo: true, descricao: true, tipoProcessoId: true } },
      },
      orderBy: { dataFimReal: 'desc' },
      take: query.limite,
    })

    // Enriquecer com nomes de cliente/produto
    const clienteIds = [...new Set(etapas.map(e => e.ordemProducao.clienteId).filter(Boolean))] as string[]
    const produtoIds = [...new Set(etapas.map(e => e.ordemProducao.produtoId).filter(Boolean))] as string[]
    const clientes = clienteIds.length > 0 ? await prisma.cliente.findMany({ where: { id: { in: clienteIds } }, select: { id: true, razaoSocial: true, nomeFantasia: true } }) : []
    const produtos = produtoIds.length > 0 ? await prisma.produto.findMany({ where: { id: { in: produtoIds } }, select: { id: true, codigo: true, nome: true } }) : []
    const clienteMap = new Map(clientes.map(c => [c.id, c.nomeFantasia || c.razaoSocial]))
    const produtoMap = new Map(produtos.map(p => [p.id, `${p.codigo} - ${p.nome}`]))

    function extrairClienteObs2(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[Cliente\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }
    function extrairProdutoObs2(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[Produto\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }

    // Não-admin: só lista etapas de processos onde pode retornar.
    const etapasVisiveis = permissoesConcl
      ? etapas.filter((e) =>
          verificarPermissaoAcao(permissoesConcl, 'podeRetornarEtapa', e.centroProducao?.tipoProcessoId ?? null))
      : etapas

    return etapasVisiveis.map(e => ({
      id: e.id,
      opId: e.ordemProducao.id,
      opNumero: e.ordemProducao.referenciaExterna || String(e.ordemProducao.numero),
      cliente: extrairClienteObs2(e.ordemProducao.observacoes)
        || (e.ordemProducao.clienteId ? clienteMap.get(e.ordemProducao.clienteId) : null)
        || null,
      produto: extrairProdutoObs2(e.ordemProducao.observacoes)
        || (e.ordemProducao.produtoId ? produtoMap.get(e.ordemProducao.produtoId) : null)
        || null,
      descricao: e.descricao,
      sequencia: e.sequencia,
      quantidade: Number(e.ordemProducao.quantidade),
      quantidadeProduzida: Number(e.quantidadeProduzida),
      centroDescricao: e.centroProducao?.descricao || e.centroProducao?.codigo || '',
      // Tipo de processo do centro — usado pelo front para decidir a permissão
      // granular `podeRetornarEtapa` (voltar etapa sem credencial de admin).
      centroTipoProcessoId: e.centroProducao?.tipoProcessoId ?? null,
      dataFimReal: e.dataFimReal,
    }))
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/retornar — Retorna uma etapa CONCLUIDA para
  // a fila (status PENDENTE), exigindo autenticação de admin/supervisor
  // =========================================================================
  app.patch('/etapas/:id/retornar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil: string }
    const { id } = idSchema.parse(request.params)

    // Credenciais de admin agora são OPCIONAIS: quando o usuário tem a permissão
    // `podeRetornarEtapa` (global ou por tipo de processo), a ação é direta.
    const body = z.object({
      emailAdmin: z.string().optional(),
      senhaAdmin: z.string().optional(),
    }).parse(request.body ?? {})

    // Caminho 1 — usuário com permissão própria de retornar etapa (dispensa
    // credencial de admin). ADMIN/SUPER_ADMIN já passam pelo bypass do helper.
    const { permitido: temPermissaoPropria } = await verificarPermissaoEtapa(
      user,
      id,
      'podeRetornarEtapa',
    )

    // `usuarioLog` = quem fica registrado na auditoria (o próprio usuário quando
    // tem permissão; o admin informado quando usa o fluxo de credencial).
    let usuarioLogId = user.id
    let usuarioLogNome = 'usuário'
    let usuarioLogEmail = ''

    if (!temPermissaoPropria) {
      // Caminho 2 (legado) — exige credencial de admin/supervisor.
      if (!body.emailAdmin || !body.senhaAdmin) {
        return reply
          .status(403)
          .send({ message: 'Sem permissão para retornar etapa. Informe a credencial de um administrador.' })
      }
      let admin = await prisma.usuario.findFirst({ where: { email: body.emailAdmin } })
      if (!admin) {
        admin = await prisma.usuario.findFirst({
          where: { email: { contains: body.emailAdmin, mode: 'insensitive' } },
        })
      }
      if (!admin) {
        return reply.status(401).send({ message: 'Credenciais de administrador inválidas' })
      }
      const senhaValida = bcrypt.compareSync(body.senhaAdmin, admin.senha)
      if (!senhaValida) {
        return reply.status(401).send({ message: 'Credenciais de administrador inválidas' })
      }
      if (!['SUPER_ADMIN', 'ADMIN', 'SUPERVISOR'].includes(admin.perfil)) {
        return reply.status(403).send({ message: 'Perfil não autorizado para esta operação' })
      }
      usuarioLogId = admin.id
      usuarioLogNome = admin.nome
      usuarioLogEmail = admin.email
    } else {
      // Resolve o nome/email do próprio usuário para a auditoria.
      const self = await prisma.usuario.findFirst({
        where: { id: user.id },
        select: { nome: true, email: true },
      })
      usuarioLogNome = self?.nome ?? 'usuário'
      usuarioLogEmail = self?.email ?? ''
    }

    // Verificar que a etapa pertence à empresa e está CONCLUIDA
    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId }, status: 'CONCLUIDA' },
      include: {
        ordemProducao: { select: { id: true, numero: true, status: true, empresaId: true } },
        centroProducao: { select: { codigo: true, descricao: true } },
      },
    })

    if (!etapa) {
      return reply.status(404).send({ message: 'Etapa concluída não encontrada' })
    }

    // Retornar a etapa para PENDENTE
    await prisma.etapaOrdemProducao.update({
      where: { id },
      data: {
        status: 'PENDENTE',
        dataFimReal: null,
        // Mover para o final da fila (posição alta)
        posicaoFila: 9999,
      },
    })

    // Se a OP estava CONCLUIDA (todas as etapas tinham sido concluídas),
    // retorná-la para EM_PRODUCAO
    if (etapa.ordemProducao.status === 'CONCLUIDA') {
      await prisma.ordemProducao.update({
        where: { id: etapa.ordemProducao.id },
        data: { status: 'EM_PRODUCAO', dataFimReal: null },
      })
    }

    // Log de auditoria: qual etapa e máquina voltaram, quem clicou e, se houve, quem autorizou.
    const centroLabel = etapa.centroProducao
      ? `${etapa.centroProducao.codigo} - ${etapa.centroProducao.descricao}`
      : 'sem centro'
    const concluidaEm = etapa.dataFimReal
      ? ` (concluída em ${new Date(etapa.dataFimReal).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })})`
      : ''
    let quemClicou = usuarioLogNome
    if (usuarioLogId !== user.id) {
      const solicitante = await prisma.usuario.findFirst({ where: { id: user.id }, select: { nome: true, email: true } })
      quemClicou = solicitante ? `${solicitante.nome} (${solicitante.email})` : 'usuário'
    }
    const autorizacao = usuarioLogId !== user.id
      ? `, autorizado por ${usuarioLogNome}${usuarioLogEmail ? ` (${usuarioLogEmail})` : ''}`
      : ''
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: etapa.ordemProducao.id,
        // Registra quem estava logado e clicou; o autorizador fica no texto.
        usuarioId: user.id,
        statusAnterior: 'CONCLUIDA',
        statusNovo: 'PENDENTE',
        observacao:
          `Etapa retornada à fila: "${etapa.descricao}" (${centroLabel})${concluidaEm}. ` +
          `Retornada por ${quemClicou}${autorizacao}.`,
      },
    })

    return { message: 'Etapa retornada à fila com sucesso' }
  })

  // =========================================================================
  // GET /api/pcp/quadro-producao — Quadro de produção para TV (tempo real)
  // =========================================================================
  app.get('/quadro-producao', async (request) => {
    const user = request.user as { id: string; empresaId: string }

    const centros = await prisma.centroProducao.findMany({
      // Quadro de Produção (TV): centros ATIVOS, disponíveis para programação E
      // com disponivelQuadroProducao=true (pedido do Caio — permite ocultar do
      // quadro centros "organizacionais" como Fila Colagem sem tirá-los da
      // Programação). Filtro por campo via SQL raw (client pode não estar
      // tipado ainda) para não quebrar antes do prisma generate do deploy.
      where: {
        empresaId: user.empresaId,
        status: true,
        disponivelProgramacao: true,
        ...( { disponivelQuadroProducao: true } as any ),
      },
      include: {
        tipoProcesso: { select: { id: true, codigo: true, descricao: true, posicao: true } },
        // Turno da máquina — usado para NÃO contabilizar o tempo fora do turno
        // (spec pcp-pausa-fim-turno). Centro sem turno = tempo corrido (legado).
        turnoProducao: { select: { horaInicio: true, horaFim: true, diasSemana: true } },
      },
      orderBy: [{ tipoProcesso: { posicao: 'asc' } }, { posicao: 'asc' }, { codigo: 'asc' }],
    })

    // Buscar todas as etapas ativas (PENDENTE, EM_ANDAMENTO, PAUSADA) de OPs na produção
    const etapasAtivas = await prisma.etapaOrdemProducao.findMany({
      where: {
        ordemProducao: { empresaId: user.empresaId, status: { in: ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO'] } },
        status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] },
        centroProducaoId: { not: null },
      },
      include: {
        ordemProducao: {
          select: {
            id: true, numero: true, produtoId: true, clienteId: true,
            quantidade: true, unidadeMedida: true, observacoes: true,
            referenciaExterna: true,
            // Itens de material — usado em "Aguardando Cartão" para derivar o
            // cartão real (preferindo PAPEL que não seja o Micro da acoplagem).
            itens: { select: { descricaoProduto: true, quantidade: true, tipoMaterial: true } },
          },
        },
        // Base de contagem (spec base-contagem-por-tipo-processo): precisa do
        // código do tipo de processo do centro e da tiragem do plano da etapa.
        centroProducao: { select: { tipoProcesso: { select: { codigo: true } } } },
        // material/gramatura/formato/pesoKg: cartão REAL do plano (prioridade
        // na exibição da cortadeira — não o "Micro Pardo" da linha "(M)").
        plano: { select: { tiragem: true, material: true, gramatura: true, formato: true, pesoKg: true } },
      },
    })

    // Buscar operadores ativos (sem saída) agrupados por etapa
    const etapaIdsEmAndamento = etapasAtivas
      .filter(e => e.status === 'EM_ANDAMENTO' || e.status === 'PAUSADA')
      .map(e => e.id)

    const operadoresAtivos = etapaIdsEmAndamento.length > 0
      ? await prisma.operadorAtivoEtapa.findMany({
          where: {
            empresaId: user.empresaId,
            etapaOrdemProducaoId: { in: etapaIdsEmAndamento },
            saidaEm: null,
          },
          select: { etapaOrdemProducaoId: true, funcionarioId: true },
        })
      : []

    // Buscar nomes dos funcionários
    const funcIds = [...new Set(operadoresAtivos.map(o => o.funcionarioId))]
    const funcionarios = funcIds.length > 0
      ? await prisma.funcionario.findMany({
          where: { id: { in: funcIds } },
          select: { id: true, nome: true },
        })
      : []
    const funcMap = new Map(funcionarios.map(f => [f.id, f.nome]))

    // Map de operadores por etapa
    const operadoresPorEtapa = new Map<string, string[]>()
    for (const op of operadoresAtivos) {
      const nome = funcMap.get(op.funcionarioId)
      if (nome) {
        if (!operadoresPorEtapa.has(op.etapaOrdemProducaoId)) {
          operadoresPorEtapa.set(op.etapaOrdemProducaoId, [])
        }
        operadoresPorEtapa.get(op.etapaOrdemProducaoId)!.push(nome)
      }
    }

    // Buscar nomes de clientes e produtos para exibição
    const clienteIds = [...new Set(etapasAtivas.map(e => e.ordemProducao.clienteId).filter(Boolean))] as string[]
    const produtoIds = [...new Set(etapasAtivas.map(e => e.ordemProducao.produtoId).filter(Boolean))] as string[]
    const clientes = clienteIds.length > 0
      ? await prisma.cliente.findMany({ where: { id: { in: clienteIds } }, select: { id: true, razaoSocial: true, nomeFantasia: true } })
      : []
    const produtos = produtoIds.length > 0
      ? await prisma.produto.findMany({ where: { id: { in: produtoIds } }, select: { id: true, codigo: true, nome: true } })
      : []
    const clienteMap = new Map(clientes.map(c => [c.id, c.nomeFantasia || c.razaoSocial]))
    const produtoMap = new Map(produtos.map(p => [p.id, `${p.codigo} - ${p.nome}`]))

    function extrairClienteObsLocal(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[Cliente\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }
    function extrairProdutoObsLocal(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[Produto\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }

    // Último apontamento por etapa (tipo PARADA para motivo)
    const ultimoApontamentoPorEtapa = new Map<string, { dataHora: Date; motivoParada: string | null }>()
    if (etapaIdsEmAndamento.length > 0) {
      const apontamentos = await prisma.apontamentoEtapa.findMany({
        where: {
          empresaId: user.empresaId,
          etapaOrdemProducaoId: { in: etapaIdsEmAndamento },
        },
        orderBy: { dataHora: 'desc' },
        select: { etapaOrdemProducaoId: true, dataHora: true, tipo: true, motivoParada: true },
      })
      for (const apt of apontamentos) {
        if (!ultimoApontamentoPorEtapa.has(apt.etapaOrdemProducaoId)) {
          ultimoApontamentoPorEtapa.set(apt.etapaOrdemProducaoId, { dataHora: apt.dataHora, motivoParada: apt.motivoParada })
        }
      }
    }

    // Agrupar etapas por centro
    const etapasPorCentro = new Map<string, typeof etapasAtivas>()
    for (const etapa of etapasAtivas) {
      const centroId = etapa.centroProducaoId!
      if (!etapasPorCentro.has(centroId)) etapasPorCentro.set(centroId, [])
      etapasPorCentro.get(centroId)!.push(etapa)
    }

    // Início do dia (hoje 00:00)
    const hoje = new Date()
    hoje.setHours(0, 0, 0, 0)

    // OPs concluídas hoje: etapas com dataFimReal >= hoje
    const opsConcluidas = await prisma.etapaOrdemProducao.count({
      where: {
        ordemProducao: { empresaId: user.empresaId },
        status: 'CONCLUIDA',
        dataFimReal: { gte: hoje },
      },
    })

    // Produção hoje: soma de apontamentos tipo PRODUCAO de hoje
    const apontamentosHoje = await prisma.apontamentoEtapa.aggregate({
      where: {
        empresaId: user.empresaId,
        tipo: 'PRODUCAO',
        dataHora: { gte: hoje },
      },
      _sum: { quantidadeProduzida: true },
    })

    const agora = new Date()

    // Montar resposta por máquina
    const maquinas = centros.map(centro => {
      const etapasCentro = etapasPorCentro.get(centro.id) || []
      const emAndamento = etapasCentro.find(e => e.status === 'EM_ANDAMENTO')
      const pausada = etapasCentro.find(e => e.status === 'PAUSADA')
      const etapaAtual = emAndamento || pausada || null

      let status: 'PRODUZINDO' | 'PARADA' | 'OCIOSA'
      if (emAndamento) status = 'PRODUZINDO'
      else if (pausada) status = 'PARADA'
      else status = 'OCIOSA'

      let etapaAtualData = null
      if (etapaAtual) {
        const op = etapaAtual.ordemProducao
        const clienteNome = extrairClienteObsLocal(op.observacoes) || (op.clienteId && clienteMap.get(op.clienteId)) || null
        const produtoNome = extrairProdutoObsLocal(op.observacoes) || (op.produtoId && produtoMap.get(op.produtoId)) || null
        const quantidade = Number(op.quantidade)
        const quantidadeProduzida = Number(etapaAtual.quantidadeProduzida)
        const percentual = quantidade > 0 ? Math.min(Math.round((quantidadeProduzida / quantidade) * 100), 100) : 0
        // Tempo na etapa: minutos DENTRO do turno da máquina (spec
        // pcp-pausa-fim-turno). Sem turno = tempo corrido (legado). Isso evita
        // contabilizar a noite toda quando o operador não pausa no fim do turno.
        const tempoNaEtapa = etapaAtual.dataInicioReal
          ? minutosDentroDoTurno(
              new Date(etapaAtual.dataInicioReal),
              agora,
              (centro as any).turnoProducao || null,
            )
          : 0

        etapaAtualData = {
          opNumero: op.referenciaExterna || String(op.numero),
          cliente: clienteNome,
          produto: produtoNome,
          quantidade,
          quantidadeProduzida,
          percentual,
          // Base de contagem por Tipo de Processo (COLAGEM→Unidade; demais→Tiragem).
          contagem: resolverPlanejadoDaEtapa(
            {
              tipoProcessoCodigo: (etapaAtual as any).centroProducao?.tipoProcesso?.codigo ?? null,
              quantidadePrevista: Number(etapaAtual.quantidadePrevista) || 0,
              quantidadeProduzida,
              tiragemPrevista: (etapaAtual as any).tiragemPrevista != null ? Number((etapaAtual as any).tiragemPrevista) : null,
            },
            {
              tiragem: tiragemDaEtapa(
                op.observacoes,
                Number(etapaAtual.quantidadePrevista) > 0 ? Number(etapaAtual.quantidadePrevista) : quantidade,
                (etapaAtual as any).tiragemPrevista != null ? Number((etapaAtual as any).tiragemPrevista)
                  : (etapaAtual as any).plano?.tiragem != null ? Number((etapaAtual as any).plano.tiragem) : null,
              ),
            },
            { quantidade },
          ),
          tempoNaEtapa,
          operadores: operadoresPorEtapa.get(etapaAtual.id) || [],
        }
      }

      const ultimoApt = ultimoApontamentoPorEtapa.get(etapaAtual?.id || '')
      // Motivo da parada: do último apontamento tipo PARADA se o status é PAUSADA
      let motivoParada: string | null = null
      // Tempo da PARADA ATUAL (R3, pedido do Caio): minutos desde o último
      // apontamento de PARADA — NÃO o tempo total na etapa. Só quando PARADA.
      let tempoParadaMinutos: number | null = null
      if (status === 'PARADA' && ultimoApt) {
        if (ultimoApt.motivoParada) {
          const motivos: Record<string, string> = {
            MANUTENCAO: 'Manutenção',
            FALTA_MATERIAL: 'Falta Material',
            ACERTO_MAQUINA: 'Acerto Máquina',
            TROCA_TURNO: 'Troca Turno',
            OUTRO: 'Outro',
          }
          motivoParada = motivos[ultimoApt.motivoParada] || ultimoApt.motivoParada
        }
        if (ultimoApt.dataHora) {
          // Tempo da parada: só os minutos DENTRO do turno (spec
          // pcp-pausa-fim-turno) — a parada no fim do turno não acumula a
          // madrugada. Sem turno = corrido (legado).
          tempoParadaMinutos = minutosDentroDoTurno(
            new Date(ultimoApt.dataHora),
            agora,
            (centro as any).turnoProducao || null,
          )
        }
      }

      return {
        centroId: centro.id,
        centroNome: centro.descricao,
        tipoProcesso: centro.tipoProcesso?.descricao || '',
        status,
        etapaAtual: etapaAtualData,
        ultimoApontamento: ultimoApt?.dataHora?.toISOString() || null,
        motivoParada,
        // Minutos decorridos desde o início da parada atual (null quando não parada).
        tempoParadaMinutos,
        // Instante em que a parada atual começou (para o front animar o cronômetro).
        paradaDesde: status === 'PARADA' && ultimoApt?.dataHora ? ultimoApt.dataHora.toISOString() : null,
      }
    })

    // Resumo
    const maquinasAtivas = maquinas.filter(m => m.status === 'PRODUZINDO').length
    const maquinasParadas = maquinas.filter(m => m.status === 'PARADA').length
    const maquinasOciosas = maquinas.filter(m => m.status === 'OCIOSA').length

    // Alertas: paradas há mais de 60 min (usa o tempo da PARADA atual, R3).
    let alertasParada = 0
    for (const m of maquinas) {
      if (m.status === 'PARADA' && (m.tempoParadaMinutos ?? 0) > 60) {
        alertasParada++
      }
    }

    return {
      resumo: {
        maquinasAtivas,
        maquinasParadas,
        maquinasOciosas,
        opsConcluídasHoje: opsConcluidas,
        producaoHoje: Number(apontamentosHoje._sum.quantidadeProduzida || 0),
        alertasParada,
      },
      maquinas,
    }
  })

  // =========================================================================
  // GET /api/pcp/ordens-producao/:opId/etapas-completas
  // Retorna todas as etapas de uma OP com centroProducao e tempos para o
  // modal "Máquinas e Tempos"
  // =========================================================================

  app.get('/ordens-producao/:opId/etapas-completas', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { opId } = request.params as { opId: string }

    const op = await prisma.ordemProducao.findFirst({
      where: { id: opId, empresaId: user.empresaId },
      select: {
        id: true,
        numero: true,
        quantidade: true,
        unidadeMedida: true,
        dataEntregaPrevista: true,
        dataInicioReal: true,
        dataFimReal: true,
        clienteId: true,
        produtoId: true,
        observacoes: true,
        referenciaExterna: true,
        prioridade: true,
        status: true,
        criadoEm: true,
      },
    })

    if (!op) return reply.status(404).send({ message: 'OP não encontrada' })

    // Extrair dados da OP via tags de observações
    function extrairTag(obs: string | null, tag: string): string | null {
      if (!obs) return null
      const re = new RegExp(`\\[${tag}\\]\\s*(.+?)(?:\\n|$)`)
      const m = obs.match(re)
      return m ? m[1].trim() : null
    }

    const clienteNome = extrairTag(op.observacoes, 'Cliente')
    const produtoNome = extrairTag(op.observacoes, 'Produto')

    // Se não veio da tag, buscar do cadastro
    let clienteNomeFinal = clienteNome
    let produtoNomeFinal = produtoNome
    if (!clienteNomeFinal && op.clienteId) {
      const cli = await prisma.cliente.findUnique({ where: { id: op.clienteId }, select: { nomeFantasia: true, razaoSocial: true } })
      clienteNomeFinal = cli?.nomeFantasia || cli?.razaoSocial || null
    }
    if (!produtoNomeFinal && op.produtoId) {
      const prod = await prisma.produto.findUnique({ where: { id: op.produtoId }, select: { nome: true, codigo: true } })
      produtoNomeFinal = prod ? `${prod.codigo} - ${prod.nome}` : null
    }

    const etapas = await prisma.etapaOrdemProducao.findMany({
      where: { ordemProducaoId: opId },
      select: {
        id: true,
        sequencia: true,
        descricao: true,
        status: true,
        centroProducaoId: true,
        tempoSetupMinutos: true,
        tempoOperacaoCalculado: true,
        tempoEsperaMinutos: true,
        quantidadeProduzida: true,
        quantidadePerda: true,
        quantidadePrevista: true,
        dataInicioReal: true,
        dataFimReal: true,
        posicaoFila: true,
        centroProducao: {
          select: {
            id: true,
            codigo: true,
            descricao: true,
            tipoProcesso: { select: { id: true, codigo: true, descricao: true } },
          },
        },
      },
      orderBy: { sequencia: 'asc' },
    })

    // Buscar todos os centros ativos para a lista de opções (dropdown de máquinas)
    const centrosAtivos = await prisma.centroProducao.findMany({
      // Só centros ATIVOS e disponíveis para programação (fora de programação não é opção de máquina)
      where: { empresaId: user.empresaId, status: true, disponivelProgramacao: true },
      select: { id: true, codigo: true, descricao: true, tipoProcessoId: true },
      orderBy: [{ posicao: 'asc' }, { codigo: 'asc' }],
    })

    return {
      op: {
        id: op.id,
        numero: op.numero,
        referenciaExterna: op.referenciaExterna,
        quantidade: Number(op.quantidade),
        unidadeMedida: op.unidadeMedida,
        dataEntregaPrevista: op.dataEntregaPrevista,
        dataEmissao: op.criadoEm,
        clienteNome: clienteNomeFinal,
        produtoNome: produtoNomeFinal,
        prioridade: op.prioridade,
        status: op.status,
      },
      etapas: etapas.map(e => ({
        id: e.id,
        sequencia: e.sequencia,
        descricao: e.descricao,
        status: e.status,
        centroProducaoId: e.centroProducaoId,
        centroNome: e.centroProducao ? `${e.centroProducao.codigo} - ${e.centroProducao.descricao}` : null,
        tipoProcesso: e.centroProducao?.tipoProcesso?.descricao || null,
        tempoSetupMinutos: Number(e.tempoSetupMinutos) || 0,
        tempoOperacaoCalculado: Number(e.tempoOperacaoCalculado) || 0,
        tempoEsperaMinutos: Number(e.tempoEsperaMinutos) || 0,
        quantidadeProduzida: Number(e.quantidadeProduzida) || 0,
        quantidadePerda: Number(e.quantidadePerda) || 0,
        quantidadePrevista: Number(e.quantidadePrevista) || 0,
        dataInicioReal: e.dataInicioReal,
        dataFimReal: e.dataFimReal,
      })),
      centrosDisponiveis: centrosAtivos.map(c => ({
        value: c.id,
        label: `${c.codigo} - ${c.descricao}`,
      })),
    }
  })

  // =========================================================================
  // PATCH /api/pcp/etapas/:id/atribuir-maquina
  // Atualiza centroProducaoId e opcionalmente tempos de uma etapa
  // =========================================================================

  const atribuirMaquinaSchema = z.object({
    centroProducaoId: z.string().uuid().optional(),
    tempoSetupMinutos: z.number().min(0).optional(),
    tempoOperacaoCalculado: z.number().min(0).optional(),
  })

  app.patch('/etapas/:id/atribuir-maquina', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = request.params as { id: string }
    const body = atribuirMaquinaSchema.parse(request.body)

    // Validar que a etapa pertence à empresa do usuário
    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id, ordemProducao: { empresaId: user.empresaId } },
      select: { id: true, status: true, centroProducaoId: true },
    })

    if (!etapa) return reply.status(404).send({ message: 'Etapa não encontrada' })

    // Montar update data
    const updateData: any = {}
    if (body.centroProducaoId) {
      // Validar que o centro pertence à mesma empresa
      const centro = await prisma.centroProducao.findFirst({
        where: { id: body.centroProducaoId, empresaId: user.empresaId },
      })
      if (!centro) return reply.status(400).send({ message: 'Centro de produção inválido' })
      // Trocou a máquina: a folha da OP precisa caber no formato da nova (bloqueio).
      if (body.centroProducaoId !== etapa.centroProducaoId) {
        try {
          await exigirEtapaNaMaquina(user.empresaId, id, body.centroProducaoId)
        } catch (err) {
          if (err instanceof FormatoMaquinaError) return reply.status(422).send({ message: err.message, code: err.code })
          throw err
        }
      }
      updateData.centroProducaoId = body.centroProducaoId
    }
    if (body.tempoSetupMinutos !== undefined) updateData.tempoSetupMinutos = body.tempoSetupMinutos
    if (body.tempoOperacaoCalculado !== undefined) updateData.tempoOperacaoCalculado = body.tempoOperacaoCalculado

    if (Object.keys(updateData).length === 0) {
      return reply.status(400).send({ message: 'Nenhum campo para atualizar' })
    }

    const atualizada = await prisma.etapaOrdemProducao.update({
      where: { id },
      data: updateData,
    })

    return { success: true, etapa: atualizada }
  })

  // =========================================================================
  // GET /api/pcp/programacao/painel — Painel operacional completo
  // =========================================================================

  function extrairGramatura(desc: string): string | null {
    // Padrão "222g", "222g/m²", "300 g"
    const match = desc.match(/(\d{2,3})\s*g(?:\/m[²2])?/i)
    if (match) return `${match[1]}g/m²`
    // Padrão "Bobina 222" ou "Enzo 222" (número de 3 dígitos no contexto de papel)
    const matchBobina = desc.match(/(?:bobina|enzo|stora|suzano|klabin|accurate|billerud|silverpack|freeze|board)\s+.*?(\d{3})\b/i)
    if (matchBobina) return `${matchBobina[1]}g/m²`
    // Padrão genérico: nome termina com número de 3 dígitos (ex: "Accurate Freeze 290", "Micro Pardo Formato 245")
    const matchFinal = desc.match(/\s(\d{3})$/)
    if (matchFinal) return `${matchFinal[1]}g/m²`
    return null
  }

  function extrairFormato(desc: string): string | null {
    // Padrão "66x96", "720 x 1000", "72,0 x 100,0"
    const match = desc.match(/([\d.,]+)\s*x\s*([\d.,]+)\s*(?:cm|mm)?/i)
    return match ? `${match[1]}x${match[2]}` : null
  }

  // Extrai o MICRO (material microondulado) dos itens de material da OP — o
  // setor de ACOPLAGEM precisa ver o formato do Micro, não o cartão principal
  // (pedido do Caio). O Micro é um item PAPEL cuja descrição contém "micro"
  // (ex.: "Formato Micro Maculado Onda E 290g · 79,5 x 65,5 cm"). Retorna
  // material/gramatura/formato do micro, ou nulos quando não há item micro.
  function extrairMicroDosItens(
    itens: Array<{ descricaoProduto: string; tipoMaterial: string | null }> | undefined,
  ): { material: string | null; gramatura: string | null; formato: string | null } {
    const vazio = { material: null, gramatura: null, formato: null }
    if (!Array.isArray(itens)) return vazio
    const micro = itens.find(
      (i) => i.tipoMaterial === 'PAPEL' && /micro\s*(pardo|maculado|ondulad)/i.test(i.descricaoProduto),
    )
    if (!micro) return vazio
    return {
      material: micro.descricaoProduto,
      gramatura: extrairGramatura(micro.descricaoProduto),
      formato: extrairFormato(micro.descricaoProduto),
    }
  }

  app.get('/programacao/painel', async (request) => {
    const user = request.user as { id: string; empresaId: string }

    const centros = await prisma.centroProducao.findMany({
      // disponivelProgramacao: false → centro não aparece no painel de Programação
      where: { empresaId: user.empresaId, status: true, disponivelProgramacao: true },
      include: {
        tipoProcesso: { select: { id: true, codigo: true, descricao: true, posicao: true } },
        turnoProducao: { select: { horaInicio: true, horaFim: true, diasSemana: true, duracaoMinutos: true } },
      },
      orderBy: [{ posicao: 'asc' }, { codigo: 'asc' }],
    })

    const etapasAtivas = await prisma.etapaOrdemProducao.findMany({
      where: {
        ordemProducao: { empresaId: user.empresaId, status: { in: ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO'] } },
        status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] },
      },
      include: {
        ordemProducao: {
          select: {
            numero: true, produtoId: true, quantidade: true, unidadeMedida: true,
            prioridade: true, dataEntregaPrevista: true, dataEntregaOriginal: true, vezesPostergada: true,
            clienteId: true, observacoes: true, referenciaExterna: true, origemImportacao: true,
            cartaoLiberadoEm: true,
            itens: { where: { tipoMaterial: { in: ['PAPEL', 'TINTA', 'VERNIZ', 'OUTRO'] } } },
          },
        },
        centroProducao: { select: { id: true, codigo: true, descricao: true, tipoProcessoId: true, tipoProcesso: { select: { codigo: true, posicao: true } } } },
        // Plano/componente da etapa (TAMPA/CAIXA/BOLSA ou FRENTE/COSTA).
        // null = etapa legada "sem plano". Incluído no select p/ evitar N+1.
        // Inclui material/tiragem/gramatura/peso do plano (subitens do painel).
        plano: { select: { id: true, nome: true, tipo: true, tiragem: true, material: true, gramatura: true, pesoKg: true, formato: true, montagem: true, matriz: true } },
      },
      orderBy: [{ posicaoFila: { sort: 'asc', nulls: 'last' } }, { ordemProducao: { prioridade: 'desc' } }, { sequencia: 'asc' }],
    })

    // Buscar nomes de clientes e produtos para exibição
    const clienteIds = [...new Set(etapasAtivas.map(e => e.ordemProducao.clienteId).filter(Boolean))] as string[]
    const produtoIds = [...new Set(etapasAtivas.map(e => e.ordemProducao.produtoId).filter(Boolean))] as string[]
    const clientes = clienteIds.length > 0 ? await prisma.cliente.findMany({ where: { id: { in: clienteIds } }, select: { id: true, razaoSocial: true, nomeFantasia: true } }) : []
    const produtos = produtoIds.length > 0 ? await prisma.produto.findMany({ where: { id: { in: produtoIds } }, select: { id: true, codigo: true, nome: true } }) : []
    const clienteMap = new Map(clientes.map(c => [c.id, c.nomeFantasia || c.razaoSocial]))
    const produtoMap = new Map(produtos.map(p => [p.id, `${p.codigo} - ${p.nome}`]))

    // Mapa depositoId → "DEP-NNN" (mesma numeração da tela de Depósitos) +
    // descrição, para montar a coluna "Enviado" sem consultar o banco por etapa.
    const depositos = await prisma.deposito.findMany({ where: { empresaId: user.empresaId }, select: { id: true, descricao: true }, orderBy: { descricao: 'asc' } })
    const depositoDescricaoMap = new Map(depositos.map(d => [d.id, d.descricao] as const))
    const depositoCodigoMap = new Map(depositos.map((d, idx) => [d.id, `DEP-${String(idx + 1).padStart(3, '0')}`] as const))

    // Buscar TODAS as etapas (incluindo concluídas) das OPs presentes no painel,
    // para determinar se o PROCESSO ANTERIOR da OP já foi totalmente concluído.
    // A lógica é por Tipo de Processo (posição): o ✓ aparece quando TODAS as
    // etapas do tipo de processo anterior (na ordem de posição) estão concluídas.
    const opIdsNoPainel = [...new Set(etapasAtivas.map(e => e.ordemProducaoId))]

    // Mapa de tipoProcessoId → posicao (DEVE ser construído ANTES de todasEtapasPorOp)
    const tipoProcessoPosicaoMap = new Map<string, number>()
    const tiposVistos = new Map<string, number>()
    let idxTipo = 0
    for (const centro of centros) {
      if (centro.tipoProcessoId && !tiposVistos.has(centro.tipoProcessoId)) {
        tiposVistos.set(centro.tipoProcessoId, centro.tipoProcesso?.posicao ?? idxTipo)
        idxTipo++
      }
    }
    const posicoes = [...tiposVistos.values()]
    const todasIguais = posicoes.length > 1 && posicoes.every(p => p === posicoes[0])
    if (todasIguais) {
      let idx = 0
      for (const [tpId] of tiposVistos) {
        tipoProcessoPosicaoMap.set(tpId, idx++)
      }
    } else {
      for (const [tpId, pos] of tiposVistos) {
        tipoProcessoPosicaoMap.set(tpId, pos)
      }
    }

    // Mapa: opId → array de { tipoProcessoPosicao, sequencia, status, planoId }
    // planoId é essencial no fluxo MULTI-PLANO: o check de "etapa anterior
    // concluída" deve seguir o MESMO plano (ex.: a Guilhotina da CAIXA só
    // libera quando a Cortadeira da CAIXA concluir — não quando qualquer
    // etapa anterior da OP concluir). Sem isso, o ✓ "vazava" entre planos.
    const todasEtapasPorOp = new Map<string, Array<{ tipoProcessoPosicao: number; sequencia: number; status: string; planoId: string | null }>>()
    if (opIdsNoPainel.length > 0) {
      const todasEtapas = await prisma.etapaOrdemProducao.findMany({
        where: { ordemProducaoId: { in: opIdsNoPainel } },
        select: {
          ordemProducaoId: true,
          sequencia: true,
          status: true,
          planoId: true,
          centroProducao: { select: { tipoProcessoId: true } },
        },
      })
      for (const et of todasEtapas) {
        const tipoProcessoId = et.centroProducao?.tipoProcessoId
        const posicao = tipoProcessoId ? (tipoProcessoPosicaoMap.get(tipoProcessoId) ?? 999) : 999
        if (!todasEtapasPorOp.has(et.ordemProducaoId)) todasEtapasPorOp.set(et.ordemProducaoId, [])
        todasEtapasPorOp.get(et.ordemProducaoId)!.push({ tipoProcessoPosicao: posicao, sequencia: et.sequencia, status: et.status, planoId: (et as any).planoId ?? null })
      }
    }

    // Detecta "encomendado" em: observações da OP, descrição dos itens PAPEL, ou descricaoExterna
    function temMaterialEncomendado(e: typeof etapasAtivas[0]): boolean {
      if (e.ordemProducao.observacoes && /encomendad/i.test(e.ordemProducao.observacoes)) return true
      if (e.ordemProducao.itens?.some(item => /encomendad/i.test(item.descricaoProduto))) return true
      return false
    }

    // =====================================================================
    // Availability check parcial (padrão SAP PP "partial confirmation" +
    // Oracle GOP "split when supply meets threshold"): quando a OP tem
    // material encomendado MAS também tem bobina em estoque, calcula quanto
    // da tiragem o estoque cobre e libera essa parcela para produção, em vez
    // de travar a OP inteira em "Aguardando Cartão".
    //
    // A fração produzível é proporcional ao kg em estoque sobre o kg total
    // previsto (kgEstoque / (kgEstoque + kgEncomendado)). Assume bobinas
    // intercambiáveis para o produto — decisão de negócio confirmada com o
    // chão de fábrica (raciocínio por kg total disponível).
    // =====================================================================
    function analisarMaterial(e: typeof etapasAtivas[0]) {
      const obs = e.ordemProducao.observacoes || ''
      const bobinas: Array<{ descricao: string; kg: number; status: 'ESTOQUE' | 'ENCOMENDADO' }> = []
      // Aceita tanto o formato com tag [Bobina] quanto a linha livre "Bobina X - ... em estoque/encomendado (N kg)"
      const regex = /(?:\[Bobina\]\s*)?([^\n[]*?)\s*(?:em estoque|encomendad[oa])\s*\(([\d.,]+)\s*kg\)/gi
      for (const m of obs.matchAll(regex)) {
        const isEncomendado = /encomendad/i.test(m[0])
        const descricao = m[1].trim()
        if (!descricao) continue
        bobinas.push({
          descricao,
          kg: parseFloat(m[2].replace(/\./g, '').replace(',', '.')),
          status: isEncomendado ? 'ENCOMENDADO' : 'ESTOQUE',
        })
      }
      const kgEstoque = bobinas.filter(b => b.status === 'ESTOQUE').reduce((a, b) => a + b.kg, 0)
      const kgEncomendado = bobinas.filter(b => b.status === 'ENCOMENDADO').reduce((a, b) => a + b.kg, 0)
      const kgTotal = kgEstoque + kgEncomendado

      const temEncomendado = temMaterialEncomendado(e)
      const quantidadeTotal = Number(e.quantidadePrevista) > 0 ? Number(e.quantidadePrevista) : Number(e.ordemProducao.quantidade)

      // Fração produzível: só faz sentido quando há encomendado E estoque E kg total conhecido.
      let fracaoProduzivel = 1
      if (temEncomendado && kgTotal > 0 && kgEncomendado > 0) {
        fracaoProduzivel = Math.min(1, Math.max(0, kgEstoque / kgTotal))
      }

      const qtdProduzivel = Math.round(quantidadeTotal * fracaoProduzivel)
      const qtdAguardando = Math.max(0, quantidadeTotal - qtdProduzivel)

      // Só libera parcialmente se houver estoque de fato (kgEstoque > 0) e
      // ainda restar algo aguardando material encomendado. Se não há estoque
      // nenhum, a OP fica 100% retida (comportamento original).
      const temEstoqueParcial = temEncomendado && kgEstoque > 0 && kgEncomendado > 0 && qtdProduzivel > 0

      return {
        bobinas,
        kgEstoque,
        kgEncomendado,
        kgTotal,
        temEncomendado,
        quantidadeTotal,
        fracaoProduzivel,
        qtdProduzivel,
        qtdAguardando,
        temEstoqueParcial,
      }
    }

    // Extrai nome do cliente/produto das observações da OP (vem do PDF importado)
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
    function extrairTipoOpObs(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[TipoOp\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }
    // Formato do MICRO (tag [FormatoMicro], gravada na importação/reextração) —
    // fonte primária do formato exibido na folha de ACOPLAGEM (pedido do Caio).
    function extrairFormatoCartaoObs(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[FormatoCartao\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }
    function extrairFormatoMicroObs(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[FormatoMicro\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }
    function extrairMatrizObs(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[Matriz\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }
    function extrairFormatoObs(obs: string | null): string | null {
      if (!obs) return null
      const m = obs.match(/\[Formato\]\s*(.+?)(?:\n|$)/)
      return m ? m[1].trim() : null
    }

    // Extrai informações de Pantone dos itens de tinta
    function extrairCores(itens: Array<{ descricaoProduto: string; tipoMaterial: string | null }>, observacoes: string | null) {
      const tintas = itens.filter(i => i.tipoMaterial === 'TINTA')
      const vernizes = itens.filter(i => i.tipoMaterial === 'VERNIZ')
      const pantones: string[] = []
      let escala: string | null = null

      // Detectar "Reativa" em TODOS os itens (pode estar como TINTA ou OUTRO)
      const temReativa = itens.some(i => /^reativa\b|\(reativa\)/i.test(i.descricaoProduto))
      if (temReativa) {
        pantones.push('REATIVA')
      }

      for (const tinta of tintas) {
        const desc = tinta.descricaoProduto
        // Detectar se é item de Escala pelo nome (começa com "Escala" ou contém "Escala")
        const isEscala = /^escala\b/i.test(desc.trim())
        // Pular se é Reativa (já adicionada acima)
        const isReativa = /^reativa\b|\(reativa\)/i.test(desc.trim())
        if (isReativa) continue
        // Extrair nome da cor do formato: "Pantone 01 (CW0122 - ROSA) (35%)" ou "Escala (CYMK) (65%)"
        const matchCor = desc.match(/\(([^)]+)\)\s*\(\d+%\)/)
        if (matchCor) {
          const corInfo = matchCor[1].trim()
          // Filtrar Escala/CMYK/CYMK — variações comuns de "CMYK" (CYMK, CMYK, C+M+Y+K, etc.)
          if (isEscala || /^C[YM][YM]K$/i.test(corInfo) || /^CMYK$/i.test(corInfo)) {
            escala = corInfo
          } else {
            pantones.push(corInfo)
          }
        } else if (isEscala) {
          // Escala sem formato de cor entre parênteses — ignorar
          escala = 'CMYK'
        }
      }

      // Qtd Cores: prioriza tag [Cores] das observações (ex: "5x0 +V+V"), senão calcula
      let qtdCores: string | null = null
      if (observacoes) {
        const matchCoresObs = observacoes.match(/\[Cores\]\s*(.+?)(?:\n|$)/)
        if (matchCoresObs) {
          qtdCores = matchCoresObs[1].trim().toUpperCase()
        }
      }
      if (!qtdCores && tintas.length > 0) {
        // Conta: escala (4 cores CMYK) + pantones = total
        const totalCores = (escala ? 4 : 0) + pantones.length
        // Detectar verniz: cada item de verniz adiciona "+V"
        const sufixoVerniz = vernizes.length > 0 ? ' ' + Array(vernizes.length).fill('+V').join('') : ''
        qtdCores = `${totalCores}X0${sufixoVerniz}`
      }
      // Fallback extra: extrair padrão NxN (+V...) das observações gerais (OPs importadas antes da tag [Cores])
      // Padrão de cores é sempre dígito pequeno x dígito (ex: "5x0", "6x0 +V+V") — diferente de formato (690 x 660)
      if (!qtdCores && observacoes) {
        const matchCoresTexto = observacoes.match(/\b(\d)\s*x\s*(\d)\s*(\+V[^\n]*)?/i)
        if (matchCoresTexto) {
          const coresStr = `${matchCoresTexto[1]}X${matchCoresTexto[2]}${matchCoresTexto[3] ? ' ' + matchCoresTexto[3].trim().toUpperCase() : ''}`
          qtdCores = coresStr
        }
      }

      return {
        pantone01: pantones[0] || null,
        pantone02: pantones[1] || null,
        pantone03: pantones[2] || null,
        qtdCores,
      }
    }

    // IDs das OPs com material encomendado — essas etapas devem aparecer
    // SOMENTE na seção "Aguardando Cartão", não duplicadas nos centros normais.
    //
    // EXCEÇÃO (availability check parcial): OPs com estoque parcial
    // (temEstoqueParcial) PERMANECEM nos centros normais com a quantidade
    // liberada calculada — só o saldo aparece no "Aguardando Cartão". Assim,
    // a parcela coberta pelo estoque não fica travada.
    const opsRetencaoTotal = new Set(
      etapasAtivas
        .filter(e => temMaterialEncomendado(e) && !analisarMaterial(e).temEstoqueParcial)
        .map(e => e.ordemProducaoId)
    )

    // Agrupa por centro
    const painelPorCentro = centros.map(centro => {
      const etapasDoCentro = etapasAtivas.filter(e =>
        e.centroProducaoId === centro.id && !opsRetencaoTotal.has(e.ordemProducaoId)
      )

      const emAndamento = etapasDoCentro.filter(e => e.status === 'EM_ANDAMENTO')
      const pausadas = etapasDoCentro.filter(e => e.status === 'PAUSADA')
      const pendentes = etapasDoCentro.filter(e => e.status === 'PENDENTE')

      return {
        centro: {
          id: centro.id, codigo: centro.codigo, descricao: centro.descricao, tipo: centro.tipo,
          tipoProcessoId: centro.tipoProcessoId,
          tipoProcesso: { codigo: centro.tipoProcesso.codigo, descricao: centro.tipoProcesso.descricao, posicao: centro.tipoProcesso.posicao },
        },
        resumo: {
          emAndamento: emAndamento.length,
          pausadas: pausadas.length,
          pendentes: pendentes.length,
          total: etapasDoCentro.length,
        },
        etapas: etapasDoCentro.map(e => {
          // Cartão principal: PAPEL que NÃO é micro (o micro vai nos campos *Micro, p/ Acoplagem).
          const papeis = e.ordemProducao.itens?.filter(i => i.tipoMaterial === 'PAPEL') || []
          const papel = papeis.find(i => !/micro/i.test(i.descricaoProduto || '')) || papeis[0] || null
          const cores = extrairCores(e.ordemProducao.itens || [], e.ordemProducao.observacoes)
          return {
            id: e.id,
            opId: e.ordemProducaoId,
            opNumero: e.ordemProducao.referenciaExterna || String(e.ordemProducao.numero),
            clienteNome: extrairClienteObs(e.ordemProducao.observacoes) || (e.ordemProducao.clienteId && clienteMap.get(e.ordemProducao.clienteId)) || null,
            produtoNome: extrairProdutoObs(e.ordemProducao.observacoes) || (e.ordemProducao.produtoId && produtoMap.get(e.ordemProducao.produtoId)) || null,
            descricao: nomeEtapaPelaMaquina(e.descricao, { descricao: e.centroProducao?.descricao, tipoProcessoCodigo: (e.centroProducao as any)?.tipoProcesso?.codigo }) +
              ((e as any).terceirizada && !(e as any).terceiroRetornoEm ? ' — NO TERCEIRO' : ''),
            descricaoOriginal: e.descricao,
            terceirizada: Boolean((e as any).terceirizada),
            terceiroEnviadoEm: (e as any).terceiroEnviadoEm ?? null,
            terceiroRetornoEm: (e as any).terceiroRetornoEm ?? null,
            terceiroNome: (e as any).terceiroNome ?? null,
            status: e.status,
            sequencia: e.sequencia,
            posicaoFila: e.posicaoFila,
            isDesmembramento: Number(e.quantidadePrevista) > 0,
            // R9 (apontamentos-melhorias-caio, pedido #9 do Caio) — integridade
            // do desmembramento: percentual desta PARTE sobre o total da OP
            // (quantidadePrevista / quantidade total × 100), 0..100. Null quando
            // não é parte desmembrada.
            percentualDaParte:
              Number(e.quantidadePrevista) > 0 && Number(e.ordemProducao.quantidade) > 0
                ? Math.round((Number(e.quantidadePrevista) / Number(e.ordemProducao.quantidade)) * 10000) / 100
                : null,
            isManual: e.descricao.includes('[MANUAL]') || e.descricao.startsWith('Lançamento manual'),
            isAvulsa: e.ordemProducao.origemImportacao === 'AVULSA',
            // Origem da OP (Vizor x Calcgraf): o front mostra um selo ao lado do nº da OP.
            origem: classificarOrigemOp(e.ordemProducao.origemImportacao),
            // Plano/componente (TAMPA/CAIXA ou FRENTE/COSTA). null = sem plano.
            // Carrega os dados do plano (tiragem/material/gramatura/peso) que
            // o frontend usa nos subitens — cada plano mostra o SEU cartão.
            plano: e.plano ? {
              id: e.plano.id, nome: e.plano.nome, tipo: e.plano.tipo,
              tiragem: e.plano.tiragem != null ? Number(e.plano.tiragem) : null,
              material: e.plano.material ?? null,
              gramatura: e.plano.gramatura != null ? Number(e.plano.gramatura) : null,
              pesoKg: e.plano.pesoKg != null ? Number(e.plano.pesoKg) : null,
              formato: e.plano.formato ?? null,
              montagem: e.plano.montagem ?? null,
              matriz: (e.plano as any).matriz ?? null,
            } : null,
            // Planos que a etapa (operação física) atende — modelo Opção 1
            // (ex.: Cortadeira processa TAMPA+CAIXA+BOLSA). Lista de nomes.
            planosNomes: (e as any).planosNomes ? String((e as any).planosNomes).split(',').map((s: string) => s.trim()).filter(Boolean) : [],
            quantidade: Number(e.quantidadePrevista) > 0 ? Number(e.quantidadePrevista) : Number(e.ordemProducao.quantidade),
            unidade: e.ordemProducao.unidadeMedida,
            quantidadeProduzida: Number(e.quantidadeProduzida),
            quantidadePerda: Number(e.quantidadePerda),
            percentual: (Number(e.quantidadePrevista) > 0 ? Number(e.quantidadePrevista) : Number(e.ordemProducao.quantidade)) > 0
              ? Math.round((Number(e.quantidadeProduzida) / (Number(e.quantidadePrevista) > 0 ? Number(e.quantidadePrevista) : Number(e.ordemProducao.quantidade))) * 100)
              : 0,
            // Base de contagem por Tipo de Processo (spec base-contagem-por-tipo-processo):
            // COLAGEM → Unidade (peças); demais → Tiragem (folhas). Fonte única no
            // backend; o front renderiza `contagem.*` em vez de reimplementar a regra.
            contagem: resolverPlanejadoDaEtapa(
              {
                tipoProcessoCodigo: centro.tipoProcesso?.codigo ?? null,
                quantidadePrevista: Number(e.quantidadePrevista) || 0,
                quantidadeProduzida: Number(e.quantidadeProduzida) || 0,
                tiragemPrevista: (e as any).tiragemPrevista != null ? Number((e as any).tiragemPrevista) : null,
              },
              {
                // Tiragem efetiva: plano → tag [Tiragem] → Qtd/Montagem → Qtd.
                // (sem plano, deriva das observações — igual ao campo `tiragem` abaixo)
                tiragem: tiragemDaEtapa(
                  e.ordemProducao.observacoes,
                  Number(e.quantidadePrevista) > 0 ? Number(e.quantidadePrevista) : Number(e.ordemProducao.quantidade),
                  e.tiragemPrevista != null ? Number(e.tiragemPrevista) : e.plano?.tiragem != null ? Number(e.plano.tiragem) : null,
                ),
              },
              { quantidade: Number(e.ordemProducao.quantidade) || 0 },
            ),
            prioridade: e.ordemProducao.prioridade,
            dataEntrega: e.ordemProducao.dataEntregaPrevista,
            dataEntregaOriginal: e.ordemProducao.dataEntregaOriginal || e.ordemProducao.dataEntregaPrevista,
            vezesPostergada: e.ordemProducao.vezesPostergada || 0,
            funcionarioId: e.funcionarioId,
            dataInicioReal: e.dataInicioReal,
            observacoes: e.ordemProducao.observacoes,
            observacaoOperador: (e.observacaoOperador || '').replace(/\[MATRIZ_OK\]/g, '').replace(/\[PREIMPRESS:\w+\]/g, '').trim() || null,
            // Tipo de colagem (texto exato do PDF) — exibido só nos centros COLAGEM
            tipoColagem: e.tipoColagem || null,
            // Envio para depósito do WMS (coluna "Enviado", só cards CORTADEIRA).
            // display ex.: "DEP-001 1500". null quando nada foi enviado.
            enviado: e.enviadoDepositoId ? (() => {
              const codigo = depositoCodigoMap.get(e.enviadoDepositoId) || 'DEP-???'
              const quantidade = e.enviadoQuantidade != null ? Number(e.enviadoQuantidade) : null
              return {
                depositoId: e.enviadoDepositoId,
                depositoDescricao: depositoDescricaoMap.get(e.enviadoDepositoId) || null,
                codigo,
                quantidade,
                display: quantidade != null ? `${codigo} ${quantidade.toLocaleString('pt-BR')}` : codigo,
              }
            })() : null,
            // Campos de material (Requisito 3)
            // Tiragem: prioriza valor explícito do PDF, senão calcula Quantidade/Montagem
            tiragem: (() => {
              const obs = e.ordemProducao.observacoes || ''
              // Parte desmembrada com tiragem própria (folhas): é a tiragem DESTA parte.
              if (e.tiragemPrevista != null && Number(e.tiragemPrevista) > 0) return Number(e.tiragemPrevista)
              const desmembrada = Number(e.quantidadePrevista) > 0
              const qtd = desmembrada ? Number(e.quantidadePrevista) : Number(e.ordemProducao.quantidade)
              // Prioridade 1: tiragem explícita do PDF (tag [Tiragem]) — ignorar se < 10 (erro de parse).
              // Não vale para parte desmembrada (a tag é da OP inteira).
              const matchTiragem = desmembrada ? null : obs.match(/\[Tiragem\]\s*([\d.,]+)/)
              if (matchTiragem) {
                const val = parseFloat(matchTiragem[1].replace(/\./g, '').replace(',', '.'))
                if (val >= 10) return val
              }
              // Prioridade 2: calcular Quantidade / Montagem
              const matchMontagem = obs.match(/\[Montagem\]\s*(\d+)/)
              if (matchMontagem) {
                const aproveitamento = parseInt(matchMontagem[1])
                if (aproveitamento > 0) return Math.ceil(qtd / aproveitamento)
              }
              return qtd
            })(),
            // Cartão/material exibido na cortadeira: PRIORIZA o material do
            // PLANO da etapa (cartão REAL do PDF: "NZ Fibra Longa 200",
            // "Billerud Board 225"), não o item PAPEL [0] da lista de materiais
            // — que frequentemente é o "Micro Pardo" da linha de ACOPLAGEM "(M)"
            // e não o cartão principal (queixa do cliente, OP-3133). Fallback
            // ao papel[0] quando a etapa não tem plano (OP de plano único).
            materialPrincipal: (e.plano as any)?.material || papel?.descricaoProduto || null,
            gramatura: ((e.plano as any)?.gramatura != null ? Number((e.plano as any).gramatura) : null) || (papel ? extrairGramatura(papel.descricaoProduto) : null) || extrairGramatura(e.ordemProducao.observacoes || ''),
            formato: ((e.plano as any)?.formato) || extrairFormatoCartaoObs(e.ordemProducao.observacoes) || extrairFormatoObs(e.ordemProducao.observacoes) || (papel ? extrairFormato(papel.descricaoProduto) : null) || extrairFormato(e.ordemProducao.observacoes || ''),
            pesoKg: ((e.plano as any)?.pesoKg != null ? Number((e.plano as any).pesoKg) : null) || (papel ? Number(papel.quantidade) : null),
            // MICRO (material microondulado) — o setor de ACOPLAGEM exibe o
            // formato do Micro, não o cartão. Campos aditivos; o front usa só
            // nos centros ACOPLAGEM (pedido do Caio). Nulos quando não há micro.
            // O FORMATO prioriza a tag [FormatoMicro] (linha "(M)" da tabela de
            // planos do PDF, 795 x 655), caindo para a medida da descrição do
            // item quando a tag não existe (OPs antigas antes da reextração).
            ...(() => {
              const micro = extrairMicroDosItens(e.ordemProducao.itens)
              const formatoMicroTag = extrairFormatoMicroObs(e.ordemProducao.observacoes)
              return {
                materialMicro: micro.material,
                gramaturaMicro: micro.gramatura,
                formatoMicro: formatoMicroTag || micro.formato,
              }
            })(),
            materialEncomendado: temMaterialEncomendado(e),
            // Availability check parcial: quando a OP tem estoque parcial, o
            // card no centro mostra quanto está liberado vs aguardando material.
            liberacaoParcial: (() => {
              const m = analisarMaterial(e)
              if (!m.temEstoqueParcial) return null
              return {
                quantidadeLiberada: m.qtdProduzivel,
                quantidadeAguardando: m.qtdAguardando,
                kgEstoque: m.kgEstoque,
                kgEncomendado: m.kgEncomendado,
                percentualLiberado: Math.round(m.fracaoProduzivel * 100),
              }
            })(),
            tipoOp: extrairTipoOpObs(e.ordemProducao.observacoes),
            // Matriz: prioriza a matriz DO PLANO da etapa (OP multi-plano, cada
            // plano tem sua faca) e cai para a tag global [Matriz] no legado.
            matriz: ((e.plano as any)?.matriz) || extrairMatrizObs(e.ordemProducao.observacoes),
            // Status de pré-impressão: lê diretamente do campo dedicado
            preImpressaoStatus: e.preImpressaoStatus || (() => {
              // Fallback: verificar tags legadas no observacaoOperador (migração)
              const obs = e.observacaoOperador || ''
              const match = obs.match(/\[PREIMPRESS:(\w+)\]/)
              if (match) return match[1]
              if (obs.includes('[MATRIZ_OK]')) return 'FINALIZADO'
              return null
            })(),
            // Etapa anterior concluída — lógica combinada:
            // 1) Se há etapas de PROCESSOS ANTERIORES (posição menor): ✓ quando
            //    TODAS estão CONCLUÍDAS (fluxo entre processos)
            // 2) Se está no MESMO processo mas com sequência menor: ✓ quando a
            //    etapa imediatamente anterior (mesma posição, seq menor) concluiu
            //    (fluxo dentro do mesmo processo — ex: Cortadeira Doin → Guilhotina)
            etapaAnteriorConcluida: (() => {
              const minhaPosicao = tipoProcessoPosicaoMap.get(e.centroProducao?.tipoProcessoId || '') ?? 999
              const minhaSequencia = e.sequencia
              const meuPlanoId = (e as any).planoId ?? e.plano?.id ?? null
              let todasDaOp = todasEtapasPorOp.get(e.ordemProducaoId) || []

              // MULTI-PLANO: se esta etapa pertence a um plano (CAIXA/BOLSA/
              // TAMPA ou FRENTE/COSTA), o fluxo de precedência é POR PLANO —
              // considera apenas as etapas do MESMO plano. Assim o ✓ da
              // Guilhotina da CAIXA depende da Cortadeira da CAIXA, não de
              // outro plano. Etapas sem plano (legado) seguem o fluxo por
              // processo/sequência como antes.
              if (meuPlanoId) {
                todasDaOp = todasDaOp.filter(ea => ea.planoId === meuPlanoId)
              }

              // Caso 1: verificar processos anteriores (posição menor)
              const etapasProcessoAnterior = todasDaOp.filter(ea => ea.tipoProcessoPosicao < minhaPosicao)
              if (etapasProcessoAnterior.length > 0) {
                // ✓ se TODAS as etapas de processos anteriores estão CONCLUIDAS
                return etapasProcessoAnterior.every(ea => ea.status === 'CONCLUIDA')
              }

              // Caso 2: mesmo processo — verificar etapa anterior por sequência
              const mesmoProcesso = todasDaOp.filter(ea => ea.tipoProcessoPosicao === minhaPosicao && ea.sequencia < minhaSequencia)
              if (mesmoProcesso.length === 0) return null // primeira etapa do primeiro processo
              const anteriorMaisProxima = mesmoProcesso.sort((a, b) => b.sequencia - a.sequencia)[0]
              return anteriorMaisProxima.status === 'CONCLUIDA'
            })(),
            ...cores,
          }
        }),
      }
    })

    // =========================================================================
    // Pós-processamento: calcular Data Prevista Conclusão para cada etapa
    // =========================================================================
    function calcularDataConclusao(
      inicioRelogio: Date,
      minutosRestantes: number,
      turno: { horaInicio: string; horaFim: string; diasSemana: number[]; duracaoMinutos: number } | null
    ): Date {
      if (!turno || minutosRestantes <= 0) {
        // Sem turno = 24h operação
        return new Date(inicioRelogio.getTime() + minutosRestantes * 60000)
      }

      let remaining = minutosRestantes
      let current = new Date(inicioRelogio)
      const [hIni, mIni] = turno.horaInicio.split(':').map(Number)
      const [hFim, mFim] = turno.horaFim.split(':').map(Number)
      const inicioMinDia = hIni * 60 + mIni
      const fimMinDia = hFim * 60 + mFim

      // Max 365 dias para prevenir loop infinito
      for (let safety = 0; safety < 365 * 24 * 60 && remaining > 0; safety++) {
        const diaSemana = current.getDay() || 7 // 1=seg...7=dom
        if (!turno.diasSemana.includes(diaSemana)) {
          current.setDate(current.getDate() + 1)
          current.setHours(hIni, mIni, 0, 0)
          continue
        }

        const minutoAtual = current.getHours() * 60 + current.getMinutes()

        if (minutoAtual < inicioMinDia) {
          current.setHours(hIni, mIni, 0, 0)
          continue
        }

        if (minutoAtual >= fimMinDia) {
          current.setDate(current.getDate() + 1)
          current.setHours(hIni, mIni, 0, 0)
          continue
        }

        // Dentro do horário de trabalho — consumir minutos
        const minutosAteFinTurno = fimMinDia - minutoAtual
        const consumir = Math.min(remaining, minutosAteFinTurno)
        remaining -= consumir
        current = new Date(current.getTime() + consumir * 60000)
      }

      return current
    }

    const agora = new Date()
    // Fonte única da previsão (mesma da Visão Geral da Programação). Só OPs em aberto.
    let agendaUnica: Awaited<ReturnType<typeof carregarProgramacao>> | null = null
    try {
      agendaUnica = await carregarProgramacao(user.empresaId, new Date(Date.UTC(9999, 0, 1)))
    } catch (err) {
      console.error('[PCP] Painel: falha ao calcular a agenda única (usa cálculo local):', err)
    }
    // Mapa de centroId → turno (do include que já fizemos)
    const turnoMap = new Map(centros.map(c => [c.id, c.turnoProducao || null]))
    const centroCadMap = new Map(centros.map(c => [c.id, c]))
    // Mapa de etapaId → etapa original (para acessar tempos e dataInicioReal)
    const etapaOriginalMap = new Map(etapasAtivas.map(e => [e.id, e]))

    for (const centroPainel of painelPorCentro) {
      const turno = turnoMap.get(centroPainel.centro.id)
      let relogio = new Date(agora)

      for (const etapa of centroPainel.etapas) {
        const original = etapaOriginalMap.get(etapa.id)
        if (!original) {
          ;(etapa as any).dataPrevisaoConclusao = null
          ;(etapa as any).statusPrazo = null
          ;(etapa as any).tempoRestanteMin = null
          ;(etapa as any).tempoTotalMinutos = null
          continue
        }

        const tempoSetup = Number(original.tempoSetupMinutos) || 0
        // Tempo de operação efetivo (velocidade da OS > da máquina > PDF) — mesma regra do Gantt.
        const centroCad = centroCadMap.get(centroPainel.centro.id)
        const prog = programacaoDaEtapa(
          {
            tipoProcessoCodigo: centroCad?.tipoProcesso?.codigo ?? null,
            quantidadePrevista: Number(original.quantidadePrevista) || 0,
            quantidadeProduzida: Number(original.quantidadeProduzida) || 0,
            tempoOperacaoCalculado: Number(original.tempoOperacaoCalculado) || 0,
            velocidadeProgramada: (original as any).velocidadeProgramada != null ? Number((original as any).velocidadeProgramada) : null,
            tiragemPlano: original.tiragemPrevista != null ? Number(original.tiragemPrevista) : original.plano?.tiragem != null ? Number(original.plano.tiragem) : null,
          },
          centroCad ? { velocidade: centroCad.velocidade != null ? Number(centroCad.velocidade) : null, tempoPorVelocidade: !!(centroCad as any).tempoPorVelocidade } : null,
          { quantidade: Number(original.ordemProducao.quantidade) || 0, observacoes: original.ordemProducao.observacoes },
        )
        const tempoOperacao = prog.operacaoMin
        const tempoTotal = tempoSetup + tempoOperacao
        ;(etapa as any).tempoTotalMinutos = tempoTotal

        if (tempoTotal <= 0) {
          // Sem tempo cadastrado: a previsão é quando ela chega na vez (mesma data da Visão Geral).
          const agendaZero = agendaUnica?.agenda.get(etapa.id)
          ;(etapa as any).dataPrevisaoConclusao = agendaZero ? agendaZero.fimPrevisto : null
          ;(etapa as any).inicioPrevisto = agendaZero?.inicioPrevisto ?? null
          ;(etapa as any).statusPrazo = null
          ;(etapa as any).tempoRestanteMin = null
          continue
        }

        let minutosRestantes = tempoTotal

        if ((etapa.status === 'EM_ANDAMENTO' || etapa.status === 'PAUSADA') && original.dataInicioReal) {
          // Já iniciada: setup feito; falta a operação proporcional ao que falta produzir.
          minutosRestantes = tempoOperacao * prog.fracaoRestante
        }

        ;(etapa as any).tempoRestanteMin = Math.round(minutosRestantes)

        // Previsão: a MESMA da Visão Geral / Gantt (motor de agenda com fila, processo e turno).
        // O cálculo local (fila da máquina sem olhar o processo) fica só como reserva.
        const agendaEtapa = agendaUnica?.agenda.get(etapa.id)
        const dataPrevisao = agendaEtapa ? agendaEtapa.fimPrevisto : calcularDataConclusao(relogio, minutosRestantes, turno)
        ;(etapa as any).dataPrevisaoConclusao = dataPrevisao
        ;(etapa as any).inicioPrevisto = agendaEtapa?.inicioPrevisto ?? null

        // Calcular statusPrazo comparando com dataEntregaPrevista
        if (etapa.dataEntrega) {
          const entrega = new Date(etapa.dataEntrega)
          const umDiaAntes = new Date(entrega.getTime() - 24 * 60 * 60 * 1000)

          if (dataPrevisao > entrega) {
            ;(etapa as any).statusPrazo = 'ATRASADO'
          } else if (dataPrevisao > umDiaAntes) {
            ;(etapa as any).statusPrazo = 'ATENCAO'
          } else {
            ;(etapa as any).statusPrazo = 'NO_PRAZO'
          }
        } else {
          ;(etapa as any).statusPrazo = null
        }

        // Avançar o relógio para a próxima etapa na fila
        relogio = dataPrevisao
      }
    }

    // OPs com material encomendado (aguardando cartão) — sempre exibir na aba CORTADEIRA
    // O cartão/bobina é sempre material da cortadeira, independente de qual etapa é a primeira
    const aguardandoCartao = etapasAtivas
      .filter(e => temMaterialEncomendado(e))
      .map(e => {
        // Cartão exibido: prioriza o material do PLANO (cartão real do PDF).
        // Para o fallback, prefere um item PAPEL que NÃO seja o "Micro Pardo"
        // da acoplagem — e só usa itens[0] como último recurso.
        const itens = e.ordemProducao.itens || []
        const papelReal =
          itens.find((i) => i.tipoMaterial === 'PAPEL' && !/micro\s*(pardo|maculado)/i.test(i.descricaoProduto)) ||
          itens.find((i) => i.tipoMaterial === 'PAPEL') ||
          itens[0] || null
        const materialPlano = (e.plano as any)?.material as string | undefined
        const m = analisarMaterial(e)
        const { bobinas, kgEstoque, kgEncomendado } = m

        // Quando há estoque parcial, a OP já aparece no centro produzindo a
        // parcela liberada — aqui listamos SÓ o saldo que aguarda material.
        // Sem estoque parcial (retenção total), mostra a quantidade cheia.
        const quantidadeExibida = m.temEstoqueParcial ? m.qtdAguardando : Number(e.ordemProducao.quantidade)

        return {
          id: e.id,
          opId: e.ordemProducaoId,
          opNumero: e.ordemProducao.referenciaExterna || String(e.ordemProducao.numero),
          descricao: e.descricao,
          cliente: extrairClienteObs(e.ordemProducao.observacoes) || (e.ordemProducao.clienteId ? clienteMap.get(e.ordemProducao.clienteId) || null : null),
          produto: extrairProdutoObs(e.ordemProducao.observacoes) || (e.ordemProducao.produtoId ? produtoMap.get(e.ordemProducao.produtoId) || null : null),
          quantidade: quantidadeExibida,
          unidade: e.ordemProducao.unidadeMedida,
          prioridade: e.ordemProducao.prioridade,
          dataEntrega: e.ordemProducao.dataEntregaPrevista,
          materialPrincipal: materialPlano || papelReal?.descricaoProduto || null,
          gramatura: ((e.plano as any)?.gramatura != null ? Number((e.plano as any).gramatura) : null) || (papelReal ? extrairGramatura(papelReal.descricaoProduto) : null),
          formato: ((e.plano as any)?.formato) || (papelReal ? extrairFormato(papelReal.descricaoProduto) : null),
          pesoKg: ((e.plano as any)?.pesoKg != null ? Number((e.plano as any).pesoKg) : null) || (papelReal ? Number(papelReal.quantidade) : null),
          observacoes: e.ordemProducao.observacoes,
          observacaoOperador: (e.observacaoOperador || '').replace(/\[MATRIZ_OK\]/g, '').replace(/\[PREIMPRESS:\w+\]/g, '').trim() || null,
          centroDescricao: e.centroProducao?.descricao || null,
          // "Aguardando Cartão" sempre pertence à categoria Cortadeira,
          // independente do centro real da etapa — usa o código do
          // TipoProcesso cadastrado como 'CORTADEIRA' para essa empresa.
          tipoProcessoCodigo: 'CORTADEIRA' as string | null,
          bobinas,
          kgEstoque,
          kgEncomendado,
          // Liberação parcial: sinaliza ao frontend que a OP não está 100%
          // retida — parte já está produzindo nos centros normais.
          liberacaoParcial: m.temEstoqueParcial,
          quantidadeLiberada: m.temEstoqueParcial ? m.qtdProduzivel : 0,
          quantidadeTotal: m.quantidadeTotal,
          percentualLiberado: m.temEstoqueParcial ? Math.round(m.fracaoProduzivel * 100) : 0,
          // R8 — liberação do cartão por gestão (quem/quando). Quando
          // preenchido, o front mostra "liberado" em vez do botão de liberar.
          cartaoLiberadoEm: (e.ordemProducao as any).cartaoLiberadoEm ?? null,
        }
      })
      // Deduplica por OP (pode ter múltiplas etapas da mesma OP)
      .filter((item, index, self) => self.findIndex(i => i.opNumero === item.opNumero) === index)

    // Requisições de Corte (RC) na fila — comportam-se como "OP avulsa de
    // corte". A RC só aparece na Programação quando LIBERADA (criada no menu
    // Ordem de Produção e liberada lá) ou EM_PRODUCAO (corte/guilhotina em
    // andamento). RASCUNHO/PLANEJADA/PROGRAMADA NÃO aparecem aqui; CONCLUIDA/
    // CANCELADA saem da fila. Isolamento por empresaId.
    // O ESTÁGIO (cortadeira vs guilhotina) é identificado pelas DATAS, não mais
    // por um status próprio: dataFimCorte preenchida + guilhotina destino +
    // guilhotina sem fim = está na guilhotina.
    const rcsAbertas = await prisma.requisicaoCorte.findMany({
      where: { empresaId: user.empresaId, status: { in: ['LIBERADA', 'EM_PRODUCAO'] } },
      orderBy: [{ posicaoFila: { sort: 'asc', nulls: 'last' } }, { criadoEm: 'asc' }],
    })
    const rcsPainel = rcsAbertas.map((rc) => ({
      id: rc.id,
      numero: rc.numero,
      status: rc.status,
      centroProducaoId: rc.centroProducaoId,
      guilhotinaDestinoId: (rc as any).guilhotinaDestinoId ?? null,
      posicaoFila: rc.posicaoFila,
      requisitante: rc.requisitante,
      fabricanteCartao: rc.fabricanteCartao,
      nomeProduto: rc.nomeProduto,
      nomeServico: rc.nomeServico,
      formatoCorte: rc.formatoCorte,
      gramaturaG: rc.gramaturaG != null ? Number(rc.gramaturaG) : null,
      larguraBobinaCm: rc.larguraBobinaCm != null ? Number(rc.larguraBobinaCm) : null,
      tamanhoCorteCm: rc.tamanhoCorteCm != null ? Number(rc.tamanhoCorteCm) : null,
      qtdFolhasCortadeira: rc.qtdFolhasCortadeira,
      qtdFolhasGuilhotina: rc.qtdFolhasGuilhotina,
      textoGuilhotina: rc.textoGuilhotina,
      pesoKg: rc.pesoKg != null ? Number(rc.pesoKg) : null,
      dataSolicitacao: rc.dataSolicitacao,
      dataInicioCorte: (rc as any).dataInicioCorte ?? null,
      dataFimCorte: (rc as any).dataFimCorte ?? null,
      dataInicioGuilhotina: (rc as any).dataInicioGuilhotina ?? null,
      // Estágio derivado das datas (não há mais status EM_GUILHOTINA):
      // 'GUILHOTINA' quando o corte terminou e há guilhotina destino sem fim.
      estagio: ((rc as any).dataFimCorte && (rc as any).guilhotinaDestinoId && !(rc as any).dataFimGuilhotina)
        ? 'GUILHOTINA' : 'CORTE',
    }))
    // Posicionamento da RC por ESTÁGIO (derivado das datas, não do status):
    // - CORTE → aparece no centro onde foi criada (Cortadeira). RCs antigas
    //   sem centro (legado) continuam em todos os CORTADEIRA.
    // - GUILHOTINA → aparece SÓ no centro guilhotinaDestinoId (refile).
    for (const centroPainel of painelPorCentro) {
      const ehCortadeira = centroPainel.centro.tipoProcesso?.codigo === 'CORTADEIRA'
      ;(centroPainel as any).requisicoesCorte = rcsPainel.filter((rc) => {
        if (rc.estagio === 'GUILHOTINA') {
          return rc.guilhotinaDestinoId === centroPainel.centro.id
        }
        // CORTE → na cortadeira de origem
        return rc.centroProducaoId
          ? rc.centroProducaoId === centroPainel.centro.id
          : ehCortadeira // legado: sem centro → todos os CORTADEIRA
      })
    }

    return { centros: painelPorCentro, aguardandoCartao }
  })
}
