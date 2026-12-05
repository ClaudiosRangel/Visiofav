/**
 * Chat entre o representante e o Comercial, por solicitação (reunião 02/02/2026).
 * Isolamento: empresaId explícito; o representante só acessa solicitações do próprio vendedor.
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
const MAX_TEXTO = 2000

export function validarTexto(texto: string): string {
  const t = (texto ?? '').trim()
  if (t.length < 1) throw new MensagemError(400, 'Escreva a mensagem.', 'TEXTO_VAZIO')
  if (t.length > MAX_TEXTO) throw new MensagemError(400, `A mensagem aceita até ${MAX_TEXTO} caracteres.`, 'TEXTO_LONGO')
  return t
}

/** Solicitação do portal que originou o Pedido/Proposta (id gravado nas observações). */
export async function solicitacaoDoPedido(empresaId: string, pedidoId: string): Promise<string> {
  const p = await prisma.pedidoProposta.findFirst({ where: { id: pedidoId, empresaId }, select: { observacoes: true } })
  if (!p) throw new MensagemError(404, 'Pedido não encontrado.', 'NAO_ENCONTRADO')
  const id = extrairSolicitacaoId(p.observacoes)
  if (!id) throw new MensagemError(409, 'Este pedido não veio do Portal do Representante.', 'SEM_SOLICITACAO')
  return id
}

async function exigirSolicitacaoDoRepresentante(empresaId: string, vendedorId: string, solicitacaoId: string) {
  const s = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { id: solicitacaoId, empresaId, vendedorId },
    select: { id: true, clienteNome: true },
  })
  if (!s) throw new MensagemError(404, 'Solicitação não encontrada.', 'NAO_ENCONTRADO')
  return s
}

export async function listarMensagens(empresaId: string, solicitacaoId: string) {
  return prisma.mensagemPedidoRep.findMany({
    where: { empresaId, solicitacaoId },
    orderBy: { criadoEm: 'asc' },
    take: 500,
    select: { id: true, autorTipo: true, autorNome: true, texto: true, criadoEm: true },
  })
}

export async function listarMensagensDoRepresentante(empresaId: string, vendedorId: string, solicitacaoId: string) {
  await exigirSolicitacaoDoRepresentante(empresaId, vendedorId, solicitacaoId)
  return listarMensagens(empresaId, solicitacaoId)
}

async function gravar(empresaId: string, solicitacaoId: string, autorTipo: AutorTipo, autorNome: string, texto: string) {
  return prisma.mensagemPedidoRep.create({
    data: { empresaId, solicitacaoId, autorTipo, autorNome: autorNome.slice(0, 160) || autorTipo, texto: validarTexto(texto) },
    select: { id: true, autorTipo: true, autorNome: true, texto: true, criadoEm: true },
  })
}

/** Representante escreve; o Comercial é avisado (best-effort). */
export async function enviarDoRepresentante(
  empresaId: string, vendedorId: string, solicitacaoId: string, autorNome: string, texto: string,
) {
  const sol = await exigirSolicitacaoDoRepresentante(empresaId, vendedorId, solicitacaoId)
  const vend = await prisma.vendedor.findFirst({ where: { id: vendedorId, empresaId }, select: { nome: true } })
  const msg = await gravar(empresaId, solicitacaoId, 'REPRESENTANTE', vend?.nome ?? autorNome, texto)
  try {
    const ped = await prisma.pedidoProposta.findFirst({
      where: { empresaId, observacoes: { contains: solicitacaoId } }, select: { id: true },
    })
    await criarNotificacaoComercial({
      empresaId,
      tipo: 'MENSAGEM_REPRESENTANTE',
      titulo: `Mensagem do representante${sol.clienteNome ? ` (${sol.clienteNome})` : ''}`,
      mensagem: msg.texto.slice(0, 200),
      referenciaTipo: ped ? 'PEDIDO_PROPOSTA' : null,
      referenciaId: ped?.id ?? null,
    })
  } catch (e) {
    console.error('⚠️ [mensagens-rep] notificação ao Comercial falhou (ignorada):', (e as Error)?.message)
  }
  return msg
}

/** Comercial responde. */
export async function enviarDoComercial(empresaId: string, solicitacaoId: string, autorNome: string, texto: string) {
  return gravar(empresaId, solicitacaoId, 'COMERCIAL', autorNome, texto)
}
