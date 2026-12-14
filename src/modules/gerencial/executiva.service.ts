import { carregarOrcamentos, cmPorOrcamento } from './orcamentos-base'
import { calcularFunil, ehGanho, margemBrutaPerc, mediaPonderada, type FunilOrcamentos } from './gerencial-calculo'
import { diasDoPeriodo, ehMesCompleto, periodoAnterior, periodoDaMeta, variacaoPerc, type Periodo } from './gerencial-periodo'
import { semaforo, type Semaforo, type SentidoIndicador } from './gerencial-semaforo'
import { obterMeta, type MetaEmpresaDTO } from './metas.service'
import { calcularEntregaNoPrazo, listarOpsAtrasadas } from './producao.service'
import { calcularFaturamento, obterFinanceiroGerencial, type FaturamentoDia } from './financeiro-gerencial.service'
import { obterAlertas, projetarFaturamentoMes, type Alerta } from './alertas.service'

export interface Indicador {
  chave: string
  rotulo: string
  valor: number | null
  unidade: 'R$' | '%' | 'un'
  anterior: number | null
  variacaoPerc: number | null
  meta: number | null
  semaforo: Semaforo
  sentido: SentidoIndicador
  detalhe: string | null
}

export interface ExecutivaDTO {
  periodo: { inicio: string; fim: string }
  meta: MetaEmpresaDTO | null
  indicadores: Indicador[]
  funil: FunilOrcamentos
  serieFaturamento: Array<FaturamentoDia & { metaAcumulada: number | null }>
  alertas: Alerta[]
  totalAlertas: number
}

function indicador(
  chave: string,
  rotulo: string,
  valor: number | null,
  unidade: Indicador['unidade'],
  anterior: number | null,
  meta: number | null,
  sentido: SentidoIndicador = 'maior',
  detalhe: string | null = null,
  valorParaSemaforo: number | null = valor,
): Indicador {
  return {
    chave, rotulo, valor, unidade, anterior,
    variacaoPerc: valor != null ? variacaoPerc(valor, anterior) : null,
    meta,
    semaforo: semaforo(valorParaSemaforo, meta, sentido),
    sentido,
    detalhe,
  }
}

async function metricasComerciais(empresaId: string, periodo: Periodo) {
  const orcs = await carregarOrcamentos(empresaId, periodo)
  const funil = calcularFunil(orcs.map((o) => ({ status: o.status, valor: o.valor })))
  const aprovados = orcs.filter((o) => ehGanho(o.status))
  const valor = aprovados.reduce((s, o) => s + o.valor, 0)
  const custo = aprovados.reduce((s, o) => s + o.custo, 0)
  return { funil, aprovados, margemBruta: margemBrutaPerc(valor, custo) }
}

export async function obterExecutiva(empresaId: string, periodo: Periodo, agora: Date = new Date()): Promise<ExecutivaDTO> {
  const anterior = periodoAnterior(periodo)
  const mesCompleto = ehMesCompleto(periodo)
  const meta = mesCompleto ? await obterMeta(empresaId, periodoDaMeta(periodo)) : null

  const [com, comAnt, fatAtual, fatAnt, entrega, entregaAnt, atrasadas, alertas] = await Promise.all([
    metricasComerciais(empresaId, periodo),
    metricasComerciais(empresaId, anterior),
    calcularFaturamento(empresaId, periodo),
    calcularFaturamento(empresaId, anterior),
    calcularEntregaNoPrazo(empresaId, periodo),
    calcularEntregaNoPrazo(empresaId, anterior),
    listarOpsAtrasadas(empresaId, agora, 1),
    obterAlertas(empresaId, periodo, agora),
  ])

  const cmMapa = await cmPorOrcamento(empresaId, com.aprovados.map((o) => o.id), 400)
  const cmMedia = mediaPonderada(com.aprovados.slice(0, 400).map((o) => ({ valor: cmMapa.get(o.id) ?? null, peso: o.valor })))
  const fin = await obterFinanceiroGerencial(empresaId, periodo, cmMedia, agora)

  const projetado = projetarFaturamentoMes(fatAtual.total, periodo, agora)
  const faturamentoParaMeta = projetado ?? fatAtual.total

  const indicadores: Indicador[] = [
    indicador(
      'faturamento', 'Faturamento', fatAtual.total, 'R$', fatAnt.total, meta?.metaFaturamento ?? null, 'maior',
      projetado != null ? `Projeção do mês: ${projetado.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : null,
      meta ? faturamentoParaMeta : null,
    ),
    indicador('margem', 'Margem bruta (aprovados)', com.margemBruta, '%', comAnt.margemBruta, meta?.margemMinimaPerc ?? null, 'maior', 'Preço menos custo de produção'),
    indicador('cm', 'CM média (aprovados)', cmMedia, '%', null, null, 'maior', 'Contribuição marginal ponderada pelo valor'),
    indicador('conversao', 'Conversão de orçamentos', com.funil.enviados > 0 ? com.funil.conversaoQtdPerc : null, '%', comAnt.funil.enviados > 0 ? comAnt.funil.conversaoQtdPerc : null, meta?.conversaoAlvoPerc ?? null, 'maior', `${com.funil.aprovados} de ${com.funil.enviados} enviados`),
    indicador('entrega', 'Entrega no prazo', entrega.percentual, '%', entregaAnt.percentual, meta?.entregaNoPrazoPerc ?? null, 'maior', `${entrega.noPrazo} de ${entrega.concluidas} OPs`),
    indicador('posicao', 'A receber − a pagar', fin.posicaoLiquida, 'R$', null, null, 'maior', 'Títulos em aberto'),
    indicador('inadimplencia', 'Inadimplência', fin.inadimplenciaPerc, '%', null, null, 'menor', `${fin.receber.vencido.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} vencidos`),
    indicador('atrasadas', 'OPs atrasadas', atrasadas.total, 'un', null, null, 'menor', 'Em aberto com entrega vencida'),
  ]

  const dias = diasDoPeriodo(periodo)
  const serieFaturamento = fatAtual.serieDiaria.map((d, i) => ({
    ...d,
    metaAcumulada: meta && meta.metaFaturamento > 0 ? Math.round(((meta.metaFaturamento * (i + 1)) / dias) * 100) / 100 : null,
  }))

  return {
    periodo: { inicio: periodo.inicio.toISOString().slice(0, 10), fim: periodo.fim.toISOString().slice(0, 10) },
    meta,
    indicadores,
    funil: com.funil,
    serieFaturamento,
    alertas: alertas.slice(0, 5),
    totalAlertas: alertas.length,
  }
}
