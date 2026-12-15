/**
 * Resultado do ITEM de vários planos, montado a partir dos resultados de cada plano (função PURA).
 *
 * O item de vários planos sem papel próprio não passa pelo motor como um todo: cada plano é calculado e
 * o item soma os planos. Até aqui só o custo e o valor do item eram gravados; o `resultadoCalculo` ficava
 * vazio e a tela do item ("Estrutura de custo", Calcular) não mostrava nada. Este módulo junta os
 * planos num resultado no mesmo formato do motor, com o nome do plano em cada linha do detalhe.
 * Marcado com `agregadoDosPlanos: true` (só esse resultado é sobrescrito nas próximas consolidações).
 */

type Num = number
type Json = Record<string, unknown>

export interface PlanoParaAgregar {
  sequencia: number
  nome: string
  resultado: Json | null
}

const n = (v: unknown): Num => {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}
const r2 = (x: Num) => Math.round(x * 100) / 100
const lista = (v: unknown): Json[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Json[]) : [])
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})

/** É um resultado agregado dos planos (pode ser refeito)? */
export function ehResultadoAgregado(resultado: unknown): boolean {
  return obj(resultado).agregadoDosPlanos === true
}

/**
 * Agrega os planos. `valorTotal` é o valor do item (o mesmo do fechamento); `quantidade` = tiragem do
 * item. Planos sem resultado entram com zero. Devolve null quando nenhum plano tem resultado.
 */
export function agregarResultadoDosPlanos(
  planos: readonly PlanoParaAgregar[],
  valorTotal: Num,
  quantidade: Num,
): Json | null {
  const comResultado = planos.filter((p) => p.resultado)
  if (comResultado.length === 0) return null
  const prefixo = (p: PlanoParaAgregar, texto: unknown) =>
    comResultado.length > 1 ? `${p.nome} — ${String(texto ?? '')}` : String(texto ?? '')

  let pesoKg = 0
  let papel = 0
  let tinta = 0
  let maquinas = 0
  let acab = 0
  let matAcab = 0
  let acabCentros = 0
  let md = 0
  let ct = 0
  let se = 0
  let cp = 0
  let custoTotal = 0
  const detalheCor: Json[] = []
  const detalheEtapa: Json[] = []
  const detalheAcab: Json[] = []
  const itensMat: Json[] = []
  const etapasCentros: Json[] = []
  const papelPorPlano: Json[] = []
  const materiaisComp: Json[] = []
  const diversos: Json[] = []
  let creditoIpi = 0
  let creditosFiscais = 0

  for (const p of comResultado) {
    const r = p.resultado as Json
    const pap = obj(r.papel)
    pesoKg += n(pap.pesoKg)
    papel += n(pap.custo)
    if (n(pap.custo) > 0) papelPorPlano.push({ nome: p.nome, pesoKg: n(pap.pesoKg), custo: r2(n(pap.custo)) })
    // Camadas (micro/capa interna) somadas no papel do plano: uma linha por suporte.
    for (const c of lista(r.camadas)) {
      if (n(c.custo) > 0) papelPorPlano.push({ nome: `${p.nome} — ${String(c.nome) === 'microondulado' ? 'Microondulado' : 'Capa interna'}`, pesoKg: n(c.pesoKg), custo: r2(n(c.custo)), camada: true })
    }
    for (const m of lista(r.materiaisComputados)) materiaisComp.push({ ...m, nome: prefixo(p, m.nome) })
    for (const d of lista(r.itensDiversosDetalhe)) diversos.push({ ...d, descricao: prefixo(p, d.descricao) })
    const prec = obj(r.precificacao)
    creditoIpi += n(prec.creditoIpi)
    creditosFiscais += n(prec.creditosFiscais)
    const tin = obj(r.tinta)
    tinta += n(tin.custoTotal)
    for (const c of lista(tin.detalhePorCor)) detalheCor.push({ ...c, cor: prefixo(p, c.cor) })
    const maq = obj(r.maquinas)
    maquinas += n(maq.custoTotal)
    for (const e of lista(maq.detalhePorEtapa)) detalheEtapa.push({ ...e, etapa: prefixo(p, e.etapa) })
    const ac = obj(r.acabamentos)
    acab += n(ac.custoTotal)
    for (const a of lista(ac.detalhePorAcabamento)) detalheAcab.push({ ...a, tipo: prefixo(p, a.tipo) })
    const ma = obj(r.matAcabamento)
    matAcab += n(ma.custoTotal)
    for (const i of lista(ma.itens)) itensMat.push({ ...i, nome: prefixo(p, i.nome) })
    const acC = obj(r.acabamentosCentros)
    acabCentros += n(acC.custoTotal)
    for (const e of lista(acC.detalhePorEtapa)) etapasCentros.push({ ...e, etapa: prefixo(p, e.etapa) })
    md += n(r.materialDireto)
    ct += n(r.custoTransformacao)
    se += n(r.servicoExterno)
    cp += n(r.custoProducao)
    custoTotal += n(r.custoTotal)
  }

  const primeiro = comResultado[0].resultado as Json
  const custo = r2(cp > 0 ? cp : md + ct + se)
  const preco = r2(valorTotal > 0 ? valorTotal : comResultado.reduce((s, p) => s + n((p.resultado as Json).precoVenda), 0))
  const custoTot = r2(custoTotal > 0 ? custoTotal : custo)
  // Mesmas fórmulas do motor: margem sobre o custo total; CM = preço − (material direto + CEV).
  const margemReal = preco > 0 ? r2(((preco - custoTot) / preco) * 100) : 0
  const cevPerc = n(primeiro.cevPerc)
  const cevValor = r2(preco * (cevPerc / 100))
  const cm = r2(preco - (md + cevValor))

  // Composição do preço (CEV, margem, encargo) é a mesma em todos os planos; créditos somam.
  const precPrimeiro = obj(primeiro.precificacao)
  const precificacao =
    Object.keys(precPrimeiro).length > 0
      ? {
          ...precPrimeiro,
          creditosFiscais: r2(creditosFiscais),
          ...(creditoIpi > 0 ? { creditoIpi: r2(creditoIpi) } : {}),
        }
      : null

  return {
    agregadoDosPlanos: true,
    ...(precificacao ? { precificacao } : {}),
    planos: comResultado.map((p) => ({ sequencia: p.sequencia, nome: p.nome, custoProducao: r2(n((p.resultado as Json).custoProducao)) })),
    planificacao: primeiro.planificacao ?? null,
    encaixe: primeiro.encaixe ?? null,
    papel: {
      pesoKg: Math.round(pesoKg * 1000) / 1000,
      custo: r2(papel),
      ...(papelPorPlano.length > 1 ? { detalhePorPlano: papelPorPlano } : {}),
    },
    ...(materiaisComp.length > 0 ? { materiaisComputados: materiaisComp } : {}),
    ...(diversos.length > 0 ? { itensDiversosDetalhe: diversos } : {}),
    tinta: { custoTotal: r2(tinta), detalhePorCor: detalheCor },
    maquinas: { custoTotal: r2(maquinas), detalhePorEtapa: detalheEtapa },
    acabamentos: { custoTotal: r2(acab), detalhePorAcabamento: detalheAcab },
    ...(itensMat.length > 0 || matAcab > 0 ? { matAcabamento: { custoTotal: r2(matAcab), itens: itensMat } } : {}),
    ...(etapasCentros.length > 0 || acabCentros > 0 ? { acabamentosCentros: { custoTotal: r2(acabCentros), detalhePorEtapa: etapasCentros } } : {}),
    materialDireto: r2(md),
    custoTransformacao: r2(ct),
    servicoExterno: r2(se),
    custoProducao: custo,
    custoTotal: custoTot,
    precoVenda: preco,
    precoUnitario: quantidade > 0 ? Math.round((preco / quantidade) * 100000) / 100000 : 0,
    margemReal,
    cevPerc,
    cevValor,
    contribuicaoMarginalValor: cm,
    contribuicaoMarginalPerc: preco > 0 ? r2((cm / preco) * 100) : 0,
  }
}
