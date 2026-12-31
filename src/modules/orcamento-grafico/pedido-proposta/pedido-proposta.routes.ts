/**
 * Rotas do Pedido/Proposta (RFQ) — spec comercial-pedido-proposta.
 * Prefixo /api/orcamento-grafico (registrado no server.ts). authenticate +
 * isolamento por empresaId EXPLÍCITO em toda rota.
 */
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../../middleware/authenticate'
import { guardaSetorPedido } from '../fluxo-operacao/fluxo-guard'
import { exigirSetorPodeAgir } from '../fluxo-operacao/fluxo-pedido.service'
import { FluxoOperacaoError } from '../fluxo-operacao/fluxo-operacao.motor'
import { prisma } from '../../../lib/prisma'
import {
  criarPedidoProposta,
  atualizarPedidoProposta,
  obterPedidoProposta,
  listarPedidosProposta,
  transicionarEstado,
} from './pedido-proposta.service'
import {
  adicionarAnexo,
  obterAnexoBinario,
  removerAnexo,
  listarAnexosMetadados,
} from './anexo-pedido-proposta.service'
import { criarOrcamentoDePedidoProposta } from './encaminhar-orcamento.service'
import { gerarPedidoPropostaPdf } from './pedido-proposta-pdf.service'
import { obterCatalogoComercial } from './catalogo-comercial.service'
import { liberarPedidoDePedidoProposta, type FasePendente } from './liberar-pedido-proposta.service'
import { liberarEntregas, situacaoLiberacoes } from './liberacao-entrega.service'
import { LiberacaoEntregaError } from './liberacao-entrega.motor'
import { ESTADOS_VALIDOS, PedidoPropostaError, type EstadoProposta } from './pedido-proposta-estado.service'
import { enriquecerCnpj } from '../../prospeccao/provider'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import { formatarDataEntrega } from './data-entrega'

function tratarErro(err: unknown, reply: any) {
  if (err instanceof PedidoPropostaError) {
    const body: Record<string, unknown> = { message: err.message }
    if (err.code) body.code = err.code
    const fases = (err as PedidoPropostaError & { fasesPendentes?: FasePendente[] }).fasesPendentes
    if (fases) body.fasesPendentes = fases
    return reply.status(err.statusCode).send(body)
  }
  throw err
}

const corpoCriar = z.object({
  origem: z.enum(['REPRESENTANTE', 'VENDEDOR', 'INTERNA']),
  representanteId: z.string().uuid().optional().nullable(),
  vendedorId: z.string().uuid().optional().nullable(),
  tipoPedido: z.enum(['REPETICAO', 'MOSTRUARIO', 'NOVO']),
  clienteId: z.string().uuid().optional().nullable(),
  clienteNome: z.string().max(200).optional().nullable(),
  clienteCpfCnpj: z.string().max(20).optional().nullable(),
  clienteTelefone: z.string().max(30).optional().nullable(),
  jaCliente: z.boolean().optional(),
  mercado: z.string().min(1).max(120),
  ufOrigem: z.string().max(2).optional().nullable(),
  cidade: z.string().max(120).optional().nullable(),
  tipoEntrega: z.enum(['UNICA', 'FRACIONADA']).optional().nullable(),
  entregaFracionadaDias: z.string().max(60).optional().nullable(),
  prazoPagamento: z.string().max(60).optional().nullable(),
  produtoNome: z.string().max(200).optional().nullable(),
  tipoEmbalagem: z.string().max(120).optional().nullable(),
  quantidade: z.coerce.number().int().positive().optional().nullable(),
  cartao: z.string().max(120).optional().nullable(),
  gramatura: z.string().max(60).optional().nullable(),
  medidasTexto: z.string().max(120).optional().nullable(),
  cartaoFsc: z.boolean().optional(),
  corteInternoVerso: z.boolean().optional(),
  passtime: z.boolean().optional(),
  acabamentos: z.string().optional().nullable(),
  matriz: z.string().max(200).optional().nullable(),
  acabamentoManual: z.boolean().optional(),
  quantidadePorVolume: z.string().max(60).optional().nullable(),
  variacoesArte: z.string().max(60).optional().nullable(),
  exportacao: z.enum(['COMUM', 'EXPORTACAO']).optional().nullable(),
  dataValidade: z.string().max(60).optional().nullable(),
  dataEntrega: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data de entrega inválida.').optional().nullable(),
  discriminacao: z.string().optional().nullable(),
  observacoes: z.string().optional().nullable(),
  exigeAmostra: z.boolean().optional(),
  solicitaAlteracao: z.boolean().optional(),
  quemEnviaProposta: z.enum(['REPRESENTANTE', 'EMPRESA']).optional().nullable(),
  // Revisão 3
  produtoId: z.string().uuid().optional().nullable(),
  prazoPagamentoId: z.string().uuid().optional().nullable(),
  acabamentosSelecionados: z.array(z.object({
    acabamentoId: z.string().uuid().optional().nullable(),
    nome: z.string().max(200),
    marcado: z.boolean(),
    detalhe: z.string().max(500).optional().nullable(),
  })).optional().nullable(),
  tiragensTexto: z.string().max(200).optional().nullable(),
  // Imagem da FACA do produto (dataURL/base64). Limite generoso (~8 MB em
  // base64) — null limpa. Validação leve de prefixo data: no handler quando
  // necessário; aqui só limitamos o tamanho.
  imagemFaca: z.string().max(11_000_000).optional().nullable(),
  // Respostas_Pedido (status fiel — spec comercial-pedido-status-fiel).
  situacaoCliente: z.enum(['NOVO', 'EXISTENTE']).optional().nullable(),
  situacaoFaca: z.enum(['NOVA', 'EXISTENTE', 'NAO_INFORMADA']).optional().nullable(),
  numeroMatriz: z.string().max(80).optional().nullable(),
  situacaoArte: z.enum(['CRIAR', 'CLIENTE_ENVIA', 'EXISTENTE_SEM_ALTERACAO', 'EXISTENTE_COM_ALTERACAO', 'NAO_INFORMADA']).optional().nullable(),
  exigeProva: z.boolean().optional(),
  referenciaOrigemTipo: z.enum(['CALCULO', 'PROPOSTA', 'OP', 'PEDIDO']).optional().nullable(),
  referenciaOrigemNumero: z.string().max(60).optional().nullable(),
  // Alinhamento Portal Rep x Pedidos/Propostas (reunião 24/11/2026)
  materiaPrimaCamadas: z.array(z.object({
    funcao: z.string().max(40),
    suporte: z.string().max(200),
    gramatura: z.string().max(60).optional().nullable(),
  })).max(6).optional().nullable(),
  entregaMesmoEndereco: z.boolean().optional(),
  entregaEndereco: z.string().max(500).optional().nullable(),
  alteracaoImpressao: z.string().max(2000).optional().nullable(),
  explicacaoArte: z.string().max(4000).optional().nullable(),
  numeroCompraCliente: z.string().max(60).optional().nullable(),
  entregasProgramadas: z.array(z.object({ data: z.string().max(10), quantidade: z.number().positive(), porMes: z.boolean().optional(), variacao: z.object({ sigla: z.string().max(40), descricao: z.string().max(200) }).optional() })).max(240).optional().nullable(),
  acondicionamento: z.string().max(120).optional().nullable(),
})

/** null quando a Pré-impressão pode agir no pedido; senão o corpo do 409 (mensagem do fluxo). */
async function bloqueioPreImpressao(empresaId: string, pedidoId: string): Promise<{ message: string; code: string } | null> {
  try {
    await exigirSetorPodeAgir(empresaId, pedidoId, 'PRE_IMPRESSAO')
    return null
  } catch (e) {
    if (e instanceof FluxoOperacaoError) return { message: e.message, code: e.code }
    throw e
  }
}

export async function pedidoPropostaRoutes(app: FastifyInstance) {
  // Permite abrir PDF/anexos em NOVA ABA (sem header Authorization): se vier
  // `?token=` na query, promove para o header Bearer ANTES do authenticate.
  // O @fastify/jwt global só lê o header; sem isto, a nova aba cai em 401.
  app.addHook('onRequest', async (request) => {
    if (!request.headers.authorization) {
      const q = request.query as { token?: string } | undefined
      const t = q?.token
      if (t && typeof t === 'string') {
        request.headers.authorization = `Bearer ${t}`
      }
    }
  })
  app.addHook('onRequest', authenticate)

  // ── Consulta CNPJ (autopreenchimento) — reusa enriquecerCnpj ──
  app.get('/cnpj/:cnpj', async (request, reply) => {
    const { cnpj } = z.object({ cnpj: z.string() }).parse(request.params)
    const digits = (cnpj || '').replace(/\D/g, '')
    if (digits.length !== 14) {
      return reply.status(400).send({ message: 'CNPJ inválido.', code: 'CNPJ_INVALIDO' })
    }
    try {
      const dados = await enriquecerCnpj(digits)
      if (!dados) return reply.status(422).send({ message: 'CNPJ não encontrado.' })
      return dados
    } catch (err: any) {
      return reply.status(502).send({ message: err?.message || 'Falha ao consultar CNPJ.' })
    }
  })

  // ── Listagem (gestão central) ──
  app.get('/pedidos-proposta', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const q = z.object({
      estado: z.string().optional(),
      origem: z.string().optional(),
      tipoPedido: z.string().optional(),
      busca: z.string().optional(),
      // Status fiel (aditivos — Req 5.8/5.9/15.4)
      statusMacro: z.string().optional(),
      setorResponsavel: z.string().optional(),
      refOrigemTipo: z.string().optional(),
      refOrigemNumero: z.string().optional(),
      ordenarPorTempoParado: z.coerce.boolean().optional(),
    }).parse(request.query)
    try {
      return await listarPedidosProposta(user.empresaId, q)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Criar ──
  app.post('/pedidos-proposta', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão para criar pedidos/propostas.' })
    }
    const body = corpoCriar.parse(request.body)
    try {
      const r = await criarPedidoProposta(user.empresaId, user.id, body)
      return reply.status(201).send(r)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Detalhe ──
  // Opções de origem do pedido: representantes (Portal Representante) e vendedores
  // ativos. Rota do Comercial (não exige perfil ADMIN nem módulo Vendas).
  app.get('/pedidos-proposta/opcoes-origem', async (request) => {
    const user = request.user as { empresaId: string }
    const [reps, vends] = await Promise.all([
      prisma.representanteCredencial.findMany({
        where: { empresaId: user.empresaId, status: 'ATIVO' },
        select: { id: true, vendedor: { select: { nome: true } } },
      }),
      prisma.vendedor.findMany({
        where: { empresaId: user.empresaId, status: true },
        select: { id: true, nome: true },
        orderBy: { nome: 'asc' },
      }),
    ])
    return {
      representantes: reps
        .map((r) => ({ id: r.id, nome: r.vendedor?.nome ?? '(sem nome)' }))
        .sort((a, b) => a.nome.localeCompare(b.nome)),
      vendedores: vends,
    }
  })

  app.get('/pedidos-proposta/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await obterPedidoProposta(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Atualizar ──
  app.put('/pedidos-proposta/:id', { preHandler: guardaSetorPedido('COMERCIAL') }, async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = corpoCriar.partial().parse(request.body)
    try {
      await atualizarPedidoProposta(user.empresaId, id, body)
      return { ok: true }
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Transição de estado ──
  app.patch('/pedidos-proposta/:id/estado', { preHandler: guardaSetorPedido('COMERCIAL') }, async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      estado: z.enum(ESTADOS_VALIDOS as [EstadoProposta, ...EstadoProposta[]]),
      motivo: z.string().optional(),
    }).parse(request.body)
    try {
      return await transicionarEstado(user.empresaId, id, user.id, body.estado, body.motivo)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Encaminhar para orçamento ──
  app.post('/pedidos-proposta/:id/encaminhar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ tipoEmbalagemIdOverride: z.string().uuid().optional() }).parse(request.body ?? {})
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão para encaminhar ao orçamento.' })
    }
    try {
      const r = await criarOrcamentoDePedidoProposta(user.empresaId, id, user.id, body.tipoEmbalagemIdOverride)
      return reply.status(201).send(r)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Liberar a PCP/Faturamento ──
  app.post('/pedidos-proposta/:id/liberar', { preHandler: guardaSetorPedido('COMERCIAL', { exigeEtapasConcluidas: true }) }, async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ senha: z.string().optional() }).parse(request.body ?? {})
    try {
      return await liberarPedidoDePedidoProposta(user.empresaId, id, user.id, user.perfil, { senha: body.senha })
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Liberação por entrega (PCP e Faturamento): saldo por entrega e liberação de todas ou das escolhidas ──
  app.get('/pedidos-proposta/:id/liberacoes', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await situacaoLiberacoes(user.empresaId, id)
    } catch (err) {
      if (err instanceof LiberacaoEntregaError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
      return tratarErro(err, reply)
    }
  })
  app.post('/pedidos-proposta/:id/liberacoes', { preHandler: guardaSetorPedido('COMERCIAL', { exigeEtapasConcluidas: true }) }, async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const parsed = z.object({
      destino: z.enum(['PCP', 'FATURAMENTO']),
      todas: z.boolean().optional(),
      entregas: z.array(z.object({ chave: z.string().max(300), quantidade: z.number().int().positive().optional() })).max(240).optional(),
      senha: z.string().max(200).optional(),
      pin: z.string().max(20).optional(),
      justificativa: z.string().max(1000).optional(),
    }).safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ message: 'Dados inválidos.', code: 'DADOS_INVALIDOS' })
    try {
      return await liberarEntregas(user.empresaId, id, { id: user.id, perfil: user.perfil }, parsed.data)
    } catch (err) {
      if (err instanceof LiberacaoEntregaError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
      return tratarErro(err, reply)
    }
  })

  // ── Imprimir (PDF do RFQ com todos os campos preenchidos) ──
  // Aceita token via query (mesmo padrão dos anexos) para abrir em nova aba.
  app.get('/pedidos-proposta/:id/pdf', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      const p = await obterPedidoProposta(user.empresaId, id)
      const empresa = await prisma.empresa.findFirst({
        where: { id: user.empresaId },
        select: { razaoSocial: true, cnpj: true, telefone: true, email: true, logo: true },
      })
      const pdf = await gerarPedidoPropostaPdf(
        {
          numero: p.numero,
          estado: p.estado,
          origem: p.origem,
          tipoPedido: p.tipoPedido,
          criadoEm: p.criadoEm,
          clienteNome: p.clienteNome,
          clienteCpfCnpj: p.clienteCpfCnpj,
          jaCliente: p.jaCliente,
          mercado: p.mercado,
          ufOrigem: p.ufOrigem,
          cidade: p.cidade,
          tipoEntrega: p.tipoEntrega,
          entregaFracionadaDias: p.entregaFracionadaDias,
          prazoPagamento: p.prazoPagamento,
          produtoNome: p.produtoNome,
          tipoEmbalagem: p.tipoEmbalagem,
          quantidade: p.quantidade,
          tiragensTexto: (p as { tiragensTexto?: string | null }).tiragensTexto,
          cartao: p.cartao,
          gramatura: p.gramatura,
          medidasTexto: p.medidasTexto,
          cartaoFsc: p.cartaoFsc,
          corteInternoVerso: p.corteInternoVerso,
          passtime: p.passtime,
          acabamentoManual: p.acabamentoManual,
          acabamentos: p.acabamentos,
          acabamentosSelecionados: (p as { acabamentosSelecionados?: Array<{ nome: string; marcado: boolean; detalhe?: string | null }> | null }).acabamentosSelecionados,
          matriz: p.matriz,
          quantidadePorVolume: p.quantidadePorVolume,
          variacoesArte: p.variacoesArte,
          exportacao: p.exportacao,
          dataValidade: p.dataValidade,
          dataEntrega: formatarDataEntrega((p as { dataEntrega?: Date | null }).dataEntrega),
          exigeAmostra: p.exigeAmostra,
          discriminacao: p.discriminacao,
          observacoes: p.observacoes,
        },
        {
          razaoSocial: empresa?.razaoSocial || 'Empresa',
          cnpj: empresa?.cnpj,
          telefone: empresa?.telefone,
          email: empresa?.email,
          logoUrl: (empresa as { logo?: string | null } | null)?.logo ?? null,
        },
      )
      return reply
        .type('application/pdf')
        .header('Content-Disposition', `inline; filename="pedido-proposta-${p.numero}.pdf"`)
        .send(pdf)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Anexos: adicionar (multipart, 1 imagem) ──
  app.post('/pedidos-proposta/:id/anexos', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { categoria } = z.object({ categoria: z.enum(['GERAL', 'MOCKUP', 'ARTE']).optional() }).parse(request.query)
    const file = await (request as any).file?.()
    if (!file) return reply.status(400).send({ message: 'Nenhum arquivo enviado (multipart/form-data).' })
    // Mockup e Arte atuais: só a Pré-impressão alimenta (Orçamento e Pedido/Proposta apenas visualizam).
    if (categoria === 'MOCKUP' || categoria === 'ARTE') {
      const bloqueio = await bloqueioPreImpressao(user.empresaId, id)
      if (bloqueio) return reply.status(409).send(bloqueio)
    }
    try {
      const buffer = await file.toBuffer()
      const r = await adicionarAnexo(user.empresaId, id, {
        nome: file.filename || 'imagem',
        mime: file.mimetype || '',
        buffer,
      }, categoria ?? 'GERAL')
      return reply.status(201).send(r)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Anexos: listar metadados ──
  app.get('/pedidos-proposta/:id/anexos', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      return await listarAnexosMetadados(user.empresaId, id)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Anexos: servir binário (aceita token via query p/ abrir em nova aba) ──
  app.get('/pedidos-proposta/:id/anexos/:anexoId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, anexoId } = z.object({ id: z.string().uuid(), anexoId: z.string().uuid() }).parse(request.params)
    try {
      const anexo = await obterAnexoBinario(user.empresaId, id, anexoId)
      return reply
        .type(anexo.tipo)
        .header('Content-Disposition', `inline; filename="${anexo.nome}"`)
        .send(anexo.dados)
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Anexos: remover ──
  app.delete('/pedidos-proposta/:id/anexos/:anexoId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, anexoId } = z.object({ id: z.string().uuid(), anexoId: z.string().uuid() }).parse(request.params)
    try {
      const alvo = await prisma.anexoPedidoProposta.findFirst({
        where: { id: anexoId, pedidoPropostaId: id, empresaId: user.empresaId },
        select: { categoria: true },
      })
      if (alvo && (alvo.categoria === 'MOCKUP' || alvo.categoria === 'ARTE')) {
        const bloqueio = await bloqueioPreImpressao(user.empresaId, id)
        if (bloqueio) return reply.status(409).send(bloqueio)
      }
      await removerAnexo(user.empresaId, id, anexoId)
      return reply.status(204).send()
    } catch (err) {
      return tratarErro(err, reply)
    }
  })

  // ── Ver proposta a partir do orçamento (somente-leitura + metadados anexos) ──
  app.get('/pedidos-proposta/por-orcamento/:orcamentoId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { orcamentoId } = z.object({ orcamentoId: z.string().uuid() }).parse(request.params)

    // Confirma que o orçamento é da empresa (senão 404 — não expõe dados).
    const orc = await prisma.orcamentoGrafico.findFirst({
      where: { id: orcamentoId, empresaId: user.empresaId },
      select: { id: true, pedidoPropostaId: true },
    })
    if (!orc) return reply.status(404).send({ message: 'Orçamento não encontrado.', code: 'NAO_ENCONTRADO' })
    if (!orc.pedidoPropostaId) return { proposta: null }

    try {
      const proposta = await obterPedidoProposta(user.empresaId, orc.pedidoPropostaId)
      return { proposta }
    } catch {
      return { proposta: null }
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // Características do produto (para pré-preencher o RFQ). Consolida o cadastro
  // de Produto + (se houver) o CalculoGrafico migrado do Calcgraf que casa pelo
  // nome/descrição, trazendo cartão/suporte, gramatura, cores, medidas, formato.
  // ═══════════════════════════════════════════════════════════════════════════
  app.get('/pedidos-proposta/caracteristicas-produto/:produtoId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { produtoId } = z.object({ produtoId: z.string().uuid() }).parse(request.params)

    const produto = await prisma.produto.findFirst({
      where: { id: produtoId, empresaId: user.empresaId },
      select: { id: true, nome: true, codigo: true, descricao: true, imagemUrl: true },
    })
    if (!produto) return reply.status(404).send({ message: 'Produto não encontrado.' })

    // Casa o produto com um CalculoGrafico migrado. IMPORTANTE: nos cálculos
    // migrados do Calcgraf, o nome vive em `descricao` (o campo `produto` é
    // null) — então o match é por `descricao`/`produto` via ILIKE NO BANCO
    // (há ~8 mil cálculos; filtrar em memória com take limitado perdia o
    // casamento). Busca o MAIS RECENTE que casa exato; senão, por "contém".
    let calc: {
      medidas: unknown; gramatura: unknown; papelDescricao: string | null; numCores: number
      cores: unknown; formatoCorteLarguraMm: unknown; formatoCorteAlturaMm: unknown
      acabamentosRicos: unknown; matrizQuantidade: unknown
    } | null = null
    const selCalc = {
      produto: true, descricao: true, medidas: true, gramatura: true, papelDescricao: true,
      numCores: true, cores: true, formatoCorteLarguraMm: true, formatoCorteAlturaMm: true,
      acabamentosRicos: true, matrizQuantidade: true,
    } as const
    const nomeAlvo = (produto.nome ?? '').trim()
    try {
      if (nomeAlvo.length >= 3) {
        // 1) match EXATO (case-insensitive) por descrição ou produto.
        calc = await prisma.calculoGrafico.findFirst({
          where: {
            empresaId: user.empresaId, status: 'ATIVO',
            OR: [
              { descricao: { equals: nomeAlvo, mode: 'insensitive' } },
              { produto: { equals: nomeAlvo, mode: 'insensitive' } },
            ],
          },
          orderBy: { criadoEm: 'desc' },
          select: selCalc,
        })
        // 2) fallback por "contém" (pega o mais recente que contém o nome).
        if (!calc) {
          calc = await prisma.calculoGrafico.findFirst({
            where: {
              empresaId: user.empresaId, status: 'ATIVO',
              OR: [
                { descricao: { contains: nomeAlvo, mode: 'insensitive' } },
                { produto: { contains: nomeAlvo, mode: 'insensitive' } },
              ],
            },
            orderBy: { criadoEm: 'desc' },
            select: selCalc,
          })
        }
      }
    } catch { /* biblioteca pode não existir — segue só com o produto */ }

    // Monta um resumo de cores em texto (nome + cobertura) a partir do JSON.
    function resumoCores(cores: unknown, n: number): string | null {
      if (Array.isArray(cores) && cores.length > 0) {
        const nomes = cores
          .map((c) => (c && typeof c === 'object' ? (c as { nome?: string }).nome : null))
          .filter(Boolean)
        if (nomes.length) return nomes.join(', ')
      }
      return n ? `${n} cores` : null
    }
    function medidasTexto(medidas: unknown): string | null {
      const m = (medidas ?? {}) as Record<string, unknown>
      const c = Number(m.P ?? m.comprimento)
      const l = Number(m.L ?? m.largura)
      const a = Number(m.A ?? m.altura)
      const partes = [c, l, a].filter((x) => Number.isFinite(x) && x > 0)
      return partes.length ? partes.join(' x ') : null
    }

    const caracteristicas = calc
      ? {
          cartao: calc.papelDescricao ?? null,
          gramatura: calc.gramatura != null ? String(Number(calc.gramatura)) : null,
          cores: resumoCores(calc.cores, calc.numCores),
          medidasTexto: medidasTexto(calc.medidas),
          formatoCorte:
            calc.formatoCorteLarguraMm != null && calc.formatoCorteAlturaMm != null
              ? `${Number(calc.formatoCorteLarguraMm)} x ${Number(calc.formatoCorteAlturaMm)}`
              : null,
          temCalculo: true,
        }
      : { cartao: null, gramatura: null, cores: null, medidasTexto: null, formatoCorte: null, temCalculo: false }

    return {
      produto: { id: produto.id, nome: produto.nome, codigo: produto.codigo, descricao: produto.descricao, imagemUrl: produto.imagemUrl },
      caracteristicas,
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // Cadastro de Prazos / Condições de Pagamento (ligado ao Financeiro)
  // ═══════════════════════════════════════════════════════════════════════════

  // Catálogo comercial único (mesmas listas do Portal do Representante).
  app.get('/pedidos-proposta/catalogo-comercial', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    return obterCatalogoComercial(user.empresaId)
  })

  // Lista os prazos ativos da empresa (para o Select do RFQ e cadastro).
  app.get('/pedidos-proposta/prazos-pagamento', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const q = z.object({ incluirInativos: z.coerce.boolean().optional() }).parse(request.query)
    return prisma.condicaoPagamentoComercial.findMany({
      where: { empresaId: user.empresaId, ...(q.incluirInativos ? {} : { status: true }) },
      orderBy: [{ dias: 'asc' }, { descricao: 'asc' }],
      select: { id: true, descricao: true, dias: true, parcelas: true, observacao: true, status: true },
    })
  })

  app.post('/pedidos-proposta/prazos-pagamento', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarCadastros'))) {
      return reply.status(403).send({ message: 'Sem permissão para editar cadastros.' })
    }
    const body = z.object({
      descricao: z.string().min(1).max(120),
      dias: z.coerce.number().int().min(0).default(0),
      parcelas: z.coerce.number().int().min(1).default(1),
      observacao: z.string().optional().nullable(),
    }).parse(request.body)
    try {
      const criado = await prisma.condicaoPagamentoComercial.create({
        data: { empresaId: user.empresaId, ...body },
        select: { id: true, descricao: true, dias: true, parcelas: true, status: true },
      })
      return reply.status(201).send(criado)
    } catch (err: any) {
      if (err?.code === 'P2002') return reply.status(409).send({ message: 'Já existe um prazo com essa descrição.', code: 'DUPLICADO' })
      throw err
    }
  })

  app.put('/pedidos-proposta/prazos-pagamento/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarCadastros'))) {
      return reply.status(403).send({ message: 'Sem permissão para editar cadastros.' })
    }
    const body = z.object({
      descricao: z.string().min(1).max(120).optional(),
      dias: z.coerce.number().int().min(0).optional(),
      parcelas: z.coerce.number().int().min(1).optional(),
      observacao: z.string().optional().nullable(),
      status: z.boolean().optional(),
    }).parse(request.body)
    const existente = await prisma.condicaoPagamentoComercial.findFirst({ where: { id, empresaId: user.empresaId }, select: { id: true } })
    if (!existente) return reply.status(404).send({ message: 'Prazo não encontrado.' })
    await prisma.condicaoPagamentoComercial.update({ where: { id }, data: body })
    return { ok: true }
  })

  app.delete('/pedidos-proposta/prazos-pagamento/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeEditarCadastros'))) {
      return reply.status(403).send({ message: 'Sem permissão para editar cadastros.' })
    }
    const existente = await prisma.condicaoPagamentoComercial.findFirst({ where: { id, empresaId: user.empresaId }, select: { id: true } })
    if (!existente) return reply.status(404).send({ message: 'Prazo não encontrado.' })
    // Soft delete (inativa) — mantém o vínculo histórico em pedidos que já usaram.
    await prisma.condicaoPagamentoComercial.update({ where: { id }, data: { status: false } })
    return reply.status(204).send()
  })
}
