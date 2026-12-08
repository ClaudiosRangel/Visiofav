/**
 * Catálogo comercial ÚNICO — fonte das listas de seleção usadas tanto no
 * Portal do Representante quanto em Pedidos/Propostas (alinhamento reunião
 * 24/11/2026). Garante que os dois formulários ofereçam exatamente as mesmas
 * opções: tipos de embalagem e acabamentos marcados com `exibirComercial`,
 * suportes (cartão / microondulado), acondicionamentos e prazos de pagamento.
 *
 * Isolamento: empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'

export interface CatalogoComercial {
  tiposEmbalagem: Array<{ id: string; codigo: string; descricao: string }>
  acabamentos: Array<{ id: string; codigo: string; nome: string }>
  acondicionamentos: Array<{ id: string; nome: string }>
  suportes: Array<{ id: string; descricao: string; tipoSuporte: string; gramaturas: string[] }>
  /** Opções de microondulado (composição Cartão + Microondulado). Definidas na aba Microondulados do Catálogo. */
  microondulados: Array<{ id: string; descricao: string; tipoSuporte: string; gramaturas: string[] }>
  prazos: Array<{ id: string; descricao: string }>
}

function gramaturasDe(texto: string | null): string[] {
  if (!texto) return []
  return texto
    .split(/[,;\s]+/)
    .map((g) => g.trim())
    .filter(Boolean)
}

/** Remove itens com a mesma descrição (mantém o primeiro). */
function unicosPor<T>(itens: T[], chave: (i: T) => string): T[] {
  const vistos = new Set<string>()
  return itens.filter((i) => {
    const k = chave(i).trim().toLowerCase()
    if (!k || vistos.has(k)) return false
    vistos.add(k)
    return true
  })
}

export async function obterCatalogoComercial(empresaId: string): Promise<CatalogoComercial> {
  const [tipos, acabs, acond, suportes, prazos] = await Promise.all([
    prisma.tipoEmbalagem.findMany({
      where: { empresaId, status: true, exibirComercial: true } as never,
      select: { id: true, codigo: true, descricao: true },
      orderBy: { descricao: 'asc' },
    }),
    prisma.acabamentoGrafico.findMany({
      where: {
        empresaId, status: true, exibirComercial: true,
        tipoAtividade: 'ACABAMENTO', acondicionamento: false,
      } as never,
      select: { id: true, codigo: true, nome: true },
      orderBy: { nome: 'asc' },
    }),
    prisma.acabamentoGrafico.findMany({
      where: { empresaId, status: true, exibirComercial: true, acondicionamento: true } as never,
      select: { id: true, nome: true },
      orderBy: { nome: 'asc' },
    }),
    prisma.suporteGrafico.findMany({
      where: { empresaId, status: true },
      select: { id: true, descricao: true, tipoSuporte: true, gramaturas: true },
      orderBy: { descricao: 'asc' },
    }),
    prisma.condicaoPagamentoComercial.findMany({
      where: { empresaId, status: true },
      select: { id: true, descricao: true },
      orderBy: [{ dias: 'asc' }, { descricao: 'asc' }],
    }),
  ])

  const suportesView = suportes.map((s) => ({
    id: s.id,
    descricao: s.descricao,
    tipoSuporte: s.tipoSuporte,
    gramaturas: gramaturasDe(s.gramaturas),
  }))
  const base: CatalogoComercial = {
    tiposEmbalagem: unicosPor(tipos as CatalogoComercial['tiposEmbalagem'], (t) => t.descricao),
    acabamentos: unicosPor(acabs as CatalogoComercial['acabamentos'], (a) => a.nome),
    acondicionamentos: unicosPor(acond as CatalogoComercial['acondicionamentos'], (a) => a.nome),
    suportes: suportesView,
    // Sem aba Microondulados cadastrada: usa os suportes do tipo microondulado (comportamento anterior).
    microondulados: suportesView.filter((s) => /MICRO/i.test(s.tipoSuporte)),
    prazos,
  }
  return aplicarItensComerciais(empresaId, base)
}

/**
 * Cadastro comercial (reunião 02/02/2026): quando a empresa tem itens ATIVOS de um tipo, eles
 * substituem a lista de produção naquele tipo, com o nome exibido definido pelo Comercial.
 * Sem itens cadastrados, mantém a lista atual (sem regressão).
 * Cada item expõe como `id` o 1º cadastro de produção vinculado (compatível com quem já grava
 * `acabamentoId`); itens sem vínculo usam o próprio id do item.
 */
async function aplicarItensComerciais(empresaId: string, base: CatalogoComercial): Promise<CatalogoComercial> {
  const itens = await prisma.itemCatalogoComercial.findMany({
    where: { empresaId, status: true },
    orderBy: [{ ordem: 'asc' }, { nome: 'asc' }],
    include: { vinculos: true },
  })
  if (itens.length === 0) return base

  const idsSuporte = [...new Set(itens.filter((i) => i.tipo === 'CARTAO' || i.tipo === 'MICROONDULADO').flatMap((i) => i.vinculos.map((v) => v.refId)))]
  const suportesVinc = idsSuporte.length
    ? await prisma.suporteGrafico.findMany({
        where: { empresaId, id: { in: idsSuporte } },
        select: { id: true, tipoSuporte: true, gramaturas: true },
      })
    : []
  const porSuporte = new Map(suportesVinc.map((s) => [s.id, s]))

  const out: CatalogoComercial = { ...base }
  const acab = itens.filter((i) => i.tipo === 'ACABAMENTO')
  const acond = itens.filter((i) => i.tipo === 'ACONDICIONAMENTO')
  const cartao = itens.filter((i) => i.tipo === 'CARTAO')
  const micro = itens.filter((i) => i.tipo === 'MICROONDULADO')

  if (acab.length) {
    out.acabamentos = acab.map((i) => ({ id: i.vinculos[0]?.refId ?? i.id, codigo: '', nome: i.nome }))
  }
  if (acond.length) {
    out.acondicionamentos = acond.map((i) => ({ id: i.vinculos[0]?.refId ?? i.id, nome: i.nome }))
  }
  const montar = (lista: typeof cartao, tipoPadrao: string) =>
    lista.map((i) => {
      const vinc = i.vinculos.map((v) => porSuporte.get(v.refId)).filter((x): x is NonNullable<typeof x> => !!x)
      return {
        id: i.vinculos[0]?.refId ?? i.id,
        descricao: i.nome,
        tipoSuporte: vinc[0]?.tipoSuporte ?? tipoPadrao,
        gramaturas: [...new Set(vinc.flatMap((s) => gramaturasDe(s.gramaturas)))],
      }
    })
  if (cartao.length) out.suportes = montar(cartao, 'CARTAO')
  if (micro.length) out.microondulados = montar(micro, 'MICRO')
  return out
}
