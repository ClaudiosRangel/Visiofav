/**
 * Chat entre o representante e o Comercial, por solicitação (reunião 02/02/2026).
 * Isolamento: empresaId explícito; o representante só acessa solicitações do próprio vendedor.
 *
 * Leitura: ao abrir a conversa, as mensagens do OUTRO lado ficam com `lidaEm`.
 * Edição/exclusão: só o autor, e só enquanto o outro lado não leu.
 * Reações: cada lado reage às mensagens do outro (AMEI, JOIA, BELEZA); clicar de novo remove.
 */
import { prisma } from '../../../lib/prisma'
import { criarNotificacaoComercial } from '../../orcamento-grafico/handoff-comercial/notificacao-comercial.service'
import { extrairSolicitacaoId } from '../../orcamento-grafico/pedido-proposta/encaminhar-orcamento.service'

export class MensagemError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'MensagemError'
  }
}

export type AutorTipo = 'REPRESENTANTE' | 'COMERCIAL'
export const REACOES = ['AMEI', 'JOIA', 'BELEZA'] as const
export type Reacao = (typeof REACOES)[number]
const MAX_TEXTO = 2000
export const TAMANHO_MAX_ANEXO_CHAT = 10 * 1024 * 1024
export const MAX_DURACAO_AUDIO_SEG = 600

const outroLado = (t: AutorTipo): AutorTipo => (t === 'REPRESENTANTE' ? 'COMERCIAL' : 'REPRESENTANTE')

/** Anexo de uma mensagem: 1 imagem (sem SVG) ou 1 áudio. */
export interface ArquivoMensagem {
  nome: string
  mime: string
  buffer: Buffer
  duracaoSeg?: number | null
}

/** Texto opcional quando há anexo; sem anexo continua obrigatório. */
export function textoDaMensagem(texto: string | undefined, temAnexo: boolean): string {
  const t = (texto ?? '').trim()
  if (temAnexo && t.length === 0) return ''
  return validarTexto(t)
}

/** Valida o tipo/tamanho do anexo e devolve o mime normalizado. */
export function validarAnexoMensagem(a: ArquivoMensagem): string {
  const mime = (a.mime || '').toLowerCase().split(';')[0].trim()
  const ehImagem = mime.startsWith('image/') && mime !== 'image/svg+xml'
  const ehAudio = mime.startsWith('audio/') || mime === 'video/webm' || mime === 'video/mp4'
  if (!ehImagem && !ehAudio) {
    throw new MensagemError(400, 'Envie uma imagem (PNG, JPG...) ou um áudio.', 'ANEXO_INVALIDO')
  }
  if (a.buffer.length === 0) throw new MensagemError(400, 'Arquivo vazio.', 'ANEXO_VAZIO')
  if (a.buffer.length > TAMANHO_MAX_ANEXO_CHAT) {
    throw new MensagemError(400, 'O arquivo passa do limite de 10MB.', 'ANEXO_GRANDE')
  }
  return mime
}

export function validarTexto(texto: string): string {
  const t = (texto ?? '').trim()
  if (t.length < 1) throw new MensagemError(400, 'Escreva a mensagem.', 'TEXTO_VAZIO')
  if (t.length > MAX_TEXTO) throw new MensagemError(400, `A mensagem aceita até ${MAX_TEXTO} caracteres.`, 'TEXTO_LONGO')
  return t
}

/** Quem está agindo na conversa. `autorId` = usuário do ERP ou vendedor do portal. */
export interface Ator {
  tipo: AutorTipo
  autorId: string
  nome: string
}

const SELECT_MSG = {
  id: true, autorTipo: true, autorNome: true, autorId: true, texto: true,
  criadoEm: true, lidaEm: true, editadaEm: true, reacoes: true,
  anexos: { select: { id: true, nome: true, tipo: true, tamanho: true, duracaoSeg: true }, orderBy: { criadoEm: 'asc' as const } },
} as const

type MsgDb = { id: string; autorTipo: string; autorNome: string; autorId: string | null; texto: string; criadoEm: Date; lidaEm: Date | null; editadaEm: Date | null; reacoes: unknown; anexos?: Array<{ id: string; nome: string; tipo: string; tamanho: number; duracaoSeg: number | null }> }

/** Formato devolvido à tela: diz se o leitor pode editar/excluir aquela mensagem. */
export function paraTela(m: MsgDb, ator: Ator) {
  const minha = m.autorTipo === ator.tipo && (m.autorId == null || m.autorId === ator.autorId)
  const reacoes = (m.reacoes && typeof m.reacoes === 'object' ? m.reacoes : {}) as Partial<Record<AutorTipo, Reacao>>
  return {
    id: m.id,
    autorTipo: m.autorTipo,
    autorNome: m.autorNome,
    texto: m.texto,
    criadoEm: m.criadoEm,
    lidaEm: m.lidaEm,
    editadaEm: m.editadaEm,
    reacoes,
    anexos: m.anexos ?? [],
    podeAlterar: minha && !m.lidaEm,
  }
}

/** Solicitação do portal que originou o Pedido/Proposta (id gravado nas observações). */
export async function solicitacaoDoPedido(empresaId: string, pedidoId: string): Promise<string> {
  const p = await prisma.pedidoProposta.findFirst({ where: { id: pedidoId, empresaId }, select: { observacoes: true } })
  if (!p) throw new MensagemError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  const id = extrairSolicitacaoId(p.observacoes)
  if (!id) throw new MensagemError(409, 'Este pedido não veio do Portal do Representante.', 'SEM_SOLICITACAO')
  return id
}

/** Solicitação do portal ligada a um orçamento gráfico (null se o orçamento não veio do portal). */
export async function solicitacaoDoOrcamento(empresaId: string, orcamentoId: string): Promise<string | null> {
  const s = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { empresaId, orcamentoGraficoId: orcamentoId },
    orderBy: { criadoEm: 'desc' },
    select: { id: true },
  })
  return s?.id ?? null
}

/** Garante que a solicitação existe na empresa (lado Comercial). */
export async function exigirSolicitacao(empresaId: string, solicitacaoId: string) {
  const s = await prisma.solicitacaoOrcamentoRep.findFirst({ where: { id: solicitacaoId, empresaId }, select: { id: true } })
  if (!s) throw new MensagemError(404, 'Solicitação não encontrada.', 'NAO_ENCONTRADO')
}

async function exigirSolicitacaoDoRepresentante(empresaId: string, vendedorId: string, solicitacaoId: string) {
  const s = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { id: solicitacaoId, empresaId, vendedorId },
    select: { id: true, clienteNome: true },
  })
  if (!s) throw new MensagemError(404, 'Solicitação não encontrada.', 'NAO_ENCONTRADO')
  return s
}

/** Lista a conversa e marca como lidas as mensagens do outro lado. */
export async function listarMensagens(empresaId: string, solicitacaoId: string, ator: Ator) {
  await prisma.mensagemPedidoRep.updateMany({
    where: { empresaId, solicitacaoId, autorTipo: outroLado(ator.tipo), lidaEm: null },
    data: { lidaEm: new Date() },
  })
  const msgs = await prisma.mensagemPedidoRep.findMany({
    where: { empresaId, solicitacaoId },
    orderBy: { criadoEm: 'asc' },
    take: 500,
    select: SELECT_MSG,
  })
  return msgs.map((m) => paraTela(m, ator))
}

export async function listarMensagensDoRepresentante(empresaId: string, vendedorId: string, solicitacaoId: string, ator: Ator) {
  await exigirSolicitacaoDoRepresentante(empresaId, vendedorId, solicitacaoId)
  return listarMensagens(empresaId, solicitacaoId, ator)
}

async function gravar(empresaId: string, solicitacaoId: string, ator: Ator, texto: string, anexo?: ArquivoMensagem | null) {
  const mime = anexo ? validarAnexoMensagem(anexo) : null
  const m = await prisma.mensagemPedidoRep.create({
    data: {
      empresaId, solicitacaoId, autorTipo: ator.tipo, autorId: ator.autorId,
      autorNome: ator.nome.slice(0, 160) || ator.tipo, texto: textoDaMensagem(texto, !!anexo),
      ...(anexo && mime
        ? {
            anexos: {
              create: [{
                empresaId,
                nome: (anexo.nome || 'anexo').slice(0, 255),
                tipo: mime.slice(0, 100),
                tamanho: anexo.buffer.length,
                duracaoSeg: anexo.duracaoSeg && anexo.duracaoSeg > 0 ? Math.min(Math.round(anexo.duracaoSeg), MAX_DURACAO_AUDIO_SEG) : null,
                dados: anexo.buffer,
              }],
            },
          }
        : {}),
    },
    select: SELECT_MSG,
  })
  return paraTela(m, ator)
}

/** Descrição curta para resumo/notificação quando a mensagem não tem texto. */
export function descricaoDaMensagem(texto: string, tipoAnexo?: string | null): string {
  if (texto.trim()) return texto
  if (!tipoAnexo) return ''
  return tipoAnexo.startsWith('audio/') || tipoAnexo.startsWith('video/') ? '🎤 Áudio' : '📷 Imagem'
}

/** Binário de um anexo, só da conversa informada (isolamento por empresa + solicitação). */
export async function obterAnexoMensagem(empresaId: string, solicitacaoId: string, mensagemId: string, anexoId: string) {
  const a = await prisma.anexoMensagemRep.findFirst({
    where: { id: anexoId, mensagemId, empresaId, mensagem: { empresaId, solicitacaoId } },
    select: { nome: true, tipo: true, dados: true },
  })
  if (!a) throw new MensagemError(404, 'Anexo não encontrado.', 'NAO_ENCONTRADO')
  return { nome: a.nome, tipo: a.tipo, dados: Buffer.from(a.dados) }
}

/** Representante escreve; o Comercial é avisado (best-effort). */
export async function enviarDoRepresentante(empresaId: string, vendedorId: string, solicitacaoId: string, texto: string, anexo?: ArquivoMensagem | null) {
  const sol = await exigirSolicitacaoDoRepresentante(empresaId, vendedorId, solicitacaoId)
  const vend = await prisma.vendedor.findFirst({ where: { id: vendedorId, empresaId }, select: { nome: true } })
  const msg = await gravar(empresaId, solicitacaoId, { tipo: 'REPRESENTANTE', autorId: vendedorId, nome: vend?.nome ?? 'Representante' }, texto, anexo)
  try {
    const ped = await prisma.pedidoProposta.findFirst({
      where: { empresaId, observacoes: { contains: solicitacaoId } }, select: { id: true },
    })
    await criarNotificacaoComercial({
      empresaId,
      tipo: 'MENSAGEM_REPRESENTANTE',
      titulo: `Mensagem do representante${sol.clienteNome ? ` (${sol.clienteNome})` : ''}`,
      mensagem: descricaoDaMensagem(msg.texto, msg.anexos[0]?.tipo).slice(0, 200),
      referenciaTipo: ped ? 'PEDIDO_PROPOSTA' : null,
      referenciaId: ped?.id ?? null,
    })
  } catch (e) {
    console.error('⚠️ [mensagens-rep] notificação ao Comercial falhou (ignorada):', (e as Error)?.message)
  }
  return msg
}

/** Comercial responde. */
export async function enviarDoComercial(empresaId: string, solicitacaoId: string, ator: Ator, texto: string, anexo?: ArquivoMensagem | null) {
  await exigirSolicitacao(empresaId, solicitacaoId)
  return gravar(empresaId, solicitacaoId, ator, texto, anexo)
}

async function minhaMensagemNaoLida(empresaId: string, solicitacaoId: string, mensagemId: string, ator: Ator) {
  const m = await prisma.mensagemPedidoRep.findFirst({ where: { id: mensagemId, empresaId, solicitacaoId }, select: SELECT_MSG })
  if (!m) throw new MensagemError(404, 'Mensagem não encontrada.', 'NAO_ENCONTRADO')
  const minha = m.autorTipo === ator.tipo && (m.autorId == null || m.autorId === ator.autorId)
  if (!minha) throw new MensagemError(403, 'Só quem escreveu pode alterar a mensagem.', 'NAO_E_AUTOR')
  if (m.lidaEm) throw new MensagemError(409, 'A mensagem já foi vista e não pode mais ser alterada.', 'JA_LIDA')
  return m
}

export async function editarMensagem(empresaId: string, solicitacaoId: string, mensagemId: string, ator: Ator, texto: string) {
  await minhaMensagemNaoLida(empresaId, solicitacaoId, mensagemId, ator)
  const t = validarTexto(texto)
  // `lidaEm: null` no where evita corrida com a leitura do outro lado.
  const r = await prisma.mensagemPedidoRep.updateMany({
    where: { id: mensagemId, empresaId, solicitacaoId, lidaEm: null },
    data: { texto: t, editadaEm: new Date() },
  })
  if (r.count === 0) throw new MensagemError(409, 'A mensagem já foi vista e não pode mais ser alterada.', 'JA_LIDA')
  const m = await prisma.mensagemPedidoRep.findFirstOrThrow({ where: { id: mensagemId, empresaId }, select: SELECT_MSG })
  return paraTela(m, ator)
}

export async function excluirMensagem(empresaId: string, solicitacaoId: string, mensagemId: string, ator: Ator) {
  await minhaMensagemNaoLida(empresaId, solicitacaoId, mensagemId, ator)
  const r = await prisma.mensagemPedidoRep.deleteMany({ where: { id: mensagemId, empresaId, solicitacaoId, lidaEm: null } })
  if (r.count === 0) throw new MensagemError(409, 'A mensagem já foi vista e não pode mais ser excluída.', 'JA_LIDA')
  return { ok: true }
}

/** Reage a uma mensagem do outro lado. A mesma reação de novo remove; `null` remove. */
export async function reagirMensagem(empresaId: string, solicitacaoId: string, mensagemId: string, ator: Ator, reacao: Reacao | null) {
  const m = await prisma.mensagemPedidoRep.findFirst({ where: { id: mensagemId, empresaId, solicitacaoId }, select: SELECT_MSG })
  if (!m) throw new MensagemError(404, 'Mensagem não encontrada.', 'NAO_ENCONTRADO')
  if (m.autorTipo === ator.tipo) throw new MensagemError(400, 'Reaja às mensagens do outro lado.', 'PROPRIA_MENSAGEM')
  const atuais = { ...((m.reacoes && typeof m.reacoes === 'object' ? m.reacoes : {}) as Record<string, string>) }
  if (!reacao || atuais[ator.tipo] === reacao) delete atuais[ator.tipo]
  else atuais[ator.tipo] = reacao
  const atualizada = await prisma.mensagemPedidoRep.update({
    where: { id: mensagemId },
    data: { reacoes: atuais, lidaEm: m.lidaEm ?? new Date() },
    select: SELECT_MSG,
  })
  return paraTela(atualizada, ator)
}

export interface ConversaResumo {
  solicitacaoId: string
  clienteNome: string | null
  descricao: string | null
  naoLidas: number
  ultimaMensagem: string
  ultimaAutorTipo: string
  ultimaEm: Date
  orcamentoGraficoId: string | null
  numeroOrcamento: number | null
  pedidoPropostaId: string | null
}

/**
 * Conversas mais recentes do leitor, com o número de mensagens não lidas (do outro lado).
 * Representante: só as solicitações do próprio vendedor.
 */
export async function resumoConversas(empresaId: string, leitor: AutorTipo, vendedorId?: string, limite = 30) {
  const filtroSol = vendedorId
    ? await prisma.solicitacaoOrcamentoRep.findMany({ where: { empresaId, vendedorId }, select: { id: true } })
    : null
  const idsPermitidos = filtroSol ? filtroSol.map((s) => s.id) : undefined
  if (idsPermitidos && idsPermitidos.length === 0) return { totalNaoLidas: 0, conversas: [] as ConversaResumo[] }

  const baseWhere = { empresaId, ...(idsPermitidos ? { solicitacaoId: { in: idsPermitidos } } : {}) }

  const [naoLidasPorSol, ultimasPorSol] = await Promise.all([
    prisma.mensagemPedidoRep.groupBy({
      by: ['solicitacaoId'],
      where: { ...baseWhere, autorTipo: outroLado(leitor), lidaEm: null },
      _count: { _all: true },
    }),
    prisma.mensagemPedidoRep.groupBy({
      by: ['solicitacaoId'],
      where: baseWhere,
      _max: { criadoEm: true },
      orderBy: { _max: { criadoEm: 'desc' } },
      take: limite,
    }),
  ])

  const naoLidas = new Map(naoLidasPorSol.map((r) => [r.solicitacaoId, r._count._all]))
  const totalNaoLidas = naoLidasPorSol.reduce((s, r) => s + r._count._all, 0)
  // Conversas com não lidas sempre entram, mesmo fora das mais recentes.
  const ids = Array.from(new Set([...naoLidasPorSol.map((r) => r.solicitacaoId), ...ultimasPorSol.map((r) => r.solicitacaoId)]))
  if (ids.length === 0) return { totalNaoLidas: 0, conversas: [] as ConversaResumo[] }

  const [sols, ultimas, pedidos] = await Promise.all([
    prisma.solicitacaoOrcamentoRep.findMany({
      where: { empresaId, id: { in: ids } },
      select: { id: true, clienteNome: true, produtoNome: true, tipoEmbalagem: true, orcamentoGraficoId: true },
    }),
    prisma.mensagemPedidoRep.findMany({
      where: { empresaId, solicitacaoId: { in: ids } },
      orderBy: { criadoEm: 'desc' },
      distinct: ['solicitacaoId'],
      select: { solicitacaoId: true, texto: true, autorTipo: true, criadoEm: true, anexos: { select: { tipo: true }, take: 1 } },
    }),
    leitor === 'COMERCIAL'
      ? prisma.pedidoProposta.findMany({
          where: { empresaId, OR: ids.map((id) => ({ observacoes: { contains: id } })) },
          select: { id: true, observacoes: true },
        })
      : Promise.resolve([] as Array<{ id: string; observacoes: string | null }>),
  ])

  const orcIds = sols.map((s) => s.orcamentoGraficoId).filter((x): x is string => !!x)
  const orcs = orcIds.length
    ? await prisma.orcamentoGrafico.findMany({ where: { empresaId, id: { in: orcIds } }, select: { id: true, numero: true } })
    : []
  const numeroOrc = new Map(orcs.map((o) => [o.id, o.numero]))
  const solMap = new Map(sols.map((s) => [s.id, s]))
  const ultMap = new Map(ultimas.map((u) => [u.solicitacaoId, u]))
  const pedidoDe = (sid: string) => pedidos.find((p) => extrairSolicitacaoId(p.observacoes) === sid)?.id ?? null

  const conversas: ConversaResumo[] = ids
    .map((sid) => {
      const s = solMap.get(sid)
      const u = ultMap.get(sid)
      if (!u) return null
      return {
        solicitacaoId: sid,
        clienteNome: s?.clienteNome ?? null,
        descricao: s?.produtoNome || s?.tipoEmbalagem || null,
        naoLidas: naoLidas.get(sid) ?? 0,
        ultimaMensagem: descricaoDaMensagem(u.texto, u.anexos[0]?.tipo).slice(0, 140),
        ultimaAutorTipo: u.autorTipo,
        ultimaEm: u.criadoEm,
        orcamentoGraficoId: s?.orcamentoGraficoId ?? null,
        numeroOrcamento: s?.orcamentoGraficoId ? numeroOrc.get(s.orcamentoGraficoId) ?? null : null,
        pedidoPropostaId: pedidoDe(sid),
      }
    })
    .filter((c): c is ConversaResumo => !!c)
    .sort((a, b) => (b.naoLidas > 0 ? 1 : 0) - (a.naoLidas > 0 ? 1 : 0) || +b.ultimaEm - +a.ultimaEm)

  return { totalNaoLidas, conversas }
}

/** Não lidas de uma solicitação, para o leitor (badge no orçamento/pedido). */
export async function naoLidasDaSolicitacao(empresaId: string, solicitacaoId: string, leitor: AutorTipo) {
  return prisma.mensagemPedidoRep.count({ where: { empresaId, solicitacaoId, autorTipo: outroLado(leitor), lidaEm: null } })
}
