/**
 * Serviço de Emissão de NF-e
 * Orquestra o fluxo completo: calcular tributos → gerar XML → validar XSD → assinar → transmitir SEFAZ
 *
 * - Armazena XML autorizado com protocolo quando cStat=100
 * - Armazena rejeição (cStat, xMotivo) quando rejeitada
 * - Ativa contingência após 3 falhas consecutivas de comunicação
 *
 * Requirements: 1.1, 1.2, 1.3, 1.4
 */

import { prisma } from '../../../../lib/prisma'
import { CodigoErroFiscal, ErroFiscal } from '../../erros'
import { motorTributarioService } from '../../motor-tributario/motor-tributario.service'
import { preencherCamposTributarios } from '../../motor-tributario/preenchimento-tributario'
import { aliquotasIbpt, aplicarCenarioNosItens, tabelaDifalDaEmpresa } from '../../motor-tributario/cenario-fiscal.service'
import { calcularDifal, tributosAproximados, tributosDoProprioItem } from '../../motor-tributario/cenario-fiscal'
import { textoTributosAproximados } from '../../cadastros/ibpt'
import { RegimeTributario } from '../../motor-tributario/tipos'
import { buildNFeXml, calcularTotaisNFe, ratearAcessoriasNFe, type DadosNFe, type DadosItemNFe } from './nfe-xml-builder'
import { comporInformacoesComplementares } from './nfe-informacoes-adicionais'

/** O que o cálculo dos tributos devolve para montar as informações complementares. */
interface ColetaInfCpl {
  excecoes: Set<string>
  textoTributos?: string
}

/** Textos legais (informações complementares) da natureza e das exceções aplicadas nos itens. */
async function mensagensFiscais(empresaId: string, naturezaId: string | undefined, excecoes: Set<string>): Promise<string[]> {
  if (!naturezaId) return []
  const [natureza, doItens] = await Promise.all([
    prisma.naturezaOperacao.findFirst({ where: { id: naturezaId, empresaId }, select: { mensagemNfe: true } }),
    excecoes.size
      ? prisma.excecaoFiscalNatureza.findMany({
          where: { id: { in: [...excecoes] }, empresaId, naturezaOperacaoId: naturezaId },
          select: { mensagemNfe: true },
          orderBy: { prioridade: 'desc' },
        })
      : Promise.resolve([] as Array<{ mensagemNfe: string | null }>),
  ])
  return [natureza?.mensagemNfe, ...doItens.map((e) => e.mensagemNfe)].filter((m): m is string => !!m?.trim())
}
import { aplicarReformaNaNFe } from '../../reforma-tributaria/reforma-tributaria-nfe'
import { validarXML } from '../xml/xml-validator'
import { assinarXML } from '../xml/xml-signer'
import { criarSefazClient, type SefazUrlResolver } from '../sefaz/sefaz-client'
import { obterUrlWebservice } from '../sefaz/sefaz-urls'
import { AmbienteSefaz, ServicoSefaz, type SefazConfig, type RespostaSefaz } from '../sefaz/tipos'
import { certificadoService, type CertificadoParaUso } from '../../certificado/certificado.service'
import { type EmissaoResponse, type StatusDocumento } from '../tipos'
import { amarrarPosAutorizacaoNfe } from '../../../financeiro/gerar-titulo-de-documento.service'
import { mapearRejeicao } from './nfe-rejeicao'
import { crtDaEmpresa } from '../../reforma-tributaria/reforma-tributaria-config.service'
import { compactarXmlNfe, pendenciasCadastroNFe, sanearDadosNFe } from './nfe-saneamento'
import { validarNFe } from './nfe-validador'

// === Tipos ===

export interface EmissaoNFeParams {
  /** ID da empresa emitente */
  empresaId: string
  /** Dados completos da NF-e para emissão */
  dadosNFe: DadosNFe
  /** Forçar contingência (bypass da detecção automática) */
  forcarContingencia?: boolean
}

export interface EmissaoNFeResult {
  sucesso: boolean
  status: StatusDocumento
  documentoFiscalId: string
  protocolo?: string
  chaveAcesso?: string
  xmlAutorizado?: string
  codigoRejeicao?: number
  motivoRejeicao?: string
  /** Orientação amigável em pt-BR da rejeição (F2). */
  rejeicaoAmigavel?: string
  /** Categoria de ação sugerida para corrigir a rejeição (F2). */
  rejeicaoAcao?: string
  contingencia?: boolean
}

// === Constantes ===

/** Máximo de falhas consecutivas antes de ativar contingência */
const MAX_FALHAS_CONSECUTIVAS = 3

/** Código de status SEFAZ para autorização */
const CSTAT_AUTORIZADO = 100

/** Código de status SEFAZ para lote em processamento */
const CSTAT_LOTE_PROCESSADO = 104

/**
 * Códigos de status da SEFAZ considerados como falha de infraestrutura
 * (não são rejeições de negócio)
 */
const CSTAT_INFRAESTRUTURA = [
  108, // Serviço Paralisado Momentaneamente
  109, // Serviço Paralisado sem Previsão
  999, // Erro não catalogado
]

// === Estado do serviço (falhas de comunicação por empresa) ===

const falhasConsecutivas = new Map<string, number>()

// === Serviço ===

export class NFeEmissaoService {
  /**
   * Emite uma NF-e executando o fluxo completo:
   * 1. Calcular tributos (motor tributário)
   * 2. Gerar XML (NF-e layout 4.00)
   * 3. Validar XML contra schema XSD
   * 4. Assinar digitalmente com certificado A1
   * 5. Transmitir à SEFAZ
   * 6. Processar resposta (autorização ou rejeição)
   *
   * Requirements: 1.1, 1.2, 1.3, 1.4
   */
  async emitir(params: EmissaoNFeParams): Promise<EmissaoNFeResult> {
    const { empresaId, dadosNFe, forcarContingencia } = params
    const cnpjEmitente = dadosNFe.emitente.cnpj
    const ufEmitente = dadosNFe.emitente.uf

    // Verificar se já está em contingência
    const emContingencia = forcarContingencia || this.isEmContingencia(empresaId)

    // CRT pelo enquadramento da empresa (o campo antigo `regimeTributario` usa 2 = Lucro Presumido, que no
    // documento fiscal é CRT 3 — regime normal; CRT 2 é Simples com excesso de sublimite).
    dadosNFe.emitente.crt = await crtDaEmpresa(empresaId)

    // 0–3. Saneamento, pendências de cadastro, impostos, XML e validação (o mesmo caminho da pré-visualização).
    const montada = await this.montarNFe(empresaId, dadosNFe)
    if (montada.pendencias.length > 0) {
      throw new ErroFiscal(
        CodigoErroFiscal.CAMPOS_OBRIGATORIOS_AUSENTES,
        `Corrija o cadastro antes de emitir: ${montada.pendencias.map((p) => p.mensagem).join('; ')}`,
        { erros: montada.pendencias },
      )
    }
    const { dadosComTributos, xmlGerado, chaveAcesso, validacao } = montada as Required<typeof montada>
    if (!validacao.valido) {
      throw new ErroFiscal(
        CodigoErroFiscal.XML_INVALIDO_XSD,
        `Validação XSD falhou: ${validacao.erros.map(e => e.mensagem).join('; ')}`,
        { erros: validacao.erros }
      )
    }

    // Ambiente do documento é a fonte única (evita cStat 252). Ver CT-e.
    const ambienteDoc = dadosNFe.ambiente

    // 4. Obter certificado e assinar XML
    const certificado = await certificadoService.obterParaAssinatura(cnpjEmitente, empresaId)
    // A SEFAZ não aceita quebras de linha/espaços entre as tags (cStat 588): compacta ANTES de assinar,
    // para a assinatura valer sobre o XML que é transmitido.
    const { xmlAssinado } = assinarXML({
      xml: compactarXmlNfe(xmlGerado),
      pfxBuffer: certificado.pfxBuffer,
      senha: certificado.senha,
      tagParaAssinar: 'infNFe',
    })

    // 5. Criar registro do documento fiscal no banco (status PENDENTE)
    const documentoFiscal = await this.criarDocumentoFiscal(dadosComTributos, empresaId, chaveAcesso, xmlAssinado)

    // Se em contingência, enfileirar e retornar
    if (emContingencia) {
      await this.enfileirarContingencia(empresaId, documentoFiscal.id, xmlAssinado, ufEmitente)
      return {
        sucesso: false,
        status: 'CONTINGENCIA',
        documentoFiscalId: documentoFiscal.id,
        chaveAcesso,
        contingencia: true,
      }
    }

    // 6. Transmitir à SEFAZ
    try {
      const resposta = await this.transmitirSefaz(xmlAssinado, ufEmitente, certificado, ambienteDoc)

      // Resetar contador de falhas em caso de sucesso na comunicação
      falhasConsecutivas.set(empresaId, 0)

      // 7. Processar resposta
      return await this.processarRespostaSefaz(
        resposta,
        documentoFiscal.id,
        chaveAcesso,
        xmlAssinado,
      )
    } catch (err) {
      // Tratar falha de comunicação
      if (err instanceof ErroFiscal && this.isFalhaComunicacao(err)) {
        const falhas = this.registrarFalhaComunicacao(empresaId)

        // Atualizar status do documento para PENDENTE
        await prisma.documentoFiscal.update({
          where: { id: documentoFiscal.id },
          data: { status: 'PENDENTE' },
        })

        // Se atingiu 3 falhas, ativar contingência
        if (falhas >= MAX_FALHAS_CONSECUTIVAS) {
          await this.ativarContingencia(empresaId, ufEmitente, documentoFiscal.id, xmlAssinado)
          return {
            sucesso: false,
            status: 'CONTINGENCIA',
            documentoFiscalId: documentoFiscal.id,
            chaveAcesso,
            contingencia: true,
          }
        }

        // Retornar status PENDENTE (falha comunicação mas ainda não atingiu limiar de contingência)
        return {
          sucesso: false,
          status: 'PENDENTE',
          documentoFiscalId: documentoFiscal.id,
          chaveAcesso,
        }
      }

      // Re-throw para erros que não são de comunicação
      throw err
    }
  }

  /**
   * Pré-visualização: monta a NF-e exatamente como na emissão (saneamento, motor de impostos, rateio,
   * reforma, XML e validação), mas NÃO assina, NÃO grava e NÃO transmite. Não exige certificado.
   * Pendências de cadastro e erros de schema voltam na resposta em vez de interromper.
   */
  async preVisualizar(params: { empresaId: string; dadosNFe: DadosNFe }) {
    const { empresaId, dadosNFe } = params
    dadosNFe.emitente.crt = await crtDaEmpresa(empresaId)
    return this.montarNFe(empresaId, dadosNFe, { continuarComPendencias: true })
  }

  // === Métodos internos ===

  /** Saneamento → pendências → impostos → reforma → XML → validação XSD. */
  private async montarNFe(empresaId: string, dadosNFe: DadosNFe, opcoes: { continuarComPendencias?: boolean } = {}) {
    // 0. Saneia máscaras/IE "ISENTO" e aponta o que a SEFAZ rejeitaria (cadastro incompleto).
    const dadosSaneados = sanearDadosNFe(dadosNFe)
    const pendencias: Array<{ campo: string; mensagem: string }> = [
      ...pendenciasCadastroNFe(dadosSaneados),
      ...validarNFe(dadosSaneados).erros.filter((e) => e.severidade === 'erro').map((e) => ({ campo: e.campo, mensagem: e.mensagem })),
    ]
    if (pendencias.length > 0 && !opcoes.continuarComPendencias) return { pendencias }

    // 1. Ratear frete/seguro/outras nos itens e calcular tributos (motor tributário)
    const dadosRateados: DadosNFe = { ...dadosSaneados, itens: ratearAcessoriasNFe(dadosSaneados) }
    const coleta: ColetaInfCpl = { excecoes: new Set<string>() }
    const itensComTributos = await this.calcularTributosItens(dadosRateados, empresaId, coleta)
    const dadosComTributos: DadosNFe = { ...dadosRateados, itens: itensComTributos }
    // Reforma Tributária: grupo IBS/CBS por item conforme a configuração da empresa (NT 2025.002)
    await aplicarReformaNaNFe(empresaId, dadosComTributos)
    // Informações complementares: local de cobrança, tributos aproximados, textos legais e observação.
    if (dadosComTributos.partesInfCpl) {
      dadosComTributos.informacoesAdicionais = comporInformacoesComplementares({
        localCobranca: dadosComTributos.partesInfCpl.localCobranca,
        // Consumidor final: o texto detalhado da Lei 12.741 (IBPT); demais: o total dos impostos da nota.
        valorTributos: coleta.textoTributos ? null : calcularTotaisNFe(dadosComTributos.itens).vTotTrib,
        mensagens: [
          coleta.textoTributos,
          ...(await mensagensFiscais(empresaId, dadosComTributos.naturezaOperacaoId, coleta.excecoes)),
        ],
        observacao: dadosComTributos.partesInfCpl.observacao,
      })
    }

    // 2. Gerar XML e extrair a chave de acesso
    const xmlGerado = buildNFeXml(dadosComTributos)
    const chaveAcesso = this.extrairChaveAcesso(xmlGerado)

    // 3. Validar XML contra schema XSD
    const validacao = validarXML(xmlGerado, 'NFE')
    return { pendencias, dadosComTributos, xmlGerado, chaveAcesso, validacao }
  }

  /**
   * Calcula tributos para cada item da NF-e usando o motor tributário.
   */
  private async calcularTributosItens(
    dadosNFe: DadosNFe,
    empresaId: string,
    coleta?: ColetaInfCpl,
  ): Promise<DadosItemNFe[]> {
    const regimeTributario = this.crtToRegimeTributario(dadosNFe.emitente.crt)
    const ufOrigem = dadosNFe.emitente.endereco.uf
    const ufDestino = dadosNFe.destinatario?.endereco?.uf || ufOrigem

    const itensComTributos: DadosItemNFe[] = []

    // Motor por natureza de operação (cenário fiscal): CFOP/CSTs da natureza, IPI/CEST/origem do produto,
    // alíquota de ICMS pela UF e perfil do cliente. Sem natureza → regras por NCM (motor antigo).
    const aCalcular = dadosNFe.itens.filter((i) => !i.somenteIbsCbs && !(i.icms && i.pis && i.cofins))
    const cenarios = dadosNFe.naturezaOperacaoId && aCalcular.length > 0
      ? await aplicarCenarioNosItens({
          empresaId,
          naturezaOperacaoId: dadosNFe.naturezaOperacaoId,
          ufOrigem,
          regime: regimeTributario,
          destinatario: {
            uf: ufDestino,
            perfis: dadosNFe.destinatario?.perfisFiscais ?? (dadosNFe.destinatario?.indIEDest === 1 ? ['CONTRIBUINTE'] : dadosNFe.destinatario?.indIEDest === 2 ? ['ISENTO'] : ['NAO_CONTRIBUINTE']),
            aliquotaIcmsPropria: dadosNFe.destinatario?.aliquotaIcmsPropria ?? null,
          },
          itens: aCalcular,
        })
      : null
    const perfisDest = dadosNFe.destinatario?.perfisFiscais ?? (dadosNFe.destinatario?.indIEDest === 9 ? ['NAO_CONTRIBUINTE' as const] : [])
    // DIFAL (consumidor não contribuinte de outra UF) e valor aproximado dos tributos (Lei 12.741, consumidor final).
    const consumidorFinal = dadosNFe.destinatario?.consumidorFinal === true || dadosNFe.destinatario?.indIEDest === 9
    const tabelaDifal = cenarios && consumidorFinal ? await tabelaDifalDaEmpresa(empresaId) : null
    const ibpt = consumidorFinal ? await aliquotasIbpt(empresaId, dadosNFe.itens.map((i) => i.ncm)) : null
    const tributosAproxNota = { federal: 0, estadual: 0, municipal: 0, total: 0, fonte: 'IBPT' }

    for (const original of dadosNFe.itens) {
      // Nota de crédito/débito de IBS/CBS: o item não leva ICMS/IPI/PIS/Cofins.
      if (original.somenteIbsCbs) {
        itensComTributos.push(original)
        continue
      }
      // Se o item já possui tributos preenchidos manualmente, respeitar
      if (original.icms && original.pis && original.cofins) {
        itensComTributos.push(original)
        continue
      }

      const doCenario = cenarios?.get(original.nItem)
      for (const id of doCenario?.cenario.excecoesAplicadas ?? []) coleta?.excecoes.add(id)
      const item: DadosItemNFe = doCenario
        ? {
            ...original,
            cfop: doCenario.cenario.cfop,
            ncm: doCenario.cenario.regra.ncm || original.ncm,
            cest: doCenario.cenario.cest ?? original.cest,
            cBenef: doCenario.cenario.cBenef ?? original.cBenef,
            origem: doCenario.cenario.origem,
            cstIbsCbs: doCenario.ibsCbs.cst ?? original.cstIbsCbs,
            cClassTrib: doCenario.ibsCbs.cClassTrib ?? original.cClassTrib,
          }
        : original

      const preenchido = await preencherCamposTributarios({
        ...(doCenario ? { regraResolvida: doCenario.busca } : {}),
        ncm: item.ncm,
        cfop: item.cfop,
        ufOrigem,
        ufDestino,
        regimeTributario,
        empresaId,
        valorProduto: item.valorTotal,
        // Frete/seguro/outras já rateados nos itens (ratearAcessoriasNFe): entram na base do ICMS/PIS/IPI.
        valorFrete: item.valorFrete || 0,
        valorSeguro: item.valorSeguro || 0,
        valorOutras: item.valorOutras || 0,
        valorDesconto: item.valorDesconto || 0,
        quantidade: item.quantidade,
        diferimentoIcms: dadosNFe.destinatario?.diferimentoIcms === true,
      })

      const temSt = (preenchido.icmsStBase ?? 0) > 0
      const itemComTributos: DadosItemNFe = {
        ...item,
        icms: {
          origem: item.origem ?? 0,
          // Regime Normal usa CST (2 díg.); Simples usa CSOSN (3 díg.) em campo próprio
          cst: preenchido.icmsCst || preenchido.icmsCsosn || '00',
          csosn: preenchido.icmsCsosn || undefined,
          baseCalculo: preenchido.icmsBase,
          aliquota: preenchido.icmsAliquota,
          valor: preenchido.icmsValor,
          percentualReducao: preenchido.icmsReducao || undefined,
          ...(preenchido.icmsValorOperacao != null
            ? {
                valorIcmsOperacao: preenchido.icmsValorOperacao,
                percentualDiferimento: preenchido.icmsPercentualDiferimento,
                valorIcmsDiferido: preenchido.icmsValorDiferido,
              }
            : {}),
          ...(preenchido.fcpValor != null
            ? { fcpAliquota: preenchido.fcpAliquota, fcpBase: preenchido.fcpBase, fcpValor: preenchido.fcpValor }
            : {}),
          ...(temSt
            ? { mvaST: preenchido.icmsStMva, baseCalcST: preenchido.icmsStBase, aliquotaST: preenchido.icmsStAliquota, valorST: preenchido.icmsStValor }
            : {}),
        },
        pis: {
          cst: preenchido.pisCst,
          baseCalculo: preenchido.pisBase,
          aliquota: preenchido.pisAliquota,
          valor: preenchido.pisValor,
        },
        cofins: {
          cst: preenchido.cofinsCst,
          baseCalculo: preenchido.cofinsBase,
          aliquota: preenchido.cofinsAliquota,
          valor: preenchido.cofinsValor,
        },
        ipi: {
          cst: preenchido.ipiCst,
          baseCalculo: preenchido.ipiBase,
          aliquota: preenchido.ipiAliquota,
          valor: preenchido.ipiValor,
          ...(doCenario?.cenario.ipiEnquadramento ? { cEnq: doCenario.cenario.ipiEnquadramento } : {}),
        },
      }
      if (doCenario && tabelaDifal && preenchido.icmsValor > 0) {
        const difal = calcularDifal({
          idDest: doCenario.cenario.idDest,
          perfis: perfisDest,
          consumidorFinal: dadosNFe.destinatario?.consumidorFinal,
          ufDestino,
          base: preenchido.icmsBase,
          aliquotaInterestadual: preenchido.icmsAliquota,
          tabela: tabelaDifal,
        })
        if (difal) itemComTributos.icmsUfDest = difal
      }
      // Lei 12.741: pela tabela IBPT quando houver alíquota do NCM; senão, a soma dos impostos do próprio
      // item (ICMS + IPI + PIS + COFINS), como o sistema de referência fazia em todas as notas.
      const pelaTabela = tributosAproximados(item.valorTotal - (item.valorDesconto || 0), item.origem ?? 0, ibpt?.get(item.ncm))
      const aproximado =
        pelaTabela ??
        tributosDoProprioItem({ icms: preenchido.icmsValor, ipi: preenchido.ipiValor, pis: preenchido.pisValor, cofins: preenchido.cofinsValor })
      if (!pelaTabela && aproximado) {
        // Sem tabela, só o vTotTrib do item; o texto das informações complementares fica para consumidor final.
        itemComTributos.vTotTrib = aproximado.total
        if (consumidorFinal) {
          tributosAproxNota.federal += aproximado.federal
          tributosAproxNota.estadual += aproximado.estadual
          tributosAproxNota.total += aproximado.total
          if (tributosAproxNota.fonte === 'IBPT') tributosAproxNota.fonte = 'impostos destacados nesta nota'
        }
      } else if (aproximado) {
        itemComTributos.vTotTrib = aproximado.total
        tributosAproxNota.federal += aproximado.federal
        tributosAproxNota.estadual += aproximado.estadual
        tributosAproxNota.municipal += aproximado.municipal
        tributosAproxNota.total += aproximado.total
        const fonte = ibpt?.get(item.ncm)
        if (fonte) tributosAproxNota.fonte = `${fonte.fonte}${fonte.chave ? ` ${fonte.chave}` : ''}`
      }

      itensComTributos.push(itemComTributos)
    }

    // Lei 12.741: total aproximado dos tributos nas informações complementares (venda a consumidor final).
    if (tributosAproxNota.total > 0) {
      const r = (v: number) => Math.round(v * 100) / 100
      const texto = textoTributosAproximados(
        { federal: r(tributosAproxNota.federal), estadual: r(tributosAproxNota.estadual), municipal: r(tributosAproxNota.municipal), total: r(tributosAproxNota.total) },
        tributosAproxNota.fonte,
      )
      if (coleta && dadosNFe.partesInfCpl) coleta.textoTributos = texto
      else dadosNFe.informacoesAdicionais = [dadosNFe.informacoesAdicionais, texto].filter(Boolean).join(' ').slice(0, 5000)
    }

    return itensComTributos
  }

  /**
   * Transmite XML assinado à SEFAZ.
   */
  private async transmitirSefaz(
    xmlAssinado: string,
    ufEmitente: string,
    certificado: CertificadoParaUso,
    ambienteDoc?: number,
  ): Promise<RespostaSefaz> {
    const ambiente = this.obterAmbiente(ambienteDoc)

    const sefazConfig: SefazConfig = {
      ambiente,
      uf: ufEmitente,
      timeoutMs: Number(process.env.SEFAZ_TIMEOUT_MS) || 30000,
      maxRetentativas: 3,
      intervaloRetentativaMs: 5000,
      certificadoPfx: certificado.pfxBuffer,
      certificadoSenha: certificado.senha,
    }

    const urlResolver: SefazUrlResolver = {
      resolverUrl: (uf: string, servico: ServicoSefaz, amb: number) => {
        return obterUrlWebservice(uf, servico, amb as AmbienteSefaz)
      },
    }

    const client = criarSefazClient(sefazConfig, urlResolver)
    return client.transmitir(xmlAssinado, ServicoSefaz.AUTORIZACAO)
  }

  /**
   * Processa a resposta da SEFAZ:
   * - cStat=100: armazena XML autorizado com protocolo
   * - Outros cStat (rejeição): armazena código e motivo
   */
  private async processarRespostaSefaz(
    resposta: RespostaSefaz,
    documentoFiscalId: string,
    chaveAcesso: string,
    xmlAssinado: string,
  ): Promise<EmissaoNFeResult> {
    const cStat = resposta.codigoStatus

    // Autorizado (cStat = 100)
    if (cStat === CSTAT_AUTORIZADO || cStat === CSTAT_LOTE_PROCESSADO) {
      // Montar XML autorizado = XML assinado + protocolo
      const xmlAutorizado = this.montarXmlAutorizado(xmlAssinado, resposta)

      await prisma.documentoFiscal.update({
        where: { id: documentoFiscalId },
        data: {
          status: 'AUTORIZADO',
          xmlAutorizado,
          xmlRetorno: resposta.xmlRetorno,
          protocolo: resposta.protocolo,
          dataAutorizacao: resposta.dataRecebimento
            ? new Date(resposta.dataRecebimento)
            : new Date(),
        },
      })

      // Ponto ÚNICO pós-autorização (F2): gera conta a receber + baixa estoque,
      // ambos idempotentes e protegidos (falha não desfaz a autorização —
      // registra PendenciaTituloFiscal). Espelha o padrão do CT-e.
      await amarrarPosAutorizacaoNfe(prisma, documentoFiscalId)

      return {
        sucesso: true,
        status: 'AUTORIZADO',
        documentoFiscalId,
        protocolo: resposta.protocolo,
        chaveAcesso,
        xmlAutorizado,
      }
    }

    // Rejeição (qualquer outro cStat que não seja infraestrutura).
    // Mapeia para orientação amigável preservando o técnico (Req 3.1).
    const rejeicao = mapearRejeicao(cStat, resposta.motivoStatus)
    await prisma.documentoFiscal.update({
      where: { id: documentoFiscalId },
      data: {
        status: 'REJEITADO',
        xmlRetorno: resposta.xmlRetorno,
        codigoRejeicao: cStat,
        motivoRejeicao: resposta.motivoStatus,
      },
    })

    return {
      sucesso: false,
      status: 'REJEITADO',
      documentoFiscalId,
      chaveAcesso,
      codigoRejeicao: cStat,
      motivoRejeicao: resposta.motivoStatus,
      rejeicaoAmigavel: rejeicao.amigavel,
      rejeicaoAcao: rejeicao.acao,
    }
  }

  /**
   * Cria registro do documento fiscal no banco antes da transmissão.
   */
  private async criarDocumentoFiscal(
    dados: DadosNFe,
    empresaId: string,
    chaveAcesso: string,
    xmlAssinado: string,
  ) {
    // Calcular totais dos itens
    let valorProdutos = 0
    let valorIcms = 0
    let valorIcmsSt = 0
    let valorIpi = 0
    let valorPis = 0
    let valorCofins = 0

    for (const item of dados.itens) {
      valorProdutos += item.valorTotal
      if (item.icms) {
        valorIcms += item.icms.valor
        valorIcmsSt += item.icms.valorST || 0
      }
      if (item.ipi) valorIpi += item.ipi.valor
      if (item.pis) valorPis += item.pis.valor
      if (item.cofins) valorCofins += item.cofins.valor
    }

    const valorTotal = valorProdutos
      + (dados.valorFrete || 0)
      + (dados.valorSeguro || 0)
      + (dados.valorOutras || 0)
      + valorIcmsSt
      + valorIpi
      - (dados.valorDesconto || 0)

    const documento = await prisma.documentoFiscal.create({
      data: {
        empresaId,
        tipo: 'NFE',
        modelo: 55,
        serie: dados.serie,
        numero: dados.nNF,
        chaveAcesso,
        status: 'PENDENTE',
        naturezaOp: dados.naturezaOp || 'VENDA',
        dataEmissao: dados.dataEmissao,
        dataSaida: dados.dataSaida,
        tipoOperacao: dados.tipoOperacao,
        finalidade: dados.finalidade,
        emitenteCnpj: dados.emitente.cnpj,
        emitenteRazao: dados.emitente.razaoSocial,
        emitenteUf: dados.emitente.uf,
        destCpfCnpj: dados.destinatario?.cpfCnpj || null,
        destRazao: dados.destinatario?.razaoSocial || null,
        destUf: dados.destinatario?.endereco?.uf || null,
        destIe: dados.destinatario?.ie || null,
        valorProdutos,
        valorFrete: dados.valorFrete || 0,
        valorSeguro: dados.valorSeguro || 0,
        valorDesconto: dados.valorDesconto || 0,
        valorOutras: dados.valorOutras || 0,
        valorTotal,
        valorIcms,
        valorIcmsSt,
        valorIpi,
        valorPis,
        valorCofins,
        xmlEnviado: xmlAssinado,
        ambiente: dados.ambiente,
      },
    })

    return documento
  }

  /**
   * Enfileira documento na fila de contingência.
   */
  private async enfileirarContingencia(
    empresaId: string,
    documentoFiscalId: string,
    xmlAssinado: string,
    ufEmitente: string,
  ): Promise<void> {
    // Verificar limite da fila (500 por empresa)
    const pendentes = await prisma.filaContingencia.count({
      where: { empresaId, status: 'PENDENTE' },
    })

    if (pendentes >= 500) {
      throw new ErroFiscal(
        CodigoErroFiscal.FILA_CONTINGENCIA_CHEIA,
        'Fila de contingência atingiu o limite de 500 documentos pendentes',
        { empresaId, pendentes }
      )
    }

    // Determinar tipo de contingência baseado na UF
    const tipoContingencia = this.obterTipoContingencia(ufEmitente)

    await prisma.filaContingencia.create({
      data: {
        empresaId,
        documentoFiscalId,
        xmlAssinado,
        tipoContingencia,
        tentativas: 0,
        status: 'PENDENTE',
      },
    })

    // Atualizar status do documento para CONTINGENCIA
    await prisma.documentoFiscal.update({
      where: { id: documentoFiscalId },
      data: {
        status: 'CONTINGENCIA',
        contingencia: true,
        tipoContingencia,
      },
    })
  }

  /**
   * Ativa o modo de contingência após 3 falhas consecutivas.
   * Registra no log e enfileira o documento atual.
   */
  private async ativarContingencia(
    empresaId: string,
    ufEmitente: string,
    documentoFiscalId: string,
    xmlAssinado: string,
  ): Promise<void> {
    // Registrar log de entrada em contingência
    const pendentes = await prisma.filaContingencia.count({
      where: { empresaId, status: 'PENDENTE' },
    })

    const tipoContingencia = this.obterTipoContingencia(ufEmitente)

    await prisma.logContingencia.create({
      data: {
        empresaId,
        acao: 'ENTRADA',
        motivo: `SEFAZ indisponível após ${MAX_FALHAS_CONSECUTIVAS} tentativas consecutivas`,
        modalidade: tipoContingencia,
        documentosPendentes: pendentes + 1,
      },
    })

    // Enfileirar o documento atual
    await this.enfileirarContingencia(empresaId, documentoFiscalId, xmlAssinado, ufEmitente)
  }

  // === Helpers ===

  /**
   * Verifica se a empresa está em modo contingência (3+ falhas consecutivas).
   */
  private isEmContingencia(empresaId: string): boolean {
    const falhas = falhasConsecutivas.get(empresaId) || 0
    return falhas >= MAX_FALHAS_CONSECUTIVAS
  }

  /**
   * Registra uma falha de comunicação e retorna o total de falhas consecutivas.
   */
  private registrarFalhaComunicacao(empresaId: string): number {
    const atual = falhasConsecutivas.get(empresaId) || 0
    const novoTotal = atual + 1
    falhasConsecutivas.set(empresaId, novoTotal)
    return novoTotal
  }

  /**
   * Verifica se o erro é de comunicação (timeout/indisponibilidade).
   */
  private isFalhaComunicacao(err: ErroFiscal): boolean {
    return (
      err.codigo === CodigoErroFiscal.SEFAZ_INDISPONIVEL ||
      err.codigo === CodigoErroFiscal.SEFAZ_TIMEOUT
    )
  }

  /**
   * Determina o tipo de contingência baseado na UF.
   * UFs autorizadoras → SVC_RS
   * UFs via SVRS → SVC_AN
   */
  private obterTipoContingencia(uf: string): string {
    const UFS_AUTORIZADORAS = ['SP', 'MG', 'BA', 'PR', 'RS', 'MT', 'MS', 'GO', 'PE']
    return UFS_AUTORIZADORAS.includes(uf.toUpperCase()) ? 'SVC_RS' : 'SVC_AN'
  }

  /**
   * Obtém o ambiente de comunicação (Produção ou Homologação).
   *
   * Fonte ÚNICA: o ambiente do documento (`dadosNFe.ambiente`), igual ao que
   * foi para o XML (`tpAmb`). A env `SEFAZ_AMBIENTE` é apenas fallback quando
   * o documento não informa. Isso evita o cStat 252 (ambiente informado diverge
   * do ambiente de recebimento) — mesma correção já aplicada no CT-e.
   */
  private obterAmbiente(ambienteDoc?: number): AmbienteSefaz {
    const ambiente = ambienteDoc ?? (Number(process.env.SEFAZ_AMBIENTE) || 2)
    return ambiente === 1 ? AmbienteSefaz.PRODUCAO : AmbienteSefaz.HOMOLOGACAO
  }

  /**
   * Converte CRT (Código de Regime Tributário) para enum RegimeTributario.
   */
  private crtToRegimeTributario(crt: number): RegimeTributario {
    switch (crt) {
      case 1: return RegimeTributario.SIMPLES_NACIONAL
      case 4: return RegimeTributario.SIMPLES_NACIONAL // MEI
      case 2: return RegimeTributario.SIMPLES_NACIONAL_EXCESSO
      case 3: return RegimeTributario.NORMAL
      default: return RegimeTributario.NORMAL
    }
  }

  /**
   * Extrai a chave de acesso de 44 dígitos do XML gerado.
   */
  private extrairChaveAcesso(xml: string): string {
    const match = xml.match(/Id="NFe(\d{44})"/)
    if (!match) {
      throw new ErroFiscal(
        CodigoErroFiscal.CHAVE_ACESSO_INVALIDA,
        'Não foi possível extrair a chave de acesso do XML gerado'
      )
    }
    return match[1]
  }

  /**
   * Monta o XML autorizado (nfeProc) incluindo protocolo de autorização.
   */
  private montarXmlAutorizado(xmlAssinado: string, resposta: RespostaSefaz): string {
    // Estrutura nfeProc conforme layout SEFAZ
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">',
      xmlAssinado.replace('<?xml version="1.0" encoding="UTF-8"?>', '').trim(),
      '<protNFe versao="4.00">',
      '<infProt>',
      `<tpAmb>${this.extrairTpAmbDoXml(xmlAssinado)}</tpAmb>`,
      `<verAplic>VisioFab-1.0.0</verAplic>`,
      `<chNFe>${this.extrairChaveDoXml(xmlAssinado)}</chNFe>`,
      resposta.dataRecebimento ? `<dhRecbto>${resposta.dataRecebimento}</dhRecbto>` : '',
      resposta.protocolo ? `<nProt>${resposta.protocolo}</nProt>` : '',
      `<digVal></digVal>`,
      `<cStat>${resposta.codigoStatus}</cStat>`,
      `<xMotivo>${resposta.motivoStatus}</xMotivo>`,
      '</infProt>',
      '</protNFe>',
      '</nfeProc>',
    ].filter(Boolean).join('\n')
  }

  /**
   * Extrai chave de acesso de um XML (assinado ou não).
   */
  private extrairChaveDoXml(xml: string): string {
    const match = xml.match(/Id="NFe(\d{44})"/)
    return match ? match[1] : ''
  }

  /**
   * Extrai o `tpAmb` (ambiente) do próprio XML assinado, para montar o protNFe
   * coerente com o documento transmitido (nunca de env global). Fallback 2.
   */
  private extrairTpAmbDoXml(xml: string): number {
    const match = xml.match(/<tpAmb>(\d)<\/tpAmb>/)
    return match ? Number(match[1]) : 2
  }

  /**
   * Reseta o contador de falhas de uma empresa (chamado quando a SEFAZ volta).
   */
  resetarFalhas(empresaId: string): void {
    falhasConsecutivas.set(empresaId, 0)
  }

  /**
   * Consulta o número de falhas consecutivas de uma empresa.
   */
  obterFalhasConsecutivas(empresaId: string): number {
    return falhasConsecutivas.get(empresaId) || 0
  }
}

export const nfeEmissaoService = new NFeEmissaoService()
