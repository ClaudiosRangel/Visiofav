/**
 * Regras puras da tela do Plano (docs/orcamento-plano-atividades-regras-cliente.md):
 *  - apara informativa da folha;
 *  - chapas da impressão (quantidade × jogos);
 *  - consumo dos materiais escolhidos numa atividade (cobertura frente/verso), somado no MD.
 * Sem Prisma: testável isolado.
 */

const pos = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}
const r2 = (n: number) => Math.round(n * 100) / 100
const r4 = (n: number) => Math.round(n * 10000) / 10000

/**
 * Apara (%) = 1 − (área útil da peça × peças por folha) ÷ área da folha (C). Só informativa.
 * `null` quando falta algum dado ou a conta não faz sentido (peças maiores que a folha).
 */
export function aparaCalculada(
  pecaLarguraMm: unknown,
  pecaAlturaMm: unknown,
  pecasPorFolha: unknown,
  folhaLarguraMm: unknown,
  folhaAlturaMm: unknown,
): number | null {
  const util = pos(pecaLarguraMm) * pos(pecaAlturaMm) * Math.floor(pos(pecasPorFolha))
  const folha = pos(folhaLarguraMm) * pos(folhaAlturaMm)
  if (!(util > 0) || !(folha > 0) || util > folha) return null
  return r2((1 - util / folha) * 100)
}

/** Limite padrão de apara (%) acima do qual o plano recebe aviso (parâmetro `orc.limiteAparaPerc`). */
export const LIMITE_APARA_PADRAO = 25

/**
 * Aviso de apara alta, como no sistema de referência: apara do plano acima do limite → texto do aviso;
 * senão null. Ex.: "O volume de apara (31,7%) do plano Cartão é superior a 25%. ...".
 */
export function avisoDeApara(nomePlano: string, apara: number | null | undefined, limite: number = LIMITE_APARA_PADRAO): string | null {
  const a = Number(apara)
  const l = Number(limite) > 0 ? Number(limite) : LIMITE_APARA_PADRAO
  if (!Number.isFinite(a) || !(a > l)) return null
  const pct = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })
  return `O volume de apara (${pct(a)}%) do plano ${nomePlano} é superior a ${pct(l)}%. Verifique a possibilidade de alterar o formato original ou usar um formato especial de papel.`
}

/**
 * Chapas da impressão = quantidade × jogos. Quantidade vazia = número de cores (a Escala conta 4);
 * jogos vazio = 1. Retorna 0 sem cores e sem quantidade informada.
 */
export function chapasDaImpressao(quantidade: unknown, jogos: unknown, coresPadrao: number): number {
  const q = pos(quantidade) > 0 ? Math.round(pos(quantidade)) : Math.max(0, Math.round(coresPadrao))
  const j = pos(jogos) > 0 ? Math.round(pos(jogos)) : 1
  return q * j
}

export type UnidadeMaterial = 'KG' | 'M2' | 'UN' | 'M'

export interface MaterialDaAtividade {
  nome: string
  unidade: UnidadeMaterial
  preco: number
  consumoGM2?: number | null
  quantidadePorUnidade?: number | null
  coberturaFrente?: number | null
  coberturaVerso?: number | null
}

export interface ConsumoMaterial {
  nome: string
  quantidade: number
  valorUnitario: number
  subtotal: number
}

/**
 * Consumo de um material escolhido numa atividade do plano:
 *  - área coberta (m²) = folhas × área da folha × (cobertura frente + verso) ÷ 100;
 *  - M2 → área; KG → área × consumo g/m² ÷ 1000 (sem consumo no cadastro → 0);
 *  - UN → tiragem × quantidade por unidade (sem quantidade no cadastro → 0);
 *  - M (linear) → não calculado aqui (0).
 */
export function consumoDoMaterial(
  m: MaterialDaAtividade,
  folhas: number,
  folhaM2: number,
  tiragem: number,
): ConsumoMaterial {
  const cobertura = (pos(m.coberturaFrente) + pos(m.coberturaVerso)) / 100
  const area = pos(folhas) * pos(folhaM2) * cobertura
  let quantidade = 0
  if (m.unidade === 'M2') quantidade = area
  else if (m.unidade === 'KG') quantidade = (area * pos(m.consumoGM2)) / 1000
  else if (m.unidade === 'UN') quantidade = pos(tiragem) * pos(m.quantidadePorUnidade)
  quantidade = r4(quantidade)
  const valorUnitario = pos(m.preco)
  return { nome: m.nome, quantidade, valorUnitario, subtotal: r2(quantidade * valorUnitario) }
}
