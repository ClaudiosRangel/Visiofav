import { prisma } from '../../../lib/prisma'
import { PortalRepUser } from '../auth/portal-rep-auth.middleware'
import { criarPedidoProposta } from '../../orcamento-grafico/pedido-proposta/pedido-proposta.service'
import { criarNotificacaoComercial } from '../../orcamento-grafico/handoff-comercial/notificacao-comercial.service'
import { enderecoCompleto, normalizarEntregas, textoProgramacaoEntrega, type EntregaProgramada } from '../../orcamento-grafico/pedido-proposta/entrega-pedido'
import { DataEntregaError, parseDataEntrega, validarDataEntregaFutura } from '../../orcamento-grafico/pedido-proposta/data-entrega'

/**
 * Serviço de Solicitação de Orçamento do Portal do Representante.
 *
 * Responsável por:
 * - Criar solicitações de orçamento vinculadas ao vendedorId do token
 * - Listar com filtros (status, período, cliente) e isolamento multi-tenant
 * - Obter detalhe com isolamento
 * - Cancelar solicitações (somente status PENDENTE)
 * - Registrar auditoria na criação
 *
 * Requirements: 2.1, 2.2, 2.3, 2.6, 7.1
 */

// ─── Tipos ──────────────────────────────────────────────────────────────────────

export interface CriarSolicitacaoInput {
  clienteId?: string
  clienteNome?: string
  clienteCpfCnpj?: string
  tipoEmbalagem: string
  medidaLargura?: number
  medidaAltura?: number
  medidaComprimento?: number
  quantidade: number
  acabamentos?: string
  observacoes?: string
  produtoId?: string // modo Repetição: produto cadastrado que reproduz (opcional)
  // Campos da planilha Carton Wega (B2 Fase B) — todos opcionais.
  tipoPedido?: string
  jaCliente?: boolean
  mercado?: string
  ufOrigem?: string
  cidade?: string
  tipoEntrega?: string
  entregaFracionadaDias?: string
  prazoPagamento?: string
  produtoNome?: string
  dataValidade?: string
  /** Data de entrega desejada (AAAA-MM-DD). */
  dataEntrega?: string
  variacoesArte?: string
  exportacao?: string
  cartao?: string
  gramaturaTexto?: string
  cartaoFsc?: boolean
  medidasTexto?: string
  corteInternoVerso?: boolean
  passtime?: boolean
  matriz?: string
  acabamentoManual?: boolean
  quantidadePorVolume?: string
  quemEnviaProposta?: 'REPRESENTANTE' | 'EMPRESA'
  anexo1Url?: string
  anexo2Url?: string
  discriminacao?: string
  // Alinhamento Portal x Pedidos/Propostas (reuniao 24/11/2026)
  exigeAmostra?: boolean
  solicitaAlteracao?: boolean
  tiragensTexto?: string
  prazoPagamentoId?: string
  materiaPrimaCamadas?: Array<{ funcao: string; suporte: string; gramatura?: string }>
  situacaoFaca?: 'NOVA' | 'EXISTENTE'
  numeroMatriz?: string
  alteracaoImpressao?: string
  explicacaoArte?: string
  numeroCompraCliente?: string
  /** Entrega fracionada com várias datas. */
  entregasProgramadas?: Array<{ data: string; quantidade: number }>
  entregaMesmoEndereco?: boolean
  entregaEndereco?: string
  acondicionamento?: string
  acabamentosSelecionados?: Array<{ acabamentoId?: string; nome: string; detalhe?: string }>
}

export interface ListarSolicitacoesFiltros {
  status?: string
  clienteId?: string
  dataInicio?: Date
  dataFim?: Date
  page?: number
  limit?: number
}

// ─── Campos retornados (sem custo/margem) ────────────────────────────────────────

const SOLICITACAO_SELECT = {
  id: true,
  empresaId: true,
  representanteId: true,
  vendedorId: true,
  clienteId: true,
  clienteNome: true,
  clienteCpfCnpj: true,
  tipoEmbalagem: true,
  medidaLargura: true,
  medidaAltura: true,
  medidaComprimento: true,
  quantidade: true,
  acabamentos: true,
  observacoes: true,
  // Campos da planilha Carton Wega (B2 Fase B).
  tipoPedido: true,
  jaCliente: true,
  mercado: true,
  ufOrigem: true,
  cidade: true,
  tipoEntrega: true,
  entregaFracionadaDias: true,
  prazoPagamento: true,
  produtoNome: true,
  dataValidade: true,
  dataEntrega: true,
  variacoesArte: true,
  exportacao: true,
  cartao: true,
  gramaturaTexto: true,
  cartaoFsc: true,
  medidasTexto: true,
  corteInternoVerso: true,
  passtime: true,
  matriz: true,
  acabamentoManual: true,
  quantidadePorVolume: true,
  quemEnviaProposta: true,
  anexo1Url: true,
  anexo2Url: true,
  discriminacao: true,
  precoVenda: true,
  precoUnitario: true,
  produtoId: true,
  status: true,
  criadoEm: true,
  atualizadoEm: true,
  // Tiragens pedidas (ex.: "10000, 15000, 25000") e situação da proposta/aprovação.
  tiragensTexto: true,
  // Campos usados na edição pelo representante.
  alteracaoImpressao: true,
  explicacaoArte: true,
  numeroCompraCliente: true,
  entregasProgramadas: true,
  alteracoesRep: true,
  acondicionamento: true,
  entregaMesmoEndereco: true,
  entregaEndereco: true,
  orcamentoGraficoId: true,
  pedidoVendaId: true,
  propostaLiberadaEm: true,
  aprovadaClienteEm: true,
  aprovadaClientePor: true,
  convertidaPedidoEm: true,
  motivoRecusa: true,
} as const

// ─── Criar Solicitação ──────────────────────────────────────────────────────────

/**
 * Cria uma solicitação de orçamento vinculando vendedorId do token JWT.
 *
 * Validações:
 * - Se clienteId informado, verifica se o cliente pertence à carteira do vendedor
 *   (mesma empresaId + vendedorId)
 * - Se clienteId não informado, exige clienteNome + clienteCpfCnpj (prospect inline)
 * - vendedorId SEMPRE vem do token, nunca do body (Requirement 2.1)
 *
 * Registra LogAuditoriaRep na criação (Requirement 7.4).
 */
export async function criarSolicitacao(
  dadosEntrada: CriarSolicitacaoInput,
  portalRepUser: PortalRepUser,
  ip?: string,
) {
  let dados = dadosEntrada
  const { empresaId, vendedorId, representanteId } = portalRepUser
  // Data de entrega desejada: formato válido e não pode estar no passado.
  try {
    validarDataEntregaFutura(dados.dataEntrega)
  } catch (e) {
    if (e instanceof DataEntregaError) throw { statusCode: 400, message: e.message, code: 'DATA_ENTREGA_INVALIDA' }
    throw e
  }

  // Entrega fracionada com várias datas: cada data não pode estar no passado; a primeira vira a data de entrega.
  const entregasProgramadas: EntregaProgramada[] = (dados.tipoEntrega || '').toUpperCase() === 'FRACIONADA'
    ? normalizarEntregas(dados.entregasProgramadas)
    : []
  try {
    for (const e of entregasProgramadas) validarDataEntregaFutura(e.data)
  } catch (e) {
    if (e instanceof DataEntregaError) throw { statusCode: 400, message: e.message, code: 'DATA_ENTREGA_INVALIDA' }
    throw e
  }
  if (entregasProgramadas.length) dados = { ...dados, dataEntrega: entregasProgramadas[0].data }
  // Nome do cliente a gravar (congela a razão social no momento da solicitação
  // quando é cliente da carteira; caso prospect, usa o nome informado).
  let clienteNomeFinal: string | null = dados.clienteNome || null
  let clienteNovo = false

  // Validar cliente: ou é um cliente existente na carteira, ou é prospect inline
  if (dados.clienteId) {
    // Verificar se o cliente pertence à empresa E à carteira do vendedor
    const cliente = await prisma.cliente.findFirst({
      where: {
        id: dados.clienteId,
        empresaId,
        vendedorId,
      },
      select: { id: true, razaoSocial: true, nomeFantasia: true, cpfCnpj: true },
    })

    if (!cliente) {
      throw {
        statusCode: 400,
        message: 'Cliente não encontrado na sua carteira. Selecione um cliente válido ou informe dados de prospect.',
        code: 'CLIENTE_NAO_ENCONTRADO',
      }
    }

    // Congela o nome do cliente na solicitação (corrige o "—" na listagem interna)
    clienteNomeFinal =
      dados.clienteNome || cliente.nomeFantasia || cliente.razaoSocial || null

    // Cliente cadastrado pelo próprio portal e ainda sem pedido = cliente NOVO.
    clienteNovo = await clienteEhNovoNoPortal(empresaId, dados.clienteId, cliente.cpfCnpj)
  } else {
    // Prospect inline: exigir nome e CPF/CNPJ (Requirement 2.6)
    if (!dados.clienteNome || !dados.clienteCpfCnpj) {
      throw {
        statusCode: 400,
        message: 'Informe o nome e CPF/CNPJ do cliente quando não selecionar um cliente existente.',
        code: 'PROSPECT_INCOMPLETO',
      }
    }
  }

  // Obrigatórios em todos os casos (reunião 24/11/2026): cidade e, quando o
  // endereço de entrega é outro, o endereço. CNPJ e telefone ficam no cadastro
  // do cliente (validados ao criar o cliente).
  if (!dados.cidade?.trim()) {
    throw { statusCode: 400, message: 'Informe a cidade.', code: 'CIDADE_OBRIGATORIA' }
  }
  if (dados.entregaMesmoEndereco === false && !dados.entregaEndereco?.trim()) {
    throw { statusCode: 400, message: 'Informe o endereço de entrega.', code: 'ENDERECO_ENTREGA_OBRIGATORIO' }
  }

  // Repetição: o produto informado precisa existir na empresa do representante.
  if (dados.produtoId) {
    const produto = await prisma.produto.findFirst({
      where: { id: dados.produtoId, empresaId },
      select: { id: true },
    })
    if (!produto) {
      throw {
        statusCode: 400,
        message: 'Produto não encontrado. Selecione um produto válido para a repetição.',
        code: 'PRODUTO_NAO_ENCONTRADO',
      }
    }
  }

  // Criar solicitação — vendedorId SEMPRE do token (Requirement 2.1, Property 7)
  const solicitacao = await prisma.solicitacaoOrcamentoRep.create({
    data: {
      empresaId,
      representanteId,
      vendedorId,
      clienteId: dados.clienteId || null,
      clienteNome: clienteNomeFinal,
      clienteCpfCnpj: dados.clienteCpfCnpj || null,
      tipoEmbalagem: dados.tipoEmbalagem,
      medidaLargura: dados.medidaLargura ?? null,
      medidaAltura: dados.medidaAltura ?? null,
      medidaComprimento: dados.medidaComprimento ?? null,
      quantidade: dados.quantidade,
      acabamentos: dados.acabamentos || null,
      observacoes: dados.observacoes || null,
      produtoId: dados.produtoId || null,
      // Campos da planilha Carton Wega (B2 Fase B) — gravados quando presentes.
      tipoPedido: dados.tipoPedido || null,
      // O formulário envia sempre jaCliente=true; quem decide é o cadastro (cliente criado pelo portal e sem pedido = novo).
      jaCliente: dados.clienteId ? !clienteNovo : (dados.jaCliente ?? null),
      mercado: dados.mercado || null,
      ufOrigem: dados.ufOrigem || null,
      cidade: dados.cidade || null,
      tipoEntrega: dados.tipoEntrega || null,
      entregaFracionadaDias: dados.entregaFracionadaDias || null,
      prazoPagamento: dados.prazoPagamento || null,
      produtoNome: dados.produtoNome || null,
      dataValidade: dados.dataValidade || null,
      dataEntrega: parseDataEntrega(dados.dataEntrega),
      variacoesArte: dados.variacoesArte || null,
      exportacao: dados.exportacao || null,
      cartao: dados.materiaPrimaCamadas?.length
        ? dados.materiaPrimaCamadas.map((c) => c.suporte).join(' + ')
        : dados.cartao || null,
      gramaturaTexto: dados.materiaPrimaCamadas?.length
        ? dados.materiaPrimaCamadas.map((c) => c.gramatura || '').filter(Boolean).join('+') || null
        : dados.gramaturaTexto || null,
      cartaoFsc: dados.cartaoFsc ?? null,
      medidasTexto: dados.medidasTexto || null,
      corteInternoVerso: dados.corteInternoVerso ?? null,
      passtime: dados.passtime ?? null,
      matriz: dados.matriz || null,
      acabamentoManual: dados.acabamentoManual ?? null,
      quantidadePorVolume: dados.quantidadePorVolume || null,
      quemEnviaProposta: 'REPRESENTANTE',
      anexo1Url: dados.anexo1Url || null,
      anexo2Url: dados.anexo2Url || null,
      discriminacao: dados.discriminacao || null,
      tiragensTexto: dados.tiragensTexto || null,
      materiaPrimaCamadas: dados.materiaPrimaCamadas?.length ? dados.materiaPrimaCamadas : undefined,
      entregaMesmoEndereco: dados.entregaMesmoEndereco ?? true,
      entregaEndereco: dados.entregaMesmoEndereco === false ? dados.entregaEndereco || null : null,
      alteracaoImpressao: dados.alteracaoImpressao || null,
      explicacaoArte: dados.explicacaoArte?.trim() || null,
      numeroCompraCliente: dados.numeroCompraCliente?.trim() || null,
      entregasProgramadas: entregasProgramadas.length ? entregasProgramadas : undefined,
      acondicionamento: dados.acondicionamento || null,
      status: 'PENDENTE',
    } as never,
    select: SOLICITACAO_SELECT,
  })

  // Espelha a solicitação em Pedidos/Propostas (origem REPRESENTANTE) para o
  // Comercial enxergar na tela central. Best-effort: falha aqui não derruba o
  // envio do representante (a solicitação já está gravada).
  try {
    await espelharEmPedidoProposta(solicitacao.id, dados, portalRepUser, clienteNomeFinal, clienteNovo)
  } catch (err) {
    console.error('[portal-rep] Falha ao espelhar solicitação em Pedidos/Propostas:', err)
  }

  // Registrar log de auditoria (Requirement 7.4)
  await prisma.logAuditoriaRep.create({
    data: {
      empresaId,
      representanteId,
      acao: 'SOLICITACAO_CRIADA',
      detalhes: `Solicitação ${solicitacao.id} criada para ${dados.clienteNome || dados.clienteId || 'prospect'}`,
      ip: ip || null,
    },
  })

  return solicitacao
}

/**
 * Cliente NOVO = cadastrado pelo Portal do Representante (log CLIENTE_CADASTRADO
 * com o CNPJ) e que ainda não teve nenhuma solicitação. A partir do 1º pedido,
 * passa a ser cliente existente. Clientes da base antiga (sem esse log) são sempre existentes.
 */
async function clienteEhNovoNoPortal(empresaId: string, clienteId: string, cpfCnpj: string | null): Promise<boolean> {
  const doc = (cpfCnpj || '').replace(/\D/g, '')
  if (!doc) return false
  const [cadastroPeloPortal, pedidosAnteriores] = await Promise.all([
    prisma.logAuditoriaRep.findFirst({
      where: { empresaId, acao: 'CLIENTE_CADASTRADO', detalhes: { contains: `(${doc})` } },
      select: { id: true },
    }),
    prisma.solicitacaoOrcamentoRep.count({ where: { empresaId, clienteId } }),
  ])
  return !!cadastroPeloPortal && pedidosAnteriores === 0
}

/**
 * Cria o PedidoProposta (origem REPRESENTANTE) correspondente à solicitação.
 * O id da solicitação fica registrado nas observações para rastreio.
 */
async function espelharEmPedidoProposta(
  solicitacaoId: string,
  dados: CriarSolicitacaoInput,
  portalRepUser: PortalRepUser,
  clienteNome: string | null,
  clienteNovo = false,
) {
  const { empresaId, vendedorId, representanteId } = portalRepUser

  const tipoPedido = (['NOVO', 'REPETICAO', 'MOSTRUARIO'] as const).find(
    (t) => t === (dados.tipoPedido || '').toUpperCase(),
  ) ?? 'NOVO'

  const entrega = (dados.tipoEntrega || '').toUpperCase()
  const tipoEntrega =
    entrega === 'UNICA' || (entrega === 'FRACIONADA' && (dados.entregaFracionadaDias?.trim() || normalizarEntregas(dados.entregasProgramadas).length))
      ? (entrega as 'UNICA' | 'FRACIONADA')
      : null

  const entregasEspelho = entrega === 'FRACIONADA' ? normalizarEntregas(dados.entregasProgramadas) : []
  const exp = (dados.exportacao || '').toUpperCase()
  const exportacao = exp === 'COMUM' || exp === 'EXPORTACAO' ? (exp as 'COMUM' | 'EXPORTACAO') : null

  const medidasTexto =
    dados.medidasTexto ||
    ([dados.medidaComprimento, dados.medidaLargura, dados.medidaAltura].some((m) => m != null)
      ? `${dados.medidaComprimento ?? '-'} x ${dados.medidaLargura ?? '-'} x ${dados.medidaAltura ?? '-'}`
      : null)

  const refSolicitacao = `Solicitação do portal do representante: ${solicitacaoId}`

  // Prazo: usa o cadastro (mesmo texto que o Comercial vê no orçamento).
  let prazoTexto = dados.prazoPagamento || null
  let prazoId: string | null = null
  if (dados.prazoPagamentoId) {
    const prazo = await prisma.condicaoPagamentoComercial.findFirst({
      where: { id: dados.prazoPagamentoId, empresaId },
      select: { id: true, descricao: true },
    })
    if (prazo) { prazoId = prazo.id; prazoTexto = prazo.descricao }
  }

  // Matéria-prima por camadas -> cartão/gramatura no formato do Pedido/Proposta.
  const camadas = (dados.materiaPrimaCamadas ?? []).filter((c) => c.suporte?.trim())
  const cartao = camadas.length ? camadas.map((c) => c.suporte.trim()).join(' + ') : dados.cartao || null
  const gramatura = camadas.length
    ? camadas.map((c) => (c.gramatura || '').trim()).filter(Boolean).join('+') || null
    : dados.gramaturaTexto || null

  // Mostruário = pedido NOVO que exige amostra (aprovada, segue como NOVO).
  const exigeAmostra = dados.exigeAmostra ?? dados.tipoPedido === 'MOSTRUARIO'
  const tipoPedidoFinal = tipoPedido === 'MOSTRUARIO' ? 'NOVO' : tipoPedido

  // Situação da arte: só a impressão pode mudar na repetição.
  const situacaoArte =
    tipoPedidoFinal === 'REPETICAO'
      ? (dados.alteracaoImpressao?.trim() ? 'EXISTENTE_COM_ALTERACAO' : 'EXISTENTE_SEM_ALTERACAO')
      : undefined

  // Acabamentos marcados no portal refletem no checklist do Pedido/Proposta.
  const acabamentosSelecionados = (dados.acabamentosSelecionados ?? []).map((a) => ({
    acabamentoId: a.acabamentoId ?? null,
    nome: a.nome,
    marcado: true,
    detalhe: a.detalhe?.trim() || null,
  }))

  // CNPJ e telefone vêm do cadastro do cliente (obrigatórios no Pedido/Proposta).
  const clienteCad = dados.clienteId
    ? await prisma.cliente.findFirst({
        where: { id: dados.clienteId, empresaId },
        select: { cpfCnpj: true, telefone: true, razaoSocial: true },
      })
    : null

  await criarPedidoProposta(empresaId, representanteId, {
    // Cliente novo (cadastrado pelo portal): reflete como NOVO no Pedido/Proposta.
    situacaoCliente: clienteNovo ? 'NOVO' : 'EXISTENTE',
    clienteTelefone: clienteCad?.telefone ?? null,
    origem: 'REPRESENTANTE',
    representanteId,
    vendedorId,
    tipoPedido: tipoPedidoFinal,
    exigeAmostra,
    exigeProva: exigeAmostra,
    solicitaAlteracao: !!dados.solicitaAlteracao,
    situacaoFaca: dados.situacaoFaca ?? null,
    numeroMatriz: dados.situacaoFaca === 'EXISTENTE' ? dados.numeroMatriz || null : null,
    ...(situacaoArte ? { situacaoArte } : {}),
    clienteId: dados.clienteId || null,
    // Razão social do cadastro (igual ao Pedido/Proposta criado internamente a partir do cliente).
    clienteNome: clienteCad?.razaoSocial || clienteNome,
    clienteCpfCnpj: dados.clienteCpfCnpj || clienteCad?.cpfCnpj || null,
    jaCliente: dados.clienteId ? !clienteNovo : (dados.jaCliente ?? false),
    mercado: dados.mercado?.trim() || 'Não informado',
    ufOrigem: dados.ufOrigem || null,
    cidade: dados.cidade || null,
    tipoEntrega,
    entregaFracionadaDias: tipoEntrega === 'FRACIONADA' ? dados.entregaFracionadaDias : null,
    entregasProgramadas: entregasEspelho.length ? entregasEspelho : null,
    prazoPagamento: prazoTexto,
    prazoPagamentoId: prazoId,
    produtoNome: dados.produtoNome || null,
    produtoId: dados.produtoId || null,
    tiragensTexto: dados.tiragensTexto || null,
    materiaPrimaCamadas: camadas.length ? camadas : null,
    entregaMesmoEndereco: dados.entregaMesmoEndereco ?? true,
    entregaEndereco: dados.entregaMesmoEndereco === false ? dados.entregaEndereco || null : null,
    alteracaoImpressao: dados.alteracaoImpressao || null,
    explicacaoArte: dados.explicacaoArte?.trim() || null,
    numeroCompraCliente: dados.numeroCompraCliente?.trim() || null,
    acondicionamento: dados.acondicionamento || null,
    acabamentosSelecionados: acabamentosSelecionados.length ? acabamentosSelecionados : null,
    tipoEmbalagem: dados.tipoEmbalagem,
    quantidade: dados.quantidade,
    cartao,
    gramatura,
    medidasTexto,
    cartaoFsc: dados.cartaoFsc,
    corteInternoVerso: dados.corteInternoVerso,
    passtime: dados.passtime,
    acabamentos: dados.acabamentos || null,
    matriz: dados.matriz || null,
    acabamentoManual: dados.acabamentoManual,
    quantidadePorVolume: dados.quantidadePorVolume || null,
    quemEnviaProposta: 'REPRESENTANTE',
    variacoesArte: dados.variacoesArte || null,
    exportacao,
    dataValidade: dados.dataValidade || null,
    dataEntrega: dados.dataEntrega || null,
    discriminacao: dados.discriminacao || null,
    observacoes: [dados.observacoes, refSolicitacao].filter(Boolean).join('\n'),
  })
}

/** Números que o representante cita ao falar com o Comercial: orçamento, Pedido/Proposta e pedido de venda. */
export async function numerosDasSolicitacoes(
  empresaId: string,
  representanteId: string,
  sols: Array<{ id: string; orcamentoGraficoId?: string | null; pedidoVendaId?: string | null }>,
): Promise<Map<string, { numeroOrcamento: number | null; numeroPedidoProposta: number | null; numeroPedidoVenda: number | null }>> {
  const out = new Map<string, { numeroOrcamento: number | null; numeroPedidoProposta: number | null; numeroPedidoVenda: number | null }>()
  if (!sols.length) return out
  const orcIds = [...new Set(sols.map((s) => s.orcamentoGraficoId).filter((x): x is string => !!x))]
  const pvIds = [...new Set(sols.map((s) => s.pedidoVendaId).filter((x): x is string => !!x))]
  const [orcs, pvs, props] = await Promise.all([
    orcIds.length ? prisma.orcamentoGrafico.findMany({ where: { empresaId, id: { in: orcIds } }, select: { id: true, numero: true } }) : Promise.resolve([]),
    pvIds.length ? prisma.pedidoVenda.findMany({ where: { empresaId, id: { in: pvIds } }, select: { id: true, numero: true } }) : Promise.resolve([]),
    prisma.pedidoProposta.findMany({
      where: { empresaId, representanteId, OR: sols.map((s) => ({ observacoes: { contains: s.id } })) },
      select: { numero: true, observacoes: true },
    }),
  ])
  for (const s of sols) {
    out.set(s.id, {
      numeroOrcamento: orcs.find((o) => o.id === s.orcamentoGraficoId)?.numero ?? null,
      numeroPedidoVenda: pvs.find((p) => p.id === s.pedidoVendaId)?.numero ?? null,
      numeroPedidoProposta: props.find((p) => (p.observacoes ?? '').includes(s.id))?.numero ?? null,
    })
  }
  return out
}

// ─── Listar Solicitações ────────────────────────────────────────────────────────

/**
 * Lista solicitações de orçamento com isolamento por empresaId + vendedorId.
 *
 * Suporta filtros por status, período e cliente.
 * Nunca retorna campos de custo/margem (Requirement 2.3).
 */
export async function listarSolicitacoes(
  filtros: ListarSolicitacoesFiltros,
  portalRepUser: PortalRepUser,
) {
  const { empresaId, vendedorId } = portalRepUser
  const page = filtros.page || 1
  const limit = filtros.limit || 20
  const skip = (page - 1) * limit

  // Montar where com isolamento obrigatório (Requirement 7.1)
  const where: Record<string, unknown> = {
    empresaId,
    vendedorId,
  }

  if (filtros.status) {
    where.status = filtros.status
  }

  if (filtros.clienteId) {
    where.clienteId = filtros.clienteId
  }

  if (filtros.dataInicio || filtros.dataFim) {
    const criadoEm: Record<string, Date> = {}
    if (filtros.dataInicio) criadoEm.gte = filtros.dataInicio
    if (filtros.dataFim) criadoEm.lte = filtros.dataFim
    where.criadoEm = criadoEm
  }

  const [solicitacoes, total] = await Promise.all([
    prisma.solicitacaoOrcamentoRep.findMany({
      where,
      select: SOLICITACAO_SELECT,
      orderBy: { criadoEm: 'desc' },
      skip,
      take: limit,
    }),
    prisma.solicitacaoOrcamentoRep.count({ where }),
  ])

  const numeros = await numerosDasSolicitacoes(empresaId, portalRepUser.representanteId, solicitacoes)
  return {
    dados: solicitacoes.map((s) => ({ ...s, ...numeros.get(s.id) })),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  }
}

// ─── Obter Solicitação ──────────────────────────────────────────────────────────

/**
 * Busca uma solicitação por ID com isolamento por empresaId + vendedorId.
 *
 * Retorna 404 se não encontrada ou se pertence a outra empresa/vendedor.
 */
export async function obterSolicitacao(id: string, portalRepUser: PortalRepUser) {
  const { empresaId, vendedorId } = portalRepUser

  const solicitacao = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: {
      id,
      empresaId,
      vendedorId,
    },
    select: SOLICITACAO_SELECT,
  })

  if (!solicitacao) {
    throw {
      statusCode: 404,
      message: 'Solicitação não encontrada',
    }
  }

  // Endereços e programação de entrega já montados para a tela (cliente filtrado por empresa).
  const cli = solicitacao.clienteId
    ? await prisma.cliente.findFirst({
        where: { id: solicitacao.clienteId, empresaId },
        select: { logradouro: true, numero: true, complemento: true, bairro: true, cidade: true, uf: true, cep: true },
      })
    : null
  const enderecoCliente = enderecoCompleto(cli)
  const mesmo = solicitacao.entregaMesmoEndereco !== false
  const numeros = (await numerosDasSolicitacoes(empresaId, portalRepUser.representanteId, [solicitacao])).get(solicitacao.id)
  return {
    ...solicitacao,
    ...numeros,
    enderecoCliente,
    enderecoEntregaCompleto: mesmo ? enderecoCliente : (solicitacao.entregaEndereco?.trim() || enderecoCliente),
    programacaoEntrega: textoProgramacaoEntrega(normalizarEntregas(solicitacao.entregasProgramadas), solicitacao.dataEntrega),
  }
}

// ─── Cancelar Solicitação ───────────────────────────────────────────────────────

/**
 * Cancela uma solicitação de orçamento.
 *
 * Regras:
 * - Só pode cancelar se status === 'PENDENTE'
 * - Isolamento por empresaId + vendedorId
 */
export async function cancelarSolicitacao(id: string, portalRepUser: PortalRepUser) {
  const { empresaId, vendedorId } = portalRepUser

  const solicitacao = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: {
      id,
      empresaId,
      vendedorId,
    },
    select: { id: true, status: true },
  })

  if (!solicitacao) {
    throw {
      statusCode: 404,
      message: 'Solicitação não encontrada',
    }
  }

  if (solicitacao.status !== 'PENDENTE') {
    throw {
      statusCode: 400,
      message: 'Somente solicitações com status PENDENTE podem ser canceladas.',
      code: 'STATUS_INVALIDO',
    }
  }

  const cancelada = await prisma.solicitacaoOrcamentoRep.update({
    where: { id },
    data: { status: 'CANCELADA' },
    select: SOLICITACAO_SELECT,
  })

  return cancelada
}

// ─── Aprovar Solicitação (Portal do Representante — Opção A) ─────────────────────

/**
 * Aprova a solicitação em nome do cliente (feita pelo representante no Portal).
 *
 * Pré-condições:
 * - Solicitação pertence ao vendedor do token (isolamento) e está PRECIFICADA
 * - Tem orcamentoGraficoId vinculado, com o Orçamento Gráfico em ENVIADO
 *
 * Efeitos:
 * - Aprova o OrcamentoGrafico (ENVIADO → APROVADO)
 * - Gera PedidoVenda CONFIRMADO com origemPedido='ORCAMENTO_GRAFICO' e
 *   orcamentoOrigemId (para a OP nascer com etapas do cálculo)
 * - Marca a solicitação CONVERTIDA + aprovadaClientePor/Em + pedidoVendaId
 */
export async function aprovarSolicitacaoRep(
  id: string,
  aprovadoPor: string,
  portalRepUser: PortalRepUser,
) {
  const { empresaId, vendedorId } = portalRepUser

  if (!aprovadoPor || !aprovadoPor.trim()) {
    throw {
      statusCode: 400,
      message: 'Informe o nome de quem aprovou (em nome do cliente).',
      code: 'APROVADOR_OBRIGATORIO',
    }
  }

  const solicitacao = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { id, empresaId, vendedorId },
    select: { id: true, status: true, orcamentoGraficoId: true, propostaLiberadaEm: true },
  })

  if (!solicitacao) {
    throw { statusCode: 404, message: 'Solicitação não encontrada' }
  }
  if (solicitacao.status !== 'PRECIFICADA') {
    throw {
      statusCode: 400,
      message: `Só é possível aprovar solicitações precificadas. Status atual: ${solicitacao.status}`,
      code: 'TRANSICAO_INVALIDA',
    }
  }
  // Orçamento da solicitação: o vínculo direto ou, no fluxo Pedido/Proposta, o orçamento do pedido.
  let orcamentoId = solicitacao.orcamentoGraficoId
  if (!orcamentoId) {
    const ped = await prisma.pedidoProposta.findFirst({
      where: { empresaId, observacoes: { contains: solicitacao.id }, orcamentoGraficoId: { not: null } },
      orderBy: { criadoEm: 'desc' },
      select: { orcamentoGraficoId: true },
    })
    orcamentoId = ped?.orcamentoGraficoId ?? null
  }
  if (!orcamentoId) {
    throw { statusCode: 400, message: 'Solicitação não possui orçamento gráfico vinculado.' }
  }

  const orcamentoBruto = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: {
      id: true,
      status: true,
      clienteId: true,
      vendedorId: true,
      precoVenda: true,
      precoUnitario: true,
      quantidade: true,
      produtoId: true,
      pedidoVendaId: true,
      pedidoPropostaId: true,
      valorTotalConsolidado: true,
      numero: true,
    },
  })
  if (!orcamentoBruto) {
    throw { statusCode: 404, message: 'Orçamento gráfico vinculado não encontrado.' }
  }
  // Orçamento com vários itens: o valor está no total consolidado (o do cabeçalho fica vazio).
  const orcamento = {
    ...orcamentoBruto,
    precoVenda: orcamentoBruto.precoVenda ?? orcamentoBruto.valorTotalConsolidado,
  }

  // Fluxo Pedido/Proposta: o pedido de venda nasce lá (Concluir Comercial). Aqui só registra a
  // resposta do cliente, marca o orçamento como aprovado e avisa o Comercial.
  if (orcamento.pedidoPropostaId) {
    if (orcamento.status === 'RECUSADO') {
      throw { statusCode: 400, message: 'Este orçamento foi recusado.', code: 'ORCAMENTO_RECUSADO' }
    }
    const agora = new Date()
    if (orcamento.status !== 'APROVADO') {
      await prisma.orcamentoGrafico.updateMany({
        where: { id: orcamento.id, empresaId },
        data: { status: 'APROVADO', aprovadoEm: agora },
      })
    }
    const atualizadaPP = await prisma.solicitacaoOrcamentoRep.update({
      where: { id: solicitacao.id },
      data: {
        status: 'CONVERTIDA',
        convertidaPedidoEm: agora,
        aprovadaClientePor: aprovadoPor.trim(),
        aprovadaClienteEm: agora,
      },
      select: SOLICITACAO_SELECT,
    })
    try {
      const { enviarDoRepresentante } = await import('../acompanhamento/mensagens.service')
      await enviarDoRepresentante(empresaId, vendedorId, solicitacao.id, `O cliente APROVOU a proposta (aprovado por ${aprovadoPor.trim()}).`)
    } catch (e) {
      console.error('[portal-rep] aviso de aprovação ao comercial falhou (ignorado):', (e as Error)?.message)
    }
    return { solicitacao: atualizadaPP, pedido: null, message: 'Aprovação do cliente registrada. O Comercial foi avisado.' }
  }
  // Se o orçamento já foi APROVADO e já gerou pedido, evita duplicar.
  if (orcamento.status === 'APROVADO' && orcamento.pedidoVendaId) {
    throw {
      statusCode: 400,
      message: 'Este orçamento já foi aprovado e gerou pedido.',
      code: 'ORCAMENTO_JA_APROVADO',
    }
  }
  // Aceita ENVIADO (fluxo normal) OU APROVADO-sem-pedido (aprovado internamente
  // antes, mas sem pedido gerado — a aprovação do rep então gera o pedido).
  // Proposta liberada ao representante pelo Comercial também vale como "enviado".
  const enviado = orcamento.status === 'ENVIADO' || (orcamento.status === 'RASCUNHO' && !!solicitacao.propostaLiberadaEm)
  if (!enviado && orcamento.status !== 'APROVADO') {
    throw {
      statusCode: 400,
      message: `O orçamento gráfico precisa estar ENVIADO para ser aprovado. Status atual: ${orcamento.status}`,
      code: 'ORCAMENTO_NAO_ENVIADO',
    }
  }

  // PedidoVenda exige clienteId e tabelaPrecoId (não-nulos no schema).
  if (!orcamento.clienteId) {
    throw {
      statusCode: 400,
      message: 'Não é possível aprovar: o orçamento não tem cliente vinculado. Vincule um cliente antes.',
      code: 'CLIENTE_OBRIGATORIO',
    }
  }
  const tabelaPreco = await prisma.tabelaPreco.findFirst({
    where: { empresaId, status: true },
    select: { id: true },
  })
  if (!tabelaPreco) {
    throw {
      statusCode: 400,
      message: 'Não é possível gerar o pedido: nenhuma tabela de preço ativa cadastrada.',
      code: 'TABELA_PRECO_AUSENTE',
    }
  }

  // Gerar PedidoVenda CONFIRMADO (elegível para Análise de Produção → OP)
  const ultimoPedido = await prisma.pedidoVenda.findFirst({
    where: { empresaId },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  const numeroPedido = (ultimoPedido?.numero ?? 0) + 1

  const pedido = await prisma.pedidoVenda.create({
    data: {
      empresaId,
      numero: numeroPedido,
      clienteId: orcamento.clienteId,
      vendedorId: orcamento.vendedorId ?? vendedorId,
      tabelaPrecoId: tabelaPreco.id,
      valorTotal: orcamento.precoVenda ?? 0,
      status: 'CONFIRMADO',
      origemPedido: 'ORCAMENTO_GRAFICO',
      orcamentoOrigemId: orcamento.id,
      observacao: `Aprovado pelo representante em nome do cliente: ${aprovadoPor.trim()} (solicitação ${solicitacao.id})`,
    },
    select: { id: true, numero: true },
  })

  // Modo Repetição: se o orçamento tem produto cadastrado, cria o item do
  // pedido com esse produto (para a OP herdar o produto e a BOM).
  if (orcamento.produtoId) {
    const precoUnit = Number(orcamento.precoUnitario ?? 0)
    const qtdItem = Number(orcamento.quantidade ?? 0)
    await prisma.itemPedidoVenda.create({
      data: {
        pedidoVendaId: pedido.id,
        produtoId: orcamento.produtoId,
        quantidade: qtdItem,
        unidade: 'UN',
        precoBase: precoUnit,
        precoFinal: precoUnit,
        valorTotal: Number(orcamento.precoVenda ?? 0),
      },
    })
  }

  // Aprovar o orçamento gráfico e vincular o pedido
  await prisma.orcamentoGrafico.update({
    where: { id: orcamento.id },
    data: { status: 'APROVADO', aprovadoEm: new Date(), pedidoVendaId: pedido.id },
  })

  // Marcar a solicitação CONVERTIDA + auditoria da aprovação do cliente
  const atualizada = await prisma.solicitacaoOrcamentoRep.update({
    where: { id: solicitacao.id },
    data: {
      status: 'CONVERTIDA',
      pedidoVendaId: pedido.id,
      convertidaPedidoEm: new Date(),
      aprovadaClientePor: aprovadoPor.trim(),
      aprovadaClienteEm: new Date(),
    },
    select: SOLICITACAO_SELECT,
  })

  // Hand-off comercial (R4): notifica o comercial que o cliente aprovou (via
  // portal) um orçamento. Best-effort — não quebra a aprovação do portal.
  try {
    await criarNotificacaoComercial({
      empresaId,
      tipo: 'ORCAMENTO_APROVADO',
      titulo: `Orçamento ${orcamento.numero ?? ''} aprovado (portal)`.trim(),
      mensagem: `O representante aprovou em nome do cliente (${aprovadoPor.trim()}). Pedido #${pedido.numero} gerado.`,
      referenciaTipo: 'ORCAMENTO_GRAFICO',
      referenciaId: orcamento.id,
    })
  } catch {
    // não bloqueia
  }

  return { solicitacao: atualizada, pedido }
}

/**
 * Recusa a solicitação em nome do cliente (representante no Portal).
 * Reflete no orçamento gráfico vinculado quando aplicável.
 */
export async function recusarSolicitacaoRep(
  id: string,
  motivoRecusa: string,
  portalRepUser: PortalRepUser,
) {
  const { empresaId, vendedorId } = portalRepUser

  if (!motivoRecusa || !motivoRecusa.trim()) {
    throw { statusCode: 400, message: 'Motivo da recusa é obrigatório', code: 'MOTIVO_OBRIGATORIO' }
  }

  const solicitacao = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { id, empresaId, vendedorId },
    select: { id: true, status: true, orcamentoGraficoId: true },
  })
  if (!solicitacao) {
    throw { statusCode: 404, message: 'Solicitação não encontrada' }
  }
  if (!['EM_ORCAMENTO', 'PRECIFICADA'].includes(solicitacao.status)) {
    throw {
      statusCode: 400,
      message: `Não é possível recusar no status atual: ${solicitacao.status}`,
      code: 'TRANSICAO_INVALIDA',
    }
  }

  if (solicitacao.orcamentoGraficoId) {
    await prisma.orcamentoGrafico.updateMany({
      where: { id: solicitacao.orcamentoGraficoId, empresaId, status: { in: ['RASCUNHO', 'ENVIADO'] } },
      data: { status: 'RECUSADO', motivoRecusa: motivoRecusa.trim() },
    })
  }

  const atualizada = await prisma.solicitacaoOrcamentoRep.update({
    where: { id: solicitacao.id },
    data: { status: 'RECUSADA', motivoRecusa: motivoRecusa.trim() },
    select: SOLICITACAO_SELECT,
  })

  return atualizada
}
