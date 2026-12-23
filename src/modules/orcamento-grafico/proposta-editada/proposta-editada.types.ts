/**
 * Proposta comercial editada: o documento é uma lista ordenada de blocos. O usuário edita só
 * textos e a organização; a tabela de valores é um snapshot travado (o servidor sempre a restaura).
 */
import { z } from 'zod'

export const TIPOS_BLOCO = ['LOGO', 'CABECALHO', 'TEXTO', 'CAMPOS', 'TABELA_VALORES', 'ASSINATURA'] as const
export type TipoBloco = (typeof TIPOS_BLOCO)[number]

export interface CampoBloco { rotulo: string; valor: string }
export interface TabelaBloco { colunas: string[]; linhas: string[][] }

export interface BlocoProposta {
  id: string
  tipo: TipoBloco
  visivel: boolean
  /** Nome curto do bloco, mostrado na lista do editor (não sai no PDF). */
  nome?: string
  /** Título impresso em negrito acima do conteúdo (opcional). */
  titulo?: string
  /** TEXTO e CABECALHO (lado esquerdo). Aceita **negrito**. */
  texto?: string
  /** CABECALHO: lado direito, alinhado à direita. */
  textoDireita?: string
  /** CAMPOS: linhas "Rótulo: valor". */
  campos?: CampoBloco[]
  /** TABELA_VALORES: travada. */
  tabela?: TabelaBloco
}

export const blocoSchema = z.object({
  id: z.string().min(1).max(60),
  tipo: z.enum(TIPOS_BLOCO),
  visivel: z.boolean(),
  nome: z.string().max(80).optional(),
  titulo: z.string().max(200).optional(),
  texto: z.string().max(8000).optional(),
  textoDireita: z.string().max(1000).optional(),
  campos: z.array(z.object({ rotulo: z.string().max(80), valor: z.string().max(2000) })).max(40).optional(),
  tabela: z.object({ colunas: z.array(z.string()), linhas: z.array(z.array(z.string())) }).optional(),
})

export const blocosSchema = z.array(blocoSchema).min(1).max(60)

export class PropostaEditadaError extends Error {
  constructor(public statusCode: number, message: string, public code?: string) {
    super(message)
    this.name = 'PropostaEditadaError'
  }
}
