/**
 * Folha da Ordem de Produção — motor PURO (sem I/O): transforma os dados da OP no modelo que o PDF imprime.
 *
 * Objetivo: o operador não escreve mais as observações à mão. Tudo que o sistema já sabe (tipo do serviço, pasta,
 * bobinas e estoque, formato de corte, montagem, matriz, acabamentos, tintas, acondicionamento) sai automático,
 * respeitando o que foi informado e ajustado em PCP > Pedidos em Andamento.
 *
 * Spec: .kiro/specs/pcp-folha-op/
 */
import { chaveAcabamento } from '../dados-op/dados-op.motor'

export type Pasta = 'PADRAO' | 'CONTRATUAL' | 'AMOSTRA'

export const ROTULO_PASTA: Record<Pasta, string> = { PADRAO: 'padrão', CONTRATUAL: 'contratual', AMOSTRA: 'amostra' }

const ROTULO_TIPO: Record<string, string> = { NOVO: 'Novo', REPETICAO: 'Repetição', ALTERACAO: 'Alteração', PILOTO: 'Piloto' }

// ─────────────────────────────────────────────────────────────────────────────
// Entrada
// ─────────────────────────────────────────────────────────────────────────────

export interface PlanoFolha {
  nome: string
  micro: boolean
  material: string | null
  gramatura: number | null
  pesoKg: number | null
  /** Folha do suporte (mm). */
  formatoFolhaMm: [number, number] | null
  /** Formato de corte (mm). */
  formatoCorteMm: [number, number] | null
  aproveitamento: number | null
  tr: boolean
  ocorrencias: number
  tiragem: number | null
  cores: string | null
  maquina: string | null
  chapas: number | null
  /** Formato do plano (texto "735 x 585"). */
  formato: string | null
  montagem: string | null
  /** Nomes das atividades de acabamento do plano. */
  acabamentos: string[]
}

export interface EtapaFolha {
  descricao: string
  planoNome: string | null
  centro: string | null
  /** Código do tipo de processo do centro (IMPRESSAO, ACABAMENTO, COLAGEM, CORTADEIRA, VERNIZ...). */
  tipoProcesso: string | null
  fixoMin: number
  variavelMin: number
  /** Observação digitada na atividade do editor (informação complementar). */
  infoComplementar: string | null
}

export interface MaterialFolha {
  descricao: string
  quantidade: number
  unidade: string
  tipo: string | null
  /** Complemento (ex.: cobertura da tinta). */
  complemento: string | null
}

export interface FolhaOpDados {
  empresa: string
  op: {
    numero: number
    revisao: number
    emitidaEm: Date | null
    emitidaPor: string | null
    reemitidaEm: Date | null
    reemitidaPor: string | null
    quantidade: number
    excedente: number
    opReserva: boolean
  }
  cliente: string | null
  telefone: string | null
  vendedor: string | null
  linhaProduto: string | null
  descricao: string | null
  formatoFinal: string | null
  calculoNumero: number | null
  pedidoNumero: number | null
  codigoAcabado: string | null
  entregas: Array<{ data: Date | null; quantidade: number }>
  planos: PlanoFolha[]
  etapas: EtapaFolha[]
  materiais: MaterialFolha[]
  dados: {
    tipoOp: string | null
    pasta: Pasta | null
    cartaoSituacao: string
    cartaoDescricao: string | null
    cartaoKgEstoque: number | null
    cartaoKgEncomendado: number | null
    numeroMatriz: string | null
    facaSituacao: string
    tipoColagem: string | null
    observacoes: string | null
    obsImpressao?: string | null
    obsAcabamentos?: string | null
    obsMateriais?: string | null
    /** Observação digitada por acabamento (chave = descrição da etapa). */
    obsPorAcabamento?: Array<{ chave: string; texto: string }>
    /** Observação digitada por material (chave = descrição do material). */
    obsPorMaterial?: Array<{ chave: string; texto: string }>
  } | null
  /** Tipo do pedido (NOVO, REPETICAO, MOSTRUARIO, ALTERACAO), para o padrão da pasta. */
  tipoPedido: string | null
  acondicionamento: string | null
  faturamento: { razaoSocial: string | null; pedidoInterno: string | null; fichaTecnica: string | null }
}

// ─────────────────────────────────────────────────────────────────────────────
// Formatação
// ─────────────────────────────────────────────────────────────────────────────

export function numBr(v: number | null | undefined, dec = 0): string {
  if (v == null || !Number.isFinite(v)) return ''
  return v.toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec })
}

/** Minutos → "hh:mm". */
export function hhmm(min: number | null | undefined): string {
  const m = Math.max(0, Math.round(Number(min) || 0))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** Dimensões em mm → "58,5 x 73,5 cm". */
export function dimCm(d: [number, number] | null | undefined): string | null {
  if (!d) return null
  const f = (mm: number) => (mm / 10).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 1 })
  return `${f(d[0])} x ${f(d[1])} cm`
}

export function dataBr(d: Date | null | undefined): string {
  if (!d) return ''
  const dt = new Date(d)
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  return `${dd}/${mm}/${String(dt.getUTCFullYear()).slice(2)}`
}

export function dataHoraBr(d: Date | null | undefined): string {
  if (!d) return ''
  return new Date(d)
    .toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    .replace(', ', ' ')
}

// ─────────────────────────────────────────────────────────────────────────────
// Observações automáticas
// ─────────────────────────────────────────────────────────────────────────────

export interface LinhaObs {
  texto: string
  forte?: boolean
}

/** Pasta a seguir: a informada na OP; senão, amostra para mostruário e padrão nos demais casos. */
export function pastaEfetiva(pasta: Pasta | null | undefined, tipoPedido: string | null | undefined): Pasta {
  if (pasta) return pasta
  return tipoPedido === 'MOSTRUARIO' ? 'AMOSTRA' : 'PADRAO'
}

function descricaoPlano(p: PlanoFolha): string {
  return [p.material, p.gramatura ? `${numBr(p.gramatura)}g` : null].filter(Boolean).join(' ')
}

/**
 * Observações para impressão da folha. Se o PCP digitou o texto (Obs. para impressão), ele SUBSTITUI as linhas
 * automáticas (o campo já nasce com elas para editar). A observação geral da produção vem por último.
 */
export function observacoesAutomaticas(d: FolhaOpDados): LinhaObs[] {
  const digitado = d.dados?.obsImpressao?.trim()
  const out: LinhaObs[] = digitado
    ? digitado.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((texto) => ({ texto, forte: true }))
    : linhasAutomaticasImpressao(d)
  if (d.dados?.observacoes?.trim()) out.push({ texto: d.dados.observacoes.trim() })
  return out
}

/** Linhas que o sistema monta sozinho (serviço, bobina, formato, montagem, pasta), sem o que foi digitado. */
export function linhasAutomaticasImpressao(d: FolhaOpDados): LinhaObs[] {
  const out: LinhaObs[] = []
  const dados = d.dados
  const primario = d.planos.find((p) => !p.micro) ?? d.planos[0]
  const micro = d.planos.find((p) => p.micro)

  const tipo = dados?.tipoOp ?? (d.tipoPedido === 'REPETICAO' ? 'REPETICAO' : d.tipoPedido === 'NOVO' ? 'NOVO' : d.tipoPedido === 'ALTERACAO' ? 'ALTERACAO' : null)
  if (tipo) out.push({ texto: `Serviço ${ROTULO_TIPO[tipo] ?? tipo}`, forte: true })

  // Cartão: situação do estoque informada na OP (ou o material do plano quando nada foi informado).
  const base = dados?.cartaoDescricao?.trim() || (primario ? `${descricaoPlano(primario)}${primario.formatoFolhaMm ? ` - ${dimCm(primario.formatoFolhaMm)}` : ''}`.trim() : '')
  const sit = dados?.cartaoSituacao
  const kgEst = dados?.cartaoKgEstoque ?? null
  const kgEnc = dados?.cartaoKgEncomendado ?? null
  let teveBobina = false
  if (base && (sit === 'EM_ESTOQUE' || sit === 'PARCIAL') && (kgEst ?? 0) > 0) {
    out.push({ texto: `Bobina ${base} em estoque (${numBr(kgEst, 2)} kg)`, forte: true })
    teveBobina = true
  }
  if (base && (sit === 'ENCOMENDADO' || sit === 'PARCIAL') && (kgEnc ?? 0) > 0) {
    out.push({ texto: `Bobina ${base} encomendado (${numBr(kgEnc, 2)} kg)`, forte: true })
    teveBobina = true
  }
  if (!teveBobina && primario?.material) {
    out.push({ texto: `Cartão ${base}${primario.pesoKg ? ` (${numBr(primario.pesoKg, 2)} kg)` : ''}`, forte: true })
  }

  if (micro) {
    const descMicro = descricaoPlano(micro)
    const partes = [/^micro/i.test(descMicro) ? `Formato ${descMicro}` : `Formato Micro ${descMicro}`.trim()]
    const f = dimCm(micro.formatoFolhaMm ?? micro.formatoCorteMm)
    if (f) partes.push(f)
    if (micro.tiragem) partes.push(`${numBr(micro.tiragem)} folhas`)
    out.push({ texto: `${partes.join(' - ')}${micro.pesoKg ? ` (${numBr(micro.pesoKg, 2)} kg)` : ''}`, forte: true })
  }

  const corte = dimCm(primario?.formatoCorteMm)
  if (corte) out.push({ texto: `Formato de corte: ${corte}` })

  const qtdTexto = `${numBr(d.op.quantidade)} un`
  const aprov = primario?.aproveitamento ? ` - (${primario.aproveitamento})` : ''
  if (d.descricao) out.push({ texto: `Montagem: ${d.descricao}${aprov} - ${qtdTexto}`, forte: true })

  const pasta = pastaEfetiva(dados?.pasta, d.tipoPedido)
  out.push({ texto: `Seguir pasta ${ROTULO_PASTA[pasta]}`, forte: true })
  return out
}

/** Observação automática de uma atividade de acabamento (o que o operador escrevia à mão). */
export function observacaoDaAtividade(e: EtapaFolha, d: FolhaOpDados): string {
  const nome = `${e.descricao} ${e.centro ?? ''}`
  const partes: string[] = []
  const primario = d.planos.find((p) => !p.micro) ?? d.planos[0]
  const micro = d.planos.find((p) => p.micro)
  if (e.infoComplementar?.trim()) partes.push(e.infoComplementar.trim())
  const digitada = d.dados?.obsPorAcabamento?.find((o) => o.chave === chaveAcabamento(e.descricao))?.texto?.trim()

  if (/corte|vinco|bobst|cvm|dayuan/i.test(nome)) {
    // Corte e vinco (mesmo acoplado): a observação é a faca.
    if (d.dados?.numeroMatriz && d.dados.facaSituacao === 'EXISTENTE') partes.push(`Matriz: ${d.dados.numeroMatriz}`)
    else if (d.dados?.facaSituacao === 'NOVA') partes.push('Faca nova')
  } else if (/acopl|bimac|jato|mazola/i.test(nome) && micro) {
    const f = dimCm(micro.formatoFolhaMm ?? micro.formatoCorteMm)
    partes.push([micro.tiragem ? `${numBr(micro.tiragem)} folhas` : null, descricaoPlano(micro) || null, f].filter(Boolean).join(' '))
  } else if (/cortadeira|guilhotina/i.test(nome) && primario) {
    const f = dimCm(primario.formatoCorteMm ?? primario.formatoFolhaMm)
    partes.push([primario.tiragem ? `${numBr(primario.tiragem)} folhas` : null, f].filter(Boolean).join(' '))
  }
  if (/colad|aft|diana|colagem/i.test(nome) && d.dados?.tipoColagem) partes.push(d.dados.tipoColagem)
  if (/verniz/i.test(nome)) {
    const v = d.materiais.find((m) => m.tipo === 'VERNIZ')
    if (v) partes.push(v.descricao)
  }
  if (digitada) partes.push(digitada)
  return partes.filter((p) => p.trim()).join(' - ')
}

// ─────────────────────────────────────────────────────────────────────────────
// Modelo da folha
// ─────────────────────────────────────────────────────────────────────────────

export interface FolhaOpModelo {
  empresa: string
  numeroOp: string
  via: string
  emitidoEm: string
  subtitulo: string
  esquerda: Array<{ r: string; v: string }>
  direita: Array<{ r: string; v: string }>
  entregas: string[]
  planosMaterial: string[][]
  planosProducao: string[][]
  impressao: string[][]
  observacoes: LinhaObs[]
  acabamentos: string[][]
  /** Observação digitada para os acabamentos (sai abaixo da tabela). */
  obsAcabamentos: string | null
  acondicionamento: string | null
  materiais: string[][]
  /** Observação digitada para os materiais (sai abaixo da tabela). */
  obsMateriais: string | null
  /** Há observação em algum material: a tabela ganha a coluna Observação. */
  materiaisComObs: boolean
  faturamento: string[]
  rodape: string[]
}

const EH_IMPRESSAO = (e: EtapaFolha) => e.tipoProcesso === 'IMPRESSAO' || /impress/i.test(e.descricao.split(' / ').pop() ?? '')

export function montarFolhaOp(d: FolhaOpDados): FolhaOpModelo {
  const numero = `${numBr(d.op.numero)}${d.op.revisao > 0 ? ' R' : ''}`
  const emitidoEm = dataHoraBr(d.op.reemitidaEm ?? d.op.emitidaEm)
  const qtd = `${numBr(d.op.quantidade)} un.${d.op.excedente > 0 ? ` (+${numBr(d.op.excedente)} excedente)` : ''}`

  const esquerda = [
    { r: 'Cliente:', v: d.cliente ?? '' },
    ...(d.telefone ? [{ r: 'Fone:', v: d.telefone }] : []),
    { r: 'Vendedor:', v: d.vendedor ?? '' },
    { r: 'Formato final:', v: d.formatoFinal ?? '' },
    { r: 'Quantidade:', v: qtd },
  ]
  const direita = [
    { r: 'Produto:', v: d.linhaProduto ?? '' },
    { r: 'Descrição:', v: d.descricao ?? '' },
    { r: 'Pedido:', v: d.pedidoNumero != null ? String(d.pedidoNumero) : '' },
    { r: 'Cálculo:', v: d.calculoNumero != null ? String(d.calculoNumero) : '' },
    { r: 'Cód. acabado:', v: d.codigoAcabado ?? '' },
  ]

  const entregas = d.entregas.map((e) => `${numBr(e.quantidade)} para ${dataBr(e.data)}`)

  const planosMaterial = d.planos.map((p) => [
    p.nome,
    [p.material, p.gramatura ? `${numBr(p.gramatura)}g` : null].filter(Boolean).join(' '),
    p.formatoFolhaMm ? `${numBr(p.formatoFolhaMm[0])} x ${numBr(p.formatoFolhaMm[1])}` : '',
    p.pesoKg != null ? numBr(p.pesoKg, 2) : '',
    p.tr ? 'S' : 'N',
    p.formatoCorteMm ? `${numBr(p.formatoCorteMm[0])} x ${numBr(p.formatoCorteMm[1])}` : '',
    String(p.ocorrencias || 1),
    p.aproveitamento != null ? String(p.aproveitamento) : '',
  ])
  const planosProducao = d.planos.map((p) => [
    p.nome, p.formato ?? '', p.montagem ?? '', p.tiragem != null ? numBr(p.tiragem) : '', p.cores ?? '', p.maquina ?? '',
    p.chapas != null ? String(p.chapas) : '', p.acabamentos.join(', '),
  ])

  const impressao = d.etapas.filter(EH_IMPRESSAO).map((e) => [e.centro ?? e.descricao, hhmm(e.fixoMin), hhmm(e.variavelMin)])
  const acabamentos = d.etapas
    .filter((e) => !EH_IMPRESSAO(e))
    .map((e) => {
      const nome = e.descricao.includes(' / ') ? e.descricao.split(' / ').slice(1).join(' / ') : e.descricao
      return [`${nome}${e.planoNome ? ` (${e.planoNome})` : ''}`, observacaoDaAtividade(e, d), hhmm(e.fixoMin), hhmm(e.variavelMin)]
    })

  const obsMat = (desc: string) => d.dados?.obsPorMaterial?.find((o) => o.chave === chaveAcabamento(desc))?.texto?.trim() ?? ''
  const materiaisComObs = d.materiais.some((m) => !!obsMat(m.descricao))
  const materiais = d.materiais.map((m) => {
    const linha = [m.descricao, m.complemento ?? '', numBr(m.quantidade, m.unidade === 'KG' ? 2 : 0), m.unidade]
    return materiaisComObs ? [linha[0], linha[1], obsMat(m.descricao), linha[2], linha[3]] : linha
  })

  const fat: string[] = []
  if (d.faturamento.razaoSocial) fat.push(`Faturamento: ${d.faturamento.razaoSocial}`)
  if (d.faturamento.pedidoInterno) fat.push(`Pedido interno: ${d.faturamento.pedidoInterno}`)
  if (d.faturamento.fichaTecnica) fat.push(`Ficha técnica: ${d.faturamento.fichaTecnica}`)
  if (d.codigoAcabado) fat.push(`Quantidade do pedido: ${d.descricao ?? ''} (Cód. interno: ${d.codigoAcabado}) - ${numBr(d.op.quantidade)} un`)

  const rodape: string[] = []
  if (d.op.emitidaPor || d.op.emitidaEm) rodape.push(`Emitido por: ${d.op.emitidaPor ?? ''} ${dataHoraBr(d.op.emitidaEm)}`.trim())
  if (d.op.reemitidaEm) rodape.push(`Reemitido por: ${d.op.reemitidaPor ?? ''} ${dataHoraBr(d.op.reemitidaEm)}`.trim())

  return {
    empresa: d.empresa,
    numeroOp: numero,
    via: `${d.op.revisao + 1}ª via`,
    emitidoEm,
    subtitulo: ['Vizor ERP — Ordem de Produção', d.linhaProduto ? `Produto: ${d.linhaProduto}` : null, d.descricao].filter(Boolean).join(' | '),
    esquerda,
    direita,
    entregas,
    planosMaterial,
    planosProducao,
    impressao,
    observacoes: observacoesAutomaticas(d),
    acabamentos,
    obsAcabamentos: d.dados?.obsAcabamentos?.trim() || null,
    acondicionamento: d.acondicionamento,
    materiais,
    obsMateriais: d.dados?.obsMateriais?.trim() || null,
    materiaisComObs,
    faturamento: fat,
    rodape,
  }
}

/** Texto do acondicionamento a partir do JSON do item e do conteúdo por volume. */
export function textoAcondicionamento(acond: unknown, conteudoPorVolume: number | null | undefined): string | null {
  const partes: string[] = []
  const ler = (v: unknown): string | null => {
    if (typeof v === 'string' && v.trim()) return v.trim()
    if (Array.isArray(v)) {
      const l = v.map(ler).filter((x): x is string => !!x)
      return l.length ? l.join(', ') : null
    }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      for (const k of ['descricao', 'nome', 'tipo', 'embalagem', 'selecionado', 'escolhido']) {
        const r = ler(o[k])
        if (r) return r
      }
    }
    return null
  }
  const t = ler(acond)
  if (t) partes.push(t)
  if (conteudoPorVolume && conteudoPorVolume > 0) partes.push(`com ${numBr(conteudoPorVolume)} unidades`)
  return partes.length ? partes.join(' ') : null
}
