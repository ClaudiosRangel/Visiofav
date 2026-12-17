/**
 * Financeiro Operacional (Onda 1) — regras unificadas de título
 * (ContaReceber / ContaPagar): editar, cancelar, estornar baixa, baixa
 * individual enriquecida e baixa em lote.
 *
 * Multi-tenant normal: toda query filtra por `empresaId`. Baixa em lote
 * particiona sucesso/ignorados sem derrubar o lote inteiro.
 */
import type { PrismaClient } from '@prisma/client'
import { ErroFinanceiro } from './conta-financeira.service'
import { assertPeriodoAberto } from './fechamento.service'
import { calcularLiquido } from './baixa-calculo'
import { reconciliarPorTitulo } from '../comissao-agentes/comissao-agentes.service'
import { exigirAutorizacao, registrarHistoricoTitulo, type ContextoOperacao } from './controle-financeiro.service'
import { contabilizarLiquidacao, contabilizarEstornoLiquidacao } from './contabilizacao.service'

export type TipoTitulo = 'RECEBER' | 'PAGAR'

/** Título originado de outro módulo (nota, compra, venda, CT-e, contrato). */
function veioDeDocumento(t: any): boolean {
  return !!(t.documentoFiscalId || t.compraEfetivadaId || t.vendaEfetivadaId || t.cteId || t.contratoId)
}

const SISTEMA = 'SISTEMA'

const STATUS_BAIXADO: Record<TipoTitulo, string> = { RECEBER: 'RECEBIDA', PAGAR: 'PAGA' }

function delegate(prisma: PrismaClient, tipo: TipoTitulo) {
  return tipo === 'RECEBER' ? prisma.contaReceber : prisma.contaPagar
}

export interface EditarTituloInput {
  descricao?: string
  valor?: number
  dataVencimento?: Date
  categoriaId?: string | null
  centroCustoId?: string | null
  contaFinanceiraId?: string | null
  observacao?: string | null
  numeroDocumento?: string | null
  formaPagamento?: string | null
  tipoDocumento?: string | null
  /** ID do parceiro (grava em fornecedorId p/ PAGAR, clienteId p/ RECEBER). */
  parceiroId?: string | null
  parceiroNomeLivre?: string | null
  parceiroDocLivre?: string | null
}

async function buscar(prisma: PrismaClient, empresaId: string, tipo: TipoTitulo, id: string) {
  const titulo = await (delegate(prisma, tipo) as any).findFirst({ where: { id, empresaId } })
  if (!titulo) throw new ErroFinanceiro(404, 'Título não encontrado')
  return titulo
}

export async function editarTitulo(prisma: PrismaClient, empresaId: string, tipo: TipoTitulo, id: string, dados: EditarTituloInput, ctx?: ContextoOperacao) {
  const titulo = await buscar(prisma, empresaId, tipo, id)
  if (titulo.status !== 'ABERTA') throw new ErroFinanceiro(409, 'Só títulos em aberto podem ser editados')
  // Campo de parceiro depende do tipo do título
  const campoParceiro = tipo === 'RECEBER' ? 'clienteId' : 'fornecedorId'

  // Vencimento/valor só com motivo; valor de título que veio de nota só com autorização.
  const mudaValor = dados.valor !== undefined && Math.abs(Number(dados.valor) - Number(titulo.valor)) > 0.004
  const mudaVenc = dados.dataVencimento !== undefined && new Date(dados.dataVencimento).getTime() !== new Date(titulo.dataVencimento).getTime()
  let autorizadoPorId: string | undefined
  if (ctx && (mudaValor || mudaVenc)) {
    if (mudaValor && veioDeDocumento(titulo)) {
      autorizadoPorId = (await exigirAutorizacao(prisma, empresaId, ctx, 'alterar o valor de título gerado por documento')).autorizadoPorId
    } else if (!ctx.motivo || ctx.motivo.trim().length < 5) {
      throw Object.assign(new ErroFinanceiro(422, 'Informe o motivo da alteração de valor/vencimento (mínimo 5 caracteres).'), { codigo: 'MOTIVO_OBRIGATORIO' })
    }
  }
  const atualizado = await (delegate(prisma, tipo) as any).update({
    where: { id },
    data: {
      ...(dados.descricao !== undefined ? { descricao: dados.descricao } : {}),
      ...(dados.valor !== undefined ? { valor: dados.valor } : {}),
      ...(dados.dataVencimento !== undefined ? { dataVencimento: dados.dataVencimento } : {}),
      ...(dados.categoriaId !== undefined ? { categoriaId: dados.categoriaId } : {}),
      ...(dados.centroCustoId !== undefined ? { centroCustoId: dados.centroCustoId } : {}),
      ...(dados.contaFinanceiraId !== undefined ? { contaFinanceiraId: dados.contaFinanceiraId } : {}),
      ...(dados.observacao !== undefined ? { observacao: dados.observacao } : {}),
      ...(dados.numeroDocumento !== undefined ? { numeroDocumento: dados.numeroDocumento } : {}),
      ...(dados.formaPagamento !== undefined ? { formaPagamento: dados.formaPagamento } : {}),
      ...(dados.tipoDocumento !== undefined ? { tipoDocumento: dados.tipoDocumento } : {}),
      ...(dados.parceiroId !== undefined ? { [campoParceiro]: dados.parceiroId } : {}),
      ...(dados.parceiroNomeLivre !== undefined ? { parceiroNomeLivre: dados.parceiroNomeLivre } : {}),
      ...(dados.parceiroDocLivre !== undefined ? { parceiroDocLivre: dados.parceiroDocLivre } : {}),
    },
  })
  await registrarHistoricoTitulo(prisma, {
    empresaId, tipo, tituloId: id, acao: 'EDICAO', usuarioId: ctx?.usuarioId ?? SISTEMA,
    descricao: mudaVenc || mudaValor ? 'Alteração de valor/vencimento' : 'Edição do título',
    antes: titulo, depois: atualizado, motivo: ctx?.motivo, autorizadoPorId, ip: ctx?.ip,
  })
  return atualizado
}

export async function cancelarTitulo(prisma: PrismaClient, empresaId: string, tipo: TipoTitulo, id: string, ctx?: ContextoOperacao) {
  const titulo = await buscar(prisma, empresaId, tipo, id)
  if (titulo.status === STATUS_BAIXADO[tipo]) throw new ErroFinanceiro(409, 'Título já baixado não pode ser cancelado; estorne antes')
  if (titulo.status === 'CANCELADA') throw new ErroFinanceiro(409, 'Título já cancelado')
  if (titulo.status === 'SUBSTITUIDA') throw new ErroFinanceiro(409, 'Título substituído por fatura; desfaça o agrupamento antes')
  let autorizadoPorId: string | undefined
  if (ctx) {
    if (veioDeDocumento(titulo)) {
      autorizadoPorId = (await exigirAutorizacao(prisma, empresaId, ctx, 'cancelar título gerado por documento')).autorizadoPorId
    } else if (!ctx.motivo || ctx.motivo.trim().length < 5) {
      throw Object.assign(new ErroFinanceiro(422, 'Informe o motivo do cancelamento (mínimo 5 caracteres).'), { codigo: 'MOTIVO_OBRIGATORIO' })
    }
  }
  const r = await (delegate(prisma, tipo) as any).update({ where: { id }, data: { status: 'CANCELADA', canceladoEm: new Date() } })
  await registrarHistoricoTitulo(prisma, {
    empresaId, tipo, tituloId: id, acao: 'CANCELAMENTO', usuarioId: ctx?.usuarioId ?? SISTEMA,
    descricao: 'Título cancelado', antes: titulo, depois: r, motivo: ctx?.motivo, autorizadoPorId, ip: ctx?.ip,
  })
  await aposMudancaDeTitulo(prisma, empresaId, tipo, id)
  return r
}

/** Comissão de agentes: baixa/estorno/cancelamento de título a receber muda a comissão liberada. */
async function aposMudancaDeTitulo(prisma: PrismaClient, empresaId: string, tipo: TipoTitulo, id: string) {
  if (tipo !== 'RECEBER') return
  await reconciliarPorTitulo(empresaId, id, prisma).catch(() => {})
}

/**
 * Exclui DEFINITIVAMENTE um título (remove da base), não apenas marca cancelado.
 * Só permite títulos que NÃO foram pagos/recebidos (aberto ou cancelado).
 * Bloqueia se houver cobrança bancária emitida (boleto/PIX) ou vínculo com
 * folha de pagamento — nesses casos o registro é reflexo de outro processo.
 * Limpa vínculos "soltos" antes de apagar (régua de cobrança, conciliação).
 */
export async function excluirTitulo(prisma: PrismaClient, empresaId: string, tipo: TipoTitulo, id: string, ctx?: ContextoOperacao) {
  const titulo = await buscar(prisma, empresaId, tipo, id)
  if (titulo.status === STATUS_BAIXADO[tipo]) {
    throw new ErroFinanceiro(409, 'Título já baixado não pode ser excluído; estorne a baixa antes')
  }
  if (titulo.status === 'SUBSTITUIDA' || titulo.substituidoPorId) {
    throw new ErroFinanceiro(409, 'Título agrupado em fatura não pode ser excluído; desfaça o agrupamento antes')
  }
  const filhos = await (delegate(prisma, tipo) as any).count({ where: { empresaId, substituidoPorId: id } })
  if (filhos > 0) throw new ErroFinanceiro(409, 'Fatura de agrupamento: use "Desfazer agrupamento" em vez de excluir')
  if (ctx) {
    const { autorizadoPorId } = await exigirAutorizacao(prisma, empresaId, ctx, 'excluir título')
    // O histórico fica registrado mesmo depois de o título sumir da base.
    await registrarHistoricoTitulo(prisma, {
      empresaId, tipo, tituloId: id, acao: 'EXCLUSAO', usuarioId: ctx.usuarioId,
      descricao: `Título excluído: ${titulo.descricao} (R$ ${Number(titulo.valor).toFixed(2)})`,
      antes: titulo, depois: null, motivo: ctx.motivo, autorizadoPorId, ip: ctx.ip,
    })
  }

  if (tipo === 'RECEBER') {
    const [boletos, pix] = await Promise.all([
      prisma.boleto.count({ where: { contaReceberId: id } }),
      prisma.pixCobranca.count({ where: { contaReceberId: id } }),
    ])
    if (boletos > 0 || pix > 0) {
      throw new ErroFinanceiro(409, 'Título com boleto/PIX emitido não pode ser excluído; cancele a cobrança bancária antes')
    }
    await prisma.$transaction([
      prisma.reguaEnvio.deleteMany({ where: { contaReceberId: id } }),
      prisma.extratoBancario.updateMany({ where: { contaReceberId: id }, data: { contaReceberId: null, conciliado: false } }),
      prisma.contaReceber.delete({ where: { id } }),
    ])
    return { ok: true, excluido: id }
  }

  // PAGAR — bloqueia se veio de folha de pagamento (reflexo de outro processo)
  const [itensFolha, encargos] = await Promise.all([
    prisma.itemFolha.count({ where: { contaPagarId: id } }),
    prisma.encargoFolha.count({ where: { contaPagarId: id } }),
  ])
  if (itensFolha > 0 || encargos > 0) {
    throw new ErroFinanceiro(409, 'Título gerado pela folha de pagamento não pode ser excluído aqui; ajuste pela folha')
  }
  await prisma.$transaction([
    prisma.extratoBancario.updateMany({ where: { contaPagarId: id }, data: { contaPagarId: null, conciliado: false } }),
    prisma.contaPagar.delete({ where: { id } }),
  ])
  return { ok: true, excluido: id }
}

export async function estornarBaixa(prisma: PrismaClient, empresaId: string, tipo: TipoTitulo, id: string, ctx?: ContextoOperacao) {
  const titulo = await buscar(prisma, empresaId, tipo, id)
  if (titulo.status !== STATUS_BAIXADO[tipo]) throw new ErroFinanceiro(409, 'Só títulos baixados podem ser estornados')
  const dataBaixa = tipo === 'RECEBER' ? titulo.dataRecebimento : titulo.dataPagamento
  if (dataBaixa) await assertPeriodoAberto(prisma, empresaId, dataBaixa)

  // Operação concluída: desfazer só com autorização de um responsável (reunião 16/12).
  const autorizacao = ctx ? await exigirAutorizacao(prisma, empresaId, ctx, 'estornar a baixa') : null

  // Baixa parcial: o saldo gerado volta para este título (se ainda estiver em aberto).
  const candidatoSaldo = await (delegate(prisma, tipo) as any).findFirst({
    where: { empresaId, tituloOrigemId: id, origemLancamento: 'BAIXA_PARCIAL', status: { not: 'CANCELADA' } },
  })
  const saldo = candidatoSaldo && candidatoSaldo.id !== id && candidatoSaldo.tituloOrigemId === id ? candidatoSaldo : null
  if (saldo && saldo.status !== 'ABERTA') {
    throw new ErroFinanceiro(409, 'O saldo desta baixa parcial já foi baixado/agrupado; estorne o saldo antes')
  }

  const limparComponentes = {
    jurosBaixa: null, multaBaixa: null, descontoBaixa: null, tarifaBaixa: null,
    comprovanteNome: null, comprovanteConteudo: null,
  }
  const valorRestaurado = saldo ? Number(titulo.valor) + Number(saldo.valor) : undefined
  const limpar = {
    ...(tipo === 'RECEBER'
      ? { status: 'ABERTA', valorRecebido: null, dataRecebimento: null, ...limparComponentes }
      : { status: 'ABERTA', valorPago: null, dataPagamento: null, ...limparComponentes }),
    ...(valorRestaurado !== undefined ? { valor: Number(valorRestaurado.toFixed(2)) } : {}),
  }
  const r = saldo
    ? await prisma.$transaction(async (tx) => {
        if (tipo === 'RECEBER') {
          await tx.reguaEnvio.deleteMany({ where: { contaReceberId: saldo.id } })
          await tx.contaReceber.delete({ where: { id: saldo.id } })
        } else {
          await tx.contaPagar.delete({ where: { id: saldo.id } })
        }
        return (tipo === 'RECEBER' ? tx.contaReceber : tx.contaPagar as any).update({ where: { id }, data: limpar })
      })
    : await (delegate(prisma, tipo) as any).update({ where: { id }, data: limpar })
  await registrarHistoricoTitulo(prisma, {
    empresaId, tipo, tituloId: id, acao: 'ESTORNO_BAIXA', usuarioId: ctx?.usuarioId ?? SISTEMA,
    descricao: saldo ? 'Baixa parcial estornada (saldo reincorporado)' : 'Baixa estornada',
    antes: titulo, depois: r, motivo: autorizacao?.motivo, autorizadoPorId: autorizacao?.autorizadoPorId, ip: ctx?.ip,
  })
  await aposMudancaDeTitulo(prisma, empresaId, tipo, id)
  // Contábil: desfaz a liquidação com as partidas invertidas
  await contabilizarEstornoLiquidacao(prisma, empresaId, {
    categoriaId: titulo.categoriaId ?? null,
    valor: Number((tipo === 'RECEBER' ? titulo.valorRecebido : titulo.valorPago) ?? titulo.valor),
    data: new Date(),
    historico: `${tipo === 'PAGAR' ? 'Pagamento' : 'Recebimento'}: ${titulo.descricao}`,
    refTipo: tipo === 'PAGAR' ? 'CONTA_PAGAR' : 'CONTA_RECEBER',
    refId: id,
  })
  return r
}

export interface BaixaInput {
  valor: number
  data?: Date
  formaPagamento: string
  contaFinanceiraId?: string
  categoriaId?: string
  centroCustoId?: string
  // Baixa profissional — ajustes de liquidação (opcionais, retrocompatível)
  juros?: number
  multa?: number
  desconto?: number
  tarifa?: number
  comprovanteNome?: string
  comprovanteConteudo?: string
  /** Baixa parcial: quita só `valor` e gera um título de saldo com o restante. */
  parcial?: boolean
}

/**
 * Divide o valor do título numa baixa (função pura, exportada p/ teste).
 * `valorBaixa` é o PRINCIPAL quitado; acima do título = baixa total.
 */
export function planoDeBaixa(valorTitulo: number, valorBaixa: number, permitirParcial: boolean) {
  const t = Number(valorTitulo.toFixed(2))
  const b = Number(valorBaixa.toFixed(2))
  if (permitirParcial && b > 0 && b < t - 0.004) {
    return { parcial: true, principalBaixado: b, saldo: Number((t - b).toFixed(2)) }
  }
  return { parcial: false, principalBaixado: t, saldo: 0 }
}

export async function baixarTitulo(prisma: PrismaClient, empresaId: string, tipo: TipoTitulo, id: string, baixa: BaixaInput, ctx?: ContextoOperacao) {
  const titulo = await buscar(prisma, empresaId, tipo, id)
  if (titulo.status === STATUS_BAIXADO[tipo]) throw new ErroFinanceiro(409, 'Título já baixado')
  if (titulo.status === 'CANCELADA') throw new ErroFinanceiro(409, 'Título cancelado não pode ser baixado')
  if (titulo.status === 'SUBSTITUIDA') throw new ErroFinanceiro(409, 'Título substituído por fatura; baixe a fatura')
  const data = baixa.data ?? new Date()
  await assertPeriodoAberto(prisma, empresaId, data)
  if (ctx && (baixa.desconto ?? 0) > 0 && (!ctx.motivo || ctx.motivo.trim().length < 5)) {
    throw Object.assign(new ErroFinanceiro(422, 'Desconto na baixa exige motivo (fica registrado quem concedeu).'), { codigo: 'MOTIVO_OBRIGATORIO' })
  }
  const plano = planoDeBaixa(Number(titulo.valor), baixa.valor, baixa.parcial === true)

  // Calcula o valor líquido efetivamente movimentado a partir dos ajustes.
  const calc = calcularLiquido(tipo, {
    valor: baixa.valor,
    juros: baixa.juros,
    multa: baixa.multa,
    desconto: baixa.desconto,
    tarifa: baixa.tarifa,
  })
  if (!calc.valido) throw new ErroFinanceiro(422, 'Desconto maior que valor + acréscimos: o valor líquido ficaria negativo')

  const ajustes = {
    ...(baixa.juros != null ? { jurosBaixa: baixa.juros } : {}),
    ...(baixa.multa != null ? { multaBaixa: baixa.multa } : {}),
    ...(baixa.desconto != null ? { descontoBaixa: baixa.desconto } : {}),
    ...(baixa.tarifa != null ? { tarifaBaixa: baixa.tarifa } : {}),
    ...(baixa.comprovanteNome ? { comprovanteNome: baixa.comprovanteNome } : {}),
    ...(baixa.comprovanteConteudo ? { comprovanteConteudo: baixa.comprovanteConteudo } : {}),
  }
  const comum = {
    status: STATUS_BAIXADO[tipo],
    formaPagamento: baixa.formaPagamento,
    ...(baixa.contaFinanceiraId ? { contaFinanceiraId: baixa.contaFinanceiraId } : {}),
    ...(baixa.categoriaId ? { categoriaId: baixa.categoriaId } : {}),
    ...(baixa.centroCustoId ? { centroCustoId: baixa.centroCustoId } : {}),
    ...ajustes,
  }
  // Persiste o valor LÍQUIDO como valor pago/recebido.
  const especifico = tipo === 'RECEBER'
    ? { valorRecebido: calc.liquido, dataRecebimento: data }
    : { valorPago: calc.liquido, dataPagamento: data }

  let r: any
  let saldoCriado: any = null
  if (plano.parcial) {
    // Baixa parcial: este título passa a valer o principal quitado e um novo
    // título (saldo) nasce com o restante, mesmo vencimento e mesmos vínculos.
    const { id: _id, criadoEm: _c, ...base } = titulo
    r = await prisma.$transaction(async (tx) => {
      const d: any = tipo === 'RECEBER' ? tx.contaReceber : tx.contaPagar
      const atualizado = await d.update({ where: { id }, data: { ...comum, ...especifico, valor: plano.principalBaixado } })
      saldoCriado = await d.create({
        data: {
          ...base,
          valor: plano.saldo,
          status: 'ABERTA',
          descricao: `${String(titulo.descricao).replace(/ \(saldo\)$/, '')} (saldo)`.substring(0, 300),
          tituloOrigemId: id,
          origemLancamento: 'BAIXA_PARCIAL',
          criadoPorId: ctx?.usuarioId ?? null,
          jurosBaixa: null, multaBaixa: null, descontoBaixa: null, tarifaBaixa: null,
          comprovanteNome: null, comprovanteConteudo: null,
          ...(tipo === 'RECEBER' ? { valorRecebido: null, dataRecebimento: null } : { valorPago: null, dataPagamento: null }),
        },
      })
      return atualizado
    })
  } else {
    r = await (delegate(prisma, tipo) as any).update({ where: { id }, data: { ...comum, ...especifico } })
  }
  await registrarHistoricoTitulo(prisma, {
    empresaId, tipo, tituloId: id, acao: plano.parcial ? 'BAIXA_PARCIAL' : 'BAIXA', usuarioId: ctx?.usuarioId ?? SISTEMA,
    descricao: plano.parcial
      ? `Baixa parcial de R$ ${plano.principalBaixado.toFixed(2)}; saldo de R$ ${plano.saldo.toFixed(2)} em novo título`
      : `Baixa de R$ ${calc.liquido.toFixed(2)} (${baixa.formaPagamento})`,
    antes: titulo, depois: r, motivo: ctx?.motivo, ip: ctx?.ip,
    extra: { saldoTituloId: saldoCriado?.id ?? null, liquido: calc.liquido, desconto: baixa.desconto ?? 0, juros: baixa.juros ?? 0, multa: baixa.multa ?? 0 },
  })
  if (saldoCriado) {
    await registrarHistoricoTitulo(prisma, {
      empresaId, tipo, tituloId: saldoCriado.id, acao: 'CRIACAO', usuarioId: ctx?.usuarioId ?? SISTEMA,
      descricao: `Saldo da baixa parcial do título ${id}`, antes: null, depois: saldoCriado, ip: ctx?.ip,
    })
  }
  await aposMudancaDeTitulo(prisma, empresaId, tipo, id)
  if (saldoCriado) await aposMudancaDeTitulo(prisma, empresaId, tipo, saldoCriado.id)
  // Contabilização da liquidação pelo valor LÍQUIDO (ponto único: vale para baixa
  // individual, em lote, retorno CNAB, Pix e compensação de adiantamento).
  // Compensação com adiantamento não movimenta banco: o adiantamento.service contabiliza à parte.
  if (baixa.formaPagamento !== 'ADIANTAMENTO') await contabilizarLiquidacao(prisma, empresaId, {
    categoriaId: baixa.categoriaId ?? titulo.categoriaId ?? null,
    valor: calc.liquido,
    data,
    historico: `${tipo === 'PAGAR' ? 'Pagamento' : 'Recebimento'}${plano.parcial ? ' parcial' : ''}: ${titulo.descricao}`.substring(0, 300),
    refTipo: tipo === 'PAGAR' ? 'CONTA_PAGAR' : 'CONTA_RECEBER',
    refId: id,
  })
  return saldoCriado ? { ...r, saldoTitulo: saldoCriado } : r
}

export interface BaixaLoteInput {
  data?: Date
  formaPagamento: string
  contaFinanceiraId?: string
  categoriaId?: string
  centroCustoId?: string
}

/**
 * Baixa em lote: cada título é baixado pelo seu valor total. Particiona em
 * `sucesso` e `ignorados` (com motivo) — um título inválido não derruba os
 * demais. Property: todo id de entrada aparece em exatamente um dos dois.
 */
export async function baixarEmLote(
  prisma: PrismaClient,
  empresaId: string,
  tipo: TipoTitulo,
  ids: string[],
  baixa: BaixaLoteInput,
): Promise<{ sucesso: string[]; ignorados: { id: string; motivo: string }[] }> {
  const sucesso: string[] = []
  const ignorados: { id: string; motivo: string }[] = []

  for (const id of ids) {
    try {
      const titulo = await (delegate(prisma, tipo) as any).findFirst({ where: { id, empresaId } })
      if (!titulo) { ignorados.push({ id, motivo: 'não encontrado' }); continue }
      if (titulo.status === STATUS_BAIXADO[tipo]) { ignorados.push({ id, motivo: 'já baixado' }); continue }
      if (titulo.status === 'CANCELADA') { ignorados.push({ id, motivo: 'cancelado' }); continue }

      const valor = Number(titulo.valor.toString())
      await baixarTitulo(prisma, empresaId, tipo, id, { valor, formaPagamento: baixa.formaPagamento, data: baixa.data, contaFinanceiraId: baixa.contaFinanceiraId, categoriaId: baixa.categoriaId, centroCustoId: baixa.centroCustoId })
      sucesso.push(id)
    } catch (e: any) {
      ignorados.push({ id, motivo: e?.message ?? 'erro' })
    }
  }
  return { sucesso, ignorados }
}
