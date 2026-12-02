/**
 * Regras PURAS dos envios do cliente pelo link de aprovação (sem Prisma/IO).
 *
 * O cliente pode fazer quantos envios quiser enquanto o link estiver aberto. Cada envio tem um tipo,
 * um texto e até 4 imagens. Peça piloto = amostra/mostruário (mesma coisa para o negócio).
 */
import { AprovacaoArteError } from './aprovacao-arte.motor'

export const TIPOS_ENVIO = ['OBSERVACAO', 'ALTERACAO_ARTE', 'ALTERACAO_FACA', 'PECA_PILOTO'] as const
export type TipoEnvio = (typeof TIPOS_ENVIO)[number]

export const MAX_IMAGENS_POR_ENVIO = 4
/** Teto de segurança por link (endpoint público, sem login). Não é um limite de negócio. */
export const MAX_ENVIOS_POR_LINK = 50
export const MAX_TEXTO_ENVIO = 2000

export const ROTULO_TIPO_ENVIO: Record<TipoEnvio, string> = {
  OBSERVACAO: 'Observação',
  ALTERACAO_ARTE: 'Alteração de arte',
  ALTERACAO_FACA: 'Alteração de faca',
  PECA_PILOTO: 'Peça piloto / amostra',
}

export function ehTipoEnvio(v: unknown): v is TipoEnvio {
  return typeof v === 'string' && (TIPOS_ENVIO as readonly string[]).includes(v)
}

/** Alteração de arte ou faca: devolve o pedido para a Pré-impressão. */
export function ehAlteracao(tipo: TipoEnvio): boolean {
  return tipo === 'ALTERACAO_ARTE' || tipo === 'ALTERACAO_FACA'
}

export interface EntradaEnvio {
  tipo: unknown
  texto: unknown
  nome: unknown
  qtdImagens: number
}

export interface EnvioValido {
  tipo: TipoEnvio
  texto: string
  nome: string
}

/** Valida e normaliza um envio. Lança AprovacaoArteError(400) com mensagem em português. */
export function validarEnvio(e: EntradaEnvio): EnvioValido {
  if (!ehTipoEnvio(e.tipo)) throw new AprovacaoArteError(400, 'Tipo de envio inválido.', 'TIPO_INVALIDO')
  const nome = typeof e.nome === 'string' ? e.nome.trim().slice(0, 160) : ''
  if (!nome) throw new AprovacaoArteError(400, 'Informe seu nome.', 'NOME_OBRIGATORIO')
  const texto = typeof e.texto === 'string' ? e.texto.trim() : ''
  if (texto.length > MAX_TEXTO_ENVIO) {
    throw new AprovacaoArteError(400, `O texto passou de ${MAX_TEXTO_ENVIO} caracteres.`, 'TEXTO_GRANDE')
  }
  if (e.qtdImagens > MAX_IMAGENS_POR_ENVIO) {
    throw new AprovacaoArteError(400, `Cada envio aceita até ${MAX_IMAGENS_POR_ENVIO} imagens.`, 'LIMITE_IMAGENS')
  }
  if (e.tipo === 'PECA_PILOTO') {
    if (!texto && e.qtdImagens === 0) {
      throw new AprovacaoArteError(400, 'Envie ao menos uma imagem ou uma observação da peça piloto.', 'ENVIO_VAZIO')
    }
  } else if (!texto) {
    throw new AprovacaoArteError(
      400,
      e.tipo === 'OBSERVACAO' ? 'Escreva a observação.' : 'Descreva o que precisa ser alterado.',
      'TEXTO_OBRIGATORIO',
    )
  }
  return { tipo: e.tipo, texto, nome }
}
