// Set timezone to Brasília
process.env.TZ = 'America/Sao_Paulo'

import Fastify from 'fastify'
import cors from '@fastify/cors'
import jwt from '@fastify/jwt'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import cookie from '@fastify/cookie'
import { authRoutes } from './modules/auth/auth.routes'
import { acessoLogRoutes } from './modules/acesso-log/acesso-log.routes'
import { usuarioRoutes } from './modules/usuario/usuario.routes'
import { preferenciasRoutes } from './modules/usuario/preferencias.routes'
import { centroDistRoutes } from './modules/centro-distribuicao/centro-dist.routes'
import { depositoRoutes } from './modules/deposito/deposito.routes'
import { zonaRoutes } from './modules/zona/zona.routes'
import { estruturaRoutes } from './modules/estrutura/estrutura.routes'
import { formaArmazenagemRoutes } from './modules/forma-armazenagem/forma-armazenagem.routes'
import { ambienteArmazenagemRoutes } from './modules/ambiente-armazenagem/ambiente-armazenagem.routes'
import { classificacaoProdutoRoutes } from './modules/classificacao-produto/classificacao-produto.routes'
import { produtoRoutes } from './modules/produto/produto.routes'
import { skuRoutes } from './modules/sku/sku.routes'
import { funcaoRoutes } from './modules/funcao/funcao.routes'
import { funcionarioRoutes } from './modules/funcionario/funcionario.routes'
import { equipamentoRoutes } from './modules/equipamento/equipamento.routes'
import { docaRoutes } from './modules/doca/doca.routes'
import { enderecoRoutes } from './modules/endereco/endereco.routes'
import { tipoCarroceriaRoutes } from './modules/tipo-carroceria/tipo-carroceria.routes'
import { tipoCargaRoutes } from './modules/tipo-carga/tipo-carga.routes'
import { veiculoRoutes } from './modules/veiculo/veiculo.routes'
import { parametroRoutes } from './modules/parametro/parametro.routes'
import { fornecedorRoutes } from './modules/fornecedor/fornecedor.routes'
import { transportadoraRoutes } from './modules/transportadora/transportadora.routes'
import { rotaRoutes } from './modules/rota/rota.routes'
import { clienteRoutes } from './modules/cliente/cliente.routes'
import { prospeccaoRoutes } from './modules/prospeccao/prospeccao.routes'
import { notaEntradaRoutes } from './modules/nota-entrada/nota-entrada.routes'
import { importarXmlRoutes } from './modules/nota-entrada/importar-xml.routes'
import { conferenciaRoutes } from './modules/conferencia/conferencia.routes'
import { saldoRoutes } from './modules/saldo/saldo.routes'
import { mapa3dRoutes } from './modules/mapa-3d/mapa-3d.routes'
import { enderecamentoRoutes } from './modules/enderecamento/enderecamento.routes'
import { ordemServicoRoutes } from './modules/ordem-servico/ordem-servico.routes'
import { qaSeedRoutes } from './modules/qa-seed/qa-seed.routes'
import { empresaSelectorRoutes } from './modules/empresa-selector/empresa-selector.routes'
import { vendedorRoutes } from './modules/vendedor/vendedor.routes'
import { pedidoCompraRoutes } from './modules/pedido-compra/pedido-compra.routes'
import { compraRoutes } from './modules/compra/compra.routes'
import { tabelaPrecoRoutes } from './modules/tabela-preco/tabela-preco.routes'
import { pedidoVendaRoutes } from './modules/pedido-venda/pedido-venda.routes'
import { orcamentoRoutes } from './modules/orcamento/orcamento.routes'
import { devolucaoVendaRoutes } from './modules/devolucao-venda/devolucao-venda.routes'
import { relatoriosVendasRoutes } from './modules/relatorios-vendas/relatorios-vendas.routes'
import { vendaRoutes } from './modules/venda/venda.routes'
import { contaPagarRoutes } from './modules/conta-pagar/conta-pagar.routes'
import { contaReceberRoutes } from './modules/conta-receber/conta-receber.routes'
import { financeiroRoutes } from './modules/financeiro/financeiro.routes'
import { controleFinanceiroRoutes } from './modules/financeiro/controle-financeiro.routes'
import { financeiroCobrancaRoutes, pixWebhookRoutes } from './modules/financeiro-cobranca/financeiro-cobranca.routes'
import { startReguaCobrancaScheduler } from './modules/financeiro-cobranca/regua-cobranca.scheduler'
import { nfeRoutes } from './modules/nfe/nfe.routes'
import { cteRoutes } from './modules/cte/cte.routes'
import { agendaWmsRoutes } from './modules/agenda-wms/agenda-wms.routes'

// Módulo Vendas — Avançado
import { campanhaDescontoRoutes } from './modules/campanha-desconto/campanha-desconto.routes'
import { comissaoAvancadaRoutes } from './modules/comissao-avancada/comissao-avancada.routes'
import { comissaoAgentesRoutes } from './modules/comissao-agentes/comissao-agentes.routes'
import { workflowAprovacaoRoutes } from './modules/workflow-aprovacao/workflow-aprovacao.routes'
import { forcaVendasRoutes } from './modules/forca-vendas/forca-vendas.routes'
import { bonificacaoRoutes } from './modules/bonificacao/bonificacao.routes'
import { vendaEncomendaRoutes } from './modules/venda-encomenda/venda-encomenda.routes'
import { vendaConsignadaRoutes } from './modules/venda-consignada/venda-consignada.routes'
import { integracaoEcommerceRoutes } from './modules/integracao-ecommerce/integracao-ecommerce.routes'
import { aiRoutes } from './modules/ai/ai.routes'
import { pdvRoutes } from './modules/pdv/pdv.routes'

// Módulo Agenda unificado (coexiste com agenda-wms e agenda-doca)
import { agendaRoutes } from './modules/agenda/agenda.routes'
import { agendaTimelineRoutes } from './modules/agenda/agenda-timeline.routes'
import { agendaBloqueiosRoutes } from './modules/agenda/agenda-bloqueios.routes'
import { agendaConfigRoutes } from './modules/agenda/agenda-config.routes'
import { agendaEstatisticasRoutes } from './modules/agenda/agenda-estatisticas.routes'
import { ondaSeparacaoRoutes } from './modules/onda-separacao/onda-separacao.routes'
import { itemSeparacaoRoutes } from './modules/item-separacao/item-separacao.routes'
import { conferenciaSaidaRoutes } from './modules/conferencia-saida/conferencia-saida.routes'
import { volumeRoutes } from './modules/volume/volume.routes'
import { carregamentoRoutes } from './modules/carregamento/carregamento.routes'
import { posicionamentoRoutes } from './modules/posicionamento/posicionamento.routes'
import { portariaRoutes } from './modules/portaria/portaria.routes'
import { manutencaoEstoqueRoutes } from './modules/manutencao-estoque/manutencao-estoque.routes'
import { almoxarifadoRoutes } from './modules/almoxarifado/almoxarifado.routes'
import { conferenciaEntradaRoutes } from './modules/conferencia/conferencia-entrada.routes'
import { wmsConfigMenusRoutes } from './modules/wms-config-menus/wms-config-menus.routes'
import { hierarquiaMercadologicaRoutes } from './modules/hierarquia-mercadologica/hierarquia.routes'
import { hierarquiaRelatorioRoutes } from './modules/hierarquia-mercadologica/hierarquia-relatorio.routes'
import { hierarquiaMigracaoRoutes } from './modules/hierarquia-mercadologica/hierarquia-migracao.routes'
import { filaExcecoesRoutes } from './modules/fila-excecoes/fila-excecoes.routes'
import { enderecamentoWmsRoutes } from './modules/enderecamento/enderecamento-wms.routes'
import { etiquetaRoutes } from './modules/etiqueta/etiqueta.routes'
import { ordemServicoWmsRoutes } from './modules/ordem-servico-wms/ordem-servico-wms.routes'
import { pendenciaLogisticaRoutes } from './modules/pendencia-logistica/pendencia-logistica.routes'
import { apiKeyRoutes } from './modules/integracao/api-key.routes'
import { integracaoRoutes } from './modules/integracao/integracao.routes'
import { webhookRoutes } from './modules/integracao/webhook.routes'
import { dashboardWmsRoutes } from './modules/dashboard-wms/dashboard-wms.routes'
import { inventarioRoutes } from './modules/inventario/inventario.routes'
import { relatoriosWmsRoutes } from './modules/relatorios-wms/relatorios-wms.routes'
import { auditoriaRoutes } from './modules/auditoria/auditoria.routes'
import { securityDashboardRoutes } from './modules/auditoria/security-dashboard.routes'
import { ressuprimentoRoutes } from './modules/ressuprimento/ressuprimento.routes'
import { dadosLogisticosRoutes } from './modules/dados-logisticos/dados-logisticos.routes'
import { websocketRoutes } from './modules/websocket/websocket.routes'
import { fichaOperacionalRoutes } from './modules/ficha-operacional/ficha-operacional.routes'
import { ocrRoutes } from './modules/ocr/ocr.routes'
import { scannerRoutes } from './modules/scanner/scanner.routes'
import { stockViewRoutes } from './modules/estoque/stock-view.routes'
import { kardexRoutes } from './modules/estoque/kardex.routes'
import { mapaCarregamentoRoutes } from './modules/mapa-carregamento/mapa-carregamento.routes'
import { relatorioExpedicaoRoutes } from './modules/relatorio-expedicao/relatorio-expedicao.routes'
import { deparaFornecedorRoutes } from './modules/depara-fornecedor/depara-fornecedor.routes'
import { importarXmlDeparaRoutes } from './modules/nota-entrada/importar-xml-depara.routes'
import { capacidadeNivelRoutes } from './modules/capacidade-nivel/capacidade-nivel.routes'
import { enderecamentoInteligenteRoutes } from './modules/enderecamento-inteligente/enderecamento-inteligente.routes'
import { wmsPutawayConfigRoutes } from './modules/enderecamento-inteligente/wms-putaway-config'
import { formatoEnderecoRoutes } from './modules/formato-endereco/formato-endereco.routes'
import { geoRoutes } from './modules/geolocalizacao/geo.routes'
import { cceRoutes } from './modules/cce/cce.routes'
import { configEmailFiscalRoutes } from './modules/config-email-fiscal/config-email-fiscal.routes'
import { configSmtpRoutes } from './modules/config-smtp/config-smtp.routes'
import { configIntegracaoRoutes } from './modules/config-integracao/config-integracao.routes'
import { pendenciaCceRoutes } from './modules/pendencia-cce/pendencia-cce.routes'
import { pendenciaCceExternaRoutes } from './modules/pendencia-cce/pendencia-cce-externa.routes'
import { fiscalRoutes } from './modules/fiscal/fiscal.routes'

// Fase 1 — Profissionalização WMS
import { crossDockRoutes } from './modules/cross-dock/cross-dock.routes'
import { logisticaReversaRoutes } from './modules/logistica-reversa/logistica-reversa.routes'
import { kpiRoutes } from './modules/kpi/kpi.routes'
import { agendaDocaRoutes } from './modules/agenda-doca/agenda-doca.routes'
import { etiquetasZplRoutes } from './modules/etiquetas-zpl/etiquetas-zpl.routes'
import { iniciarKpiWorker } from './modules/kpi/kpi.worker'
import { iniciarEtiquetasWorker } from './modules/etiquetas-zpl/etiquetas-zpl.worker'
import { startFaturamentoWorker } from './modules/faturamento/faturamento.worker'
import { startLmsWorker } from './modules/lms/lms.worker'
import { startMultiCdWorker } from './modules/multi-cd/multi-cd.worker'
import { startPatioWorker } from './modules/patio/patio.worker'

// Fase 2 — Escalar WMS
import { faturamentoRoutes } from './modules/faturamento/faturamento.routes'
import { pickingZonaRoutes } from './modules/picking-zona/picking-zona.routes'
import { lmsRoutes } from './modules/lms/lms.routes'
import { patioRoutes } from './modules/patio/patio.routes'
import { chamadaDocaRoutes } from './modules/patio/chamada-doca.routes'
import { painelOperacionalRoutes } from './modules/painel-operacional/painel-operacional.routes'
import { multiCdRoutes } from './modules/multi-cd/multi-cd.routes'
import { bloqueioWmsRoutes } from './modules/bloqueio-wms/bloqueio-wms.routes'
import { wmsStandaloneConfigRoutes } from './modules/wms-standalone/wms-standalone.routes'
import { wmsApiIntegracaoRoutes } from './modules/wms-standalone/wms-api-integracao.routes'
import { wmsAuthRoutes } from './modules/wms-standalone/wms-auth.routes'

// Fase 3 — Diferenciar WMS
import { demandaRoutes } from './modules/demanda/demanda.routes'
import { portalRoutes } from './modules/portal/portal.routes'
import { biRoutes } from './modules/bi/bi.routes'
import { waveRoutes } from './modules/wave/wave.routes'
import { startDemandaWorker } from './modules/demanda/demanda.worker'
import { startPortalWorker } from './modules/portal/portal.worker'
import { startBiWorkers } from './modules/bi/bi.worker'
import { startWaveWorker } from './modules/wave/wave.worker'

// Financeiro Vizor — billing do SaaS (recálculo diário de inadimplência)
import { startRecalculoFinanceiroScheduler } from './modules/financeiro-vizor/recalculo-financeiro.scheduler'

// PCP — Planejamento e Controle da Produção
import { centroProducaoRoutes } from './modules/centro-producao/centro-producao.routes'
import { tipoProcessoRoutes } from './modules/tipo-processo/tipo-processo.routes'
import { recursoProducaoRoutes } from './modules/recurso-producao/recurso-producao.routes'
import { turnoProducaoRoutes } from './modules/turno-producao/turno-producao.routes'
import { estruturaProdutoRoutes } from './modules/estrutura-produto/estrutura-produto.routes'
import { roteiroProducaoRoutes } from './modules/roteiro-producao/roteiro-producao.routes'
import { atributoGraficoRoutes } from './modules/atributo-grafico/atributo-grafico.routes'
import { conversaoUnidadesRoutes } from './modules/pcp/conversao-unidades.routes'
import { controleBobinaRoutes } from './modules/pcp/controle-bobina.routes'
import { estoqueTerceirosRoutes } from './modules/pcp/estoque-terceiros.routes'
import { paletizacaoRoutes } from './modules/pcp/paletizacao.routes'
import { configuracaoPcpRoutes } from './modules/pcp/configuracao-pcp.routes'
import { perfilOperacionalRoutes } from './modules/pcp/perfil-operacional/perfil-operacional.routes'
import { pedidosAndamentoRoutes } from './modules/pcp/pedidos-andamento/pedidos-andamento.routes'
import { ajusteProducaoRoutes } from './modules/pcp/ajuste-producao/ajuste-producao.routes'
import { versaoProducaoRoutes } from './modules/pcp/versao-producao/versao-producao.routes'
import { variacaoProducaoRoutes } from './modules/pcp/variacao-producao/variacao-producao.routes'
import { permissoesPcpRoutes } from './modules/pcp/permissoes-pcp.routes'
import { calculoConsumoGraficoRoutes } from './modules/pcp/calculo-consumo-grafico.routes'
import { agenteApiKeyRoutes } from './modules/pcp/importador-calcgraf/agente-api-key.routes'
import { importadorCalcgrafRoutes } from './modules/pcp/importador-calcgraf/importador-calcgraf.routes'
import { alteracaoOpPendenteRoutes } from './modules/pcp/importador-calcgraf/alteracao-op-pendente.routes'
import { etapaOperacionalRoutes } from './modules/pcp/etapa-operacional.routes'
import { dashboardUnificadoRoutes } from './modules/pcp/dashboard-unificado.routes'
import { apontamentosBiRoutes } from './modules/pcp/apontamentos-bi/apontamentos-bi.routes'
import { gerencialCadastrosRoutes } from './modules/pcp/gerencial/gerencial-cadastros.routes'
import { relatorioProducaoRoutes } from './modules/pcp/gerencial/relatorio-producao.routes'
import { timelineProducaoRoutes } from './modules/pcp/timeline-producao.routes'
import { visaoGeralProgramacaoRoutes } from './modules/pcp/visao-geral-programacao.routes'
import { excecaoTurnoRoutes } from './modules/pcp/excecao-turno.routes'
import { orcamentoGraficoRoutes } from './modules/orcamento-grafico/orcamento-grafico.routes'
import { hierarquiaRoutes } from './modules/orcamento-grafico/hierarquia/hierarquia.routes'
import { calculoGraficoRoutes, preCalculoPdfRoutes } from './modules/orcamento-grafico/calculo-grafico/calculo-grafico.routes'
import { cadastrosGraficosRoutes } from './modules/orcamento-grafico/cadastros-graficos'
import { linhaProdutoRoutes } from './modules/orcamento-grafico/cadastros/linha-produto.routes'
import { clienteBuscaRoutes } from './modules/orcamento-grafico/cadastros/cliente-busca.routes'
import { materialMicroonduladoRoutes } from './modules/orcamento-grafico/cadastros/material-microondulado.routes'
import { coberturaTintaRoutes } from './modules/orcamento-grafico/cadastros/cobertura-tinta.routes'
import { acabadosRoutes } from './modules/orcamento-grafico/cadastros/acabados.routes'
import { orcamentoClientePrazoRoutes } from './modules/orcamento-grafico/orcamento-cliente-prazo.routes'
import { processoImpressaoRoutes } from './modules/orcamento-grafico/cadastros/processo-impressao.routes'
import { materialAcabamentoRoutes } from './modules/orcamento-grafico/cadastros/material-acabamento.routes'
import { templatePropostaRoutes } from './modules/orcamento-grafico/template-proposta.routes'
import { permissoesComercialRoutes } from './modules/orcamento-grafico/permissoes-comercial.routes'
import { fluxoOperacaoRoutes } from './modules/orcamento-grafico/fluxo-operacao/fluxo-operacao.routes'
import { propostaEditadaRoutes } from './modules/orcamento-grafico/proposta-editada/proposta-editada.routes'
import { matrizFacaRoutes } from './modules/orcamento-grafico/matriz-faca/matriz-faca.routes'
import { catalogoItensComercialRoutes } from './modules/orcamento-grafico/pedido-proposta/catalogo-itens-comercial.routes'
import { erpMensagensRepRoutes } from './modules/portal-rep/acompanhamento/mensagens.routes'
import { erpAlteracoesRepRoutes } from './modules/portal-rep/solicitacao/alteracao-solicitacao.routes'
import { propostaPublicaRoutes } from './modules/portal-rep/solicitacao/portal-rep-proposta.routes'
import { dadosOpRoutes } from './modules/pcp/dados-op/dados-op.routes'
import { pedidoPropostaRoutes } from './modules/orcamento-grafico/pedido-proposta/pedido-proposta.routes'
import { pedidoStatusRoutes } from './modules/orcamento-grafico/pedido-proposta/pedido-status.routes'
import { conferenciaCalculoRoutes, pinAprovacaoRoutes } from './modules/orcamento-grafico/handoff-comercial/conferencia-calculo.routes'
import { efetivacaoRoutes } from './modules/orcamento-grafico/handoff-comercial/efetivacao.routes'
import { aprovacaoArteRoutes } from './modules/orcamento-grafico/pedido-proposta/aprovacao-arte.routes'
import { aprovacaoArtePublicaRoutes } from './modules/orcamento-grafico/pedido-proposta/aprovacao-arte-publica.routes'
import { preImpressaoRoutes } from './modules/orcamento-grafico/pedido-proposta/pre-impressao.routes'
import { centralProdutoRoutes } from './modules/comercial/central-produto/central-produto.routes'
import { templateVisualRoutes } from './modules/orcamento-grafico/template-visual/template-visual.routes'
import { configuradorGraficoRoutes } from './modules/configurador-grafico/configurador-grafico.routes'
import { acompanhamentoClienteRoutes } from './modules/pcp/acompanhamento-cliente.routes'
import { importacaoOpRoutes } from './modules/pcp/importacao-op/importacao-op.routes'
import { requisicaoCorteRoutes } from './modules/pcp/requisicao-corte.routes'
import { adminPcpRoutes } from './modules/pcp/admin-pcp.routes'
import { analiseProducaoRoutes } from './modules/pcp/analise-producao/analise-producao.routes'
import { mapaCustoRoutes } from './modules/pcp/mapa-custo/mapa-custo.routes'
import { analiseGerencialRoutes } from './modules/pcp/analise-gerencial/analise-gerencial.routes'
import { gerencialRoutes } from './modules/gerencial/gerencial.routes'
import { firebaseAuthAdapter } from './middleware/firebase-auth-adapter'
import { ordemProducaoRoutes } from './modules/ordem-producao/ordem-producao.routes'
import { variacoesEntregaRoutes } from './modules/ordem-producao/variacoes-entrega.routes'
import { liberacaoMaterialRoutes } from './modules/liberacao-material/liberacao-material.routes'
import { apontamentoProducaoRoutes } from './modules/apontamento-producao/apontamento-producao.routes'

// Orçamento Gráfico — Cadastros base de orçamento (importado acima)

// Sistema de Notificações
import { notificacaoRoutes } from './modules/notificacao/notificacao.routes'

// Financeiro Vizor — billing do SaaS (exclusivo do SUPER_ADMIN)
import { financeiroVizorRoutes } from './modules/financeiro-vizor/financeiro-vizor.routes'

// Checkout de Apontamento — app web separado do ERP (Terminal + PIN)
import { checkoutAuthRoutes } from './modules/checkout/checkout-auth.routes'
import { checkoutRoutes } from './modules/checkout/checkout.routes'
import { loginOperadorRoutes } from './modules/checkout/login-operador.routes'
import { dispositivoRoutes } from './modules/checkout/dispositivo.routes'
import { contadorPcpRoutes } from './modules/checkout/contador-pcp.routes'

// Portal do Representante — módulo completo (auth separada, rotas próprias)
import { portalRepRoutes } from './modules/portal-rep/index'

import { registerTenantContext } from './middleware/tenant-context'
import { registerSecurityAuditHook } from './middleware/security-audit'
import { registerReadOnlyGuard } from './modules/financeiro-vizor/read-only-guard'
import multipart from '@fastify/multipart'

const app = Fastify({ logger: true, bodyLimit: 5 * 1024 * 1024 }) // 5MB para suportar upload de avatar base64

// ── Tratamento global de erros de validação (Zod) ──
// Sem isto, um corpo inválido (ex.: enum fora dos valores aceitos) estourava
// como HTTP 500 genérico em qualquer rota que valida com Zod — o correto é
// 400 (erro do cliente). Handler global evita ter que envolver cada rota em
// try/catch. Demais erros seguem o fluxo padrão do Fastify.
app.setErrorHandler((error: any, request, reply) => {
  // ZodError expõe `issues` (array de problemas de validação).
  const issues = error?.issues
  const isZod = error?.name === 'ZodError' || Array.isArray(issues)
  if (isZod) {
    const detalhes = (issues || []).map((i: any) => ({
      campo: Array.isArray(i.path) ? i.path.join('.') : String(i.path ?? ''),
      mensagem: i.message,
    }))
    // Compõe uma mensagem LEGÍVEL com os campos que falharam, em vez do genérico
    // "Dados inválidos" — assim a tela mostra exatamente o que corrigir
    // (ex.: "Dados inválidos: gramatura (Expected number, received nan); precoKg
    // (obrigatório)"). O array `issues` continua disponível para consumo
    // estruturado pelo frontend.
    const resumo = detalhes
      .map((d: { campo: string; mensagem: string }) =>
        d.campo ? `${d.campo}: ${d.mensagem}` : d.mensagem,
      )
      .join('; ')
    return reply.status(400).send({
      message: resumo ? `Dados inválidos — ${resumo}` : 'Dados inválidos',
      code: 'VALIDATION_ERROR',
      issues: detalhes,
    })
  }
  // Erros com statusCode explícito (ex.: throw { statusCode, message }).
  const statusCode = error?.statusCode
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
    return reply.status(statusCode).send({ message: error.message })
  }
  // Demais: logar e responder 500 genérico (comportamento padrão preservado).
  request.log.error(error)
  return reply.status(500).send({ message: 'Erro interno do servidor' })
})

async function bootstrap() {
  // ── Segurança: JWT_SECRET obrigatório em produção ──
  const JWT_SECRET = process.env.JWT_SECRET
  if (!JWT_SECRET && process.env.NODE_ENV === 'production') {
    throw new Error('❌ JWT_SECRET é obrigatório em produção. Configure a variável de ambiente.')
  }

  // ── Segurança: CORS restrito a origens permitidas ──
  const allowedOrigins = [
    'https://visiofav-front-wofr.vercel.app',
    'https://app.vizorerp.com.br',
    'https://visiofab-checkout.vercel.app',
    'https://checkout.vizorerp.com.br',
    'https://representante.vizorerp.com.br',
    'http://localhost:3000',
    'http://localhost:3001',
  ]
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.includes(origin)) {
        cb(null, true)
      } else {
        cb(new Error('CORS: Origem não permitida'), false)
      }
    },
    credentials: true,
  })

  await app.register(jwt, { secret: JWT_SECRET || 'dev-secret-only-for-local' })

  // ── Segurança: Cookies httpOnly para tokens de autenticação ──
  await app.register(cookie, {
    secret: JWT_SECRET || 'dev-cookie-secret',
    parseOptions: {},
  })

  // ── Segurança: Headers de proteção (XSS, Clickjacking, Sniffing) ──
  await app.register(helmet, {
    contentSecurityPolicy: false, // Desabilitar CSP pois é API (não serve HTML)
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // Permitir recursos cross-origin
  })

  // ── Segurança: Rate Limiting global (proteção contra brute-force e DDoS) ──
  // Em desenvolvimento (localhost), limite mais alto para não bloquear testes
  const isDev = !process.env.NODE_ENV || process.env.NODE_ENV !== 'production'
  await app.register(rateLimit, {
    max: isDev ? 1000 : 200,
    timeWindow: '1 minute',
    // Limites mais restritivos aplicados por rota abaixo
  })

  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } })

  registerTenantContext(app)

  // ── Segurança: Auditoria automática de eventos de segurança ──
  registerSecurityAuditHook(app)

  // ── Financeiro Vizor: guard central de somente-leitura (choke point único) ──
  // Registro ÚNICO e transversal do enforcement do estágio de cobrança de cada
  // empresa cliente. Como o tenant-context, é um `preHandler` global no `app`
  // (roda depois de TODA a fase `onRequest`, incluindo o `authenticate` de cada
  // módulo), garantindo que `request.user` já esteja populado quando o guard lê
  // o `statusFinanceiro` da empresa da sessão. Cobre todos os módulos
  // operacionais registrados abaixo, com allowlist para auth/seleção de
  // empresa/módulo financeiro/perfil próprio (ver read-only-guard.ts).
  registerReadOnlyGuard(app)

  // Adapter Firebase Auth (período de migração)
  app.addHook('onRequest', firebaseAuthAdapter)

  // Auth
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(usuarioRoutes, { prefix: '/api/usuarios' })
  await app.register(preferenciasRoutes, { prefix: '/api/usuarios' })

  // Log de Acesso (rastreio de acesso a módulos — leitura só SUPER_ADMIN)
  await app.register(acessoLogRoutes, { prefix: '/api/acesso-log' })

  // Notificações
  await app.register(notificacaoRoutes, { prefix: '/api/notificacoes' })

  // Seleção de empresa (pré-módulo — sem moduloGuard)
  await app.register(empresaSelectorRoutes, { prefix: '/api/empresas' })

  // Financeiro Vizor — billing do SaaS (exclusivo do SUPER_ADMIN)
  await app.register(financeiroVizorRoutes, { prefix: '/api/financeiro-vizor' })

  // Módulo Vendas — Vendedores
  await app.register(vendedorRoutes, { prefix: '/api/vendedores' })

  // Módulo Compras
  await app.register(pedidoCompraRoutes, { prefix: '/api/pedidos-compra' })
  await app.register(compraRoutes, { prefix: '/api/compras' })

  // Módulo Vendas — Tabela de Preço
  await app.register(tabelaPrecoRoutes, { prefix: '/api/tabelas-preco' })
  await app.register(pedidoVendaRoutes, { prefix: '/api/pedidos-venda' })
  await app.register(vendaRoutes, { prefix: '/api/vendas' })
  await app.register(orcamentoRoutes, { prefix: '/api/orcamentos' })
  await app.register(devolucaoVendaRoutes, { prefix: '/api/devolucoes-venda' })
  await app.register(relatoriosVendasRoutes, { prefix: '/api/relatorios/vendas' })

  // Módulo Vendas — Avançado
  await app.register(campanhaDescontoRoutes, { prefix: '/api/campanhas-desconto' })
  await app.register(comissaoAvancadaRoutes, { prefix: '/api/comissoes-avancadas' })
  await app.register(comissaoAgentesRoutes, { prefix: '/api/comissoes-agentes' })
  await app.register(workflowAprovacaoRoutes, { prefix: '/api/workflow-aprovacao' })
  await app.register(forcaVendasRoutes, { prefix: '/api/forca-vendas' })
  await app.register(bonificacaoRoutes, { prefix: '/api/bonificacoes' })
  await app.register(vendaEncomendaRoutes, { prefix: '/api/vendas-encomenda' })
  await app.register(vendaConsignadaRoutes, { prefix: '/api/vendas-consignadas' })
  await app.register(integracaoEcommerceRoutes, { prefix: '/api/integracao-ecommerce' })

  // Módulo PDV — Ponto de Venda
  await app.register(pdvRoutes, { prefix: '/api/pdv' })

  // Vizor AI — Assistente Inteligente
  await app.register(aiRoutes, { prefix: '/api/ai' })

  // Módulo Financeiro
  await app.register(contaPagarRoutes, { prefix: '/api/contas-pagar' })
  await app.register(contaReceberRoutes, { prefix: '/api/contas-receber' })
  await app.register(financeiroRoutes, { prefix: '/api/financeiro' })
  await app.register(controleFinanceiroRoutes, { prefix: '/api/financeiro/controle' })
  await app.register(financeiroCobrancaRoutes, { prefix: '/api/financeiro-cobranca' })
  await app.register(pixWebhookRoutes, { prefix: '/api/pix-webhook' })

  // Módulo Fiscal — NF-e
  await app.register(nfeRoutes, { prefix: '/api/nfe' })
  await app.register(cteRoutes, { prefix: '/api/cte' })
  await app.register(cceRoutes, { prefix: '/api/cce' })

  // Módulo Fiscal — Plugin completo (motor tributário, emissor, SPED, apuração, cadastros, etc.)
  await app.register(fiscalRoutes, { prefix: '/api/fiscal' })

  // Integração WMS
  await app.register(dashboardWmsRoutes, { prefix: '/api/dashboard-wms' })
  await app.register(inventarioRoutes, { prefix: '/api/inventarios' })
  await app.register(relatoriosWmsRoutes, { prefix: '/api/relatorios-wms' })
  await app.register(auditoriaRoutes, { prefix: '/api/auditoria' })
  await app.register(securityDashboardRoutes, { prefix: '/api/seguranca' })
  await app.register(ressuprimentoRoutes, { prefix: '/api/ressuprimento' })
  await app.register(dadosLogisticosRoutes, { prefix: '/api/dados-logisticos' })
  await app.register(agendaWmsRoutes, { prefix: '/api/agenda-wms' })

  // Módulo Agenda unificado (coexiste com agenda-wms e agenda-doca para backward compatibility)
  await app.register(agendaRoutes, { prefix: '/api/agenda' })
  await app.register(agendaTimelineRoutes, { prefix: '/api/agenda' })
  await app.register(agendaBloqueiosRoutes, { prefix: '/api/agenda/bloqueios' })
  await app.register(agendaConfigRoutes, { prefix: '/api/agenda/config' })
  await app.register(agendaEstatisticasRoutes, { prefix: '/api/agenda/estatisticas' })
  await app.register(ondaSeparacaoRoutes, { prefix: '/api/ondas-separacao' })
  await app.register(itemSeparacaoRoutes, { prefix: '/api/itens-separacao' })
  await app.register(conferenciaSaidaRoutes, { prefix: '/api/conferencias-saida' })
  await app.register(volumeRoutes, { prefix: '/api/volumes' })
  await app.register(carregamentoRoutes, { prefix: '/api/carregamentos' })
  await app.register(mapaCarregamentoRoutes, { prefix: '/api/mapas-carregamento' })
  await app.register(relatorioExpedicaoRoutes, { prefix: '/api/relatorios/expedicao' })
  await app.register(posicionamentoRoutes, { prefix: '/api/posicionamento' })
  await app.register(portariaRoutes, { prefix: '/api/portaria' })
  await app.register(manutencaoEstoqueRoutes, { prefix: '/api/manutencao-estoque' })
await app.register(almoxarifadoRoutes, { prefix: '/api/almoxarifado' })
  await app.register(conferenciaEntradaRoutes, { prefix: '/api/conferencia-entrada' })
  await app.register(configEmailFiscalRoutes, { prefix: '/api/config-email-fiscal' })
  await app.register(configSmtpRoutes, { prefix: '/api/config-smtp' })
  await app.register(pendenciaCceRoutes, { prefix: '/api/pendencias-cce' })
  await app.register(filaExcecoesRoutes, { prefix: '/api/fila-excecoes' })
  await app.register(enderecamentoWmsRoutes, { prefix: '/api/enderecamento-wms' })
  await app.register(etiquetaRoutes, { prefix: '/api/etiquetas' })
  await app.register(ordemServicoWmsRoutes, { prefix: '/api/os-wms' })
  await app.register(pendenciaLogisticaRoutes, { prefix: '/api/pendencias-logisticas' })
  await app.register(capacidadeNivelRoutes, { prefix: '/api/capacidades-nivel' })
  await app.register(enderecamentoInteligenteRoutes, { prefix: '/api/enderecamento-inteligente' })
  await app.register(wmsPutawayConfigRoutes, { prefix: '/api/wms/putaway' })
  await app.register(wmsConfigMenusRoutes, { prefix: '/api/wms' })
  await app.register(hierarquiaMercadologicaRoutes, { prefix: '/api/hierarquia-mercadologica' })
  await app.register(hierarquiaRelatorioRoutes, { prefix: '/api/hierarquia-mercadologica/relatorio' })
  await app.register(hierarquiaMigracaoRoutes, { prefix: '/api/hierarquia-mercadologica/migracao' })
  await app.register(formatoEnderecoRoutes, { prefix: '/api/formato-endereco' })

  // Módulo Geolocalização — Roteirização
  await app.register(geoRoutes, { prefix: '/api/geo' })

  // Fase 1 — Profissionalização WMS
  await app.register(crossDockRoutes, { prefix: '/api/cross-dock' })
  await app.register(logisticaReversaRoutes, { prefix: '/api/logistica-reversa' })
  await app.register(kpiRoutes, { prefix: '/api/kpi' })
  await app.register(agendaDocaRoutes, { prefix: '/api/agenda-doca' })
  await app.register(etiquetasZplRoutes, { prefix: '/api/etiquetas-zpl' })

  // Fase 2 — Escalar WMS
  await app.register(faturamentoRoutes, { prefix: '/api/faturamento' })
  await app.register(pickingZonaRoutes, { prefix: '/api/picking-zona' })
  await app.register(lmsRoutes, { prefix: '/api/lms' })
  await app.register(patioRoutes, { prefix: '/api/patio' })
  await app.register(chamadaDocaRoutes, { prefix: '/api/patio/chamada-doca' })
  await app.register(painelOperacionalRoutes, { prefix: '/api/painel-operacional' })
  await app.register(multiCdRoutes, { prefix: '/api/multi-cd' })

  // Fase 2.5 — Bloqueio Hierárquico, Quarentena, Compatibilidade, Picking Avançado
  await app.register(bloqueioWmsRoutes, { prefix: '/api/bloqueio-wms' })

  // WMS Standalone — Configuração e API de Integração
  await app.register(wmsStandaloneConfigRoutes, { prefix: '/api/wms-standalone' })
  await app.register(wmsApiIntegracaoRoutes, { prefix: '/api/v1/wms' })
  await app.register(wmsAuthRoutes, { prefix: '/api/wms-auth' })

  // Fase 3 — Diferenciar WMS
  await app.register(demandaRoutes, { prefix: '/api/demanda' })
  await app.register(portalRoutes, { prefix: '/api/portal' })
  await app.register(biRoutes, { prefix: '/api/bi' })
  await app.register(waveRoutes, { prefix: '/api/wave' })

  // Checkout de Apontamento — app web separado do ERP (Terminal + PIN),
  // escopo de token dedicado (CHECKOUT_OPERADOR), rejeitado pelas demais
  // rotas do ERP. Os dois módulos compartilham o mesmo prefixo de
  // primeiro nível porque cada um declara paths internos distintos e sem
  // colisão (checkout-auth.routes.ts: /auth/sessao*, /operador/identificar;
  // checkout.routes.ts: /painel, /etapas/..., /apontamentos/...,
  // /pendencias-material/..., /supervisor/...).
  await app.register(checkoutAuthRoutes, { prefix: '/api/checkout' })
  await app.register(checkoutRoutes, { prefix: '/api/checkout' })
await app.register(loginOperadorRoutes, { prefix: '/api/checkout' })
await app.register(dispositivoRoutes, { prefix: '/api/pcp/dispositivos' })

  // Portal do Representante — módulo completo (autenticação JWT separada, scope 'portal-rep')
  await app.register(portalRepRoutes, { prefix: '/api/portal-rep' })

  // Módulo PCP — Planejamento e Controle da Produção
  await app.register(centroProducaoRoutes, { prefix: '/api/centros-producao' })
  await app.register(tipoProcessoRoutes, { prefix: '/api/tipos-processo' })
  await app.register(recursoProducaoRoutes, { prefix: '/api/recursos-producao' })
  await app.register(turnoProducaoRoutes, { prefix: '/api/turnos-producao' })
  await app.register(estruturaProdutoRoutes, { prefix: '/api/estruturas-produto' })
  await app.register(roteiroProducaoRoutes, { prefix: '/api/roteiros-producao' })
  await app.register(atributoGraficoRoutes, { prefix: '/api/atributos-graficos' })
  await app.register(ordemProducaoRoutes, { prefix: '/api/ordens-producao' })
  await app.register(variacoesEntregaRoutes, { prefix: '/api/ordens-producao' })
  await app.register(liberacaoMaterialRoutes, { prefix: '/api/liberacoes-material' })
  await app.register(apontamentoProducaoRoutes, { prefix: '/api/apontamentos-producao' })
  await app.register(conversaoUnidadesRoutes, { prefix: '/api/pcp' })
  await app.register(controleBobinaRoutes, { prefix: '/api/pcp' })
  await app.register(estoqueTerceirosRoutes, { prefix: '/api/pcp' })
  await app.register(paletizacaoRoutes, { prefix: '/api/pcp' })
  await app.register(configuracaoPcpRoutes, { prefix: '/api/pcp' })
await app.register(perfilOperacionalRoutes, { prefix: '/api/pcp/perfis-operacionais' })
  await app.register(pedidosAndamentoRoutes, { prefix: '/api/pcp/pedidos-andamento' })
  await app.register(ajusteProducaoRoutes, { prefix: '/api/pcp/pedidos-andamento' })
  await app.register(versaoProducaoRoutes, { prefix: '/api/pcp/pedidos-andamento' })
  await app.register(variacaoProducaoRoutes, { prefix: '/api/pcp/pedidos-andamento' })
  // permissoesPcpRoutes agora embutido dentro de configuracaoPcpRoutes
  await app.register(calculoConsumoGraficoRoutes, { prefix: '/api/pcp' })
  await app.register(etapaOperacionalRoutes, { prefix: '/api/pcp' })
  await app.register(dashboardUnificadoRoutes, { prefix: '/api/pcp' })
  // Apontamentos — Dashboards/Relatórios/Metas (spec pcp-apontamentos-dashboards-relatorios)
  await app.register(apontamentosBiRoutes, { prefix: '/api/pcp' })
  // Gerencial — metas por processo, códigos de parada e relatório mensal de produção
  await app.register(gerencialCadastrosRoutes, { prefix: '/api/pcp' })
  await app.register(relatorioProducaoRoutes, { prefix: '/api/pcp' })
  await app.register(timelineProducaoRoutes, { prefix: '/api/pcp' })
  await app.register(visaoGeralProgramacaoRoutes, { prefix: '/api/pcp' })
  await app.register(excecaoTurnoRoutes, { prefix: '/api/pcp' })
  await app.register(orcamentoGraficoRoutes, { prefix: '/api/orcamento-grafico' })
  // Hierarquia Orçamento → Item → Plano (leituras, totalizador, cópia). Rotas novas, sem conflito
  // com orcamento-grafico.routes.ts (paths distintos: itens-resumo, comissoes, fechamento-totalizador,
  // GET /:id/itens/:itemId, .../dados-item, POST .../copiar).
  await app.register(hierarquiaRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(calculoGraficoRoutes, { prefix: '/api/calculo-grafico' })
  // PDF do Pré-Cálculo: plugin sem hook global (aceita ?token= na query)
  await app.register(preCalculoPdfRoutes, { prefix: '/api/calculo-grafico' })
  // Cadastros novos do orçamento gráfico (paridade Calcgraf — Req 6/10/11/12)
  await app.register(linhaProdutoRoutes, { prefix: '/api/orcamento-grafico/linhas-produto' })
  await app.register(clienteBuscaRoutes, { prefix: '/api/orcamento-grafico/clientes' })
  await app.register(materialMicroonduladoRoutes, { prefix: '/api/orcamento-grafico/materiais-microondulado' })
  await app.register(coberturaTintaRoutes, { prefix: '/api/orcamento-grafico/coberturas-tinta' })
  await app.register(acabadosRoutes, { prefix: '/api/orcamento-grafico/acabados' })
  await app.register(orcamentoClientePrazoRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(processoImpressaoRoutes, { prefix: '/api/orcamento-grafico/processos-impressao' })
  await app.register(materialAcabamentoRoutes, { prefix: '/api/orcamento-grafico/materiais-acabamento' })
  // Cadastros e relações do orçamento gráfico (produtos, planos, relações, catálogo…)
  await app.register(cadastrosGraficosRoutes, { prefix: '/api/orcamento-grafico/cadastros' })
  await app.register(templatePropostaRoutes, { prefix: '/api/orcamento-grafico/templates-proposta' })
  await app.register(templateVisualRoutes, { prefix: '/api/orcamento-grafico/templates-visuais' })
  await app.register(permissoesComercialRoutes, { prefix: '/api/orcamento-grafico/comercial' })
  await app.register(fluxoOperacaoRoutes, { prefix: '/api/orcamento-grafico/comercial' })
  await app.register(matrizFacaRoutes, { prefix: '/api/orcamento-grafico/matrizes-faca' })
  await app.register(propostaEditadaRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(catalogoItensComercialRoutes, { prefix: '/api/orcamento-grafico/comercial' })
  await app.register(erpMensagensRepRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(erpAlteracoesRepRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(dadosOpRoutes, { prefix: '/api/pcp/dados-op' })
  await app.register(pedidoPropostaRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(pedidoStatusRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(conferenciaCalculoRoutes, { prefix: '/api/orcamento-grafico/comercial' })
  await app.register(efetivacaoRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(pinAprovacaoRoutes, { prefix: '/api/usuarios' })
  await app.register(aprovacaoArteRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(preImpressaoRoutes, { prefix: '/api/orcamento-grafico' })
  await app.register(centralProdutoRoutes, { prefix: '/api/comercial/central-produto' })
  await app.register(configuradorGraficoRoutes, { prefix: '/api/configurador-grafico' })
  await app.register(importacaoOpRoutes, { prefix: '/api/pcp' })
  await app.register(requisicaoCorteRoutes, { prefix: '/api/pcp' })
  await app.register(analiseProducaoRoutes, { prefix: '/api/pcp' })
  await app.register(mapaCustoRoutes, { prefix: '/api/pcp' })
  await app.register(agenteApiKeyRoutes, { prefix: '/api/pcp' })
  // Ingestão de OP do agente Calcgraf (hook agenteAuth, credencial de máquina)
  // → URL final: POST /api/pcp/ingest-op-calcgraf
  await app.register(importadorCalcgrafRoutes, { prefix: '/api/pcp' })
  // Revisão de alterações pendentes do Calcgraf (usuário do ERP, authenticate +
  // moduloGuard PCP) → GET/POST /api/pcp/alteracoes-op-pendentes...
  await app.register(alteracaoOpPendenteRoutes, { prefix: '/api/pcp' })
  await app.register(analiseGerencialRoutes, { prefix: '/api/pcp' })
  await app.register(gerencialRoutes, { prefix: '/api/gerencial' })
  // Histórico/correção de leituras de contador (perfil PCP/supervisor) —
  // spec checkout-contagem-por-contador, tasks 4.1–4.3.
  await app.register(contadorPcpRoutes, { prefix: '/api/pcp' })

  // Admin — Operações destrutivas (limpar dados)
  await app.register(adminPcpRoutes, { prefix: '/api/admin' })

  // Acompanhamento público (sem auth) — visão do cliente
  await app.register(acompanhamentoClienteRoutes, { prefix: '/api/acompanhamento' })
  // Proposta comercial por link assinado (sem auth) — o cliente abre o PDF
  await app.register(propostaPublicaRoutes, { prefix: '/api/publico/proposta' })
  // Aprovação de arte pública (sem auth) — decisão do cliente por token
  await app.register(aprovacaoArtePublicaRoutes, { prefix: '/api/aprovar-arte' })

  // Fichas Operacionais, OCR e Scanner
  await app.register(fichaOperacionalRoutes, { prefix: '/api/fichas-operacionais' })
  await app.register(ocrRoutes, { prefix: '/api/ocr' })
  await app.register(scannerRoutes, { prefix: '/api/scanner' })

  // Estoque — Visão de Saldo
  await app.register(stockViewRoutes, { prefix: '/api/estoque' })
  await app.register(kardexRoutes, { prefix: '/api/estoque' })

  // Configuração de Integração (Conferência)
  await app.register(configIntegracaoRoutes, { prefix: '/api/config-integracao' })

  // Integração Externa
  await app.register(apiKeyRoutes, { prefix: '/api/api-keys' })
  await app.register(integracaoRoutes, { prefix: '/api/v1/integracao' })
  await app.register(pendenciaCceExternaRoutes, { prefix: '/api/v1/integracao/pendencias-cce' })
  await app.register(webhookRoutes, { prefix: '/api/webhooks' })

  // Cadastros
  await app.register(centroDistRoutes, { prefix: '/api/centros-distribuicao' })
  await app.register(depositoRoutes, { prefix: '/api/depositos' })
  await app.register(zonaRoutes, { prefix: '/api/zonas' })
  await app.register(estruturaRoutes, { prefix: '/api/estruturas' })
  await app.register(formaArmazenagemRoutes, { prefix: '/api/formas-armazenagem' })
  await app.register(ambienteArmazenagemRoutes, { prefix: '/api/ambientes-armazenagem' })
  await app.register(classificacaoProdutoRoutes, { prefix: '/api/classificacoes-produto' })
  await app.register(produtoRoutes, { prefix: '/api/produtos' })
  await app.register(skuRoutes, { prefix: '/api/skus' })
  await app.register(funcaoRoutes, { prefix: '/api/funcoes' })
  await app.register(funcionarioRoutes, { prefix: '/api/funcionarios' })
  await app.register(equipamentoRoutes, { prefix: '/api/equipamentos' })
  await app.register(docaRoutes, { prefix: '/api/docas' })
  await app.register(enderecoRoutes, { prefix: '/api/enderecos' })
  await app.register(tipoCarroceriaRoutes, { prefix: '/api/tipos-carroceria' })
  await app.register(tipoCargaRoutes, { prefix: '/api/tipos-carga' })
  await app.register(veiculoRoutes, { prefix: '/api/veiculos' })
  await app.register(parametroRoutes, { prefix: '/api/parametros' })
  await app.register(fornecedorRoutes, { prefix: '/api/fornecedores' })
  await app.register(transportadoraRoutes, { prefix: '/api/transportadoras' })
  await app.register(rotaRoutes, { prefix: '/api/rotas' })
  await app.register(clienteRoutes, { prefix: '/api/clientes' })

  // Prospectar Clientes (admin) — leads B2B da base oficial de CNPJ
  await app.register(prospeccaoRoutes, { prefix: '/api/prospeccao' })

  // Operacional
  await app.register(notaEntradaRoutes, { prefix: '/api/notas-entrada' })
  await app.register(importarXmlRoutes, { prefix: '/api/notas-entrada' })
  await app.register(importarXmlDeparaRoutes, { prefix: '/api/notas-entrada' })
  await app.register(deparaFornecedorRoutes, { prefix: '/api/depara-fornecedor' })
  await app.register(conferenciaRoutes, { prefix: '/api/conferencias' })
  await app.register(saldoRoutes, { prefix: '/api/saldos' })
  await app.register(mapa3dRoutes, { prefix: '/api/mapa-3d' })
  await app.register(enderecamentoRoutes, { prefix: '/api/operacoes' })
  await app.register(ordemServicoRoutes, { prefix: '/api/ordens-servico' })

  // ── Seed de QA (habilitadores de teste) ──
  // Rota restrita: exige JWT + perfil SUPER_ADMIN (mesmo padrão de proteção do
  // adminPcpRoutes). Cria apenas dados de teste claramente marcados. Se a env
  // WMS_QA_SEED_KEY estiver definida, exige adicionalmente o header
  // x-qa-seed-key batendo com ela (camada extra opcional).
  await app.register(qaSeedRoutes, { prefix: '/api/qa-seed' })

  // Health check
  const BUILD_DATE = new Date().toISOString()
  app.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString(), buildDate: BUILD_DATE }))

  // Rota administrativa para corrigir constraint do DocumentoFiscal (inclui ambiente)
  // Chamar uma vez: POST /api/fix-constraint-ambiente
  app.post('/api/fix-constraint-ambiente', async (request, reply) => {
    try {
      const { prisma: p } = await import('./lib/prisma')
      // Dropar constraint antiga
      await p.$executeRawUnsafe(`ALTER TABLE "documento_fiscal" DROP CONSTRAINT IF EXISTS "documento_fiscal_empresa_id_tipo_serie_numero_key"`)
      // Dropar índice antigo (pode ter sido criado como index em vez de constraint)
      await p.$executeRawUnsafe(`DROP INDEX IF EXISTS "documento_fiscal_empresa_id_tipo_serie_numero_key"`)
      // Criar novo índice unique incluindo ambiente
      await p.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "documento_fiscal_empresa_id_tipo_serie_numero_ambiente_key" ON "documento_fiscal"("empresa_id", "tipo", "serie", "numero", "ambiente")`)
      return { sucesso: true, message: 'Constraint atualizada com sucesso. Agora produção e homologação têm numeração independente.' }
    } catch (err: any) {
      return reply.status(500).send({ message: err.message })
    }
  })

  // ── REMOVIDO: Endpoints admin com senha hardcoded (vulnerabilidade de segurança) ──
  // Os endpoints /api/admin/fix-columns, /api/admin/fix-admin e /api/admin/cleanup
  // foram removidos por expor senhas no código-fonte e permitir destruição de dados.
  // Use migrations (prisma migrate) para alterações de schema.
  // Use o módulo adminPcpRoutes para limpeza de dados (requer auth + perfil SUPER_ADMIN/ADMIN).

  // SSE (Server-Sent Events) para notificações em tempo real
  await app.register(websocketRoutes)

  const port = Number(process.env.PORT) || 3333
  await app.listen({ port, host: '0.0.0.0' })
  console.log(`🚀 VisioFab WMS API rodando em http://localhost:${port}`)

  // Iniciar workers de background
  iniciarKpiWorker()
  iniciarEtiquetasWorker()
  startFaturamentoWorker()
  startLmsWorker()
  startMultiCdWorker()
  startPatioWorker()
  startDemandaWorker()
  startPortalWorker()
  startBiWorkers()
  startWaveWorker()
  startRecalculoFinanceiroScheduler()
startReguaCobrancaScheduler()
}

bootstrap()
