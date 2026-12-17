/**
 * Resumo TÉCNICO e compacto de um Pedido/Proposta com o orçamento ligado, para a Pré-impressão.
 * Só dados técnicos: NUNCA inclui preço, custo, margem nem valores (a Pré-impressão não precisa deles).
 * empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { operacaoDoPedido, ROTULO_OPERACAO } from '../fluxo-operacao/fluxo-operacao.motor'
import { dataEntregaParaTexto } from './data-entrega'
import { dadosEntregaDoPedido } from './entrega-pedido'
import { PedidoPropostaError } from './pedido-proposta-estado.service'

export interface ItemResumo {
  sequencia: number
  descricao: string | null
  quantidade: number
  papel: string | null
  gramatura: number | null
  numCores: number
  siglaAcabado: string | null
}

export interface ResumoTecnicoPedido {
  pedidoId: string
  numero: number
  cliente: string | null
  produto: string | null
  operacao: string
  rotuloOperacao: string
  tipoEmbalagem: string | null
  quantidade: number | null
  tiragens: string | null
  cartao: string | null
  gramatura: string | null
  medidas: string | null
  variacoesArte: string | null
  acabamentos: string | null
  acondicionamento: string | null
  quantidadePorVolume: string | null
  matriz: string | null
  siglaAcabado: string | null
  dataEntrega: string | null
  exigeAmostra: boolean
  observacoes: string | null
  /** Explicação da arte escrita pelo representante (nova arte/alteração) e áudios gravados. */
  explicacaoArte: string | null
  /** Entregas programadas em texto, local de entrega e endereço do cliente (todos os setores). */
  programacaoEntrega: string | null
  numeroCompraCliente: string | null
  enderecoEntrega: string | null
  enderecoCliente: string | null
  alteracoesRep: Array<{ em: string; itens: Array<{ rotulo: string; antes: string; depois: string }> }>
  audiosExplicacao: Array<{ id: string; nome: string; tipo: string }>
  orcamento: { id: string; numero: number; etapaCalculo: string | null; itens: ItemResumo[] } | null
}

/** Texto compacto dos acabamentos marcados (checklist) + texto livre. */
export function resumirAcabamentos(
  marcados: unknown,
  livre: string | null | undefined,
): string | null {
  const nomes = Array.isArray(marcados)
    ? marcados
        .filter((a): a is { nome: string; marcado?: boolean; detalhe?: string | null } => !!a && typeof a === 'object' && (a as { marcado?: boolean }).marcado === true)
        .map((a) => (a.detalhe ? `${a.nome} (${a.detalhe})` : a.nome))
    : []
  const partes = [...nomes, (livre ?? '').trim()].filter(Boolean)
  return partes.length ? partes.join(', ') : null
}

export async function obterResumoTecnicoPedido(empresaId: string, pedidoId: string): Promise<ResumoTecnicoPedido> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: {
      id: true, numero: true, clienteNome: true, produtoNome: true, tipoEmbalagem: true, quantidade: true,
      tiragensTexto: true, cartao: true, gramatura: true, medidasTexto: true, variacoesArte: true,
      acabamentos: true, acabamentosSelecionados: true, acondicionamento: true, quantidadePorVolume: true,
      matriz: true, numeroMatriz: true, siglaAcabado: true, dataEntrega: true, exigeAmostra: true, observacoes: true,
      orcamentoGraficoId: true,
      tipoPedido: true, tipoPedidoDerivado: true, exigeProva: true, situacaoArte: true,
      alteracaoImpressao: true, solicitaAlteracao: true, explicacaoArte: true, alteracoesRep: true,
    },
  })
  if (!p) throw new PedidoPropostaError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')

  let orcamento: ResumoTecnicoPedido['orcamento'] = null
  if (p.orcamentoGraficoId) {
    const o = await prisma.orcamentoGrafico.findFirst({
      where: { id: p.orcamentoGraficoId, empresaId },
      select: {
        id: true, numero: true, etapaCalculo: true,
        itens: {
          orderBy: { sequencia: 'asc' },
          select: { sequencia: true, descricao: true, quantidade: true, papelDescricao: true, gramatura: true, numCores: true, siglaAcabado: true },
        },
      },
    })
    if (o) {
      orcamento = {
        id: o.id,
        numero: o.numero,
        etapaCalculo: o.etapaCalculo,
        itens: o.itens.map((i) => ({
          sequencia: i.sequencia,
          descricao: i.descricao,
          quantidade: i.quantidade,
          papel: i.papelDescricao,
          gramatura: i.gramatura == null ? null : Number(i.gramatura),
          numCores: i.numCores,
          siglaAcabado: i.siglaAcabado,
        })),
      }
    }
  }

  const audios = await prisma.anexoPedidoProposta.findMany({
    where: { pedidoPropostaId: p.id, empresaId, categoria: 'AUDIO_EXPLICACAO' },
    select: { id: true, nome: true, tipo: true },
    orderBy: { criadoEm: 'asc' },
  })
  const ent = await dadosEntregaDoPedido(empresaId, p.id)
  const op = operacaoDoPedido(p as never)
  return {
    pedidoId: p.id,
    numero: p.numero,
    cliente: p.clienteNome,
    produto: p.produtoNome || p.tipoEmbalagem,
    operacao: op,
    rotuloOperacao: ROTULO_OPERACAO[op],
    tipoEmbalagem: p.tipoEmbalagem,
    quantidade: p.quantidade,
    tiragens: p.tiragensTexto,
    cartao: p.cartao,
    gramatura: p.gramatura,
    medidas: p.medidasTexto,
    variacoesArte: p.variacoesArte,
    acabamentos: resumirAcabamentos(p.acabamentosSelecionados, p.acabamentos),
    acondicionamento: p.acondicionamento,
    quantidadePorVolume: p.quantidadePorVolume,
    matriz: p.numeroMatriz ?? p.matriz ?? null,
    siglaAcabado: p.siglaAcabado,
    dataEntrega: dataEntregaParaTexto(p.dataEntrega),
    exigeAmostra: p.exigeAmostra,
    observacoes: p.observacoes,
    explicacaoArte: p.explicacaoArte ?? null,
    programacaoEntrega: ent?.programacao ?? null,
    numeroCompraCliente: ent?.numeroCompraCliente ?? null,
    enderecoEntrega: ent?.enderecoEntrega ?? null,
    enderecoCliente: ent?.enderecoCliente ?? null,
    alteracoesRep: (Array.isArray(p.alteracoesRep) ? (p.alteracoesRep as never[]) : []).slice(-5),
    audiosExplicacao: audios,
    orcamento,
  }
}
