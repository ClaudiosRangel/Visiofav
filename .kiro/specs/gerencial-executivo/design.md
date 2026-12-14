# Design — Módulo Gerencial

## 1. Arquitetura
Camada de **leitura e agregação**. Não altera dados de Comercial, PCP ou Financeiro; só a tabela de metas é nova.

```
Front  (interna)/gerencial/*  ──►  /api/gerencial/*  ──►  services puros + Prisma (empresaId explícito)
                                       │
          reaproveita: analise-gerencial-calculo, relatorio-producao.service,
                       financeiro/dashboard.service, pos-calculo (orçamento → OP)
```

Backend em `src/modules/gerencial/`:
| Arquivo | Função |
|---|---|
| `gerencial.routes.ts` | rotas `/api/gerencial/*`, registrado em `server.ts` |
| `gerencial-acesso.service.ts` | permissão por tela (lê/grava `Parametro`) |
| `gerencial-periodo.ts` | puro: período atual e anterior, variação % |
| `gerencial-semaforo.ts` | puro: valor × meta → verde/âmbar/vermelho/neutro |
| `comercial.service.ts` | funil, conversão, motivos, rankings |
| `rentabilidade.service.ts` | margem por cálculo, produto, cliente, linha |
| `producao-orcado.service.ts` | OP × orçamento: desvio e margem realizada estimada |
| `financeiro-gerencial.service.ts` | receber/pagar, fluxo, inadimplência |
| `alertas.service.ts` | consolida regras de alerta |
| `metas.routes.ts` | CRUD da meta mensal |
| `gerencial-pdf.service.ts` | PDF pdfkit com logo (`template-visual/logo-buffer.ts`) |

Os cálculos (período, semáforo, desvio, ranking, funil) ficam em funções puras, testadas com vitest + fast-check.

## 2. Acesso
- `Modulo` em `modulo-guard.ts` ganha `'GERENCIAL'`. Cartão novo em `MODULOS_CONFIG` de `/modulos` e na tela de Usuários.
- Permissão por tela no padrão do PCP: `Parametro` chave `gerencial.permissoes.<usuarioId>`, valor
  `{ "telas": ["executiva","comercial","rentabilidade","producao-orcado","producao","financeiro","alertas","metas"] }`.
- `GET /api/gerencial/permissoes/minhas` (qualquer usuário do módulo) e `GET/PUT /api/gerencial/permissoes/:usuarioId` (ADMIN).
- Guard por rota: `authenticate` + `moduloGuard('GERENCIAL')` + `telaGuard('<tela>')`. ADMIN/SUPER_ADMIN passam.
- Front: hook `useModuloGuard('GERENCIAL')` e menu lateral filtrado pelas telas permitidas.

## 3. Dados novos
```prisma
model MetaEmpresa {
  id                  String   @id @default(uuid())
  empresaId           String   @map("empresa_id")
  empresa             Empresa  @relation(fields: [empresaId], references: [id])
  periodo             String   @db.VarChar(7)            // "2026-12"
  metaFaturamento     Decimal  @map("meta_faturamento") @db.Decimal(14, 2)
  margemMinimaPerc    Decimal? @map("margem_minima_perc") @db.Decimal(5, 2)
  conversaoAlvoPerc   Decimal? @map("conversao_alvo_perc") @db.Decimal(5, 2)
  entregaNoPrazoPerc  Decimal? @map("entrega_no_prazo_perc") @db.Decimal(5, 2)
  limiteDesvioPerc    Decimal? @map("limite_desvio_perc") @db.Decimal(5, 2)
  criadoEm            DateTime @default(now()) @map("criado_em")
  atualizadoEm        DateTime @updatedAt @map("atualizado_em")
  @@unique([empresaId, periodo])
  @@map("meta_empresa")
}
```
`migrate-prod.ts`: `CREATE TABLE IF NOT EXISTS meta_empresa` + índice único, idempotente. Testar 2× local.

## 4. Fontes de dados por tela
| Tela | Fonte |
|---|---|
| Comercial | `OrcamentoGrafico` (`status`, `motivoRecusa`, `aprovadoEm`, `valorTotalConsolidado`, `vendedorId`, `linhaProdutoId`), `PedidoProposta` (`situacao`, `motivo`, `representanteId`) |
| Rentabilidade | `OrcamentoGrafico` (`custoProducaoConsolidado`, `valorTotalConsolidado`, `margemReal`, CM do item) |
| Produção × Orçado | `OrcamentoGrafico.pedidoVendaId` → `OrdemProducao` → `EtapaOrdemProducao`/`ApontamentoEtapa` × `CentroProducao.custoHora` |
| Produção | serviços de `pcp/gerencial` e `dashboard-unificado` |
| Faturamento | A CONFIRMAR na implementação: modelo de nota fiscal de saída (o schema só tem `NotaEntrada` com esse prefixo; checar `Venda`/`NfeEmitida`) |
| Financeiro | `ContaReceber`, `ContaPagar` (`dataVencimento`, `valor`, `valorRecebido`, `status`) |

Regras:
- Aprovado = `status` APROVADO ou `aprovadoEm` preenchido. Recusado = `status` RECUSADO, com motivo de `motivoRecusa`.
  Os valores exatos do enum de `status` são conferidos no código antes de implementar.
- Orçamento multi-item usa os campos `*Consolidado`. O cálculo ancorado do Calcgraf **não é recalculado**.
- Margem realizada estimada = (valor faturado do orçamento − custo estimado real) ÷ valor.

## 5. Telas (wireframes em texto)
Layout comum: barra lateral do módulo + cabeçalho `[LOGO EMPRESA]  Gerencial · <tela>   [período ▾] [PDF] [CSV]`.

**5.1 Visão Executiva**
```
[LOGO]  Visão Executiva                          Dez/2026 ▾  [PDF]
┌Faturamento─┐┌Margem média┐┌CM média────┐┌Conversão───┐
│R$ 2,1 mi ● ││ 18,7% ●    ││ 35,9% ●    ││ 42% ●      │   ● = semáforo
│▲ 6% x mês ant││▼ 1,2 pp   ││            ││            │
└────────────┘└────────────┘└────────────┘└────────────┘
┌Entrega no prazo┐┌Caixa a receber−pagar┐┌Inadimplência┐┌OPs atrasadas┐
Gráfico: faturamento diário acumulado × meta        |  Top 5 alertas
Gráfico: funil de orçamentos                        |  Links: Mapa de Custos · Análise RKW · Relatório Mensal
```

**5.2 Comercial** — funil (barras horizontais), cartões de aproveitamento, gráfico de motivos de recusa (barras + tabela),
rankings em abas (Representante / Vendedor / Cliente / Linha), tempo médio de decisão.

**5.3 Rentabilidade** — tabela de cálculos (data, cliente, produto, preço, custo, margem %, CM %, situação) com filtro
Aprovados / Recusados; gráfico de dispersão preço × margem; ranking de produto/cliente/linha; faixa vermelha "abaixo da margem mínima".

**5.4 Produção × Orçado** — tabela por OP (orçado × real em quantidade, horas, custo; desvio % com semáforo; margem realizada estimada);
gráfico de barras de desvio por OP; aviso "custo real estimado por custo-hora × horas apontadas".

**5.5 Produção** — produção por processo × meta, pareto de paradas, OPs atrasadas, carga por máquina (reusa serviços do PCP).

**5.6 Financeiro** — cartões (receber, pagar, vencido), fluxo de caixa projetado (linha), inadimplência por faixa (0-30/31-60/61-90/90+),
faturamento por período, ponto de equilíbrio.

**5.7 Alertas** — lista ordenada por gravidade, com origem e link.

**5.8 Metas** (ADMIN) — grade mensal com os cinco campos da meta e botão "Copiar do mês anterior".

## 6. Logo
Componente `GerencialCabecalho` envolve `LogoEmpresa` (`cnpj` da empresa ativa de `useEmpresa`, `variante` pelo tema).
Mesmo arquivo `/logos/<cnpj>.png` do Portal do Representante. PDF usa `logo-buffer.ts`.

## 7. Semáforo
`verde ≥ meta`, `âmbar` entre 90% e 100% da meta (ou dentro de 10% do limite), `vermelho` abaixo. Para indicadores onde menor é melhor
(inadimplência, desvio), a regra se inverte. Sem meta, cinza.

## 8. Testes
- Puras: período/variação, semáforo (propriedade: monotônico em relação à meta), funil (conversão ≤ 100%, soma consistente), desvio.
- Rotas: isolamento por empresa (usuário de outra empresa não vê dados), 403 sem tela permitida.
- QA e2e em `tests/e2e-qa/` (novo `test_52_gerencial.py`) após o front.

## 9. Riscos
- Custo realizado estimado só é confiável com custo-hora preenchido (46 centros da Carton Wega já têm).
- Modelo de faturamento (NF-e de saída) precisa ser confirmado no código antes de fechar R8.
- Consultas agregadas em período longo: usar índices existentes e `select` explícito; sem N+1.
