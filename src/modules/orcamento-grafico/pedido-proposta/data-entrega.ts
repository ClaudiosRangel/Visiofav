/**
 * Data de entrega do pedido (campo `dataEntrega`, coluna DATE). Funções PURAS.
 * O front envia "AAAA-MM-DD"; guardamos ao meio-dia UTC para o dia não mudar por fuso.
 */
const RE_DATA = /^(\d{4})-(\d{2})-(\d{2})$/

export class DataEntregaError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DataEntregaError'
  }
}

/** "AAAA-MM-DD" -> Date (12:00 UTC). null/vazio -> null. Lança DataEntregaError quando inválida. */
export function parseDataEntrega(v: string | null | undefined): Date | null {
  const t = (v ?? '').trim()
  if (!t) return null
  const m = RE_DATA.exec(t)
  if (!m) throw new DataEntregaError('Data de entrega inválida. Use o formato dia/mês/ano.')
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const d = new Date(Date.UTC(ano, mes - 1, dia, 12, 0, 0))
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) {
    throw new DataEntregaError('Data de entrega inválida.')
  }
  return d
}

/** Hoje (data civil de Brasília) como "AAAA-MM-DD". */
export function hojeBrasilia(agora: Date = new Date()): string {
  return new Date(agora.getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10)
}

/** Data de entrega nova não pode estar no passado (compara datas civis de Brasília). */
export function validarDataEntregaFutura(v: string | null | undefined, agora: Date = new Date()): void {
  const d = parseDataEntrega(v)
  if (!d) return
  if (d.toISOString().slice(0, 10) < hojeBrasilia(agora)) {
    throw new DataEntregaError('A data de entrega não pode ser anterior a hoje.')
  }
}

/** Date/ISO vindos do banco -> "AAAA-MM-DD" (para a tela). */
export function dataEntregaParaTexto(v: Date | string | null | undefined): string | null {
  if (!v) return null
  const s = typeof v === 'string' ? v : v.toISOString()
  return s.slice(0, 10)
}

/** "AAAA-MM-DD" -> "dd/mm/aaaa". */
export function formatarDataEntrega(v: Date | string | null | undefined): string | null {
  const t = dataEntregaParaTexto(v)
  if (!t) return null
  const [a, m, d] = t.split('-')
  return `${d}/${m}/${a}`
}
