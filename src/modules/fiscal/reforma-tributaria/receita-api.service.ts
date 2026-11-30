/**
 * Integração com as APIs da apuração assistida da CBS (Receita Federal, v2) — Fase 5.4.
 *
 * Fluxo assíncrono (docs.receitafederal.gov.br/apuracao-cbs):
 *  1. Token OAuth2 (client credentials) no Receita Integra: POST https://api.receitafederal.gov.br/token.
 *  2. POST /apuracao-cbs/v2/{debitos|creditos}/{cnpjBase} com {"urlRetorno":""} → tiqueteSolicitacao.
 *  3. GET /apuracao-cbs/v2/situacao/{tiquete} até CONCLUIDA (até 4 h).
 *  4. GET /apuracao-cbs/v2/download/{tiquete} → urlAssinada; GET na urlAssinada sem autenticação.
 * Limite: 4 solicitações por API, por dia e por credencial. A credencial (client id + secret) é gerada pela
 * empresa no serviço "Gerar Credencial de Acesso" e fica na tabela Parametro; o secret vai criptografado.
 */
import { prisma } from '../../../lib/prisma'
import { decryptSenha, encryptSenha } from '../certificado/certificado-crypto'
import { importarArquivoFisco } from './conferencia-fisco.service'
import type { TipoArquivoFisco } from './conferencia-fisco'

export const URL_TOKEN_PADRAO = 'https://api.receitafederal.gov.br/token'
export const URL_BASE_PADRAO = 'https://api.receitafederal.gov.br/apuracao-cbs/v2'
export const LIMITE_DIARIO = 4

const CH = {
  clientId: 'fiscal.rfb.clientId',
  secret: 'fiscal.rfb.clientSecret',
  urlToken: 'fiscal.rfb.urlToken',
  urlBase: 'fiscal.rfb.urlBase',
} as const

export class ReceitaApiError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

interface Credencial {
  clientId: string
  secret: string
  urlToken: string
  urlBase: string
}

async function lerParametros(empresaId: string) {
  const ps = await prisma.parametro.findMany({ where: { empresaId, chave: { in: Object.values(CH) } }, select: { chave: true, valor: true } })
  return new Map(ps.map((p) => [p.chave, p.valor]))
}

/** Situação da configuração, sem expor o secret. */
export async function statusCredencial(empresaId: string) {
  const m = await lerParametros(empresaId)
  const clientId = m.get(CH.clientId) ?? ''
  return {
    configurada: !!clientId && !!m.get(CH.secret),
    clientIdMascarado: clientId ? `${clientId.slice(0, 4)}…${clientId.slice(-4)}` : null,
    urlToken: m.get(CH.urlToken) || URL_TOKEN_PADRAO,
    urlBase: m.get(CH.urlBase) || URL_BASE_PADRAO,
  }
}

const urlSegura = (u: string, campo: string) => {
  let x: URL
  try {
    x = new URL(u)
  } catch {
    throw new ReceitaApiError(400, `${campo} inválida`)
  }
  if (x.protocol !== 'https:') throw new ReceitaApiError(400, `${campo} precisa ser https`)
  return x.toString().replace(/\/$/, '')
}

/** Grava a credencial. Secret em branco mantém o atual (para trocar só a URL ou o client id). */
export async function salvarCredencial(empresaId: string, d: { clientId: string; secret?: string | null; urlToken?: string | null; urlBase?: string | null }) {
  const clientId = d.clientId.trim()
  if (clientId.length < 4) throw new ReceitaApiError(400, 'Informe o Client ID')
  const atual = await lerParametros(empresaId)
  const secret = d.secret?.trim()
  if (!secret && !atual.get(CH.secret)) throw new ReceitaApiError(400, 'Informe o Client Secret')
  const gravar: Array<[string, string]> = [
    [CH.clientId, clientId],
    [CH.urlToken, d.urlToken?.trim() ? urlSegura(d.urlToken.trim(), 'URL do token') : ''],
    [CH.urlBase, d.urlBase?.trim() ? urlSegura(d.urlBase.trim(), 'URL das APIs') : ''],
  ]
  if (secret) gravar.push([CH.secret, encryptSenha(secret)])
  await prisma.$transaction(
    gravar.map(([chave, valor]) =>
      prisma.parametro.upsert({ where: { empresaId_chave: { empresaId, chave } }, create: { empresaId, chave, valor }, update: { valor } }),
    ),
  )
  return statusCredencial(empresaId)
}

export async function removerCredencial(empresaId: string) {
  await prisma.parametro.deleteMany({ where: { empresaId, chave: { in: Object.values(CH) } } })
  return statusCredencial(empresaId)
}

async function credencial(empresaId: string): Promise<Credencial> {
  const m = await lerParametros(empresaId)
  const clientId = m.get(CH.clientId)
  const cifrado = m.get(CH.secret)
  if (!clientId || !cifrado) throw new ReceitaApiError(400, 'Credencial da Receita não configurada. Cadastre o Client ID e o Client Secret.')
  let secret: string
  try {
    secret = decryptSenha(cifrado)
  } catch {
    throw new ReceitaApiError(500, 'Não foi possível ler o Client Secret gravado. Cadastre a credencial de novo.')
  }
  return { clientId, secret, urlToken: m.get(CH.urlToken) || URL_TOKEN_PADRAO, urlBase: m.get(CH.urlBase) || URL_BASE_PADRAO }
}

async function lerJson(r: Response): Promise<any> {
  const t = await r.text()
  try {
    return t ? JSON.parse(t) : {}
  } catch {
    return { mensagemErro: t.slice(0, 300) }
  }
}

const erroDaReceita = (r: Response, corpo: any, acao: string) =>
  new ReceitaApiError(
    r.status === 401 || r.status === 403 ? 400 : 502,
    `${acao}: ${corpo?.mensagemErro || corpo?.error_description || corpo?.error || `HTTP ${r.status}`}`,
  )

async function obterToken(c: Credencial): Promise<string> {
  let r: Response
  try {
    r = await fetch(c.urlToken, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.secret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(30_000),
    })
  } catch (e: any) {
    throw new ReceitaApiError(502, `Não foi possível falar com a Receita (token): ${e?.message ?? e}`)
  }
  const corpo = await lerJson(r)
  if (!r.ok || !corpo?.access_token) throw erroDaReceita(r, corpo, 'Receita recusou a credencial')
  return String(corpo.access_token)
}

async function chamar(c: Credencial, token: string, metodo: 'GET' | 'POST', caminho: string, body?: unknown) {
  let r: Response
  try {
    r = await fetch(`${c.urlBase}${caminho}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    })
  } catch (e: any) {
    throw new ReceitaApiError(502, `Não foi possível falar com a Receita: ${e?.message ?? e}`)
  }
  return { r, corpo: await lerJson(r) }
}

/** Testa a credencial obtendo um token (não consome a cota diária das APIs). */
export async function testarCredencial(empresaId: string) {
  await obterToken(await credencial(empresaId))
  return { ok: true }
}

async function cnpjBase(empresaId: string) {
  const e = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true } })
  const base = String(e?.cnpj ?? '').replace(/\D/g, '').slice(0, 8)
  if (base.length !== 8) throw new ReceitaApiError(400, 'CNPJ da empresa não cadastrado')
  return base
}

function inicioDoDiaBrasilia(agora = new Date()) {
  const br = new Date(agora.getTime() - 3 * 3600_000)
  return new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), br.getUTCDate()) + 3 * 3600_000)
}

/** Abre a solicitação de débitos e de créditos na Receita (respeita o limite de 4 por dia por API). */
export async function solicitarNaReceita(empresaId: string, usuarioId: string, tipos: TipoArquivoFisco[] = ['DEBITO', 'CREDITO']) {
  const c = await credencial(empresaId)
  const base = await cnpjBase(empresaId)
  const desde = inicioDoDiaBrasilia()
  const usados = await prisma.solicitacaoFiscoCbs.groupBy({ by: ['tipo'], where: { empresaId, solicitadoEm: { gte: desde } }, _count: { _all: true } })
  const uso = new Map(usados.map((u) => [u.tipo, u._count._all]))
  const pendente = await prisma.solicitacaoFiscoCbs.findMany({ where: { empresaId, situacao: { in: ['PENDENTE', 'EM_PROCESSAMENTO'] } }, select: { tipo: true } })
  const token = await obterToken(c)
  const resultado: Array<{ tipo: TipoArquivoFisco; ok: boolean; mensagem: string }> = []
  for (const tipo of tipos) {
    if (pendente.some((p) => p.tipo === tipo)) {
      resultado.push({ tipo, ok: false, mensagem: 'Já existe uma solicitação em andamento; aguarde o resultado' })
      continue
    }
    if ((uso.get(tipo) ?? 0) >= LIMITE_DIARIO) {
      resultado.push({ tipo, ok: false, mensagem: `Limite de ${LIMITE_DIARIO} consultas por dia atingido; tente amanhã` })
      continue
    }
    const { r, corpo } = await chamar(c, token, 'POST', `/${tipo === 'DEBITO' ? 'debitos' : 'creditos'}/${base}`, { urlRetorno: '' })
    if (!r.ok || !corpo?.tiqueteSolicitacao) {
      resultado.push({ tipo, ok: false, mensagem: erroDaReceita(r, corpo, 'Receita recusou a solicitação').message })
      continue
    }
    await prisma.solicitacaoFiscoCbs.create({
      data: { empresaId, tipo, tiquete: String(corpo.tiqueteSolicitacao).slice(0, 100), situacao: 'PENDENTE', solicitadoPor: usuarioId },
    })
    const min = Number(corpo.tEASegundos) > 0 ? Math.ceil(Number(corpo.tEASegundos) / 60) : null
    resultado.push({ tipo, ok: true, mensagem: min ? `Solicitado; previsão de ${min} min` : 'Solicitado' })
  }
  return resultado
}

/** Consulta as solicitações em andamento; as concluídas são baixadas e importadas. */
export async function atualizarSolicitacoes(empresaId: string) {
  const abertas = await prisma.solicitacaoFiscoCbs.findMany({
    where: { empresaId, situacao: { in: ['PENDENTE', 'EM_PROCESSAMENTO', 'CONCLUIDA'] } },
    orderBy: { solicitadoEm: 'asc' },
  })
  if (abertas.length === 0) return { verificadas: 0, importadas: 0 }
  const c = await credencial(empresaId)
  const token = await obterToken(c)
  let importadas = 0
  for (const s of abertas) {
    const marcar = (data: Record<string, unknown>) => prisma.solicitacaoFiscoCbs.update({ where: { id: s.id }, data: { ...data, verificadoEm: new Date() } })
    const sit = await chamar(c, token, 'GET', `/situacao/${encodeURIComponent(s.tiquete)}`)
    const situacao = String(sit.corpo?.situacao ?? '')
    if (!sit.r.ok && !situacao) {
      await marcar({ mensagem: erroDaReceita(sit.r, sit.corpo, 'Consulta da situação').message.slice(0, 300) })
      continue
    }
    if (situacao === 'ERRO' || situacao === 'EXPIRADA') {
      await marcar({ situacao, mensagem: String(sit.corpo?.mensagemErro ?? situacao).slice(0, 300) })
      continue
    }
    if (situacao !== 'CONCLUIDA') {
      await marcar({ situacao: situacao || s.situacao })
      continue
    }
    const dl = await chamar(c, token, 'GET', `/download/${encodeURIComponent(s.tiquete)}`)
    const url = dl.corpo?.urlAssinada
    if (!dl.r.ok || typeof url !== 'string' || !url.startsWith('https://')) {
      await marcar({ situacao: 'CONCLUIDA', mensagem: erroDaReceita(dl.r, dl.corpo, 'Arquivo ainda indisponível').message.slice(0, 300) })
      continue
    }
    try {
      // A urlAssinada é um segredo temporário: não é gravada nem registrada em log.
      const arq = await fetch(url, { signal: AbortSignal.timeout(120_000) })
      if (!arq.ok) throw new Error(`HTTP ${arq.status}`)
      const imp = await importarArquivoFisco(empresaId, await arq.text())
      importadas++
      await marcar({ situacao: 'IMPORTADA', concluidoEm: new Date(), linhas: imp.linhas, mensagem: imp.competencias.length ? `Competências ${imp.competencias.join(', ')}` : 'Sem movimento' })
    } catch (e: any) {
      await marcar({ situacao: 'CONCLUIDA', mensagem: `Falha ao baixar/importar: ${String(e?.message ?? e).slice(0, 250)}` })
    }
  }
  return { verificadas: abertas.length, importadas }
}

export async function listarSolicitacoes(empresaId: string) {
  const desde = inicioDoDiaBrasilia()
  const [ultimas, hoje] = await Promise.all([
    prisma.solicitacaoFiscoCbs.findMany({
      where: { empresaId },
      orderBy: { solicitadoEm: 'desc' },
      take: 20,
      select: { id: true, tipo: true, situacao: true, mensagem: true, linhas: true, solicitadoEm: true, verificadoEm: true, concluidoEm: true },
    }),
    prisma.solicitacaoFiscoCbs.groupBy({ by: ['tipo'], where: { empresaId, solicitadoEm: { gte: desde } }, _count: { _all: true } }),
  ])
  const uso = Object.fromEntries(hoje.map((h) => [h.tipo, h._count._all]))
  return { ultimas, usoHoje: { DEBITO: uso.DEBITO ?? 0, CREDITO: uso.CREDITO ?? 0, limite: LIMITE_DIARIO } }
}
