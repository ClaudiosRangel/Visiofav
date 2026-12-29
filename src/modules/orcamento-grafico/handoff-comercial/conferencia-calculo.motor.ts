/**
 * Motor PURO da conferencia do calculo apos o aceite do cliente (spec comercial-conferencia-calculo).
 * Sem Prisma e sem relogio: so regras deterministicas, testaveis.
 *
 * Fluxo: o Comercial recebe o aceite e pede a conferencia (EM_CONFERENCIA); o orcamentista confere
 * com o PIN de aprovacao (CONFERIDO); so entao o pedido pode ser efetivado.
 * O valor total conferido fica gravado: se o orcamento mudar depois, a conferencia deixa de valer.
 */
export type StatusConferencia = 'EM_CONFERENCIA' | 'CONFERIDO'
/** Como o Comercial e o Orcamento enxergam a conferencia. */
export type SituacaoConferencia = 'EM_CONFERENCIA' | 'CONCLUIDA' | 'INVALIDADA' | null

export const STATUS_CONFERENCIA: StatusConferencia[] = ['EM_CONFERENCIA', 'CONFERIDO']

function centavos(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return Math.round(n * 100)
}

export interface EntradaSituacao {
  status: string | null | undefined
  valorAtual: number | string | null | undefined
  valorConferido: number | string | null | undefined
}

/**
 * EM_CONFERENCIA -> EM_CONFERENCIA. CONFERIDO com o mesmo total -> CONCLUIDA.
 * CONFERIDO mas o total mudou depois -> INVALIDADA (precisa conferir de novo). Sem status -> null.
 */
export function situacaoDaConferencia(e: EntradaSituacao): SituacaoConferencia {
  if (e.status === 'EM_CONFERENCIA') return 'EM_CONFERENCIA'
  if (e.status !== 'CONFERIDO') return null
  const atual = centavos(e.valorAtual)
  const conferido = centavos(e.valorConferido)
  if (atual === null || conferido === null || atual !== conferido) return 'INVALIDADA'
  return 'CONCLUIDA'
}

/** Na tela, INVALIDADA se comporta como "em conferencia" (volta para o orcamentista). */
export function situacaoParaExibir(s: SituacaoConferencia): 'EM_CONFERENCIA' | 'CONCLUIDA' | null {
  if (s === 'CONCLUIDA') return 'CONCLUIDA'
  if (s === 'EM_CONFERENCIA' || s === 'INVALIDADA') return 'EM_CONFERENCIA'
  return null
}

/** Efetivar o pedido so e permitido com a conferencia concluida e ainda valida. */
export function conferenciaLiberaEfetivacao(s: SituacaoConferencia): boolean {
  return s === 'CONCLUIDA'
}

export interface EntradaPodeSolicitar {
  estadoPedido: string
  /** Status do orcamento vinculado (null = sem orcamento). */
  statusOrcamento: string | null | undefined
  situacao: SituacaoConferencia
}

/**
 * O Comercial pode pedir a conferencia quando ha orcamento, o cliente ja aceitou (orcamento APROVADO
 * ou pedido ACEITO), o pedido segue ativo e ainda nao esta em conferencia nem conferido.
 * Conferencia invalidada (valor mudou) pode ser pedida de novo.
 */
export function podeSolicitarConferencia(e: EntradaPodeSolicitar): boolean {
  if (!e.statusOrcamento) return false
  if (e.estadoPedido === 'CANCELADO' || e.estadoPedido === 'PERDIDO') return false
  if (e.statusOrcamento === 'RECUSADO' || e.statusOrcamento === 'CONVERTIDO') return false
  const aceito = e.statusOrcamento === 'APROVADO' || e.estadoPedido === 'ACEITO'
  if (!aceito) return false
  return e.situacao === null || e.situacao === 'INVALIDADA'
}

export interface EntradaPodeConferir {
  usuarioId: string
  /** Quem fez o calculo (concluiu ou, na falta, quem criou o orcamento). */
  calculistaId: string | null | undefined
  perfil: string | undefined
  /** Permissao "Conferir calculo" (orcamentista) no cadastro de permissoes do Comercial. */
  temPermissao: boolean
}

/** Quem fez o calculo confere; ADMIN confere; e todo usuario com a permissao de orcamentista confere. */
export function podeConferirCalculo(e: EntradaPodeConferir): boolean {
  if (e.perfil === 'ADMIN' || e.perfil === 'SUPER_ADMIN') return true
  if (e.calculistaId && e.calculistaId === e.usuarioId) return true
  return e.temPermissao
}

const REGEX_PIN = /^\d{6}$/
export function pinValido(pin: unknown): pin is string {
  return typeof pin === 'string' && REGEX_PIN.test(pin)
}

// ---------------------------------------------------------------------------
// Limitador de tentativas do PIN (impede adivinhar por forca bruta)
// ---------------------------------------------------------------------------
export const MAX_FALHAS_PIN = 5
export const JANELA_BLOQUEIO_PIN_MS = 15 * 60 * 1000

export class LimitadorPin {
  private falhas = new Map<string, number[]>()

  private recentes(chave: string, agora: number): number[] {
    const lista = (this.falhas.get(chave) ?? []).filter((t) => agora - t < JANELA_BLOQUEIO_PIN_MS)
    if (lista.length > 0) this.falhas.set(chave, lista)
    else this.falhas.delete(chave)
    return lista
  }

  /** Minutos que faltam para liberar (0 = liberado). */
  minutosRestantes(chave: string, agora: number): number {
    const lista = this.recentes(chave, agora)
    if (lista.length < MAX_FALHAS_PIN) return 0
    const liberaEm = lista[0] + JANELA_BLOQUEIO_PIN_MS
    return Math.max(1, Math.ceil((liberaEm - agora) / 60000))
  }

  registrarFalha(chave: string, agora: number): void {
    const lista = this.recentes(chave, agora)
    lista.push(agora)
    this.falhas.set(chave, lista)
  }

  limpar(chave: string): void {
    this.falhas.delete(chave)
  }
}
