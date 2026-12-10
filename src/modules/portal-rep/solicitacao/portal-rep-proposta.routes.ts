/**
 * Proposta comercial no Portal do Representante (prefixo /solicitacoes-orcamento).
 * O representante vê a proposta só depois que o Comercial a libera, e encaminha ao cliente
 * por e-mail (com o PDF anexo) ou copia o texto pronto / link para o WhatsApp.
 *  GET  /:id/proposta              situação + link público + texto pronto
 *  GET  /:id/proposta.pdf          PDF
 *  POST /:id/proposta/enviar-email envia ao cliente pelo e-mail da empresa (resposta vai ao representante)
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { portalRepAuth } from '../auth/portal-rep-auth.middleware'
import {
  PropostaEnvioError, assinarLinkProposta, enviarEmailComPdf, gerarPdfPropostaOrcamento, htmlDeTexto,
  propostaDoRepresentante, textoProntoProposta, urlPublicaProposta,
} from '../../orcamento-grafico/proposta-envio.service'

const pId = z.object({ id: z.string().uuid() })

function tratar(err: unknown, reply: any) {
  if (err instanceof PropostaEnvioError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
  if (err instanceof z.ZodError) return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
  throw err
}

async function exigirLiberada(empresaId: string, representanteId: string, id: string) {
  const p = await propostaDoRepresentante(empresaId, representanteId, id)
  if (!p.liberada || !p.orcamentoId) {
    throw new PropostaEnvioError(409, 'A proposta ainda não foi liberada pelo Comercial.', 'NAO_LIBERADA')
  }
  return p as { liberada: true; liberadaEm: Date | null; orcamentoId: string }
}

export async function portalRepPropostaRoutes(app: FastifyInstance) {
  app.get('/:id/proposta', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { id } = pId.parse(request.params)
      const { empresaId, representanteId } = request.portalRepUser
      const p = await propostaDoRepresentante(empresaId, representanteId, id)
      if (!p.liberada || !p.orcamentoId) return { liberada: false }
      const pdf = await gerarPdfPropostaOrcamento(empresaId, p.orcamentoId)
      const url = urlPublicaProposta(assinarLinkProposta(empresaId, p.orcamentoId))
      return {
        liberada: true,
        liberadaEm: p.liberadaEm,
        numero: pdf.numero,
        clienteNome: pdf.clienteNome,
        clienteEmail: pdf.clienteEmail,
        valorTotal: pdf.valorTotal,
        url,
        texto: textoProntoProposta({ ...pdf, url }),
      }
    } catch (e) { return tratar(e, reply) }
  })

  app.get('/:id/proposta.pdf', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { id } = pId.parse(request.params)
      const { empresaId, representanteId } = request.portalRepUser
      const p = await exigirLiberada(empresaId, representanteId, id)
      const pdf = await gerarPdfPropostaOrcamento(empresaId, p.orcamentoId)
      reply.header('Content-Type', 'application/pdf')
      reply.header('Content-Disposition', `inline; filename="${pdf.filename}"`)
      return reply.send(pdf.buffer)
    } catch (e) { return tratar(e, reply) }
  })

  app.post('/:id/proposta/enviar-email', { preHandler: [portalRepAuth] }, async (request, reply) => {
    try {
      const { id } = pId.parse(request.params)
      const body = z.object({
        destinatario: z.string().email('E-mail do cliente inválido'),
        mensagem: z.string().max(4000).optional(),
      }).parse(request.body)
      const { empresaId, representanteId } = request.portalRepUser
      const p = await exigirLiberada(empresaId, representanteId, id)
      const pdf = await gerarPdfPropostaOrcamento(empresaId, p.orcamentoId)
      const url = urlPublicaProposta(assinarLinkProposta(empresaId, p.orcamentoId))
      const cred = await prisma.representanteCredencial.findFirst({ where: { id: representanteId, empresaId }, select: { email: true } })
      await enviarEmailComPdf(empresaId, {
        para: body.destinatario,
        responderPara: cred?.email ?? null,
        assunto: `Proposta comercial nº ${pdf.numero} — ${pdf.empresaRazao}`,
        filename: pdf.filename,
        pdf: pdf.buffer,
        html: htmlDeTexto(body.mensagem?.trim() || textoProntoProposta({ ...pdf, url })),
      })
      return { sucesso: true, message: `Proposta enviada para ${body.destinatario}.` }
    } catch (e) { return tratar(e, reply) }
  })
}

/** Link público (sem login) para o cliente abrir o PDF da proposta. Prefixo /api/publico/proposta. */
export async function propostaPublicaRoutes(app: FastifyInstance) {
  // Curinga ("*"): o Fastify limita parâmetro de rota a 100 caracteres; os primeiros links
  // enviados eram mais longos que isso e davam "Route not found".
  app.get('/*', async (request, reply) => {
    const token = String((request.params as Record<string, string>)['*'] ?? '').split('/')[0]
    if (token.length < 10 || token.length > 400) return reply.status(404).send({ message: 'Link inválido.' })
    const { lerLinkProposta } = await import('../../orcamento-grafico/proposta-envio.service')
    const alvo = lerLinkProposta(token)
    if (!alvo) return reply.status(404).send({ message: 'Link inválido ou expirado. Peça um novo link a quem enviou a proposta.' })
    try {
      const pdf = await gerarPdfPropostaOrcamento(alvo.empresaId, alvo.orcamentoId)
      reply.header('Content-Type', 'application/pdf')
      reply.header('Content-Disposition', `inline; filename="${pdf.filename}"`)
      reply.header('Cache-Control', 'private, no-store')
      return reply.send(pdf.buffer)
    } catch (e) { return tratar(e, reply) }
  })
}
