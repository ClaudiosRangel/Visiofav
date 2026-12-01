/**
 * Créditos de IBS/CBS nas compras (Fase 5.1). Lê as NF-e de entrada guardadas em xml_importado (upload e
 * distribuição DF-e) e grava o crédito de cada item em credito_ibs_cbs. Idempotente; empresaId explícito.
 */
import { prisma } from '../../../lib/prisma'
import {
  competenciaApropriacao,
  extrairCreditosDoXml,
  numeroDaChave,
  resumirCreditos,
  tituloCorrespondeNota,
  type ModoLiberacao,
  type StatusCredito,
} from './creditos-ibs-cbs'

export class CreditoIbsCbsError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

/** Manifestações que indicam que a operação não é da empresa (sem direito a crédito). */
const MANIFESTACAO_SEM_DIREITO = new Set(['DESCONHECIMENTO', 'NAO_REALIZADA'])

export interface ResultadoSincronizacao {
  notasLidas: number
  notasIgnoradas: number
  itensGravados: number
}

/**
 * Processa as NF-e de compra ainda sem crédito registrado. Ignora notas emitidas pela própria empresa e
 * notas cujo destinatário não é a empresa. Não altera créditos já registrados (o status manual é preservado).
 */
export async function sincronizarCreditos(empresaId: string, limite = 500): Promise<ResultadoSincronizacao> {
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true } })
  if (!empresa) throw new CreditoIbsCbsError(404, 'Empresa não encontrada')
  const cnpjEmpresa = String(empresa.cnpj ?? '').replace(/\D/g, '')

  const pendentes = await prisma.$queryRawUnsafe<Array<{ id: string; xml_completo: string; manifestacao: string | null }>>(
    `SELECT x.id, x.xml_completo, x.manifestacao
       FROM xml_importado x
      WHERE x.empresa_id = $1 AND x.tipo = 'NFE'
        AND NOT EXISTS (SELECT 1 FROM credito_ibs_cbs c WHERE c.empresa_id = x.empresa_id AND c.chave_acesso = x.chave_acesso)
      ORDER BY x.data_emissao
      LIMIT $2`,
    empresaId,
    limite,
  )

  const r: ResultadoSincronizacao = { notasLidas: 0, notasIgnoradas: 0, itensGravados: 0 }
  for (const p of pendentes) {
    let nota
    try {
      nota = extrairCreditosDoXml(p.xml_completo)
    } catch {
      nota = null
    }
    if (!nota || nota.emitenteCnpj === cnpjEmpresa || (cnpjEmpresa && nota.destinatarioCnpj && nota.destinatarioCnpj !== cnpjEmpresa)) {
      r.notasIgnoradas++
      continue
    }
    const semDireito = p.manifestacao != null && MANIFESTACAO_SEM_DIREITO.has(p.manifestacao)
    // Nota de crédito do fornecedor (finNFe 5, NT 2025.002) reduz o imposto dele e, na mesma medida, o crédito
    // da empresa: entra com valores negativos. Nota de débito (6), complementar (2) e ajuste (3) somam.
    const sinal = nota.finNFe === 5 ? -1 : 1
    const dados = nota.itens.map((i) => ({
      empresaId,
      xmlImportadoId: p.id,
      chaveAcesso: nota!.chaveAcesso,
      emitenteCnpj: nota!.emitenteCnpj.slice(0, 14),
      emitenteRazao: nota!.emitenteRazao,
      dataEmissao: nota!.dataEmissao,
      competencia: nota!.competencia,
      nItem: i.nItem,
      descricao: i.descricao || '-',
      ncm: i.ncm,
      cfop: i.cfop,
      cst: i.cst.slice(0, 3),
      cClassTrib: i.cClassTrib.slice(0, 6),
      valorBase: sinal * i.valorBase,
      valorIbsUf: sinal * i.valorIbsUf,
      valorIbsMun: sinal * i.valorIbsMun,
      valorCbs: sinal * i.valorCbs,
      status: semDireito && i.status !== 'SEM_DESTAQUE' ? 'SEM_DIREITO' : i.status,
      motivo: semDireito ? `Manifestação: ${p.manifestacao}` : nota.finNFe === 5 ? 'Nota de crédito do fornecedor (estorna o crédito)' : null,
    }))
    const criados = await prisma.creditoIbsCbs.createMany({ data: dados, skipDuplicates: true })
    r.notasLidas++
    r.itensGravados += criados.count
  }
  return r
}

export interface FiltroCreditos {
  competencia: string
  status?: StatusCredito
  emitenteCnpj?: string
}

export async function listarCreditos(empresaId: string, f: FiltroCreditos) {
  if (!/^\d{4}-\d{2}$/.test(f.competencia)) throw new CreditoIbsCbsError(400, 'Competência no formato AAAA-MM')
  const linhas = await prisma.creditoIbsCbs.findMany({
    where: {
      empresaId,
      competencia: f.competencia,
      ...(f.status ? { status: f.status } : {}),
      ...(f.emitenteCnpj ? { emitenteCnpj: f.emitenteCnpj.replace(/\D/g, '') } : {}),
    },
    orderBy: [{ dataEmissao: 'asc' }, { chaveAcesso: 'asc' }, { nItem: 'asc' }],
    take: 5000,
  })
  const itens = linhas.map((l) => ({
    ...l,
    valorBase: Number(l.valorBase),
    valorIbsUf: Number(l.valorIbsUf),
    valorIbsMun: Number(l.valorIbsMun),
    valorCbs: Number(l.valorCbs),
  }))
  return { competencia: f.competencia, resumo: resumirCreditos(itens), itens }
}

/** Marca (ou desmarca) um item como sem direito a crédito — ex.: uso ou consumo pessoal (LC 214, art. 57). */
export async function marcarSemDireito(empresaId: string, id: string, semDireito: boolean, motivo?: string | null) {
  const atual = await prisma.creditoIbsCbs.findFirst({ where: { id, empresaId } })
  if (!atual) throw new CreditoIbsCbsError(404, 'Crédito não encontrado')
  if (atual.status === 'SEM_DESTAQUE') throw new CreditoIbsCbsError(400, 'Item sem IBS/CBS destacado não tem crédito')
  const ano = Number(atual.competencia.slice(0, 4))
  const status: StatusCredito = semDireito ? 'SEM_DIREITO' : ano <= 2026 ? 'INFORMATIVO' : 'A_CONFIRMAR'
  if (semDireito && !(motivo && motivo.trim().length >= 5)) throw new CreditoIbsCbsError(400, 'Informe o motivo (mínimo 5 caracteres)')
  return prisma.creditoIbsCbs.update({
    where: { id },
    data: { status, motivo: semDireito ? motivo!.trim().slice(0, 200) : null },
  })
}

// ── Fase 5.3 — liberação do crédito pela extinção do débito do fornecedor (LC 214, arts. 27 e 47) ──

async function exigirCompetenciaAberta(empresaId: string, competencia: string) {
  const fechada = await prisma.apuracaoIbsCbs.findUnique({ where: { empresaId_competencia: { empresaId, competencia } }, select: { id: true } })
  if (fechada) throw new CreditoIbsCbsError(409, `A apuração de ${competencia} está fechada. Reabra-a ou informe uma data posterior.`)
}

export interface PedidoLiberacao {
  modo: ModoLiberacao
  /** Data da extinção do débito (pagamento, liquidação financeira, recolhimento ou compensação). */
  dataExtincao: Date
  referencia?: string | null
  contaPagarId?: string | null
}

/** Libera os créditos da nota que aguardam a extinção do débito do fornecedor. */
export async function liberarCreditosDaNota(empresaId: string, chaveAcesso: string, p: PedidoLiberacao) {
  if (Number.isNaN(p.dataExtincao.getTime())) throw new CreditoIbsCbsError(400, 'Data da extinção inválida')
  if (p.dataExtincao.getTime() > Date.now() + 24 * 60 * 60 * 1000) throw new CreditoIbsCbsError(400, 'A data da extinção não pode ser futura')
  const itens = await prisma.creditoIbsCbs.findMany({ where: { empresaId, chaveAcesso, status: 'A_CONFIRMAR' }, select: { id: true, competencia: true } })
  if (itens.length === 0) throw new CreditoIbsCbsError(404, 'Nenhum crédito aguardando pagamento nesta nota')
  if (p.contaPagarId) {
    const titulo = await prisma.contaPagar.findFirst({ where: { id: p.contaPagarId, empresaId }, select: { id: true } })
    if (!titulo) throw new CreditoIbsCbsError(404, 'Título a pagar não encontrado')
  }
  const comp = competenciaApropriacao(itens[0].competencia, p.dataExtincao)
  await exigirCompetenciaAberta(empresaId, comp)
  const r = await prisma.creditoIbsCbs.updateMany({
    where: { empresaId, chaveAcesso, status: 'A_CONFIRMAR' },
    data: {
      status: 'LIBERADO',
      liberacaoModo: p.modo,
      liberadoEm: p.dataExtincao,
      competenciaApropriacao: comp,
      liberacaoRef: p.referencia?.trim().slice(0, 100) || null,
      contaPagarId: p.contaPagarId ?? null,
    },
  })
  return { chaveAcesso, itens: r.count, competenciaApropriacao: comp }
}

/** Desfaz a liberação (volta a aguardar pagamento), se a competência de apropriação estiver aberta. */
export async function reverterLiberacao(empresaId: string, chaveAcesso: string) {
  const item = await prisma.creditoIbsCbs.findFirst({
    where: { empresaId, chaveAcesso, status: 'LIBERADO' },
    select: { competenciaApropriacao: true, competencia: true },
  })
  if (!item) throw new CreditoIbsCbsError(404, 'Nenhum crédito liberado nesta nota')
  await exigirCompetenciaAberta(empresaId, item.competenciaApropriacao ?? item.competencia)
  const r = await prisma.creditoIbsCbs.updateMany({
    where: { empresaId, chaveAcesso, status: 'LIBERADO' },
    data: { status: 'A_CONFIRMAR', liberacaoModo: null, liberadoEm: null, competenciaApropriacao: null, liberacaoRef: null, contaPagarId: null },
  })
  return { chaveAcesso, itens: r.count }
}

/**
 * Notas com crédito aguardando pagamento, com os títulos a pagar já quitados do mesmo fornecedor e número.
 * O título pago é só uma pista: sem split payment, o crédito depende do recolhimento do fornecedor.
 */
export async function listarPendentesDeLiberacao(empresaId: string) {
  const grupos = await prisma.creditoIbsCbs.groupBy({
    by: ['chaveAcesso', 'emitenteCnpj', 'emitenteRazao', 'dataEmissao', 'competencia'],
    where: { empresaId, status: 'A_CONFIRMAR' },
    _sum: { valorIbsUf: true, valorIbsMun: true, valorCbs: true },
    _count: { _all: true },
    orderBy: { dataEmissao: 'asc' },
  })
  const cnpjs = new Set(grupos.map((g) => g.emitenteCnpj))
  const fornecedores = cnpjs.size ? await prisma.fornecedor.findMany({ where: { empresaId }, select: { id: true, cnpj: true } }) : []
  const porCnpj = new Map<string, string[]>()
  for (const f of fornecedores) {
    const c = String(f.cnpj ?? '').replace(/\D/g, '')
    if (cnpjs.has(c)) porCnpj.set(c, [...(porCnpj.get(c) ?? []), f.id])
  }
  const ids = [...porCnpj.values()].flat()
  const titulos = ids.length
    ? await prisma.contaPagar.findMany({
        where: { empresaId, fornecedorId: { in: ids }, status: 'PAGA' },
        select: { id: true, fornecedorId: true, numeroDocumento: true, dataPagamento: true, valorPago: true, valor: true, formaPagamento: true },
      })
    : []
  const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
  return grupos.map((g) => {
    const nNF = numeroDaChave(g.chaveAcesso)
    const doFornecedor = new Set(porCnpj.get(g.emitenteCnpj) ?? [])
    const pagos = titulos
      .filter((t) => t.fornecedorId && doFornecedor.has(t.fornecedorId) && tituloCorrespondeNota(t.numeroDocumento, nNF))
      .map((t) => ({ id: t.id, numeroDocumento: t.numeroDocumento, dataPagamento: t.dataPagamento, valor: Number(t.valorPago ?? t.valor), formaPagamento: t.formaPagamento }))
    return {
      chaveAcesso: g.chaveAcesso,
      numero: nNF,
      emitenteCnpj: g.emitenteCnpj,
      emitenteRazao: g.emitenteRazao,
      dataEmissao: g.dataEmissao,
      competencia: g.competencia,
      itens: g._count._all,
      valorIbs: r2(Number(g._sum.valorIbsUf ?? 0) + Number(g._sum.valorIbsMun ?? 0)),
      valorCbs: r2(Number(g._sum.valorCbs ?? 0)),
      titulosPagos: pagos,
    }
  })
}
