/**
 * Serviço de Integração Devolução de Venda → Fiscal
 * Emite NF-e de entrada com finalidade=4 (devolução) referenciando a NF-e de saída original.
 */

import { prisma } from '../../lib/prisma'
import { nfeEmissaoService } from '../fiscal/emissor-dfe/nfe/nfe-emissao.service'
import { crtDaEmpresa } from '../fiscal/reforma-tributaria/reforma-tributaria-config.service'
import { UF_CODES, type DadosNFe, type DadosItemNFe, type DadosEmitenteNFe, type DadosDestinatarioNFe } from '../fiscal/emissor-dfe/nfe/nfe-xml-builder'
import { cfopDevolucaoDeVenda, tributosDaDevolucao, type ItemOriginal } from './devolucao-tributos'

function gerarCNF(): string {
  return String(Math.floor(Math.random() * 99999999)).padStart(8, '0')
}

export interface DadosDevolucaoParaNFe {
  empresaId: string
  vendaEfetivadaId: string
  itens: Array<{
    produtoId: string
    quantidade: number
    precoUnitario: number
    valorTotal: number
  }>
  valorTotal: number
  motivo: string
}

/**
 * Emite NF-e de entrada com finalidade=4 (devolução) referenciando a NF-e de saída original.
 *
 * Fluxo:
 * 1. Busca a NF-e de saída vinculada à VendaEfetivada (chaveAcesso)
 * 2. Monta DadosNFe com tipoOperacao=0 (entrada), finalidade=4 (devolução), nfesReferenciadas=[chave]
 * 3. Usa CFOPs de devolução (1202/2202 estadual/interestadual)
 * 4. Emite via nfeEmissaoService
 */
export async function emitirNFeDevolucao(dados: DadosDevolucaoParaNFe) {
  const { empresaId, vendaEfetivadaId, itens, valorTotal, motivo } = dados

  // 1. Buscar a NF-e de saída original vinculada à venda
  const docFiscalOriginal = await prisma.documentoFiscal.findFirst({
    where: {
      empresaId,
      vendaEfetivadaId,
      tipo: 'NFE',
      status: 'AUTORIZADO',
      tipoOperacao: 1, // Saída
    },
    select: {
      chaveAcesso: true, destCpfCnpj: true, destRazao: true, destUf: true, destIe: true,
      itens: {
        select: {
          produtoId: true, cfop: true, quantidade: true, icmsOrigem: true, icmsCst: true, icmsCsosn: true, icmsBase: true,
          icmsAliquota: true, icmsValor: true, icmsReducao: true, fcpAliquota: true, fcpValor: true, ipiCst: true, ipiBase: true,
          ipiAliquota: true, ipiValor: true, pisCst: true, pisBase: true, pisAliquota: true, pisValor: true, cofinsCst: true,
          cofinsBase: true, cofinsAliquota: true, cofinsValor: true,
        },
      },
    },
  })
  const n = (v: unknown) => (v == null ? 0 : Number(v))
  const originaisPorProduto = new Map<string, ItemOriginal & { cfop: string | null }>()
  for (const i of docFiscalOriginal?.itens ?? []) {
    if (!i.produtoId || originaisPorProduto.has(i.produtoId)) continue
    originaisPorProduto.set(i.produtoId, {
      produtoId: i.produtoId, cfop: i.cfop, quantidade: n(i.quantidade), icmsOrigem: i.icmsOrigem ?? 0,
      icmsCst: i.icmsCst, icmsCsosn: i.icmsCsosn, icmsBase: n(i.icmsBase), icmsAliquota: n(i.icmsAliquota),
      icmsValor: n(i.icmsValor), icmsReducao: n(i.icmsReducao), fcpAliquota: i.fcpAliquota == null ? null : n(i.fcpAliquota),
      fcpValor: i.fcpValor == null ? null : n(i.fcpValor), ipiCst: i.ipiCst, ipiBase: n(i.ipiBase), ipiAliquota: n(i.ipiAliquota),
      ipiValor: n(i.ipiValor), pisCst: i.pisCst, pisBase: n(i.pisBase), pisAliquota: n(i.pisAliquota), pisValor: n(i.pisValor),
      cofinsCst: i.cofinsCst, cofinsBase: n(i.cofinsBase), cofinsAliquota: n(i.cofinsAliquota), cofinsValor: n(i.cofinsValor),
    })
  }

  // Se não encontrar NF-e autorizada, emite sem referência (fallback)
  const chaveReferenciada = docFiscalOriginal?.chaveAcesso || undefined

  // 2. Buscar empresa
  const empresa = await prisma.empresa.findUniqueOrThrow({
    where: { id: empresaId },
    select: {
      id: true, cnpj: true, razaoSocial: true, nomeFantasia: true, inscEstadual: true,
      logradouro: true, numero: true, complemento: true, bairro: true, cidade: true, codigoMunicipio: true,
      uf: true, cep: true, telefone: true, regimeTributario: true, ambienteNFe: true, serieNFe: true,
    },
  })

  // 3. Buscar dados do cliente da venda
  const venda = await prisma.vendaEfetivada.findFirstOrThrow({
    where: { id: vendaEfetivadaId, empresaId },
    select: {
      pedidoVenda: {
        select: {
          clienteId: true,
          cliente: {
            select: {
              cpfCnpj: true, razaoSocial: true, inscEstadual: true, logradouro: true, numero: true, bairro: true, cidade: true,
              uf: true, cep: true, codigoMunicipio: true, indicadorIe: true,
            },
          },
        },
      },
    },
  })

  const cliente = venda.pedidoVenda.cliente
  const ufEmitente = empresa.uf || 'SP'
  const ufCliente = cliente.uf || ufEmitente
  const isInterestadual = ufEmitente !== ufCliente

  // 4. Buscar produtos para montar itens
  const produtoIds = itens.map(i => i.produtoId)
  const produtos = await prisma.produto.findMany({
    where: { id: { in: produtoIds }, empresaId },
    select: { id: true, codigo: true, nome: true, ncm: true, unidade: true },
  })
  const produtoMap = new Map(produtos.map(p => [p.id, p]))

  // 5. Montar DadosNFe para devolução
  const emitente: DadosEmitenteNFe = {
    cnpj: empresa.cnpj,
    razaoSocial: empresa.razaoSocial,
    uf: ufEmitente,
    ie: empresa.inscEstadual || undefined,
    nomeFantasia: empresa.nomeFantasia || undefined,
    crt: await crtDaEmpresa(empresaId, empresa.regimeTributario),
    endereco: {
      logradouro: empresa.logradouro || '',
      numero: empresa.numero || '',
      complemento: empresa.complemento || undefined,
      bairro: empresa.bairro || '',
      codigoMunicipio: empresa.codigoMunicipio || '',
      municipio: empresa.cidade || '',
      uf: ufEmitente,
      cep: empresa.cep || '',
      telefone: empresa.telefone || undefined,
    },
  }

  const destinatario: DadosDestinatarioNFe = {
    cpfCnpj: cliente.cpfCnpj,
    razaoSocial: cliente.razaoSocial,
    uf: ufCliente,
    ie: cliente.inscEstadual || undefined,
    indIEDest: cliente.indicadorIe === 1 || cliente.indicadorIe === 2 || cliente.indicadorIe === 9 ? cliente.indicadorIe : cliente.inscEstadual ? 1 : 9,
    indIEDestInformado: cliente.indicadorIe != null,
    endereco: {
      logradouro: cliente.logradouro || '',
      numero: cliente.numero || '',
      bairro: cliente.bairro || '',
      codigoMunicipio: cliente.codigoMunicipio || '',
      municipio: cliente.cidade || '',
      uf: ufCliente,
      cep: cliente.cep || '',
    },
  }

  // Devolução de venda: CFOP de entrada pelo CFOP da venda (5.101 → 1.201, 6.101 → 2.201, 5.102 → 1.202) e os
  // tributos da nota original, proporcionais à quantidade devolvida. Sem nota original, o motor calcula.
  const itensNFe: DadosItemNFe[] = itens.map((item, index) => {
    const produto = produtoMap.get(item.produtoId)
    const original = originaisPorProduto.get(item.produtoId)
    const tributos = tributosDaDevolucao(original, item.quantidade)
    return {
      nItem: index + 1,
      codigoProd: produto?.codigo || item.produtoId,
      descricao: produto?.nome || 'Produto',
      ncm: produto?.ncm || '00000000',
      cfop: cfopDevolucaoDeVenda(original?.cfop, isInterestadual),
      unidade: produto?.unidade || 'UN',
      quantidade: item.quantidade,
      valorUnitario: item.precoUnitario,
      valorTotal: item.valorTotal,
      ...(tributos ?? {}),
    }
  })

  const cUF = UF_CODES[ufEmitente] || 35

  const dadosNFe: DadosNFe = {
    modelo: 55,
    serie: empresa.serieNFe,
    nNF: 0, // preenchido abaixo
    cUF,
    cNF: gerarCNF(),
    tpEmis: 1,
    ambiente: empresa.ambienteNFe,
    cMunFG: emitente.endereco.codigoMunicipio,
    naturezaOp: 'DEVOLUCAO DE VENDA',
    tipoOperacao: 0, // Entrada
    finalidade: 4,   // Devolução
    dataEmissao: new Date(),
    emitente,
    destinatario,
    itens: itensNFe,
    informacoesAdicionais: `Devolução de mercadoria. Motivo: ${motivo}`,
    nfesReferenciadas: chaveReferenciada ? [chaveReferenciada] : undefined,
  }

  // Próximo número
  const ultimoDoc = await prisma.documentoFiscal.findFirst({
    where: { empresaId, tipo: 'NFE', serie: empresa.serieNFe },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  dadosNFe.nNF = (ultimoDoc?.numero || 0) + 1

  // 6. Emitir
  const resultado = await nfeEmissaoService.emitir({ empresaId, dadosNFe })

  return resultado
}

export const devolucaoFiscalService = { emitirNFeDevolucao }
