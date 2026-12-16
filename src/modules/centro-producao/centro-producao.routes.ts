import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'
import { ordenarBodySchema } from './centro-producao.schemas'
import { calcularNovaPosicao, validarEmpresaCentros } from './ordenacao.utils'

const idParamsSchema = z.object({
  id: z.string().uuid(),
})

const centroProducaoBodySchema = z.object({
  codigo: z.string().min(1, 'Código é obrigatório').max(20),
  descricao: z.string().min(1, 'Descrição é obrigatória').max(200),
  tipo: z.enum(['MAQUINA', 'SETOR', 'LINHA']),
  // Cadastro obrigatório (substitui o antigo enum fixo tipoMaquina) — ver
  // módulo tipo-processo. Toda Máquina, Setor ou Linha precisa pertencer a
  // um Tipo de Processo, para aparecer em alguma aba do painel de Programação.
  tipoProcessoId: z.string().uuid('Tipo de Processo é obrigatório'),
  // Turno operacional (opcional) — define horários de funcionamento da máquina.
  // Usado pelo Gantt para projetar quando cada etapa realmente termina.
  turnoProducaoId: z.string().uuid().optional().nullable(),
  capacidadeHora: z.number().min(0).optional().nullable(),
  custoHora: z.number().min(0).optional().nullable(),
  // Orçamento Gráfico — velocidade e formato da folha
  velocidade: z.number().min(0).optional().nullable(),
  unidadeVelocidade: z.enum(['FOLHAS_HORA', 'METROS_HORA', 'UNIDADES_HORA']).optional().nullable(),
  formatoFolhaLargura: z.number().int().min(0).optional().nullable(),
  formatoFolhaAltura: z.number().int().min(0).optional().nullable(),
  pincaMm: z.number().min(0).optional().nullable(),
  // Formato mínimo e máximo da folha aceita (mm). Bloqueia orçamento e OP fora da faixa.
  formatoMinLarguraMm: z.number().int().min(0).optional().nullable(),
  formatoMinAlturaMm: z.number().int().min(0).optional().nullable(),
  formatoMaxLarguraMm: z.number().int().min(0).optional().nullable(),
  formatoMaxAlturaMm: z.number().int().min(0).optional().nullable(),
  // Orçamento Gráfico — Custo de Transformação (paridade Calcgraf):
  // impressão offset = cores × acertoPorCorMin + tempoSetupMin. Opcionais.
  acertoPorCorMin: z.number().min(0).optional().nullable(),
  tempoSetupMin: z.number().min(0).optional().nullable(),
  // Impressão: acerto por passada de cor e da passada só de verniz (min). Opcionais.
  acertoPorEntradaMin: z.number().min(0).optional().nullable(),
  acertoEntradaVernizMin: z.number().min(0).optional().nullable(),
  // Orçamento: tempo mínimo de produção (min). Opcional.
  tempoMinimoProducaoMin: z.number().min(0).optional().nullable(),
  // Quando false, o centro não aparece no painel de Programação. Default true
  // para preservar o comportamento atual de centros já cadastrados.
  disponivelProgramacao: z.boolean().optional(),
  // Quando false, o centro NÃO aparece no Quadro de Produção (TV), mesmo
  // disponível na Programação (pedido do Caio). Default true (não-regressão).
  disponivelQuadroProducao: z.boolean().optional(),
  permiteProducaoSimultanea: z.boolean().optional(),
  // Modo de contagem da Produção (spec checkout-contagem-por-contador):
  // QUANTIDADE (digitada, padrão) | CONTADOR (leitura do display da máquina).
  modoContagem: z.enum(['QUANTIDADE', 'CONTADOR']).optional(),
  // Só relevante em CONTADOR: display reseta no início do 1º turno do dia.
  contadorZeraDiariamente: z.boolean().optional(),
}).superRefine((b, ctx) => {
  const par = (min?: number | null, max?: number | null, lado = '') => {
    if (min && max && min > max) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Formato mínimo (${lado}) maior que o máximo` })
  }
  par(b.formatoMinLarguraMm, b.formatoMaxLarguraMm, 'largura')
  par(b.formatoMinAlturaMm, b.formatoMaxAlturaMm, 'altura')
})

const listQuerySchema = z.object({
  busca: z.string().optional(),
  tipo: z.enum(['MAQUINA', 'SETOR', 'LINHA']).optional(),
  tipoProcessoId: z.string().uuid().optional(),
  status: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
})

export async function centroProducaoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  /**
   * GET /api/centros-producao
   * Lista paginada de centros de produção.
   */
  app.get('/', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const { busca, tipo, tipoProcessoId, status, page, limit } = listQuerySchema.parse(request.query)

    const where: any = { empresaId: user.empresaId }

    if (busca) {
      where.OR = [
        { codigo: { contains: busca, mode: 'insensitive' } },
        { descricao: { contains: busca, mode: 'insensitive' } },
      ]
    }

    if (tipo) {
      where.tipo = tipo
    }

    if (tipoProcessoId) {
      where.tipoProcessoId = tipoProcessoId
    }

    if (status !== undefined) {
      where.status = status === 'true'
    }

    const [data, total] = await Promise.all([
      prisma.centroProducao.findMany({
        where,
        include: { tipoProcesso: { select: { id: true, codigo: true, descricao: true } }, turnoProducao: { select: { id: true, codigo: true, descricao: true, horaInicio: true, horaFim: true, diasSemana: true } } },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ posicao: 'asc' }, { codigo: 'asc' }],
      }),
      prisma.centroProducao.count({ where }),
    ])

    return { data, total, page, limit }
  })

  /**
   * PATCH /api/centros-producao/ordenar
   * Atualiza posições dos centros de produção em batch.
   */
  app.patch('/ordenar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { itens } = ordenarBodySchema.parse(request.body)

    // Buscar IDs dos centros da empresa do usuário
    const centrosEmpresa = await prisma.centroProducao.findMany({
      where: { empresaId: user.empresaId },
      select: { id: true },
    })

    const idsCentrosEmpresa = centrosEmpresa.map((c) => c.id)
    const idsRequisicao = itens.map((item) => item.id)

    // Validar que todos os IDs pertencem à empresa
    if (!validarEmpresaCentros(idsRequisicao, idsCentrosEmpresa)) {
      return reply.status(403).send({ message: 'Um ou mais centros não pertencem à sua empresa' })
    }

    // Atualizar posições em transação
    await prisma.$transaction(
      itens.map((item) =>
        prisma.centroProducao.update({
          where: { id: item.id },
          data: { posicao: item.posicao },
        })
      )
    )

    return { message: 'Ordem atualizada com sucesso', count: itens.length }
  })

  /**
   * GET /api/centros-producao/:id
   * Busca um centro de produção por ID.
   */
  app.get('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)

    const centro = await prisma.centroProducao.findFirst({
      where: { id, empresaId: user.empresaId },
      include: {
        recursos: { where: { status: true }, orderBy: { codigo: 'asc' } },
        tipoProcesso: { select: { id: true, codigo: true, descricao: true } },
      },
    })

    if (!centro) {
      return reply.status(404).send({ message: 'Centro de produção não encontrado' })
    }

    return centro
  })

  /**
   * POST /api/centros-producao
   * Cria um novo centro de produção.
   */
  app.post('/', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = centroProducaoBodySchema.parse(request.body)

    const existente = await prisma.centroProducao.findUnique({
      where: {
        empresaId_codigo: {
          empresaId: user.empresaId,
          codigo: body.codigo,
        },
      },
    })

    if (existente) {
      return reply.status(409).send({ message: `Código '${body.codigo}' já existe para esta empresa` })
    }

    const tipoProcesso = await prisma.tipoProcesso.findFirst({
      where: { id: body.tipoProcessoId, empresaId: user.empresaId },
    })
    if (!tipoProcesso) {
      return reply.status(400).send({ message: 'Tipo de Processo inválido ou não pertence a esta empresa' })
    }

    // Calcular próxima posição disponível
    const centrosEmpresa = await prisma.centroProducao.findMany({
      where: { empresaId: user.empresaId },
      select: { posicao: true },
    })
    const posicao = calcularNovaPosicao(centrosEmpresa.map(c => c.posicao))

    const centro = await prisma.centroProducao.create({
      data: {
        empresaId: user.empresaId,
        codigo: body.codigo,
        descricao: body.descricao,
        tipo: body.tipo,
        tipoProcessoId: body.tipoProcessoId,
        turnoProducaoId: body.turnoProducaoId ?? undefined,
        capacidadeHora: body.capacidadeHora ?? undefined,
        custoHora: body.custoHora ?? undefined,
        velocidade: body.velocidade ?? undefined,
        unidadeVelocidade: body.unidadeVelocidade ?? undefined,
        formatoFolhaLargura: body.formatoFolhaLargura ?? undefined,
        formatoFolhaAltura: body.formatoFolhaAltura ?? undefined,
        pincaMm: body.pincaMm ?? undefined,
        formatoMinLarguraMm: body.formatoMinLarguraMm || null,
        formatoMinAlturaMm: body.formatoMinAlturaMm || null,
        formatoMaxLarguraMm: body.formatoMaxLarguraMm || null,
        formatoMaxAlturaMm: body.formatoMaxAlturaMm || null,
        acertoPorCorMin: body.acertoPorCorMin ?? undefined,
        tempoSetupMin: body.tempoSetupMin ?? undefined,
        acertoPorEntradaMin: body.acertoPorEntradaMin || null,
        acertoEntradaVernizMin: body.acertoEntradaVernizMin || null,
        tempoMinimoProducaoMin: body.tempoMinimoProducaoMin || null,
        disponivelProgramacao: body.disponivelProgramacao ?? true,
        ...( { disponivelQuadroProducao: body.disponivelQuadroProducao ?? true } as any ),
        permiteProducaoSimultanea: body.permiteProducaoSimultanea ?? false,
        modoContagem: body.modoContagem ?? undefined,
        contadorZeraDiariamente: body.contadorZeraDiariamente ?? undefined,
        posicao,
      },
    })

    return reply.status(201).send(centro)
  })

  /**
   * PUT /api/centros-producao/:id
   * Atualiza um centro de produção.
   */
  app.put('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)
    const body = centroProducaoBodySchema.parse(request.body)

    const centro = await prisma.centroProducao.findFirst({
      where: { id, empresaId: user.empresaId },
    })

    if (!centro) {
      return reply.status(404).send({ message: 'Centro de produção não encontrado' })
    }

    // Verifica duplicidade de código se mudou
    if (body.codigo !== centro.codigo) {
      const existente = await prisma.centroProducao.findUnique({
        where: {
          empresaId_codigo: {
            empresaId: user.empresaId,
            codigo: body.codigo,
          },
        },
      })

      if (existente && existente.id !== id) {
        return reply.status(409).send({ message: `Código '${body.codigo}' já existe para esta empresa` })
      }
    }

    const tipoProcesso = await prisma.tipoProcesso.findFirst({
      where: { id: body.tipoProcessoId, empresaId: user.empresaId },
    })
    if (!tipoProcesso) {
      return reply.status(400).send({ message: 'Tipo de Processo inválido ou não pertence a esta empresa' })
    }

    const atualizado = await prisma.centroProducao.update({
      where: { id },
      data: {
        codigo: body.codigo,
        descricao: body.descricao,
        tipo: body.tipo,
        tipoProcessoId: body.tipoProcessoId,
        turnoProducaoId: body.turnoProducaoId ?? null,
        capacidadeHora: body.capacidadeHora ?? null,
        custoHora: body.custoHora ?? null,
        velocidade: body.velocidade ?? null,
        unidadeVelocidade: body.unidadeVelocidade ?? null,
        formatoFolhaLargura: body.formatoFolhaLargura ?? null,
        formatoFolhaAltura: body.formatoFolhaAltura ?? null,
        pincaMm: body.pincaMm ?? null,
        // Ausente no corpo = mantém (tela antiga não apaga os limites); 0/null = sem limite.
        formatoMinLarguraMm: body.formatoMinLarguraMm === undefined ? centro.formatoMinLarguraMm : body.formatoMinLarguraMm || null,
        formatoMinAlturaMm: body.formatoMinAlturaMm === undefined ? centro.formatoMinAlturaMm : body.formatoMinAlturaMm || null,
        formatoMaxLarguraMm: body.formatoMaxLarguraMm === undefined ? centro.formatoMaxLarguraMm : body.formatoMaxLarguraMm || null,
        formatoMaxAlturaMm: body.formatoMaxAlturaMm === undefined ? centro.formatoMaxAlturaMm : body.formatoMaxAlturaMm || null,
        acertoPorCorMin: body.acertoPorCorMin ?? null,
        tempoSetupMin: body.tempoSetupMin ?? null,
        // Ausente no body = mantém o cadastrado (telas antigas não mandam estes campos).
        acertoPorEntradaMin: body.acertoPorEntradaMin === undefined ? centro.acertoPorEntradaMin : body.acertoPorEntradaMin || null,
        acertoEntradaVernizMin:
          body.acertoEntradaVernizMin === undefined ? centro.acertoEntradaVernizMin : body.acertoEntradaVernizMin || null,
        tempoMinimoProducaoMin:
          body.tempoMinimoProducaoMin === undefined ? centro.tempoMinimoProducaoMin : body.tempoMinimoProducaoMin || null,
        disponivelProgramacao: body.disponivelProgramacao ?? centro.disponivelProgramacao,
        ...( { disponivelQuadroProducao: body.disponivelQuadroProducao ?? (centro as any).disponivelQuadroProducao ?? true } as any ),
        permiteProducaoSimultanea: body.permiteProducaoSimultanea ?? centro.permiteProducaoSimultanea,
        modoContagem: body.modoContagem ?? centro.modoContagem,
        contadorZeraDiariamente: body.contadorZeraDiariamente ?? centro.contadorZeraDiariamente,
      },
    })

    return atualizado
  })

  /**
   * PATCH /api/centros-producao/:id/inativar
   * Inativa um centro de produção.
   */
  app.patch('/:id/inativar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)

    const centro = await prisma.centroProducao.findFirst({
      where: { id, empresaId: user.empresaId },
    })

    if (!centro) {
      return reply.status(404).send({ message: 'Centro de produção não encontrado' })
    }

    const inativado = await prisma.centroProducao.update({
      where: { id },
      data: { status: false },
    })

    return inativado
  })

  /**
   * PATCH /api/centros-producao/:id/ativar
   * Reativa um centro de produção.
   */
  app.patch('/:id/ativar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)

    const centro = await prisma.centroProducao.findFirst({
      where: { id, empresaId: user.empresaId },
    })

    if (!centro) {
      return reply.status(404).send({ message: 'Centro de produção não encontrado' })
    }

    const ativado = await prisma.centroProducao.update({
      where: { id },
      data: { status: true },
    })

    return ativado
  })

  /**
   * PATCH /api/centros-producao/:id/disponibilidade-programacao
   * Liga/desliga o `disponivelProgramacao` do centro — a mesma flag do toggle
   * "Disponível na Programação" do cadastro. Pensado para o menu de contexto
   * (botão direito) do painel de Programação: o admin desliga um centro VAZIO
   * para tirá-lo do painel.
   *
   * REGRA DE SEGURANÇA: só permite DESLIGAR quando o centro NÃO tem etapas
   * ativas na fila (PENDENTE/EM_ANDAMENTO/PAUSADA). Isso evita "sumir" com um
   * centro que tem OPs programadas — alinhado ao pedido ("só para os vazios").
   * Religar (`disponivel: true`) é sempre permitido.
   */
  app.patch('/:id/disponibilidade-programacao', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = idParamsSchema.parse(request.params)
    const { disponivel } = z.object({ disponivel: z.boolean() }).parse(request.body)

    const centro = await prisma.centroProducao.findFirst({
      where: { id, empresaId: user.empresaId },
    })
    if (!centro) {
      return reply.status(404).send({ message: 'Centro de produção não encontrado' })
    }

    // Ao DESLIGAR, exige fila vazia (nenhuma etapa ativa no centro).
    if (!disponivel) {
      const etapasAtivas = await prisma.etapaOrdemProducao.count({
        where: {
          centroProducaoId: id,
          status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] },
          ordemProducao: { empresaId: user.empresaId },
        },
      })
      if (etapasAtivas > 0) {
        return reply.status(409).send({
          message: `Não é possível desligar: o centro tem ${etapasAtivas} etapa(s) na fila. Esvazie a fila antes de indisponibilizar.`,
        })
      }
    }

    const atualizado = await prisma.centroProducao.update({
      where: { id },
      data: { disponivelProgramacao: disponivel },
    })

    return atualizado
  })
}
