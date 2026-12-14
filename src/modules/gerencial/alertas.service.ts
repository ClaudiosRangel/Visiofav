import { carregarOrcamentos } from './orcamentos-base'
import { calcularFunil, ehGanho } from './gerencial-calculo'
import { diasDoPeriodo, ehMesCompleto, periodoDaMeta, type Periodo } from './gerencial-periodo'
import { obterMeta } from './metas.service'
import { margemParaMinimo } from './rentabilidade.service'
import { obterProducaoOrcado } from './producao-orcado.service'
import { calcularEntregaNoPrazo, listarOpsAtrasadas } from './producao.service'
import { calcularFaturamento, obterFinanceiroGerencial } from './financeiro-gerencial.service'
import type { TelaGerencial } from './gerencial-acesso.service'

export type GravidadeAlerta = 'alta' | 'media' | 'baixa'

export interface Alerta {
  id: string
  gravidade: GravidadeAlerta
  titulo: string
  detalhe: string
  tela: TelaGerencial
  quantidade?: number
  valor?: number
}

const ORDEM: Record<GravidadeAlerta, number> = { alta: 0, media: 1, baixa: 2 }

function moeda(v: number): string {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

/** Projecao linear do faturamento do mes em andamento. */
export function projetarFaturamentoMes(faturado: number, periodo: Periodo, agora: Date): number | null {
  if (!ehMesCompleto(periodo)) return null
  if (agora.getTime() < periodo.inicio.getTime() || agora.getTime() > periodo.fim.getTime()) return null
  const dias = diasDoPeriodo(periodo)
  const decorridos = Math.max(1, Math.floor((agora.getTime() - periodo.inicio.getTime()) / 86_400_000) + 1)
  return Math.round((faturado / decorridos) * dias * 100) / 100
}

export async function obterAlertas(empresaId: string, periodo: Periodo, agora: Date = new Date()): Promise<Alerta[]> {
  const meta = await obterMeta(empresaId, periodoDaMeta(periodo))
  const [orcs, prodOrc, entrega, atrasadas, fin] = await Promise.all([
    carregarOrcamentos(empresaId, periodo),
    obterProducaoOrcado(empresaId, periodo, meta?.limiteDesvioPerc ?? null),
    calcularEntregaNoPrazo(empresaId, periodo),
    listarOpsAtrasadas(empresaId, agora, 1),
    obterFinanceiroGerencial(empresaId, periodo, null, agora),
  ])
  const alertas: Alerta[] = []

  // 1. Aprovados abaixo da margem minima.
  if (meta?.margemMinimaPerc != null) {
    const min = meta.margemMinimaPerc
    const baixos = orcs.filter((o) => ehGanho(o.status) && (margemParaMinimo(o) ?? Infinity) < min)
    if (baixos.length > 0) {
      alertas.push({
        id: 'margem-minima',
        gravidade: baixos.length >= 3 ? 'alta' : 'media',
        titulo: 'Orçamentos aprovados abaixo da margem mínima',
        detalhe: `${baixos.length} aprovado(s) com margem abaixo de ${min}%, somando ${moeda(baixos.reduce((s, o) => s + o.valor, 0))}.`,
        tela: 'rentabilidade',
        quantidade: baixos.length,
        valor: baixos.reduce((s, o) => s + o.valor, 0),
      })
    }
  }

  // 2. OPs com desvio de custo acima do limite.
  if (prodOrc.resumo.foraDoLimite > 0) {
    alertas.push({
      id: 'desvio-producao',
      gravidade: prodOrc.resumo.foraDoLimite >= 3 ? 'alta' : 'media',
      titulo: 'OPs com custo de transformação acima do orçado',
      detalhe: `${prodOrc.resumo.foraDoLimite} OP(s) passaram do limite de ${prodOrc.resumo.limiteDesvioPerc}% de desvio.`,
      tela: 'producao-orcado',
      quantidade: prodOrc.resumo.foraDoLimite,
    })
  }

  // 3. Titulos vencidos.
  if (fin.receber.vencido > 0) {
    alertas.push({
      id: 'receber-vencido',
      gravidade: (fin.inadimplenciaPerc ?? 0) > 10 ? 'alta' : 'media',
      titulo: 'Contas a receber vencidas',
      detalhe: `${fin.receber.quantidadeVencida} título(s) vencido(s), ${moeda(fin.receber.vencido)} (${fin.inadimplenciaPerc ?? 0}% do aberto).`,
      tela: 'financeiro',
      quantidade: fin.receber.quantidadeVencida,
      valor: fin.receber.vencido,
    })
  }
  if (fin.pagar.vencido > 0) {
    alertas.push({
      id: 'pagar-vencido',
      gravidade: 'media',
      titulo: 'Contas a pagar vencidas',
      detalhe: `${fin.pagar.quantidadeVencida} título(s) vencido(s), ${moeda(fin.pagar.vencido)}.`,
      tela: 'financeiro',
      quantidade: fin.pagar.quantidadeVencida,
      valor: fin.pagar.vencido,
    })
  }

  // 4. Meta de faturamento em risco (mes em andamento).
  const fat = await calcularFaturamento(empresaId, periodo)
  const projetado = projetarFaturamentoMes(fat.total, periodo, agora)
  if (meta && meta.metaFaturamento > 0 && projetado != null && projetado < meta.metaFaturamento * 0.9) {
    alertas.push({
      id: 'meta-risco',
      gravidade: projetado < meta.metaFaturamento * 0.75 ? 'alta' : 'media',
      titulo: 'Meta de faturamento do mês em risco',
      detalhe: `Projeção de ${moeda(projetado)} contra meta de ${moeda(meta.metaFaturamento)}.`,
      tela: 'executiva',
      valor: projetado,
    })
  }

  // 5. OPs atrasadas.
  if (atrasadas.total > 0) {
    alertas.push({
      id: 'ops-atrasadas',
      gravidade: atrasadas.total > 10 ? 'alta' : 'media',
      titulo: 'OPs atrasadas',
      detalhe: `${atrasadas.total} OP(s) em aberto com entrega vencida.`,
      tela: 'producao',
      quantidade: atrasadas.total,
    })
  }

  // 6. Entrega no prazo e conversao abaixo do alvo.
  if (meta?.entregaNoPrazoPerc != null && entrega.percentual != null && entrega.percentual < meta.entregaNoPrazoPerc) {
    alertas.push({
      id: 'entrega-prazo',
      gravidade: 'media',
      titulo: 'Entrega no prazo abaixo do alvo',
      detalhe: `${entrega.percentual}% no prazo (alvo ${meta.entregaNoPrazoPerc}%).`,
      tela: 'producao',
    })
  }
  const funil = calcularFunil(orcs.map((o) => ({ status: o.status, valor: o.valor })))
  if (meta?.conversaoAlvoPerc != null && funil.enviados > 0 && funil.conversaoQtdPerc < meta.conversaoAlvoPerc) {
    alertas.push({
      id: 'conversao',
      gravidade: 'baixa',
      titulo: 'Conversão de orçamentos abaixo do alvo',
      detalhe: `${funil.conversaoQtdPerc}% de aprovação (alvo ${meta.conversaoAlvoPerc}%).`,
      tela: 'comercial',
    })
  }

  return alertas.sort((a, b) => ORDEM[a.gravidade] - ORDEM[b.gravidade])
}
