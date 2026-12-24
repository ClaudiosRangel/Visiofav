/**
 * Cadastro de matrizes/facas de corte e vinco (prefixo /api/orcamento-grafico/matrizes-faca).
 * - GET  /         busca para o campo "Nº da matriz" (código ou descrição) e para a tela do cadastro.
 * - POST /importar importa o .docx "Número de Facas - Corte Vinco" (ADMIN ou "Editar cadastros").
 *   Idempotente: cria as novas e atualiza a descrição das existentes (por tipo + código).
 * empresaId EXPLÍCITO em toda consulta (não confiar só no prismaScoped).
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { authenticate } from '../../../middleware/authenticate'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import { lerFacasDoDocx, proximoCodigoMatriz } from './matriz-faca.parser'

/** Cadastrar matriz: quem cria orçamento ou edita cadastros (mesma regra da sigla). */
async function podeCadastrar(user: { id: string; empresaId: string; perfil?: string }) {
  return (
    (await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento')) ||
    (await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarCadastros'))
  )
}

const TIPOS = ['MATRIZ', 'SACOLA', 'PROVA', 'PILOTO'] as const

export async function matrizFacaRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  app.get('/', async (request) => {
    const user = request.user as { empresaId: string }
    const q = z.object({
      busca: z.string().trim().max(100).optional(),
      tipo: z.enum(TIPOS).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(200).default(30),
    }).parse(request.query)
    const where: Record<string, unknown> = { empresaId: user.empresaId, status: true }
    if (q.tipo) where.tipo = q.tipo
    if (q.busca) {
      where.OR = [
        { codigo: { startsWith: q.busca, mode: 'insensitive' } },
        { descricao: { contains: q.busca, mode: 'insensitive' } },
      ]
    }
    const [data, total] = await Promise.all([
      prisma.matrizFaca.findMany({
        where, select: { id: true, tipo: true, codigo: true, descricao: true },
        orderBy: [{ tipo: 'asc' }, { codigo: 'asc' }], skip: (q.page - 1) * q.limit, take: q.limit,
      }),
      prisma.matrizFaca.count({ where }),
    ])
    return { data, total, page: q.page, totalPages: Math.max(1, Math.ceil(total / q.limit)) }
  })

  // Sugestão de código para uma matriz nova do tipo (continua a numeração do tipo).
  app.get('/proximo-codigo', async (request) => {
    const user = request.user as { empresaId: string }
    const { tipo } = z.object({ tipo: z.enum(TIPOS).default('MATRIZ') }).parse(request.query)
    const linhas = await prisma.matrizFaca.findMany({ where: { empresaId: user.empresaId, tipo }, select: { codigo: true } })
    return { codigo: proximoCodigoMatriz(tipo, linhas.map((l) => l.codigo)) }
  })

  // Cadastro de uma matriz nova (usado pelo "+" do campo Nº da matriz).
  app.post('/', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await podeCadastrar(user))) {
      return reply.status(403).send({ message: 'Sem permissão para cadastrar matriz.', code: 'PERMISSAO_NEGADA' })
    }
    const parsed = z.object({
      tipo: z.enum(TIPOS).default('MATRIZ'),
      codigo: z.string().trim().min(1, 'Informe o código da matriz').max(20),
      descricao: z.string().trim().max(300).optional().nullable(),
    }).safeParse(request.body)
    if (!parsed.success) return reply.status(400).send({ message: parsed.error.errors[0]?.message ?? 'Dados inválidos' })
    const { tipo, descricao } = parsed.data
    const codigo = parsed.data.codigo.toUpperCase()
    const existe = await prisma.matrizFaca.findFirst({ where: { empresaId: user.empresaId, tipo, codigo }, select: { id: true } })
    if (existe) return reply.status(409).send({ message: `Já existe a matriz ${codigo} neste tipo.`, code: 'MATRIZ_DUPLICADA' })
    try {
      const criada = await prisma.matrizFaca.create({
        data: { empresaId: user.empresaId, tipo, codigo, descricao: descricao || null },
        select: { id: true, tipo: true, codigo: true, descricao: true },
      })
      return reply.status(201).send(criada)
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') {
        return reply.status(409).send({ message: `Já existe a matriz ${codigo} neste tipo.`, code: 'MATRIZ_DUPLICADA' })
      }
      throw e
    }
  })

  app.post('/importar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarCadastros'))) {
      return reply.status(403).send({ message: 'Sem permissão para importar matrizes.', code: 'PERMISSAO_NEGADA' })
    }
    const file = await request.file()
    if (!file) return reply.status(400).send({ message: 'Envie o arquivo .docx.' })
    if (!file.filename.toLowerCase().endsWith('.docx')) {
      return reply.status(400).send({ message: 'Formato inválido. Envie o documento do Word (.docx).' })
    }
    let facas
    try {
      facas = lerFacasDoDocx(await file.toBuffer())
    } catch (e) {
      return reply.status(400).send({ message: (e as Error).message })
    }
    if (facas.length === 0) return reply.status(400).send({ message: 'Nenhuma matriz reconhecida no documento.' })

    const existentes = await prisma.matrizFaca.findMany({
      where: { empresaId: user.empresaId }, select: { id: true, tipo: true, codigo: true, descricao: true },
    })
    const porChave = new Map(existentes.map((e) => [`${e.tipo}|${e.codigo}`, e]))
    const novas = facas.filter((f) => !porChave.has(`${f.tipo}|${f.codigo}`))
    const alterar = facas.filter((f) => {
      const e = porChave.get(`${f.tipo}|${f.codigo}`)
      return e && (e.descricao ?? null) !== f.descricao
    })
    if (novas.length) {
      await prisma.matrizFaca.createMany({
        data: novas.map((f) => ({ empresaId: user.empresaId, ...f })), skipDuplicates: true,
      })
    }
    for (const f of alterar) {
      await prisma.matrizFaca.update({ where: { id: porChave.get(`${f.tipo}|${f.codigo}`)!.id }, data: { descricao: f.descricao } })
    }
    const porTipo = Object.fromEntries(TIPOS.map((t) => [t, facas.filter((f) => f.tipo === t).length]))
    return { lidas: facas.length, criadas: novas.length, atualizadas: alterar.length, porTipo }
  })
}
