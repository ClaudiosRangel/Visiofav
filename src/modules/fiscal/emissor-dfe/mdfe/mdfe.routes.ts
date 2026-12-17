/**
 * Rotas do MDF-e 3.00 (prefixo efetivo /api/fiscal). Autenticação vem do
 * plugin fiscal. Multi-tenant: `user.empresaId` explícito em todos os services.
 *
 * Manifesto:   GET /mdfe · GET /mdfe/:id · POST /mdfe/previa · POST /mdfe/emitir
 *              POST /mdfe/:id/reenviar · GET /mdfe/notas-disponiveis
 * Eventos:     POST /mdfe/:id/encerrar · /cancelar · /condutor · /incluir-nfe · /pagamento
 * Consultas:   GET /mdfe/:id/consultar · GET /mdfe/nao-encerrados · GET /mdfe/status-servico
 * Arquivos:    GET /mdfe/:id/damdfe (PDF) · GET /mdfe/:id/xml
 * Cadastros:   /mdfe/veiculos · /mdfe/motoristas (CRUD)
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../../lib/prisma'
import {
  ErroMdfe,
  emitirMdfe,
  previaMdfe,
  reenviarMdfe,
  encerrarMdfe,
  cancelarMdfe,
  incluirCondutorMdfe,
  incluirNfeMdfe,
  registrarPagamentoOperacao,
  consultarSituacaoMdfe,
  consultarNaoEncerrados,
  statusServicoMdfe,
  listarMdfe,
  notasDisponiveisParaMdfe,
  prontidaoMdfe,
} from './mdfe-v3.service'

const idParams = z.object({ id: z.string().uuid() })
const uf = z.string().length(2).regex(/^[A-Z]{2}$/)
const doc = z.string().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length === 11 || v.length === 14, 'CPF/CNPJ inválido')

const pagamentoSchema = z.object({
  nome: z.string().max(60).optional(),
  cpfCnpj: doc,
  componentes: z.array(z.object({ tipo: z.string().regex(/^\d{2}$/), valor: z.number().positive(), descricao: z.string().max(60).optional() })).min(1),
  valorContrato: z.number().positive(),
  indPag: z.union([z.literal(0), z.literal(1)]),
  valorAdiantamento: z.number().nonnegative().optional(),
  parcelas: z.array(z.object({ numero: z.string().max(3), vencimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), valor: z.number().positive() })).optional(),
  banco: z.object({ codigoBanco: z.string().max(5).optional(), agencia: z.string().max(10).optional(), cnpjIpef: z.string().optional(), pix: z.string().max(60).optional() }).optional(),
  altoDesempenho: z.boolean().optional(),
})

const entradaSchema = z.object({
  documentoFiscalIds: z.array(z.string().uuid()).optional(),
  chavesAvulsas: z.array(z.object({
    chave: z.string().regex(/^\d{44}$/),
    tipo: z.enum(['NFE', 'CTE']),
    codigoMunicipio: z.string().regex(/^\d{7}$/),
    municipio: z.string().min(1).max(60),
    uf,
  })).optional(),
  tpEmit: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  tpTransp: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  veiculoId: z.string().uuid(),
  reboqueIds: z.array(z.string().uuid()).max(3).optional(),
  motoristaIds: z.array(z.string().uuid()).min(1).max(10),
  ufsPercurso: z.array(uf).max(25).optional(),
  dataInicioViagem: z.string().optional(),
  ciot: z.array(z.object({ ciot: z.string().regex(/^\d{12}$/, 'CIOT tem 12 dígitos'), cpfCnpj: doc })).optional(),
  valePedagio: z.array(z.object({
    cnpjFornecedor: z.string().regex(/^\d{14}$/), cpfCnpjPagador: z.string().optional(), numeroCompra: z.string().min(1).max(20),
    valor: z.number().nonnegative(), tipo: z.string().regex(/^\d{2}$/).optional(),
  })).optional(),
  contratantes: z.array(z.object({ nome: z.string().max(60).optional(), cpfCnpj: doc })).optional(),
  pagamentos: z.array(pagamentoSchema).optional(),
  seguros: z.array(z.object({
    responsavel: z.union([z.literal(1), z.literal(2)]),
    cpfCnpjResponsavel: z.string().optional(),
    seguradora: z.object({ nome: z.string().min(1).max(30), cnpj: z.string().regex(/^\d{14}$/) }).optional(),
    apolice: z.string().max(20).optional(),
    averbacoes: z.array(z.string().max(40)).optional(),
  })).optional(),
  produto: z.object({
    tpCarga: z.string().regex(/^\d{2}$/).optional(),
    descricao: z.string().max(120).optional(),
    ncm: z.string().regex(/^\d{8}$/).optional(),
    ean: z.string().optional(),
  }).optional(),
  valorCarga: z.number().positive().optional(),
  pesoCargaKg: z.number().positive().optional(),
  lacres: z.array(z.string().max(60)).optional(),
  infCpl: z.string().max(5000).optional(),
  autorizadosXml: z.array(z.string()).optional(),
})

const veiculoSchema = z.object({
  placa: z.string().transform((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '')).refine((v) => /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(v), 'Placa inválida'),
  descricao: z.string().max(120).optional().nullable(),
  renavam: z.string().regex(/^\d{9,11}$/).optional().nullable(),
  tara: z.number().int().positive(),
  capacidadeKg: z.number().int().nonnegative().optional().nullable(),
  capacidadeM3: z.number().int().nonnegative().optional().nullable(),
  tipoRodado: z.string().regex(/^0[1-6]$/).default('02'),
  tipoCarroceria: z.string().regex(/^0[0-5]$/).default('02'),
  uf,
  reboque: z.boolean().default(false),
  proprio: z.boolean().default(true),
  propCpfCnpj: z.string().optional().nullable(),
  propNome: z.string().max(120).optional().nullable(),
  propRntrc: z.string().max(20).optional().nullable(),
  propIe: z.string().max(20).optional().nullable(),
  propUf: z.string().length(2).optional().nullable(),
  propTipo: z.number().int().min(0).max(2).optional().nullable(),
  status: z.boolean().optional(),
})

const motoristaSchema = z.object({
  nome: z.string().min(2).max(60),
  cpf: z.string().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length === 11, 'CPF deve ter 11 dígitos'),
  cnh: z.string().max(20).optional().nullable(),
  validadeCnh: z.string().optional().nullable(),
  telefone: z.string().max(20).optional().nullable(),
  status: z.boolean().optional(),
})

function tratar(reply: any, err: any) {
  if (err instanceof ErroMdfe) return reply.status(err.status).send({ message: err.message, detalhes: err.detalhes })
  if (err?.name === 'ZodError') {
    const msg = err.issues.map((i: any) => `${i.path.join('.')}: ${i.message}`).join('; ')
    return reply.status(400).send({ message: `Dados inválidos — ${msg}`, issues: err.issues })
  }
  if (err?.codigo && err?.message) return reply.status(422).send({ message: err.message, codigo: err.codigo })
  if (err?.code === 'P2002') return reply.status(409).send({ message: 'Já existe um cadastro com esta placa/CPF' })
  return reply.status(500).send({ message: err?.message || 'Erro interno no MDF-e' })
}

export async function mdfeRoutes(app: FastifyInstance) {
  // ---- Cadastros: veículos ----
  app.get('/mdfe/veiculos', async (request) => {
    const user = request.user as { empresaId: string }
    return prisma.veiculoTransporte.findMany({ where: { empresaId: user.empresaId }, orderBy: [{ status: 'desc' }, { placa: 'asc' }] })
  })
  app.post('/mdfe/veiculos', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const b = veiculoSchema.parse(request.body)
      return reply.status(201).send(await prisma.veiculoTransporte.create({ data: { ...b, empresaId: user.empresaId, propCpfCnpj: b.propCpfCnpj?.replace(/\D/g, '') || null } }))
    } catch (e) { return tratar(reply, e) }
  })
  app.put('/mdfe/veiculos/:id', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = veiculoSchema.parse(request.body)
      const r = await prisma.veiculoTransporte.updateMany({ where: { id, empresaId: user.empresaId }, data: { ...b, propCpfCnpj: b.propCpfCnpj?.replace(/\D/g, '') || null } })
      if (!r.count) return reply.status(404).send({ message: 'Veículo não encontrado' })
      return prisma.veiculoTransporte.findFirst({ where: { id, empresaId: user.empresaId } })
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Cadastros: motoristas ----
  app.get('/mdfe/motoristas', async (request) => {
    const user = request.user as { empresaId: string }
    return prisma.motoristaTransporte.findMany({ where: { empresaId: user.empresaId }, orderBy: [{ status: 'desc' }, { nome: 'asc' }] })
  })
  app.post('/mdfe/motoristas', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const b = motoristaSchema.parse(request.body)
      return reply.status(201).send(await prisma.motoristaTransporte.create({
        data: { ...b, empresaId: user.empresaId, validadeCnh: b.validadeCnh ? new Date(b.validadeCnh) : null },
      }))
    } catch (e) { return tratar(reply, e) }
  })
  app.put('/mdfe/motoristas/:id', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = motoristaSchema.parse(request.body)
      const r = await prisma.motoristaTransporte.updateMany({
        where: { id, empresaId: user.empresaId },
        data: { ...b, validadeCnh: b.validadeCnh ? new Date(b.validadeCnh) : null },
      })
      if (!r.count) return reply.status(404).send({ message: 'Motorista não encontrado' })
      return prisma.motoristaTransporte.findFirst({ where: { id, empresaId: user.empresaId } })
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Listagem / notas ----
  app.get('/mdfe', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const q = z.object({
        status: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }).parse(request.query)
      return await listarMdfe(user.empresaId, q)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/mdfe/notas-disponiveis', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const q = z.object({ dias: z.coerce.number().int().min(1).max(90).default(15) }).parse(request.query)
      return await notasDisponiveisParaMdfe(user.empresaId, q.dias)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/mdfe/nao-encerrados', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      return await consultarNaoEncerrados(user.empresaId)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/mdfe/prontidao', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      return await prontidaoMdfe(user.empresaId)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/mdfe/status-servico', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      return await statusServicoMdfe(user.empresaId)
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Emissão ----
  app.post('/mdfe/previa', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      return await previaMdfe(user.empresaId, entradaSchema.parse(request.body))
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/mdfe/emitir', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId: string }
      const r = await emitirMdfe(user.empresaId, user.id, entradaSchema.parse(request.body))
      return reply.status(r.sucesso ? 201 : 422).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/mdfe/:id/reenviar', async (request, reply) => {
    try {
      const user = request.user as { id: string; empresaId: string }
      const { id } = idParams.parse(request.params)
      const r = await reenviarMdfe(user.empresaId, user.id, id)
      return reply.status(r.sucesso ? 201 : 422).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Eventos ----
  app.post('/mdfe/:id/encerrar', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = z.object({
        uf: uf.optional(),
        codigoMunicipio: z.string().regex(/^\d{7}$/).optional(),
        data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }).parse(request.body ?? {})
      const r = await encerrarMdfe(user.empresaId, id, { uf: b.uf, codigoMunicipio: b.codigoMunicipio, data: b.data ? new Date(`${b.data}T15:00:00.000Z`) : undefined })
      return reply.status(r.sucesso ? 200 : 422).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/mdfe/:id/cancelar', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = z.object({ justificativa: z.string().min(15).max(255) }).parse(request.body)
      const r = await cancelarMdfe(user.empresaId, id, b.justificativa)
      return reply.status(r.sucesso ? 200 : 422).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/mdfe/:id/condutor', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = z.object({ motoristaId: z.string().uuid() }).parse(request.body)
      const r = await incluirCondutorMdfe(user.empresaId, id, b.motoristaId)
      return reply.status(r.sucesso ? 200 : 422).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/mdfe/:id/incluir-nfe', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = z.object({ documentoFiscalIds: z.array(z.string().uuid()).min(1) }).parse(request.body)
      const r = await incluirNfeMdfe(user.empresaId, id, b.documentoFiscalIds)
      return reply.status(r.sucesso ? 200 : 422).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  app.post('/mdfe/:id/pagamento', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const b = z.object({ qtdViagens: z.number().int().min(1), numeroViagem: z.number().int().min(1), pagamentos: z.array(pagamentoSchema).min(1) }).parse(request.body)
      const r = await registrarPagamentoOperacao(user.empresaId, id, b)
      return reply.status(r.sucesso ? 200 : 422).send(r)
    } catch (e) { return tratar(reply, e) }
  })

  // ---- Consulta / arquivos / detalhe ----
  app.get('/mdfe/:id/consultar', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      return await consultarSituacaoMdfe(user.empresaId, id)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/mdfe/:id/xml', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id } = idParams.parse(request.params)
    const d = await prisma.documentoFiscal.findFirst({ where: { id, empresaId: user.empresaId, tipo: 'MDFE' }, select: { xmlAutorizado: true, xmlEnviado: true, chaveAcesso: true } })
    if (!d) return reply.status(404).send({ message: 'MDF-e não encontrado' })
    reply.header('Content-Type', 'application/xml; charset=utf-8')
    reply.header('Content-Disposition', `attachment; filename="${d.chaveAcesso ?? id}-mdfe.xml"`)
    return d.xmlAutorizado ?? d.xmlEnviado ?? ''
  })

  app.get('/mdfe/:id/damdfe', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { id } = idParams.parse(request.params)
      const d = await prisma.documentoFiscal.findFirst({ where: { id, empresaId: user.empresaId, tipo: 'MDFE' } })
      if (!d) return reply.status(404).send({ message: 'MDF-e não encontrado' })
      if (!['AUTORIZADO', 'ENCERRADO', 'CANCELADO'].includes(d.status)) return reply.status(409).send({ message: 'DAMDFE só para MDF-e autorizado' })
      if (!d.xmlAutorizado && !d.xmlEnviado) return reply.status(409).send({ message: 'MDF-e sem XML gravado; use "Consultar na SEFAZ" e tente de novo' })
      const { gerarDamdfePdf } = await import('./mdfe-damdfe')
      const pdf = await gerarDamdfePdf(d as any)
      reply.header('Content-Type', 'application/pdf')
      reply.header('Content-Disposition', `inline; filename="DAMDFE-${d.numero}.pdf"`)
      return reply.send(pdf)
    } catch (e) { return tratar(reply, e) }
  })

  app.get('/mdfe/:id', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id } = idParams.parse(request.params)
    const d = await prisma.documentoFiscal.findFirst({
      where: { id, empresaId: user.empresaId, tipo: 'MDFE' },
      select: { id: true, numero: true, serie: true, chaveAcesso: true, status: true, dataEmissao: true, dataAutorizacao: true, protocolo: true, valorTotal: true, ambiente: true, codigoRejeicao: true, motivoRejeicao: true, eventos: { orderBy: { dataEvento: 'asc' }, select: { tipoEvento: true, sequencia: true, dataEvento: true, protocolo: true, status: true } } },
    })
    if (!d) return reply.status(404).send({ message: 'MDF-e não encontrado' })
    const m = await prisma.manifestoMdfe.findFirst({ where: { documentoFiscalId: id, empresaId: user.empresaId } })
    return { ...d, valorTotal: Number(d.valorTotal), manifesto: m }
  })
}
