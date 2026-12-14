import { prisma } from '../../lib/prisma'

/** Meta mensal da empresa (cadastro novo do Gerencial). Valores numericos simples para o front. */
export interface MetaEmpresaDTO {
  periodo: string
  metaFaturamento: number
  margemMinimaPerc: number | null
  conversaoAlvoPerc: number | null
  entregaNoPrazoPerc: number | null
  limiteDesvioPerc: number | null
}

function opc(v: unknown): number | null {
  if (v == null) return null
  const x = Number(v)
  return Number.isFinite(x) ? x : null
}

export function paraDTO(m: {
  periodo: string
  metaFaturamento: unknown
  margemMinimaPerc: unknown
  conversaoAlvoPerc: unknown
  entregaNoPrazoPerc: unknown
  limiteDesvioPerc: unknown
}): MetaEmpresaDTO {
  return {
    periodo: m.periodo,
    metaFaturamento: Number(m.metaFaturamento ?? 0),
    margemMinimaPerc: opc(m.margemMinimaPerc),
    conversaoAlvoPerc: opc(m.conversaoAlvoPerc),
    entregaNoPrazoPerc: opc(m.entregaNoPrazoPerc),
    limiteDesvioPerc: opc(m.limiteDesvioPerc),
  }
}

export async function obterMeta(empresaId: string, periodo: string): Promise<MetaEmpresaDTO | null> {
  const m = await prisma.metaEmpresa.findUnique({ where: { empresaId_periodo: { empresaId, periodo } } })
  return m ? paraDTO(m) : null
}

export async function listarMetasDoAno(empresaId: string, ano: number): Promise<MetaEmpresaDTO[]> {
  const metas = await prisma.metaEmpresa.findMany({
    where: { empresaId, periodo: { startsWith: `${ano}-` } },
    orderBy: { periodo: 'asc' },
  })
  return metas.map(paraDTO)
}

export async function gravarMeta(empresaId: string, dto: MetaEmpresaDTO): Promise<MetaEmpresaDTO> {
  const dados = {
    metaFaturamento: dto.metaFaturamento,
    margemMinimaPerc: dto.margemMinimaPerc,
    conversaoAlvoPerc: dto.conversaoAlvoPerc,
    entregaNoPrazoPerc: dto.entregaNoPrazoPerc,
    limiteDesvioPerc: dto.limiteDesvioPerc,
  }
  const m = await prisma.metaEmpresa.upsert({
    where: { empresaId_periodo: { empresaId, periodo: dto.periodo } },
    update: dados,
    create: { empresaId, periodo: dto.periodo, ...dados },
  })
  return paraDTO(m)
}

/** Copia a meta de um mes para outro (sobrescreve o destino). Retorna null se a origem nao existe. */
export async function copiarMeta(empresaId: string, de: string, para: string): Promise<MetaEmpresaDTO | null> {
  const origem = await obterMeta(empresaId, de)
  if (!origem) return null
  return gravarMeta(empresaId, { ...origem, periodo: para })
}
