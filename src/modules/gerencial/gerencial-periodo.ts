/**
 * Utilitarios PUROS de periodo do modulo Gerencial (spec gerencial-executivo).
 * Datas em UTC. O periodo e sempre [inicio 00:00:00.000, fim 23:59:59.999].
 */
export interface Periodo {
  inicio: Date
  fim: Date
}

const DIA_MS = 86_400_000

function inicioDoDia(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0))
}

function fimDoDia(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999))
}

/** Converte "YYYY-MM-DD" em Date UTC; null se invalida. */
export function parseData(valor: string | undefined | null): Date | null {
  if (!valor || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null
  const d = new Date(`${valor}T00:00:00.000Z`)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Mes corrente (UTC) a partir de `agora`. */
export function mesCorrente(agora: Date = new Date()): Periodo {
  const ano = agora.getUTCFullYear()
  const mes = agora.getUTCMonth()
  return {
    inicio: new Date(Date.UTC(ano, mes, 1, 0, 0, 0, 0)),
    fim: new Date(Date.UTC(ano, mes + 1, 0, 23, 59, 59, 999)),
  }
}

/**
 * Resolve o periodo pedido. Sem parametros validos -> mes corrente.
 * Se inicio > fim, inverte. Limita a 5 anos para evitar consultas gigantes.
 */
export function resolverPeriodo(inicio?: string | null, fim?: string | null, agora: Date = new Date()): Periodo {
  const i = parseData(inicio)
  const f = parseData(fim)
  if (!i || !f) return mesCorrente(agora)
  let a = inicioDoDia(i)
  let b = fimDoDia(f)
  if (a.getTime() > b.getTime()) {
    const t = a
    a = inicioDoDia(f)
    b = fimDoDia(t)
  }
  const maxMs = 5 * 366 * DIA_MS
  if (b.getTime() - a.getTime() > maxMs) a = inicioDoDia(new Date(b.getTime() - maxMs))
  return { inicio: a, fim: b }
}

/** Periodo imediatamente anterior, de mesma duracao em dias. */
export function periodoAnterior(p: Periodo): Periodo {
  const dias = Math.round((inicioDoDia(p.fim).getTime() - inicioDoDia(p.inicio).getTime()) / DIA_MS) + 1
  const fimAnt = new Date(inicioDoDia(p.inicio).getTime() - 1)
  const iniAnt = inicioDoDia(new Date(inicioDoDia(p.inicio).getTime() - dias * DIA_MS))
  return { inicio: iniAnt, fim: fimAnt }
}

/** Variacao percentual atual x anterior. null quando anterior e 0/ausente. */
export function variacaoPerc(atual: number, anterior: number | null | undefined): number | null {
  if (anterior == null || !Number.isFinite(anterior) || anterior === 0) return null
  return Math.round(((atual - anterior) / Math.abs(anterior)) * 10_000) / 100
}

/** "YYYY-MM" do mes do fim do periodo (chave da meta mensal). */
export function periodoDaMeta(p: Periodo): string {
  const y = p.fim.getUTCFullYear()
  const m = String(p.fim.getUTCMonth() + 1).padStart(2, '0')
  return `${y}-${m}`
}

/** true quando o periodo cobre exatamente um mes civil (meta mensal comparavel). */
export function ehMesCompleto(p: Periodo): boolean {
  const m = mesCorrente(p.fim)
  return m.inicio.getTime() === p.inicio.getTime() && m.fim.getTime() === p.fim.getTime()
}

/** Dias do periodo (inclusive). */
export function diasDoPeriodo(p: Periodo): number {
  return Math.round((inicioDoDia(p.fim).getTime() - inicioDoDia(p.inicio).getTime()) / DIA_MS) + 1
}

export function paraIsoData(d: Date): string {
  return d.toISOString().slice(0, 10)
}
