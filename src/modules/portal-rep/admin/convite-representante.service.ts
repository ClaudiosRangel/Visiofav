/**
 * Convite de primeiro acesso do representante: link do portal, usuário (e-mail) e senha provisória,
 * enviado por e-mail (SMTP da empresa) ou montado para WhatsApp (link wa.me com a mensagem pronta).
 * Cada envio gera uma NOVA senha provisória (a anterior deixa de valer) e obriga a troca no primeiro login.
 */
import * as nodemailer from 'nodemailer'
import { prisma } from '../../../lib/prisma'
import { resetarSenha } from './portal-rep-admin.service'

export type CanalConvite = 'EMAIL' | 'WHATSAPP'

export interface DadosConvite {
  empresaNome: string
  representanteNome: string
  email: string
  senhaTemporaria: string
  portalUrl: string
  logoUrl: string | null
}

export class ConviteError extends Error {
  constructor(public statusCode: number, message: string, public code: string, public extra?: Record<string, unknown>) {
    super(message)
    this.name = 'ConviteError'
  }
}

export function urlPortal(): string {
  return (process.env.PORTAL_REP_URL || 'https://representante.vizorerp.com.br/portal-rep/login').replace(/\/+$/, '')
}

/** Logo pública da empresa: arquivo estático /logos/<cnpj>.png do front (fundo claro). */
export function urlLogoEmpresa(cnpj: string | null | undefined): string | null {
  const digitos = (cnpj ?? '').replace(/\D/g, '')
  if (!digitos) return null
  const base = (process.env.PUBLIC_WEB_URL || 'https://visiofav-front-wofr.vercel.app').replace(/\/+$/, '')
  return `${base}/logos/${digitos}.png`
}

export function escaparHtml(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** Só dígitos; assume Brasil (55) quando vier com 10 ou 11 dígitos. Retorna null se inválido. */
export function normalizarTelefone(tel: string | null | undefined): string | null {
  const d = (tel ?? '').replace(/\D/g, '')
  if (d.length === 10 || d.length === 11) return `55${d}`
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) return d
  return null
}

export function textoConvite(d: DadosConvite): string {
  const primeiro = d.representanteNome.trim().split(/\s+/)[0] || 'Olá'
  return [
    `Olá, ${primeiro}!`,
    '',
    `A ${d.empresaNome} liberou o seu acesso ao *Portal do Representante*. Por ele você pede orçamentos, acompanha os pedidos, vê comissões e conversa com o Comercial.`,
    '',
    `Acesse: ${d.portalUrl}`,
    `Usuário: ${d.email}`,
    `Senha provisória: ${d.senhaTemporaria}`,
    '',
    'No primeiro acesso o sistema vai pedir para você criar uma senha nova.',
  ].join('\n')
}

export function linkWhatsApp(telefone: string, texto: string): string {
  return `https://wa.me/${telefone}?text=${encodeURIComponent(texto)}`
}

export function htmlConvite(d: DadosConvite): string {
  const primeiro = escaparHtml(d.representanteNome.trim().split(/\s+/)[0] || 'Olá')
  const empresa = escaparHtml(d.empresaNome)
  const logo = d.logoUrl
    ? `<img src="${escaparHtml(d.logoUrl)}" alt="${empresa}" height="56" style="display:block;margin:0 auto;max-height:56px;max-width:220px">`
    : `<div style="font-size:22px;font-weight:700;color:#0f172a;text-align:center">${empresa}</div>`
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0">
<tr><td style="padding:28px 24px 12px">${logo}</td></tr>
<tr><td style="padding:8px 28px 4px;text-align:center"><h1 style="margin:0;font-size:20px;color:#0f172a">Seu acesso ao Portal do Representante</h1></td></tr>
<tr><td style="padding:12px 28px;font-size:15px;line-height:1.55;color:#334155">
Olá, ${primeiro}!<br><br>
A <b>${empresa}</b> liberou o seu acesso ao Portal do Representante. Por ele você pede orçamentos, acompanha os pedidos, consulta comissões e conversa com o Comercial, pelo celular ou computador.
</td></tr>
<tr><td style="padding:8px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px">
<tr><td style="padding:14px 16px;font-size:14px;line-height:1.7;color:#0f172a">
<span style="color:#64748b">Usuário</span><br><b>${escaparHtml(d.email)}</b><br>
<span style="color:#64748b">Senha provisória</span><br><b style="font-family:Consolas,Menlo,monospace;font-size:16px;letter-spacing:1px">${escaparHtml(d.senhaTemporaria)}</b>
</td></tr></table></td></tr>
<tr><td align="center" style="padding:18px 28px 8px"><a href="${escaparHtml(d.portalUrl)}" style="display:inline-block;background:#0d9488;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 28px;border-radius:8px">Acessar o portal</a></td></tr>
<tr><td style="padding:8px 28px 4px;font-size:12px;color:#64748b;text-align:center;word-break:break-all">${escaparHtml(d.portalUrl)}</td></tr>
<tr><td style="padding:14px 28px 26px;font-size:13px;line-height:1.5;color:#64748b">No primeiro acesso o sistema vai pedir para você criar uma senha nova. Não compartilhe esta senha provisória.</td></tr>
</table></td></tr></table></body></html>`
}

async function criarTransporter(empresaId: string): Promise<{ transporter: nodemailer.Transporter; from: string } | null> {
  const cfg = await prisma.configSmtp.findUnique({ where: { empresaId } })
  if (cfg) {
    return {
      transporter: nodemailer.createTransport({
        host: cfg.host,
        port: cfg.porta,
        secure: cfg.porta === 465,
        auth: { user: cfg.usuario, pass: cfg.senha },
        tls: cfg.usarTls ? { rejectUnauthorized: false } : undefined,
      }),
      from: cfg.emailFrom || cfg.usuario,
    }
  }
  const host = process.env.SMTP_HOST
  const user = process.env.SMTP_USER
  const pass = process.env.SMTP_PASS
  if (!host || !user || !pass) return null
  const port = Number(process.env.SMTP_PORT) || 587
  return {
    transporter: nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } }),
    from: process.env.SMTP_FROM || user,
  }
}

export interface ResultadoConvite {
  canal: CanalConvite
  email: string
  senhaTemporaria: string
  texto: string
  whatsappUrl?: string
}

/**
 * Gera nova senha provisória e entrega o convite. Isolamento por empresa em todas as consultas.
 * Em falha no e-mail, a senha já foi trocada: o erro devolve a senha para o admin repassar por outro meio.
 */
export async function enviarConvite(
  empresaId: string,
  credencialId: string,
  canal: CanalConvite,
  telefone?: string | null,
): Promise<ResultadoConvite> {
  const cred = await prisma.representanteCredencial.findFirst({
    where: { id: credencialId, empresaId },
    select: { id: true, email: true, status: true, vendedor: { select: { nome: true } } },
  })
  if (!cred) throw new ConviteError(404, 'Representante não encontrado.', 'NAO_ENCONTRADO')
  if (cred.status === 'INATIVO') throw new ConviteError(409, 'Representante inativo. Reative antes de enviar o convite.', 'INATIVO')

  let tel: string | null = null
  if (canal === 'WHATSAPP') {
    tel = normalizarTelefone(telefone)
    if (!tel) throw new ConviteError(400, 'Informe o WhatsApp com DDD (ex.: 24 99999-0000).', 'TELEFONE_INVALIDO')
  }

  const empresa = await prisma.empresa.findFirst({
    where: { id: empresaId },
    select: { razaoSocial: true, nomeFantasia: true, cnpj: true },
  })
  const { senhaTemporaria } = await resetarSenha(cred.id, empresaId)
  const dados: DadosConvite = {
    empresaNome: empresa?.nomeFantasia || empresa?.razaoSocial || 'Empresa',
    representanteNome: cred.vendedor?.nome ?? '',
    email: cred.email,
    senhaTemporaria,
    portalUrl: urlPortal(),
    logoUrl: urlLogoEmpresa(empresa?.cnpj),
  }
  const texto = textoConvite(dados)

  if (canal === 'WHATSAPP') {
    return { canal, email: cred.email, senhaTemporaria, texto, whatsappUrl: linkWhatsApp(tel!, texto) }
  }

  const smtp = await criarTransporter(empresaId)
  if (!smtp) {
    throw new ConviteError(422, 'E-mail não configurado (Configurações > SMTP). Use o WhatsApp ou copie a mensagem.', 'SMTP_NAO_CONFIGURADO', { senhaTemporaria, texto })
  }
  try {
    await smtp.transporter.sendMail({
      from: smtp.from,
      to: cred.email,
      subject: `Seu acesso ao Portal do Representante - ${dados.empresaNome}`,
      text: texto.replace(/\*/g, ''),
      html: htmlConvite(dados),
    })
  } catch (e) {
    throw new ConviteError(422, `Não foi possível enviar o e-mail: ${(e as Error).message}`, 'FALHA_ENVIO', { senhaTemporaria, texto })
  }
  return { canal, email: cred.email, senhaTemporaria, texto }
}
