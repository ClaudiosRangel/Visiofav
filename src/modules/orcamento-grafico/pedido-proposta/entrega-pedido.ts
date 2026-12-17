/**
 * Entrega do pedido: entregas programadas (várias datas), local de entrega e endereço completo do cliente.
 * Funções puras (testáveis) + uma consulta que reúne os dados do Pedido/Proposta para todos os setores.
 */
import { prisma } from '../../../lib/prisma'
import { formatarDataEntrega } from './data-entrega'

export interface EntregaProgramada { data: string; quantidade: number }

const RE_DATA = /^\d{4}-\d{2}-\d{2}$/
export const MAX_ENTREGAS = 24

/** Lixo/ausência viram []. Só datas válidas e quantidades > 0; ordena por data e junta datas repetidas. */
export function normalizarEntregas(raw: unknown): EntregaProgramada[] {
  if (!Array.isArray(raw)) return []
  const porData = new Map<string, number>()
  for (const x of raw.slice(0, MAX_ENTREGAS)) {
    const o = (x ?? {}) as { data?: unknown; quantidade?: unknown }
    const data = typeof o.data === 'string' ? o.data.trim().slice(0, 10) : ''
    const q = Math.round(Number(o.quantidade))
    if (!RE_DATA.test(data) || !Number.isFinite(q) || q <= 0) continue
    const d = new Date(`${data}T12:00:00Z`)
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== data) continue
    porData.set(data, (porData.get(data) ?? 0) + q)
  }
  return [...porData.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([data, quantidade]) => ({ data, quantidade }))
}

const nf = new Intl.NumberFormat('pt-BR')

/** "26/01/2027 - 10.000 un | 26/02/2027 - 10.000 un", ou só a data, ou null. */
export function textoProgramacaoEntrega(
  entregas: EntregaProgramada[],
  dataEntrega?: Date | string | null,
): string | null {
  if (entregas.length > 0) {
    return entregas.map((e) => `${formatarDataEntrega(e.data)} - ${nf.format(e.quantidade)} un`).join(' | ')
  }
  return formatarDataEntrega(dataEntrega) ?? null
}

export interface EnderecoCliente {
  logradouro?: string | null; numero?: string | null; complemento?: string | null
  bairro?: string | null; cidade?: string | null; uf?: string | null; cep?: string | null
}

/** "Avenida X, 124 Galpão 2 - Bairro - 37644-020 - Extrema - MG". Null se não houver nada. */
export function enderecoCompleto(e: EnderecoCliente | null | undefined): string | null {
  if (!e) return null
  const t = (v?: string | null) => (v ?? '').trim()
  const rua = [t(e.logradouro), [t(e.numero), t(e.complemento)].filter(Boolean).join(' ')].filter(Boolean).join(', ')
  const cidadeUf = [t(e.cidade), t(e.uf)].filter(Boolean).join(' - ')
  const partes = [rua, t(e.bairro), t(e.cep), cidadeUf].filter(Boolean)
  return partes.length ? partes.join(' - ') : null
}

export interface DadosEntregaPedido {
  dataEntrega: string | null
  entregas: EntregaProgramada[]
  /** Programação em texto (para PDF e telas). */
  programacao: string | null
  enderecoCliente: string | null
  entregaMesmoEndereco: boolean
  /** Local de entrega efetivo: o do cliente ou o informado pelo representante. */
  enderecoEntrega: string | null
  numeroCompraCliente: string | null
}

/** Reúne data, entregas e endereços do Pedido/Proposta (empresaId explícito; cliente também filtrado). */
export async function dadosEntregaDoPedido(empresaId: string, pedidoPropostaId: string): Promise<DadosEntregaPedido | null> {
  const p = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoPropostaId, empresaId },
    select: { numeroCompraCliente: true, dataEntrega: true, entregasProgramadas: true, entregaMesmoEndereco: true, entregaEndereco: true, clienteId: true },
  })
  if (!p) return null
  const cli = p.clienteId
    ? await prisma.cliente.findFirst({
        where: { id: p.clienteId, empresaId },
        select: { logradouro: true, numero: true, complemento: true, bairro: true, cidade: true, uf: true, cep: true },
      })
    : null
  const entregas = normalizarEntregas(p.entregasProgramadas)
  const enderecoCliente = enderecoCompleto(cli)
  const mesmo = p.entregaMesmoEndereco !== false
  return {
    dataEntrega: p.dataEntrega ? p.dataEntrega.toISOString().slice(0, 10) : null,
    entregas,
    programacao: textoProgramacaoEntrega(entregas, p.dataEntrega),
    enderecoCliente,
    entregaMesmoEndereco: mesmo,
    enderecoEntrega: mesmo ? enderecoCliente : (p.entregaEndereco?.trim() || enderecoCliente),
    numeroCompraCliente: p.numeroCompraCliente?.trim() || null,
  }
}

/** Texto da programação de entrega de um orçamento (via Pedido/Proposta de origem). Null = a combinar. */
export async function programacaoEntregaDoOrcamento(empresaId: string, orcamentoId: string): Promise<string | null> {
  const o = await prisma.orcamentoGrafico.findFirst({ where: { id: orcamentoId, empresaId }, select: { pedidoPropostaId: true } })
  if (!o?.pedidoPropostaId) return null
  const d = await dadosEntregaDoPedido(empresaId, o.pedidoPropostaId)
  return d?.programacao ?? null
}
