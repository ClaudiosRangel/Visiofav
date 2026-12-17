/**
 * NF-e da venda antes de emitir: monta o pedido como a emissão faz e devolve o que a nota vai conter
 * (itens com bases e impostos, totais, transporte, cobrança, XML) + as pendências do cadastro dos
 * produtos, para o usuário corrigir antes. Não assina, não grava e não transmite.
 *
 * Isolamento: empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { calcularTotaisNFe, type DadosItemNFe } from '../emissor-dfe/nfe/nfe-xml-builder'
import { danfePdfService, type DanfeDocumento } from '../emissor-dfe/nfe/danfe-pdf.service'
import { gerarDanfeRetrato, lerNFeDoXml } from '../emissor-dfe/nfe/danfe-retrato'
import { preVisualizarParaVenda, type PedidoVendaComItens } from './venda-fiscal.service'
import { naturezaDeVenda } from '../motor-tributario/cenario-fiscal.service'

export class PreVisualizacaoError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

/** Pedido no formato da emissão (itens com produto + frete, transportadora, observação e entrega). */
export async function pedidoParaFiscal(empresaId: string, pedidoVendaId: string): Promise<PedidoVendaComItens & { status: string }> {
  const pedido = await prisma.pedidoVenda.findFirst({
    where: { id: pedidoVendaId, empresaId },
    include: {
      itens: {
        include: {
          produto: { select: { id: true, codigo: true, nome: true, unidade: true, ncm: true, cfopEstadual: true, cfopInterest: true } },
        },
      },
      transportadora: true,
    },
  })
  if (!pedido) throw new PreVisualizacaoError(404, 'Pedido não encontrado')
  return {
    id: pedido.id,
    numero: pedido.numero,
    status: pedido.status,
    clienteId: pedido.clienteId,
    valorTotal: pedido.valorTotal,
    modalidadeFrete: pedido.modalidadeFrete,
    observacaoNota: pedido.observacaoNota,
    numeroPedidoCliente: pedido.numeroPedidoCliente,
    enderecoEntrega: pedido.enderecoEntrega,
    transportadora: pedido.transportadora,
    itens: pedido.itens.map((i) => ({
      produtoId: i.produtoId,
      quantidade: i.quantidade,
      precoFinal: i.precoFinal,
      valorTotal: i.valorTotal,
      frete: i.frete,
      seguro: i.seguro,
      outrasDespesas: i.outrasDespesas,
      unidade: i.unidade,
      produto: i.produto,
    })),
  }
}

export interface ProblemaProduto {
  campo: string
  mensagem: string
  severidade: 'erro' | 'aviso'
}

/** Configuração fiscal mínima de cada produto do pedido para emitir a NF-e. */
export async function pendenciasFiscaisDosProdutos(empresaId: string, produtoIds: string[]) {
  const ids = [...new Set(produtoIds)]
  const [produtos, natureza] = await Promise.all([
    prisma.produto.findMany({
      where: { empresaId, id: { in: ids } },
      select: { id: true, codigo: true, nome: true, ncm: true, unidade: true, cfopEstadual: true, cfopInterest: true, origemProd: true, cst: true, csosn: true },
    }),
    naturezaDeVenda(empresaId).catch(() => null),
  ])
  const ncms = [...new Set(produtos.map((p) => (p.ncm ?? '').replace(/\D/g, '')).filter((n) => n.length === 8))]
  const ncmCadastrados = new Set(
    (await prisma.ncm.findMany({ where: { codigo: { in: ncms } }, select: { codigo: true } })).map((n) => n.codigo),
  )
  return produtos.map((p) => {
    const problemas: ProblemaProduto[] = []
    const ncm = (p.ncm ?? '').replace(/\D/g, '')
    if (ncm.length !== 8) problemas.push({ campo: 'ncm', mensagem: 'NCM não informado (a nota sairia com 00000000 e seria rejeitada)', severidade: 'erro' })
    else if (!ncmCadastrados.has(ncm)) problemas.push({ campo: 'ncm', mensagem: `NCM ${ncm} não existe na tabela de NCM`, severidade: 'erro' })
    if (!p.unidade?.trim()) problemas.push({ campo: 'unidade', mensagem: 'Unidade comercial não informada', severidade: 'erro' })
    if (!natureza) {
      // Sem a natureza de venda ligada, CFOP e CST vêm do produto.
      if (!p.cfopEstadual) problemas.push({ campo: 'cfopEstadual', mensagem: 'CFOP dentro do estado não informado (usaria 5102)', severidade: 'aviso' })
      if (!p.cfopInterest) problemas.push({ campo: 'cfopInterest', mensagem: 'CFOP fora do estado não informado (usaria 6102)', severidade: 'aviso' })
    }
    return { produtoId: p.id, codigo: p.codigo, nome: p.nome, problemas }
  })
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

function itemParaTela(i: DadosItemNFe) {
  return {
    nItem: i.nItem,
    codigo: i.codigoProd,
    descricao: i.descricao,
    ncm: i.ncm,
    cest: i.cest ?? null,
    cfop: i.cfop,
    unidade: i.unidade,
    quantidade: i.quantidade,
    valorUnitario: i.valorUnitario,
    valorTotal: i.valorTotal,
    valorFrete: i.valorFrete ?? 0,
    valorDesconto: i.valorDesconto ?? 0,
    origem: i.origem ?? 0,
    icms: i.icms ?? null,
    icmsUfDest: i.icmsUfDest ?? null,
    ipi: i.ipi ?? null,
    pis: i.pis ?? null,
    cofins: i.cofins ?? null,
    ibsCbs: i.ibsCbs ?? null,
    cstIbsCbs: i.cstIbsCbs ?? null,
    cClassTrib: i.cClassTrib ?? null,
    vTotTrib: i.vTotTrib ?? 0,
  }
}

/** Pré-visualização completa da NF-e do pedido (dados para a tela + XML). */
export async function preVisualizarNFeDoPedido(empresaId: string, pedidoVendaId: string) {
  const pedido = await pedidoParaFiscal(empresaId, pedidoVendaId)
  if (!pedido.itens.length) throw new PreVisualizacaoError(422, 'O pedido não tem itens para faturar.')
  const produtos = await pendenciasFiscaisDosProdutos(empresaId, pedido.itens.map((i) => i.produtoId))

  let montada: Awaited<ReturnType<typeof preVisualizarParaVenda>>
  try {
    montada = await preVisualizarParaVenda({ empresaId, pedidoVenda: pedido })
  } catch (e: any) {
    // Dado de cadastro que impede montar a nota (cliente sem endereço, exterior sem natureza...).
    return {
      montada: false,
      erro: e?.message ?? 'Não foi possível montar a NF-e',
      pendencias: [{ campo: 'geral', mensagem: e?.message ?? 'Não foi possível montar a NF-e' }],
      produtos,
    }
  }
  const d = montada.dadosComTributos
  if (!d) {
    return { montada: false, erro: 'Não foi possível montar a NF-e', pendencias: montada.pendencias, produtos }
  }
  const totais = calcularTotaisNFe(d.itens)
  const errosXsd = montada.validacao && !montada.validacao.valido ? montada.validacao.erros.map((e: any) => e.mensagem ?? String(e)) : []
  return {
    montada: true,
    numero: d.nNF,
    serie: d.serie,
    ambiente: d.ambiente,
    chaveAcesso: montada.chaveAcesso ?? null,
    naturezaOp: d.naturezaOp,
    dataEmissao: d.dataEmissao,
    emitente: d.emitente,
    destinatario: d.destinatario,
    itens: d.itens.map(itemParaTela),
    totais: Object.fromEntries(Object.entries(totais).map(([k, v]) => [k, r2(Number(v))])),
    transporte: d.transporte ?? null,
    pagamento: d.pagamento ?? [],
    cobranca: d.cobranca ?? null,
    informacoesAdicionais: d.informacoesAdicionais ?? null,
    pendencias: montada.pendencias,
    errosXsd,
    produtos,
    podeEmitir: montada.pendencias.length === 0 && errosXsd.length === 0 && produtos.every((p) => !p.problemas.some((x) => x.severidade === 'erro')),
    xml: montada.xmlGerado ?? null,
  }
}

/** DANFE de pré-visualização (sem valor fiscal) do pedido. */
export async function danfePreVisualizacaoDoPedido(empresaId: string, pedidoVendaId: string): Promise<Buffer> {
  const pedido = await pedidoParaFiscal(empresaId, pedidoVendaId)
  const montada = await preVisualizarParaVenda({ empresaId, pedidoVenda: pedido })
  const d = montada.dadosComTributos
  if (!d) throw new PreVisualizacaoError(422, `Corrija o cadastro antes: ${montada.pendencias.map((p) => p.mensagem).join('; ')}`)
  const t = calcularTotaisNFe(d.itens)
  const empresa = await prisma.empresa.findFirst({
    where: { id: empresaId },
    select: { razaoSocial: true, cnpj: true, inscEstadual: true, logradouro: true, numero: true, complemento: true, bairro: true, cidade: true, uf: true, cep: true, telefone: true, nomeFantasia: true, logo: true },
  })
  if (!empresa) throw new PreVisualizacaoError(404, 'Empresa não encontrada')
  // DANFE completo (retrato) a partir do XML que seria transmitido.
  if (montada.xmlGerado) {
    try {
      return await gerarDanfeRetrato(lerNFeDoXml(montada.xmlGerado), { preVisualizacao: true, logo: empresa.logo })
    } catch (e) {
      console.warn('[danfe] retrato falhou na pré-visualização, usando o simplificado:', (e as Error)?.message)
    }
  }
  const documento: DanfeDocumento = {
    id: 'pre-visualizacao',
    empresaId,
    tipo: 'NFE',
    modelo: 55,
    serie: d.serie,
    numero: d.nNF,
    chaveAcesso: montada.chaveAcesso ?? null,
    status: 'PRE_VISUALIZACAO',
    naturezaOp: d.naturezaOp ?? null,
    dataEmissao: d.dataEmissao,
    dataSaida: d.dataSaida ?? null,
    tipoOperacao: d.tipoOperacao,
    finalidade: d.finalidade,
    emitenteCnpj: d.emitente.cnpj,
    emitenteRazao: d.emitente.razaoSocial,
    emitenteUf: d.emitente.uf,
    destCpfCnpj: d.destinatario?.cpfCnpj ?? null,
    destRazao: d.destinatario?.razaoSocial ?? null,
    destUf: d.destinatario?.uf ?? null,
    destIe: d.destinatario?.ie ?? null,
    valorProdutos: t.vProd,
    valorFrete: t.vFrete,
    valorSeguro: t.vSeg,
    valorDesconto: t.vDesc,
    valorOutras: t.vOutro,
    valorTotal: t.vNF,
    valorIcms: t.vICMS,
    valorIcmsSt: t.vST,
    valorIpi: t.vIPI,
    valorPis: t.vPIS,
    valorCofins: t.vCOFINS,
    protocolo: null,
    dataAutorizacao: null,
    empresa: { ...empresa, logo: undefined } as DanfeDocumento['empresa'],
    itens: d.itens.map((i) => ({
      nItem: i.nItem,
      codigoProd: i.codigoProd,
      descricao: i.descricao,
      ncm: i.ncm,
      icmsCst: i.icms?.cst ?? null,
      cfop: i.cfop,
      unidade: i.unidade,
      quantidade: i.quantidade,
      valorUnitario: i.valorUnitario,
      valorTotal: i.valorTotal,
      icmsBase: i.icms?.baseCalculo ?? 0,
      icmsValor: i.icms?.valor ?? 0,
      ipiValor: i.ipi?.valor ?? 0,
    })),
  }
  return danfePdfService.gerarDanfePreVisualizacao(documento, d.informacoesAdicionais)
}
