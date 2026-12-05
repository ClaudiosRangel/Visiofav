import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'

const vazio = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v)
const texto = (max: number) => z.preprocess(vazio, z.string().trim().max(max).nullable().optional())

const camposSchema = z.object({
  razaoSocial: z.string().trim().min(1, 'Informe a razão social').max(200),
  nomeFantasia: texto(200),
  cnpj: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\D/g, '') : v), z.string().max(20).optional()),
  inscEstadual: texto(20),
  logradouro: texto(200),
  numero: texto(20),
  cidade: texto(100),
  uf: z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim().toUpperCase()) : v), z.string().length(2).nullable().optional()),
  cep: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\D/g, '') || null : v), z.string().max(10).nullable().optional()),
  telefone: texto(20),
  status: z.boolean().optional(),
})

export async function transportadoraRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  app.get('/', async (request) => {
    const user = request.user as { id: string; empresaId?: string }
    const q = z.object({
      page: z.coerce.number().default(1),
      limit: z.coerce.number().default(20),
      search: z.string().optional(),
      busca: z.string().optional(),
      status: z.string().optional(),
    }).parse(request.query)
    const where: any = { empresaId: user.empresaId ?? '__sem_empresa__' }
    const termo = (q.search || q.busca || '').trim()
    if (termo) {
      where.OR = [
        { razaoSocial: { contains: termo, mode: 'insensitive' } },
        { nomeFantasia: { contains: termo, mode: 'insensitive' } },
        { cnpj: { contains: termo.replace(/\D/g, '') || termo } },
      ]
    }
    if (q.status) where.status = q.status === 'true'
    const [data, total] = await Promise.all([
      prisma.transportadora.findMany({ where, skip: (q.page - 1) * q.limit, take: q.limit, orderBy: { razaoSocial: 'asc' } }),
      prisma.transportadora.count({ where }),
    ])
    return { data, total, page: q.page, limit: q.limit, totalPages: Math.ceil(total / q.limit) }
  })

  app.post('/', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const data = camposSchema.parse(request.body)
    if (!data.cnpj) return reply.status(400).send({ message: 'Informe o CNPJ da transportadora' })
    const existe = await prisma.transportadora.findFirst({ where: { empresaId: user.empresaId, cnpj: data.cnpj }, select: { id: true } })
    if (existe) return reply.status(409).send({ message: 'Já existe uma transportadora com este CNPJ' })
    return reply.status(201).send(await prisma.transportadora.create({ data: { ...data, cnpj: data.cnpj, empresaId: user.empresaId } }))
  })

  app.put('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const data = camposSchema.partial().parse(request.body)
    const atual = await prisma.transportadora.findFirst({ where: { id, empresaId: user.empresaId ?? '__sem_empresa__' }, select: { id: true } })
    if (!atual) return reply.status(404).send({ message: 'Transportadora não encontrada' })
    if (data.cnpj === '') delete data.cnpj
    return prisma.transportadora.update({ where: { id }, data })
  })

  app.delete('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const atual = await prisma.transportadora.findFirst({ where: { id, empresaId: user.empresaId ?? '__sem_empresa__' }, select: { id: true } })
    if (!atual) return reply.status(404).send({ message: 'Transportadora não encontrada' })
    const usada = await prisma.pedidoVenda.count({ where: { transportadoraId: id } })
    if (usada > 0) return reply.status(409).send({ message: 'Transportadora usada em pedidos: inative em vez de excluir' })
    await prisma.transportadora.delete({ where: { id } })
    return reply.status(204).send()
  })
}
