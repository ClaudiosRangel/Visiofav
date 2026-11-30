/**
 * Créditos de IBS/CBS nas compras (Fase 5.1). Lê as NF-e de entrada guardadas em xml_importado (upload e
 * distribuição DF-e) e grava o crédito de cada item em credito_ibs_cbs. Idempotente; empresaId explícito.
 */
import { prisma } from '../../../lib/prisma'
import { extrairCreditosDoXml, resumirCreditos, type StatusCredito } from './creditos-ibs-cbs'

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
      valorBase: i.valorBase,
      valorIbsUf: i.valorIbsUf,
      valorIbsMun: i.valorIbsMun,
      valorCbs: i.valorCbs,
      status: semDireito && i.status !== 'SEM_DESTAQUE' ? 'SEM_DIREITO' : i.status,
      motivo: semDireito ? `Manifestação: ${p.manifestacao}` : null,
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
