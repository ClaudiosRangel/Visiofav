// Serviço de item do Orçamento Gráfico (multi-item) — ENVELOPE do motor puro.
//
// TASK 4 (spec orcamento-grafico-multi-item-gcad §2.3/§4): este serviço
// CENTRALIZA a lógica que hoje vive INLINE nas rotas (`POST /` e `/calcular`
// de `orcamento-grafico.routes.ts`) para:
//   1. resolver, por `empresaId` (SEMPRE multi-tenant explícito), os cadastros
//      necessários a partir dos ids do input (tipo de embalagem, papel/suporte,
//      máquina de impressão, acabamentos ricos, tabela de margem, perdas); e
//   2. montar o objeto `ParamsOrcamento` EXATAMENTE como as rotas fazem hoje; e
//   3. chamar o motor existente `calcularOrcamentoGrafico` UMA vez por item.
//
// O objetivo é ter uma função reutilizável para o fluxo multi-item (um item por
// vez) SEM reescrever o motor. O motor puro
// `orcamento-grafico-calculo.service.ts` permanece INALTERADO — aqui ele é
// apenas consumido.
//
// NÃO-REGRESSÃO: a lógica abaixo é equivalente à inline das rotas (reaproveitada,
// não reinventada). A rota NÃO é alterada nesta task (isso é a Task 5); por ora a
// lógica fica duplicada aqui de propósito, para manter a suíte atual verde. Na
// Task 5 a rota passa a importar `montarParamsDoItem`/`calcularItem`/
// `montarAcabamentosRicos` deste serviço.
//
// Pontos de injeção de GCad (Task 10), restrições (Task 15) e seletor de máquina
// novo (Task 18) NÃO são adicionados aqui — a Task 4 só extrai o que já existe.
// O `maquinaId` opcional do input já é aceito porque a rota já o aceita hoje.

import { prisma } from '../../lib/prisma'
import { resolverPapelDoPlano } from './papel-do-plano'
import { aplicarJurosNaMargem, jurosDoPrazoDoOrcamento } from './juros-prazo'
import {
  acertoDasPassadasMin,
  areaImpressaPecaMm2,
  chapasDeMatriz,
  coresDaMaquinaPeloNome,
  normalizarNome,
  passadasDaImpressao,
  producaoComTempoMinimo,
  quantidadeVolumes,
  type PassadasImpressao,
} from './custos-complementares'
import { chapasDaImpressao } from './editor-calculo/atividade-plano'
import { percentualComissaoDoOrcamento } from '../comissao-agentes/comissao-agentes.service'
import {
  COEF_TINTA_PAPEL_AVULSO,
  CREDITO_IPI_SUPORTE_PADRAO,
  creditoIpiDoSuporte,
  encargoFinanceiroDaProducao,
  margemComTributacao,
  type MargemBase,
} from './margem-base'
import { folhasPorHoraDeMetros, lerFaixas, producaoPorFaixa } from './producao-maquina'
import {
  calcularOrcamentoGrafico,
  type ParamsOrcamento,
  type ResultadoOrcamento,
} from './orcamento-grafico-calculo.service'

// ============================================================================
// TIPOS DO INPUT
// ============================================================================

/** Cor de impressão informada no input do item (igual ao schema das rotas). */
export interface CorInput {
  nome: string
  tipo: 'CMYK' | 'PANTONE'
  coberturaPercent: number
  precoKg: number
  rendimentoM2Kg: number
}

/** Acabamento LEGADO informado no input do item (igual ao schema das rotas). */
export interface AcabamentoLegadoInput {
  tipo: string
  custoHora: number
  velocidade: number
  setupMinutos: number
  custoMaterialM2?: number
  custoMaterialUn?: number
}

/**
 * Acabamento RICO no input do item. Pode:
 *  - referenciar um `AcabamentoGrafico` do cadastro (`acabamentoId`) — o serviço
 *    resolve natureza/custos/centro; e/ou
 *  - trazer overrides do próprio orçamento (consumo de material, tempos).
 * Campos de override têm precedência sobre o cadastro.
 *
 * Espelha o `acabamentoRicoRequestSchema` das rotas (após o parse/coerce do Zod,
 * os valores já chegam como `number`).
 */
export interface AcabamentoRicoInput {
  acabamentoId?: string
  restricaoAcabamentoId?: string
  nome?: string
  naturezaCusto?: 'HORA_MAQUINA' | 'MATERIAL_KG' | 'MATERIAL_UN' | 'CUSTO_FIXO'
  variavelKg?: number
  precoKg?: number
  variavelUn?: number
  precoUn?: number
  valorFixo?: number
  custoHora?: number
  producaoHora?: number
  unidadeBase?: 'FOLHA' | 'PRODUTO'
  quantAcertos?: number
  tempoPorAcertoMin?: number
  tempoPrimeiroAcertoMin?: number
  tempoFixoHoras?: number
  tempoVarHoras?: number
  /** Fator de folhas-equivalentes na operação (paridade Calcgraf). Default 1. */
  fatorOperacao?: number
  /** Produção/hora digitada no Editor: não segue a faixa por tiragem nem o fator da restrição. */
  producaoDigitada?: boolean
  /** Acerto digitado no Editor: o fator de acerto da restrição não é aplicado. */
  acertoDigitado?: boolean
  /**
   * Centro de produção escolhido para a atividade (tela do Plano). Vale o custo/hora e a velocidade
   * desse centro no lugar dos do cadastro da atividade (overrides digitados continuam valendo).
   */
  centroProducaoId?: string | null
  /**
   * P16 — seleção INFORMATIVA (restrição/material/medida) por acabamento.
   * Apenas texto/número descritivo: são PERSISTIDOS em acabamentosRicos do item
   * e devolvidos, mas NÃO entram em NENHUM cálculo de custo/preço. O motor os
   * ignora (não são repassados por `montarAcabamentosRicos`). Ver spec P16.
   */
  restricaoNome?: string | null
  materialNome?: string | null
  medidaMm?: number | null
}

/**
 * Input para montar/calcular UM item do orçamento. Reúne os parâmetros que hoje
 * chegam no body de `POST /` e `/calcular`. Os campos de paridade Calcgraf são
 * todos opcionais/aditivos (quando ausentes, o motor produz o resultado legado).
 */
export interface ItemOrcamentoInput {
  tipoEmbalagemId: string
  medidas: Record<string, number>

  /** Papel/suporte do item (resolve coefTinta via PrecoMateriaPrima→SuporteGrafico). */
  papelId?: string | null
  gramatura: number
  /** Preço do papel por kg. Aceita o alias `precoKg` (como o wizard envia). */
  precoKgPapel?: number
  precoKg?: number

  /** Máquina de impressão (quando ausente, usa a 1ª IMPRESSAO ativa — legado). */
  maquinaId?: string | null
  /**
   * Cálculo pedido pelo usuário: com cores e sem máquina de impressão escolhida, recusa (400)
   * em vez de usar a 1ª máquina ativa. Recálculos internos (repetição puxada) não exigem.
   */
  exigirMaquinaImpressao?: boolean
  /** Chapas da impressão: quantidade (vazio = nº de cores) × jogos (vazio = 1). */
  chapas?: { quantidade?: number | null; jogos?: number | null } | null

  /** Override do aproveitamento (peças/folha) — imposição real da faca. */
  aproveitamentoManual?: number

  /**
   * Matriz de impressão (Req 10 — Task 19). Quando presente e `quantidade > 0`,
   * o custo `quantidade × precoUnitario` entra no MATERIAL DIRETO como CUSTO FIXO
   * por ocorrência (NÃO escala com a tiragem). Implementação: vira um item em
   * `itensDiversos` (`{ descricao: 'Matriz de Impressão', valor }`) passado ao
   * motor — o motor soma cada item diverso como valor fixo no MD. Ausente → MD
   * idêntico ao legado (não-regressão).
   */
  matriz?: { quantidade: number; precoUnitario: number }

  /**
   * Acondicionamento escolhido no item (ex.: Caixa Padrão) + conteúdo por volume. Com os dois,
   * o custo entra no MD: caixas = arredonda para cima (tiragem ÷ conteúdo) × preço do material
   * de acondicionamento do cadastro (mesmo nome). Paridade: cálculo 15654 (286 caixas × 7,70).
   */
  acondicionamento?: Array<{ descricao?: string | null }> | null
  conteudoVolume?: number | null
  /** true no cálculo de um plano de item com vários planos (medidas do produto ≠ peça do plano). */
  ignorarAreaPecaTinta?: boolean
  /** Área da peça do plano (mm², Formato (A) do plano) para a tinta: tiragem × área da peça. Vale sobre as medidas. */
  areaPecaTintaMm2?: number | null
  /** Abas do produto (mm) — entram na área impressa da peça (consumo de tinta). */
  abaColaMm?: number | null
  abaFechamentoMm?: number | null

  /**
   * Modo de cálculo da tinta (Req 11 — Task 19).
   *  - COBERTURA (ou ausente): comportamento ATUAL — SPANKS via `coefTintaSuporte`
   *    (quando resolvido) ou o modelo legado por cobertura. NADA muda.
   *  - CONSUMO_DIRETO: o consumo é informado diretamente (`consumoKg × precoKg`),
   *    SEM SPANKS/cobertura. Ver `montarParamsDoItem` para a estratégia de
   *    injeção (zera cobertura das cores + não resolve coefTinta + adiciona o
   *    custo como item diverso no MD), preservando o nº de cores para o CT.
   */
  tinta?: { modo: 'COBERTURA' } | { modo: 'CONSUMO_DIRETO'; consumoKg: number; precoKg: number }

  /**
   * Modelo/Faca do catálogo GCad (Task 10 — ponto de injeção do encaixe real).
   * Quando presente, o serviço carrega o `ModeloFaca` por `{ id, empresaId }` e
   * injeta a imposição real (poses/folha = linhas × colunas), o formato de corte
   * (folha) e o suporte do modelo (precedência sobre o do item) nos params ANTES
   * de calcular. Ausente/nulo → comportamento 100% legado (encaixe geométrico).
   */
  modeloFacaId?: string | null

  cores: CorInput[]
  acabamentos?: AcabamentoLegadoInput[]
  acabamentosRicos?: AcabamentoRicoInput[]

  quantidade: number

  /** Tabela de margem (quando ausente, usa a tabela ativa da empresa; sem nenhuma, o default 15/5/5/30). */
  tabelaMargemId?: string | null
  /** Nome da tributação do item (ex.: "ICMS + IPI"). Define os impostos do CEV (ICMS + PIS/COFINS). */
  tributacao?: string | null
  /** Preço do papel digitado no item (R$/kg). Vale sobre o cadastro na folha da capa do Editor. */
  precoKgPapelManual?: number | null
  /** Papel avulso: descrição e preço digitados, sem papel do cadastro (como o "não cadastrado" da referência). */
  papelAvulso?: boolean

  /**
   * Override de margem por orçamento (B9 Fase 2 — Fechamento editável). Quando
   * presente, SUBSTITUI a tabela/default. null/ausente = comportamento atual
   * (não-regressão). Cada campo é opcional; os ausentes herdam a tabela/default.
   */
  margemOverride?: { impostos?: number; comissao?: number; despAdm?: number; markup?: number } | null

  // ── Frente A (Task 2): montagem/formatos que AFETAM o cálculo (Req 2) ─────
  // Montagem informada (linhas × colunas) curto-circuita o encaixe geométrico
  // via `aproveitamentoManual`; formato de corte alimenta a folha do motor.
  // Os campos de PARIDADE (Req 1/3) NÃO entram aqui — só são persistidos.
  montagemLinhas?: number | null
  montagemColunas?: number | null
  formatoCorteLarguraMm?: number | null
  formatoCorteAlturaMm?: number | null

  // ── Paridade Calcgraf (opcionais/aditivos) ───────────────────────────────
  servicosExternos?: Array<{ descricao: string; valor: number }>
  itensDiversos?: Array<{ descricao: string; valor: number }>
  itensFornecidos?: Array<{ descricao: string; valor: number }>
  creditosFiscais?: number
  encargoFinanceiroPerc?: number
  cev?: { icms: number; juros: number; pisCofins: number; comissoes: number }
  /**
   * Cobertura AGREGADA (%) da policromia CMYK (paridade Calcgraf — a Escala é
   * UMA tinta com `areaTinta` agregada, ex.: 60%). Repassado ao motor; ausente
   * → cálculo legado (cobertura por cor). Ver `coberturaCmykAgregadaPercent` em
   * `ParamsOrcamento`.
   */
  coberturaCmykAgregadaPercent?: number
  /**
   * Override da perda de impressão (paridade Calcgraf). Quando presente, tem
   * precedência sobre o `ParametroPerda` global do tenant — usado para fixar a
   * quebra de impressão do golden (ex.: fixa 350 folhas + 0,939% → 5.160 folhas
   * brutas no 15.086), sem alterar a perda geral da empresa. Ausente → legado.
   */
  perdasOverride?: { impressaoPercent?: number; impressaoFixaFolhas?: number }
  /** Orçamento do item: usado para os juros pelo prazo de pagamento do orçamento. */
  orcamentoId?: string | null
  /** Juros do prazo (%) já resolvidos; quando presente, dispensa a leitura do orçamento. */
  jurosPrazoPerc?: number
}

/** Erro de regra de negócio ao montar os params (ex.: cadastro ausente). */
export class ItemOrcamentoError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
  ) {
    super(message)
    this.name = 'ItemOrcamentoError'
  }
}

// ============================================================================
// HELPERS DE RESOLUÇÃO DE CADASTRO (multi-tenant explícito por empresaId)
// ============================================================================

/**
 * Extrai os parâmetros customizados (com defaults) de um TipoEmbalagem para o
 * motor de cálculo. Sem os defaults (ex.: FUNDO/DOBRA da SACOLA), fórmulas que
 * os referenciam quebram o avaliador.
 */
export function parametrosDoTipo(
  tipo: { parametros: unknown },
): Array<{ nome: string; default?: number }> | undefined {
  if (!Array.isArray(tipo.parametros)) return undefined
  return (tipo.parametros as any[]).map((p) => ({
    nome: String(p?.nome ?? ''),
    default: typeof p?.default === 'number' ? p.default : undefined,
  }))
}

/**
 * Resolve o coefTinta do suporte vinculado ao papel (via
 * PrecoMateriaPrima.suporteId → SuporteGrafico.coefTinta). Retorna undefined se
 * não houver vínculo (motor cai no modelo legado de tinta). Multi-tenant.
 */
export async function resolverCoefTintaSuporte(
  empresaId: string,
  papelId: string | undefined | null,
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
 * Resolve o coefTinta diretamente a partir de um `suporteId` (SuporteGrafico).
 * Usado pelo ponto de injeção do GCad (Task 10): quando o Modelo tem suporte
 * próprio, ele tem PRECEDÊNCIA sobre o papel/suporte do item na resolução do
 * coefTinta (Req 6.1 — suporte do modelo). Retorna undefined quando o suporte
 * não existe, está inativo ou tem coefTinta ≤ 0 (motor cai no modelo legado de
 * tinta). Multi-tenant.
 */
export async function resolverCoefTintaPorSuporteId(
  empresaId: string,
  suporteId: string | undefined | null,
): Promise<number | undefined> {
  if (!suporteId) return undefined
  const suporte = await prisma.suporteGrafico.findFirst({
    where: { id: suporteId, empresaId },
    select: { coefTinta: true, status: true },
  })
  if (!suporte || !suporte.status) return undefined
  const coef = Number(suporte.coefTinta)
  return coef > 0 ? coef : undefined
}

/** Lê o parâmetro de partida de consumo de tinta (kg) da empresa (default 0,2). */
export async function resolverPartidaConsumoTinta(empresaId: string): Promise<number> {
  const p = await prisma.parametro.findFirst({
    where: { empresaId, chave: 'orcamento.partidaConsumoTintaKg' },
    select: { valor: true },
  })
  const v = p ? Number(p.valor) : NaN
  return Number.isFinite(v) && v > 0 ? v : 0.2
}

/**
 * Resolve os itens de acabamento rico do input para o formato que o motor
 * (`ItemAcabamentoRico`) espera, buscando o cadastro `AcabamentoGrafico` por id
 * (quando informado) e aplicando overrides do orçamento por cima. Multi-tenant.
 */
export async function montarAcabamentosRicos(
  empresaId: string,
  itens: AcabamentoRicoInput[] | undefined,
): Promise<any[]> {
  if (!itens || itens.length === 0) return []

  const ids = itens.map((i) => i.acabamentoId).filter((x): x is string => !!x)
  const cadastros = ids.length
    ? await prisma.acabamentoGrafico.findMany({ where: { empresaId, id: { in: ids } } })
    : []
  const porId = new Map(cadastros.map((c) => [c.id, c]))

  // Req 7.4 — restrições selecionadas sobrepõem acerto/operação no CT. Carrega
  // todas as restrições necessárias de uma vez (multi-tenant explícito).
  const restricaoIds = itens.map((i) => i.restricaoAcabamentoId).filter((x): x is string => !!x)
  const restricoes = restricaoIds.length
    ? await prisma.restricaoAcabamento.findMany({ where: { empresaId, id: { in: restricaoIds } } })
    : []
  const restricaoPorId = new Map(restricoes.map((r) => [r.id, r]))

  // Centro escolhido por atividade na tela do Plano (multi-tenant explícito).
  const centroIds = [...new Set(itens.map((i) => i.centroProducaoId).filter((x): x is string => !!x))]
  const centrosEscolhidos = centroIds.length
    ? await prisma.centroProducao.findMany({
        where: { empresaId, id: { in: centroIds } },
        select: { id: true, custoHora: true, velocidade: true },
      })
    : []
  const centroPorId = new Map(centrosEscolhidos.map((c) => [c.id, c]))

  const num = (v: unknown): number | undefined => (v == null ? undefined : Number(v))

  const resolvidos: any[] = []
  for (const it of itens) {
    const cad = it.acabamentoId ? porId.get(it.acabamentoId) : undefined
    // A natureza vem do cadastro da atividade (fonte de verdade); o valor gravado no item é só
    // fallback. Assim, corrigir o cadastro (ex.: Laminação passou de material para hora de
    // máquina) vale para os itens já gravados, que guardam uma cópia antiga da natureza.
    const natureza = (cad?.naturezaCusto as string | undefined) ?? it.naturezaCusto ?? 'HORA_MAQUINA'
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
      const acab: any = {
        naturezaCusto: 'HORA_MAQUINA',
        nome,
        acabamentoId: it.acabamentoId,
        custoHora: it.custoHora ?? num(cad?.custoHora) ?? 0,
        producaoHora: it.producaoHora ?? num(cad?.producaoHora),
        unidadeBase: it.unidadeBase ?? (cad?.unidadeBase as 'FOLHA' | 'PRODUTO' | undefined),
        quantAcertos: it.quantAcertos ?? num(cad?.quantAcertos),
        tempoPorAcertoMin: it.tempoPorAcertoMin ?? num(cad?.tempoPorAcertoMin),
        tempoPrimeiroAcertoMin: it.tempoPrimeiroAcertoMin ?? num(cad?.tempoPrimeiroAcertoMin),
        tempoFixoHoras: it.tempoFixoHoras,
        tempoVarHoras: it.tempoVarHoras,
        fatorOperacao: it.fatorOperacao,
        // Centro da atividade: usado depois para a produção por faixa de tiragem e a velocidade em
        // metros (cortadeira). O motor ignora este campo.
        centroProducaoId: (cad as { centroProducaoId?: string | null } | undefined)?.centroProducaoId ?? null,
      }
      const escolhido = it.centroProducaoId ? centroPorId.get(it.centroProducaoId) : undefined
      if (escolhido) {
        acab.centroProducaoId = escolhido.id
        if (it.custoHora == null && Number(escolhido.custoHora) > 0) acab.custoHora = Number(escolhido.custoHora)
        if (it.producaoHora == null && Number(escolhido.velocidade) > 0) acab.producaoHora = Number(escolhido.velocidade)
      }
      // Req 7.4 — restrição selecionada sobrepõe acerto/operação no CT.
      if (it.restricaoAcabamentoId) {
        const r = restricaoPorId.get(it.restricaoAcabamentoId)
        // Só sobrepõe quando a restrição tem tempo próprio (> 0). As restrições importadas
        // vêm com tempo 0 (no sistema de referência a restrição não leva tempo): sobrepor
        // com 0 zerava o custo da máquina (AFT70/Bobst no orçamento 33).
        if (r) {
          const acertoMin = Number(r.tempoAcertoMin)
          const operacaoMin = Number(r.tempoOperacaoMin)
          if (acertoMin > 0) {
            acab.tempoPrimeiroAcertoMin = acertoMin
            acab.tempoPorAcertoMin = acertoMin
          }
          if (operacaoMin > 0) acab.tempoVarHoras = operacaoMin / 60
          // Ajuste de produtividade da restrição, como no sistema de referência: o acerto multiplica o
          // 1º acerto (arredondado ao minuto); a produção multiplica a produção/hora (depois da faixa).
          // Valor digitado no Editor não é ajustado.
          const fatorAcerto = Number((r as { fatorAcerto?: unknown }).fatorAcerto ?? 0)
          if (fatorAcerto > 0 && !it.acertoDigitado && Number(acab.tempoPrimeiroAcertoMin) > 0) {
            acab.tempoPrimeiroAcertoMin = Math.round(Number(acab.tempoPrimeiroAcertoMin) * fatorAcerto)
          }
          const fatorProducao = Number((r as { fatorProducao?: unknown }).fatorProducao ?? 0)
          if (fatorProducao > 0 && !it.producaoDigitada) acab.fatorProducaoRestricao = fatorProducao
        }
      }
      if (it.producaoDigitada) acab.producaoDigitada = true
      resolvidos.push(acab)
    }
  }
  return resolvidos
}

/**
 * Valida as pré-condições de cálculo de orçamento ANTES de calcular (defesa em
 * profundidade). Multi-tenant. Retorna uma mensagem de bloqueio quando alguma
 * pré-condição falha, ou undefined quando o cálculo pode prosseguir.
 *
 * Req 2.4: quando o papel aponta para um Suporte (PrecoMateriaPrima.suporteId →
 * SuporteGrafico), esse Suporte precisa ter ao menos um PrecoMateriaPrima de
 * tipo PAPEL (ativo) vinculado. Papel sem suporteId NÃO bloqueia (legado).
 *
 * Req 5.4: precisa existir ao menos um ParametroPerda para a empresa.
 */
export async function validarPreCondicoesCalculo(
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

// ============================================================================
// MARGEM BASE DO ITEM (tabela de margem + tributação)
// ============================================================================

/**
 * Resolve a margem base do item (multi-tenant):
 *  - tabela: a informada no item; senão a tabela ATIVA da empresa (mais antiga); senão o default legado.
 *  - tributação: a do item (por nome); senão, se a empresa tiver UMA tributação ativa, essa.
 * Falha de leitura (ex.: mock sem o model) cai no comportamento anterior.
 */
export async function resolverMargemBase(
  empresaId: string,
  tabelaMargemId: string | null,
  tributacaoNome: string | null,
): Promise<MargemBase> {
  let tabela: { impostos: unknown; comissao: unknown; despAdm: unknown; markup: unknown } | null = null
  try {
    if (tabelaMargemId) {
      tabela = await prisma.tabelaMargem.findFirst({ where: { id: tabelaMargemId, empresaId } })
    }
    if (!tabela) {
      tabela = await prisma.tabelaMargem.findFirst({ where: { empresaId, status: true }, orderBy: { criadoEm: 'asc' } })
    }
  } catch {
    tabela = null
  }
  const tributacao = await resolverTributacaoDoItem(empresaId, tributacaoNome)
  return margemComTributacao(tabela, tributacao)
}

export interface TributacaoDoItem {
  aliquotaImposto: unknown
  pisCofinsPercent: unknown
  flagCredIpi: boolean
}

/**
 * Tributação do item: a informada (por nome) ou, se a empresa tiver UMA tributação ativa, essa.
 * Falha de leitura (ex.: mock sem o model) = sem tributação. Multi-tenant.
 */
export async function resolverTributacaoDoItem(empresaId: string, tributacaoNome: string | null): Promise<TributacaoDoItem | null> {
  try {
    const select = { aliquotaImposto: true, pisCofinsPercent: true, flagCredIpi: true } as const
    const nome = tributacaoNome?.trim()
    let t = nome
      ? await prisma.tributacaoGrafica.findFirst({ where: { empresaId, ativo: true, nome: { equals: nome, mode: 'insensitive' } }, select })
      : null
    if (!t) {
      const ativas = await prisma.tributacaoGrafica.findMany({ where: { empresaId, ativo: true }, select, take: 2 })
      if (Array.isArray(ativas) && ativas.length === 1) t = ativas[0]
    }
    return t ? { aliquotaImposto: t.aliquotaImposto, pisCofinsPercent: t.pisCofinsPercent, flagCredIpi: t.flagCredIpi === true } : null
  } catch {
    return null
  }
}

/** Lê um parâmetro numérico `orc.*` da empresa. Ausente/ilegível = null. */
async function parametroNumerico(empresaId: string, chave: string): Promise<number | null> {
  try {
    const p = await prisma.parametro.findFirst({ where: { empresaId, chave }, select: { valor: true } })
    if (!p) return null
    const v = Number(String(p.valor).replace(',', '.'))
    return Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

/**
 * Crédito de IPI do suporte e encargo financeiro da produção, como no sistema de referência:
 *  - encargo (%) = juros bancários ao mês × prazo médio de produção (dias) ÷ 30, sobre o custo líquido
 *    dos créditos (parâmetros `orc.jurosBancariosMes` e `orc.prazoMedioProducaoDias`);
 *  - crédito de IPI = custo do suporte × alíquota ÷ (100 + alíquota) (o IPI vem "por dentro" do preço),
 *    só quando a tributação do item credita IPI; alíquota do papel no cadastro, senão
 *    `orc.creditoIpiSuportePerc` (padrão 3).
 * O motor faz custoTotal = CProd − créditos + CProd × encargo; para dar (CProd − crédito) × (1 + encargo)
 * o crédito vai ao motor como crédito × (1 + encargo). O crédito real fica para exibição.
 * Valores já informados no input (créditos/encargo) prevalecem. Não lança erro.
 */
async function aplicarCustosFinanceirosNoParams(
  empresaId: string,
  params: ParamsOrcamento,
  input: ItemOrcamentoInput,
): Promise<void> {
  try {
    let enc = 0
    if (input.encargoFinanceiroPerc === undefined) {
      const juros = await parametroNumerico(empresaId, 'orc.jurosBancariosMes')
      const dias = await parametroNumerico(empresaId, 'orc.prazoMedioProducaoDias')
      enc = encargoFinanceiroDaProducao(juros, dias)
      if (enc > 0) params.encargoFinanceiroPerc = enc
    } else {
      enc = Number(input.encargoFinanceiroPerc) || 0
    }
    if (input.creditosFiscais !== undefined) return
    const trib = await resolverTributacaoDoItem(empresaId, input.tributacao ?? null)
    if (!trib?.flagCredIpi) return
    let aliq: number | null = null
    if (input.papelId) {
      const papel = await prisma.precoMateriaPrima.findFirst({ where: { id: input.papelId, empresaId }, select: { creditoIpiPerc: true } })
      if (papel?.creditoIpiPerc != null) aliq = Number(papel.creditoIpiPerc)
    }
    if (aliq == null) aliq = (await parametroNumerico(empresaId, 'orc.creditoIpiSuportePerc')) ?? CREDITO_IPI_SUPORTE_PADRAO
    if (!(aliq > 0)) return
    // Pré-cálculo para saber o custo do suporte (o motor é puro: mesmo resultado no cálculo real).
    const custoSuporte = Number(calcularOrcamentoGrafico({ ...params, creditosFiscais: 0 }).papel?.custo ?? 0)
    const credito = creditoIpiDoSuporte(custoSuporte, aliq)
    if (!(credito > 0)) return
    params.creditosFiscais = Math.round(credito * (1 + enc / 100) * 100) / 100
    CREDITO_IPI_DOS_PARAMS.set(params, { valor: credito, aliquota: aliq })
  } catch {
    /* sem créditos/encargo: segue o cálculo */
  }
}

// ============================================================================
// MONTAGEM DOS PARAMS DO ITEM (equivalente à lógica inline das rotas)
// ============================================================================

/**
 * Resolve os cadastros do item (por `empresaId`, multi-tenant explícito) e monta
 * o `ParamsOrcamento` EXATAMENTE como as rotas `POST /` e `/calcular` fazem hoje.
 *
 * Reaproveita a mesma lógica — NÃO inventa fórmula nova: a meta é centralizar o
 * comportamento atual (não-regressão). Lança `ItemOrcamentoError` quando uma
 * pré-condição falha (papel/perda/tipo/máquina), com `statusCode` apropriado
 * para a rota mapear (a rota segue inalterada nesta task).
 */
export async function montarParamsDoItem(
  empresaId: string,
  input: ItemOrcamentoInput,
): Promise<ParamsOrcamento> {
  // Preço do papel: com papel do cadastro, o preço do cadastro é a fonte de verdade (a tela pode mandar
  // o valor provisório 4,50 quando não carregou o preço). Sem papel do cadastro, vale o informado.
  let precoKgPapel = input.precoKgPapel ?? input.precoKg
  if (input.papelId) {
    const cad = await prisma.precoMateriaPrima.findFirst({
      where: { id: input.papelId, empresaId },
      select: { precoUnitario: true },
    })
    const precoCad = cad?.precoUnitario != null ? Number(cad.precoUnitario) : 0
    // `precoKgPapel` explícito (ex.: preço próprio do plano) é mantido; o `precoKg` da tela é trocado.
    if (precoCad > 0 && !(Number(input.precoKgPapel) > 0)) precoKgPapel = precoCad
  }
  if (!precoKgPapel) {
    throw new ItemOrcamentoError('Preço do papel (precoKgPapel ou precoKg) é obrigatório', 400)
  }

  // Pré-condições de cálculo (Req 2.4 e 5.4) — defesa em profundidade.
  const bloqueio = await validarPreCondicoesCalculo(empresaId, input.papelId)
  if (bloqueio) throw new ItemOrcamentoError(bloqueio, 400)

  // Buscar tipo de embalagem
  const tipo = await prisma.tipoEmbalagem.findFirst({
    where: { id: input.tipoEmbalagemId, empresaId },
  })
  if (!tipo) throw new ItemOrcamentoError('Tipo de embalagem não encontrado', 404)

  // Buscar máquina (específica OU primeira de impressão da empresa como default).
  let maquina: any = null
  if (input.maquinaId) {
    maquina = await prisma.centroProducao.findFirst({
      where: { id: input.maquinaId, empresaId },
    })
  }
  if (!maquina && input.exigirMaquinaImpressao && (input.cores?.length ?? 0) > 0) {
    throw new ItemOrcamentoError(
      'Escolha o centro de produção da impressão (máquina) antes de calcular.',
      400,
    )
  }
  let maquinaProvisoria = false
  if (!maquina) {
    // Provisória: prefere uma máquina preparada para orçamento (com preço de chapa), senão cairia
    // numa máquina sem chapa e sem faixas de produção e o custo sairia sem as chapas.
    try {
      maquina = await prisma.centroProducao.findFirst({
        where: { empresaId, status: true, tipoProcesso: { codigo: 'IMPRESSAO' }, precoMatriz: { gt: 0 } },
        orderBy: { posicao: 'asc' },
      })
    } catch {
      maquina = null
    }
    if (!maquina) {
      maquina = await prisma.centroProducao.findFirst({
        where: { empresaId, status: true, tipoProcesso: { codigo: 'IMPRESSAO' } },
        orderBy: { posicao: 'asc' },
      })
    }
    maquinaProvisoria = !!maquina && (input.cores?.length ?? 0) > 0
  }
  if (!maquina) {
    throw new ItemOrcamentoError(
      'Nenhuma máquina de impressão encontrada. Cadastre um Centro de Produção do tipo Impressão.',
      404,
    )
  }

  // Margem: tabela do item → tabela ativa da empresa → default legado. Os impostos do CEV vêm da
  // tributação (ICMS + PIS/COFINS), como no sistema de referência.
  let margem = await resolverMargemBase(empresaId, input.tabelaMargemId ?? null, input.tributacao ?? null)

  // Override de margem por orçamento (B9 Fase 2). Aplica SÓ os campos informados
  // sobre a margem resolvida (tabela/default). Ausente = sem efeito (não-regressão).
  if (input.margemOverride) {
    const o = input.margemOverride
    margem = {
      impostos: o.impostos != null ? Number(o.impostos) : margem.impostos,
      comissao: o.comissao != null ? Number(o.comissao) : margem.comissao,
      despAdm: o.despAdm != null ? Number(o.despAdm) : margem.despAdm,
      markup: o.markup != null ? Number(o.markup) : margem.markup,
    }
  }

  // Juros pelo prazo de pagamento do orçamento (taxa ao mês × dias ÷ 30), somados no CEV como no
  // sistema de referência. Sem orçamento/prazo ou com a configuração desligada → 0 (não-regressão).
  const jurosPrazo =
    input.jurosPrazoPerc ?? (input.orcamentoId ? await jurosDoPrazoDoOrcamento(empresaId, input.orcamentoId) : 0)
  // Comissão dos agentes do orçamento (soma dos %) substitui o % fixo da tabela de margem, como no
  // sistema de referência. Sem agentes carregados no orçamento → mantém a margem (não-regressão).
  let cevEntrada = input.cev
  if (input.orcamentoId && input.margemOverride?.comissao == null) {
    const percAgentes = await percentualComissaoDoOrcamento(empresaId, input.orcamentoId)
    if (percAgentes != null) {
      margem = { ...margem, comissao: percAgentes }
      if (cevEntrada) cevEntrada = { ...cevEntrada, comissoes: percAgentes }
    }
  }
  const comJuros = aplicarJurosNaMargem(margem, cevEntrada, jurosPrazo)
  margem = comJuros.margem
  const cevComJuros = comJuros.cev

  // Buscar perdas (parâmetro geral = sem centroProducaoId). Override opcional
  // (`input.perdasOverride`) tem precedência — usado pela paridade Calcgraf
  // (golden 15.086) para fixar a quebra de impressão sem depender do
  // ParametroPerda global do tenant. Ausente → comportamento legado.
  const perdasParam = await prisma.parametroPerda.findMany({ where: { empresaId } })
  const perdaImpressao = perdasParam.find((p) => !p.centroProducaoId)
  const perdas = {
    impressaoPercent:
      input.perdasOverride?.impressaoPercent ??
      (perdaImpressao ? Number(perdaImpressao.perdaVariavel) : 5),
    impressaoFixaFolhas:
      input.perdasOverride?.impressaoFixaFolhas ??
      (perdaImpressao ? perdaImpressao.perdaFixaFolhas : 50),
    corteVincoPercent: 3,
    colagemPercent: 2,
  }

  // Paridade Calcgraf: parâmetros calibrados (acerto por cor / setup da máquina;
  // coefTinta do suporte do papel; partida de consumo de tinta). Quando
  // presentes, o motor usa os modelos SPANKS/acerto-por-cor; senão, legado.
  const acertoPorCorMin = maquina.acertoPorCorMin != null ? Number(maquina.acertoPorCorMin) : undefined
  const tempoSetupMin = maquina.tempoSetupMin != null ? Number(maquina.tempoSetupMin) : undefined
  const fatorOperacaoImpressao =
    (maquina as { fatorOperacaoImpressao?: unknown }).fatorOperacaoImpressao != null
      ? Number((maquina as { fatorOperacaoImpressao?: unknown }).fatorOperacaoImpressao)
      : undefined
  const partidaConsumoTintaKg = await resolverPartidaConsumoTinta(empresaId)
  const passadas = fatorOperacaoImpressao === undefined ? await passadasDoItem(empresaId, maquina, input) : null

  // ── Req 11 (Task 19): tinta por COBERTURA vs CONSUMO_DIRETO ────────────────
  // No modo CONSUMO_DIRETO o consumo de tinta é INFORMADO (consumoKg × precoKg),
  // sem SPANKS e sem cálculo por cobertura. Para refletir isso no MD SEM
  // reescrever o motor, e PRESERVANDO o nº de cores (que alimenta o acerto por
  // cor / CT da impressão), fazemos:
  //   (a) NÃO resolver o coefTintaSuporte (deixa `undefined`) → o motor NÃO entra
  //       no caminho SPANKS; cai no modelo legado de tinta por cobertura; e
  //   (b) passar as `cores` com `coberturaPercent = 0` → o modelo legado produz
  //       custo de tinta por cobertura = 0 (anula a tinta "automática"); e
  //   (c) somar o custo da tinta direto `consumoKg × precoKg` como um item em
  //       `itensDiversos` (entra como valor fixo no MD).
  // Assim o MD reflete exatamente o consumo direto e o CT continua usando o
  // número de cores informado (cores.length / numCoresImpressao). No modo
  // COBERTURA (ou ausente) nada disso acontece — comportamento 100% legado.
  const tintaConsumoDireto = input.tinta?.modo === 'CONSUMO_DIRETO' ? input.tinta : undefined

  const coresParaMotor: CorInput[] = tintaConsumoDireto
    ? input.cores.map((c) => ({ ...c, coberturaPercent: 0 }))
    : input.cores

  // Papel avulso (não cadastrado): consumo de tinta de cartão (fator padrão do sistema de referência).
  const coefTintaSuporte = tintaConsumoDireto
    ? undefined
    : !input.papelId && input.papelAvulso
      ? COEF_TINTA_PAPEL_AVULSO
      : await resolverCoefTintaSuporte(empresaId, input.papelId)

  const acabamentosRicosResolvidos = await montarAcabamentosRicos(empresaId, input.acabamentosRicos)

  // ── Req 10 (Task 19): matriz de impressão + Req 11 tinta direto no MD ───────
  // Monta a lista combinada de itens diversos: os do input MAIS a matriz (quando
  // houver) MAIS a tinta de consumo direto (quando o modo for CONSUMO_DIRETO).
  // Cada item entra no motor como valor FIXO somado ao Material Direto (não
  // escala com a tiragem). Sem matriz e sem tinta direto → lista idêntica à do
  // input (não-regressão: MD inalterado).
  const itensDiversosCombinados: Array<{ descricao: string; valor: number }> = [
    ...(input.itensDiversos ?? []),
  ]
  if (input.matriz && input.matriz.quantidade > 0) {
    itensDiversosCombinados.push({
      descricao: 'Matriz de Impressão',
      valor: input.matriz.quantidade * input.matriz.precoUnitario,
    })
  } else {
    // Sem matriz informada: chapas (quantidade × jogos; padrão 1 por cor) × preço da matriz da máquina.
    const precoMatriz = Number((maquina as { precoMatriz?: unknown }).precoMatriz ?? 0)
    const chapas = chapasDaImpressao(input.chapas?.quantidade, input.chapas?.jogos, chapasDeMatriz(input.cores))
    if (precoMatriz > 0 && chapas > 0) {
      const nomeMaquina = String((maquina as { descricao?: unknown }).descricao ?? '').trim()
      itensDiversosCombinados.push({
        descricao: `Chapas${nomeMaquina ? ` — ${nomeMaquina}` : ''} (${chapas} un)`,
        valor: Math.round(chapas * precoMatriz * 100) / 100,
      })
    }
  }
  // Acondicionamento (ex.: Caixa Padrão): caixas × preço do material de acondicionamento do cadastro.
  const volumes = quantidadeVolumes(input.quantidade, input.conteudoVolume)
  const nomesAcond = (input.acondicionamento ?? [])
    .map((a) => (typeof a?.descricao === 'string' ? a.descricao.trim() : ''))
    .filter((d) => d !== '')
  if (volumes > 0 && nomesAcond.length > 0) {
    const materiais = await prisma.materialAcabamento.findMany({
      where: { empresaId, ativo: true, tipoMaterial: 'ACONDICIONAMENTO' },
      select: { nome: true, valorReferencia: true },
    })
    const porNome = new Map(materiais.map((m) => [normalizarNome(m.nome), Number(m.valorReferencia ?? 0)]))
    for (const nome of nomesAcond) {
      const preco = porNome.get(normalizarNome(nome)) ?? 0
      if (preco > 0) {
        itensDiversosCombinados.push({
          descricao: `${nome} (${volumes} un)`,
          valor: Math.round(volumes * preco * 100) / 100,
        })
      }
    }
  }
  if (tintaConsumoDireto) {
    itensDiversosCombinados.push({
      descricao: 'Tinta (consumo direto)',
      valor: tintaConsumoDireto.consumoKg * tintaConsumoDireto.precoKg,
    })
  }

  const params: ParamsOrcamento = {
    tipoEmbalagem: {
      parametros: parametrosDoTipo(tipo),
      formulaLargura: tipo.formulaLargura,
      formulaAltura: tipo.formulaAltura,
      abaColagemMm: Number(tipo.abaColagemMm),
      sangriaMm: Number(tipo.sangriaMm),
      pincaMm: Number(tipo.pincaMm),
    },
    medidas: input.medidas,
    papel: { gramatura: input.gramatura, precoKg: precoKgPapel },
    maquinaImpressao: {
      velocidade: Number(maquina.velocidade) || 6000,
      custoHora: Number(maquina.custoHora) || 250,
      // Formato da FOLHA usado no encaixe/papel/tinta. Prioridade:
      //  1) formato de CORTE do item/plano (ex.: 650×1225 do Calcgraf) — é o
      //     formato real da bobina cortada que o cálculo-origem usou;
      //  2) senão, o formato de folha cadastrado na máquina;
      //  3) senão, default legado.
      // Sem (1), o motor usava a folha genérica da máquina (ex.: 900×1260),
      // calculando MENOS folhas/papel que o Calcgraf (divergência do MD).
      formatoLargura:
        (input.formatoCorteLarguraMm && input.formatoCorteLarguraMm > 0
          ? input.formatoCorteLarguraMm
          : maquina.formatoFolhaLargura) || 660,
      formatoAltura:
        (input.formatoCorteAlturaMm && input.formatoCorteAlturaMm > 0
          ? input.formatoCorteAlturaMm
          : maquina.formatoFolhaAltura) || 960,
      pinca: Number(maquina.pincaMm) || 10,
      // setup: usa o cadastrado (tempoSetupMin) quando houver; senão 30 (legado). Cada jogo de chapa a mais
      // soma a troca de chapas: (jogos − 1) × nº de cores × tempo de troca por cor da máquina.
      // Máquina com acerto por entrada: soma o acerto das passadas (cor e só verniz); o setup vazio vale 0.
      setupMinutos:
        (tempoSetupMin ?? (passadas ? 0 : 30)) +
        acertoTrocaDeJogoMin(maquina, input) +
        (passadas ? acertoDasPassadasMin(maquina, passadas) : 0),
      acertoPorCorMin,
      // Nº de cores preservado SEMPRE do input (mesmo no CONSUMO_DIRETO, onde a
      // cobertura das cores é zerada) — alimenta o acerto por cor / CT.
      // A "Escala"/CMYK gravada como uma linha conta 4 cores (acerto por cor), como no sistema de
      // referência: 5x0 = Escala + Metálica = 5 acertos (cálculo 15654: KBA 02h15 de acerto).
      numCoresImpressao: chapasDeMatriz(input.cores) || input.cores.length || undefined,
      // Fator de folhas-equivalentes na operação de impressão (paridade Calcgraf).
      fatorOperacao: fatorOperacaoImpressao ?? (passadas && passadas.entradas > 1 ? passadas.entradas : undefined),
    },
    cores: coresParaMotor,
    // Combina acabamentos LEGADOS com os RICOS (resolvidos do cadastro).
    acabamentos: [
      ...(input.acabamentos ?? []),
      ...acabamentosRicosResolvidos,
    ],
    quantidade: input.quantidade,
    perdas,
    margem,
    coefTintaSuporte,
    partidaConsumoTintaKg,
    aproveitamentoManual: input.aproveitamentoManual,
    // paridade Calcgraf (repassados quando informados)
    servicosExternos: input.servicosExternos,
    // Lista combinada: itens diversos do input + matriz (Req 10) + tinta direto
    // (Req 11). Quando vazia, passa `undefined` para não alterar o MD legado.
    itensDiversos: itensDiversosCombinados.length > 0 ? itensDiversosCombinados : undefined,
    itensFornecidos: input.itensFornecidos,
    creditosFiscais: input.creditosFiscais,
    encargoFinanceiroPerc: input.encargoFinanceiroPerc,
    cev: cevComJuros,
    coberturaCmykAgregadaPercent: input.coberturaCmykAgregadaPercent,
  }

  // ── Frente A (Task 2): montagem → aproveitamento EXATO + formato de corte ──
  // Montagem informada: poses/folha = linhas × colunas (valores EXATOS, Req 2.4).
  // Curto-circuita o encaixe geométrico via aproveitamentoManual (ponto de injeção
  // já existente no motor). Sem montagem → não seta nada (encaixe legado, Req 2.7).
  // ATENÇÃO à precedência: este bloco vem ANTES do `if (input.modeloFacaId)` para
  // que o modelo GCad (quando presente) sobrescreva por último (precedência do
  // modelo — Req 6.1).
  if (input.montagemLinhas != null && input.montagemColunas != null
      && input.montagemLinhas >= 1 && input.montagemColunas >= 1) {
    params.aproveitamentoManual = input.montagemLinhas * input.montagemColunas
  }
  // Formato de corte alimenta a folha do motor (peso de papel/consumo).
  if (input.formatoCorteLarguraMm && input.formatoCorteLarguraMm > 0) {
    params.maquinaImpressao.formatoLargura = input.formatoCorteLarguraMm
  }
  if (input.formatoCorteAlturaMm && input.formatoCorteAlturaMm > 0) {
    params.maquinaImpressao.formatoAltura = input.formatoCorteAlturaMm
  }

  // ── Task 10: ponto de injeção do encaixe REAL do modelo GCad ───────────────
  // SEM modeloFacaId: nada acontece aqui → comportamento 100% legado (encaixe
  // geométrico), resultado idêntico ao motor puro congelado (Req 6.4, Prop 2).
  // COM modeloFacaId: injeta a imposição real sem reescrever o motor —
  // `aproveitamentoManual` já curto-circuita o encaixe geométrico no motor.
  // O modelo GCad tem PRECEDÊNCIA FINAL (Req 6.1) — por isso vem DEPOIS da
  // injeção de montagem/formatos acima.
  if (input.modeloFacaId) {
    const modelo = await prisma.modeloFaca.findFirst({
      where: { id: input.modeloFacaId, empresaId },
    })
    if (!modelo) throw new ItemOrcamentoError('Modelo (GCad) não encontrado', 404)

    const linhas = Number(modelo.repeticaoLinhas)
    const colunas = Number(modelo.repeticaoColunas)
    // Req 6.7 — encaixe inválido rejeitado ANTES de montar/calcular; preserva estado.
    if (!(linhas >= 1) || !(colunas >= 1)) {
      throw new ItemOrcamentoError(
        'Encaixe do modelo inválido: linhas/colunas devem ser ≥ 1',
        400,
      )
    }

    // Poses por folha = linhas × colunas (Req 6.3/6.5). Curto-circuita o encaixe
    // geométrico no motor via `aproveitamentoManual` (ponto de injeção existente).
    params.aproveitamentoManual = linhas * colunas

    // Formato de corte = folha usada pelo encaixe/suporte (Req 6.1). Sobrescreve
    // apenas o formato da folha da máquina (o aproveitamentoManual já determina as
    // folhas; o formato alimenta o peso de papel/consumo de suporte).
    const corteLargura = Number(modelo.formatoCorteLarguraMm)
    const corteAltura = Number(modelo.formatoCorteAlturaMm)
    if (corteLargura > 0) params.maquinaImpressao.formatoLargura = corteLargura
    if (corteAltura > 0) params.maquinaImpressao.formatoAltura = corteAltura

    // Suporte do modelo tem PRECEDÊNCIA sobre o papel/suporte do item na
    // resolução do coefTinta (Req 6.1 — suporte do modelo).
    if (modelo.suporteId) {
      const coefModelo = await resolverCoefTintaPorSuporteId(empresaId, modelo.suporteId)
      if (coefModelo !== undefined) params.coefTintaSuporte = coefModelo
    }

    // Opcional: gramatura do modelo quando o item NÃO informou (não sobrescreve o
    // que o usuário informou).
    if (modelo.gramatura != null && !(input.gramatura > 0)) {
      params.papel.gramatura = Number(modelo.gramatura)
    }
  }

  await ajustarProducaoDasMaquinas(empresaId, params, maquina)
  ajustarTinta(params, input)
  aplicarTempoMinimoDaImpressao(params, maquina)
  // Crédito de IPI do suporte + encargo financeiro (por último: dependem do papel/folhas já montados).
  await aplicarCustosFinanceirosNoParams(empresaId, params, input)

  const nomeMaquina = String((maquina as { descricao?: unknown }).descricao ?? '').trim()
  if (nomeMaquina) NOME_MAQUINA_DOS_PARAMS.set(params, nomeMaquina)
  if (maquinaProvisoria) MAQUINA_PROVISORIA.add(params)
  if (passadas && passadas.entradas > 1) FATOR_DAS_PASSADAS.add(params)
  return params
}

/** Nome da máquina de impressão usada em cada params montado (só exibição; fora do motor). */
const NOME_MAQUINA_DOS_PARAMS = new WeakMap<ParamsOrcamento, string>()
/** Params cujo fator de operação da impressão veio das passadas calculadas (não do cadastro da máquina). */
const FATOR_DAS_PASSADAS = new WeakSet<ParamsOrcamento>()
/** O fator de operação da impressão destes params são as passadas calculadas? (entradas digitadas o substituem). */
export function fatorOperacaoDasPassadas(params: ParamsOrcamento): boolean {
  return FATOR_DAS_PASSADAS.has(params)
}
/** Params calculados sem máquina escolhida (usou a 1ª de impressão só para dar um custo provisório). */
const MAQUINA_PROVISORIA = new WeakSet<ParamsOrcamento>()
/** Crédito de IPI real do suporte (o params leva crédito × (1 + encargo) para o motor). Só exibição. */
const CREDITO_IPI_DOS_PARAMS = new WeakMap<ParamsOrcamento, { valor: number; aliquota: number }>()

/** Aviso exibido quando o item foi calculado sem máquina de impressão escolhida. */
export function avisoMaquinaProvisoria(nome: string): string {
  return `Máquina de impressão não escolhida: custo provisório com ${nome || 'a 1ª máquina de impressão'}. Escolha a máquina no Editor (Detalhes da impressão).`
}

/**
 * Detalhe que o pré-cálculo mostra e o motor não devolve (só aditivo; valores intocados):
 *  - papel: R$/kg usado, nº de folhas, formato da folha e gramatura;
 *  - tinta: partida (fixo, kg), consumo (variável, kg) e R$/kg de cada tinta.
 * Mesmas regras do motor: folhas = (necessárias + perda fixa) × (1 + perda%); partida = 0,2 kg × nº de
 * cores do grupo (a Escala conta as cores CMYK) no modelo calibrado; no legado não há partida.
 */
export function detalharParaRelatorio(resultado: ResultadoOrcamento, params: ParamsOrcamento): ResultadoOrcamento {
  const r = resultado as ResultadoOrcamento & { modeloCalculo?: { tinta?: string } }
  if (r.papel) {
    const necessarias = Number(r.encaixe?.folhasNecessarias ?? 0)
    const folhas = necessarias > 0
      ? Math.ceil((necessarias + Number(params.perdas?.impressaoFixaFolhas || 0)) * (1 + Number(params.perdas?.impressaoPercent || 0) / 100))
      : undefined
    r.papel = {
      ...r.papel,
      precoKg: Number(params.papel?.precoKg) || undefined,
      folhas,
      larguraMm: Number(params.maquinaImpressao?.formatoLargura) || undefined,
      alturaMm: Number(params.maquinaImpressao?.formatoAltura) || undefined,
      gramatura: Number(params.papel?.gramatura) || undefined,
    }
  }
  const cores = r.tinta?.detalhePorCor
  if (Array.isArray(cores)) {
    const calibrado = r.modeloCalculo?.tinta === 'CALIBRADO'
    const partida = Number(params.partidaConsumoTintaKg ?? 0.2)
    const nCmyk = params.cores.filter((c) => c.tipo === 'CMYK').length
    const agregado = Number(params.coberturaCmykAgregadaPercent) > 0 && nCmyk > 0
    r.tinta.detalhePorCor = cores.map((c, i) => {
      const nCoresPartida = calibrado ? (agregado && i === 0 ? nCmyk : 1) : 0
      const fixoKg = Math.round(Math.min(c.consumoKg, partida * nCoresPartida) * 1000) / 1000
      return {
        ...c,
        fixoKg,
        variavelKg: Math.round((c.consumoKg - fixoKg) * 1000) / 1000,
        precoKg: c.consumoKg > 0 ? Math.round((c.custo / c.consumoKg) * 100) / 100 : undefined,
      }
    })
  }
  // Composição do preço usada no cálculo (rodapé do relatório: CEV, créditos, encargo, markup).
  ;(r as unknown as Record<string, unknown>).precificacao = {
    margem: { ...params.margem },
    cev: params.cev ? { ...params.cev } : null,
    creditosFiscais: Number(params.creditosFiscais) || 0,
    encargoFinanceiroPerc: Number(params.encargoFinanceiroPerc) || 0,
    // Crédito de IPI do suporte como no pré-cálculo (o valor de `creditosFiscais` inclui o encargo).
    ...(CREDITO_IPI_DOS_PARAMS.get(params)
      ? { creditoIpi: CREDITO_IPI_DOS_PARAMS.get(params)!.valor, aliquotaCreditoIpi: CREDITO_IPI_DOS_PARAMS.get(params)!.aliquota }
      : {}),
  }
  return r
}

/**
 * Estrutura de custo: a etapa de impressão passa a mostrar a máquina ("Impressão — KBA 6 cores").
 * Só muda o rótulo; valores intocados.
 */
export function rotularImpressaoComMaquina(resultado: ResultadoOrcamento, params: ParamsOrcamento): ResultadoOrcamento {
  const nome = NOME_MAQUINA_DOS_PARAMS.get(params)
  if (MAQUINA_PROVISORIA.has(params)) {
    const r = resultado as unknown as { avisos?: string[]; maquinaProvisoria?: boolean }
    r.maquinaProvisoria = true
    r.avisos = [...(Array.isArray(r.avisos) ? r.avisos : []), avisoMaquinaProvisoria(nome ?? '')]
  }
  detalharParaRelatorio(resultado, params)
  const etapas = resultado.maquinas?.detalhePorEtapa
  if (!nome || !Array.isArray(etapas)) return resultado
  const i = etapas.findIndex((e) => /^impress/i.test(String(e.etapa ?? '')))
  if (i >= 0 && !String(etapas[i].etapa).includes('—')) etapas[i] = { ...etapas[i], etapa: `Impressão — ${nome}` }
  ;(resultado as unknown as Record<string, unknown>).maquinaImpressaoNome = nome
  return resultado
}

/**
 * Tinta como no sistema de referência (só no modelo calibrado, com coeficiente do suporte):
 *  - área impressa = tiragem × área da peça (não a folha inteira);
 *  - a "Escala" gravada como UMA linha CMYK é uma tinta com a cobertura agregada, e a partida
 *    (acerto) conta as 4 cores: 0,2 kg × 4 = 0,80 kg (cálculo 15654).
 * Sem coeficiente de suporte ou sem medidas, nada muda.
 */
function ajustarTinta(params: ParamsOrcamento, input: ItemOrcamentoInput): void {
  if (!(Number(params.coefTintaSuporte) > 0)) return
  // Plano de item com vários planos: as medidas são do produto inteiro, não da peça do plano.
  // Peça do plano informada (Formato (A) do plano no Editor) vale sobre as medidas do produto.
  const m = (input.ignorarAreaPecaTinta ? {} : input.medidas ?? {}) as Record<string, number>
  const areaPeca =
    Number(input.areaPecaTintaMm2) > 0
      ? Number(input.areaPecaTintaMm2)
      : areaImpressaPecaMm2({
          L: m.L ?? m.largura,
          A: m.A ?? m.altura,
          P: m.P,
          abaColaMm: input.abaColaMm,
          abaFechamentoMm: input.abaFechamentoMm,
        })
  // O motor usa a área das folhas brutas; para valer a área da peça sem mexer no motor, o
  // coeficiente do suporte é escalado pela razão (área da peça × tiragem) ÷ (área das folhas).
  // As folhas brutas são as mesmas que o motor vai calcular (aproveitamento informado + quebra).
  const aprov = Math.floor(Number(params.aproveitamentoManual))
  const folhaM2 = (Number(params.maquinaImpressao.formatoLargura) / 1000) * (Number(params.maquinaImpressao.formatoAltura) / 1000)
  if (areaPeca && input.quantidade > 0 && aprov > 0 && folhaM2 > 0) {
    const necessarias = Math.ceil(input.quantidade / aprov)
    const brutas = Math.ceil((necessarias + Number(params.perdas.impressaoFixaFolhas || 0)) * (1 + Number(params.perdas.impressaoPercent || 0) / 100))
    const areaFolhas = brutas * folhaM2
    const areaPecas = (input.quantidade * areaPeca) / 1_000_000
    if (areaFolhas > 0) params.coefTintaSuporte = Number(params.coefTintaSuporte) * (areaPecas / areaFolhas)
  }

  const cmyk = params.cores.filter((c) => c.tipo === 'CMYK')
  if (!(Number(params.coberturaCmykAgregadaPercent) > 0) && cmyk.length === 1) {
    const escala = cmyk[0]
    const nome = (escala.nome ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    if (nome.includes('escala') || nome.includes('cmyk')) {
      params.coberturaCmykAgregadaPercent = escala.coberturaPercent
      const outras = params.cores.filter((c) => c !== escala)
      params.cores = [...Array.from({ length: 4 }, () => ({ ...escala })), ...outras]
    }
  }
}

/**
 * Produção/hora como no sistema de referência (ver `producao-maquina.ts`): faixas por tiragem na
 * impressão e nas atividades por hora de máquina, e cortadeira em metros por hora. Só age quando o
 * centro tem faixas cadastradas ou velocidade em METROS_HORA; senão nada muda (não-regressão).
 */
/** Aplica o fator de produção da restrição (uma vez) sobre a produção/hora já resolvida. */
function aplicarFatorProducaoDasRestricoes(acabs: Array<Record<string, unknown>>): void {
  for (const a of acabs) {
    const f = Number(a.fatorProducaoRestricao ?? 0)
    if (!(f > 0) || a.producaoDigitada) continue
    const v = Number(a.producaoHora)
    if (v > 0) a.producaoHora = Math.round(v * f)
    delete a.fatorProducaoRestricao
  }
}

/**
 * Acerto da troca de jogo de chapa na impressão: (jogos − 1) × nº de cores × tempo de troca por cor do
 * cadastro da máquina (ex.: Heidelberg CD 5 cores = 16 min). Máquina sem o tempo cadastrado ou 1 jogo → 0.
 */
export function acertoTrocaDeJogoMin(
  maquina: { tempoTrocaJogoPorCorMin?: unknown },
  input: { chapas?: { quantidade?: number | null; jogos?: number | null } | null; cores: unknown[] },
): number {
  const troca = Number(maquina.tempoTrocaJogoPorCorMin ?? 0)
  const jogos = Math.floor(Number(input.chapas?.jogos ?? 1))
  if (!(troca > 0) || !(jogos > 1)) return 0
  const cores = chapasDeMatriz(input.cores as never) || input.cores.length
  return (jogos - 1) * cores * troca
}

/**
 * Passadas da impressão (cores + verniz feito na máquina ÷ unidades da máquina), só para máquina com
 * acerto por entrada cadastrado (as demais seguem o cálculo de antes). Verniz na máquina = atividade de
 * verniz sem centro próprio. Falha de leitura = null. Multi-tenant por `empresaId`.
 */
async function passadasDoItem(empresaId: string, maquina: any, input: ItemOrcamentoInput): Promise<PassadasImpressao | null> {
  if (!maquina || !(Number(maquina.acertoPorEntradaMin ?? 0) > 0)) return null
  const cores = chapasDeMatriz(input.cores as never) || (input.cores?.length ?? 0)
  if (!(cores > 0)) return null
  try {
    const ids = [...new Set((input.acabamentosRicos ?? []).map((a) => a?.acabamentoId).filter((x): x is string => !!x))]
    const vernizes = ids.length
      ? await prisma.acabamentoGrafico.count({
          where: { empresaId, id: { in: ids }, centroProducaoId: null, nome: { startsWith: 'Verniz', mode: 'insensitive' } },
        })
      : 0
    return passadasDaImpressao(cores, vernizes, coresDaMaquinaPeloNome(String(maquina.descricao ?? '')))
  } catch {
    return null
  }
}

async function ajustarProducaoDasMaquinas(empresaId: string, params: ParamsOrcamento, maquina: any): Promise<void> {
  const aprov = Number(params.aproveitamentoManual)
  const folhas = aprov > 0 && params.quantidade > 0 ? Math.ceil(params.quantidade / aprov) : null
  const comprimentoFolhaMm = Number(params.maquinaImpressao.formatoAltura) || null

  // Impressão: faixa pela quantidade de folhas.
  const faixasImp = lerFaixas((maquina as { producaoPorTiragem?: unknown }).producaoPorTiragem)
  if (faixasImp.length > 0 && folhas) {
    const v = producaoPorFaixa(faixasImp, folhas)
    if (v) params.maquinaImpressao.velocidade = v
  }

  const acabs = (params.acabamentos ?? []) as Array<Record<string, unknown>>
  const ids = [...new Set(acabs.map((a) => a.centroProducaoId).filter((x): x is string => typeof x === 'string' && x !== ''))]
  if (ids.length === 0) {
    aplicarFatorProducaoDasRestricoes(acabs)
    return
  }
  const centros = await prisma.centroProducao.findMany({
    where: { empresaId, id: { in: ids } },
    select: { id: true, unidadeVelocidade: true, producaoPorTiragem: true, tempoMinimoProducaoMin: true },
  })
  const porId = new Map(centros.map((c) => [c.id, c]))
  for (const a of acabs) {
    if (a.naturezaCusto !== 'HORA_MAQUINA' || typeof a.centroProducaoId !== 'string') continue
    const c = porId.get(a.centroProducaoId)
    if (!c) continue
    if (a.producaoDigitada) continue
    const porProduto = a.unidadeBase === 'PRODUTO'
    const faixas = lerFaixas(c.producaoPorTiragem)
    const chave = porProduto ? params.quantidade : folhas
    if (faixas.length > 0 && chave) {
      const v = producaoPorFaixa(faixas, chave)
      if (v) a.producaoHora = v
    }
    if (c.unidadeVelocidade === 'METROS_HORA' && !porProduto) {
      const fph = folhasPorHoraDeMetros(Number(a.producaoHora), comprimentoFolhaMm)
      if (fph) a.producaoHora = fph
    }
  }
  aplicarFatorProducaoDasRestricoes(acabs)
  // Tempo mínimo de produção do centro (depois da restrição): produção mais rápida que o mínimo vira o mínimo.
  for (const a of acabs) {
    if (a.naturezaCusto !== 'HORA_MAQUINA' || typeof a.centroProducaoId !== 'string' || a.producaoDigitada) continue
    const c = porId.get(a.centroProducaoId)
    const unidades = a.unidadeBase === 'PRODUTO' ? params.quantidade : folhas
    const ph = producaoComTempoMinimo(unidades, Number(a.producaoHora), Number(c?.tempoMinimoProducaoMin ?? 0))
    if (ph != null) a.producaoHora = ph
  }
}

/**
 * Tempo mínimo de produção da máquina de impressão: com as folhas que o motor vai imprimir (pré-cálculo
 * puro, sem créditos) × entradas, a velocidade é reduzida para que a produção não fique abaixo do mínimo.
 */
function aplicarTempoMinimoDaImpressao(params: ParamsOrcamento, maquina: any): void {
  const minimo = Number(maquina?.tempoMinimoProducaoMin ?? 0)
  if (!(minimo > 0) || !(params.cores?.length > 0)) return
  try {
    // Folhas que o motor imprime: o resultado bruto traz só peso e custo no papel, então repete a conta do
    // motor: folhas necessárias do encaixe + perda fixa, vezes (1 + perda %), arredondado para cima.
    const bruto = calcularOrcamentoGrafico({ ...params, creditosFiscais: 0 })
    const necessarias = Number(bruto.encaixe?.folhasNecessarias ?? 0)
    const folhas = Math.ceil(
      (necessarias + Number(params.perdas?.impressaoFixaFolhas ?? 0)) * (1 + Number(params.perdas?.impressaoPercent ?? 0) / 100),
    )
    const m = params.maquinaImpressao as unknown as { velocidade: number; fatorOperacao?: number }
    const fator = Number(m.fatorOperacao) > 0 ? Number(m.fatorOperacao) : 1
    const ph = producaoComTempoMinimo(folhas * fator, Number(m.velocidade), minimo)
    // Motor: produção = folhas × entradas ÷ velocidade → velocidade = folhas × entradas × 60 ÷ mínimo.
    if (ph != null) m.velocidade = ph
  } catch {
    /* segue sem o mínimo */
  }
}



/**
 * Monta os `ParamsOrcamento` do item e calcula esse item UMA vez via o motor
 * existente `calcularOrcamentoGrafico`. É a função reutilizável do fluxo
 * multi-item (um item por vez). Multi-tenant por `empresaId`.
 */
export async function calcularItem(
  empresaId: string,
  input: ItemOrcamentoInput,
): Promise<ResultadoOrcamento> {
  const params = await montarParamsDoItem(empresaId, input)
  const resultado = rotularImpressaoComMaquina(calcularOrcamentoGrafico(params), params)
  // Detalhe (só exibição) dos itens fixos que o motor somou no MD: matriz, acondicionamento,
  // itens diversos. O total já está em `materialDireto`; aqui só fica a lista para a tela.
  if (params.itensDiversos && params.itensDiversos.length > 0) {
    ;(resultado as unknown as Record<string, unknown>).itensDiversosDetalhe = params.itensDiversos.map((i) => ({
      descricao: i.descricao,
      valor: Math.round(Number(i.valor) * 100) / 100,
    }))
  }
  return resultado
}

// ============================================================================
// MONTAGEM DOS PARAMS DE UM PLANO (frente B — envelope por plano)
// ============================================================================

/**
 * Parâmetros EXCLUSIVOS de UM `PlanoCalculoGrafico` que afetam o cálculo
 * (design §4.2/§5.1, Req 5.1). Cada plano calcula com SEUS próprios suporte,
 * gramatura, formato, cores/máquina, acabamentos e montagem; o restante
 * (tipo de embalagem, medidas, quantidade/tiragem, margem, perdas, CEV,
 * créditos, encargo, serviços externos, itens diversos/fornecidos) é HERDADO do
 * item base.
 *
 * Nomenclatura espelha o model `PlanoCalculoGrafico`:
 *  - `suporteId` é o PAPEL/suporte ORÇADO do plano → vira o `papelId` do input
 *    (o item resolve coefTinta via PrecoMateriaPrima→SuporteGrafico).
 *  - `formatoLarguraMm`/`formatoAlturaMm` são o FORMATO DE CORTE do plano →
 *    alimentam `formatoCorteLarguraMm`/`formatoCorteAlturaMm` (folha do motor).
 *  - `suporteProducaoId` NÃO entra no cálculo do ORÇAMENTO (frente C: o consumo
 *    da OP é calculado à parte com o suporte real). Fica aqui só por completude
 *    da assinatura do plano; `montarParamsDoPlano` o ignora de propósito.
 *  - `precoKgPapel` é opcional: quando o plano referencia um suporte diferente
 *    do item, o preço do papel do plano deve ser informado (senão herda o do item).
 */
export interface PlanoCalculoInput {
  nome?: string
  /** Suporte/papel ORÇADO do plano (resolve coefTinta via PrecoMateriaPrima). */
  suporteId?: string | null
  /** Suporte REAL de produção (frente C) — NÃO afeta o custo orçado; ignorado aqui. */
  suporteProducaoId?: string | null
  gramatura?: number
  /** Preço do papel por kg do plano (quando difere do item). */
  precoKgPapel?: number
  /** Formato de corte do plano (folha) — alimenta o peso de papel/consumo. */
  formatoLarguraMm?: number
  formatoAlturaMm?: number
  numCores?: number
  cores?: CorInput[]
  maquinaId?: string | null
  acabamentosRicos?: AcabamentoRicoInput[]
  // Montagem do plano (linhas × colunas) → aproveitamento EXATO (poses/folha).
  montagemLinhas?: number | null
  montagemColunas?: number | null
  /**
   * Plano implícito do item de plano único (folha do Editor sem plano próprio): a peça do plano é a
   * do produto, então a tinta usa a área da peça pelas medidas do item (tiragem × área aberta).
   */
  usarAreaPecaDoItem?: boolean
  /**
   * Formato (A) do plano (peça aberta, mm) do item de vários planos: a tinta usa tiragem × essa área,
   * como no sistema de referência (cálculo 15821: Cartão 501 × 304, Preto 15% → 0,49 kg em 10.000).
   */
  formatoPecaLarguraMm?: number | null
  formatoPecaAlturaMm?: number | null
}

/**
 * Monta os `ParamsOrcamento` de UM plano reusando `montarParamsDoItem` (DRY).
 *
 * Estratégia (design §5.1, Princípio-mestre (b) — envelope por plano): constrói
 * um `ItemOrcamentoInput` a partir do item base e SOBREPÕE apenas os parâmetros
 * EXCLUSIVOS do plano (suporte/gramatura/formato/cores/máquina/acabamentos/
 * montagem). Toda a lógica de montagem→aproveitamentoManual, formato de corte,
 * coefTinta, acabamentos ricos, margem, perdas, matriz/tinta, itens
 * diversos/fornecidos, CEV etc. é reutilizada SEM duplicação — o motor puro
 * `orcamento-grafico-calculo.service.ts` NÃO é alterado.
 *
 * Cada plano usa EXCLUSIVAMENTE seus próprios parâmetros (Req 5.1): quando o
 * plano informa um campo, ele VENCE; quando não informa, herda o do item base.
 * Multi-tenant por `empresaId`.
 */
export async function montarParamsDoPlano(
  empresaId: string,
  itemBase: ItemOrcamentoInput,
  plano: PlanoCalculoInput,
): Promise<ParamsOrcamento> {
  // Item de vários planos não tem papel próprio: o preço e a gramatura vêm do suporte do plano
  // (cadastro PrecoMateriaPrima). Preço informado no plano continua tendo precedência.
  // O papel escolhido define o preço e a gramatura (a gramatura do papel vence a gravada no plano,
  // que pode ser de um papel anterior). Id antigo de suporte é resolvido para o papel daquele suporte.
  const papel = await resolverPapelDoPlano(empresaId, plano.suporteId, plano.gramatura)
  const precoDoSuporte = papel && papel.precoKg > 0 && !(Number(plano.precoKgPapel) > 0) ? papel.precoKg : undefined
  const gramaturaDoSuporte = papel?.gramatura ?? undefined
  const avulsoNoPlano = plano.suporteId === null && Number(plano.precoKgPapel) > 0
  const inputDoPlano: ItemOrcamentoInput = {
    ...itemBase,

    // ── Suporte/papel ORÇADO do plano (precedência sobre o do item) ──
    // `suporteId` do plano = papel do plano no cadastro de PrecoMateriaPrima.
    // Plano sem suporte do cadastro e com preço próprio (avulso / não cadastrado): não herda o papel
    // do item (senão o crédito e a tinta sairiam do papel do item).
    papelId: avulsoNoPlano ? null : (papel?.id ?? plano.suporteId ?? itemBase.papelId),
    papelAvulso: avulsoNoPlano || (!papel && !plano.suporteId && itemBase.papelAvulso === true),
    gramatura: gramaturaDoSuporte ?? plano.gramatura ?? itemBase.gramatura,
    // Preço do papel: o informado no plano, senão o do suporte do plano, senão o do item.
    precoKgPapel: plano.precoKgPapel ?? precoDoSuporte ?? itemBase.precoKgPapel ?? itemBase.precoKg,

    // ── Impressão: cores + máquina próprios do plano ──
    cores: plano.cores ?? itemBase.cores,
    maquinaId: plano.maquinaId ?? itemBase.maquinaId,

    // ── Acabamentos próprios do plano ──
    acabamentosRicos: plano.acabamentosRicos ?? itemBase.acabamentosRicos,

    // ── Montagem do plano → aproveitamento EXATO (linhas × colunas) ──
    montagemLinhas: plano.montagemLinhas ?? itemBase.montagemLinhas,
    montagemColunas: plano.montagemColunas ?? itemBase.montagemColunas,

    // ── Formato de corte do plano (folha) ──
    formatoCorteLarguraMm: plano.formatoLarguraMm ?? itemBase.formatoCorteLarguraMm,
    formatoCorteAlturaMm: plano.formatoAlturaMm ?? itemBase.formatoCorteAlturaMm,

    // A área de tinta pela peça usa as medidas do produto; num plano elas não são a peça do plano
    // (exceto no plano implícito do item de plano único, em que a peça é o próprio produto).
    ignorarAreaPecaTinta: plano.usarAreaPecaDoItem !== true,
    areaPecaTintaMm2:
      plano.usarAreaPecaDoItem !== true && Number(plano.formatoPecaLarguraMm) > 0 && Number(plano.formatoPecaAlturaMm) > 0
        ? Number(plano.formatoPecaLarguraMm) * Number(plano.formatoPecaAlturaMm)
        : null,
  }

  // `suporteProducaoId` do plano é deliberadamente IGNORADO aqui: o custo do
  // ORÇAMENTO usa sempre o suporte ORÇADO (`suporteId`→`papelId`). O consumo com
  // o suporte real é tratado pelo `consumo-op.service.ts` (frente C), fora do
  // cálculo do orçamento. Isso preserva a imutabilidade do orçamento orçado.

  return montarParamsDoItem(empresaId, inputDoPlano)
}
