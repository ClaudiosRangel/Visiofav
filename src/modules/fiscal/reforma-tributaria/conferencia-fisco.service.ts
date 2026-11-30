/**
 * Conferência com a apuração assistida da CBS (Fase 5.4). Importa os arquivos de débitos/créditos da Receita
 * e compara, por chave, com os documentos emitidos (débitos) e os créditos das compras (credito_ibs_cbs).
 * empresaId explícito; o arquivo só é aceito se o CNPJ base (ni) for o da empresa.
 */
import { prisma } from '../../../lib/prisma'
import { validarCompetencia } from './apuracao-ibs-cbs'
import { documentosDaCompetencia } from './apuracao-ibs-cbs.service'
import { conferir, ConferenciaFiscoError, lerArquivoFisco, type TipoArquivoFisco } from './conferencia-fisco'

export interface ResultadoImportacaoFisco {
  tipo: TipoArquivoFisco
  geradoEm: Date | null
  linhas: number
  competencias: string[]
}

export async function importarArquivoFisco(empresaId: string, conteudo: unknown): Promise<ResultadoImportacaoFisco> {
  const arq = lerArquivoFisco(conteudo)
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true } })
  if (!empresa) throw new ConferenciaFiscoError(404, 'Empresa não encontrada')
  const base = String(empresa.cnpj ?? '').replace(/\D/g, '').slice(0, 8)
  if (!base || base !== arq.ni) throw new ConferenciaFiscoError(400, `O arquivo é do CNPJ base ${arq.ni}, diferente da empresa selecionada`)

  const LOTE = 200
  for (let i = 0; i < arq.linhas.length; i += LOTE) {
    const lote = arq.linhas.slice(i, i + LOTE)
    await prisma.$transaction(
      lote.map((l) => {
        const valores = {
          documento: l.documento,
          emissao: l.emissao,
          atualizacao: l.atualizacao,
          apurado: l.apurado,
          saldo: l.saldo,
          realizado: l.realizado,
          aApropriar: l.aApropriar,
          suspenso: l.suspenso,
          perdido: l.perdido,
          excedente: l.excedente,
          importadoEm: new Date(),
        }
        return prisma.apuracaoFiscoCbs.upsert({
          where: {
            empresaId_tipo_chave_origem_competencia: { empresaId, tipo: l.tipo, chave: l.chave, origem: l.origem, competencia: l.competencia },
          },
          create: { empresaId, tipo: l.tipo, chave: l.chave, origem: l.origem, competencia: l.competencia, ...valores },
          update: valores,
        })
      }),
    )
  }
  return { tipo: arq.tipo, geradoEm: arq.geradoEm, linhas: arq.linhas.length, competencias: [...new Set(arq.linhas.map((l) => l.competencia))].sort() }
}

async function linhasFisco(empresaId: string, tipo: TipoArquivoFisco, competencia: string) {
  const ls = await prisma.apuracaoFiscoCbs.findMany({ where: { empresaId, tipo, competencia } })
  return ls.map((l) => ({
    chave: l.chave,
    origem: l.origem,
    apurado: Number(l.apurado),
    realizado: Number(l.realizado),
    aApropriar: Number(l.aApropriar),
    saldo: Number(l.saldo),
    importadoEm: l.importadoEm,
  }))
}

/** Conferência da competência: débitos (notas emitidas) e créditos (notas de compra) × Fisco, só CBS. */
export async function conferenciaFisco(empresaId: string, competencia: string) {
  validarCompetencia(competencia)
  const [{ docs }, creditos, fiscoDeb, fiscoCred] = await Promise.all([
    documentosDaCompetencia(empresaId, competencia, {}),
    prisma.creditoIbsCbs.groupBy({
      by: ['chaveAcesso', 'emitenteRazao', 'status'],
      where: { empresaId, competencia, status: { notIn: ['SEM_DESTAQUE'] } },
      _sum: { valorCbs: true },
    }),
    linhasFisco(empresaId, 'DEBITO', competencia),
    linhasFisco(empresaId, 'CREDITO', competencia),
  ])

  // Débitos: devolução de venda emitida pela empresa entra negativa (estorna o débito no Fisco também).
  const deb = conferir(
    docs.map((d) => ({ chave: d.chaveAcesso, cbs: d.tipo === 'ESTORNO' ? -d.valorCbs : d.valorCbs })),
    fiscoDeb,
  )
  const infoDoc = new Map(docs.map((d) => [d.chaveAcesso, { numero: d.numero, modelo: d.modelo, destinatario: d.destinatario }]))

  const somaCred = new Map<string, number>()
  const infoCred = new Map<string, { fornecedor: string; status: string }>()
  for (const c of creditos) {
    somaCred.set(c.chaveAcesso, (somaCred.get(c.chaveAcesso) ?? 0) + Number(c._sum.valorCbs ?? 0))
    infoCred.set(c.chaveAcesso, { fornecedor: c.emitenteRazao, status: c.status })
  }
  const cred = conferir(
    [...somaCred.entries()].map(([chave, cbs]) => ({ chave, cbs })),
    fiscoCred,
  )

  const avisos: string[] = []
  const ultima = (ls: { importadoEm: Date }[]) => (ls.length ? new Date(Math.max(...ls.map((l) => l.importadoEm.getTime()))) : null)
  const ultDeb = ultima(fiscoDeb)
  const ultCred = ultima(fiscoCred)
  if (!ultDeb) avisos.push('Nenhum arquivo de débitos da Receita importado para esta competência.')
  if (!ultCred) avisos.push('Nenhum arquivo de créditos da Receita importado para esta competência.')
  avisos.push('A conferência cobre só a CBS. O IBS (Comitê Gestor) ainda não tem apuração assistida disponível.')
  const liberarPeloFisco = cred.itens.filter((i) => i.fiscoRealizado > 0 && infoCred.get(i.chave)?.status === 'A_CONFIRMAR').length
  if (liberarPeloFisco > 0) avisos.push(`${liberarPeloFisco} nota(s) de compra já têm crédito apropriado pela Receita e ainda aguardam liberação no Vizor.`)

  return {
    competencia,
    importadoEm: { debitos: ultDeb, creditos: ultCred },
    debitos: { resumo: deb.resumo, itens: deb.itens.map((i) => ({ ...i, ...(infoDoc.get(i.chave) ?? {}) })) },
    creditos: { resumo: cred.resumo, itens: cred.itens.map((i) => ({ ...i, ...(infoCred.get(i.chave) ?? {}) })) },
    avisos,
  }
}
