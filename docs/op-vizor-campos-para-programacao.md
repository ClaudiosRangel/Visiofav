# OP pelo Vizor: dados que o PDF do Calcgraf trazia e que a Programação usa

Objetivo: ao gerar a OP pelo Vizor (sem PDF e sem OCR), saber o que o sistema
preenche sozinho e o que o operador precisa informar.

Fontes deste levantamento:
- Código do parser (`gprint-parser.ts`), da confirmação (`importacao-op.routes.ts`),
  do painel (`etapa-operacional.routes.ts`), do Gantt (`timeline-producao.routes.ts`,
  `timeline-agenda.service.ts`) e da emissão nativa (`orcamento-grafico-op.service.ts`).
- Base restaurada do Calcgraf (`CalcgrafCartonWega`), consultada na OP 3138 / cálculo 15193.
  Nenhum dado foi alterado.

Legenda de quem preenche: **Auto** = vem do orçamento/pedido; **Operador** = precisa ser
pedido na tela de geração da OP; **Auto + confirmar** = o sistema sugere e o operador confere.

---

## 1. Cabeçalho da OP (`OrdemProducao`)

| Dado | Onde fica no Vizor | O que a Programação faz com ele | Campo no Calcgraf | Quem preenche |
|---|---|---|---|---|
| Nº da OP | `numero` (interno) e `referenciaExterna` | Identifica a OP no painel, Gantt e checkout | `OpHeader.Numero` | Auto |
| Cliente | tag `[Cliente]` (tem prioridade sobre `clienteId`) | Coluna cliente do painel, relatórios | memo "Faturamento" e `CalculoHeader.CodNome` | Auto |
| Produto / descrição | tag `[Produto]` | Coluna produto do painel | `OpHeader.Descricao` | Auto |
| Linha de produto | tag `[Linha]` | Cor das barras do Gantt | `CalculoHeader.CodLinhaProduto` | Auto |
| Quantidade da OP | `quantidade` | Meta da colagem (base unidade) e fallback das demais | `OpLote.Tiragem` | Auto + confirmar |
| Excedente | `quantidadeExcedente` | Quantidade a mais produzida | `OpLote.PercExcedente` | Operador (opcional) |
| Prioridade | `prioridade` | Ordenação do painel e destaque | `OpLote.FlagUrgente` (a confirmar) | Operador |
| **Data de entrega** | `dataEntregaPrevista` e `dataEntregaOriginal` | Marcador de entrega no Gantt, alerta de atraso, ordenação | `CalculoProgEntrega.DataEntrega` (o PDF usava a 1ª data) | **Operador (obrigatório)** |
| Tipo da OP (Novo / Repetição / Alteração / Piloto) | tag `[TipoOp]` | Selo na coluna do painel | memo "CalculoOp": "Serviço Repetição" | Auto + confirmar |
| OP reserva | `opReserva` | Indica OP de reserva | `OpLote.FlagOpReserva` | Operador |
| Dados de faturamento (razão social, cód. cliente, pedido interno, ficha técnica, qtd por acabado) | `faturamento*` | Impressão da OP | memo "Faturamento" do cálculo | Auto |
| Observações gerais / de produção / expedição | `observacoes` (texto livre) | Exibida ao operador; contém instruções como "Seguir pasta padrão" | memos "Calculo" e "CalculoOp" | Operador |

## 2. Dados técnicos gravados como tags em `observacoes`

O painel lê estas tags por texto. Se a OP nascer sem elas, a coluna fica vazia ou usa um fallback pior.

| Tag | Exemplo | Quem consome | Campo no Calcgraf | Quem preenche |
|---|---|---|---|---|
| `[Tiragem]` | `[Tiragem] 2200000` | Meta em folhas de todas as etapas, exceto colagem | `CalculoPlanos.tiragem` | Auto (folhas do cálculo) |
| `[Montagem]` | `[Montagem] 21` | Fallback da tiragem (quantidade ÷ montagem) | `CalculoPlanos.aproveitamento` | Auto |
| `[Matriz]` | `[Matriz] 2529B - COM BRAILLE` | Coluna Matriz; pré-impressão | `CalculoPlanos.CodFaca` | **Operador**: faca nova ou existente, e o nº |
| `[Formato]` | `[Formato] 600 x 910` | Valida formato × máquina (bloqueia com erro 422), kg fabricado, coluna Formato | `CalculoPlanos.formSuporte` | Auto + confirmar |
| `[Cores]` | `[Cores] 5x0 +V` | Coluna "Qtd cores" | `CalculoTintas` + atividade de verniz | Auto + confirmar |
| `[FormatoMicro]` | `[FormatoMicro] 795 x 655` | Folha da acoplagem | `CalculoPlanos` com `FlagMicro` | Auto |
| `[Bobina]` | `Bobina Nz Fibra Longa 183g - 110,0 cm em estoque (23,40 kg)` | Define "Aguardando Cartão" e a liberação parcial por estoque | memo "CalculoOp" (texto gerado pela checagem de estoque na emissão) | **Operador ou regra de estoque** (ver seção 8) |

## 3. Programação de entrega (`ProgramacaoEntrega`)

Uma linha por entrega parcial: data, quantidade e nº do pedido.
- Calcgraf: `CalculoProgEntrega` (`DataEntrega`, `Tiragem`, `Percentual`, `ItemLote`).
  Na OP 3138 `OpLote.DataPrometida` é nula e a data real (23/10/2026) está em `CalculoProgEntrega`.
- Quem preenche: **Operador**, sugerindo a partir do pedido/proposta.

## 4. Planos (`PlanoOrdemProducao`) para OS multi-componente ou frente/verso

| Dado | Uso na Programação | Campo no Calcgraf | Quem preenche |
|---|---|---|---|
| Nome (TAMPA, CAIXA, BOLSA) | Selo na etapa; a precedência entre etapas é por plano | `CalculoPlanos.nomePlano` | Auto |
| Tipo (componente ou face) e par frente/verso | Cria 2 planos quando há retiração | `CalculoPlanos.flagTiraRetira` | Auto + confirmar |
| Formato da folha | Valida a máquina; mostrado no painel | `formSuporte` | Auto |
| Cores (frente e verso) | Coluna cores do plano | `CalculoTintas` por plano | Auto |
| Tiragem em folhas | Meta da cortadeira, impressão e acabamento | `tiragem` | Auto |
| Montagem e aproveitamento | Cálculo de folhas | `aproveitamento` | Auto |
| Cartão (material, gramatura, peso kg) | Coluna cartão da cortadeira | `codSuporte`, `gramatura`, `PesoPlano` | Auto |
| Matriz por plano | Coluna Matriz | `CodFaca` | Operador |

## 5. Etapas / roteiro (`EtapaOrdemProducao`)

| Dado | Uso na Programação | Campo no Calcgraf | Quem preenche |
|---|---|---|---|
| Sequência | Ordem e precedência (o ✓ de etapa anterior concluída) | `CalculoAtividades.itemSeq1/itemSeq2` | Auto |
| Descrição | Nome exibido | `codAtividade` | Auto |
| **Máquina (centro de produção)** | Em qual card/fila a etapa aparece. **Sem centro a etapa fica invisível no painel.** | `codCentroCusto` | Auto + confirmar (operador resolve os centros sem de-para) |
| Tempo de setup (min) | Gantt: duração da etapa | `quantAcertos × tempoPorAcerto + tempoPrimeiroAcerto` | Auto |
| Tempo de operação (min) | Gantt: duração da etapa | `tiragem ÷ producaoHora × 60` | Auto |
| Plano da etapa e planos que ela atende | Vínculo etapa → plano; selo no painel | `codPlanoAcabado` | Auto |
| Tipo de colagem (texto exato) | Coluna "Tipo Colagem" só nos centros de colagem | restrições da atividade (`codRestricao0..9`) | Operador, se for etapa de colagem |
| Posição na fila do centro | Ordem no painel; nasce no fim da fila | não existe no Calcgraf | Auto (fim da fila) |

## 6. Materiais (`ItemOrdemProducao`)

| Dado | Uso na Programação | Campo no Calcgraf | Quem preenche |
|---|---|---|---|
| Papel / cartão (descrição, kg, unidade) | Material principal, formato, gramatura, peso; reserva e liberação de material | `CalculoPlanos.codSuporte` | Auto |
| Tintas e pantones, com % de cobertura | Colunas Pantone 01/02/03: o painel interpreta o **texto** da descrição, ex.: `Pantone 01 (CW0122 - ROSA) (35%)` | `CalculoTintas` (`codTinta`, `areaTinta`, `ComplementoNome`) | Auto, mantendo esse formato de texto |
| Escala (CMYK) e Reativa | Detectadas por nome | `ComplementoNome` | Auto |
| Verniz, cola, faca | Contam como verniz (+V) e entram na lista de materiais | `CalculoMatAcabamento` | Auto |
| Micro (microondulado) | Item de papel com "micro pardo/maculado/ondulado" na descrição, usado pela acoplagem | plano com `FlagMicro` | Auto |
| Vínculo com produto do estoque | Reserva, liberação e análise de produção | `OpItem.CodItemEstoque` | Operador, quando não resolve sozinho |

## 7. Campos do Calcgraf que o PDF nunca trouxe e a OP pelo Vizor pode usar

- `OpLote.FlagUrgente`: pode alimentar a prioridade (a confirmar o significado exato).
- `OpLote.FlagAguardando`: OP aguardando algo. Na OP 3138 vale -1.
- `OpLote.PercExcedente`, `OpLote.QuantModelos`, `OpLote.Lote`, `OpLote.OrdemFilaOp`.
- `OpHeader.FlagNaoPlanejar`: OP que não deve ser planejada (a confirmar o significado exato).
- `CalculoHeader.PrazoProducao`: prazo de produção em dias (2 na OP 3138). Pode sugerir a data de entrega.
- `OpLote.DataMinima` e `DataMaxima`: janela de datas (na OP 3138: 29/09 a 23/10).
- `CalculoAtividades.quebraFixa` / `quebraVariavel` e `CalculoPlanos.quebraPlanoFix` / `quebraPlanoVar`: perdas previstas.

## 8. Lacunas da emissão nativa atual (`NATIVA_CALCULO`)

Apontadas pela leitura do código; **não foram executadas**.

1. **Data de entrega gravada como "agora"** (`dataEntregaPrevista: new Date()`). No Gantt toda OP nativa nasceria vencida.
2. **Sem programação de entrega** (a emissão só registra um aviso).
3. **Tags ausentes**: só grava `[Cliente]`, `[Produto]` e `[TipoOp] NATIVA_CALCULO`. Faltam `[Linha]`, `[Tiragem]`, `[Montagem]`, `[Matriz]`, `[Formato]`, `[Cores]`, `[FormatoMicro]`, `[Bobina]`. O tipo real (Novo/Repetição/Alteração) se perde.
4. **Prioridade fixa em NORMAL.**
5. **Tiragem do plano = quantidade em unidades** (`tiragem: quantidade`), quando a Programação espera folhas. O número de folhas já existe no resultado do cálculo (`encaixe.folhasNecessarias`).
6. **Planos sem** matriz, montagem e frente/verso.
7. **Etapas**: sem `tipoColagem` e sem `planosNomes`. Etapa sem centro resolvido **não é criada** (só aviso).
8. **Busca de centro de acabamento por `nome`**: o modelo `CentroProducao` não tem o campo `nome` (o nome é `descricao`). Pela leitura, essa consulta deve falhar quando houver etapa de acabamento no resultado. Precisa ser verificada antes de usar a emissão nativa.
9. **Sem status do cartão** (em estoque ou encomendado) e, portanto, sem a regra de "Aguardando Cartão".
10. Número da OP nativa é `OG-<orçamento>-<item>`, diferente do número que o chão de fábrica conhecia.

## 9. Decisões que precisam do negócio

1. **Cartão em estoque ou encomendado**: o Calcgraf gerava esse texto cruzando a necessidade com o estoque na emissão. No Vizor, o sistema deve calcular pelo estoque do WMS, ou o operador informa a situação e os kg?
2. **Data de entrega**: a fonte será o pedido/proposta, o prazo do cálculo (`PrazoProducao`) ou digitação do operador?
3. **Prioridade urgente**: confirmar com a base se `FlagUrgente` é de fato "urgente" antes de usar.
4. **Faca existente ou nova**: informada no pedido ou na geração da OP?
5. **Etapas sem máquina**: bloquear a geração ou criar a etapa sem centro e pedir ao operador para escolher?
