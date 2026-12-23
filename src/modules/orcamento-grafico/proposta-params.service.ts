/**
 * Dados da proposta comercial do orçamento (fonte única do PDF original e da proposta editada).
 * empresaId explícito em todas as consultas.
 */
import { prisma } from '../../lib/prisma'
import { obterConfigTemplate } from './template-proposta.service'
import { programacaoEntregaDoOrcamento } from './pedido-proposta/entrega-pedido'
import { camposPdfDosItens, montarItensProposta } from './proposta-dados.service'
import type { ParamsPropostaPdf } from './orcamento-grafico-proposta-pdf.service'

export class PropostaParamsError extends Error {
  constructor(public statusCode: number, message: string, public code?: string) {
    super(message)
    this.name = 'PropostaParamsError'
  }
}

export interface MetaProposta {
  numero: number
  versao: number
  clienteNome: string
  clienteEmail: string | null
  empresaRazao: string
  valorTotal: number | null
  temLogo: boolean
}

/** Carrega os dados da proposta do orçamento com o template escolhido (ou o padrão). */
export async function carregarParamsProposta(empresaId: string, orcamentoId: string, templateId?: string | null): Promise<{ params: ParamsPropostaPdf; meta: MetaProposta }> {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: {
      id: true, numero: true, versao: true, status: true, clienteId: true, clienteNome: true, vendedorId: true,
      papelDescricao: true, gramatura: true, numCores: true, cores: true, acabamentos: true, quantidade: true,
      custoMaterial: true, custoMaquina: true, custoAcabamento: true, custoTotal: true, precoVenda: true,
      precoUnitario: true, margemReal: true, variacoes: true, validadeAte: true, observacoes: true, criadoEm: true,
      prazoPagamento: true, valorTotalConsolidado: true,
      tipoEmbalagem: { select: { descricao: true } },
    },
  })
  if (!orc) throw new PropostaParamsError(404, 'Orçamento não encontrado', 'NAO_ENCONTRADO')

  const config = await obterConfigTemplate(empresaId, templateId)
  const [vend, empresa, cliente, itens] = await Promise.all([
    orc.vendedorId ? prisma.vendedor.findFirst({ where: { id: orc.vendedorId, empresaId }, select: { nome: true } }) : null,
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { razaoSocial: true, cnpj: true, telefone: true, email: true, logo: true } }),
    orc.clienteId ? prisma.cliente.findFirst({ where: { id: orc.clienteId, empresaId }, select: { razaoSocial: true, cpfCnpj: true, observacao: true, email: true } }) : null,
    montarItensProposta(empresaId, orcamentoId),
  ])

  const programacaoEntrega = await programacaoEntregaDoOrcamento(empresaId, orcamentoId)
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  const clienteNome = cliente?.razaoSocial ?? orc.clienteNome ?? 'Cliente não informado'
  const params: ParamsPropostaPdf = {
    orcamento: {
      numero: orc.numero,
      versao: orc.versao,
      tipoEmbalagem: orc.tipoEmbalagem?.descricao || 'N/A',
      papelDescricao: orc.papelDescricao,
      gramatura: n(orc.gramatura),
      numCores: orc.numCores,
      cores: orc.cores as never,
      acabamentos: orc.acabamentos as never,
      quantidade: orc.quantidade,
      custoMaterial: n(orc.custoMaterial),
      custoMaquina: n(orc.custoMaquina),
      custoAcabamento: n(orc.custoAcabamento),
      custoTotal: n(orc.custoTotal),
      precoVenda: n(orc.precoVenda),
      precoUnitario: n(orc.precoUnitario),
      margemReal: n(orc.margemReal),
      variacoes: orc.variacoes as never,
      validadeAte: orc.validadeAte,
      observacoes: orc.observacoes,
      criadoEm: orc.criadoEm,
      vendedorNome: vend?.nome ?? null,
      ...(programacaoEntrega ? { programacaoEntrega } : {}),
      ...(camposPdfDosItens(itens, { prazoPagamento: orc.prazoPagamento }) as object),
    },
    cliente: { nome: clienteNome, cnpj: cliente?.cpfCnpj ?? null, observacao: cliente?.observacao ?? null, email: cliente?.email ?? null },
    empresa: {
      razaoSocial: empresa?.razaoSocial || 'Empresa',
      cnpj: empresa?.cnpj,
      telefone: empresa?.telefone,
      email: empresa?.email,
      logoUrl: empresa?.logo || null,
    },
    config,
  }
  return {
    params,
    meta: {
      numero: orc.numero,
      versao: orc.versao,
      clienteNome,
      clienteEmail: cliente?.email ?? null,
      empresaRazao: empresa?.razaoSocial || 'Empresa',
      valorTotal: n(orc.valorTotalConsolidado) ?? itens.valorTotal ?? n(orc.precoVenda),
      temLogo: !!empresa?.logo,
    },
  }
}
