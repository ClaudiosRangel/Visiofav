import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { calcularComposicao, diasParaVencer } from './palete-composicao'
import { comCubagemPalete } from '../estrutura/cubagem-palete'
import { indexarOps, referenciaDoLote, MOTIVO_DEMONSTRACAO_3D } from './op-do-lote'

/**
 * Mapa 3D do depósito.
 * Isolamento: TODAS as queries filtram por user.empresaId explicitamente
 * (o prismaScoped não isola SUPER_ADMIN — ver steering ATENCAO-pontos-verificar).
 */

const LayoutSchema = z.object({
  /** Largura do corredor entre as duas fileiras de uma rua (m). */
  larguraCorredorM: z.number().min(1).max(12).default(3.2),
  /** Distância entre ruas (fundo a fundo das fileiras) (m). */
  espacoEntreRuasM: z.number().min(0).max(20).default(1.5),
  /** Largura de uma baia (prédio) quando a estrutura não informa (m). */
  larguraBaiaM: z.number().min(0.8).max(6).default(2.7),
  /** Profundidade da fileira quando a estrutura não informa (m). */
  profundidadeM: z.number().min(0.6).max(3).default(1.1),
  /** Altura entre níveis quando a estrutura não informa (m). */
  alturaNivelM: z.number().min(0.6).max(4).default(1.8),
  /** Altura livre do primeiro nível (nível 0/1 no chão). */
  margemGalpaoM: z.number().min(0).max(30).default(4),
  alturaGalpaoM: z.number().min(3).max(40).default(12),
})
export type LayoutDeposito3D = z.infer<typeof LayoutSchema>

const chaveLayout = (depositoId: string) => `wms.layout3d.${depositoId}`

function lerLayout(valor: string | null | undefined): LayoutDeposito3D {
  try {
    return LayoutSchema.parse(valor ? JSON.parse(valor) : {})
  } catch {
    return LayoutSchema.parse({})
  }
}

const n = (v: unknown): number | null => (v == null ? null : Number(v))

export async function mapa3dRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  app.get('/depositos', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const data = await prisma.deposito.findMany({
      where: { OR: [{ empresaId: user.empresaId }, { empresaId: null }], status: true },
      select: { id: true, descricao: true },
      orderBy: { descricao: 'asc' },
    })
    return reply.send({ data })
  })

  app.get('/layout', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { depositoId } = z.object({ depositoId: z.string().uuid() }).parse(request.query)
    const p = await prisma.parametro.findUnique({
      where: { empresaId_chave: { empresaId: user.empresaId, chave: chaveLayout(depositoId) } },
    })
    return reply.send({ data: lerLayout(p?.valor) })
  })

  app.put('/layout', async (request, reply) => {
    const user = request.user as { empresaId: string; perfil?: string }
    const { depositoId } = z.object({ depositoId: z.string().uuid() }).parse(request.query)
    const body = LayoutSchema.parse(request.body ?? {})
    const dep = await prisma.deposito.findFirst({
      where: { id: depositoId, OR: [{ empresaId: user.empresaId }, { empresaId: null }] },
      select: { id: true },
    })
    if (!dep) return reply.status(404).send({ message: 'Depósito não encontrado' })
    const chave = chaveLayout(depositoId)
    await prisma.parametro.upsert({
      where: { empresaId_chave: { empresaId: user.empresaId, chave } },
      update: { valor: JSON.stringify(body) },
      create: { empresaId: user.empresaId, chave, valor: JSON.stringify(body) },
    })
    return reply.send({ data: body })
  })

  app.get('/dados', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { depositoId } = z.object({ depositoId: z.string().uuid() }).parse(request.query)
    const empresaFiltro = { OR: [{ empresaId: user.empresaId }, { empresaId: null }] }

    const deposito = await prisma.deposito.findFirst({
      where: { id: depositoId, ...empresaFiltro },
      select: { id: true, descricao: true },
    })
    if (!deposito) return reply.status(404).send({ message: 'Depósito não encontrado' })

    const [enderecos, param, capacidades] = await Promise.all([
      prisma.endereco.findMany({
        where: { depositoId, status: true, ...empresaFiltro },
        take: 30000,
        select: {
          id: true, enderecoCompleto: true, codigoRua: true, codigoPredio: true,
          codigoNivel: true, codigoApto: true, tipo: true, areaArmazenagem: true,
          bloqueado: true, motivoBloqueio: true, quarentena: true, inventarioAtivo: true,
          estruturaId: true, estrategia: true, tipoEndereco: true,
          zona: { select: { descricao: true } },
          estrutura: {
            select: {
              descricao: true, tipo: true, largura: true, altura: true, comprimento: true, capacidade: true, cubagem: true,
              paletesPorPosicao: true, capacidadePaleteKg: true, cubagemPaleteModo: true, cubagemPaleteManual: true,
            },
          },
        },
      }),
      prisma.parametro.findUnique({
        where: { empresaId_chave: { empresaId: user.empresaId, chave: chaveLayout(depositoId) } },
      }),
      prisma.capacidadeNivel.findMany({
        where: { empresaId: user.empresaId, status: true },
        select: { estruturaId: true, codigoNivel: true, pesoMaximo: true, paletesMaximo: true },
      }),
    ])

    const ids = enderecos.map((e) => e.id)
    const saldos = ids.length
      ? await prisma.saldoEndereco.findMany({
          where: { enderecoId: { in: ids }, quantidade: { gt: 0 }, ...empresaFiltro },
          select: {
            enderecoId: true, produtoId: true, quantidade: true, lote: true, validade: true,
            bloqueado: true, motivoBloqueioLote: true, atualizadoEm: true,
            produto: { select: { codigo: true, nome: true, unidade: true } },
          },
        })
      : []

    const produtoIds = [...new Set(saldos.map((s) => s.produtoId))]
    const skus = produtoIds.length
      ? await prisma.sku.findMany({
          where: { produtoId: { in: produtoIds }, status: true, ...empresaFiltro },
          orderBy: { sequencia: 'asc' },
          select: {
            produtoId: true, qtdEmbalagem: true, lastro: true, camada: true, largura: true,
            altura: true, comprimento: true, pesoBruto: true, pesoPalete: true, tipoPalete: true,
            unidade: true, descricao: true, codigoBarra: true,
          },
        })
      : []
    // Um SKU por produto, pelo mais completo para paletizar:
    // 2 = lastro + camada + dimensões da caixa; 1 = só lastro + camada; 0 = resto. Empate: menor sequência.
    const nota = (s: (typeof skus)[number]) =>
      s.lastro && s.camada ? (s.largura && s.altura && s.comprimento ? 2 : 1) : 0
    const skuPorProduto = new Map<string, (typeof skus)[number]>()
    for (const s of skus) {
      const atual = skuPorProduto.get(s.produtoId)
      if (!atual || nota(s) > nota(atual)) skuPorProduto.set(s.produtoId, s)
    }

    // OP de origem de cada saldo (pelo lote). select explícito: nunca trazer pdfData.
    const lotes = [...new Set(saldos.map((s) => s.lote).filter((l): l is string => !!l))]
    const refs = [...new Set(lotes.map(referenciaDoLote).filter((r): r is string => !!r))]
    const numerosRef = refs.map((r) => Number(r)).filter((x) => Number.isInteger(x))
    const ops = lotes.length
      ? await prisma.ordemProducao.findMany({
          where: {
            empresaId: user.empresaId,
            OR: [
              { lote: { in: lotes } },
              ...(refs.length ? [{ referenciaExterna: { in: refs } }] : []),
              ...(numerosRef.length ? [{ numero: { in: numerosRef } }] : []),
            ],
          },
          select: {
            id: true, numero: true, referenciaExterna: true, lote: true, observacoes: true, clienteId: true,
            status: true, quantidade: true, dataEntregaPrevista: true,
          },
        })
      : []
    const clienteIds = [...new Set(ops.map((o) => o.clienteId).filter((c): c is string => !!c))]
    const clientes = clienteIds.length
      ? await prisma.cliente.findMany({
          where: { id: { in: clienteIds }, empresaId: user.empresaId },
          select: { id: true, razaoSocial: true, nomeFantasia: true },
        })
      : []
    const nomeCliente = new Map(clientes.map((c) => [c.id, c.nomeFantasia || c.razaoSocial]))
    const opDoLote = indexarOps(ops.map((o) => ({
      id: o.id, numero: o.numero, referenciaExterna: o.referenciaExterna, lote: o.lote, observacoes: o.observacoes,
      clienteNome: o.clienteId ? nomeCliente.get(o.clienteId) ?? null : null,
      status: o.status, quantidade: Number(o.quantidade), dataEntregaPrevista: o.dataEntregaPrevista,
    })))

    const capPorChave = new Map(capacidades.map((c) => [`${c.estruturaId}|${c.codigoNivel}`, c]))
    const agora = new Date()
    const saldosPorEndereco = new Map<string, any[]>()
    for (const s of saldos) {
      const sku = skuPorProduto.get(s.produtoId) ?? null
      const comp = calcularComposicao(Number(s.quantidade), sku && {
        qtdEmbalagem: n(sku.qtdEmbalagem), lastro: n(sku.lastro), camada: n(sku.camada),
        larguraCm: n(sku.largura), alturaCm: n(sku.altura), comprimentoCm: n(sku.comprimento),
        pesoBrutoKg: n(sku.pesoBruto), pesoPaleteKg: n(sku.pesoPalete), tipoPalete: sku.tipoPalete,
      })
      const item = {
        produtoId: s.produtoId,
        codigo: s.produto.codigo,
        nome: s.produto.nome,
        unidade: s.produto.unidade,
        quantidade: Number(s.quantidade),
        lote: s.lote,
        validade: s.validade,
        diasParaVencer: diasParaVencer(s.validade, agora),
        recebidoEm: s.atualizadoEm,
        idadeDias: Math.max(0, Math.floor((agora.getTime() - s.atualizadoEm.getTime()) / 86_400_000)),
        // Saldos de demonstração ficam bloqueados no banco (para o PCP/estoque não os contarem),
        // mas no 3D aparecem como carga normal, marcados como demonstração.
        bloqueado: s.bloqueado && s.motivoBloqueioLote !== MOTIVO_DEMONSTRACAO_3D,
        motivoBloqueio: s.motivoBloqueioLote === MOTIVO_DEMONSTRACAO_3D ? null : s.motivoBloqueioLote,
        demonstracao: s.motivoBloqueioLote === MOTIVO_DEMONSTRACAO_3D,
        op: opDoLote(s.lote),
        sku: sku && { descricao: sku.descricao, codigoBarra: sku.codigoBarra, unidade: sku.unidade, tipoPalete: sku.tipoPalete },
        composicao: comp,
      }
      const lista = saldosPorEndereco.get(s.enderecoId) ?? []
      lista.push(item)
      saldosPorEndereco.set(s.enderecoId, lista)
    }

    const data = enderecos.map((e) => {
      const nivel = e.codigoNivel ?? ''
      const cap = e.estruturaId ? capPorChave.get(`${e.estruturaId}|${nivel}`) : undefined
      return {
        id: e.id,
        codigo: e.enderecoCompleto,
        rua: e.codigoRua, predio: e.codigoPredio, nivel: e.codigoNivel, apto: e.codigoApto,
        tipo: e.tipo,
        estrategia: e.estrategia,
        tipoEndereco: e.tipoEndereco,
        area: e.areaArmazenagem,
        zona: e.zona?.descricao ?? null,
        bloqueado: e.bloqueado, motivoBloqueio: e.motivoBloqueio,
        quarentena: e.quarentena, inventarioAtivo: e.inventarioAtivo,
        estrutura: e.estrutura && {
          descricao: e.estrutura.descricao, tipo: e.estrutura.tipo,
          largura: n(e.estrutura.largura), altura: n(e.estrutura.altura),
          comprimento: n(e.estrutura.comprimento), capacidadeKg: n(e.estrutura.capacidade),
          paletesPorPosicao: e.estrutura.paletesPorPosicao,
          capacidadePaleteKg: n(e.estrutura.capacidadePaleteKg),
          cubagemPalete: comCubagemPalete(e.estrutura).cubagemPalete,
        },
        capacidadeNivel: cap ? { pesoMaximoKg: n(cap.pesoMaximo), paletesMaximo: cap.paletesMaximo } : null,
        saldos: saldosPorEndereco.get(e.id) ?? [],
      }
    })

    return reply.send({
      deposito,
      layout: lerLayout(param?.valor),
      total: data.length,
      truncado: enderecos.length >= 30000,
      geradoEm: agora,
      data,
    })
  })
}
