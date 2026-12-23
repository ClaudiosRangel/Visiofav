/**
 * Monta os blocos iniciais da proposta editada a partir dos mesmos dados do PDF original
 * (layout WEGA), e calcula o hash da tabela de valores (detecta orçamento recalculado).
 */
import { createHash } from 'node:crypto'
import {
  IMPORTANTE_PADRAO, dataPorExtenso, formatarMoeda, formatarNumero, type ParamsPropostaPdf,
} from '../orcamento-grafico-proposta-pdf.service'
import { CONFIG_DEFAULT_EMBUTIDA } from '../template-proposta.service'
import type { BlocoProposta, TabelaBloco } from './proposta-editada.types'

export function tabelaDeValores(params: ParamsPropostaPdf): TabelaBloco {
  const o = params.orcamento
  const itens = o.itens && o.itens.length > 0 ? o.itens : null
  if (itens && itens.length > 1) {
    return {
      colunas: ['Quantidade', 'Descrição', 'Unitário', 'Valor Total'],
      linhas: itens.map((i) => [formatarNumero(i.quantidade), i.descricao, formatarMoeda(i.precoUnitario), formatarMoeda(i.precoTotal)]),
    }
  }
  const linhas = o.variacoes && o.variacoes.length > 0
    ? o.variacoes
    : [{ quantidade: o.quantidade, precoUnitario: o.precoUnitario ?? 0, precoTotal: o.precoVenda ?? 0 }]
  return {
    colunas: ['Quantidade', 'Unitário', 'Total (R$)'],
    linhas: linhas.map((v) => [formatarNumero(v.quantidade), formatarMoeda(v.precoUnitario), formatarMoeda(v.precoTotal)]),
  }
}

export function hashDaTabela(t: TabelaBloco): string {
  return createHash('sha256').update(JSON.stringify([t.colunas, t.linhas])).digest('hex')
}

export function montarBlocosIniciais(params: ParamsPropostaPdf, temLogo: boolean): BlocoProposta[] {
  const { orcamento: o, cliente, empresa } = params
  const config = params.config ?? CONFIG_DEFAULT_EMBUTIDA
  const itens = o.itens && o.itens.length > 0 ? o.itens : null
  const multiItem = !!itens && itens.length > 1
  const cidade = config.textos.cidadeData ? `${config.textos.cidadeData}, ` : ''
  const blocos: BlocoProposta[] = []
  let seq = 0
  const id = () => `b${++seq}`

  blocos.push({ id: id(), tipo: 'LOGO', visivel: temLogo, nome: 'Logo da empresa' })
  blocos.push({
    id: id(), tipo: 'CABECALHO', visivel: true, nome: 'Data e número da proposta',
    texto: `${cidade}${dataPorExtenso(o.criadoEm)}`,
    textoDireita: `**Proposta nº   ${o.numero}**${o.numeroCalcgraf ? `\n**Cálculo nº   ${o.numeroCalcgraf}**` : ''}`,
  })
  const dest = ['À', `**${(cliente.nome || '').toUpperCase()}**`]
  if (cliente.contato) dest.push(`At. Sr(a): ${cliente.contato}`)
  if (cliente.email) dest.push(`E-mail: ${cliente.email}`)
  blocos.push({ id: id(), tipo: 'TEXTO', visivel: true, nome: 'Destinatário', texto: dest.join('\n') })
  if ((cliente.observacao ?? '').trim()) {
    blocos.push({ id: id(), tipo: 'TEXTO', visivel: true, nome: 'Observação do cliente', titulo: 'Observação do cliente:', texto: cliente.observacao!.trim() })
  }
  blocos.push({
    id: id(), tipo: 'TEXTO', visivel: true, nome: 'Saudação',
    texto: config.textos.introducao || 'Prezado(s) senhor(es),\nConforme solicitado, encaminhamos abaixo nossa proposta:',
  })
  if (!multiItem) {
    const campos = [
      { rotulo: 'Produto:', valor: o.tipoEmbalagem },
      { rotulo: 'Descrição:', valor: o.descricao ?? '' },
      { rotulo: 'Formato Final:', valor: o.formatoFinal ?? '' },
      { rotulo: 'Especificações:', valor: o.especificacoes ?? '' },
      { rotulo: 'Acabamentos:', valor: (o.acabamentos ?? []).map((a) => a.tipo).join(', ') },
    ].filter((c) => c.valor)
    blocos.push({ id: id(), tipo: 'CAMPOS', visivel: true, nome: 'Dados do produto', campos })
  }
  blocos.push({ id: id(), tipo: 'TABELA_VALORES', visivel: true, nome: 'Quantidades e valores', tabela: tabelaDeValores(params) })
  const validade = o.validadeAte
    ? `${Math.max(0, Math.round((new Date(o.validadeAte).getTime() - Date.now()) / 86400000))} dias`
    : '10 dias'
  blocos.push({
    id: id(), tipo: 'CAMPOS', visivel: true, nome: 'Condições comerciais',
    campos: [
      { rotulo: 'Cond. Pagto:', valor: o.condicaoPagamento || 'a combinar' },
      { rotulo: 'Validade:', valor: validade },
      { rotulo: 'Vendedor:', valor: o.vendedorNome || '—' },
      { rotulo: 'Imposto:', valor: o.imposto || 'ICMS + IPI' },
      { rotulo: 'Programação Entrega:', valor: o.programacaoEntrega || 'a combinar' },
    ],
  })
  blocos.push({
    id: id(), tipo: 'TEXTO', visivel: true, nome: 'Importante', titulo: 'IMPORTANTE:',
    texto: config.textos.condicoes || IMPORTANTE_PADRAO.map((l) => `- ${l}`).join('\n'),
  })
  blocos.push({ id: id(), tipo: 'TEXTO', visivel: true, nome: 'Autorização', texto: 'Autorizo a confecção do(s) item(ns) acima assinalado(s).' })
  blocos.push({ id: id(), tipo: 'ASSINATURA', visivel: true, nome: 'Assinatura do cliente', titulo: 'Assinatura do Cliente' })
  blocos.push({
    id: id(), tipo: 'TEXTO', visivel: true, nome: 'Despedida',
    texto: `Atenciosamente,\n${config.textos.rodape || empresa.razaoSocial}\n\n${(empresa.razaoSocial || '').toUpperCase()}`,
  })
  return blocos
}
