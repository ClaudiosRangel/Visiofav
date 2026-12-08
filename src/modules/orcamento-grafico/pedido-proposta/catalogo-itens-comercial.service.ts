/**
 * Cadastro COMERCIAL dos itens exibidos no Portal do Representante e em Pedidos/Propostas
 * (reunião 02/02/2026). Cada item tem um nome exibido e se vincula (N:N) a atividades de
 * acabamento (AcabamentoGrafico) ou suportes (SuporteGrafico) do cadastro de produção.
 *
 * Tipos: ACABAMENTO | CARTAO | MICROONDULADO | ACONDICIONAMENTO.
 * Isolamento: empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'

export const TIPOS_ITEM = ['ACABAMENTO', 'CARTAO', 'MICROONDULADO', 'ACONDICIONAMENTO'] as const
export type TipoItemComercial = (typeof TIPOS_ITEM)[number]

export class CatalogoItemError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'CatalogoItemError'
  }
}

/** Tipo de vínculo aceito por tipo de item (acondicionamento também é uma atividade de produção). */
export function refTipoDe(tipo: TipoItemComercial): 'ACABAMENTO' | 'SUPORTE' {
  return tipo === 'CARTAO' || tipo === 'MICROONDULADO' ? 'SUPORTE' : 'ACABAMENTO'
}

export function validarTipo(t: string): TipoItemComercial {
  if ((TIPOS_ITEM as readonly string[]).includes(t)) return t as TipoItemComercial
  throw new CatalogoItemError(400, 'Tipo de item inválido.', 'TIPO_INVALIDO')
}

export interface ItemComercialView {
  id: string
  tipo: TipoItemComercial
  nome: string
  ordem: number
  status: boolean
  vinculos: Array<{ refId: string; rotulo: string }>
}

async function rotulosDe(empresaId: string, tipo: TipoItemComercial, ids: string[]): Promise<Map<string, string>> {
  const m = new Map<string, string>()
  if (ids.length === 0) return m
  if (refTipoDe(tipo) === 'SUPORTE') {
    const rows = await prisma.suporteGrafico.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, descricao: true } })
    rows.forEach((r) => m.set(r.id, r.descricao))
  } else {
    const rows = await prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true } })
    rows.forEach((r) => m.set(r.id, r.nome))
  }
  return m
}

export async function listarItens(empresaId: string, tipo: TipoItemComercial): Promise<ItemComercialView[]> {
  const itens = await prisma.itemCatalogoComercial.findMany({
    where: { empresaId, tipo },
    orderBy: [{ ordem: 'asc' }, { nome: 'asc' }],
    include: { vinculos: true },
  })
  const rotulos = await rotulosDe(empresaId, tipo, [...new Set(itens.flatMap((i) => i.vinculos.map((v) => v.refId)))])
  return itens.map((i) => ({
    id: i.id,
    tipo: i.tipo as TipoItemComercial,
    nome: i.nome,
    ordem: i.ordem,
    status: i.status,
    vinculos: i.vinculos.map((v) => ({ refId: v.refId, rotulo: rotulos.get(v.refId) ?? '(removido)' })),
  }))
}

export interface SalvarItemInput {
  nome: string
  ordem?: number
  status?: boolean
  /** Ids do cadastro de produção (atividades ou suportes, conforme o tipo). */
  vinculos?: string[]
}

async function validarVinculos(empresaId: string, tipo: TipoItemComercial, ids: string[]): Promise<string[]> {
  const unicos = [...new Set(ids)]
  if (unicos.length === 0) return []
  const rotulos = await rotulosDe(empresaId, tipo, unicos)
  if (rotulos.size !== unicos.length) {
    throw new CatalogoItemError(400, 'Há vínculo para um cadastro de produção que não existe nesta empresa.', 'VINCULO_INVALIDO')
  }
  return unicos
}

function nomeValido(nome: string): string {
  const n = (nome ?? '').trim()
  if (n.length < 2 || n.length > 120) throw new CatalogoItemError(400, 'Informe o nome (2 a 120 caracteres).', 'NOME_INVALIDO')
  return n
}

export async function criarItem(empresaId: string, tipoRaw: string, input: SalvarItemInput): Promise<ItemComercialView> {
  const tipo = validarTipo(tipoRaw)
  const nome = nomeValido(input.nome)
  const vinculos = await validarVinculos(empresaId, tipo, input.vinculos ?? [])
  const dup = await prisma.itemCatalogoComercial.findFirst({ where: { empresaId, tipo, nome: { equals: nome, mode: 'insensitive' } }, select: { id: true } })
  if (dup) throw new CatalogoItemError(409, 'Já existe um item com esse nome.', 'NOME_DUPLICADO')
  const criado = await prisma.itemCatalogoComercial.create({
    data: {
      empresaId, tipo, nome, ordem: input.ordem ?? 0, status: input.status ?? true,
      vinculos: { create: vinculos.map((refId) => ({ refTipo: refTipoDe(tipo), refId })) },
    },
  })
  return (await listarItens(empresaId, tipo)).find((i) => i.id === criado.id)!
}

export async function atualizarItem(empresaId: string, id: string, input: Partial<SalvarItemInput>): Promise<ItemComercialView> {
  const atual = await prisma.itemCatalogoComercial.findFirst({ where: { id, empresaId } })
  if (!atual) throw new CatalogoItemError(404, 'Item não encontrado.', 'NAO_ENCONTRADO')
  const tipo = atual.tipo as TipoItemComercial
  const data: Record<string, unknown> = {}
  if (input.nome !== undefined) {
    const nome = nomeValido(input.nome)
    const dup = await prisma.itemCatalogoComercial.findFirst({
      where: { empresaId, tipo, id: { not: id }, nome: { equals: nome, mode: 'insensitive' } }, select: { id: true },
    })
    if (dup) throw new CatalogoItemError(409, 'Já existe um item com esse nome.', 'NOME_DUPLICADO')
    data.nome = nome
  }
  if (input.ordem !== undefined) data.ordem = input.ordem
  if (input.status !== undefined) data.status = input.status
  const vinculos = input.vinculos !== undefined ? await validarVinculos(empresaId, tipo, input.vinculos) : null
  await prisma.$transaction(async (tx) => {
    if (Object.keys(data).length) await tx.itemCatalogoComercial.update({ where: { id }, data })
    if (vinculos) {
      await tx.itemCatalogoComercialVinculo.deleteMany({ where: { itemId: id } })
      if (vinculos.length) {
        await tx.itemCatalogoComercialVinculo.createMany({ data: vinculos.map((refId) => ({ itemId: id, refTipo: refTipoDe(tipo), refId })) })
      }
    }
  })
  return (await listarItens(empresaId, tipo)).find((i) => i.id === id)!
}

export async function excluirItem(empresaId: string, id: string): Promise<void> {
  const r = await prisma.itemCatalogoComercial.deleteMany({ where: { id, empresaId } })
  if (r.count === 0) throw new CatalogoItemError(404, 'Item não encontrado.', 'NAO_ENCONTRADO')
}

/** Itens sugeridos pela reunião de 02/02/2026 (carga inicial; vínculos tentados por nome). */
const SUGERIDOS: Record<TipoItemComercial, Array<{ nome: string; casar: string[] }>> = {
  CARTAO: [
    { nome: 'Fibra longa', casar: ['fibra longa'] },
    { nome: 'Duplex', casar: ['duplex'] },
    { nome: 'Triplex', casar: ['triplex'] },
  ],
  ACABAMENTO: [
    { nome: 'Plastificação', casar: ['poliester', 'poliéster', 'plastific'] },
    { nome: 'Verniz UV', casar: ['verniz uv'] },
    { nome: 'Verniz Brilho', casar: ['verniz ba brilho', 'verniz offset brilho'] },
    { nome: 'Verniz Fosco', casar: ['verniz ba fosco', 'verniz offset fosco'] },
  ],
  // Microondulado: o Comercial define as opções na aba própria (depende dos suportes cadastrados).
  MICROONDULADO: [],
  ACONDICIONAMENTO: [
    { nome: 'Caixa Padrão', casar: ['caixa padrão', 'caixa padrao'] },
    { nome: 'Caixa Opcional', casar: ['caixa opcional'] },
    { nome: 'Palete', casar: ['palete', 'pallet'] },
    { nome: 'Pacote', casar: ['pacote'] },
  ],
}

function norm(t: string): string {
  return t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

/** Cria os itens sugeridos que ainda não existem e vincula por nome o que for encontrado. Idempotente. */
export async function criarItensSugeridos(empresaId: string): Promise<{ criados: number }> {
  const [acabs, suportes] = await Promise.all([
    prisma.acabamentoGrafico.findMany({ where: { empresaId, status: true }, select: { id: true, nome: true, acondicionamento: true } }),
    prisma.suporteGrafico.findMany({ where: { empresaId, status: true }, select: { id: true, descricao: true } }),
  ])
  let criados = 0
  for (const tipo of TIPOS_ITEM) {
    let ordem = 0
    for (const s of SUGERIDOS[tipo]) {
      ordem += 1
      const ja = await prisma.itemCatalogoComercial.findFirst({ where: { empresaId, tipo, nome: { equals: s.nome, mode: 'insensitive' } }, select: { id: true } })
      if (ja) continue
      const alvos = s.casar.map(norm)
      const ids = tipo === 'CARTAO'
        ? suportes.filter((x) => alvos.some((a) => norm(x.descricao).includes(a))).map((x) => x.id)
        : acabs
            .filter((x) => (tipo === 'ACONDICIONAMENTO') === x.acondicionamento)
            .filter((x) => alvos.some((a) => norm(x.nome).includes(a)))
            .map((x) => x.id)
      await prisma.itemCatalogoComercial.create({
        data: {
          empresaId, tipo, nome: s.nome, ordem,
          vinculos: { create: ids.map((refId) => ({ refTipo: refTipoDe(tipo), refId })) },
        },
      })
      criados += 1
    }
  }
  return { criados }
}
