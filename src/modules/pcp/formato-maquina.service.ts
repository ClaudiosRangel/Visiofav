/**
 * Formato mínimo e máximo de FOLHA por máquina (Centro de Produção).
 *
 * Regra (decisão da Carton Wega): a folha que vai para a máquina precisa caber entre o mínimo e
 * o máximo cadastrados. Fora disso o sistema BLOQUEIA (sem liberação de supervisor) e orienta a
 * trocar a máquina ou o formato. A folha pode entrar em qualquer orientação (largura × altura ou
 * girada). Máquina sem limite cadastrado não é verificada. Folha desconhecida não é verificada.
 */
import { prisma } from '../../lib/prisma'

export interface Folha { largura: number; altura: number }
export interface LimitesFormato {
  minLarguraMm: number | null
  minAlturaMm: number | null
  maxLarguraMm: number | null
  maxAlturaMm: number | null
}

export class FormatoMaquinaError extends Error {
  statusCode = 422
  code = 'FORMATO_FORA_DA_MAQUINA'
  constructor(message: string) {
    super(message)
    this.name = 'FormatoMaquinaError'
  }
}

const pos = (v: unknown): number | null => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Lê "600 x 910", "72,0 x 100,0 cm", "650x1225 mm" → mm. Texto sem dois números → null. */
export function parseFormato(texto: string | null | undefined): Folha | null {
  if (!texto) return null
  const m = String(texto).match(/(\d+(?:[.,]\d+)?)\s*[xX×]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm)?/)
  if (!m) return null
  const fator = m[3]?.toLowerCase() === 'cm' ? 10 : 1
  const largura = Number(m[1].replace(',', '.')) * fator
  const altura = Number(m[2].replace(',', '.')) * fator
  return largura > 0 && altura > 0 ? { largura, altura } : null
}

export function temLimites(l: LimitesFormato): boolean {
  return [l.minLarguraMm, l.minAlturaMm, l.maxLarguraMm, l.maxAlturaMm].some((v) => pos(v) != null)
}

const dentro = (v: number, min: number | null, max: number | null) => (min == null || v >= min - 0.001) && (max == null || v <= max + 0.001)

/** A folha cabe na máquina (em alguma orientação)? Sem limites ⇒ cabe. */
export function folhaCabe(folha: Folha, l: LimitesFormato): boolean {
  const minL = pos(l.minLarguraMm), minA = pos(l.minAlturaMm), maxL = pos(l.maxLarguraMm), maxA = pos(l.maxAlturaMm)
  const normal = dentro(folha.largura, minL, maxL) && dentro(folha.altura, minA, maxA)
  const girada = dentro(folha.altura, minL, maxL) && dentro(folha.largura, minA, maxA)
  return normal || girada
}

const fmt = (n: number) => Number(n.toFixed(1)).toLocaleString('pt-BR')
const faixa = (a: number | null, b: number | null) => (a != null || b != null ? `${a != null ? fmt(a) : '—'} x ${b != null ? fmt(b) : '—'}` : null)

/** Mensagem de bloqueio, ou null quando a folha cabe (ou não há o que verificar). */
export function motivoForaDoFormato(folha: Folha | null, l: LimitesFormato, nomeMaquina: string): string | null {
  if (!folha || !temLimites(l) || folhaCabe(folha, l)) return null
  const min = faixa(pos(l.minLarguraMm), pos(l.minAlturaMm))
  const max = faixa(pos(l.maxLarguraMm), pos(l.maxAlturaMm))
  const limites = [min ? `mínimo ${min}` : null, max ? `máximo ${max}` : null].filter(Boolean).join(', ')
  return `A folha ${fmt(folha.largura)} x ${fmt(folha.altura)} mm está fora do formato da máquina "${nomeMaquina}" (${limites} mm). Troque a máquina ou o formato da folha.`
}

/**
 * Verifica a folha contra várias máquinas (mesma empresa). Devolve as mensagens de bloqueio
 * (vazio = tudo certo). Isolamento: só lê centros da empresa informada.
 */
export async function verificarFolhaNasMaquinas(empresaId: string, folha: Folha | null, centroIds: Array<string | null | undefined>): Promise<string[]> {
  const ids = [...new Set(centroIds.filter((x): x is string => !!x))]
  if (!folha || !ids.length) return []
  const centros = await prisma.centroProducao.findMany({
    where: { empresaId, id: { in: ids } },
    select: { id: true, codigo: true, descricao: true, formatoMinLarguraMm: true, formatoMinAlturaMm: true, formatoMaxLarguraMm: true, formatoMaxAlturaMm: true },
  })
  const erros: string[] = []
  for (const c of centros) {
    const limites: LimitesFormato = {
      minLarguraMm: c.formatoMinLarguraMm, minAlturaMm: c.formatoMinAlturaMm,
      maxLarguraMm: c.formatoMaxLarguraMm, maxAlturaMm: c.formatoMaxAlturaMm,
    }
    const motivo = motivoForaDoFormato(folha, limites, `${c.codigo} - ${c.descricao}`)
    if (motivo) erros.push(motivo)
  }
  return erros
}

/** Lança FormatoMaquinaError (422) quando alguma máquina não aceita a folha. */
export async function exigirFolhaNasMaquinas(empresaId: string, folha: Folha | null, centroIds: Array<string | null | undefined>): Promise<void> {
  const erros = await verificarFolhaNasMaquinas(empresaId, folha, centroIds)
  if (erros.length) throw new FormatoMaquinaError(erros.join(' '))
}

/** Folha de uma etapa da OP: formato do plano da etapa; senão a tag [Formato] da OP. */
export function folhaDaEtapa(formatoPlano: string | null | undefined, observacoesOp: string | null | undefined): Folha | null {
  const dePlano = parseFormato(formatoPlano)
  if (dePlano) return dePlano
  const m = observacoesOp?.match(/\[Formato\]\s*(.+?)(?:\n|$)/)
  return m ? parseFormato(m[1]) : null
}

/** Verifica a folha de uma etapa (pelo plano/OP) numa ou mais máquinas. Lança 422 se não couber. */
export async function exigirEtapaNaMaquinaVarias(empresaId: string, etapaId: string, centroIds: string[]): Promise<void> {
  const etapa = await prisma.etapaOrdemProducao.findFirst({
    where: { id: etapaId, ordemProducao: { empresaId } },
    select: { plano: { select: { formato: true } }, ordemProducao: { select: { observacoes: true } } },
  })
  if (!etapa) return
  await exigirFolhaNasMaquinas(empresaId, folhaDaEtapa(etapa.plano?.formato, etapa.ordemProducao.observacoes), centroIds)
}

export async function exigirEtapaNaMaquina(empresaId: string, etapaId: string, centroId: string): Promise<void> {
  await exigirEtapaNaMaquinaVarias(empresaId, etapaId, [centroId])
}
