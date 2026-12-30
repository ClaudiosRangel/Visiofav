/**
 * Historico da Ficha Master do pedido (todas as telas: Comercial, Orcamento, Pre-impressao e PCP).
 *
 * Toda alteracao grava antes/depois e o setor que alterou, no mesmo registro usado pelo PCP
 * (`log_ajuste_producao_op`, acao FICHA), para existir um historico unico. A imagem da faca nao vai
 * inteira para o log: fica so a indicacao de que foi inserida, trocada ou retirada.
 */
import { createHash } from 'crypto'
import { prisma } from '../../../lib/prisma'
import { registrarLogFicha } from '../../pcp/ajuste-producao/ajuste-producao.service'

export type SetorFicha = 'COMERCIAL' | 'ORCAMENTO' | 'PRE_IMPRESSAO' | 'PCP'

const ROTULO_SETOR: Record<SetorFicha, string> = {
  COMERCIAL: 'Comercial',
  ORCAMENTO: 'Orçamento',
  PRE_IMPRESSAO: 'Pré-impressão',
  PCP: 'PCP',
}

export interface FotoFicha {
  rascunho: unknown
  numeroMatriz: string | null
  siglaAcabado: string | null
  faca: string | null
}

function marcaImagem(img: string | null | undefined): string | null {
  if (!img) return null
  const h = createHash('sha1').update(img).digest('hex').slice(0, 10)
  return `imagem ${h}`
}

/** Foto da ficha para o log (sem o binario da faca). */
export function fotoDaFicha(v: { rascunho?: unknown; numeroMatriz?: string | null; siglaAcabado?: string | null; imagemFaca?: string | null }): FotoFicha {
  return {
    rascunho: v.rascunho ?? null,
    numeroMatriz: v.numeroMatriz ?? null,
    siglaAcabado: v.siglaAcabado ?? null,
    faca: marcaImagem(v.imagemFaca),
  }
}

/** Grava a alteracao quando algo mudou. */
export async function registrarAlteracaoFicha(params: {
  empresaId: string
  pedidoId: string
  usuarioId: string
  setor: SetorFicha
  antes: FotoFicha
  depois: FotoFicha
}): Promise<void> {
  if (JSON.stringify(params.antes) === JSON.stringify(params.depois)) return
  await registrarLogFicha({
    empresaId: params.empresaId,
    pedidoId: params.pedidoId,
    usuarioId: params.usuarioId,
    antes: params.antes,
    depois: params.depois,
    justificativa: `Setor: ${ROTULO_SETOR[params.setor]}`,
  })
}

const CAMPOS: Array<[keyof FotoFicha | string, string]> = [
  ['siglaAcabado', 'Sigla Acabado'],
  ['numeroMatriz', 'Matriz / faca nº'],
  ['faca', 'Imagem da faca'],
  ['cartao', 'Cartão'],
  ['gramatura', 'Gramatura'],
  ['numCores', 'Nº de cores'],
  ['coresDescricao', 'Cores'],
  ['acabamentos', 'Acabamentos'],
  ['observacoes', 'Observações técnicas'],
  ['dimensoes', 'Dimensões'],
]

function achatar(v: unknown): Record<string, unknown> {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const r = (o.rascunho && typeof o.rascunho === 'object' ? o.rascunho : {}) as Record<string, unknown>
  return { ...r, siglaAcabado: o.siglaAcabado, numeroMatriz: o.numeroMatriz, faca: o.faca }
}

/** Campos alterados entre duas fotos (rotulo + antes/depois em texto). */
export function camposAlterados(antes: unknown, depois: unknown): Array<{ campo: string; antes: string; depois: string }> {
  const a = achatar(antes)
  const d = achatar(depois)
  const txt = (v: unknown, campo: string) => {
    if (v === null || v === undefined || v === '') return '—'
    if (campo === 'faca') return 'imagem'
    if (campo === 'dimensoes' && Array.isArray(v)) {
      return v.map((x: Record<string, unknown>) => `${x.tipo}: ${x.larguraMm ?? '?'} x ${x.alturaMm ?? '?'}${x.profundidadeMm ? ` x ${x.profundidadeMm}` : ''}`).join('; ') || '—'
    }
    return String(v)
  }
  const out: Array<{ campo: string; antes: string; depois: string }> = []
  for (const [chave, rotulo] of CAMPOS) {
    const va = a[chave as string]
    const vd = d[chave as string]
    if (JSON.stringify(va ?? null) === JSON.stringify(vd ?? null)) continue
    if (chave === 'faca') {
      out.push({ campo: rotulo, antes: va ? 'imagem' : '—', depois: vd ? (va ? 'imagem trocada' : 'imagem inserida') : 'retirada' })
      continue
    }
    out.push({ campo: rotulo, antes: txt(va, chave as string), depois: txt(vd, chave as string) })
  }
  return out
}

export async function listarHistoricoFicha(empresaId: string, pedidoId: string) {
  const logs = await prisma.logAjusteProducaoOp.findMany({
    where: { empresaId, pedidoPropostaId: pedidoId, acao: 'FICHA' },
    orderBy: { criadoEm: 'desc' },
    take: 200,
    select: { id: true, usuarioId: true, criadoEm: true, justificativa: true, valorAntes: true, valorDepois: true },
  })
  const ids = [...new Set(logs.map((l) => l.usuarioId).filter(Boolean))] as string[]
  const usuarios = ids.length ? await prisma.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true } }) : []
  const nome = new Map(usuarios.map((u) => [u.id, u.nome]))
  return logs.map((l) => ({
    id: l.id,
    criadoEm: l.criadoEm,
    usuario: l.usuarioId ? nome.get(l.usuarioId) ?? null : null,
    // Alteracoes das telas do Comercial gravam "Setor: X"; as do PCP gravam a justificativa digitada.
    setor: (l.justificativa ?? '').startsWith('Setor:') ? (l.justificativa as string).replace(/^Setor:\s*/, '') : 'PCP',
    justificativa: (l.justificativa ?? '').startsWith('Setor:') ? null : l.justificativa ?? null,
    alteracoes: camposAlterados(l.valorAntes, l.valorDepois),
  }))
}
