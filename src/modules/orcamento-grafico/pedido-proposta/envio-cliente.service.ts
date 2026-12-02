/**
 * Envios do cliente pelo link de aprovação (observação, alteração de arte/faca, peça piloto).
 *
 * Lado público (por token): registra envios ilimitados com até 4 imagens cada, enquanto o link estiver
 * PENDENTE. Lado interno (autenticado): lista os envios do pedido para Orçamento, Pedido/Proposta e
 * Pré-impressão lerem. Alterações de arte/faca devolvem o pedido à Pré-impressão (mesmo efeito do
 * antigo "solicitar alteração"), sem fechar o link: o cliente ainda pode enviar mais e decidir depois.
 *
 * Isolamento: no lado público a autorização é o token e grava-se o empresaId REAL do pedido; no lado
 * interno, empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { AprovacaoArteError, avaliarLink, type EtapaAprovacao, type StatusLink } from './aprovacao-arte.motor'
import { registrarAprovacaoEtapa } from './aprovacao-etapa.service'
import {
  ehAlteracao,
  MAX_ENVIOS_POR_LINK,
  MAX_IMAGENS_POR_ENVIO,
  ROTULO_TIPO_ENVIO,
  validarEnvio,
  type TipoEnvio,
} from './envio-cliente.motor'
import { registrarEvento, solicitarTransicao } from './servico-eventos.service'
import { isTerminal, type Situacao } from './status-fiel.motor'

const TAMANHO_MAX_IMAGEM = 10 * 1024 * 1024

export interface ArquivoEnvio {
  nome: string
  mime: string
  buffer: Buffer
}

export interface AnexoEnvioView {
  id: string
  nome: string
  tipo: string
}

export interface EnvioView {
  id: string
  tipo: TipoEnvio
  rotuloTipo: string
  texto: string
  autorNome: string | null
  criadoEm: Date
  anexos: AnexoEnvioView[]
}

export interface EnvioInternoView extends EnvioView {
  linkId: string
  etapa: EtapaAprovacao
}

async function linkPorToken(token: string) {
  const link = await prisma.linkAprovacaoArte.findUnique({
    where: { token },
    select: { id: true, empresaId: true, pedidoPropostaId: true, status: true, expiraEm: true, etapa: true },
  })
  if (!link) throw new AprovacaoArteError(404, 'Link não encontrado.', 'NAO_ENCONTRADO')
  return link
}

function rotulo(tipo: string): string {
  return ROTULO_TIPO_ENVIO[tipo as TipoEnvio] ?? tipo
}

async function montarViews(
  empresaId: string,
  pedidoId: string,
  envios: Array<{ id: string; tipo: string; texto: string; autorNome: string | null; criadoEm: Date; linkId: string }>,
): Promise<Array<EnvioView & { linkId: string }>> {
  if (envios.length === 0) return []
  const anexos = await prisma.anexoPedidoProposta.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId, envioId: { in: envios.map((e) => e.id) } },
    select: { id: true, nome: true, tipo: true, envioId: true },
    orderBy: { criadoEm: 'asc' },
  })
  const porEnvio = new Map<string, AnexoEnvioView[]>()
  for (const a of anexos) {
    const k = (a as { envioId?: string | null }).envioId
    if (!k) continue
    const arr = porEnvio.get(k) ?? []
    arr.push({ id: a.id, nome: a.nome, tipo: a.tipo })
    porEnvio.set(k, arr)
  }
  return envios.map((e) => ({
    id: e.id,
    tipo: e.tipo as TipoEnvio,
    rotuloTipo: rotulo(e.tipo),
    texto: e.texto,
    autorNome: e.autorNome,
    criadoEm: e.criadoEm,
    linkId: e.linkId,
    anexos: porEnvio.get(e.id) ?? [],
  }))
}

/** Cliente registra um envio. Só com o link PENDENTE e não expirado. */
export async function registrarEnvioPublico(
  token: string,
  entrada: { tipo: unknown; texto: unknown; nome: unknown; ip?: string; arquivos: ArquivoEnvio[] },
): Promise<{ id: string; imagens: number }> {
  const link = await linkPorToken(token)
  const { estado } = avaliarLink(link.status as StatusLink, link.expiraEm, new Date())
  if (estado === 'EXPIRADO') throw new AprovacaoArteError(410, 'O link de aprovação expirou.', 'LINK_EXPIRADO')
  if (estado !== 'PENDENTE') throw new AprovacaoArteError(409, 'Este link já foi respondido.', 'LINK_JA_RESPONDIDO')

  const valido = validarEnvio({
    tipo: entrada.tipo,
    texto: entrada.texto,
    nome: entrada.nome,
    qtdImagens: entrada.arquivos.length,
  })
  for (const f of entrada.arquivos) {
    if (!(f.mime || '').toLowerCase().startsWith('image/')) {
      throw new AprovacaoArteError(400, 'Envie apenas imagens.', 'MIME_INVALIDO')
    }
    if (f.buffer.length > TAMANHO_MAX_IMAGEM) {
      throw new AprovacaoArteError(400, 'Imagem acima do limite de 10MB.', 'ARQUIVO_GRANDE')
    }
  }
  const jaEnviados = await prisma.envioLinkAprovacao.count({
    where: { empresaId: link.empresaId, pedidoPropostaId: link.pedidoPropostaId, linkId: link.id },
  })
  if (jaEnviados >= MAX_ENVIOS_POR_LINK) {
    throw new AprovacaoArteError(409, 'Limite de envios deste link atingido. Fale com seu contato comercial.', 'LIMITE_ENVIOS')
  }

  const etapa = ((link.etapa as string | null) ?? 'ARTE') as EtapaAprovacao
  const envio = await prisma.$transaction(async (tx) => {
    const criado = await tx.envioLinkAprovacao.create({
      data: {
        empresaId: link.empresaId,
        pedidoPropostaId: link.pedidoPropostaId,
        linkId: link.id,
        tipo: valido.tipo,
        texto: valido.texto,
        autorNome: valido.nome,
        autorIp: entrada.ip?.slice(0, 64) ?? null,
      },
      select: { id: true },
    })
    for (const f of entrada.arquivos) {
      await tx.anexoPedidoProposta.create({
        data: {
          pedidoPropostaId: link.pedidoPropostaId,
          empresaId: link.empresaId,
          nome: (f.nome || 'imagem').slice(0, 255),
          tipo: f.mime.slice(0, 100),
          tamanho: f.buffer.length,
          dados: f.buffer,
          categoria: 'ALTERACAO_CLIENTE',
          linkId: link.id,
          envioId: criado.id,
        } as never,
      })
    }
    if (ehAlteracao(valido.tipo)) {
      await tx.linkAprovacaoArte.update({ where: { id: link.id }, data: { motivoAjuste: valido.texto.slice(0, 500) } })
    }
    return criado
  })

  await aplicarEfeitos(link.empresaId, link.pedidoPropostaId, etapa, envio.id, valido)
  return { id: envio.id, imagens: entrada.arquivos.length }
}

/** Efeitos no pedido (best-effort: o envio já está gravado e nunca é desfeito por falha aqui). */
async function aplicarEfeitos(
  empresaId: string,
  pedidoId: string,
  etapa: EtapaAprovacao,
  envioId: string,
  e: { tipo: TipoEnvio; texto: string; nome: string },
): Promise<void> {
  try {
    await registrarEvento({
      empresaId,
      pedidoId,
      tipoEvento: 'ENVIO_CLIENTE',
      origem: 'modulo:aprovacao-cliente',
      dados: { envioId, tipo: e.tipo, nome: e.nome },
      idempotenciaChave: `envio-cliente-${envioId}`,
    })
  } catch (err) {
    console.error('⚠️ [envio-cliente] evento ENVIO_CLIENTE falhou (ignorado):', (err as Error)?.message)
  }
  if (!ehAlteracao(e.tipo)) return
  try {
    await registrarAprovacaoEtapa({
      empresaId, pedidoId, etapa, status: 'ALTERACAO', forma: 'CLIENTE_LINK', por: e.nome, motivo: e.texto,
      aplicarEfeitosNoPedido: false,
    })
  } catch (err) {
    console.error('⚠️ [envio-cliente] registro de alteração no estágio falhou (ignorado):', (err as Error)?.message)
  }
  try {
    const pedido = await prisma.pedidoProposta.findFirst({
      where: { id: pedidoId, empresaId },
      select: { situacaoInterna: true },
    })
    const sit = (pedido?.situacaoInterna as Situacao) ?? null
    if (!(sit && isTerminal(sit))) {
      await solicitarTransicao({
        empresaId,
        pedidoId,
        destino: { setor: 'PRE_IMPRESSAO' },
        origem: 'modulo:aprovacao-cliente',
        motivo: `${rotulo(e.tipo)}: ${e.texto}`.slice(0, 500),
        idempotenciaChave: `envio-cliente-devolver-${envioId}`,
        intencao: 'DEVOLVER',
      })
    }
  } catch (err) {
    console.error('⚠️ [envio-cliente] devolução à pré-impressão falhou (ignorado):', (err as Error)?.message)
  }
}

/** Envios já feitos neste link (para o cliente rever o que mandou). Sem IP. */
export async function listarEnviosPublico(token: string): Promise<EnvioView[]> {
  const link = await linkPorToken(token)
  const envios = await prisma.envioLinkAprovacao.findMany({
    where: { empresaId: link.empresaId, pedidoPropostaId: link.pedidoPropostaId, linkId: link.id },
    orderBy: { criadoEm: 'desc' },
    select: { id: true, tipo: true, texto: true, autorNome: true, criadoEm: true, linkId: true },
  })
  const views = await montarViews(link.empresaId, link.pedidoPropostaId, envios)
  return views.map(({ linkId: _l, ...resto }) => resto)
}

/** Todos os envios do pedido (todos os links), para Orçamento / Pedido-Proposta / Pré-impressão. */
export async function listarEnviosDoPedido(empresaId: string, pedidoId: string): Promise<EnvioInternoView[]> {
  const pedido = await prisma.pedidoProposta.findFirst({ where: { id: pedidoId, empresaId }, select: { id: true } })
  if (!pedido) throw new AprovacaoArteError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  const envios = await prisma.envioLinkAprovacao.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId },
    orderBy: { criadoEm: 'desc' },
    select: { id: true, tipo: true, texto: true, autorNome: true, criadoEm: true, linkId: true },
  })
  const views = await montarViews(empresaId, pedidoId, envios)
  const links = await prisma.linkAprovacaoArte.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId },
    select: { id: true, etapa: true },
  })
  const etapaDoLink = new Map(links.map((l) => [l.id, ((l.etapa as string | null) ?? 'ARTE') as EtapaAprovacao]))
  return views.map((v) => ({ ...v, etapa: etapaDoLink.get(v.linkId) ?? 'ARTE' }))
}

export { MAX_IMAGENS_POR_ENVIO }
