/**
 * Sigla Acabado do Pedido/Proposta.
 *
 * A "sigla" é o código de um produto acabado do cadastro (Produto.codigo). Ao definir:
 *  - grava em PedidoProposta.siglaAcabado;
 *  - liga o produto ao pedido quando o pedido ainda não tem produto (nunca troca um já vinculado,
 *    inclusive o provisório da Pré-impressão, para não perder a Ficha Master em rascunho);
 *  - propaga para os itens do(s) orçamento(s) vinculados (ItemOrcamentoGrafico.siglaAcabado).
 * Cadastro rápido: cria um produto acabado mínimo (código + descrição).
 *
 * Isolamento por empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'

export class SiglaAcabadoError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'SiglaAcabadoError'
  }
}

export function normalizarSigla(v: string | null | undefined): string | null {
  const t = (v ?? '').trim()
  return t ? t.slice(0, 60) : null
}

export interface SiglaDefinida {
  siglaAcabado: string | null
  produtoId: string | null
  itensAtualizados: number
}

export async function definirSiglaPedido(
  empresaId: string,
  pedidoId: string,
  siglaBruta: string | null,
): Promise<SiglaDefinida> {
  const sigla = normalizarSigla(siglaBruta)
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { id: true, produtoId: true },
  })
  if (!pedido) throw new SiglaAcabadoError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')

  let produtoDaSigla: { id: string } | null = null
  if (sigla) {
    produtoDaSigla = await prisma.produto.findFirst({
      where: { empresaId, codigo: sigla },
      select: { id: true },
    })
    if (!produtoDaSigla) {
      throw new SiglaAcabadoError(404, `Sigla ${sigla} não encontrada. Cadastre-a em "Nova sigla".`, 'SIGLA_INEXISTENTE')
    }
  }

  const itensAtualizados = await prisma.$transaction(async (tx) => {
    const data: Record<string, unknown> = { siglaAcabado: sigla }
    if (produtoDaSigla && !pedido.produtoId) data.produtoId = produtoDaSigla.id
    await tx.pedidoProposta.updateMany({ where: { id: pedidoId, empresaId }, data })
    const r = await tx.itemOrcamentoGrafico.updateMany({
      where: { empresaId, orcamento: { empresaId, pedidoPropostaId: pedidoId } },
      data: { siglaAcabado: sigla },
    })
    return r.count
  })

  return {
    siglaAcabado: sigla,
    produtoId: pedido.produtoId ?? produtoDaSigla?.id ?? null,
    itensAtualizados,
  }
}

/**
 * Códigos numéricos com mais dígitos que isso não são sequência de sigla: são códigos de barras
 * (EAN-13/GTIN) ou números externos gravados no código do produto e distorciam a sugestão
 * (ex.: 99522336544 → 99522336545).
 */
export const MAX_DIGITOS_SIGLA = 8

/**
 * Próximo código de sigla: maior código só numérico (até MAX_DIGITOS_SIGLA dígitos) + 1, mantendo a
 * largura com zeros à esquerda quando o maior código os tiver (ex.: 00999 → 01000). Códigos com
 * letras ou longos demais são ignorados. Sem nenhum código válido, começa em 1.
 */
export function proximoCodigoDe(codigos: string[]): string {
  const numericos = codigos
    .map((c) => (c ?? '').trim())
    .filter((c) => /^\d+$/.test(c) && c.replace(/^0+/, '').length <= MAX_DIGITOS_SIGLA)
  if (numericos.length === 0) return '1'
  let maior = numericos[0]
  for (const c of numericos) {
    if (BigInt(c) > BigInt(maior) || (BigInt(c) === BigInt(maior) && c.length > maior.length)) maior = c
  }
  const prox = (BigInt(maior) + 1n).toString()
  return maior.startsWith('0') ? prox.padStart(maior.length, '0') : prox
}

export async function proximoCodigoSigla(empresaId: string): Promise<string> {
  // Só os maiores candidatos (por tamanho e valor) para não varrer o cadastro inteiro.
  const linhas = await prisma.$queryRaw<Array<{ codigo: string }>>`
    SELECT codigo FROM produto
    WHERE empresa_id = ${empresaId} AND codigo ~ '^[0-9]+$'
      AND length(ltrim(codigo, '0')) <= ${MAX_DIGITOS_SIGLA}
    ORDER BY length(ltrim(codigo, '0')) DESC, ltrim(codigo, '0') DESC
    LIMIT 5`
  return proximoCodigoDe(linhas.map((l) => l.codigo))
}

/** Cadastro rápido de sigla = produto acabado mínimo. 409 quando o código já existe. */
export async function criarSiglaRapida(
  empresaId: string,
  dados: { codigo: string; descricao: string },
): Promise<{ id: string; codigo: string; nome: string }> {
  const codigo = normalizarSigla(dados.codigo)
  const nome = (dados.descricao ?? '').trim().slice(0, 200)
  if (!codigo) throw new SiglaAcabadoError(400, 'Informe o código da sigla.', 'CODIGO_OBRIGATORIO')
  if (!nome) throw new SiglaAcabadoError(400, 'Informe a descrição da sigla.', 'DESCRICAO_OBRIGATORIA')

  const existe = await prisma.produto.findFirst({ where: { empresaId, codigo }, select: { id: true } })
  if (existe) throw new SiglaAcabadoError(409, `Já existe um produto com o código ${codigo}.`, 'SIGLA_DUPLICADA')

  try {
    return await prisma.produto.create({
      data: {
        empresaId,
        codigo,
        nome,
        status: true,
        situacaoCadastro: 'DEFINITIVO',
        classificacaoPcp: 'PRODUTO_ACABADO',
      } as never,
      select: { id: true, codigo: true, nome: true },
    })
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') {
      throw new SiglaAcabadoError(409, `Já existe um produto com o código ${codigo}.`, 'SIGLA_DUPLICADA')
    }
    throw e
  }
}
