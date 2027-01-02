/**
 * Motor PURO dos dados de programação da OP (sem Prisma/IO).
 *
 * Substitui o que o PDF do Calcgraf trazia e o Vizor não tem: entrega, prioridade, faca, situação do
 * cartão etc. A emissão nativa usa estas funções para montar as tags de `observacoes` no MESMO formato
 * que o painel de Programação já lê (extrairXObs / analisarMaterial em etapa-operacional.routes.ts).
 */

export const PRIORIDADES = ['BAIXA', 'NORMAL', 'ALTA', 'URGENTE'] as const
export type Prioridade = (typeof PRIORIDADES)[number]
export const TIPOS_OP = ['NOVO', 'REPETICAO', 'ALTERACAO', 'PILOTO'] as const
export const PASTAS = ['PADRAO', 'CONTRATUAL', 'AMOSTRA'] as const
export type Pasta = (typeof PASTAS)[number]
export type TipoOp = (typeof TIPOS_OP)[number]
export const FACA_SITUACOES = ['NOVA', 'EXISTENTE', 'NAO_INFORMADA'] as const
export type FacaSituacao = (typeof FACA_SITUACOES)[number]
export const CARTAO_SITUACOES = ['EM_ESTOQUE', 'PARCIAL', 'ENCOMENDADO', 'NAO_INFORMADO'] as const
export type CartaoSituacao = (typeof CARTAO_SITUACOES)[number]

const ROTULO_TIPO_OP: Record<TipoOp, string> = {
  NOVO: 'NOVO', REPETICAO: 'REPETIÇÃO', ALTERACAO: 'ALTERAÇÃO', PILOTO: 'PILOTO',
}

export class DadosOpError extends Error {
  constructor(public statusCode: number, message: string, public code: string, public erros: string[] = []) {
    super(message)
    this.name = 'DadosOpError'
  }
}

export interface EntregaParcial { data: string; quantidade: number }

/** Observação digitada para UM acabamento da OP. */
export interface ObsAcabamento { chave: string; texto: string }

/**
 * Chave do acabamento: a descrição da etapa da OP ("<plano> / <acabamento>"), sem diferença de caixa e espaços.
 * A mesma chave é usada no formulário e na folha da OP.
 */
export function chaveAcabamento(descricao: string | null | undefined): string {
  return String(descricao ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 200)
}

export interface DadosOpEntrada {
  prioridade?: string
  dataEntrega?: string | null
  entregas?: Array<{ data?: string; quantidade?: number }> | null
  tipoOp?: string | null
  facaSituacao?: string
  numeroMatriz?: string | null
  cartaoSituacao?: string
  cartaoDescricao?: string | null
  cartaoKgEstoque?: number | null
  cartaoKgEncomendado?: number | null
  cartaoOrigem?: string
  excedentePerc?: number | null
  opReserva?: boolean
  tipoColagem?: string | null
  pasta?: string | null
  observacoes?: string | null
  obsImpressao?: string | null
  obsAcabamentos?: string | null
  obsMateriais?: string | null
  obsPorAcabamento?: Array<{ chave?: string; texto?: string }> | null
  obsPorMaterial?: Array<{ chave?: string; texto?: string }> | null
}

export interface DadosOp {
  prioridade: Prioridade
  dataEntrega: string | null
  entregas: EntregaParcial[]
  tipoOp: TipoOp | null
  facaSituacao: FacaSituacao
  numeroMatriz: string | null
  cartaoSituacao: CartaoSituacao
  cartaoDescricao: string | null
  cartaoKgEstoque: number | null
  cartaoKgEncomendado: number | null
  cartaoOrigem: 'MANUAL' | 'WMS'
  excedentePerc: number | null
  opReserva: boolean
  tipoColagem: string | null
  pasta: Pasta | null
  observacoes: string | null
  /** Observações por seção da folha da OP. */
  obsImpressao: string | null
  obsAcabamentos: string | null
  obsMateriais: string | null
  obsPorAcabamento: ObsAcabamento[]
  /** Observação por material (chave = descrição do material na OP). */
  obsPorMaterial: ObsAcabamento[]
}

const RE_DATA = /^\d{4}-\d{2}-\d{2}$/

export function dataValida(s: unknown): s is string {
  if (typeof s !== 'string' || !RE_DATA.test(s)) return false
  const d = new Date(`${s}T12:00:00.000Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Converte "YYYY-MM-DD" em Date ao meio-dia UTC (evita virar o dia anterior no fuso do Brasil). */
export function dataParaDate(s: string): Date {
  return new Date(`${s}T12:00:00.000Z`)
}

function texto(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, max) : null
}

function numeroOuNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : NaN
}

/** Valida e normaliza a entrada. Lança DadosOpError(400) com a lista de erros em português. */
export function normalizarDados(e: DadosOpEntrada): DadosOp {
  const erros: string[] = []

  const prioridade = (e.prioridade ?? 'NORMAL') as Prioridade
  if (!PRIORIDADES.includes(prioridade)) erros.push('Prioridade inválida.')

  let dataEntrega: string | null = null
  if (e.dataEntrega !== undefined && e.dataEntrega !== null && e.dataEntrega !== '') {
    if (dataValida(e.dataEntrega)) dataEntrega = e.dataEntrega
    else erros.push('Data de entrega inválida (use AAAA-MM-DD).')
  }

  const entregas: EntregaParcial[] = []
  for (const x of e.entregas ?? []) {
    if (!dataValida(x?.data)) { erros.push('Há uma entrega parcial com data inválida.'); continue }
    const q = Number(x?.quantidade)
    if (!Number.isFinite(q) || q <= 0) { erros.push('Toda entrega parcial precisa de quantidade maior que zero.'); continue }
    entregas.push({ data: x.data as string, quantidade: q })
  }
  entregas.sort((a, b) => a.data.localeCompare(b.data))

  let tipoOp: TipoOp | null = null
  if (e.tipoOp) {
    if ((TIPOS_OP as readonly string[]).includes(e.tipoOp)) tipoOp = e.tipoOp as TipoOp
    else erros.push('Tipo de OP inválido.')
  }

  const facaSituacao = (e.facaSituacao ?? 'NAO_INFORMADA') as FacaSituacao
  if (!FACA_SITUACOES.includes(facaSituacao)) erros.push('Situação da faca inválida.')
  const numeroMatriz = texto(e.numeroMatriz, 80)
  if (facaSituacao === 'EXISTENTE' && !numeroMatriz) erros.push('Informe o número da matriz (faca existente).')

  const cartaoSituacao = (e.cartaoSituacao ?? 'NAO_INFORMADO') as CartaoSituacao
  if (!CARTAO_SITUACOES.includes(cartaoSituacao)) erros.push('Situação do cartão inválida.')
  const kgEstoque = numeroOuNull(e.cartaoKgEstoque)
  const kgEncomendado = numeroOuNull(e.cartaoKgEncomendado)
  if (Number.isNaN(kgEstoque) || (kgEstoque ?? 0) < 0) erros.push('Kg em estoque inválido.')
  if (Number.isNaN(kgEncomendado) || (kgEncomendado ?? 0) < 0) erros.push('Kg encomendado inválido.')
  if ((cartaoSituacao === 'EM_ESTOQUE' || cartaoSituacao === 'PARCIAL') && !((kgEstoque ?? 0) > 0)) {
    erros.push('Informe os kg do cartão em estoque.')
  }
  if ((cartaoSituacao === 'ENCOMENDADO' || cartaoSituacao === 'PARCIAL') && !((kgEncomendado ?? 0) > 0)) {
    erros.push('Informe os kg do cartão encomendado.')
  }

  const excedente = numeroOuNull(e.excedentePerc)
  if (Number.isNaN(excedente) || (excedente ?? 0) < 0 || (excedente ?? 0) > 100) erros.push('Excedente deve estar entre 0 e 100%.')

  const cartaoOrigem = e.cartaoOrigem === 'WMS' ? 'WMS' : 'MANUAL'

  if (erros.length) throw new DadosOpError(400, erros[0], 'DADOS_OP_INVALIDOS', erros)

  return {
    prioridade,
    dataEntrega,
    entregas,
    tipoOp,
    facaSituacao,
    numeroMatriz: facaSituacao === 'EXISTENTE' ? numeroMatriz : null,
    cartaoSituacao,
    cartaoDescricao: texto(e.cartaoDescricao, 200),
    cartaoKgEstoque: cartaoSituacao === 'ENCOMENDADO' || cartaoSituacao === 'NAO_INFORMADO' ? null : (kgEstoque as number | null),
    cartaoKgEncomendado: cartaoSituacao === 'EM_ESTOQUE' || cartaoSituacao === 'NAO_INFORMADO' ? null : (kgEncomendado as number | null),
    cartaoOrigem,
    excedentePerc: (excedente as number | null),
    opReserva: !!e.opReserva,
    tipoColagem: texto(e.tipoColagem, 100),
    pasta: (PASTAS as readonly string[]).includes(String(e.pasta)) ? (e.pasta as Pasta) : null,
    observacoes: texto(e.observacoes, 4000),
    obsImpressao: texto(e.obsImpressao, 2000),
    obsAcabamentos: texto(e.obsAcabamentos, 2000),
    obsMateriais: texto(e.obsMateriais, 2000),
    obsPorAcabamento: normalizarObsAcabamentos(e.obsPorAcabamento),
    obsPorMaterial: normalizarObsAcabamentos(e.obsPorMaterial),
  }
}

/** Uma observação por chave (a última vale), sem textos vazios; no máximo 80. */
export function normalizarObsAcabamentos(lista: Array<{ chave?: string; texto?: string }> | null | undefined): ObsAcabamento[] {
  const porChave = new Map<string, ObsAcabamento>()
  for (const x of Array.isArray(lista) ? lista : []) {
    const chave = chaveAcabamento(x?.chave)
    const t = texto(x?.texto, 500)
    if (!chave) continue
    if (t) porChave.set(chave, { chave, texto: t })
    else porChave.delete(chave)
  }
  return [...porChave.values()].slice(0, 80)
}

/** Pendências que BLOQUEIAM a emissão da OP. */
export function pendenciasBloqueantes(d: Pick<DadosOp, 'dataEntrega' | 'entregas'> | null): string[] {
  if (!d) return ['Data de entrega']
  if (!d.dataEntrega && d.entregas.length === 0) return ['Data de entrega']
  return []
}

/** Avisos que NÃO bloqueiam, mas afetam a programação. */
export function avisosNaoBloqueantes(d: Pick<DadosOp, 'cartaoSituacao' | 'facaSituacao' | 'tipoOp'> | null): string[] {
  const out: string[] = []
  if (!d || d.cartaoSituacao === 'NAO_INFORMADO') {
    out.push('Situação do cartão não informada: a OP não ficará retida em "Aguardando Cartão".')
  }
  if (!d || d.facaSituacao === 'NAO_INFORMADA') out.push('Faca/matriz não informada.')
  return out
}

/** Primeira data de entrega: a data principal ou a menor entrega parcial. */
export function primeiraEntrega(d: Pick<DadosOp, 'dataEntrega' | 'entregas'>): string | null {
  const todas = [d.dataEntrega, ...d.entregas.map((x) => x.data)].filter((x): x is string => !!x).sort()
  return todas[0] ?? null
}

/** Programação de entrega gravada na OP: as parciais ou, sem elas, uma entrega com o total. */
export function entregasParaOp(d: Pick<DadosOp, 'dataEntrega' | 'entregas'>, quantidadeTotal: number): EntregaParcial[] {
  if (d.entregas.length > 0) return d.entregas
  if (d.dataEntrega) return [{ data: d.dataEntrega, quantidade: quantidadeTotal }]
  return []
}

export function quantidadeExcedente(quantidade: number, perc: number | null): number {
  if (!perc || perc <= 0) return 0
  return Math.round(quantidade * (perc / 100) * 10000) / 10000
}

export interface SugestaoCartao {
  situacao: CartaoSituacao
  kgEstoque: number | null
  kgEncomendado: number | null
}

/** Compara a necessidade com o saldo disponível e sugere a situação do cartão. */
export function sugerirCartao(necessarioKg: number, disponivelKg: number): SugestaoCartao {
  const nec = Math.max(0, necessarioKg)
  const disp = Math.max(0, disponivelKg)
  const r2 = (n: number) => Math.round(n * 100) / 100
  if (nec <= 0) return { situacao: 'NAO_INFORMADO', kgEstoque: null, kgEncomendado: null }
  if (disp >= nec) return { situacao: 'EM_ESTOQUE', kgEstoque: r2(nec), kgEncomendado: null }
  if (disp <= 0) return { situacao: 'ENCOMENDADO', kgEstoque: null, kgEncomendado: r2(nec) }
  return { situacao: 'PARCIAL', kgEstoque: r2(disp), kgEncomendado: r2(nec - disp) }
}

function kgBr(n: number): string {
  return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/**
 * Linhas `[Bobina]` no formato que o painel interpreta (regex de analisarMaterial):
 *   "[Bobina] <descrição> em estoque (23,40 kg)" / "... encomendado (50,00 kg)".
 * Só a linha "encomendado" faz a OP ir para "Aguardando Cartão"; com as duas, libera a parte do estoque.
 */
export function linhasBobina(d: Pick<DadosOp, 'cartaoSituacao' | 'cartaoDescricao' | 'cartaoKgEstoque' | 'cartaoKgEncomendado'>): string[] {
  const desc = (d.cartaoDescricao ?? 'Cartão').replace(/[\n\[\]()]/g, ' ').replace(/\s+/g, ' ').trim()
  const out: string[] = []
  if ((d.cartaoSituacao === 'EM_ESTOQUE' || d.cartaoSituacao === 'PARCIAL') && (d.cartaoKgEstoque ?? 0) > 0) {
    out.push(`[Bobina] ${desc} em estoque (${kgBr(d.cartaoKgEstoque as number)} kg)`)
  }
  if ((d.cartaoSituacao === 'ENCOMENDADO' || d.cartaoSituacao === 'PARCIAL') && (d.cartaoKgEncomendado ?? 0) > 0) {
    out.push(`[Bobina] ${desc} encomendado (${kgBr(d.cartaoKgEncomendado as number)} kg)`)
  }
  return out
}

export interface ContextoTags {
  clienteNome: string | null
  produtoDescricao: string | null
  linhaNome: string | null
  /** Aproveitamento (peças por folha). */
  montagem: number | null
  /** Tiragem em FOLHAS. */
  tiragemFolhas: number | null
  /** "780 x 480" */
  formato: string | null
  /** "4x0" */
  cores: string | null
}

/** Observações da OP: tags no formato do importador de PDF + linhas de bobina + texto livre. */
export function montarObservacoesOp(ctx: ContextoTags, d: DadosOp): string {
  const linhas: string[] = []
  if (ctx.clienteNome) linhas.push(`[Cliente] ${ctx.clienteNome}`)
  if (ctx.produtoDescricao) linhas.push(`[Produto] ${ctx.produtoDescricao}`)
  if (ctx.linhaNome) linhas.push(`[Linha] ${ctx.linhaNome}`)
  if (ctx.montagem && ctx.montagem > 0) linhas.push(`[Montagem] ${ctx.montagem}`)
  if (ctx.tiragemFolhas && ctx.tiragemFolhas > 0) linhas.push(`[Tiragem] ${Math.round(ctx.tiragemFolhas)}`)
  if (d.tipoOp) linhas.push(`[TipoOp] ${ROTULO_TIPO_OP[d.tipoOp]}`)
  if (d.facaSituacao === 'EXISTENTE' && d.numeroMatriz) linhas.push(`[Matriz] ${d.numeroMatriz}`)
  else if (d.facaSituacao === 'NOVA') linhas.push('[Matriz] Faca nova')
  if (ctx.formato) linhas.push(`[Formato] ${ctx.formato}`)
  if (ctx.cores) linhas.push(`[Cores] ${ctx.cores}`)
  linhas.push(...linhasBobina(d))
  if (d.observacoes) linhas.push(d.observacoes)
  if (d.obsImpressao) linhas.push(`Obs. impressão: ${d.obsImpressao}`)
  if (d.obsAcabamentos) linhas.push(`Obs. acabamentos: ${d.obsAcabamentos}`)
  if (d.obsMateriais) linhas.push(`Obs. materiais: ${d.obsMateriais}`)
  return linhas.join('\n')
}
