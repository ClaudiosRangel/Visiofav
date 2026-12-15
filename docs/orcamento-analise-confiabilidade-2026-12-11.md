# Orçamento Gráfico — análise de confiabilidade (11/12/2026)

Relatos: Egnaldo (orç. 48, reprodução do cálculo 15759) e Caio (orç. 49).
Fontes: produção (script somente leitura `scripts/diagnostico-orcamentos-48-49.mjs`, rodado pelo usuário),
base restaurada (cálculo 15660 ≈ orç. 49; o 15759 não existe na base restaurada) e código.

## Referência (cálculo 15660, tiragem 450.000)

- CEV 18,25% = ICMS 3% + PIS/COFINS 9,25% + comissão do agente 3% + juros 3% (2%/mês × 45 dias).
- Faixas de margem 10 / 20 / 30; margem selecionada 30,79% sobre valor informado R$ 333.000.
- Material direto itemizado: suporte 95.309,88 (12.316,5 kg, gramatura 255); BOPP Fosco 28.764,91;
  Caixa Padrão 6.930 (900 un × 7,70); Cola Branca 511,58; chapas 5 × 49,50; tintas.
- Impressão CD5 a 8.400 folhas/h = 6.809,52. AFT70 a 60.000/h.

## Achados confirmados em produção

### Orçamento 49
- `maquina_id` do item vazio. O resultado traz o aviso "Máquina de impressão não escolhida: custo provisório com
  CD - 5 cores + VErniz". A máquina provisória é a "19" (cadastro do PDF): sem preço de chapa e sem faixas de
  produção → **sem chapas** e impressão a 6.000/h (9.166,67 contra 6.809,52).
- **Dois cálculos divergentes do mesmo item:**
  - `resultado_calculo` (relatório): custo 165.754,95, preço 394.654,65, comissão **5** (default), com BOPP.
  - linha de tiragem `item_tiragem_orcamento_grafico` (grid/total): custo 136.990,04, valor 311.341,
    comissão **3** (agente), **sem BOPP** (diferença exata de 28.764,91).
- CEV gravado na tiragem: 26% = impostos 15 (default fixo) + juros 3 + comissão 3 + desp. adm 5.
  O item não tem tributação (`tributacao` null) nem tabela de margem; caiu no default fixo do código.
- Tabela de margem da empresa: impostos 14,75 / comissão 3 / desp. adm 0 / markup 30 (não é usada).
- Tributação "ICMS + IPI": ICMS **0** (referência 3), PIS/COFINS 9,25.
- Faixas de produção **são aplicadas**: AFT70 calculada a 60.000/h (igual à referência). Hipótese anterior descartada.
- Caixa Padrão (acondicionamento, MATERIAL_UN R$ 7,70) **não entra no custo**.
- Papel: 13.122,5 kg, gramatura 276, folha 525×805. Referência: gramatura 255. É dado de entrada (suporte
  escolhido), não cálculo — conferir com o Caio.

### Orçamento 48
- O plano "Cartão" tem capa externa (Billerud CLC 221) e microondulado (Micro Pardo 290). O motor separa em
  duas camadas, "Cartão" e "Cartão (M)", e cobra **impressão na camada do micro** (R$ 220).
- Materiais escolhidos nas atividades do plano têm `materialId`: Cola Vegetal Acoplagem (Bimac), Verniz Base
  D'Água Brilho (Verniz), Cola Branca (Serviços manuais). No resultado: verniz com subtotal 0 e as colas **não
  aparecem**. Colagem Manual (MATERIAL_KG, sem material) também 0.
- Papel do item exibido como um custo único (6.190,73), sem discriminar capa e micro.

## Relato → causa → correção

| # | Relato | Causa | Correção |
|---|---|---|---|
| 1 | CEV 26–28% em vez de 18,25% | Sem tabela/tributação no item → default fixo `{15, 5, 5, 30}`; ICMS cadastrado 0 | CEV = ICMS + PIS/COFINS da tributação (default: tributação ativa da empresa) + comissão dos agentes + juros do prazo; desp. adm/markup da tabela de margem ativa. Cadastro ICMS 0 → 3 |
| 2 | Comissão errada / grid ≠ relatório | Tiragem e resultado calculados por caminhos diferentes (um com agentes, outro com materiais) | Um único cálculo grava resultado e linhas de tiragem |
| 3 | Falta a faixa de 20% | Relatório usa `{10, markup, 30}` | Faixas 10/20/30 + selecionada |
| 4 | Faltam as chapas | Máquina não escolhida → provisória "19" sem preço de chapa | Provisória = máquina do orçamento (com formato/preço de chapa); aviso visível no item |
| 5 | Caixa Padrão / colas / verniz fora do MD | Acondicionamento e materiais das atividades não são computados | Computar e itemizar no MD |
| 6 | Dois suportes numa linha / impressão no micro | Camada do micro herda impressão; papel agregado | Camada sem impressão não gera impressão/chapa; papel por camada |
| 7 | Preço do papel volta ao recalcular | `preservarEngenhariaDoItem` e `/calcular` impõem o preço do cadastro | Preço manual por item/camada com prioridade (schema + migrate-prod) |

## Estado das correções

- Commit `43c9aee9c` (no ar): itens 1, 2, 3, 4. ICMS da tributação "ICMS + IPI" ajustado para 3% em produção.
- Commit seguinte (back + front): itens 5, 6, 7.
  - Materiais do Tipo de Plano (`acabamentosRicos[].materiais`) entram no MD do Plano do Cálculo
    (`editor-calculo/materiais-do-plano.ts`), sem cobrar duas vezes o que o item já cobra.
  - Folha sem impressão (micro) não mostra mais impressão/tinta/chapas no detalhe.
  - Resultado de vários planos mostra o papel por suporte (`papel.detalhePorPlano`), os materiais
    computados e os itens fixos (chapas, caixas) de cada plano.
  - Preço do papel digitado no item: coluna `item_orcamento_grafico.preco_kg_papel_manual`
    (schema + migrate-prod). Vale sobre o cadastro no item, na prévia e na folha da capa do Editor.
- Dados a preencher no orç. 49: conteúdo por volume (caixas), máquina de impressão, gramatura 255.

## Papel avulso, crédito de IPI e encargo financeiro (rodada de 14/12/2026)

Referência: pré-cálculos impressos 15388 (orç. 5409, 60.000 un) e 15821 (orç. 5715, cartão + micro).

- **Crédito de IPI do suporte**: custo do suporte × 3 ÷ 103 (IPI "por dentro"). 15388: 21.380,71 →
  622,74; 15821: 5.401,30 → 157,32. Na base restaurada, todos os 805 suportes de cálculos recentes têm
  crédito de 3% (`CalculoSTC.AliqCredIpi`) e a tributação "ICMS + IPI" tem `FLAGCREDIPI = -1`. No Vizor a
  tributação estava com crédito desligado e o crédito nunca era calculado.
- **Encargo financeiro (C.Finan)**: 2% a.m. × 2 dias de produção ÷ 30 = 0,13% sobre (C.Prod − créditos).
- **Custo base do preço** = (C.Prod − crédito) × (1 + encargo). Preço = base ÷ (1 − (CEV + margem)/100).
- **CM** = margem R$ + custo de transformação.
- **Papel avulso** (no legado, `CalculoPlanos.supNcNome/supNcCusto`): descrição, gramatura e preço digitados
  só no orçamento, sem cadastro. Fator de tinta de cartão 1,5.

Implementado: `margem-base.ts` (`encargoFinanceiroDaProducao`, `creditoIpiDoSuporte`, `custoBaseDoPreco`),
`montarParamsDoItem` aplica crédito + encargo (crédito vai ao motor × (1 + encargo) para dar a fórmula
exata sem mexer no motor), papel avulso no item e no plano, CM das tiragens, faixas 10/20/30 no Fechamento.
Teste `paridade-precalculo-15388.test.ts` reproduz 29.294,18 / 39.437,52 / 53.968,68 / 21,31%.

## Restrições
- Não alterar o corpo de `calcularOrcamentoGrafico` (teste de hash).
- `empresaId` explícito; schema + `migrate-prod.ts` no mesmo commit.
- Validação: recalcular orç. 48 e 49 e comparar com a referência, componente a componente.
