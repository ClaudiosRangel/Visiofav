/**
 * GET/PUT /api/fiscal/reforma-tributaria/configuracao — enquadramento da empresa e regras da Reforma
 * Tributária (IBS/CBS). Isolamento pelo empresaId da sessão. Alterar exige ADMIN/SUPER_ADMIN.
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { ALIQUOTAS_PADRAO, crtDoEnquadramento, ENQUADRAMENTOS, ROTULO_ENQUADRAMENTO } from './reforma-tributaria'
import { carregarConfigReforma, ConfigReformaError, salvarConfigReforma } from './reforma-tributaria-config.service'

const aliquotaSchema = z.object({
  cbs: z.number().min(0).max(100).optional(),
  ibsUf: z.number().min(0).max(100).optional(),
  ibsMun: z.number().min(0).max(100).optional(),
})

const bodySchema = z.object({
  enquadramento: z.enum(ENQUADRAMENTOS as unknown as [string, ...string[]]).optional(),
  simplesRegular: z.boolean().optional(),
  informarEm2026: z.boolean().optional(),
  cteCst: z.string().regex(/^\d{3}$/, 'CST com 3 dígitos').optional(),
  cteCClassTrib: z.string().regex(/^\d{6}$/, 'Classificação com 6 dígitos').optional(),
  nfeCst: z.string().regex(/^\d{3}$/, 'CST com 3 dígitos').optional(),
  nfeCClassTrib: z.string().regex(/^\d{6}$/, 'Classificação com 6 dígitos').optional(),
  baseExcluiIcms: z.boolean().optional(),
  baseExcluiPisCofins: z.boolean().optional(),
  pisCofinsPerc: z.number().min(0).max(100).optional(),
  aliquotas: z.record(z.string().regex(/^20\d{2}$/), aliquotaSchema).nullable().optional(),
  cBenefPorCst: z.record(z.string().regex(/^\d{1,2}$/), z.string().max(10)).nullable().optional(),
})

function resposta(cfg: Awaited<ReturnType<typeof carregarConfigReforma>>) {
  return {
    ...cfg,
    crt: crtDoEnquadramento(cfg.enquadramento),
    aliquotasPadrao: ALIQUOTAS_PADRAO,
    enquadramentos: ENQUADRAMENTOS.map((e) => ({ value: e, label: ROTULO_ENQUADRAMENTO[e], crt: crtDoEnquadramento(e) })),
  }
}

export async function reformaTributariaRoutes(app: FastifyInstance) {
  app.get('/configuracao', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    return resposta(await carregarConfigReforma(user.empresaId))
  })

  app.put('/configuracao', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const usuario = await prisma.usuario.findUnique({ where: { id: user.id }, select: { perfil: true } })
    if (!usuario || !['ADMIN', 'SUPER_ADMIN'].includes(usuario.perfil)) {
      return reply.status(403).send({ message: 'Somente administradores alteram a configuração tributária' })
    }
    const parsed = bodySchema.safeParse(request.body)
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.') || 'campo'}: ${i.message}`).join('; ')
      return reply.status(400).send({ message: `Dados inválidos — ${msg}` })
    }
    try {
      return resposta(await salvarConfigReforma(user.empresaId, parsed.data as never))
    } catch (err) {
      if (err instanceof ConfigReformaError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })
}
