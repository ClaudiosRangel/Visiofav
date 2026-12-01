/**
 * Apuração mensal de IBS/CBS (Fase 5.2). Débitos = documentos autorizados emitidos pela empresa (NF-e,
 * NFC-e e CT-e do Vizor + NF-e emitidas por outro sistema e importadas como XML). Créditos = credito_ibs_cbs
 * (Fase 5.1). A competência aberta é calculada na hora; o fechamento grava a fotografia em apuracao_ibs_cbs
 * e transporta o saldo a recuperar. empresaId explícito em todas as queries.
 */
import { prisma } from '../../../lib/prisma'
import {
  ApuracaoError,
  calcularApuracao,
  competenciaAnterior,
  competenciaSeguinte,
  extrairIbsCbsDoDocumento,
  intervaloCompetencia,
  prazosRessarcimento,
  totalizarDocumentos,
  validarCompetencia,
  type EnquadramentoRessarcimento,
  type ModeloDoc,
  type ResultadoApuracao,
  type Valores,
} from './apuracao-ibs-cbs'
import { sincronizarCreditos } from './creditos-ibs-cbs.service'

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

export interface DocumentoApurado {
  chaveAcesso: string
  modelo: ModeloDoc
  numero: number | null
  origem: 'VIZOR' | 'XML_IMPORTADO'
  tipo: 'DEBITO' | 'ESTORNO'
  /** finNFe: 1 normal, 2 complementar, 3 ajuste, 4 devolução, 5 nota de crédito, 6 nota de débito. */
  finalidade: number
  dataEmissao: Date
  destinatario: string | null
  valorBase: number
  valorIbs: number
  valorCbs: number
}

export interface OpcoesApuracao {
  /** Inclui documentos de homologação (só para conferência; nunca vale para o fechamento). */
  incluirHomologacao?: boolean
}

export async function documentosDaCompetencia(empresaId: string, competencia: string, opcoes: OpcoesApuracao) {
  const { inicio, fim } = intervaloCompetencia(competencia)
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true } })
  if (!empresa) throw new ApuracaoError(404, 'Empresa não encontrada')
  const cnpj = String(empresa.cnpj ?? '').replace(/\D/g, '')

  const emitidos = await prisma.documentoFiscal.findMany({
    where: {
      empresaId,
      tipo: { in: ['NFE', 'NFCE', 'CTE'] },
      status: { in: ['AUTORIZADO', 'AUTORIZADA'] },
      dataEmissao: { gte: inicio, lt: fim },
      xmlAutorizado: { not: null },
      ...(opcoes.incluirHomologacao ? {} : { ambiente: 1 }),
    },
    select: { numero: true, chaveAcesso: true, destRazao: true, xmlAutorizado: true },
  })

  const docs: DocumentoApurado[] = []
  const chaves = new Set<string>()
  let ilegiveis = 0
  for (const e of emitidos) {
    const d = e.xmlAutorizado ? safeExtrair(e.xmlAutorizado) : null
    if (!d) {
      ilegiveis++
      continue
    }
    chaves.add(d.chaveAcesso)
    docs.push({
      chaveAcesso: d.chaveAcesso,
      modelo: d.modelo,
      numero: e.numero,
      origem: 'VIZOR',
      tipo: d.tpNF === 0 ? 'ESTORNO' : 'DEBITO',
      finalidade: d.finNFe,
      dataEmissao: d.dataEmissao,
      destinatario: e.destRazao,
      valorBase: d.valorBase,
      valorIbs: r2(d.valorIbsUf + d.valorIbsMun),
      valorCbs: d.valorCbs,
    })
  }

  // NF-e emitidas pela empresa em outro sistema e importadas como XML (período de transição).
  if (cnpj) {
    const importados = await prisma.xmlImportado.findMany({
      where: { empresaId, tipo: 'NFE', emitenteCnpj: cnpj, dataEmissao: { gte: inicio, lt: fim } },
      select: { chaveAcesso: true, xmlCompleto: true },
    })
    for (const x of importados) {
      if (chaves.has(x.chaveAcesso)) continue
      const d = safeExtrair(x.xmlCompleto)
      if (!d) {
        ilegiveis++
        continue
      }
      // Notas de homologação importadas não entram no fechamento.
      if (!opcoes.incluirHomologacao && /<tpAmb>2<\/tpAmb>/.test(x.xmlCompleto)) continue
      chaves.add(d.chaveAcesso)
      docs.push({
        chaveAcesso: d.chaveAcesso,
        modelo: d.modelo,
        numero: Number(d.chaveAcesso.slice(25, 34)) || null,
        origem: 'XML_IMPORTADO',
        tipo: d.tpNF === 0 ? 'ESTORNO' : 'DEBITO',
      finalidade: d.finNFe,
        dataEmissao: d.dataEmissao,
        destinatario: null,
        valorBase: d.valorBase,
        valorIbs: r2(d.valorIbsUf + d.valorIbsMun),
        valorCbs: d.valorCbs,
      })
    }
  }
  docs.sort((a, b) => a.dataEmissao.getTime() - b.dataEmissao.getTime())
  return { docs, ilegiveis }
}

function safeExtrair(xml: string) {
  try {
    return extrairIbsCbsDoDocumento(xml)
  } catch {
    return null
  }
}

async function creditosDaCompetencia(empresaId: string, competencia: string) {
  const grupos = await prisma.creditoIbsCbs.groupBy({
    by: ['status'],
    where: { empresaId, competencia },
    _sum: { valorIbsUf: true, valorIbsMun: true, valorCbs: true },
    _count: { _all: true },
  })
  const porStatus: Record<string, { itens: number; ibs: number; cbs: number }> = {}
  for (const g of grupos) {
    porStatus[g.status] = {
      itens: g._count._all,
      ibs: r2(Number(g._sum.valorIbsUf ?? 0) + Number(g._sum.valorIbsMun ?? 0)),
      cbs: r2(Number(g._sum.valorCbs ?? 0)),
    }
  }
  // Crédito liberado entra na competência da extinção do débito do fornecedor (Fase 5.3), que pode ser
  // posterior à emissão da nota.
  const lib = await prisma.creditoIbsCbs.aggregate({
    where: {
      empresaId,
      status: 'LIBERADO',
      OR: [{ competenciaApropriacao: competencia }, { competenciaApropriacao: null, competencia }],
    },
    _sum: { valorIbsUf: true, valorIbsMun: true, valorCbs: true },
    _count: { _all: true },
  })
  porStatus.LIBERADO = {
    itens: lib._count._all,
    ibs: r2(Number(lib._sum.valorIbsUf ?? 0) + Number(lib._sum.valorIbsMun ?? 0)),
    cbs: r2(Number(lib._sum.valorCbs ?? 0)),
  }
  const de = (s: string) => porStatus[s] ?? { itens: 0, ibs: 0, cbs: 0 }
  const ano = Number(competencia.slice(0, 4))
  // Em 2026 os créditos são informativos e entram na simulação; a partir de 2027 só os liberados.
  const usados = ano <= 2026 ? [de('INFORMATIVO'), de('LIBERADO')] : [de('LIBERADO')]
  const creditos: Valores = { ibs: r2(usados.reduce((s, v) => s + v.ibs, 0)), cbs: r2(usados.reduce((s, v) => s + v.cbs, 0)) }
  const pendentes: Valores = { ibs: de('A_CONFIRMAR').ibs, cbs: de('A_CONFIRMAR').cbs }
  return { creditos, pendentes, porStatus }
}

const valoresDoRegistro = (a: any): ResultadoApuracao => {
  const t = (p: 'Ibs' | 'Cbs') => ({
    debito: Number(a[`debito${p}`]),
    estorno: Number(a[`estorno${p}`]),
    credito: Number(a[`credito${p}`]),
    saldoAnterior: Number(a[`saldoAnterior${p}`]),
    saldo: r2(Number(a[`debito${p}`]) - Number(a[`estorno${p}`]) - Number(a[`credito${p}`]) - Number(a[`saldoAnterior${p}`])),
    aPagar: Number(a[`aPagar${p}`]),
    saldoCredor: Number(a[`saldoCredor${p}`]),
    ressarcimento: Number(a[`ressarcimento${p}`]),
    saldoTransportar: Number(a[`saldoTransportar${p}`]),
  })
  return { informativo: a.informativo, ibs: t('Ibs'), cbs: t('Cbs') }
}

async function saldoAnteriorDe(empresaId: string, competencia: string) {
  const anterior = competenciaAnterior(competencia)
  const reg = await prisma.apuracaoIbsCbs.findUnique({ where: { empresaId_competencia: { empresaId, competencia: anterior } } })
  if (reg) return { saldo: { ibs: Number(reg.saldoTransportarIbs), cbs: Number(reg.saldoTransportarCbs) }, anteriorFechada: true, anterior }
  const algumaAntes = await prisma.apuracaoIbsCbs.findFirst({ where: { empresaId, competencia: { lt: competencia } }, select: { competencia: true } })
  return { saldo: { ibs: 0, cbs: 0 }, anteriorFechada: false, anterior, haLacuna: !!algumaAntes }
}

/** Calcula (ou devolve fechada) a apuração da competência, com os documentos e o resumo de créditos. */
export async function obterApuracao(empresaId: string, competencia: string, opcoes: OpcoesApuracao = {}) {
  validarCompetencia(competencia)
  const fechada = await prisma.apuracaoIbsCbs.findUnique({ where: { empresaId_competencia: { empresaId, competencia } } })
  try {
    await sincronizarCreditos(empresaId)
  } catch {
    // Sincronização de créditos é melhor esforço: a apuração usa o que já está registrado.
  }
  const [{ docs, ilegiveis }, cred, ant] = await Promise.all([
    documentosDaCompetencia(empresaId, competencia, opcoes),
    creditosDaCompetencia(empresaId, competencia),
    saldoAnteriorDe(empresaId, competencia),
  ])
  const tot = totalizarDocumentos(docs.map((d) => ({ tpNF: d.tipo === 'ESTORNO' ? 0 : 1, valorIbsUf: d.valorIbs, valorIbsMun: 0, valorCbs: d.valorCbs })))
  const ano = Number(competencia.slice(0, 4))
  const calculada = calcularApuracao({ ano, debitos: tot.debitos, estornos: tot.estornos, creditos: cred.creditos, saldoAnterior: ant.saldo })

  const avisos: string[] = []
  if (ano <= 2026) avisos.push('2026 é ano de teste: os valores são informativos, sem recolhimento nem saldo transportado.')
  if (ilegiveis > 0) avisos.push(`${ilegiveis} documento(s) com XML ilegível ficaram fora da apuração.`)
  if (!ant.anteriorFechada && ant.haLacuna) avisos.push(`A competência ${ant.anterior} não está fechada: o saldo anterior foi considerado zero.`)
  if (cred.pendentes.ibs > 0 || cred.pendentes.cbs > 0) avisos.push('Há créditos aguardando o pagamento do imposto pelo fornecedor; eles não entram até serem liberados.')
  if (opcoes.incluirHomologacao) avisos.push('Documentos de homologação incluídos (somente conferência).')

  const resultado = fechada ? valoresDoRegistro(fechada) : calculada
  const divergencia =
    !!fechada &&
    (Math.abs(calculada.ibs.debito - resultado.ibs.debito) > 0.009 ||
      Math.abs(calculada.cbs.debito - resultado.cbs.debito) > 0.009 ||
      Math.abs(calculada.ibs.credito - resultado.ibs.credito) > 0.009 ||
      Math.abs(calculada.cbs.credito - resultado.cbs.credito) > 0.009)
  if (divergencia) avisos.push('Os documentos ou créditos mudaram depois do fechamento. Reabra e feche de novo para atualizar.')

  return {
    competencia,
    status: fechada ? 'FECHADA' : 'ABERTA',
    resultado,
    creditosPendentes: cred.pendentes,
    creditosPorStatus: cred.porStatus,
    saldoAnteriorOrigem: ant.anteriorFechada ? ant.anterior : null,
    ressarcimento: fechada?.ressarcimentoData
      ? { enquadramento: fechada.ressarcimentoEnquadr, data: fechada.ressarcimentoData, limiteAnalise: fechada.ressarcimentoLimite }
      : null,
    fechadoEm: fechada?.fechadoEm ?? null,
    documentos: docs,
    avisos,
  }
}

export interface PedidoFechamento {
  ressarcimento?: Valores
  enquadramento?: EnquadramentoRessarcimento
}

/** Fecha a competência: grava a fotografia e o saldo a transportar. Exige a anterior fechada (se já houver histórico). */
export async function fecharApuracao(empresaId: string, competencia: string, usuarioId: string, pedido: PedidoFechamento = {}) {
  validarCompetencia(competencia)
  const existente = await prisma.apuracaoIbsCbs.findUnique({ where: { empresaId_competencia: { empresaId, competencia } } })
  if (existente) throw new ApuracaoError(409, 'Competência já fechada. Reabra para fechar de novo.')
  const ant = await saldoAnteriorDe(empresaId, competencia)
  if (!ant.anteriorFechada && ant.haLacuna) throw new ApuracaoError(409, `Feche antes a competência ${ant.anterior}`)

  const [{ docs }, cred] = await Promise.all([documentosDaCompetencia(empresaId, competencia, {}), creditosDaCompetencia(empresaId, competencia)])
  const tot = totalizarDocumentos(docs.map((d) => ({ tpNF: d.tipo === 'ESTORNO' ? 0 : 1, valorIbsUf: d.valorIbs, valorIbsMun: 0, valorCbs: d.valorCbs })))
  const ano = Number(competencia.slice(0, 4))
  const ress = pedido.ressarcimento ?? { ibs: 0, cbs: 0 }
  const r = calcularApuracao({ ano, debitos: tot.debitos, estornos: tot.estornos, creditos: cred.creditos, saldoAnterior: ant.saldo, ressarcimento: ress })
  const temRess = r.ibs.ressarcimento > 0 || r.cbs.ressarcimento > 0
  if (temRess && !pedido.enquadramento) throw new ApuracaoError(400, 'Informe o enquadramento do pedido de ressarcimento')
  const agora = new Date()
  const prazos = temRess ? prazosRessarcimento(agora, pedido.enquadramento!) : null

  return prisma.apuracaoIbsCbs.create({
    data: {
      empresaId,
      competencia,
      status: 'FECHADA',
      informativo: r.informativo,
      documentos: docs.length,
      debitoIbs: r.ibs.debito,
      debitoCbs: r.cbs.debito,
      estornoIbs: r.ibs.estorno,
      estornoCbs: r.cbs.estorno,
      creditoIbs: r.ibs.credito,
      creditoCbs: r.cbs.credito,
      saldoAnteriorIbs: r.ibs.saldoAnterior,
      saldoAnteriorCbs: r.cbs.saldoAnterior,
      aPagarIbs: r.ibs.aPagar,
      aPagarCbs: r.cbs.aPagar,
      saldoCredorIbs: r.ibs.saldoCredor,
      saldoCredorCbs: r.cbs.saldoCredor,
      ressarcimentoIbs: r.ibs.ressarcimento,
      ressarcimentoCbs: r.cbs.ressarcimento,
      saldoTransportarIbs: r.ibs.saldoTransportar,
      saldoTransportarCbs: r.cbs.saldoTransportar,
      ressarcimentoEnquadr: temRess ? pedido.enquadramento! : null,
      ressarcimentoData: temRess ? agora : null,
      ressarcimentoLimite: prazos?.limiteAnalise ?? null,
      fechadoEm: agora,
      fechadoPor: usuarioId,
    },
  })
}

/** Reabre (apaga a fotografia). Bloqueado se a competência seguinte já estiver fechada. */
export async function reabrirApuracao(empresaId: string, competencia: string) {
  validarCompetencia(competencia)
  const reg = await prisma.apuracaoIbsCbs.findUnique({ where: { empresaId_competencia: { empresaId, competencia } } })
  if (!reg) throw new ApuracaoError(404, 'Competência não está fechada')
  const seguinte = competenciaSeguinte(competencia)
  const proxima = await prisma.apuracaoIbsCbs.findUnique({ where: { empresaId_competencia: { empresaId, competencia: seguinte } }, select: { id: true } })
  if (proxima) throw new ApuracaoError(409, `Reabra antes a competência ${seguinte}`)
  await prisma.apuracaoIbsCbs.delete({ where: { id: reg.id } })
  return { competencia, status: 'ABERTA' }
}

/** Histórico das competências fechadas (mais recentes primeiro). */
export async function listarApuracoes(empresaId: string) {
  const regs = await prisma.apuracaoIbsCbs.findMany({ where: { empresaId }, orderBy: { competencia: 'desc' }, take: 60 })
  return regs.map((a) => ({ id: a.id, competencia: a.competencia, documentos: a.documentos, fechadoEm: a.fechadoEm, ressarcimentoLimite: a.ressarcimentoLimite, ...valoresDoRegistro(a) }))
}

// ── Fase 5.6 — saldo credor de PIS/Cofins até 2026 compensando a CBS (LC 214, art. 378) ──

const CHAVE_SALDO_PIS = 'fiscal.rtc.saldoPisCofins2026'

/** Saldo informado (EFD-Contribuições de dezembro/2026), já usado nas apurações fechadas e o disponível. */
export async function saldoPisCofinsTransicao(empresaId: string) {
  const [p, usado] = await Promise.all([
    prisma.parametro.findFirst({ where: { empresaId, chave: CHAVE_SALDO_PIS }, select: { valor: true } }),
    prisma.apuracaoIbsCbs.aggregate({ where: { empresaId }, _sum: { compensacaoPisCofins: true } }),
  ])
  let dados: { valor?: number; referencia?: string | null; informadoEm?: string } = {}
  try {
    dados = p?.valor ? JSON.parse(p.valor) : {}
  } catch {
    dados = {}
  }
  const valor = Number(dados.valor ?? 0) || 0
  const utilizado = r2(Number(usado._sum.compensacaoPisCofins ?? 0))
  return { informado: !!p, valor: r2(valor), referencia: dados.referencia ?? null, informadoEm: dados.informadoEm ?? null, utilizado, disponivel: r2(Math.max(0, valor - utilizado)) }
}

/** Informa o saldo credor de PIS/Cofins. Não pode ficar abaixo do que já foi usado nas apurações fechadas. */
export async function salvarSaldoPisCofins(empresaId: string, valor: number, referencia?: string | null) {
  if (!(Number.isFinite(valor) && valor >= 0)) throw new ApuracaoError(400, 'Saldo inválido')
  const atual = await saldoPisCofinsTransicao(empresaId)
  if (valor + 0.001 < atual.utilizado) {
    throw new ApuracaoError(409, `Já foram usados ${atual.utilizado.toFixed(2)} em apurações fechadas; o saldo não pode ser menor`)
  }
  const json = JSON.stringify({ valor: r2(valor), referencia: referencia?.trim().slice(0, 120) || null, informadoEm: new Date().toISOString() })
  await prisma.parametro.upsert({
    where: { empresaId_chave: { empresaId, chave: CHAVE_SALDO_PIS } },
    create: { empresaId, chave: CHAVE_SALDO_PIS, valor: json },
    update: { valor: json },
  })
  return saldoPisCofinsTransicao(empresaId)
}