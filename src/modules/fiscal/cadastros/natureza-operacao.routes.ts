import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { cfopSchema, ufSchema } from '../schemas'
import { naturezaOperacaoService, TIPOS_OPERACAO } from './natureza-operacao.service'
import { prisma } from '../../../lib/prisma'
import {
  ALIQUOTA_INTERNA_PADRAO, FCP_DESTINO_PADRAO, PERFIS_DESTINATARIO, perfisDoDestinatario, resolverCenario, type PerfilDestinatario,
} from '../motor-tributario/cenario-fiscal'
import { carregarNaturezaFiscal, tabelaDifalDaEmpresa } from '../motor-tributario/cenario-fiscal.service'
import { lerCsvIbpt } from './ibpt'
import { crtDaEmpresa } from '../reforma-tributaria/reforma-tributaria-config.service'
import { RegimeTributario } from '../motor-tributario/tipos'

// === Schemas de validação ===

const listQuerySchema = z.object({
  q: z.string().optional(),
  tipoOperacao: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

const idParamsSchema = z.object({
  id: z.string().uuid('ID deve ser um UUID válido'),
})

const codigo = (max: number) => z.string().trim().max(max).regex(/^\d*$/, 'Use só números').nullable().optional()
const perc = z.number().min(0).max(100).nullable().optional()

/** Campos do cenário fiscal (motor por natureza). Todos opcionais. */
const camposFiscaisSchema = z.object({
  usaCenarioFiscal: z.boolean().optional(),
  finalidade: z.number().int().min(1).max(4).optional(),
  cfopInterno: cfopSchema.nullable().optional(),
  cfopInterestadual: cfopSchema.nullable().optional(),
  cfopExterior: cfopSchema.nullable().optional(),
  icmsCst: codigo(3),
  icmsCsosn: codigo(3),
  icmsAliquotaInterna: perc,
  icmsReducao: perc,
  fcpAliquota: perc,
  ipiCst: codigo(2),
  ipiEnquadramento: codigo(3),
  pisCst: codigo(2),
  pisAliquota: perc,
  cofinsCst: codigo(2),
  cofinsAliquota: perc,
  cBenef: z.string().trim().max(10).nullable().optional(),
  cstIbsCbs: codigo(3),
  cClassTrib: codigo(6),
  mensagemNfe: z.string().trim().max(2000).nullable().optional(),
  devolucao: z.boolean().optional(),
  exportacao: z.boolean().optional(),
  movimentaEstoque: z.boolean().optional(),
  geraFinanceiro: z.boolean().optional(),
  referenciaNota: z.boolean().optional(),
})

const naturezaOperacaoBodySchema = z.object({
  descricao: z.string().min(1, 'Descrição é obrigatória').max(100, 'Descrição deve ter no máximo 100 caracteres'),
  cfopEntrada: cfopSchema.nullable().optional(),
  cfopSaida: cfopSchema.nullable().optional(),
  tipoOperacao: z.enum(TIPOS_OPERACAO, {
    errorMap: () => ({ message: `Tipo de operação deve ser um dos valores: ${TIPOS_OPERACAO.join(', ')}` }),
  }),
}).merge(camposFiscaisSchema)

const naturezaOperacaoUpdateSchema = z.object({
  descricao: z.string().min(1).max(100).optional(),
  cfopEntrada: cfopSchema.nullable().optional(),
  cfopSaida: cfopSchema.nullable().optional(),
  tipoOperacao: z.enum(TIPOS_OPERACAO).optional(),
}).merge(camposFiscaisSchema)

const excecaoBodySchema = z.object({
  descricao: z.string().trim().max(120).nullable().optional(),
  prioridade: z.number().int().min(0).max(2).optional(),
  ativo: z.boolean().optional(),
  produtoId: z.string().uuid().nullable().optional(),
  ncmPrefixo: codigo(8),
  ufDestino: ufSchema.nullable().optional(),
  perfil: z.enum(PERFIS_DESTINATARIO as unknown as [string, ...string[]]).nullable().optional(),
  cfop: cfopSchema.nullable().optional(),
  icmsCst: codigo(3),
  icmsCsosn: codigo(3),
  icmsAliquota: perc,
  icmsReducao: perc,
  fcpAliquota: perc,
  icmsStMva: z.number().min(0).max(1000).nullable().optional(),
  icmsStAliqInterna: perc,
  ipiCst: codigo(2),
  ipiAliquota: perc,
  ipiEnquadramento: codigo(3),
  pisCst: codigo(2),
  pisAliquota: perc,
  cofinsCst: codigo(2),
  cofinsAliquota: perc,
  cBenef: z.string().trim().max(10).nullable().optional(),
  cstIbsCbs: codigo(3),
  cClassTrib: codigo(6),
  mensagemNfe: z.string().trim().max(2000).nullable().optional(),
})

const simularBodySchema = z.object({
  produtoId: z.string().uuid().optional(),
  ncm: codigo(8),
  clienteId: z.string().uuid().optional(),
  ufDestino: ufSchema.or(z.literal('EX')).optional(),
  perfis: z.array(z.enum(PERFIS_DESTINATARIO as unknown as [string, ...string[]])).optional(),
})

const cfopPorNaturezaQuerySchema = z.object({
  tipoDocumento: z.enum(['ENTRADA', 'SAIDA'], {
    errorMap: () => ({ message: 'tipoDocumento deve ser ENTRADA ou SAIDA' }),
  }),
  ufOrigem: ufSchema,
  ufDestino: ufSchema,
})

export async function naturezaOperacaoRoutes(app: FastifyInstance) {
  // ==========================================================================
  // GET /natureza-operacao — Listagem paginada com filtros
  // Validates: Requirements 35.1
  // ==========================================================================
  app.get('/natureza-operacao', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId?: string }
      if (!user.empresaId) {
        return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      }

      const filtros = listQuerySchema.parse(request.query)
      const resultado = await naturezaOperacaoService.listar({
        ...filtros,
        empresaId: user.empresaId,
      })
      return resultado
    } catch (err: any) {
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Parâmetros inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // GET /natureza-operacao/:id — Buscar por ID
  // Validates: Requirements 35.1
  // ==========================================================================
  app.get('/natureza-operacao/:id', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId?: string }
      if (!user.empresaId) {
        return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      }

      const { id } = idParamsSchema.parse(request.params)
      const natureza = await naturezaOperacaoService.buscarPorId(id, user.empresaId)

      if (!natureza) {
        return reply.status(404).send({ message: 'Natureza de Operação não encontrada' })
      }

      return natureza
    } catch (err: any) {
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Parâmetros inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // POST /natureza-operacao — Criar nova Natureza de Operação
  // Validates: Requirements 35.1
  // ==========================================================================
  app.post('/natureza-operacao', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId?: string }
      if (!user.empresaId) {
        return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      }

      const body = naturezaOperacaoBodySchema.parse(request.body)
      const natureza = await naturezaOperacaoService.criar(user.empresaId, {
        ...body,
        cfopEntrada: body.cfopEntrada ?? null,
        cfopSaida: body.cfopSaida ?? null,
      })

      return reply.status(201).send(natureza)
    } catch (err: any) {
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // PUT /natureza-operacao/:id — Atualizar Natureza de Operação
  // Validates: Requirements 35.1
  // ==========================================================================
  app.put('/natureza-operacao/:id', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId?: string }
      if (!user.empresaId) {
        return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      }

      const { id } = idParamsSchema.parse(request.params)
      const body = naturezaOperacaoUpdateSchema.parse(request.body)
      const natureza = await naturezaOperacaoService.atualizar(id, user.empresaId, body)

      if (!natureza) {
        return reply.status(404).send({ message: 'Natureza de Operação não encontrada' })
      }

      return natureza
    } catch (err: any) {
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // DELETE /natureza-operacao/:id — Desativar (soft delete)
  // Validates: Requirements 35.1
  // ==========================================================================
  app.delete('/natureza-operacao/:id', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId?: string }
      if (!user.empresaId) {
        return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      }

      const { id } = idParamsSchema.parse(request.params)
      const natureza = await naturezaOperacaoService.desativar(id, user.empresaId)

      if (!natureza) {
        return reply.status(404).send({ message: 'Natureza de Operação não encontrada' })
      }

      return { message: 'Natureza de Operação desativada com sucesso' }
    } catch (err: any) {
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Parâmetros inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // GET /natureza-operacao/:id/cfop — Obter CFOP ajustado por localização
  // Preenche CFOP automaticamente ao selecionar natureza
  // Validates: Requirements 35.3, 35.4
  // ==========================================================================
  app.get('/natureza-operacao/:id/cfop', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId?: string }
      if (!user.empresaId) {
        return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      }

      const { id } = idParamsSchema.parse(request.params)
      const query = cfopPorNaturezaQuerySchema.parse(request.query)

      const natureza = await naturezaOperacaoService.buscarPorId(id, user.empresaId)
      if (!natureza) {
        return reply.status(404).send({ message: 'Natureza de Operação não encontrada' })
      }

      const resultado = naturezaOperacaoService.obterCfopPorNatureza(
        natureza,
        query.tipoDocumento,
        query.ufOrigem,
        query.ufDestino,
      )

      if (!resultado) {
        return reply.status(200).send({
          cfop: null,
          mensagem: `Natureza de Operação não possui CFOP de ${query.tipoDocumento.toLowerCase()} configurado`,
        })
      }

      return {
        cfop: resultado.cfopAjustado,
        cfopOriginal: resultado.cfopOriginal,
        ambito: resultado.ambito,
        tipoDocumento: query.tipoDocumento,
        ufOrigem: query.ufOrigem,
        ufDestino: query.ufDestino,
      }
    } catch (err: any) {
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Parâmetros inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // Exceções do cenário fiscal (produto / NCM / UF / perfil do cliente)
  // ==========================================================================
  const empresaDe = (request: { user?: unknown }) => (request.user as { empresaId?: string } | undefined)?.empresaId

  // Configuração do cálculo por natureza: natureza usada na venda e dados da exportação (tabela Parametro).
  const CHAVES_CFG = {
    naturezaVendaId: 'fiscal.naturezaVendaId',
    ufEmbarque: 'fiscal.exportacao.ufEmbarque',
    localEmbarque: 'fiscal.exportacao.localEmbarque',
    localDespacho: 'fiscal.exportacao.localDespacho',
  } as const

  app.get('/natureza-operacao-configuracao', async (request, reply) => {
    const empresaId = empresaDe(request)
    if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    const ps = await prisma.parametro.findMany({ where: { empresaId, chave: { in: Object.values(CHAVES_CFG) } }, select: { chave: true, valor: true } })
    const v = (k: string) => ps.find((p) => p.chave === k)?.valor ?? ''
    return Object.fromEntries(Object.entries(CHAVES_CFG).map(([campo, chave]) => [campo, v(chave)]))
  })

  app.put('/natureza-operacao-configuracao', async (request, reply) => {
    try {
      const empresaId = empresaDe(request)
      if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      const body = z.object({
        naturezaVendaId: z.string().uuid().or(z.literal('')).optional(),
        ufEmbarque: z.string().trim().toUpperCase().regex(/^([A-Z]{2})?$/, 'UF com 2 letras').optional(),
        localEmbarque: z.string().trim().max(60).optional(),
        localDespacho: z.string().trim().max(60).optional(),
      }).parse(request.body ?? {})
      if (body.naturezaVendaId) {
        const n = await prisma.naturezaOperacao.findFirst({ where: { id: body.naturezaVendaId, empresaId }, select: { id: true } })
        if (!n) return reply.status(422).send({ message: 'Natureza de operação não encontrada' })
      }
      for (const [campo, chave] of Object.entries(CHAVES_CFG)) {
        const valor = (body as Record<string, string | undefined>)[campo]
        if (valor === undefined) continue
        await prisma.parametro.upsert({
          where: { empresaId_chave: { empresaId, chave } },
          update: { valor },
          create: { empresaId, chave, valor },
        })
      }
      return { ok: true }
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  app.get('/natureza-operacao/:id/excecoes', async (request, reply) => {
    const empresaId = empresaDe(request)
    if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    const { id } = idParamsSchema.parse(request.params)
    const natureza = await prisma.naturezaOperacao.findFirst({ where: { id, empresaId }, select: { id: true } })
    if (!natureza) return reply.status(404).send({ message: 'Natureza de Operação não encontrada' })
    return prisma.excecaoFiscalNatureza.findMany({
      where: { empresaId, naturezaOperacaoId: id },
      orderBy: [{ prioridade: 'desc' }, { criadoEm: 'asc' }],
    })
  })

  app.post('/natureza-operacao/:id/excecoes', async (request, reply) => {
    try {
      const empresaId = empresaDe(request)
      if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      const { id } = idParamsSchema.parse(request.params)
      const body = excecaoBodySchema.parse(request.body)
      const natureza = await prisma.naturezaOperacao.findFirst({ where: { id, empresaId }, select: { id: true } })
      if (!natureza) return reply.status(404).send({ message: 'Natureza de Operação não encontrada' })
      if (body.produtoId) {
        const p = await prisma.produto.findFirst({ where: { id: body.produtoId, empresaId }, select: { id: true } })
        if (!p) return reply.status(422).send({ message: 'Produto não encontrado' })
      }
      if (!body.produtoId && !body.ncmPrefixo && !body.ufDestino && !body.perfil) {
        return reply.status(400).send({ message: 'Informe ao menos uma condição: produto, NCM, UF de destino ou perfil do cliente.' })
      }
      const criada = await prisma.excecaoFiscalNatureza.create({ data: { ...body, empresaId, naturezaOperacaoId: id } })
      return reply.status(201).send(criada)
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  app.put('/natureza-operacao/:id/excecoes/:excecaoId', async (request, reply) => {
    try {
      const empresaId = empresaDe(request)
      if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      const { id, excecaoId } = z.object({ id: z.string().uuid(), excecaoId: z.string().uuid() }).parse(request.params)
      const body = excecaoBodySchema.parse(request.body)
      if (body.produtoId) {
        const p = await prisma.produto.findFirst({ where: { id: body.produtoId, empresaId }, select: { id: true } })
        if (!p) return reply.status(422).send({ message: 'Produto não encontrado' })
      }
      const r = await prisma.excecaoFiscalNatureza.updateMany({ where: { id: excecaoId, naturezaOperacaoId: id, empresaId }, data: body })
      if (r.count === 0) return reply.status(404).send({ message: 'Exceção não encontrada' })
      return prisma.excecaoFiscalNatureza.findFirst({ where: { id: excecaoId, empresaId } })
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  app.delete('/natureza-operacao/:id/excecoes/:excecaoId', async (request, reply) => {
    const empresaId = empresaDe(request)
    if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    const { id, excecaoId } = z.object({ id: z.string().uuid(), excecaoId: z.string().uuid() }).parse(request.params)
    const r = await prisma.excecaoFiscalNatureza.deleteMany({ where: { id: excecaoId, naturezaOperacaoId: id, empresaId } })
    if (r.count === 0) return reply.status(404).send({ message: 'Exceção não encontrada' })
    return reply.status(204).send()
  })

  // ── DIFAL: alíquota interna e FCP por UF de destino (padrão 2026 + ajustes da empresa) ──
  app.get('/difal', async (request, reply) => {
    const empresaId = empresaDe(request)
    if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    const p = await prisma.parametro.findFirst({ where: { empresaId, chave: 'fiscal.difal.ufs' }, select: { valor: true } })
    let ajustes: Record<string, unknown> = {}
    try { ajustes = p?.valor ? JSON.parse(p.valor) : {} } catch { ajustes = {} }
    return { tabela: await tabelaDifalDaEmpresa(empresaId), ajustes, padrao: { interna: ALIQUOTA_INTERNA_PADRAO, fcp: FCP_DESTINO_PADRAO } }
  })

  app.put('/difal', async (request, reply) => {
    try {
      const empresaId = empresaDe(request)
      if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      const perc = z.number().min(0).max(40).nullable().optional()
      const body = z.object({ ajustes: z.record(z.string().regex(/^[A-Z]{2}$/), z.object({ interna: perc, fcp: perc })) }).parse(request.body ?? {})
      const limpo: Record<string, { interna?: number; fcp?: number }> = {}
      for (const [uf, a] of Object.entries(body.ajustes)) {
        if (!(uf in ALIQUOTA_INTERNA_PADRAO)) continue
        const x: { interna?: number; fcp?: number } = {}
        if (a.interna != null) x.interna = a.interna
        if (a.fcp != null) x.fcp = a.fcp
        if (Object.keys(x).length) limpo[uf] = x
      }
      await prisma.parametro.upsert({
        where: { empresaId_chave: { empresaId, chave: 'fiscal.difal.ufs' } },
        update: { valor: JSON.stringify(limpo) },
        create: { empresaId, chave: 'fiscal.difal.ufs', valor: JSON.stringify(limpo) },
      })
      return { tabela: await tabelaDifalDaEmpresa(empresaId) }
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ── IBPT (Lei 12.741): importação do CSV oficial e resumo ──
  app.get('/ibpt', async (request, reply) => {
    const empresaId = empresaDe(request)
    if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    const [total, ultimo] = await Promise.all([
      prisma.ibptNcm.count({ where: { empresaId } }),
      prisma.ibptNcm.findFirst({ where: { empresaId }, orderBy: { atualizadoEm: 'desc' }, select: { versao: true, vigenciaFim: true, fonte: true, atualizadoEm: true } }),
    ])
    return { total, versao: ultimo?.versao ?? null, vigenciaFim: ultimo?.vigenciaFim ?? null, fonte: ultimo?.fonte ?? null, atualizadoEm: ultimo?.atualizadoEm ?? null }
  })

  app.post('/ibpt/importar', { bodyLimit: 40 * 1024 * 1024 }, async (request, reply) => {
    try {
      const empresaId = empresaDe(request)
      if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      const { conteudo } = z.object({ conteudo: z.string().min(10) }).parse(request.body ?? {})
      const { linhas, ignoradas } = lerCsvIbpt(conteudo)
      if (linhas.length === 0) return reply.status(400).send({ message: 'Nenhuma linha de NCM no arquivo. Use o CSV da tabela do IBPT da UF da empresa.' })
      const LOTE = 500
      for (let i = 0; i < linhas.length; i += LOTE) {
        await prisma.$transaction(
          linhas.slice(i, i + LOTE).map((l) =>
            prisma.ibptNcm.upsert({
              where: { empresaId_ncm_ex: { empresaId, ncm: l.ncm, ex: l.ex } },
              create: { empresaId, ...l },
              update: { ...l, atualizadoEm: new Date() },
            }),
          ),
        )
      }
      return { importadas: linhas.length, ignoradas, versao: linhas[0].versao, vigenciaFim: linhas[0].vigenciaFim }
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  /** Simula a tributação de um produto para um cliente (ou UF + perfis) nesta natureza. Não grava. */
  app.post('/natureza-operacao/:id/simular', async (request, reply) => {
    try {
      const empresaId = empresaDe(request)
      if (!empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      const { id } = idParamsSchema.parse(request.params)
      const body = simularBodySchema.parse(request.body ?? {})
      const carregada = await carregarNaturezaFiscal(empresaId, id)
      if (!carregada) return reply.status(422).send({ message: 'Ligue o cenário fiscal da natureza para simular.' })
      const empresa = await prisma.empresa.findFirst({ where: { id: empresaId }, select: { uf: true } })
      const produto = body.produtoId
        ? await prisma.produto.findFirst({
            where: { id: body.produtoId, empresaId },
            select: { id: true, ncm: true, cest: true, origemProd: true, aliqIPI: true, ipiCst: true, ipiEnquadramento: true, cBenef: true },
          })
        : null
      if (body.produtoId && !produto) return reply.status(404).send({ message: 'Produto não encontrado' })
      const cliente = body.clienteId
        ? await prisma.cliente.findFirst({
            where: { id: body.clienteId, empresaId },
            select: { uf: true, inscEstadual: true, indicadorIe: true, optanteSimples: true, inscricaoSuframa: true, exterior: true, aliquotaIcms: true },
          })
        : null
      if (body.clienteId && !cliente) return reply.status(404).send({ message: 'Cliente não encontrado' })
      const ncm = (produto?.ncm ?? body.ncm ?? '').replace(/\D/g, '')
      const ncmCad = ncm ? await prisma.ncm.findFirst({ where: { codigo: ncm }, select: { aliqIPI: true } }) : null
      const uf = cliente?.exterior ? 'EX' : (cliente?.uf ?? body.ufDestino ?? empresa?.uf ?? '')
      const crt = await crtDaEmpresa(empresaId)
      const r = resolverCenario({
        natureza: carregada.natureza,
        excecoes: carregada.excecoes,
        produto: {
          id: produto?.id ?? null,
          ncm,
          cest: produto?.cest ?? null,
          origem: produto?.origemProd ?? 0,
          ipiAliquota: Number(produto?.aliqIPI ?? 0) > 0 ? Number(produto?.aliqIPI) : null,
          ipiCst: produto?.ipiCst ?? null,
          ipiEnquadramento: produto?.ipiEnquadramento ?? null,
          cBenef: produto?.cBenef ?? null,
        },
        destinatario: {
          uf,
          perfis: cliente ? perfisDoDestinatario({ ...cliente, uf }) : ((body.perfis as PerfilDestinatario[] | undefined) ?? ['CONTRIBUINTE']),
          aliquotaIcmsPropria: cliente?.aliquotaIcms != null ? Number(cliente.aliquotaIcms) : null,
        },
        ufOrigem: empresa?.uf ?? '',
        regime: crt === 3 ? RegimeTributario.NORMAL : crt === 2 ? RegimeTributario.SIMPLES_NACIONAL_EXCESSO : RegimeTributario.SIMPLES_NACIONAL,
        ipiAliquotaNcm: ncmCad?.aliqIPI != null ? Number(ncmCad.aliqIPI) : null,
      })
      return r
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // GET /natureza-operacao/:id/regras — Regras tributárias vinculadas
  // Validates: Requirements 35.2
  // ==========================================================================
  app.get('/natureza-operacao/:id/regras', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId?: string }
      if (!user.empresaId) {
        return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
      }

      const { id } = idParamsSchema.parse(request.params)
      const resultado = await naturezaOperacaoService.buscarRegrasTributariasPorNatureza(id, user.empresaId)

      if (!resultado) {
        return reply.status(404).send({ message: 'Natureza de Operação não encontrada' })
      }

      return resultado
    } catch (err: any) {
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Parâmetros inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })
}
