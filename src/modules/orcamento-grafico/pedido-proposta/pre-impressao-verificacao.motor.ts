/**
 * Motor PURO da verificacao da Pre-impressao (sem Prisma).
 *
 * Toda proposta (do representante ou do orcamento direto) passa pela Pre-impressao, que confirma a situacao da
 * FACA e da ARTE: NOVA, EXISTENTE (ja cadastrada, so conferida) ou ALTERACAO. Sem essa verificacao o Comercial
 * nao conclui a etapa dele.
 */
export type SituacaoVerificada = 'NOVA' | 'EXISTENTE' | 'ALTERACAO'
export const SITUACOES_VERIFICADAS: SituacaoVerificada[] = ['NOVA', 'EXISTENTE', 'ALTERACAO']

export const ROTULO_SITUACAO: Record<SituacaoVerificada, string> = {
  NOVA: 'Nova',
  EXISTENTE: 'Existente (conferida)',
  ALTERACAO: 'Alteração',
}

export interface Verificacao {
  faca: SituacaoVerificada
  arte: SituacaoVerificada
  observacao: string | null
}

export class VerificacaoError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'VerificacaoError'
  }
}

/** Sugestao a partir das respostas do pedido (situacaoFaca / situacaoArte). null = nao informado. */
export function sugerirVerificacao(
  situacaoFaca: string | null | undefined,
  situacaoArte: string | null | undefined,
): { faca: SituacaoVerificada | null; arte: SituacaoVerificada | null } {
  const faca: SituacaoVerificada | null =
    situacaoFaca === 'NOVA' ? 'NOVA' : situacaoFaca === 'EXISTENTE' ? 'EXISTENTE' : null
  const arte: SituacaoVerificada | null =
    situacaoArte === 'CRIAR' || situacaoArte === 'CLIENTE_ENVIA'
      ? 'NOVA'
      : situacaoArte === 'EXISTENTE_SEM_ALTERACAO'
        ? 'EXISTENTE'
        : situacaoArte === 'EXISTENTE_COM_ALTERACAO'
          ? 'ALTERACAO'
          : null
  return { faca, arte }
}

/** Valida a verificacao enviada pela Pre-impressao. */
export function validarVerificacao(raw: unknown): Verificacao {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const ok = (v: unknown): v is SituacaoVerificada => typeof v === 'string' && (SITUACOES_VERIFICADAS as string[]).includes(v)
  if (!ok(r.faca)) throw new VerificacaoError(400, 'Informe a situação da faca: nova, existente ou alteração.', 'VERIFICACAO_FACA')
  if (!ok(r.arte)) throw new VerificacaoError(400, 'Informe a situação da arte: nova, existente ou alteração.', 'VERIFICACAO_ARTE')
  const obs = typeof r.observacao === 'string' ? r.observacao.trim().slice(0, 1000) : ''
  return { faca: r.faca, arte: r.arte, observacao: obs || null }
}

/** Le a verificacao gravada (JSON) de forma tolerante. */
export function lerVerificacao(raw: unknown): Verificacao | null {
  try {
    return validarVerificacao(raw)
  } catch {
    return null
  }
}

/** Mensagem do bloqueio quando o Comercial tenta concluir sem a verificacao. */
export const MENSAGEM_SEM_VERIFICACAO =
  'A Pré-impressão ainda não verificou a faca e a arte deste pedido. O Comercial só conclui depois desse ok.'
