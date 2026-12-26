/**
 * Registro do dispositivo de origem — spec `checkout-perfil-operacional`, Requisito 8.
 *
 * O app envia um identificador próprio (gerado na primeira abertura e guardado no aparelho).
 * O servidor cria/atualiza o `DispositivoOperacional` da empresa e anexa o id aos apontamentos.
 *
 * REGRA: o dispositivo só REGISTRA, nunca bloqueia. Qualquer falha aqui é engolida para não
 * impedir login nem apontamento.
 */
import type { FastifyRequest } from 'fastify'
import { prisma } from '../../lib/prisma'
import type { FonteApontamento, OrigemApontamento } from './origem-apontamento'

export const HEADER_DISPOSITIVO = 'x-dispositivo-id'
export const HEADER_DISPOSITIVO_TIPO = 'x-dispositivo-tipo'
export const HEADER_APP_VERSAO = 'x-app-versao'
export const HEADER_HORA_APARELHO = 'x-hora-aparelho'

export const TIPOS_DISPOSITIVO = ['TABLET', 'COLETOR', 'CELULAR', 'DESKTOP', 'DESCONHECIDO'] as const
export type TipoDispositivo = (typeof TIPOS_DISPOSITIVO)[number]

const IDENTIFICADOR_VALIDO = /^[A-Za-z0-9._:-]{8,120}$/
// A atualização de "último acesso" só vai ao banco a cada 5 min por aparelho.
const TTL_CACHE_MS = 5 * 60 * 1000
const cache = new Map<string, { id: string; ate: number }>()

export interface InfoDispositivo {
  identificador: string
  tipo: TipoDispositivo
  versaoApp?: string
  userAgent?: string
  horaAparelho?: string
  ip?: string
}

export function _limparCacheDispositivos() {
  cache.clear()
}

function cabecalho(request: FastifyRequest, nome: string): string | undefined {
  const v = request.headers[nome]
  const valor = Array.isArray(v) ? v[0] : v
  return typeof valor === 'string' && valor.trim() ? valor.trim() : undefined
}

/** Tipo informado pelo app tem prioridade; senão estima pelo userAgent. */
export function estimarTipo(userAgent?: string, informado?: string): TipoDispositivo {
  const t = informado?.toUpperCase()
  if (t && (TIPOS_DISPOSITIVO as readonly string[]).includes(t)) return t as TipoDispositivo
  const ua = userAgent ?? ''
  if (/iPad|Tablet/i.test(ua)) return 'TABLET'
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return 'TABLET'
  if (/Android|iPhone|Mobile/i.test(ua)) return 'CELULAR'
  if (ua) return 'DESKTOP'
  return 'DESCONHECIDO'
}

/** Lê os cabeçalhos do app. Sem identificador válido, não há dispositivo a registrar. */
export function lerInfoDispositivo(request: FastifyRequest): InfoDispositivo | null {
  const identificador = cabecalho(request, HEADER_DISPOSITIVO)
  if (!identificador || !IDENTIFICADOR_VALIDO.test(identificador)) return null
  const userAgent = request.headers['user-agent']
  return {
    identificador,
    tipo: estimarTipo(typeof userAgent === 'string' ? userAgent : undefined, cabecalho(request, HEADER_DISPOSITIVO_TIPO)),
    versaoApp: cabecalho(request, HEADER_APP_VERSAO)?.slice(0, 30),
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 300) : undefined,
    horaAparelho: cabecalho(request, HEADER_HORA_APARELHO),
    ip: request.ip,
  }
}

/** Cria ou atualiza o dispositivo da empresa. Devolve o id, ou `undefined` se não foi possível. */
export async function registrarDispositivo(empresaId: string, info: InfoDispositivo): Promise<string | undefined> {
  const chave = `${empresaId}:${info.identificador}`
  const agora = Date.now()
  const emCache = cache.get(chave)
  if (emCache && emCache.ate > agora) return emCache.id
  try {
    const d = await prisma.dispositivoOperacional.upsert({
      where: { empresaId_identificador: { empresaId, identificador: info.identificador } },
      create: {
        empresaId,
        identificador: info.identificador,
        tipo: info.tipo,
        versaoApp: info.versaoApp ?? null,
        ultimoAcessoEm: new Date(agora),
      },
      update: { ultimoAcessoEm: new Date(agora), versaoApp: info.versaoApp ?? undefined, tipo: info.tipo },
      select: { id: true },
    })
    cache.set(chave, { id: d.id, ate: agora + TTL_CACHE_MS })
    return d.id
  } catch (err) {
    console.error('[Checkout] Não foi possível registrar o dispositivo (segue sem bloquear):', err)
    return undefined
  }
}

/** Metadados gravados no apontamento. `desvioRelogioSegundos` ajuda a detectar aparelho com hora errada. */
export function montarMeta(info: InfoDispositivo | null, request: FastifyRequest, agora = new Date()) {
  const meta: Record<string, unknown> = { ip: request.ip }
  const ua = request.headers['user-agent']
  if (typeof ua === 'string') meta.userAgent = ua.slice(0, 300)
  if (info?.versaoApp) meta.versaoApp = info.versaoApp
  if (info?.tipo) meta.tipoDispositivo = info.tipo
  if (info?.horaAparelho) {
    meta.horaAparelho = info.horaAparelho
    const t = Date.parse(info.horaAparelho)
    if (!Number.isNaN(t)) meta.desvioRelogioSegundos = Math.round((t - agora.getTime()) / 1000)
  }
  return meta
}

export class DispositivoError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
    this.name = 'DispositivoError'
  }
}

/** Lista os aparelhos da empresa com o total de apontamentos de cada um. */
export async function listarDispositivos(empresaId: string) {
  const dispositivos = await prisma.dispositivoOperacional.findMany({
    where: { empresaId },
    orderBy: [{ ultimoAcessoEm: { sort: 'desc', nulls: 'last' } }, { criadoEm: 'desc' }],
  })
  if (dispositivos.length === 0) return []
  const totais = await prisma.apontamentoEtapa.groupBy({
    by: ['dispositivoId'],
    where: { empresaId, dispositivoId: { in: dispositivos.map((d) => d.id) } },
    _count: { _all: true },
  })
  const porId = new Map(totais.map((t) => [t.dispositivoId, t._count._all]))
  return dispositivos.map((d) => ({
    id: d.id,
    nome: d.nome,
    identificador: d.identificador,
    tipo: d.tipo,
    versaoApp: d.versaoApp,
    ultimoAcessoEm: d.ultimoAcessoEm,
    criadoEm: d.criadoEm,
    totalApontamentos: porId.get(d.id) ?? 0,
  }))
}

export async function renomearDispositivo(empresaId: string, id: string, nome: string | null) {
  const existente = await prisma.dispositivoOperacional.findFirst({ where: { id, empresaId }, select: { id: true } })
  if (!existente) throw new DispositivoError(404, 'Dispositivo não encontrado')
  const limpo = nome?.trim() ? nome.trim().slice(0, 100) : null
  await prisma.dispositivoOperacional.update({ where: { id }, data: { nome: limpo } })
  return { id, nome: limpo }
}

/** Últimos apontamentos feitos a partir do aparelho, com o nome de quem apontou. */
export async function ultimosApontamentosDoDispositivo(empresaId: string, id: string, limite = 50) {
  const dispositivo = await prisma.dispositivoOperacional.findFirst({ where: { id, empresaId }, select: { id: true } })
  if (!dispositivo) throw new DispositivoError(404, 'Dispositivo não encontrado')
  const apontamentos = await prisma.apontamentoEtapa.findMany({
    where: { empresaId, dispositivoId: id },
    orderBy: { dataHora: 'desc' },
    take: Math.min(Math.max(limite, 1), 200),
    select: {
      id: true,
      tipo: true,
      dataHora: true,
      funcionarioId: true,
      fonteApontamento: true,
      quantidadeProduzida: true,
      quantidadePerda: true,
      metaOrigem: true,
      etapaOrdemProducao: {
        select: { descricao: true, ordemProducao: { select: { numero: true, referenciaExterna: true } } },
      },
    },
  })
  // `funcionarioId` guarda ids de Funcionario e de Usuario; resolve os dois, sempre dentro da empresa.
  const ids = [...new Set(apontamentos.map((a) => a.funcionarioId).filter((x): x is string => !!x))]
  const [funcionarios, usuarios] = ids.length
    ? await Promise.all([
        prisma.funcionario.findMany({ where: { id: { in: ids }, empresaId }, select: { id: true, nome: true } }),
        prisma.usuario.findMany({
          where: { id: { in: ids }, empresas: { some: { empresaId } } },
          select: { id: true, nome: true },
        }),
      ])
    : [[], []]
  const nomes = new Map<string, string>([...usuarios, ...funcionarios].map((p) => [p.id, p.nome]))
  return apontamentos.map((a) => ({
    ...a,
    autorNome: a.funcionarioId ? (nomes.get(a.funcionarioId) ?? null) : null,
  }))
}

export async function montarOrigem(
  request: FastifyRequest,
  empresaId: string,
  fonte: FonteApontamento,
  funcionarioId?: string,
): Promise<OrigemApontamento> {
  const info = lerInfoDispositivo(request)
  const dispositivoId = info ? await registrarDispositivo(empresaId, info) : undefined
  return { fonte, funcionarioId, dispositivoId, meta: montarMeta(info, request) }
}
