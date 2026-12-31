/**
 * Entrega do pedido: entregas programadas (várias datas), local de entrega e endereço completo do cliente.
 * Funções puras (testáveis) + uma consulta que reúne os dados do Pedido/Proposta para todos os setores.
 */
import { prisma } from '../../../lib/prisma'
import { formatarDataEntrega } from './data-entrega'

/**
 * Uma entrega programada. `porMes` = entrega dentro do mês (a `data` guarda o último dia do mês).
 * `variacao` = variação do produto (Sigla + descrição) quando o pedido é de uma família com variações.
 */
export interface EntregaProgramada {
  data: string
  quantidade: number
  porMes?: boolean
  variacao?: { sigla: string; descricao: string }
}

const RE_DATA = /^\d{4}-\d{2}-\d{2}$/
/** Limite de linhas: comporta a grade de variações (até 40 variações x 6 meses). */
export const MAX_ENTREGAS = 240

/** Último dia do mês de uma data "AAAA-MM-DD" (ou "AAAA-MM"). */
export function ultimoDiaDoMes(data: string): string {
  const [a, m] = data.split('-').map(Number)
  const d = new Date(Date.UTC(a, m, 0, 12))
  return d.toISOString().slice(0, 10)
}

/**
 * Lixo/ausência viram []. Só datas válidas e quantidades > 0; ordena por data e junta linhas iguais
 * (mesma data, mesmo modo e mesma variação). Entrega por mês é gravada no último dia do mês.
 */
export function normalizarEntregas(raw: unknown): EntregaProgramada[] {
  if (!Array.isArray(raw)) return []
  const porChave = new Map<string, EntregaProgramada>()
  for (const x of raw.slice(0, MAX_ENTREGAS)) {
    const o = (x ?? {}) as { data?: unknown; quantidade?: unknown; porMes?: unknown; variacao?: unknown }
    let data = typeof o.data === 'string' ? o.data.trim().slice(0, 10) : ''
    const porMes = o.porMes === true
    if (porMes && /^\d{4}-\d{2}$/.test(data)) data = `${data}-01`
    const q = Math.round(Number(o.quantidade))
    if (!RE_DATA.test(data) || !Number.isFinite(q) || q <= 0) continue
    const d = new Date(`${data}T12:00:00Z`)
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== data) continue
    if (porMes) data = ultimoDiaDoMes(data)
    const v = (o.variacao ?? null) as { sigla?: unknown; descricao?: unknown } | null
    const sigla = v && typeof v.sigla === 'string' ? v.sigla.trim().slice(0, 40) : ''
    const descricao = v && typeof v.descricao === 'string' ? v.descricao.trim().slice(0, 200) : ''
    const variacao = sigla || descricao ? { sigla, descricao } : undefined
    const chave = `${data}|${porMes ? 'M' : 'D'}|${sigla || descricao}`
    const atual = porChave.get(chave)
    if (atual) atual.quantidade += q
    else porChave.set(chave, { data, quantidade: q, ...(porMes ? { porMes: true } : {}), ...(variacao ? { variacao } : {}) })
  }
  return [...porChave.values()].sort((a, b) =>
    a.data.localeCompare(b.data) || (a.variacao?.sigla ?? '').localeCompare(b.variacao?.sigla ?? ''))
}

const nf = new Intl.NumberFormat('pt-BR')
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/** "dd/mm/aaaa" ou, para entrega por mês, "mar/2027". */
export function rotuloDataEntrega(e: Pick<EntregaProgramada, 'data' | 'porMes'>): string {
  if (e.porMes) {
    const [a, m] = e.data.split('-').map(Number)
    return `${MESES[m - 1]}/${a}`
  }
  return formatarDataEntrega(e.data) ?? e.data
}

/** Soma das entregas por data (ignora a variação). Usado onde só importa o total de cada entrega. */
export function totaisPorData(entregas: EntregaProgramada[]): EntregaProgramada[] {
  const m = new Map<string, EntregaProgramada>()
  for (const e of entregas) {
    const k = `${e.data}|${e.porMes ? 'M' : 'D'}`
    const a = m.get(k)
    if (a) a.quantidade += e.quantidade
    else m.set(k, { data: e.data, quantidade: e.quantidade, ...(e.porMes ? { porMes: true } : {}) })
  }
  return [...m.values()].sort((a, b) => a.data.localeCompare(b.data))
}

/**
 * "26/01/2027 - 10.000 un | mar/2027 - 10.000 un", ou só a data, ou null.
 * Com variações: "26/01/2027 - 10.000 un (Floral 5.000, Lavanda 5.000)".
 */
export function textoProgramacaoEntrega(
  entregas: EntregaProgramada[],
  dataEntrega?: Date | string | null,
): string | null {
  if (entregas.length > 0) {
    const temVariacao = entregas.some((e) => e.variacao)
    if (!temVariacao) {
      return entregas.map((e) => `${rotuloDataEntrega(e)} - ${nf.format(e.quantidade)} un`).join(' | ')
    }
    return totaisPorData(entregas).map((t) => {
      const partes = entregas
        .filter((e) => e.data === t.data && !!e.porMes === !!t.porMes && e.variacao)
        .map((e) => `${e.variacao!.descricao || e.variacao!.sigla} ${nf.format(e.quantidade)}`)
      return `${rotuloDataEntrega(t)} - ${nf.format(t.quantidade)} un${partes.length ? ` (${partes.join(', ')})` : ''}`
    }).join(' | ')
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
