/**
 * Ajuste de Produção da OP — motor PURO (sem I/O).
 *
 * Camada de sobreposição: o orçamento nunca é alterado. A "visão de produção" é uma CÓPIA em memória do
 * item e dos planos com os ajustes aplicados por cima ("ajustado, senão orçado").
 *
 * Spec: .kiro/specs/pcp-ajuste-producao-op/
 */

export type Escopo = 'ITEM' | 'PLANO'
export type TipoAlvo = 'item' | 'plano'

export class AjusteInvalidoError extends Error {
  constructor(message: string, public readonly code: string = 'AJUSTE_INVALIDO') {
    super(message)
    this.name = 'AjusteInvalidoError'
  }
}

/** Forma mínima de item/plano usada pelo motor (linhas do Prisma ou objetos de teste). */
export interface AlvoLike {
  id?: string
  resultadoCalculo?: unknown
  [chave: string]: unknown
}

export interface AjusteAplicavel {
  escopo: Escopo
  alvoId: string
  campo: string
  valorProducao: unknown
}

// ─────────────────────────────────────────────────────────────────────────────
// Utilidades
// ─────────────────────────────────────────────────────────────────────────────

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function clonarJson<T>(v: T): T {
  return v === undefined || v === null ? v : (JSON.parse(JSON.stringify(v)) as T)
}

/** Igualdade estrutural com tolerância numérica (valores Decimal vêm como string/objeto). */
export function valoresIguais(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  const na = typeof a === 'number' || typeof a === 'string' ? num(a) : null
  const nb = typeof b === 'number' || typeof b === 'string' ? num(b) : null
  if (na !== null && nb !== null) return Math.abs(na - nb) < 1e-9
  if (typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as object)
    const kb = Object.keys(b as object)
    if (ka.length !== kb.length) return false
    return ka.every((k) => valoresIguais((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  }
  return false
}

function norm(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
}

// ─────────────────────────────────────────────────────────────────────────────
// Catálogo de campos
// ─────────────────────────────────────────────────────────────────────────────

type Nivel = 'item' | 'folha'
type TipoValor = 'numero' | 'inteiro' | 'texto' | 'uuid' | 'tempo' | 'consumo'

interface CampoFixo {
  chave: string
  rotulo: string
  nivel: Nivel
  tipo: TipoValor
  ler: (alvo: AlvoLike, tipoAlvo: TipoAlvo) => unknown
  escrever: (alvo: AlvoLike, tipoAlvo: TipoAlvo, valor: unknown) => void
}

function resultado(alvo: AlvoLike): Record<string, any> {
  if (!alvo.resultadoCalculo || typeof alvo.resultadoCalculo !== 'object') alvo.resultadoCalculo = {}
  return alvo.resultadoCalculo as Record<string, any>
}

function encaixe(alvo: AlvoLike): Record<string, any> {
  const r = resultado(alvo)
  if (!r.encaixe || typeof r.encaixe !== 'object') r.encaixe = {}
  return r.encaixe
}

function lerResultadoEncaixe(alvo: AlvoLike): Record<string, any> | null {
  const r = alvo.resultadoCalculo as Record<string, any> | null | undefined
  return r && typeof r === 'object' && r.encaixe && typeof r.encaixe === 'object' ? r.encaixe : null
}

const CAMPOS_FIXOS: CampoFixo[] = [
  {
    chave: 'quantidade', rotulo: 'Quantidade da OP', nivel: 'item', tipo: 'numero',
    ler: (a) => num(a.quantidade),
    escrever: (a, _t, v) => { a.quantidade = v },
  },
  {
    chave: 'descricao', rotulo: 'Descrição do item', nivel: 'item', tipo: 'texto',
    ler: (a) => (a.descricao as string | null | undefined) ?? null,
    escrever: (a, _t, v) => { a.descricao = v },
  },
  {
    chave: 'suporteProducaoId', rotulo: 'Suporte (papel) de produção', nivel: 'folha', tipo: 'uuid',
    ler: (a) => (a.suporteProducaoId as string | null | undefined) ?? (a.suporteId as string | null | undefined) ?? null,
    escrever: (a, _t, v) => { a.suporteProducaoId = v },
  },
  {
    chave: 'gramatura', rotulo: 'Gramatura (g/m²)', nivel: 'folha', tipo: 'numero',
    ler: (a) => num(a.gramatura),
    escrever: (a, _t, v) => { a.gramatura = v },
  },
  {
    chave: 'maquinaId', rotulo: 'Máquina de impressão', nivel: 'folha', tipo: 'uuid',
    ler: (a) => (a.maquinaId as string | null | undefined) ?? null,
    escrever: (a, _t, v) => { a.maquinaId = v },
  },
  {
    chave: 'numCores', rotulo: 'Nº de cores', nivel: 'folha', tipo: 'inteiro',
    ler: (a) => num(a.numCores),
    escrever: (a, _t, v) => { a.numCores = v },
  },
  {
    chave: 'formatoLarguraMm', rotulo: 'Formato de corte: largura (mm)', nivel: 'folha', tipo: 'numero',
    ler: (a, t) => num(t === 'plano' ? a.formatoLarguraMm : a.formatoCorteLarguraMm),
    escrever: (a, t, v) => { if (t === 'plano') a.formatoLarguraMm = v; else a.formatoCorteLarguraMm = v },
  },
  {
    chave: 'formatoAlturaMm', rotulo: 'Formato de corte: altura (mm)', nivel: 'folha', tipo: 'numero',
    ler: (a, t) => num(t === 'plano' ? a.formatoAlturaMm : a.formatoCorteAlturaMm),
    escrever: (a, t, v) => { if (t === 'plano') a.formatoAlturaMm = v; else a.formatoCorteAlturaMm = v },
  },
  {
    chave: 'folhas', rotulo: 'Folhas necessárias', nivel: 'folha', tipo: 'numero',
    ler: (a) => num(lerResultadoEncaixe(a)?.folhasNecessarias),
    escrever: (a, _t, v) => { encaixe(a).folhasNecessarias = v },
  },
  {
    chave: 'aproveitamento', rotulo: 'Aproveitamento (peças por folha)', nivel: 'folha', tipo: 'numero',
    ler: (a) => num(lerResultadoEncaixe(a)?.aproveitamento),
    escrever: (a, _t, v) => { encaixe(a).aproveitamento = v },
  },
  {
    chave: 'folhaLarguraMm', rotulo: 'Folha: largura (mm)', nivel: 'folha', tipo: 'numero',
    ler: (a) => num(lerResultadoEncaixe(a)?.layout?.folhaLarguraMm),
    escrever: (a, _t, v) => {
      const e = encaixe(a)
      if (!e.layout || typeof e.layout !== 'object') e.layout = {}
      e.layout.folhaLarguraMm = v
    },
  },
  {
    chave: 'folhaAlturaMm', rotulo: 'Folha: altura (mm)', nivel: 'folha', tipo: 'numero',
    ler: (a) => num(lerResultadoEncaixe(a)?.layout?.folhaAlturaMm),
    escrever: (a, _t, v) => {
      const e = encaixe(a)
      if (!e.layout || typeof e.layout !== 'object') e.layout = {}
      e.layout.folhaAlturaMm = v
    },
  },
]

const POR_CHAVE = new Map(CAMPOS_FIXOS.map((c) => [c.chave, c]))

type Familia = 'tinta' | 'impressao' | 'acabamento'

const ROTULO_FAMILIA: Record<Familia, string> = {
  tinta: 'Consumo de tinta (kg)',
  impressao: 'Etapa de impressão',
  acabamento: 'Etapa de acabamento',
}

export type CampoResolvido =
  | { kind: 'fixo'; def: CampoFixo }
  | { kind: 'dinamico'; familia: Familia; nome: string }

/** Resolve a chave do campo (fixa ou dinâmica `tinta:<cor>`, `impressao:<etapa>`, `acabamento:<etapa>`). */
export function resolverCampo(campo: string): CampoResolvido | null {
  const fixo = POR_CHAVE.get(campo)
  if (fixo) return { kind: 'fixo', def: fixo }
  const m = /^(tinta|impressao|acabamento):(.{1,80})$/.exec(campo)
  if (m) return { kind: 'dinamico', familia: m[1] as Familia, nome: m[2].trim() }
  return null
}

export function campoNivel(campo: string): Nivel | null {
  const r = resolverCampo(campo)
  if (!r) return null
  return r.kind === 'fixo' ? r.def.nivel : 'folha'
}

/** Catálogo exposto à tela (campos fixos + famílias dinâmicas). */
export function catalogoDeCampos() {
  return {
    fixos: CAMPOS_FIXOS.map((c) => ({ chave: c.chave, rotulo: c.rotulo, nivel: c.nivel, tipo: c.tipo })),
    dinamicos: (Object.keys(ROTULO_FAMILIA) as Familia[]).map((f) => ({
      prefixo: `${f}:`,
      rotulo: ROTULO_FAMILIA[f],
      tipo: f === 'tinta' ? 'consumo' : 'tempo',
    })),
  }
}

/** `item` com planos só aceita campos de item; folha vai nos planos. Sem planos, a folha é o próprio item. */
export function campoPermitido(campo: string, escopo: Escopo, temPlanos: boolean): boolean {
  const nivel = campoNivel(campo)
  if (!nivel) return false
  if (nivel === 'item') return escopo === 'ITEM'
  return escopo === 'PLANO' ? temPlanos : !temPlanos
}

// ─────────────────────────────────────────────────────────────────────────────
// Validação
// ─────────────────────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function positivo(v: unknown, rotulo: string): number {
  const n = num(v)
  if (n === null || n <= 0) throw new AjusteInvalidoError(`${rotulo}: informe um número maior que zero.`)
  return n
}

function naoNegativo(v: unknown, rotulo: string): number {
  const n = num(v)
  if (n === null || n < 0) throw new AjusteInvalidoError(`${rotulo}: informe um número igual ou maior que zero.`)
  return n
}

/** Valida e normaliza o valor de produção de um campo. Dinâmicos aceitam `null` (remove a linha). */
export function normalizarValor(campo: string, valor: unknown): unknown {
  const r = resolverCampo(campo)
  if (!r) throw new AjusteInvalidoError(`Campo "${campo}" não pode ser ajustado.`, 'CAMPO_INVALIDO')
  if (r.kind === 'dinamico') {
    if (valor === null) return null
    if (r.familia === 'tinta') return naoNegativo(valor, 'Consumo de tinta')
    if (typeof valor !== 'object' || Array.isArray(valor)) {
      throw new AjusteInvalidoError('Informe setupMin e operacaoMin da etapa.')
    }
    const v = valor as Record<string, unknown>
    const setupMin = v.setupMin === undefined ? 0 : naoNegativo(v.setupMin, 'Setup (min)')
    const operacaoMin = v.operacaoMin === undefined ? 0 : naoNegativo(v.operacaoMin, 'Operação (min)')
    return { setupMin, operacaoMin }
  }
  const { def } = r
  switch (def.tipo) {
    case 'numero': return positivo(valor, def.rotulo)
    case 'inteiro': return Math.trunc(naoNegativo(valor, def.rotulo))
    case 'texto': {
      const t = typeof valor === 'string' ? valor.trim() : ''
      if (!t || t.length > 200) throw new AjusteInvalidoError(`${def.rotulo}: informe um texto de até 200 caracteres.`)
      return t
    }
    case 'uuid': {
      if (typeof valor !== 'string' || !UUID.test(valor)) throw new AjusteInvalidoError(`${def.rotulo}: seleção inválida.`)
      return valor
    }
    default:
      return valor
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Leitura do valor orçado e aplicação
// ─────────────────────────────────────────────────────────────────────────────

function listaDoResultado(alvo: AlvoLike, familia: Familia): Array<Record<string, any>> | null {
  const r = alvo.resultadoCalculo as Record<string, any> | null | undefined
  if (!r || typeof r !== 'object') return null
  const lista =
    familia === 'tinta' ? r.tinta?.detalhePorCor
    : familia === 'impressao' ? r.maquinas?.detalhePorEtapa
    : r.acabamentosCentros?.detalhePorEtapa
  return Array.isArray(lista) ? lista : null
}

function chaveNome(familia: Familia): 'cor' | 'etapa' {
  return familia === 'tinta' ? 'cor' : 'etapa'
}

/** Valor do campo no alvo (orçado, se o alvo ainda não foi ajustado). Dinâmico ausente = `null`. */
export function lerValor(campo: string, tipoAlvo: TipoAlvo, alvo: AlvoLike): unknown {
  const r = resolverCampo(campo)
  if (!r) return null
  if (r.kind === 'fixo') return r.def.ler(alvo, tipoAlvo)
  const lista = listaDoResultado(alvo, r.familia)
  const k = chaveNome(r.familia)
  const achado = lista?.find((x) => typeof x?.[k] === 'string' && norm(x[k]) === norm(r.nome))
  if (!achado) return null
  if (r.familia === 'tinta') return num(achado.consumoKg) ?? 0
  return { setupMin: num(achado.setupMin) ?? 0, operacaoMin: num(achado.operacaoMin) ?? 0 }
}

function escreverDinamico(alvo: AlvoLike, familia: Familia, nome: string, valor: unknown): void {
  const res = resultado(alvo)
  const k = chaveNome(familia)
  const raiz =
    familia === 'tinta' ? 'tinta'
    : familia === 'impressao' ? 'maquinas'
    : 'acabamentosCentros'
  const sub = familia === 'tinta' ? 'detalhePorCor' : 'detalhePorEtapa'
  if (!res[raiz] || typeof res[raiz] !== 'object') res[raiz] = {}
  if (!Array.isArray(res[raiz][sub])) res[raiz][sub] = []
  const lista = res[raiz][sub] as Array<Record<string, any>>
  const idx = lista.findIndex((x) => typeof x?.[k] === 'string' && norm(x[k]) === norm(nome))
  if (valor === null) {
    if (idx >= 0) lista.splice(idx, 1)
    return
  }
  if (familia === 'tinta') {
    if (idx >= 0) lista[idx].consumoKg = valor
    else lista.push({ cor: nome, consumoKg: valor })
    return
  }
  const v = valor as { setupMin: number; operacaoMin: number }
  if (idx >= 0) {
    lista[idx].setupMin = v.setupMin
    lista[idx].operacaoMin = v.operacaoMin
  } else {
    lista.push({ etapa: nome, setupMin: v.setupMin, operacaoMin: v.operacaoMin })
  }
}

function escreverValor(campo: string, tipoAlvo: TipoAlvo, alvo: AlvoLike, valor: unknown): void {
  const r = resolverCampo(campo)
  if (!r) return
  if (r.kind === 'fixo') r.def.escrever(alvo, tipoAlvo, valor)
  else escreverDinamico(alvo, r.familia, r.nome, valor)
}

function copiarAlvo<T extends AlvoLike>(alvo: T): T {
  return { ...alvo, resultadoCalculo: clonarJson(alvo.resultadoCalculo) }
}

export interface VisaoProducao<I extends AlvoLike, P extends AlvoLike> {
  item: I
  planos: P[]
}

/**
 * Cópia de produção em memória: aplica os ajustes ao item e aos planos (por id). Não altera os originais.
 * Ajuste cujo alvo não existe mais é ignorado (o chamador já valida no momento de gravar).
 */
export function aplicarAjustes<I extends AlvoLike, P extends AlvoLike>(
  item: I,
  planos: P[],
  ajustes: ReadonlyArray<AjusteAplicavel>,
): VisaoProducao<I, P> {
  const visaoItem = copiarAlvo(item)
  const visaoPlanos = planos.map((p) => copiarAlvo(p))
  for (const a of ajustes) {
    if (a.escopo === 'ITEM') {
      escreverValor(a.campo, 'item', visaoItem, a.valorProducao)
    } else {
      const alvo = visaoPlanos.find((p) => p.id === a.alvoId)
      if (alvo) escreverValor(a.campo, 'plano', alvo, a.valorProducao)
    }
  }
  return { item: visaoItem, planos: visaoPlanos }
}

// ─────────────────────────────────────────────────────────────────────────────
// Diferença entre duas gerações (aplicar na OP só o que mudou)
// ─────────────────────────────────────────────────────────────────────────────

/** Chave com contador de ocorrência, para tratar descrições repetidas. */
export function indexarPorChave<T>(lista: ReadonlyArray<T>, chave: (t: T) => string): Map<string, T> {
  const visto = new Map<string, number>()
  const mapa = new Map<string, T>()
  for (const t of lista) {
    const k = chave(t)
    const n = (visto.get(k) ?? 0) + 1
    visto.set(k, n)
    mapa.set(`${k}#${n}`, t)
  }
  return mapa
}

export interface DiffLista<T> {
  adicionados: Array<{ chave: string; depois: T }>
  removidos: Array<{ chave: string; antes: T }>
  alterados: Array<{ chave: string; antes: T; depois: T }>
}

export function diffPorChave<T>(
  antes: ReadonlyArray<T>,
  depois: ReadonlyArray<T>,
  chave: (t: T) => string,
  iguais: (a: T, b: T) => boolean,
): DiffLista<T> {
  const a = indexarPorChave(antes, chave)
  const d = indexarPorChave(depois, chave)
  const out: DiffLista<T> = { adicionados: [], removidos: [], alterados: [] }
  for (const [k, v] of d) {
    const anterior = a.get(k)
    if (!anterior) out.adicionados.push({ chave: k, depois: v })
    else if (!iguais(anterior, v)) out.alterados.push({ chave: k, antes: anterior, depois: v })
  }
  for (const [k, v] of a) if (!d.has(k)) out.removidos.push({ chave: k, antes: v })
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// Travas da OP
// ─────────────────────────────────────────────────────────────────────────────

export type TravaEtapa = 'LIVRE' | 'SO_TEMPOS' | 'TRAVADA'

/** CONCLUIDA = travada. Iniciada, pausada, com apontamento ou desmembrada: só tempos. */
export function travaDaEtapa(e: { status: string; temApontamento: boolean; desmembrada: boolean }): TravaEtapa {
  if (e.status === 'CONCLUIDA') return 'TRAVADA'
  if (e.status !== 'PENDENTE' || e.temApontamento || e.desmembrada) return 'SO_TEMPOS'
  return 'LIVRE'
}

export type TravaMaterial = 'LIVRE' | 'SO_AUMENTO' | 'TRAVADO'

/** Consumido = travado. Liberado = só aumenta (nunca abaixo do liberado). */
export function travaDoMaterial(m: { liberada: number; consumida: number }): TravaMaterial {
  if (m.consumida > 0) return 'TRAVADO'
  if (m.liberada > 0) return 'SO_AUMENTO'
  return 'LIVRE'
}

export function statusOpPermiteAjuste(status: string): boolean {
  return status !== 'CONCLUIDA' && status !== 'CANCELADA'
}

// ─────────────────────────────────────────────────────────────────────────────
// Enumeração para a tela (visão orçado × produção)
// ─────────────────────────────────────────────────────────────────────────────

/** Campos fixos que valem para o alvo (item, ou plano, ou item sem planos que age como folha). */
export function camposFixosDoAlvo(escopo: Escopo, temPlanos: boolean): Array<{ chave: string; rotulo: string; tipo: string }> {
  return CAMPOS_FIXOS.filter((c) => campoPermitido(c.chave, escopo, temPlanos)).map((c) => ({ chave: c.chave, rotulo: c.rotulo, tipo: c.tipo }))
}

/** Linhas dinâmicas (tintas e etapas) presentes no resultado do alvo, no formato `campo` + valor. */
export function listarLinhasDinamicas(alvo: AlvoLike): Array<{ campo: string; valor: unknown }> {
  const saida: Array<{ campo: string; valor: unknown }> = []
  for (const familia of ['tinta', 'impressao', 'acabamento'] as const) {
    const k = chaveNome(familia)
    for (const x of listaDoResultado(alvo, familia) ?? []) {
      if (typeof x?.[k] !== 'string' || !x[k].trim()) continue
      const campo = `${familia}:${x[k]}`
      saida.push({ campo, valor: lerValor(campo, 'plano', alvo) })
    }
  }
  return saida
}