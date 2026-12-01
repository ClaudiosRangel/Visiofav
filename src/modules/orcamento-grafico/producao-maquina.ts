/**
 * Produção por hora das máquinas como no sistema de referência — funções PURAS.
 *
 * 1. Faixas por tiragem: a máquina tem uma tabela (tiragem → produção/hora) e o valor usado é a
 *    interpolação linear entre as faixas; abaixo da 1ª vale a 1ª, acima da última vale a última.
 *    A tiragem de consulta é a quantidade de peças quando a atividade é por produto (coladeiras) e
 *    a de folhas quando é por folha (impressão, corte e vinco).
 *    Ex.: AFT70, 120.000 peças → entre 90.000 (27.000/h) e 200.000 (40.000/h) = 30.545/h (cálculo 15654).
 *    Ex.: Heidelberg CD 5 cores, 10.000 folhas → entre 8.000 (5.500) e 15.000 (6.000) = 5.643/h.
 * 2. Velocidade em metros por hora (cortadeira de bobina): a máquina corta metros lineares; cada folha
 *    consome o comprimento dela (2ª medida do formato de corte). Para o motor, que conta folhas, a
 *    produção vira folhas/hora = metros/hora ÷ comprimento da folha (m).
 *    Ex.: Cortadeira 3.000 m/h, folha 470 × 710 → 4.225 folhas/h; 30.000 folhas = 7h06 (cálculo 15654).
 */

export interface FaixaProducao {
  tiragem: number
  producaoHora: number
}

/** Lê o Json gravado no centro; ignora linhas inválidas. Puro. */
export function lerFaixas(v: unknown): FaixaProducao[] {
  if (!Array.isArray(v)) return []
  return v
    .map((f) => ({ tiragem: Number((f as FaixaProducao)?.tiragem), producaoHora: Number((f as FaixaProducao)?.producaoHora) }))
    .filter((f) => Number.isFinite(f.tiragem) && f.tiragem > 0 && Number.isFinite(f.producaoHora) && f.producaoHora > 0)
    .sort((a, b) => a.tiragem - b.tiragem)
}

/** Produção/hora para a tiragem pelas faixas (interpolação linear). null sem faixas. Puro. */
export function producaoPorFaixa(faixas: readonly FaixaProducao[], tiragem: number): number | null {
  const lista = lerFaixas(faixas)
  if (lista.length === 0 || !(tiragem > 0)) return null
  if (tiragem <= lista[0].tiragem) return lista[0].producaoHora
  const ultima = lista[lista.length - 1]
  if (tiragem >= ultima.tiragem) return ultima.producaoHora
  for (let i = 1; i < lista.length; i++) {
    const a = lista[i - 1]
    const b = lista[i]
    if (tiragem <= b.tiragem) {
      const v = a.producaoHora + ((tiragem - a.tiragem) / (b.tiragem - a.tiragem)) * (b.producaoHora - a.producaoHora)
      return Math.round(v * 100) / 100
    }
  }
  return ultima.producaoHora
}

/** Metros/hora → folhas/hora pelo comprimento da folha (mm). null quando não dá para converter. Puro. */
export function folhasPorHoraDeMetros(metrosHora: number, comprimentoFolhaMm: number | null | undefined): number | null {
  const c = Number(comprimentoFolhaMm)
  if (!(metrosHora > 0) || !Number.isFinite(c) || c <= 0) return null
  return metrosHora / (c / 1000)
}
