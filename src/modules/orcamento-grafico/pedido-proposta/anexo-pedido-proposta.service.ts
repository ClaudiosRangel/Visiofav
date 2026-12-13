/**
 * Anexos de imagem do Pedido/Proposta (RFQ) — BYTEA no Neon.
 * Spec comercial-pedido-proposta (Task 4).
 *
 * Regras: até 5 imagens por proposta; só `image/*`; ≤ 10MB. O campo binário
 * `dados` NUNCA é retornado em listagem (servido por rota GET dedicada).
 * Isolamento: toda operação valida o pai (PedidoProposta) por `empresaId`.
 */
import { prisma } from '../../../lib/prisma'
import { PedidoPropostaError } from './pedido-proposta-estado.service'

const LIMITE_ANEXOS = 5
const TAMANHO_MAX = 10 * 1024 * 1024 // 10MB

export class AnexoPropostaError extends PedidoPropostaError {}

/** GERAL (legado/imagens do pedido) | MOCKUP | ARTE (arquivos do estágio na Pré-Impressão). */
export type CategoriaAnexo = 'GERAL' | 'MOCKUP' | 'ARTE' | 'AUDIO_EXPLICACAO'

/** Áudios de explicação da arte (gravados pelo representante): só nesta categoria, até 3. */
export const LIMITE_AUDIOS_EXPLICACAO = 3

/** Garante que o pedido pai existe e pertence à empresa. Retorna o id. */
async function garantirPedidoDaEmpresa(empresaId: string, pedidoId: string): Promise<string> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { id: true },
  })
  if (!p) throw new PedidoPropostaError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')
  return p.id
}

export interface ArquivoAnexo {
  nome: string
  mime: string
  buffer: Buffer
}

const MIME_POR_EXTENSAO: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic', heif: 'image/heif',
  avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
}

/**
 * Tipo do arquivo. Alguns navegadores não informam o tipo (ex.: HEIC no Windows) ou mandam
 * application/octet-stream; nesses casos deduz pela extensão. Tipo informado e válido prevalece.
 */
export function resolverMime(nome: string, mime: string | null | undefined): string {
  const informado = (mime || '').toLowerCase().trim()
  if (informado && informado !== 'application/octet-stream') return informado
  const ext = (nome || '').toLowerCase().split('.').pop() ?? ''
  return MIME_POR_EXTENSAO[ext] ?? informado
}

export async function adicionarAnexo(
  empresaId: string,
  pedidoId: string,
  file: ArquivoAnexo,
  categoria: CategoriaAnexo = 'GERAL',
): Promise<{ id: string }> {
  await garantirPedidoDaEmpresa(empresaId, pedidoId)

  const mime = resolverMime(file.nome, file.mime)
  file = { ...file, mime }
  const ehAudioExplicacao = categoria === 'AUDIO_EXPLICACAO'
  const ehAudio = mime.startsWith('audio/') || mime === 'video/webm' || mime === 'video/mp4'
  if (ehAudioExplicacao !== ehAudio) {
    throw new PedidoPropostaError(400, ehAudioExplicacao ? 'Envie um arquivo de áudio.' : 'Apenas imagens ou arquivos PDF são aceitos.', 'MIME_INVALIDO')
  }
  const ehPdf = mime === 'application/pdf' && file.buffer.subarray(0, 4).toString() === '%PDF'
  if (!ehAudioExplicacao && !mime.startsWith('image/') && !ehPdf) {
    throw new PedidoPropostaError(400, 'Apenas imagens ou arquivos PDF são aceitos.', 'MIME_INVALIDO')
  }
  // SVG pode conter script (abre inline na API); fora por segurança.
  if (mime === 'image/svg+xml') {
    throw new PedidoPropostaError(400, 'SVG não é aceito por segurança. Envie PNG, JPG ou PDF.', 'MIME_INVALIDO')
  }
  if (file.buffer.length === 0) {
    throw new PedidoPropostaError(400, 'Arquivo vazio.', 'ARQUIVO_VAZIO')
  }
  if (file.buffer.length > TAMANHO_MAX) {
    throw new PedidoPropostaError(400, 'Arquivo acima do limite de 10MB.', 'ARQUIVO_GRANDE')
  }

  // Limite por categoria (Mockup e Arte têm 5 arquivos cada; as imagens de alteração do cliente não contam).
  const total = await prisma.anexoPedidoProposta.count({
    where: { pedidoPropostaId: pedidoId, empresaId, categoria },
  })
  const limite = ehAudioExplicacao ? LIMITE_AUDIOS_EXPLICACAO : LIMITE_ANEXOS
  if (total >= limite) {
    throw new PedidoPropostaError(409, `Limite de ${limite} ${ehAudioExplicacao ? 'áudios' : 'imagens'} atingido.`, 'LIMITE_ANEXOS')
  }

  const criado = await prisma.anexoPedidoProposta.create({
    data: {
      pedidoPropostaId: pedidoId,
      empresaId,
      nome: file.nome.slice(0, 255),
      tipo: file.mime.slice(0, 100),
      tamanho: file.buffer.length,
      dados: file.buffer,
      categoria,
    } as never,
    select: { id: true },
  })
  return criado
}

export async function obterAnexoBinario(
  empresaId: string,
  pedidoId: string,
  anexoId: string,
): Promise<{ tipo: string; dados: Buffer; nome: string }> {
  await garantirPedidoDaEmpresa(empresaId, pedidoId)
  const anexo = await prisma.anexoPedidoProposta.findFirst({
    where: { id: anexoId, pedidoPropostaId: pedidoId, empresaId },
    select: { tipo: true, dados: true, nome: true },
  })
  if (!anexo) throw new PedidoPropostaError(404, 'Anexo não encontrado.', 'NAO_ENCONTRADO')
  return { tipo: anexo.tipo, dados: Buffer.from(anexo.dados), nome: anexo.nome }
}

export async function removerAnexo(empresaId: string, pedidoId: string, anexoId: string): Promise<void> {
  await garantirPedidoDaEmpresa(empresaId, pedidoId)
  const anexo = await prisma.anexoPedidoProposta.findFirst({
    where: { id: anexoId, pedidoPropostaId: pedidoId, empresaId },
    select: { id: true },
  })
  if (!anexo) throw new PedidoPropostaError(404, 'Anexo não encontrado.', 'NAO_ENCONTRADO')
  await prisma.anexoPedidoProposta.delete({ where: { id: anexo.id } })
}

/** Lista metadados dos anexos — NUNCA o campo binário `dados`. */
export async function listarAnexosMetadados(
  empresaId: string,
  pedidoId: string,
): Promise<Array<{ id: string; nome: string; tipo: string; tamanho: number; categoria: string; linkId: string | null }>> {
  await garantirPedidoDaEmpresa(empresaId, pedidoId)
  return prisma.anexoPedidoProposta.findMany({
    where: { pedidoPropostaId: pedidoId, empresaId },
    select: { id: true, nome: true, tipo: true, tamanho: true, categoria: true, linkId: true },
    orderBy: { criadoEm: 'asc' },
  })
}

export { LIMITE_ANEXOS, TAMANHO_MAX }
