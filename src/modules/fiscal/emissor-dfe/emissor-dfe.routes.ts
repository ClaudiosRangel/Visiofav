/**
 * Rotas do Emissor de DFe — NF-e, NFC-e, CT-e, MDF-e
 *
 * Endpoints:
 * - POST /nfe/emitir          — Emitir NF-e
 * - POST /nfe/:id/cancelar    — Cancelar NF-e autorizada
 * - POST /nfe/:id/carta-correcao — Emitir CC-e
 * - POST /nfe/inutilizar      — Inutilizar faixa de numeração
 * - GET  /nfe/:id/danfe       — Gerar/baixar DANFE em PDF
 * - GET  /nfe                  — Listar NF-e com filtros
 * - POST /nfce/emitir         — Emitir NFC-e (modelo 65)
 * - POST /cte/emitir          — Emitir CT-e (modelo 57)
 *
 * Requirements: 1.1, 1.5, 1.7, 1.8, 1.9, 5.8, 6.8
 */

import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { nfeEmissaoService } from './nfe/nfe-emissao.service'
import { nfceEmissaoService } from './nfce/nfce-emissao.service'
import { danfePdfService } from './nfe/danfe-pdf.service'
import { mapearRejeicao } from './nfe/nfe-rejeicao'
import { vendaFiscalService } from '../integracao/venda-fiscal.service'
import { amarrarPosAutorizacaoNfe, reverterPosAutorizacaoNfe } from '../../financeiro/gerar-titulo-de-documento.service'
import { cteRoutes } from './cte/cte.routes'
import { cteTabelaFreteRoutes } from './cte/cte-tabela-frete.routes'
import { cteEmailsUteisRoutes } from './cte/cte-emails-uteis.routes'
import { cteMunicipiosRoutes } from './cte/cte-municipios.routes'
import { cteCoresRoutes } from './cte/cte-cores.routes'
import { exportacaoXmlRoutes } from './exportacao-xml.routes'
import {
  cancelar,
  cartaCorrecao,
  inutilizar,
  type DocumentoParaEvento,
  type DocumentoParaInutilizacao,
  type DependenciasEventos,
} from './nfe/nfe-eventos'
import { criarSefazClient, type SefazUrlResolver } from './sefaz/sefaz-client'
import { obterUrlWebservice } from './sefaz/sefaz-urls'
import { AmbienteSefaz, ServicoSefaz, type SefazConfig } from './sefaz/tipos'
import { certificadoService } from '../certificado/certificado.service'
import {
  emissaoNFeInputSchema,
  emissaoNFCeInputSchema,
  cancelamentoInputSchema,
  cceInputSchema,
  inutilizacaoInputSchema,
} from '../schemas'
import { ErroFiscal, CodigoErroFiscal } from '../erros'
import type { DadosNFe } from './nfe/nfe-xml-builder'
import { mdfeRoutes } from './mdfe/mdfe.routes'
import { manifestoRoutes } from './manifesto/manifesto.routes'
import { crtDaEmpresa } from '../reforma-tributaria/reforma-tributaria-config.service'

// === Schemas de parâmetros e query ===

const idParamsSchema = z.object({
  id: z.string().uuid('ID deve ser um UUID válido'),
})

const listNFeQuerySchema = z.object({
  status: z.string().optional(),
  dataInicio: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato YYYY-MM-DD').optional(),
  dataFim: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato YYYY-MM-DD').optional(),
  destCpfCnpj: z.string().optional(),
  serie: z.coerce.number().int().min(1).optional(),
  numero: z.coerce.number().int().min(1).optional(),
  chaveAcesso: z.string().regex(/^\d{44}$/).optional(),
  destRazao: z.string().optional(),
  ambiente: z.coerce.number().int().min(1).max(2).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

// === Plugin de rotas ===

export async function emissorDfeRoutes(app: FastifyInstance) {
  // Registrar rotas do CT-e (modelo 57)
  app.register(cteRoutes)

  // Registrar rotas de Tabela de Frete CT-e
  app.register(cteTabelaFreteRoutes)

  // Cadastro de e-mails úteis do CT-e
  app.register(cteEmailsUteisRoutes)

  // Busca de municípios IBGE
  app.register(cteMunicipiosRoutes)

  // Cadastro de cores de veículo CT-e
  app.register(cteCoresRoutes)

  // Exportação de XMLs em lote (ZIP para contador)
  app.register(exportacaoXmlRoutes)

  // Registrar rotas do MDF-e (modelo 58)
  app.register(mdfeRoutes)

  // Manifestação do destinatário + busca de NF-e por chave
  app.register(manifestoRoutes)

  // ==========================================================================
  // POST /nfe/emitir — Emitir NF-e
  // Requirements: 1.1
  // ==========================================================================
  app.post('/nfe/emitir', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) {
      return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    }

    try {
      const body = emissaoNFeInputSchema.parse(request.body)

      // Buscar dados da empresa emitente
      const empresa = await prisma.empresa.findUnique({
        where: { id: user.empresaId },
      })

      if (!empresa) {
        return reply.status(404).send({ message: 'Empresa não encontrada' })
      }

      // Montar dados de emissão para o serviço
      const dadosNFe = {
        serie: body.serie,
        nNF: await proximoNumeroNFe(user.empresaId, body.serie),
        naturezaOp: body.naturezaOp,
        tipoOperacao: body.tipoOperacao as 0 | 1,
        finalidade: body.finalidade as 1 | 2 | 3 | 4,
        dataEmissao: new Date(),
        dataSaida: body.tipoOperacao === 1 ? new Date() : undefined,
        ambiente: body.ambiente,
        emitente: {
          cnpj: (empresa as any).cnpj || '',
          razaoSocial: (empresa as any).razaoSocial || (empresa as any).nome || '',
          uf: (empresa as any).uf || '',
          ie: (empresa as any).inscEstadual || '', // campo real é inscEstadual
          crt: await crtDaEmpresa(user.empresaId, (empresa as any).regimeTributario),
          endereco: {
            logradouro: (empresa as any).logradouro || '',
            numero: (empresa as any).numero || '',
            bairro: (empresa as any).bairro || '',
            codigoMunicipio: (empresa as any).codigoMunicipio || '',
            municipio: (empresa as any).cidade || '', // campo real é cidade
            uf: (empresa as any).uf || '',
            cep: (empresa as any).cep || '',
          },
        },
        destinatario: {
          cpfCnpj: body.destCpfCnpj,
          razaoSocial: body.destRazao,
          ie: body.destIe,
          endereco: body.destEndereco
            ? {
                logradouro: body.destEndereco.logradouro,
                numero: body.destEndereco.numero,
                complemento: body.destEndereco.complemento,
                bairro: body.destEndereco.bairro,
                codigoMunicipio: body.destEndereco.codigoMunicipio,
                municipio: body.destEndereco.municipio,
                uf: body.destEndereco.uf,
                cep: body.destEndereco.cep,
              }
            : undefined,
        },
        itens: body.itens.map((item, index) => ({
          nItem: index + 1,
          produtoId: item.produtoId,
          codigoProd: item.codigoProd,
          descricao: item.descricao,
          ncm: item.ncm,
          cest: item.cest,
          cfop: item.cfop,
          unidade: item.unidade,
          quantidade: item.quantidade,
          valorUnitario: item.valorUnitario,
          valorTotal: item.quantidade * item.valorUnitario,
          valorDesconto: item.valorDesconto || 0,
        })),
        valorFrete: body.valorFrete,
        valorSeguro: body.valorSeguro,
        valorOutras: body.valorOutras,
        modalidadeFrete: body.modalidadeFrete,
        infAdicionais: body.infAdicionais,
      }

      const resultado = await nfeEmissaoService.emitir({
        empresaId: user.empresaId,
        dadosNFe: dadosNFe as unknown as DadosNFe,
      })

      const statusCode = resultado.sucesso ? 200 : 422
      return reply.status(statusCode).send(resultado)
    } catch (err: any) {
      if (err instanceof ErroFiscal) {
        return reply.status(422).send(err.toJSON())
      }
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // POST /nfe/:id/cancelar — Cancelar NF-e
  // Requirements: 1.5, 1.6
  // ==========================================================================
  app.post('/nfe/:id/cancelar', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) {
      return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    }

    try {
      const { id } = idParamsSchema.parse(request.params)
      const body = z.object({
        justificativa: z
          .string()
          .min(15, 'Justificativa deve ter no mínimo 15 caracteres')
          .max(255, 'Justificativa deve ter no máximo 255 caracteres'),
      }).parse(request.body)

      const r = await cancelarNfeDocumento(user.empresaId, id, body.justificativa)
      return reply.status(r.http).send(r.corpo)
    } catch (err: any) {
      if (err instanceof ErroFiscal) {
        return reply.status(422).send(err.toJSON())
      }
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // POST /nfe/:id/carta-correcao — Emitir CC-e
  // Requirements: 1.7
  // ==========================================================================
  app.post('/nfe/:id/carta-correcao', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) {
      return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    }

    try {
      const { id } = idParamsSchema.parse(request.params)
      const body = z.object({
        textoCorrecao: z
          .string()
          .min(15, 'Texto de correção deve ter no mínimo 15 caracteres')
          .max(1000, 'Texto de correção deve ter no máximo 1000 caracteres'),
      }).parse(request.body)

      // Buscar documento fiscal
      const documento = await prisma.documentoFiscal.findFirst({
        where: { id, empresaId: user.empresaId, tipo: 'NFE' },
        include: { eventos: true },
      })

      if (!documento) {
        return reply.status(404).send({ message: 'NF-e não encontrada' })
      }

      if (documento.status !== 'AUTORIZADO') {
        return reply.status(422).send({
          message: `CC-e só pode ser emitida para NF-e AUTORIZADA. Status atual: ${documento.status}`,
        })
      }

      if (!documento.chaveAcesso) {
        return reply.status(422).send({ message: 'NF-e sem chave de acesso' })
      }

      // Contar CC-e já emitidas (filtrar por tipo 110110)
      const cceExistentes = documento.eventos.filter(e => e.tipoEvento === '110110')
      const proximaSequencia = cceExistentes.length + 1

      // Montar dados para evento
      const docEvento: DocumentoParaEvento = {
        id: documento.id,
        chaveAcesso: documento.chaveAcesso,
        cnpjEmitente: documento.emitenteCnpj,
        ambiente: documento.ambiente,
        dataAutorizacao: documento.dataAutorizacao || documento.criadoEm,
        proximoSeqEvento: proximaSequencia,
      }

      // Obter dependências
      const deps = await obterDependenciasEventos(documento.emitenteCnpj, user.empresaId, documento.emitenteUf, documento.ambiente)

      const resultado = await cartaCorrecao(
        { documentoId: id, textoCorrecao: body.textoCorrecao },
        docEvento,
        deps,
      )

      // Se sucesso, registrar evento no banco
      if (resultado.sucesso) {
        await prisma.eventoDocumentoFiscal.create({
          data: {
            documentoFiscalId: id,
            tipoEvento: '110110',
            sequencia: proximaSequencia,
            dataEvento: resultado.dataEvento,
            protocolo: resultado.protocolo,
            textoCorrecao: body.textoCorrecao,
            status: 'REGISTRADO',
          },
        })
      }

      return reply.status(resultado.sucesso ? 200 : 422).send(resultado)
    } catch (err: any) {
      if (err instanceof ErroFiscal) {
        return reply.status(422).send(err.toJSON())
      }
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // POST /nfe/inutilizar — Inutilizar faixa de numeração
  // Requirements: 1.8
  // ==========================================================================
  app.post('/nfe/inutilizar', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) {
      return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    }

    try {
      const body = inutilizacaoInputSchema.parse(request.body)

      // Buscar dados da empresa para inutilização
      const empresa = await prisma.empresa.findUnique({
        where: { id: user.empresaId },
      })

      if (!empresa) {
        return reply.status(404).send({ message: 'Empresa não encontrada' })
      }

      // CNPJ só com dígitos (o cadastro pode estar com máscara; XML e coluna aceitam 14 dígitos).
      const cnpjEmitente = String((empresa as any).cnpj || '').replace(/\D/g, '')
      const ufEmitente = (empresa as any).uf || ''
      // Ambiente: fonte única = cadastro da empresa (mesmo da emissão); o body é só fallback.
      body.ambiente = Number((empresa as any).ambienteNFe) || body.ambiente

      const docInut: DocumentoParaInutilizacao = {
        cnpjEmitente,
        ambiente: body.ambiente,
        uf: ufEmitente,
      }

      // Obter dependências
      const deps = await obterDependenciasEventos(cnpjEmitente, user.empresaId, ufEmitente, body.ambiente)

      const resultado = await inutilizar(
        {
          serie: body.serie,
          numeroInicial: body.numeroInicial,
          numeroFinal: body.numeroFinal,
          justificativa: body.justificativa,
          modelo: body.modelo,
        },
        docInut,
        deps,
      )

      // Se sucesso, registrar inutilização no banco
      if (resultado.sucesso) {
        // Criar registros de documento fiscal com status INUTILIZADO para a faixa
        for (let num = body.numeroInicial; num <= body.numeroFinal; num++) {
          await prisma.documentoFiscal.create({
            data: {
              empresaId: user.empresaId,
              tipo: body.modelo === 55 ? 'NFE' : 'NFCE',
              modelo: body.modelo,
              serie: body.serie,
              numero: num,
              status: 'INUTILIZADO',
              dataEmissao: new Date(),
              tipoOperacao: 1,
              emitenteCnpj: cnpjEmitente,
              emitenteRazao: (empresa as any).razaoSocial || (empresa as any).nome || '',
              emitenteUf: ufEmitente,
              ambiente: body.ambiente,
            },
          })
        }
      }

      return reply.status(resultado.sucesso ? 200 : 422).send(resultado)
    } catch (err: any) {
      if (err instanceof ErroFiscal) {
        return reply.status(422).send(err.toJSON())
      }
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // GET /nfe/:id/danfe — Gerar/baixar DANFE em PDF
  // Requirements: 1.1, 1.8, 1.10
  // ==========================================================================
  app.get('/nfe/:id/danfe', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) {
      return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    }

    try {
      const { id } = idParamsSchema.parse(request.params)

      const pdfBuffer = await danfePdfService.gerarDanfe(id, user.empresaId)

      reply.header('Content-Type', 'application/pdf')
      reply.header('Content-Disposition', `inline; filename="DANFE-${id}.pdf"`)
      return reply.send(pdfBuffer)
    } catch (err: any) {
      if (err instanceof ErroFiscal) {
        // 404: documento não encontrado (CAMPOS_OBRIGATORIOS_AUSENTES usado pelo service para not found)
        if (err.codigo === CodigoErroFiscal.CAMPOS_OBRIGATORIOS_AUSENTES) {
          return reply.status(404).send({ message: 'NF-e não encontrada', codigo: err.codigo })
        }
        // 422: status != AUTORIZADO (DOCUMENTO_JA_AUTORIZADO usado pelo service para status inválido)
        if (err.codigo === CodigoErroFiscal.DOCUMENTO_JA_AUTORIZADO) {
          return reply.status(422).send(err.toJSON())
        }
        // Demais ErroFiscal → 422
        return reply.status(422).send(err.toJSON())
      }
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'ID inválido', erros: err.errors })
      }
      // Falha inesperada (ex: pdfkit) → 500
      return reply.status(500).send({ message: err.message || 'Erro interno ao gerar DANFE' })
    }
  })

  // ==========================================================================
  // GET /nfe — Listar NF-e com filtros e paginação
  // Requirements: 1.1
  // ==========================================================================
  app.get('/nfe', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) {
      return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    }

    try {
      const filtros = listNFeQuerySchema.parse(request.query)

      const where: any = {
        empresaId: user.empresaId,
        tipo: 'NFE',
      }

      if (filtros.status) {
        where.status = filtros.status.toUpperCase()
      }

      if (filtros.dataInicio || filtros.dataFim) {
        where.dataEmissao = {}
        if (filtros.dataInicio) {
          where.dataEmissao.gte = new Date(filtros.dataInicio)
        }
        if (filtros.dataFim) {
          where.dataEmissao.lte = new Date(`${filtros.dataFim}T23:59:59.999Z`)
        }
      }

      if (filtros.destCpfCnpj) {
        where.destCpfCnpj = filtros.destCpfCnpj
      }

      if (filtros.destRazao) {
        where.destRazao = { contains: filtros.destRazao, mode: 'insensitive' }
      }

      if (filtros.ambiente) {
        where.ambiente = filtros.ambiente
      }

      if (filtros.serie) {
        where.serie = filtros.serie
      }

      if (filtros.numero) {
        where.numero = filtros.numero
      }

      if (filtros.chaveAcesso) {
        where.chaveAcesso = filtros.chaveAcesso
      }

      const skip = (filtros.page - 1) * filtros.limit

      const [dados, total] = await Promise.all([
        prisma.documentoFiscal.findMany({
          where,
          orderBy: { criadoEm: 'desc' },
          skip,
          take: filtros.limit,
          select: {
            id: true,
            serie: true,
            numero: true,
            chaveAcesso: true,
            status: true,
            naturezaOp: true,
            dataEmissao: true,
            destCpfCnpj: true,
            destRazao: true,
            valorTotal: true,
            protocolo: true,
            dataAutorizacao: true,
            contingencia: true,
            ambiente: true,
            criadoEm: true,
            codigoRejeicao: true,
            motivoRejeicao: true,
            vendaEfetivada: { select: { pedidoVendaId: true } },
          },
        }),
        prisma.documentoFiscal.count({ where }),
      ])

      const ambienteEmpresa = await prisma.empresa.findUnique({
        where: { id: user.empresaId },
        select: { ambienteNFe: true },
      })

      return {
        // `data` é o formato lido pela tela; `dados` mantido por compatibilidade.
        data: dados,
        dados,
        ambiente: ambienteEmpresa?.ambienteNFe ?? null,
        total,
        page: filtros.page,
        limit: filtros.limit,
        totalPages: Math.ceil(total / filtros.limit),
      }
    } catch (err: any) {
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Parâmetros inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // GET /nfe/:id — Detalhe da NF-e (documento + itens + eventos), isolado
  // Requirements: 6.1
  // ==========================================================================
  app.get('/nfe/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    const { id } = idParamsSchema.parse(request.params)

    const doc = await prisma.documentoFiscal.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        id: true, tipo: true, modelo: true, serie: true, numero: true,
        chaveAcesso: true, status: true, naturezaOp: true, dataEmissao: true,
        dataSaida: true, finalidade: true, emitenteCnpj: true, emitenteRazao: true,
        destCpfCnpj: true, destRazao: true, destUf: true,
        valorProdutos: true, valorFrete: true, valorDesconto: true, valorTotal: true,
        valorIcms: true, valorIcmsSt: true, valorIpi: true, valorPis: true, valorCofins: true,
        protocolo: true, dataAutorizacao: true, codigoRejeicao: true, motivoRejeicao: true,
        contingencia: true, ambiente: true, criadoEm: true,
        itens: true,
        eventos: true,
      },
    })
    if (!doc) return reply.status(404).send({ message: 'NF-e não encontrada' })

    // Anexa orientação amigável se rejeitada
    let rejeicao: ReturnType<typeof mapearRejeicao> | undefined
    if (doc.status === 'REJEITADO' && doc.codigoRejeicao) {
      rejeicao = mapearRejeicao(doc.codigoRejeicao, doc.motivoRejeicao || '')
    }
    return { ...doc, rejeicao }
  })

  // ==========================================================================
  // GET /nfe/:id/xml — Download do XML autorizado (nfeProc)
  // Requirements: 6.2
  // ==========================================================================
  app.get('/nfe/:id/xml', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    const { id } = idParamsSchema.parse(request.params)

    const doc = await prisma.documentoFiscal.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { chaveAcesso: true, xmlAutorizado: true, xmlEnviado: true, status: true },
    })
    if (!doc) return reply.status(404).send({ message: 'NF-e não encontrada' })
    const xml = doc.xmlAutorizado || doc.xmlEnviado
    if (!xml) return reply.status(422).send({ message: 'XML ainda não disponível para esta NF-e' })

    reply.header('Content-Type', 'application/xml')
    reply.header('Content-Disposition', `attachment; filename="NFe-${doc.chaveAcesso || id}.xml"`)
    return reply.send(xml)
  })

  // ==========================================================================
  // POST /nfe/:id/retransmitir — Reprocessa uma NF-e REJEITADA
  // Regera XML a partir dos dados atuais, reassina e retransmite. Se autorizar,
  // amarra pós-autorização (título + estoque, idempotente).
  // Requirements: 4.1, 4.2, 4.3
  // ==========================================================================
  app.post('/nfe/:id/retransmitir', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    const { id } = idParamsSchema.parse(request.params)

    const doc = await prisma.documentoFiscal.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true, status: true, vendaEfetivadaId: true },
    })
    if (!doc) return reply.status(404).send({ message: 'NF-e não encontrada' })
    if (doc.status !== 'REJEITADO') {
      return reply.status(422).send({ message: 'Apenas NF-e REJEITADA pode ser retransmitida' })
    }
    if (!doc.vendaEfetivadaId) {
      return reply.status(422).send({
        message: 'Esta NF-e não tem venda vinculada — reemita a partir do pedido/venda de origem.',
      })
    }

    // Reemite pelo caminho de venda (regera dados atuais, número novo) e amarra.
    const venda = await prisma.vendaEfetivada.findFirst({
      where: { id: doc.vendaEfetivadaId, empresaId: user.empresaId },
      select: { pedidoVendaId: true },
    })
    if (!venda?.pedidoVendaId) {
      return reply.status(422).send({ message: 'Pedido de origem não encontrado para reprocessar' })
    }

    const pedido = await prisma.pedidoVenda.findFirst({
      where: { id: venda.pedidoVendaId, empresaId: user.empresaId },
      include: {
        itens: {
          include: {
            produto: { select: { codigo: true, nome: true, ncm: true, cfopEstadual: true, cfopInterest: true, unidade: true } },
          },
        },
      },
    })
    if (!pedido) return reply.status(404).send({ message: 'Pedido de origem não encontrado' })

    try {
      const resultado = await vendaFiscalService.emitirParaVenda({
        empresaId: user.empresaId,
        pedidoVenda: {
          id: pedido.id,
          numero: pedido.numero,
          clienteId: pedido.clienteId,
          valorTotal: pedido.valorTotal,
          itens: pedido.itens.map((item) => ({
            produtoId: item.produtoId,
            quantidade: item.quantidade,
            precoFinal: item.precoFinal,
            valorTotal: item.valorTotal,
            unidade: item.unidade,
            produto: {
              codigo: item.produto.codigo,
              nome: item.produto.nome,
              ncm: item.produto.ncm,
              cfopEstadual: item.produto.cfopEstadual,
              cfopInterest: item.produto.cfopInterest,
              unidade: item.produto.unidade,
            },
          })),
        } as any,
      })

      if (resultado.status === 'REJEITADO') {
        const rej = mapearRejeicao(resultado.codigoRejeicao || 0, resultado.motivoRejeicao || '')
        return reply.status(422).send({
          message: 'NF-e rejeitada novamente pela SEFAZ',
          cStat: resultado.codigoRejeicao,
          xMotivo: resultado.motivoRejeicao,
          orientacao: rej.amigavel,
          acao: rej.acao,
        })
      }

      // Vincula a nova NF-e à mesma venda e amarra
      if (resultado.documentoFiscalId) {
        await prisma.documentoFiscal.update({
          where: { id: resultado.documentoFiscalId },
          data: { vendaEfetivadaId: doc.vendaEfetivadaId },
        })
        await amarrarPosAutorizacaoNfe(prisma, resultado.documentoFiscalId)
      }

      return reply.send({
        message: 'NF-e retransmitida',
        documentoFiscalId: resultado.documentoFiscalId,
        status: resultado.status,
        chaveAcesso: resultado.chaveAcesso,
        protocolo: resultado.protocolo,
      })
    } catch (err: any) {
      if (err instanceof ErroFiscal) return reply.status(422).send(err.toJSON())
      return reply.status(500).send({ message: err.message || 'Erro ao retransmitir NF-e' })
    }
  })

  // ==========================================================================
  // POST /nfe/:id/consultar-sefaz — Consulta a situação da NF-e na SEFAZ (só leitura)
  // ==========================================================================
  app.post('/nfe/:id/consultar-sefaz', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    try {
      const { id } = idParamsSchema.parse(request.params)
      const doc = await prisma.documentoFiscal.findFirst({
        where: { id, empresaId: user.empresaId, tipo: 'NFE' },
        select: { chaveAcesso: true, emitenteCnpj: true, emitenteUf: true, ambiente: true },
      })
      if (!doc) return reply.status(404).send({ message: 'NF-e não encontrada' })
      if (!doc.chaveAcesso) {
        return reply.status(422).send({ message: 'NF-e sem chave de acesso (nunca foi transmitida)' })
      }
      const deps = await obterDependenciasEventos(doc.emitenteCnpj, user.empresaId, doc.emitenteUf, doc.ambiente)
      const r = await deps.sefazClient.consultarProtocolo(doc.chaveAcesso)
      return {
        sucesso: true,
        cStat: r.codigoStatus,
        xMotivo: r.motivoStatus,
        protocolo: r.protocolo || null,
        dataRecebimento: r.dataAutorizacao || null,
      }
    } catch (err: any) {
      if (err instanceof ErroFiscal) return reply.status(422).send(err.toJSON())
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'ID inválido', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro ao consultar SEFAZ' })
    }
  })

  // ==========================================================================
  // POST /nfe/:id/enviar-email — Envia XML + DANFE por e-mail
  // ==========================================================================
  app.post('/nfe/:id/enviar-email', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    try {
      const { id } = idParamsSchema.parse(request.params)
      const body = z.object({
        emails: z.array(z.string().email()).min(1, 'Informe ao menos um e-mail'),
        incluirPdf: z.boolean().default(true),
        incluirXml: z.boolean().default(true),
      }).parse(request.body)

      const doc = await prisma.documentoFiscal.findFirst({
        where: { id, empresaId: user.empresaId, tipo: 'NFE' },
        include: { empresa: true },
      })
      if (!doc) return reply.status(404).send({ message: 'NF-e não encontrada' })
      if (doc.status !== 'AUTORIZADO' && doc.status !== 'CANCELADO') {
        return reply.status(422).send({ message: `Só é possível enviar NF-e AUTORIZADA ou CANCELADA. Status atual: ${doc.status}` })
      }

      const smtp = await criarTransporteSmtpEmpresa(user.empresaId)
      if (!smtp) {
        return reply.status(422).send({ message: 'Configuração SMTP não encontrada. Acesse Configurações → Email/SMTP para configurar o servidor de e-mail.' })
      }
      const attachments = await anexosNfe(doc, user.empresaId, body.incluirXml, body.incluirPdf)
      if (attachments.length === 0) {
        return reply.status(422).send({ message: 'Nenhum anexo disponível para envio (XML ou DANFE)' })
      }

      const empresa = doc.empresa
      const valor = Number(doc.valorTotal).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
      const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #1976d2;">NF-e nº ${doc.numero}</h2>
          <p style="margin: 0 0 12px;"><strong>${empresa?.razaoSocial || 'Emitente'}</strong>${empresa?.cnpj ? ` — CNPJ: ${empresa.cnpj}` : ''}</p>
          <table style="width: 100%; border-collapse: collapse; margin: 12px 0;">
            <tr><td style="padding: 6px; border: 1px solid #ddd; font-weight: bold;">Chave de Acesso</td><td style="padding: 6px; border: 1px solid #ddd;">${doc.chaveAcesso || 'N/A'}</td></tr>
            <tr><td style="padding: 6px; border: 1px solid #ddd; font-weight: bold;">Série</td><td style="padding: 6px; border: 1px solid #ddd;">${doc.serie}</td></tr>
            <tr><td style="padding: 6px; border: 1px solid #ddd; font-weight: bold;">Valor Total</td><td style="padding: 6px; border: 1px solid #ddd;">${valor}</td></tr>
            <tr><td style="padding: 6px; border: 1px solid #ddd; font-weight: bold;">Status</td><td style="padding: 6px; border: 1px solid #ddd;">${doc.status}</td></tr>
            <tr><td style="padding: 6px; border: 1px solid #ddd; font-weight: bold;">Protocolo</td><td style="padding: 6px; border: 1px solid #ddd;">${doc.protocolo || 'N/A'}</td></tr>
          </table>
          ${doc.ambiente === 2 ? '<p style="color:#c92a2a;"><strong>Emitida em ambiente de homologação — sem valor fiscal.</strong></p>' : ''}
          <p style="font-size: 12px; color: #666;">E-mail enviado automaticamente por ${empresa?.razaoSocial || 'Vizor ERP'}.</p>
        </div>
      `.trim()

      await smtp.transporter.sendMail({
        from: smtp.from,
        to: body.emails.join(', '),
        subject: `NF-e nº ${doc.numero} - ${empresa?.razaoSocial || 'Emitente'}`,
        html,
        attachments,
      })
      return { sucesso: true, message: `E-mail enviado para ${body.emails.join(', ')}` }
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro ao enviar e-mail' })
    }
  })

  // ==========================================================================
  // POST /nfe/enviar-email-lote — Envia várias NF-e (uma mensagem por nota)
  // ==========================================================================
  app.post('/nfe/enviar-email-lote', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    try {
      const body = z.object({
        ids: z.array(z.string().uuid()).min(1).max(50),
        emails: z.array(z.string().email()).min(1),
        incluirPdf: z.boolean().default(true),
        incluirXml: z.boolean().default(true),
      }).parse(request.body)

      const smtp = await criarTransporteSmtpEmpresa(user.empresaId)
      if (!smtp) return reply.status(422).send({ message: 'Configuração SMTP não encontrada. Acesse Configurações → Email/SMTP.' })

      const resultados: Array<{ id: string; numero?: number; sucesso: boolean; message?: string }> = []
      for (const docId of body.ids) {
        try {
          const doc = await prisma.documentoFiscal.findFirst({
            where: { id: docId, empresaId: user.empresaId, tipo: 'NFE', status: { in: ['AUTORIZADO', 'CANCELADO'] } },
            include: { empresa: true },
          })
          if (!doc) {
            resultados.push({ id: docId, sucesso: false, message: 'NF-e não encontrada ou status inválido' })
            continue
          }
          const attachments = await anexosNfe(doc, user.empresaId, body.incluirXml, body.incluirPdf)
          if (attachments.length === 0) {
            resultados.push({ id: docId, numero: doc.numero, sucesso: false, message: 'Nenhum anexo disponível' })
            continue
          }
          await smtp.transporter.sendMail({
            from: smtp.from,
            to: body.emails.join(', '),
            subject: `NF-e nº ${doc.numero} - ${doc.empresa?.razaoSocial || 'Emitente'}`,
            html: `<p>NF-e nº ${doc.numero} | Chave: ${doc.chaveAcesso || 'N/A'} | Valor: R$ ${Number(doc.valorTotal).toFixed(2)}</p>`,
            attachments,
          })
          resultados.push({ id: docId, numero: doc.numero, sucesso: true, message: 'Enviado' })
        } catch (err: any) {
          resultados.push({ id: docId, sucesso: false, message: err.message })
        }
      }
      return {
        resumo: { total: body.ids.length, enviados: resultados.filter(r => r.sucesso).length, falhas: resultados.filter(r => !r.sucesso).length },
        resultados,
      }
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // POST /nfe/cancelar-lote — Cancela várias NF-e autorizadas
  // ==========================================================================
  app.post('/nfe/cancelar-lote', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    try {
      const body = z.object({
        ids: z.array(z.string().uuid()).min(1).max(50),
        justificativa: z.string().min(15).max(255),
      }).parse(request.body)

      const resultados: Array<{ id: string; sucesso: boolean; message?: string }> = []
      for (const docId of body.ids) {
        try {
          const r = await cancelarNfeDocumento(user.empresaId, docId, body.justificativa)
          const ok = r.http === 200
          resultados.push({
            id: docId,
            sucesso: ok,
            message: ok ? 'Cancelada' : (r.corpo?.message || r.corpo?.erros?.map((e: any) => e.descricao || e.mensagem).join('; ') || 'Falha no cancelamento'),
          })
        } catch (err: any) {
          resultados.push({ id: docId, sucesso: false, message: err.message })
        }
      }
      return {
        resumo: { total: body.ids.length, cancelados: resultados.filter(r => r.sucesso).length, falhas: resultados.filter(r => !r.sucesso).length },
        resultados,
      }
    } catch (err: any) {
      if (err.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })

  // ==========================================================================
  // POST /nfce/emitir — Emitir NFC-e (modelo 65)
  // Requirements: 5.8
  // ==========================================================================
  app.post('/nfce/emitir', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    if (!user.empresaId) {
      return reply.status(403).send({ message: 'Usuário sem empresa vinculada' })
    }

    try {
      const body = emissaoNFCeInputSchema.parse(request.body)

      // Buscar dados da empresa emitente
      const empresa = await prisma.empresa.findUnique({
        where: { id: user.empresaId },
      })

      if (!empresa) {
        return reply.status(404).send({ message: 'Empresa não encontrada' })
      }

      // Montar dados de emissão para o serviço NFC-e
      const ufEmitente = (empresa as any).uf || ''

      const dadosNFCe = {
        modelo: 65,
        serie: body.serie,
        nNF: await proximoNumeroNFCe(user.empresaId, body.serie),
        cUF: obterCodigoUF(ufEmitente),
        cNF: String(Math.floor(Math.random() * 99999999)).padStart(8, '0'),
        tpEmis: 1,
        cMunFG: (empresa as any).codigoMunicipio || '',
        naturezaOp: 'VENDA',
        tipoOperacao: 1 as const,
        finalidade: 1 as const,
        dataEmissao: new Date(),
        ambiente: body.ambiente,
        emitente: {
          cnpj: (empresa as any).cnpj || '',
          razaoSocial: (empresa as any).razaoSocial || (empresa as any).nome || '',
          uf: ufEmitente,
          ie: (empresa as any).inscEstadual || '', // campo real é inscEstadual
          crt: await crtDaEmpresa(user.empresaId, (empresa as any).regimeTributario),
          endereco: {
            logradouro: (empresa as any).logradouro || '',
            numero: (empresa as any).numero || '',
            bairro: (empresa as any).bairro || '',
            codigoMunicipio: (empresa as any).codigoMunicipio || '',
            municipio: (empresa as any).cidade || '', // campo real é cidade
            uf: ufEmitente,
            cep: (empresa as any).cep || '',
          },
        },
        destinatario: body.destCpf
          ? {
              cpfCnpj: body.destCpf,
              razaoSocial: body.destNome || '',
            }
          : undefined,
        itens: body.itens.map((item, index) => ({
          nItem: index + 1,
          produtoId: item.produtoId,
          codigoProd: item.codigoProd,
          descricao: item.descricao,
          ncm: item.ncm,
          cest: item.cest,
          cfop: item.cfop,
          unidade: item.unidade,
          quantidade: item.quantidade,
          valorUnitario: item.valorUnitario,
          valorTotal: item.quantidade * item.valorUnitario,
          valorDesconto: item.valorDesconto || 0,
        })),
        pagamento: {
          forma: body.formaPagamento,
          valor: body.valorPago,
          troco: body.valorTroco,
        },
      }

      const resultado = await nfceEmissaoService.emitir({
        empresaId: user.empresaId,
        dadosNFCe: dadosNFCe as any,
      })

      const statusCode = resultado.sucesso ? 200 : 422
      return reply.status(statusCode).send(resultado)
    } catch (err: any) {
      if (err instanceof ErroFiscal) {
        return reply.status(422).send(err.toJSON())
      }
      if (err.name === 'ZodError') {
        return reply.status(400).send({ message: 'Dados inválidos', erros: err.errors })
      }
      return reply.status(500).send({ message: err.message || 'Erro interno' })
    }
  })
}

// === Helpers ===

/**
 * Obtém o próximo número de NF-e para uma série.
 */
async function proximoNumeroNFe(empresaId: string, serie: number): Promise<number> {
  const ultimo = await prisma.documentoFiscal.findFirst({
    where: { empresaId, tipo: 'NFE', serie },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })

  return (ultimo?.numero || 0) + 1
}

/**
 * Obtém o próximo número de NFC-e para uma série.
 */
async function proximoNumeroNFCe(empresaId: string, serie: number): Promise<number> {
  const ultimo = await prisma.documentoFiscal.findFirst({
    where: { empresaId, tipo: 'NFCE', serie },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })

  return (ultimo?.numero || 0) + 1
}

/**
 * Obtém código UF IBGE a partir da sigla.
 */
function obterCodigoUF(uf: string): number {
  const codes: Record<string, number> = {
    RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17,
    MA: 21, PI: 22, CE: 23, RN: 24, PB: 25, PE: 26, AL: 27,
    SE: 28, BA: 29, MG: 31, ES: 32, RJ: 33, SP: 35,
    PR: 41, SC: 42, RS: 43, MS: 50, MT: 51, GO: 52, DF: 53,
  }
  return codes[uf.toUpperCase()] || 35 // Default SP
}

/**
 * Cancela uma NF-e autorizada (evento 110111) e reverte título/estoque.
 * Usado pela rota individual e pelo cancelamento em lote. Isolado por empresa.
 */
async function cancelarNfeDocumento(
  empresaId: string,
  id: string,
  justificativa: string,
): Promise<{ http: number; corpo: any }> {
  const documento = await prisma.documentoFiscal.findFirst({
    where: { id, empresaId, tipo: 'NFE' },
    include: { eventos: true },
  })
  if (!documento) return { http: 404, corpo: { message: 'NF-e não encontrada' } }
  if (documento.status !== 'AUTORIZADO') {
    return {
      http: 422,
      corpo: { message: `Apenas NF-e com status AUTORIZADO pode ser cancelada. Status atual: ${documento.status}` },
    }
  }
  if (!documento.chaveAcesso || !documento.protocolo) {
    return { http: 422, corpo: { message: 'NF-e sem chave de acesso ou protocolo de autorização' } }
  }

  const docEvento: DocumentoParaEvento & { protocolo: string } = {
    id: documento.id,
    chaveAcesso: documento.chaveAcesso,
    cnpjEmitente: documento.emitenteCnpj,
    ambiente: documento.ambiente,
    dataAutorizacao: documento.dataAutorizacao || documento.criadoEm,
    proximoSeqEvento: documento.eventos.length + 1,
    protocolo: documento.protocolo,
  }

  const deps = await obterDependenciasEventos(documento.emitenteCnpj, empresaId, documento.emitenteUf, documento.ambiente)
  const resultado = await cancelar({ documentoId: id, justificativa }, docEvento, deps)

  if (resultado.sucesso) {
    await prisma.$transaction([
      prisma.documentoFiscal.update({ where: { id }, data: { status: 'CANCELADO' } }),
      prisma.eventoDocumentoFiscal.create({
        data: {
          documentoFiscalId: id,
          tipoEvento: '110111',
          sequencia: docEvento.proximoSeqEvento,
          dataEvento: resultado.dataEvento,
          protocolo: resultado.protocolo,
          justificativa,
          status: 'REGISTRADO',
        },
      }),
    ])
    // Reversão pós-cancelamento: cancela títulos em aberto e estorna estoque (idempotente).
    await reverterPosAutorizacaoNfe(prisma, empresaId, id).catch(() => {})
  }

  return { http: resultado.sucesso ? 200 : 422, corpo: resultado }
}

/** Monta o transporte SMTP da empresa (config do banco, com fallback para env). */
async function criarTransporteSmtpEmpresa(empresaId: string): Promise<{ transporter: any; from: string } | null> {
  const nodemailer = require('nodemailer')
  const configSmtp = await prisma.configSmtp.findUnique({ where: { empresaId } })
  const smtpHost = configSmtp?.host || process.env.SMTP_HOST
  const smtpUser = configSmtp?.usuario || process.env.SMTP_USER
  const smtpPass = configSmtp?.senha || process.env.SMTP_PASS
  const smtpPort = configSmtp?.porta || Number(process.env.SMTP_PORT) || 587
  if (!smtpHost || !smtpUser || !smtpPass) return null
  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: { user: smtpUser, pass: smtpPass },
    tls: (configSmtp?.usarTls ?? true) ? { rejectUnauthorized: false } : undefined,
  })
  return { transporter, from: configSmtp?.emailFrom || process.env.SMTP_FROM || smtpUser }
}

/** Anexos (XML + DANFE) de uma NF-e para envio por e-mail. */
async function anexosNfe(
  doc: { id: string; chaveAcesso: string | null; serie: number; numero: number; status: string; xmlAutorizado: string | null },
  empresaId: string,
  incluirXml: boolean,
  incluirPdf: boolean,
): Promise<any[]> {
  const anexos: any[] = []
  if (incluirXml && doc.xmlAutorizado) {
    const nome = doc.chaveAcesso ? `${doc.chaveAcesso}-nfe.xml` : `NFe-${doc.serie}-${doc.numero}.xml`
    anexos.push({ filename: nome, content: doc.xmlAutorizado, contentType: 'application/xml' })
  }
  if (incluirPdf && doc.status === 'AUTORIZADO') {
    try {
      const pdf = await danfePdfService.gerarDanfe(doc.id, empresaId)
      anexos.push({ filename: `DANFE-${doc.numero}-${doc.serie}.pdf`, content: pdf, contentType: 'application/pdf' })
    } catch (e: any) {
      console.warn(`[nfe-email] Falha ao gerar DANFE: ${e?.message}`)
    }
  }
  return anexos
}

/**
 * Obtém as dependências necessárias para eventos (certificado + SEFAZ client).
 */
async function obterDependenciasEventos(
  cnpjEmitente: string,
  empresaId: string,
  ufEmitente: string,
  ambienteDoc?: number | null,
): Promise<DependenciasEventos> {
  const certificado = await certificadoService.obterParaAssinatura(cnpjEmitente, empresaId)

  // Ambiente vem do próprio documento (mesmo valor do tpAmb do XML); a env var é só fallback.
  const ambiente = Number(ambienteDoc) || Number(process.env.SEFAZ_AMBIENTE) || 2

  const sefazConfig: SefazConfig = {
    ambiente: ambiente === 1 ? AmbienteSefaz.PRODUCAO : AmbienteSefaz.HOMOLOGACAO,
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

  const sefazClient = criarSefazClient(sefazConfig, urlResolver)

  return {
    sefazClient,
    certificado: {
      pfxBuffer: certificado.pfxBuffer,
      senha: certificado.senha,
    },
  }
}
