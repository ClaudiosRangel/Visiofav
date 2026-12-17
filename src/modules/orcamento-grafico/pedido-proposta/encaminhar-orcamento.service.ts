/**
 * Encaminhar Pedido/Proposta (RFQ) → Orçamento Gráfico.
 * Spec comercial-pedido-proposta (Task 5).
 *
 * Cria um OrcamentoGrafico RASCUNHO (etapaCalculo='AGUARDANDO') a partir do RFQ,
 * vincula os dois (OrcamentoGrafico.pedidoPropostaId + PedidoProposta.
 * orcamentoGraficoId) e transiciona o RFQ para ENVIADO_ORCAMENTO — tudo em
 * transação atômica (falha → nada órfão, estado inalterado — Req 5.6).
 *
 * REUSA o mesmo MAPEAMENTO de criarOrcamentoGraficoDeSolicitacao (resolver tipo
 * de embalagem texto→FK; medidas JSON {L,A,P}; observações), aqui adaptado para
 * ler do PedidoProposta. Mantemos cópia enxuta do mapeamento para NÃO arriscar
 * o fluxo da solicitação do representante (em produção).
 */
import { dadosEntregaDoPedido } from './entrega-pedido'
import { prisma } from '../../../lib/prisma'
import { PedidoPropostaError } from './pedido-proposta-estado.service'
import { aoCriarOrcamento } from './pedido-integracoes.service'
import { formatarDataEntrega } from './data-entrega'
import { dataOrcamentoHoje, proximoNumeroOrcamentoLivre } from '../cadastros/serie-documento.service'

/** Normaliza texto p/ comparação: minúsculas, sem acento, trim. */
function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/** Resolve o tipoEmbalagemId por match único de código/descrição (normalizado). */
async function resolverTipoEmbalagem(empresaId: string, textoTipo: string | null): Promise<string | null> {
  const alvo = normalizar(textoTipo ?? '')
  if (!alvo) return null
  const tipos = await prisma.tipoEmbalagem.findMany({
    where: { empresaId, status: true },
    select: { id: true, codigo: true, descricao: true },
  })
  const matches = tipos.filter((t) => normalizar(t.codigo) === alvo || normalizar(t.descricao) === alvo)
  return matches.length === 1 ? matches[0].id : null
}

/**
 * Faz o parse de "C x L x A" (mm) em números. Aceita separadores x/X/×, vírgula
 * decimal e espaços. Mapeia para {P:comprimento, L:largura, A:altura} — mesma
 * convenção do motor (planificação 2D/3D usa L/A, 3D usa P). Retorna {} se não
 * conseguir extrair nada.
 */
function parseMedidasTexto(texto: string | null): Record<string, number> {
  if (!texto) return {}
  const nums = (texto.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(',', '.'))).filter((n) => Number.isFinite(n) && n > 0)
  const medidas: Record<string, number> = {}
  // Planilha Carton Wega: Comprimento x Largura x Altura
  if (nums[0] != null) { medidas.P = nums[0]; medidas.comprimento = nums[0] }
  if (nums[1] != null) { medidas.L = nums[1]; medidas.largura = nums[1] }
  if (nums[2] != null) { medidas.A = nums[2]; medidas.altura = nums[2] }
  return medidas
}

/**
 * Gramatura principal (g/m²) a partir do texto do pedido. Pedido com várias camadas vem como
 * "190+240" (cartão + microondulado): usa o primeiro número (o cartão). Antes, juntar os dígitos
 * gerava 190240 e estourava a coluna Decimal(6,2) do orçamento (erro 500 ao iniciar o orçamento).
 * Retorna null quando não há número válido dentro da faixa da coluna.
 */
export function gramaturaPrincipal(texto: unknown): number | null {
  if (texto == null) return null
  const m = String(texto).match(/\d+(?:[.,]\d+)?/)
  if (!m) return null
  const n = Number(m[0].replace(',', '.'))
  return Number.isFinite(n) && n > 0 && n < 10000 ? n : null
}
const RE_SOLICITACAO = /Solicitação do portal do representante:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i

/** Id da solicitação do Portal que gerou o pedido (gravado nas observações pelo espelhamento). */
export function extrairSolicitacaoId(observacoes: string | null | undefined): string | null {
  return observacoes?.match(RE_SOLICITACAO)?.[1] ?? null
}

export interface EncaminharResult {
  orcamentoGraficoId: string
  numero: number
}

export async function criarOrcamentoDePedidoProposta(
  empresaId: string,
  pedidoId: string,
  usuarioId: string,
  tipoEmbalagemIdOverride?: string,
  opcoes: { aceitarNovo?: boolean } = {},
): Promise<EncaminharResult> {
  const rfq = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: {
      id: true,
      estado: true,
      origem: true,
      representanteId: true,
      orcamentoGraficoId: true,
      clienteId: true,
      clienteNome: true,
      vendedorId: true,
      tipoEmbalagem: true,
      medidasTexto: true,
      quantidade: true,
      acabamentos: true,
      observacoes: true,
      exigeAmostra: true,
      numero: true,
      // Dados técnicos do produto (transferidos ao orçamento para o item nascer
      // com a engenharia do RFQ, não vazio).
      produtoNome: true,
      produtoId: true,
      cartao: true,
      gramatura: true,
      variacoesArte: true,
      tiragensTexto: true,
      imagemFaca: true,
      materiaPrimaCamadas: true,
      alteracaoImpressao: true,
    explicacaoArte: true,
      acondicionamento: true,
      entregaMesmoEndereco: true,
      entregaEndereco: true,
      prazoPagamento: true,
      prazoPagamentoId: true,
      dataEntrega: true,
    } as never,
  })
  if (!rfq) throw new PedidoPropostaError(404, 'Pedido/Proposta não encontrado.', 'NAO_ENCONTRADO')

  // Idempotência: se já encaminhado, retorna o orçamento existente.
  if (rfq.orcamentoGraficoId) {
    const existente = await prisma.orcamentoGrafico.findFirst({
      where: { id: rfq.orcamentoGraficoId, empresaId },
      select: { id: true, numero: true },
    })
    if (existente) return { orcamentoGraficoId: existente.id, numero: existente.numero }
  }

  // Pelo fluxo "Orçamento primeiro" o pedido chega NOVO e vai direto ao orçamento (sem passar por análise).
  const estadoOk = rfq.estado === 'EM_ANALISE' || (opcoes.aceitarNovo === true && rfq.estado === 'NOVO')
  if (!estadoOk) {
    throw new PedidoPropostaError(
      409,
      'O pedido precisa estar EM ANÁLISE para ser encaminhado ao orçamento.',
      'RFQ_NAO_APTO_ENCAMINHAR',
    )
  }

  // Pedido do Portal do Representante: se a solicitação já gerou orçamento (fluxo antigo "Enviar para
  // orçamento"), liga este pedido a ele em vez de criar um segundo orçamento.
  const solicitacaoId = (rfq as { origem?: string }).origem === 'REPRESENTANTE' ? extrairSolicitacaoId(rfq.observacoes) : null
  if (solicitacaoId) {
    const sol = await prisma.solicitacaoOrcamentoRep.findFirst({
      where: { id: solicitacaoId, empresaId },
      select: { orcamentoGraficoId: true },
    })
    if (sol?.orcamentoGraficoId) {
      const orcSol = await prisma.orcamentoGrafico.findFirst({
        where: { id: sol.orcamentoGraficoId, empresaId },
        select: { id: true, numero: true },
      })
      if (orcSol) {
        await prisma.$transaction(async (tx) => {
          await tx.orcamentoGrafico.updateMany({ where: { id: orcSol.id, empresaId, pedidoPropostaId: null }, data: { pedidoPropostaId: rfq.id } as never })
          await tx.pedidoProposta.update({ where: { id: rfq.id }, data: { orcamentoGraficoId: orcSol.id, estado: 'ENVIADO_ORCAMENTO' } as never })
        })
        await aoCriarOrcamento(empresaId, rfq.id, orcSol.id)
        return { orcamentoGraficoId: orcSol.id, numero: orcSol.numero }
      }
    }
  }

  const tipoEmbalagemId = tipoEmbalagemIdOverride ?? (await resolverTipoEmbalagem(empresaId, rfq.tipoEmbalagem))
  if (!tipoEmbalagemId) {
    throw new PedidoPropostaError(
      400,
      `Não foi possível identificar o Tipo de Embalagem${rfq.tipoEmbalagem ? ` para "${rfq.tipoEmbalagem}"` : ''}. Selecione um Tipo de Embalagem cadastrado.`,
      'TIPO_EMBALAGEM_NAO_RESOLVIDO',
    )
  }
  // Valida que o override (se veio) pertence à empresa.
  const tipo = await prisma.tipoEmbalagem.findFirst({
    where: { id: tipoEmbalagemId, empresaId },
    select: { id: true },
  })
  if (!tipo) throw new PedidoPropostaError(400, 'Tipo de embalagem inválido para esta empresa.', 'VALIDACAO')

  const medidas = parseMedidasTexto(rfq.medidasTexto)

  const r = rfq as Record<string, any>
  // Descrição do produto a exibir no orçamento (nome do produto do RFQ; senão
  // o tipo de embalagem). Também grava nos campos técnicos do orçamento.
  const descricaoProduto: string | null = (r.produtoNome && String(r.produtoNome).trim())
    ? String(r.produtoNome).trim()
    : (rfq.tipoEmbalagem ?? null)
  const gramaturaNum = gramaturaPrincipal(r.gramatura)

  const obsPartes: string[] = [`Origem: Pedido/Proposta nº ${rfq.numero} (${rfq.id})`]
  if (descricaoProduto) obsPartes.push(`Produto: ${descricaoProduto}`)
  if (r.cartao) obsPartes.push(`Cartão: ${r.cartao}`)
  if (r.gramatura) obsPartes.push(`Gramatura: ${r.gramatura}`)
  if (rfq.medidasTexto) obsPartes.push(`Medidas: ${rfq.medidasTexto}`)
  if (r.variacoesArte) obsPartes.push(`Cores/Variações: ${r.variacoesArte}`)
  if (r.tiragensTexto) obsPartes.push(`Tiragens: ${r.tiragensTexto}`)
  if (Array.isArray(r.materiaPrimaCamadas) && r.materiaPrimaCamadas.length) {
    obsPartes.push(
      'Matéria-prima: ' +
        r.materiaPrimaCamadas
          .map((c: { funcao?: string; suporte?: string; gramatura?: string | null }) =>
            `${c.funcao ? c.funcao + ': ' : ''}${c.suporte ?? ''}${c.gramatura ? ' ' + c.gramatura + ' g/m²' : ''}`)
          .join(' | '),
    )
  }
  if (r.alteracaoImpressao) obsPartes.push(`Alteração na impressão: ${r.alteracaoImpressao}`)
  if (r.explicacaoArte) obsPartes.push(`Explicação da arte: ${r.explicacaoArte}`)
  if (r.acondicionamento) obsPartes.push(`Acondicionamento: ${r.acondicionamento}`)
  const ent = await dadosEntregaDoPedido(empresaId, rfq.id)
  if (ent?.programacao) obsPartes.push(`${ent.entregas.length ? 'Entregas programadas' : 'Data de entrega'}: ${ent.programacao}`)
  else if (r.dataEntrega) obsPartes.push(`Data de entrega: ${formatarDataEntrega(r.dataEntrega)}`)
  if (ent?.numeroCompraCliente) obsPartes.push(`Nº de compra do cliente: ${ent.numeroCompraCliente}`)
  if (ent?.enderecoEntrega) obsPartes.push(`Local de entrega: ${ent.enderecoEntrega}`)
  else if (r.entregaMesmoEndereco === false && r.entregaEndereco) obsPartes.push(`Entrega em: ${r.entregaEndereco}`)
  if (rfq.acabamentos) obsPartes.push(`Acabamentos solicitados: ${rfq.acabamentos}`)
  if (rfq.observacoes) obsPartes.push(rfq.observacoes)

  // Transação atômica: cria orçamento + vincula + transiciona o RFQ. Falha em
  // qualquer passo → rollback (sem orçamento órfão, estado do RFQ inalterado).
  const result = await prisma.$transaction(async (tx) => {
    // Nº = próximo da série padrão (mesma regra do "Novo Orçamento"), com série e data gravadas.
    const reserva = await proximoNumeroOrcamentoLivre(tx, empresaId, null)
    const orc = await tx.orcamentoGrafico.create({
      data: {
        empresaId,
        numero: reserva.numero,
        versao: 1,
        serieId: reserva.serieId,
        serie: reserva.serie || null,
        dataOrcamento: dataOrcamentoHoje(),
        clienteId: rfq.clienteId ?? null,
        clienteNome: rfq.clienteNome ?? null,
        vendedorId: rfq.vendedorId ?? null,
        tipoEmbalagemId,
        medidas,
        quantidade: rfq.quantidade ?? 0,
        status: 'RASCUNHO',
        etapaCalculo: 'AGUARDANDO',
        exigeAmostra: rfq.exigeAmostra ?? false,
        // Engenharia inicial vinda do RFQ (não deixa o item nascer vazio).
        papelDescricao: r.cartao ?? null,
        gramatura: gramaturaNum && Number.isFinite(gramaturaNum) && gramaturaNum > 0 ? gramaturaNum : null,
        // Imagem da faca transferida do RFQ (quando houver) → exibida no orçamento.
        imagemFaca: r.imagemFaca ?? null,
        observacoes: obsPartes.join('\n'),
        pedidoPropostaId: rfq.id,
        // Prazo de pagamento combinado no pedido: entra no cálculo (juros) e passa a ser do orçamento.
        prazoPagamentoId: r.prazoPagamentoId ?? null,
        prazoPagamento: r.prazoPagamento ?? null,
        criadoPorId: usuarioId,
      } as never,
      select: { id: true, numero: true },
    })

    await tx.pedidoProposta.update({
      where: { id: rfq.id },
      data: { orcamentoGraficoId: orc.id, estado: 'ENVIADO_ORCAMENTO' } as never,
    })

    await tx.logPedidoProposta.create({
      data: {
        pedidoPropostaId: rfq.id,
        empresaId,
        estadoAnterior: rfq.estado,
        estadoNovo: 'ENVIADO_ORCAMENTO',
        usuarioId,
        motivo: `Encaminhado ao orçamento gráfico nº ${orc.numero}`,
      } as never,
    })

    // Solicitação do portal que originou o pedido: reflete "em orçamento" para o representante.
    if (solicitacaoId) {
      await tx.solicitacaoOrcamentoRep.updateMany({
        where: { id: solicitacaoId, empresaId, orcamentoGraficoId: null },
        data: { orcamentoGraficoId: orc.id, status: 'EM_ORCAMENTO', enviadaOrcamentoEm: new Date(), enviadaOrcamentoPorId: usuarioId } as never,
      })
    }

    return { orcamentoGraficoId: orc.id, numero: orc.numero }
  })

  // Sincroniza o status fiel (best-effort — não derruba o encaminhamento).
  await aoCriarOrcamento(empresaId, rfq.id, result.orcamentoGraficoId)

  return result
}
