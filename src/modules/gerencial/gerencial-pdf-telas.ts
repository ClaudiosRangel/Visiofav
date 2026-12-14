import { fmtMoeda, fmtPerc, type DadosPdf } from './gerencial-pdf.service'
import type { ExecutivaDTO } from './executiva.service'
import type { ComercialDTO } from './comercial.service'
import type { RentabilidadeDTO } from './rentabilidade.service'
import type { ProducaoOrcadoDTO } from './producao-orcado.service'
import type { ProducaoDTO } from './producao.service'
import type { FinanceiroGerencialDTO } from './financeiro-gerencial.service'
import type { Alerta } from './alertas.service'

/** Converte os DTOs das telas em dados de PDF (tabelas e KPIs). Funcoes puras. */

function valorIndicador(i: ExecutivaDTO['indicadores'][number]): string {
  if (i.valor == null) return '—'
  if (i.unidade === 'R$') return fmtMoeda(i.valor)
  if (i.unidade === '%') return fmtPerc(i.valor)
  return String(i.valor)
}

export function pdfExecutiva(d: ExecutivaDTO, periodo: string): DadosPdf {
  return {
    titulo: 'Visão Executiva',
    periodo,
    kpis: d.indicadores.map((i) => ({ rotulo: i.rotulo, valor: valorIndicador(i) })),
    secoes: [
      {
        titulo: 'Funil de orçamentos',
        colunas: ['Etapa', 'Quantidade', 'Valor'],
        linhas: [
          ['Criados', String(d.funil.criados), fmtMoeda(d.funil.valorCriados)],
          ['Enviados', String(d.funil.enviados), fmtMoeda(d.funil.valorEnviados)],
          ['Aprovados', String(d.funil.aprovados), fmtMoeda(d.funil.valorAprovados)],
          ['Recusados', String(d.funil.recusados), fmtMoeda(d.funil.valorRecusados)],
        ],
      },
      {
        titulo: 'Principais alertas',
        colunas: ['Gravidade', 'Alerta', 'Detalhe'],
        linhas: d.alertas.map((a) => [a.gravidade, a.titulo, a.detalhe]),
      },
    ],
  }
}

export function pdfComercial(d: ComercialDTO, periodo: string): DadosPdf {
  return {
    titulo: 'Comercial',
    periodo,
    kpis: [
      { rotulo: 'Orçamentos criados', valor: String(d.funil.criados) },
      { rotulo: 'Aprovados', valor: String(d.funil.aprovados) },
      { rotulo: 'Recusados', valor: String(d.funil.recusados) },
      { rotulo: 'Conversão', valor: fmtPerc(d.funil.conversaoQtdPerc) },
      { rotulo: 'Valor aprovado', valor: fmtMoeda(d.funil.valorAprovados) },
      { rotulo: 'Valor recusado', valor: fmtMoeda(d.funil.valorRecusados) },
      { rotulo: 'Tempo médio de decisão', valor: d.tempoMedioDecisaoDias == null ? '—' : `${d.tempoMedioDecisaoDias} dias` },
    ],
    secoes: [
      {
        titulo: 'Motivos de recusa',
        colunas: ['Motivo', 'Qtd', '%', 'Valor'],
        linhas: d.motivosRecusa.map((m) => [m.motivo, String(m.quantidade), fmtPerc(m.percentual), fmtMoeda(m.valor)]),
      },
      {
        titulo: 'Vendedores',
        colunas: ['Vendedor', 'Enviados', 'Aprovados', 'Conversão', 'Valor aprovado'],
        linhas: d.rankings.vendedor.map((v) => [v.rotulo, String(v.enviados), String(v.aprovados), fmtPerc(v.conversaoPerc), fmtMoeda(v.valorAprovado)]),
      },
      {
        titulo: 'Clientes (valor aprovado)',
        colunas: ['Cliente', 'Orçamentos', 'Valor'],
        linhas: d.rankings.cliente.map((c) => [c.rotulo, String(c.quantidade), fmtMoeda(c.valor)]),
      },
      {
        titulo: 'Linhas de produto (valor aprovado)',
        colunas: ['Linha', 'Orçamentos', 'Valor'],
        linhas: d.rankings.linha.map((c) => [c.rotulo, String(c.quantidade), fmtMoeda(c.valor)]),
      },
    ],
  }
}

export function pdfRentabilidade(d: RentabilidadeDTO, periodo: string): DadosPdf {
  const r = d.resumo
  return {
    titulo: 'Rentabilidade',
    periodo,
    kpis: [
      { rotulo: 'Valor aprovado', valor: fmtMoeda(r.valorAprovado) },
      { rotulo: 'Lucro bruto aprovado', valor: fmtMoeda(r.lucroBrutoAprovado) },
      { rotulo: 'Margem bruta', valor: fmtPerc(r.margemBrutaAprovadaPerc) },
      { rotulo: 'CM média', valor: fmtPerc(r.cmMediaPerc) },
      { rotulo: 'Lucro potencial perdido', valor: fmtMoeda(r.lucroPotencialPerdido) },
      { rotulo: 'Abaixo da margem mínima', valor: String(r.abaixoDaMargemMinima) },
    ],
    secoes: [
      {
        titulo: 'Cálculos (mais recentes)',
        colunas: ['Nº', 'Data', 'Cliente', 'Situação', 'Valor', 'Custo', 'Margem', 'CM'],
        linhas: d.calculos.slice(0, 120).map((c) => [String(c.numero), c.data, c.cliente, c.situacao, fmtMoeda(c.valor), fmtMoeda(c.custo), fmtPerc(c.margemBrutaPerc), fmtPerc(c.cmPerc)]),
      },
      {
        titulo: 'Por produto',
        colunas: ['Produto', 'Qtd', 'Valor', 'Lucro bruto', 'Margem'],
        linhas: d.porProduto.map((g) => [g.rotulo, String(g.quantidade), fmtMoeda(g.valor), fmtMoeda(g.lucroBruto), fmtPerc(g.margemBrutaPerc)]),
      },
      {
        titulo: 'Por cliente',
        colunas: ['Cliente', 'Qtd', 'Valor', 'Lucro bruto', 'Margem'],
        linhas: d.porCliente.map((g) => [g.rotulo, String(g.quantidade), fmtMoeda(g.valor), fmtMoeda(g.lucroBruto), fmtPerc(g.margemBrutaPerc)]),
      },
    ],
    avisos: ['Margem bruta = (preço − custo de produção) ÷ preço. Cálculos ancorados do legado mantêm o custo original.'],
  }
}

export function pdfProducaoOrcado(d: ProducaoOrcadoDTO, periodo: string): DadosPdf {
  return {
    titulo: 'Produção × Orçado',
    periodo,
    kpis: [
      { rotulo: 'OPs concluídas', valor: String(d.resumo.ops) },
      { rotulo: 'OPs sem orçamento', valor: String(d.resumo.opsSemOrcamento) },
      { rotulo: 'Transformação orçada', valor: fmtMoeda(d.resumo.transformacaoOrcada) },
      { rotulo: 'Transformação real (est.)', valor: fmtMoeda(d.resumo.transformacaoRealEstimada) },
      { rotulo: 'Desvio médio', valor: fmtPerc(d.resumo.desvioMedioPerc) },
      { rotulo: 'Fora do limite', valor: String(d.resumo.foraDoLimite) },
    ],
    secoes: [
      {
        titulo: 'OPs por orçamento',
        colunas: ['Orç.', 'Cliente', 'OPs', 'Orçado', 'Real (est.)', 'Desvio', 'Margem orç.', 'Margem real (est.)'],
        linhas: d.linhas.map((l) => [String(l.orcamentoNumero), l.cliente, l.ops.join(', '), fmtMoeda(l.transformacaoOrcada), fmtMoeda(l.transformacaoRealEstimada), fmtPerc(l.desvioTransformacaoPerc), fmtPerc(l.margemOrcadaPerc), fmtPerc(l.margemRealizadaEstimadaPerc)]),
      },
    ],
    avisos: [d.aviso],
  }
}

export function pdfProducao(d: ProducaoDTO, periodo: string): DadosPdf {
  return {
    titulo: 'Produção',
    periodo,
    kpis: [
      { rotulo: 'Entrega no prazo', valor: fmtPerc(d.entrega.percentual) },
      { rotulo: 'OPs concluídas', valor: String(d.entrega.concluidas) },
      { rotulo: 'OPs atrasadas', valor: String(d.totalAtrasadas) },
      { rotulo: 'Perda', valor: fmtPerc(d.perdas.perdaPerc) },
    ],
    secoes: [
      {
        titulo: 'Produção por processo',
        colunas: ['Processo', 'Base', 'Produzido', 'Valor (custo)', 'Meta', '% da meta'],
        linhas: d.resumoPorProcesso.map((p) => [
          p.tipoProcessoCodigo ?? 'Sem processo',
          p.base === 'UNIDADE' ? 'Unidade' : 'Tiragem',
          String(p.produzido),
          fmtMoeda(p.valorRs),
          p.metaQuantidade == null ? '—' : String(p.metaQuantidade),
          fmtPerc(p.percentualAtingido),
        ]),
      },
      {
        titulo: 'OPs atrasadas',
        colunas: ['OP', 'Cliente', 'Status', 'Entrega prevista', 'Dias de atraso'],
        linhas: d.opsAtrasadas.map((o) => [String(o.numero), o.cliente ?? '—', o.status, o.entregaPrevista, String(o.diasAtraso)]),
      },
      {
        titulo: 'Carga por máquina',
        colunas: ['Centro', 'Etapas abertas', 'Horas planejadas'],
        linhas: d.cargaPorMaquina.map((c) => [`${c.codigo} ${c.descricao}`, String(c.etapasAbertas), String(c.horasPlanejadas)]),
      },
      {
        titulo: 'Paradas (pareto)',
        colunas: ['Código', 'Descrição', 'Minutos', 'Ocorrências'],
        linhas: d.paretoParadas.map((p) => [p.codigo, p.descricao, String(p.minutos), String(p.ocorrencias)]),
      },
    ],
  }
}

export function pdfFinanceiro(d: FinanceiroGerencialDTO, periodo: string): DadosPdf {
  return {
    titulo: 'Financeiro',
    periodo,
    kpis: [
      { rotulo: 'Faturamento', valor: fmtMoeda(d.faturamento.total) },
      { rotulo: 'A receber (aberto)', valor: fmtMoeda(d.receber.aberto) },
      { rotulo: 'A receber vencido', valor: fmtMoeda(d.receber.vencido) },
      { rotulo: 'A pagar (aberto)', valor: fmtMoeda(d.pagar.aberto) },
      { rotulo: 'A pagar vencido', valor: fmtMoeda(d.pagar.vencido) },
      { rotulo: 'Posição líquida', valor: fmtMoeda(d.posicaoLiquida) },
      { rotulo: 'Inadimplência', valor: fmtPerc(d.inadimplenciaPerc) },
      { rotulo: 'Ponto de equilíbrio', valor: fmtMoeda(d.pontoEquilibrio.faturamentoNecessario) },
    ],
    secoes: [
      {
        titulo: 'Fluxo semanal projetado',
        colunas: ['Semana (início)', 'A receber', 'A pagar', 'Saldo', 'Saldo acumulado'],
        linhas: d.fluxoSemanal.map((s) => [s.semana, fmtMoeda(s.receber), fmtMoeda(s.pagar), fmtMoeda(s.saldo), fmtMoeda(s.saldoAcumulado)]),
      },
      {
        titulo: 'Inadimplência por faixa de atraso',
        colunas: ['Faixa (dias)', 'Títulos', 'Valor'],
        linhas: d.inadimplenciaPorFaixa.map((f) => [f.faixa, String(f.quantidade), fmtMoeda(f.valor)]),
      },
      {
        titulo: 'Maiores devedores',
        colunas: ['Cliente', 'Títulos', 'Valor vencido'],
        linhas: d.maioresDevedores.map((c) => [c.cliente, String(c.titulos), fmtMoeda(c.valor)]),
      },
    ],
  }
}

export function pdfAlertas(alertas: Alerta[], periodo: string): DadosPdf {
  return {
    titulo: 'Alertas',
    periodo,
    secoes: [
      {
        titulo: 'Itens que exigem decisão',
        colunas: ['Gravidade', 'Alerta', 'Detalhe'],
        linhas: alertas.map((a) => [a.gravidade, a.titulo, a.detalhe]),
      },
    ],
  }
}
