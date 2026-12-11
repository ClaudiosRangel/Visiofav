/**
 * Recalcula o consumo das seleções de material do item a cada cálculo.
 *
 * Antes, o consumo ficava CONGELADO no momento em que o material foi escolhido (área do papel daquele
 * momento): se depois mudasse a tiragem, o aproveitamento ou a quebra, o material continuava com a
 * quantidade antiga (orçamento 33: BOPP com 19.992 m² em vez de 10.011 m²). Agora, ao calcular o item,
 * as seleções cujo consumo depende só de tiragem/área são refeitas com o resultado novo:
 *  - TipoParam 1 em M2 (laminação/BOPP): área do papel × cobertura;
 *  - TipoParam 3 em KG (linha de cola): tiragem × medida × consumo por metro;
 *  - TipoParam 4: param × tiragem.
 * As demais (verniz em KG, que precisa da gramatura informada na seleção; caixas por peças) ficam como
 * estavam. O preço continua o gravado na seleção (congelado). empresaId explícito em toda query.
 */
import { prisma } from '../../../lib/prisma'
import {
  calcularSelecaoMaterial,
  type NaturezaSelecaoMaterial,
  type UnidadeCustoMaterial,
} from './material-selecao.service'
import { refletirSelecoesNoJson, type LinhaMaterialJson } from './selecao-material-json'

export function naturezaDoMaterial(tipoMaterial: string | null): NaturezaSelecaoMaterial {
  if (tipoMaterial === 'COLA') return 'COLA'
  if (tipoMaterial === 'ACONDICIONAMENTO') return 'CAIXA'
  if (tipoMaterial === 'REVESTIMENTO_KG') return 'VERNIZ'
  return 'OUTRO'
}

export function unidadeDoMaterial(u: string | null): UnidadeCustoMaterial {
  return u === 'KG' || u === 'M2' || u === 'UN' || u === 'M' ? u : 'UN'
}

/** Área impressa (m²) = peso do papel ÷ gramatura (= folhas × formato). 0 quando indisponível. */
export function areaImpressaDoItem(resultado: unknown, gramatura: unknown): number {
  const r = resultado as { papel?: { pesoKg?: unknown } } | null
  const peso = Number(r?.papel?.pesoKg)
  const gram = Number(gramatura)
  return Number.isFinite(peso) && peso > 0 && Number.isFinite(gram) && gram > 0 ? (peso * 1000) / gram : 0
}

/** A seleção pode ser refeita só com tiragem/área (sem parâmetro digitado à parte)? Puro. */
export function selecaoRecalculavel(
  tipoParam: number,
  unidade: UnidadeCustoMaterial,
  consumoGM2?: number | null,
): boolean {
  // Revestimento em KG (verniz) só quando o cadastro tem o consumo em g/m² (senão depende da gramatura digitada).
  if (tipoParam === 1) return unidade === 'M2' || (unidade === 'KG' && Number(consumoGM2) > 0)
  if (tipoParam === 3) return unidade === 'KG'
  return tipoParam === 4
}

/**
 * Tira do Json as linhas "manuais" que são cópia de uma seleção (mesmo material, sem a marca de
 * seleção). A tela do item manda os materiais do cálculo sem `origem`/`selecaoId`; sem este filtro
 * a linha virava manual + seleção e o material era cobrado 2 vezes (orçamento 33, BOPP). Puro.
 */
export function semCopiasDasSelecoes(json: unknown, materiaisDasSelecoes: readonly string[]): unknown {
  if (!Array.isArray(json)) return json
  const ids = new Set(materiaisDasSelecoes)
  return json.filter((l) => {
    if (!l || typeof l !== 'object') return true
    const o = l as Record<string, unknown>
    if (o.origem === 'SELECAO') return true
    return !(typeof o.materialAcabamentoId === 'string' && ids.has(o.materialAcabamentoId))
  })
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined) return null
  const x = Number(v)
  return Number.isFinite(x) ? x : null
}

/**
 * Refaz as seleções do item (só as de plano único, `planoId` nulo) com o resultado do cálculo,
 * grava o consumo/custo novo e devolve o Json `materiaisAcabamento` atualizado. Sem seleções,
 * devolve o Json recebido sem mudança. Nunca lança erro (cálculo segue com o Json recebido).
 */
export async function recalcularSelecoesDoItem(
  empresaId: string,
  itemId: string,
  resultado: unknown,
  opcoes: { gramatura: unknown; quantidade: number; itemPuxado: boolean; materiaisJson: unknown; gravar?: boolean },
): Promise<LinhaMaterialJson[] | unknown> {
  try {
    const selecoes = await prisma.selecaoMaterialAcabamento.findMany({
      where: { empresaId, itemId },
      orderBy: { criadoEm: 'asc' },
    })
    if (selecoes.length === 0) return opcoes.materiaisJson
    const materiais = await prisma.materialAcabamento.findMany({
      where: { empresaId, id: { in: [...new Set(selecoes.map((s) => s.materialId))] } },
      select: { id: true, nome: true, unidadeCusto: true, tipoMaterial: true, consumoGM2: true, consumoGMLinear: true },
    })
    const porId = new Map(materiais.map((m) => [m.id, m]))
    const area = areaImpressaDoItem(resultado, opcoes.gramatura)

    const linhas = []
    for (const s of selecoes) {
      const mat = porId.get(s.materialId)
      const unidade = unidadeDoMaterial(mat?.unidadeCusto ?? null)
      let consumo = num(s.consumo)
      let aplica = s.aplicaNoPreco
      const consumoGM2 = num(mat?.consumoGM2)
      if (
        s.planoId === null && mat && selecaoRecalculavel(s.tipoParam, unidade, consumoGM2) && !(s.tipoParam === 1 && area <= 0)
      ) {
        const saida = calcularSelecaoMaterial({
          tipoParam: s.tipoParam,
          param1: num(s.param1),
          param2: num(s.param2),
          tiragem: opcoes.quantidade,
          areaImpressaM2: area,
          precoUnitario: num(s.valorUnitario),
          unidadeCusto: unidade,
          natureza: naturezaDoMaterial(mat.tipoMaterial ?? null),
          consumoGM2,
          consumoGMLinear: num(mat.consumoGMLinear),
          itemPuxado: opcoes.itemPuxado,
        })
        consumo = saida.consumo
        aplica = saida.aplicaNoPreco
        // Cálculo de outra tiragem (só para a linha da tiragem) não sobrescreve o consumo gravado.
        if (opcoes.gravar !== false) await prisma.selecaoMaterialAcabamento.updateMany({
          where: { id: s.id, empresaId },
          data: {
            consumo: saida.consumo,
            unidadeConsumo: saida.unidadeConsumo,
            custo: saida.custo,
            aplicaNoPreco: saida.aplicaNoPreco,
            situacaoParametro: saida.situacaoParametro,
          },
        })
      }
      linhas.push({
        selecaoId: s.id,
        materialId: s.materialId,
        nome: mat?.nome ?? '',
        valorUnitario: num(s.valorUnitario),
        consumo,
        aplicaNoPreco: aplica,
      })
    }
    return refletirSelecoesNoJson(semCopiasDasSelecoes(opcoes.materiaisJson, selecoes.map((s) => s.materialId)), linhas)
  } catch {
    return opcoes.materiaisJson
  }
}
