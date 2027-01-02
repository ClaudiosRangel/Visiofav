/**
 * Folha da OP: carrega os dados da OP nativa (emitida do orçamento), com os ajustes de produção aplicados, e gera o PDF.
 * OP que não veio do orçamento (importada de PDF) retorna null; o chamador usa o layout antigo.
 *
 * Isolamento por empresaId explícito. Spec: .kiro/specs/pcp-folha-op/
 */
import { prisma } from '../../../lib/prisma'
import { aplicarAjustes } from '../ajuste-producao/ajuste-producao.motor'
import { carregarDadosParaEmissao } from '../dados-op/dados-op.service'
import { montarFolhaOp, textoAcondicionamento, type EtapaFolha, type FolhaOpDados, type MaterialFolha, type Pasta, type PlanoFolha } from './folha-op.motor'
import { renderizarFolhaOp } from './folha-op.pdf'

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function tag(obs: string | null, nome: string): string | null {
  if (!obs) return null
  const m = obs.match(new RegExp(`\\[${nome}\\]\\s*(.+?)(?:\\n|$)`))
  return m ? m[1].trim() : null
}

/** "COD - Descrição" → "Descrição". */
function semCodigo(s: string | null): string | null {
  if (!s) return null
  const i = s.indexOf(' - ')
  return i >= 0 ? s.slice(i + 3).trim() : s
}

type Res = { encaixe?: { layout?: { folhaLarguraMm?: number; folhaAlturaMm?: number } } } | null

export async function carregarDadosFolhaOp(empresaId: string, opId: string): Promise<FolhaOpDados | null> {
  const op = await prisma.ordemProducao.findFirst({
    where: { id: opId, empresaId },
    select: {
      numero: true, revisao: true, emitidaPorId: true, emitidaEm: true, reemitidaPorId: true, reemitidaEm: true,
      quantidade: true, quantidadeExcedente: true, opReserva: true, orcamentoItemId: true, clienteId: true, observacoes: true,
      faturamentoRazaoSocial: true, faturamentoFichaTecnica: true,
      planos: { orderBy: { sequencia: 'asc' } },
      etapas: {
        orderBy: { sequencia: 'asc' },
        select: {
          descricao: true, centroProducaoId: true, tempoSetupMinutos: true, tempoOperacaoCalculado: true,
          plano: { select: { nome: true } },
          centroProducao: { select: { descricao: true, tipoProcesso: { select: { codigo: true } } } },
        },
      },
      itens: { select: { descricaoProduto: true, quantidade: true, unidadeMedida: true, tipoMaterial: true }, orderBy: { descricaoProduto: 'asc' } },
      programacoesEntrega: { select: { dataEntrega: true, quantidade: true }, orderBy: { dataEntrega: 'asc' } },
    },
  })
  if (!op || !op.orcamentoItemId) return null

  const itemOrcado = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: op.orcamentoItemId, empresaId },
    include: { orcamento: true, planos: { where: { empresaId }, orderBy: { sequencia: 'asc' } } },
  })
  if (!itemOrcado) return null

  // Visão de produção: o que o PCP ajustou vale; o orçamento não é alterado.
  const ajustes = await prisma.ajusteProducaoOp.findMany({
    where: { empresaId, itemOrcamentoId: itemOrcado.id, ativo: true },
    select: { escopo: true, alvoId: true, campo: true, valorProducao: true },
  })
  const visao = aplicarAjustes(itemOrcado as never, itemOrcado.planos as never, ajustes as never) as unknown as {
    item: typeof itemOrcado
    planos: typeof itemOrcado.planos
  }
  const item = visao.item
  const planosCalc = visao.planos

  const [empresa, cliente, vendedor, dadosOp, variacao, calculo] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { razaoSocial: true, nomeFantasia: true } }),
    op.clienteId ? prisma.cliente.findFirst({ where: { id: op.clienteId, empresaId }, select: { razaoSocial: true, nomeFantasia: true, telefone: true, celular: true } }) : null,
    itemOrcado.orcamento.vendedorId ? prisma.vendedor.findFirst({ where: { id: itemOrcado.orcamento.vendedorId }, select: { nome: true } }) : null,
    carregarDadosParaEmissao(empresaId, itemOrcado.id),
    prisma.itemVariacaoProducao.findFirst({ where: { empresaId, itemId: itemOrcado.id }, select: { pedidoPropostaId: true } }),
    itemOrcado.calculoGraficoId ? prisma.calculoGrafico.findFirst({ where: { id: itemOrcado.calculoGraficoId, empresaId }, select: { numero: true, numeroCalcgraf: true } }) : null,
  ])
  const pedido = variacao
    ? await prisma.pedidoProposta.findFirst({ where: { id: variacao.pedidoPropostaId, empresaId }, select: { numero: true, tipoPedido: true, tipoPedidoDerivado: true } })
    : await prisma.pedidoProposta.findFirst({ where: { empresaId, orcamentoGraficoId: itemOrcado.orcamentoId }, select: { numero: true, tipoPedido: true, tipoPedidoDerivado: true } })

  const idsUsuarios = [op.emitidaPorId, op.reemitidaPorId].filter((x): x is string => !!x)
  const usuarios = idsUsuarios.length ? await prisma.usuario.findMany({ where: { id: { in: idsUsuarios } }, select: { id: true, nome: true } }) : []
  const nomeUsuario = (id: string | null) => (id ? usuarios.find((u) => u.id === id)?.nome ?? null : null)

  // Centros (máquina de impressão por plano) e observações digitadas nas atividades do editor.
  const idsMaquinas = [...new Set([item.maquinaId, ...planosCalc.map((p) => p.maquinaId)].filter((x): x is string => !!x))]
  const maquinas = idsMaquinas.length ? await prisma.centroProducao.findMany({ where: { empresaId, id: { in: idsMaquinas } }, select: { id: true, descricao: true } }) : []
  const nomeMaquina = (id: string | null | undefined) => (id ? maquinas.find((c) => c.id === id)?.descricao ?? null : null)
  const atividades = await prisma.atividadeFolhaGrafico.findMany({ where: { empresaId, itemId: itemOrcado.id }, select: { acabamentoId: true, infoComplementar: true } })
  const acabs = atividades.length
    ? await prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: atividades.map((a) => a.acabamentoId) } }, select: { id: true, centroProducaoId: true } })
    : []
  const infoPorCentro = new Map<string, string[]>()
  for (const a of atividades) {
    const centro = acabs.find((x) => x.id === a.acabamentoId)?.centroProducaoId
    if (centro && a.infoComplementar?.trim()) infoPorCentro.set(centro, [...(infoPorCentro.get(centro) ?? []), a.infoComplementar.trim()])
  }

  const etapas: EtapaFolha[] = op.etapas.map((e) => ({
    descricao: e.descricao,
    planoNome: e.plano?.nome ?? null,
    centro: e.centroProducao?.descricao ?? null,
    tipoProcesso: e.centroProducao?.tipoProcesso?.codigo ?? null,
    fixoMin: Number(e.tempoSetupMinutos),
    variavelMin: Number(e.tempoOperacaoCalculado),
    infoComplementar: e.centroProducaoId ? (infoPorCentro.get(e.centroProducaoId) ?? []).join(' - ') || null : null,
  }))

  const planos: PlanoFolha[] = op.planos.map((p) => {
    const calc = planosCalc.find((c) => c.sequencia === p.sequencia)
    const alvo = (calc ?? item) as { resultadoCalculo?: unknown; numCores?: number | null; maquinaId?: string | null }
    const layout = (alvo.resultadoCalculo as Res)?.encaixe?.layout
    const folha: [number, number] | null = layout?.folhaLarguraMm && layout?.folhaAlturaMm ? [Number(layout.folhaLarguraMm), Number(layout.folhaAlturaMm)] : null
    const corteL = calc ? num(calc.formatoLarguraMm) : num(item.formatoCorteLarguraMm)
    const corteA = calc ? num(calc.formatoAlturaMm) : num(item.formatoCorteAlturaMm)
    const nCores = num(alvo.numCores)
    return {
      nome: p.nome,
      micro: /\(M\)|micro/i.test(p.nome),
      material: semCodigo(p.material),
      gramatura: num(p.gramatura),
      pesoKg: num(p.pesoKg),
      formatoFolhaMm: folha,
      formatoCorteMm: corteL && corteA ? [corteL, corteA] : null,
      aproveitamento: p.aproveitamento ?? null,
      tr: false,
      ocorrencias: 1,
      tiragem: num(p.tiragem),
      cores: p.cores,
      maquina: nomeMaquina(alvo.maquinaId),
      chapas: nCores && nCores > 0 ? nCores : null,
      formato: p.formato,
      montagem: p.montagem,
      acabamentos: etapas
        .filter((e) => e.planoNome === p.nome && e.tipoProcesso !== 'IMPRESSAO')
        .map((e) => (e.descricao.includes(' / ') ? e.descricao.split(' / ').slice(1).join(' / ') : e.descricao)),
    }
  })

  const cores = Array.isArray(item.cores) ? (item.cores as Array<{ nome?: string; cobertura?: number }>) : []
  const materiais: MaterialFolha[] = op.itens.map((m) => {
    const cor = m.tipoMaterial === 'TINTA' ? cores.find((c) => c.nome && m.descricaoProduto.toLowerCase().includes(String(c.nome).toLowerCase())) : undefined
    return {
      descricao: m.descricaoProduto,
      quantidade: Number(m.quantidade),
      unidade: m.unidadeMedida,
      tipo: m.tipoMaterial,
      complemento: cor?.cobertura != null ? `(${Math.round(Number(cor.cobertura))}%)` : null,
    }
  })

  const c = num(item.comprimentoMm)
  const l = num(item.larguraMm)
  const a = num(item.alturaMm)
  const formatoFinal = c && l && a ? `${c} x ${l} x ${a} mm` : tag(op.observacoes, 'Formato')

  return {
    empresa: empresa?.nomeFantasia || empresa?.razaoSocial || 'Empresa',
    op: {
      numero: op.numero, revisao: op.revisao, emitidaEm: op.emitidaEm, emitidaPor: nomeUsuario(op.emitidaPorId),
      reemitidaEm: op.reemitidaEm, reemitidaPor: nomeUsuario(op.reemitidaPorId),
      quantidade: Number(op.quantidade), excedente: Number(op.quantidadeExcedente), opReserva: op.opReserva,
    },
    cliente: cliente?.nomeFantasia || cliente?.razaoSocial || itemOrcado.orcamento.clienteNome || tag(op.observacoes, 'Cliente'),
    telefone: cliente?.telefone || cliente?.celular || null,
    vendedor: vendedor?.nome ?? null,
    linhaProduto: tag(op.observacoes, 'Linha'),
    descricao: item.descricao ?? null,
    formatoFinal,
    calculoNumero: calculo ? (calculo.numeroCalcgraf ?? calculo.numero) : null,
    pedidoNumero: pedido?.numero ?? null,
    codigoAcabado: item.siglaAcabado ?? null,
    entregas: op.programacoesEntrega.map((e) => ({ data: e.dataEntrega, quantidade: Number(e.quantidade) })),
    planos,
    etapas,
    materiais,
    dados: dadosOp
      ? {
          tipoOp: dadosOp.tipoOp, pasta: (dadosOp as { pasta?: Pasta | null }).pasta ?? null, cartaoSituacao: dadosOp.cartaoSituacao,
          cartaoDescricao: dadosOp.cartaoDescricao, cartaoKgEstoque: dadosOp.cartaoKgEstoque, cartaoKgEncomendado: dadosOp.cartaoKgEncomendado,
          numeroMatriz: dadosOp.numeroMatriz, facaSituacao: dadosOp.facaSituacao, tipoColagem: dadosOp.tipoColagem, observacoes: dadosOp.observacoes,
        obsImpressao: dadosOp.obsImpressao, obsAcabamentos: dadosOp.obsAcabamentos, obsMateriais: dadosOp.obsMateriais,
        obsPorAcabamento: dadosOp.obsPorAcabamento,
        obsPorMaterial: dadosOp.obsPorMaterial,
        }
      : null,
    tipoPedido: pedido ? (pedido.tipoPedidoDerivado ?? pedido.tipoPedido) : null,
    acondicionamento: textoAcondicionamento(item.acondicionamento, num(item.conteudoVolume)),
    faturamento: {
      razaoSocial: op.faturamentoRazaoSocial,
      pedidoInterno: pedido ? String(pedido.numero) : null,
      fichaTecnica: op.faturamentoFichaTecnica,
    },
  }
}

/** PDF da folha da OP, ou null quando a OP não foi emitida do orçamento (usa o layout antigo). */
export async function gerarFolhaOpPdf(opId: string, empresaId: string): Promise<Buffer | null> {
  const dados = await carregarDadosFolhaOp(empresaId, opId)
  if (!dados) return null
  return renderizarFolhaOp(montarFolhaOp(dados))
}
