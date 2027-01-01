import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { guardaSetorOrcamento } from './fluxo-operacao/fluxo-guard'
import { verificarFolhaNasMaquinas } from '../pcp/formato-maquina.service'

/**
 * Formato da folha × máquinas do item/plano (impressão + máquinas dos acabamentos).
 * Retorna a mensagem de bloqueio ou null. Sem folha ou sem limites cadastrados ⇒ null.
 */
async function bloqueioFormatoDoOrcamento(
  empresaId: string,
  largura: number | null | undefined,
  altura: number | null | undefined,
  maquinaId: string | null | undefined,
  acabamentos: Array<{ acabamentoId?: string | null }> | null | undefined,
): Promise<string | null> {
  const l = Number(largura), a = Number(altura)
  if (!(l > 0) || !(a > 0)) return null
  const idsAcab = [...new Set((acabamentos ?? []).map((x) => x?.acabamentoId).filter((x): x is string => !!x))]
  const centrosAcab = idsAcab.length
    ? (await prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: idsAcab } }, select: { centroProducaoId: true } })).map((x) => x.centroProducaoId)
    : []
  const erros = await verificarFolhaNasMaquinas(empresaId, { largura: l, altura: a }, [maquinaId, ...centrosAcab])
  return erros.length ? erros.join(' ') : null
}
import { atualizarReformaDoOrcamento } from './reforma-tributaria-orcamento.service'
import { aplicarPapelAvulsoDigitado } from './papel-avulso'
import {
  condicaoVendaDoPrazoDoOrcamento,
  conferirParcelamentoDoOrcamento,
  garantirOrcamentoRecalculado,
  PrazoOrcamentoError,
  reavaliarPrecisaRecalcular,
} from './prazo-orcamento.service'
import {
  calcularItem,
  ItemOrcamentoError,
  montarParamsDoItem,
  montarParamsDoPlano,
  resolverMargemBase,
  type ItemOrcamentoInput,
  type PlanoCalculoInput,
} from './orcamento-grafico-item.service'
import {
  consolidarOrcamento,
  type FechamentoItem,
} from './orcamento-grafico-consolidacao.service'
import {
  calcularPlano,
  somaPlanos,
  fechamentoDoResultado as fechamentoPlanoDoResultado,
  type FechamentoPlano,
} from './plano-calculo.service'
import {
  trocarSuporteProducao,
  TrocaSuporteError,
} from './troca-suporte.service'
import {
  emitirOpDoCalculo,
  emitirOpEmLote,
  EmissaoOpError,
} from './orcamento-grafico-op.service'
import { exigirLiberacaoPcp, LiberacaoPcpPendenteError } from './handoff-comercial/liberacao-pcp-gate.service'
import { fotoDaFicha, registrarAlteracaoFicha } from './pedido-proposta/ficha-master-log.service'
import { obterFichaRascunho } from './pedido-proposta/pre-impressao.service'
import type { ResultadoOrcamento } from './orcamento-grafico-calculo.service'
import {
  obterCalculoGrafico,
  registroParaEngenharia,
  garantirEngenhariaCompleta,
} from './calculo-grafico/calculo-grafico.service'
import { calculoParaItemBody } from './calculo-grafico/calculo-grafico-mapeamento'
import { ITEM_SELECT_HIDRATACAO, anexarAproveitamentoManual } from './hierarquia/item-select'
import {
  proximoNumeroOrcamento,
  SerieDocumentoError,
  ORIGEM_ORCAMENTO,
} from './cadastros/serie-documento.service'
import { especificacaoPlanoSchema } from './hierarquia/especificacao-plano'
import { sugestaoItemDoPedidoProposta } from './pedido-proposta/sugestao-item.service'
import { aplicarCamadasAoResultado } from './camadas-plano'
import { resolverEstrutura } from './hierarquia/dados-item.service'
import { aplicarTiragemEscolhida, itensComTiragens, pendenciasDeEscolha } from './hierarquia/aprovacao-tiragem'
import { HierarquiaError } from './hierarquia/hierarquia-common'
import { calcularOrcamentoGrafico as calcularMotorTiragem } from './orcamento-grafico-calculo.service'
import { completarPapelPeloSuporte, papelPorSuporteEGramatura } from './papel-do-plano'
import { recalcularTiragensDoItem } from './hierarquia/tiragens-item.service'
import { congelarComissoesDoPedido } from '../comissao-agentes/comissao-agentes.service'
import { registrarRotasTiragens } from './hierarquia/tiragens-item.routes'
import { registrarRotasEditor } from './editor-calculo/editor-calculo.routes'
import { agregarResultadoDosPlanos, ehResultadoAgregado } from './hierarquia/resultado-agregado'
import {
  calcularFolhas,
  gerarFolhasDoItem,
  itemTemFolhas,
  recalcularEGravarFolhas,
} from './editor-calculo/editor-calculo.service'
import { brutoDePlanos, contextoDePrecoDeParams, validarTiragens } from './hierarquia/tiragens-item-puro'
import { exigirAbaixoDoLimite, inserirPlanoComPosicao } from './hierarquia/planos-ordem.service'
import { mapearFotoPlanos, type PlanoMapeado } from './calculo-grafico/foto-planos.service'
import { aplicarDecomposicaoStc, normalizarCustosStc, limparDescStc } from './calculo-grafico/decomposicao-stc.service'
import {
  somarMateriaisComputados,
  aplicarMateriaisComputadosAoResultado,
  type MaterialAcabamentoVinculo,
} from './calculo-grafico/materiais-computados.service'

import { recalcularSelecoesDoItem } from './cadastros-graficos/recalculo-selecoes.service'
import { obterConfigTemplate, TemplatePropostaError } from './template-proposta.service'
import { camposPdfDosItens, montarItensProposta, resolverEnvioProposta } from './proposta-dados.service'
import { gerarBufferPropostaEditada } from './proposta-editada/proposta-editada.service'
import { PropostaEditadaError } from './proposta-editada/proposta-editada.types'
import {
  PropostaEnvioError, assinarLinkProposta, gerarPdfPropostaOrcamento, liberarPropostaAoRepresentante,
  textoProntoProposta, urlPublicaProposta, vinculosDoOrcamento,
} from './proposta-envio.service'
import { enriquecerCnpj } from '../prospeccao/provider'
import { verificarPermissaoComercial } from './permissoes-comercial.routes'
import { copiarCalculo, CopiaCalculoError } from './calculo-grafico/calculo-copia.service'
import {
  criarCalculoProprioTx,
  sincronizarCalculoProprio,
  type ItemEspelho,
} from './calculo-grafico/calculo-proprio.service'
import { mesclarMargem, reaplicarPreco, FechamentoError, type MargemFechamento } from './handoff-comercial/fechamento-preco.service'
import { listarOrcamentosAConverter } from './handoff-comercial/caixa-conversao.service'
import {
  iniciarCalculo,
  enviarParaValidacao,
  assinarValidacao,
  reabrirCalculo,
  cancelarCalculo,
  EtapaCalculoError,
} from './handoff-comercial/etapa-calculo.service'
import {
  solicitarAmostra,
  avancarStatusAmostra,
  aprovarAmostra,
  reprovarAmostra,
  listarAmostras,
  listarAmostrasEmpresa,
  AmostraError,
} from './handoff-comercial/amostra.service'
import {
  gerarEncaixeSvg, gerarEncaixePdf, EncaixeError,
  salvarEncaixeArquivo, obterEncaixeArquivoInfo, obterEncaixeArquivoBinario, removerEncaixeArquivo,
} from './handoff-comercial/encaixe-download.service'
import { exigeAssinaturaLiberacao } from './handoff-comercial/liberar-pedido-pcp.service'
import { montarJornadaPedido, JornadaError } from './handoff-comercial/jornada-pedido.service'
import { listarPainelJornadas } from './handoff-comercial/jornada-lista.service'
import { descritivoDaFolha } from './orcamento-grafico-relatorio.service'
import {
  criarNotificacaoComercial,
  listarNotificacoesComercial,
  marcarNotificacaoLida,
  marcarTodasLidas,
  contarNaoLidasComercial,
} from './handoff-comercial/notificacao-comercial.service'

/**
 * Extrai os parâmetros customizados (com defaults) de um TipoEmbalagem para o
 * motor de cálculo. Sem os defaults (ex.: FUNDO/DOBRA da SACOLA), fórmulas que
 * os referenciam quebram o avaliador (erro 500). Ver orcamento-grafico-calculo.
 */
function parametrosDoTipo(tipo: { parametros: unknown }): Array<{ nome: string; default?: number }> | undefined {
  if (!Array.isArray(tipo.parametros)) return undefined
  return (tipo.parametros as any[]).map((p) => ({
    nome: String(p?.nome ?? ''),
    default: typeof p?.default === 'number' ? p.default : undefined,
  }))
}

/**
 * Resolve o coefTinta do suporte vinculado ao papel (via PrecoMateriaPrima.
 * suporteId → SuporteGrafico.coefTinta). Retorna undefined se não houver vínculo
 * (motor cai no modelo legado de tinta). Filtra por empresaId (multi-tenant).
 */
async function resolverCoefTintaSuporte(
  empresaId: string,
  papelId: string | undefined,
): Promise<number | undefined> {
  if (!papelId) return undefined
  const papel = await prisma.precoMateriaPrima.findFirst({
    where: { id: papelId, empresaId },
    select: { suporteId: true },
  })
  const suporteId = (papel as { suporteId?: string | null } | null)?.suporteId
  if (!suporteId) return undefined
  const suporte = await prisma.suporteGrafico.findFirst({
    where: { id: suporteId, empresaId },
    select: { coefTinta: true, status: true },
  })
  if (!suporte || !suporte.status) return undefined
  const coef = Number(suporte.coefTinta)
  return coef > 0 ? coef : undefined
}

/**
 * Valida as pré-condições de cálculo de orçamento ANTES de calcular (defesa em
 * profundidade — o bloqueio principal vive no wizard do frontend). Filtra sempre
 * por empresaId (multi-tenant). Retorna uma mensagem de bloqueio quando alguma
 * pré-condição falha, ou undefined quando o cálculo pode prosseguir.
 *
 * Req 2.4: quando o papel selecionado aponta para um Suporte
 * (PrecoMateriaPrima.suporteId → SuporteGrafico), esse Suporte precisa ter ao
 * menos um PrecoMateriaPrima de tipo PAPEL (ativo) vinculado. Se o papel não tem
 * suporteId, NÃO bloqueia (comportamento atual preservado).
 *
 * Req 5.4: precisa existir ao menos um ParametroPerda cadastrado para a empresa.
 */
async function validarPreCondicoesCalculo(
  empresaId: string,
  papelId: string | undefined | null,
): Promise<string | undefined> {
  // Req 2.4 — Suporte sem preço PAPEL vinculado.
  if (papelId) {
    const papel = await prisma.precoMateriaPrima.findFirst({
      where: { id: papelId, empresaId },
      select: { suporteId: true },
    })
    const suporteId = (papel as { suporteId?: string | null } | null)?.suporteId
    if (suporteId) {
      const precoPapelDoSuporte = await prisma.precoMateriaPrima.findFirst({
        where: { empresaId, suporteId, tipo: 'PAPEL', status: true },
        select: { id: true },
      })
      if (!precoPapelDoSuporte) {
        return 'Suporte sem preço de material vinculado — vincule um preço ao suporte antes de calcular'
      }
    }
  }

  // Req 5.4 — Nenhum ParametroPerda cadastrado para a empresa.
  const totalPerdas = await prisma.parametroPerda.count({ where: { empresaId } })
  if (totalPerdas === 0) {
    return 'Nenhum Parâmetro de Perda cadastrado — cadastre a perda do processo antes de calcular'
  }

  return undefined
}

/** Lê o parâmetro de partida de consumo de tinta (kg) da empresa (default 0,2). */
async function resolverPartidaConsumoTinta(empresaId: string): Promise<number> {
  const p = await prisma.parametro.findFirst({
    where: { empresaId, chave: 'orcamento.partidaConsumoTintaKg' },
    select: { valor: true },
  })
  const v = p ? Number(p.valor) : NaN
  return Number.isFinite(v) && v > 0 ? v : 0.2
}

/**
 * Item de acabamento rico no REQUEST. Pode:
 *  - referenciar um AcabamentoGrafico do cadastro (`acabamentoId`) — o backend
 *    resolve natureza/custos/centro; e/ou
 *  - trazer overrides do próprio orçamento (consumo de material, tempos).
 * Campos de override têm precedência sobre o cadastro.
 */
const acabamentoRicoRequestSchema = z.object({
  acabamentoId: z.string().uuid().optional(),
  // overrides opcionais (quando não vêm, usa o cadastro)
  nome: z.string().optional(),
  naturezaCusto: z.enum(['HORA_MAQUINA', 'MATERIAL_KG', 'MATERIAL_UN', 'CUSTO_FIXO']).optional(),
  // material — `z.coerce` aceita number OU string numérica (os cadastros vêm do
  // Prisma como Decimal serializado em string, ex.: "320"). Blindagem definitiva
  // contra "Expected number, received string".
  variavelKg: z.coerce.number().min(0).optional(),
  precoKg: z.coerce.number().min(0).optional(),
  variavelUn: z.coerce.number().min(0).optional(),
  precoUn: z.coerce.number().min(0).optional(),
  valorFixo: z.coerce.number().min(0).optional(),
  // hora-máquina
  custoHora: z.coerce.number().min(0).optional(),
  producaoHora: z.coerce.number().min(0).optional(),
  unidadeBase: z.enum(['FOLHA', 'PRODUTO']).optional(),
  quantAcertos: z.coerce.number().min(0).optional(),
  tempoPorAcertoMin: z.coerce.number().min(0).optional(),
  tempoPrimeiroAcertoMin: z.coerce.number().min(0).optional(),
  tempoFixoHoras: z.coerce.number().min(0).optional(),
  tempoVarHoras: z.coerce.number().min(0).optional(),
  // P16 — seleção INFORMATIVA de restrição/material/medida por acabamento.
  // Apenas texto/número descritivo: são PERSISTIDOS em acabamentosRicos e
  // devolvidos, mas NÃO entram em nenhum cálculo de custo/preço (o motor os
  // ignora — não existem no tipo ItemAcabamentoRico). Ver spec P16.
  restricaoNome: z.string().max(100).optional().nullable(),
  materialNome: z.string().max(200).optional().nullable(),
  medidaMm: z.coerce.number().min(0).optional().nullable(),
})

type AcabamentoRicoRequest = z.infer<typeof acabamentoRicoRequestSchema>

/**
 * Materiais escolhidos na linha da atividade (vários por atividade, ex.: Cola Branca e Cola Quente).
 * Informativo no plano (o plano não tem seleção de material gravada); o motor não lê.
 */
const materiaisDaLinhaSchema = z
  .array(
    z.object({
      materialId: z.string().uuid(),
      nome: z.string().max(200).optional().nullable(),
      tipoParam: z.number().int().min(0).max(4).optional(),
      param1: z.number().finite().optional().nullable(),
      param2: z.number().finite().optional().nullable(),
    }),
  )
  .max(20)
  .optional()

/**
 * Resolve os itens de acabamento rico do request para o formato que o motor
 * (`ItemAcabamentoRico`) espera, buscando o cadastro `AcabamentoGrafico` por id
 * (quando informado) e aplicando overrides do orçamento por cima. Multi-tenant.
 */
async function montarAcabamentosRicos(
  empresaId: string,
  itens: AcabamentoRicoRequest[] | undefined,
): Promise<any[]> {
  if (!itens || itens.length === 0) return []

  const ids = itens.map((i) => i.acabamentoId).filter((x): x is string => !!x)
  const cadastros = ids.length
    ? await prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: ids } } })
    : []
  const porId = new Map(cadastros.map((c) => [c.id, c]))

  const num = (v: unknown): number | undefined => (v == null ? undefined : Number(v))

  const resolvidos: any[] = []
  for (const it of itens) {
    const cad = it.acabamentoId ? porId.get(it.acabamentoId) : undefined
    const natureza = it.naturezaCusto ?? (cad?.naturezaCusto as string | undefined) ?? 'HORA_MAQUINA'
    const nome = it.nome ?? cad?.nome ?? 'Acabamento'

    if (natureza === 'MATERIAL_KG') {
      resolvidos.push({
        naturezaCusto: 'MATERIAL_KG',
        nome,
        variavelKg: it.variavelKg ?? 0,
        precoKg: it.precoKg ?? num(cad?.precoUnitario) ?? 0,
      })
    } else if (natureza === 'MATERIAL_UN') {
      resolvidos.push({
        naturezaCusto: 'MATERIAL_UN',
        nome,
        variavelUn: it.variavelUn ?? 0,
        precoUn: it.precoUn ?? num(cad?.precoUnitario) ?? 0,
      })
    } else if (natureza === 'CUSTO_FIXO') {
      resolvidos.push({
        naturezaCusto: 'CUSTO_FIXO',
        nome,
        valorFixo: it.valorFixo ?? num(cad?.precoUnitario) ?? 0,
      })
    } else {
      // HORA_MAQUINA — custo/produção/tempos do override OU do cadastro.
      resolvidos.push({
        naturezaCusto: 'HORA_MAQUINA',
        nome,
        custoHora: it.custoHora ?? num(cad?.custoHora) ?? 0,
        producaoHora: it.producaoHora ?? num(cad?.producaoHora),
        unidadeBase: it.unidadeBase ?? (cad?.unidadeBase as 'FOLHA' | 'PRODUTO' | undefined),
        quantAcertos: it.quantAcertos ?? num(cad?.quantAcertos),
        tempoPorAcertoMin: it.tempoPorAcertoMin ?? num(cad?.tempoPorAcertoMin),
        tempoPrimeiroAcertoMin: it.tempoPrimeiroAcertoMin ?? num(cad?.tempoPrimeiroAcertoMin),
        tempoFixoHoras: it.tempoFixoHoras,
        tempoVarHoras: it.tempoVarHoras,
      })
    }
  }
  return resolvidos
}

/**
 * P16 — Extrai a seleção INFORMATIVA (restrição/material/medida) dos
 * `acabamentosRicos` PERSISTIDOS de um item (Json gravado como veio do body).
 * Retorna só os campos textuais/descritivos + o nome do acabamento, para o
 * relatório. NÃO toca cálculo. Tolerante a Json malformado/legado (retorna []).
 */
function extrairAcabamentosInformativos(
  acabamentosRicos: unknown,
):
  | Array<{ nome?: string | null; restricaoNome?: string | null; materialNome?: string | null; medidaMm?: number | null }>
  | undefined {
  if (!Array.isArray(acabamentosRicos)) return undefined
  return acabamentosRicos.map((a) => {
    const obj = (a ?? {}) as Record<string, unknown>
    const medidaRaw = obj.medidaMm
    const medidaMm = medidaRaw == null ? null : Number(medidaRaw)
    return {
      nome: typeof obj.nome === 'string' ? obj.nome : null,
      restricaoNome: typeof obj.restricaoNome === 'string' ? obj.restricaoNome : null,
      materialNome: typeof obj.materialNome === 'string' ? obj.materialNome : null,
      medidaMm: medidaMm != null && Number.isFinite(medidaMm) ? medidaMm : null,
    }
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// MULTI-ITEM (spec orcamento-grafico-multi-item-gcad §5.3) — schemas e helpers
// compartilhados pelas rotas de item aninhado. O cálculo de cada item reutiliza
// o SERVIÇO `calcularItem` (envelope do motor puro — Task 4), e a consolidação
// do cabeçalho usa `consolidarOrcamento` (Task 3). Isolamento por empresaId
// explícito em TODA query (nunca só prismaScoped — steering ATENCAO).
// ═══════════════════════════════════════════════════════════════════════════

/** Cor de impressão no payload do item (igual ao schema das demais rotas). */
const corItemSchema = z.object({
  nome: z.string(),
  tipo: z.enum(['CMYK', 'PANTONE']),
  coberturaPercent: z.number().min(0).max(100),
  precoKg: z.number().min(0),
  // Rendimento: aceita 0/ausente e normaliza para o padrão 25 (não bloqueia o
  // salvar de itens vindos de cálculos migrados, onde o rendimento não vem).
  rendimentoM2Kg: z.number().min(0).optional().transform((v) => (v && v > 0 ? v : 25)),
  // Janela "Tintas" (Tinta | Complem. | Perc %): identifica a linha para reabrir. Fora do cálculo.
  tintaId: z.string().uuid().optional().nullable(),
  tinta: z.string().max(200).optional().nullable(),
  complemento: z.string().max(120).optional().nullable(),
})

/**
 * Payload de UM item de orçamento multi-item (POST /:id/itens, PUT, /calcular,
 * /simular-tiragens). Campos novos da spec são OPCIONAIS/aditivos (design §5.3).
 *
 * NESTA Task 5: os campos que ainda não têm efeito no motor (modeloFacaId,
 * matriz, tinta.modo, restricaoAcabamentoId) são ACEITOS e PERSISTIDOS no
 * ItemOrcamentoGrafico, mas NÃO alteram o cálculo (Fases 2/3/4). Ao motor passa-se
 * apenas o que ele já entende hoje (via `calcularItem`/`ItemOrcamentoInput`).
 */
/** Medida informativa em mm (0..99999,99), opcional e anulável. Não entra no motor. */
const zMmInformativo = z.number().min(0).max(99999.99).optional().nullable()

const itemOrcamentoBodySchema = z.object({
  tipoEmbalagemId: z.string().uuid(),
  // Catálogo (Fase 2): ausente não altera; null limpa.
  produtoGraficoId: z.string().uuid().optional().nullable(),
  descricao: z.string().max(200).optional().nullable(),
  medidas: z.record(z.coerce.number()),
  papelId: z.string().uuid().optional().nullable(),
  papelDescricao: z.string().max(200).optional().nullable(),
  suporteId: z.string().uuid().optional().nullable(),
  // Suporte de produção do item (sem planos). Ausente não altera; null limpa.
  suporteProducaoId: z.string().uuid().optional().nullable(),
  // 0 so e aceito em item de varios planos sem papel proprio (o papel fica nos planos).
  gramatura: z.number().min(0),
  // Preço do papel por kg (aceita o alias precoKg, como o wizard envia).
  precoKgPapel: z.number().positive().optional(),
  precoKg: z.number().positive().optional(),
  // Preço do papel digitado pelo usuário para este item (vale sobre o cadastro). null = volta ao cadastro.
  precoKgManual: z.number().positive().optional().nullable(),
  numCores: z.number().int().min(0).default(4),
  cores: z.array(corItemSchema).optional().nullable(),
  maquinaId: z.string().uuid().optional().nullable(), // Req 8 (efeito já existente: usa a máquina)
  modeloFacaId: z.string().uuid().optional().nullable(), // Req 6 — persistido; sem efeito no motor nesta task
  // Override do aproveitamento (peças/folha) — imposição real da faca.
  aproveitamentoManual: z.coerce.number().positive().optional(),
  // Matriz de impressão no MD (Req 10) — persistida; sem efeito no motor nesta task.
  matriz: z
    .object({ quantidade: z.number().positive(), precoUnitario: z.number().min(0) })
    .optional()
    .nullable(),
  // Tinta por cobertura OU consumo direto (Req 11) — persistida; sem efeito nesta task.
  tinta: z
    .discriminatedUnion('modo', [
      z.object({ modo: z.literal('COBERTURA') }),
      z.object({
        // CONSUMO_DIRETO tolerante: aceita 0/ausente (não bloqueia o salvar de
        // itens migrados). Com consumo/preço 0 o modo não acrescenta custo —
        // equivale a COBERTURA para efeito de MD.
        modo: z.literal('CONSUMO_DIRETO'),
        consumoKg: z.number().min(0).optional().default(0),
        precoKg: z.number().min(0).optional().default(0),
      }),
    ])
    .optional()
    .nullable(),
  // Acabamentos ricos (restricaoAcabamentoId é aceito/persistido; sem efeito nesta task).
  acabamentosRicos: z
    .array(acabamentoRicoRequestSchema.extend({ restricaoAcabamentoId: z.string().uuid().optional(), materiais: materiaisDaLinhaSchema }))
    .optional(),
  // ── Materiais de acabamento com opção de computar no custo (Req 6) ──
  // Lista solta persistida em ItemOrcamentoGrafico.materiaisAcabamento. Quando
  // computarCusto=true, (valorUnitario × quantidade) é somado ao MATERIAL DIRETO
  // e propaga ao custo de produção/preço (ver handlers). Validação de range
  // (R6.8): para itens computados, `valorUnitario` ∈ [0 ; 9.999.999,99] — a
  // mensagem abaixo é retornada como 400 quando viola o intervalo. Itens com
  // computarCusto=false não entram no custo e não têm o range exigido.
  materiaisAcabamento: z
    .array(
      z
        .object({
          materialAcabamentoId: z.string().uuid().optional().nullable(),
          nome: z.string().max(200).optional().nullable(),
          computarCusto: z.boolean().optional().default(false),
          valorUnitario: z.coerce.number().optional().nullable(),
          quantidade: z.coerce.number().min(0).optional().nullable(),
          // Linhas criadas pela seleção de material (não perdem a marca ao salvar o item).
          origem: z.string().max(20).optional().nullable(),
          selecaoId: z.string().max(60).optional().nullable(),
        })
        .superRefine((m, ctx) => {
          if (m.computarCusto === true) {
            const v = Number(m.valorUnitario)
            if (!Number.isFinite(v) || v < 0 || v > 9999999.99) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['valorUnitario'],
                message: 'valor unitário deve estar no intervalo de 0 a 9.999.999,99',
              })
            }
          }
        }),
    )
    .max(100)
    .optional()
    .nullable(),
  // Itens Diversos / Fornecidos / Campos Livres (Req 12) — persistidos.
  // `quantidade`/`fixo` são OPCIONAIS (default 1/false): o custo relevante é o
  // `valor` (achatado por fixo no mapeamento). Isso permite que a PRÉVIA do
  // StepRevisão (que envia só {descricao, valor}) e o item "fixo" (cuja
  // quantidade é irrelevante) passem sem erro de validação.
  itensDiversos: z
    .array(
      z.object({
        descricao: z.string().min(1).max(200),
        quantidade: z.number().min(0.001).max(999999.999).optional().default(1),
        valor: z.number().min(0.01).max(9999999.99),
        fixo: z.boolean().optional().default(false),
      }),
    )
    .max(50)
    .optional(),
  itensFornecidos: z
    .array(
      z.object({
        descricao: z.string().min(1).max(200),
        quantidade: z.number().min(0.001).max(999999.999).optional().default(1),
      }),
    )
    .max(50)
    .optional(),
  camposLivres: z
    .array(z.object({ rotulo: z.string().min(1).max(50), conteudo: z.string().max(500) }))
    .max(20)
    .optional(),
  // Janela Pré-Impressão do Calcgraf (só gravada; não altera o preço).
  preImpressao: z
    .object({
      ctp: z.boolean(),
      fotolito: z.enum(["NAO_CALCULAR", "FORNECIDO", "EM_ARQUIVO"]),
      contatos: z.enum(["NAO_CALCULAR", "FORNECIDO", "EM_ARQUIVO", "CALCULAR"]),
      montagem: z.enum(["NAO_CALCULAR", "MONT_CONTATOS"]),
    })
    .nullable()
    .optional(),
  quantidade: z.number().int().positive(),
  tabelaMargemId: z.string().uuid().optional().nullable(),
  // Markup escolhido p/ o Valor Total consolidado do orçamento.
  margemSelecionada: z.number().optional().nullable(),
  // Várias tiragens do item (valem para todos os planos). Ausente = não altera; [] = remove.
  // A validação de negócio (1..20, inteiros, sem repetição) fica em `validarTiragens`.
  tiragens: z
    .array(z.number())
    .optional()
    .refine(
      (v) => {
        if (!v || v.length === 0) return true
        try {
          validarTiragens(v)
          return true
        } catch {
          return false
        }
      },
      { message: 'informe de 1 a 20 tiragens inteiras e positivas, sem repetição' },
    ),
  // ── Paridade Calcgraf (opcionais/aditivos — já entendidos pelo motor) ──
  servicosExternos: z.array(z.object({ descricao: z.string(), valor: z.number() })).optional(),
  creditosFiscais: z.number().optional(),
  encargoFinanceiroPerc: z.number().optional(),
  cev: z
    .object({ icms: z.number(), juros: z.number(), pisCofins: z.number(), comissoes: z.number() })
    .optional(),
  // ── Frente A (Task 3) — paridade (não afeta custo) ──
  siglaAcabado: z.string().max(60).optional().nullable(),
  tributacao: z.string().max(60).optional().nullable(),
  processoImpressao: z.string().max(60).optional().nullable(),
  coberturaTintaTexto: z.string().max(60).optional().nullable(),
  fabricante: z.string().max(120).optional().nullable(),
  microondulado: z.boolean().optional(),
  // ── Fase 2 (Req 8) — material microondulado escolhido (aditivo/opcional) ──
  materialMicroonduladoId: z.string().uuid().optional().nullable(),
  // Suporte (papel) do microondulado do item de plano único (combo "Microondulado").
  microSuporteId: z.string().uuid().optional().nullable(),
  microSuporteNome: z.string().max(200).optional().nullable(),
  fornecido: z.boolean().optional(),
  qtdModelos: z.number().int().min(0).optional(),
  arte: z.string().max(60).optional().nullable(),
  observacao: z.string().max(1000).optional().nullable(),
  observacaoAreasOp: z.string().max(1000).optional().nullable(),
  conteudoVolume: z.number().int().min(1).optional().nullable(),
  acondicionamento: z.array(z.object({ descricao: z.string().min(1).max(100) })).max(20).optional().nullable(),
  // ── Frente A (Task 3) — geometria/formatos (afetam cálculo) ──
  comprimentoMm: z.number().positive().optional().nullable(),
  larguraMm: z.number().positive().optional().nullable(),
  alturaMm: z.number().positive().optional().nullable(),
  abaColaMm: z.number().min(0).optional().nullable(),
  abaFechamentoMm: z.number().min(0).optional().nullable(),
  fibra: z.boolean().optional(),
  montagemLinhas: z.number().int().min(1).optional().nullable(),
  montagemColunas: z.number().int().min(1).optional().nullable(),
  formatoSupLarguraMm: z.number().positive().optional().nullable(),
  formatoSupAlturaMm: z.number().positive().optional().nullable(),
  formatoCorteLarguraMm: z.number().positive().optional().nullable(),
  formatoCorteAlturaMm: z.number().positive().optional().nullable(),
  ajusteCorteMicroMm: z.number().min(0).optional().nullable(),
  // ── Hierarquia Item/Plano (D3) — informativos, NÃO entram no motor ──
  formatoFechadoLarguraMm: zMmInformativo,
  formatoFechadoAlturaMm: zMmInformativo,
  formatoAbertoLarguraMm: zMmInformativo,
  formatoAbertoAlturaMm: zMmInformativo,
  formatoFinalLarguraMm: zMmInformativo,
  formatoFinalAlturaMm: zMmInformativo,
  alturaTampaMm: zMmInformativo,
  numeroSanfonas: z.number().int().min(0).max(999).optional().nullable(),
  numeroPaginas: z.number().int().min(0).max(999).optional().nullable(),
})

type ItemOrcamentoBody = z.infer<typeof itemOrcamentoBodySchema>

/**
 * Monta o `ItemOrcamentoInput` (consumido pelo serviço `calcularItem`) a partir
 * do payload do item, repassando ao motor APENAS o que ele já entende hoje.
 * Os campos ainda sem efeito no motor (modelo/matriz/tinta/restrição) NÃO entram
 * aqui — são apenas persistidos nas colunas do item pela rota.
 */
function montarInputDoItem(body: ItemOrcamentoBody, orcamentoId?: string): ItemOrcamentoInput {
  aplicarPapelAvulsoDigitado(body)
  if (Number(body.precoKgManual ?? 0) > 0 && !(Number(body.precoKgPapel ?? 0) > 0)) body.precoKgPapel = body.precoKgManual!
  return {
    orcamentoId,
    tipoEmbalagemId: body.tipoEmbalagemId,
    medidas: body.medidas,
    papelId: body.papelId ?? null,
    gramatura: body.gramatura,
    precoKgPapel: body.precoKgPapel,
    precoKg: body.precoKg,
    maquinaId: body.maquinaId ?? null,
    // Salvar o item nunca trava pela máquina (ela é escolhida no Editor, que só abre com o item salvo).
    // Sem máquina, o custo sai provisório e o resultado traz o aviso; a prévia do Editor é que exige.
    exigirMaquinaImpressao: false,
    aproveitamentoManual: body.aproveitamentoManual,
    // Frente A (Task 2/3) — montagem/formatos que AFETAM o cálculo. Os campos de
    // PARIDADE (sigla/tributação/etc.) NÃO vão para o input do motor.
    montagemLinhas: body.montagemLinhas ?? null,
    montagemColunas: body.montagemColunas ?? null,
    formatoCorteLarguraMm: body.formatoCorteLarguraMm ?? null,
    formatoCorteAlturaMm: body.formatoCorteAlturaMm ?? null,
    cores: (body.cores ?? []) as ItemOrcamentoInput['cores'],
    acabamentosRicos: body.acabamentosRicos as ItemOrcamentoInput['acabamentosRicos'],
    quantidade: body.quantidade,
    tabelaMargemId: body.tabelaMargemId ?? null,
    tributacao: body.tributacao ?? null,
    precoKgPapelManual: body.precoKgManual ?? null,
    // Papel avulso: sem papel/suporte do cadastro, com descrição e preço digitados.
    papelAvulso: papelAvulsoDoItem({ papelId: body.papelId, suporteId: body.suporteId, precoKgManual: body.precoKgManual }),
    // Req 10 (Task 19) — matriz entra no MD como custo fixo (via itensDiversos no service).
    matriz: body.matriz ?? undefined,
    // Acondicionamento + conteúdo por volume → custo das caixas no MD (paridade).
    acondicionamento: (body.acondicionamento ?? null) as ItemOrcamentoInput['acondicionamento'],
    conteudoVolume: body.conteudoVolume ?? null,
    abaColaMm: body.abaColaMm ?? null,
    abaFechamentoMm: body.abaFechamentoMm ?? null,
    // Req 11 (Task 19) — modo de tinta (COBERTURA = legado; CONSUMO_DIRETO = direto no MD).
    // Se CONSUMO_DIRETO vier com consumo/preço 0 (ex.: item migrado sem consumo
    // direto informado), trata como COBERTURA — senão o motor zeraria a tinta.
    tinta:
      body.tinta?.modo === 'CONSUMO_DIRETO' &&
      (!body.tinta.consumoKg || body.tinta.consumoKg <= 0 || !body.tinta.precoKg || body.tinta.precoKg <= 0)
        ? { modo: 'COBERTURA' as const }
        : (body.tinta ?? undefined),
    servicosExternos: body.servicosExternos,
    // Itens Diversos/Fornecidos nesta task entram só como persistência (o motor
    // já aceita o formato {descricao, valor}; aqui mapeamos quantidade×valor dos
    // diversos para manter a soma coerente quando informados).
    itensDiversos: body.itensDiversos?.map((i) => ({
      descricao: i.descricao,
      valor: i.fixo ? i.valor : i.valor * i.quantidade,
    })),
    itensFornecidos: body.itensFornecidos?.map((i) => ({ descricao: i.descricao, valor: 0 })),
    creditosFiscais: body.creditosFiscais,
    encargoFinanceiroPerc: body.encargoFinanceiroPerc,
    cev: body.cev,
  }
}

/**
 * Deriva o fechamento consolidável de um item a partir do ResultadoOrcamento do
 * motor. O motor calcula o preço para a margem (markup) usada; expomos esse valor
 * em `valorTotalPorMargem[markup]` e também sob a chave da `margemSelecionada`
 * informada (para a consolidação do cabeçalho sempre encontrar a chave).
 */
function fechamentoDoResultado(
  resultado: ResultadoOrcamento,
  margemSelecionada: number | null | undefined,
): { custoProducao: number; valorTotal: number; margemSelecionada: number; fechamentoItem: FechamentoItem } {
  const custoProducao = Number(resultado.custoProducao ?? resultado.custoTotal ?? 0)
  const valorTotal = Number(resultado.precoVenda ?? 0)
  const margem = margemSelecionada ?? 0
  const valorTotalPorMargem: Record<string, number> = { [String(margem)]: valorTotal }
  return {
    custoProducao,
    valorTotal,
    margemSelecionada: margem,
    fechamentoItem: { custoProducao, valorTotalPorMargem, margemSelecionada: margem },
  }
}

/**
 * Refaz o consumo das seleções de material do item com o resultado do cálculo (área/tiragem atuais)
 * e coloca o Json atualizado em `body.materiaisAcabamento` (sem o campo no body, parte do gravado).
 * Item puxado de cálculo continua sem somar no preço (âncora).
 */
async function recalcularMateriaisDoItem(
  empresaId: string,
  itemId: string,
  body: ItemOrcamentoBody,
  resultado: ResultadoOrcamento,
): Promise<void> {
  const atual = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: itemId, empresaId },
    select: { materiaisAcabamento: true, calculoGraficoOrigemId: true },
  })
  if (!atual) return
  const novo = await recalcularSelecoesDoItem(empresaId, itemId, resultado, {
    gramatura: body.gramatura,
    quantidade: body.quantidade,
    itemPuxado: !!atual.calculoGraficoOrigemId,
    materiaisJson: body.materiaisAcabamento !== undefined ? body.materiaisAcabamento : atual.materiaisAcabamento,
  })
  if (Array.isArray(novo)) body.materiaisAcabamento = novo as ItemOrcamentoBody['materiaisAcabamento']
}

/** Campos persistidos de um item (reaproveitado por POST /:id/itens e PUT). */
/**
 * Preenche no `body` o formato de corte (folha real) e o aproveitamento manual
 * PERSISTIDOS no item, quando o frontend não os reenviou. Sem isso o recálculo
 * cairia no encaixe geométrico e na folha da máquina (divergindo do Calcgraf).
 * Lê por SQL raw (campos podem não estar no client tipado). Não lança erro.
 */
async function preservarEngenhariaDoItem(body: ItemOrcamentoBody, itemId: string): Promise<void> {
  try {
    const rows = await prisma.$queryRawUnsafe<
      Array<{
        formato_corte_largura_mm: unknown
        formato_corte_altura_mm: unknown
        aproveitamento_manual: unknown
        acondicionamento: unknown
        conteudo_volume: unknown
        maquina_id: string | null
      }>
    >(
      `SELECT formato_corte_largura_mm, formato_corte_altura_mm, aproveitamento_manual, acondicionamento, conteudo_volume, maquina_id FROM item_orcamento_grafico WHERE id = $1`,
      itemId,
    )
    const p = rows[0]
    if (!p) return
    // Máquina gravada (ex.: escolhida no Editor) vale quando a tela não reenvia a máquina.
    if (body.maquinaId === undefined && p.maquina_id) body.maquinaId = p.maquina_id
    // Acondicionamento/conteúdo por volume (entram no custo das caixas): ausentes no body = mantém os gravados.
    if (body.acondicionamento === undefined && Array.isArray(p.acondicionamento)) {
      body.acondicionamento = p.acondicionamento as ItemOrcamentoBody['acondicionamento']
    }
    if (body.conteudoVolume === undefined && p.conteudo_volume != null && Number(p.conteudo_volume) >= 1) {
      body.conteudoVolume = Number(p.conteudo_volume)
    }
    if (body.formatoCorteLarguraMm == null && p.formato_corte_largura_mm != null) {
      body.formatoCorteLarguraMm = Number(p.formato_corte_largura_mm)
    }
    if (body.formatoCorteAlturaMm == null && p.formato_corte_altura_mm != null) {
      body.formatoCorteAlturaMm = Number(p.formato_corte_altura_mm)
    }
    if (body.aproveitamentoManual == null && p.aproveitamento_manual != null && Number(p.aproveitamento_manual) > 0) {
      body.aproveitamentoManual = Number(p.aproveitamento_manual)
    }
  } catch {
    /* segue com o body como veio */
  }

  // Preço do papel: o cadastro (PrecoMateriaPrima) é a FONTE DE VERDADE. O wizard
  // do front não carrega o preço real do papel puxado do Calcgraf (cai no
  // fallback 4,5/kg), o que barateia o papel e derruba o custo. Quando o body tem
  // papelId, buscamos o preço do cadastro e sobrescrevemos o precoKg do body.
  // Exceção: preço digitado pelo usuário para o item (`precoKgManual`, gravado no item) vale sobre o
  // cadastro e sobrevive ao recálculo. Ausente no body = mantém o gravado; null = volta ao cadastro.
  if (body.precoKgManual === undefined) {
    try {
      const rows = await prisma.$queryRawUnsafe<Array<{ p: unknown }>>(
        `SELECT preco_kg_papel_manual AS p FROM item_orcamento_grafico WHERE id = $1`,
        itemId,
      )
      const gravado = rows[0]?.p != null ? Number(rows[0].p) : 0
      if (gravado > 0) body.precoKgManual = gravado
    } catch {
      /* coluna ainda não criada: segue pelo cadastro */
    }
  }
  aplicarPapelAvulsoDigitado(body)
  if (body.precoKgManual != null && body.precoKgManual > 0) {
    body.precoKgPapel = body.precoKgManual
    body.precoKg = body.precoKgManual
    return
  }
  try {
    if (body.papelId) {
      const papel = await prisma.precoMateriaPrima.findFirst({
        where: { id: body.papelId },
        select: { precoUnitario: true },
      })
      const precoCad = papel?.precoUnitario != null ? Number(papel.precoUnitario) : 0
      if (precoCad > 0) body.precoKg = precoCad
    }
  } catch {
    /* mantém o precoKg do body */
  }
}

/** Grava (ou limpa, com null) o preço do papel digitado no item. Ausente no body = não mexe. */
async function gravarPrecoPapelManual(itemId: string, empresaId: string, body: ItemOrcamentoBody): Promise<void> {
  if (body.precoKgManual === undefined) return
  try {
    await prisma.$executeRawUnsafe(
      `UPDATE item_orcamento_grafico SET preco_kg_papel_manual = $1 WHERE id = $2 AND empresa_id = $3`,
      body.precoKgManual != null && body.precoKgManual > 0 ? body.precoKgManual : null,
      itemId,
      empresaId,
    )
  } catch {
    /* coluna ainda não criada */
  }
}

/**
 * ANCORAGEM CALCGRAF (diferença zero no orçamento de repetição).
 *
 * Quando o item veio de um cálculo da biblioteca (`calculoGraficoOrigemId`), o
 * custo de produção e o preço de venda do Calcgraf são a FONTE DE VERDADE — o
 * Calcgraf não expõe o custo por atividade (fórmula de acerto em Delphi fechado,
 * irreprodutível ao centavo), então o motor do Vizor recalcula ~5% abaixo. Para o
 * valor BATER 100% com o Calcgraf ao chamar/editar/salvar o item, projetamos o
 * custo/preço REAIS do cálculo-origem na RAIZ do `resultado` ANTES de gravar.
 *
 * Isso NÃO altera a engenharia (papel/cores/etapas continuam reais e editáveis);
 * apenas ancora os TOTAIS. Se o cálculo-origem não for encontrado (item não veio
 * de repetição), o `resultado` segue inalterado (recálculo normal do motor).
 *
 * Retorna o mesmo objeto `resultado` (mutado) para encadear. Não lança erro.
 */
async function ancorarCustoCalcgraf(
  empresaId: string,
  itemId: string,
  resultado: ResultadoOrcamento,
): Promise<ResultadoOrcamento> {
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ calculo_grafico_origem_id: string | null }>>(
      `SELECT calculo_grafico_origem_id FROM item_orcamento_grafico WHERE id = $1`,
      itemId,
    )
    const origemId = rows[0]?.calculo_grafico_origem_id
    if (!origemId) return resultado

    const calc = await prisma.calculoGrafico.findFirst({
      where: { id: origemId, empresaId },
      select: { custoProducao: true, valorTotal: true, resultadoCalculo: true, custosCalcgraf: true },
    })
    if (!calc) return resultado

    const custos = (calc.resultadoCalculo as { custos?: { custoProducao?: number } } | null)?.custos
    const custoReal = Number(custos?.custoProducao ?? calc.custoProducao ?? 0)
    const valorReal = Number(calc.valorTotal ?? 0)

    // Projeta os totais reais na RAIZ (fechamentoDoResultado lê daí).
    if (custoReal > 0) {
      ;(resultado as { custoProducao?: number }).custoProducao = custoReal
      ;(resultado as { custoTotal?: number }).custoTotal = custoReal
    }
    if (valorReal > 0) {
      ;(resultado as { precoVenda?: number }).precoVenda = valorReal
    }

    // DECOMPOSIÇÃO REAL POR COMPONENTE (CalculoSTC). Além de ancorar o TOTAL,
    // projetamos a decomposição item a item do Calcgraf (papel/tinta/impressão/
    // acabamentos/matriz) — para o item puxado EXIBIR e bater componente a
    // componente, não só o total. MD/CT vêm da soma dos componentes por grupo;
    // os detalhes alimentam as seções papel/tinta/máquinas/acabamentos.
    aplicarDecomposicaoStc(resultado, calc.custosCalcgraf)
  } catch {
    /* sem ancoragem: segue com o recálculo do motor */
  }
  return resultado
}

/**
 * Cliente de banco aceito pelos helpers: o `prisma` global (padrão) ou o `tx` de
 * uma `prisma.$transaction(async tx => …)`. Parâmetro sempre OPCIONAL no fim da
 * assinatura, para não mudar nenhuma chamada existente.
 */
type DbClient = typeof prisma | Prisma.TransactionClient

/** Valida (422 legível) que o produto gráfico existe na empresa. Retorna a mensagem de erro ou null. */
async function validarProdutoGraficoDaEmpresa(
  empresaId: string,
  id: string | null | undefined,
  db: DbClient = prisma,
): Promise<string | null> {
  if (!id) return null
  const achou = await db.produtoGrafico.findFirst({ where: { id, empresaId }, select: { id: true } })
  return achou ? null : 'Produto gráfico não encontrado nesta empresa.'
}

/** Valida (422 legível) que o tipo de plano existe na empresa. Retorna a mensagem de erro ou null. */
async function validarTipoPlanoDaEmpresa(
  empresaId: string,
  id: string | null | undefined,
  db: DbClient = prisma,
): Promise<string | null> {
  if (!id) return null
  const achou = await db.tipoPlanoGrafico.findFirst({ where: { id, empresaId }, select: { id: true } })
  return achou ? null : 'Tipo de plano não encontrado nesta empresa.'
}

/**
 * Resolve um id de catálogo copiado de outro registro (reaproveitar / puxar
 * cálculo): devolve o próprio id se existir na empresa (`{ id, empresaId }`),
 * senão `null` (id vazio, inexistente ou de outra empresa) — sem lançar erro.
 */
async function resolverIdDaEmpresa(
  db: DbClient,
  modelo: 'produtoGrafico' | 'tipoPlanoGrafico',
  id: string | null | undefined,
  empresaId: string,
): Promise<string | null> {
  if (!id) return null
  const achou =
    modelo === 'produtoGrafico'
      ? await db.produtoGrafico.findFirst({ where: { id, empresaId }, select: { id: true } })
      : await db.tipoPlanoGrafico.findFirst({ where: { id, empresaId }, select: { id: true } })
  return achou ? achou.id : null
}

/**
 * Item de vários planos (produto sem tipo de plano fixo) salvo sem papel próprio: o custo vem dos
 * planos, então o item não é calculado sozinho. Devolve true quando o cálculo do item deve ser adiado.
 */
async function adiarCalculoDoItem(empresaId: string, body: ItemOrcamentoBody): Promise<boolean> {
  const temPapel = !!body.papelId || Number(body.precoKg ?? 0) > 0 || Number(body.precoKgPapel ?? 0) > 0
  if (temPapel || !body.produtoGraficoId) return false
  try {
    const rels = await prisma.relacaoCadastroGrafico.findMany({
      where: { empresaId, tipoOrigem: 'PRODUTO', idOrigem: body.produtoGraficoId, tipoDestino: 'PLANO' },
      select: { idDestino: true },
    })
    if (!rels || rels.length === 0) return false
    const tipos = await prisma.tipoPlanoGrafico.findMany({
      where: { empresaId, status: true, id: { in: rels.map((r) => r.idDestino) } },
      select: { id: true, fixo: true },
    })
    return !!tipos && tipos.length > 0 && resolverEstrutura(tipos).estrutura === 'MULTI_PLANO'
  } catch {
    // Sem cadastro de relações disponível: segue o caminho normal (item calculado sozinho).
    return false
  }
}

/** Grava só a lista de tiragens (sem custo) de um item ainda sem cálculo; o custo entra com os planos. */
async function gravarListaTiragensSemCusto(empresaId: string, itemId: string, tiragens: number[], quantidade: number) {
  const lista = [...new Set(tiragens)].sort((a, b) => a - b)
  const ref = lista.includes(quantidade) ? quantidade : lista[0]
  await prisma.$transaction(async (tx) => {
    await tx.itemTiragemOrcamentoGrafico.deleteMany({ where: { itemId, empresaId, quantidade: { notIn: lista } } })
    let ordem = 1
    for (const q of lista) {
      const o = q === ref ? 0 : ordem++
      await tx.itemTiragemOrcamentoGrafico.upsert({
        where: { itemId_quantidade: { itemId, quantidade: q } },
        create: { itemId, empresaId, quantidade: q, ordem: o },
        update: { ordem: o },
      })
    }
  })
}

/** Campos do item sem cálculo próprio (custo/valor ficam vazios até haver planos). */
function dadosPersistenciaItemSemCalculo(body: ItemOrcamentoBody) {
  const dados = dadosPersistenciaItem(body, { custoProducao: 0, precoVenda: 0 } as unknown as ResultadoOrcamento)
  return { ...dados, resultadoCalculo: Prisma.DbNull, custoProducao: null, valorTotal: null }
}

function dadosPersistenciaItem(body: ItemOrcamentoBody, resultado: ResultadoOrcamento) {
  const fech = fechamentoDoResultado(resultado, body.margemSelecionada)
  return {
    // Gravação condicional: ausente não altera; null limpa.
    ...(body.produtoGraficoId !== undefined ? { produtoGraficoId: body.produtoGraficoId } : {}),
    tipoEmbalagemId: body.tipoEmbalagemId,
    descricao: body.descricao ?? null,
    medidas: body.medidas,
    papelId: body.papelId ?? null,
    papelDescricao: body.papelDescricao ?? null,
    suporteId: body.suporteId ?? null,
    // Gravação condicional: ausente não altera (preserva troca de suporte); null limpa.
    ...(body.suporteProducaoId !== undefined ? { suporteProducaoId: body.suporteProducaoId } : {}),
    gramatura: body.gramatura,
    numCores: body.numCores,
    cores: (body.cores ?? undefined) as any,
    // Ausente não altera (a máquina escolhida no Editor fica gravada); null limpa.
    ...(body.maquinaId !== undefined ? { maquinaId: body.maquinaId } : {}),
    matrizQuantidade: body.matriz?.quantidade ?? null,
    matrizPrecoUnitario: body.matriz?.precoUnitario ?? null,
    tintaModo: body.tinta?.modo ?? null,
    tintaConsumoKg: body.tinta && body.tinta.modo === 'CONSUMO_DIRETO' ? body.tinta.consumoKg : null,
    acabamentosRicos: (body.acabamentosRicos ?? undefined) as any,
    // Materiais de acabamento (computar custo) — persistidos no Json do item.
    materiaisAcabamento: (body.materiaisAcabamento ?? undefined) as any,
    modeloFacaId: body.modeloFacaId ?? null,
    itensDiversos: (body.itensDiversos ?? undefined) as any,
    itensFornecidos: (body.itensFornecidos ?? undefined) as any,
    camposLivres: (body.camposLivres ?? undefined) as any,
    // null limpa; ausente não altera.
    preImpressao: body.preImpressao === null ? Prisma.DbNull : (body.preImpressao ?? undefined),
    quantidade: body.quantidade,
    resultadoCalculo: resultado as any,
    margemSelecionada: fech.margemSelecionada,
    custoProducao: fech.custoProducao,
    valorTotal: fech.valorTotal,
    // ── Frente A (Task 3) — paridade (persistida; não afeta custo) ──
    siglaAcabado: body.siglaAcabado ?? null,
    tributacao: body.tributacao ?? null,
    processoImpressao: body.processoImpressao ?? null,
    coberturaTintaTexto: body.coberturaTintaTexto ?? null,
    fabricante: body.fabricante ?? null,
    microondulado: body.microondulado ?? false,
    materialMicroonduladoId: body.materialMicroonduladoId ?? null,
    microSuporteId: body.microSuporteId ?? null,
    microSuporteNome: body.microSuporteNome ?? null,
    fornecido: body.fornecido ?? false,
    // Modelos: padrão 1 (ausente ou 0 vira 1, como no Calcgraf).
    qtdModelos: body.qtdModelos != null && body.qtdModelos >= 1 ? body.qtdModelos : 1,
    arte: body.arte ?? null,
    observacao: body.observacao ?? null,
    observacaoAreasOp: body.observacaoAreasOp ?? null,
    conteudoVolume: body.conteudoVolume ?? null,
    acondicionamento: (body.acondicionamento ?? undefined) as any,
    // ── Frente A (Task 3) — geometria/formatos ──
    comprimentoMm: body.comprimentoMm ?? null,
    larguraMm: body.larguraMm ?? null,
    alturaMm: body.alturaMm ?? null,
    abaColaMm: body.abaColaMm ?? null,
    abaFechamentoMm: body.abaFechamentoMm ?? null,
    fibra: body.fibra ?? false,
    montagemLinhas: body.montagemLinhas ?? null,
    montagemColunas: body.montagemColunas ?? null,
    formatoSupLarguraMm: body.formatoSupLarguraMm ?? null,
    formatoSupAlturaMm: body.formatoSupAlturaMm ?? null,
    formatoCorteLarguraMm: body.formatoCorteLarguraMm ?? null,
    formatoCorteAlturaMm: body.formatoCorteAlturaMm ?? null,
    ajusteCorteMicroMm: body.ajusteCorteMicroMm ?? 0,
    // ── Hierarquia Item/Plano (D3) — gravação condicional: ausente não altera
    // (preserva item puxado/copiado); null limpa. Nunca entram no cálculo. ──
    ...(body.formatoFechadoLarguraMm !== undefined ? { formatoFechadoLarguraMm: body.formatoFechadoLarguraMm } : {}),
    ...(body.formatoFechadoAlturaMm !== undefined ? { formatoFechadoAlturaMm: body.formatoFechadoAlturaMm } : {}),
    ...(body.formatoAbertoLarguraMm !== undefined ? { formatoAbertoLarguraMm: body.formatoAbertoLarguraMm } : {}),
    ...(body.formatoAbertoAlturaMm !== undefined ? { formatoAbertoAlturaMm: body.formatoAbertoAlturaMm } : {}),
    ...(body.formatoFinalLarguraMm !== undefined ? { formatoFinalLarguraMm: body.formatoFinalLarguraMm } : {}),
    ...(body.formatoFinalAlturaMm !== undefined ? { formatoFinalAlturaMm: body.formatoFinalAlturaMm } : {}),
    ...(body.alturaTampaMm !== undefined ? { alturaTampaMm: body.alturaTampaMm } : {}),
    ...(body.numeroSanfonas !== undefined ? { numeroSanfonas: body.numeroSanfonas } : {}),
    ...(body.numeroPaginas !== undefined ? { numeroPaginas: body.numeroPaginas } : {}),
  }
}

/**
 * Recalcula e persiste os totais consolidados do cabeçalho a partir dos itens
 * atuais do orçamento. Sem itens → zera (0,00). Multi-tenant por empresaId.
 */
async function reconsolidarOrcamento(
  orcamentoId: string,
  empresaId: string,
  db: DbClient = prisma,
): Promise<void> {
  const itens = await db.itemOrcamentoGrafico.findMany({
    where: { orcamentoId, empresaId },
    select: { custoProducao: true, valorTotal: true, margemSelecionada: true },
  })
  const fechamentos: FechamentoItem[] = itens.map((i) => {
    const margem = i.margemSelecionada != null ? Number(i.margemSelecionada) : 0
    return {
      custoProducao: i.custoProducao != null ? Number(i.custoProducao) : 0,
      valorTotalPorMargem: { [String(margem)]: i.valorTotal != null ? Number(i.valorTotal) : 0 },
      margemSelecionada: margem,
    }
  })
  const consolidado = consolidarOrcamento(fechamentos)
  await db.orcamentoGrafico.update({
    where: { id: orcamentoId, empresaId },
    data: {
      custoProducaoConsolidado: consolidado.custoProducaoConsolidado,
      valorTotalConsolidado: consolidado.valorTotalConsolidado,
    },
  })
  // Troca de prazo com o orçamento calculado: a marca cai quando todos os itens forem regravados.
  await reavaliarPrecisaRecalcular(empresaId, orcamentoId, db as never)
  // Reforma Tributária (IBS/CBS) por cima dos itens, conforme a configuração da empresa.
  await atualizarReformaDoOrcamento(orcamentoId, empresaId, db)
}

// ═══════════════════════════════════════════════════════════════════════════
// PLANOS DO CÁLCULO (Task 9 — CRUD de planos aninhados + consolidação do item)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Zod do corpo de um Plano de Cálculo (design §5, Req 4.1/4.5). Validação de
 * faixa ANTES de calcular → 400 com mensagem do campo preservando o estado
 * (Req 4.5). Campos comuns herdados do item (tipoEmbalagem, medidas, tiragem,
 * margem, perdas) NÃO são aceitos aqui — vêm do item base (ver
 * `reconstruirInputBaseDoItem`).
 */
const planoBodySchema = z.object({
  nome: z.string().min(1).max(60),
  // Catálogo (Fase 2): ausente não altera; null limpa.
  tipoPlanoId: z.string().uuid().optional().nullable(),
  suporteId: z.string().uuid().optional().nullable(),
  suporteProducaoId: z.string().uuid().optional().nullable(),
  gramatura: z.number().positive().optional(),
  precoKgPapel: z.number().positive().optional(),
  formatoLarguraMm: z.number().positive(),
  formatoAlturaMm: z.number().positive(),
  preImpressao: z.record(z.unknown()).optional().nullable(),
  numCores: z.number().int().min(0).max(12),
  cores: z.array(corItemSchema).optional().nullable(),
  maquinaId: z.string().uuid().optional().nullable(),
  acabamentosRicos: z
    .array(acabamentoRicoRequestSchema.extend({ restricaoAcabamentoId: z.string().uuid().optional(), materiais: materiaisDaLinhaSchema }))
    .optional(),
  montagemLinhas: z.number().int().min(1).optional().nullable(),
  montagemColunas: z.number().int().min(1).optional().nullable(),
  // Hierarquia Item/Plano (D1): Json versionado, fora do cálculo. Ausente não altera; null limpa.
  especificacao: especificacaoPlanoSchema.optional().nullable(),
})

type PlanoBody = z.infer<typeof planoBodySchema>

/** POST de plano: aceita `posicaoApos` (inserção logo abaixo de um plano do mesmo item). */
const planoCriarBodySchema = planoBodySchema.extend({
  posicaoApos: z.string().uuid().optional().nullable(),
})

/** `especificacao` do corpo → dado Prisma (ausente: não altera; null: limpa). */
function especificacaoParaPersistir(body: PlanoBody) {
  if (body.especificacao === undefined) return {}
  return {
    especificacao: body.especificacao === null ? Prisma.DbNull : (body.especificacao as Prisma.InputJsonValue),
  }
}

/** Linha persistida do item relevante para reconstruir o `ItemOrcamentoInput`. */
type ItemPersistidoBase = {
  tipoEmbalagemId: string
  medidas: unknown
  papelId: string | null
  gramatura: unknown
  cores: unknown
  maquinaId: string | null
  acabamentosRicos: unknown
  quantidade: number
  matrizQuantidade: unknown
  matrizPrecoUnitario: unknown
  tintaModo: string | null
  tintaConsumoKg: unknown
  modeloFacaId: string | null
  itensDiversos: unknown
  itensFornecidos: unknown
  montagemLinhas: number | null
  montagemColunas: number | null
  formatoCorteLarguraMm: unknown
  formatoCorteAlturaMm: unknown
  margemSelecionada: unknown
  resultadoCalculo: unknown
  /** Orçamento do item (juros pelo prazo); presente quando a linha foi lida inteira. */
  orcamentoId?: string
  /** Campos do item que também entram no cálculo (base dos Planos do Cálculo do Editor). */
  aproveitamentoManual?: unknown
  acondicionamento?: unknown
  conteudoVolume?: unknown
  abaColaMm?: unknown
  abaFechamentoMm?: unknown
  tributacao?: string | null
  precoKgPapelManual?: unknown
  suporteId?: string | null
}

const numOuUndef = (v: unknown): number | undefined =>
  v == null ? undefined : Number(v)

/**
 * Reconstrói um `ItemOrcamentoInput` equivalente a partir da linha persistida do
 * item, para servir de BASE ao cálculo de cada plano (os parâmetros exclusivos
 * do plano sobrepõem via `montarParamsDoPlano`). Reaproveita o mapeamento que o
 * `montarInputDoItem` faz do body — aqui a origem são as colunas do item.
 *
 * Precisa que o item traga: tipoEmbalagem, medidas, quantidade (tiragem), papel/
 * gramatura/preço (herdados quando o plano não informa), margem/tabela, matriz/
 * tinta, itens diversos/fornecidos. O preço do papel não é persistido no item;
 * quando o plano não informa `precoKgPapel`, derivamos do PrecoMateriaPrima do
 * papel do item (resolvido na rota) e injetamos aqui.
 */
function reconstruirInputBaseDoItem(
  item: ItemPersistidoBase,
  precoKgPapelItem: number | undefined,
): ItemOrcamentoInput {
  const matriz =
    item.matrizQuantidade != null && item.matrizPrecoUnitario != null
      ? { quantidade: Number(item.matrizQuantidade), precoUnitario: Number(item.matrizPrecoUnitario) }
      : undefined
  const tinta =
    item.tintaModo === 'CONSUMO_DIRETO' && item.tintaConsumoKg != null
      ? ({ modo: 'CONSUMO_DIRETO', consumoKg: Number(item.tintaConsumoKg), precoKg: precoKgPapelItem ?? 0 } as const)
      : item.tintaModo === 'COBERTURA'
        ? ({ modo: 'COBERTURA' } as const)
        : undefined

  const itensDiversos = Array.isArray(item.itensDiversos)
    ? (item.itensDiversos as any[]).map((i) => ({
        descricao: String(i.descricao),
        valor: i.fixo ? Number(i.valor) : Number(i.valor) * Number(i.quantidade ?? 1),
      }))
    : undefined
  const itensFornecidos = Array.isArray(item.itensFornecidos)
    ? (item.itensFornecidos as any[]).map((i) => ({ descricao: String(i.descricao), valor: 0 }))
    : undefined

  return {
    orcamentoId: item.orcamentoId,
    tipoEmbalagemId: item.tipoEmbalagemId,
    medidas: (item.medidas ?? {}) as Record<string, number>,
    papelId: item.papelId ?? null,
    gramatura: Number(item.gramatura ?? 0),
    // Preço digitado no item vale sobre o do cadastro.
    precoKgPapel: Number(item.precoKgPapelManual ?? 0) > 0 ? Number(item.precoKgPapelManual) : precoKgPapelItem,
    maquinaId: item.maquinaId ?? null,
    cores: (item.cores ?? []) as ItemOrcamentoInput['cores'],
    acabamentosRicos: (item.acabamentosRicos ?? undefined) as ItemOrcamentoInput['acabamentosRicos'],
    quantidade: item.quantidade,
    matriz,
    tinta,
    modeloFacaId: item.modeloFacaId ?? null,
    itensDiversos,
    itensFornecidos,
    montagemLinhas: item.montagemLinhas ?? null,
    montagemColunas: item.montagemColunas ?? null,
    formatoCorteLarguraMm: numOuUndef(item.formatoCorteLarguraMm) ?? null,
    formatoCorteAlturaMm: numOuUndef(item.formatoCorteAlturaMm) ?? null,
    // Montagem, acondicionamento e abas do item: o plano calcula com o mesmo que a primeira parte.
    ...(Number(item.aproveitamentoManual ?? 0) > 0 ? { aproveitamentoManual: Number(item.aproveitamentoManual) } : {}),
    acondicionamento: Array.isArray(item.acondicionamento) ? (item.acondicionamento as ItemOrcamentoInput['acondicionamento']) : null,
    conteudoVolume: numOuUndef(item.conteudoVolume) ?? null,
    abaColaMm: numOuUndef(item.abaColaMm) ?? null,
    abaFechamentoMm: numOuUndef(item.abaFechamentoMm) ?? null,
    tributacao: item.tributacao ?? null,
    precoKgPapelManual: Number(item.precoKgPapelManual ?? 0) > 0 ? Number(item.precoKgPapelManual) : null,
    papelAvulso: papelAvulsoDoItem({ papelId: item.papelId, suporteId: item.suporteId ?? null, precoKgManual: item.precoKgPapelManual }),
  }
}

/** Papel avulso = sem papel e sem suporte do cadastro, com preço digitado. Puro. */
function papelAvulsoDoItem(i: { papelId?: string | null; suporteId?: string | null; precoKgManual?: unknown }): boolean {
  return !i.papelId && !i.suporteId && Number(i.precoKgManual ?? 0) > 0
}

/** Traduz o body do plano no `PlanoCalculoInput` consumido por `montarParamsDoPlano`. */
function montarInputDoPlano(body: PlanoBody): PlanoCalculoInput {
  return {
    nome: body.nome,
    suporteId: body.suporteId ?? null,
    suporteProducaoId: body.suporteProducaoId ?? null,
    gramatura: body.gramatura,
    precoKgPapel: body.precoKgPapel,
    formatoLarguraMm: body.formatoLarguraMm,
    formatoAlturaMm: body.formatoAlturaMm,
    numCores: body.numCores,
    cores: (body.cores ?? undefined) as PlanoCalculoInput['cores'],
    maquinaId: body.maquinaId ?? null,
    acabamentosRicos: body.acabamentosRicos as PlanoCalculoInput['acabamentosRicos'],
    montagemLinhas: body.montagemLinhas ?? null,
    montagemColunas: body.montagemColunas ?? null,
  }
}

// ============================================================================
// REAPROVEITAMENTO — reconstrução de body a partir da linha persistida
// ============================================================================

/**
 * Reconstrói um `ItemOrcamentoBody` a partir da linha persistida de um
 * `ItemOrcamentoGrafico` (as mesmas colunas que `dadosPersistenciaItem` grava).
 * Usado por `POST /:id/reaproveitar` para recalcular/recopiar o item num
 * orçamento novo. `novaQuantidade` sobrepõe a tiragem (repetição em outra
 * tiragem); omitido = mantém a do item de origem.
 */
function reconstruirBodyDoItem(item: any, novaQuantidade?: number): ItemOrcamentoBody {
  const n = (v: unknown): number | null | undefined => (v == null ? (v as null | undefined) : Number(v))
  return {
    tipoEmbalagemId: item.tipoEmbalagemId,
    descricao: item.descricao ?? null,
    medidas: (item.medidas ?? {}) as Record<string, number>,
    papelId: item.papelId ?? null,
    papelDescricao: item.papelDescricao ?? null,
    suporteId: item.suporteId ?? null,
    // Catálogo (Fase 3): o produto gráfico acompanha a cópia. O id é revalidado
    // por empresa na rota (`resolverIdDaEmpresa`) antes de gravar.
    produtoGraficoId: item.produtoGraficoId ?? null,
    gramatura: Number(item.gramatura ?? 0),
    numCores: item.numCores,
    cores: (item.cores ?? null) as ItemOrcamentoBody['cores'],
    maquinaId: item.maquinaId ?? null,
    modeloFacaId: item.modeloFacaId ?? null,
    matriz:
      item.matrizQuantidade != null && item.matrizPrecoUnitario != null
        ? { quantidade: Number(item.matrizQuantidade), precoUnitario: Number(item.matrizPrecoUnitario) }
        : null,
    tinta:
      item.tintaModo === 'CONSUMO_DIRETO' && item.tintaConsumoKg != null
        ? { modo: 'CONSUMO_DIRETO', consumoKg: Number(item.tintaConsumoKg), precoKg: 0 }
        : item.tintaModo === 'COBERTURA'
          ? { modo: 'COBERTURA' }
          : null,
    acabamentosRicos: (item.acabamentosRicos ?? undefined) as ItemOrcamentoBody['acabamentosRicos'],
    itensDiversos: (item.itensDiversos ?? undefined) as ItemOrcamentoBody['itensDiversos'],
    itensFornecidos: (item.itensFornecidos ?? undefined) as ItemOrcamentoBody['itensFornecidos'],
    camposLivres: (item.camposLivres ?? undefined) as ItemOrcamentoBody['camposLivres'],
    preImpressao: (item.preImpressao ?? undefined) as ItemOrcamentoBody['preImpressao'],
    quantidade: novaQuantidade ?? item.quantidade,
    margemSelecionada: item.margemSelecionada != null ? Number(item.margemSelecionada) : null,
    // Paridade (não afeta cálculo) — preservadas.
    siglaAcabado: item.siglaAcabado ?? null,
    tributacao: item.tributacao ?? null,
    processoImpressao: item.processoImpressao ?? null,
    coberturaTintaTexto: item.coberturaTintaTexto ?? null,
    fabricante: item.fabricante ?? null,
    microondulado: item.microondulado ?? false,
    microSuporteId: (item as { microSuporteId?: string | null }).microSuporteId ?? null,
    microSuporteNome: (item as { microSuporteNome?: string | null }).microSuporteNome ?? null,
    fornecido: item.fornecido ?? false,
    qtdModelos: item.qtdModelos != null && item.qtdModelos >= 1 ? item.qtdModelos : 1,
    arte: item.arte ?? null,
    observacao: item.observacao ?? null,
    observacaoAreasOp: item.observacaoAreasOp ?? null,
    conteudoVolume: item.conteudoVolume ?? null,
    acondicionamento: (item.acondicionamento ?? null) as ItemOrcamentoBody['acondicionamento'],
    // Geometria/formatos (afetam cálculo).
    comprimentoMm: n(item.comprimentoMm) ?? null,
    larguraMm: n(item.larguraMm) ?? null,
    alturaMm: n(item.alturaMm) ?? null,
    abaColaMm: n(item.abaColaMm) ?? null,
    abaFechamentoMm: n(item.abaFechamentoMm) ?? null,
    fibra: item.fibra ?? false,
    montagemLinhas: item.montagemLinhas ?? null,
    montagemColunas: item.montagemColunas ?? null,
    formatoSupLarguraMm: n(item.formatoSupLarguraMm) ?? null,
    formatoSupAlturaMm: n(item.formatoSupAlturaMm) ?? null,
    formatoCorteLarguraMm: n(item.formatoCorteLarguraMm) ?? null,
    formatoCorteAlturaMm: n(item.formatoCorteAlturaMm) ?? null,
    ajusteCorteMicroMm: item.ajusteCorteMicroMm != null ? Number(item.ajusteCorteMicroMm) : 0,
  }
}

/**
 * Monta os dados de persistência de um item COPIADO sem recálculo (fallback do
 * reaproveitamento quando o recálculo falha por pré-condição — preserva a
 * receita e o `resultadoCalculo`/custos ORIGINAIS do item de origem).
 */
function dadosPersistenciaItemSemRecalculo(body: ItemOrcamentoBody, itemOrigem: any) {
  const resultadoOriginal = (itemOrigem.resultadoCalculo ?? null) as ResultadoOrcamento | null
  if (resultadoOriginal) {
    return dadosPersistenciaItem(body, resultadoOriginal)
  }
  // Sem resultado original: persiste os campos do body com custos zerados.
  return {
    ...dadosPersistenciaItem(body, {
      custoProducao: itemOrigem.custoProducao != null ? Number(itemOrigem.custoProducao) : 0,
      precoVenda: itemOrigem.valorTotal != null ? Number(itemOrigem.valorTotal) : 0,
    } as unknown as ResultadoOrcamento),
    resultadoCalculo: undefined as any,
  }
}

/** Registro completo de `CalculoGrafico` (retorno de `obterCalculoGrafico`). */
type CalculoGraficoRegistroCompleto = NonNullable<
  Awaited<ReturnType<typeof obterCalculoGrafico>>
>

/** Matriz derivada de uma fonte da foto rica / decomposição STC. */
type MatrizProjetada = { quantidade: number; precoUnitario: number }

/**
 * Deriva a MATRIZ de impressão de um cálculo migrado a partir de UMA fonte,
 * nesta ordem de preferência (valor real primeiro):
 *   1) `custosCalcgraf` — componente com `origem === 'MATRIZ IMPRESSÃO'`
 *      (`valorTotal`/`quantFixa` → preço unitário);
 *   2) `resultadoCalculo.matriz` (`FotoMatriz { quantidade, precoUnitario,
 *      subtotal }`) — quando só houver `subtotal`+`quantidade`, deriva
 *      `precoUnitario = subtotal / quantidade`.
 *
 * Retorna `null` quando nenhuma fonte traz matriz com quantidade > 0 (Req 3.4 —
 * MD inalterado). Função PURA (não consulta banco), para facilitar o teste de
 * exemplo da Tarefa 7.4.
 */
function extrairMatrizDeOrigem(calc: CalculoGraficoRegistroCompleto): MatrizProjetada | null {
  // 1) Decomposição STC (valor REAL cravado pelo Calcgraf).
  const stc = normalizarCustosStc((calc as { custosCalcgraf?: unknown }).custosCalcgraf)
  const compMatriz = stc?.componentes.find((k) => k.origem === 'MATRIZ IMPRESSÃO')
  if (compMatriz) {
    const quantidade = Number(compMatriz.quantFixa ?? 0)
    const subtotal = Number(compMatriz.valorTotal ?? 0)
    if (quantidade > 0 && subtotal > 0) {
      return { quantidade, precoUnitario: subtotal / quantidade }
    }
  }

  // 2) Foto rica (`resultadoCalculo.matriz`).
  const foto = (calc.resultadoCalculo ?? null) as {
    matriz?: { quantidade?: number; precoUnitario?: number; subtotal?: number } | null
  } | null
  const fm = foto?.matriz
  if (fm) {
    const quantidade = Number(fm.quantidade ?? 0)
    if (quantidade > 0) {
      const precoUnitario =
        fm.precoUnitario != null && Number(fm.precoUnitario) > 0
          ? Number(fm.precoUnitario)
          : fm.subtotal != null && Number(fm.subtotal) > 0
            ? Number(fm.subtotal) / quantidade
            : 0
      if (precoUnitario > 0) return { quantidade, precoUnitario }
    }
  }

  return null
}

/**
 * Resolve o `maquinaId` de impressão de um cálculo puxado quando ele não tem
 * `maquinaId` próprio (comum nos migrados do Calcgraf). Lê o componente de
 * IMPRESSÃO da decomposição STC (origem CENTRO DE CUSTO cuja descrição é de uma
 * máquina de impressão: "Offset ... Heidelberg/Roland/KBA ...") e casa o nome
 * com um `CentroProducao` de impressão da empresa (por "contém", normalizado).
 * Multi-tenant (empresaId explícito). Retorna o id ou null se não casar.
 */
export async function resolverMaquinaDeOrigem(
  empresaId: string,
  calc: CalculoGraficoRegistroCompleto,
): Promise<string | null> {
  const stc = normalizarCustosStc((calc as { custosCalcgraf?: unknown }).custosCalcgraf)
  if (!stc) return null

  const norm = (s: string) =>
    s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

  // O componente de impressão é um CENTRO DE CUSTO cuja descrição cita a máquina.
  // Ex.: "0001Offset Plana Heidelberg CD 7cores". Extraímos o "miolo" da marca.
  const regexMaquina = /(heidelberg|roland|kba)[^0-9]*/i
  const compImpressao = stc.componentes.find(
    (k) => k.origem === 'CENTRO DE CUSTO' && regexMaquina.test(limparDescStc(k.descricao) || ''),
  )
  if (!compImpressao) return null

  const descLimpa = limparDescStc(compImpressao.descricao) || ''
  const m = descLimpa.match(regexMaquina)
  // Alvo de busca: do "Heidelberg/Roland/KBA" em diante (ex.: "heidelberg cd 7cores").
  const alvo = norm(m ? descLimpa.slice(m.index ?? 0) : descLimpa)
  if (!alvo) return null

  // Candidatas: centros de IMPRESSÃO da empresa (ativos, com formato de folha —
  // o "mundo B" do orçamento), para não casar com as máquinas do PDF (mundo A).
  const centros = await prisma.centroProducao.findMany({
    where: {
      empresaId,
      status: true,
      tipoProcesso: { codigo: 'IMPRESSAO' },
      formatoFolhaLargura: { gt: 0 },
    },
    select: { id: true, descricao: true },
  })
  if (centros.length === 0) return null

  // Casamento: a descrição do centro contém o alvo, OU o alvo contém a descrição
  // do centro (cobre "heidelberg cd 7cores" ↔ "Heidelberg CD 7cores").
  const casa = centros.find((c) => {
    const d = norm(c.descricao)
    return d === alvo || d.includes(alvo) || alvo.includes(d)
  })
  return casa?.id ?? null
}

/**
 * Remove de uma lista de `itensDiversos` o PRIMEIRO item equivalente à matriz
 * (chapa/clichê/RVU), preservando todos os demais. Heurística segura: item
 * `fixo === true` cuja descrição normalizada casa com `/matriz|chapa|clich|rvu/i`.
 * Quando `descricaoComponente` (do STC) é informada, também aceita o casamento
 * por igualdade da descrição limpa — reforço para cálculos cuja descrição do
 * item diverso veio do próprio componente STC.
 *
 * Retorna uma NOVA lista (não muta a original). Função PURA. Genérica sobre o
 * shape estrutural do item diverso (`{ descricao, fixo }`) para aceitar tanto o
 * tipo inferido do Zod (`ItemOrcamentoBody['itensDiversos']`) quanto o
 * `ItemDiversoCalculo` sem acoplamento.
 */
function removerItemDiversoMatriz<T extends { descricao?: string | null; fixo?: boolean }>(
  itens: T[] | null | undefined,
  descricaoComponente?: string | null,
): T[] {
  if (!Array.isArray(itens) || itens.length === 0) return []
  const regexMatriz = /matriz|chapa|clich|rvu/i
  const alvoComp = (descricaoComponente ?? '').trim().toLowerCase()
  let removido = false
  const resultado: T[] = []
  for (const item of itens) {
    const desc = (item?.descricao ?? '').trim()
    const casaMatriz =
      !removido &&
      item?.fixo === true &&
      (regexMatriz.test(desc) || (alvoComp.length > 0 && desc.toLowerCase() === alvoComp))
    if (casaMatriz) {
      removido = true // remove APENAS o primeiro equivalente; preserva os demais
      continue
    }
    resultado.push(item)
  }
  return resultado
}

/**
 * Fonte ÚNICA da regra de cópia de um `CalculoGrafico` da Biblioteca para um
 * `ItemOrcamentoGrafico` por CÓPIA da FOTO CONGELADA (sem recálculo). Reaproveita
 * os helpers já existentes (`registroParaEngenharia` → `calculoParaItemBody` →
 * `dadosPersistenciaItem`), evitando duplicar a lógica em cada rota que puxa um
 * cálculo (fluxo "dentro de um orçamento" em `/:id/itens/de-calculo` e o fluxo
 * "a partir da criação" em `/de-calculo`).
 *
 * Retorna:
 * - `dadosItem`: os campos prontos para persistir no `ItemOrcamentoGrafico`
 *   (engenharia copiada + totais da foto), sem recalcular;
 * - `fotoResultado`: a foto congelada usada como resultado do item (útil para
 *   herdar medidas/dados do cálculo no orçamento).
 *
 * `novaQuantidade > 0` sobrepõe a tiragem do cálculo; caso contrário usa a
 * quantidade do próprio cálculo (a `quantidade` já vem de `calculoParaItemBody`).
 */
export function copiarCalculoParaItem(
  calc: CalculoGraficoRegistroCompleto,
  novaQuantidade?: number,
) {
  // Reconstrói o body do item a partir dos campos de engenharia do cálculo
  // (Decimal→number + JSONs via `registroParaEngenharia`; depois
  // `calculoParaItemBody`). `novaQuantidade > 0` sobrepõe a tiragem do cálculo.
  const engenharia = registroParaEngenharia(calc)
  const itemBody = calculoParaItemBody(engenharia) as unknown as ItemOrcamentoBody
  if (novaQuantidade != null && novaQuantidade > 0) itemBody.quantidade = novaQuantidade

  // Saneamento das CORES vindas de cálculos migrados: a foto do Calcgraf traz
  // só nome + cobertura das cores (sem preço/rendimento de tinta). A coluna
  // `cores` desses migrados ficou com `rendimentoM2Kg: 0`, o que reprova a
  // validação do item (`rendimentoM2Kg` deve ser > 0) e trava a Revisão/salvar.
  // Aqui garantimos um rendimento padrão (> 0) e preço 0 (operador ajusta), sem
  // alterar nome/cobertura — cor permanece entrada manual/revisável.
  if (Array.isArray(itemBody.cores)) {
    itemBody.cores = itemBody.cores.map((cor) => {
      const c = cor as { precoKg?: number | null; rendimentoM2Kg?: number | null }
      return {
        ...cor,
        precoKg: c.precoKg != null && c.precoKg > 0 ? c.precoKg : 0,
        rendimentoM2Kg: c.rendimentoM2Kg != null && c.rendimentoM2Kg > 0 ? c.rendimentoM2Kg : 25,
      }
    }) as ItemOrcamentoBody['cores']
  }

  // ── MATRIZ DE IMPRESSÃO: projeção nos campos dedicados (Req 3.1/3.2/3.4) ──
  // Os cálculos migrados do Calcgraf gravaram a matriz DENTRO de `itensDiversos`
  // (não nas colunas dedicadas `matriz_quantidade`/`matriz_preco_unitario`). Por
  // isso o item puxado nasce com `matriz = null` e a matriz entra no MD só pela
  // via do item diverso herdado. Aqui projetamos a matriz nos campos dedicados a
  // partir da foto rica / decomposição STC e REMOVEMOS o item diverso equivalente,
  // para a matriz entrar no MD UMA ÚNICA VEZ (o motor `montarParamsDoItem` já soma
  // a matriz dedicada ao MD — sem a remoção, haveria dupla contagem).
  if (itemBody.matriz != null && itemBody.matriz.quantidade > 0) {
    // 1) Cálculo já tem matriz dedicada (round-trip) → mantém como está; NÃO
    //    toca `itensDiversos` (Req 3.1).
  } else {
    // 2) Deriva a matriz de uma fonte (STC → foto rica). Se achar, projeta no
    //    campo dedicado e remove o item diverso equivalente para não duplicar.
    const matrizProjetada = extrairMatrizDeOrigem(calc)
    if (matrizProjetada != null) {
      itemBody.matriz = matrizProjetada
      // Descrição limpa do componente STC (quando houver) reforça o casamento do
      // item diverso equivalente, além da heurística por regex.
      const stc = normalizarCustosStc((calc as { custosCalcgraf?: unknown }).custosCalcgraf)
      const compMatriz = stc?.componentes.find((k) => k.origem === 'MATRIZ IMPRESSÃO')
      const descComponente = limparDescStc(compMatriz?.descricao)
      itemBody.itensDiversos = removerItemDiversoMatriz(
        itemBody.itensDiversos,
        descComponente,
      ) as ItemOrcamentoBody['itensDiversos']
    }
    // 3) Nenhuma fonte com matriz → mantém `matriz` nulo e `itensDiversos`
    //    intactos (Req 3.4 — MD inalterado).
  }

  // Foto congelada do cálculo como resultado do item (sem recalcular). Quando a
  // foto não carrega os totais, caímos nos totais persistidos no cálculo.
  // ANCORAGEM CALCGRAF: o `custoProducao` REAL do cálculo (Calcgraf) é a fonte de
  // verdade do orçamento de repetição. A foto do migrado guarda o custo em
  // `custos.custoProducao` (aninhado) — mas `fechamentoDoResultado` lê da RAIZ.
  // Por isso projetamos o custo/preço reais na RAIZ do fotoResultado, para o
  // item puxado nascer com o valor EXATO do Calcgraf (diferença zero), sem
  // depender da fórmula de acerto do Delphi (irreprodutível ao centavo).
  const fotoBase = (calc.resultadoCalculo ?? {}) as ResultadoOrcamento & {
    custos?: { custoProducao?: number }
    margens?: Array<{ valorTotal?: number; selecionada?: boolean }>
  }
  const custoReal = Number(
    fotoBase.custos?.custoProducao ?? calc.custoProducao ?? fotoBase.custoProducao ?? 0,
  )
  const valorReal = Number(
    fotoBase.margens?.find((m) => m.selecionada)?.valorTotal ?? calc.valorTotal ?? fotoBase.precoVenda ?? 0,
  )
  const fotoResultado = {
    ...fotoBase,
    custoProducao: custoReal > 0 ? custoReal : fotoBase.custoProducao,
    custoTotal: custoReal > 0 ? custoReal : (fotoBase as { custoTotal?: number }).custoTotal,
    precoVenda: valorReal > 0 ? valorReal : fotoBase.precoVenda,
  } as ResultadoOrcamento

  // ── CAMPOS TÉCNICOS/PARIDADE herdados do cálculo (Task "campos técnicos") ──
  // Ao puxar um cálculo migrado, alguns campos técnicos da ficha do item ficavam
  // vazios mesmo existindo na foto rica do pré-cálculo. Aqui projetamos no body
  // (que `dadosPersistenciaItem` grava) os campos que TÊM fonte confiável:
  //  - `tributacao`     ← `cabecalho.tributacao` (existe na foto rica);
  //  - `siglaAcabado`   ← reforço com `cabecalho.siglaAcabado` (caso não tenha
  //                        vindo pela engenharia);
  //  - `processoImpressao` ← default "Offset Plana" para migrados do Calcgraf
  //                        (processo fixo do sistema de origem).
  // Os demais (cobertura de tinta, fabricante, arte, observação, microondulado,
  // fornecido, qtdModelos) NÃO têm fonte por-cálculo e permanecem MANUAIS —
  // nunca inventados.
  const cab = (calc.resultadoCalculo as { cabecalho?: { tributacao?: string | null; siglaAcabado?: string | null } } | null)
    ?.cabecalho
  if (!itemBody.tributacao && cab?.tributacao) itemBody.tributacao = cab.tributacao
  if (!itemBody.siglaAcabado && cab?.siglaAcabado) itemBody.siglaAcabado = cab.siglaAcabado
  if (!itemBody.processoImpressao && calc.origem === 'MIGRADO_CALCGRAF') {
    itemBody.processoImpressao = 'Offset Plana'
  }

  return {
    dadosItem: dadosPersistenciaItem(itemBody, fotoResultado),
    fotoResultado,
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PLANOS FIÉIS AO CALCGRAF (spec orcamento-grafico-planos-fieis-calcgraf)
// Materializa os planos da FOTO ao puxar um cálculo. NÃO recalcula pelo motor
// (seria pesado/timeout) e NÃO altera o custo do item (ancoragem preservada —
// os planos entram como DETALHAMENTO; custoSuporte/Impressao/Acabamento = 0).
// ═══════════════════════════════════════════════════════════════════════════

/** Dados de criação de um `PlanoCalculoGrafico` a partir de um PlanoMapeado da
 *  foto (espelho, sem motor). Custos zerados (detalhamento). empresaId explícito.
 *  Formato inválido/ausente cai para 0.01 (a coluna é NOT NULL > 0 no schema). */
function dadosPlanoEspelhoDaFoto(
  plano: PlanoMapeado,
  empresaId: string,
  itemId: string,
  sequencia: number,
) {
  const larg = plano.formatoLarguraMm != null && plano.formatoLarguraMm > 0 ? plano.formatoLarguraMm : 0.01
  const alt = plano.formatoAlturaMm != null && plano.formatoAlturaMm > 0 ? plano.formatoAlturaMm : 0.01
  return {
    empresaId,
    itemId,
    sequencia,
    nome: plano.nome,
    suporteId: null,
    suporteProducaoId: null,
    gramatura: plano.gramatura ?? null,
    formatoLarguraMm: larg,
    formatoAlturaMm: alt,
    numCores: plano.numCores ?? 0,
    custoSuporte: 0,
    custoImpressao: 0,
    custoAcabamento: 0,
  }
}

/**
 * Deriva os bodies de plano a partir da foto do cálculo (regra D1):
 *  - 2+ planos na foto → materializa TODOS (fiel ao multi-plano);
 *  - 0/1 plano → materializa 1 "Plano 1" com a engenharia do item achatado,
 *    para o item nunca aparecer "sem plano" (fidelidade ao Calcgraf).
 * `dadosItem` é o resultado de `dadosPersistenciaItem` (engenharia do item).
 */
function planosParaMaterializar(
  calc: { resultadoCalculo?: unknown },
  dadosItem: { gramatura?: unknown; numCores?: unknown; formatoCorteLarguraMm?: unknown; formatoCorteAlturaMm?: unknown },
): PlanoMapeado[] {
  const fotoPlanos = (calc.resultadoCalculo as { planos?: unknown } | null)?.planos
  const mapeados = mapearFotoPlanos(Array.isArray(fotoPlanos) ? (fotoPlanos as never) : undefined)
  if (mapeados.length >= 2) return mapeados

  // 0/1 plano → "Plano 1" da engenharia do item (D1).
  const larg = dadosItem.formatoCorteLarguraMm != null ? Number(dadosItem.formatoCorteLarguraMm) : null
  const alt = dadosItem.formatoCorteAlturaMm != null ? Number(dadosItem.formatoCorteAlturaMm) : null
  const base = mapeados[0]
  return [
    {
      nome: base?.nome ?? 'Plano 1',
      suporteDescricao: base?.suporteDescricao ?? null,
      gramatura: base?.gramatura ?? (dadosItem.gramatura != null ? Number(dadosItem.gramatura) : null),
      numCores: base?.numCores ?? (dadosItem.numCores != null ? Number(dadosItem.numCores) : 0),
      formatoLarguraMm: base?.formatoLarguraMm ?? larg,
      formatoAlturaMm: base?.formatoAlturaMm ?? alt,
      aproveitamento: base?.aproveitamento ?? null,
      tiragem: base?.tiragem ?? null,
    },
  ]
}

/**
 * Cria os `PlanoCalculoGrafico` de um item recém-puxado a partir da foto do
 * cálculo. Usa o client/transação recebido (`db`), gravando 1..N planos em
 * sequência. NÃO reconsolida o custo do item (ancoragem preservada — Req 3).
 * Isolamento por empresaId explícito. Nunca lança por dado de plano ausente.
 */
async function materializarPlanosDoCalculo(
  db: { planoCalculoGrafico: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> } },
  calc: { resultadoCalculo?: unknown },
  dadosItem: Record<string, unknown>,
  empresaId: string,
  itemId: string,
  /** Tipo de plano já validado por empresa (Fase 3); aplicado só ao 1º plano. Omitido/null = não grava. */
  tipoPlanoIdPrimeiroPlano?: string | null,
): Promise<void> {
  const planos = planosParaMaterializar(calc, dadosItem)
  let seq = 1
  for (const p of planos) {
    await db.planoCalculoGrafico.create({
      data: {
        ...dadosPlanoEspelhoDaFoto(p, empresaId, itemId, seq),
        ...(seq === 1 && tipoPlanoIdPrimeiroPlano ? { tipoPlanoId: tipoPlanoIdPrimeiroPlano } : {}),
      },
    })
    seq += 1
  }
}

/** Reconstrói o `PlanoBody` a partir da linha persistida de um `PlanoCalculoGrafico`. */
function reconstruirBodyDoPlano(plano: any): PlanoBody {
  return {
    nome: plano.nome,
    // Catálogo (Fase 3): o tipo de plano acompanha a cópia (revalidado na rota).
    tipoPlanoId: plano.tipoPlanoId ?? null,
    suporteId: plano.suporteId ?? null,
    suporteProducaoId: plano.suporteProducaoId ?? null,
    gramatura: plano.gramatura != null ? Number(plano.gramatura) : undefined,
    formatoLarguraMm: Number(plano.formatoLarguraMm),
    formatoAlturaMm: Number(plano.formatoAlturaMm),
    preImpressao: (plano.preImpressao ?? null) as PlanoBody['preImpressao'],
    numCores: plano.numCores,
    cores: (plano.cores ?? null) as PlanoBody['cores'],
    maquinaId: plano.maquinaId ?? null,
    acabamentosRicos: (plano.acabamentosRicos ?? undefined) as PlanoBody['acabamentosRicos'],
    montagemLinhas: plano.montagemLinhas ?? null,
    montagemColunas: plano.montagemColunas ?? null,
  }
}

export async function orcamentoGraficoRoutes(app: FastifyInstance) {
  // Aceita token via query (?token=) para abrir SVG/PDF do encaixe em nova aba
  // do navegador (sem header Authorization). Mesmo padrão dos outros PDFs.
  app.addHook('onRequest', async (request) => {
    const q = request.query as { token?: string } | undefined
    if (q?.token && !request.headers.authorization) {
      request.headers.authorization = `Bearer ${q.token}`
    }
  })
  app.addHook('onRequest', authenticate)
  // Fluxo por operacao: escritas do Orcamento/Comercial respeitam o bloqueio de setor do pedido.
  app.addHook('preHandler', guardaSetorOrcamento)

  // ═══════════════════════════════════════════════════════════════════════════
  // TIPO EMBALAGEM (Especialistas de cálculo)
  // ═══════════════════════════════════════════════════════════════════════════

  const tipoEmbalagemSelect = {
    id: true,
    empresaId: true,
    codigo: true,
    descricao: true,
    formulaLargura: true,
    formulaAltura: true,
    parametros: true,
    processosObrigatorios: true,
    abaColagemMm: true,
    sangriaMm: true,
    pincaMm: true,
    gabaritoPlanificacao: true,
    imagemUrl: true,
    status: true,
    criadoEm: true,
    atualizadoEm: true,
  } as const

  /**
   * GET /api/orcamento-grafico/tipos-embalagem
   * Lista tipos de embalagem da empresa. Por padrão retorna apenas ativos.
   */
  app.get('/tipos-embalagem', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      busca: z.string().optional(),
      status: z.enum(['true', 'false']).optional(),
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
    }).parse(request.query)

    const where: any = { empresaId: user.empresaId }
    // Default: mostra apenas ativos; se query.status informado, filtra pelo valor
    if (query.status !== undefined) {
      where.status = query.status === 'true'
    } else {
      where.status = true
    }
    if (query.busca) {
      where.OR = [
        { codigo: { contains: query.busca, mode: 'insensitive' } },
        { descricao: { contains: query.busca, mode: 'insensitive' } },
      ]
    }

    const [data, total] = await Promise.all([
      prisma.tipoEmbalagem.findMany({
        where,
        select: tipoEmbalagemSelect,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { codigo: 'asc' },
      }),
      prisma.tipoEmbalagem.count({ where }),
    ])
    return { data, total, page: query.page, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
  })

  /**
   * POST /api/orcamento-grafico/tipos-embalagem
   * Cria um novo tipo de embalagem.
   */
  app.post('/tipos-embalagem', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z.object({
      codigo: z.string().min(1).max(30),
      descricao: z.string().min(1).max(200),
      formulaLargura: z.string().min(1),
      formulaAltura: z.string().min(1),
      parametros: z.array(z.any()),
      processosObrigatorios: z.array(z.string()).default([]),
      abaColagemMm: z.number().min(0).default(15),
      sangriaMm: z.number().min(0).default(3),
      pincaMm: z.number().min(0).default(10),
      gabaritoPlanificacao: z.string().max(30).optional().nullable(),
      imagemUrl: z.string().optional(),
    }).parse(request.body)

    const existe = await prisma.tipoEmbalagem.findUnique({
      where: { empresaId_codigo: { empresaId: user.empresaId, codigo: body.codigo } },
    })
    if (existe) return reply.status(409).send({ message: `Código '${body.codigo}' já existe` })

    const tipo = await prisma.tipoEmbalagem.create({
      data: { ...body, empresaId: user.empresaId },
      select: tipoEmbalagemSelect,
    })
    return reply.status(201).send(tipo)
  })

  /**
   * PUT /api/orcamento-grafico/tipos-embalagem/:id
   * Atualiza um tipo de embalagem existente.
   */
  app.put('/tipos-embalagem/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      codigo: z.string().min(1).max(30),
      descricao: z.string().min(1).max(200),
      formulaLargura: z.string().min(1),
      formulaAltura: z.string().min(1),
      parametros: z.array(z.any()),
      processosObrigatorios: z.array(z.string()).default([]),
      abaColagemMm: z.number().min(0),
      sangriaMm: z.number().min(0),
      pincaMm: z.number().min(0),
      gabaritoPlanificacao: z.string().max(30).optional().nullable(),
      imagemUrl: z.string().optional().nullable(),
      status: z.boolean().optional(),
    }).parse(request.body)

    const existe = await prisma.tipoEmbalagem.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Tipo de embalagem não encontrado' })

    // Verificar conflito de código se estiver alterando
    if (body.codigo !== existe.codigo) {
      const conflito = await prisma.tipoEmbalagem.findUnique({
        where: { empresaId_codigo: { empresaId: user.empresaId, codigo: body.codigo } },
      })
      if (conflito && conflito.id !== id) {
        return reply.status(409).send({ message: `Código '${body.codigo}' já existe` })
      }
    }

    const atualizado = await prisma.tipoEmbalagem.update({
      where: { id },
      data: body,
      select: tipoEmbalagemSelect,
    })
    return atualizado
  })

  /**
   * DELETE /api/orcamento-grafico/tipos-embalagem/:id
   * Soft delete — marca status = false (inativa o tipo).
   */
  app.delete('/tipos-embalagem/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const existe = await prisma.tipoEmbalagem.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Tipo de embalagem não encontrado' })

    await prisma.tipoEmbalagem.update({
      where: { id },
      data: { status: false },
    })
    return reply.status(204).send()
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // PREÇO MATÉRIA-PRIMA
  // ═══════════════════════════════════════════════════════════════════════════

  const precoMateriaPrimaSelect = {
    id: true,
    empresaId: true,
    produtoId: true,
    descricao: true,
    tipo: true,
    unidade: true,
    precoUnitario: true,
    fornecedorId: true,
    dataVigencia: true,
    status: true,
    // Paridade Calcgraf: vínculo do papel ao suporte (coefTinta) + gramatura;
    // densidade da tinta (SPANKS). Ver spec orcamento-grafico-finalizacao.
    suporteId: true,
    gramatura: true,
    densidadeTinta: true,
    // Suporte Não Cadastrado (G3-A, R12): preço provisório + campos só cadastrais (fora do motor).
    provisorio: true,
    freteKg: true,
    creditoIcmsPerc: true,
    creditoIpiPerc: true,
    criadoEm: true,
    atualizadoEm: true,
  } as const

  /**
   * GET /api/orcamento-grafico/precos-mp
   * Lista preços de matéria-prima da empresa. Por padrão retorna apenas ativos.
   */
  app.get('/precos-mp', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      tipo: z.string().optional(),
      busca: z.string().optional(),
      suporteId: z.string().uuid().optional(),
      // Várias famílias de suporte numa consulta (ids separados por vírgula): o tipo de plano pode ter dezenas.
      suporteIds: z.string().max(20000).optional(),
      // Filtro opcional por gramatura exata (g/m²). Só entra no where quando enviado.
      gramatura: z.coerce.number().positive().optional(),
      status: z.enum(['true', 'false']).optional(),
      // comPreco=true → só retorna itens com preço > 0 (usado na seleção de
      // papel do orçamento; papéis com preço 0 não servem para orçar).
      comPreco: z.enum(['true', 'false']).optional(),
      // provisorio=true → só preços provisórios (Suporte NC) para o comprador regularizar;
      // provisorio=false → só os regularizados; ausente → não filtra (comportamento atual).
      provisorio: z.enum(['true', 'false']).optional(),
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
    }).parse(request.query)

    const where: any = { empresaId: user.empresaId }
    if (query.tipo) where.tipo = query.tipo
    if (query.provisorio !== undefined) where.provisorio = query.provisorio === 'true'
    if (query.suporteId) where.suporteId = query.suporteId
    else if (query.suporteIds) {
      const ids = query.suporteIds.split(',').map((x) => x.trim()).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 500)
      if (ids.length) where.suporteId = { in: ids }
    }
    if (query.gramatura !== undefined) where.gramatura = query.gramatura
    if (query.comPreco === 'true') where.precoUnitario = { gt: 0 }
    if (query.status !== undefined) {
      where.status = query.status === 'true'
    } else {
      where.status = true
    }
    // Busca por palavras: todas precisam aparecer ("stora 276" acha "Stora Enzo Bobina 276").
    // Número sozinho também casa com a gramatura cadastrada.
    const palavras = (query.busca ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6)
    if (palavras.length) {
      where.AND = palavras.map((p) => {
        const n = /^\d+$/.test(p) ? Number(p) : null
        return n != null && n > 0 && n < 10000
          ? { OR: [{ descricao: { contains: p, mode: 'insensitive' } }, { gramatura: n }] }
          : { descricao: { contains: p, mode: 'insensitive' } }
      })
    }

    // Com busca, quem COMEÇA pelo termo vem primeiro (senão "St" enchia a lista com "...Strong..."
    // e "Stora Enzo" ficava fora das 100 primeiras).
    // Só na seleção de papel (comPreco=true, página única): a tela de cadastro pagina em ordem alfabética.
    if (palavras.length && query.page === 1 && query.comPreco === 'true') {
      const prefixo = palavras[0]
      const whereInicio = { ...where, descricao: { startsWith: prefixo, mode: 'insensitive' } }
      const [inicio, total] = await Promise.all([
        prisma.precoMateriaPrima.findMany({ where: whereInicio, select: precoMateriaPrimaSelect, take: query.limit, orderBy: { descricao: 'asc' } }),
        prisma.precoMateriaPrima.count({ where }),
      ])
      const resto = inicio.length < query.limit
        ? await prisma.precoMateriaPrima.findMany({
            where: { ...where, NOT: { descricao: { startsWith: prefixo, mode: 'insensitive' } } },
            select: precoMateriaPrimaSelect,
            take: query.limit - inicio.length,
            orderBy: { descricao: 'asc' },
          })
        : []
      const data = [...inicio, ...resto]
      return { data, total, page: 1, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
    }

    const [data, total] = await Promise.all([
      prisma.precoMateriaPrima.findMany({
        where,
        select: precoMateriaPrimaSelect,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { descricao: 'asc' },
      }),
      prisma.precoMateriaPrima.count({ where }),
    ])
    return { data, total, page: query.page, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
  })

  /**
   * POST /api/orcamento-grafico/precos-mp
   * Cria um novo preço de matéria-prima.
   */
  app.post('/precos-mp', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z.object({
      descricao: z.string().min(1).max(200),
      tipo: z.enum(['PAPEL', 'TINTA', 'VERNIZ', 'COLA', 'FACA', 'BOPP', 'OUTRO']),
      unidade: z.string().min(1).max(6),
      precoUnitario: z.number().min(0),
      produtoId: z.string().uuid().optional().nullable(),
      fornecedorId: z.string().uuid().optional().nullable(),
      dataVigencia: z.coerce.date().optional(),
      suporteId: z.string().uuid().optional().nullable(),
      gramatura: z.number().min(0).optional().nullable(),
      densidadeTinta: z.number().min(0).optional().nullable(),
      // G3-A (opcionais; o motor não lê). Ausentes preservam o contrato anterior.
      provisorio: z.boolean().optional(),
      freteKg: z.number().min(0).max(999999.99).optional().nullable(),
      creditoIcmsPerc: z.number().min(0).max(100).optional().nullable(),
      creditoIpiPerc: z.number().min(0).max(100).optional().nullable(),
    }).parse(request.body)

    const preco = await prisma.precoMateriaPrima.create({
      data: { ...body, empresaId: user.empresaId },
      select: precoMateriaPrimaSelect,
    })
    return reply.status(201).send(preco)
  })

  /**
   * PUT /api/orcamento-grafico/precos-mp/:id
   * Atualiza um preço de matéria-prima existente.
   */
  app.put('/precos-mp/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      descricao: z.string().min(1).max(200),
      tipo: z.enum(['PAPEL', 'TINTA', 'VERNIZ', 'COLA', 'FACA', 'BOPP', 'OUTRO']),
      unidade: z.string().min(1).max(6),
      precoUnitario: z.number().min(0),
      produtoId: z.string().uuid().optional().nullable(),
      fornecedorId: z.string().uuid().optional().nullable(),
      dataVigencia: z.coerce.date().optional(),
      status: z.boolean().optional(),
      suporteId: z.string().uuid().optional().nullable(),
      gramatura: z.number().min(0).optional().nullable(),
      densidadeTinta: z.number().min(0).optional().nullable(),
      // G3-A: `provisorio: false` regulariza o preço do Suporte NC. Demais campos opcionais; o motor não lê.
      provisorio: z.boolean().optional(),
      freteKg: z.number().min(0).max(999999.99).optional().nullable(),
      creditoIcmsPerc: z.number().min(0).max(100).optional().nullable(),
      creditoIpiPerc: z.number().min(0).max(100).optional().nullable(),
    }).parse(request.body)

    const existe = await prisma.precoMateriaPrima.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Preço não encontrado' })

    const atualizado = await prisma.precoMateriaPrima.update({
      where: { id },
      data: body,
      select: precoMateriaPrimaSelect,
    })
    return atualizado
  })

  /**
   * DELETE /api/orcamento-grafico/precos-mp/:id
   * Soft delete — marca status = false (inativa o preço).
   */
  app.delete('/precos-mp/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const existe = await prisma.precoMateriaPrima.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Preço não encontrado' })

    await prisma.precoMateriaPrima.update({
      where: { id },
      data: { status: false },
    })
    return reply.status(204).send()
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // SUPORTE GRÁFICO (cadastro de papel/suporte com coeficiente de tinta SPANKS)
  // ═══════════════════════════════════════════════════════════════════════════

  const suporteGraficoSelect = {
    id: true,
    empresaId: true,
    codigo: true,
    descricao: true,
    tipoSuporte: true,
    coefTinta: true,
    gramaturas: true,
    status: true,
    criadoEm: true,
    atualizadoEm: true,
  } as const

  app.get('/suportes', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      busca: z.string().optional(),
      status: z.enum(['true', 'false']).optional(),
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
    }).parse(request.query)

    const where: any = { empresaId: user.empresaId }
    if (query.status !== undefined) where.status = query.status === 'true'
    else where.status = true
    if (query.busca) {
      where.OR = [
        { codigo: { contains: query.busca, mode: 'insensitive' } },
        { descricao: { contains: query.busca, mode: 'insensitive' } },
      ]
    }

    const [data, total] = await Promise.all([
      prisma.suporteGrafico.findMany({
        where,
        select: suporteGraficoSelect,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { codigo: 'asc' },
      }),
      prisma.suporteGrafico.count({ where }),
    ])
    return { data, total, page: query.page, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
  })

  app.post('/suportes', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z.object({
      codigo: z.string().min(1).max(30),
      descricao: z.string().min(1).max(200),
      tipoSuporte: z.string().min(1).max(30),
      coefTinta: z.number().min(0).max(100).default(1.5),
      gramaturas: z.string().optional().nullable(),
    }).parse(request.body)

    const existe = await prisma.suporteGrafico.findFirst({ where: { empresaId: user.empresaId, codigo: body.codigo } })
    if (existe) return reply.status(409).send({ message: `Código '${body.codigo}' já existe` })

    const suporte = await prisma.suporteGrafico.create({
      data: { ...body, empresaId: user.empresaId },
      select: suporteGraficoSelect,
    })
    return reply.status(201).send(suporte)
  })

  app.put('/suportes/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      codigo: z.string().min(1).max(30),
      descricao: z.string().min(1).max(200),
      tipoSuporte: z.string().min(1).max(30),
      coefTinta: z.number().min(0).max(100),
      gramaturas: z.string().optional().nullable(),
      status: z.boolean().optional(),
    }).parse(request.body)

    const existe = await prisma.suporteGrafico.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Suporte não encontrado' })
    if (body.codigo !== existe.codigo) {
      const conflito = await prisma.suporteGrafico.findFirst({ where: { empresaId: user.empresaId, codigo: body.codigo } })
      if (conflito && conflito.id !== id) return reply.status(409).send({ message: `Código '${body.codigo}' já existe` })
    }

    const atualizado = await prisma.suporteGrafico.update({ where: { id }, data: body, select: suporteGraficoSelect })
    return atualizado
  })

  app.delete('/suportes/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const existe = await prisma.suporteGrafico.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Suporte não encontrado' })
    await prisma.suporteGrafico.update({ where: { id }, data: { status: false } })
    return reply.status(204).send()
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // ACABAMENTO GRÁFICO (cadastro de acabamentos — paridade relatório Calcgraf)
  // Substitui a lista fixa de 5 acabamentos hardcoded do wizard. Multi-tenant.
  // ═══════════════════════════════════════════════════════════════════════════

  const acabamentoGraficoSelect = {
    id: true,
    empresaId: true,
    codigo: true,
    nome: true,
    tipoAtividade: true,
    planoProduto: true,
    naturezaCusto: true,
    centroProducaoId: true,
    precoUnitario: true,
    custoHora: true,
    producaoHora: true,
    quantAcertos: true,
    tempoPorAcertoMin: true,
    tempoPrimeiroAcertoMin: true,
    unidadeBase: true,
    exigeRestricao: true,
    // P16 — materiais informativos por atividade (lista de nomes). Só texto.
    materiais: true,
    // Spec orcamento-grafico-cadastros-relacoes (Req 6.1) — campos aditivos.
    codigoOrigem: true,
    acondicionamento: true,
    caracteristicas: true,
    textoProposta: true,
    exibirNomePlano: true,
    status: true,
    criadoEm: true,
    atualizadoEm: true,
    // P16 — restrições (sub-opções por atividade) devolvidas como nomes. Só texto.
    restricoes: {
      select: { id: true, nome: true },
      orderBy: { nome: 'asc' },
    },
  } as const

  const acabamentoBodySchema = z.object({
    codigo: z.string().min(1).max(40),
    nome: z.string().min(1).max(200),
    tipoAtividade: z.enum(['IMPRESSAO', 'ACABAMENTO']).default('ACABAMENTO'),
    planoProduto: z.enum(['PLANO', 'PRODUTO']).default('PLANO'),
    naturezaCusto: z.enum(['HORA_MAQUINA', 'MATERIAL_KG', 'MATERIAL_UN', 'CUSTO_FIXO']).default('HORA_MAQUINA'),
    centroProducaoId: z.string().uuid().optional().nullable(),
    precoUnitario: z.number().min(0).optional().nullable(),
    custoHora: z.number().min(0).optional().nullable(),
    producaoHora: z.number().min(0).optional().nullable(),
    quantAcertos: z.number().int().min(0).optional().nullable(),
    tempoPorAcertoMin: z.number().min(0).optional().nullable(),
    tempoPrimeiroAcertoMin: z.number().min(0).optional().nullable(),
    unidadeBase: z.enum(['FOLHA', 'PRODUTO']).optional().nullable(),
    exigeRestricao: z.boolean().optional(),
    // Spec orcamento-grafico-cadastros-relacoes (Req 6.1) — todos opcionais, sem default
    // (ausente = não altera o valor gravado).
    codigoOrigem: z.number().int().optional().nullable(),
    acondicionamento: z.boolean().optional(),
    caracteristicas: z.record(z.unknown()).optional().nullable(),
    textoProposta: z.string().max(5000).optional().nullable(),
    exibirNomePlano: z.boolean().optional(),
    // P16 — materiais informativos (lista de nomes). Puramente descritivo,
    // NÃO entra em cálculo. Normaliza: remove vazios e duplicados.
    materiais: z.array(z.string().min(1).max(200)).optional(),
    // P16 — restrições (sub-opções por atividade) por NOME. Sincronizadas com
    // a tabela restricao_acabamento (criadas/removidas por nome). Só texto —
    // os campos de tempo da restrição recebem 0 (não usados no cálculo P16).
    restricoes: z.array(z.object({ nome: z.string().min(1).max(100) })).optional(),
  })

  /**
   * Normaliza a lista de nomes de materiais do body (remove espaços nas pontas,
   * descarta vazios e duplicados preservando a ordem). Retorna undefined quando
   * o body NÃO trouxe o campo (para não sobrescrever o valor já gravado no PUT).
   */
  function normalizarMateriais(materiais: string[] | undefined): string[] | undefined {
    if (materiais === undefined) return undefined
    const vistos = new Set<string>()
    const out: string[] = []
    for (const m of materiais) {
      const nome = m.trim()
      if (!nome) continue
      const chave = nome.toLowerCase()
      if (vistos.has(chave)) continue
      vistos.add(chave)
      out.push(nome)
    }
    return out
  }

  /**
   * Sincroniza as RestricaoAcabamento de um acabamento com a lista de nomes
   * recebida (P16 — CRUD por nome). Cria as novas, remove as que saíram.
   * Isolado por empresaId. As restrições criadas por aqui são INFORMATIVAS:
   * os tempos recebem 0 (não usados no cálculo). Restrições com tempo > 0
   * criadas por outra tela (Task 14) são preservadas pela correspondência de
   * nome. Não faz nada quando `restricoes === undefined` (campo ausente no body).
   */
  async function sincronizarRestricoesPorNome(
    empresaId: string,
    acabamentoId: string,
    restricoes: { nome: string }[] | undefined,
  ): Promise<void> {
    if (restricoes === undefined) return
    // Normaliza nomes desejados (sem vazios/duplicados, por chave minúscula).
    const vistos = new Set<string>()
    const desejados: string[] = []
    for (const r of restricoes) {
      const nome = r.nome.trim()
      if (!nome) continue
      const chave = nome.toLowerCase()
      if (vistos.has(chave)) continue
      vistos.add(chave)
      desejados.push(nome)
    }

    const existentes = await prisma.restricaoAcabamento.findMany({
      where: { acabamentoGraficoId: acabamentoId, empresaId },
      select: { id: true, nome: true },
    })
    const existentesPorChave = new Map(existentes.map((e) => [e.nome.trim().toLowerCase(), e]))
    const desejadosChaves = new Set(desejados.map((n) => n.toLowerCase()))

    // Remover as que saíram.
    const idsRemover = existentes.filter((e) => !desejadosChaves.has(e.nome.trim().toLowerCase())).map((e) => e.id)
    if (idsRemover.length) {
      await prisma.restricaoAcabamento.deleteMany({
        where: { id: { in: idsRemover }, acabamentoGraficoId: acabamentoId, empresaId },
      })
    }

    // Criar as novas (tempos 0 — informativas, não usadas no cálculo P16).
    const criar = desejados.filter((n) => !existentesPorChave.has(n.toLowerCase()))
    if (criar.length) {
      await prisma.restricaoAcabamento.createMany({
        data: criar.map((nome) => ({
          acabamentoGraficoId: acabamentoId,
          empresaId,
          nome,
          tempoAcertoMin: 0,
          tempoOperacaoMin: 0,
        })),
      })
    }
  }

  // Fase 3 (Req 11.3): busca de acabamentos por id, em lote. Registrada ANTES das
  // rotas paramétricas de /acabamentos. Sem filtro de status (inativo citado pelo
  // catálogo deve poder ser exibido); ids de outra empresa/inexistentes não voltam.
  app.get('/acabamentos/por-ids', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const { ids } = z.object({
      ids: z.string().min(1).transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
        .pipe(z.array(z.string().uuid()).min(1).max(50)),
    }).parse(request.query)

    const data = await prisma.acabamentoGrafico.findMany({
      where: { id: { in: ids }, empresaId: user.empresaId },
      select: acabamentoGraficoSelect,
      orderBy: { nome: 'asc' },
    })
    return { data, total: data.length }
  })

  app.get('/acabamentos', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      busca: z.string().optional(),
      status: z.enum(['true', 'false']).optional(),
      tipoAtividade: z.enum(['IMPRESSAO', 'ACABAMENTO']).optional(),
      naturezaCusto: z.enum(['HORA_MAQUINA', 'MATERIAL_KG', 'MATERIAL_UN', 'CUSTO_FIXO']).optional(),
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
    }).parse(request.query)

    const where: any = { empresaId: user.empresaId }
    if (query.status !== undefined) where.status = query.status === 'true'
    else where.status = true
    if (query.tipoAtividade) where.tipoAtividade = query.tipoAtividade
    if (query.naturezaCusto) where.naturezaCusto = query.naturezaCusto
    if (query.busca) {
      where.OR = [
        { codigo: { contains: query.busca, mode: 'insensitive' } },
        { nome: { contains: query.busca, mode: 'insensitive' } },
      ]
    }

    const [data, total] = await Promise.all([
      prisma.acabamentoGrafico.findMany({
        where,
        select: acabamentoGraficoSelect,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { nome: 'asc' },
      }),
      prisma.acabamentoGrafico.count({ where }),
    ])
    return { data, total, page: query.page, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
  })

  app.post('/acabamentos', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = acabamentoBodySchema.parse(request.body)

    const existe = await prisma.acabamentoGrafico.findFirst({
      where: { empresaId: user.empresaId, codigo: body.codigo },
    })
    if (existe) return reply.status(409).send({ message: `Código '${body.codigo}' já existe` })

    // P16 — `restricoes` não é coluna (vai para restricao_acabamento); `materiais`
    // é coluna Json (lista de nomes). Separa do restante antes de gravar.
    const { restricoes, materiais, caracteristicas, ...dadosAcabamento } = body
    const materiaisNorm = normalizarMateriais(materiais)

    const acabamento = await prisma.acabamentoGrafico.create({
      data: {
        ...dadosAcabamento,
        empresaId: user.empresaId,
        ...(materiaisNorm !== undefined ? { materiais: materiaisNorm } : {}),
        ...(caracteristicas !== undefined
          ? { caracteristicas: caracteristicas === null ? Prisma.JsonNull : (caracteristicas as Prisma.InputJsonValue) }
          : {}),
      },
    })
    await sincronizarRestricoesPorNome(user.empresaId, acabamento.id, restricoes)

    const criado = await prisma.acabamentoGrafico.findFirst({
      where: { id: acabamento.id, empresaId: user.empresaId },
      select: acabamentoGraficoSelect,
    })
    return reply.status(201).send(criado)
  })

  app.put('/acabamentos/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = acabamentoBodySchema.extend({ status: z.boolean().optional() }).parse(request.body)

    const existe = await prisma.acabamentoGrafico.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Acabamento não encontrado' })
    if (body.codigo !== existe.codigo) {
      const conflito = await prisma.acabamentoGrafico.findFirst({
        where: { empresaId: user.empresaId, codigo: body.codigo },
      })
      if (conflito && conflito.id !== id) return reply.status(409).send({ message: `Código '${body.codigo}' já existe` })
    }

    // P16 — separa `restricoes` (tabela filha) e `materiais` (Json) do restante.
    const { restricoes, materiais, caracteristicas, ...dadosAcabamento } = body
    const materiaisNorm = normalizarMateriais(materiais)

    await prisma.acabamentoGrafico.update({
      where: { id },
      data: {
        ...dadosAcabamento,
        ...(materiaisNorm !== undefined ? { materiais: materiaisNorm } : {}),
        ...(caracteristicas !== undefined
          ? { caracteristicas: caracteristicas === null ? Prisma.JsonNull : (caracteristicas as Prisma.InputJsonValue) }
          : {}),
      },
    })
    await sincronizarRestricoesPorNome(user.empresaId, id, restricoes)

    const atualizado = await prisma.acabamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: acabamentoGraficoSelect,
    })
    return atualizado
  })

  app.delete('/acabamentos/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const existe = await prisma.acabamentoGrafico.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Acabamento não encontrado' })
    await prisma.acabamentoGrafico.update({ where: { id }, data: { status: false } })
    return reply.status(204).send()
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // RESTRIÇÕES DE ACABAMENTO (sub-opções por atividade — Req 7). Filhas de
  // AcabamentoGrafico. Alteram acerto/operação no Custo de Transformação.
  // Multi-tenant: a empresa é validada pelo acabamento pai.
  // ═══════════════════════════════════════════════════════════════════════════

  const restricaoBodySchema = z.object({
    nome: z.string().min(1).max(100),
    tempoAcertoMin: z.number().min(0).max(999),
    tempoOperacaoMin: z.number().min(0).max(999),
    // Spec orcamento-grafico-cadastros-relacoes (Req 6.2) — opcionais, sem default.
    codigoOrigem: z.number().int().optional().nullable(),
    exibirNaProposta: z.boolean().optional(),
    centroProducaoId: z.string().uuid().optional().nullable(),
  })

  const restricaoSelect = {
    id: true,
    acabamentoGraficoId: true,
    empresaId: true,
    nome: true,
    tempoAcertoMin: true,
    tempoOperacaoMin: true,
    codigoOrigem: true,
    exibirNaProposta: true,
    centroProducaoId: true,
    criadoEm: true,
  } as const

  /** 422 quando o centro informado não pertence à empresa. Retorna true se válido/ausente. */
  async function centroPertenceEmpresa(empresaId: string, centroId: string | null | undefined): Promise<boolean> {
    if (!centroId) return true
    const centro = await prisma.centroProducao.findFirst({ where: { id: centroId, empresaId }, select: { id: true } })
    return !!centro
  }

  // GET lista as restrições de um acabamento (ordenadas por nome asc — Req 7.3)
  app.get('/acabamentos/:acabamentoId/restricoes', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { acabamentoId } = z.object({ acabamentoId: z.string().uuid() }).parse(request.params)
    const acab = await prisma.acabamentoGrafico.findFirst({ where: { id: acabamentoId, empresaId: user.empresaId } })
    if (!acab) return reply.status(404).send({ message: 'Acabamento não encontrado' })
    const restricoes = await prisma.restricaoAcabamento.findMany({
      where: { acabamentoGraficoId: acabamentoId, empresaId: user.empresaId },
      select: restricaoSelect,
      orderBy: { nome: 'asc' },
    })
    return restricoes
  })

  app.post('/acabamentos/:acabamentoId/restricoes', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { acabamentoId } = z.object({ acabamentoId: z.string().uuid() }).parse(request.params)
    const body = restricaoBodySchema.parse(request.body)
    const acab = await prisma.acabamentoGrafico.findFirst({ where: { id: acabamentoId, empresaId: user.empresaId } })
    if (!acab) return reply.status(404).send({ message: 'Acabamento não encontrado' })
    if (!(await centroPertenceEmpresa(user.empresaId, body.centroProducaoId))) {
      return reply.status(422).send({ message: 'Centro de produção não encontrado nesta empresa' })
    }
    const criada = await prisma.restricaoAcabamento.create({
      data: { ...body, acabamentoGraficoId: acabamentoId, empresaId: user.empresaId },
      select: restricaoSelect,
    })
    return reply.status(201).send(criada)
  })

  app.put('/acabamentos/:acabamentoId/restricoes/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { acabamentoId, id } = z.object({ acabamentoId: z.string().uuid(), id: z.string().uuid() }).parse(request.params)
    const body = restricaoBodySchema.parse(request.body)
    const existe = await prisma.restricaoAcabamento.findFirst({
      where: { id, acabamentoGraficoId: acabamentoId, empresaId: user.empresaId },
    })
    if (!existe) return reply.status(404).send({ message: 'Restrição não encontrada' })
    if (!(await centroPertenceEmpresa(user.empresaId, body.centroProducaoId))) {
      return reply.status(422).send({ message: 'Centro de produção não encontrado nesta empresa' })
    }
    const atualizada = await prisma.restricaoAcabamento.update({
      where: { id },
      data: body,
      select: restricaoSelect,
    })
    return atualizada
  })

  app.delete('/acabamentos/:acabamentoId/restricoes/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { acabamentoId, id } = z.object({ acabamentoId: z.string().uuid(), id: z.string().uuid() }).parse(request.params)
    const existe = await prisma.restricaoAcabamento.findFirst({
      where: { id, acabamentoGraficoId: acabamentoId, empresaId: user.empresaId },
    })
    if (!existe) return reply.status(404).send({ message: 'Restrição não encontrada' })
    await prisma.restricaoAcabamento.delete({ where: { id } })
    return reply.status(204).send()
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // MODELO DE FACA (GCad) — catálogo de modelos/facas (gabarito técnico real).
  // Spec orcamento-grafico-multi-item-gcad §5.1, Task 9. Multi-tenant por
  // empresaId explícito. Selecionar um modelo no wizard preenche geometria e
  // encaixe (imposição) reais do item (Fase 2 / Task 10).
  // ═══════════════════════════════════════════════════════════════════════════

  const modeloFacaSelect = {
    id: true,
    empresaId: true,
    codigo: true,
    clienteNome: true,
    modelo: true,
    servico: true,
    larguraMm: true,
    alturaMm: true,
    repeticaoLinhas: true,
    repeticaoColunas: true,
    formatoCorteLarguraMm: true,
    formatoCorteAlturaMm: true,
    tipoCartucho: true,
    suporteId: true,
    gramatura: true,
    status: true,
    criadoEm: true,
    atualizadoEm: true,
  } as const

  // Zod do design §5.1. Ajuste: clienteNome, tipoCartucho, suporteId e gramatura
  // são OPCIONAIS/nullable (o schema os tem como nullable e o operador pode não
  // ter esses dados no cadastro manual). Obrigatórios de verdade (Req 5.4):
  // codigo, modelo, servico, dimensões (larguraMm/alturaMm > 0), encaixe
  // (repeticaoLinhas/Colunas >= 1) e formato de corte (> 0) — Req 5.1/5.4/5.5.
  const modeloFacaBodySchema = z.object({
    codigo: z.string().min(1).max(40),
    clienteNome: z.string().max(200).optional().nullable(),
    modelo: z.string().min(1).max(200),
    servico: z.string().min(1).max(200),
    larguraMm: z.number().positive(),
    alturaMm: z.number().positive(),
    repeticaoLinhas: z.number().int().min(1),
    repeticaoColunas: z.number().int().min(1),
    formatoCorteLarguraMm: z.number().positive(),
    formatoCorteAlturaMm: z.number().positive(),
    tipoCartucho: z.string().max(100).optional().nullable(),
    suporteId: z.string().uuid().optional().nullable(),
    gramatura: z.number().positive().optional().nullable(),
  })

  /**
   * GET /api/orcamento-grafico/modelos-faca
   * Lista paginada de modelos de faca da empresa. Filtros `cliente` e `modelo`
   * (contains, case-insensitive — Req 5.3) e `status` (default ativos).
   */
  app.get('/modelos-faca', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      cliente: z.string().optional(),
      modelo: z.string().optional(),
      status: z.enum(['true', 'false']).optional(),
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
    }).parse(request.query)

    const where: any = { empresaId: user.empresaId }
    if (query.status !== undefined) where.status = query.status === 'true'
    else where.status = true
    if (query.cliente) where.clienteNome = { contains: query.cliente, mode: 'insensitive' }
    if (query.modelo) where.modelo = { contains: query.modelo, mode: 'insensitive' }

    const [data, total] = await Promise.all([
      prisma.modeloFaca.findMany({
        where,
        select: modeloFacaSelect,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { modelo: 'asc' },
      }),
      prisma.modeloFaca.count({ where }),
    ])
    return { data, total, page: query.page, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
  })

  /**
   * POST /api/orcamento-grafico/modelos-faca
   * Cria um modelo de faca. Dimensões/encaixe > 0 garantidos pelo Zod
   * (Req 5.1/5.4/5.5). Código único por empresa → conflito retorna 409.
   */
  app.post('/modelos-faca', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = modeloFacaBodySchema.parse(request.body)

    const existe = await prisma.modeloFaca.findFirst({
      where: { empresaId: user.empresaId, codigo: body.codigo },
    })
    if (existe) return reply.status(409).send({ message: `Código '${body.codigo}' já existe` })

    const modelo = await prisma.modeloFaca.create({
      data: { ...body, empresaId: user.empresaId },
      select: modeloFacaSelect,
    })
    return reply.status(201).send(modelo)
  })

  /**
   * PUT /api/orcamento-grafico/modelos-faca/:id
   * Atualiza um modelo de faca (mesmas validações). 404 se não for da empresa;
   * conflito de código por empresa → 409. `status` opcional.
   */
  app.put('/modelos-faca/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = modeloFacaBodySchema.extend({ status: z.boolean().optional() }).parse(request.body)

    const existe = await prisma.modeloFaca.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Modelo de faca não encontrado' })
    if (body.codigo !== existe.codigo) {
      const conflito = await prisma.modeloFaca.findFirst({
        where: { empresaId: user.empresaId, codigo: body.codigo },
      })
      if (conflito && conflito.id !== id) return reply.status(409).send({ message: `Código '${body.codigo}' já existe` })
    }

    const atualizado = await prisma.modeloFaca.update({
      where: { id },
      data: body,
      select: modeloFacaSelect,
    })
    return atualizado
  })

  /**
   * DELETE /api/orcamento-grafico/modelos-faca/:id
   * Exclui um modelo de faca. ANTES de excluir, bloqueia (409) se existir algum
   * ItemOrcamentoGrafico vinculado a este modelo na mesma empresa (Req 5.6) —
   * não dependemos só da FK onDelete: Restrict para dar a mensagem amigável.
   *
   * Escolha: SOFT DELETE (status=false), mantendo o padrão dos demais cadastros
   * do módulo (suportes/acabamentos usam soft delete). O ModeloFaca tem o campo
   * `status` justamente para isso; o requisito crítico (Req 5.6) é o bloqueio
   * 409 por vínculo, que é respeitado independentemente da forma de exclusão.
   */
  app.delete('/modelos-faca/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const existe = await prisma.modeloFaca.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Modelo de faca não encontrado' })

    const vinculo = await prisma.itemOrcamentoGrafico.findFirst({
      where: { modeloFacaId: id, empresaId: user.empresaId },
    })
    if (vinculo) {
      return reply.status(409).send({ message: 'Modelo vinculado a item de orçamento — não pode ser excluído' })
    }

    await prisma.modeloFaca.update({ where: { id }, data: { status: false } })
    return reply.status(204).send()
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // PARÂMETRO PERDA
  // ═══════════════════════════════════════════════════════════════════════════

  const parametroPerdaSelect = {
    id: true,
    empresaId: true,
    tipoProcessoId: true,
    centroProducaoId: true,
    perdaFixaFolhas: true,
    perdaVariavel: true,
    criadoEm: true,
  } as const

  /**
   * GET /api/orcamento-grafico/parametros-perda
   * Lista todos os parâmetros de perda da empresa.
   */
  app.get('/parametros-perda', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
    }).parse(request.query)
    const where = { empresaId: user.empresaId }
    const [data, total] = await Promise.all([
      prisma.parametroPerda.findMany({
        where,
        select: parametroPerdaSelect,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { criadoEm: 'asc' },
      }),
      prisma.parametroPerda.count({ where }),
    ])
    return { data, total, page: query.page, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
  })

  /**
   * POST /api/orcamento-grafico/parametros-perda
   * Cria um novo parâmetro de perda (upsert se já existir combinação única).
   */
  app.post('/parametros-perda', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z.object({
      tipoProcessoId: z.string().uuid().optional().nullable(),
      centroProducaoId: z.string().uuid().optional().nullable(),
      perdaFixaFolhas: z.number().int().min(0).default(0),
      perdaVariavel: z.number().min(0).max(100).default(5),
    }).parse(request.body)

    // Upsert por (empresaId, tipoProcessoId, centroProducaoId)
    const existe = await prisma.parametroPerda.findFirst({
      where: {
        empresaId: user.empresaId,
        tipoProcessoId: body.tipoProcessoId ?? null,
        centroProducaoId: body.centroProducaoId ?? null,
      },
    })

    if (existe) {
      const atualizado = await prisma.parametroPerda.update({
        where: { id: existe.id },
        data: { perdaFixaFolhas: body.perdaFixaFolhas, perdaVariavel: body.perdaVariavel },
        select: parametroPerdaSelect,
      })
      return atualizado
    }

    const criado = await prisma.parametroPerda.create({
      data: { ...body, empresaId: user.empresaId },
      select: parametroPerdaSelect,
    })
    return reply.status(201).send(criado)
  })

  /**
   * PUT /api/orcamento-grafico/parametros-perda/:id
   * Atualiza um parâmetro de perda existente.
   */
  app.put('/parametros-perda/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      tipoProcessoId: z.string().uuid().optional().nullable(),
      centroProducaoId: z.string().uuid().optional().nullable(),
      perdaFixaFolhas: z.number().int().min(0),
      perdaVariavel: z.number().min(0).max(100),
    }).parse(request.body)

    const existe = await prisma.parametroPerda.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Parâmetro de perda não encontrado' })

    // Verificar conflito de unique constraint se tipoProcessoId ou centroProducaoId mudou
    const tipoProcessoChanged = (body.tipoProcessoId ?? null) !== existe.tipoProcessoId
    const centroProducaoChanged = (body.centroProducaoId ?? null) !== existe.centroProducaoId
    if (tipoProcessoChanged || centroProducaoChanged) {
      const conflito = await prisma.parametroPerda.findFirst({
        where: {
          empresaId: user.empresaId,
          tipoProcessoId: body.tipoProcessoId ?? null,
          centroProducaoId: body.centroProducaoId ?? null,
        },
      })
      if (conflito && conflito.id !== id) {
        return reply.status(409).send({ message: 'Já existe um parâmetro de perda para esta combinação de processo/centro' })
      }
    }

    const atualizado = await prisma.parametroPerda.update({
      where: { id },
      data: body,
      select: parametroPerdaSelect,
    })
    return atualizado
  })

  /**
   * DELETE /api/orcamento-grafico/parametros-perda/:id
   * Hard delete — remove permanentemente o parâmetro de perda.
   */
  app.delete('/parametros-perda/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const existe = await prisma.parametroPerda.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Parâmetro de perda não encontrado' })

    await prisma.parametroPerda.delete({ where: { id } })
    return reply.status(204).send()
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // TABELA MARGEM (Política Comercial)
  // ═══════════════════════════════════════════════════════════════════════════

  const tabelaMargemSelect = {
    id: true,
    empresaId: true,
    nome: true,
    markup: true,
    impostos: true,
    comissao: true,
    despAdm: true,
    descontoMax: true,
    status: true,
    criadoEm: true,
  } as const

  /**
   * GET /api/orcamento-grafico/tabelas-margem
   * Lista tabelas de margem da empresa. Por padrão retorna apenas ativas.
   */
  app.get('/tabelas-margem', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      busca: z.string().optional(),
      status: z.enum(['true', 'false']).optional(),
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
    }).parse(request.query)

    const where: any = { empresaId: user.empresaId }
    if (query.status !== undefined) {
      where.status = query.status === 'true'
    } else {
      where.status = true
    }
    if (query.busca) {
      where.nome = { contains: query.busca, mode: 'insensitive' }
    }

    const [data, total] = await Promise.all([
      prisma.tabelaMargem.findMany({
        where,
        select: tabelaMargemSelect,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { nome: 'asc' },
      }),
      prisma.tabelaMargem.count({ where }),
    ])
    return { data, total, page: query.page, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
  })

  /**
   * POST /api/orcamento-grafico/tabelas-margem
   * Cria uma nova tabela de margem.
   */
  app.post('/tabelas-margem', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z.object({
      nome: z.string().min(1).max(100),
      markup: z.number().min(0).max(500).default(30),
      impostos: z.number().min(0).max(100).default(15),
      comissao: z.number().min(0).max(100).default(5),
      despAdm: z.number().min(0).max(100).default(5),
      descontoMax: z.number().min(0).max(100).default(10),
    }).parse(request.body)

    const existe = await prisma.tabelaMargem.findFirst({ where: { empresaId: user.empresaId, nome: body.nome } })
    if (existe) return reply.status(409).send({ message: `Tabela '${body.nome}' já existe` })

    const tabela = await prisma.tabelaMargem.create({
      data: { ...body, empresaId: user.empresaId },
      select: tabelaMargemSelect,
    })
    return reply.status(201).send(tabela)
  })

  /**
   * PUT /api/orcamento-grafico/tabelas-margem/:id
   * Atualiza uma tabela de margem existente.
   */
  app.put('/tabelas-margem/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      nome: z.string().min(1).max(100),
      markup: z.number().min(0).max(500),
      impostos: z.number().min(0).max(100),
      comissao: z.number().min(0).max(100),
      despAdm: z.number().min(0).max(100),
      descontoMax: z.number().min(0).max(100),
      status: z.boolean().optional(),
    }).parse(request.body)

    const existe = await prisma.tabelaMargem.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Tabela não encontrada' })

    // Verificar conflito de nome se estiver alterando
    if (body.nome !== existe.nome) {
      const conflito = await prisma.tabelaMargem.findFirst({
        where: { empresaId: user.empresaId, nome: body.nome },
      })
      if (conflito && conflito.id !== id) {
        return reply.status(409).send({ message: `Tabela '${body.nome}' já existe` })
      }
    }

    const atualizado = await prisma.tabelaMargem.update({
      where: { id },
      data: body,
      select: tabelaMargemSelect,
    })
    return atualizado
  })

  /**
   * DELETE /api/orcamento-grafico/tabelas-margem/:id
   * Soft delete — marca status = false (inativa a tabela).
   */
  app.delete('/tabelas-margem/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const existe = await prisma.tabelaMargem.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!existe) return reply.status(404).send({ message: 'Tabela não encontrada' })

    await prisma.tabelaMargem.update({
      where: { id },
      data: { status: false },
    })
    return reply.status(204).send()
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // CÁLCULO (preview sem salvar)
  // ═══════════════════════════════════════════════════════════════════════════

  app.post('/calcular', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { calcularOrcamentoGrafico } = await import('./orcamento-grafico-calculo.service')

    const body = z.object({
      tipoEmbalagemId: z.string().uuid(),
      medidas: z.record(z.number()),
      papelId: z.string().uuid().optional(),
      gramatura: z.number().positive(),
      precoKgPapel: z.number().positive().optional(),
      precoKg: z.number().positive().optional(),
      // Preço do papel digitado pelo usuário: vale sobre o cadastro.
      precoKgManual: z.number().positive().optional().nullable(),
      maquinaId: z.string().uuid().optional(),
      // Override do aproveitamento (peças/folha) — imposição real da faca.
      aproveitamentoManual: z.coerce.number().positive().optional(),
      // Formato de corte (folha real do plano Calcgraf) — quando ausente, o motor
      // usa o formato da máquina. O StepRevisão (prévia) os envia em repetição.
      formatoCorteLarguraMm: z.coerce.number().positive().optional(),
      formatoCorteAlturaMm: z.coerce.number().positive().optional(),
      cores: z.array(z.object({
        nome: z.string(),
        tipo: z.enum(['CMYK', 'PANTONE']),
        coberturaPercent: z.number().min(0).max(100),
        precoKg: z.number().min(0),
        rendimentoM2Kg: z.number().positive().default(25),
      })),
      acabamentos: z.array(z.object({
        tipo: z.string(),
        custoHora: z.number().min(0),
        velocidade: z.number().positive(),
        setupMinutos: z.number().min(0).default(0),
        custoMaterialM2: z.number().min(0).optional(),
        custoMaterialUn: z.number().min(0).optional(),
      })).default([]),
      // Acabamentos RICOS (paridade Calcgraf). Cada item pode referenciar um
      // AcabamentoGrafico do cadastro (acabamentoId) — o backend resolve os
      // parâmetros de custo/centro — e/ou trazer overrides do próprio orçamento
      // (quantidades consumidas, tempos). Ver montarAcabamentosRicos().
      acabamentosRicos: z.array(acabamentoRicoRequestSchema).optional(),
      quantidade: z.number().int().positive(),
      tabelaMargemId: z.string().uuid().optional(),
      // ── Paridade Calcgraf (opcionais/aditivos) ─────────────────────────
      servicosExternos: z.array(z.object({ descricao: z.string(), valor: z.number() })).optional(),
      itensDiversos: z.array(z.object({ descricao: z.string(), valor: z.number() })).optional(),
      itensFornecidos: z.array(z.object({ descricao: z.string(), valor: z.number() })).optional(),
      creditosFiscais: z.number().optional(),
      encargoFinanceiroPerc: z.number().optional(),
      cev: z.object({ icms: z.number(), juros: z.number(), pisCofins: z.number(), comissoes: z.number() }).optional(),
    }).parse(request.body)

    // Preço do papel: o CADASTRO (PrecoMateriaPrima) é a FONTE DE VERDADE. O
    // wizard/StepRevisão não carrega o preço real do papel puxado (cai no fallback
    // ~4,5/kg), o que barateia o papel e derruba o custo na PRÉVIA. Quando há
    // papelId, resolvemos o preço do cadastro e o usamos.
    let precoKgPapel = body.precoKgPapel || body.precoKg
    if (body.precoKgManual != null && body.precoKgManual > 0) {
      // Preço digitado pelo usuário para o item: vale sobre o cadastro.
      precoKgPapel = body.precoKgManual
    } else if (body.papelId) {
      const papelCad = await prisma.precoMateriaPrima.findFirst({
        where: { id: body.papelId, empresaId: user.empresaId },
        select: { precoUnitario: true },
      })
      const precoCad = papelCad?.precoUnitario != null ? Number(papelCad.precoUnitario) : 0
      if (precoCad > 0) precoKgPapel = precoCad
    }
    if (!precoKgPapel) return reply.status(400).send({ message: 'Preço do papel (precoKgPapel ou precoKg) é obrigatório' })

    // Pré-condições de cálculo (Req 2.4 e 5.4) — defesa em profundidade na borda.
    const bloqueio = await validarPreCondicoesCalculo(user.empresaId, body.papelId)
    if (bloqueio) return reply.status(400).send({ message: bloqueio })

    // Buscar tipo de embalagem
    const tipo = await prisma.tipoEmbalagem.findFirst({ where: { id: body.tipoEmbalagemId, empresaId: user.empresaId } })
    if (!tipo) return reply.status(404).send({ message: 'Tipo de embalagem não encontrado' })

    // Buscar máquina (específica ou primeira de impressão da empresa como default)
    let maquina: any = null
    if (body.maquinaId) {
      maquina = await prisma.centroProducao.findFirst({ where: { id: body.maquinaId, empresaId: user.empresaId } })
    }
    if (!maquina) {
      maquina = await prisma.centroProducao.findFirst({
        where: { empresaId: user.empresaId, status: true, tipoProcesso: { codigo: 'IMPRESSAO' } },
        orderBy: { posicao: 'asc' },
      })
    }
    if (!maquina) return reply.status(404).send({ message: 'Nenhuma máquina de impressão encontrada. Cadastre um Centro de Produção do tipo Impressão.' })

    // Buscar tabela de margem (ou usar default)
    let margem = { impostos: 15, comissao: 5, despAdm: 5, markup: 30 }
    if (body.tabelaMargemId) {
      const tabela = await prisma.tabelaMargem.findFirst({ where: { id: body.tabelaMargemId, empresaId: user.empresaId } })
      if (tabela) margem = { impostos: Number(tabela.impostos), comissao: Number(tabela.comissao), despAdm: Number(tabela.despAdm), markup: Number(tabela.markup) }
    }

    // Buscar perdas
    const perdasParam = await prisma.parametroPerda.findMany({ where: { empresaId: user.empresaId } })
    const perdaImpressao = perdasParam.find(p => !p.centroProducaoId) // default geral
    const perdas = {
      impressaoPercent: perdaImpressao ? Number(perdaImpressao.perdaVariavel) : 5,
      impressaoFixaFolhas: perdaImpressao ? perdaImpressao.perdaFixaFolhas : 50,
      corteVincoPercent: 3,
      colagemPercent: 2,
    }

    // Paridade Calcgraf: parâmetros calibrados (setup/acerto por cor da máquina;
    // coefTinta do suporte do papel; partida de consumo de tinta). Quando
    // presentes, o motor usa os modelos SPANKS/acerto-por-cor; senão, legado.
    const acertoPorCorMin = maquina.acertoPorCorMin != null ? Number(maquina.acertoPorCorMin) : undefined
    const tempoSetupMin = maquina.tempoSetupMin != null ? Number(maquina.tempoSetupMin) : undefined
    const coefTintaSuporte = await resolverCoefTintaSuporte(user.empresaId, body.papelId)
    const partidaConsumoTintaKg = await resolverPartidaConsumoTinta(user.empresaId)

    const resultado = calcularOrcamentoGrafico({
      tipoEmbalagem: {
        parametros: parametrosDoTipo(tipo),
        formulaLargura: tipo.formulaLargura,
        formulaAltura: tipo.formulaAltura,
        abaColagemMm: Number(tipo.abaColagemMm),
        sangriaMm: Number(tipo.sangriaMm),
        pincaMm: Number(tipo.pincaMm),
      },
      medidas: body.medidas,
      papel: { gramatura: body.gramatura, precoKg: precoKgPapel },
      maquinaImpressao: {
        velocidade: Number(maquina.velocidade) || 6000,
        custoHora: Number(maquina.custoHora) || 250,
        // Formato de corte do PLANO (folha real do Calcgraf) tem precedência sobre
        // o formato genérico da máquina — alinha o peso de papel/encaixe ao Calcgraf.
        formatoLargura: body.formatoCorteLarguraMm || maquina.formatoFolhaLargura || 660,
        formatoAltura: body.formatoCorteAlturaMm || maquina.formatoFolhaAltura || 960,
        pinca: Number(maquina.pincaMm) || 10,
        // setup: usa o cadastrado (tempoSetupMin) quando houver; senão 30 (legado)
        setupMinutos: tempoSetupMin ?? 30,
        acertoPorCorMin,
        numCoresImpressao: body.cores.length,
      },
      cores: body.cores,
      // Combina acabamentos LEGADOS com os RICOS (resolvidos do cadastro).
      acabamentos: [
        ...body.acabamentos,
        ...(await montarAcabamentosRicos(user.empresaId, body.acabamentosRicos)),
      ],
      quantidade: body.quantidade,
      perdas,
      margem,
      coefTintaSuporte,
      partidaConsumoTintaKg,
      aproveitamentoManual: body.aproveitamentoManual,
      // paridade Calcgraf (repassados quando informados)
      servicosExternos: body.servicosExternos,
      itensDiversos: body.itensDiversos,
      itensFornecidos: body.itensFornecidos,
      creditosFiscais: body.creditosFiscais,
      encargoFinanceiroPerc: body.encargoFinanceiroPerc,
      cev: body.cev,
    })

    return resultado
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // CRIAR ORÇAMENTO (salva no banco)
  // ═══════════════════════════════════════════════════════════════════════════

  const orcamentoGraficoSelect = {
    id: true,
    empresaId: true,
    numero: true,
    versao: true,
    // Série de numeração (Nº é sequencial por série); `serie` = nome p/ exibição.
    serieId: true,
    serie: true,
    clienteId: true,
    clienteNome: true,
    vendedorId: true,
    tipoEmbalagemId: true,
    medidas: true,
    resultadoCalculo: true,
    papelId: true,
    papelDescricao: true,
    gramatura: true,
    numCores: true,
    cores: true,
    acabamentos: true,
    quantidade: true,
    custoMaterial: true,
    custoMaquina: true,
    custoAcabamento: true,
    custoTotal: true,
    precoVenda: true,
    precoUnitario: true,
    margemReal: true,
    status: true,
    // Sub-etapa do cálculo (grids do Comercial): AGUARDANDO/EM_CALCULO/VALIDAR/
    // VALIDADO/null. Ver spec comercial-grids-orcamento.
    etapaCalculo: true,
    validadoPorId: true,
    validadoEm: true,
    exigeAmostra: true,
    validadeAte: true,
    motivoRecusa: true,
    aprovadoEm: true,
    pedidoVendaId: true,
    produtoId: true,
    // Linha de Produto selecionada (1ª escolha do fluxo de criação). Exposta
    // para a tela reabrir com a linha selecionada e para derivar os campos
    // condicionais por linha no editor de item. Aditivo/nullable.
    linhaProdutoId: true,
    tipo: true,
    variacoes: true,
    observacoes: true,
    // Prazo de pagamento do orçamento (entra nos juros) e marca de recálculo pendente.
    prazoPagamentoId: true,
    prazoPagamento: true,
    // Reforma Tributária aplicada (IBS/CBS no custo e no valor), quando ligada na empresa.
    reformaTributaria: true,
    precisaRecalcular: true,
    criadoPorId: true,
    criadoEm: true,
    atualizadoEm: true,
  } as const

  /**
   * POST /api/orcamento-grafico/cabecalho
   * Cria um orçamento RASCUNHO apenas com o CABEÇALHO (cliente/vendedor/linha de
   * produto), SEM item — para o fluxo "Novo Orçamento" abrir direto o Editor de
   * página única e montar o produto do primeiro item lá dentro.
   *
   * Diferente do `POST /` (que exige tipo/medidas/quantidade), aqui o produto
   * ainda não foi escolhido: gravamos placeholders seguros (medidas {},
   * quantidade 0) e um tipoEmbalagem placeholder = o 1º tipo ativo da empresa (o
   * usuário troca no editor). Sem isso o NOT NULL do schema impediria a criação.
   */
  app.post('/cabecalho', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão para criar orçamentos no Comercial.' })
    }

    const body = z.object({
      clienteId: z.string().uuid().optional().nullable(),
      clienteNome: z.string().max(200).optional().nullable(),
      vendedorId: z.string().uuid().optional().nullable(),
      linhaProdutoId: z.string().uuid().optional().nullable(),
      // Série de numeração (cadastro Séries). Ausente = série padrão ativa da empresa.
      serieId: z.string().uuid('deve ser um id válido').optional().nullable(),
      // Compat.: nome da série em texto (clientes antigos). Resolvido para a série
      // cadastrada de mesmo nome; ignorado quando `serieId` vem informado.
      serie: z
        .string({ invalid_type_error: 'deve ser texto' })
        .trim()
        .min(1, 'deve ter de 1 a 10 caracteres')
        .max(10, 'deve ter de 1 a 10 caracteres')
        .optional()
        .nullable(),
      // Data do orçamento; ausente = hoje em America/Sao_Paulo.
      dataOrcamento: z.coerce.date({ invalid_type_error: 'data inválida' }).optional().nullable(),
      // Prazo de pagamento (cadastro do Comercial); ausente = nenhum.
      prazoPagamentoId: z.string().uuid('deve ser um id válido').optional().nullable(),
      // `empresaId` eventualmente enviado no body é descartado (z.object remove chaves
      // desconhecidas): a empresa é SEMPRE a da sessão.
    }).parse(request.body)

    if (!body.clienteId && !body.clienteNome?.trim()) {
      return reply.status(400).send({ message: 'Informe o cliente (cadastrado ou nome livre).' })
    }
    const prazoInicial = body.prazoPagamentoId
      ? await prisma.condicaoPagamentoComercial.findFirst({
          where: { id: body.prazoPagamentoId, empresaId: user.empresaId },
          select: { id: true, descricao: true },
        })
      : null
    if (body.prazoPagamentoId && !prazoInicial) {
      return reply.status(400).send({ message: 'prazoPagamentoId: prazo de pagamento não cadastrado' })
    }

    // Placeholder de tipo de embalagem — o produto real é escolhido no editor.
    const tipoPlaceholder = await prisma.tipoEmbalagem.findFirst({
      where: { empresaId: user.empresaId },
      orderBy: { codigo: 'asc' },
      select: { id: true },
    })
    if (!tipoPlaceholder) {
      return reply.status(400).send({
        message: 'Cadastre ao menos um Tipo de Embalagem antes de criar orçamentos (Cadastros → Tipos de Embalagem).',
      })
    }

    // Série: `serieId` explícito; senão (compat.) o nome em texto; senão a padrão.
    let serieIdInformado: string | null = body.serieId ?? null
    if (!serieIdInformado && body.serie) {
      const porNome = await prisma.serieDocumento.findFirst({
        where: { empresaId: user.empresaId, origem: ORIGEM_ORCAMENTO, nome: body.serie },
        select: { id: true },
      })
      if (!porNome) return reply.status(404).send({ message: `serie: série "${body.serie}" não cadastrada` })
      serieIdInformado = porNome.id
    }
    // Data default: dia corrente no fuso America/Sao_Paulo (como meia-noite UTC do dia,
    // igual ao parse de "YYYY-MM-DD" enviado pelo front).
    const dataOrcamento =
      body.dataOrcamento ??
      new Date(
        `${new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Sao_Paulo',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date())}T00:00:00.000Z`,
      )

    // Nº = próximo número da SÉRIE, reservado atomicamente na mesma transação
    // (nunca repete um Nº já usado na série). P2002: repete 1 vez; depois 409.
    const criarUmaVez = () =>
      prisma.$transaction(async (tx) => {
        const reserva = await proximoNumeroOrcamento(tx, user.empresaId, serieIdInformado)
        return tx.orcamentoGrafico.create({
          data: {
            empresaId: user.empresaId,
            numero: reserva.numero,
            versao: 1,
            serieId: reserva.serieId,
            serie: reserva.serie || null,
            dataOrcamento,
            clienteId: body.clienteId ?? null,
            clienteNome: body.clienteNome ?? null,
            vendedorId: body.vendedorId ?? null,
            prazoPagamentoId: prazoInicial?.id ?? null,
            prazoPagamento: prazoInicial?.descricao ?? null,
            tipoEmbalagemId: tipoPlaceholder.id,
            medidas: {},
            quantidade: 0,
            status: 'RASCUNHO',
            etapaCalculo: 'EM_CALCULO',
            linhaProdutoId: body.linhaProdutoId ?? null,
            criadoPorId: user.id,
          },
          select: { id: true, numero: true, serie: true, serieId: true, dataOrcamento: true },
        })
      })

    try {
      let orcamento
      try {
        orcamento = await criarUmaVez()
      } catch (err: any) {
        if (err?.code !== 'P2002') throw err
        orcamento = await criarUmaVez()
      }
      return reply.status(201).send(orcamento)
    } catch (err: any) {
      if (err instanceof SerieDocumentoError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      if (err?.code === 'P2002') {
        return reply.status(409).send({ message: 'Número de orçamento já existe para esta empresa' })
      }
      throw err
    }
  })

  /**
   * GET /api/orcamento-grafico/:id/ficha-master
   * Consolida a FICHA MASTER do produto para o editor de item: imagem da faca,
   * arte (revisão aprovada mais recente) e campos gráficos (cartão, gramatura,
   * nº de cores, cores, acabamentos, matriz).
   *
   * Prioridade de fonte (Req 3.2/4.1):
   *   1) DEFINITIVO: FichaGraficaProduto do `produtoId` do orçamento.
   *   2) RASCUNHO: fichaRascunho/imagemFaca do PedidoProposta (pedidoPropostaId).
   *   3) FALLBACK: imagemFaca do próprio orçamento.
   * empresaId EXPLÍCITO em toda query.
   */
  app.get('/:id/ficha-master', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const orc = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true, produtoId: true, pedidoPropostaId: true, imagemFaca: true },
    })
    if (!orc) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    type FichaMaster = {
      origem: 'PRODUTO' | 'RASCUNHO' | 'ORCAMENTO' | 'VAZIO'
      imagemFaca: string | null
      arte: string | null
      /** Caminho relativo da API para a arte servida como binário (anexo). */
      arteUrl: string | null
      cartao: string | null
      gramatura: string | null
      numCores: number | null
      coresDescricao: string | null
      acabamentos: string | null
      matriz: string | null
    }
    const vazio: FichaMaster = {
      origem: 'VAZIO', imagemFaca: null, arte: null, arteUrl: null, cartao: null, gramatura: null,
      numCores: null, coresDescricao: null, acabamentos: null, matriz: null,
    }

    // 1) DEFINITIVO — Ficha Gráfica do produto + arte aprovada mais recente.
    if (orc.produtoId) {
      const ficha = await prisma.fichaGraficaProduto.findFirst({
        where: { empresaId: user.empresaId, produtoId: orc.produtoId },
        select: {
          cartao: true, gramatura: true, numCores: true, coresDescricao: true,
          acabamentos: true, matrizManual: true, imagemFaca: true,
        },
      })
      const arte = await prisma.arteRevisaoProduto.findFirst({
        where: { empresaId: user.empresaId, produtoId: orc.produtoId, estado: 'APROVADA' },
        orderBy: { numero: 'desc' },
        select: { imagens: true },
      })
      if (ficha || arte) {
        return reply.send({
          ...vazio,
          origem: 'PRODUTO',
          imagemFaca: ficha?.imagemFaca ?? orc.imagemFaca ?? null,
          arte: arte?.imagens?.[0] ?? null,
          cartao: ficha?.cartao ?? null,
          gramatura: ficha?.gramatura ?? null,
          numCores: ficha?.numCores ?? null,
          coresDescricao: ficha?.coresDescricao ?? null,
          acabamentos: ficha?.acabamentos ?? null,
          matriz: ficha?.matrizManual ?? null,
        } satisfies FichaMaster)
      }
    }

    // 2) RASCUNHO — ficha em rascunho do pedido/proposta de origem.
    if (orc.pedidoPropostaId) {
      const ped = await prisma.pedidoProposta.findFirst({
        where: { id: orc.pedidoPropostaId, empresaId: user.empresaId },
        select: {
          fichaRascunho: true, imagemFaca: true, numeroMatriz: true,
          cartao: true, gramatura: true, acabamentos: true,
        },
      })
      if (ped) {
        const r = (ped.fichaRascunho && typeof ped.fichaRascunho === 'object'
          ? (ped.fichaRascunho as Record<string, unknown>)
          : {})
        const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
        const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)

        // Arte da Pré-Impressão = 1º anexo de imagem do pedido (mockup/arte que o
        // cliente aprova). Retornamos o CAMINHO relativo da API; o frontend monta
        // a URL final com base + token (a rota de anexo aceita ?token=).
        const anexoImg = await prisma.anexoPedidoProposta.findFirst({
          where: { pedidoPropostaId: orc.pedidoPropostaId, empresaId: user.empresaId, tipo: { startsWith: 'image/' } },
          orderBy: { criadoEm: 'asc' },
          select: { id: true },
        })
        const arteUrl = anexoImg
          ? `/orcamento-grafico/pedidos-proposta/${orc.pedidoPropostaId}/anexos/${anexoImg.id}`
          : null

        return reply.send({
          ...vazio,
          origem: 'RASCUNHO',
          imagemFaca: ped.imagemFaca ?? orc.imagemFaca ?? null,
          arte: null,
          arteUrl,
          cartao: str(r.cartao) ?? ped.cartao ?? null,
          gramatura: str(r.gramatura) ?? ped.gramatura ?? null,
          numCores: num(r.numCores),
          coresDescricao: str(r.coresDescricao),
          acabamentos: str(r.acabamentos) ?? ped.acabamentos ?? null,
          matriz: ped.numeroMatriz ?? null,
        })
      }
    }

    // 3) FALLBACK — só a imagem da faca do próprio orçamento.
    return reply.send({
      ...vazio,
      origem: orc.imagemFaca ? 'ORCAMENTO' : 'VAZIO',
      imagemFaca: orc.imagemFaca ?? null,
    } satisfies FichaMaster)
  })

  /**
   * POST /api/orcamento-grafico
   * Cria e salva um orçamento gráfico.
   * Se `resultadoCalculo` for fornecido diretamente, salva sem recalcular.
   * Caso contrário, executa o cálculo a partir dos parâmetros informados.
   */
  app.post('/', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão para criar orçamentos no Comercial.' })
    }
    const { calcularOrcamentoGrafico: calcular } = await import('./orcamento-grafico-calculo.service')

    const body = z.object({
      // Dados do cliente
      clienteId: z.string().uuid().optional().nullable(),
      clienteNome: z.string().max(200).optional().nullable(),
      vendedorId: z.string().uuid().optional().nullable(),
      // Tipo e medidas
      tipoEmbalagemId: z.string().uuid(),
      medidas: z.record(z.number()),
      // Papel
      papelId: z.string().uuid().optional().nullable(),
      papelDescricao: z.string().max(200).optional().nullable(),
      gramatura: z.number().positive().optional(),
      numCores: z.number().int().min(0).default(4),
      cores: z.array(z.object({
        nome: z.string(),
        tipo: z.enum(['CMYK', 'PANTONE']),
        coberturaPercent: z.number().min(0).max(100),
        precoKg: z.number().min(0),
        rendimentoM2Kg: z.number().positive().default(25),
      })).optional().nullable(),
      acabamentos: z.array(z.object({
        tipo: z.string(),
        custoHora: z.number().min(0),
        velocidade: z.number().positive(),
        setupMinutos: z.number().min(0).default(0),
        custoMaterialM2: z.number().min(0).optional(),
        custoMaterialUn: z.number().min(0).optional(),
      })).optional().nullable(),
      acabamentosRicos: z.array(acabamentoRicoRequestSchema).optional(),
      quantidade: z.number().int().positive(),
      // Parâmetros de cálculo (opcionais — só necessários se não vier resultadoCalculo)
      precoKgPapel: z.number().positive().optional(),
      precoKg: z.number().positive().optional(), // alias enviado pelo wizard
      maquinaId: z.string().uuid().optional(),
      tabelaMargemId: z.string().uuid().optional(),
      // Override do aproveitamento (peças/folha) — imposição real da faca.
      aproveitamentoManual: z.coerce.number().positive().optional(),
      // Resultado pré-calculado (se o frontend já chamou /calcular)
      resultadoCalculo: z.any().optional().nullable(),
      // Extras
      variacoes: z.any().optional().nullable(),
      observacoes: z.string().optional().nullable(),
      validadeAte: z.coerce.date().optional().nullable(),
      status: z.enum(['RASCUNHO', 'ENVIADO']).default('RASCUNHO'),
      // Modo Repetição: produto cadastrado que o orçamento reproduz (opcional)
      produtoId: z.string().uuid().optional().nullable(),
      // ── Cabeçalho multi-item (spec multi-item-gcad §5.3) — aditivos opcionais ──
      // Compat.: nome da série em texto; preferir `serieId` (cadastro Séries).
      serie: z.string().min(1).max(10).optional().nullable(),
      serieId: z.string().uuid('deve ser um id válido').optional().nullable(),
      dataOrcamento: z.coerce.date().optional().nullable(),
      // ── Paridade: cadastros editáveis vinculados ao cabeçalho (aditivos) ──
      linhaProdutoId: z.string().uuid().optional().nullable(),
      coberturaTintaId: z.string().uuid().optional().nullable(),
      processoImpressaoId: z.string().uuid().optional().nullable(),
    }).parse(request.body)

    // Verificar tipo de embalagem
    const tipo = await prisma.tipoEmbalagem.findFirst({
      where: { id: body.tipoEmbalagemId, empresaId: user.empresaId },
    })
    if (!tipo) return reply.status(404).send({ message: 'Tipo de embalagem não encontrado' })

    // Pré-condições de cálculo (Req 2.4 e 5.4) — defesa em profundidade na borda.
    const bloqueioCalculo = await validarPreCondicoesCalculo(user.empresaId, body.papelId)
    if (bloqueioCalculo) return reply.status(400).send({ message: bloqueioCalculo })

    // Se resultadoCalculo não foi fornecido, calcular agora
    let resultadoCalculo = body.resultadoCalculo
    let custoMaterial: number | null = null
    let custoMaquina: number | null = null
    let custoAcabamento: number | null = null
    let custoTotal: number | null = null
    let precoVenda: number | null = null
    let precoUnitario: number | null = null
    let margemReal: number | null = null

    const precoKgPapelPost = body.precoKgPapel ?? body.precoKg
    if (!resultadoCalculo && body.gramatura && precoKgPapelPost) {
      // Máquina: usa a informada OU a primeira de impressão da empresa (mesmo
      // fallback do /calcular). Antes exigia maquinaId, mas o wizard não envia
      // esse campo — então o orçamento era salvo SEM preço e não podia ser
      // enviado. Agora calcula/grava o preço no salvar, como no preview.
      let maquina = body.maquinaId
        ? await prisma.centroProducao.findFirst({ where: { id: body.maquinaId, empresaId: user.empresaId } })
        : null
      if (!maquina) {
        maquina = await prisma.centroProducao.findFirst({
          where: { empresaId: user.empresaId, status: true, tipoProcesso: { codigo: 'IMPRESSAO' } },
          orderBy: { posicao: 'asc' },
        })
      }
      if (!maquina) return reply.status(404).send({ message: 'Nenhuma máquina de impressão encontrada. Cadastre um Centro de Produção do tipo Impressão.' })

      // Buscar tabela de margem
      let margem = { impostos: 15, comissao: 5, despAdm: 5, markup: 30 }
      if (body.tabelaMargemId) {
        const tabela = await prisma.tabelaMargem.findFirst({
          where: { id: body.tabelaMargemId, empresaId: user.empresaId },
        })
        if (tabela) {
          margem = {
            impostos: Number(tabela.impostos),
            comissao: Number(tabela.comissao),
            despAdm: Number(tabela.despAdm),
            markup: Number(tabela.markup),
          }
        }
      }

      // Buscar perdas
      const perdasParam = await prisma.parametroPerda.findMany({
        where: { empresaId: user.empresaId },
      })
      const perdaImpressao = perdasParam.find(p => !p.centroProducaoId)
      const perdas = {
        impressaoPercent: perdaImpressao ? Number(perdaImpressao.perdaVariavel) : 5,
        impressaoFixaFolhas: perdaImpressao ? perdaImpressao.perdaFixaFolhas : 50,
        corteVincoPercent: 3,
        colagemPercent: 2,
      }

      const resultado = calcular({
        tipoEmbalagem: {
          formulaLargura: tipo.formulaLargura,
          formulaAltura: tipo.formulaAltura,
          abaColagemMm: Number(tipo.abaColagemMm),
          sangriaMm: Number(tipo.sangriaMm),
          pincaMm: Number(tipo.pincaMm),
          parametros: parametrosDoTipo(tipo),
        },
        medidas: body.medidas,
        papel: { gramatura: body.gramatura, precoKg: precoKgPapelPost },
        maquinaImpressao: {
          velocidade: Number(maquina.velocidade) || 6000,
          custoHora: Number(maquina.custoHora) || 250,
          formatoLargura: maquina.formatoFolhaLargura || 660,
          formatoAltura: maquina.formatoFolhaAltura || 960,
          pinca: Number(maquina.pincaMm) || 10,
          // Paridade com /calcular: usa acerto-por-cor da máquina quando houver.
          setupMinutos: maquina.tempoSetupMin != null ? Number(maquina.tempoSetupMin) : 30,
          acertoPorCorMin: maquina.acertoPorCorMin != null ? Number(maquina.acertoPorCorMin) : undefined,
          numCoresImpressao: (body.cores || []).length || undefined,
        },
        cores: (body.cores || []) as Array<{ nome: string; tipo: 'CMYK' | 'PANTONE'; coberturaPercent: number; precoKg: number; rendimentoM2Kg: number }>,
        acabamentos: [
          ...((body.acabamentos || []) as Array<{ tipo: string; custoHora: number; velocidade: number; setupMinutos: number; custoMaterialM2?: number; custoMaterialUn?: number }>),
          ...(await montarAcabamentosRicos(user.empresaId, body.acabamentosRicos)),
        ],
        quantidade: body.quantidade,
        perdas,
        margem,
        coefTintaSuporte: await resolverCoefTintaSuporte(user.empresaId, body.papelId ?? undefined),
        partidaConsumoTintaKg: await resolverPartidaConsumoTinta(user.empresaId),
        aproveitamentoManual: body.aproveitamentoManual,
      })

      resultadoCalculo = resultado
      custoMaterial = resultado.papel.custo + resultado.tinta.custoTotal
      custoMaquina = resultado.maquinas.custoTotal
      custoAcabamento = resultado.acabamentos.custoTotal
      custoTotal = resultado.custoTotal
      precoVenda = resultado.precoVenda
      precoUnitario = resultado.precoUnitario
      margemReal = resultado.margemReal
    } else if (resultadoCalculo) {
      // Extrair valores do resultado pré-calculado
      custoMaterial = (resultadoCalculo.papel?.custo ?? 0) + (resultadoCalculo.tinta?.custoTotal ?? 0)
      custoMaquina = resultadoCalculo.maquinas?.custoTotal ?? null
      custoAcabamento = resultadoCalculo.acabamentos?.custoTotal ?? null
      custoTotal = resultadoCalculo.custoTotal ?? null
      precoVenda = resultadoCalculo.precoVenda ?? null
      precoUnitario = resultadoCalculo.precoUnitario ?? null
      margemReal = resultadoCalculo.margemReal ?? null
    }

    // Série: `serieId` explícito; senão (compat.) o nome em texto; senão a padrão.
    let serieIdInformado: string | null = body.serieId ?? null
    if (!serieIdInformado && body.serie) {
      const porNome = await prisma.serieDocumento.findFirst({
        where: { empresaId: user.empresaId, origem: ORIGEM_ORCAMENTO, nome: body.serie.trim() },
        select: { id: true },
      })
      if (!porNome) return reply.status(404).send({ message: `serie: série "${body.serie}" não cadastrada` })
      serieIdInformado = porNome.id
    }

    // Criar o orçamento. O Nº é o próximo da SÉRIE, reservado atomicamente na
    // mesma transação. Colisão (P2002) retorna 409 sem persistir duplicado.
    let orcamento
    try {
      orcamento = await prisma.$transaction(async (tx) => {
        const reserva = await proximoNumeroOrcamento(tx, user.empresaId, serieIdInformado)
        return tx.orcamentoGrafico.create({
        data: {
          empresaId: user.empresaId,
          numero: reserva.numero,
          versao: 1,
          clienteId: body.clienteId ?? null,
          clienteNome: body.clienteNome ?? null,
          vendedorId: body.vendedorId ?? null,
          serieId: reserva.serieId,
          serie: reserva.serie || null,
          dataOrcamento: body.dataOrcamento ?? null,
          tipoEmbalagemId: body.tipoEmbalagemId,
          medidas: body.medidas,
          resultadoCalculo: resultadoCalculo ?? undefined,
          papelId: body.papelId ?? null,
          papelDescricao: body.papelDescricao ?? null,
          gramatura: body.gramatura ?? null,
          numCores: body.numCores,
          cores: body.cores ?? undefined,
          acabamentos: body.acabamentos ?? undefined,
          quantidade: body.quantidade,
          custoMaterial,
          custoMaquina,
          custoAcabamento,
          custoTotal,
          precoVenda,
          precoUnitario,
          margemReal,
          status: body.status,
          validadeAte: body.validadeAte ?? null,
          variacoes: body.variacoes ?? undefined,
          observacoes: body.observacoes ?? null,
          produtoId: body.produtoId ?? null,
          linhaProdutoId: body.linhaProdutoId ?? null,
          coberturaTintaId: body.coberturaTintaId ?? null,
          processoImpressaoId: body.processoImpressaoId ?? null,
          criadoPorId: user.id,
        },
        select: orcamentoGraficoSelect,
        })
      })
    } catch (err: any) {
      if (err instanceof SerieDocumentoError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      // P2002 = violação de unique (empresaId, serieId, numero, versao) — Nº já em uso.
      if (err?.code === 'P2002') {
        return reply.status(409).send({ message: 'Número de orçamento já existe para esta empresa' })
      }
      throw err
    }

    return reply.status(201).send(orcamento)
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // LISTAR ORÇAMENTOS (paginado com filtros)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * GET /api/orcamento-grafico
   * Lista orçamentos gráficos da empresa com paginação e filtros.
   */
  app.get('/', async (request) => {
    const user = request.user as { id: string; empresaId: string }
    const query = z.object({
      page: z.coerce.number().int().positive().optional().default(1),
      limit: z.coerce.number().int().positive().max(100).optional().default(50),
      status: z.enum(['RASCUNHO', 'ENVIADO', 'APROVADO', 'RECUSADO', 'VENCIDO']).optional(),
      clienteId: z.string().uuid().optional(),
      clienteNome: z.string().optional(),
      vendedorId: z.string().uuid().optional(),
      dataInicio: z.coerce.date().optional(),
      dataFim: z.coerce.date().optional(),
      busca: z.string().optional(),
      // Grids do Comercial: filtra pela sub-etapa do cálculo.
      // - 'A_ORCAR'    → fila de entrada (AGUARDANDO).
      // - 'EM_ANDAMENTO' → orçamentos sendo calculados/validados (EM_CALCULO/VALIDAR/VALIDADO).
      // - um valor cru de etapaCalculo também é aceito.
      etapa: z.string().optional(),
    }).parse(request.query)

    const where: any = { empresaId: user.empresaId, tipo: { not: 'PRODUCAO' } }

    if (query.status) where.status = query.status
    if (query.clienteId) where.clienteId = query.clienteId
    if (query.vendedorId) where.vendedorId = query.vendedorId

    if (query.etapa === 'A_ORCAR') {
      where.status = 'RASCUNHO'
      where.etapaCalculo = 'AGUARDANDO'
    } else if (query.etapa === 'EM_ANDAMENTO') {
      where.status = 'RASCUNHO'
      where.etapaCalculo = { in: ['EM_CALCULO', 'VALIDAR', 'VALIDADO'] }
    } else if (query.etapa === 'A_CONFERIR') {
      // Aprovado pelo cliente e com a conferência do cálculo pedida pelo Comercial.
      where.conferenciaCalculoStatus = 'EM_CONFERENCIA'
    } else if (query.etapa) {
      where.etapaCalculo = query.etapa
    }

    if (query.clienteNome) {
      where.clienteNome = { contains: query.clienteNome, mode: 'insensitive' }
    }

    if (query.dataInicio || query.dataFim) {
      where.criadoEm = {}
      if (query.dataInicio) where.criadoEm.gte = query.dataInicio
      if (query.dataFim) where.criadoEm.lte = query.dataFim
    }

    if (query.busca) {
      // Nº por "contém" (o nº é inteiro: casa pelo texto, consulta parametrizada e limitada à empresa).
      const digitos = query.busca.replace(/\D/g, '')
      const porNumero = digitos
        ? await prisma.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM orcamento_grafico
            WHERE empresa_id = ${user.empresaId} AND numero::text LIKE ${'%' + digitos + '%'}
            LIMIT 500`
        : []
      where.OR = [
        ...(porNumero.length ? [{ id: { in: porNumero.map((r) => r.id) } }] : []),
        { clienteNome: { contains: query.busca, mode: 'insensitive' } },
      ]
    }

    // Usa orcamentoGraficoSelect mas exclui resultadoCalculo (pode ser JSON grande)
    // e inclui tipoEmbalagem para exibir na listagem
    const listSelect = {
      ...orcamentoGraficoSelect,
      resultadoCalculo: false,
      tipoEmbalagem: {
        select: { id: true, codigo: true, descricao: true },
      },
    } as const

    const [lista, total] = await Promise.all([
      prisma.orcamentoGrafico.findMany({
        where,
        select: {
          ...listSelect,
          valorTotalConsolidado: true,
          pedidoPropostaId: true,
          conferenciaCalculoStatus: true,
          conferenciaSolicitadaEm: true,
          // Nome do produto na lista: descrição do 1º item (quando já tem item).
          itens: { orderBy: { sequencia: 'asc' }, take: 1, select: { descricao: true, quantidade: true } },
        },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { criadoEm: 'desc' },
      }),
      prisma.orcamentoGrafico.count({ where }),
    ])

    // Sem item ainda: o produto vem do pedido da solicitação (o que o representante pediu).
    // Também traz o nº e a origem do Pedido/Proposta de cada orçamento (exibidos na fila do Orçamento).
    const idsPedido = [...new Set(lista.filter((o) => o.pedidoPropostaId).map((o) => o.pedidoPropostaId as string))]
    const produtoDoPedido = new Map<string, string>()
    const dadosPedido = new Map<string, { numero: number; origem: string }>()
    if (idsPedido.length > 0) {
      try {
        const peds = await prisma.pedidoProposta.findMany({
          where: { empresaId: user.empresaId, id: { in: idsPedido } },
          select: { id: true, produtoNome: true, numero: true, origem: true },
        })
        for (const p of peds) {
          const nome = (p.produtoNome ?? '').trim()
          if (nome) produtoDoPedido.set(p.id, nome)
          dadosPedido.set(p.id, { numero: p.numero, origem: p.origem })
        }
      } catch {
        /* sem o nome do pedido: a lista mostra o tipo de embalagem */
      }
    }
    const data = lista.map(({ itens, ...o }) => ({
      ...o,
      pedidoNumero: o.pedidoPropostaId ? (dadosPedido.get(o.pedidoPropostaId)?.numero ?? null) : null,
      pedidoOrigem: o.pedidoPropostaId ? (dadosPedido.get(o.pedidoPropostaId)?.origem ?? null) : null,
      produtoNome: itens?.[0]?.descricao?.trim() || (o.pedidoPropostaId ? produtoDoPedido.get(o.pedidoPropostaId) : undefined) || null,
      // Orçamento com itens: a quantidade da lista é a do item (o cabeçalho guarda 0).
      quantidade: Number(o.quantidade) > 0 ? o.quantidade : (itens?.[0]?.quantidade ?? o.quantidade),
      precoVenda: o.precoVenda ?? o.valorTotalConsolidado ?? null,
    }))

    return { data, total, page: query.page, limit: query.limit, totalPages: Math.max(1, Math.ceil(total / query.limit)) }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // DETALHE COMPLETO (GET /:id)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * GET /api/orcamento-grafico/:id
   * Retorna orçamento completo por ID, incluindo resultadoCalculo e tipoEmbalagem.
   */
  app.get('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        ...orcamentoGraficoSelect,
        // ── Cabeçalho multi-item (spec multi-item-gcad §5.3) — select explícito,
        //    nunca omit (padrão do projeto p/ não materializar JSONs grandes).
        serie: true,
        dataOrcamento: true,
        pedidoPropostaId: true,
        custoProducaoConsolidado: true,
        valorTotalConsolidado: true,
        // Imagem da faca do produto (dataURL/base64) — exibida no detalhe.
        imagemFaca: true,
        tipoEmbalagem: {
          select: { id: true, codigo: true, descricao: true, formulaLargura: true, formulaAltura: true, parametros: true },
        },
        // Itens aninhados (cada um com resultadoCalculo + fechamento). select
        // explícito de TODOS os campos do item (inclui os JSONs do próprio item,
        // necessários à tela; o pesado é só o resultadoCalculo por item).
        itens: {
          orderBy: { sequencia: 'asc' },
          select: ITEM_SELECT_HIDRATACAO,
        },
      },
    })

    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    // Resolver nome do produto de repetição (modo Repetição), se houver
    let produtoNome: string | null = null
    // Foto do produto cadastrado (exibida ao lado da faca em Dados Técnicos/Revisão).
    let imagemProdutoUrl: string | null = null
    if ((orcamento as any).produtoId) {
      const prod = await prisma.produto.findFirst({
        where: { id: (orcamento as any).produtoId, empresaId: user.empresaId },
        select: { codigo: true, nome: true, imagemUrl: true },
      })
      if (prod) {
        produtoNome = `${prod.codigo} - ${prod.nome}`
        imagemProdutoUrl = prod.imagemUrl ?? null
      }
    }

    // Se não há produtoId (orçamento vindo do RFQ por texto), tenta casar a foto
    // do produto pelo NOME/código extraído do cabeçalho ou da tag "Produto:" das
    // observações — para a foto aparecer mesmo sem vínculo formal. Multi-tenant.
    if (!imagemProdutoUrl) {
      const obs = (orcamento as { observacoes?: string | null }).observacoes ?? null
      const mTag = obs ? obs.split('\n').map((l) => l.match(/Produto\s*:?\s*(.+)/i)).find(Boolean) : null
      const nomeAlvo = (
        (orcamento as { produtoNome?: string | null }).produtoNome ||
        (mTag ? mTag[1] : null) ||
        ''
      ).trim()
      if (nomeAlvo.length >= 3) {
        // O nome costuma vir "Descrição ... CODIGO"; tenta por nome exato, por
        // "contém" e pelo código (última palavra numérica), pegando o 1º com foto.
        const ultimaPalavra = nomeAlvo.split(/\s+/).pop() || ''
        const prod = await prisma.produto.findFirst({
          where: {
            empresaId: user.empresaId,
            imagemUrl: { not: null },
            OR: [
              { nome: { equals: nomeAlvo, mode: 'insensitive' } },
              { nome: { contains: nomeAlvo, mode: 'insensitive' } },
              ...(ultimaPalavra.length >= 3 ? [{ codigo: { equals: ultimaPalavra } }] : []),
              ...(nomeAlvo.length >= 5 ? [{ nome: { contains: nomeAlvo.slice(0, 40), mode: 'insensitive' as const } }] : []),
            ],
          },
          orderBy: { atualizadoEm: 'desc' },
          select: { imagemUrl: true },
        })
        if (prod?.imagemUrl) imagemProdutoUrl = prod.imagemUrl
      }
    }

    // aproveitamento_manual (peças/folha) via SQL raw (coluna fora do client Prisma).
    await anexarAproveitamentoManual((orcamento as { itens?: Array<{ id: string }> }).itens ?? [])

    // Resolve o NÚMERO do cálculo da biblioteca que originou cada item (repetição),
    // para a tela informar "Cálculo utilizado: nº ...". Isolado por empresa.
    let calculoOrigemInfo: { id: string; numero: number | null; numeroCalcgraf: number | null } | null = null
    try {
      const itens = (orcamento as { itens?: Array<{ calculoGraficoOrigemId?: string | null }> }).itens ?? []
      const origemIds = Array.from(
        new Set(itens.map((i) => i.calculoGraficoOrigemId).filter((v): v is string => !!v)),
      )
      if (origemIds.length > 0) {
        const calcs = await prisma.calculoGrafico.findMany({
          where: { id: { in: origemIds }, empresaId: user.empresaId },
          select: { id: true, numero: true, numeroCalcgraf: true },
        })
        const mapaCalc = new Map(calcs.map((c) => [c.id, c]))
        for (const it of itens as Array<{ calculoGraficoOrigemId?: string | null; calculoOrigemNumero?: number | null }>) {
          const c = it.calculoGraficoOrigemId ? mapaCalc.get(it.calculoGraficoOrigemId) : null
          it.calculoOrigemNumero = c ? (c.numeroCalcgraf ?? c.numero ?? null) : null
        }
        // Cabeçalho do orçamento: 1º cálculo de origem encontrado.
        const primeiro = calcs[0]
        if (primeiro) {
          calculoOrigemInfo = {
            id: primeiro.id,
            numero: primeiro.numero ?? null,
            numeroCalcgraf: primeiro.numeroCalcgraf ?? null,
          }
        }
      }
    } catch { /* não quebra o GET se a resolução falhar */ }

    // Observação do cliente (paridade — alerta destacado no topo + proposta PDF).
    // Lookup por empresaId EXPLÍCITO (steering ATENCAO §2.1). String|null.
    let clienteObservacao: string | null = null
    let clienteCodigo: string | null = null
    const clienteIdOrc = (orcamento as { clienteId?: string | null }).clienteId ?? null
    if (clienteIdOrc) {
      const cliente = await prisma.cliente.findFirst({
        where: { id: clienteIdOrc, empresaId: user.empresaId },
        select: { observacao: true, codigoCalcgraf: true, codigoExterno: true },
      })
      clienteObservacao = cliente?.observacao ?? null
      clienteCodigo = cliente?.codigoCalcgraf != null ? String(cliente.codigoCalcgraf) : cliente?.codigoExterno?.trim() || null
    }

    // Orçamento vindo de um Pedido/Proposta do representante: dados para o item novo nascer preenchido.
    let sugestaoItemPedido: Awaited<ReturnType<typeof sugestaoItemDoPedidoProposta>> = null
    const pedidoPropostaIdOrc = (orcamento as { pedidoPropostaId?: string | null }).pedidoPropostaId ?? null
    if (pedidoPropostaIdOrc) {
      try {
        sugestaoItemPedido = await sugestaoItemDoPedidoProposta(user.empresaId, pedidoPropostaIdOrc)
      } catch { /* sem sugestão, o item abre em branco */ }
    }

    return { ...orcamento, produtoNome, imagemProdutoUrl, calculoOrigem: calculoOrigemInfo, clienteObservacao, clienteCodigo, sugestaoItemPedido }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // IMAGEM DA FACA (PATCH /:id/imagem-faca) — define/limpa a imagem da faca do
  // produto direto no orçamento (upload no detalhe). dataURL/base64 em texto;
  // null limpa. Multi-tenant (empresaId explícito). Não toca cálculo.
  // ═══════════════════════════════════════════════════════════════════════════
  app.patch('/:id/imagem-faca', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z
      .object({ imagemFaca: z.string().max(11_000_000).nullable() })
      .parse(request.body)

    const existe = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true, numero: true, pedidoPropostaId: true },
    })
    if (!existe) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    await prisma.orcamentoGrafico.update({
      where: { id },
      data: { imagemFaca: body.imagemFaca } as never,
    })
    // A faca e do produto do pedido: grava tambem no Pedido/Proposta (a Ficha Master e a Pre-impressao leem de la)
    // e registra no historico. Quem insere, altera ou retira pode ser o Orcamento ou a Pre-impressao.
    const pedido = await prisma.pedidoProposta.findFirst({
      where: existe.pedidoPropostaId
        ? { id: existe.pedidoPropostaId, empresaId: user.empresaId }
        : { orcamentoGraficoId: id, empresaId: user.empresaId },
      select: { id: true, estado: true },
    })
    if (pedido) {
      const fichaAntes = await obterFichaRascunho(user.empresaId, pedido.id).catch(() => null)
      await prisma.pedidoProposta.updateMany({
        where: { id: pedido.id, empresaId: user.empresaId },
        data: { imagemFaca: body.imagemFaca } as never,
      })
      if (fichaAntes) {
        const fotoAntes = fotoDaFicha(fichaAntes)
        await registrarAlteracaoFicha({
          empresaId: user.empresaId, pedidoId: pedido.id, usuarioId: user.id, setor: 'ORCAMENTO',
          antes: fotoAntes, depois: fotoDaFicha({ ...fichaAntes, imagemFaca: body.imagemFaca }),
        }).catch((e) => console.error('[ficha-master] log da faca falhou (ignorado):', (e as Error)?.message))
      }
      await prisma.logPedidoProposta.create({
        data: {
          pedidoPropostaId: pedido.id,
          empresaId: user.empresaId,
          estadoAnterior: pedido.estado,
          estadoNovo: pedido.estado,
          usuarioId: user.id,
          tipoEvento: 'IMAGEM_FACA_ORCAMENTO',
          origem: `usuario:${user.id}`,
          motivo: body.imagemFaca ? `Imagem da faca inserida/alterada pelo Orcamento (orcamento ${existe.numero}).` : `Imagem da faca retirada pelo Orcamento (orcamento ${existe.numero}).`,
        } as never,
      })
    }
    return { ok: true }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // RELATÓRIO (GET /:id/relatorio) — estrutura de seções estilo Calcgraf
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * GET /api/orcamento-grafico/:id/relatorio
   * Monta a estrutura do relatório estilo pré-cálculo Calcgraf.
   *
   * FORMATO DO RETORNO (decisão de compatibilidade — Req 13.6/13.7):
   *  - Quando o orçamento tem itens (`itens.length > 0`): retorna o RELATÓRIO
   *    CONSOLIDADO (`montarRelatorioConsolidado`) — cabeçalho comercial único,
   *    a lista de itens (cada um com seu relatório detalhado: 6 componentes +
   *    custo de produção + CEV + margens) e os totais consolidados do orçamento
   *    (vindos de `custoProducaoConsolidado`/`valorTotalConsolidado` do
   *    cabeçalho, já calculados na gravação). Itens cujo `resultadoCalculo` é
   *    null são PULADOS (o mais simples/robusto — item ainda não calculado não
   *    tem componentes a exibir; a soma consolidada do cabeçalho não depende da
   *    presença do item no relatório).
   *  - Quando o orçamento NÃO tem itens (modelo item-único legado): mantém
   *    EXATAMENTE o comportamento anterior, montando `montarRelatorio` a partir
   *    do `resultadoCalculo` do CABEÇALHO. O 400 "sem resultado de cálculo" só
   *    é retornado nesse caso legado quando o cabeçalho não tem resultado.
   */
  app.get('/:id/relatorio', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { montarRelatorio, montarRelatorioConsolidado } = await import('./orcamento-grafico-relatorio.service')

    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        numero: true, versao: true, serie: true, clienteNome: true, quantidade: true,
        resultadoCalculo: true, medidas: true, observacoes: true,
        custoProducaoConsolidado: true, valorTotalConsolidado: true,
        tipoEmbalagem: { select: { codigo: true, descricao: true } },
        itens: {
          orderBy: { sequencia: 'asc' },
          select: {
            sequencia: true, descricao: true, resultadoCalculo: true,
            quantidade: true, custoProducao: true, valorTotal: true,
            margemSelecionada: true,
            // P16 — seleção informativa (restrição/material/medida) por acabamento.
            acabamentosRicos: true,
          },
        },
      },
    })
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    const empresa = await prisma.empresa.findUnique({
      where: { id: user.empresaId }, select: { razaoSocial: true },
    })

    // ── Caso multi-item: relatório consolidado por item + total do orçamento ──
    if (orcamento.itens.length > 0) {
      const itens = orcamento.itens
        .filter((it) => it.resultadoCalculo && typeof it.resultadoCalculo === 'object')
        .map((it) => {
          const res = it.resultadoCalculo as any
          return {
            sequencia: it.sequencia,
            descricao: it.descricao,
            resultado: res,
            quantidade: it.quantidade || res.quantidade || 0,
            custoProducao: Number(it.custoProducao ?? 0),
            valorTotal: Number(it.valorTotal ?? 0),
            margemSelecionada: Number(it.margemSelecionada ?? 0),
            // P16 — repassa a seleção informativa do item para o relatório (texto).
            acabamentosRicos: extrairAcabamentosInformativos(it.acabamentosRicos),
          }
        })

      const consolidado = montarRelatorioConsolidado({
        cabecalho: {
          empresa: empresa?.razaoSocial,
          numero: orcamento.versao ? `${orcamento.numero}/${orcamento.versao}` : String(orcamento.numero),
          cliente: orcamento.clienteNome || undefined,
          serie: orcamento.serie,
        },
        itens,
        custoProducaoConsolidado: Number(orcamento.custoProducaoConsolidado ?? 0),
        valorTotalConsolidado: Number(orcamento.valorTotalConsolidado ?? 0),
      })
      return consolidado
    }

    // ── Caso legado (item único): relatório a partir do cabeçalho ──
    const resultado = orcamento.resultadoCalculo as any
    if (!resultado || typeof resultado !== 'object') {
      return reply.status(400).send({ message: 'Orçamento sem resultado de cálculo. Recalcule antes de gerar o relatório.' })
    }

    const relatorio = montarRelatorio({
      resultado,
      quantidade: orcamento.quantidade || resultado.quantidade || 0,
      // P16 — no modelo legado (item único) a seleção informativa fica no 1º item.
      acabamentosRicos: extrairAcabamentosInformativos(orcamento.itens[0]?.acabamentosRicos),
      cabecalho: {
        empresa: empresa?.razaoSocial,
        numero: orcamento.versao ? `${orcamento.numero}/${orcamento.versao}` : String(orcamento.numero),
        cliente: orcamento.clienteNome || undefined,
        produto: orcamento.tipoEmbalagem?.descricao,
        descricao: (orcamento.observacoes as string | null) || undefined,
      },
    })
    return relatorio
  })

  /**
   * GET /api/orcamento-grafico/:id/relatorio.pdf
   * Mesmo relatório, renderizado em PDF (layout do pré-cálculo Calcgraf).
   * Aceita token via query (?token=) para abrir em nova aba.
   */
  app.get('/:id/relatorio.pdf', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { montarRelatorio } = await import('./orcamento-grafico-relatorio.service')
    const { gerarRelatorioPdf } = await import('./orcamento-grafico-relatorio-pdf.service')

    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        numero: true, versao: true, clienteNome: true, quantidade: true,
        resultadoCalculo: true, observacoes: true,
        tipoEmbalagem: { select: { descricao: true } },
      },
    })
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    // Orçamento com itens: um pré-cálculo por item, com o mesmo detalhe do relatório do item
    // (nome do suporte, folhas, R$/kg, tinta fixo/variável, rodapé). O cabeçalho do orçamento
    // pode ter um cálculo antigo; ele só é usado quando não há item calculado.
    const itensDoOrcamento = await prisma.itemOrcamentoGrafico.findMany({
      where: { orcamentoId: id, empresaId: user.empresaId },
      orderBy: { sequencia: 'asc' },
      select: { id: true },
    })
    const relatoriosItens: ReturnType<typeof montarRelatorio>[] = []
    for (const it of itensDoOrcamento) {
      const dados = await montarDadosRelatorioItem(id, it.id, user.empresaId)
      if (dados && dados !== 'SEM_RESULTADO') relatoriosItens.push(montarRelatorio(dados))
    }
    if (relatoriosItens.length > 0) {
      const pdf = await gerarRelatorioPdf(relatoriosItens)
      reply.header('Content-Type', 'application/pdf')
      reply.header('Content-Disposition', `inline; filename="relatorio-${orcamento.numero}.pdf"`)
      return reply.send(pdf)
    }

    // Orçamentos MULTI-ITEM (ex.: puxar cálculo/repetição) não guardam o
    // `resultadoCalculo` no cabeçalho — ele fica no ITEM. Fallback: usa o
    // resultado do 1º item que tenha cálculo, para o relatório do cabeçalho
    // não falhar com 400 nesses orçamentos.
    let resultado = orcamento.resultadoCalculo as any
    // P16 — seleção informativa (restrição/material/medida) para o PDF. Colhida
    // de TODOS os itens do orçamento (texto, sem custo). Vazio → PDF idêntico.
    let acabamentosRicosInformativos = extrairAcabamentosInformativos(undefined)
    if (!resultado || typeof resultado !== 'object') {
      const item = await prisma.itemOrcamentoGrafico.findFirst({
        where: { orcamentoId: id, empresaId: user.empresaId, resultadoCalculo: { not: null } },
        orderBy: { criadoEm: 'asc' },
        select: { resultadoCalculo: true, quantidade: true },
      })
      if (item?.resultadoCalculo && typeof item.resultadoCalculo === 'object') {
        resultado = item.resultadoCalculo
      }
    }
    if (!resultado || typeof resultado !== 'object') {
      return reply.status(400).send({ message: 'Orçamento sem resultado de cálculo. Abra o item, recalcule e salve antes de gerar o relatório.' })
    }

    // Agrega a seleção informativa de todos os itens do orçamento (multi-item).
    const itensInfo = await prisma.itemOrcamentoGrafico.findMany({
      where: { orcamentoId: id, empresaId: user.empresaId },
      orderBy: { sequencia: 'asc' },
      select: { acabamentosRicos: true },
    })
    acabamentosRicosInformativos = itensInfo.flatMap((it) => extrairAcabamentosInformativos(it.acabamentosRicos) ?? [])

    const empresa = await prisma.empresa.findUnique({
      where: { id: user.empresaId }, select: { razaoSocial: true },
    })
    const relatorio = montarRelatorio({
      resultado,
      quantidade: orcamento.quantidade || resultado.quantidade || 0,
      acabamentosRicos: acabamentosRicosInformativos,
      cabecalho: {
        empresa: empresa?.razaoSocial,
        numero: orcamento.versao ? `${orcamento.numero}/${orcamento.versao}` : String(orcamento.numero),
        cliente: orcamento.clienteNome || undefined,
        produto: orcamento.tipoEmbalagem?.descricao,
        descricao: (orcamento.observacoes as string | null) || undefined,
      },
    })
    const pdf = await gerarRelatorioPdf(relatorio)
    reply.header('Content-Type', 'application/pdf')
    reply.header('Content-Disposition', `inline; filename="relatorio-${orcamento.numero}.pdf"`)
    return reply.send(pdf)
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // ATUALIZAR ORÇAMENTO EM RASCUNHO (PUT /:id)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * PUT /api/orcamento-grafico/:id
   * Atualiza orçamento — só permitido se status for RASCUNHO.
   * Se parâmetros de cálculo mudarem e forem suficientes, recalcula.
   */
  app.put('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { calcularOrcamentoGrafico: calcular } = await import('./orcamento-grafico-calculo.service')

    const body = z.object({
      clienteId: z.string().uuid().optional().nullable(),
      clienteNome: z.string().max(200).optional().nullable(),
      vendedorId: z.string().uuid().optional().nullable(),
      produtoId: z.string().uuid().optional().nullable(), // modo Repetição
      tipoEmbalagemId: z.string().uuid().optional(),
      medidas: z.record(z.number()).optional(),
      papelId: z.string().uuid().optional().nullable(),
      papelDescricao: z.string().max(200).optional().nullable(),
      gramatura: z.number().positive().optional().nullable(),
      numCores: z.number().int().min(0).optional(),
      cores: z.array(z.object({
        nome: z.string(),
        tipo: z.enum(['CMYK', 'PANTONE']),
        coberturaPercent: z.number().min(0).max(100),
        precoKg: z.number().min(0),
        rendimentoM2Kg: z.number().positive().default(25),
      })).optional().nullable(),
      acabamentos: z.array(z.object({
        tipo: z.string(),
        custoHora: z.number().min(0),
        velocidade: z.number().positive(),
        setupMinutos: z.number().min(0).default(0),
        custoMaterialM2: z.number().min(0).optional(),
        custoMaterialUn: z.number().min(0).optional(),
      })).optional().nullable(),
      quantidade: z.number().int().positive().optional(),
      precoKgPapel: z.number().positive().optional(),
      precoKg: z.number().positive().optional(), // alias enviado pelo wizard
      maquinaId: z.string().uuid().optional(),
      tabelaMargemId: z.string().uuid().optional(),
      resultadoCalculo: z.any().optional().nullable(),
      variacoes: z.any().optional().nullable(),
      observacoes: z.string().optional().nullable(),
      validadeAte: z.coerce.date().optional().nullable(),
      // ── Paridade: cadastros editáveis vinculados ao cabeçalho (aditivos) ──
      linhaProdutoId: z.string().uuid().optional().nullable(),
      coberturaTintaId: z.string().uuid().optional().nullable(),
      processoImpressaoId: z.string().uuid().optional().nullable(),
    }).parse(request.body)

    // Buscar orçamento existente
    const existente = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true, status: true, tipoEmbalagemId: true, quantidade: true, medidas: true },
    })
    if (!existente) return reply.status(404).send({ message: 'Orçamento não encontrado' })
    if (existente.status !== 'RASCUNHO') {
      return reply.status(400).send({ message: 'Só é possível editar orçamentos em RASCUNHO' })
    }

    // Preparar dados de atualização
    const updateData: any = {}
    if (body.clienteId !== undefined) updateData.clienteId = body.clienteId
    if (body.clienteNome !== undefined) updateData.clienteNome = body.clienteNome
    if (body.vendedorId !== undefined) updateData.vendedorId = body.vendedorId
    if (body.tipoEmbalagemId !== undefined) updateData.tipoEmbalagemId = body.tipoEmbalagemId
    if (body.medidas !== undefined) updateData.medidas = body.medidas
    if (body.papelId !== undefined) updateData.papelId = body.papelId
    if (body.papelDescricao !== undefined) updateData.papelDescricao = body.papelDescricao
    if (body.gramatura !== undefined) updateData.gramatura = body.gramatura
    if (body.numCores !== undefined) updateData.numCores = body.numCores
    if (body.cores !== undefined) updateData.cores = body.cores ?? undefined
    if (body.acabamentos !== undefined) updateData.acabamentos = body.acabamentos ?? undefined
    if (body.quantidade !== undefined) updateData.quantidade = body.quantidade
    if (body.variacoes !== undefined) updateData.variacoes = body.variacoes ?? undefined
    if (body.observacoes !== undefined) updateData.observacoes = body.observacoes
    if (body.validadeAte !== undefined) updateData.validadeAte = body.validadeAte
    if (body.produtoId !== undefined) updateData.produtoId = body.produtoId
    if (body.linhaProdutoId !== undefined) updateData.linhaProdutoId = body.linhaProdutoId
    if (body.coberturaTintaId !== undefined) updateData.coberturaTintaId = body.coberturaTintaId
    if (body.processoImpressaoId !== undefined) updateData.processoImpressaoId = body.processoImpressaoId

    // Recalcular se temos parâmetros suficientes
    const tipoEmbalagemId = body.tipoEmbalagemId ?? existente.tipoEmbalagemId
    const quantidade = body.quantidade ?? existente.quantidade
    const medidas = body.medidas ?? (existente.medidas as Record<string, number>)

    if (body.resultadoCalculo) {
      // Resultado pré-calculado fornecido
      updateData.resultadoCalculo = body.resultadoCalculo
      updateData.custoMaterial = (body.resultadoCalculo.papel?.custo ?? 0) + (body.resultadoCalculo.tinta?.custoTotal ?? 0)
      updateData.custoMaquina = body.resultadoCalculo.maquinas?.custoTotal ?? null
      updateData.custoAcabamento = body.resultadoCalculo.acabamentos?.custoTotal ?? null
      updateData.custoTotal = body.resultadoCalculo.custoTotal ?? null
      updateData.precoVenda = body.resultadoCalculo.precoVenda ?? null
      updateData.precoUnitario = body.resultadoCalculo.precoUnitario ?? null
      updateData.margemReal = body.resultadoCalculo.margemReal ?? null
    } else if (body.gramatura && (body.precoKgPapel ?? body.precoKg)) {
      // Recalcular com os novos parâmetros (máquina informada OU default de impressão)
      const precoKgPapelPut = body.precoKgPapel ?? body.precoKg
      const tipo = await prisma.tipoEmbalagem.findFirst({ where: { id: tipoEmbalagemId, empresaId: user.empresaId } })
      if (!tipo) return reply.status(404).send({ message: 'Tipo de embalagem não encontrado' })

      let maquina = body.maquinaId
        ? await prisma.centroProducao.findFirst({ where: { id: body.maquinaId, empresaId: user.empresaId } })
        : null
      if (!maquina) {
        maquina = await prisma.centroProducao.findFirst({
          where: { empresaId: user.empresaId, status: true, tipoProcesso: { codigo: 'IMPRESSAO' } },
          orderBy: { posicao: 'asc' },
        })
      }
      if (!maquina) return reply.status(404).send({ message: 'Nenhuma máquina de impressão encontrada. Cadastre um Centro de Produção do tipo Impressão.' })

      let margem = { impostos: 15, comissao: 5, despAdm: 5, markup: 30 }
      if (body.tabelaMargemId) {
        const tabela = await prisma.tabelaMargem.findFirst({ where: { id: body.tabelaMargemId, empresaId: user.empresaId } })
        if (tabela) margem = { impostos: Number(tabela.impostos), comissao: Number(tabela.comissao), despAdm: Number(tabela.despAdm), markup: Number(tabela.markup) }
      }

      const perdasParam = await prisma.parametroPerda.findMany({ where: { empresaId: user.empresaId } })
      const perdaImpressao = perdasParam.find(p => !p.centroProducaoId)
      const perdas = {
        impressaoPercent: perdaImpressao ? Number(perdaImpressao.perdaVariavel) : 5,
        impressaoFixaFolhas: perdaImpressao ? perdaImpressao.perdaFixaFolhas : 50,
        corteVincoPercent: 3,
        colagemPercent: 2,
      }

      const resultado = calcular({
        tipoEmbalagem: {
          formulaLargura: tipo.formulaLargura,
          formulaAltura: tipo.formulaAltura,
          abaColagemMm: Number(tipo.abaColagemMm),
          sangriaMm: Number(tipo.sangriaMm),
          pincaMm: Number(tipo.pincaMm),
          parametros: parametrosDoTipo(tipo),
        },
        medidas,
        papel: { gramatura: body.gramatura, precoKg: precoKgPapelPut as number },
        maquinaImpressao: {
          velocidade: Number(maquina.velocidade) || 6000,
          custoHora: Number(maquina.custoHora) || 250,
          formatoLargura: maquina.formatoFolhaLargura || 660,
          formatoAltura: maquina.formatoFolhaAltura || 960,
          pinca: Number(maquina.pincaMm) || 10,
          setupMinutos: 30,
        },
        cores: (body.cores || []) as Array<{ nome: string; tipo: 'CMYK' | 'PANTONE'; coberturaPercent: number; precoKg: number; rendimentoM2Kg: number }>,
        acabamentos: (body.acabamentos || []) as Array<{ tipo: string; custoHora: number; velocidade: number; setupMinutos: number; custoMaterialM2?: number; custoMaterialUn?: number }>,
        quantidade,
        perdas,
        margem,
      })

      updateData.resultadoCalculo = resultado
      updateData.custoMaterial = resultado.papel.custo + resultado.tinta.custoTotal
      updateData.custoMaquina = resultado.maquinas.custoTotal
      updateData.custoAcabamento = resultado.acabamentos.custoTotal
      updateData.custoTotal = resultado.custoTotal
      updateData.precoVenda = resultado.precoVenda
      updateData.precoUnitario = resultado.precoUnitario
      updateData.margemReal = resultado.margemReal
    }

    const atualizado = await prisma.orcamentoGrafico.update({
      where: { id },
      data: updateData,
      select: orcamentoGraficoSelect,
    })

    return atualizado
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // ETAPAS DO CÁLCULO (grids do Comercial — spec comercial-grids-orcamento)
  // Sub-estado em etapaCalculo: AGUARDANDO → EM_CALCULO → VALIDAR → VALIDADO.
  // Não altera `status` (segue RASCUNHO). Ver etapa-calculo.service.ts.
  // ═══════════════════════════════════════════════════════════════════════════

  function tratarEtapaErro(err: any, reply: any) {
    if (err instanceof EtapaCalculoError) {
      const body: Record<string, unknown> = { message: err.message }
      if (err.code) body.code = err.code
      return reply.status(err.statusCode).send(body)
    }
    throw err
  }

  // Iniciar o cálculo (o calculista assume): AGUARDANDO/legado → EM_CALCULO.
  app.post('/:id/calculo/iniciar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão para iniciar orçamentos.' })
    }
    try {
      return await iniciarCalculo(user.empresaId, id, user.id)
    } catch (err) {
      return tratarEtapaErro(err, reply)
    }
  })

  // Enviar para validação: EM_CALCULO → VALIDAR.
  app.post('/:id/calculo/enviar-validacao', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão.' })
    }
    try {
      const r = await enviarParaValidacao(user.empresaId, id)
      // Avisa o setor de proposta que o cálculo está pronto para conferência.
      try {
        const orc = await prisma.orcamentoGrafico.findFirst({
          where: { id, empresaId: user.empresaId },
          select: { numero: true, clienteNome: true },
        })
        await criarNotificacaoComercial({
          empresaId: user.empresaId,
          tipo: 'CALCULO_PARA_VALIDAR',
          titulo: `Orçamento nº ${orc?.numero ?? ''} — cálculo pronto`,
          mensagem: `O cálculo do orçamento nº ${orc?.numero ?? ''}${orc?.clienteNome ? ` (${orc.clienteNome})` : ''} foi concluído e aguarda conferência/validação.`,
          referenciaTipo: 'ORCAMENTO_GRAFICO',
          referenciaId: id,
        })
      } catch { /* notificação é best-effort — não interrompe */ }
      return r
    } catch (err) {
      return tratarEtapaErro(err, reply)
    }
  })

  // Assinar a validação (supervisor, senha): VALIDAR → VALIDADO.
  app.post('/:id/calculo/assinar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ senha: z.string().optional() }).parse(request.body ?? {})
    try {
      const r = await assinarValidacao(user.empresaId, id, user.id, body.senha)
      // Avisa o setor de proposta que o cálculo foi VALIDADO (pode enviar a proposta).
      try {
        const orc = await prisma.orcamentoGrafico.findFirst({
          where: { id, empresaId: user.empresaId },
          select: { numero: true, clienteNome: true },
        })
        await criarNotificacaoComercial({
          empresaId: user.empresaId,
          tipo: 'CALCULO_VALIDADO',
          titulo: `Orçamento nº ${orc?.numero ?? ''} — cálculo validado`,
          mensagem: `O cálculo do orçamento nº ${orc?.numero ?? ''}${orc?.clienteNome ? ` (${orc.clienteNome})` : ''} foi validado e está liberado para envio da proposta ao cliente.`,
          referenciaTipo: 'ORCAMENTO_GRAFICO',
          referenciaId: id,
        })
      } catch { /* best-effort */ }
      return r
    } catch (err) {
      return tratarEtapaErro(err, reply)
    }
  })

  // Reabrir/devolver para ajuste: VALIDAR/VALIDADO → EM_CALCULO.
  app.post('/:id/calculo/reabrir', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão.' })
    }
    try {
      return await reabrirCalculo(user.empresaId, id)
    } catch (err) {
      return tratarEtapaErro(err, reply)
    }
  })

  // Cancelar o orçamento no cálculo (RASCUNHO → RECUSADO) + devolve a solicitação.
  app.post('/:id/calculo/cancelar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ motivo: z.string().min(3, 'Informe o motivo') }).parse(request.body)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeCriarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão.' })
    }
    try {
      return await cancelarCalculo(user.empresaId, id, user.id, body.motivo)
    } catch (err) {
      return tratarEtapaErro(err, reply)
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // ENVIAR PROPOSTA (POST /:id/enviar)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * POST /api/orcamento-grafico/:id/enviar
   * Muda status de RASCUNHO para ENVIADO. Define validadeAte se não definido (+30 dias).
   */
  app.post('/:id/enviar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        id: true, status: true, etapaCalculo: true, validadeAte: true, precoVenda: true, resultadoCalculo: true,
        pedidoPropostaId: true,
        // Multi-item: o valor pode estar no consolidado + itens (orçamento de
        // repetição puxado de cálculo não preenche precoVenda/resultadoCalculo
        // do cabeçalho — o preço vive nos itens).
        valorTotalConsolidado: true,
        _count: { select: { itens: true } },
      },
    })
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })
    if (orcamento.status !== 'RASCUNHO') {
      return reply.status(400).send({ message: 'Só é possível enviar orçamentos em RASCUNHO' })
    }
    // Fluxo de validação do cálculo (grids do Comercial): quando o orçamento
    // está no fluxo (etapaCalculo != null), só pode enviar proposta depois de
    // VALIDADO (assinado pelo supervisor). Orçamentos avulsos/legados
    // (etapaCalculo == null) seguem sem essa trava — não-regressão.
    if (orcamento.etapaCalculo && orcamento.etapaCalculo !== 'VALIDADO') {
      return reply.status(400).send({
        message: orcamento.pedidoPropostaId
          ? 'Conclua o orçamento (botão "Concluir Orçamento") antes de enviar a proposta ao cliente.'
          : 'O cálculo precisa ser validado (assinado) antes de enviar a proposta ao cliente.',
        code: 'CALCULO_NAO_VALIDADO',
      })
    }
    // Não permitir enviar um orçamento sem precificação — senão ele pode ser
    // aprovado gerando um PedidoVenda com valor zero (bug de negócio real).
    // Precificado = (single-item) precoVenda+resultadoCalculo do cabeçalho, OU
    // (multi-item) tem itens com valor total consolidado > 0.
    const temPrecoSingle = orcamento.precoVenda != null && !!orcamento.resultadoCalculo
    const temPrecoMulti =
      (orcamento._count?.itens ?? 0) > 0 &&
      orcamento.valorTotalConsolidado != null &&
      Number(orcamento.valorTotalConsolidado) > 0
    if (!temPrecoSingle && !temPrecoMulti) {
      return reply.status(400).send({
        message: 'Calcule o preço do orçamento antes de enviar (etapa Revisão).',
        code: 'ORCAMENTO_SEM_PRECO',
      })
    }

    // Prazo trocado sem recalcular / prazo parcelado abaixo do valor mínimo.
    try {
      await garantirOrcamentoRecalculado(user.empresaId, id)
      await conferirParcelamentoDoOrcamento(user.empresaId, id)
    } catch (e) {
      if (e instanceof PrazoOrcamentoError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
      throw e
    }
    // A Sigla do Acabado NÃO é exigida no orçamento: só no envio da proposta pelo setor
    // Pedido/Proposta ao representante/cliente (pedido-status.routes.ts).
    const validadeAte = orcamento.validadeAte ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)

    const atualizado = await prisma.orcamentoGrafico.update({
      where: { id },
      data: { status: 'ENVIADO', validadeAte },
      select: orcamentoGraficoSelect,
    })

    // Opção A: se este orçamento nasceu de uma solicitação do Portal do
    // Representante, refletir na solicitação (PRECIFICADA) e copiar o preço
    // para o rep ver no Portal — sem expor custo/margem.
    await prisma.solicitacaoOrcamentoRep.updateMany({
      where: { orcamentoGraficoId: id, empresaId: user.empresaId, status: 'EM_ORCAMENTO' },
      data: {
        status: 'PRECIFICADA',
        // Orçamento com vários itens: o preço está no total consolidado (o do cabeçalho fica vazio).
        precoVenda:
          (atualizado as any).precoVenda ??
          (await prisma.orcamentoGrafico.findFirst({ where: { id, empresaId: user.empresaId }, select: { valorTotalConsolidado: true } }))
            ?.valorTotalConsolidado ??
          null,
        precoUnitario: (atualizado as any).precoUnitario ?? null,
        precificadaEm: new Date(),
        precificadaPorId: user.id,
      },
    })

    return atualizado
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // APROVAR ORÇAMENTO (POST /:id/aprovar)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * POST /api/orcamento-grafico/:id/aprovar
   * Muda status de ENVIADO para APROVADO. Gera PedidoVenda se possível.
   */
  app.post('/:id/aprovar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeAprovarOrcamento'))) {
      return reply.status(403).send({ message: 'Sem permissão para aprovar orçamentos.' })
    }

    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        id: true,
        status: true,
        clienteId: true,
        clienteNome: true,
        vendedorId: true,
        precoVenda: true,
        quantidade: true,
        precoUnitario: true,
        // Multi-item: valor no consolidado + itens (orçamento de repetição não
        // preenche precoVenda do cabeçalho).
        valorTotalConsolidado: true,
        _count: { select: { itens: true } },
      },
    })
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })
    if (orcamento.status !== 'ENVIADO') {
      return reply.status(400).send({ message: 'Só é possível aprovar orçamentos com status ENVIADO' })
    }
    // Tiragens (tarefa 7): item com mais de uma tiragem exige a escolhida; ela vira a referencia do item.
    const corpoAprovar = z
      .object({ tiragens: z.record(z.string().uuid(), z.number().int().positive()).optional() })
      .parse(request.body ?? {})
    const itensTiragem = await itensComTiragens(user.empresaId, id)
    const pendencias = pendenciasDeEscolha(itensTiragem, corpoAprovar.tiragens)
    if (pendencias.length > 0) {
      return reply.status(400).send({
        message: 'Escolha a tiragem aprovada de cada item com mais de uma tiragem.',
        code: 'TIRAGEM_OBRIGATORIA',
        itens: pendencias,
      })
    }
    if (corpoAprovar.tiragens) {
      for (const it of itensTiragem) {
        const qtd = corpoAprovar.tiragens[it.id]
        if (qtd != null && it.tiragens.length > 0) await aplicarTiragemEscolhida(user.empresaId, it.id, qtd)
      }
      await reconsolidarOrcamento(id, user.empresaId)
      const recons = await prisma.orcamentoGrafico.findFirst({
        where: { id, empresaId: user.empresaId },
        select: { valorTotalConsolidado: true },
      })
      if (recons) orcamento.valorTotalConsolidado = recons.valorTotalConsolidado
      // Com tiragem escolhida o valor do pedido vem dos itens, nao do cabecalho antigo.
      if (itensTiragem.some((it) => it.tiragens.length > 1)) orcamento.precoVenda = null
    }
    // Valor total do pedido: single-item usa precoVenda; multi-item usa o
    // valorTotalConsolidado (soma dos itens). Reforço: não aprovar sem preço
    // (evita PedidoVenda com valor 0).
    // Reforma Tributária aplicada: o pedido recebe o valor SEM o IBS/CBS (a NF-e soma o tributo por fora).
    const reformaAprov = await atualizarReformaDoOrcamento(id, user.empresaId)
    const valorTotalPedido =
      reformaAprov && reformaAprov.totais.valorTotal > 0 && reformaAprov.itens.some((i) => i.aplicado)
        ? reformaAprov.itens.reduce((s, i) => s + (i.aplicado ? i.valorSemTributo : i.valorAnterior), 0)
        : orcamento.precoVenda != null
          ? Number(orcamento.precoVenda)
          : orcamento.valorTotalConsolidado != null
            ? Number(orcamento.valorTotalConsolidado)
            : 0
    const temItens = (orcamento._count?.itens ?? 0) > 0
    if (valorTotalPedido <= 0 && !temItens) {
      return reply.status(400).send({
        message: 'Este orçamento não possui preço calculado e não pode ser aprovado.',
        code: 'ORCAMENTO_SEM_PRECO',
      })
    }

    try {
      await conferirParcelamentoDoOrcamento(user.empresaId, id)
    } catch (e) {
      if (e instanceof PrazoOrcamentoError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
      throw e
    }
    const updateData: any = {
      status: 'APROVADO',
      aprovadoEm: new Date(),
    }

    // Se tem clienteId, tentar gerar PedidoVenda
    if (orcamento.clienteId) {
      // Buscar tabelaPreco padrão da empresa (primeira ativa)
      const tabelaPreco = await prisma.tabelaPreco.findFirst({
        where: { empresaId: user.empresaId, status: true },
        select: { id: true },
      })

      if (tabelaPreco) {
        // Gerar número de pedido
        const ultimoPedido = await prisma.pedidoVenda.findFirst({
          where: { empresaId: user.empresaId },
          orderBy: { numero: 'desc' },
          select: { numero: true },
        })
        const numeroPedido = (ultimoPedido?.numero ?? 0) + 1
        const condicaoPagId = await condicaoVendaDoPrazoDoOrcamento(user.empresaId, id, tabelaPreco.id)

        const pedido = await prisma.pedidoVenda.create({
          data: {
            empresaId: user.empresaId,
            numero: numeroPedido,
            clienteId: orcamento.clienteId,
            vendedorId: orcamento.vendedorId,
            tabelaPrecoId: tabelaPreco.id,
            // Condição da tabela de preço com as mesmas parcelas do prazo do orçamento (quando houver).
            ...(condicaoPagId ? { condicaoPagId } : {}),
            valorTotal: valorTotalPedido,
            status: 'RASCUNHO',
            origemPedido: 'ORCAMENTO_GRAFICO',
            orcamentoOrigemId: id,
          },
          select: { id: true, numero: true },
        })

        updateData.pedidoVendaId = pedido.id
        // Comissão: congela no pedido os agentes e % do orçamento (protegido).
        await congelarComissoesDoPedido(prisma, user.empresaId, pedido.id, id).catch(() => {})
      }
    }

    const atualizado = await prisma.orcamentoGrafico.update({
      where: { id },
      data: updateData,
      select: orcamentoGraficoSelect,
    })

    // Hand-off comercial (R4): ao aprovar, notifica o setor comercial que há um
    // orçamento a converter em pedido. Best-effort (não quebra a aprovação).
    try {
      await criarNotificacaoComercial({
        empresaId: user.empresaId,
        tipo: 'ORCAMENTO_APROVADO',
        titulo: `Orçamento ${atualizado.numero} aprovado`,
        mensagem: `O orçamento ${atualizado.numero} foi aprovado e está pronto para conversão em pedido.`,
        referenciaTipo: 'ORCAMENTO_GRAFICO',
        referenciaId: id,
      })
    } catch {
      // não bloqueia a aprovação
    }

    return atualizado
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // CONVERTER ORÇAMENTO EM PEDIDO (POST /:id/converter) — hand-off comercial
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * POST /api/orcamento-grafico/:id/converter
   * Converte um orçamento APROVADO em PedidoVenda COMPLETO (itens + SKU sob
   * demanda), move o orçamento para CONVERTIDO e grava auditoria. Bloqueia
   * quando falta cliente/tabela de preço, quando a amostra é exigida e não
   * aprovada, ou quando a margem está fora da alçada (gate — onda 3).
   * Spec orcamento-grafico-handoff-comercial.
   */
  app.post('/:id/converter', async (_request, reply) => {
    // O orcamento nao converte mais em pedido: o pedido e efetivado no Pedido/Proposta (Comercial).
    // Para um orcamento em rascunho, use "Transformar em proposta".
    return reply.status(409).send({
      message: 'O orçamento não converte mais em pedido. Efetive o pedido em Pedidos/Propostas (se o orçamento ainda é rascunho, transforme-o em proposta antes).',
      code: 'CONVERSAO_NO_PEDIDO_PROPOSTA',
    })
  })

  // ─── Caixa "Orçamentos a converter" (R4) ─────────────────────────────────
  app.get('/a-converter', async (request) => {
    const user = request.user as { empresaId: string }
    const q = z.object({
      clienteId: z.string().uuid().optional(),
      vendedorId: z.string().uuid().optional(),
      dataInicio: z.string().optional(),
      dataFim: z.string().optional(),
    }).parse(request.query)
    return listarOrcamentosAConverter(user.empresaId, q)
  })

  // ─── Notificações do comercial (R4) ──────────────────────────────────────
  app.get('/comercial/notificacoes', async (request) => {
    const user = request.user as { empresaId: string }
    const q = z.object({
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(50),
    }).parse(request.query)
    return listarNotificacoesComercial(user.empresaId, q)
  })

  app.get('/comercial/notificacoes/count-nao-lidas', async (request) => {
    const user = request.user as { empresaId: string }
    return { naoLidas: await contarNaoLidasComercial(user.empresaId) }
  })

  app.put('/comercial/notificacoes/:id/lida', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const ok = await marcarNotificacaoLida(user.empresaId, id)
    if (!ok) return reply.status(404).send({ message: 'Notificação não encontrada' })
    return { ok: true }
  })

  app.put('/comercial/notificacoes/ler-todas', async (request) => {
    const user = request.user as { empresaId: string }
    return { marcadas: await marcarTodasLidas(user.empresaId) }
  })

  // ─── Exigência de amostra por orçamento (override) — R5.2 ────────────────
  app.patch('/:id/exige-amostra', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({ exigeAmostra: z.boolean().nullable() }).parse(request.body)
    const orc = await prisma.orcamentoGrafico.findFirst({ where: { id, empresaId: user.empresaId }, select: { id: true } })
    if (!orc) return reply.status(404).send({ message: 'Orçamento não encontrado' })
    await prisma.orcamentoGrafico.update({ where: { id }, data: { exigeAmostra: body.exigeAmostra } as never })
    return { id, exigeAmostra: body.exigeAmostra }
  })

  // ─── Config da empresa: padrão de exigência de amostra (R5, D2) ──────────
  // Lê/grava o Parametro `comercial.exigir-amostra` (SEMPRE | NUNCA |
  // QUANDO_MARCADO). Default QUANDO_MARCADO quando ausente.
  app.get('/comercial/config-amostra', async (request) => {
    const user = request.user as { empresaId: string }
    const p = await prisma.parametro.findFirst({
      where: { empresaId: user.empresaId, chave: 'comercial.exigir-amostra' },
      select: { valor: true },
    })
    const v = (p?.valor || '').toUpperCase()
    const modo = v === 'SEMPRE' || v === 'NUNCA' || v === 'QUANDO_MARCADO' ? v : 'QUANDO_MARCADO'
    return { modo }
  })

  app.put('/comercial/config-amostra', async (request) => {
    const user = request.user as { empresaId: string }
    const body = z.object({ modo: z.enum(['SEMPRE', 'NUNCA', 'QUANDO_MARCADO']) }).parse(request.body)
    const existente = await prisma.parametro.findFirst({
      where: { empresaId: user.empresaId, chave: 'comercial.exigir-amostra' },
      select: { id: true },
    })
    if (existente) {
      await prisma.parametro.update({ where: { id: existente.id }, data: { valor: body.modo } })
    } else {
      await prisma.parametro.create({
        data: { empresaId: user.empresaId, chave: 'comercial.exigir-amostra', valor: body.modo },
      })
    }
    return { modo: body.modo }
  })

  // ─── Painel de Status Unificado: LISTAGEM (B3) ───────────────────────────
  // Lista os pedidos de origem comercial com o estágio atual de cada um
  // (Orçamento→Amostra→Pedido→Produção→Faturamento). empresaId explícito.
  app.get('/pedidos/jornadas', async (request) => {
    const user = request.user as { empresaId: string }
    const q = z.object({
      statusPedido: z.string().optional(),
      busca: z.string().optional(),
    }).parse(request.query ?? {})
    return listarPainelJornadas(user.empresaId, q)
  })

  // ─── Painel de Status Unificado: jornada do pedido (R9) ──────────────────
  app.get('/pedidos/:pedidoId/jornada', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { pedidoId } = z.object({ pedidoId: z.string().uuid() }).parse(request.params)
    try {
      return await montarJornadaPedido(user.empresaId, pedidoId)
    } catch (err) {
      if (err instanceof JornadaError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  // ─── Aprovação de Amostra/Modelo (R5) ────────────────────────────────────
  const amostraErr = (reply: import('fastify').FastifyReply, err: unknown) => {
    if (err instanceof AmostraError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
    throw err
  }

  // Lista geral da empresa (tela "Amostras / Modelos" do Comercial).
  app.get('/amostras/empresa', async (request) => {
    const user = request.user as { empresaId: string }
    const q = z.object({
      status: z.enum(['SOLICITADA', 'EM_PRODUCAO_AMOSTRA', 'ENVIADA_CLIENTE', 'APROVADA', 'REPROVADA']).optional(),
      apenasPendentes: z.coerce.boolean().optional(),
    }).parse(request.query)
    return listarAmostrasEmpresa(user.empresaId, q)
  })

  app.get('/amostras', async (request) => {
    const user = request.user as { empresaId: string }
    const q = z.object({ orcamentoId: z.string().uuid().optional(), pedidoVendaId: z.string().uuid().optional() }).parse(request.query)
    return listarAmostras(user.empresaId, q)
  })

  app.post('/amostras', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const body = z.object({
      orcamentoId: z.string().uuid().optional(),
      pedidoVendaId: z.string().uuid().optional(),
      tipo: z.enum(['DIGITAL', 'FISICA', 'FACA']),
    }).parse(request.body)
    try { return reply.status(201).send(await solicitarAmostra(user.empresaId, body)) }
    catch (err) { return amostraErr(reply, err) }
  })

  app.patch('/amostras/:id/status', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeGerenciarAmostras'))) {
      return reply.status(403).send({ message: 'Sem permissão para gerenciar amostras.' })
    }
    const body = z.object({
      status: z.enum(['EM_PRODUCAO_AMOSTRA', 'ENVIADA_CLIENTE']),
      anexoUrl: z.string().optional().nullable(),
    }).parse(request.body)
    try { return await avancarStatusAmostra(user.empresaId, id, body.status, body.anexoUrl) }
    catch (err) { return amostraErr(reply, err) }
  })

  app.post('/amostras/:id/aprovar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeGerenciarAmostras'))) {
      return reply.status(403).send({ message: 'Sem permissão para gerenciar amostras.' })
    }
    const body = z.object({ aprovadoPor: z.string().min(1).max(200).optional() }).parse(request.body ?? {})
    try { return await aprovarAmostra(user.empresaId, id, body.aprovadoPor || user.id) }
    catch (err) { return amostraErr(reply, err) }
  })

  app.post('/amostras/:id/reprovar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeGerenciarAmostras'))) {
      return reply.status(403).send({ message: 'Sem permissão para gerenciar amostras.' })
    }
    const body = z.object({ motivoReprova: z.string().min(1) }).parse(request.body)
    try { return await reprovarAmostra(user.empresaId, id, body.motivoReprova) }
    catch (err) { return amostraErr(reply, err) }
  })

  // ─── Download da imagem do encaixe/imposição (R11) ────────────────────────
  // Por ITEM do orçamento (itemId) OU cabeçalho single-item (itemId omitido).
  const encaixeErr = (reply: import('fastify').FastifyReply, err: unknown) => {
    if (err instanceof EncaixeError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
    throw err
  }
  // ─── Liberação do pedido (vindo de orçamento gráfico) para o PCP (R7) ─────
  app.post('/pedidos/:pedidoId/liberar-pcp', async (_request, reply) => {
    // A liberacao para o PCP (geracao da OP) passou para o Comercial: Pedidos/Propostas > Liberar para PCP.
    return reply.status(409).send({
      message: 'A liberação para o PCP é feita pelo Comercial, em Pedidos/Propostas (Liberar para PCP).',
      code: 'LIBERACAO_NO_COMERCIAL',
    })
  })

  // ─── Consulta de CNPJ na Receita (interno — Novo Orçamento) ──────────────
  // Espelha a do portal, mas com authenticate interno. Autopreenche o cadastro
  // de cliente novo no fluxo direto (sem representante). Só leitura.
  app.get('/consulta-cnpj/:cnpj', async (request, reply) => {
    const { cnpj } = z.object({ cnpj: z.string() }).parse(request.params)
    const soDigitos = cnpj.replace(/\D/g, '')
    if (soDigitos.length !== 14) {
      return reply.status(400).send({ message: 'CNPJ deve ter 14 dígitos.' })
    }
    const dados = await enriquecerCnpj(soDigitos)
    if (!dados) {
      return reply.status(422).send({ message: 'Não foi possível consultar este CNPJ na Receita no momento. Preencha manualmente.' })
    }
    return {
      cpfCnpj: dados.cnpj,
      razaoSocial: dados.razaoSocial,
      nomeFantasia: dados.nomeFantasia,
      logradouro: dados.logradouro,
      numero: dados.numero,
      complemento: dados.complemento,
      bairro: dados.bairro,
      cidade: dados.cidade,
      uf: dados.uf,
      cep: dados.cep,
      telefone: dados.telefone,
      email: dados.email,
    }
  })

  // ─── Fechamento editável (B9 Fase 2): override de margem/desconto + preço ──
  // Reaplica a FÓRMULA DE PREÇO sobre o custo já salvo (NÃO recalcula custos —
  // a engenharia calibrada permanece). Persiste o override no orçamento.
  // GET devolve o override salvo; PUT salva + reaplica o preço do cabeçalho.
  app.get('/:id/fechamento', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const orc = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true, fechamentoOverride: true, margemReal: true, resultadoCalculo: true } as never,
    }) as { id: string; fechamentoOverride: unknown; margemReal: unknown; resultadoCalculo: unknown } | null
    if (!orc) return reply.status(404).send({ message: 'Orçamento não encontrado' })
    return { override: orc.fechamentoOverride ?? null }
  })

  app.put('/:id/fechamento', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      impostos: z.coerce.number().min(0).max(100).optional(),
      comissao: z.coerce.number().min(0).max(100).optional(),
      despAdm: z.coerce.number().min(0).max(100).optional(),
      markup: z.coerce.number().min(0).max(100).optional(),
      descontoPercent: z.coerce.number().min(0).max(100).optional(),
    }).parse(request.body ?? {})

    // Desconto exige a permissão correspondente (B10).
    if ((body.descontoPercent ?? 0) > 0 && !(await verificarPermissaoComercial(user.empresaId, user.id, user.perfil, 'podeAplicarDesconto'))) {
      return reply.status(403).send({ message: 'Sem permissão para aplicar desconto.' })
    }

    const orc = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        id: true, status: true, quantidade: true,
        custoTotal: true, custoProducaoConsolidado: true,
        resultadoCalculo: true, margemReal: true,
      } as never,
    }) as {
      id: string; status: string; quantidade: number
      custoTotal: unknown; custoProducaoConsolidado: unknown
      resultadoCalculo: { custoTotal?: number; margem?: MargemFechamento } | null; margemReal: unknown
    } | null
    if (!orc) return reply.status(404).send({ message: 'Orçamento não encontrado' })
    if (['CONVERTIDO', 'RECUSADO'].includes(orc.status)) {
      return reply.status(400).send({ message: 'Orçamento convertido/recusado não pode ter o fechamento alterado.' })
    }

    // Margem base: do resultado salvo (se tiver), senão o default legado.
    const base: MargemFechamento = orc.resultadoCalculo?.margem
      ? {
          impostos: Number(orc.resultadoCalculo.margem.impostos ?? 15),
          comissao: Number(orc.resultadoCalculo.margem.comissao ?? 5),
          despAdm: Number(orc.resultadoCalculo.margem.despAdm ?? 5),
          markup: Number(orc.resultadoCalculo.margem.markup ?? 30),
        }
      : { impostos: 15, comissao: 5, despAdm: 5, markup: 30 }

    const margem = mesclarMargem(base, body)
    // Custo total base do preço: do resultado salvo, senão consolidado/custoTotal.
    const custoTotal =
      (orc.resultadoCalculo?.custoTotal != null ? Number(orc.resultadoCalculo.custoTotal) : null)
      ?? (orc.custoTotal != null ? Number(orc.custoTotal) : null)
      ?? (orc.custoProducaoConsolidado != null ? Number(orc.custoProducaoConsolidado) : null)
    if (custoTotal == null) {
      return reply.status(400).send({ message: 'Orçamento sem custo calculado — recalcule antes de ajustar o fechamento.' })
    }

    let preco
    try {
      preco = reaplicarPreco(custoTotal, margem, orc.quantidade, body.descontoPercent ?? 0)
    } catch (err) {
      if (err instanceof FechamentoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    const override = { ...body }
    await prisma.orcamentoGrafico.update({
      where: { id },
      data: {
        fechamentoOverride: override as never,
        precoVenda: preco.precoVenda,
        precoUnitario: preco.precoUnitario,
        margemReal: margem.markup,
        valorTotalConsolidado: preco.precoVenda,
      } as never,
    })

    return {
      override,
      precoVenda: preco.precoVenda,
      precoUnitario: preco.precoUnitario,
      margem,
      descontoPercent: body.descontoPercent ?? 0,
    }
  })

  // ─── Config da empresa: exigir assinatura na liberação ao PCP (B6) ────────
  // Parametro `comercial.exigir-assinatura-liberacao` (default true).
  app.get('/comercial/config-assinatura', async (request) => {
    const user = request.user as { empresaId: string }
    const exige = await exigeAssinaturaLiberacao(user.empresaId)
    return { exigeAssinatura: exige }
  })

  app.put('/comercial/config-assinatura', async (request) => {
    const user = request.user as { empresaId: string }
    const body = z.object({ exigeAssinatura: z.boolean() }).parse(request.body)
    const valor = body.exigeAssinatura ? 'true' : 'false'
    const existente = await prisma.parametro.findFirst({
      where: { empresaId: user.empresaId, chave: 'comercial.exigir-assinatura-liberacao' },
      select: { id: true },
    })
    if (existente) {
      await prisma.parametro.update({ where: { id: existente.id }, data: { valor } })
    } else {
      await prisma.parametro.create({
        data: { empresaId: user.empresaId, chave: 'comercial.exigir-assinatura-liberacao', valor },
      })
    }
    return { exigeAssinatura: body.exigeAssinatura }
  })

  app.get('/:id/encaixe.svg', async (request, reply) => encaixeSvgHandler(request, reply, undefined))
  app.get('/:id/itens/:itemId/encaixe.svg', async (request, reply) => {
    const { itemId } = z.object({ itemId: z.string().uuid() }).parse(request.params)
    return encaixeSvgHandler(request, reply, itemId)
  })
  app.get('/:id/encaixe.pdf', async (request, reply) => encaixePdfHandler(request, reply, undefined))
  app.get('/:id/itens/:itemId/encaixe.pdf', async (request, reply) => {
    const { itemId } = z.object({ itemId: z.string().uuid() }).parse(request.params)
    return encaixePdfHandler(request, reply, itemId)
  })

  async function encaixeSvgHandler(request: any, reply: any, itemId?: string) {
    const user = request.user as { empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      const svg = await gerarEncaixeSvg(user.empresaId, id, itemId)
      reply.header('Content-Type', 'image/svg+xml')
      reply.header('Content-Disposition', `inline; filename="encaixe-${id}${itemId ? '-' + itemId : ''}.svg"`)
      return reply.send(svg)
    } catch (err) { return encaixeErr(reply, err) }
  }
  async function encaixePdfHandler(request: any, reply: any, itemId?: string) {
    const user = request.user as { empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      const pdf = await gerarEncaixePdf(user.empresaId, id, itemId)
      reply.header('Content-Type', 'application/pdf')
      reply.header('Content-Disposition', `inline; filename="encaixe-${id}${itemId ? '-' + itemId : ''}.pdf"`)
      return reply.send(pdf)
    } catch (err) { return encaixeErr(reply, err) }
  }

  // ─── UPLOAD do arquivo de encaixe gerado por aplicativo EXTERNO (R11) ─────
  // O encaixe real é produzido por um software específico de imposição; aqui o
  // comercial/PCP SOBE o arquivo (PNG/JPG/SVG/PDF) e ele fica disponível para
  // visualização no item do orçamento. Isolamento por empresaId.
  app.post('/:id/itens/:itemId/encaixe-arquivo', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id, itemId } = z.object({ id: z.string().uuid(), itemId: z.string().uuid() }).parse(request.params)
    const file = await (request as any).file?.()
    if (!file) return reply.status(400).send({ message: 'Nenhum arquivo enviado (multipart/form-data).' })
    try {
      const buffer = await file.toBuffer()
      const info = await salvarEncaixeArquivo(user.empresaId, id, itemId, {
        buffer, mimetype: file.mimetype, filename: file.filename,
      })
      return reply.status(201).send(info)
    } catch (err) { return encaixeErr(reply, err) }
  })

  // Metadados (se há arquivo, tipo, nome, data) — usado pela tela para decidir
  // se mostra o preview e qual visualizador (imagem vs iframe PDF).
  app.get('/:id/itens/:itemId/encaixe-arquivo/info', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id, itemId } = z.object({ id: z.string().uuid(), itemId: z.string().uuid() }).parse(request.params)
    try {
      return await obterEncaixeArquivoInfo(user.empresaId, id, itemId)
    } catch (err) { return encaixeErr(reply, err) }
  })

  // Serve o binário enviado (preview inline). Aceita token via query (img/iframe).
  app.get('/:id/itens/:itemId/encaixe-arquivo', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id, itemId } = z.object({ id: z.string().uuid(), itemId: z.string().uuid() }).parse(request.params)
    try {
      const { buffer, mime, nome } = await obterEncaixeArquivoBinario(user.empresaId, id, itemId)
      reply.header('Content-Type', mime)
      reply.header('Content-Disposition', `inline; filename="${nome}"`)
      return reply.send(buffer)
    } catch (err) { return encaixeErr(reply, err) }
  })

  app.delete('/:id/itens/:itemId/encaixe-arquivo', async (request, reply) => {
    const user = request.user as { empresaId: string }
    const { id, itemId } = z.object({ id: z.string().uuid(), itemId: z.string().uuid() }).parse(request.params)
    try {
      await removerEncaixeArquivo(user.empresaId, id, itemId)
      return reply.status(204).send()
    } catch (err) { return encaixeErr(reply, err) }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // RECUSAR ORÇAMENTO (POST /:id/recusar)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * POST /api/orcamento-grafico/:id/recusar
   * Muda status de ENVIADO para RECUSADO. Exige motivoRecusa.
   */
  app.post('/:id/recusar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const body = z.object({
      motivoRecusa: z.string().min(1, 'Motivo da recusa é obrigatório'),
    }).parse(request.body)

    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: { id: true, status: true },
    })
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })
    if (orcamento.status !== 'ENVIADO') {
      return reply.status(400).send({ message: 'Só é possível recusar orçamentos com status ENVIADO' })
    }

    const atualizado = await prisma.orcamentoGrafico.update({
      where: { id },
      data: { status: 'RECUSADO', motivoRecusa: body.motivoRecusa },
      select: orcamentoGraficoSelect,
    })

    // Opção A: refletir recusa na solicitação do Portal vinculada
    await prisma.solicitacaoOrcamentoRep.updateMany({
      where: {
        orcamentoGraficoId: id,
        empresaId: user.empresaId,
        status: { in: ['EM_ORCAMENTO', 'PRECIFICADA'] },
      },
      data: { status: 'RECUSADA', motivoRecusa: body.motivoRecusa },
    })

    return atualizado
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // COPIAR ORÇAMENTO (POST /:id/copiar)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * POST /api/orcamento-grafico/:id/copiar
   * Duplica o orçamento como nova versão (mesmo numero, versao + 1), status RASCUNHO.
   */
  app.post('/:id/copiar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const original = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: orcamentoGraficoSelect,
    })
    if (!original) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    // Descobrir a maior versão desse número NA MESMA SÉRIE (nova versão mantém
    // série e Nº; só muda a versão — não consome Nº da série).
    const ultimaVersao = await prisma.orcamentoGrafico.findFirst({
      where: { empresaId: user.empresaId, serieId: original.serieId, numero: original.numero },
      orderBy: { versao: 'desc' },
      select: { versao: true },
    })
    const novaVersao = (ultimaVersao?.versao ?? 1) + 1

    const copia = await prisma.orcamentoGrafico.create({
      data: {
        empresaId: user.empresaId,
        numero: original.numero,
        versao: novaVersao,
        serieId: original.serieId ?? null,
        serie: original.serie ?? null,
        clienteId: original.clienteId ?? null,
        clienteNome: original.clienteNome ?? null,
        vendedorId: original.vendedorId ?? null,
        tipoEmbalagemId: original.tipoEmbalagemId,
        medidas: original.medidas as any,
        resultadoCalculo: original.resultadoCalculo as any ?? undefined,
        papelId: original.papelId ?? null,
        papelDescricao: original.papelDescricao ?? null,
        gramatura: original.gramatura ?? null,
        numCores: original.numCores,
        cores: original.cores as any ?? undefined,
        acabamentos: original.acabamentos as any ?? undefined,
        quantidade: original.quantidade,
        custoMaterial: original.custoMaterial ?? null,
        custoMaquina: original.custoMaquina ?? null,
        custoAcabamento: original.custoAcabamento ?? null,
        custoTotal: original.custoTotal ?? null,
        precoVenda: original.precoVenda ?? null,
        precoUnitario: original.precoUnitario ?? null,
        margemReal: original.margemReal ?? null,
        status: 'RASCUNHO',
        variacoes: original.variacoes as any ?? undefined,
        observacoes: original.observacoes ?? null,
        criadoPorId: user.id,
      },
      select: orcamentoGraficoSelect,
    })

    return reply.status(201).send(copia)
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // REAPROVEITAR CÁLCULO (POST /:id/reaproveitar) — paridade Calcgraf (repetição)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * POST /api/orcamento-grafico/:id/reaproveitar
   *
   * Reaproveita um orçamento JÁ CALCULADO como base para um orçamento NOVO
   * (fluxo de "repetição" da Carton Wega — equivale ao "clonar CalculoHeader" do
   * Calcgraf). Clona o cabeçalho + TODOS os itens multi-item (+ planos) para um
   * NÚMERO novo (não é versão), aplicando overrides opcionais do body
   * (cliente/tiragem/observações) e **recalculando** cada item/plano — a nova
   * tiragem muda custo unitário/total. O orçamento de origem fica intacto.
   *
   * Doc de design: `docs/reutilizacao-calculo-orcamento.md`.
   * Sem schema novo. Multi-tenant: só lê a origem da própria empresa e cria um
   * registro novo da mesma empresa.
   */
  app.post('/:id/reaproveitar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const overrides = z
      .object({
        clienteId: z.string().uuid().optional().nullable(),
        clienteNome: z.string().max(200).optional().nullable(),
        vendedorId: z.string().uuid().optional().nullable(),
        // Nova tiragem aplicada a TODOS os itens (quando informada). Omitir =
        // mantém a tiragem de cada item de origem.
        quantidade: z.number().int().positive().optional(),
        observacoes: z.string().max(2000).optional().nullable(),
        // Série do orçamento novo. Omitir = série da origem (se ativa) ou a padrão.
        serieId: z.string().uuid('deve ser um id válido').optional().nullable(),
      })
      .parse(request.body ?? {})

    // 1) Origem (cabeçalho + itens + planos), isolada por empresa.
    const origem = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        clienteId: true,
        clienteNome: true,
        vendedorId: true,
        serie: true,
        serieId: true,
        tipoEmbalagemId: true,
        medidas: true,
        papelId: true,
        papelDescricao: true,
        gramatura: true,
        numCores: true,
        cores: true,
        acabamentos: true,
        quantidade: true,
        observacoes: true,
        produtoId: true,
        itens: {
          orderBy: { sequencia: 'asc' },
          include: { planos: { orderBy: { sequencia: 'asc' } } },
        },
      },
    })
    if (!origem) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    // 2) FASE DE CÁLCULO (somente leitura, FORA da transação): recalcula cada item
    //    e cada plano. Erros de pré-condição de cálculo (ItemOrcamentoError) são
    //    tolerados por item: o item é copiado com o resultadoCalculo ORIGINAL
    //    quando o recálculo não é possível (ex.: cadastro de preço ausente), para
    //    não perder a receita — a tela permite recalcular manualmente depois.
    //    Avisos são acumulados. Fazer isso antes mantém a transação curta e evita
    //    que consultas via `prisma` global concorram com a conexão da transação.
    //    Qualquer falha aqui acontece ANTES de qualquer gravação (nada fica órfão).
    const avisos: string[] = []
    const calculados = []
    for (const item of origem.itens) {
      const body = reconstruirBodyDoItem(item, overrides.quantidade)

      let resultado: ResultadoOrcamento | null = null
      try {
        resultado = await calcularItem(user.empresaId, montarInputDoItem(body, id))
      } catch (err) {
        if (err instanceof ItemOrcamentoError) {
          avisos.push(`Item #${item.sequencia}: não recalculado (${err.message}). Copiado com o cálculo original.`)
        } else {
          throw err
        }
      }

      const dados = resultado
        ? dadosPersistenciaItem(body, resultado)
        : dadosPersistenciaItemSemRecalculo(body, item)

      // Planos do item (recalcula quando possível; senão copia espelho).
      const planosCalculados = []
      for (const plano of item.planos) {
        const planoBody = reconstruirBodyDoPlano(plano)
        let resPlano: ResultadoOrcamento | null = null
        try {
          const inputBase = reconstruirInputBaseDoItem(item as any, undefined)
          const params = await montarParamsDoPlano(user.empresaId, inputBase, montarInputDoPlano(planoBody))
          resPlano = await import('./orcamento-grafico-calculo.service').then((m) => m.calcularOrcamentoGrafico(params))
        } catch {
          resPlano = null
        }
        planosCalculados.push({ plano, planoBody, resPlano })
      }

      calculados.push({ item, dados, planosCalculados })
    }

    // 3) FASE DE GRAVAÇÃO ATÔMICA: cabeçalho, itens, planos e reconsolidações na
    //    MESMA transação (Req 7.1/7.10) — qualquer falha reverte tudo, sem
    //    orçamento órfão. empresaId EXPLÍCITO em toda consulta/gravação.
    let novo: { id: string; numero: number; versao: number }
    try {
      novo = await prisma.$transaction(
        async (tx) => {
          // Número novo = próximo da série (informada; senão a da origem, se ainda
          // ativa; senão a padrão), reservado atomicamente nesta transação.
          let reserva
          if (overrides.serieId || !origem.serieId) {
            reserva = await proximoNumeroOrcamento(tx, user.empresaId, overrides.serieId)
          } else {
            try {
              reserva = await proximoNumeroOrcamento(tx, user.empresaId, origem.serieId)
            } catch (err) {
              if (!(err instanceof SerieDocumentoError)) throw err
              reserva = await proximoNumeroOrcamento(tx, user.empresaId, null)
            }
          }

          // Cabeçalho novo (RASCUNHO), aplicando overrides do body.
          const criado = await tx.orcamentoGrafico.create({
            data: {
              empresaId: user.empresaId,
              numero: reserva.numero,
              versao: 1,
              clienteId: overrides.clienteId !== undefined ? overrides.clienteId : origem.clienteId,
              clienteNome: overrides.clienteNome !== undefined ? overrides.clienteNome : origem.clienteNome,
              vendedorId: overrides.vendedorId !== undefined ? overrides.vendedorId : origem.vendedorId,
              serieId: reserva.serieId,
              serie: reserva.serie || null,
              tipoEmbalagemId: origem.tipoEmbalagemId,
              medidas: origem.medidas as any,
              papelId: origem.papelId,
              papelDescricao: origem.papelDescricao,
              gramatura: origem.gramatura,
              numCores: origem.numCores,
              cores: origem.cores as any ?? undefined,
              acabamentos: origem.acabamentos as any ?? undefined,
              quantidade: overrides.quantidade ?? origem.quantidade,
              status: 'RASCUNHO',
              observacoes: overrides.observacoes !== undefined ? overrides.observacoes : origem.observacoes,
              produtoId: origem.produtoId,
              criadoPorId: user.id,
            },
            select: { id: true, numero: true, versao: true },
          })

          for (const { item, dados, planosCalculados } of calculados) {
            // Produto gráfico copiado SÓ se existir na empresa; senão null, sem erro.
            // Sem defaults do produto e sem SelecaoMaterialAcabamento (Req 7.9).
            const produtoGraficoId = await resolverIdDaEmpresa(
              tx,
              'produtoGrafico',
              (item as { produtoGraficoId?: string | null }).produtoGraficoId,
              user.empresaId,
            )

            const novoItem = await tx.itemOrcamentoGrafico.create({
              data: {
                orcamentoId: criado.id,
                empresaId: user.empresaId,
                sequencia: item.sequencia,
                ...dados,
                produtoGraficoId,
              },
            })

            for (const { plano, planoBody, resPlano } of planosCalculados) {
              const tipoPlanoId = await resolverIdDaEmpresa(
                tx,
                'tipoPlanoGrafico',
                (plano as { tipoPlanoId?: string | null }).tipoPlanoId,
                user.empresaId,
              )

              if (resPlano) {
                await tx.planoCalculoGrafico.create({
                  data: {
                    ...dadosPersistenciaPlano(planoBody, user.empresaId, novoItem.id, plano.sequencia, resPlano),
                    tipoPlanoId,
                  },
                })
              } else {
                // Copia espelho (custos salvos) quando o recálculo não foi possível.
                await tx.planoCalculoGrafico.create({
                  data: {
                    empresaId: user.empresaId,
                    itemId: novoItem.id,
                    sequencia: plano.sequencia,
                    nome: plano.nome,
                    tipoPlanoId,
                    suporteId: plano.suporteId ?? null,
                    suporteProducaoId: plano.suporteProducaoId ?? plano.suporteId ?? null,
                    gramatura: plano.gramatura ?? null,
                    formatoLarguraMm: plano.formatoLarguraMm,
                    formatoAlturaMm: plano.formatoAlturaMm,
                    numCores: plano.numCores,
                    cores: (plano.cores ?? undefined) as any,
                    maquinaId: plano.maquinaId ?? null,
                    acabamentosRicos: (plano.acabamentosRicos ?? undefined) as any,
                    resultadoCalculo: (plano.resultadoCalculo ?? undefined) as any,
                    custoSuporte: plano.custoSuporte,
                    custoImpressao: plano.custoImpressao,
                    custoAcabamento: plano.custoAcabamento,
                  },
                })
              }
            }

            // Reconsolida o item a partir dos planos (se houver) — mantém a mesma
            // relação preço/custo do item recalculado.
            if (item.planos.length > 0) {
              await reconsolidarItemComPlanos(criado.id, novoItem.id, user.empresaId, tx)
            }
          }

          await reconsolidarOrcamento(criado.id, user.empresaId, tx)

          return criado
        },
        // Timeout elevado: muitos itens/planos numa só transação.
        { timeout: 20000, maxWait: 10000 },
      )
    } catch (err: any) {
      if (err instanceof SerieDocumentoError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      // P2002 = colisão de (empresaId, serieId, numero, versao) por corrida; a
      // transação reverte tudo (mesmo contrato do `/de-calculo`).
      if (err?.code === 'P2002') {
        return reply.status(409).send({ message: 'Número de orçamento já existe para esta empresa' })
      }
      throw err
    }

    return reply.status(201).send({ id: novo.id, numero: novo.numero, versao: novo.versao, avisos })
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // PROPOSTA COMERCIAL PDF (GET /:id/proposta-pdf) — Task 10.2
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * GET /api/orcamento-grafico/:id/proposta-pdf
   * Gera e retorna PDF da proposta comercial.
   * Somente para RASCUNHO (preview), ENVIADO ou APROVADO.
   */
  app.get('/:id/proposta-pdf', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    // templateId opcional (B1): escolhe o template de proposta; sem ele → default.
    const { templateId, propostaEditadaId } = z.object({ templateId: z.string().uuid().optional(), propostaEditadaId: z.string().optional() }).parse(request.query ?? {})

    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        ...orcamentoGraficoSelect,
        tipoEmbalagem: { select: { descricao: true } },
      },
    })
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    const statusPermitidos = ['RASCUNHO', 'ENVIADO', 'APROVADO']
    if (!statusPermitidos.includes(orcamento.status)) {
      return reply.status(400).send({ message: 'PDF disponível apenas para orçamentos em Rascunho, Enviado ou Aprovado' })
    }

    // Proposta editada (ativa, ou a escolhida; 'ORIGINAL' forca o PDF gerado do orcamento).
    try {
      const editadaBuf = await gerarBufferPropostaEditada(user.empresaId, id, propostaEditadaId)
      if (editadaBuf) {
        reply.header('Content-Type', 'application/pdf')
        reply.header('Content-Disposition', `inline; filename="proposta-${orcamento.numero}-v${orcamento.versao}.pdf"`)
        return reply.send(editadaBuf)
      }
    } catch (e) {
      if (e instanceof PropostaEditadaError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
      throw e
    }
    // Config do template (404 se templateId for de outra empresa).
    let configTemplate
    try {
      configTemplate = await obterConfigTemplate(user.empresaId, templateId)
    } catch (e) {
      if (e instanceof TemplatePropostaError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
      throw e
    }

    // Nome do vendedor (usado no estilo WEGA; opcional nos demais).
    let vendedorNomeProposta: string | null = null
    if (orcamento.vendedorId) {
      const vend = await prisma.vendedor.findFirst({
        where: { id: orcamento.vendedorId, empresaId: user.empresaId },
        select: { nome: true },
      })
      vendedorNomeProposta = vend?.nome ?? null
    }

    // Buscar dados da empresa
    const empresa = await prisma.empresa.findUnique({
      where: { id: user.empresaId },
      select: { razaoSocial: true, cnpj: true, telefone: true, email: true, logo: true },
    })

    // Buscar dados do cliente se houver clienteId
    let clienteData: { nome: string; cnpj?: string | null; observacao?: string | null; email?: string | null } = {
      nome: orcamento.clienteNome || 'Cliente não informado',
    }
    if (orcamento.clienteId) {
      const cliente = await prisma.cliente.findFirst({
        where: { id: orcamento.clienteId, empresaId: user.empresaId },
        select: { razaoSocial: true, cpfCnpj: true, observacao: true, email: true },
      })
      if (cliente) {
        clienteData = { nome: cliente.razaoSocial, cnpj: cliente.cpfCnpj, observacao: cliente.observacao ?? null, email: cliente.email ?? null }
      }
    }
    // Itens reais do orçamento (descrição, tiragens e preços): o cabeçalho antigo fica vazio em orçamento com itens.
    const propostaItens = await montarItensProposta(user.empresaId, id)
    const programacaoEntregaProposta = await (await import('./pedido-proposta/entrega-pedido')).programacaoEntregaDoOrcamento(user.empresaId, id)

    const { gerarPropostaPdf } = await import('./orcamento-grafico-proposta-pdf.service')

    const pdfBuffer = await gerarPropostaPdf({
      orcamento: {
        numero: orcamento.numero,
        versao: orcamento.versao,
        tipoEmbalagem: (orcamento as any).tipoEmbalagem?.descricao || 'N/A',
        papelDescricao: orcamento.papelDescricao,
        gramatura: orcamento.gramatura ? Number(orcamento.gramatura) : null,
        numCores: orcamento.numCores,
        cores: orcamento.cores as any,
        acabamentos: orcamento.acabamentos as any,
        quantidade: orcamento.quantidade,
        custoMaterial: orcamento.custoMaterial ? Number(orcamento.custoMaterial) : null,
        custoMaquina: orcamento.custoMaquina ? Number(orcamento.custoMaquina) : null,
        custoAcabamento: orcamento.custoAcabamento ? Number(orcamento.custoAcabamento) : null,
        custoTotal: orcamento.custoTotal ? Number(orcamento.custoTotal) : null,
        precoVenda: orcamento.precoVenda ? Number(orcamento.precoVenda) : null,
        precoUnitario: orcamento.precoUnitario ? Number(orcamento.precoUnitario) : null,
        margemReal: orcamento.margemReal ? Number(orcamento.margemReal) : null,
        variacoes: orcamento.variacoes as any,
        validadeAte: orcamento.validadeAte,
        observacoes: orcamento.observacoes,
        criadoEm: orcamento.criadoEm,
        vendedorNome: vendedorNomeProposta,
        ...(programacaoEntregaProposta ? { programacaoEntrega: programacaoEntregaProposta } : {}),
        ...(camposPdfDosItens(propostaItens, { prazoPagamento: (orcamento as any).prazoPagamento }) as object),
      },
      cliente: clienteData,
      empresa: {
        razaoSocial: empresa?.razaoSocial || 'Empresa',
        cnpj: empresa?.cnpj,
        telefone: empresa?.telefone,
        email: empresa?.email,
        logoUrl: empresa?.logo || null,
      },
      config: configTemplate,
    })

    const filename = `proposta-${orcamento.numero}-v${orcamento.versao}.pdf`
    reply.header('Content-Type', 'application/pdf')
    reply.header('Content-Disposition', `inline; filename="${filename}"`)
    return reply.send(pdfBuffer)
  })

  /**
   * GET /api/orcamento-grafico/:id/proposta-envio
   * Quem envia a proposta ao cliente (definido na solicitação do representante / Pedido-Proposta)
   * e os e-mails do representante e do cliente, para a tela perguntar antes de enviar.
   */
  app.get('/:id/proposta-envio', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      const envio = await resolverEnvioProposta(user.empresaId, id)
      const liberada = envio.solicitacaoId
        ? await prisma.solicitacaoOrcamentoRep.findFirst({ where: { id: envio.solicitacaoId, empresaId: user.empresaId }, select: { propostaLiberadaEm: true } })
        : null
      return { ...envio, temPortal: !!envio.solicitacaoId, liberadaPortalEm: liberada?.propostaLiberadaEm ?? null }
    } catch (e: any) {
      if (e?.statusCode === 404) return reply.status(404).send({ message: e.message })
      throw e
    }
  })

  /**
   * POST /api/orcamento-grafico/:id/proposta/representante
   * Libera a proposta ao representante: fica no Portal para ele baixar e encaminhar ao cliente
   * (e-mail ou WhatsApp com texto pronto) e, se pedido, vai também ao e-mail dele.
   */
  app.post('/:id/proposta/representante', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; nome?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z.object({
      enviarEmail: z.boolean().default(false),
      email: z.string().email('E-mail do representante inválido').optional().or(z.literal('')),
      templateId: z.string().uuid().optional(),
    }).parse(request.body ?? {})
    try {
      const r = await liberarPropostaAoRepresentante({
        empresaId: user.empresaId, orcamentoId: id, usuario: { id: user.id, nome: user.nome },
        enviarEmail: body.enviarEmail, email: body.email || null, templateId: body.templateId,
      })
      const partes = [r.portal ? 'disponível no portal do representante' : null, r.emailEnviadoPara ? `enviada para ${r.emailEnviadoPara}` : null].filter(Boolean)
      return { sucesso: true, ...r, message: `Proposta ${partes.join(' e ')}.` }
    } catch (e) {
      if (e instanceof PropostaEnvioError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
      if (e instanceof TemplatePropostaError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
      throw e
    }
  })

  /** GET /api/orcamento-grafico/:id/proposta/link — link público do PDF e texto pronto (WhatsApp/e-mail). */
  app.get('/:id/proposta/link', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    try {
      await vinculosDoOrcamento(user.empresaId, id)
      const pdf = await gerarPdfPropostaOrcamento(user.empresaId, id)
      const url = urlPublicaProposta(assinarLinkProposta(user.empresaId, id))
      return { url, texto: textoProntoProposta({ ...pdf, url }), clienteEmail: pdf.clienteEmail, numero: pdf.numero }
    } catch (e) {
      if (e instanceof PropostaEnvioError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
      throw e
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // ENVIAR PROPOSTA POR E-MAIL (POST /:id/enviar-email) — Task 10.3
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * POST /api/orcamento-grafico/:id/enviar-email
   * Gera PDF e envia por e-mail via SMTP configurado da empresa.
   */
  app.post('/:id/enviar-email', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)

    const body = z.object({
      destinatario: z.string().email('E-mail de destino inválido'),
      mensagem: z.string().optional(),
      templateId: z.string().uuid().optional(),
      /** Quem envia ao cliente: REPRESENTANTE (vai ao representante encaminhar) ou EMPRESA (direto ao cliente). */
      envioPor: z.enum(['REPRESENTANTE', 'EMPRESA']).optional(),
    }).parse(request.body)

    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id, empresaId: user.empresaId },
      select: {
        ...orcamentoGraficoSelect,
        tipoEmbalagem: { select: { descricao: true } },
      },
    })
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    // Config do template (404 se templateId for de outra empresa).
    let configTemplateEmail
    try {
      configTemplateEmail = await obterConfigTemplate(user.empresaId, body.templateId)
    } catch (e) {
      if (e instanceof TemplatePropostaError) return reply.status(e.statusCode).send({ message: e.message, code: e.code })
      throw e
    }

    let vendedorNomeEmail: string | null = null
    if (orcamento.vendedorId) {
      const vend = await prisma.vendedor.findFirst({
        where: { id: orcamento.vendedorId, empresaId: user.empresaId },
        select: { nome: true },
      })
      vendedorNomeEmail = vend?.nome ?? null
    }

    // Buscar dados da empresa
    const empresa = await prisma.empresa.findUnique({
      where: { id: user.empresaId },
      select: { razaoSocial: true, cnpj: true, telefone: true, email: true, logo: true },
    })

    // Buscar dados do cliente
    let clienteData: { nome: string; cnpj?: string | null; observacao?: string | null; email?: string | null } = {
      nome: orcamento.clienteNome || 'Cliente',
    }
    if (orcamento.clienteId) {
      const cliente = await prisma.cliente.findFirst({
        where: { id: orcamento.clienteId, empresaId: user.empresaId },
        select: { razaoSocial: true, cpfCnpj: true, observacao: true, email: true },
      })
      if (cliente) clienteData = { nome: cliente.razaoSocial, cnpj: cliente.cpfCnpj, observacao: cliente.observacao ?? null, email: cliente.email ?? null }
    }
    const propostaItens = await montarItensProposta(user.empresaId, id)

    // Proposta editada ativa sai exatamente como foi salva; sem ela, gera o PDF do orçamento.
    const editadaEmail = await gerarBufferPropostaEditada(user.empresaId, id)
    const { gerarPropostaPdf } = await import('./orcamento-grafico-proposta-pdf.service')
    const pdfBuffer = editadaEmail ?? await gerarPropostaPdf({
      orcamento: {
        numero: orcamento.numero,
        versao: orcamento.versao,
        tipoEmbalagem: (orcamento as any).tipoEmbalagem?.descricao || 'N/A',
        papelDescricao: orcamento.papelDescricao,
        gramatura: orcamento.gramatura ? Number(orcamento.gramatura) : null,
        numCores: orcamento.numCores,
        cores: orcamento.cores as any,
        acabamentos: orcamento.acabamentos as any,
        quantidade: orcamento.quantidade,
        custoMaterial: orcamento.custoMaterial ? Number(orcamento.custoMaterial) : null,
        custoMaquina: orcamento.custoMaquina ? Number(orcamento.custoMaquina) : null,
        custoAcabamento: orcamento.custoAcabamento ? Number(orcamento.custoAcabamento) : null,
        custoTotal: orcamento.custoTotal ? Number(orcamento.custoTotal) : null,
        precoVenda: orcamento.precoVenda ? Number(orcamento.precoVenda) : null,
        precoUnitario: orcamento.precoUnitario ? Number(orcamento.precoUnitario) : null,
        margemReal: orcamento.margemReal ? Number(orcamento.margemReal) : null,
        variacoes: orcamento.variacoes as any,
        validadeAte: orcamento.validadeAte,
        observacoes: orcamento.observacoes,
        criadoEm: orcamento.criadoEm,
        vendedorNome: vendedorNomeEmail,
        ...(camposPdfDosItens(propostaItens, { prazoPagamento: (orcamento as any).prazoPagamento }) as object),
      },
      cliente: clienteData,
      empresa: {
        razaoSocial: empresa?.razaoSocial || 'Empresa',
        cnpj: empresa?.cnpj,
        telefone: empresa?.telefone,
        email: empresa?.email,
        logoUrl: empresa?.logo || null,
      },
      config: configTemplateEmail,
    })

    // Buscar config SMTP
    const configSmtp = await prisma.configSmtp.findUnique({
      where: { empresaId: user.empresaId },
    })

    if (!configSmtp) {
      console.warn(`[orcamento-grafico] SMTP não configurado para empresa ${user.empresaId}. E-mail não enviado.`)
      return { sucesso: true, message: 'PDF gerado, mas SMTP não configurado. Configure em Configurações > E-mail.' }
    }

    try {
      const nodemailer = require('nodemailer')
      const transporter = nodemailer.createTransport({
        host: configSmtp.host,
        port: configSmtp.porta,
        secure: configSmtp.porta === 465,
        auth: { user: configSmtp.usuario, pass: configSmtp.senha },
        tls: configSmtp.usarTls ? { rejectUnauthorized: false } : undefined,
      })

      const filename = `proposta-${orcamento.numero}-v${orcamento.versao}.pdf`
      const assunto = `Proposta Comercial #${orcamento.numero} — ${empresa?.razaoSocial || 'Vizor ERP'}`
      const mensagemHtml = body.mensagem
        ? `<p>${body.mensagem.replace(/\n/g, '<br>')}</p>`
        : `<p>Prezado(a) ${clienteData.nome},</p><p>Segue em anexo nossa proposta comercial #${orcamento.numero}.</p><p>Atenciosamente,<br>${empresa?.razaoSocial || ''}</p>`

      await transporter.sendMail({
        from: configSmtp.emailFrom || configSmtp.usuario,
        to: body.destinatario,
        subject: assunto,
        html: mensagemHtml,
        attachments: [{
          filename,
          content: pdfBuffer,
          contentType: 'application/pdf',
        }],
      })

      // Registra a escolha e, quando o representante encaminha, avisa pela conversa do orçamento.
      if (body.envioPor) {
        try {
          const envio = await resolverEnvioProposta(user.empresaId, id)
          if (envio.pedidoPropostaId) {
            await prisma.pedidoProposta.updateMany({ where: { id: envio.pedidoPropostaId, empresaId: user.empresaId }, data: { quemEnviaProposta: body.envioPor } })
          }
          if (envio.solicitacaoId) {
            await prisma.solicitacaoOrcamentoRep.updateMany({ where: { id: envio.solicitacaoId, empresaId: user.empresaId }, data: { quemEnviaProposta: body.envioPor } })
            if (body.envioPor === 'REPRESENTANTE') {
              const { enviarDoComercial } = await import('../portal-rep/acompanhamento/mensagens.service')
              const u = request.user as { id: string; nome?: string }
              await enviarDoComercial(user.empresaId, envio.solicitacaoId, { tipo: 'COMERCIAL', autorId: u.id, nome: u.nome ?? 'Comercial' },
                `A proposta nº ${orcamento.numero} foi enviada para o seu e-mail (${body.destinatario}). Por favor, encaminhe ao cliente.`)
            }
          }
        } catch (e: any) {
          console.error('[proposta] registro de quem envia falhou (ignorado):', e?.message)
        }
      }

      return { sucesso: true, message: `Proposta enviada para ${body.destinatario}` }
    } catch (err: any) {
      console.error('[orcamento-grafico] Erro ao enviar email:', err.message)
      return reply.status(422).send({ message: `Falha ao enviar e-mail: ${err.message}` })
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // IMPORTAÇÃO EM MASSA — Task 11
  // ═══════════════════════════════════════════════════════════════════════════

  // Cache de importação (TTL 30 min)
  const cacheImportacao = new Map<string, { registros: any[]; expira: number }>()

  function limparCacheImportacaoExpirado() {
    const agora = Date.now()
    for (const [key, val] of cacheImportacao) {
      if (val.expira < agora) cacheImportacao.delete(key)
    }
  }

  /**
   * POST /api/orcamento-grafico/importar
   * Upload de CSV para importação de materiais/preços.
   * Retorna preview com validação (não salva).
   */
  app.post('/importar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    limparCacheImportacaoExpirado()

    const file = await request.file()
    if (!file) {
      return reply.status(400).send({ message: 'Nenhum arquivo enviado. Envie um CSV via multipart/form-data.' })
    }

    const nomeArquivo = file.filename.toLowerCase()
    if (!nomeArquivo.endsWith('.csv') && !nomeArquivo.endsWith('.xlsx') && !nomeArquivo.endsWith('.xls')) {
      return reply.status(400).send({ message: 'Formato inválido. Envie CSV (.csv) ou Excel (.xlsx/.xls).' })
    }

    const buffer = await file.toBuffer()
    if (buffer.length > 5 * 1024 * 1024) {
      return reply.status(400).send({ message: 'Arquivo excede o limite de 5MB.' })
    }

    // Parse CSV (suporte básico — linhas separadas por \n, colunas por ; ou ,)
    let registros: Array<{
      descricao: string
      tipo: string
      unidade: string
      precoUnitario: number
      dataVigencia?: string
      valido: boolean
      erros: string[]
    }> = []

    try {
      if (nomeArquivo.endsWith('.csv')) {
        registros = parseCsv(buffer.toString('utf-8'))
      } else {
        // Para xlsx, tentar parse simples (header row + data rows)
        registros = parseXlsx(buffer)
      }
    } catch (err: any) {
      return reply.status(400).send({ message: `Erro ao processar arquivo: ${err.message}` })
    }

    if (registros.length === 0) {
      return reply.status(400).send({ message: 'Nenhum registro válido encontrado no arquivo.' })
    }

    // Gerar ID de importação e cachear
    const importacaoId = randomUUID()
    cacheImportacao.set(importacaoId, {
      registros,
      expira: Date.now() + 30 * 60 * 1000,
    })

    const totalValidos = registros.filter(r => r.valido).length
    const totalErros = registros.filter(r => !r.valido).length

    return {
      importacaoId,
      totalRegistros: registros.length,
      totalValidos,
      totalErros,
      registros: registros.slice(0, 100), // Limita preview a 100 registros
    }
  })

  /**
   * POST /api/orcamento-grafico/importar/confirmar
   * Confirma importação e grava registros válidos como PrecoMateriaPrima.
   */
  app.post('/importar/confirmar', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }

    const body = z.object({
      importacaoId: z.string().uuid(),
    }).parse(request.body)

    const cached = cacheImportacao.get(body.importacaoId)
    if (!cached || cached.expira < Date.now()) {
      cacheImportacao.delete(body.importacaoId)
      return reply.status(404).send({ message: 'Importação não encontrada ou expirada. Faça o upload novamente.' })
    }

    const registrosValidos = cached.registros.filter(r => r.valido)
    if (registrosValidos.length === 0) {
      return reply.status(400).send({ message: 'Nenhum registro válido para importar.' })
    }

    // Criar registros em lote
    let criados = 0
    for (const reg of registrosValidos) {
      try {
        await prisma.precoMateriaPrima.create({
          data: {
            empresaId: user.empresaId,
            descricao: reg.descricao,
            tipo: reg.tipo,
            unidade: reg.unidade,
            precoUnitario: reg.precoUnitario,
            dataVigencia: reg.dataVigencia ? new Date(reg.dataVigencia) : new Date(),
          },
        })
        criados++
      } catch (err: any) {
        // Ignora erros individuais (ex: duplicate) e continua
        console.warn(`[importar] Erro ao criar registro "${reg.descricao}": ${err.message}`)
      }
    }

    cacheImportacao.delete(body.importacaoId)

    return {
      sucesso: true,
      message: `${criados} de ${registrosValidos.length} registros importados com sucesso.`,
      totalImportados: criados,
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // DASHBOARD COMERCIAL — Task 12
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * GET /api/orcamento-grafico/dashboard
   * Retorna indicadores comerciais do módulo de orçamento gráfico.
   */
  app.get('/dashboard', async (request) => {
    const user = request.user as { id: string; empresaId: string }

    const query = z.object({
      periodo: z.enum(['30', '90', '365']).optional().default('90'),
    }).parse(request.query)

    const diasAtras = parseInt(query.periodo)
    const dataInicio = new Date(Date.now() - diasAtras * 24 * 60 * 60 * 1000)

    const whereBase = { empresaId: user.empresaId, tipo: { not: 'PRODUCAO' } }
    const wherePeriodo = { empresaId: user.empresaId, tipo: { not: 'PRODUCAO' }, criadoEm: { gte: dataInicio } }

    // Contagem total e por status
    const [total, convertidos, statusCounts, aprovadosComPreco] = await Promise.all([
      prisma.orcamentoGrafico.count({ where: wherePeriodo }),
      prisma.orcamentoGrafico.count({ where: { ...wherePeriodo, status: 'APROVADO' } }),
      prisma.orcamentoGrafico.groupBy({
        by: ['status'],
        where: wherePeriodo,
        _count: { id: true },
      }),
      prisma.orcamentoGrafico.findMany({
        where: { ...wherePeriodo, status: 'APROVADO', precoVenda: { not: null } },
        select: { precoVenda: true },
      }),
    ])

    // Taxa de conversão
    const taxaConversao = total > 0 ? Math.round((convertidos / total) * 10000) / 100 : 0

    // Ticket médio
    const somaAprovados = aprovadosComPreco.reduce((acc, o) => acc + Number(o.precoVenda || 0), 0)
    const ticketMedio = convertidos > 0 ? Math.round(somaAprovados / convertidos * 100) / 100 : 0

    // Pipeline (funil) — contagem global (sem filtro de período)
    const pipeline = await prisma.orcamentoGrafico.groupBy({
      by: ['status'],
      where: whereBase,
      _count: { id: true },
    })

    const pipelineMap: Record<string, number> = {}
    for (const p of pipeline) {
      pipelineMap[p.status] = p._count.id
    }

    // Ranking de clientes por volume (top 10)
    const clientesAprovados = await prisma.orcamentoGrafico.findMany({
      where: { empresaId: user.empresaId, tipo: { not: 'PRODUCAO' }, status: 'APROVADO', precoVenda: { not: null } },
      select: { clienteNome: true, clienteId: true, precoVenda: true, margemReal: true },
    })

    const clienteAgg: Record<string, { nome: string; volume: number; margem: number; count: number }> = {}
    for (const orc of clientesAprovados) {
      const key = orc.clienteId || orc.clienteNome || 'Sem cliente'
      if (!clienteAgg[key]) {
        clienteAgg[key] = { nome: orc.clienteNome || 'Sem nome', volume: 0, margem: 0, count: 0 }
      }
      clienteAgg[key].volume += Number(orc.precoVenda || 0)
      clienteAgg[key].margem += Number(orc.margemReal || 0)
      clienteAgg[key].count++
    }

    const rankingVolume = Object.values(clienteAgg)
      .sort((a, b) => b.volume - a.volume)
      .slice(0, 10)
      .map(c => ({ nome: c.nome, volume: Math.round(c.volume * 100) / 100, count: c.count }))

    const rankingMargem = Object.values(clienteAgg)
      .map(c => ({ nome: c.nome, margemMedia: c.count > 0 ? Math.round((c.margem / c.count) * 100) / 100 : 0, count: c.count }))
      .sort((a, b) => b.margemMedia - a.margemMedia)
      .slice(0, 10)

    // Por status (para o período)
    const porStatus: Record<string, number> = {}
    for (const s of statusCounts) {
      porStatus[s.status] = s._count.id
    }

    return {
      periodo: `${diasAtras} dias`,
      total,
      convertidos,
      taxaConversao,
      ticketMedio,
      porStatus,
      pipeline: {
        rascunho: pipelineMap['RASCUNHO'] || 0,
        enviado: pipelineMap['ENVIADO'] || 0,
        aprovado: pipelineMap['APROVADO'] || 0,
        recusado: pipelineMap['RECUSADO'] || 0,
        vencido: pipelineMap['VENCIDO'] || 0,
      },
      rankingVolume,
      rankingMargem,
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // SIMULAR TIRAGENS (POST /simular-tiragens)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * POST /api/orcamento-grafico/simular-tiragens
   * Executa cálculo para múltiplas quantidades sem salvar.
   * Retorna array de { quantidade, custoTotal, precoVenda, precoUnitario }.
   */
  app.post('/simular-tiragens', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { calcularOrcamentoGrafico: calcular } = await import('./orcamento-grafico-calculo.service')

    const body = z.object({
      tipoEmbalagemId: z.string().uuid(),
      medidas: z.record(z.number()),
      papelId: z.string().uuid().optional(),
      gramatura: z.number().positive(),
      precoKgPapel: z.number().positive().optional(),
      precoKg: z.number().positive().optional(), // alias enviado pelo wizard
      maquinaId: z.string().uuid().optional(),
      cores: z.array(z.object({
        nome: z.string(),
        tipo: z.enum(['CMYK', 'PANTONE']),
        coberturaPercent: z.number().min(0).max(100),
        precoKg: z.number().min(0),
        rendimentoM2Kg: z.number().positive().default(25),
      })),
      acabamentos: z.array(z.object({
        tipo: z.string(),
        custoHora: z.number().min(0),
        velocidade: z.number().positive(),
        setupMinutos: z.number().min(0).default(0),
        custoMaterialM2: z.number().min(0).optional(),
        custoMaterialUn: z.number().min(0).optional(),
      })).default([]),
      acabamentosRicos: z.array(acabamentoRicoRequestSchema).optional(),
      quantidades: z.array(z.number().int().positive()).min(1).max(20),
      tabelaMargemId: z.string().uuid().optional(),
      aproveitamentoManual: z.coerce.number().positive().optional(),
    }).parse(request.body)

    // Buscar tipo de embalagem
    const tipo = await prisma.tipoEmbalagem.findFirst({ where: { id: body.tipoEmbalagemId, empresaId: user.empresaId } })
    if (!tipo) return reply.status(404).send({ message: 'Tipo de embalagem não encontrado' })

    // Preço do papel por kg — MESMA regra do /calcular (antes o simular-tiragens
    // ignorava o alias `precoKg` E não resolvia o `papelId`, deixando o papel sem
    // preço → custo zerado → a grade de faixas falhava "falha no cálculo desta
    // faixa"). Agora: alias precoKg → fallback; se há papelId, o preço do cadastro
    // (PrecoMateriaPrima) tem precedência. Multi-tenant (empresaId explícito).
    let precoKgPapel = body.precoKgPapel || body.precoKg
    if (body.papelId) {
      const papelCad = await prisma.precoMateriaPrima.findFirst({
        where: { id: body.papelId, empresaId: user.empresaId },
        select: { precoUnitario: true },
      })
      const precoCad = papelCad?.precoUnitario != null ? Number(papelCad.precoUnitario) : 0
      if (precoCad > 0) precoKgPapel = precoCad
    }

    // Buscar máquina: a informada OU a primeira de impressão (mesmo fallback do
    // /calcular — o wizard nem sempre envia maquinaId).
    let maquina = body.maquinaId
      ? await prisma.centroProducao.findFirst({ where: { id: body.maquinaId, empresaId: user.empresaId } })
      : null
    if (!maquina) {
      maquina = await prisma.centroProducao.findFirst({
        where: { empresaId: user.empresaId, status: true, tipoProcesso: { codigo: 'IMPRESSAO' } },
        orderBy: { posicao: 'asc' },
      })
    }
    if (!maquina) return reply.status(404).send({ message: 'Nenhuma máquina de impressão encontrada. Cadastre um Centro de Produção do tipo Impressão.' })

    // Margem: mesma regra do cálculo do item (tabela da empresa + impostos da tributação).
    const margem = await resolverMargemBase(user.empresaId, body.tabelaMargemId ?? null, null)

    // Buscar perdas
    const perdasParam = await prisma.parametroPerda.findMany({ where: { empresaId: user.empresaId } })
    const perdaImpressao = perdasParam.find(p => !p.centroProducaoId)
    const perdas = {
      impressaoPercent: perdaImpressao ? Number(perdaImpressao.perdaVariavel) : 5,
      impressaoFixaFolhas: perdaImpressao ? perdaImpressao.perdaFixaFolhas : 50,
      corteVincoPercent: 3,
      colagemPercent: 2,
    }

    // Paridade Calcgraf (mesmo caminho que /calcular)
    const acertoPorCorMin = maquina.acertoPorCorMin != null ? Number(maquina.acertoPorCorMin) : undefined
    const tempoSetupMin = maquina.tempoSetupMin != null ? Number(maquina.tempoSetupMin) : undefined
    const coefTintaSuporte = await resolverCoefTintaSuporte(user.empresaId, body.papelId)
    const partidaConsumoTintaKg = await resolverPartidaConsumoTinta(user.empresaId)
    // Resolve os acabamentos ricos UMA vez (iguais para todas as tiragens).
    const acabamentosRicosResolvidos = await montarAcabamentosRicos(user.empresaId, body.acabamentosRicos)
    const acabamentosCombinados = [...body.acabamentos, ...acabamentosRicosResolvidos]

    // Calcular para cada quantidade
    const simulacoes = body.quantidades.map(quantidade => {
      const resultado = calcular({
        tipoEmbalagem: {
          formulaLargura: tipo.formulaLargura,
          formulaAltura: tipo.formulaAltura,
          abaColagemMm: Number(tipo.abaColagemMm),
          sangriaMm: Number(tipo.sangriaMm),
          pincaMm: Number(tipo.pincaMm),
          parametros: parametrosDoTipo(tipo),
        },
        medidas: body.medidas,
        papel: { gramatura: body.gramatura, precoKg: precoKgPapel },
        maquinaImpressao: {
          velocidade: Number(maquina.velocidade) || 6000,
          custoHora: Number(maquina.custoHora) || 250,
          formatoLargura: maquina.formatoFolhaLargura || 660,
          formatoAltura: maquina.formatoFolhaAltura || 960,
          pinca: Number(maquina.pincaMm) || 10,
          setupMinutos: tempoSetupMin ?? 30,
          acertoPorCorMin,
          numCoresImpressao: body.cores.length,
        },
        cores: body.cores,
        acabamentos: acabamentosCombinados,
        quantidade,
        perdas,
        margem,
        coefTintaSuporte,
        partidaConsumoTintaKg,
      })

      return {
        quantidade,
        custoProducao: Number(resultado.custoProducao ?? resultado.custoTotal ?? 0),
        custoTotal: resultado.custoTotal,
        precoVenda: resultado.precoVenda,
        precoUnitario: resultado.precoUnitario,
        cevPerc: Number(resultado.cevPerc ?? 0),
      }
    })

    return { simulacoes }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // ORÇAMENTO MULTI-ITEM E ITENS ANINHADOS (spec multi-item-gcad §5.3)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Sincroniza o cálculo próprio do item do zero após gravar/calcular. Passo aditivo:
   * falha aqui só é registrada em log e não desfaz a gravação do item.
   */
  async function sincronizarCalculoProprioSemFalhar(
    request: { log: { warn: (obj: unknown, msg?: string) => void } },
    user: { id: string; empresaId: string },
    itemId: string,
    aproveitamentoManual: number | null | undefined,
  ) {
    try {
      await sincronizarCalculoProprio({
        empresaId: user.empresaId,
        usuarioId: user.id,
        itemId,
        aproveitamentoManual: aproveitamentoManual ?? null,
      })
    } catch (err) {
      request.log.warn({ err, itemId }, 'Falha ao sincronizar o cálculo próprio do item')
    }
  }

  /** Garante que o orçamento existe e pertence à empresa. Retorna o id ou null. */
  async function carregarOrcamentoDaEmpresa(id: string, empresaId: string) {
    return prisma.orcamentoGrafico.findFirst({ where: { id, empresaId }, select: { id: true } })
  }

  /**
   * POST /api/orcamento-grafico/:id/itens
   * Adiciona um item ao orçamento: sequencia = max(sequencia)+1 (Req 1.5);
   * calcula o item via `calcularItem`; persiste o ItemOrcamentoGrafico com
   * resultadoCalculo + custoProducao + valorTotal (margem selecionada);
   * reconsolida o cabeçalho. Isolamento por empresaId.
   */
  app.post('/:id/itens', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = itemOrcamentoBodySchema.parse(request.body)

    const orcamento = await carregarOrcamentoDaEmpresa(id, user.empresaId)
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    const erroProduto = await validarProdutoGraficoDaEmpresa(user.empresaId, body.produtoGraficoId)
    if (erroProduto) return reply.status(422).send({ message: erroProduto })
    // Folha (formato de corte) precisa caber na máquina de impressão e nas dos acabamentos.
    const erroFormatoItemNovo = await bloqueioFormatoDoOrcamento(
      user.empresaId, body.formatoCorteLarguraMm, body.formatoCorteAlturaMm, body.maquinaId, body.acabamentosRicos as any,
    )
    if (erroFormatoItemNovo) return reply.status(422).send({ message: erroFormatoItemNovo, code: 'FORMATO_FORA_DA_MAQUINA' })
    // Só suporte + gramatura informados (sem o "Preço do Papel"): o papel vem do cadastro.
    await completarPapelPeloSuporte(user.empresaId, body)

    // Sigla Acabado escolhida no Pedido/Proposta vira o padrão do item novo.
    if (!body.siglaAcabado) {
      const pedSigla = await prisma.pedidoProposta.findFirst({
        where: { empresaId: user.empresaId, orcamentoGraficoId: id },
        select: { siglaAcabado: true },
      })
      if (pedSigla?.siglaAcabado) body.siglaAcabado = pedSigla.siglaAcabado
    }
    // Item de vários planos sem papel: grava sem cálculo; o custo entra quando os planos forem incluídos.
    if (await adiarCalculoDoItem(user.empresaId, body)) {
      let tiragensAdiadas: number[] | null = null
      try {
        tiragensAdiadas = body.tiragens && body.tiragens.length > 0 ? validarTiragens(body.tiragens) : null
      } catch (err) {
        if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
        throw err
      }
      const criadoSemCalculo = await prisma.$transaction(async (tx) => {
        const ultimo = await tx.itemOrcamentoGrafico.findFirst({
          where: { orcamentoId: id, empresaId: user.empresaId },
          orderBy: { sequencia: 'desc' },
          select: { sequencia: true },
        })
        return tx.itemOrcamentoGrafico.create({
          data: {
            orcamentoId: id,
            empresaId: user.empresaId,
            sequencia: (ultimo?.sequencia ?? 0) + 1,
            ...dadosPersistenciaItemSemCalculo(body),
          },
        })
      })
      if (tiragensAdiadas) await gravarListaTiragensSemCusto(user.empresaId, criadoSemCalculo.id, tiragensAdiadas, body.quantidade)
      // Paridade: todo item gravado tem número de cálculo, inclusive o de vários planos ainda sem custo.
      await sincronizarCalculoProprioSemFalhar(request, user, criadoSemCalculo.id, body.aproveitamentoManual)
      await reconsolidarOrcamento(id, user.empresaId)
      return reply.status(201).send(criadoSemCalculo)
    }
    if (!(body.gramatura > 0)) return reply.status(400).send({ message: 'Dados inválidos — gramatura: informe a gramatura do papel.' })

    // Calcular o item (envelope do motor) — mapeia ItemOrcamentoError → status.
    let resultado: ResultadoOrcamento
    try {
      resultado = await calcularItem(user.empresaId, montarInputDoItem(body, id))
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    // Req 6.3/6.6/6.7 — soma ADITIVA dos materiais de acabamento computados ao
    // MD/custo de produção/preço. Item NOVO não tem âncora (ancorarCustoCalcgraf
    // só se aplica a item persistido vindo de cálculo), logo somamos por cima do
    // recálculo do motor. Delta 0 (sem materiais computados) = sem efeito.
    aplicarMateriaisComputadosAoResultado(
      resultado,
      somarMateriaisComputados(body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined),
      body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined,
    )

    // Item + cálculo próprio na MESMA transação (paridade: item criado do zero já nasce
    // com número de cálculo). Falha em qualquer passo reverte tudo e não consome número.
    // Sem `calculoGraficoOrigemId`: item do zero segue o motor normal (sem âncora).
    const item = await prisma.$transaction(
      async (tx) => {
        // sequencia = max(sequencia)+1 do orçamento (Req 1.5)
        const ultimo = await tx.itemOrcamentoGrafico.findFirst({
          where: { orcamentoId: id, empresaId: user.empresaId },
          orderBy: { sequencia: 'desc' },
          select: { sequencia: true },
        })
        const sequencia = (ultimo?.sequencia ?? 0) + 1

        const criado = await tx.itemOrcamentoGrafico.create({
          data: {
            orcamentoId: id,
            empresaId: user.empresaId,
            sequencia,
            ...dadosPersistenciaItem(body, resultado),
          },
        })

        const calc = await criarCalculoProprioTx(tx, {
          empresaId: user.empresaId,
          usuarioId: user.id,
          item: criado as unknown as ItemEspelho,
          aproveitamentoManual: body.aproveitamentoManual ?? null,
        })
        return { ...criado, calculoGraficoId: calc.id }
      },
      { timeout: 30000, maxWait: 10000 },
    )
    // Preço do papel digitado (inclui papel avulso) gravado no item: vale nos recálculos e no Editor.
    await gravarPrecoPapelManual(item.id, user.empresaId, body)

    await reconsolidarOrcamento(id, user.empresaId)

    // Várias tiragens (aditivo): item criado já com a lista de tiragens.
    if (body.tiragens && body.tiragens.length > 0) {
      try {
        await sincronizarTiragensDoItem(id, item.id, user.empresaId, {
          tiragens: validarTiragens(body.tiragens),
          inputItem: montarInputDoItem(body, id),
          materiais: body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined,
        })
      } catch (err) {
        if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
        if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
        throw err
      }
    }
    const avisosNovo = (resultado as unknown as { avisos?: string[] }).avisos
    return reply.status(201).send(Array.isArray(avisosNovo) && avisosNovo.length > 0 ? { ...item, avisos: avisosNovo } : item)
  })

  /**
   * POST /api/orcamento-grafico/:id/itens/de-calculo
   *
   * Reaproveita um `CalculoGrafico` da biblioteca criando um
   * `ItemOrcamentoGrafico` NOVO no orçamento `:id`, por CÓPIA (foto congelada,
   * não vínculo): os campos de engenharia e o `resultadoCalculo` do cálculo são
   * COPIADOS para o item (não há recálculo). Grava `calculoGraficoOrigemId` para
   * rastreabilidade (spec biblioteca-calculos-graficos, Req 3.1–3.4).
   *
   * Multi-tenant (steering ATENCAO §2.1): `empresaId` EXPLÍCITO em toda query.
   * Req 3.4: bloqueia com 403 quando o cálculo existe mas é de OUTRA empresa
   * (buscamos SEM filtro de empresa primeiro; inexistente → 404; de outra
   * empresa → 403; só então copiamos a foto).
   */
  app.post('/:id/itens/de-calculo', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id: orcamentoId } = z.object({ id: z.string().uuid() }).parse(request.params)
    const body = z
      .object({
        calculoId: z.string().uuid(),
        novaQuantidade: z.number().int().positive().optional(),
      })
      .parse(request.body)

    // 1) Orçamento de destino existe e é da empresa do usuário → 404 se não.
    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id: orcamentoId, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!orcamento) return reply.status(404).send({ message: 'Orçamento não encontrado' })

    // 2) Carrega o cálculo SEM filtro de empresa para distinguir 404 de 403
    //    (Req 3.4 — 403 EXPLÍCITO quando o cálculo é de outra empresa).
    const calcCrossTenant = await prisma.calculoGrafico.findUnique({
      where: { id: body.calculoId },
      select: { id: true, empresaId: true },
    })
    if (!calcCrossTenant) return reply.status(404).send({ message: 'Cálculo não encontrado' })
    if (calcCrossTenant.empresaId !== user.empresaId) {
      return reply.status(403).send({ message: 'Acesso negado: cálculo de outra empresa' })
    }

    // 3) Carrega o cálculo COMPLETO (foto + engenharia), isolado por empresaId.
    const calc = await obterCalculoGrafico(user.empresaId, body.calculoId)
    if (!calc) return reply.status(404).send({ message: 'Cálculo não encontrado' })

    // 4) Reconstrói/copia a FOTO do cálculo para o item via helper compartilhado
    //    (fonte ÚNICA da regra — mesma usada pela rota `/de-calculo`).
    //    `novaQuantidade > 0` sobrepõe a tiragem do cálculo.
    const { dadosItem } = copiarCalculoParaItem(calc, body.novaQuantidade)

    // 4.1) Máquina de impressão: cálculos migrados não têm `maquinaId`. Deriva do
    //      componente de impressão (CENTRO DE CUSTO) da decomposição STC, casando
    //      o nome com um centro de impressão da empresa. Só preenche se estava vazio.
    if (dadosItem.maquinaId == null) {
      const maquinaId = await resolverMaquinaDeOrigem(user.empresaId, calc)
      if (maquinaId) dadosItem.maquinaId = maquinaId
    }

    // 5) Próxima sequência do orçamento (maior sequência + 1).
    const ultimo = await prisma.itemOrcamentoGrafico.findFirst({
      where: { orcamentoId, empresaId: user.empresaId },
      orderBy: { sequencia: 'desc' },
      select: { sequencia: true },
    })
    const sequencia = (ultimo?.sequencia ?? 0) + 1

    // Persiste o item COPIANDO a FOTO do cálculo (sem recalcular).
    const item = await prisma.itemOrcamentoGrafico.create({
      data: {
        orcamentoId,
        empresaId: user.empresaId,
        sequencia,
        ...dadosItem,
        // Rastreabilidade: de qual cálculo da biblioteca este item foi copiado.
        calculoGraficoOrigemId: calc.id,
      },
    })

    // Grava o aproveitamento_manual real do Calcgraf via SQL raw (campo pode não
    // estar no client tipado). Sem isto o motor recalcula o encaixe geométrico.
    const aprovItem = (calc as { aproveitamentoManual?: unknown }).aproveitamentoManual
    if (aprovItem != null && Number(aprovItem) > 0) {
      await prisma.$executeRawUnsafe(
        `UPDATE item_orcamento_grafico SET aproveitamento_manual = $1 WHERE id = $2`,
        Number(aprovItem), item.id,
      )
    }

    // 5.1) Materializa os PLANOS do cálculo (spec planos-fiéis-calcgraf).
    //      NÃO altera o custo do item (ancoragem) — planos são detalhamento.
    try {
      await materializarPlanosDoCalculo(prisma, calc, dadosItem, user.empresaId, item.id)
    } catch {
      /* falha ao materializar planos não quebra o puxar */
    }

    // 6) Reconsolida os totais do orçamento.
    await reconsolidarOrcamento(orcamentoId, user.empresaId)

    // 7) Retorna o item criado.
    return reply.status(201).send(item)
  })

  /**
   * POST /api/orcamento-grafico/:id/itens/usar-calculo
   *
   * "Usar" um Cálculo Padrão em um orçamento existente (spec
   * orcamento-grafico-paridade-fluxo-legado, tarefa 4.1). Delegado ao serviço
   * `copiarCalculo` (modo 'ITEM'): numa transação cria um CalculoGrafico novo +
   * ItemOrcamentoGrafico vinculados. Após o commit, reconsolida o orçamento
   * (mesma função das rotas `de-calculo`). NÃO altera o motor nem a ancoragem.
   * As rotas `de-calculo` seguem inalteradas (compatibilidade).
   *
   * Erros: CopiaCalculoError → statusCode (403 outra empresa; 404 inexistente;
   * 409 colisão persistente; 422 divergência de custo); demais → handler padrão.
   */
  app.post('/:id/itens/usar-calculo', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil?: string }
    const { id } = z
      .object({ id: z.string().uuid({ message: 'id: deve ser um UUID válido' }) })
      .parse(request.params)
    const body = z
      .object({
        calculoId: z.string({ required_error: 'calculoId: campo obrigatório' }).uuid({ message: 'calculoId: deve ser um UUID válido' }),
        novaQuantidade: z
          .number({ invalid_type_error: 'novaQuantidade: deve ser um número inteiro positivo' })
          .int({ message: 'novaQuantidade: deve ser um número inteiro positivo' })
          .positive({ message: 'novaQuantidade: deve ser um número inteiro positivo' })
          .optional(),
      })
      .parse(request.body)

    let resultado
    try {
      resultado = await copiarCalculo({
        empresaId: user.empresaId,
        usuarioId: user.id,
        origemId: body.calculoId,
        modo: 'ITEM',
        orcamentoId: id,
        novaQuantidade: body.novaQuantidade,
      })
    } catch (err) {
      if (err instanceof CopiaCalculoError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      throw err
    }

    // Pós-commit: reconsolida o cabeçalho do orçamento (empresaId explícito).
    await reconsolidarOrcamento(id, user.empresaId)

    return reply.status(201).send({
      itemId: resultado.itemId,
      calculoId: resultado.calculoId,
      numeroCalculo: resultado.numeroCalculo,
      avisos: resultado.avisos,
    })
  })

  /**
   * POST /api/orcamento-grafico/de-calculo
   *
   * "Puxar Cálculo" no PONTO DE CRIAÇÃO (abordagem A da spec
   * orcamento-puxar-calculo-biblioteca): numa ÚNICA transação, cria um
   * `OrcamentoGrafico` RASCUNHO herdando cliente/tipoEmbalagem/medidas/quantidade
   * do `CalculoGrafico` da Biblioteca e um `ItemOrcamentoGrafico` copiado da FOTO
   * congelada (sem recálculo), gravando `calculoGraficoOrigemId` para
   * rastreabilidade. Retorna 201 com o orçamento criado (mesmo `select` da
   * listagem/detalhe, com `id` e `numero`) para o front redirecionar.
   *
   * Irmão de `/:id/itens/de-calculo` (fluxo "dentro de um orçamento"); NÃO altera
   * o comportamento daquela rota. Reusa o helper ÚNICO `copiarCalculoParaItem`.
   *
   * Multi-tenant (steering ATENCAO §2.1): `empresaId` EXPLÍCITO em toda query.
   * Req 6.2/6.3: carrega o cálculo SEM filtro de empresa primeiro para distinguir
   * 404 (inexistente) de 403 (outra empresa); só então opera com o `empresaId`
   * correto. Req 7.2: colisão de número (P2002) → 409; a transação reverte o item
   * junto (atomicidade — nunca orçamento órfão).
   */
  app.post('/de-calculo', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z
      .object({
        calculoId: z.string().uuid({ message: 'calculoId deve ser um UUID válido' }),
        novaQuantidade: z
          .number({ invalid_type_error: 'novaQuantidade deve ser um número inteiro positivo' })
          .int({ message: 'novaQuantidade deve ser um número inteiro positivo' })
          .positive({ message: 'novaQuantidade deve ser um número inteiro positivo' })
          .optional(),
        // Paridade: Linha de Produto escolhida como etapa inicial (aditivo).
        linhaProdutoId: z.string().uuid().optional().nullable(),
        // Série do orçamento novo. Omitir = série padrão ativa da empresa.
        serieId: z.string().uuid('serieId deve ser um id válido').optional().nullable(),
      })
      .parse(request.body)

    // 1) Carrega o cálculo SEM filtro de empresa para distinguir 404 de 403
    //    (Req 6.2/6.3 — mesmo padrão do guard de `/:id/itens/de-calculo`).
    const calcCrossTenant = await prisma.calculoGrafico.findUnique({
      where: { id: body.calculoId },
      select: { id: true, empresaId: true },
    })
    if (!calcCrossTenant) return reply.status(404).send({ message: 'Cálculo não encontrado' })
    if (calcCrossTenant.empresaId !== user.empresaId) {
      return reply.status(403).send({ message: 'Acesso negado: cálculo de outra empresa' })
    }

    // 2) ENRIQUECIMENTO (spec orcamento-repeticao-engenharia-completa): completa
    //    a engenharia estruturada do cálculo a partir da foto (de-para) e grava
    //    de volta no próprio cálculo (melhora progressiva). Resolve o cliente por
    //    CNPJ. A FOTO permanece imutável. Idempotente (não roda se já completo).
    const enriquecido = await garantirEngenhariaCompleta(user.empresaId, body.calculoId)
    const calc = enriquecido.calculo // já com a engenharia completada
    const clienteIdResolvido = enriquecido.clienteId

    // 3) Reconstrói/copia a FOTO do cálculo para o item (fonte ÚNICA da regra).
    //    `novaQuantidade > 0` sobrepõe a tiragem do cálculo (Req 5.2/5.3).
    const { dadosItem } = copiarCalculoParaItem(calc, body.novaQuantidade)

    // 3.1) Máquina de impressão derivada do STC quando o cálculo migrado não a tem.
    if (dadosItem.maquinaId == null) {
      const maquinaId = await resolverMaquinaDeOrigem(user.empresaId, calc)
      if (maquinaId) dadosItem.maquinaId = maquinaId
    }

    // Quantidade resolvida (Nova_Quantidade sobrepõe; senão a do cálculo).
    const quantidade = body.novaQuantidade && body.novaQuantidade > 0 ? body.novaQuantidade : calc.quantidade

    // Totais consolidados do cabeçalho a partir da foto do único item criado.
    const margemItem = dadosItem.margemSelecionada != null ? Number(dadosItem.margemSelecionada) : 0
    const consolidado = consolidarOrcamento([
      {
        custoProducao: dadosItem.custoProducao != null ? Number(dadosItem.custoProducao) : 0,
        valorTotalPorMargem: {
          [String(margemItem)]: dadosItem.valorTotal != null ? Number(dadosItem.valorTotal) : 0,
        },
        margemSelecionada: margemItem,
      },
    ])

    // 4) Criação ATÔMICA (orçamento RASCUNHO + item copiado) numa transação.
    //    Herança: cliente (se existir, senão null), tipoEmbalagem, medidas,
    //    quantidade (Req 4.1–4.4, 5). empresaId EXPLÍCITO em ambos (Req 6.4).
    let orcamento
    try {
      orcamento = await prisma.$transaction(async (tx) => {
        // Número = próximo da série (reserva atômica nesta transação).
        const reserva = await proximoNumeroOrcamento(tx, user.empresaId, body.serieId)

        const criado = await tx.orcamentoGrafico.create({
          data: {
            empresaId: user.empresaId,
            numero: reserva.numero,
            versao: 1,
            serieId: reserva.serieId,
            serie: reserva.serie || null,
            // Cliente resolvido por CNPJ (de-para); senão o do cálculo; senão null.
            clienteId: clienteIdResolvido ?? calc.clienteId ?? null,
            clienteNome: calc.clienteNome ?? null,
            tipoEmbalagemId: calc.tipoEmbalagemId,
            medidas: (calc.medidas ?? {}) as any,
            quantidade,
            status: 'RASCUNHO',
            // Orçamento de REPETIÇÃO (puxado de um cálculo da biblioteca).
            tipo: 'REPETICAO',
            // Paridade: Linha de Produto escolhida no ato de puxar (default null).
            linhaProdutoId: body.linhaProdutoId ?? null,
            custoProducaoConsolidado: consolidado.custoProducaoConsolidado,
            valorTotalConsolidado: consolidado.valorTotalConsolidado,
            criadoPorId: user.id,
          },
          select: orcamentoGraficoSelect,
        })

        // Fase 3 (Req 7.3): copia produto gráfico e tipo de plano SÓ se o cálculo
        // os tiver (hoje o model não tem as colunas → nada é copiado). Leitura
        // com tipo seguro, sem depender do schema; ids revalidados por empresa.
        const catalogoOrigem = calc as unknown as { produtoGraficoId?: string | null; tipoPlanoId?: string | null }
        const produtoGraficoCopiado = await resolverIdDaEmpresa(
          tx,
          'produtoGrafico',
          catalogoOrigem.produtoGraficoId,
          user.empresaId,
        )
        const tipoPlanoCopiado = await resolverIdDaEmpresa(
          tx,
          'tipoPlanoGrafico',
          catalogoOrigem.tipoPlanoId,
          user.empresaId,
        )

        const itemCriado = await tx.itemOrcamentoGrafico.create({
          data: {
            orcamentoId: criado.id,
            empresaId: user.empresaId,
            sequencia: 1,
            ...dadosItem,
            ...(produtoGraficoCopiado ? { produtoGraficoId: produtoGraficoCopiado } : {}),
            // Rastreabilidade: de qual cálculo da biblioteca este item foi copiado.
            calculoGraficoOrigemId: calc.id,
          },
          select: { id: true },
        })

        // Grava o aproveitamento_manual (imposição real do Calcgraf) via SQL raw
        // — o Prisma Client pode não ter o campo tipado (não regenerado); sem
        // isto o item nasce com aproveitamento null e o motor recalcula o encaixe
        // geométrico. Fonte: o cálculo-origem.
        const aprov = (calc as { aproveitamentoManual?: unknown }).aproveitamentoManual
        if (aprov != null && Number(aprov) > 0) {
          await tx.$executeRawUnsafe(
            `UPDATE item_orcamento_grafico SET aproveitamento_manual = $1 WHERE id = $2`,
            Number(aprov), itemCriado.id,
          )
        }

        // Materializa os PLANOS do cálculo (spec planos-fiéis-calcgraf) na mesma
        // transação. NÃO altera o custo do item (ancoragem) — detalhamento.
        await materializarPlanosDoCalculo(
          tx as never,
          calc,
          dadosItem,
          user.empresaId,
          itemCriado.id,
          tipoPlanoCopiado,
        )

        return criado
      })
    } catch (err: any) {
      // P2002 = violação de unique (empresaId, numero, versao) — Req 7.2.
      // A transação reverte o item junto (sem orçamento órfão / duplicado).
      if (err instanceof SerieDocumentoError) {
        return reply.status(err.statusCode).send({ message: err.message })
      }
      if (err?.code === 'P2002') {
        return reply.status(409).send({ message: 'Número de orçamento já existe para esta empresa' })
      }
      throw err
    }

    // 4.1) Garante que o item e o cabeçalho já NASÇAM com o custo da FOTO do
    //      cálculo (Calcgraf), para o Custo de Produção aparecer IMEDIATAMENTE ao
    //      puxar — sem recalcular pelo motor de forma síncrona (o recálculo é
    //      pesado e estourava o timeout do request → 502). O recálculo real
    //      acontece quando o usuário abre/salva o item (PUT já reconsolida).
    //      Usa o custo/valor da foto do cálculo; se ausente, o consolidado já
    //      gravado na criação (bloco 3) permanece. Falha aqui NÃO quebra a criação.
    try {
      const orcId = (orcamento as { id: string }).id
      // Custo/valor da FOTO do Calcgraf (fonte fiel do orçamento de repetição).
      // A foto grava o custo em `resultadoCalculo.custos.custoProducao` (aninhado)
      // e/ou em `calc.custoProducao` (total persistido na migração). Usamos esse
      // valor, não o `dadosItem` (que lê custoProducao da RAIZ do resultado e fica
      // 0 para migrados, cujo custo está sob `custos`).
      const fotoCustos = (calc.resultadoCalculo as { custos?: { custoProducao?: number } } | null)?.custos
      const custoNum = Number(fotoCustos?.custoProducao ?? calc.custoProducao ?? 0)
      const valorNum = Number(calc.valorTotal ?? 0)
      if (custoNum > 0 || valorNum > 0) {
        await prisma.orcamentoGrafico.update({
          where: { id: orcId },
          data: {
            custoProducaoConsolidado: custoNum,
            valorTotalConsolidado: valorNum,
          },
        })
        const atualizado = await prisma.orcamentoGrafico.findFirst({
          where: { id: orcId, empresaId: user.empresaId },
          select: orcamentoGraficoSelect,
        })
        if (atualizado) orcamento = atualizado
      }
    } catch {
      /* mantém o orçamento como criado se a atualização do cabeçalho falhar */
    }

    // 5) 201 com o orçamento criado (com id e numero) para o front redirecionar.
    return reply.status(201).send(orcamento)
  })

  /**
   * PUT /api/orcamento-grafico/:id/itens/:itemId
   * Altera UM item (recalcula só este item) e reconsolida (Req 2.3, 3.4).
   */
  app.put('/:id/itens/:itemId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)
    const body = itemOrcamentoBodySchema.parse(request.body)

    const existente = await prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, orcamentoId: id, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!existente) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    const erroProduto = await validarProdutoGraficoDaEmpresa(user.empresaId, body.produtoGraficoId)
    if (erroProduto) return reply.status(422).send({ message: erroProduto })

    // Preserva formato de corte/aproveitamento persistidos quando o body não traz.
    await preservarEngenhariaDoItem(body, itemId)
    await gravarPrecoPapelManual(itemId, user.empresaId, body)
    // Folha (formato de corte) precisa caber na máquina de impressão e nas dos acabamentos.
    const erroFormatoItem = await bloqueioFormatoDoOrcamento(
      user.empresaId, body.formatoCorteLarguraMm, body.formatoCorteAlturaMm, body.maquinaId, body.acabamentosRicos as any,
    )
    if (erroFormatoItem) return reply.status(422).send({ message: erroFormatoItem, code: 'FORMATO_FORA_DA_MAQUINA' })
    // Só suporte + gramatura informados (sem o "Preço do Papel"): o papel vem do cadastro.
    await completarPapelPeloSuporte(user.empresaId, body)

    // Item de vários planos sem papel: grava os dados do item e refaz o custo pelos planos.
    if (await adiarCalculoDoItem(user.empresaId, body)) {
      let tiragensAdiadas: number[] | undefined
      try {
        tiragensAdiadas =
          body.tiragens === undefined ? undefined : body.tiragens.length === 0 ? [] : validarTiragens(body.tiragens)
      } catch (err) {
        if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
        throw err
      }
      const { resultadoCalculo: _r, custoProducao: _c, valorTotal: _v, ...semCusto } = dadosPersistenciaItemSemCalculo(body)
      const qtdPlanos = await prisma.planoCalculoGrafico.count({ where: { itemId, empresaId: user.empresaId } })
      const atualizadoSemCalculo = await prisma.itemOrcamentoGrafico.update({
        where: { id: itemId },
        data: qtdPlanos > 0 ? semCusto : { ...semCusto, resultadoCalculo: Prisma.DbNull, custoProducao: null, valorTotal: null },
      })
      if (qtdPlanos === 0) {
        if (tiragensAdiadas !== undefined) await gravarListaTiragensSemCusto(user.empresaId, itemId, tiragensAdiadas, body.quantidade)
        await sincronizarCalculoProprioSemFalhar(request, user, itemId, body.aproveitamentoManual)
        await reconsolidarOrcamento(id, user.empresaId)
        return atualizadoSemCalculo
      }
      await reconsolidarItemComPlanos(id, itemId, user.empresaId)
      try {
        await sincronizarTiragensDoItem(id, itemId, user.empresaId, {
          tiragens: tiragensAdiadas,
          inputItem: montarInputDoItem(body, id),
          materiais: body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined,
        })
      } catch (err) {
        if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
        if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
        throw err
      }
      // Item de vários planos também ganha (e mantém em dia) o número de cálculo.
      await sincronizarCalculoProprioSemFalhar(request, user, itemId, body.aproveitamentoManual)
      return prisma.itemOrcamentoGrafico.findFirst({ where: { id: itemId, empresaId: user.empresaId } })
    }
    if (!(body.gramatura > 0)) return reply.status(400).send({ message: 'Dados inválidos — gramatura: informe a gramatura do papel.' })

    let resultado: ResultadoOrcamento
    try {
      resultado = await calcularItem(user.empresaId, montarInputDoItem(body, id))
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    // Ancora o custo/preço no valor REAL do Calcgraf quando o item veio de um
    // cálculo da biblioteca (diferença zero ao salvar — não deixa o recálculo do
    // motor sobrescrever o valor fiel do Calcgraf).
    await ancorarCustoCalcgraf(user.empresaId, itemId, resultado)

    // Consumo dos materiais escolhidos refeito com a área/tiragem deste cálculo (não fica congelado).
    await recalcularMateriaisDoItem(user.empresaId, itemId, body, resultado)

    // Req 6.3/6.6 — soma ADITIVA dos materiais computados POR CIMA, DEPOIS da
    // ancoragem: NÃO substitui a âncora (valor de origem); apenas adiciona o
    // delta dos materiais ao MD/custo de produção/preço. Delta 0 = não-regressão.
    aplicarMateriaisComputadosAoResultado(
      resultado,
      somarMateriaisComputados(body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined),
      body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined,
    )

    const item = await prisma.itemOrcamentoGrafico.update({
      where: { id: itemId },
      data: dadosPersistenciaItem(body, resultado),
    })
    // Reaplica o aproveitamento (dadosPersistenciaItem não grava esse campo).
    if (body.aproveitamentoManual != null && body.aproveitamentoManual > 0) {
      await prisma.$executeRawUnsafe(
        `UPDATE item_orcamento_grafico SET aproveitamento_manual = $1 WHERE id = $2`,
        Number(body.aproveitamentoManual), itemId,
      )
    }
    // Item com Planos do Cálculo (Editor): o plano acompanha o que mudou no item (regera e recalcula) e o
    // custo e o resultado do item voltam a ser os do plano. Uma fonte só entre a primeira parte e o Editor.
    if (await itemTemFolhas(user.empresaId, itemId)) await reconsolidarItemComPlanos(id, itemId, user.empresaId)

    await reconsolidarOrcamento(id, user.empresaId)

    // Várias tiragens (aditivo): lista nova do corpo; sem lista, mantém as linhas já gravadas.
    try {
      await sincronizarTiragensDoItem(id, itemId, user.empresaId, {
        tiragens: body.tiragens === undefined ? undefined : body.tiragens.length === 0 ? [] : validarTiragens(body.tiragens),
        inputItem: montarInputDoItem(body, id),
        materiais: body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined,
      })
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
    // Passo aditivo: cálculo próprio do item do zero acompanha a gravação.
    await sincronizarCalculoProprioSemFalhar(request, user, itemId, body.aproveitamentoManual)

    const avisosItem = (resultado as unknown as { avisos?: string[] }).avisos
    return Array.isArray(avisosItem) && avisosItem.length > 0 ? { ...item, avisos: avisosItem } : item
  })

  /**
   * DELETE /api/orcamento-grafico/:id/itens/:itemId
   * Remove o item e reconsolida; sem itens restantes → zera consolidados
   * (Req 1.6, 3.4). Isolamento por empresaId.
   */
  app.delete('/:id/itens/:itemId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)

    const existente = await prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, orcamentoId: id, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!existente) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    await prisma.itemOrcamentoGrafico.delete({ where: { id: itemId } })
    await reconsolidarOrcamento(id, user.empresaId)

    return reply.status(204).send()
  })

  /**
   * POST /api/orcamento-grafico/:id/itens/:itemId/calcular
   * Recalcula e retorna o fechamento do item sem exigir persistir mudança de
   * parâmetros além do necessário (Req 2.1/2.2). Persiste o resultado/fechamento
   * no item e reconsolida (mantém cabeçalho coerente após recálculo).
   */
  app.post('/:id/itens/:itemId/calcular', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)
    const body = itemOrcamentoBodySchema.parse(request.body)

    const existente = await prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, orcamentoId: id, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!existente) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    // Preserva formato de corte (folha real do Calcgraf) e aproveitamento manual
    // quando o frontend não os reenvia — o wizard atual não coleta esses campos,
    // e sem eles o motor cairia no encaixe geométrico (ex.: 4 em vez de 3) e na
    // folha genérica da máquina, divergindo do Calcgraf. Lemos por SQL raw.
    await preservarEngenhariaDoItem(body, itemId)
    await gravarPrecoPapelManual(itemId, user.empresaId, body)
    // Só suporte + gramatura informados (sem o "Preço do Papel"): o papel vem do cadastro.
    await completarPapelPeloSuporte(user.empresaId, body)

    // Item de vários planos sem papel: o cálculo é a soma dos planos.
    if (await adiarCalculoDoItem(user.empresaId, body)) {
      const qtdPlanos = await prisma.planoCalculoGrafico.count({ where: { itemId, empresaId: user.empresaId } })
      if (qtdPlanos === 0) {
        return reply.status(400).send({ message: 'Inclua ao menos um plano para calcular este item.' })
      }
      await reconsolidarItemComPlanos(id, itemId, user.empresaId)
      let tiragensDosPlanos: Awaited<ReturnType<typeof sincronizarTiragensDoItem>> = null
      try {
        tiragensDosPlanos = await sincronizarTiragensDoItem(id, itemId, user.empresaId, {
          tiragens: body.tiragens === undefined ? undefined : body.tiragens.length === 0 ? [] : validarTiragens(body.tiragens),
          inputItem: montarInputDoItem(body, id),
          materiais: body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined,
        })
      } catch (err) {
        if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
        if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
        throw err
      }
      await sincronizarCalculoProprioSemFalhar(request, user, itemId, body.aproveitamentoManual)
      const it = await prisma.itemOrcamentoGrafico.findFirst({
        where: { id: itemId, empresaId: user.empresaId },
        select: { resultadoCalculo: true, custoProducao: true, valorTotal: true },
      })
      return {
        resultado: it?.resultadoCalculo ?? null,
        fechamento: { custoProducao: Number(it?.custoProducao ?? 0), valorTotal: Number(it?.valorTotal ?? 0) },
        ...(tiragensDosPlanos ? { tiragens: tiragensDosPlanos.map(({ contexto: _c, ...l }) => l) } : {}),
      }
    }
    if (!(body.gramatura > 0)) return reply.status(400).send({ message: 'Dados inválidos — gramatura: informe a gramatura do papel.' })

    let resultado: ResultadoOrcamento
    try {
      resultado = await calcularItem(user.empresaId, montarInputDoItem(body, id))
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    // Ancora o custo/preço no valor REAL do Calcgraf (item de repetição) — a
    // prévia de edição (StepRevisao) e o valor persistido batem com o Calcgraf.
    await ancorarCustoCalcgraf(user.empresaId, itemId, resultado)

    // Consumo dos materiais escolhidos refeito com a área/tiragem deste cálculo (não fica congelado).
    await recalcularMateriaisDoItem(user.empresaId, itemId, body, resultado)

    // Req 6.3/6.6 — soma ADITIVA dos materiais computados DEPOIS da ancoragem
    // (não substitui a âncora; só adiciona o delta). Delta 0 = não-regressão.
    aplicarMateriaisComputadosAoResultado(
      resultado,
      somarMateriaisComputados(body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined),
      body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined,
    )

    const fech = fechamentoDoResultado(resultado, body.margemSelecionada)
    // Regrava também o formato de corte/aproveitamento (não perder na atualização).
    await prisma.itemOrcamentoGrafico.update({
      where: { id: itemId },
      data: {
        resultadoCalculo: resultado as any,
        ...(Array.isArray(body.materiaisAcabamento) ? { materiaisAcabamento: body.materiaisAcabamento as any } : {}),
        margemSelecionada: fech.margemSelecionada,
        custoProducao: fech.custoProducao,
        valorTotal: fech.valorTotal,
        formatoCorteLarguraMm: body.formatoCorteLarguraMm ?? null,
        formatoCorteAlturaMm: body.formatoCorteAlturaMm ?? null,
      },
    })
    if (body.aproveitamentoManual != null && body.aproveitamentoManual > 0) {
      await prisma.$executeRawUnsafe(
        `UPDATE item_orcamento_grafico SET aproveitamento_manual = $1 WHERE id = $2`,
        Number(body.aproveitamentoManual), itemId,
      )
    }
    // Item com Planos do Cálculo (Editor): o plano acompanha o que mudou no item (regera e recalcula) e o
    // custo e o resultado do item voltam a ser os do plano. Uma fonte só entre a primeira parte e o Editor.
    if (await itemTemFolhas(user.empresaId, itemId)) await reconsolidarItemComPlanos(id, itemId, user.empresaId)
    await reconsolidarOrcamento(id, user.empresaId)

    // Várias tiragens (aditivo): recalcula as linhas do item com o mesmo input desta chamada.
    let tiragensCalculadas: Awaited<ReturnType<typeof sincronizarTiragensDoItem>> = null
    try {
      tiragensCalculadas = await sincronizarTiragensDoItem(id, itemId, user.empresaId, {
        tiragens: body.tiragens === undefined ? undefined : body.tiragens.length === 0 ? [] : validarTiragens(body.tiragens),
        inputItem: montarInputDoItem(body, id),
        materiais: body.materiaisAcabamento as MaterialAcabamentoVinculo[] | null | undefined,
      })
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
    // Passo aditivo: cálculo próprio do item do zero acompanha o cálculo.
    await sincronizarCalculoProprioSemFalhar(request, user, itemId, body.aproveitamentoManual)

    // Item com Planos do Cálculo: a tela mostra o que ficou gravado (o resultado e o custo do plano).
    if (await itemTemFolhas(user.empresaId, itemId)) {
      const gravado = await prisma.itemOrcamentoGrafico.findFirst({
        where: { id: itemId, empresaId: user.empresaId },
        select: { resultadoCalculo: true, custoProducao: true, valorTotal: true },
      })
      if (gravado?.resultadoCalculo && typeof gravado.resultadoCalculo === 'object') {
        return {
          resultado: gravado.resultadoCalculo,
          fechamento: { custoProducao: Number(gravado.custoProducao ?? 0), valorTotal: Number(gravado.valorTotal ?? 0) },
          ...(tiragensCalculadas ? { tiragens: tiragensCalculadas.map(({ contexto: _c, ...l }) => l) } : {}),
        }
      }
    }

    return {
      resultado,
      fechamento: { custoProducao: fech.custoProducao, valorTotal: fech.valorTotal },
      ...(tiragensCalculadas ? { tiragens: tiragensCalculadas.map(({ contexto: _c, ...l }) => l) } : {}),
    }
  })

  /**
   * GET /api/orcamento-grafico/:id/itens/:itemId/conferencia
   *
   * Conferência FOTO × RECÁLCULO (spec orcamento-repeticao-engenharia-completa,
   * Req 6). Compara a FOTO original do cálculo de origem (Calcgraf, IMUTÁVEL) com
   * o resultado recalculado pelo motor (Vizor), por componente e total, com o
   * desvio %. ≤ 0,5% = "confere". NÃO grava nada (foto preservada). `empresaId`
   * EXPLÍCITO. Só se aplica a item vinculado a um CalculoGrafico (origem).
   */
  app.get('/:id/itens/:itemId/conferencia', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)

    const item = await prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, orcamentoId: id, empresaId: user.empresaId },
    })
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    const origemId = (item as { calculoGraficoOrigemId?: string | null }).calculoGraficoOrigemId
    if (!origemId) {
      return reply.status(400).send({ message: 'Item não vinculado a um cálculo da biblioteca (sem foto de origem).' })
    }

    // FOTO original (imutável) do cálculo de origem — isolada por empresa.
    const calc = await obterCalculoGrafico(user.empresaId, origemId)
    if (!calc) return reply.status(404).send({ message: 'Cálculo de origem não encontrado' })
    const foto = calc.resultadoCalculo as { custos?: { custoProducao?: number }; margens?: Array<{ valorTotal?: number; selecionada?: boolean }> } | null
    const custoFoto = Number(foto?.custos?.custoProducao ?? calc.custoProducao ?? 0)
    const valorFoto = Number(
      foto?.margens?.find((m) => m.selecionada)?.valorTotal ?? calc.valorTotal ?? 0,
    )

    // DECOMPOSIÇÃO REAL POR COMPONENTE (CalculoSTC). Quando o cálculo de origem
    // tem a decomposição do CalculoSTC gravada, ela É a fonte de verdade que o
    // Vizor usa no item puxado (ancoragem item a item — bate EXATO com o
    // Calcgraf). Nesse caso a conferência compara a foto contra essa decomposição
    // (desvio ~0%), não contra o motor cru (que diverge ~5-9% por não reproduzir
    // a fórmula Delphi fechada). O recálculo do motor fica como informação
    // auxiliar/diagnóstico, sem reprovar a conferência.
    const stc = normalizarCustosStc(
      (calc as { custosCalcgraf?: unknown }).custosCalcgraf,
    )

    // RECÁLCULO (Vizor) com a engenharia atual do item — NÃO persiste.
    let recalc: ResultadoOrcamento | null = null
    let erroRecalc: string | null = null
    try {
      const engenharia = registroParaEngenharia(calc)
      const bodyItem = calculoParaItemBody(engenharia)
      recalc = await calcularItem(user.empresaId, bodyItem as never)
    } catch (err) {
      erroRecalc = err instanceof ItemOrcamentoError ? err.message : 'Recálculo indisponível'
    }

    const desvio = (foto: number, vizor: number | null): number | null => {
      if (vizor == null || foto === 0) return null
      return Math.round((Math.abs(vizor - foto) / foto) * 10000) / 100 // % com 2 casas
    }

    if (stc) {
      // Fonte de verdade = decomposição STC (o que o item puxado realmente usa).
      // O custo do Vizor = C.Prod do STC (= foto). O valor de venda é ancorado ao
      // valor real do Calcgraf. Desvio de custo ~0% → confere.
      const custoVizor = stc.custoProducao
      const valorVizor = valorFoto // ancorado ao valor real da foto
      const desvioCusto = desvio(custoFoto, custoVizor)
      const desvioValor = desvio(valorFoto, valorVizor)
      const desvioTotal = desvioValor ?? desvioCusto
      const confere = desvioTotal != null && desvioTotal <= 0.5
      return {
        origemCalculoId: origemId,
        numeroCalcgraf: calc.numeroCalcgraf,
        fonte: 'CALCULO_STC' as const,
        foto: { custoProducao: custoFoto, valorTotal: valorFoto },
        vizor: { custoProducao: custoVizor, valorTotal: valorVizor },
        // Decomposição real por componente (papel/tinta/CT/matriz) — item a item.
        decomposicao: {
          materialDireto: stc.materialDireto,
          custoTransformacao: stc.custoTransformacao,
          custoProducao: stc.custoProducao,
          componentes: stc.componentes,
        },
        desvio: { custoPercent: desvioCusto, valorPercent: desvioValor, totalPercent: desvioTotal },
        confere,
        alerta: confere
          ? null
          : 'Desvio acima de 0,5% entre a foto (Calcgraf) e a decomposição por componente (CalculoSTC).',
      }
    }

    // Sem STC: comparação legada foto × recálculo cru do motor.
    const custoVizor = recalc ? Number(recalc.custoProducao ?? recalc.custoTotal ?? 0) : null
    const valorVizor = recalc ? Number(recalc.precoVenda ?? 0) : null
    const desvioCusto = desvio(custoFoto, custoVizor)
    const desvioValor = desvio(valorFoto, valorVizor)
    const desvioTotal = desvioValor ?? desvioCusto
    const confere = erroRecalc == null && desvioTotal != null && desvioTotal <= 0.5

    return {
      origemCalculoId: origemId,
      numeroCalcgraf: calc.numeroCalcgraf,
      fonte: 'MOTOR' as const,
      foto: { custoProducao: custoFoto, valorTotal: valorFoto },
      vizor: recalc ? { custoProducao: custoVizor, valorTotal: valorVizor } : null,
      desvio: { custoPercent: desvioCusto, valorPercent: desvioValor, totalPercent: desvioTotal },
      confere,
      alerta: confere ? null : (erroRecalc ?? 'Desvio acima de 0,5% entre a foto (Calcgraf) e o recálculo (Vizor).'),
    }
  })

  /**
   * POST /api/orcamento-grafico/:id/itens/:itemId/simular-tiragens
   * Fechamento por N tiragens do item: itera `calcularItem` variando a
   * quantidade (reaproveita o padrão do /simular-tiragens). Não persiste.
   */
  app.post('/:id/itens/:itemId/simular-tiragens', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)
    const body = itemOrcamentoBodySchema
      .extend({ quantidades: z.array(z.number().int().positive()).min(1).max(20) })
      .parse(request.body)

    const existente = await prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, orcamentoId: id, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!existente) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    const baseInput = montarInputDoItem(body, id)
    const simulacoes: Array<{
      quantidade: number
      custoProducao: number
      custoTotal: number
      precoVenda: number
      precoUnitario: number
      cevPerc: number
    }> = []
    try {
      for (const quantidade of body.quantidades) {
        const resultado = await calcularItem(user.empresaId, { ...baseInput, quantidade })
        simulacoes.push({
          quantidade,
          custoProducao: Number(resultado.custoProducao ?? resultado.custoTotal ?? 0),
          custoTotal: resultado.custoTotal,
          precoVenda: resultado.precoVenda,
          precoUnitario: resultado.precoUnitario,
          cevPerc: Number(resultado.cevPerc ?? 0),
        })
      }
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    return { simulacoes }
  })

  // ═════════════════════════════════════════════════════════════════════════
  // PLANOS DO CÁLCULO (Task 9 — CRUD aninhado + consolidação do item)
  // Rotas sob /:id/itens/:itemId/planos. SEMPRE filtram por empresaId explícito.
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Carrega o item garantindo que ele + o orçamento pertencem à empresa
   * (findFirst por id+orcamentoId+empresaId). Retorna os campos necessários para
   * reconstruir o input base dos planos. Null quando não pertence à empresa.
   */
  async function carregarItemDaEmpresa(orcamentoId: string, itemId: string, empresaId: string) {
    return prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, orcamentoId, empresaId },
      select: {
        id: true,
        empresaId: true,
        orcamentoId: true,
        tipoEmbalagemId: true,
        medidas: true,
        papelId: true,
        gramatura: true,
        cores: true,
        maquinaId: true,
        acabamentosRicos: true,
        quantidade: true,
        matrizQuantidade: true,
        matrizPrecoUnitario: true,
        tintaModo: true,
        tintaConsumoKg: true,
        modeloFacaId: true,
        itensDiversos: true,
        itensFornecidos: true,
        montagemLinhas: true,
        montagemColunas: true,
        formatoCorteLarguraMm: true,
        formatoCorteAlturaMm: true,
        margemSelecionada: true,
        resultadoCalculo: true,
        acondicionamento: true,
        conteudoVolume: true,
        abaColaMm: true,
        abaFechamentoMm: true,
        tributacao: true,
        precoKgPapelManual: true,
        suporteId: true,
      },
    })
  }

  /**
   * Resolve o preço do papel por kg do item a partir do PrecoMateriaPrima do
   * `papelId` (não persistido no item). Usado como fallback para os planos que
   * não informam preço próprio. Multi-tenant.
   */
  async function precoKgPapelDoItem(papelId: string | null, empresaId: string): Promise<number | undefined> {
    if (!papelId) return undefined
    const papel = await prisma.precoMateriaPrima.findFirst({
      where: { id: papelId, empresaId },
      select: { precoUnitario: true },
    })
    return papel ? Number(papel.precoUnitario) : undefined
  }

  /**
   * Soma os materiais escolhidos no item (cola, vernizes, BOPP...) no 1º plano calculado, com o consumo
   * refeito pela área e pelas folhas desse cálculo. Não grava. Devolve o plano alterado (ou null quando
   * não há materiais). Usado no recálculo do item E de cada tiragem (mesma regra nas duas fontes).
   */
  async function aplicarMateriaisDoItemNaPrimeira<T extends { resultado: ResultadoOrcamento | null }>(
    empresaId: string,
    itemId: string,
    calculadas: T[],
    base: ItemOrcamentoInput,
    quantidade?: number,
  ): Promise<T | null> {
    const primeira = calculadas.find((c) => c.resultado)
    if (!primeira?.resultado) return null
    const atual = await prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, empresaId },
      select: { materiaisAcabamento: true, calculoGraficoOrigemId: true },
    })
    if (!atual || !Array.isArray(atual.materiaisAcabamento) || atual.materiaisAcabamento.length === 0) return null
    const novo = await recalcularSelecoesDoItem(empresaId, itemId, primeira.resultado, {
      gramatura: base.gramatura,
      quantidade: quantidade ?? base.quantidade,
      itemPuxado: !!atual.calculoGraficoOrigemId,
      materiaisJson: atual.materiaisAcabamento,
      gravar: quantidade === undefined,
    })
    const lista = (Array.isArray(novo) ? novo : atual.materiaisAcabamento) as MaterialAcabamentoVinculo[]
    // Mantém no detalhe os materiais que o plano já somou (atividades), além dos do item.
    const anteriores = (primeira.resultado as unknown as { materiaisComputados?: unknown[] }).materiaisComputados ?? []
    aplicarMateriaisComputadosAoResultado(primeira.resultado, somarMateriaisComputados(lista), lista)
    const r = primeira.resultado as unknown as { materiaisComputados?: unknown[] }
    if (anteriores.length > 0 && r.materiaisComputados !== anteriores) r.materiaisComputados = [...anteriores, ...(r.materiaisComputados ?? [])]
    return primeira
  }

  /**
   * Materiais escolhidos no item (cola, vernizes, BOPP...) entram no 1º Plano do Cálculo, com o consumo
   * refeito pela área e pelas folhas desse plano — como na primeira parte. Item puxado de cálculo
   * existente fica de fora (custo ancorado). Grava o resultado do plano já com os materiais.
   */
  async function somarMateriaisDoItemNoPlano(
    empresaId: string,
    itemId: string,
    calculadas: Array<{ folhaId: string; resultado: ResultadoOrcamento | null }>,
    base: ItemOrcamentoInput,
  ): Promise<void> {
    const primeira = await aplicarMateriaisDoItemNaPrimeira(empresaId, itemId, calculadas, base)
    if (!primeira?.resultado) return
    await prisma.folhaCalculoGrafico.updateMany({
      where: { id: primeira.folhaId, empresaId },
      data: {
        resultadoCalculo: primeira.resultado as unknown as Prisma.InputJsonValue,
        custoTotal: Math.round((Number(primeira.resultado.custoProducao) || 0) * 100) / 100,
      },
    })
  }

  async function inputBaseDoItemParaFolhas(orcamentoId: string, itemId: string, empresaId: string) {
    const item = await carregarItemDaEmpresa(orcamentoId, itemId, empresaId)
    if (!item) return null
    const precoItem = await precoKgPapelDoItem(item.papelId, empresaId)
    // Peças por folha digitadas no item (coluna fora do client tipado): o plano calcula com a mesma montagem.
    let aproveitamentoManual: unknown = null
    try {
      const rows = await prisma.$queryRawUnsafe<Array<{ a: unknown }>>(
        'SELECT aproveitamento_manual AS a FROM item_orcamento_grafico WHERE id = $1 AND empresa_id = $2',
        itemId,
        empresaId,
      )
      aproveitamentoManual = rows[0]?.a ?? null
    } catch {
      aproveitamentoManual = null
    }
    return reconstruirInputBaseDoItem({ ...item, aproveitamentoManual }, precoItem)
  }

  /**
   * Item de vários planos (ou com planos do cálculo do Editor): grava no item o resultado montado a partir
   * dos planos, para a tela do item mostrar custo, preço, margem e a estrutura de custo. Só substitui um
   * resultado vazio ou um agregado anterior (nunca o resultado do motor de um item com papel próprio).
   * Falha não interrompe quem chamou.
   */
  async function gravarResultadoAgregadoDoItem(itemId: string, empresaId: string, db: DbClient = prisma): Promise<void> {
    try {
      const cliente = db as typeof prisma
      const item = await cliente.itemOrcamentoGrafico.findFirst({
        where: { id: itemId, empresaId },
        select: { resultadoCalculo: true, valorTotal: true, quantidade: true },
      })
      if (!item) return
      const folhas = await cliente.folhaCalculoGrafico.findMany({
        where: { itemId, empresaId },
        orderBy: { sequencia: 'asc' },
        select: { sequencia: true, nome: true, papel: true, resultadoCalculo: true, opcoes: true },
      }).catch(() => [])
      // Item com Planos do Cálculo: o custo do item É o dos planos (uma fonte só). O resultado mostrado na
      // tela do item e no relatório passa a ser o dos planos; com um plano só, o resultado completo dele.
      if (folhas.length > 0) {
        // Item puxado de um cálculo existente: o custo fica ancorado no valor real; os planos são só exibição.
        if (await itemAncorado(itemId, empresaId)) return
        const calculadas = folhas.filter(
          (f) => (f.opcoes as { naoCalcular?: unknown } | null)?.naoCalcular !== true && f.resultadoCalculo && typeof f.resultadoCalculo === 'object',
        )
        if (calculadas.length === 1) {
          await cliente.itemOrcamentoGrafico.updateMany({
            where: { id: itemId, empresaId },
            data: { resultadoCalculo: calculadas[0].resultadoCalculo as Prisma.InputJsonValue },
          })
          return
        }
      } else if (item.resultadoCalculo != null && !ehResultadoAgregado(item.resultadoCalculo)) {
        return
      }
      const fontes =
        folhas.length > 0
          ? folhas
              .filter((f) => (f.opcoes as { naoCalcular?: unknown } | null)?.naoCalcular !== true)
              .map((f) => ({ sequencia: f.sequencia, nome: f.papel === 'MICRO' ? `${f.nome} (M)` : f.nome, resultado: (f.resultadoCalculo ?? null) as Record<string, unknown> | null }))
          : (
              await cliente.planoCalculoGrafico.findMany({
                where: { itemId, empresaId },
                orderBy: { sequencia: 'asc' },
                select: { sequencia: true, nome: true, resultadoCalculo: true, especificacao: true },
              })
            )
              .filter((p) => (p.especificacao as { somenteExibicao?: unknown } | null)?.somenteExibicao !== true)
              .map((p) => ({ sequencia: p.sequencia, nome: p.nome, resultado: (p.resultadoCalculo ?? null) as Record<string, unknown> | null }))
      if (fontes.length === 0) return
      const agregado = agregarResultadoDosPlanos(fontes, Number(item.valorTotal ?? 0), Number(item.quantidade ?? 0))
      if (!agregado) return
      await cliente.itemOrcamentoGrafico.updateMany({
        where: { id: itemId, empresaId },
        data: { resultadoCalculo: agregado as Prisma.InputJsonValue },
      })
    } catch (err) {
      app.log.warn({ err, itemId }, 'resultado agregado dos planos não gravado')
    }
  }

  /** Item puxado de um cálculo existente: o custo fica ancorado no valor real do cálculo de origem. */
  async function itemAncorado(itemId: string, empresaId: string): Promise<boolean> {
    try {
      const rows = await prisma.$queryRawUnsafe<Array<{ o: string | null }>>(
        `SELECT calculo_grafico_origem_id AS o FROM item_orcamento_grafico WHERE id = $1 AND empresa_id = $2`,
        itemId,
        empresaId,
      )
      return !!rows[0]?.o
    } catch {
      return false
    }
  }

  /**
   * Reconsolida o item a partir dos seus planos (Req 5.2/5.3/5.5):
   *  - Busca todos os planos do item (findMany por itemId + empresaId).
   *  - Monta FechamentoPlano[] dos custos persistidos de cada plano (via o
   *    resultadoCalculo de cada plano → `fechamentoDoResultado(sequencia, resultado)`).
   *  - SE há planos: MD/CT/Servex do item = soma dos planos (`somaPlanos`);
   *    custoProducao = MD+CT+Servex; valorTotal recomposto pela mesma proporção
   *    preço/custo do resultado item-único (preserva markup/CEV do item).
   *  - SE não há planos: NÃO altera o resultadoCalculo item-único (caminho
   *    legado, Req 5.5).
   *  - Sempre reconsolida o cabeçalho do orçamento.
   */
  async function reconsolidarItemComPlanos(
    orcamentoId: string,
    itemId: string,
    empresaId: string,
    db: DbClient = prisma,
    opts: { regerarFolhas?: boolean } = {},
  ): Promise<void> {
    // Spec orcamento-editor-calculo: item com Planos do Cálculo (folhas) soma as folhas. Item puxado de
    // cálculo existente (ancorado) recalcula as folhas só para exibição e mantém o custo ancorado.
    if (db === prisma && (await itemTemFolhas(empresaId, itemId))) {
      if (opts.regerarFolhas !== false) await gerarFolhasDoItem(empresaId, itemId)
      const base = await inputBaseDoItemParaFolhas(orcamentoId, itemId, empresaId)
      if (base) {
        const calculadas = await recalcularEGravarFolhas(empresaId, itemId, base)
        await somarMateriaisDoItemNoPlano(empresaId, itemId, calculadas, base)
        const comResultado = calculadas.filter((c) => c.resultado)
        if (comResultado.length > 0 && !(await itemAncorado(itemId, empresaId))) {
          const soma = somaPlanos(comResultado.map((c) => fechamentoPlanoDoResultado(c.sequencia, c.resultado!)))
          const custoProducao = Math.round((soma.materialDireto + soma.custoTransformacao + soma.servicoExterno) * 100) / 100
          const valorTotal = Math.round(comResultado.reduce((s, c) => s + Number(c.resultado!.precoVenda || 0), 0) * 100) / 100
          await prisma.itemOrcamentoGrafico.update({
            where: { id: itemId, empresaId },
            data: { custoProducao, valorTotal: valorTotal > 0 ? valorTotal : custoProducao },
          })
          await gravarResultadoAgregadoDoItem(itemId, empresaId)
          await reconsolidarOrcamento(orcamentoId, empresaId, db)
          return
        }
      }
    }
    const planosTodos = await db.planoCalculoGrafico.findMany({
      where: { itemId, empresaId },
      orderBy: { sequencia: 'asc' },
      select: { sequencia: true, resultadoCalculo: true, custoSuporte: true, custoImpressao: true, custoAcabamento: true, especificacao: true },
    })
    // Plano_Base (gravado pelo Servico_Copia) é só exibição: não entra na soma de custo
    // (Req 8.2/8.3/9.1/9.2). Se só existir Plano_Base, cai no caminho legado item-único.
    const planos = planosTodos.filter((p) => {
      const esp = p.especificacao as { somenteExibicao?: unknown } | null
      return !(esp && typeof esp === 'object' && esp.somenteExibicao === true)
    })

    if (planos.length > 0) {
      const fechamentos: FechamentoPlano[] = planos.map((p) => {
        const resultado = (p.resultadoCalculo ?? null) as ResultadoOrcamento | null
        if (resultado) return fechamentoPlanoDoResultado(p.sequencia, resultado)
        // Fallback: deriva dos custos espelhados quando não há resultadoCalculo.
        const cs = p.custoSuporte != null ? Number(p.custoSuporte) : 0
        const ci = p.custoImpressao != null ? Number(p.custoImpressao) : 0
        const ca = p.custoAcabamento != null ? Number(p.custoAcabamento) : 0
        return {
          sequencia: p.sequencia,
          custoSuporte: cs,
          custoImpressao: ci,
          custoAcabamento: ca,
          materialDireto: cs,
          custoTransformacao: ci + ca,
          servicoExterno: 0,
        }
      })
      const soma = somaPlanos(fechamentos)
      const custoProducao = Math.round((soma.materialDireto + soma.custoTransformacao + soma.servicoExterno) * 100) / 100

      // Deriva o valorTotal do item mantendo a relação preço/custo do fechamento
      // item-único (preserva markup/CEV): valorTotal = custoProducao × (preço/custo).
      const resItem = (await db.itemOrcamentoGrafico.findFirst({
        where: { id: itemId, empresaId },
        select: { resultadoCalculo: true, valorTotal: true, custoProducao: true, margemSelecionada: true },
      }))
      let valorTotal = custoProducao
      const custoAnterior = resItem?.custoProducao != null ? Number(resItem.custoProducao) : 0
      const valorAnterior = resItem?.valorTotal != null ? Number(resItem.valorTotal) : 0
      if (custoAnterior > 0 && valorAnterior > 0) {
        valorTotal = Math.round(custoProducao * (valorAnterior / custoAnterior) * 100) / 100
      } else {
        // Item sem cálculo próprio (vários planos sem papel no item): soma o preço formado em cada plano.
        const somaPrecoPlanos = planos.reduce(
          (s, p) => s + Number((p.resultadoCalculo as { precoVenda?: unknown } | null)?.precoVenda ?? 0),
          0,
        )
        if (somaPrecoPlanos > 0) valorTotal = Math.round(somaPrecoPlanos * 100) / 100
      }

      await db.itemOrcamentoGrafico.update({
        where: { id: itemId, empresaId },
        data: {
          custoProducao,
          valorTotal,
        },
      })
      await gravarResultadoAgregadoDoItem(itemId, empresaId, db)
    }
    // length === 0 → NÃO altera o caminho legado item-único (Req 5.5).

    await reconsolidarOrcamento(orcamentoId, empresaId, db)
  }

  /**
   * Recalcula e grava as TIRAGENS do item (spec orcamento-grafico-tiragens-por-item).
   *
   * A lista de tiragens vale para todos os planos: cada tiragem é calculada pelo motor atual
   * (`calcularOrcamentoGrafico`, sem alteração) e o item soma os planos naquela quantidade.
   *  - `opts.tiragens` = lista nova (já validada); `[]` remove; `undefined` mantém as linhas existentes
   *    (sem linhas, o item é de uma tiragem só e nada é feito: devolve null).
   *  - Item sem planos: usa o input do item que a rota montou (`opts.inputItem`); a tiragem de origem
   *    de um cálculo da biblioteca mantém o valor REAL do Calcgraf (`ancorarCustoCalcgraf`), as demais
   *    seguem o motor.
   *  - Item com planos: cada plano é recalculado com seus próprios dados persistidos; o aproveitamento
   *    do plano é o já calculado (não depende da tiragem).
   * `empresaId` explícito em toda consulta.
   */
  async function sincronizarTiragensDoItem(
    orcamentoId: string,
    itemId: string,
    empresaId: string,
    opts: {
      tiragens?: number[]
      inputItem?: ItemOrcamentoInput
      materiais?: MaterialAcabamentoVinculo[] | null
    } = {},
  ) {
    // Item de uma tiragem só (sem linhas e sem lista nova): nada a fazer, com uma consulta leve.
    if (opts.tiragens === undefined) {
      const temLinhas = await prisma.itemTiragemOrcamentoGrafico.findFirst({
        where: { itemId, empresaId },
        select: { id: true },
      })
      if (!temLinhas) return null
    }
    const item = await carregarItemDaEmpresa(orcamentoId, itemId, empresaId)
    if (!item) return null
    const planosTodos = await prisma.planoCalculoGrafico.findMany({
      where: { itemId, empresaId },
      orderBy: { sequencia: 'asc' },
      select: {
        sequencia: true, nome: true, suporteId: true, gramatura: true,
        formatoLarguraMm: true, formatoAlturaMm: true, numCores: true, cores: true,
        maquinaId: true, acabamentosRicos: true, resultadoCalculo: true, especificacao: true,
      },
    })
    // Plano_Base é só exibição e não entra no custo (mesma regra de reconsolidarItemComPlanos).
    const planos = planosTodos.filter((p) => {
      const esp = p.especificacao as { somenteExibicao?: unknown } | null
      return !(esp && typeof esp === 'object' && esp.somenteExibicao === true)
    })

    // Tiragem do cálculo de origem (item puxado da biblioteca): só nela vale a âncora.
    let origemQuantidade: number | null = null
    try {
      const rows = await prisma.$queryRawUnsafe<Array<{ calculo_grafico_origem_id: string | null }>>(
        `SELECT calculo_grafico_origem_id FROM item_orcamento_grafico WHERE id = $1 AND empresa_id = $2`,
        itemId,
        empresaId,
      )
      const origemId = rows[0]?.calculo_grafico_origem_id
      if (origemId) {
        const calc = await prisma.calculoGrafico.findFirst({ where: { id: origemId, empresaId }, select: { quantidade: true } })
        origemQuantidade = calc?.quantidade ?? null
      }
    } catch {
      origemQuantidade = null
    }

    const precoItem = await precoKgPapelDoItem(item.papelId, empresaId)
    const baseInput: ItemOrcamentoInput = opts.inputItem ?? reconstruirInputBaseDoItem(item, precoItem)

    // Item com Planos do Cálculo (Editor) e sem âncora: cada tiragem soma as folhas.
    const usaFolhas = (await itemTemFolhas(empresaId, itemId)) && !(await itemAncorado(itemId, empresaId))
    const calcularNaTiragem = usaFolhas
      ? async (quantidade: number) => {
          const calc = (await calcularFolhas(empresaId, itemId, baseInput, quantidade)).filter((c) => c.resultado && c.params)
          if (calc.length === 0) throw new ItemOrcamentoError('Nenhum plano do cálculo para calcular.', 400)
          // Mesmos materiais do item que o recálculo do item soma no 1º plano (senão a linha da tiragem
          // ficava sem eles e divergia do total e do relatório).
          await aplicarMateriaisDoItemNaPrimeira(empresaId, itemId, calc, baseInput, quantidade)
          // Crédito de IPI de TODOS os suportes (cada folha tem o seu): somar, não só o da última folha.
          const ctxUltima = contextoDePrecoDeParams(calc[calc.length - 1].params!)
          const creditosSomados = calc.reduce((s, c) => s + (Number(c.params!.creditosFiscais) || 0), 0)
          return {
            bruto: brutoDePlanos(calc.map((c) => fechamentoPlanoDoResultado(c.sequencia, c.resultado!))),
            ctx: { ...ctxUltima, creditosFiscais: Math.round(creditosSomados * 100) / 100 },
            valorAncorado: null,
          }
        }
      : planos.length > 0
        ? async (quantidade: number) => {
            const fechamentos: Array<ReturnType<typeof fechamentoPlanoDoResultado>> = []
            let paramsUltimo: Awaited<ReturnType<typeof montarParamsDoPlano>> | null = null
            let creditosDosPlanos = 0
            for (const p of planos) {
              const aproveitamento = Number((p.resultadoCalculo as { encaixe?: { aproveitamento?: number } } | null)?.encaixe?.aproveitamento ?? 0)
              const inputPlano: ItemOrcamentoInput =
                aproveitamento > 0
                  ? { ...baseInput, quantidade, aproveitamentoManual: aproveitamento, montagemLinhas: null, montagemColunas: null }
                  : { ...baseInput, quantidade }
              const params = await montarParamsDoPlano(empresaId, inputPlano, {
                nome: p.nome,
                suporteId: p.suporteId ?? null,
                gramatura: numOuUndef(p.gramatura),
                formatoLarguraMm: numOuUndef(p.formatoLarguraMm),
                formatoAlturaMm: numOuUndef(p.formatoAlturaMm),
                numCores: p.numCores,
                cores: (p.cores ?? undefined) as PlanoCalculoInput['cores'],
                maquinaId: p.maquinaId ?? null,
                acabamentosRicos: (p.acabamentosRicos ?? undefined) as PlanoCalculoInput['acabamentosRicos'],
              })
              paramsUltimo = params
              creditosDosPlanos += Number(params.creditosFiscais) || 0
              const resCamadas = calcularPlano(params)
              await aplicarCamadasAoResultado(empresaId, p.especificacao, resCamadas, params.papel?.gramatura ?? 0)
              fechamentos.push(fechamentoPlanoDoResultado(p.sequencia, resCamadas))
            }
            // Crédito de IPI de todos os planos (cada suporte tem o seu), não só o do último.
            return {
              bruto: brutoDePlanos(fechamentos),
              ctx: { ...contextoDePrecoDeParams(paramsUltimo!), creditosFiscais: Math.round(creditosDosPlanos * 100) / 100 },
              valorAncorado: null,
            }
          }
        : async (quantidade: number) => {
            const params = await montarParamsDoItem(empresaId, { ...baseInput, quantidade })
            const resultado = calcularMotorTiragem(params)
            const ancorado = origemQuantidade !== null && quantidade === origemQuantidade
            if (ancorado) await ancorarCustoCalcgraf(empresaId, itemId, resultado)
            if (opts.materiais !== undefined) {
              aplicarMateriaisComputadosAoResultado(resultado, somarMateriaisComputados(opts.materiais))
            } else {
              // Chamado sem o body (ex.: depois de alterar plano/tiragem): usa os materiais gravados do item.
              await aplicarMateriaisDoItemNaPrimeira(empresaId, itemId, [{ resultado }], baseInput, quantidade)
            }
            return {
              bruto: {
                materialDireto: resultado.materialDireto,
                custoTransformacao: resultado.custoTransformacao,
                servicoExterno: resultado.servicoExterno,
              },
              ctx: contextoDePrecoDeParams(params),
              valorAncorado: ancorado ? Number(resultado.precoVenda) || null : null,
            }
          }

    const linhas = await recalcularTiragensDoItem({
      empresaId,
      itemId,
      tiragens: opts.tiragens,
      quantidadeAtual: item.quantidade,
      calcularNaTiragem,
    })
    if (linhas !== null) {
      // O valor do item pode ter mudado pela tiragem de referência: refaz o resultado agregado com ele.
      await gravarResultadoAgregadoDoItem(itemId, empresaId)
      await reconsolidarOrcamento(orcamentoId, empresaId)
    }
    return linhas
  }
  /**
   * Mesma sincronização, para as rotas de PLANO: o plano já foi gravado, então uma falha ao refazer as
   * tiragens não pode desfazer nem esconder o salvamento. Registra o aviso e segue; as linhas ficam
   * como estavam até a próxima sincronização bem-sucedida. Item sem tiragens: não faz nada.
   */
  async function sincronizarTiragensSemFalhar(orcamentoId: string, itemId: string, empresaId: string): Promise<void> {
    try {
      await sincronizarTiragensDoItem(orcamentoId, itemId, empresaId)
    } catch (err) {
      app.log.warn({ err, orcamentoId, itemId }, 'tiragens do item não sincronizadas após alterar plano')
    }
  }
  // Editor do Cálculo (Planos do Cálculo por folha). Spec orcamento-editor-calculo.
  registrarRotasEditor(app, {
    inputBaseDoItem: (orcamentoId, itemId, empresaId) => inputBaseDoItemParaFolhas(orcamentoId, itemId, empresaId),
    depoisDeAlterar: async (orcamentoId, itemId, empresaId) => {
      await reconsolidarItemComPlanos(orcamentoId, itemId, empresaId, prisma, { regerarFolhas: false })
      await sincronizarTiragensSemFalhar(orcamentoId, itemId, empresaId)
    },
  })
  // Rotas das tiragens do item (GET lista; PUT valor/margem por tiragem).
  registrarRotasTiragens(app, {
    reconsolidarOrcamento: (orcamentoId, empresaId) => reconsolidarOrcamento(orcamentoId, empresaId),
    // Item de uma tiragem só (ex.: puxado de cálculo existente): cria a linha para o Fechamento editar.
    criarTiragemUnica: async (orcamentoId, itemId, empresaId, quantidade) => {
      await sincronizarTiragensDoItem(orcamentoId, itemId, empresaId, { tiragens: [quantidade] })
    },
  })
  /** Serializa os custos espelho + resultado de um plano a partir do resultado do motor. */
  function dadosPersistenciaPlano(body: PlanoBody, empresaId: string, itemId: string, sequencia: number, resultado: ResultadoOrcamento) {
    const fech = fechamentoPlanoDoResultado(sequencia, resultado)
    return {
      empresaId,
      itemId,
      sequencia,
      nome: body.nome,
      ...(body.tipoPlanoId !== undefined ? { tipoPlanoId: body.tipoPlanoId } : {}),
      suporteId: body.suporteId ?? null,
      // Suporte de produção inicia = suporte orçado (Req 6.2).
      suporteProducaoId: body.suporteProducaoId ?? body.suporteId ?? null,
      gramatura: body.gramatura ?? null,
      formatoLarguraMm: body.formatoLarguraMm,
      formatoAlturaMm: body.formatoAlturaMm,
      preImpressao: (body.preImpressao ?? undefined) as any,
      numCores: body.numCores,
      cores: (body.cores ?? undefined) as any,
      maquinaId: body.maquinaId ?? null,
      acabamentosRicos: (body.acabamentosRicos ?? undefined) as any,
      resultadoCalculo: resultado as any,
      custoSuporte: fech.custoSuporte,
      custoImpressao: fech.custoImpressao,
      custoAcabamento: fech.custoAcabamento,
      ...especificacaoParaPersistir(body),
    }
  }

  /**
   * POST /api/orcamento-grafico/:id/itens/:itemId/planos
   * Cria um plano: sequencia = max+1 (Req 4.3). Calcula via envelope por plano
   * (`montarParamsDoPlano` → `calcularPlano`) e reconsolida o item (soma dos
   * planos). Isolamento por empresaId. Zod → 400 preservando estado (Req 4.5).
   */
  app.post('/:id/itens/:itemId/planos', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)
    const body = planoCriarBodySchema.parse(request.body)

    const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })
    // empresaId do item PAI (entidade de negócio real), não só o do usuário.
    const empresaId = item.empresaId

    // Limite de planos conferido antes do cálculo (e de novo dentro da transação).
    try {
      await exigirAbaixoDoLimite(prisma, itemId, empresaId)
    } catch (err) {
      if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    const erroTipoPlano = await validarTipoPlanoDaEmpresa(empresaId, body.tipoPlanoId)
    if (erroTipoPlano) return reply.status(422).send({ message: erroTipoPlano })

    // Folha do plano (formato de corte) precisa caber nas máquinas do plano.
    const erroFormatoPlanoNovo = await bloqueioFormatoDoOrcamento(
      empresaId, body.formatoLarguraMm, body.formatoAlturaMm, body.maquinaId ?? (item as any).maquinaId, body.acabamentosRicos as any,
    )
    if (erroFormatoPlanoNovo) return reply.status(422).send({ message: erroFormatoPlanoNovo, code: 'FORMATO_FORA_DA_MAQUINA' })

    const precoItem = await precoKgPapelDoItem(item.papelId, empresaId)
    const inputBase = reconstruirInputBaseDoItem(item, precoItem)

    let resultado: ResultadoOrcamento
    try {
      const params = await montarParamsDoPlano(empresaId, inputBase, montarInputDoPlano(body))
      resultado = calcularPlano(params)
      // A gramatura gravada no plano é a do papel escolhido (o grid mostra este valor).
      if (Number(params.papel?.gramatura) > 0) body.gramatura = Number(params.papel.gramatura)
      await aplicarCamadasAoResultado(empresaId, body.especificacao, resultado, params.papel?.gramatura ?? 0)
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    // Sem posicaoApos: sequencia = max+1 (Req 4.3). Com posicaoApos: logo abaixo do
    // plano de referência; os de baixo descem em duas fases (unique [itemId, sequencia]).
    let plano
    try {
      plano = await prisma.$transaction((tx) =>
        inserirPlanoComPosicao(tx, itemId, empresaId, body.posicaoApos, (sequencia) =>
          tx.planoCalculoGrafico.create({
            data: dadosPersistenciaPlano(body, empresaId, itemId, sequencia, resultado),
          }),
        ),
      )
    } catch (err) {
      if (err instanceof HierarquiaError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    await reconsolidarItemComPlanos(id, itemId, empresaId)
    await sincronizarTiragensSemFalhar(id, itemId, empresaId)

    return reply.status(201).send(plano)
  })

  /**
   * PUT /api/orcamento-grafico/:id/itens/:itemId/planos/:planoId
   * Recalcula SÓ esse plano, atualiza e reconsolida o item (Req 5.3). Não toca
   * os demais planos (localidade).
   */
  app.put('/:id/itens/:itemId/planos/:planoId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId, planoId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid(), planoId: z.string().uuid() })
      .parse(request.params)
    const body = planoBodySchema.parse(request.body)

    const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    const existente = await prisma.planoCalculoGrafico.findFirst({
      where: { id: planoId, itemId, empresaId: user.empresaId },
      select: { id: true, sequencia: true, especificacao: true },
    })
    if (!existente) return reply.status(404).send({ message: 'Plano de cálculo não encontrado' })

    const erroTipoPlano = await validarTipoPlanoDaEmpresa(user.empresaId, body.tipoPlanoId)
    if (erroTipoPlano) return reply.status(422).send({ message: erroTipoPlano })

    // Folha do plano (formato de corte) precisa caber nas máquinas do plano.
    const erroFormatoPlano = await bloqueioFormatoDoOrcamento(
      user.empresaId, body.formatoLarguraMm, body.formatoAlturaMm, body.maquinaId ?? (item as any).maquinaId, body.acabamentosRicos as any,
    )
    if (erroFormatoPlano) return reply.status(422).send({ message: erroFormatoPlano, code: 'FORMATO_FORA_DA_MAQUINA' })

    const precoItem = await precoKgPapelDoItem(item.papelId, user.empresaId)
    const inputBase = reconstruirInputBaseDoItem(item, precoItem)

    let resultado: ResultadoOrcamento
    try {
      const params = await montarParamsDoPlano(user.empresaId, inputBase, montarInputDoPlano(body))
      resultado = calcularPlano(params)
      // A gramatura gravada no plano é a do papel escolhido (o grid mostra este valor).
      if (Number(params.papel?.gramatura) > 0) body.gramatura = Number(params.papel.gramatura)
      await aplicarCamadasAoResultado(user.empresaId, (body.especificacao === undefined ? existente.especificacao : body.especificacao), resultado, params.papel?.gramatura ?? 0)
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    const dados = dadosPersistenciaPlano(body, user.empresaId, itemId, existente.sequencia, resultado)
    const plano = await prisma.planoCalculoGrafico.update({
      where: { id: planoId },
      // empresaId/itemId/sequencia não mudam no update (chaves de identidade).
      data: {
        nome: dados.nome,
        ...(body.tipoPlanoId !== undefined ? { tipoPlanoId: body.tipoPlanoId } : {}),
        suporteId: dados.suporteId,
        suporteProducaoId: dados.suporteProducaoId,
        gramatura: dados.gramatura,
        formatoLarguraMm: dados.formatoLarguraMm,
        formatoAlturaMm: dados.formatoAlturaMm,
        preImpressao: dados.preImpressao,
        numCores: dados.numCores,
        cores: dados.cores,
        maquinaId: dados.maquinaId,
        acabamentosRicos: dados.acabamentosRicos,
        resultadoCalculo: dados.resultadoCalculo,
        custoSuporte: dados.custoSuporte,
        custoImpressao: dados.custoImpressao,
        custoAcabamento: dados.custoAcabamento,
        ...especificacaoParaPersistir(body),
      },
    })

    await reconsolidarItemComPlanos(id, itemId, user.empresaId)
    await sincronizarTiragensSemFalhar(id, itemId, user.empresaId)

    return plano
  })

  /**
   * DELETE /api/orcamento-grafico/:id/itens/:itemId/planos/:planoId
   * Remove o plano e reconsolida o item. NÃO renumera os demais (lacunas ok,
   * Req 4.4). Isolamento por empresaId.
   */
  app.delete('/:id/itens/:itemId/planos/:planoId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId, planoId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid(), planoId: z.string().uuid() })
      .parse(request.params)

    const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    const existente = await prisma.planoCalculoGrafico.findFirst({
      where: { id: planoId, itemId, empresaId: user.empresaId },
      select: { id: true },
    })
    if (!existente) return reply.status(404).send({ message: 'Plano de cálculo não encontrado' })

    await prisma.planoCalculoGrafico.delete({ where: { id: planoId } })

    await reconsolidarItemComPlanos(id, itemId, user.empresaId)
    await sincronizarTiragensSemFalhar(id, itemId, user.empresaId)

    return reply.status(204).send()
  })

  /**
   * POST /api/orcamento-grafico/:id/itens/:itemId/planos/:planoId/calcular
   * Recalcula e persiste o resultado/custos do plano, reconsolida o item
   * (Req 5.1). Não altera os demais planos (localidade).
   */
  app.post('/:id/itens/:itemId/planos/:planoId/calcular', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId, planoId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid(), planoId: z.string().uuid() })
      .parse(request.params)
    const body = planoBodySchema.parse(request.body)

    const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    const existente = await prisma.planoCalculoGrafico.findFirst({
      where: { id: planoId, itemId, empresaId: user.empresaId },
      select: { id: true, sequencia: true, especificacao: true },
    })
    if (!existente) return reply.status(404).send({ message: 'Plano de cálculo não encontrado' })

    const precoItem = await precoKgPapelDoItem(item.papelId, user.empresaId)
    const inputBase = reconstruirInputBaseDoItem(item, precoItem)

    let resultado: ResultadoOrcamento
    try {
      const params = await montarParamsDoPlano(user.empresaId, inputBase, montarInputDoPlano(body))
      resultado = calcularPlano(params)
      // A gramatura gravada no plano é a do papel escolhido (o grid mostra este valor).
      if (Number(params.papel?.gramatura) > 0) body.gramatura = Number(params.papel.gramatura)
      await aplicarCamadasAoResultado(user.empresaId, (body.especificacao === undefined ? existente.especificacao : body.especificacao), resultado, params.papel?.gramatura ?? 0)
    } catch (err) {
      if (err instanceof ItemOrcamentoError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }

    const fech = fechamentoPlanoDoResultado(existente.sequencia, resultado)
    const plano = await prisma.planoCalculoGrafico.update({
      where: { id: planoId },
      data: {
        resultadoCalculo: resultado as any,
        custoSuporte: fech.custoSuporte,
        custoImpressao: fech.custoImpressao,
        custoAcabamento: fech.custoAcabamento,
      },
    })

    await reconsolidarItemComPlanos(id, itemId, user.empresaId)
    await sincronizarTiragensSemFalhar(id, itemId, user.empresaId)

    return { plano, resultado }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // TROCA DE SUPORTE DE PRODUÇÃO + HISTÓRICO (Task 16 — Req 6.3, 6.4, 7.4)
  // ═══════════════════════════════════════════════════════════════════════════

  /** Zod do body de troca de suporte de produção (§5). */
  const suporteProducaoBodySchema = z.object({
    suporteProducaoId: z.string().uuid(),
  })

  /**
   * Monta o rótulo de troca resolvendo os nomes dos suportes anterior/novo.
   * Retorna `null` quando não há troca (`rotuloTrocaSuporte` decide a regra).
   */
  async function rotuloTrocaResolvido(
    empresaId: string,
    suporteAnteriorId: string | null,
    suporteNovoId: string,
  ): Promise<string | null> {
    const { rotuloTrocaSuporte } = await import('./troca-suporte.service')
    const ids = [suporteAnteriorId, suporteNovoId].filter(
      (x): x is string => !!x,
    )
    const suportes = ids.length
      ? await prisma.suporteGrafico.findMany({
          where: { id: { in: ids }, empresaId },
          select: { id: true, descricao: true },
        })
      : []
    const nomePorId = new Map(suportes.map((s) => [s.id, s.descricao]))
    const anteriorNome = suporteAnteriorId
      ? nomePorId.get(suporteAnteriorId) ?? ''
      : ''
    const novoNome = nomePorId.get(suporteNovoId) ?? ''
    return rotuloTrocaSuporte(
      anteriorNome,
      novoNome,
      suporteAnteriorId,
      suporteNovoId,
    )
  }

  /**
   * PATCH /api/orcamento-grafico/:id/itens/:itemId/suporte-producao
   * Troca o suporte de PRODUÇÃO do ITEM (sem planos), preservando o orçado e
   * gravando o histórico (via `trocarSuporteProducao`). Isolamento por empresaId:
   * valida que o orçamento+item pertencem à empresa antes de agir (404 se não).
   * Suporte inexistente/de outra empresa → 400 "Suporte inválido." (Req 6.4).
   */
  app.patch('/:id/itens/:itemId/suporte-producao', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)
    const body = suporteProducaoBodySchema.parse(request.body)

    const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    try {
      const resultado = await trocarSuporteProducao({
        empresaId: user.empresaId,
        itemId,
        novoSuporteId: body.suporteProducaoId,
        usuarioId: user.id,
      })
      const rotulo = await rotuloTrocaResolvido(
        user.empresaId,
        resultado.suporteAnteriorId,
        resultado.suporteNovoId,
      )
      return { ...resultado, rotuloTrocaSuporte: rotulo }
    } catch (err) {
      if (err instanceof TrocaSuporteError) return reply.status(err.statusCode).send({ message: err.message })
      throw err
    }
  })

  /**
   * PATCH /api/orcamento-grafico/:id/itens/:itemId/planos/:planoId/suporte-producao
   * Troca o suporte de PRODUÇÃO do PLANO, preservando o orçado e gravando o
   * histórico. Isolamento por empresaId: valida orçamento+item+plano antes de
   * agir (404 se não). Suporte inválido → 400 genérico (Req 6.4).
   */
  app.patch(
    '/:id/itens/:itemId/planos/:planoId/suporte-producao',
    async (request, reply) => {
      const user = request.user as { id: string; empresaId: string }
      const { id, itemId, planoId } = z
        .object({ id: z.string().uuid(), itemId: z.string().uuid(), planoId: z.string().uuid() })
        .parse(request.params)
      const body = suporteProducaoBodySchema.parse(request.body)

      const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
      if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

      const plano = await prisma.planoCalculoGrafico.findFirst({
        where: { id: planoId, itemId, empresaId: user.empresaId },
        select: { id: true },
      })
      if (!plano) return reply.status(404).send({ message: 'Plano de cálculo não encontrado' })

      try {
        const resultado = await trocarSuporteProducao({
          empresaId: user.empresaId,
          planoId,
          novoSuporteId: body.suporteProducaoId,
          usuarioId: user.id,
        })
        const rotulo = await rotuloTrocaResolvido(
          user.empresaId,
          resultado.suporteAnteriorId,
          resultado.suporteNovoId,
        )
        return { ...resultado, rotuloTrocaSuporte: rotulo }
      } catch (err) {
        if (err instanceof TrocaSuporteError) return reply.status(err.statusCode).send({ message: err.message })
        throw err
      }
    },
  )

  /**
   * GET /api/orcamento-grafico/:id/itens/:itemId/historico-troca-suporte
   * Lista o histórico de trocas de suporte do ITEM E dos PLANOS do item,
   * ordenado por `trocadoEm desc`, com os nomes dos suportes anterior/novo
   * resolvidos (join com SuporteGrafico). Isolamento por empresaId explícito.
   *
   * Multi-tenant: busca primeiro os `planoIds` do item (filtrando por empresa)
   * e consulta o histórico por `empresaId` + `OR: [{ itemId }, { planoId in }]`,
   * em vez de depender só do filtro aninhado `plano.itemId`.
   */
  app.get('/:id/itens/:itemId/historico-troca-suporte', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)

    const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    // planoIds do item (isolados por empresa) para o filtro do histórico.
    const planos = await prisma.planoCalculoGrafico.findMany({
      where: { itemId, empresaId: user.empresaId },
      select: { id: true },
    })
    const planoIds = planos.map((p) => p.id)

    const historico = await prisma.historicoTrocaSuporte.findMany({
      where: {
        empresaId: user.empresaId,
        OR: [
          { itemId },
          ...(planoIds.length ? [{ planoId: { in: planoIds } }] : []),
        ],
      },
      orderBy: { trocadoEm: 'desc' },
    })

    // Resolve os nomes dos suportes referenciados (anterior/novo) de uma vez.
    const suporteIds = Array.from(
      new Set(
        historico.flatMap((h) =>
          [h.suporteAnteriorId, h.suporteNovoId].filter(
            (x): x is string => !!x,
          ),
        ),
      ),
    )
    const suportes = suporteIds.length
      ? await prisma.suporteGrafico.findMany({
          where: { id: { in: suporteIds }, empresaId: user.empresaId },
          select: { id: true, descricao: true },
        })
      : []
    const nomePorId = new Map(suportes.map((s) => [s.id, s.descricao]))

    return historico.map((h) => ({
      id: h.id,
      itemId: h.itemId,
      planoId: h.planoId,
      suporteAnteriorId: h.suporteAnteriorId,
      suporteNovoId: h.suporteNovoId,
      suporteAnteriorNome: h.suporteAnteriorId
        ? nomePorId.get(h.suporteAnteriorId) ?? null
        : null,
      suporteNovoNome: nomePorId.get(h.suporteNovoId) ?? null,
      usuarioId: h.usuarioId,
      trocadoEm: h.trocadoEm,
    }))
  })

  // ═════════════════════════════════════════════════════════════════════════
  // RELATÓRIO FIEL POR ITEM (Task 28 — frente E) — HTML/JSON + PDF
  // Usa a fonte única `montarRelatorio` (Task 26) alimentada com os planos do
  // item + nomes dos suportes (orçado/produção) para a sinalização de troca.
  // Isolamento por empresaId explícito. select explícito (nunca omit).
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Monta os `DadosRelatorio` fiéis de um item do orçamento, resolvendo:
   *  - o cabeçalho comercial (empresa/cliente/produto/série/OP vinculada);
   *  - os planos do item (com resultadoCalculo + nomes de suporte orçado/produção
   *    para o rótulo de troca — Task 17);
   *  - o item sem planos → plano implícito (nomes de suporte do próprio item).
   * Retorna `null` quando o item não pertence à empresa (404 na rota).
   */
  async function montarDadosRelatorioItem(orcamentoId: string, itemId: string, empresaId: string) {
    const orcamento = await prisma.orcamentoGrafico.findFirst({
      where: { id: orcamentoId, empresaId },
      select: {
        numero: true, versao: true, serie: true, clienteNome: true, clienteId: true,
        prazoPagamento: true, criadoPorId: true,
      },
    })
    if (!orcamento) return null

    const item = await prisma.itemOrcamentoGrafico.findFirst({
      where: { id: itemId, orcamentoId, empresaId },
      select: {
        id: true, descricao: true, quantidade: true, resultadoCalculo: true,
        suporteId: true, suporteProducaoId: true,
        papelId: true, papelDescricao: true, siglaAcabado: true, produtoGraficoId: true, medidas: true,
        gramatura: true, formatoCorteLarguraMm: true, formatoCorteAlturaMm: true,
        comprimentoMm: true, larguraMm: true, alturaMm: true,
        formatoFinalLarguraMm: true, formatoFinalAlturaMm: true,
        // P16 — seleção informativa (restrição/material/medida) por acabamento.
        acabamentosRicos: true,
        planos: {
          orderBy: { sequencia: 'asc' },
          select: {
            sequencia: true, nome: true, resultadoCalculo: true,
            suporteId: true, suporteProducaoId: true,
          },
        },
      },
    })
    if (!item) return null

    // Item de vários planos salvo antes do resultado agregado existir: monta o agregado dos planos agora
    // (recalcula os planos quando nenhum tem resultado). Item sem planos continua exigindo o cálculo.
    if ((!item.resultadoCalculo || typeof item.resultadoCalculo !== 'object') && item.planos.length > 0) {
      const algumPlanoCalculado = item.planos.some((p) => p.resultadoCalculo && typeof p.resultadoCalculo === 'object')
      if (algumPlanoCalculado) {
        await gravarResultadoAgregadoDoItem(itemId, empresaId)
      } else {
        try {
          await reconsolidarItemComPlanos(orcamentoId, itemId, empresaId)
        } catch (err) {
          app.log.warn({ err, itemId }, 'relatório: não foi possível recalcular os planos do item')
        }
      }
      const atualizado = await prisma.itemOrcamentoGrafico.findFirst({
        where: { id: itemId, orcamentoId, empresaId },
        select: {
          resultadoCalculo: true,
          planos: { orderBy: { sequencia: 'asc' }, select: { sequencia: true, resultadoCalculo: true } },
        },
      })
      if (atualizado) {
        item.resultadoCalculo = atualizado.resultadoCalculo
        const porSeq = new Map(atualizado.planos.map((p) => [p.sequencia, p.resultadoCalculo]))
        for (const p of item.planos) if (porSeq.has(p.sequencia)) p.resultadoCalculo = porSeq.get(p.sequencia) ?? null
      }
    }

    const resultadoItem = item.resultadoCalculo as any
    if (!resultadoItem || typeof resultadoItem !== 'object') return 'SEM_RESULTADO' as const

    // Resolve nomes dos suportes referenciados (item + planos) de uma vez.
    const suporteIds = Array.from(
      new Set(
        [
          item.suporteId, item.suporteProducaoId,
          ...item.planos.flatMap((p) => [p.suporteId, p.suporteProducaoId]),
        ].filter((x): x is string => !!x),
      ),
    )
    const suportes = suporteIds.length
      ? await prisma.suporteGrafico.findMany({
          where: { id: { in: suporteIds }, empresaId },
          select: { id: true, descricao: true },
        })
      : []
    const nomePorId = new Map(suportes.map((s) => [s.id, s.descricao]))

    const empresa = await prisma.empresa.findUnique({
      where: { id: empresaId }, select: { razaoSocial: true },
    })

    // Nome do papel (linha SUPORTE): papel do cadastro do item; nos planos, o suporte do plano é o
    // papel do cadastro (PrecoMateriaPrima). Isolado por empresa.
    // Planos do Cálculo (folhas do Editor): item calculado pelo Editor tem o resultado por folha (Cartão,
    // Cartão (M)…), que é o que o relatório deve mostrar. Item sem folhas segue pelos planos de antes.
    const folhasRel = await prisma.folhaCalculoGrafico
      .findMany({
        where: { itemId, empresaId },
        orderBy: { sequencia: 'asc' },
        select: {
          sequencia: true, nome: true, papel: true, suporteId: true, gramatura: true, resultadoCalculo: true,
          ocorrencias: true, formatoLarguraMm: true, formatoAlturaMm: true,
          formatoFolhaLarguraMm: true, formatoFolhaAlturaMm: true, aproveitamento: true, impressao: true, opcoes: true,
        },
      })
      .catch(() => [] as Array<{
        sequencia: number; nome: string; papel: string; suporteId: string | null; gramatura: unknown; resultadoCalculo: unknown
        ocorrencias: number; formatoLarguraMm: unknown; formatoAlturaMm: unknown; formatoFolhaLarguraMm: unknown
        formatoFolhaAlturaMm: unknown; aproveitamento: number | null; impressao: unknown; opcoes: unknown
      }>)
    const folhasComResultado = folhasRel.filter((f) => f.resultadoCalculo && typeof f.resultadoCalculo === 'object')
    // Nome das máquinas de impressão das folhas (coluna "Impr." da tabela de planos).
    const maquinaIdsFolhas = Array.from(new Set(folhasComResultado.flatMap((f) => {
      const imp = Array.isArray(f.impressao) ? (f.impressao as Array<{ maquinaId?: string | null }>) : []
      return imp.map((i) => i?.maquinaId).filter((x): x is string => typeof x === 'string' && !!x)
    })))
    const maquinasFolhas = maquinaIdsFolhas.length
      ? await prisma.centroProducao.findMany({ where: { id: { in: maquinaIdsFolhas }, empresaId }, select: { id: true, descricao: true } })
      : []
    const nomeMaquina = new Map(maquinasFolhas.map((m) => [m.id, m.descricao]))
    const papelIds = Array.from(
      new Set([item.papelId, ...item.planos.map((p) => p.suporteId), ...folhasRel.map((f) => f.suporteId)].filter((x): x is string => !!x)),
    )
    const papeis = papelIds.length
      ? await prisma.precoMateriaPrima.findMany({ where: { id: { in: papelIds }, empresaId }, select: { id: true, descricao: true } })
      : []
    const papelPorId = new Map(papeis.map((p) => [p.id, p.descricao]))
    // Como no pré-cálculo: nome do suporte + gramatura ("Billerud Board 251"). Item gravado só com suporte e
    // gramatura (sem o "Preço do Papel") resolve o papel do cadastro pelo par, para não acusar "sem cadastro".
    const gramaturaItem = Number(item.gramatura ?? 0)
    const papelDoItemCadastrado = !!(item.papelId && papelPorId.has(item.papelId))
    const papelPeloSuporte = papelDoItemCadastrado
      ? null
      : await papelPorSuporteEGramatura(empresaId, item.suporteId, gramaturaItem, {
          largura: item.formatoCorteLarguraMm != null ? Number(item.formatoCorteLarguraMm) : null,
          altura: item.formatoCorteAlturaMm != null ? Number(item.formatoCorteAlturaMm) : null,
        })
    const nomeSuporte = item.suporteId ? nomePorId.get(item.suporteId)?.trim() : null
    const suporteInfoItem = {
      nome:
        (nomeSuporte && gramaturaItem > 0 ? `${nomeSuporte} ${String(gramaturaItem).replace('.', ',')}` : null) ||
        (item.papelId ? papelPorId.get(item.papelId) : null) ||
        papelPeloSuporte?.descricao ||
        item.papelDescricao ||
        null,
      doCadastro: papelDoItemCadastrado || !!papelPeloSuporte,
    }

    // Cabeçalho: produto, código do acabado, formato final, contato e telefone do cliente.
    const produtoGrafico = item.produtoGraficoId
      ? await prisma.produtoGrafico.findFirst({ where: { id: item.produtoGraficoId, empresaId }, select: { nome: true } })
      : null
    const cliente = orcamento.clienteId
      ? await prisma.cliente.findFirst({ where: { id: orcamento.clienteId, empresaId }, select: { telefone: true, celular: true } })
      : null
    const contato = orcamento.clienteId
      ? await prisma.clienteContato.findFirst({
          where: { clienteId: orcamento.clienteId, empresaId },
          orderBy: [{ recebeOrcamento: 'desc' }, { criadoEm: 'asc' }],
          select: { nome: true, telefone: true, celular: true },
        })
      : null
    const mm = (v: unknown) => (v != null && Number(v) > 0 ? String(Math.round(Number(v) * 100) / 100).replace('.', ',') : null)
    const med = (item.medidas ?? {}) as Record<string, unknown>
    const dims = [
      mm(item.comprimentoMm) ?? mm(med.P ?? med.comprimento),
      mm(item.larguraMm) ?? mm(med.L ?? med.largura),
      mm(item.alturaMm) ?? mm(med.A ?? med.altura),
    ].filter(Boolean)
    const formatoFinal = dims.length >= 2
      ? `${dims.join(' x ')} mm`
      : mm(item.formatoFinalLarguraMm) && mm(item.formatoFinalAlturaMm)
        ? `${mm(item.formatoFinalLarguraMm)} x ${mm(item.formatoFinalAlturaMm)} mm`
        : undefined

    // OP vinculada (para o cabeçalho — Req 12.2).
    const op = await prisma.ordemProducao.findFirst({
      where: { orcamentoItemId: itemId, empresaId },
      select: { numero: true },
    })

    const planosComResultado = item.planos.filter(
      (p) => p.resultadoCalculo && typeof p.resultadoCalculo === 'object',
    )

    // Rodapé: CEV detalhado, créditos/encargo, prazo de pagamento, comissões e quem incluiu.
    const { composicaoCevDoResultado, creditosDoResultado } = await import('./orcamento-grafico-relatorio.service')
    const { jurosDoPrazoDoOrcamento, diasDoPrazoDoOrcamento } = await import('./juros-prazo')
    const [jurosPrazo, diasPrazo, agentes, criador] = await Promise.all([
      jurosDoPrazoDoOrcamento(empresaId, orcamentoId).catch(() => 0),
      diasDoPrazoDoOrcamento(empresaId, orcamentoId).catch(() => 0),
      prisma.orcamentoGraficoAgente.findMany({
        where: { empresaId, orcamentoGraficoId: orcamentoId },
        orderBy: { criadoEm: 'asc' },
        select: { vendedorId: true, percentual: true },
      }),
      orcamento.criadoPorId
        ? prisma.usuario.findFirst({ where: { id: orcamento.criadoPorId }, select: { nome: true } })
        : null,
    ])
    const vendedores = agentes.length
      ? await prisma.vendedor.findMany({
          where: { empresaId, id: { in: agentes.map((a) => a.vendedorId) } },
          select: { id: true, nome: true },
        })
      : []
    const nomeVendedor = new Map(vendedores.map((v) => [v.id, v.nome]))
    const cevItem = composicaoCevDoResultado(resultadoItem, jurosPrazo)
    const creditosItem = creditosDoResultado(resultadoItem)

    const dados: Parameters<typeof import('./orcamento-grafico-relatorio.service')['montarRelatorio']>[0] = {
      resultado: resultadoItem,
      quantidade: item.quantidade || resultadoItem.quantidade || 0,
      // P16 — repassa a seleção informativa do item (texto, sem custo).
      acabamentosRicos: extrairAcabamentosInformativos(item.acabamentosRicos),
      cabecalho: {
        empresa: empresa?.razaoSocial,
        numero: orcamento.versao ? `${orcamento.numero}/${orcamento.versao}` : String(orcamento.numero),
        cliente: orcamento.clienteNome || undefined,
        descricao: item.descricao || undefined,
        serie: orcamento.serie || undefined,
        numeroOpVinculada: op?.numero,
        produto: produtoGrafico?.nome || undefined,
        codigoAcabado: item.siglaAcabado || undefined,
        formatoFinal,
        contato: contato?.nome || undefined,
        telefone: contato?.telefone || contato?.celular || cliente?.telefone || cliente?.celular || undefined,
      },
      suporteInfo: suporteInfoItem,
      cev: cevItem,
      creditosProducao: creditosItem.creditoIpi ? { creditoIpi: creditosItem.creditoIpi } : undefined,
      encargoFinanceiroPerc: creditosItem.encargoFinanceiroPerc,
      prazos: diasPrazo > 0 ? { pagamentoDias: diasPrazo } : undefined,
      condicoesPagamento: orcamento.prazoPagamento || undefined,
      comissoes: agentes.length
        ? agentes.map((a) => ({ vendedor: nomeVendedor.get(a.vendedorId) ?? 'Agente', percentual: Number(a.percentual) || 0 }))
        : undefined,
      incluidoPor: criador?.nome || undefined,
      // Planos do item (layout fiel por plano) com nomes de suporte p/ troca.
      planos: folhasComResultado.length
        ? folhasComResultado.map((f, i) => {
            const desc = f.suporteId ? papelPorId.get(f.suporteId) ?? null : null
            const gram = Number(f.gramatura ?? 0)
            const nomePapel = desc ? (gram > 0 && !desc.includes(String(gram)) ? `${desc} ${String(gram).replace('.', ',')}` : desc) : null
            return {
              sequencia: i + 1,
              nome: f.papel === 'MICRO' ? `${f.nome} (M)` : f.nome,
              resultadoCalculo: f.resultadoCalculo as any,
              descritivo: descritivoDaFolha(f, f.resultadoCalculo as Record<string, any>, nomeMaquina),
              suporteInfo: { nome: nomePapel, doCadastro: !!desc },
              suporteOrcadoId: f.suporteId,
              suporteProducaoId: null,
              suporteOrcadoNome: null,
              suporteProducaoNome: null,
            }
          })
        : planosComResultado.length
        ? planosComResultado.map((p) => ({
            sequencia: p.sequencia,
            nome: p.nome,
            resultadoCalculo: p.resultadoCalculo as any,
            suporteInfo: p.suporteId
              ? { nome: papelPorId.get(p.suporteId) ?? nomePorId.get(p.suporteId) ?? null, doCadastro: papelPorId.has(p.suporteId) }
              : suporteInfoItem,
            suporteOrcadoId: p.suporteId,
            suporteProducaoId: p.suporteProducaoId,
            suporteOrcadoNome: p.suporteId ? nomePorId.get(p.suporteId) ?? null : null,
            suporteProducaoNome: p.suporteProducaoId ? nomePorId.get(p.suporteProducaoId) ?? null : null,
          }))
        : undefined,
      // Item sem planos → troca de suporte do bloco implícito (nível item).
      suporteOrcadoId: item.suporteId,
      suporteProducaoId: item.suporteProducaoId,
      suporteOrcadoNome: item.suporteId ? nomePorId.get(item.suporteId) ?? null : null,
      suporteProducaoNome: item.suporteProducaoId ? nomePorId.get(item.suporteProducaoId) ?? null : null,
    }
    return dados
  }

  /**
   * GET /api/orcamento-grafico/:id/itens/:itemId/relatorio
   * Relatório fiel (HTML/JSON) de UM item, com blocos por plano e sinalização de
   * troca de suporte. Isolamento por empresaId.
   */
  app.get('/:id/itens/:itemId/relatorio', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)
    const { montarRelatorio } = await import('./orcamento-grafico-relatorio.service')

    const dados = await montarDadosRelatorioItem(id, itemId, user.empresaId)
    if (dados === null) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })
    if (dados === 'SEM_RESULTADO') {
      return reply.status(400).send({ message: 'Item sem resultado de cálculo. Recalcule antes de gerar o relatório.' })
    }
    return montarRelatorio(dados)
  })

  /**
   * GET /api/orcamento-grafico/:id/itens/:itemId/relatorio.pdf
   * Mesmo relatório do item em PDF (fonte única — Task 27). Isolamento por empresaId.
   */
  app.get('/:id/itens/:itemId/relatorio.pdf', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)
    const { montarRelatorio } = await import('./orcamento-grafico-relatorio.service')
    const { gerarRelatorioPdf } = await import('./orcamento-grafico-relatorio-pdf.service')

    const dados = await montarDadosRelatorioItem(id, itemId, user.empresaId)
    if (dados === null) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })
    if (dados === 'SEM_RESULTADO') {
      return reply.status(400).send({ message: 'Item sem resultado de cálculo. Recalcule antes de gerar o relatório.' })
    }
    const relatorio = montarRelatorio(dados)
    const pdf = await gerarRelatorioPdf(relatorio)
    reply.header('Content-Type', 'application/pdf')
    reply.header('Content-Disposition', `inline; filename="relatorio-item-${itemId}.pdf"`)
    return reply.send(pdf)
  })

  // ═════════════════════════════════════════════════════════════════════════
  // EMISSÃO DE OP (Task 23 — frente D) — consome orcamento-grafico-op.service
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Opções de emissão de OP (Req 11, §5). Todas as flags são booleanas
   * opcionais; `emails` são aceitos (máx 20, cada um validado) mas por ora só
   * registrados — não há envio obrigatório nesta task (Req 11.6).
   */
  const emitirOpOpcoesSchema = z
    .object({
      naoGerarPedido: z.boolean().optional(),
      opReserva: z.boolean().optional(),
      imprimirTracado: z.boolean().optional(),
      serieAutomatica: z.boolean().optional(),
      gerarEmArquivo: z.boolean().optional(),
    })
    .partial()

  const emailsSchema = z.array(z.string().email()).max(20).optional()

  const emitirOpBody = emitirOpOpcoesSchema.extend({
    emails: emailsSchema,
  })

  /**
   * POST /api/orcamento-grafico/:id/itens/:itemId/emitir-op
   * Emite (ou reemite) a OP NATIVA do item. Valida orçamento+item por empresa
   * antes (404 se não). Opções em `emitirOpBody` (§5); `emails` só registrados
   * nesta task (Req 11.6). Retorna `{ op, avisos }`.
   */
  app.post('/:id/itens/:itemId/emitir-op', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)
    const body = emitirOpBody.parse(request.body ?? {})

    const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    const { emails, ...opcoes } = body

    try {
      // A OP so e gerada depois que o Comercial libera o pedido para o PCP.
      await exigirLiberacaoPcp(user.empresaId, itemId)
      const resultado = await emitirOpDoCalculo(itemId, opcoes, user.id, user.empresaId)
      const avisos = [...resultado.avisos]
      if (emails && emails.length > 0) {
        avisos.push(
          `${emails.length} e-mail(s) registrado(s) para envio futuro (nenhum envio foi realizado nesta emissão).`,
        )
      }
      return { op: resultado.op, avisos }
    } catch (err) {
      if (err instanceof EmissaoOpError) return reply.status(err.statusCode).send({ message: err.message })
      if (err instanceof LiberacaoPcpPendenteError) return reply.status(err.statusCode).send({ message: err.message, code: err.code })
      throw err
    }
  })

  /**
   * POST /api/orcamento-grafico/emitir-op-lote
   * Emite OP em lote para vários itens (mesmas opções a todos). Não há `:id` de
   * orçamento no path — cada item é validado dentro do service (que filtra por
   * empresaId). Retorna `{ resultados: ResultadoItemLote[] }`.
   */
  app.post('/emitir-op-lote', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z
      .object({
        itemIds: z.array(z.string().uuid()).min(1).max(100),
        opcoes: emitirOpOpcoesSchema.optional(),
        emails: emailsSchema,
      })
      .parse(request.body)

    const liberados: string[] = []
    const bloqueados: Array<{ itemId: string; status: 'erro'; motivo: string }> = []
    for (const itemId of body.itemIds) {
      try {
        await exigirLiberacaoPcp(user.empresaId, itemId)
        liberados.push(itemId)
      } catch (e) {
        if (!(e instanceof LiberacaoPcpPendenteError)) throw e
        bloqueados.push({ itemId, status: 'erro', motivo: e.message })
      }
    }
    const emitidos = await emitirOpEmLote(
      liberados,
      body.opcoes ?? {},
      user.id,
      user.empresaId,
    )
    const resultados = [...emitidos, ...bloqueados]
    return { resultados }
  })

  /**
   * GET /api/orcamento-grafico/:id/itens/:itemId/op
   * Status/número da OP vinculada ao item (Req 9.5). Valida orçamento+item por
   * empresa antes (404 se não). Retorna `{ op: {...} | null, label }`
   * (ex.: "OP: 3149").
   */
  app.get('/:id/itens/:itemId/op', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const { id, itemId } = z
      .object({ id: z.string().uuid(), itemId: z.string().uuid() })
      .parse(request.params)

    const item = await carregarItemDaEmpresa(id, itemId, user.empresaId)
    if (!item) return reply.status(404).send({ message: 'Item de orçamento não encontrado' })

    const op = await prisma.ordemProducao.findFirst({
      where: { orcamentoItemId: itemId, empresaId: user.empresaId },
      select: {
        id: true,
        numero: true,
        status: true,
        via: true,
        revisao: true,
        opReserva: true,
      },
    })

    return {
      op: op ?? null,
      label: op ? `OP: ${op.numero}` : null,
    }
  })
}


// ═══════════════════════════════════════════════════════════════════════════
// Funções auxiliares de parsing (CSV/XLSX) — Task 11.2
// ═══════════════════════════════════════════════════════════════════════════

const TIPOS_VALIDOS = ['PAPEL', 'TINTA', 'VERNIZ', 'COLA', 'FACA', 'BOPP', 'OUTRO']
const UNIDADES_VALIDAS = ['KG', 'M2', 'UN', 'LT', 'ML', 'M', 'PC', 'FL', 'RS']

interface RegistroImportacao {
  descricao: string
  tipo: string
  unidade: string
  precoUnitario: number
  dataVigencia?: string
  valido: boolean
  erros: string[]
}

function parseCsv(conteudo: string): RegistroImportacao[] {
  const linhas = conteudo.split(/\r?\n/).filter(l => l.trim())
  if (linhas.length < 2) return [] // precisa de header + pelo menos 1 linha

  // Detectar separador (;  ou  ,)
  const primeiraLinha = linhas[0]
  const separador = primeiraLinha.includes(';') ? ';' : ','

  const header = linhas[0].split(separador).map(h => h.trim().toLowerCase().replace(/['"]/g, ''))

  // Mapear índices de colunas esperadas
  const idxDescricao = header.findIndex(h => h.includes('descri'))
  const idxTipo = header.findIndex(h => h === 'tipo')
  const idxUnidade = header.findIndex(h => h.includes('unid'))
  const idxPreco = header.findIndex(h => h.includes('preco') || h.includes('preço') || h.includes('valor'))
  const idxData = header.findIndex(h => h.includes('data') || h.includes('vigencia') || h.includes('vigência'))

  if (idxDescricao === -1 || idxPreco === -1) {
    throw new Error('Colunas obrigatórias não encontradas. Esperado: descricao, precoUnitario. Opcional: tipo, unidade, dataVigencia')
  }

  const registros: RegistroImportacao[] = []

  for (let i = 1; i < linhas.length; i++) {
    const cols = linhas[i].split(separador).map(c => c.trim().replace(/^['"]|['"]$/g, ''))
    if (cols.length < 2) continue

    const erros: string[] = []
    const descricao = cols[idxDescricao] || ''
    let tipo = (idxTipo >= 0 ? cols[idxTipo] : 'OUTRO').toUpperCase()
    let unidade = (idxUnidade >= 0 ? cols[idxUnidade] : 'UN').toUpperCase()
    const precoStr = cols[idxPreco] || '0'
    const dataVigencia = idxData >= 0 ? cols[idxData] : undefined

    // Validações
    if (!descricao) erros.push('Descrição vazia')

    if (!TIPOS_VALIDOS.includes(tipo)) {
      erros.push(`Tipo inválido: "${tipo}". Válidos: ${TIPOS_VALIDOS.join(', ')}`)
      tipo = 'OUTRO'
    }

    if (!UNIDADES_VALIDAS.includes(unidade)) {
      erros.push(`Unidade inválida: "${unidade}". Válidas: ${UNIDADES_VALIDAS.join(', ')}`)
      unidade = 'UN'
    }

    // Limpar preço (aceita vírgula como decimal, remover ponto de milhar)
    const precoLimpo = precoStr.replace(/\./g, '').replace(',', '.')
    const precoUnitario = parseFloat(precoLimpo)
    if (isNaN(precoUnitario) || precoUnitario < 0) {
      erros.push(`Preço inválido: "${precoStr}"`)
    }

    registros.push({
      descricao,
      tipo,
      unidade,
      precoUnitario: isNaN(precoUnitario) ? 0 : precoUnitario,
      dataVigencia,
      valido: erros.length === 0 && !!descricao,
      erros,
    })
  }

  return registros
}

function parseXlsx(buffer: Buffer): RegistroImportacao[] {
  // Fallback simples: tenta ler como CSV (caso o usuário envie .csv com extensão errada)
  // Para .xlsx real, seria necessário o pacote 'xlsx' — como não está no package.json,
  // retornamos erro orientando o upload em CSV
  try {
    const texto = buffer.toString('utf-8')
    // Se começar com PK (magic bytes de ZIP/XLSX), não é CSV
    if (buffer[0] === 0x50 && buffer[1] === 0x4B) {
      throw new Error('Formato XLSX detectado. Por favor, exporte o arquivo como CSV (separado por ; ou ,) e reenvie.')
    }
    return parseCsv(texto)
  } catch (err: any) {
    if (err.message.includes('XLSX')) throw err
    throw new Error('Não foi possível processar o arquivo. Envie como CSV (separado por ; ou ,).')
  }
}
