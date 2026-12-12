/**
 * Materiais escolhidos nas atividades do TIPO DE PLANO (ex.: Cola Vegetal na Bimac, Cola Branca nos
 * Serviços manuais, Verniz Base D'Água no Verniz) entrando no Material Direto do Plano do Cálculo.
 *
 * A atividade do Editor só tinha custo de material quando o material era escolhido no próprio Editor.
 * O material escolhido no Tipo de Plano (`acabamentosRicos[].materiais` = {materialId, tipoParam,
 * param1, param2}) ficava só como texto e não entrava no custo (orçamento 48). Aqui ele é calculado
 * pela mesma regra das seleções de material (`calcularSelecaoMaterial`): cobertura (tipo 1), linha de
 * cola (tipo 3), proporcional à tiragem (tipo 4). Puro, sem banco.
 */
import {
  calcularSelecaoMaterial,
  type NaturezaSelecaoMaterial,
  type UnidadeCustoMaterial,
} from '../cadastros-graficos/material-selecao.service'

export interface MaterialDoPlanoGravado {
  materialId?: string | null
  tipoParam?: number | null
  param1?: number | null
  param2?: number | null
}

export interface CadastroMaterialPlano {
  nome: string
  unidade: UnidadeCustoMaterial
  natureza: NaturezaSelecaoMaterial
  preco: number | null
  consumoGM2: number | null
  consumoGMLinear: number | null
}

export interface ConsumoMaterialPlano {
  materialAcabamentoId: string
  nome: string
  computarCusto: true
  quantidade: number
  valorUnitario: number
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const x = Number(v)
  return Number.isFinite(x) ? x : null
}

/** Ids de material citados nos acabamentos do plano (para uma consulta só ao cadastro). */
export function idsDeMateriaisDosAcabamentos(acabamentos: ReadonlyArray<{ materiais?: unknown }>): string[] {
  const ids = new Set<string>()
  for (const a of acabamentos) {
    if (!Array.isArray(a?.materiais)) continue
    for (const m of a.materiais as MaterialDoPlanoGravado[]) if (typeof m?.materialId === 'string' && m.materialId) ids.add(m.materialId)
  }
  return [...ids]
}

/**
 * Consumo e custo dos materiais do Tipo de Plano das atividades informadas.
 *  - `acabamentos`: o acabamento rico de cada atividade (com `materiais` e `medidaMm`);
 *  - `jaComputados`: ids de material já cobrados (seleção do item ou material escolhido no Editor),
 *    para nunca cobrar o mesmo material duas vezes.
 * Só entra o que tem custo validado (> 0).
 */
export function consumosDosMateriaisDoPlano(
  acabamentos: ReadonlyArray<{ materiais?: unknown; medidaMm?: unknown }>,
  cadastro: ReadonlyMap<string, CadastroMaterialPlano>,
  ctx: { tiragem: number; areaImpressaM2: number; jaComputados?: ReadonlySet<string> },
): ConsumoMaterialPlano[] {
  const saida: ConsumoMaterialPlano[] = []
  const vistos = new Set<string>(ctx.jaComputados ?? [])
  for (const a of acabamentos) {
    if (!Array.isArray(a?.materiais)) continue
    for (const m of a.materiais as MaterialDoPlanoGravado[]) {
      const id = typeof m?.materialId === 'string' ? m.materialId : null
      if (!id || vistos.has(id)) continue
      const cad = cadastro.get(id)
      if (!cad) continue
      const tipoParam = num(m.tipoParam) ?? 1
      // Linha de cola: a medida da linha pode vir só na atividade (medidaMm).
      const param1 = num(m.param1) ?? (tipoParam === 3 ? num(a.medidaMm) : null)
      const s = calcularSelecaoMaterial({
        tipoParam,
        param1,
        param2: num(m.param2),
        tiragem: ctx.tiragem,
        areaImpressaM2: ctx.areaImpressaM2,
        precoUnitario: cad.preco,
        unidadeCusto: cad.unidade,
        natureza: cad.natureza,
        consumoGM2: cad.consumoGM2,
        consumoGMLinear: cad.consumoGMLinear,
        itemPuxado: false,
      })
      if (!s.aplicaNoPreco || !(s.custo > 0) || s.consumo == null) continue
      vistos.add(id)
      saida.push({
        materialAcabamentoId: id,
        nome: cad.nome,
        computarCusto: true,
        quantidade: s.consumo,
        valorUnitario: Number(s.valorUnitario ?? 0),
      })
    }
  }
  return saida
}
