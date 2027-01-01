/**
 * Editor do Cálculo — serviço (spec orcamento-editor-calculo, design §3–§5).
 *
 * - Lê os Tipos de Plano do item (planos do item ou o plano implícito do produto de plano único),
 *   gera/regera as folhas (`gerarFolhas`) e grava em `folha_calculo_grafico` / `atividade_folha_grafico`.
 * - Calcula cada folha com o motor atual (`montarParamsDoPlano` → `calcularPlano`), sem alterá-lo.
 * - Item sem folhas não passa por aqui (cálculo de hoje). `empresaId` explícito em toda consulta.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '../../../lib/prisma'
import {
  montarParamsDoPlano,
  rotularImpressaoComMaquina,
  type AcabamentoRicoInput,
  type CorInput,
  type ItemOrcamentoInput,
  type PlanoCalculoInput,
  fatorOperacaoDasPassadas,
} from '../orcamento-grafico-item.service'
import type { ParamsOrcamento, ResultadoOrcamento } from '../orcamento-grafico-calculo.service'
import { calcularPlano } from '../plano-calculo.service'
import { papelPorSuporteEGramatura } from '../papel-do-plano'
import { chapasDeMatriz, formatoAbertoDaPeca, type CorParaChapas } from '../custos-complementares'
import { areaImpressaDoItem, naturezaDoMaterial, unidadeDoMaterial } from '../cadastros-graficos/recalculo-selecoes.service'
import { consumosDosMateriaisDoPlano, idsDeMateriaisDosAcabamentos, type CadastroMaterialPlano } from './materiais-do-plano'
import { aplicarMateriaisComputadosAoResultado, somarMateriaisComputados } from '../calculo-grafico/materiais-computados.service'
import { aparaCalculada, avisoDeApara, consumoDoMaterial, LIMITE_APARA_PADRAO, type UnidadeMaterial } from './atividade-plano'
import {
  CAMPOS_GERADOS,
  classeDaAtividade,
  gerarFolhas,
  modeloDaLinha,
  nomeExibido,
  type FolhaExistente,
  type ImpressaoEntrada,
  type ModeloLinha,
  type PapelFolha,
  type TipoPlanoEntrada,
} from './gerar-folhas'

export class EditorCalculoError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const r2 = (x: number) => Math.round(x * 100) / 100

// ============================================================================
// Leitura
// ============================================================================

export async function modeloDoItem(empresaId: string, itemId: string): Promise<{ modelo: ModeloLinha; linha: string | null }> {
  const item = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: itemId, empresaId },
    select: { produtoGraficoId: true, orcamento: { select: { linhaProdutoId: true } } },
  })
  let linhaId: string | null = item?.orcamento?.linhaProdutoId ?? null
  if (item?.produtoGraficoId) {
    const p = await prisma.produtoGrafico.findFirst({
      where: { id: item.produtoGraficoId, empresaId },
      select: { linhaProdutoId: true },
    })
    linhaId = p?.linhaProdutoId ?? linhaId
  }
  if (!linhaId) return { modelo: 'SIMPLES', linha: null }
  const linha = await prisma.linhaProduto.findFirst({ where: { id: linhaId, empresaId }, select: { nome: true, modelo: true } })
  return { modelo: modeloDaLinha(linha?.modelo), linha: linha?.nome ?? null }
}

interface EspecSuporte { suporteId?: unknown; fornecido?: unknown; cores?: unknown; processoImpressao?: unknown; coberturaTinta?: unknown }

function suporteDaEspec(b: unknown): { suporteId: string | null; fornecido: boolean } | null {
  if (!b || typeof b !== 'object') return null
  const e = b as EspecSuporte
  return { suporteId: typeof e.suporteId === 'string' && e.suporteId ? e.suporteId : null, fornecido: e.fornecido === true }
}

function impressaoDoPlano(p: { numCores: number; cores: unknown; maquinaId: string | null }, esp: Record<string, unknown>): ImpressaoEntrada | null {
  const cores = Array.isArray(p.cores) ? p.cores : []
  if (p.numCores <= 0 && cores.length === 0) return null
  return {
    cores: typeof esp.cores === 'string' ? esp.cores : null,
    processoImpressao: typeof esp.processoImpressao === 'string' ? esp.processoImpressao : null,
    coberturaTinta: (esp.coberturaTinta as number | string | null | undefined) ?? null,
    maquinaId: p.maquinaId,
    numCores: p.numCores,
    tintas: cores,
  }
}

/** Ids das atividades em `acabamentosRicos` (lista do plano ou do item). */
function idsDeAcabamentos(json: unknown): string[] {
  if (!Array.isArray(json)) return []
  const ids: string[] = []
  for (const a of json) {
    const id = (a as { acabamentoId?: unknown })?.acabamentoId
    if (typeof id === 'string' && id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

async function classesDasAtividades(empresaId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, ReturnType<typeof classeDaAtividade>>()
  const acab = await prisma.acabamentoGrafico.findMany({
    where: { empresaId, id: { in: ids } },
    select: { id: true, nome: true, centroProducao: { select: { tipoProcesso: { select: { codigo: true } } } } },
  })
  return new Map(acab.map((a) => [a.id, classeDaAtividade({ nome: a.nome, tipoProcessoCodigo: a.centroProducao?.tipoProcesso?.codigo ?? null })]))
}

/** Peças por folha digitadas no item (coluna fora do client tipado). null sem valor. */
async function aproveitamentoManualDoItem(empresaId: string, itemId: string): Promise<number | null> {
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ a: unknown }>>(
      'SELECT aproveitamento_manual AS a FROM item_orcamento_grafico WHERE id = $1 AND empresa_id = $2',
      itemId,
      empresaId,
    )
    const v = num(rows[0]?.a)
    return v != null && v > 0 ? v : null
  } catch {
    return null
  }
}

/** Tipos de Plano do item + atividades do produto (item de vários planos). */
export async function tiposDoItem(empresaId: string, itemId: string): Promise<{ tipos: TipoPlanoEntrada[]; atividadesProduto: string[] }> {
  const item = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: itemId, empresaId },
    select: {
      descricao: true, papelId: true, suporteId: true, gramatura: true, cores: true, maquinaId: true, acabamentosRicos: true,
      formatoCorteLarguraMm: true, formatoCorteAlturaMm: true, microondulado: true, microSuporteId: true,
      tipoPlanoId: true, processoImpressao: true, coberturaTintaTexto: true, resultadoCalculo: true,
      formatoAbertoLarguraMm: true, formatoAbertoAlturaMm: true,
      montagemLinhas: true, montagemColunas: true,
      numCores: true, medidas: true, abaColaMm: true, abaFechamentoMm: true,
    },
  })
  // aproveitamento_manual não está no client tipado: lido por SQL (isolado por empresa).
  const aproveitamentoDoItem = await aproveitamentoManualDoItem(empresaId, itemId)
  if (!item) throw new EditorCalculoError(404, 'Item de orçamento não encontrado')
  const planos = (
    await prisma.planoCalculoGrafico.findMany({
      where: { itemId, empresaId },
      orderBy: { sequencia: 'asc' },
      select: {
        id: true, nome: true, suporteId: true, gramatura: true, formatoLarguraMm: true, formatoAlturaMm: true,
        numCores: true, cores: true, maquinaId: true, acabamentosRicos: true, especificacao: true,
      },
    })
  ).filter((p) => (p.especificacao as { somenteExibicao?: unknown } | null)?.somenteExibicao !== true)

  if (planos.length === 0) {
    // Plano único: o item é o plano implícito.
    const ids = idsDeAcabamentos(item.acabamentosRicos)
    const classes = await classesDasAtividades(empresaId, ids)
    const cores = Array.isArray(item.cores) ? item.cores : []
    // Como no sistema de referência: o plano único leva o nome do Tipo de Plano do produto (ex.: CARTUCHO),
    // o formato aberto (planificação do cálculo) e a impressão "NxM · processo".
    const tipoPlano = item.tipoPlanoId
      ? await prisma.tipoPlanoGrafico.findFirst({ where: { id: item.tipoPlanoId, empresaId }, select: { nome: true } })
      : null
    const { linha } = await modeloDoItem(empresaId, itemId)
    const nomePlano = (tipoPlano?.nome ?? linha ?? item.descricao ?? '').trim().slice(0, 60) || 'Plano'
    const planif = ((item.resultadoCalculo ?? {}) as { planificacao?: { larguraMm?: unknown; alturaMm?: unknown } }).planificacao
    // Papel do plano: o do item; item gravado só com suporte + gramatura usa o papel do cadastro do par.
    const papelDoItem =
      item.papelId ??
      (await papelPorSuporteEGramatura(empresaId, item.suporteId, num(item.gramatura), {
        largura: num(item.formatoCorteLarguraMm),
        altura: num(item.formatoCorteAlturaMm),
      }))?.id ??
      null
    // Formato (A): o digitado no item; senão a peça aberta pelas medidas (como no sistema de referência);
    // senão a planificação do cálculo.
    const med = (item.medidas ?? {}) as Record<string, unknown>
    const peca = formatoAbertoDaPeca({
      L: num(med.L ?? med.largura),
      A: num(med.A ?? med.altura),
      P: num(med.P),
      abaColaMm: num(item.abaColaMm),
      abaFechamentoMm: num(item.abaFechamentoMm),
    })
    const abertoL = num(item.formatoAbertoLarguraMm) ?? peca?.largura ?? num(planif?.larguraMm)
    const abertoA = num(item.formatoAbertoAlturaMm) ?? peca?.altura ?? num(planif?.alturaMm)
    // Cores impressas: as do item (a Escala gravada como uma linha vale 4). As entradas o cálculo deriva
    // da máquina (cadastro com acerto por entrada) e aparecem em "impressaoCalculada".
    const nCores = (num(item.numCores) ?? 0) > 0 ? Number(item.numCores) : chapasDeMatriz(cores as CorParaChapas[]) || cores.length
    return {
      atividadesProduto: [],
      tipos: [
        {
          planoId: null,
          nome: nomePlano,
          tiragem: null,
          ocorrencias: 1,
          formatoLarguraMm: abertoL != null && abertoA != null ? Math.round(abertoL * 100) / 100 : null,
          formatoAlturaMm: abertoL != null && abertoA != null ? Math.round(abertoA * 100) / 100 : null,
          formatoFolhaLarguraMm: num(item.formatoCorteLarguraMm),
          formatoFolhaAlturaMm: num(item.formatoCorteAlturaMm),
          // Montagem do item (peças por folha): digitada ou linhas × colunas.
          aproveitamento:
            (aproveitamentoDoItem ?? 0) > 0
              ? Math.round(Number(aproveitamentoDoItem))
              : (num(item.montagemLinhas) ?? 0) > 0 && (num(item.montagemColunas) ?? 0) > 0
                ? Number(item.montagemLinhas) * Number(item.montagemColunas)
                : null,
          capa: { suporteId: papelDoItem, gramatura: num(item.gramatura) },
          impressao: cores.length > 0
            ? {
                cores: `${nCores}x0`,
                processoImpressao: item.processoImpressao ?? null,
                coberturaTinta: item.coberturaTintaTexto ?? null,
                maquinaId: item.maquinaId,
                numCores: cores.length,
                tintas: cores,
              }
            : null,
          // Microondulado do item de plano único (combo "Microondulado" da tela do item).
          micro: item.microSuporteId ? { suporteId: item.microSuporteId } : null,
          atividades: ids.map((id) => ({ acabamentoId: id, classe: classes.get(id) ?? 'OUTRA' })),
        },
      ],
    }
  }

  const todosIds = [...new Set(planos.flatMap((p) => idsDeAcabamentos(p.acabamentosRicos)))]
  const classes = await classesDasAtividades(empresaId, todosIds)
  const tipos: TipoPlanoEntrada[] = planos.map((p) => {
    const esp = (p.especificacao ?? {}) as Record<string, unknown>
    const aberto = esp.formatoAberto as { largura?: unknown; altura?: unknown } | null | undefined
    const capaInt = suporteDaEspec(esp.capaInterna)
    const ci = (esp.capaInterna ?? {}) as EspecSuporte
    // Folha (C) do plano = o "Corte" da tela do plano; a coluna formato do plano guarda o Formato Aberto
    // (a peça). Peças por folha = a montagem (ex.: 2X2 = 4). Antes a folha nascia com o tamanho da peça e
    // aproveitamento 1 — folhas = quantidade, papel e máquinas muito acima/abaixo do real.
    const corte = dimensoesDoTexto(esp.corte)
    const montagem = pecasDaMontagem(esp.montagem)
    const micro = suporteDaEspec(esp.microondulado)
    const microEsp = (esp.microondulado ?? {}) as { ajusteCorteMicro?: unknown }
    const ajusteMicro = num(microEsp.ajusteCorteMicro) ?? AJUSTE_CORTE_MICRO_PADRAO_MM
    return {
      planoId: p.id,
      nome: p.nome,
      tiragem: num(esp.tiragem),
      ocorrencias: num(esp.ocorrencias) ?? 1,
      formatoLarguraMm: num(aberto?.largura),
      formatoAlturaMm: num(aberto?.altura),
      formatoFolhaLarguraMm: corte ? corte[0] : num(p.formatoLarguraMm),
      formatoFolhaAlturaMm: corte ? corte[1] : num(p.formatoAlturaMm),
      ...(montagem ? { aproveitamento: montagem } : {}),
      capa: { suporteId: p.suporteId, gramatura: num(p.gramatura) },
      impressao: impressaoDoPlano(p, esp),
      micro: micro && corte
        ? { ...micro, formatoFolhaLarguraMm: Math.max(1, corte[0] - ajusteMicro), formatoFolhaAlturaMm: Math.max(1, corte[1] - ajusteMicro) }
        : micro,
      capaInterna: capaInt
        ? {
            ...capaInt,
            impressao: typeof ci.cores === 'string' && /[1-9]/.test(ci.cores)
              ? {
                  cores: ci.cores,
                  processoImpressao: typeof ci.processoImpressao === 'string' ? ci.processoImpressao : null,
                  coberturaTinta: (ci.coberturaTinta as number | null | undefined) ?? null,
                  numCores: (ci.cores.match(/\d+/g) ?? []).reduce((s, n) => s + Number(n), 0),
                }
              : null,
          }
        : null,
      atividades: idsDeAcabamentos(p.acabamentosRicos).map((id) => ({ acabamentoId: id, classe: classes.get(id) ?? 'OUTRA' })),
    }
  })
  return { tipos, atividadesProduto: idsDeAcabamentos(item.acabamentosRicos) }
}

/**
 * Folha do microondulado = corte da capa menos este ajuste, em cada lado, quando o plano não informa o
 * "Ajuste Corte Micro". No sistema de referência os cartuchos compostos da Wega usam micro 10 mm menor
 * que a capa (ex.: capa 700x870 → micro 690x860; 520x780 → 510x770).
 */
export const AJUSTE_CORTE_MICRO_PADRAO_MM = 10

/** "550X850", "550 x 850", "550×850" → [550, 850]. Null se não houver duas medidas positivas. */
export function dimensoesDoTexto(v: unknown): [number, number] | null {
  if (typeof v !== 'string') return null
  const m = v.replace(',', '.').match(/(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)/)
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[2])
  return a > 0 && b > 0 ? [a, b] : null
}

/** Montagem "2X2" → 4 peças por folha; "4" → 4. Null se vazia ou inválida. */
export function pecasDaMontagem(v: unknown): number | null {
  if (typeof v === 'number') return v > 0 ? Math.round(v) : null
  const d = dimensoesDoTexto(v)
  if (d) return Math.round(d[0] * d[1])
  const n = typeof v === 'string' ? Number(v.trim()) : NaN
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

export type FolhaRegistro = Awaited<ReturnType<typeof listarFolhas>>[number]

export function listarFolhas(empresaId: string, itemId: string) {
  return prisma.folhaCalculoGrafico.findMany({ where: { itemId, empresaId }, orderBy: { sequencia: 'asc' } })
}

export function listarAtividades(empresaId: string, itemId: string) {
  return prisma.atividadeFolhaGrafico.findMany({ where: { itemId, empresaId }, orderBy: { sequencia: 'asc' } })
}

/** O item tem Planos do Cálculo? Falha de leitura = não (o item segue o cálculo de hoje). */
export async function itemTemFolhas(empresaId: string, itemId: string): Promise<boolean> {
  try {
    return (await prisma.folhaCalculoGrafico.count({ where: { itemId, empresaId } })) > 0
  } catch {
    return false
  }
}

const lista = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Marca em `camposManuais` da atividade: o "Aplicado sobre" foi definido no Editor. */
export const MARCA_APLICADO_SOBRE = 'aplicadoSobre'

// ============================================================================
// Geração / regeração
// ============================================================================

/** Gera (ou regera) as folhas do item. Preserva avulsas, campos digitados e detalhes das atividades. */
export async function gerarFolhasDoItem(empresaId: string, itemId: string): Promise<void> {
  const { modelo } = await modeloDoItem(empresaId, itemId)
  const { tipos, atividadesProduto } = await tiposDoItem(empresaId, itemId)
  const existentes = await listarFolhas(empresaId, itemId)
  const ativExistentes = await listarAtividades(empresaId, itemId)

  const paraGerador: FolhaExistente[] = existentes.map((f) => ({
    id: f.id,
    planoId: f.planoId,
    papel: f.papel as PapelFolha,
    sequencia: f.sequencia,
    camposManuais: lista(f.camposManuais),
    valores: {
      nome: f.nome, tiragem: f.tiragem, ocorrencias: f.ocorrencias,
      formatoLarguraMm: num(f.formatoLarguraMm), formatoAlturaMm: num(f.formatoAlturaMm),
      formatoFolhaLarguraMm: num(f.formatoFolhaLarguraMm), formatoFolhaAlturaMm: num(f.formatoFolhaAlturaMm),
      suporteId: f.suporteId, gramatura: num(f.gramatura), impressao: f.impressao,
      aproveitamento: f.aproveitamento,
    },
  }))
  const gerado = gerarFolhas(modelo, tipos, paraGerador)

  // Detalhes digitados das atividades, por (folha antiga, atividade).
  const detalhePorChave = new Map(
    ativExistentes.map((a) => [`${a.folhaId ?? 'produto'}|${a.acabamentoId}`, a]),
  )

  await prisma.$transaction(async (tx) => {
    const manter = new Set(gerado.folhas.map((f) => f.idExistente).filter((x): x is string => !!x))
    await tx.folhaCalculoGrafico.deleteMany({ where: { itemId, empresaId, id: { notIn: [...manter] } } })
    // Sequências temporárias negativas para não bater no unique (itemId, sequencia).
    await tx.folhaCalculoGrafico.updateMany({ where: { itemId, empresaId }, data: { sequencia: { multiply: -1 } } })
    const idDaFolha: string[] = []
    for (const f of gerado.folhas) {
      const dados = {
        planoId: f.planoId, papel: f.papel, sequencia: f.sequencia, nome: f.nome.slice(0, 60), tiragem: f.tiragem,
        ocorrencias: f.ocorrencias, formatoLarguraMm: f.formatoLarguraMm, formatoAlturaMm: f.formatoAlturaMm,
        formatoFolhaLarguraMm: f.formatoFolhaLarguraMm, formatoFolhaAlturaMm: f.formatoFolhaAlturaMm,
        suporteId: f.suporteId, gramatura: f.gramatura,
        impressao: (f.impressao ?? undefined) as Prisma.InputJsonValue | undefined,
        camposManuais: f.camposManuais as unknown as Prisma.InputJsonValue,
        alteradaNoEditor: f.alteradaNoEditor,
        ...(f.aproveitamento !== undefined ? { aproveitamento: f.aproveitamento } : {}),
      }
      if (f.idExistente) {
        // AVULSO não é tocada pela geração (só a posição).
        const data = f.papel === 'AVULSO' ? { sequencia: f.sequencia } : dados
        await tx.folhaCalculoGrafico.updateMany({ where: { id: f.idExistente, empresaId }, data })
        idDaFolha.push(f.idExistente)
      } else {
        const criada = await tx.folhaCalculoGrafico.create({ data: { ...dados, empresaId, itemId } })
        idDaFolha.push(criada.id)
      }
    }
    // "Aplicado sobre" já ajustado no Editor: mantém a distribuição feita à mão (as atividades de folhas
    // removidas caem junto com a folha) e só acrescenta as atividades novas marcadas no Tipo de Plano.
    if (ativExistentes.some((a) => lista(a.camposManuais).includes(MARCA_APLICADO_SOBRE))) {
      const restantes = await tx.atividadeFolhaGrafico.findMany({ where: { itemId, empresaId }, select: { acabamentoId: true, sequencia: true } })
      const jaTem = new Set(restantes.map((a) => a.acabamentoId))
      let seqM = restantes.reduce((m, a) => Math.max(m, a.sequencia), 0)
      const novos = new Set<string>()
      for (const a of gerado.atividades) {
        if (jaTem.has(a.acabamentoId) || novos.has(`${a.folha}|${a.acabamentoId}`)) continue
        novos.add(`${a.folha}|${a.acabamentoId}`)
        seqM++
        await tx.atividadeFolhaGrafico.create({
          data: { empresaId, itemId, folhaId: a.folha === null ? null : idDaFolha[a.folha], acabamentoId: a.acabamentoId, sequencia: seqM },
        })
      }
      return
    }
    // Atividades: as das folhas geradas são recriadas (com os detalhes antigos); as das avulsas ficam.
    const idsAvulsas = gerado.folhas.filter((f) => f.papel === 'AVULSO').map((f) => f.idExistente!)
    await tx.atividadeFolhaGrafico.deleteMany({
      where: { itemId, empresaId, OR: [{ folhaId: null }, { folhaId: { notIn: idsAvulsas } }] },
    })
    let seq = 0
    const criar = async (folhaId: string | null, acabamentoId: string) => {
      const antiga = detalhePorChave.get(`${folhaId ?? 'produto'}|${acabamentoId}`)
      seq++
      await tx.atividadeFolhaGrafico.create({
        data: {
          empresaId, itemId, folhaId, acabamentoId, sequencia: seq,
          detalhes: (antiga?.detalhes ?? undefined) as Prisma.InputJsonValue | undefined,
          camposManuais: (antiga?.camposManuais ?? undefined) as Prisma.InputJsonValue | undefined,
          materiais: (antiga?.materiais ?? undefined) as Prisma.InputJsonValue | undefined,
          infoComplementar: antiga?.infoComplementar ?? null,
        },
      })
    }
    for (const a of gerado.atividades) await criar(a.folha === null ? null : idDaFolha[a.folha], a.acabamentoId)
    for (const id of atividadesProduto) await criar(null, id)
  })
}

// ============================================================================
// Cálculo das folhas
// ============================================================================

export interface DetalhesAtividade {
  tiragem?: number | null
  producaoHora?: number | null
  entradas?: number | null
  repeticoes?: string | null
  tempoPrimeiroAcertoMin?: number | null
  quantAcertos?: number | null
  tempoPorAcertoMin?: number | null
  quebraFixa?: number | null
  quebraVariavel?: number | null
  formatoCorte?: string | null
  centroProducaoId?: string | null
  restricaoIds?: string[]
}

/** Material escolhido numa atividade do plano (consumo pela cobertura frente/verso, no MD). */
interface MaterialAtividadeGravado {
  materialAcabamentoId?: string
  medida?: string | null
  coberturaFrente?: number | null
  coberturaVerso?: number | null
}

export interface OpcoesFolha {
  naoCalcular?: boolean
  naoCobrarImpressao?: boolean
  naoExibirProposta?: boolean
  tiraRetira?: boolean
  pinca?: boolean
  refileFolha?: number | null
  refileFinal?: number | null
  contraPinca?: number | null
  corteDuplo?: number | null
}

/** Acabamentos do motor para a folha: base do item/plano + detalhes digitados no Editor. */
function acabamentosDaFolha(
  base: Map<string, AcabamentoRicoInput>,
  atividades: Array<{ acabamentoId: string; detalhes: unknown }>,
  ctx: { quantidade: number; aproveitamento: number | null } = { quantidade: 0, aproveitamento: null },
): AcabamentoRicoInput[] {
  return atividades.map((a) => {
    const d = (a.detalhes ?? {}) as DetalhesAtividade
    const b = base.get(a.acabamentoId) ?? { acabamentoId: a.acabamentoId }
    const fator = fatorOperacaoDigitado(d, b.unidadeBase, ctx)
    const restricao = Array.isArray(d.restricaoIds) ? d.restricaoIds.find((x) => typeof x === 'string' && x !== '') : undefined
    return {
      ...b,
      acabamentoId: a.acabamentoId,
      ...(d.centroProducaoId ? { centroProducaoId: d.centroProducaoId } : {}),
      ...(restricao ? { restricaoAcabamentoId: restricao } : {}),
      ...(num(d.producaoHora) != null ? { producaoHora: Number(d.producaoHora), producaoDigitada: true } : {}),
      ...(num(d.quantAcertos) != null ? { quantAcertos: Number(d.quantAcertos) } : {}),
      ...(num(d.tempoPorAcertoMin) != null ? { tempoPorAcertoMin: Number(d.tempoPorAcertoMin) } : {}),
      ...(num(d.tempoPrimeiroAcertoMin) != null ? { tempoPrimeiroAcertoMin: Number(d.tempoPrimeiroAcertoMin), acertoDigitado: true } : {}),
      ...(fator !== 1 ? { fatorOperacao: (Number(b.fatorOperacao) > 0 ? Number(b.fatorOperacao) : 1) * fator } : {}),
    }
  })
}

/**
 * Valores digitados na janela da impressão do plano (o resto segue a máquina): produção/hora troca a
 * velocidade da faixa; entradas multiplicam as passagens; o tempo de acerto (min) troca o acerto total.
 */
export function aplicarImpressaoDigitada(params: ParamsOrcamento, imp: ImpressaoEntrada | undefined): void {
  if (!imp) return
  const m = params.maquinaImpressao as unknown as Record<string, unknown>
  const ph = num(imp.producaoHora)
  if (ph != null && ph > 0) m.velocidade = ph
  const ent = num(imp.entradas)
  // Entradas digitadas: substituem as passadas calculadas; sobre um fator de operação do cadastro, multiplicam.
  if (ent != null && ent > 1) {
    m.fatorOperacao = fatorOperacaoDasPassadas(params) ? ent : (Number(m.fatorOperacao) > 0 ? Number(m.fatorOperacao) : 1) * ent
  }
  const acerto = num(imp.tempoAcertoMin)
  if (acerto != null && acerto >= 0) {
    // Mesmo nº de cores que o motor usa no acerto (numCoresImpressao, senão as cores do plano).
    const cores = Number(m.numCoresImpressao) > 0 ? Number(m.numCoresImpressao) : params.cores.length || 1
    m.acertoPorCorMin = acerto > 0 ? acerto / cores : 0.0001
    m.setupMinutos = 0
  }
}

/** O que o cálculo usou na impressão do plano (mostrado na janela da impressão). */
function impressaoCalculada(params: ParamsOrcamento, resultado: ResultadoOrcamento) {
  const etapa = resultado.maquinas?.detalhePorEtapa?.[0]
  const m = params.maquinaImpressao as unknown as Record<string, unknown>
  return {
    tiragem: params.quantidade,
    folhas: num(resultado.encaixe?.folhasNecessarias),
    producaoHora: num(m.velocidade),
    // Passadas que o cálculo usou (máquina com acerto por entrada: cores + verniz ÷ unidades da máquina).
    entradas: Number.isInteger(Number(m.fatorOperacao)) && Number(m.fatorOperacao) > 1 ? Number(m.fatorOperacao) : 1,
    tempoAcertoMin: etapa ? Math.round(Number(etapa.setupMin) * 100) / 100 : null,
    tempoProducaoMin: etapa ? Math.round(Number(etapa.operacaoMin) * 100) / 100 : null,
  }
}

/** "2x2" → 4; inválido → null. */
export function pecasDaRepeticao(v: unknown): number | null {
  const m = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(String(v ?? ''))
  if (!m) return null
  const p = Number(m[1]) * Number(m[2])
  return p > 0 ? p : null
}

/**
 * Fator sobre as unidades processadas pela máquina quando o Editor tem valores digitados, como no sistema
 * de referência: entradas multiplicam as passagens; a tiragem digitada troca a do item; as repetições
 * digitadas trocam as peças por folha (atividade por folha) ou dividem as peças (atividade por produto).
 * Sem nada digitado = 1 (o cálculo não muda).
 */
export function fatorOperacaoDigitado(
  d: DetalhesAtividade,
  unidadeBase: unknown,
  ctx: { quantidade: number; aproveitamento: number | null },
): number {
  let f = 1
  const entradas = num(d.entradas)
  if (entradas != null && entradas > 0) f *= entradas
  const tiragem = num(d.tiragem)
  if (tiragem != null && tiragem > 0 && ctx.quantidade > 0) f *= tiragem / ctx.quantidade
  const rep = pecasDaRepeticao(d.repeticoes)
  if (rep != null) {
    if (unidadeBase === 'PRODUTO') {
      // Atividade por produto com a montagem da FOLHA digitada (ex.: 3x1 numa folha de 3 peças): é o valor
      // da folha copiado para uma atividade que cobra por peça; dividiria o tempo por 3 (Bobst 68 do 15388:
      // 0:51 em vez de 2:33). Esse caso não altera o custo.
      const ehMontagemDaFolha = !!ctx.aproveitamento && ctx.aproveitamento > 1 && rep === ctx.aproveitamento
      if (!ehMontagemDaFolha) f /= rep
    } else if (ctx.aproveitamento && ctx.aproveitamento > 0) f *= ctx.aproveitamento / rep
  }
  return f
}

/** Valores que o cálculo usou em cada atividade (mostrados na janela "Detalhes..." do Editor). */
function atividadesCalculadas(
  params: ParamsOrcamento,
  resultado: ResultadoOrcamento,
  montagem?: { linhas?: number | null; colunas?: number | null },
) {
  const aprov = Number(resultado.encaixe?.aproveitamento ?? params.aproveitamentoManual ?? 0)
  const lin = Number(montagem?.linhas ?? (params as unknown as { montagemLinhas?: unknown }).montagemLinhas ?? 0)
  const col = Number(montagem?.colunas ?? (params as unknown as { montagemColunas?: unknown }).montagemColunas ?? 0)
  // Mostra a montagem como digitada (ex.: 3x3) quando ela dá as mesmas peças por folha.
  const repFolha = lin > 0 && col > 0 && lin * col === aprov ? `${lin}x${col}` : aprov > 0 ? `${aprov}x1` : null
  return ((params.acabamentos ?? []) as unknown as Array<Record<string, unknown>>)
    .filter((a) => a.naturezaCusto === 'HORA_MAQUINA' && typeof a.acabamentoId === 'string')
    .map((a) => ({
      acabamentoId: a.acabamentoId as string,
      tiragem: params.quantidade,
      producaoHora: num(a.producaoHora),
      entradas: 1,
      repeticoes: a.unidadeBase === 'PRODUTO' ? '1x1' : repFolha,
      tempoPrimeiroAcertoMin: num(a.tempoPrimeiroAcertoMin),
      quantAcertos: num(a.quantAcertos),
      tempoPorAcertoMin: num(a.tempoPorAcertoMin),
    }))
}

/** Folha sem impressão (micro, impressão vazia ou "não cobrar impressão"): tira máquina e tinta do custo. */
function semImpressao(r: ResultadoOrcamento): ResultadoOrcamento {
  const maq = Number(r.maquinas?.custoTotal ?? 0)
  const tinta = Number(r.tinta?.custoTotal ?? 0)
  if (maq <= 0 && tinta <= 0) return r
  const custoAntes = Number(r.custoProducao) || 0
  r.custoTransformacao = r2(Math.max(0, r.custoTransformacao - maq))
  r.materialDireto = r2(Math.max(0, r.materialDireto - tinta))
  r.custoProducao = r2(r.materialDireto + r.custoTransformacao + r.servicoExterno)
  r.custoTotal = r2(Math.max(0, r.custoTotal - maq - tinta))
  if (custoAntes > 0) r.precoVenda = r2(r.precoVenda * (r.custoProducao / custoAntes))
  // O detalhe some junto: a tela não pode mostrar impressão/tinta de folha que não é impressa (micro).
  r.maquinas = { ...r.maquinas, custoTotal: 0, detalhePorEtapa: [] }
  r.tinta = { ...r.tinta, custoTotal: 0, detalhePorCor: [] }
  // Chapas da impressão também não se aplicam a folha sem impressão.
  const rr = r as unknown as { itensDiversosDetalhe?: Array<{ descricao?: unknown; valor?: unknown }> }
  if (Array.isArray(rr.itensDiversosDetalhe)) {
    const chapas = rr.itensDiversosDetalhe.filter((d) => /^(chapas|matriz de impress)/i.test(String(d?.descricao ?? '')))
    const valorChapas = chapas.reduce((s, d) => s + (Number(d?.valor) || 0), 0)
    if (valorChapas > 0) {
      const antes = Number(r.custoProducao) || 0
      r.materialDireto = r2(Math.max(0, r.materialDireto - valorChapas))
      r.custoProducao = r2(r.materialDireto + r.custoTransformacao + r.servicoExterno)
      r.custoTotal = r2(Math.max(0, r.custoTotal - valorChapas))
      if (antes > 0) r.precoVenda = r2(r.precoVenda * (r.custoProducao / antes))
      rr.itensDiversosDetalhe = rr.itensDiversosDetalhe.filter((d) => !chapas.includes(d))
    }
  }
  return r
}

type MaterialCadastro = { nome: string; unidade: UnidadeMaterial; preco: number; consumoGM2: number | null; quantidadePorUnidade: number | null }

/** Cadastro dos materiais escolhidos nas atividades (uma consulta, multi-tenant). */
async function materiaisDasAtividades(empresaId: string, atividades: Array<{ materiais: unknown }>): Promise<Map<string, MaterialCadastro>> {
  const ids = new Set<string>()
  for (const a of atividades) {
    if (!Array.isArray(a.materiais)) continue
    for (const m of a.materiais as MaterialAtividadeGravado[]) if (m?.materialAcabamentoId) ids.add(m.materialAcabamentoId)
  }
  if (ids.size === 0) return new Map()
  const lista = await prisma.materialAcabamento.findMany({
    where: { empresaId, id: { in: [...ids] } },
    select: { id: true, nome: true, unidadeCusto: true, valorReferencia: true, consumoGM2: true, quantidadePorUnidade: true },
  })
  return new Map(
    lista.map((m) => [
      m.id,
      {
        nome: m.nome,
        unidade: unidadeDoMaterial(m.unidadeCusto),
        preco: Number(m.valorReferencia ?? 0),
        consumoGM2: num(m.consumoGM2),
        quantidadePorUnidade: num(m.quantidadePorUnidade),
      },
    ]),
  )
}

/**
 * Materiais escolhidos nas atividades da folha: consumo pela cobertura frente/verso sobre as folhas
 * calculadas, somado no Material Direto (com o preço acompanhando pelo mesmo fator de margem).
 */
function somarMateriaisDasAtividades(
  resultado: ResultadoOrcamento,
  params: ParamsOrcamento,
  atividades: Array<{ materiais: unknown }>,
  cadastro: Map<string, MaterialCadastro>,
): ResultadoOrcamento {
  if (cadastro.size === 0) return resultado
  // O resultado já passou pelo detalhamento do relatório: o papel traz `folhas` (não mais `folhasBrutas`).
  // Sem este fallback a área saía 0 e o material (verniz, cola) não era cobrado.
  const papelRes = resultado.papel as { folhasBrutas?: unknown; folhas?: unknown } | undefined
  const folhas = Number(papelRes?.folhasBrutas ?? papelRes?.folhas ?? 0)
  const folhaM2 = (Number(params.maquinaImpressao.formatoLargura) / 1000) * (Number(params.maquinaImpressao.formatoAltura) / 1000)
  const consumos: Array<{ materialAcabamentoId: string; nome: string; computarCusto: true; quantidade: number; valorUnitario: number }> = []
  for (const a of atividades) {
    if (!Array.isArray(a.materiais)) continue
    for (const m of a.materiais as MaterialAtividadeGravado[]) {
      const cad = m?.materialAcabamentoId ? cadastro.get(m.materialAcabamentoId) : undefined
      if (!cad) continue
      const c = consumoDoMaterial(
        { ...cad, coberturaFrente: num(m.coberturaFrente), coberturaVerso: num(m.coberturaVerso) },
        folhas,
        folhaM2,
        params.quantidade,
      )
      if (c.subtotal > 0) {
        consumos.push({ materialAcabamentoId: m.materialAcabamentoId!, nome: c.nome, computarCusto: true, quantidade: c.quantidade, valorUnitario: c.valorUnitario })
      }
    }
  }
  if (consumos.length === 0) return resultado
  const anteriores = (resultado as unknown as { materiaisComputados?: unknown[] }).materiaisComputados ?? []
  const delta = somarMateriaisComputados(consumos)
  aplicarMateriaisComputadosAoResultado(resultado, delta, consumos)
  const r = resultado as unknown as { materiaisComputados?: unknown[] }
  r.materiaisComputados = [...anteriores, ...(r.materiaisComputados ?? [])]
  return resultado
}

/** Cadastro dos materiais citados no Tipo de Plano (uma consulta, multi-tenant). */
async function cadastroDosMateriaisDoPlano(
  empresaId: string,
  acabamentos: ReadonlyArray<{ materiais?: unknown }>,
): Promise<Map<string, CadastroMaterialPlano>> {
  const ids = idsDeMateriaisDosAcabamentos(acabamentos)
  if (ids.length === 0) return new Map()
  try {
    const lista = await prisma.materialAcabamento.findMany({
      where: { empresaId, id: { in: ids } },
      select: { id: true, nome: true, unidadeCusto: true, tipoMaterial: true, valorReferencia: true, consumoGM2: true, consumoGMLinear: true },
    })
    return new Map(
      lista.map((m) => [
        m.id,
        {
          nome: m.nome,
          unidade: unidadeDoMaterial(m.unidadeCusto),
          natureza: naturezaDoMaterial(m.tipoMaterial ?? null),
          preco: num(m.valorReferencia),
          consumoGM2: num(m.consumoGM2),
          consumoGMLinear: num(m.consumoGMLinear),
        },
      ]),
    )
  } catch {
    return new Map()
  }
}

function materialJaCobradoPeloMotor(resultado: ResultadoOrcamento, nomeAtividade: unknown): boolean {
  const nome = String(nomeAtividade ?? '').trim().toLowerCase()
  if (!nome) return false
  const itens = (resultado as unknown as { matAcabamento?: { itens?: Array<{ nome?: unknown; subtotal?: unknown }> } }).matAcabamento?.itens
  if (!Array.isArray(itens)) return false
  return itens.some((i) => {
    const n = String(i?.nome ?? '').trim().toLowerCase()
    return Number(i?.subtotal) > 0 && (n === nome || n.endsWith(`— ${nome}`))
  })
}

/** Materiais que o item já cobra pela seleção do item (para não cobrar de novo pelo plano). */
async function materiaisJaCobradosNoItem(empresaId: string, itemId: string): Promise<Set<string>> {
  try {
    const item = await prisma.itemOrcamentoGrafico.findFirst({ where: { id: itemId, empresaId }, select: { materiaisAcabamento: true } })
    const ids = new Set<string>()
    if (Array.isArray(item?.materiaisAcabamento)) {
      for (const l of item.materiaisAcabamento as Array<{ materialAcabamentoId?: unknown; computarCusto?: unknown }>) {
        if (typeof l?.materialAcabamentoId === 'string' && l.computarCusto === true) ids.add(l.materialAcabamentoId)
      }
    }
    return ids
  } catch {
    return new Set()
  }
}

/**
 * Material escolhido no Tipo de Plano para a atividade (sem material escolhido no Editor): soma no MD
 * do plano do cálculo. A atividade com material próprio do Editor continua só com o dela.
 */
function somarMateriaisDoTipoDePlano(
  resultado: ResultadoOrcamento,
  params: ParamsOrcamento,
  atividades: Array<{ acabamentoId: string; materiais: unknown }>,
  base: Map<string, AcabamentoRicoInput>,
  cadastro: Map<string, CadastroMaterialPlano>,
  jaNoItem: Set<string>,
): ResultadoOrcamento {
  if (cadastro.size === 0) return resultado
  const ja = new Set(jaNoItem)
  const acabs: Array<{ materiais?: unknown; medidaMm?: unknown }> = []
  for (const a of atividades) {
    const proprios = Array.isArray(a.materiais) ? (a.materiais as MaterialAtividadeGravado[]) : []
    if (proprios.length > 0) {
      for (const m of proprios) if (m?.materialAcabamentoId) ja.add(m.materialAcabamentoId)
      continue
    }
    const rico = base.get(a.acabamentoId) as (AcabamentoRicoInput & { materiais?: unknown }) | undefined
    if (!rico) continue
    // Atividade de material que o motor já cobra pelo preço da própria atividade: não soma de novo.
    if (materialJaCobradoPeloMotor(resultado, rico.nome)) continue
    acabs.push({ materiais: rico.materiais, medidaMm: rico.medidaMm })
  }
  if (acabs.length === 0) return resultado
  const consumos = consumosDosMateriaisDoPlano(acabs, cadastro, {
    tiragem: params.quantidade,
    areaImpressaM2: areaImpressaDoItem(resultado, params.papel?.gramatura),
    jaComputados: ja,
  })
  if (consumos.length === 0) return resultado
  const anteriores = (resultado as unknown as { materiaisComputados?: unknown[] }).materiaisComputados ?? []
  aplicarMateriaisComputadosAoResultado(resultado, somarMateriaisComputados(consumos), consumos)
  const r = resultado as unknown as { materiaisComputados?: unknown[] }
  r.materiaisComputados = [...anteriores, ...(r.materiaisComputados ?? [])]
  return resultado
}

export interface FolhaCalculada {
  folhaId: string
  sequencia: number
  resultado: ResultadoOrcamento | null
  params: ParamsOrcamento | null
}

/**
 * Calcula as folhas do item na `quantidade` informada (tiragem do item quando omitida). Não grava.
 * `inputBase` = input do item já montado pela rota (`reconstruirInputBaseDoItem`).
 */
export async function calcularFolhas(
  empresaId: string,
  itemId: string,
  inputBase: ItemOrcamentoInput,
  quantidade?: number,
  opts: { exigirMaquina?: boolean } = {},
): Promise<FolhaCalculada[]> {
  const folhas = await listarFolhas(empresaId, itemId)
  const atividades = await listarAtividades(empresaId, itemId)
  const materiaisCadastro = await materiaisDasAtividades(empresaId, atividades)
  const planos = await prisma.planoCalculoGrafico.findMany({
    where: { itemId, empresaId },
    select: { id: true, acabamentosRicos: true },
  })
  const base = new Map<string, AcabamentoRicoInput>()
  const juntar = (json: unknown) => {
    if (!Array.isArray(json)) return
    for (const a of json as AcabamentoRicoInput[]) if (a?.acabamentoId && !base.has(a.acabamentoId)) base.set(a.acabamentoId, a)
  }
  for (const p of planos) juntar(p.acabamentosRicos)
  juntar(inputBase.acabamentosRicos)
  const materiaisPlano = await cadastroDosMateriaisDoPlano(empresaId, [...base.values()] as Array<{ materiais?: unknown }>)
  const jaNoItem = materiaisPlano.size > 0 ? await materiaisJaCobradosNoItem(empresaId, itemId) : new Set<string>()

  const produto = atividades.filter((a) => a.folhaId === null)
  const capasSemPlano = folhas.filter((x) => x.planoId === null && x.papel === 'CAPA').length
  const saida: FolhaCalculada[] = []
  for (const f of folhas) {
    const opcoes = (f.opcoes ?? {}) as OpcoesFolha
    if (opcoes.naoCalcular) {
      saida.push({ folhaId: f.id, sequencia: f.sequencia, resultado: null, params: null })
      continue
    }
    const daFolha = atividades.filter((a) => a.folhaId === f.id)
    // Atividades do produto entram uma vez, na 1ª folha calculada.
    const comProduto = saida.every((s) => s.resultado === null) ? [...daFolha, ...produto] : daFolha
    const impressoes = (Array.isArray(f.impressao) ? f.impressao : []) as unknown as ImpressaoEntrada[]
    const imp = impressoes[0]
    const tintas = (Array.isArray(imp?.tintas) ? imp?.tintas : []) as CorInput[]
    const nc = (f.suporteNc ?? null) as { custoKg?: unknown; gramatura?: unknown } | null
    const qtdBase = quantidade ?? f.tiragem ?? inputBase.quantidade
    const imprime = f.papel !== 'MICRO' && !!imp && tintas.length > 0 && !opcoes.naoCobrarImpressao
    if (opts.exigirMaquina && imprime && !(imp?.maquinaId ?? inputBase.maquinaId)) {
      throw new EditorCalculoError(400, `Escolha o centro de produção da impressão do plano "${f.nome}" antes de calcular.`)
    }
    const primeiraCalculada = saida.every((s) => s.resultado === null)
    const input: ItemOrcamentoInput = {
      ...inputBase,
      // Acondicionamento (caixas do produto) entra uma vez, no 1º plano calculado.
      ...(primeiraCalculada ? {} : { acondicionamento: null, conteudoVolume: null }),
      chapas: { quantidade: num(imp?.chapasQuantidade), jogos: num(imp?.chapasJogos) },
      quantidade: Math.max(1, Math.round(qtdBase * (f.ocorrencias > 0 ? f.ocorrencias : 1))),
      ...(f.aproveitamento && f.aproveitamento > 0 ? { aproveitamentoManual: f.aproveitamento, montagemLinhas: null, montagemColunas: null } : {}),
      ...(num(f.quebraVariavel) != null
        ? { perdasOverride: { ...(inputBase.perdasOverride ?? {}), impressaoPercent: Number(f.quebraVariavel) } }
        : {}),
    }
    const plano: PlanoCalculoInput = {
      nome: f.nome,
      suporteId: nc && num(nc.custoKg) ? null : f.suporteId,
      gramatura: num(nc?.gramatura) ?? num(f.gramatura) ?? undefined,
      // Preço: o do suporte "NC" da folha; senão o digitado no item vale para a capa (não para micro/avulsa).
      precoKgPapel:
        num(nc?.custoKg) ??
        (f.papel === 'CAPA' && Number(inputBase.precoKgPapelManual) > 0 ? Number(inputBase.precoKgPapelManual) : undefined),
      formatoLarguraMm: num(f.formatoFolhaLarguraMm) ?? undefined,
      formatoAlturaMm: num(f.formatoFolhaAlturaMm) ?? undefined,
      numCores: tintas.length,
      cores: tintas,
      maquinaId: imp?.maquinaId ?? null,
      // Plano único (sem planos e uma só capa): a peça é o produto → tinta pela área da peça × tiragem.
      usarAreaPecaDoItem: planos.length === 0 && f.planoId === null && f.papel === 'CAPA' && capasSemPlano === 1,
      // Item de vários planos: a peça do plano é o Formato (A) da folha (tinta = tiragem × área da peça).
      formatoPecaLarguraMm: num(f.formatoLarguraMm),
      formatoPecaAlturaMm: num(f.formatoAlturaMm),
      acabamentosRicos: acabamentosDaFolha(base, comProduto, {
        quantidade: input.quantidade,
        aproveitamento: (num(input.aproveitamentoManual) ?? 0) > 0 ? Number(input.aproveitamentoManual) : null,
      }),
    }
    const params = await montarParamsDoPlano(empresaId, input, plano)
    aplicarImpressaoDigitada(params, imp)
    let resultado = rotularImpressaoComMaquina(calcularPlano(params), params)
    ;(resultado as unknown as Record<string, unknown>).impressaoCalculada = imprime ? impressaoCalculada(params, resultado) : null
    ;(resultado as unknown as Record<string, unknown>).atividadesCalculadas = atividadesCalculadas(params, resultado, {
      linhas: inputBase.montagemLinhas,
      colunas: inputBase.montagemColunas,
    })
    // Itens fixos que o motor somou no MD (chapas, caixas, itens diversos): a lista para a estrutura de
    // custo e o relatório (antes só o item sem Planos do Cálculo mostrava; aqui o valor entrava sem linha).
    if (params.itensDiversos && params.itensDiversos.length > 0) {
      ;(resultado as unknown as Record<string, unknown>).itensDiversosDetalhe = params.itensDiversos.map((i) => ({
        descricao: i.descricao,
        valor: Math.round(Number(i.valor) * 100) / 100,
      }))
    }
    if (!imprime) resultado = semImpressao(resultado)
    resultado = somarMateriaisDasAtividades(resultado, params, daFolha, materiaisCadastro)
    resultado = somarMateriaisDoTipoDePlano(resultado, params, comProduto, base, materiaisPlano, jaNoItem)
    saida.push({ folhaId: f.id, sequencia: f.sequencia, resultado, params })
  }
  return saida
}

/** Calcula e grava o resultado de cada folha. */
export async function recalcularEGravarFolhas(empresaId: string, itemId: string, inputBase: ItemOrcamentoInput) {
  const calculadas = await calcularFolhas(empresaId, itemId, inputBase)
  for (const c of calculadas) {
    await prisma.folhaCalculoGrafico.updateMany({
      where: { id: c.folhaId, empresaId },
      data: {
        resultadoCalculo: (c.resultado ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
        custoTotal: c.resultado ? r2(Number(c.resultado.custoProducao) || 0) : 0,
      },
    })
  }
  return calculadas
}

// ============================================================================
// Visão do Editor
// ============================================================================

function calculadoDaAtividade(
  folhas: Array<{ id: string; resultadoCalculo: unknown }>,
  folhaId: string | null,
  acabamentoId: string,
): Record<string, unknown> | null {
  // Atividade do produto (sem plano) roda no 1º plano calculado.
  const alvo = folhaId ? folhas.filter((f) => f.id === folhaId) : folhas
  for (const f of alvo) {
    const lista = (f.resultadoCalculo as { atividadesCalculadas?: Array<Record<string, unknown>> } | null)?.atividadesCalculadas
    const achada = Array.isArray(lista) ? lista.find((x) => x.acabamentoId === acabamentoId) : undefined
    if (achada) {
      const { acabamentoId: _a, ...valores } = achada
      return valores
    }
  }
  return null
}

export async function montarVisaoEditor(empresaId: string, orcamentoId: string, itemId: string) {
  const item = await prisma.itemOrcamentoGrafico.findFirst({
    where: { id: itemId, orcamentoId, empresaId },
    select: {
      id: true, descricao: true, quantidade: true, siglaAcabado: true, medidas: true, custoProducao: true, valorTotal: true,
      calculoGraficoId: true, calculoGraficoOrigemId: true,
      comprimentoMm: true, larguraMm: true, alturaMm: true, acondicionamento: true,
      orcamento: { select: { numero: true, status: true } },
    },
  })
  if (!item) throw new EditorCalculoError(404, 'Item de orçamento não encontrado')
  const idCalculo = item.calculoGraficoId ?? item.calculoGraficoOrigemId
  const calculoDoItem = idCalculo
    ? await prisma.calculoGrafico.findFirst({ where: { id: idCalculo, empresaId }, select: { numero: true, numeroCalcgraf: true } })
    : null
  const numeroCalculo = calculoDoItem ? (calculoDoItem.numeroCalcgraf ?? calculoDoItem.numero ?? null) : null
  const { modelo, linha } = await modeloDoItem(empresaId, itemId)
  let calculoOrigem: number | null = null
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ n: number | null }>>(
      `SELECT COALESCE(c.numero_calcgraf, c.numero) AS n FROM item_orcamento_grafico i
         JOIN calculo_grafico c ON c.id = i.calculo_grafico_origem_id AND c.empresa_id = i.empresa_id
        WHERE i.id = $1 AND i.empresa_id = $2`,
      itemId,
      empresaId,
    )
    calculoOrigem = rows[0]?.n != null ? Number(rows[0].n) : null
  } catch {
    calculoOrigem = null
  }
  const folhas = await listarFolhas(empresaId, itemId)
  const atividades = await listarAtividades(empresaId, itemId)
  const ids = [...new Set(atividades.map((a) => a.acabamentoId))]
  const cadAtiv = ids.length
    ? await prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true, centroProducaoId: true } })
    : []
  const nomes = new Map(cadAtiv.map((a) => [a.id, a.nome]))
  const centroPadrao = new Map(cadAtiv.map((a) => [a.id, a.centroProducaoId ?? null]))
  const suporteIds = [...new Set(folhas.map((f) => f.suporteId).filter((x): x is string => !!x))]
  const suportes = suporteIds.length
    ? new Map((await prisma.precoMateriaPrima.findMany({ where: { empresaId, id: { in: suporteIds } }, select: { id: true, descricao: true } })).map((p) => [p.id, p.descricao]))
    : new Map<string, string>()
  // Limite de apara para o aviso (parâmetro da empresa; padrão 25%).
  let limiteApara = LIMITE_APARA_PADRAO
  try {
    const p = await prisma.parametro.findFirst({ where: { empresaId, chave: 'orc.limiteAparaPerc' }, select: { valor: true } })
    const v = Number(String(p?.valor ?? '').replace(',', '.'))
    if (Number.isFinite(v) && v > 0) limiteApara = v
  } catch {
    /* segue com o padrão */
  }
  const aparaDaFolha = (f: (typeof folhas)[number]) =>
    aparaCalculada(
      f.formatoLarguraMm,
      f.formatoAlturaMm,
      f.aproveitamento ?? (f.resultadoCalculo as { encaixe?: { aproveitamento?: unknown } } | null)?.encaixe?.aproveitamento,
      f.formatoFolhaLarguraMm,
      f.formatoFolhaAlturaMm,
    )
  return {
    item: {
      id: item.id,
      descricao: item.descricao,
      tiragem: item.quantidade,
      siglaAcabado: item.siglaAcabado,
      medidas: item.medidas,
      // Linha do Produto, como no sistema de referência: Comp x Larg x Alt e o acondicionamento (ex.: Caixa Padrão).
      formatoProduto: [item.comprimentoMm, item.larguraMm, item.alturaMm].every((v) => num(v) != null && Number(v) > 0)
        ? [item.comprimentoMm, item.larguraMm, item.alturaMm].map((v) => String(Number(v)).replace('.', ',')).join('x')
        : null,
      acondicionamento: Array.isArray(item.acondicionamento)
        ? (item.acondicionamento as Array<{ descricao?: unknown }>)
            .map((a) => (typeof a?.descricao === 'string' ? a.descricao.trim() : ''))
            .filter((d) => d !== '')
        : [],
      custoProducao: num(item.custoProducao),
      valorTotal: num(item.valorTotal),
      numeroOrcamento: item.orcamento?.numero ?? null,
      editavel: ['RASCUNHO', 'PRODUCAO'].includes(item.orcamento?.status ?? ''),
    },
    linhaProduto: linha,
    modelo,
    numeroCalculo,
    calculoOrigem,
    gerado: folhas.length > 0,
    folhas: folhas.map((f) => ({
      ...f,
      nomeExibido: nomeExibido({ nome: f.nome, papel: f.papel as PapelFolha }),
      suporteNome: f.suporteId ? suportes.get(f.suporteId) ?? null : null,
      camposManuais: lista(f.camposManuais),
      formatoLarguraMm: num(f.formatoLarguraMm),
      formatoAlturaMm: num(f.formatoAlturaMm),
      formatoFolhaLarguraMm: num(f.formatoFolhaLarguraMm),
      formatoFolhaAlturaMm: num(f.formatoFolhaAlturaMm),
      gramatura: num(f.gramatura),
      quebraFixa: num(f.quebraFixa),
      quebraVariavel: num(f.quebraVariavel),
      apara: num(f.apara),
      // Apara informativa: 1 − (formato A × peças por folha) ÷ formato C; aviso acima do limite (padrão 25%).
      aparaCalculada: aparaDaFolha(f),
      avisoApara: f.papel === 'MICRO' ? null : avisoDeApara(f.nome, aparaDaFolha(f), limiteApara),
      custoTotal: num(f.custoTotal),
      // O que a impressão do plano usou (tiragem, produção/hora da faixa, acerto e produção em minutos).
      impressaoCalculada: (f.resultadoCalculo as { impressaoCalculada?: unknown } | null)?.impressaoCalculada ?? null,
    })),
    atividades: atividades.map((a) => ({
      ...a,
      nome: nomes.get(a.acabamentoId) ?? 'Atividade',
      centroPadraoId: centroPadrao.get(a.acabamentoId) ?? null,
      camposManuais: lista(a.camposManuais),
      // Valores que o cálculo usou (tiragem, produção/hora da faixa × restrição, repetições, acertos).
      calculado: calculadoDaAtividade(folhas, a.folhaId, a.acabamentoId),
    })),
    custoFolhas: r2(folhas.reduce((s, f) => s + (num(f.custoTotal) ?? 0), 0)),
  }
}

// ============================================================================
// Edição
// ============================================================================

const CAMPOS_EDITAVEIS = [
  ...CAMPOS_GERADOS,
  'fibra', 'suporteNc', 'aproveitamento', 'quebraFixa', 'quebraVariavel', 'apara', 'opcoes',
] as const
type CampoEditavel = (typeof CAMPOS_EDITAVEIS)[number]

/** Grava a alteração de uma folha. Campos gerados digitados entram em `camposManuais`. */
export async function atualizarFolha(empresaId: string, itemId: string, folhaId: string, dados: Partial<Record<CampoEditavel, unknown>>) {
  const f = await prisma.folhaCalculoGrafico.findFirst({ where: { id: folhaId, itemId, empresaId } })
  if (!f) throw new EditorCalculoError(404, 'Plano do cálculo não encontrado')
  const manuais = new Set(lista(f.camposManuais))
  const data: Record<string, unknown> = {}
  for (const campo of CAMPOS_EDITAVEIS) {
    if (!(campo in dados)) continue
    data[campo] = dados[campo] ?? null
    if ((CAMPOS_GERADOS as readonly string[]).includes(campo) && f.papel !== 'AVULSO') manuais.add(campo)
  }
  if ('nome' in data && typeof data.nome === 'string') data.nome = data.nome.slice(0, 60)
  // Plano único: o plano do Editor é o próprio item. Papel, gramatura, formato (C), montagem e a impressão
  // (máquina, processo, tintas) gravam no item, e deixam de contar como "digitados" no plano — a próxima
  // geração já traz o valor do item. Uma fonte só: a primeira parte e o Editor mostram o mesmo.
  if (f.planoId === null && f.papel === 'CAPA') {
    for (const campo of await espelharNoItem(empresaId, itemId, data)) manuais.delete(campo)
  }
  await prisma.folhaCalculoGrafico.updateMany({
    where: { id: folhaId, empresaId },
    data: { ...data, camposManuais: [...manuais] as unknown as Prisma.InputJsonValue, alteradaNoEditor: manuais.size > 0 || f.papel === 'AVULSO' } as Prisma.FolhaCalculoGraficoUpdateManyMutationInput,
  })
  // Máquina escolhida no Editor: o item sem máquina passa a usá-la (a tela do item e o cálculo do
  // item deixam de usar a máquina provisória).
  const maquinaEscolhida = Array.isArray(data.impressao)
    ? (data.impressao as Array<{ maquinaId?: unknown }>).map((i) => i?.maquinaId).find((m): m is string => typeof m === 'string' && m !== '')
    : undefined
  if (maquinaEscolhida) {
    const valida = await prisma.centroProducao.findFirst({ where: { id: maquinaEscolhida, empresaId }, select: { id: true } })
    if (!valida) throw new EditorCalculoError(422, 'Máquina de impressão não encontrada.')
    await prisma.itemOrcamentoGrafico.updateMany({ where: { id: itemId, empresaId, maquinaId: null }, data: { maquinaId: maquinaEscolhida } })
  }
}

/**
 * Grava no item (plano único) os campos do plano alterados no Editor. Devolve os campos que passaram a
 * ser do item (saem da lista de digitados do plano). `empresaId` explícito.
 */
async function espelharNoItem(empresaId: string, itemId: string, data: Record<string, unknown>): Promise<string[]> {
  const item: Record<string, unknown> = {}
  const doItem: string[] = []
  if ('suporteId' in data) {
    const papelId = typeof data.suporteId === 'string' && data.suporteId ? data.suporteId : null
    const papel = papelId
      ? await prisma.precoMateriaPrima.findFirst({ where: { id: papelId, empresaId }, select: { descricao: true, suporteId: true, gramatura: true } })
      : null
    if (papelId && !papel) throw new EditorCalculoError(422, 'Suporte não encontrado no cadastro.')
    item.papelId = papelId
    item.papelDescricao = papel?.descricao ?? null
    if (papel?.suporteId) item.suporteId = papel.suporteId
    if (papel?.gramatura != null && !('gramatura' in data)) item.gramatura = papel.gramatura
    doItem.push('suporteId')
  }
  if ('gramatura' in data && num(data.gramatura) != null) {
    item.gramatura = num(data.gramatura)
    doItem.push('gramatura')
  }
  if ('formatoFolhaLarguraMm' in data || 'formatoFolhaAlturaMm' in data) {
    item.formatoCorteLarguraMm = num(data.formatoFolhaLarguraMm)
    item.formatoCorteAlturaMm = num(data.formatoFolhaAlturaMm)
    doItem.push('formatoFolhaLarguraMm', 'formatoFolhaAlturaMm')
  }
  if ('aproveitamento' in data) {
    const a = num(data.aproveitamento)
    // Coluna fora do client tipado: gravada por SQL (isolada por empresa).
    await prisma.$executeRawUnsafe(
      'UPDATE item_orcamento_grafico SET aproveitamento_manual = $1 WHERE id = $2 AND empresa_id = $3',
      a && a > 0 ? a : null,
      itemId,
      empresaId,
    )
    // A montagem linhas × colunas só vale se ainda bate com as peças por folha.
    const atual = await prisma.itemOrcamentoGrafico.findFirst({ where: { id: itemId, empresaId }, select: { montagemLinhas: true, montagemColunas: true } })
    if (atual && a && Number(atual.montagemLinhas ?? 0) * Number(atual.montagemColunas ?? 0) !== a) {
      item.montagemLinhas = null
      item.montagemColunas = null
    }
    doItem.push('aproveitamento')
  }
  if (Array.isArray(data.impressao)) {
    const imp = (data.impressao as Array<Record<string, unknown>>)[0] ?? {}
    if (typeof imp.maquinaId === 'string' && imp.maquinaId) {
      const valida = await prisma.centroProducao.findFirst({ where: { id: imp.maquinaId, empresaId }, select: { id: true } })
      if (!valida) throw new EditorCalculoError(422, 'Máquina de impressão não encontrada.')
      item.maquinaId = imp.maquinaId
    }
    if (typeof imp.processoImpressao === 'string' && imp.processoImpressao.trim()) item.processoImpressao = imp.processoImpressao.trim()
    if (Array.isArray(imp.tintas) && imp.tintas.length > 0) {
      item.cores = imp.tintas as Prisma.InputJsonValue
    }
    // Chapas, jogos e lavagens só existem no plano: a impressão continua marcada como do Editor.
  }
  if (Object.keys(item).length > 0) await prisma.itemOrcamentoGrafico.updateMany({ where: { id: itemId, empresaId }, data: item })
  return doItem
}

/** "Voltar ao calculado": tira o campo da lista de manuais (a próxima geração repõe o valor do Tipo de Plano). */
export async function limparCampoManual(empresaId: string, itemId: string, folhaId: string, campo: string) {
  const f = await prisma.folhaCalculoGrafico.findFirst({ where: { id: folhaId, itemId, empresaId }, select: { camposManuais: true } })
  if (!f) throw new EditorCalculoError(404, 'Plano do cálculo não encontrado')
  const manuais = lista(f.camposManuais).filter((c) => c !== campo)
  await prisma.folhaCalculoGrafico.updateMany({
    where: { id: folhaId, empresaId },
    data: { camposManuais: manuais as unknown as Prisma.InputJsonValue, alteradaNoEditor: manuais.length > 0 },
  })
}

async function proximaSequencia(tx: Prisma.TransactionClient, empresaId: string, itemId: string) {
  const ult = await tx.folhaCalculoGrafico.findFirst({ where: { itemId, empresaId }, orderBy: { sequencia: 'desc' }, select: { sequencia: true } })
  return (ult?.sequencia ?? 0) + 1
}

/** Inclui um plano à mão (AVULSO), com os padrões de folha do sistema de referência. */
export async function incluirFolha(empresaId: string, itemId: string, nome: string) {
  return prisma.$transaction(async (tx) => {
    const sequencia = await proximaSequencia(tx, empresaId, itemId)
    return tx.folhaCalculoGrafico.create({
      data: {
        empresaId, itemId, papel: 'AVULSO', sequencia, nome: (nome || 'Plano').slice(0, 60), alteradaNoEditor: true,
        opcoes: { tiraRetira: true, pinca: true, refileFolha: 2, refileFinal: 1, contraPinca: 8, corteDuplo: 0 },
      },
    })
  })
}

/** Copia uma folha (vira AVULSO) com as atividades dela. */
export async function copiarFolha(empresaId: string, itemId: string, folhaId: string) {
  const f = await prisma.folhaCalculoGrafico.findFirst({ where: { id: folhaId, itemId, empresaId } })
  if (!f) throw new EditorCalculoError(404, 'Plano do cálculo não encontrado')
  const ativ = await prisma.atividadeFolhaGrafico.findMany({ where: { folhaId, empresaId } })
  return prisma.$transaction(async (tx) => {
    const sequencia = await proximaSequencia(tx, empresaId, itemId)
    const { id: _id, criadoEm: _c, atualizadoEm: _a, resultadoCalculo: _r, ...resto } = f
    const nova = await tx.folhaCalculoGrafico.create({
      data: {
        ...(resto as unknown as Prisma.FolhaCalculoGraficoUncheckedCreateInput),
        papel: 'AVULSO', sequencia, nome: `${f.nome} (cópia)`.slice(0, 60), alteradaNoEditor: true,
        impressao: (f.impressao ?? undefined) as Prisma.InputJsonValue | undefined,
        suporteNc: (f.suporteNc ?? undefined) as Prisma.InputJsonValue | undefined,
        opcoes: (f.opcoes ?? undefined) as Prisma.InputJsonValue | undefined,
        camposManuais: (f.camposManuais ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    })
    for (const a of ativ) {
      await tx.atividadeFolhaGrafico.create({
        data: {
          empresaId, itemId, folhaId: nova.id, acabamentoId: a.acabamentoId, sequencia: a.sequencia,
          detalhes: (a.detalhes ?? undefined) as Prisma.InputJsonValue | undefined,
          camposManuais: (a.camposManuais ?? undefined) as Prisma.InputJsonValue | undefined,
          materiais: (a.materiais ?? undefined) as Prisma.InputJsonValue | undefined,
          infoComplementar: a.infoComplementar,
        },
      })
    }
    return nova
  })
}

export async function excluirFolha(empresaId: string, itemId: string, folhaId: string) {
  const r = await prisma.folhaCalculoGrafico.deleteMany({ where: { id: folhaId, itemId, empresaId } })
  if (r.count === 0) throw new EditorCalculoError(404, 'Plano do cálculo não encontrado')
}

/** Reordena as folhas na ordem dos ids informados (todos os do item). */
export async function reordenarFolhas(empresaId: string, itemId: string, ids: string[]) {
  const folhas = await prisma.folhaCalculoGrafico.findMany({ where: { itemId, empresaId }, select: { id: true } })
  const doItem = new Set(folhas.map((f) => f.id))
  if (ids.length !== doItem.size || ids.some((id) => !doItem.has(id))) {
    throw new EditorCalculoError(400, 'Informe todos os planos do cálculo do item, uma vez cada.')
  }
  await prisma.$transaction(async (tx) => {
    await tx.folhaCalculoGrafico.updateMany({ where: { itemId, empresaId }, data: { sequencia: { multiply: -1 } } })
    for (let i = 0; i < ids.length; i++) {
      await tx.folhaCalculoGrafico.updateMany({ where: { id: ids[i], empresaId }, data: { sequencia: i + 1 } })
    }
  })
}

/**
 * Atividades do Editor: lista completa com "Aplicado sobre". Mantém os detalhes de (folha, atividade)
 * que já existiam. `folhaIds` vazio = atividade do produto.
 */
export async function definirAtividades(
  empresaId: string,
  itemId: string,
  entrada: Array<{ acabamentoId: string; folhaIds: string[] }>,
) {
  const folhas = new Set((await prisma.folhaCalculoGrafico.findMany({ where: { itemId, empresaId }, select: { id: true } })).map((f) => f.id))
  const acabIds = [...new Set(entrada.map((e) => e.acabamentoId))]
  const validos = new Set(
    (await prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: acabIds } }, select: { id: true } })).map((a) => a.id),
  )
  for (const e of entrada) {
    if (!validos.has(e.acabamentoId)) throw new EditorCalculoError(422, 'Atividade não encontrada no cadastro.')
    if (e.folhaIds.some((id) => !folhas.has(id))) throw new EditorCalculoError(422, 'Plano do cálculo inválido em "Aplicado sobre".')
  }
  const antigas = await listarAtividades(empresaId, itemId)
  const porChave = new Map(antigas.map((a) => [`${a.folhaId ?? 'produto'}|${a.acabamentoId}`, a]))
  await prisma.$transaction(async (tx) => {
    await tx.atividadeFolhaGrafico.deleteMany({ where: { itemId, empresaId } })
    let seq = 0
    for (const e of entrada) {
      const alvos: Array<string | null> = e.folhaIds.length > 0 ? e.folhaIds : [null]
      for (const folhaId of alvos) {
        const antiga = porChave.get(`${folhaId ?? 'produto'}|${e.acabamentoId}`)
        const manuais = [...new Set([...lista(antiga?.camposManuais), MARCA_APLICADO_SOBRE])]
        seq++
        await tx.atividadeFolhaGrafico.create({
          data: {
            empresaId, itemId, folhaId, acabamentoId: e.acabamentoId, sequencia: seq,
            detalhes: (antiga?.detalhes ?? undefined) as Prisma.InputJsonValue | undefined,
            camposManuais: manuais as unknown as Prisma.InputJsonValue,
            materiais: (antiga?.materiais ?? undefined) as Prisma.InputJsonValue | undefined,
            infoComplementar: antiga?.infoComplementar ?? null,
          },
        })
      }
    }
  })
}

/** Detalhes, materiais e informação complementar de uma atividade (por folha). */
export async function atualizarAtividade(
  empresaId: string,
  itemId: string,
  atividadeId: string,
  dados: { detalhes?: DetalhesAtividade; materiais?: unknown[]; infoComplementar?: string | null },
) {
  const a = await prisma.atividadeFolhaGrafico.findFirst({ where: { id: atividadeId, itemId, empresaId } })
  if (!a) throw new EditorCalculoError(404, 'Atividade não encontrada')
  const detalhes = dados.detalhes !== undefined ? dados.detalhes : a.detalhes
  const marca = lista(a.camposManuais).includes(MARCA_APLICADO_SOBRE) ? [MARCA_APLICADO_SOBRE] : []
  const manuais = dados.detalhes
    ? [...marca, ...Object.entries(dados.detalhes).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k]) => k)]
    : lista(a.camposManuais)
  await prisma.atividadeFolhaGrafico.updateMany({
    where: { id: atividadeId, empresaId },
    data: {
      detalhes: (detalhes ?? undefined) as Prisma.InputJsonValue | undefined,
      camposManuais: manuais as unknown as Prisma.InputJsonValue,
      ...(dados.materiais !== undefined ? { materiais: dados.materiais as Prisma.InputJsonValue } : {}),
      ...(dados.infoComplementar !== undefined ? { infoComplementar: dados.infoComplementar } : {}),
    },
  })
}
