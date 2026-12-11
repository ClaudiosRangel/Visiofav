/**
 * Pesquisa do Painel de Mapeamento dos Endereços.
 * Isolamento: SEMPRE filtra pelo empresaId recebido (nunca confiar só no prismaScoped).
 */
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { dentroDaFaixa, atendeParidade } from './endereco-dominios'

const qNum = z.coerce.number().int().min(0).optional()

export const zFiltroPesquisa = z.object({
  depositoId: z.string().uuid().optional(),
  estruturaId: z.string().uuid().optional(),
  codigo: z.string().optional(),
  produtoId: z.string().uuid().optional(),
  ruaIni: qNum, ruaFim: qNum, predioIni: qNum, predioFim: qNum,
  nivelIni: qNum, nivelFim: qNum, aptoIni: qNum, aptoFim: qNum,
  lado: z.enum(['PAR', 'IMPAR', 'TODOS']).optional(),
  area: z.enum(['PULMAO', 'PICKING', 'TODOS']).optional(),
  situacao: z.string().optional(),
  estrategia: z.string().optional(),
  tipoEndereco: z.string().optional(),
  bloqueado: z.enum(['SIM', 'NAO', 'TODOS']).optional(),
  disponibilidade: z.enum(['OCUPADO', 'LIVRE', 'TODOS']).optional(),
  ativo: z.enum(['SIM', 'NAO', 'TODOS']).optional().default('SIM'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(5000).default(100),
})
export type FiltroPesquisa = z.infer<typeof zFiltroPesquisa>

const LIMITE_LEITURA = 50000

export async function pesquisarEnderecos(empresaId: string, q: FiltroPesquisa) {
  const and: any[] = [{ OR: [{ empresaId }, { empresaId: null }] }]
  if (q.depositoId) and.push({ depositoId: q.depositoId })
  if (q.estruturaId) and.push({ estruturaId: q.estruturaId })
  if (q.codigo) and.push({ enderecoCompleto: { contains: q.codigo, mode: 'insensitive' } })
  if (q.area && q.area !== 'TODOS') and.push({ areaArmazenagem: q.area })
  if (q.situacao && q.situacao !== 'TODOS') and.push({ tipo: q.situacao })
  if (q.estrategia && q.estrategia !== 'TODOS') and.push({ estrategia: q.estrategia })
  if (q.tipoEndereco && q.tipoEndereco !== 'TODOS') and.push({ tipoEndereco: q.tipoEndereco })
  if (q.bloqueado === 'SIM') and.push({ bloqueado: true })
  if (q.bloqueado === 'NAO') and.push({ bloqueado: false })
  if (q.ativo === 'SIM') and.push({ status: true })
  if (q.ativo === 'NAO') and.push({ status: false })
  const comSaldo = { saldos: { some: { quantidade: { gt: 0 } } } }
  if (q.disponibilidade === 'OCUPADO') and.push(comSaldo)
  if (q.disponibilidade === 'LIVRE') and.push({ NOT: comSaldo })
  if (q.produtoId) and.push({ saldos: { some: { produtoId: q.produtoId, quantidade: { gt: 0 } } } })

  // Faixas e paridade são numéricas sobre segmentos texto ("001"): aplicadas em
  // memória, depois do isolamento por empresa e dos demais filtros no banco.
  const candidatos = await prisma.endereco.findMany({
    where: { AND: and },
    take: LIMITE_LEITURA,
    orderBy: [{ codigoRua: 'asc' }, { codigoPredio: 'asc' }, { codigoNivel: 'asc' }, { codigoApto: 'asc' }],
    select: {
      id: true, depositoId: true, enderecoCompleto: true, codigoRua: true, codigoPredio: true, codigoNivel: true, codigoApto: true,
      tipo: true, areaArmazenagem: true, estrategia: true, tipoEndereco: true, status: true,
      bloqueado: true, motivoBloqueio: true, quarentena: true,
      deposito: { select: { descricao: true } },
      zona: { select: { descricao: true } },
      estrutura: { select: { descricao: true, tipo: true } },
      saldos: {
        where: { quantidade: { gt: 0 } },
        select: { quantidade: true, lote: true, produto: { select: { codigo: true, nome: true } } },
      },
    },
  })
  const filtrados = candidatos.filter((e) =>
    dentroDaFaixa(e.codigoRua, q.ruaIni, q.ruaFim) &&
    dentroDaFaixa(e.codigoPredio, q.predioIni, q.predioFim) &&
    dentroDaFaixa(e.codigoNivel, q.nivelIni, q.nivelFim) &&
    dentroDaFaixa(e.codigoApto, q.aptoIni, q.aptoFim) &&
    atendeParidade(e.codigoPredio, q.lado))

  const ocupados = filtrados.filter((e) => e.saldos.length > 0).length
  const bloqueados = filtrados.filter((e) => e.bloqueado).length
  return {
    filtrados,
    resumo: { total: filtrados.length, ocupados, livres: filtrados.length - ocupados, bloqueados },
    truncado: candidatos.length >= LIMITE_LEITURA,
  }
}

export function paginarResultado(r: Awaited<ReturnType<typeof pesquisarEnderecos>>, page: number, limit: number) {
  const data = r.filtrados.slice((page - 1) * limit, page * limit).map(({ saldos, ...e }) => ({
    ...e,
    ocupado: saldos.length > 0,
    produtos: saldos.map((s) => ({ codigo: s.produto.codigo, nome: s.produto.nome, lote: s.lote, quantidade: Number(s.quantidade) })),
  }))
  return {
    data, total: r.resumo.total, page, limit, totalPages: Math.ceil(r.resumo.total / limit),
    resumo: r.resumo, truncado: r.truncado,
  }
}
