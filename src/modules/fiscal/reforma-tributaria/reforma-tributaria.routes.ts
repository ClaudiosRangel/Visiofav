/**
 * GET/PUT /api/fiscal/reforma-tributaria/configuracao — enquadramento da empresa e regras da Reforma
 * Tributária (IBS/CBS). Isolamento pelo empresaId da sessão. Alterar exige ADMIN/SUPER_ADMIN.
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { ALIQUOTAS_PADRAO, crtDoEnquadramento, ENQUADRAMENTOS, ROTULO_ENQUADRAMENTO } from './reforma-tributaria'
import { carregarConfigReforma, ConfigReformaError, salvarConfigReforma } from './reforma-tributaria-config.service'
import {
  CreditoIbsCbsError,
  liberarCreditosDaNota,
  listarCreditos,
  listarPendentesDeLiberacao,
  marcarSemDireito,
  reverterLiberacao,
  sincronizarCreditos,
} from './creditos-ibs-cbs.service'
import { MODOS_LIBERACAO } from './creditos-ibs-cbs'
import { ConferenciaFiscoError } from './conferencia-fisco'
import { resumoNaoPago } from './nao-pago'
import { NotaAjusteError, TIPOS_NOTA_CREDITO, TIPOS_NOTA_DEBITO } from './nota-ajuste-ibs-cbs'
import { emitirNotaAjuste } from './nota-ajuste-ibs-cbs.service'
import { reaplicarReformaNosOrcamentosAbertos } from '../../orcamento-grafico/reforma-tributaria-orcamento.service'
import { conferenciaFisco, importarArquivoFisco } from './conferencia-fisco.service'
import {
  atualizarSolicitacoes,
  listarSolicitacoes,
  ReceitaApiError,
  removerCredencial,
  salvarCredencial,
  solicitarNaReceita,
  statusCredencial,
  testarCredencial,
} from './receita-api.service'
import { ApuracaoError } from './apuracao-ibs-cbs'
import {
  fecharApuracao,
  listarApuracoes,
  obterApuracao,
  reabrirApuracao,
  saldoPisCofinsTransicao,
  salvarSaldoPisCofins,
} from './apuracao-ibs-cbs.service'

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
  orcAplicar: z.boolean().optional(),
  orcAno: z.number().int().min(2026).max(2040).nullable().optional(),
  orcRemoverPisCofins: z.boolean().optional(),
  orcCreditoMateriais: z.boolean().optional(),
  orcIcmsPerc: z.number().min(0).max(100).optional(),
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
  // ── Créditos de IBS/CBS nas compras (Fase 5.1) ─────────────────────────────
  app.get('/creditos', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const q = z
      .object({
        competencia: z.string().regex(/^\d{4}-\d{2}$/, 'Competência no formato AAAA-MM'),
        status: z.enum(['INFORMATIVO', 'A_CONFIRMAR', 'LIBERADO', 'SEM_DESTAQUE', 'SEM_DIREITO']).optional(),
        emitenteCnpj: z.string().max(18).optional(),
      })
      .safeParse(request.query)
    if (!q.success) return reply.status(400).send({ message: q.error.issues.map((i) => i.message).join('; ') })
    try {
      // Antes de listar, registra os créditos das notas de compra que ainda não foram lidas.
      const sinc = await sincronizarCreditos(user.empresaId)
      return { ...(await listarCreditos(user.empresaId, q.data)), sincronizacao: sinc }
    } catch (err) {
      if (err instanceof CreditoIbsCbsError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  app.patch('/creditos/:id', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const b = z.object({ semDireito: z.boolean(), motivo: z.string().max(200).nullable().optional() }).safeParse(request.body)
    if (!b.success) return reply.status(400).send({ message: 'Dados inválidos' })
    try {
      return await marcarSemDireito(user.empresaId, id, b.data.semDireito, b.data.motivo)
    } catch (err) {
      if (err instanceof CreditoIbsCbsError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  // ── Liberação do crédito pela extinção do débito do fornecedor (Fase 5.3) ──
  app.get('/creditos/pendentes-liberacao', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    return listarPendentesDeLiberacao(user.empresaId)
  })

  app.post('/creditos/nota/:chave/liberar', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const { chave } = z.object({ chave: z.string().regex(/^\d{44}$/) }).parse(request.params)
    const b = z
      .object({
        modo: z.enum(MODOS_LIBERACAO),
        dataExtincao: z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'Data no formato AAAA-MM-DD'),
        referencia: z.string().max(100).nullable().optional(),
        contaPagarId: z.string().uuid().nullable().optional(),
      })
      .safeParse(request.body)
    if (!b.success) return reply.status(400).send({ message: b.error.issues.map((i) => i.message).join('; ') })
    try {
      // Data sem hora = meio-dia de Brasília, para não cair na competência anterior.
      const data = /T/.test(b.data.dataExtincao) ? new Date(b.data.dataExtincao) : new Date(`${b.data.dataExtincao}T12:00:00-03:00`)
      return await liberarCreditosDaNota(user.empresaId, chave, { ...b.data, dataExtincao: data })
    } catch (err) {
      if (err instanceof CreditoIbsCbsError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  app.post('/creditos/nota/:chave/reverter', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const { chave } = z.object({ chave: z.string().regex(/^\d{44}$/) }).parse(request.params)
    try {
      return await reverterLiberacao(user.empresaId, chave)
    } catch (err) {
      if (err instanceof CreditoIbsCbsError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  // ── Conferência com a apuração assistida da CBS (Fase 5.4) ──────────────
  app.post('/fisco/importar', { bodyLimit: 30 * 1024 * 1024 }, async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const b = z.object({ conteudo: z.union([z.string().min(2), z.record(z.string(), z.unknown())]) }).safeParse(request.body)
    if (!b.success) return reply.status(400).send({ message: 'Envie o conteúdo do arquivo JSON da Receita' })
    try {
      return await importarArquivoFisco(user.empresaId, b.data.conteudo)
    } catch (err) {
      if (err instanceof ConferenciaFiscoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  const tratarReceita = (err: unknown, reply: any) => {
    if (err instanceof ReceitaApiError || err instanceof ConferenciaFiscoError) return reply.status(err.statusCode).send({ message: err.message })
    throw err
  }

  app.get('/fisco/credencial', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    return statusCredencial(user.empresaId)
  })

  app.put('/fisco/credencial', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    if (!(await exigirAdmin(user.id))) return reply.status(403).send({ message: 'Somente administradores configuram a credencial da Receita' })
    const b = z
      .object({
        clientId: z.string().min(1).max(200),
        secret: z.string().max(500).nullable().optional(),
        urlToken: z.string().max(300).nullable().optional(),
        urlBase: z.string().max(300).nullable().optional(),
      })
      .safeParse(request.body)
    if (!b.success) return reply.status(400).send({ message: 'Dados inválidos' })
    try {
      return await salvarCredencial(user.empresaId, b.data)
    } catch (err) {
      return tratarReceita(err, reply)
    }
  })

  app.delete('/fisco/credencial', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    if (!(await exigirAdmin(user.id))) return reply.status(403).send({ message: 'Somente administradores removem a credencial da Receita' })
    return removerCredencial(user.empresaId)
  })

  app.post('/fisco/credencial/testar', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    try {
      return await testarCredencial(user.empresaId)
    } catch (err) {
      return tratarReceita(err, reply)
    }
  })

  app.get('/fisco/solicitacoes', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    return listarSolicitacoes(user.empresaId)
  })

  app.post('/fisco/solicitar', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const b = z.object({ tipos: z.array(z.enum(['DEBITO', 'CREDITO'])).min(1).optional() }).safeParse(request.body ?? {})
    if (!b.success) return reply.status(400).send({ message: 'Dados inválidos' })
    try {
      return { resultado: await solicitarNaReceita(user.empresaId, user.id, b.data.tipos) }
    } catch (err) {
      return tratarReceita(err, reply)
    }
  })

  app.post('/fisco/atualizar', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    try {
      return await atualizarSolicitacoes(user.empresaId)
    } catch (err) {
      return tratarReceita(err, reply)
    }
  })

  app.get('/conferencia/:competencia', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const { competencia } = z.object({ competencia: z.string() }).parse(request.params)
    try {
      return await conferenciaFisco(user.empresaId, competencia)
    } catch (err) {
      if (err instanceof ConferenciaFiscoError || err instanceof ApuracaoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  // ── Apuração assistida: o que não foi pago (saldo devedor, notas não processadas, crédito retido) ──
  app.get('/nao-pago/:competencia', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const { competencia } = z.object({ competencia: z.string() }).parse(request.params)
    try {
      const c = await conferenciaFisco(user.empresaId, competencia)
      return {
        competencia,
        importadoEm: c.importadoEm,
        ...resumoNaoPago(c.debitos.itens, c.creditos.itens),
        avisos: c.avisos,
      }
    } catch (err) {
      if (err instanceof ConferenciaFiscoError || err instanceof ApuracaoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  // ── Notas de crédito e de débito de IBS/CBS (Fase 5.7, NT 2025.002) ─────
  app.get('/notas-ajuste/tipos', async () => ({ debito: TIPOS_NOTA_DEBITO, credito: TIPOS_NOTA_CREDITO }))

  app.post('/notas-ajuste', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    if (!(await exigirAdmin(user.id))) return reply.status(403).send({ message: 'Somente administradores emitem nota de crédito/débito' })
    const b = z
      .object({
        documentoFiscalId: z.string().uuid(),
        tipo: z.enum(['CREDITO', 'DEBITO']),
        codigo: z.string().regex(/^\d{2}$/),
        percentual: z.number().gt(0).max(1000),
        cst: z.string().regex(/^\d{3}$/, 'CST com 3 dígitos'),
        cClassTrib: z.string().regex(/^\d{6}$/, 'Classificação com 6 dígitos'),
        itens: z.array(z.number().int().positive()).optional(),
        infAdicionais: z.string().max(2000).optional(),
        previa: z.boolean().optional(),
      })
      .safeParse(request.body)
    if (!b.success) return reply.status(400).send({ message: b.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') })
    try {
      return await emitirNotaAjuste(user.empresaId, b.data)
    } catch (err) {
      if (err instanceof NotaAjusteError) return reply.status(err.statusCode).send({ message: err.message })
      const e = err as { message?: string; codigo?: number }
      if (e?.codigo) return reply.status(422).send({ message: e.message })
      throw err
    }
  })

  // ── Apuração mensal de IBS/CBS (Fase 5.2) ───────────────────────────────
  const tratarApuracao = (err: unknown, reply: any) => {
    if (err instanceof ApuracaoError) return reply.status(err.statusCode).send({ message: err.message })
    throw err
  }
  const exigirAdmin = async (userId: string) => {
    const u = await prisma.usuario.findUnique({ where: { id: userId }, select: { perfil: true } })
    return !!u && ['ADMIN', 'SUPER_ADMIN'].includes(u.perfil)
  }

  // Fase 5.6 — saldo credor de PIS/Cofins até 2026 (EFD-Contribuições de dezembro/2026).
  app.get('/saldo-pis-cofins', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    return saldoPisCofinsTransicao(user.empresaId)
  })

  app.put('/saldo-pis-cofins', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    if (!(await exigirAdmin(user.id))) return reply.status(403).send({ message: 'Somente administradores informam o saldo de PIS/Cofins' })
    const b = z.object({ valor: z.number().min(0).max(1e12), referencia: z.string().max(120).nullable().optional() }).safeParse(request.body)
    if (!b.success) return reply.status(400).send({ message: 'Informe o valor do saldo' })
    try {
      return await salvarSaldoPisCofins(user.empresaId, b.data.valor, b.data.referencia)
    } catch (err) {
      return tratarApuracao(err, reply)
    }
  })

  app.get('/apuracoes', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    return listarApuracoes(user.empresaId)
  })

  app.get('/apuracao/:competencia', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    const { competencia } = z.object({ competencia: z.string() }).parse(request.params)
    const q = z.object({ incluirHomologacao: z.enum(['true', 'false']).optional() }).parse(request.query)
    try {
      return await obterApuracao(user.empresaId, competencia, { incluirHomologacao: q.incluirHomologacao === 'true' })
    } catch (err) {
      return tratarApuracao(err, reply)
    }
  })

  app.post('/apuracao/:competencia/fechar', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    if (!(await exigirAdmin(user.id))) return reply.status(403).send({ message: 'Somente administradores fecham a apuração' })
    const { competencia } = z.object({ competencia: z.string() }).parse(request.params)
    const b = z
      .object({
        ressarcimento: z.object({ ibs: z.number().min(0), cbs: z.number().min(0) }).optional(),
        enquadramento: z.enum(['CONFORMIDADE', 'ART40', 'DEMAIS']).optional(),
        compensacaoPisCofins: z.number().min(0).optional(),
      })
      .safeParse(request.body ?? {})
    if (!b.success) return reply.status(400).send({ message: 'Dados inválidos' })
    try {
      await fecharApuracao(user.empresaId, competencia, user.id, b.data)
      return await obterApuracao(user.empresaId, competencia)
    } catch (err) {
      return tratarApuracao(err, reply)
    }
  })

  app.post('/apuracao/:competencia/reabrir', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
    if (!(await exigirAdmin(user.id))) return reply.status(403).send({ message: 'Somente administradores reabrem a apuração' })
    const { competencia } = z.object({ competencia: z.string() }).parse(request.params)
    try {
      await reabrirApuracao(user.empresaId, competencia)
      return await obterApuracao(user.empresaId, competencia)
    } catch (err) {
      return tratarApuracao(err, reply)
    }
  })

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
      const cfg = await salvarConfigReforma(user.empresaId, parsed.data as never)
      // Mudou algo que afeta o preço: refaz a reforma dos orçamentos em aberto.
      const d = parsed.data as Record<string, unknown>
      const afetaOrcamento = Object.keys(d).some((k) => k.startsWith('orc') || ['aliquotas', 'pisCofinsPerc', 'baseExcluiIcms', 'enquadramento'].includes(k))
      if (afetaOrcamento) await reaplicarReformaNosOrcamentosAbertos(user.empresaId)
      return resposta(cfg)
    } catch (err) {
      if (err instanceof ConfigReformaError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })
}
