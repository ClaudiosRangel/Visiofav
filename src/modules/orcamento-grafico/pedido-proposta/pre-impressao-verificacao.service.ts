/**
 * Verificacao obrigatoria da Pre-impressao e Ficha Master existente do produto.
 *
 * - `obterVerificacao`: situacao gravada, sugestao a partir das respostas do pedido e a faca/arte que o produto
 *   ja tem cadastradas (repeticao), para a Pre-impressao conferir na tela.
 * - `verificarPreImpressao` / `desfazerVerificacao`: o "ok" da Pre-impressao (com log). O Comercial so conclui
 *   a etapa dele com a verificacao feita (fluxo-pedido.service).
 *
 * empresaId EXPLICITO em toda query.
 */
import { prisma } from '../../../lib/prisma'
import {
  MENSAGEM_SEM_VERIFICACAO,
  VerificacaoError,
  lerVerificacao,
  sugerirVerificacao,
  validarVerificacao,
  type Verificacao,
} from './pre-impressao-verificacao.motor'

const ENCERRADOS = ['CANCELADO', 'PERDIDO']

export interface FichaExistente {
  produtoId: string
  produtoCodigo: string
  produtoNome: string
  imagemFaca: string | null
  matriz: string | null
  arte: string | null
  arteRevisao: number | null
  cartao: string | null
  gramatura: string | null
  numCores: number | null
  coresDescricao: string | null
  acabamentos: string | null
}

/** Faca e arte ja cadastradas no produto definitivo do pedido (pelo produto ligado ou pela Sigla Acabado). */
export async function fichaExistenteDoPedido(empresaId: string, pedidoId: string): Promise<FichaExistente | null> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { produtoId: true, siglaAcabado: true },
  })
  if (!p) return null
  const candidatos: Array<{ id: string; codigo: string; nome: string; situacaoCadastro: string | null }> = []
  if (p.produtoId) {
    const prod = await prisma.produto.findFirst({
      where: { id: p.produtoId, empresaId },
      select: { id: true, codigo: true, nome: true, situacaoCadastro: true },
    })
    if (prod) candidatos.push(prod)
  }
  if (p.siglaAcabado) {
    const prod = await prisma.produto.findFirst({
      where: { empresaId, codigo: p.siglaAcabado },
      select: { id: true, codigo: true, nome: true, situacaoCadastro: true },
    })
    if (prod && !candidatos.some((c) => c.id === prod.id)) candidatos.push(prod)
  }
  for (const prod of candidatos) {
    if (prod.situacaoCadastro === 'PROVISORIO') continue
    const [ficha, arte] = await Promise.all([
      prisma.fichaGraficaProduto.findFirst({
        where: { empresaId, produtoId: prod.id },
        select: {
          imagemFaca: true, matrizManual: true, cartao: true, gramatura: true,
          numCores: true, coresDescricao: true, acabamentos: true,
        },
      }),
      prisma.arteRevisaoProduto.findFirst({
        where: { empresaId, produtoId: prod.id, estado: 'APROVADA' },
        orderBy: { numero: 'desc' },
        select: { numero: true, imagens: true },
      }),
    ])
    if (!ficha && !arte) continue
    return {
      produtoId: prod.id,
      produtoCodigo: prod.codigo,
      produtoNome: prod.nome,
      imagemFaca: ficha?.imagemFaca ?? null,
      matriz: ficha?.matrizManual ?? null,
      arte: arte?.imagens?.[0] ?? null,
      arteRevisao: arte?.numero ?? null,
      cartao: ficha?.cartao ?? null,
      gramatura: ficha?.gramatura ?? null,
      numCores: ficha?.numCores ?? null,
      coresDescricao: ficha?.coresDescricao ?? null,
      acabamentos: ficha?.acabamentos ?? null,
    }
  }
  return null
}

export async function obterVerificacao(empresaId: string, pedidoId: string) {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: {
      id: true, situacaoFaca: true, situacaoArte: true, imagemFaca: true, numeroMatriz: true,
      preImpressaoVerificadaEm: true, preImpressaoVerificadaPorId: true, preImpressaoVerificacao: true,
    },
  })
  if (!p) throw new VerificacaoError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')
  const quem = p.preImpressaoVerificadaPorId
    ? await prisma.usuario.findFirst({ where: { id: p.preImpressaoVerificadaPorId }, select: { nome: true } })
    : null
  return {
    verificada: !!p.preImpressaoVerificadaEm,
    verificadaEm: p.preImpressaoVerificadaEm,
    verificadaPorNome: quem?.nome ?? null,
    verificacao: lerVerificacao(p.preImpressaoVerificacao),
    sugestao: sugerirVerificacao(p.situacaoFaca, p.situacaoArte),
    existente: await fichaExistenteDoPedido(empresaId, pedidoId),
    facaDoPedido: p.imagemFaca ?? null,
    numeroMatriz: p.numeroMatriz ?? null,
  }
}

async function registrarLog(empresaId: string, pedidoId: string, estado: string, usuarioId: string, tipoEvento: string, motivo: string, dados?: unknown) {
  await prisma.logPedidoProposta.create({
    data: {
      pedidoPropostaId: pedidoId,
      empresaId,
      estadoAnterior: estado,
      estadoNovo: estado,
      usuarioId,
      tipoEvento,
      origem: `usuario:${usuarioId}`,
      motivo,
      dados: (dados ?? {}) as never,
    } as never,
  })
}

async function carregarAtivo(empresaId: string, pedidoId: string) {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { id: true, estado: true },
  })
  if (!p) throw new VerificacaoError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')
  if (ENCERRADOS.includes(p.estado)) throw new VerificacaoError(409, 'O pedido está encerrado (perdido ou cancelado).', 'PEDIDO_ENCERRADO')
  return p
}

export async function verificarPreImpressao(empresaId: string, pedidoId: string, usuarioId: string, raw: unknown) {
  const v: Verificacao = validarVerificacao(raw)
  const p = await carregarAtivo(empresaId, pedidoId)
  await prisma.pedidoProposta.updateMany({
    where: { id: p.id, empresaId },
    data: {
      preImpressaoVerificadaEm: new Date(),
      preImpressaoVerificadaPorId: usuarioId,
      preImpressaoVerificacao: v as never,
    } as never,
  })
  await registrarLog(
    empresaId, p.id, p.estado, usuarioId, 'PRE_IMPRESSAO_VERIFICADA',
    `Pré-impressão verificada: faca ${v.faca.toLowerCase()}, arte ${v.arte.toLowerCase()}${v.observacao ? ` (${v.observacao})` : ''}.`,
    v,
  )
  return obterVerificacao(empresaId, pedidoId)
}

export async function desfazerVerificacao(empresaId: string, pedidoId: string, usuarioId: string, motivo: string) {
  const m = (motivo ?? '').trim()
  if (m.length < 5) throw new VerificacaoError(400, 'Informe o motivo (mínimo 5 caracteres).', 'MOTIVO_OBRIGATORIO')
  const p = await carregarAtivo(empresaId, pedidoId)
  await prisma.pedidoProposta.updateMany({
    where: { id: p.id, empresaId },
    data: { preImpressaoVerificadaEm: null, preImpressaoVerificadaPorId: null } as never,
  })
  await registrarLog(empresaId, p.id, p.estado, usuarioId, 'PRE_IMPRESSAO_VERIFICACAO_DESFEITA', `Verificação da Pré-impressão desfeita: ${m.slice(0, 400)}`)
  return obterVerificacao(empresaId, pedidoId)
}

/** Usado pelo fluxo: o Comercial so conclui com a verificacao feita. */
export async function exigirPreImpressaoVerificada(empresaId: string, pedidoId: string): Promise<void> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { preImpressaoVerificadaEm: true },
  })
  if (!p?.preImpressaoVerificadaEm) throw new VerificacaoError(409, MENSAGEM_SEM_VERIFICACAO, 'PRE_IMPRESSAO_NAO_VERIFICADA')
}
