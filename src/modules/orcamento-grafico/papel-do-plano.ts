import { prisma } from '../../lib/prisma'

/**
 * Papel (PrecoMateriaPrima) de um bloco do plano: preço/kg e gramatura que entram no cálculo.
 *
 * A tela do plano grava o id do PAPEL. Planos gravados antes guardavam o id do SUPORTE (a família, em
 * `suporte_grafico`, sem preço): nesse caso procura o papel daquele suporte com preço, pela gramatura
 * informada; sem gramatura, só aceita quando o suporte tem um único papel com preço. Nunca inventa.
 */
export interface PapelResolvido {
  id: string
  precoKg: number
  gramatura: number | null
}

export async function resolverPapelDoPlano(
  empresaId: string,
  id: string | null | undefined,
  gramatura?: number | null,
): Promise<PapelResolvido | null> {
  if (!id) return null
  const direto = await prisma.precoMateriaPrima.findFirst({
    where: { id, empresaId },
    select: { id: true, precoUnitario: true, gramatura: true },
  })
  if (direto) return paraResolvido(direto)

  const suporte = await prisma.suporteGrafico.findFirst({ where: { id, empresaId }, select: { id: true } })
  if (!suporte) return null
  const papeis = await prisma.precoMateriaPrima.findMany({
    where: { empresaId, suporteId: id, status: true, precoUnitario: { gt: 0 } },
    select: { id: true, precoUnitario: true, gramatura: true },
  })
  const g = Number(gramatura ?? 0)
  const escolhido =
    g > 0 ? papeis.find((p) => Number(p.gramatura ?? 0) === g) : papeis.length === 1 ? papeis[0] : undefined
  return escolhido ? paraResolvido(escolhido) : null
}

export interface PapelCandidato {
  id: string
  descricao: string
  gramatura: number | null
  precoKg: number
}

/** Largura da bobina no nome do papel ("... Bobina de 920" → 920). */
function larguraBobina(descricao: string): number | null {
  const m = /bobina\s+de\s+(\d+(?:[.,]\d+)?)/i.exec(descricao)
  return m ? Number(m[1].replace(',', '.')) : null
}

/**
 * Escolhe o papel de um suporte + gramatura entre os candidatos do cadastro, sem inventar:
 *  1. um único candidato → ele;
 *  2. bobina cuja largura é um dos lados do formato da folha (540 x 920 → "Bobina de 920");
 *  3. papel sem bobina no nome (o papel genérico da gramatura);
 *  4. todos com o mesmo preço → o primeiro por nome (o custo não muda);
 *  senão → nenhum (o usuário escolhe o "Preço do Papel").
 */
export function escolherPapelDoSuporte(
  candidatos: PapelCandidato[],
  formato?: { largura?: number | null; altura?: number | null },
): PapelCandidato | null {
  const lista = [...candidatos].sort((a, b) => a.descricao.localeCompare(b.descricao, 'pt-BR'))
  if (lista.length === 0) return null
  if (lista.length === 1) return lista[0]
  const lados = [Number(formato?.largura ?? 0), Number(formato?.altura ?? 0)].filter((x) => x > 0)
  const porBobina = lista.filter((p) => {
    const l = larguraBobina(p.descricao)
    return l != null && lados.some((x) => Math.abs(x - l) < 0.5)
  })
  if (porBobina.length === 1) return porBobina[0]
  const genericos = lista.filter((p) => larguraBobina(p.descricao) == null)
  if (genericos.length === 1) return genericos[0]
  const precos = new Set(lista.map((p) => p.precoKg.toFixed(4)))
  return precos.size === 1 ? lista[0] : null
}

/** Papel do cadastro para um suporte (família) + gramatura. Isolado por empresa. */
export async function papelPorSuporteEGramatura(
  empresaId: string,
  suporteId: string | null | undefined,
  gramatura: number | null | undefined,
  formato?: { largura?: number | null; altura?: number | null },
): Promise<PapelCandidato | null> {
  const g = Number(gramatura ?? 0)
  if (!suporteId || !(g > 0)) return null
  const papeis = await prisma.precoMateriaPrima.findMany({
    where: { empresaId, suporteId, gramatura: g, status: true, precoUnitario: { gt: 0 } },
    select: { id: true, descricao: true, gramatura: true, precoUnitario: true },
  })
  return escolherPapelDoSuporte(
    papeis.map((p) => ({ id: p.id, descricao: p.descricao, gramatura: Number(p.gramatura ?? 0) || null, precoKg: Number(p.precoUnitario) || 0 })),
    formato,
  )
}

/**
 * Completa o papel do item quando a tela informou só o suporte e a gramatura (sem o "Preço do Papel"),
 * ou quando o papel gravado é de outra gramatura/suporte (escolha antiga). Grava o id e o nome do papel
 * no `body`. Papel escolhido que confere com suporte e gramatura fica como está.
 */
export async function completarPapelPeloSuporte(
  empresaId: string,
  body: {
    papelId?: string | null
    papelDescricao?: string | null
    suporteId?: string | null
    gramatura?: number | null
    formatoCorteLarguraMm?: number | null
    formatoCorteAlturaMm?: number | null
  },
): Promise<void> {
  const g = Number(body.gramatura ?? 0)
  if (!body.suporteId || !(g > 0)) return
  if (body.papelId) {
    const atual = await prisma.precoMateriaPrima.findFirst({
      where: { id: body.papelId, empresaId },
      select: { suporteId: true, gramatura: true, descricao: true },
    })
    const confere = atual && (!atual.suporteId || atual.suporteId === body.suporteId) && Number(atual.gramatura ?? 0) === g
    if (confere) {
      body.papelDescricao = atual.descricao
      return
    }
  }
  const papel = await papelPorSuporteEGramatura(empresaId, body.suporteId, g, {
    largura: body.formatoCorteLarguraMm,
    altura: body.formatoCorteAlturaMm,
  })
  body.papelId = papel?.id ?? null
  // Sem papel no cadastro: o nome antigo não vale mais (era de outra escolha).
  body.papelDescricao = papel?.descricao ?? null
}

function paraResolvido(p: { id: string; precoUnitario: unknown; gramatura: unknown }): PapelResolvido {
  const g = Number(p.gramatura ?? 0)
  return { id: p.id, precoKg: Number(p.precoUnitario) || 0, gramatura: g > 0 ? g : null }
}
