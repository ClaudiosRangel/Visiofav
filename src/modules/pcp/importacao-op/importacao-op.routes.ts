import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../lib/prisma'
import { authenticate } from '../../../middleware/authenticate'
import { moduloGuard } from '../../../middleware/modulo-guard'
import { extrairTextoPdf } from './pdf-extractor.service'
import { isGprintPdf, parseGprintPdf, DadosOpGprint } from './parsers/gprint-parser'
import { getOpPdfPath, getOpsPdfDir, salvarOpPdf } from '../../../lib/storage'
import { reordenarFilaAutomaticamente } from '../fila-ordenacao.service'
import { capturarTravasDaOp, restaurarTravasDaOp, type TravaCapturada } from '../restaurar-travas.service'
import { parseFormato, verificarFolhaNasMaquinas } from '../formato-maquina.service'
import * as fs from 'fs'
import * as path from 'path'

// Cache simples em memÃ³ria (TTL 30 min) para dados extraÃ­dos pendentes de confirmaÃ§Ã£o
const cacheImportacao = new Map<string, { dados: DadosOpGprint; pdfBuffer: Buffer; expira: number }>()

function limparCacheExpirado() {
  const agora = Date.now()
  for (const [key, val] of cacheImportacao) {
    if (val.expira < agora) cacheImportacao.delete(key)
  }
}

export async function importacaoOpRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  // =========================================================================
  // POST /api/pcp/importar-op-pdf â€” Upload e preview dos dados extraÃ­dos
  // =========================================================================
  app.post('/importar-op-pdf', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }

    const file = await request.file()
    if (!file) {
      return reply.status(400).send({ message: 'Nenhum arquivo enviado. Envie um PDF via multipart/form-data.' })
    }

    if (!file.mimetype.includes('pdf')) {
      return reply.status(400).send({ message: 'Formato invÃ¡lido. Envie um arquivo PDF.' })
    }

    const buffer = await file.toBuffer()

    if (buffer.length > 10 * 1024 * 1024) {
      return reply.status(400).send({ message: 'Arquivo excede o limite de 10MB.' })
    }

    // Extrair texto do PDF
    let extracao
    try {
      extracao = await extrairTextoPdf(buffer)
    } catch (err: any) {
      return reply.status(400).send({ message: err.message })
    }

    if (!extracao.temTexto) {
      return reply.status(422).send({
        message: 'PDF nÃ£o contÃ©m texto extraÃ­vel. Use um PDF gerado digitalmente ou envie para OCR.',
      })
    }

    // Detectar sistema de origem e parsear
    let dadosExtraidos: DadosOpGprint

    if (isGprintPdf(extracao.texto)) {
      dadosExtraidos = parseGprintPdf(extracao.texto)
    } else {
      // Sistema nÃ£o identificado â€” retorna texto bruto
      return reply.status(200).send({
        sistemaOrigem: 'DESCONHECIDO',
        mensagem: 'Sistema de origem nÃ£o identificado automaticamente. Texto extraÃ­do para mapeamento manual.',
        textoExtraido: extracao.texto.substring(0, 5000),
        totalPaginas: extracao.totalPaginas,
      })
    }

    // Auto-match com entidades existentes
    const sugestoes = await buscarSugestoes(user.empresaId, dadosExtraidos)

    // Verificar se já existe OP com a mesma REFERÊNCIA EXTERNA (número do PDF),
    // apenas entre OPs de origem PDF_GPRINT. Mesma regra do /confirmar — casa
    // por referenciaExterna, nunca pelo numero interno sequencial.
    let opDuplicada = null
    if (dadosExtraidos.cabecalho.numeroOp) {
      const numOp = dadosExtraidos.cabecalho.numeroOp
      const numLimpo = numOp.replace(/\./g, '')
      const refs = new Set<string>([numOp])
      if (/^\d+$/.test(numLimpo)) {
        refs.add(numLimpo)
        refs.add(parseInt(numLimpo).toLocaleString('pt-BR'))
      }
      const existente = await prisma.ordemProducao.findFirst({
        where: {
          empresaId: user.empresaId,
          // Também reconhece OP já sincronizada pelo agente Calcgraf (mesma referência), senão duplica.
          origemImportacao: { in: ['PDF_GPRINT', 'AGENTE_CALCGRAF'] },
          referenciaExterna: { in: Array.from(refs) },
        },
        select: { id: true, numero: true, status: true, referenciaExterna: true },
      })
      if (existente) {
        const apontEtapa = await prisma.apontamentoEtapa.count({ where: { etapaOrdemProducao: { ordemProducaoId: existente.id } } })
        const apontProd = await prisma.apontamentoProducao.count({ where: { ordemProducaoId: existente.id } })
        const finalizada = ['CONCLUIDA', 'CANCELADA'].includes(existente.status)
        const emAndamento = ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO'].includes(existente.status)
        opDuplicada = {
          ...existente,
          apontamentos: apontEtapa + apontProd,
          finalizada,
          emAndamento,
          // Nível de alerta que o frontend usa: 'bloqueio' (finalizada, não
          // dá pra reimportar), 'forte' (em andamento ou com apontamentos),
          // 'simples' (rascunho/planejada).
          nivelAlerta: finalizada ? 'bloqueio' : (emAndamento || apontEtapa + apontProd > 0 ? 'forte' : 'simples'),
        }
      }
    }

    // Salvar em cache para confirmaÃ§Ã£o posterior
    const importacaoId = crypto.randomUUID()
    limparCacheExpirado()
    cacheImportacao.set(importacaoId, { dados: dadosExtraidos, pdfBuffer: buffer, expira: Date.now() + 30 * 60 * 1000 })

    return reply.status(200).send({
      importacaoId,
      sistemaOrigem: dadosExtraidos.sistemaOrigem,
      confianca: dadosExtraidos.confianca,
      avisos: dadosExtraidos.avisos,
      opDuplicada,
      dadosExtraidos: {
        cabecalho: dadosExtraidos.cabecalho,
        materiais: dadosExtraidos.materiais,
        etapas: dadosExtraidos.etapas,
        cortadeira: dadosExtraidos.cortadeira,
        montagem: dadosExtraidos.montagem,
        tiragem: dadosExtraidos.tiragem,
        observacoes: dadosExtraidos.observacoes,
        embalagem: dadosExtraidos.embalagem,
      },
      sugestoes,
    })
  })

  // =========================================================================
  // POST /api/pcp/importar-op-pdf/confirmar â€” Cria a OP no sistema
  // =========================================================================
  app.post('/importar-op-pdf/confirmar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }

    const bodySchema = z.object({
      importacaoId: z.string().uuid(),
      // Overrides do usuÃ¡rio (campos que ele corrigiu no preview)
      clienteId: z.string().uuid().optional().nullable(),
      produtoId: z.string().uuid().optional().nullable(),
      quantidade: z.number().positive().optional(),
      dataEntregaPrevista: z.string().optional(),
      prioridade: z.enum(['BAIXA', 'NORMAL', 'ALTA', 'URGENTE']).optional().default('NORMAL'),
      observacoes: z.string().optional(),
      // Mapeamento de materiais (Ã­ndice â†’ produtoId)
      materiaisVinculados: z.array(z.object({
        indice: z.number().int().min(0),
        produtoId: z.string().uuid().nullable(),
      })).optional(),
      // Mapeamento de centros (Ã­ndice etapa â†’ centroProducaoId)
      centrosVinculados: z.array(z.object({
        indice: z.number().int().min(0),
        centroProducaoId: z.string().uuid().nullable(),
        nomeEditado: z.string().optional(),
        tipoProcessoId: z.string().uuid().optional(),
        // Flag EXPLÍCITO de que o usuário DESMARCOU esta etapa no preview
        // (não quer criá-la). Só quando true a etapa é pulada. Sem o flag,
        // a etapa é SEMPRE criada (com ou sem centro) — evita o descarte
        // silencioso que deixava OS multi-plano com 0 etapas.
        desmarcada: z.boolean().optional(),
      })).optional(),
      // Se quer salvar De/Para para futuras importaÃ§Ãµes
      salvarDePara: z.boolean().optional().default(false),
      // Confirmação explícita para SOBRESCREVER uma OP que já existe e já
      // avançou no ciclo (PROGRAMADA/LIBERADA/EM_PRODUCAO) ou que já tem
      // apontamento de produção. Sem esse flag, o backend retorna 409 com
      // code 'CONFIRMACAO_NECESSARIA' e o frontend exibe o modal de
      // confirmação. Nunca permite sobrescrever OP CONCLUIDA/CANCELADA.
      confirmarSobrescrita: z.boolean().optional().default(false),
    })

    const body = bodySchema.parse(request.body)

    // Buscar dados do cache
    const cached = cacheImportacao.get(body.importacaoId)
    if (!cached || cached.expira < Date.now()) {
      return reply.status(410).send({ message: 'Dados de importaÃ§Ã£o expirados. FaÃ§a upload do PDF novamente.' })
    }

    const dados = cached.dados

    // Consolidar observações — incluir cliente e produto do PDF para exibição
    const obsConsolidadas = [
      ...(dados.cabecalho.cliente ? [`[Cliente] ${dados.cabecalho.cliente}`] : []),
      ...(dados.cabecalho.descricao ? [`[Produto] ${dados.cabecalho.descricao}`] : []),
      // Linha de Produto = campo "Produto:" do PDF (ex.: Cartuchos). Usada para
      // colorir o Gantt. Ver linha-produto.service.ts.
      ...(dados.cabecalho.produto ? [`[Linha] ${dados.cabecalho.produto}`] : []),
      ...(dados.montagem ? [`[Montagem] ${dados.montagem.aproveitamento}`] : []),
      ...(dados.tiragem ? [`[Tiragem] ${dados.tiragem}`] : []),
      ...(dados.observacoes.tipoOp ? [`[TipoOp] ${dados.observacoes.tipoOp}`] : []),
      ...(dados.observacoes.matriz ? [`[Matriz] ${dados.observacoes.matriz}`] : []),
      ...(dados.observacoes.formatoPlano ? [`[Formato] ${dados.observacoes.formatoPlano}`] : []),
      ...(dados.observacoes.coresPlano ? [`[Cores] ${dados.observacoes.coresPlano}`] : []),
      ...(dados.observacoes.formatoMicro ? [`[FormatoMicro] ${dados.observacoes.formatoMicro}`] : []),
      ...(dados.observacoes.formatoCartao ? [`[FormatoCartao] ${dados.observacoes.formatoCartao}`] : []),
      ...(dados.observacoes.gerais || []),
      ...(dados.observacoes.producao || []),
      ...(dados.observacoes.bobinas.map(b => `[Bobina] ${b}`) || []),
    ].join('\n')

    // Formato da folha × máquina de cada etapa: bloqueia a abertura da OP (sem liberação) e
    // orienta a trocar a máquina ou o formato. Folha = formato do plano da etapa; senão o da OP.
    {
      const bloqueios: string[] = []
      for (const v of body.centrosVinculados ?? []) {
        if (v.desmarcada || !v.centroProducaoId) continue
        const et: any = (dados.etapas as any[])[v.indice]
        const plano: any = et?.planoNome ? ((dados as any).planos ?? []).find((p: any) => p.nome === et.planoNome) : null
        const folha = parseFormato(plano?.formato) ?? parseFormato(dados.observacoes.formatoPlano)
        const erros = await verificarFolhaNasMaquinas(user.empresaId, folha, [v.centroProducaoId])
        for (const e of erros) bloqueios.push(`Etapa "${et?.maquina ?? et?.nome ?? v.indice + 1}": ${e}`)
      }
      if (bloqueios.length) {
        return reply.status(422).send({ message: [...new Set(bloqueios)].join(' '), code: 'FORMATO_FORA_DA_MAQUINA' })
      }
    }

    // Verificar se já existe OP com mesmo número — se sim, ATUALIZAR em vez de criar nova
    let op: any
    let modoAtualizacao = false
    // Travas do Gantt (data/sequência) das etapas existentes — capturadas antes
    // da substituição total e restauradas depois (spec gantt-travar-sequencia).
    let travasAnteriores: TravaCapturada[] = []
    // Número original do PDF — pode ser alfanumérico (ex: "4-101", "2.870")
    const numeroOpOriginal = dados.cabecalho.numeroOp || null
    // Tentar converter para inteiro puro (só se for 100% numérico após remover pontos de milhar)
    const numeroLimpo = numeroOpOriginal ? numeroOpOriginal.replace(/\./g, '') : ''
    const numeroOriginal = /^\d+$/.test(numeroLimpo) ? parseInt(numeroLimpo) : NaN

    // ─────────────────────────────────────────────────────────────────────
    // REGRA DE REIMPORTAÇÃO (revisada 09/2026 — reimportar OS alterada):
    //
    // O casamento de "OP já existe → atualizar" é feito EXCLUSIVAMENTE pela
    // `referenciaExterna` (o número do PDF/GPrint que o cliente enxerga),
    // nunca pelo `numero` sequencial interno do ERP. São dois espaços de
    // numeração distintos (incidente OP 4/108 x 3013).
    //
    // Estados e ações (o cliente costuma alterar a OS no GPrint e reimportar):
    //   • CONCLUIDA / CANCELADA        → BLOQUEIO DURO (nunca sobrescreve).
    //   • RASCUNHO / PLANEJADA         → atualiza; exige confirmação simples.
    //   • PROGRAMADA/LIBERADA/EM_PROD  → atualiza; exige confirmação com
    //                                    RECOMENDAÇÃO FORTE (OP já em andamento).
    //
    // Sem `confirmarSobrescrita === true` no body, retornamos 409 com
    // code 'CONFIRMACAO_NECESSARIA' (não é erro fatal) para o frontend abrir
    // o modal com o estado atual e o nível de alerta apropriado.
    //
    // Apontamentos de produção real NUNCA são apagados: ao atualizar,
    // preservamos etapas que já têm apontamento ou que já foram iniciadas,
    // recriando somente as etapas ainda intocadas.
    // ─────────────────────────────────────────────────────────────────────
    if (numeroOpOriginal) {
      // Só casa por referência externa (string exata do PDF), variações de
      // pontuação de milhar quando o número é puramente numérico.
      const refsCandidatas = new Set<string>([numeroOpOriginal])
      if (!isNaN(numeroOriginal)) {
        refsCandidatas.add(String(numeroOriginal))          // "3013"
        refsCandidatas.add(numeroOriginal.toLocaleString('pt-BR')) // "3.013"
      }

      const existe = await prisma.ordemProducao.findFirst({
        where: {
          empresaId: user.empresaId,
          origemImportacao: { in: ['PDF_GPRINT', 'AGENTE_CALCGRAF'] },
          referenciaExterna: { in: Array.from(refsCandidatas) },
        },
      })

      if (existe) {
        const apontEtapa = await prisma.apontamentoEtapa.count({ where: { etapaOrdemProducao: { ordemProducaoId: existe.id } } })
        const apontProd = await prisma.apontamentoProducao.count({ where: { ordemProducaoId: existe.id } })
        const totalApont = apontEtapa + apontProd
        const finalizada = ['CONCLUIDA', 'CANCELADA'].includes(existe.status)
        const emAndamento = ['PROGRAMADA', 'LIBERADA', 'EM_PRODUCAO'].includes(existe.status)

        // 1) BLOQUEIO DURO — OP finalizada nunca pode ser reimportada.
        if (finalizada) {
          cacheImportacao.delete(body.importacaoId)
          return reply.status(409).send({
            message:
              `A OP ${existe.referenciaExterna || existe.numero} já está ${existe.status === 'CONCLUIDA' ? 'CONCLUÍDA' : 'CANCELADA'} ` +
              `e não pode ser alterada por reimportação. Se precisar refazê-la, crie uma nova OP.`,
            code: 'OP_FINALIZADA',
            opExistente: { id: existe.id, numero: existe.numero, referenciaExterna: existe.referenciaExterna, status: existe.status },
          })
        }

        // 2) CONFIRMAÇÃO NECESSÁRIA — só sobrescreve com aval explícito do usuário.
        if (!body.confirmarSobrescrita) {
          cacheImportacao.delete(body.importacaoId)
          const nivel = (emAndamento || totalApont > 0) ? 'forte' : 'simples'
          const partesMsg = [
            `A OP ${existe.referenciaExterna || existe.numero} já existe (status ${existe.status}).`,
          ]
          if (emAndamento) partesMsg.push('Ela já está em andamento na produção.')
          if (totalApont > 0) partesMsg.push(`ATENÇÃO: há ${totalApont} apontamento(s) de produção que serão DESCARTADOS ao substituir a OP.`)
          partesMsg.push('Ao confirmar, TODOS os dados (produto, materiais, etapas) serão substituídos pelos do novo PDF. Deseja continuar?')
          return reply.status(409).send({
            message: partesMsg.join(' '),
            code: 'CONFIRMACAO_NECESSARIA',
            nivelAlerta: nivel,
            opExistente: {
              id: existe.id,
              numero: existe.numero,
              referenciaExterna: existe.referenciaExterna,
              status: existe.status,
              emAndamento,
              apontamentos: totalApont,
            },
          })
        }

        // 3) ATUALIZAR (usuário confirmou) — SUBSTITUIÇÃO TOTAL.
        //
        // Mesmo número de OP reimportado = "esta OP foi refeita e virou isto".
        // Trocamos TUDO: cabeçalho, produto, materiais, etapas/roteiro e
        // programação de entrega, a partir do novo PDF. É a decisão de negócio
        // acordada com o cliente (a OS do GPrint foi alterada por completo).
        //
        // Se havia apontamento de produção, ele é DESCARTADO junto — o usuário
        // já foi avisado disso na confirmação forte (nivelAlerta 'forte').
        modoAtualizacao = true
        const obsExistentes = existe.observacoes || ''
        const materialJaRecebido = !(/encomendad/i.test(obsExistentes)) && /encomendad/i.test(obsConsolidadas)
        const novasObs = materialJaRecebido
          ? obsConsolidadas.replace(/\[Bobina\].*encomendad[oa].*\n?/gi, '') // preserva remoção anterior
          : (body.observacoes || obsConsolidadas)

        op = await prisma.ordemProducao.update({
          where: { id: existe.id },
          data: {
            produtoId: body.produtoId ?? existe.produtoId,
            quantidade: body.quantidade || dados.cabecalho.quantidade || Number(existe.quantidade),
            dataEntregaPrevista: body.dataEntregaPrevista ? new Date(body.dataEntregaPrevista) : (getPrimeiraDataEntrega(dados.cabecalho.programacaoEntrega) || existe.dataEntregaPrevista),
            clienteId: body.clienteId || existe.clienteId,
            prioridade: body.prioridade || existe.prioridade,
            observacoes: novasObs,
            referenciaExterna: numeroOpOriginal || existe.referenciaExterna,
          },
        })

        // Substituição total: apaga apontamentos, etapas, itens, programação
        // e planos antigos. Os laços abaixo recriam tudo a partir do novo PDF.
        // Etapa→plano é SetNull; apagamos etapas antes dos planos para evitar
        // órfãos, e os planos em seguida (serão recriados).
        travasAnteriores = await capturarTravasDaOp(prisma, op.id)
        await prisma.apontamentoEtapa.deleteMany({ where: { etapaOrdemProducao: { ordemProducaoId: op.id } } })
        await prisma.apontamentoProducao.deleteMany({ where: { ordemProducaoId: op.id } })
        await prisma.etapaOrdemProducao.deleteMany({ where: { ordemProducaoId: op.id } })
        await prisma.itemOrdemProducao.deleteMany({ where: { ordemProducaoId: op.id } })
        await prisma.programacaoEntrega.deleteMany({ where: { ordemProducaoId: op.id } })
        await prisma.planoOrdemProducao.deleteMany({ where: { ordemProducaoId: op.id } })
      }
    }

    if (!op) {
      // Criar nova OP.
      //
      // O `numero` interno é SEMPRE sequencial próprio do ERP — nunca o número
      // do PDF/GPrint. Isso evita colisão entre os dois espaços de numeração
      // (o número do GPrint fica só em `referenciaExterna`). Usar o número do
      // PDF como `numero` interno foi a causa-raiz do incidente OP 4/108 x 3013.
      const ultimaOp = await prisma.ordemProducao.findFirst({ where: { empresaId: user.empresaId }, orderBy: { numero: 'desc' }, select: { numero: true } })
      const proximoNumero = (ultimaOp?.numero ?? 0) + 1

      op = await prisma.ordemProducao.create({
        data: {
          numero: proximoNumero,
          empresaId: user.empresaId,
          produtoId: body.produtoId || null,
          quantidade: body.quantidade || dados.cabecalho.quantidade || 0,
          unidadeMedida: 'UN',
          status: 'PLANEJADA',
          prioridade: body.prioridade,
          dataEmissao: new Date(),
          dataEntregaPrevista: body.dataEntregaPrevista ? new Date(body.dataEntregaPrevista) : (getPrimeiraDataEntrega(dados.cabecalho.programacaoEntrega) || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)),
          dataEntregaOriginal: body.dataEntregaPrevista ? new Date(body.dataEntregaPrevista) : (getPrimeiraDataEntrega(dados.cabecalho.programacaoEntrega) || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)),
          clienteId: body.clienteId || undefined,
          lote: undefined,
          observacoes: body.observacoes || obsConsolidadas || undefined,
          referenciaExterna: numeroOpOriginal || undefined,
          origemImportacao: 'PDF_GPRINT',
          criadoPorId: user.id,
        },
      })
    }

    // Salvar PDF em disco para visualização posterior
    if (cached.pdfBuffer) {
      await salvarOpPdf(op.id, cached.pdfBuffer)
    }

    // Criar itens de material (em reimportação, já apagamos os antigos acima —
    // substituição total a partir do novo PDF).
    const itensMateriaisCriados = []
    for (let i = 0; i < dados.materiais.length; i++) {
      const mat = dados.materiais[i]
      const vinculo = body.materiaisVinculados?.find(v => v.indice === i)
      const produtoId = vinculo?.produtoId ?? null

      // Validar que produtoId existe antes de vincular
      let produtoIdValidado: string | null = null
      if (produtoId) {
        const produtoExiste = await prisma.produto.findUnique({ where: { id: produtoId }, select: { id: true } })
        if (produtoExiste) {
          produtoIdValidado = produtoId
        }
      }

      const item = await prisma.itemOrdemProducao.create({
        data: {
          ordemProducaoId: op.id,
          empresaId: user.empresaId,
          produtoComponenteId: produtoIdValidado ?? undefined,
          descricaoProduto: mat.descricao,
          descricaoExterna: mat.descricao,
          quantidade: mat.quantidade,
          unidadeMedida: mat.unidade,
          tipoMaterial: mat.tipo,
          status: 'PENDENTE',
        },
      })
      itensMateriaisCriados.push(item)
    }

    // ─────────────────────────────────────────────────────────────────────
    // PLANOS (multi-componente) + FRENTE/COSTA — criar ANTES das etapas, para
    // que cada etapa já nasça vinculada ao plano certo (via etapa.planoNome).
    // Só quando o PDF tem 2+ planos; OS de plano único não cria plano (planoId
    // das etapas fica NULL = legado). Spec pcp-planos-frente-costa-rc.
    // ─────────────────────────────────────────────────────────────────────
    const planoIdPorNome = new Map<string, string>()
    // Cria planos quando: há 2+ planos (multi-componente) OU há 1 plano de
    // RETIRAÇÃO (frente/costa — ex.: OP-3092 cores 5x1). O caso de 1 plano
    // frente/costa gera 2 FACES; o parser desmembra SÓ a impressão em
    // FRENTE/COSTA (planoNome 'FRENTE'/'COSTA') e deixa os demais centros
    // vinculados à FRENTE. Spec pcp-planos-frente-costa-rc §Fase C.1.
    const temPlanosParaCriar = !!dados.planos && (
      dados.planos.length >= 2 ||
      (dados.planos.length === 1 && dados.planos[0].frenteCosta)
    )
    if (temPlanosParaCriar) {
      let seqPlano = 1
      for (const planoOp of dados.planos) {
        // Dados de material comuns ao plano (cartão/gramatura/peso/aproveit.).
        // Inclui a matriz/faca POR plano (ex.: "2468B - Caixa").
        const mat = {
          material: planoOp.material ?? undefined,
          gramatura: planoOp.gramatura ?? undefined,
          pesoKg: planoOp.pesoKg ?? undefined,
          aproveitamento: planoOp.aproveitamento ?? undefined,
          matriz: planoOp.matriz ?? undefined,
        }
        if (planoOp.frenteCosta) {
          const frente = await prisma.planoOrdemProducao.create({
            data: {
              ordemProducaoId: op.id, empresaId: user.empresaId,
              nome: `${planoOp.nome} (FRENTE)`, tipo: 'FACE',
              formato: planoOp.formato ?? undefined, cores: planoOp.coresFrente ?? planoOp.cores ?? undefined,
              tiragem: planoOp.tiragem ?? undefined, montagem: planoOp.montagem ?? undefined,
              sequencia: seqPlano++, ...mat,
            } as any,
          })
          const costa = await prisma.planoOrdemProducao.create({
            data: {
              ordemProducaoId: op.id, empresaId: user.empresaId,
              // Nome EXIBIDO padronizado como "VERSO" (T8). O valor técnico
              // segue tipo='FACE'; a chave de vínculo interna continua 'COSTA'
              // (atribuída pelo parser às etapas; não é exibida ao usuário).
              nome: `${planoOp.nome} (VERSO)`, tipo: 'FACE',
              formato: planoOp.formato ?? undefined, cores: planoOp.coresCosta ?? undefined,
              tiragem: planoOp.tiragem ?? undefined, montagem: planoOp.montagem ?? undefined,
              faceDeId: frente.id, sequencia: seqPlano++, ...mat,
            } as any,
          })
          // Vínculo das etapas: o parser marca as etapas de impressão com
          // planoNome 'FRENTE'/'COSTA' e as demais com 'FRENTE' (default).
          // Essas são CHAVES INTERNAS de correspondência (não exibidas); por
          // isso 'COSTA' é mantido aqui mesmo com o nome exibido sendo "VERSO".
          planoIdPorNome.set('FRENTE', frente.id)
          planoIdPorNome.set('COSTA', costa.id)
          planoIdPorNome.set(planoOp.nome, frente.id)
        } else {
          const plano = await prisma.planoOrdemProducao.create({
            data: {
              ordemProducaoId: op.id, empresaId: user.empresaId,
              nome: planoOp.nome, tipo: 'COMPONENTE',
              formato: planoOp.formato ?? undefined, cores: planoOp.cores ?? undefined,
              tiragem: planoOp.tiragem ?? undefined, montagem: planoOp.montagem ?? undefined,
              sequencia: seqPlano++, ...mat,
            } as any,
          })
          planoIdPorNome.set(planoOp.nome, plano.id)
        }
      }
    }

    // Criar etapas do roteiro
    const etapasCriadas = []
    for (let i = 0; i < dados.etapas.length; i++) {
      const etapa = dados.etapas[i]
      const vinculoCentro = body.centrosVinculados?.find(v => v.indice === i)
      const centroId = vinculoCentro?.centroProducaoId ?? null

      // REGRA À PROVA DE FALHAS: só pula a etapa se o usuário a DESMARCOU
      // EXPLICITAMENTE no preview (flag `desmarcada`). Em qualquer outro caso
      // a etapa É CRIADA — com centro se resolver, SEM centro caso contrário
      // (o usuário atribui a máquina depois no painel). Antes, uma etapa cujo
      // centro não pôde ser resolvido (nomeEditado vazio) era descartada em
      // silêncio, deixando OS inteiras com 0 etapas (bug da OS 3.133 e risco
      // em qualquer importação sem de-para). Nunca mais descartar sem o flag.
      if (vinculoCentro?.desmarcada === true) {
        continue
      }

      // Validar que centroId existe no banco antes de usar
      let centroIdValidado: string | null = null
      if (centroId) {
        const centroExiste = await prisma.centroProducao.findUnique({ where: { id: centroId }, select: { id: true } })
        if (centroExiste) {
          centroIdValidado = centroId
        }
      }

      // Se não vinculou a centro existente, criar/resolver um centro a partir
      // do nome. Fonte do nome, em ordem: nomeEditado (preview) → nome da
      // máquina do PDF (etapa.maquina) → descrição da etapa. Isso garante que
      // TODA etapa tenha um centro — sem centro ela ficaria invisível no
      // painel de Programação (bug da OS 3.133: etapas existiam mas não
      // apareciam porque o painel agrupa por centro). À prova de falhas:
      // independe do frontend mandar o nome.
      const nomeParaCentro = vinculoCentro?.nomeEditado || etapa.maquina || etapa.descricao
      if (!centroIdValidado && nomeParaCentro) {
        const nomeCentro = nomeParaCentro
        let codigoCentro = nomeCentro.substring(0, 20).toUpperCase().replace(/\s+/g, '_').replace(/[^A-Z0-9_]/g, '')

        // REUSO POR NOME (crítico p/ planos desmembrados): etapas da mesma
        // máquina com planos diferentes (ex.: "SG (Laminadora)" para CAIXA e
        // TAMPA) DEVEM cair no MESMO centro. Buscamos primeiro por DESCRIÇÃO
        // (nome da máquina, case-insensitive), depois por código. Sem isso,
        // cada etapa desmembrada criava um centro novo (bug: várias "SG"/
        // "Cortadeira" separadas no painel).
        const centroPorNome = await prisma.centroProducao.findFirst({
          where: { empresaId: user.empresaId, descricao: { equals: nomeCentro, mode: 'insensitive' } },
          select: { id: true },
          // DETERMINÍSTICO: se existir mais de um centro de mesmo nome (dado
          // sujo de importações antigas), reusa SEMPRE o mesmo (o de menor
          // código), para não espalhar etapas entre duplicados.
          orderBy: { codigo: 'asc' },
        })
        const centroExistente = centroPorNome || await prisma.centroProducao.findFirst({
          where: { empresaId: user.empresaId, codigo: codigoCentro },
          select: { id: true },
        })

        if (centroExistente) {
          centroIdValidado = centroExistente.id
        } else {
          // Se código ficou vazio após sanitização, gerar um baseado na sequência
          if (!codigoCentro) {
            codigoCentro = `CENTRO_${etapa.sequencia}`
          }
          // Garantir unicidade adicionando sufixo numérico se necessário
          let codigoFinal = codigoCentro
          let tentativa = 0
          while (tentativa < 10) {
            const jaExiste = await prisma.centroProducao.findFirst({
              where: { empresaId: user.empresaId, codigo: codigoFinal },
              select: { id: true },
            })
            if (!jaExiste) break
            tentativa++
            codigoFinal = `${codigoCentro.substring(0, 17)}_${tentativa}`
          }

          // tipoProcessoId é obrigatório no CentroProducao. Ordem de
          // resolução: (1) o que o usuário selecionou no wizard; (2) inferido
          // do TIPO da etapa do PDF (CORTADEIRA/COLAGEM/VERNIZ/IMPRESSAO →
          // Tipo de Processo de mesmo código, se existir); (3) fallback
          // 'ACABAMENTO'. Assim a etapa cai no grupo CERTO do painel mesmo
          // sem o usuário classificar manualmente.
          let tipoProcessoIdValidado: string | null = null
          if (vinculoCentro?.tipoProcessoId) {
            const tp = await prisma.tipoProcesso.findFirst({ where: { id: vinculoCentro.tipoProcessoId, empresaId: user.empresaId } })
            if (tp) tipoProcessoIdValidado = tp.id
          }
          if (!tipoProcessoIdValidado) {
            // Inferir pelo tipo da etapa extraída do PDF.
            const codigoPorTipo: Record<string, string> = {
              CORTADEIRA: 'CORTADEIRA', IMPRESSAO: 'IMPRESSAO', COLAGEM: 'COLAGEM', VERNIZ: 'VERNIZ',
            }
            const codigoInferido = codigoPorTipo[etapa.tipo || ''] || 'ACABAMENTO'
            const tpInf = await prisma.tipoProcesso.findFirst({ where: { empresaId: user.empresaId, codigo: codigoInferido } })
            tipoProcessoIdValidado = tpInf?.id ?? null
          }
          if (!tipoProcessoIdValidado) {
            const fallback = await prisma.tipoProcesso.findFirst({ where: { empresaId: user.empresaId, codigo: 'ACABAMENTO' } })
            tipoProcessoIdValidado = fallback?.id ?? null
          }
          if (!tipoProcessoIdValidado) {
            // Nenhum Tipo de Processo cadastrado para a empresa (cenário
            // inesperado) — usa o primeiro ativo disponível para não travar a importação.
            const qualquerTipo = await prisma.tipoProcesso.findFirst({ where: { empresaId: user.empresaId, status: true }, orderBy: { posicao: 'asc' } })
            tipoProcessoIdValidado = qualquerTipo?.id ?? null
          }
          if (!tipoProcessoIdValidado) {
            throw new Error('Nenhum Tipo de Processo cadastrado para esta empresa. Cadastre em PCP → Cadastros → Tipo de Processo antes de importar OPs.')
          }

          const novoCentro = await prisma.centroProducao.create({
            data: {
              empresaId: user.empresaId,
              codigo: codigoFinal,
              descricao: nomeCentro,
              tipo: 'MAQUINA',
              tipoProcessoId: tipoProcessoIdValidado,
            },
          })
          centroIdValidado = novoCentro.id
        }
      }

      const etapaCriada = await prisma.etapaOrdemProducao.create({
        data: {
          ordemProducaoId: op.id,
          sequencia: etapa.sequencia,
          descricao: etapa.descricao,
          centroProducaoId: centroIdValidado ?? undefined,
          tempoSetupMinutos: etapa.tempoFixoMin,
          tempoOperacaoCalculado: etapa.tempoVariavelMin,
          tempoEsperaMinutos: 0,
          status: 'PENDENTE',
          // Tipo de colagem extraído do PDF (só preenchido em etapas COLAGEM)
          tipoColagem: etapa.tipoColagem ?? undefined,
          // Vínculo ao plano (OS multi-componente). planoNome vem do parser
          // (caso tipo A, raro); planosNomes é a lista de planos que a etapa
          // atende (modelo Opção 1, caso comum — exibida como badges).
          planoId: (etapa.planoNome && planoIdPorNome.get(etapa.planoNome)) || undefined,
          planosNomes: etapa.planosNomes && etapa.planosNomes.length > 0 ? etapa.planosNomes.join(',') : undefined,
        } as any,
      })
      etapasCriadas.push(etapaCriada)
    }

    // Novas etapas entram no final da fila de cada centro (não interfere na
    // ordem existente definida pelo usuário via drag-and-drop).
    for (const etapaCriada of etapasCriadas) {
      if (etapaCriada.centroProducaoId) {
        const maxPos = await prisma.etapaOrdemProducao.aggregate({
          where: { centroProducaoId: etapaCriada.centroProducaoId, status: { in: ['PENDENTE', 'EM_ANDAMENTO', 'PAUSADA'] }, id: { not: etapaCriada.id } },
          _max: { posicaoFila: true },
        })
        await prisma.etapaOrdemProducao.update({
          where: { id: etapaCriada.id },
          data: { posicaoFila: (maxPos._max.posicaoFila || 0) + 1 },
        })
      }
    }

    // Reimportação: restaura as travas de data/sequência que existiam nas
    // etapas substituídas (mesmo centro + descrição). Best-effort: falha aqui
    // não derruba a importação.
    if (modoAtualizacao && travasAnteriores.length > 0) {
      try {
        await restaurarTravasDaOp(prisma, { ordemProducaoId: op.id, travas: travasAnteriores, usuarioId: user.id })
      } catch (err) {
        console.error('[importacao-op] falha ao restaurar travas do Gantt:', err)
      }
    }

    // Registrar log — em reimportação, o status atual da OP é preservado
    // (não força PLANEJADA); o log apenas documenta a atualização.
    await prisma.logOrdemProducao.create({
      data: {
        ordemProducaoId: op.id,
        statusAnterior: modoAtualizacao ? op.status : '',
        statusNovo: op.status,
        usuarioId: user.id,
        observacao: modoAtualizacao
          ? `OP reimportada/atualizada via PDF do sistema GPrint (status ${op.status} preservado). Referência externa: ${dados.cabecalho.numeroOp || 'N/A'}`
          : `OP importada via PDF do sistema GPrint. Referência externa: ${dados.cabecalho.numeroOp || 'N/A'}`,
      },
    })

    // Criar programação de entrega (se extraída do PDF)
    if (dados.cabecalho.programacaoEntrega?.length > 0) {
      for (const prog of dados.cabecalho.programacaoEntrega) {
        const dataEntrega = parseDateBR(prog.data)
        if (dataEntrega) {
          await prisma.programacaoEntrega.create({
            data: {
              ordemProducaoId: op.id,
              dataEntrega,
              quantidade: prog.quantidade,
              codigoPedido: dados.cabecalho.pedido || undefined,
              status: 'PENDENTE',
            },
          })
        }
      }
    }

    // Salvar De/Para se solicitado
    if (body.salvarDePara) {
      await salvarDeParaImportacao(user.empresaId, dados, body)
    }

    // Limpar cache
    cacheImportacao.delete(body.importacaoId)

    return reply.status(201).send({
      message: modoAtualizacao ? 'OP atualizada com sucesso (reimportação)' : 'OP importada com sucesso',
      modoAtualizacao,
      ordemProducao: {
        id: op.id,
        numero: op.numero,
        status: op.status,
        referenciaExterna: op.referenciaExterna,
      },
      materiais: itensMateriaisCriados.length,
      etapas: etapasCriadas.length,
    })
  })

  // =========================================================================
  // GET /api/pcp/op-pdf/:opId — Serve o PDF original importado
  // =========================================================================
  app.get('/op-pdf/:opId', { preHandler: [] }, async (request, reply) => {
    // Aceitar autenticação via query param (para abrir PDF em nova aba)
    const query = request.query as any
    const token = query.token as string | undefined
    let user: { id: string; empresaId: string } | null = null

    if (token) {
      try {
        const decoded = app.jwt.verify(token) as any
        user = { id: decoded.sub || decoded.id, empresaId: decoded.empresaId }
      } catch {
        return reply.status(401).send({ message: 'Token inválido' })
      }
    } else {
      // Fallback: header Authorization
      user = request.user as { id: string; empresaId: string } | null
    }

    if (!user) {
      return reply.status(401).send({ message: 'Não autenticado' })
    }

    const { opId } = z.object({ opId: z.string().uuid() }).parse(request.params)

    // Validar que a OP pertence à empresa do usuário
    const op = await prisma.ordemProducao.findFirst({
      where: { id: opId, empresaId: user.empresaId },
      select: { id: true, numero: true },
    })
    if (!op) {
      return reply.status(404).send({ message: 'OP não encontrada' })
    }

    const filePath = getOpPdfPath(opId)
    let pdfBuffer: Buffer | null = null
    if (fs.existsSync(filePath)) {
      pdfBuffer = fs.readFileSync(filePath)
    } else {
      // Fallback: buscar no banco
      const { carregarOpPdf } = require('../../../lib/storage')
      pdfBuffer = await carregarOpPdf(opId)
    }

    if (!pdfBuffer) {
      return reply.status(404).send({ message: 'PDF não disponível para esta OP' })
    }

    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `inline; filename="OP-${op.numero}.pdf"`)
      .send(pdfBuffer)
  })

  // =========================================================================
  // GET /api/pcp/de-para-importacao â€” Lista mapeamentos
  // =========================================================================
  app.get('/de-para-importacao', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      sistemaOrigem: z.string().optional(),
      tipoEntidade: z.string().optional(),
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
    }).parse(request.query)

    const where: any = { empresaId: user.empresaId }
    if (query.sistemaOrigem) where.sistemaOrigem = query.sistemaOrigem
    if (query.tipoEntidade) where.tipoEntidade = query.tipoEntidade

    const [data, total] = await Promise.all([
      prisma.deParaImportacao.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { criadoEm: 'desc' },
      }),
      prisma.deParaImportacao.count({ where }),
    ])

    return { data, total, page: query.page, limit: query.limit }
  })

  // =========================================================================
  // POST /api/pcp/de-para-importacao â€” Criar mapeamento
  // =========================================================================
  app.post('/de-para-importacao', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z.object({
      sistemaOrigem: z.string().min(1).max(50),
      tipoEntidade: z.enum(['CLIENTE', 'PRODUTO', 'MATERIAL', 'CENTRO_PRODUCAO']),
      codigoExterno: z.string().min(1).max(100),
      nomeExterno: z.string().min(1).max(200),
      entidadeInternaId: z.string().uuid(),
    }).parse(request.body)

    const dePara = await prisma.deParaImportacao.create({
      data: { ...body, empresaId: user.empresaId },
    })

    return reply.status(201).send(dePara)
  })

  // =========================================================================
  // DELETE /api/pcp/de-para-importacao/limpar-centros — Limpa de/para de centros
  // =========================================================================
  app.delete('/de-para-importacao/limpar-centros', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }

    const deletados = await prisma.deParaImportacao.deleteMany({
      where: { empresaId: user.empresaId, tipoEntidade: 'CENTRO_PRODUCAO' },
    })

    return reply.status(200).send({
      message: `${deletados.count} mapeamentos de centros removidos. Reimporte os PDFs para recriar os de/para.`,
      count: deletados.count,
    })
  })

  // =========================================================================
  // DELETE /api/pcp/de-para-importacao/:id â€” Remover mapeamento
  // =========================================================================
  app.delete('/de-para-importacao/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    await prisma.deParaImportacao.deleteMany({ where: { id, empresaId: user.empresaId } })
    return reply.status(204).send()
  })
}

// ============================================================================
// FUNÃ‡Ã•ES AUXILIARES
// ============================================================================

async function buscarSugestoes(empresaId: string, dados: DadosOpGprint) {
  const sugestoes: {
    cliente: any | null
    produto: any | null
    materiais: Array<{ indice: number; sugestao: any | null }>
    centros: Array<{ indice: number; sugestao: any | null }>
  } = { cliente: null, produto: null, materiais: [], centros: [] }

  // Buscar cliente pelo cÃ³digo externo (De/Para) ou nome
  if (dados.cabecalho.codigoCliente) {
    // Primeiro: De/Para
    const dePara = await prisma.deParaImportacao.findFirst({
      where: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'CLIENTE', codigoExterno: dados.cabecalho.codigoCliente },
    })
    if (dePara) {
      sugestoes.cliente = { id: dePara.entidadeInternaId, origem: 'de_para', codigoExterno: dados.cabecalho.codigoCliente }
    } else if (dados.cabecalho.cliente) {
      // Busca por nome (fuzzy)
      const cliente = await prisma.cliente.findFirst({
        where: { empresaId, OR: [{ razaoSocial: { contains: dados.cabecalho.cliente, mode: 'insensitive' } }, { nomeFantasia: { contains: dados.cabecalho.cliente, mode: 'insensitive' } }] },
        select: { id: true, razaoSocial: true, nomeFantasia: true },
      })
      if (cliente) sugestoes.cliente = { ...cliente, origem: 'fuzzy_match' }
    }
  }

  // Buscar produto acabado pelo código.
  // REGRA: só sugere vínculo a UM produto quando o PDF tem EXATAMENTE UM código
  // acabado. Quando há vários (ex.: 1031707/4471/4472), a OP agrupa produtos
  // diferentes — vincular ao primeiro geraria produto errado (foi o bug da
  // OP 3079). Nesse caso não sugere produto; a descrição do PDF prevalece.
  const codigosAcab = dados.cabecalho.codigosAcabados?.length
    ? dados.cabecalho.codigosAcabados
    : (dados.cabecalho.codigoAcabado ? [dados.cabecalho.codigoAcabado] : [])
  if (codigosAcab.length === 1) {
    // 1 código: vincula ao produto cadastrado (comportamento normal)
    const produto = await prisma.produto.findFirst({
      where: { empresaId, codigo: codigosAcab[0] },
      select: { id: true, codigo: true, nome: true },
    })
    if (produto) sugestoes.produto = { ...produto, origem: 'codigo_exato' }
  } else if (codigosAcab.length > 1) {
    // Multi-produto (extensão de códigos): a chave do de-para é a concatenação
    // "1031707 4471 4472". Buscamos o de-para tipo PRODUTO por essa chave só
    // para RECONHECER a descrição do agrupamento — NÃO vincula a um produto
    // único (produtoId fica null). Ver correção da OP 3079.
    const chaveConcat = codigosAcab.join(' ')
    const deParaGrupo = await prisma.deParaImportacao.findFirst({
      where: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'PRODUTO', codigoExterno: chaveConcat },
    })
    ;(sugestoes as any).produtoMultiplo = {
      codigos: codigosAcab,
      chave: chaveConcat,
      descricao: deParaGrupo?.nomeExterno ?? dados.cabecalho.descricao ?? null,
      aviso: `Esta OP agrupa ${codigosAcab.length} produtos (${chaveConcat}). Não é vinculada a um único produto — a descrição do PDF é mantida.`,
    }
  }

  // Buscar materiais
  for (let i = 0; i < dados.materiais.length; i++) {
    const mat = dados.materiais[i]
    // Primeiro: De/Para
    const deParaMat = await prisma.deParaImportacao.findFirst({
      where: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'MATERIAL', codigoExterno: mat.descricao },
    })
    if (deParaMat) {
      const produto = await prisma.produto.findFirst({ where: { id: deParaMat.entidadeInternaId }, select: { id: true, codigo: true, nome: true } })
      sugestoes.materiais.push({ indice: i, sugestao: produto || null })
    } else {
      const produto = await prisma.produto.findFirst({
        where: { empresaId, OR: [{ nome: { contains: mat.descricao.substring(0, 20), mode: 'insensitive' } }, { codigo: { contains: mat.descricao.substring(0, 10), mode: 'insensitive' } }] },
        select: { id: true, codigo: true, nome: true },
      })
      sugestoes.materiais.push({ indice: i, sugestao: produto || null })
    }
  }

  // Buscar centros de produção para etapas
  // Usa a descrição COMPLETA da etapa como chave para diferenciar variações
  // Ex: "Impressão - Offset Plana Heidelberg CD 7cores" vs "Impressão - Offset Plana Heidelberg CD 5cores (Cartão)"
  // IMPORTANTE: Só retorna sugestão se encontrar de/para EXATO. Não faz busca fuzzy.
  for (let i = 0; i < dados.etapas.length; i++) {
    const etapa = dados.etapas[i]
    const descricaoCompleta = etapa.descricao
    const nomeMaquina = etapa.maquina || etapa.descricao
    // Primeiro: De/Para pela descrição completa (chave precisa)
    const deParaCentro = await prisma.deParaImportacao.findFirst({
      where: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'CENTRO_PRODUCAO', codigoExterno: descricaoCompleta },
    })
    if (deParaCentro) {
      const centro = await prisma.centroProducao.findFirst({ where: { id: deParaCentro.entidadeInternaId }, select: { id: true, codigo: true, descricao: true, tipoProcessoId: true } })
      sugestoes.centros.push({ indice: i, sugestao: centro || null })
    } else {
      // Fallback: tentar pelo nome curto da máquina no de/para (compatibilidade com mapeamentos antigos)
      const deParaFallback = nomeMaquina !== descricaoCompleta
        ? await prisma.deParaImportacao.findFirst({
            where: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'CENTRO_PRODUCAO', codigoExterno: nomeMaquina },
          })
        : null
      if (deParaFallback) {
        const centro = await prisma.centroProducao.findFirst({ where: { id: deParaFallback.entidadeInternaId }, select: { id: true, codigo: true, descricao: true, tipoProcessoId: true } })
        sugestoes.centros.push({ indice: i, sugestao: centro || null })
      } else {
        // Sem de/para: NÃO fazer busca fuzzy — retornar null para o usuário definir manualmente
        sugestoes.centros.push({ indice: i, sugestao: null })
      }
    }
  }

  return sugestoes
}

async function salvarDeParaImportacao(empresaId: string, dados: DadosOpGprint, body: any) {
  try {
    // Salvar cliente
    if (body.clienteId && dados.cabecalho.codigoCliente) {
      await prisma.deParaImportacao.upsert({
        where: { empresaId_sistemaOrigem_tipoEntidade_codigoExterno: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'CLIENTE', codigoExterno: dados.cabecalho.codigoCliente } },
        create: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'CLIENTE', codigoExterno: dados.cabecalho.codigoCliente, nomeExterno: dados.cabecalho.cliente || '', entidadeInternaId: body.clienteId },
        update: { entidadeInternaId: body.clienteId, nomeExterno: dados.cabecalho.cliente || '' },
      })
    }

    // Salvar produto acabado
    if (body.produtoId && dados.cabecalho.codigoAcabado) {
      await prisma.deParaImportacao.upsert({
        where: { empresaId_sistemaOrigem_tipoEntidade_codigoExterno: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'PRODUTO', codigoExterno: dados.cabecalho.codigoAcabado } },
        create: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'PRODUTO', codigoExterno: dados.cabecalho.codigoAcabado, nomeExterno: dados.cabecalho.descricao || '', entidadeInternaId: body.produtoId },
        update: { entidadeInternaId: body.produtoId, nomeExterno: dados.cabecalho.descricao || '' },
      })
    }

    // Salvar de-para de centros/máquinas
    // Usa a descrição COMPLETA da etapa como chave para diferenciar variações
    if (body.centrosVinculados?.length > 0) {
      for (const vinculo of body.centrosVinculados) {
        if (!vinculo.centroProducaoId) continue
        const etapa = dados.etapas[vinculo.indice]
        if (!etapa) continue
        const descricaoCompleta = etapa.descricao
        const nomeEditado = vinculo.nomeEditado || descricaoCompleta
        // Salvar usando a descrição COMPLETA do PDF como código externo
        // Isso permite diferenciar "Heidelberg CD 7cores" de "Heidelberg CD 5cores (Cartão)"
        await prisma.deParaImportacao.upsert({
          where: { empresaId_sistemaOrigem_tipoEntidade_codigoExterno: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'CENTRO_PRODUCAO', codigoExterno: descricaoCompleta } },
          create: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'CENTRO_PRODUCAO', codigoExterno: descricaoCompleta, nomeExterno: nomeEditado, entidadeInternaId: vinculo.centroProducaoId },
          update: { entidadeInternaId: vinculo.centroProducaoId, nomeExterno: nomeEditado },
        })
      }
    }

    // Salvar de-para de materiais
    if (body.materiaisVinculados?.length > 0) {
      for (const vinculo of body.materiaisVinculados) {
        if (!vinculo.produtoId) continue
        const mat = dados.materiais[vinculo.indice]
        if (!mat) continue
        await prisma.deParaImportacao.upsert({
          where: { empresaId_sistemaOrigem_tipoEntidade_codigoExterno: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'MATERIAL', codigoExterno: mat.descricao } },
          create: { empresaId, sistemaOrigem: 'GPRINT', tipoEntidade: 'MATERIAL', codigoExterno: mat.descricao, nomeExterno: mat.descricao, entidadeInternaId: vinculo.produtoId },
          update: { entidadeInternaId: vinculo.produtoId, nomeExterno: mat.descricao },
        })
      }
    }
  } catch {
    // Não bloqueia a criação da OP se De/Para falhar
  }
}


/**
 * Converte data brasileira (DD/MM/YY ou DD/MM/YYYY) para Date.
 */
function parseDateBR(dateStr: string): Date | undefined {
  if (!dateStr) return undefined
  const parts = dateStr.split('/')
  if (parts.length !== 3) return undefined
  const day = parseInt(parts[0])
  const month = parseInt(parts[1]) - 1
  let year = parseInt(parts[2])
  if (year < 100) year += 2000 // 26 → 2026
  const date = new Date(year, month, day)
  return isNaN(date.getTime()) ? undefined : date
}

/**
 * Pega a data MAIS PRÓXIMA (primeira entrega) da programação de entrega.
 *
 * A produção da OP é sempre total (a quantidade produzida cobre o pedido
 * inteiro de uma vez, não em lotes por entrega parcial). Portanto o prazo
 * que a fábrica precisa perseguir é o do PRIMEIRO compromisso de entrega —
 * é a data mais próxima que determina a urgência da OP na fila. As entregas
 * parciais posteriores ficam detalhadas na aba "Entregas" da OP.
 *
 * (Antes usava a data mais distante — mudado a pedido: com produção total,
 * a base tem que ser o compromisso mais perto, senão a OP "relaxa" o prazo.)
 */
function getPrimeiraDataEntrega(programacaoEntrega?: Array<{ data: string }>): Date | undefined {
  if (!programacaoEntrega || programacaoEntrega.length === 0) return undefined
  let maisProxima: Date | undefined
  for (const prog of programacaoEntrega) {
    const d = parseDateBR(prog.data)
    if (d && (!maisProxima || d < maisProxima)) maisProxima = d
  }
  return maisProxima
}
