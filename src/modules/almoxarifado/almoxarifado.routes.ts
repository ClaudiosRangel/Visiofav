import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { arred4, coberturaDias, exigeAprovacao } from './almox-custo.service'
import {
  AlmoxError,
  TX_OPCOES,
  ajustarReserva,
  assertLocal,
  assertProduto,
  estornarMovimento,
  lerConfig,
  podeAprovar,
  proximoNumero,
  registrarMovimento,
  resolverOp,
  salvarConfig,
  transferir,
  travarEmpresa,
} from './almox-movimento.service'

/**
 * Rotas do Almoxarifado. Prefixo: /api/almoxarifado.
 * Multi-tenant: empresaId do token EXPLÍCITO em toda query (não depende do prismaScoped).
 * Acesso: usuário com módulo WMS, PCP ou COMPRAS na empresa.
 */
type U = { id: string; empresaId: string; perfil?: string; nome?: string }
const getUser = (req: FastifyRequest) => req.user as U
const n = (d: unknown) => (d == null ? 0 : Number(d))

async function guardAlmox(request: FastifyRequest, reply: FastifyReply) {
  const user = getUser(request)
  if (user.perfil === 'SUPER_ADMIN') return
  if (!user.empresaId) return reply.status(403).send({ message: 'Nenhuma empresa selecionada' })
  const v = await prisma.usuarioEmpresa.findUnique({
    where: { usuarioId_empresaId: { usuarioId: user.id, empresaId: user.empresaId } },
  })
  if (!v) return reply.status(403).send({ message: 'Sem acesso à empresa' })
  if (v.modulos === '*') return
  const mods = v.modulos.split(',').map((m) => m.trim())
  if (!['WMS', 'PCP', 'COMPRAS'].some((m) => mods.includes(m))) {
    return reply.status(403).send({ message: 'Sem acesso ao Almoxarifado' })
  }
}

async function nomeDoUsuario(user: U): Promise<string> {
  if (user.nome) return user.nome
  const u = await prisma.usuario.findUnique({ where: { id: user.id }, select: { nome: true } })
  return u?.nome ?? 'Usuário'
}

/** Converte AlmoxError em resposta HTTP sem engolir os demais erros (Zod etc.). */
function rota<T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      return await fn(req, reply)
    } catch (e) {
      if (e instanceof AlmoxError) return reply.status(e.status).send({ message: e.message })
      throw e
    }
  }
}

const uuid = z.string().uuid()
const qtd = z.coerce.number().positive('Quantidade deve ser maior que zero')
const textoOpc = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null))

function tagObs(obs: string | null, tag: string): string | null {
  if (!obs) return null
  const m = obs.match(new RegExp(`\\[${tag}\\]\\s*(.+?)(?:\\n|$)`))
  return m ? m[1].trim() : null
}

async function mapasProdutoLocal(empresaId: string, produtoIds: string[], localIds: string[]) {
  const [prods, locais] = await Promise.all([
    produtoIds.length
      ? prisma.produto.findMany({
          where: { empresaId, id: { in: [...new Set(produtoIds)] } },
          select: { id: true, codigo: true, nome: true, unidade: true },
        })
      : [],
    localIds.length
      ? prisma.almoxLocal.findMany({ where: { empresaId, id: { in: [...new Set(localIds)] } }, select: { id: true, codigo: true, nome: true, tipo: true } })
      : [],
  ])
  return { produtos: new Map(prods.map((p) => [p.id, p])), locais: new Map(locais.map((l) => [l.id, l])) }
}

const movOut = (m: any, maps: Awaited<ReturnType<typeof mapasProdutoLocal>>) => ({
  id: m.id,
  numero: m.numero,
  tipo: m.tipo,
  quantidade: n(m.quantidade),
  custoMedio: n(m.custoMedio),
  custoPeps: n(m.custoPeps),
  valorMedio: n(m.valorMedio),
  valorPeps: n(m.valorPeps),
  saldoApos: n(m.saldoApos),
  lote: m.lote,
  documento: m.documento,
  fornecedorNome: m.fornecedorNome,
  ordemProducaoId: m.ordemProducaoId,
  opNumero: m.opNumero,
  opReferencia: m.opReferencia,
  requisicaoId: m.requisicaoId,
  transferenciaId: m.transferenciaId,
  setor: m.setor,
  solicitanteNome: m.solicitanteNome,
  usuarioNome: m.usuarioNome,
  observacao: m.observacao,
  estornoDeId: m.estornoDeId,
  estornado: m.estornado,
  criadoEm: m.criadoEm,
  produto: maps.produtos.get(m.produtoId) ?? null,
  local: maps.locais.get(m.localId) ?? null,
})

export async function almoxarifadoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', guardAlmox)

  // ── Configuração ─────────────────────────────────────────────────────────
  app.get('/config', rota(async (req) => lerConfig(getUser(req).empresaId)))

  app.put('/config', rota(async (req, reply) => {
    const user = getUser(req)
    const atual = await lerConfig(user.empresaId)
    if (!podeAprovar(user.perfil, atual) && user.perfil !== 'ADMIN') {
      return reply.status(403).send({ message: 'Apenas administradores alteram as regras do almoxarifado' })
    }
    const b = z
      .object({
        custoMetodo: z.enum(['MEDIO', 'PEPS']),
        aprovacao: z.object({
          modo: z.enum(['NUNCA', 'SEMPRE', 'POR_REGRA']),
          valorMax: z.coerce.number().min(0),
          qtdMax: z.coerce.number().min(0),
        }),
        permiteSaldoNegativo: z.boolean(),
        exigeDestino: z.boolean(),
        perfisAprovadores: z.array(z.string().min(1).max(30)).max(20),
        custoPadraoFonte: z.enum(['ULTIMA_ENTRADA', 'PRECO_BASE_PRODUTO']),
      })
      .parse(req.body)
    await salvarConfig(user.empresaId, b)
    return lerConfig(user.empresaId)
  }))

  // ── Locais ───────────────────────────────────────────────────────────────
  const localSchema = z.object({
    codigo: z.string().trim().min(1).max(20),
    nome: z.string().trim().min(1).max(120),
    tipo: z.enum(['INSUMOS', 'SUPORTES', 'ACABADOS', 'TRANSITO', 'TERCEIROS_NOSSO', 'NOSSO_EM_TERCEIROS']),
    status: z.boolean().optional(),
  })

  app.get('/locais', rota(async (req) => {
    const { empresaId } = getUser(req)
    const locais = await prisma.almoxLocal.findMany({ where: { empresaId }, orderBy: { nome: 'asc' } })
    const agg = await prisma.almoxSaldo.groupBy({
      by: ['localId'],
      where: { empresaId, quantidade: { not: 0 } },
      _count: { _all: true },
      _sum: { valorTotal: true },
    })
    const m = new Map(agg.map((a) => [a.localId, a]))
    return locais.map((l) => ({
      ...l,
      itens: m.get(l.id)?._count._all ?? 0,
      valor: n(m.get(l.id)?._sum.valorTotal),
    }))
  }))

  app.post('/locais', rota(async (req, reply) => {
    const { empresaId } = getUser(req)
    const b = localSchema.parse(req.body)
    const dup = await prisma.almoxLocal.findFirst({ where: { empresaId, codigo: b.codigo } })
    if (dup) return reply.status(409).send({ message: 'Já existe um local com este código' })
    return reply.status(201).send(await prisma.almoxLocal.create({ data: { empresaId, ...b, status: b.status ?? true } }))
  }))

  app.put('/locais/:id', rota(async (req, reply) => {
    const { empresaId } = getUser(req)
    const id = uuid.parse((req.params as { id: string }).id)
    const b = localSchema.parse(req.body)
    const l = await prisma.almoxLocal.findFirst({ where: { id, empresaId } })
    if (!l) return reply.status(404).send({ message: 'Local não encontrado' })
    const dup = await prisma.almoxLocal.findFirst({ where: { empresaId, codigo: b.codigo, NOT: { id } } })
    if (dup) return reply.status(409).send({ message: 'Já existe um local com este código' })
    return prisma.almoxLocal.update({ where: { id }, data: { ...b, status: b.status ?? l.status } })
  }))

  // ── Buscas (autocomplete) ────────────────────────────────────────────────
  app.get('/produtos', rota(async (req) => {
    const { empresaId } = getUser(req)
    const q = z.object({ busca: z.string().trim().max(80).optional(), localId: uuid.optional() }).parse(req.query)
    const where: Prisma.ProdutoWhereInput = { empresaId, status: true }
    if (q.busca) where.OR = [{ codigo: { contains: q.busca, mode: 'insensitive' } }, { nome: { contains: q.busca, mode: 'insensitive' } }]
    const prods = await prisma.produto.findMany({
      where,
      take: 20,
      orderBy: { nome: 'asc' },
      select: { id: true, codigo: true, nome: true, unidade: true },
    })
    const saldos = await prisma.almoxSaldo.findMany({
      where: { empresaId, produtoId: { in: prods.map((p) => p.id) }, ...(q.localId ? { localId: q.localId } : {}) },
    })
    return prods.map((p) => {
      const ss = saldos.filter((s) => s.produtoId === p.id)
      const total = ss.reduce((s, x) => s + n(x.quantidade), 0)
      const reservado = ss.reduce((s, x) => s + n(x.reservado), 0)
      const valor = ss.reduce((s, x) => s + n(x.valorTotal), 0)
      return { ...p, saldo: total, reservado, disponivel: arred4(total - reservado), custoMedio: total > 0 ? valor / total : 0 }
    })
  }))

  app.get('/ops', rota(async (req) => {
    const { empresaId } = getUser(req)
    const q = z.object({ busca: z.string().trim().max(40).optional() }).parse(req.query)
    const where: Prisma.OrdemProducaoWhereInput = { empresaId, status: { notIn: ['CANCELADA', 'RASCUNHO'] } }
    if (q.busca) {
      const num = Number(q.busca.replace(/\D/g, ''))
      where.OR = [
        { referenciaExterna: { contains: q.busca, mode: 'insensitive' } },
        ...(Number.isFinite(num) && num > 0 ? [{ numero: num }] : []),
      ]
    }
    const ops = await prisma.ordemProducao.findMany({
      where,
      take: 15,
      orderBy: { criadoEm: 'desc' },
      select: { id: true, numero: true, referenciaExterna: true, status: true, observacoes: true },
    })
    return ops.map((o) => ({
      id: o.id,
      numero: o.numero,
      referencia: o.referenciaExterna,
      status: o.status,
      cliente: tagObs(o.observacoes, 'Cliente'),
      produto: tagObs(o.observacoes, 'Produto'),
    }))
  }))

  // ── Saldos ───────────────────────────────────────────────────────────────
  app.get('/saldos', rota(async (req) => {
    const { empresaId } = getUser(req)
    const q = z
      .object({
        localId: uuid.optional(),
        busca: z.string().trim().max(80).optional(),
        abaixoMinimo: z.coerce.boolean().optional(),
        incluirZerados: z.coerce.boolean().optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query)

    let produtoIds: string[] | undefined
    if (q.busca) {
      const ps = await prisma.produto.findMany({
        where: { empresaId, OR: [{ codigo: { contains: q.busca, mode: 'insensitive' } }, { nome: { contains: q.busca, mode: 'insensitive' } }] },
        select: { id: true },
        take: 1000,
      })
      produtoIds = ps.map((p) => p.id)
    }
    const where: Prisma.AlmoxSaldoWhereInput = {
      empresaId,
      ...(q.localId ? { localId: q.localId } : {}),
      ...(produtoIds ? { produtoId: { in: produtoIds } } : {}),
      ...(q.incluirZerados ? {} : { OR: [{ quantidade: { not: 0 } }, { reservado: { gt: 0 } }, { estoqueMinimo: { not: null } }] }),
    }
    const todos = await prisma.almoxSaldo.findMany({ where })
    const maps = await mapasProdutoLocal(empresaId, todos.map((s) => s.produtoId), todos.map((s) => s.localId))
    const peps = await prisma.$queryRawUnsafe<{ local_id: string; produto_id: string; valor: unknown }[]>(
      `SELECT local_id, produto_id, SUM(quantidade_restante * custo_unitario) AS valor
         FROM almox_camada WHERE empresa_id = $1 AND quantidade_restante > 0 GROUP BY local_id, produto_id`,
      empresaId,
    )
    const pepsMap = new Map(peps.map((r) => [`${r.local_id}|${r.produto_id}`, n(r.valor)]))

    let linhas = todos.map((s) => {
      const quantidade = n(s.quantidade)
      const minimo = s.estoqueMinimo == null ? null : n(s.estoqueMinimo)
      return {
        id: s.id,
        localId: s.localId,
        produtoId: s.produtoId,
        produto: maps.produtos.get(s.produtoId) ?? null,
        local: maps.locais.get(s.localId) ?? null,
        quantidade,
        reservado: n(s.reservado),
        disponivel: arred4(quantidade - n(s.reservado)),
        custoMedio: n(s.custoMedio),
        valorMedio: n(s.valorTotal),
        valorPeps: pepsMap.get(`${s.localId}|${s.produtoId}`) ?? 0,
        estoqueMinimo: minimo,
        abaixoMinimo: minimo != null && quantidade < minimo,
        ultimaMovimentacao: s.ultimaMovimentacao,
      }
    })
    if (q.abaixoMinimo) linhas = linhas.filter((l) => l.abaixoMinimo)
    linhas.sort((a, b) => (a.produto?.nome ?? '').localeCompare(b.produto?.nome ?? '', 'pt-BR'))
    const totais = {
      itens: linhas.length,
      valorMedio: linhas.reduce((s, l) => s + l.valorMedio, 0),
      valorPeps: linhas.reduce((s, l) => s + l.valorPeps, 0),
      abaixoMinimo: linhas.filter((l) => l.abaixoMinimo).length,
    }
    const total = linhas.length
    return { total, page: q.page, limit: q.limit, totais, dados: linhas.slice((q.page - 1) * q.limit, q.page * q.limit) }
  }))

  app.put('/saldos/minimo', rota(async (req) => {
    const { empresaId } = getUser(req)
    const b = z.object({ localId: uuid, produtoId: uuid, estoqueMinimo: z.coerce.number().min(0).nullable() }).parse(req.body)
    await assertLocal(empresaId, b.localId)
    await assertProduto(empresaId, b.produtoId)
    return prisma.almoxSaldo.upsert({
      where: { empresaId_localId_produtoId: { empresaId, localId: b.localId, produtoId: b.produtoId } },
      create: { empresaId, localId: b.localId, produtoId: b.produtoId, estoqueMinimo: b.estoqueMinimo },
      update: { estoqueMinimo: b.estoqueMinimo },
    })
  }))

  // ── Histórico de movimentos ──────────────────────────────────────────────
  app.get('/movimentos', rota(async (req) => {
    const { empresaId } = getUser(req)
    const q = z
      .object({
        produtoId: uuid.optional(),
        localId: uuid.optional(),
        ordemProducaoId: uuid.optional(),
        requisicaoId: uuid.optional(),
        tipo: z.string().max(24).optional(),
        sentido: z.enum(['ENTRADA', 'SAIDA']).optional(),
        usuario: z.string().trim().max(80).optional(),
        busca: z.string().trim().max(80).optional(),
        dataInicio: z.string().optional(),
        dataFim: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query)
    const where: Prisma.AlmoxMovimentoWhereInput = { empresaId }
    if (q.produtoId) where.produtoId = q.produtoId
    if (q.localId) where.localId = q.localId
    if (q.ordemProducaoId) where.ordemProducaoId = q.ordemProducaoId
    if (q.requisicaoId) where.requisicaoId = q.requisicaoId
    if (q.tipo) where.tipo = q.tipo
    if (q.sentido) where.quantidade = q.sentido === 'ENTRADA' ? { gt: 0 } : { lt: 0 }
    if (q.usuario) where.usuarioNome = { contains: q.usuario, mode: 'insensitive' }
    if (q.dataInicio || q.dataFim) {
      where.criadoEm = {
        ...(q.dataInicio ? { gte: new Date(`${q.dataInicio}T00:00:00-03:00`) } : {}),
        ...(q.dataFim ? { lte: new Date(`${q.dataFim}T23:59:59.999-03:00`) } : {}),
      }
    }
    if (q.busca) {
      const num = Number(q.busca.replace(/\D/g, ''))
      const prods = await prisma.produto.findMany({
        where: { empresaId, OR: [{ codigo: { contains: q.busca, mode: 'insensitive' } }, { nome: { contains: q.busca, mode: 'insensitive' } }] },
        select: { id: true },
        take: 300,
      })
      where.OR = [
        { produtoId: { in: prods.map((p) => p.id) } },
        { documento: { contains: q.busca, mode: 'insensitive' } },
        { opReferencia: { contains: q.busca, mode: 'insensitive' } },
        { solicitanteNome: { contains: q.busca, mode: 'insensitive' } },
        ...(Number.isFinite(num) && num > 0 ? [{ numero: num }, { opNumero: num }] : []),
      ]
    }
    const [total, rows] = await Promise.all([
      prisma.almoxMovimento.count({ where }),
      prisma.almoxMovimento.findMany({ where, orderBy: { numero: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
    ])
    const maps = await mapasProdutoLocal(empresaId, rows.map((r) => r.produtoId), rows.map((r) => r.localId))
    return { total, page: q.page, limit: q.limit, dados: rows.map((r) => movOut(r, maps)) }
  }))

  // ── Lançamentos ──────────────────────────────────────────────────────────
  app.post('/movimentos/entrada', rota(async (req, reply) => {
    const user = getUser(req)
    const b = z
      .object({
        localId: uuid,
        produtoId: uuid,
        quantidade: qtd,
        tipo: z.enum(['ENTRADA_COMPRA', 'ENTRADA_DEVOLUCAO', 'SALDO_INICIAL']).default('ENTRADA_COMPRA'),
        custoUnitario: z.coerce.number().min(0).optional().nullable(),
        lote: textoOpc(60),
        validade: z.coerce.date().optional().nullable(),
        documento: textoOpc(60),
        fornecedorNome: textoOpc(200),
        ordemProducaoId: uuid.optional().nullable(),
        observacao: textoOpc(1000),
      })
      .parse(req.body)
    await assertLocal(user.empresaId, b.localId)
    await assertProduto(user.empresaId, b.produtoId)
    const op = b.ordemProducaoId ? await resolverOp(user.empresaId, b.ordemProducaoId) : null
    const cfg = await lerConfig(user.empresaId)
    const usuario = { id: user.id, nome: await nomeDoUsuario(user) }
    const r = await prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      return registrarMovimento(tx, { empresaId: user.empresaId, ...b, op, usuario, cfg })
    }, TX_OPCOES)
    return reply.status(201).send(r.movimento)
  }))

  app.post('/movimentos/saida', rota(async (req, reply) => {
    const user = getUser(req)
    const b = z
      .object({
        localId: uuid,
        produtoId: uuid,
        quantidade: qtd,
        motivo: z.enum(['CONSUMO', 'PERDA']).default('CONSUMO'),
        ordemProducaoId: uuid.optional().nullable(),
        setor: textoOpc(80),
        solicitanteNome: textoOpc(150),
        observacao: textoOpc(1000),
      })
      .parse(req.body)
    const cfg = await lerConfig(user.empresaId)
    if (b.motivo === 'CONSUMO' && cfg.exigeDestino && !b.ordemProducaoId && !b.setor) {
      return reply.status(400).send({ message: 'Informe a OP ou o setor de destino da saída' })
    }
    if (b.motivo === 'PERDA' && !b.observacao) {
      return reply.status(400).send({ message: 'Descreva o motivo da perda' })
    }
    await assertLocal(user.empresaId, b.localId)
    await assertProduto(user.empresaId, b.produtoId)
    const op = b.ordemProducaoId ? await resolverOp(user.empresaId, b.ordemProducaoId) : null
    const usuario = { id: user.id, nome: await nomeDoUsuario(user) }
    const tipo = b.motivo === 'PERDA' ? 'SAIDA_PERDA' : op ? 'SAIDA_OP' : 'SAIDA_SETOR'
    const r = await prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      return registrarMovimento(tx, {
        empresaId: user.empresaId,
        localId: b.localId,
        produtoId: b.produtoId,
        tipo,
        quantidade: b.quantidade,
        op,
        setor: b.setor,
        solicitanteNome: b.solicitanteNome,
        observacao: b.observacao,
        usuario,
        cfg,
      })
    }, TX_OPCOES)
    return reply.status(201).send(r.movimento)
  }))

  app.post('/movimentos/transferencia', rota(async (req, reply) => {
    const user = getUser(req)
    const b = z
      .object({ origemId: uuid, destinoId: uuid, produtoId: uuid, quantidade: qtd, observacao: textoOpc(1000) })
      .parse(req.body)
    await assertLocal(user.empresaId, b.origemId)
    await assertLocal(user.empresaId, b.destinoId)
    await assertProduto(user.empresaId, b.produtoId)
    const cfg = await lerConfig(user.empresaId)
    const usuario = { id: user.id, nome: await nomeDoUsuario(user) }
    const r = await prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      return transferir(tx, { empresaId: user.empresaId, ...b, usuario, cfg })
    }, TX_OPCOES)
    return reply.status(201).send(r)
  }))

  /** Ajuste de inventário: informa a contagem física; o sistema lança a diferença. */
  app.post('/movimentos/ajuste', rota(async (req, reply) => {
    const user = getUser(req)
    const b = z
      .object({ localId: uuid, produtoId: uuid, quantidadeContada: z.coerce.number().min(0), observacao: z.string().trim().min(5, 'Informe o motivo do ajuste').max(1000) })
      .parse(req.body)
    await assertLocal(user.empresaId, b.localId)
    await assertProduto(user.empresaId, b.produtoId)
    const cfg = await lerConfig(user.empresaId)
    const usuario = { id: user.id, nome: await nomeDoUsuario(user) }
    const r = await prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      const s = await tx.almoxSaldo.findUnique({
        where: { empresaId_localId_produtoId: { empresaId: user.empresaId, localId: b.localId, produtoId: b.produtoId } },
      })
      const atual = n(s?.quantidade)
      const dif = arred4(b.quantidadeContada - atual)
      if (dif === 0) throw new AlmoxError(409, 'A contagem informada é igual ao saldo atual: nada a ajustar')
      return registrarMovimento(tx, {
        empresaId: user.empresaId,
        localId: b.localId,
        produtoId: b.produtoId,
        tipo: dif > 0 ? 'ENTRADA_AJUSTE' : 'SAIDA_AJUSTE',
        quantidade: Math.abs(dif),
        observacao: `Inventário: contado ${b.quantidadeContada}, sistema ${atual}. ${b.observacao}`,
        usuario,
        cfg: { ...cfg, permiteSaldoNegativo: true },
      })
    }, TX_OPCOES)
    return reply.status(201).send(r.movimento)
  }))

  app.post('/movimentos/:id/estornar', rota(async (req) => {
    const user = getUser(req)
    const id = uuid.parse((req.params as { id: string }).id)
    const b = z.object({ motivo: z.string().trim().min(5, 'Informe o motivo do estorno').max(500) }).parse(req.body)
    const cfg = await lerConfig(user.empresaId)
    if (!podeAprovar(user.perfil, cfg) && user.perfil !== 'ADMIN') {
      throw new AlmoxError(403, 'Apenas aprovadores podem estornar movimentos')
    }
    const usuario = { id: user.id, nome: await nomeDoUsuario(user) }
    return prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      return estornarMovimento(tx, { empresaId: user.empresaId, movimentoId: id, usuario, motivo: b.motivo, cfg })
    }, TX_OPCOES)
  }))

  // ── Raio-X do item ───────────────────────────────────────────────────────
  app.get('/produtos/:id/raio-x', rota(async (req) => {
    const { empresaId } = getUser(req)
    const id = uuid.parse((req.params as { id: string }).id)
    const q = z.object({ localId: uuid.optional() }).parse(req.query)
    const produto = await assertProduto(empresaId, id)
    const whereLocal = q.localId ? { localId: q.localId } : {}
    const saldos = await prisma.almoxSaldo.findMany({ where: { empresaId, produtoId: id, ...whereLocal } })
    const maps = await mapasProdutoLocal(empresaId, [id], saldos.map((s) => s.localId))
    const camadas = await prisma.almoxCamada.findMany({
      where: { empresaId, produtoId: id, quantidadeRestante: { gt: 0 }, ...whereLocal },
      orderBy: { entradaEm: 'asc' },
    })
    const desde = new Date(Date.now() - 90 * 86400000)
    const hist = await prisma.almoxMovimento.findMany({
      where: { empresaId, produtoId: id, criadoEm: { gte: desde }, ...whereLocal },
      orderBy: { numero: 'asc' },
    })
    const consumo30 = hist
      .filter((m) => m.criadoEm >= new Date(Date.now() - 30 * 86400000) && n(m.quantidade) < 0 && !m.estornado && !m.tipo.startsWith('TRANSF') && m.tipo !== 'ESTORNO')
      .reduce((s, m) => s + Math.abs(n(m.quantidade)), 0)
    const total = saldos.reduce((s, x) => s + n(x.quantidade), 0)
    const reservado = saldos.reduce((s, x) => s + n(x.reservado), 0)
    const valorMedio = saldos.reduce((s, x) => s + n(x.valorTotal), 0)
    const valorPeps = camadas.reduce((s, c) => s + n(c.quantidadeRestante) * n(c.custoUnitario), 0)
    const ultimaEntrada = [...hist].reverse().find((m) => n(m.quantidade) > 0 && m.tipo !== 'ESTORNO' && !m.tipo.startsWith('TRANSF'))
    const porOp = new Map<string, { opNumero: number | null; opReferencia: string | null; quantidade: number; valor: number }>()
    for (const m of hist) {
      if (!m.ordemProducaoId || m.tipo === 'ESTORNO' || m.estornado || n(m.quantidade) >= 0) continue
      const x = porOp.get(m.ordemProducaoId) ?? { opNumero: m.opNumero, opReferencia: m.opReferencia, quantidade: 0, valor: 0 }
      x.quantidade += Math.abs(n(m.quantidade))
      x.valor += Math.abs(n(m.valorMedio))
      porOp.set(m.ordemProducaoId, x)
    }
    return {
      produto,
      resumo: {
        quantidade: total,
        reservado,
        disponivel: arred4(total - reservado),
        custoMedio: total > 0 ? valorMedio / total : 0,
        valorMedio,
        valorPeps,
        divergenciaMetodos: valorMedio > 0 ? (valorPeps - valorMedio) / valorMedio : 0,
        consumo30dias: consumo30,
        coberturaDias: coberturaDias(total, consumo30, 30),
        ultimaEntrada: ultimaEntrada
          ? { em: ultimaEntrada.criadoEm, quantidade: n(ultimaEntrada.quantidade), custo: n(ultimaEntrada.custoMedio), fornecedor: ultimaEntrada.fornecedorNome, documento: ultimaEntrada.documento }
          : null,
      },
      locais: saldos.map((s) => ({
        local: maps.locais.get(s.localId) ?? null,
        quantidade: n(s.quantidade),
        reservado: n(s.reservado),
        estoqueMinimo: s.estoqueMinimo == null ? null : n(s.estoqueMinimo),
      })),
      camadas: camadas.map((c) => ({
        id: c.id,
        entradaEm: c.entradaEm,
        restante: n(c.quantidadeRestante),
        inicial: n(c.quantidadeInicial),
        custo: n(c.custoUnitario),
        lote: c.lote,
        validade: c.validade,
      })),
      kardex: hist.map((m) => ({ numero: m.numero, em: m.criadoEm, tipo: m.tipo, quantidade: n(m.quantidade), saldoApos: n(m.saldoApos) })),
      porOp: [...porOp.entries()]
        .map(([ordemProducaoId, v]) => ({ ordemProducaoId, ...v }))
        .sort((a, b) => b.valor - a.valor)
        .slice(0, 8),
    }
  }))

  // ── Custo real por OP ────────────────────────────────────────────────────
  app.get('/ops/:id/consumo', rota(async (req) => {
    const { empresaId } = getUser(req)
    const id = uuid.parse((req.params as { id: string }).id)
    const op = await prisma.ordemProducao.findFirst({
      where: { id, empresaId },
      select: { id: true, numero: true, referenciaExterna: true, status: true, quantidade: true, observacoes: true },
    })
    if (!op) throw new AlmoxError(404, 'Ordem de produção não encontrada')
    const movs = await prisma.almoxMovimento.findMany({ where: { empresaId, ordemProducaoId: id }, orderBy: { numero: 'asc' } })
    const maps = await mapasProdutoLocal(empresaId, movs.map((m) => m.produtoId), movs.map((m) => m.localId))
    const porProduto = new Map<string, { quantidade: number; valorMedio: number; valorPeps: number }>()
    for (const m of movs) {
      // saída = consumo (+); entrada/estorno da OP abate. Soma com sinal invertido.
      const x = porProduto.get(m.produtoId) ?? { quantidade: 0, valorMedio: 0, valorPeps: 0 }
      x.quantidade -= n(m.quantidade)
      x.valorMedio -= n(m.valorMedio)
      x.valorPeps -= n(m.valorPeps)
      porProduto.set(m.produtoId, x)
    }
    const itens = [...porProduto.entries()]
      .map(([produtoId, v]) => ({ produto: maps.produtos.get(produtoId) ?? null, ...v }))
      .filter((i) => Math.abs(i.quantidade) > 0 || Math.abs(i.valorMedio) > 0)
      .sort((a, b) => b.valorMedio - a.valorMedio)
    const requisicoes = await prisma.almoxRequisicao.findMany({
      where: { empresaId, ordemProducaoId: id },
      orderBy: { numero: 'desc' },
      select: { id: true, numero: true, status: true, solicitanteNome: true, criadoEm: true, valorEstimado: true },
    })
    return {
      op: { id: op.id, numero: op.numero, referencia: op.referenciaExterna, status: op.status, quantidade: n(op.quantidade), cliente: tagObs(op.observacoes, 'Cliente'), produto: tagObs(op.observacoes, 'Produto') },
      totais: {
        valorMedio: itens.reduce((s, i) => s + i.valorMedio, 0),
        valorPeps: itens.reduce((s, i) => s + i.valorPeps, 0),
        custoPorUnidade: n(op.quantidade) > 0 ? itens.reduce((s, i) => s + i.valorMedio, 0) / n(op.quantidade) : null,
      },
      itens,
      requisicoes: requisicoes.map((r) => ({ ...r, valorEstimado: n(r.valorEstimado) })),
      movimentos: movs.map((m) => movOut(m, maps)),
    }
  }))

  // ── Requisições ──────────────────────────────────────────────────────────
  const itemReqSchema = z.object({
    produtoId: uuid,
    localId: uuid,
    quantidade: qtd,
    observacao: textoOpc(300),
  })

  app.post('/requisicoes', rota(async (req, reply) => {
    const user = getUser(req)
    const b = z
      .object({
        ordemProducaoId: uuid.optional().nullable(),
        centroProducaoId: uuid.optional().nullable(),
        setor: textoOpc(80),
        prioridade: z.enum(['BAIXA', 'NORMAL', 'ALTA', 'URGENTE']).default('NORMAL'),
        necessarioEm: z.coerce.date().optional().nullable(),
        justificativa: textoOpc(1000),
        itens: z.array(itemReqSchema).min(1, 'Inclua ao menos um item').max(100),
      })
      .parse(req.body)
    const cfg = await lerConfig(user.empresaId)
    if (cfg.exigeDestino && !b.ordemProducaoId && !b.setor && !b.centroProducaoId) {
      return reply.status(400).send({ message: 'Informe a OP, o centro ou o setor que vai usar o material' })
    }
    const op = b.ordemProducaoId ? await resolverOp(user.empresaId, b.ordemProducaoId) : null
    const centro = b.centroProducaoId
      ? await prisma.centroProducao.findFirst({ where: { id: b.centroProducaoId, empresaId: user.empresaId }, select: { id: true, codigo: true, descricao: true } })
      : null
    if (b.centroProducaoId && !centro) return reply.status(404).send({ message: 'Centro de produção não encontrado' })
    const nome = await nomeDoUsuario(user)

    const criada = await prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      const locais = new Set<string>()
      for (const i of b.itens) {
        if (!locais.has(i.localId)) {
          await assertLocal(user.empresaId, i.localId, tx)
          locais.add(i.localId)
        }
        await assertProduto(user.empresaId, i.produtoId, tx)
      }
      const itensCalc = []
      for (const i of b.itens) {
        const s = await tx.almoxSaldo.findUnique({
          where: { empresaId_localId_produtoId: { empresaId: user.empresaId, localId: i.localId, produtoId: i.produtoId } },
        })
        itensCalc.push({ ...i, valor: arred4(i.quantidade * n(s?.custoMedio)) })
      }
      const decisao = exigeAprovacao(cfg.aprovacao, itensCalc.map((i) => ({ quantidade: i.quantidade, valor: i.valor })))
      const numero = await proximoNumero(tx, 'almox_requisicao', user.empresaId)
      const agora = new Date()
      const r = await tx.almoxRequisicao.create({
        data: {
          empresaId: user.empresaId,
          numero,
          status: decisao.exige ? 'AGUARDANDO_APROVACAO' : 'APROVADA',
          prioridade: b.prioridade,
          setor: b.setor,
          solicitanteId: user.id,
          solicitanteNome: nome,
          ordemProducaoId: op?.id ?? null,
          opNumero: op?.numero ?? null,
          opReferencia: op?.referencia ?? null,
          centroProducaoId: centro?.id ?? null,
          centroNome: centro ? `${centro.codigo} - ${centro.descricao}` : null,
          necessarioEm: b.necessarioEm ?? null,
          justificativa: b.justificativa,
          exigeAprovacao: decisao.exige,
          motivoExigencia: decisao.motivo,
          valorEstimado: arred4(itensCalc.reduce((s, i) => s + i.valor, 0)),
          ...(decisao.exige ? {} : { decididoPorNome: 'Aprovação automática (regra)', decididoEm: agora }),
          itens: {
            create: itensCalc.map((i) => ({
              produtoId: i.produtoId,
              localId: i.localId,
              quantidadeSolicitada: i.quantidade,
              quantidadeAprovada: decisao.exige ? null : i.quantidade,
              valorEstimado: i.valor,
              observacao: i.observacao,
            })),
          },
        },
        include: { itens: true },
      })
      if (!decisao.exige) {
        for (const i of r.itens) await ajustarReserva(tx, user.empresaId, i.localId, i.produtoId, n(i.quantidadeAprovada))
      }
      return r
    }, TX_OPCOES)
    return reply.status(201).send({ id: criada.id, numero: criada.numero, status: criada.status, exigeAprovacao: criada.exigeAprovacao, motivoExigencia: criada.motivoExigencia })
  }))

  app.get('/requisicoes', rota(async (req) => {
    const user = getUser(req)
    const q = z
      .object({
        status: z.string().max(24).optional(),
        ordemProducaoId: uuid.optional(),
        minhas: z.coerce.boolean().optional(),
        busca: z.string().trim().max(60).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(30),
      })
      .parse(req.query)
    const where: Prisma.AlmoxRequisicaoWhereInput = { empresaId: user.empresaId }
    if (q.status) where.status = { in: q.status.split(',') }
    if (q.ordemProducaoId) where.ordemProducaoId = q.ordemProducaoId
    if (q.minhas) where.solicitanteId = user.id
    if (q.busca) {
      const num = Number(q.busca.replace(/\D/g, ''))
      where.OR = [
        { solicitanteNome: { contains: q.busca, mode: 'insensitive' } },
        { opReferencia: { contains: q.busca, mode: 'insensitive' } },
        { setor: { contains: q.busca, mode: 'insensitive' } },
        ...(Number.isFinite(num) && num > 0 ? [{ numero: num }, { opNumero: num }] : []),
      ]
    }
    const [total, rows] = await Promise.all([
      prisma.almoxRequisicao.count({ where }),
      prisma.almoxRequisicao.findMany({
        where,
        orderBy: { numero: 'desc' },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        include: { _count: { select: { itens: true } } },
      }),
    ])
    return {
      total,
      page: q.page,
      limit: q.limit,
      dados: rows.map((r) => ({
        id: r.id,
        numero: r.numero,
        status: r.status,
        prioridade: r.prioridade,
        solicitanteNome: r.solicitanteNome,
        setor: r.setor,
        opNumero: r.opNumero,
        opReferencia: r.opReferencia,
        ordemProducaoId: r.ordemProducaoId,
        centroNome: r.centroNome,
        necessarioEm: r.necessarioEm,
        valorEstimado: n(r.valorEstimado),
        exigeAprovacao: r.exigeAprovacao,
        itens: r._count.itens,
        criadoEm: r.criadoEm,
        atrasada: !!r.necessarioEm && r.necessarioEm < new Date() && ['APROVADA', 'PARCIAL', 'AGUARDANDO_APROVACAO'].includes(r.status),
      })),
    }
  }))

  async function carregarRequisicao(empresaId: string, id: string) {
    const r = await prisma.almoxRequisicao.findFirst({ where: { id, empresaId }, include: { itens: true } })
    if (!r) throw new AlmoxError(404, 'Requisição não encontrada')
    return r
  }

  app.get('/requisicoes/:id', rota(async (req) => {
    const { empresaId } = getUser(req)
    const id = uuid.parse((req.params as { id: string }).id)
    const r = await carregarRequisicao(empresaId, id)
    const maps = await mapasProdutoLocal(empresaId, r.itens.map((i) => i.produtoId), r.itens.map((i) => i.localId))
    const saldos = await prisma.almoxSaldo.findMany({ where: { empresaId, produtoId: { in: r.itens.map((i) => i.produtoId) } } })
    const movs = await prisma.almoxMovimento.findMany({ where: { empresaId, requisicaoId: id }, orderBy: { numero: 'asc' } })
    const mapsMov = await mapasProdutoLocal(empresaId, movs.map((m) => m.produtoId), movs.map((m) => m.localId))
    return {
      ...r,
      valorEstimado: n(r.valorEstimado),
      itens: r.itens.map((i) => {
        const s = saldos.find((x) => x.localId === i.localId && x.produtoId === i.produtoId)
        return {
          id: i.id,
          produto: maps.produtos.get(i.produtoId) ?? null,
          local: maps.locais.get(i.localId) ?? null,
          quantidadeSolicitada: n(i.quantidadeSolicitada),
          quantidadeAprovada: i.quantidadeAprovada == null ? null : n(i.quantidadeAprovada),
          quantidadeAtendida: n(i.quantidadeAtendida),
          valorEstimado: n(i.valorEstimado),
          observacao: i.observacao,
          saldoLocal: n(s?.quantidade),
          disponivelLocal: arred4(n(s?.quantidade) - n(s?.reservado)),
        }
      }),
      movimentos: movs.map((m) => movOut(m, mapsMov)),
    }
  }))

  app.post('/requisicoes/:id/aprovar', rota(async (req) => {
    const user = getUser(req)
    const id = uuid.parse((req.params as { id: string }).id)
    const b = z
      .object({
        itens: z.array(z.object({ id: uuid, quantidadeAprovada: z.coerce.number().min(0) })).optional(),
        motivo: textoOpc(500),
      })
      .parse(req.body ?? {})
    const cfg = await lerConfig(user.empresaId)
    if (!podeAprovar(user.perfil, cfg)) throw new AlmoxError(403, 'Seu perfil não pode aprovar requisições')
    const nome = await nomeDoUsuario(user)
    return prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      const r = await tx.almoxRequisicao.findFirst({ where: { id, empresaId: user.empresaId }, include: { itens: true } })
      if (!r) throw new AlmoxError(404, 'Requisição não encontrada')
      if (r.status !== 'AGUARDANDO_APROVACAO') throw new AlmoxError(409, 'Esta requisição não está aguardando aprovação')
      if (r.solicitanteId === user.id && user.perfil !== 'ADMIN' && user.perfil !== 'SUPER_ADMIN') {
        throw new AlmoxError(403, 'Quem solicitou não pode aprovar a própria requisição')
      }
      const ajuste = new Map((b.itens ?? []).map((i) => [i.id, i.quantidadeAprovada]))
      let algum = false
      for (const i of r.itens) {
        const aprov = Math.min(ajuste.get(i.id) ?? n(i.quantidadeSolicitada), n(i.quantidadeSolicitada))
        if (aprov > 0) algum = true
        await tx.almoxRequisicaoItem.update({ where: { id: i.id }, data: { quantidadeAprovada: aprov } })
        if (aprov > 0) await ajustarReserva(tx, user.empresaId, i.localId, i.produtoId, aprov)
      }
      if (!algum) throw new AlmoxError(400, 'Aprove ao menos um item ou rejeite a requisição')
      await tx.almoxRequisicao.update({
        where: { id },
        data: { status: 'APROVADA', decididoPorId: user.id, decididoPorNome: nome, decididoEm: new Date(), motivoDecisao: b.motivo },
      })
      return { id, status: 'APROVADA' }
    }, TX_OPCOES)
  }))

  app.post('/requisicoes/:id/rejeitar', rota(async (req) => {
    const user = getUser(req)
    const id = uuid.parse((req.params as { id: string }).id)
    const b = z.object({ motivo: z.string().trim().min(5, 'Informe o motivo da rejeição').max(500) }).parse(req.body)
    const cfg = await lerConfig(user.empresaId)
    if (!podeAprovar(user.perfil, cfg)) throw new AlmoxError(403, 'Seu perfil não pode rejeitar requisições')
    const r = await carregarRequisicao(user.empresaId, id)
    if (r.status !== 'AGUARDANDO_APROVACAO') throw new AlmoxError(409, 'Esta requisição não está aguardando aprovação')
    const nome = await nomeDoUsuario(user)
    await prisma.almoxRequisicao.update({
      where: { id },
      data: { status: 'REJEITADA', decididoPorId: user.id, decididoPorNome: nome, decididoEm: new Date(), motivoDecisao: b.motivo },
    })
    return { id, status: 'REJEITADA' }
  }))

  /** Libera as reservas restantes e fecha a requisição (cancelar antes de atender, ou encerrar parcial). */
  async function fecharRequisicao(user: U, id: string, statusFinal: 'CANCELADA' | 'ATENDIDA', motivo: string | null) {
    const nome = await nomeDoUsuario(user)
    return prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      const r = await tx.almoxRequisicao.findFirst({ where: { id, empresaId: user.empresaId }, include: { itens: true } })
      if (!r) throw new AlmoxError(404, 'Requisição não encontrada')
      const abertas = ['PENDENTE', 'AGUARDANDO_APROVACAO', 'APROVADA', 'PARCIAL']
      if (!abertas.includes(r.status)) throw new AlmoxError(409, `Requisição já está ${r.status.toLowerCase()}`)
      const cfg = await lerConfig(user.empresaId, tx)
      if (r.solicitanteId !== user.id && !podeAprovar(user.perfil, cfg) && user.perfil !== 'ADMIN') {
        throw new AlmoxError(403, 'Apenas quem solicitou ou um aprovador pode fazer isso')
      }
      if (statusFinal === 'CANCELADA' && r.itens.some((i) => n(i.quantidadeAtendida) > 0)) {
        throw new AlmoxError(409, 'Já houve atendimento: use "Encerrar" para liberar o restante')
      }
      if (r.status === 'APROVADA' || r.status === 'PARCIAL') {
        for (const i of r.itens) {
          const resto = n(i.quantidadeAprovada) - n(i.quantidadeAtendida)
          if (resto > 0) await ajustarReserva(tx, user.empresaId, i.localId, i.produtoId, -resto)
        }
      }
      await tx.almoxRequisicao.update({
        where: { id },
        data: {
          status: statusFinal,
          ...(statusFinal === 'CANCELADA' ? { motivoDecisao: motivo ?? 'Cancelada', decididoPorId: user.id, decididoPorNome: nome, decididoEm: new Date() } : {}),
        },
      })
      return { id, status: statusFinal }
    }, TX_OPCOES)
  }

  app.post('/requisicoes/:id/cancelar', rota(async (req) => {
    const id = uuid.parse((req.params as { id: string }).id)
    const b = z.object({ motivo: textoOpc(500) }).parse(req.body ?? {})
    return fecharRequisicao(getUser(req), id, 'CANCELADA', b.motivo ?? null)
  }))

  app.post('/requisicoes/:id/encerrar', rota(async (req) => {
    const id = uuid.parse((req.params as { id: string }).id)
    return fecharRequisicao(getUser(req), id, 'ATENDIDA', null)
  }))

  /** Atendimento (baixa do estoque). Aceita atendimento parcial por item. */
  app.post('/requisicoes/:id/atender', rota(async (req) => {
    const user = getUser(req)
    const id = uuid.parse((req.params as { id: string }).id)
    const b = z
      .object({ itens: z.array(z.object({ id: uuid, quantidade: z.coerce.number().min(0) })).optional(), observacao: textoOpc(500) })
      .parse(req.body ?? {})
    const cfg = await lerConfig(user.empresaId)
    const usuario = { id: user.id, nome: await nomeDoUsuario(user) }
    return prisma.$transaction(async (tx) => {
      await travarEmpresa(tx, user.empresaId)
      const r = await tx.almoxRequisicao.findFirst({ where: { id, empresaId: user.empresaId }, include: { itens: true } })
      if (!r) throw new AlmoxError(404, 'Requisição não encontrada')
      if (r.status !== 'APROVADA' && r.status !== 'PARCIAL') {
        throw new AlmoxError(409, r.status === 'AGUARDANDO_APROVACAO' ? 'A requisição ainda aguarda aprovação' : 'Esta requisição não está disponível para atendimento')
      }
      const op = r.ordemProducaoId ? await resolverOp(user.empresaId, r.ordemProducaoId, tx) : null
      const pedido = new Map((b.itens ?? []).map((i) => [i.id, i.quantidade]))
      let baixou = 0
      for (const i of r.itens) {
        const restante = arred4(n(i.quantidadeAprovada) - n(i.quantidadeAtendida))
        if (restante <= 0) continue
        const q = pedido.size ? Math.min(pedido.get(i.id) ?? 0, restante) : restante
        if (q <= 0) continue
        await registrarMovimento(tx, {
          empresaId: user.empresaId,
          localId: i.localId,
          produtoId: i.produtoId,
          tipo: op ? 'SAIDA_OP' : 'SAIDA_REQUISICAO',
          quantidade: q,
          op,
          requisicaoId: r.id,
          setor: r.setor ?? r.centroNome,
          solicitanteNome: r.solicitanteNome,
          observacao: b.observacao ?? `Requisição #${r.numero}`,
          consomeReserva: q,
          usuario,
          cfg,
        })
        await tx.almoxRequisicaoItem.update({ where: { id: i.id }, data: { quantidadeAtendida: { increment: q } } })
        baixou++
      }
      if (!baixou) throw new AlmoxError(400, 'Nenhuma quantidade a atender')
      const atualizados = await tx.almoxRequisicaoItem.findMany({ where: { requisicaoId: id } })
      const completo = atualizados.every((i) => n(i.quantidadeAtendida) + 1e-9 >= n(i.quantidadeAprovada))
      await tx.almoxRequisicao.update({
        where: { id },
        data: { status: completo ? 'ATENDIDA' : 'PARCIAL', atendidoPorId: user.id, atendidoPorNome: usuario.nome, atendidoEm: new Date() },
      })
      return { id, status: completo ? 'ATENDIDA' : 'PARCIAL' }
    }, TX_OPCOES)
  }))

  // ── Painel ───────────────────────────────────────────────────────────────
  app.get('/dashboard', rota(async (req) => {
    const { empresaId } = getUser(req)
    const desde30 = new Date(Date.now() - 30 * 86400000)
    const saldos = await prisma.almoxSaldo.findMany({ where: { empresaId, OR: [{ quantidade: { not: 0 } }, { estoqueMinimo: { not: null } }] } })
    const valorEstoque = saldos.reduce((s, x) => s + n(x.valorTotal), 0)
    const abaixo = saldos.filter((s) => s.estoqueMinimo != null && n(s.quantidade) < n(s.estoqueMinimo))
    const serie = await prisma.$queryRawUnsafe<{ dia: string; entradas: unknown; saidas: unknown; movs: unknown }[]>(
      `SELECT to_char(date_trunc('day', criado_em - interval '3 hours'), 'YYYY-MM-DD') AS dia,
              SUM(CASE WHEN quantidade > 0 THEN valor_medio ELSE 0 END) AS entradas,
              SUM(CASE WHEN quantidade < 0 THEN -valor_medio ELSE 0 END) AS saidas,
              COUNT(*) AS movs
         FROM almox_movimento
        WHERE empresa_id = $1 AND criado_em >= $2 AND tipo NOT IN ('ESTORNO','TRANSF_SAIDA','TRANSF_ENTRADA') AND estornado = false
        GROUP BY 1 ORDER BY 1`,
      empresaId,
      desde30,
    )
    const topOps = await prisma.$queryRawUnsafe<{ ordem_producao_id: string; op_numero: number | null; op_referencia: string | null; valor: unknown }[]>(
      `SELECT ordem_producao_id, MAX(op_numero) AS op_numero, MAX(op_referencia) AS op_referencia, -SUM(valor_medio) AS valor
         FROM almox_movimento
        WHERE empresa_id = $1 AND ordem_producao_id IS NOT NULL AND criado_em >= $2
        GROUP BY ordem_producao_id HAVING -SUM(valor_medio) > 0 ORDER BY 4 DESC LIMIT 6`,
      empresaId,
      desde30,
    )
    const [aguardando, aAtender, atrasadas, movHoje, recentes] = await Promise.all([
      prisma.almoxRequisicao.count({ where: { empresaId, status: 'AGUARDANDO_APROVACAO' } }),
      prisma.almoxRequisicao.count({ where: { empresaId, status: { in: ['APROVADA', 'PARCIAL'] } } }),
      prisma.almoxRequisicao.count({ where: { empresaId, status: { in: ['AGUARDANDO_APROVACAO', 'APROVADA', 'PARCIAL'] }, necessarioEm: { lt: new Date() } } }),
      prisma.almoxMovimento.count({ where: { empresaId, criadoEm: { gte: new Date(new Date().setHours(0, 0, 0, 0)) } } }),
      prisma.almoxMovimento.findMany({ where: { empresaId }, orderBy: { numero: 'desc' }, take: 10 }),
    ])
    const maps = await mapasProdutoLocal(
      empresaId,
      [...recentes.map((r) => r.produtoId), ...abaixo.slice(0, 8).map((a) => a.produtoId)],
      [...recentes.map((r) => r.localId), ...abaixo.slice(0, 8).map((a) => a.localId)],
    )
    return {
      cards: {
        valorEstoque,
        itensComSaldo: saldos.filter((s) => n(s.quantidade) > 0).length,
        abaixoMinimo: abaixo.length,
        reqAguardandoAprovacao: aguardando,
        reqAAtender: aAtender,
        reqAtrasadas: atrasadas,
        movimentosHoje: movHoje,
      },
      serie: serie.map((s) => ({ dia: s.dia, entradas: n(s.entradas), saidas: n(s.saidas), movimentos: Number(s.movs) })),
      topOps: topOps.map((o) => ({ ordemProducaoId: o.ordem_producao_id, opNumero: o.op_numero, opReferencia: o.op_referencia, valor: n(o.valor) })),
      alertas: abaixo.slice(0, 8).map((a) => ({
        produto: maps.produtos.get(a.produtoId) ?? null,
        local: maps.locais.get(a.localId) ?? null,
        quantidade: n(a.quantidade),
        estoqueMinimo: n(a.estoqueMinimo),
      })),
      recentes: recentes.map((m) => movOut(m, maps)),
    }
  }))
}
