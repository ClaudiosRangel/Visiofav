/**
 * Proposta comercial: geração do PDF (fonte única para ERP, portal e link público),
 * link público assinado para o cliente e liberação ao representante.
 * empresaId explícito em todas as consultas.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { prisma } from '../../lib/prisma'
import { obterConfigTemplate } from './template-proposta.service'
import { programacaoEntregaDoOrcamento } from './pedido-proposta/entrega-pedido'
import { camposPdfDosItens, montarItensProposta } from './proposta-dados.service'

export class PropostaEnvioError extends Error {
  constructor(public statusCode: number, message: string, public code?: string) {
    super(message)
    this.name = 'PropostaEnvioError'
  }
}

export interface PdfPropostaGerado {
  buffer: Buffer
  numero: number
  versao: number
  filename: string
  clienteNome: string
  clienteEmail: string | null
  empresaRazao: string
  valorTotal: number | null
}

/** Gera o PDF da proposta do orçamento com o template escolhido (ou o padrão). */
export async function gerarPdfPropostaOrcamento(empresaId: string, orcamentoId: string, templateId?: string | null): Promise<PdfPropostaGerado> {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: {
      id: true, numero: true, versao: true, status: true, clienteId: true, clienteNome: true, vendedorId: true,
      papelDescricao: true, gramatura: true, numCores: true, cores: true, acabamentos: true, quantidade: true,
      custoMaterial: true, custoMaquina: true, custoAcabamento: true, custoTotal: true, precoVenda: true,
      precoUnitario: true, margemReal: true, variacoes: true, validadeAte: true, observacoes: true, criadoEm: true,
      prazoPagamento: true, valorTotalConsolidado: true,
      tipoEmbalagem: { select: { descricao: true } },
    },
  })
  if (!orc) throw new PropostaEnvioError(404, 'Orçamento não encontrado', 'NAO_ENCONTRADO')

  const config = await obterConfigTemplate(empresaId, templateId)
  const [vend, empresa, cliente, itens] = await Promise.all([
    orc.vendedorId ? prisma.vendedor.findFirst({ where: { id: orc.vendedorId, empresaId }, select: { nome: true } }) : null,
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { razaoSocial: true, cnpj: true, telefone: true, email: true, logo: true } }),
    orc.clienteId ? prisma.cliente.findFirst({ where: { id: orc.clienteId, empresaId }, select: { razaoSocial: true, cpfCnpj: true, observacao: true, email: true } }) : null,
    montarItensProposta(empresaId, orcamentoId),
  ])

  const programacaoEntrega = await programacaoEntregaDoOrcamento(empresaId, orcamentoId)
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  const clienteNome = cliente?.razaoSocial ?? orc.clienteNome ?? 'Cliente não informado'
  const { gerarPropostaPdf } = await import('./orcamento-grafico-proposta-pdf.service')
  const buffer = await gerarPropostaPdf({
    orcamento: {
      numero: orc.numero,
      versao: orc.versao,
      tipoEmbalagem: orc.tipoEmbalagem?.descricao || 'N/A',
      papelDescricao: orc.papelDescricao,
      gramatura: n(orc.gramatura),
      numCores: orc.numCores,
      cores: orc.cores as never,
      acabamentos: orc.acabamentos as never,
      quantidade: orc.quantidade,
      custoMaterial: n(orc.custoMaterial),
      custoMaquina: n(orc.custoMaquina),
      custoAcabamento: n(orc.custoAcabamento),
      custoTotal: n(orc.custoTotal),
      precoVenda: n(orc.precoVenda),
      precoUnitario: n(orc.precoUnitario),
      margemReal: n(orc.margemReal),
      variacoes: orc.variacoes as never,
      validadeAte: orc.validadeAte,
      observacoes: orc.observacoes,
      criadoEm: orc.criadoEm,
      vendedorNome: vend?.nome ?? null,
      ...(programacaoEntrega ? { programacaoEntrega } : {}),
      ...(camposPdfDosItens(itens, { prazoPagamento: orc.prazoPagamento }) as object),
    },
    cliente: { nome: clienteNome, cnpj: cliente?.cpfCnpj ?? null, observacao: cliente?.observacao ?? null, email: cliente?.email ?? null },
    empresa: {
      razaoSocial: empresa?.razaoSocial || 'Empresa',
      cnpj: empresa?.cnpj,
      telefone: empresa?.telefone,
      email: empresa?.email,
      logoUrl: empresa?.logo || null,
    },
    config,
  })

  return {
    buffer,
    numero: orc.numero,
    versao: orc.versao,
    filename: `proposta-${orc.numero}-v${orc.versao}.pdf`,
    clienteNome,
    clienteEmail: cliente?.email ?? null,
    empresaRazao: empresa?.razaoSocial || 'Empresa',
    valorTotal: n(orc.valorTotalConsolidado) ?? itens.valorTotal ?? n(orc.precoVenda),
  }
}

// ─── Link público assinado (cliente abre o PDF sem login) ───────────────────

const SEGREDO = () => process.env.PROPOSTA_LINK_SECRET || process.env.JWT_SECRET || 'secret'
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuidParaBytes = (u: string) => Buffer.from(u.replace(/-/g, ''), 'hex')
const bytesParaUuid = (b: Buffer) => {
  const h = b.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/**
 * Token compacto (~70 caracteres, cabe no limite de parâmetro de rota e fica curto no WhatsApp):
 * base64url(empresa 16 bytes + orçamento 16 bytes + expiração 4 bytes) + "." + HMAC truncado (16 bytes).
 */
export function assinarLinkProposta(empresaId: string, orcamentoId: string, dias = 30, agora = Date.now()): string {
  const exp = Math.floor(agora / 1000) + dias * 86400
  if (!UUID_RE.test(empresaId) || !UUID_RE.test(orcamentoId)) {
    // Ids fora do padrão UUID: formato texto (mais longo), ainda aceito pela leitura.
    const corpoTxt = b64(`${empresaId}.${orcamentoId}.${exp}`)
    return `${corpoTxt}.${createHmac('sha256', SEGREDO()).update(corpoTxt).digest('base64url')}`
  }
  const expBuf = Buffer.alloc(4)
  expBuf.writeUInt32BE(exp)
  const corpo = Buffer.concat([uuidParaBytes(empresaId), uuidParaBytes(orcamentoId), expBuf]).toString('base64url')
  const sig = createHmac('sha256', SEGREDO()).update(corpo).digest().subarray(0, 16).toString('base64url')
  return `${corpo}.${sig}`
}

export function lerLinkProposta(token: string, agora = Date.now()): { empresaId: string; orcamentoId: string } | null {
  const [corpo, sig] = String(token || '').split('.')
  if (!corpo || !sig) return null
  const bruto = Buffer.from(corpo, 'base64url')
  const compacto = bruto.length === 36
  const esperadoBuf = createHmac('sha256', SEGREDO()).update(corpo).digest()
  const esperado = compacto ? esperadoBuf.subarray(0, 16).toString('base64url') : esperadoBuf.toString('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(esperado)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null

  let empresaId: string, orcamentoId: string, exp: number
  if (compacto) {
    empresaId = bytesParaUuid(bruto.subarray(0, 16))
    orcamentoId = bytesParaUuid(bruto.subarray(16, 32))
    exp = bruto.readUInt32BE(32)
  } else {
    const partes = bruto.toString('utf8').split('.')
    if (partes.length !== 3) return null
    ;[empresaId, orcamentoId] = partes
    exp = Number(partes[2])
  }
  if (!empresaId || !orcamentoId || !(exp * 1000 > agora)) return null
  return { empresaId, orcamentoId }
}

export function urlPublicaProposta(token: string): string {
  const base = (process.env.PUBLIC_API_URL || 'https://api.vizorerp.com.br/api').replace(/\/+$/, '')
  return `${base}/publico/proposta/${token}`
}

/** Texto pronto para o representante (ou o Comercial) mandar ao cliente. */
export function textoProntoProposta(p: { clienteNome: string; numero: number; url: string; empresaRazao: string; valorTotal: number | null }): string {
  const valor = p.valorTotal != null ? ` no valor de ${p.valorTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : ''
  return [
    `Olá, ${p.clienteNome}!`,
    '',
    `Segue a proposta comercial nº ${p.numero} da ${p.empresaRazao}${valor}.`,
    `Você pode abrir e baixar o PDF por este link: ${p.url}`,
    '',
    'Fico à disposição para qualquer dúvida. Para aprovar, é só me responder por aqui.',
  ].join('\n')
}

// ─── SMTP da empresa ────────────────────────────────────────────────────────

export async function enviarEmailComPdf(empresaId: string, args: {
  para: string; assunto: string; html: string; pdf: Buffer; filename: string; responderPara?: string | null
}): Promise<void> {
  const cfg = await prisma.configSmtp.findUnique({ where: { empresaId } })
  const host = cfg?.host || process.env.SMTP_HOST
  const usuario = cfg?.usuario || process.env.SMTP_USER
  const senha = cfg?.senha || process.env.SMTP_PASS
  const porta = cfg?.porta || Number(process.env.SMTP_PORT) || 587
  if (!host || !usuario || !senha) {
    throw new PropostaEnvioError(422, 'Configuração de e-mail (SMTP) não encontrada. Peça ao administrador para configurar em Configurações → E-mail.', 'SEM_SMTP')
  }
  const nodemailer = require('nodemailer')
  const transporter = nodemailer.createTransport({
    host, port: porta, secure: porta === 465, auth: { user: usuario, pass: senha },
    tls: (cfg?.usarTls ?? true) ? { rejectUnauthorized: false } : undefined,
  })
  await transporter.sendMail({
    from: cfg?.emailFrom || process.env.SMTP_FROM || usuario,
    to: args.para,
    ...(args.responderPara ? { replyTo: args.responderPara } : {}),
    subject: args.assunto,
    html: args.html,
    attachments: [{ filename: args.filename, content: args.pdf, contentType: 'application/pdf' }],
  })
}

export const htmlDeTexto = (t: string) =>
  `<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.5">${t
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')
    .replace(/\n/g, '<br>')}</div>`

// ─── Liberar a proposta ao representante ────────────────────────────────────

/** Solicitação do portal (e Pedido/Proposta) ligada ao orçamento. */
export async function vinculosDoOrcamento(empresaId: string, orcamentoId: string) {
  const [orc, sol] = await Promise.all([
    prisma.orcamentoGrafico.findFirst({ where: { id: orcamentoId, empresaId }, select: { id: true, pedidoPropostaId: true } }),
    prisma.solicitacaoOrcamentoRep.findFirst({
      where: { empresaId, orcamentoGraficoId: orcamentoId },
      orderBy: { criadoEm: 'desc' },
      select: { id: true, vendedorId: true, representanteId: true },
    }),
  ])
  if (!orc) throw new PropostaEnvioError(404, 'Orçamento não encontrado', 'NAO_ENCONTRADO')
  const ped = await prisma.pedidoProposta.findFirst({
    where: { empresaId, OR: [{ orcamentoGraficoId: orcamentoId }, ...(orc.pedidoPropostaId ? [{ id: orc.pedidoPropostaId }] : [])] },
    orderBy: { criadoEm: 'desc' },
    select: { id: true, vendedorId: true, representanteId: true, observacoes: true },
  })
  // Solicitação pode estar só referenciada nas observações do Pedido/Proposta.
  let solicitacaoId = sol?.id ?? null
  if (!solicitacaoId && ped?.observacoes) {
    const { extrairSolicitacaoId } = await import('./pedido-proposta/encaminhar-orcamento.service')
    const sid = extrairSolicitacaoId(ped.observacoes)
    if (sid) {
      const s2 = await prisma.solicitacaoOrcamentoRep.findFirst({ where: { id: sid, empresaId }, select: { id: true } })
      solicitacaoId = s2?.id ?? null
    }
  }
  return { solicitacaoId, pedidoPropostaId: ped?.id ?? null }
}

/**
 * Libera a proposta ao representante: fica visível no Portal (para baixar e encaminhar ao
 * cliente por e-mail ou WhatsApp) e, se pedido, vai também ao e-mail dele. Registra que quem
 * envia ao cliente é o representante e avisa pela conversa do orçamento.
 */
export async function liberarPropostaAoRepresentante(args: {
  empresaId: string; orcamentoId: string; usuario: { id: string; nome?: string | null }
  enviarEmail: boolean; email?: string | null; templateId?: string | null
}): Promise<{ portal: boolean; emailEnviadoPara: string | null }> {
  const { empresaId, orcamentoId } = args
  const v = await vinculosDoOrcamento(empresaId, orcamentoId)
  if (!v.solicitacaoId && !args.enviarEmail) {
    throw new PropostaEnvioError(409, 'Este orçamento não veio do Portal do Representante. Envie a proposta por e-mail.', 'SEM_SOLICITACAO')
  }

  const pdf = await gerarPdfPropostaOrcamento(empresaId, orcamentoId, args.templateId)
  let emailEnviadoPara: string | null = null
  if (args.enviarEmail) {
    const para = (args.email || '').trim()
    if (!para) throw new PropostaEnvioError(400, 'Informe o e-mail do representante.', 'SEM_EMAIL')
    const url = urlPublicaProposta(assinarLinkProposta(empresaId, orcamentoId))
    await enviarEmailComPdf(empresaId, {
      para,
      assunto: `Proposta nº ${pdf.numero} — ${pdf.clienteNome} (encaminhar ao cliente)`,
      filename: pdf.filename,
      pdf: pdf.buffer,
      html: htmlDeTexto([
        'Olá!',
        '',
        `Segue a proposta nº ${pdf.numero} para o cliente ${pdf.clienteNome}. Por favor, encaminhe ao cliente.`,
        '',
        'Sugestão de mensagem para o cliente:',
        '',
        textoProntoProposta({ ...pdf, url }),
      ].join('\n')),
    })
    emailEnviadoPara = para
  }

  const agora = new Date()
  if (v.solicitacaoId) {
    await prisma.solicitacaoOrcamentoRep.updateMany({
      where: { id: v.solicitacaoId, empresaId },
      data: { quemEnviaProposta: 'REPRESENTANTE', propostaLiberadaEm: agora } as never,
    })
    // Proposta liberada = preço disponível para o representante (pode registrar a aprovação/recusa do
    // cliente). Só avança quem ainda está em orçamento; aprovada/recusada/cancelada não volta.
    await prisma.solicitacaoOrcamentoRep.updateMany({
      where: { id: v.solicitacaoId, empresaId, status: { in: ['PENDENTE', 'EM_ORCAMENTO'] } },
      data: {
        status: 'PRECIFICADA',
        precificadaEm: agora,
        precificadaPorId: args.usuario.id,
        ...(pdf.valorTotal != null && pdf.valorTotal > 0 ? { precoVenda: pdf.valorTotal } : {}),
      },
    })
    if (pdf.valorTotal != null && pdf.valorTotal > 0) {
      await prisma.solicitacaoOrcamentoRep.updateMany({
        where: { id: v.solicitacaoId, empresaId, status: 'PRECIFICADA' },
        data: { precoVenda: pdf.valorTotal },
      })
    }
  }
  if (v.pedidoPropostaId) {
    await prisma.pedidoProposta.updateMany({ where: { id: v.pedidoPropostaId, empresaId }, data: { quemEnviaProposta: 'REPRESENTANTE' } })
  }
  if (v.solicitacaoId) {
    try {
      const { enviarDoComercial } = await import('../portal-rep/acompanhamento/mensagens.service')
      await enviarDoComercial(empresaId, v.solicitacaoId, { tipo: 'COMERCIAL', autorId: args.usuario.id, nome: args.usuario.nome ?? 'Comercial' },
        `A proposta nº ${pdf.numero} está disponível no portal (Orçamentos → abrir a solicitação → Proposta comercial)` +
        `${emailEnviadoPara ? ` e foi enviada para o seu e-mail (${emailEnviadoPara})` : ''}. Encaminhe ao cliente por e-mail ou WhatsApp.`)
    } catch (e) {
      console.error('[proposta] aviso ao representante falhou (ignorado):', (e as Error)?.message)
    }
  }
  return { portal: !!v.solicitacaoId, emailEnviadoPara }
}

/** Orçamento da solicitação do representante (só se a proposta foi liberada a ele). */
export async function propostaDoRepresentante(empresaId: string, representanteId: string, solicitacaoId: string) {
  const sol = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { id: solicitacaoId, empresaId, representanteId },
    select: { id: true, orcamentoGraficoId: true, propostaLiberadaEm: true } as never,
  }) as { id: string; orcamentoGraficoId: string | null; propostaLiberadaEm: Date | null } | null
  if (!sol) throw new PropostaEnvioError(404, 'Solicitação não encontrada.', 'NAO_ENCONTRADO')
  let orcamentoId = sol.orcamentoGraficoId
  if (!orcamentoId) {
    const ped = await prisma.pedidoProposta.findFirst({
      where: { empresaId, observacoes: { contains: solicitacaoId }, orcamentoGraficoId: { not: null } },
      orderBy: { criadoEm: 'desc' },
      select: { orcamentoGraficoId: true },
    })
    orcamentoId = ped?.orcamentoGraficoId ?? null
  }
  return { liberada: !!sol.propostaLiberadaEm && !!orcamentoId, liberadaEm: sol.propostaLiberadaEm, orcamentoId }
}
