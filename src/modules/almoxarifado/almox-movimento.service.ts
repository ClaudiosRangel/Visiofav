import { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma'
import {
  arred4,
  arred6,
  consumirCamadasPeps,
  custoMedioAposEntrada,
  ehEntrada,
  ehSaida,
  valorPorMetodo,
  type MetodoCusto,
  type RegraAprovacao,
} from './almox-custo.service'

/**
 * Serviço transacional do Almoxarifado. TODA alteração de saldo passa por
 * `registrarMovimento` (livro imutável + projeção + camadas PEPS, na mesma
 * transação, sob lock por empresa). empresaId é sempre EXPLÍCITO.
 */

export type Tx = Prisma.TransactionClient

export class AlmoxError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export const TX_OPCOES = { timeout: 30000, maxWait: 10000 }

// ── Configuração (tabela Parametro, prefixo almox.) ────────────────────────
export interface AlmoxConfig {
  custoMetodo: MetodoCusto
  aprovacao: RegraAprovacao
  permiteSaldoNegativo: boolean
  exigeDestino: boolean
  perfisAprovadores: string[]
  custoPadraoFonte: 'ULTIMA_ENTRADA' | 'PRECO_BASE_PRODUTO'
}

export const CONFIG_PADRAO: AlmoxConfig = {
  custoMetodo: 'MEDIO',
  aprovacao: { modo: 'POR_REGRA', valorMax: 1000, qtdMax: 0 },
  permiteSaldoNegativo: false,
  exigeDestino: true,
  perfisAprovadores: ['ADMIN', 'GERENTE', 'SUPERVISOR'],
  custoPadraoFonte: 'ULTIMA_ENTRADA',
}

const CHAVES = {
  custoMetodo: 'almox.custoMetodo',
  aprovacaoModo: 'almox.aprovacaoModo',
  aprovacaoValorMax: 'almox.aprovacaoValorMax',
  aprovacaoQtdMax: 'almox.aprovacaoQtdMax',
  permiteSaldoNegativo: 'almox.permiteSaldoNegativo',
  exigeDestino: 'almox.exigeDestino',
  perfisAprovadores: 'almox.perfisAprovadores',
  custoPadraoFonte: 'almox.custoPadraoFonte',
} as const

export async function lerConfig(empresaId: string, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<AlmoxConfig> {
  const rows = await db.parametro.findMany({ where: { empresaId, chave: { startsWith: 'almox.' } } })
  const m = new Map(rows.map((r) => [r.chave, r.valor]))
  const num = (k: string, d: number) => {
    const v = Number(m.get(k))
    return m.has(k) && Number.isFinite(v) ? v : d
  }
  const bool = (k: string, d: boolean) => (m.has(k) ? m.get(k) === 'true' : d)
  const modo = m.get(CHAVES.aprovacaoModo)
  const metodo = m.get(CHAVES.custoMetodo)
  const fonte = m.get(CHAVES.custoPadraoFonte)
  return {
    custoMetodo: metodo === 'PEPS' ? 'PEPS' : 'MEDIO',
    aprovacao: {
      modo: modo === 'NUNCA' || modo === 'SEMPRE' || modo === 'POR_REGRA' ? modo : CONFIG_PADRAO.aprovacao.modo,
      valorMax: num(CHAVES.aprovacaoValorMax, CONFIG_PADRAO.aprovacao.valorMax),
      qtdMax: num(CHAVES.aprovacaoQtdMax, CONFIG_PADRAO.aprovacao.qtdMax),
    },
    permiteSaldoNegativo: bool(CHAVES.permiteSaldoNegativo, CONFIG_PADRAO.permiteSaldoNegativo),
    exigeDestino: bool(CHAVES.exigeDestino, CONFIG_PADRAO.exigeDestino),
    perfisAprovadores: m.has(CHAVES.perfisAprovadores)
      ? String(m.get(CHAVES.perfisAprovadores)).split(',').map((s) => s.trim()).filter(Boolean)
      : CONFIG_PADRAO.perfisAprovadores,
    custoPadraoFonte: fonte === 'PRECO_BASE_PRODUTO' ? 'PRECO_BASE_PRODUTO' : 'ULTIMA_ENTRADA',
  }
}

export async function salvarConfig(empresaId: string, c: AlmoxConfig) {
  const pares: [string, string][] = [
    [CHAVES.custoMetodo, c.custoMetodo],
    [CHAVES.aprovacaoModo, c.aprovacao.modo],
    [CHAVES.aprovacaoValorMax, String(c.aprovacao.valorMax)],
    [CHAVES.aprovacaoQtdMax, String(c.aprovacao.qtdMax)],
    [CHAVES.permiteSaldoNegativo, String(c.permiteSaldoNegativo)],
    [CHAVES.exigeDestino, String(c.exigeDestino)],
    [CHAVES.perfisAprovadores, c.perfisAprovadores.join(',')],
    [CHAVES.custoPadraoFonte, c.custoPadraoFonte],
  ]
  await prisma.$transaction(
    pares.map(([chave, valor]) =>
      prisma.parametro.upsert({
        where: { empresaId_chave: { empresaId, chave } },
        create: { empresaId, chave, valor },
        update: { valor },
      }),
    ),
  )
}

export function podeAprovar(perfil: string | undefined, cfg: AlmoxConfig): boolean {
  if (!perfil) return false
  return perfil === 'SUPER_ADMIN' || cfg.perfisAprovadores.includes(perfil)
}

// ── Utilidades ─────────────────────────────────────────────────────────────
export async function travarEmpresa(tx: Tx, empresaId: string) {
  // pg_advisory_xact_lock devolve "void", que o Prisma não desserializa: embrulhamos num SELECT 1.
  await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtext(${'almox:' + empresaId}))) t`
}

export async function proximoNumero(tx: Tx, tabela: 'almox_movimento' | 'almox_requisicao', empresaId: string): Promise<number> {
  const rows = await tx.$queryRawUnsafe<{ n: number | bigint }[]>(
    `SELECT COALESCE(MAX(numero),0)+1 AS n FROM "${tabela}" WHERE empresa_id = $1`,
    empresaId,
  )
  return Number(rows[0].n)
}

export interface OpResolvida {
  id: string
  numero: number
  referencia: string | null
}

export async function resolverOp(empresaId: string, ordemProducaoId: string, db: Tx | typeof prisma = prisma): Promise<OpResolvida> {
  const op = await db.ordemProducao.findFirst({
    where: { id: ordemProducaoId, empresaId },
    select: { id: true, numero: true, referenciaExterna: true, status: true },
  })
  if (!op) throw new AlmoxError(404, 'Ordem de produção não encontrada')
  if (op.status === 'CANCELADA') throw new AlmoxError(409, `A OP ${op.referenciaExterna ?? op.numero} está cancelada`)
  return { id: op.id, numero: op.numero, referencia: op.referenciaExterna ?? null }
}

export async function assertLocal(empresaId: string, localId: string, db: Tx | typeof prisma = prisma) {
  const l = await db.almoxLocal.findFirst({ where: { id: localId, empresaId } })
  if (!l) throw new AlmoxError(404, 'Local de estoque não encontrado')
  if (!l.status) throw new AlmoxError(409, `O local ${l.nome} está inativo`)
  return l
}

export async function assertProduto(empresaId: string, produtoId: string, db: Tx | typeof prisma = prisma) {
  const p = await db.produto.findFirst({
    where: { id: produtoId, empresaId },
    select: { id: true, codigo: true, nome: true, unidade: true, precoBase: true },
  })
  if (!p) throw new AlmoxError(404, 'Produto não encontrado')
  return p
}

const num = (d: Prisma.Decimal | number | null | undefined) => (d == null ? 0 : Number(d))

// ── Núcleo: registrar movimento ────────────────────────────────────────────
export interface ParamsMovimento {
  empresaId: string
  localId: string
  produtoId: string
  tipo: string
  /** Magnitude positiva; o sinal vem do tipo. */
  quantidade: number
  /** Só em entradas; sem valor usa o custo médio atual (ou a fonte padrão). */
  custoUnitario?: number | null
  lote?: string | null
  validade?: Date | null
  documento?: string | null
  fornecedorNome?: string | null
  op?: OpResolvida | null
  requisicaoId?: string | null
  transferenciaId?: string | null
  setor?: string | null
  solicitanteNome?: string | null
  usuario: { id: string; nome: string }
  observacao?: string | null
  /** Saída que consome uma reserva já feita (atendimento de requisição). */
  consomeReserva?: number
  /** Estorno: direção explícita e camada a abater (estorno de entrada). */
  estorno?: { de: string; direcao: 'E' | 'S'; camadaMovimentoId?: string; custoMedio: number; custoPeps: number }
  cfg: AlmoxConfig
}

export async function registrarMovimento(tx: Tx, p: ParamsMovimento) {
  if (!(p.quantidade > 0)) throw new AlmoxError(400, 'A quantidade deve ser maior que zero')
  const direcao: 'E' | 'S' = p.estorno ? p.estorno.direcao : ehEntrada(p.tipo) ? 'E' : ehSaida(p.tipo) ? 'S' : (() => { throw new AlmoxError(400, `Tipo de movimento inválido: ${p.tipo}`) })()
  const q = arred4(p.quantidade)

  let saldo = await tx.almoxSaldo.findUnique({
    where: { empresaId_localId_produtoId: { empresaId: p.empresaId, localId: p.localId, produtoId: p.produtoId } },
  })
  if (!saldo) {
    saldo = await tx.almoxSaldo.create({ data: { empresaId: p.empresaId, localId: p.localId, produtoId: p.produtoId } })
  }
  const qtdAtual = num(saldo.quantidade)
  const reservado = num(saldo.reservado)
  const cmAtual = num(saldo.custoMedio)

  let custoMedioMov = cmAtual
  let custoPepsMov = cmAtual
  let consumos: { camadaId: string; quantidade: number }[] = []
  let novaQtd: number
  let novoCusto = cmAtual
  let custoEntrada = 0

  if (direcao === 'E') {
    if (p.estorno) {
      custoEntrada = p.estorno.custoMedio
    } else if (p.custoUnitario != null && p.custoUnitario >= 0) {
      custoEntrada = p.custoUnitario
    } else if (cmAtual > 0) {
      custoEntrada = cmAtual
    } else if (p.cfg.custoPadraoFonte === 'PRECO_BASE_PRODUTO') {
      const prod = await tx.produto.findFirst({ where: { id: p.produtoId, empresaId: p.empresaId }, select: { precoBase: true } })
      custoEntrada = num(prod?.precoBase)
    }
    custoEntrada = arred6(custoEntrada)
    novoCusto = custoMedioAposEntrada(qtdAtual, cmAtual, q, custoEntrada)
    custoMedioMov = custoEntrada
    custoPepsMov = p.estorno ? p.estorno.custoPeps : custoEntrada
    novaQtd = arred4(qtdAtual + q)
  } else {
    const livre = qtdAtual - reservado + (p.consomeReserva ?? 0)
    if (!p.cfg.permiteSaldoNegativo && !p.estorno && q > livre + 1e-9) {
      throw new AlmoxError(
        409,
        `Saldo disponível insuficiente: disponível ${arred4(Math.max(livre, 0))}, solicitado ${q}` +
          (reservado > 0 ? ` (reservado ${reservado})` : ''),
      )
    }
    if (p.estorno && !p.cfg.permiteSaldoNegativo && q > qtdAtual + 1e-9) {
      throw new AlmoxError(409, 'Não é possível estornar: o saldo atual é menor que a quantidade do movimento original')
    }
    custoMedioMov = cmAtual
    if (p.estorno?.camadaMovimentoId) {
      // Estorno de entrada: abate exatamente a camada criada por ela.
      const cam = await tx.almoxCamada.findFirst({ where: { empresaId: p.empresaId, movimentoId: p.estorno.camadaMovimentoId } })
      if (!cam || num(cam.quantidadeRestante) + 1e-9 < q) {
        throw new AlmoxError(409, 'Não é possível estornar: parte do material desta entrada já foi consumida')
      }
      await tx.almoxCamada.update({ where: { id: cam.id }, data: { quantidadeRestante: { decrement: q } } })
      custoPepsMov = num(cam.custoUnitario)
      custoMedioMov = p.estorno.custoMedio
    } else {
      const camadas = await tx.almoxCamada.findMany({
        where: { empresaId: p.empresaId, localId: p.localId, produtoId: p.produtoId, quantidadeRestante: { gt: 0 } },
        orderBy: { entradaEm: 'asc' },
      })
      const r = consumirCamadasPeps(
        camadas.map((c) => ({ id: c.id, restante: num(c.quantidadeRestante), custo: num(c.custoUnitario) })),
        q,
        cmAtual,
      )
      consumos = r.consumos
      custoPepsMov = r.custoPeps
      for (const c of r.consumos) {
        await tx.almoxCamada.update({ where: { id: c.camadaId }, data: { quantidadeRestante: { decrement: c.quantidade } } })
      }
    }
    novaQtd = arred4(qtdAtual - q)
  }

  const valorMedio = arred4(q * custoMedioMov)
  const valorPeps = arred4(q * custoPepsMov)
  const numero = await proximoNumero(tx, 'almox_movimento', p.empresaId)
  const sinal = direcao === 'E' ? 1 : -1

  const mov = await tx.almoxMovimento.create({
    data: {
      empresaId: p.empresaId,
      numero,
      localId: p.localId,
      produtoId: p.produtoId,
      tipo: p.estorno ? 'ESTORNO' : p.tipo,
      quantidade: q * sinal,
      custoMedio: custoMedioMov,
      custoPeps: custoPepsMov,
      valorMedio: valorMedio * sinal,
      valorPeps: valorPeps * sinal,
      saldoApos: novaQtd,
      custoMedioApos: novoCusto,
      lote: p.lote ?? null,
      validade: p.validade ?? null,
      documento: p.documento ?? null,
      fornecedorNome: p.fornecedorNome ?? null,
      ordemProducaoId: p.op?.id ?? null,
      opNumero: p.op?.numero ?? null,
      opReferencia: p.op?.referencia ?? null,
      requisicaoId: p.requisicaoId ?? null,
      transferenciaId: p.transferenciaId ?? null,
      setor: p.setor ?? null,
      solicitanteNome: p.solicitanteNome ?? null,
      usuarioId: p.usuario.id,
      usuarioNome: p.usuario.nome,
      observacao: p.observacao ?? null,
      estornoDeId: p.estorno?.de ?? null,
    },
  })

  if (direcao === 'E') {
    await tx.almoxCamada.create({
      data: {
        empresaId: p.empresaId,
        localId: p.localId,
        produtoId: p.produtoId,
        movimentoId: mov.id,
        quantidadeInicial: q,
        quantidadeRestante: q,
        custoUnitario: p.estorno ? p.estorno.custoPeps : custoEntrada,
        lote: p.lote ?? null,
        validade: p.validade ?? null,
      },
    })
  }

  const reservadoNovo = Math.max(0, arred4(reservado - (p.consomeReserva ?? 0)))
  await tx.almoxSaldo.update({
    where: { id: saldo.id },
    data: {
      quantidade: novaQtd,
      reservado: reservadoNovo,
      custoMedio: novoCusto,
      valorTotal: novaQtd > 0 ? arred4(novaQtd * novoCusto) : 0,
      ultimaMovimentacao: new Date(),
    },
  })

  return { movimento: mov, consumos, valorOficial: valorPorMetodo(p.cfg.custoMetodo, valorMedio, valorPeps) }
}

// ── Transferência entre locais (duas pernas, mesmo transferenciaId) ────────
export async function transferir(
  tx: Tx,
  p: {
    empresaId: string
    origemId: string
    destinoId: string
    produtoId: string
    quantidade: number
    usuario: { id: string; nome: string }
    observacao?: string | null
    cfg: AlmoxConfig
  },
) {
  if (p.origemId === p.destinoId) throw new AlmoxError(400, 'Origem e destino devem ser diferentes')
  const transferenciaId = crypto.randomUUID()
  const saida = await registrarMovimento(tx, {
    empresaId: p.empresaId,
    localId: p.origemId,
    produtoId: p.produtoId,
    tipo: 'TRANSF_SAIDA',
    quantidade: p.quantidade,
    transferenciaId,
    usuario: p.usuario,
    observacao: p.observacao,
    cfg: p.cfg,
  })
  const entrada = await registrarMovimento(tx, {
    empresaId: p.empresaId,
    localId: p.destinoId,
    produtoId: p.produtoId,
    tipo: 'TRANSF_ENTRADA',
    quantidade: p.quantidade,
    custoUnitario: num(saida.movimento.custoMedio),
    transferenciaId,
    usuario: p.usuario,
    observacao: p.observacao,
    cfg: p.cfg,
  })
  return { transferenciaId, saida: saida.movimento, entrada: entrada.movimento }
}

// ── Estorno ────────────────────────────────────────────────────────────────
export async function estornarMovimento(
  tx: Tx,
  p: { empresaId: string; movimentoId: string; usuario: { id: string; nome: string }; motivo: string; cfg: AlmoxConfig },
) {
  const alvo = await tx.almoxMovimento.findFirst({ where: { id: p.movimentoId, empresaId: p.empresaId } })
  if (!alvo) throw new AlmoxError(404, 'Movimento não encontrado')
  const pernas = alvo.transferenciaId
    ? await tx.almoxMovimento.findMany({ where: { empresaId: p.empresaId, transferenciaId: alvo.transferenciaId } })
    : [alvo]
  // Estornar a saída da transferência primeiro devolve o material; a entrada depois o retira do destino.
  const ordenadas = [...pernas].sort((a, b) => (num(a.quantidade) < 0 ? -1 : 1) - (num(b.quantidade) < 0 ? -1 : 1))
  const gerados = []
  for (const m of ordenadas) {
    if (m.estornado) throw new AlmoxError(409, `O movimento #${m.numero} já foi estornado`)
    if (m.tipo === 'ESTORNO') throw new AlmoxError(409, 'Um estorno não pode ser estornado')
    const eraEntrada = num(m.quantidade) > 0
    const r = await registrarMovimento(tx, {
      empresaId: p.empresaId,
      localId: m.localId,
      produtoId: m.produtoId,
      tipo: 'ESTORNO',
      quantidade: Math.abs(num(m.quantidade)),
      op: m.ordemProducaoId ? { id: m.ordemProducaoId, numero: m.opNumero ?? 0, referencia: m.opReferencia } : null,
      requisicaoId: m.requisicaoId,
      setor: m.setor,
      usuario: p.usuario,
      observacao: `Estorno do movimento #${m.numero}: ${p.motivo}`,
      estorno: {
        de: m.id,
        direcao: eraEntrada ? 'S' : 'E',
        camadaMovimentoId: eraEntrada ? m.id : undefined,
        custoMedio: num(m.custoMedio),
        custoPeps: num(m.custoPeps),
      },
      cfg: p.cfg,
    })
    await tx.almoxMovimento.update({ where: { id: m.id }, data: { estornado: true } })
    gerados.push(r.movimento)
  }
  return gerados
}

// ── Reservas ───────────────────────────────────────────────────────────────
export async function ajustarReserva(tx: Tx, empresaId: string, localId: string, produtoId: string, delta: number) {
  const s = await tx.almoxSaldo.upsert({
    where: { empresaId_localId_produtoId: { empresaId, localId, produtoId } },
    create: { empresaId, localId, produtoId, reservado: Math.max(0, delta) },
    update: {},
  })
  const novo = Math.max(0, arred4(num(s.reservado) + delta))
  await tx.almoxSaldo.update({ where: { id: s.id }, data: { reservado: novo } })
}
