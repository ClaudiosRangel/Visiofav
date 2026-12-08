# Orçamento gráfico — diagnóstico dos testes do Caio (07/12/2026)

Fontes: documento "Testes 07/12/2026 – Caio Rangel" (6 páginas), orçamento 43 da Wega em produção
(leitura), base restaurada `CalcgrafCartonWega2026`. O cálculo 15746 (folha 5670) não está na base
restaurada (vai até 15732); o cálculo **14818** é o mesmo produto (Cartucho, Billerud Board 251,
540×920, 300.000 un, Heidelberg CD 5 cores) e foi usado como referência. Nada foi alterado.

## 1. Dados do orçamento 43 (item 1) em produção

| Campo | Valor gravado | Observação |
|---|---|---|
| `suporte_id` | Billerud Board (`0b9ab251…`) | suporte escolhido na tela |
| `gramatura` | 251 | |
| `papel_id` (Preço do Papel/Gramatura) | **NULL** | o usuário não escolheu o "Preço do Papel" |
| `papel_descricao` | **"Billerud Board 224 Bobina de 950"** | texto de uma escolha anterior (224 g), nunca limpo |
| preço/kg usado | 6,65 | digitado na tela |
| `montagem` / `aproveitamento_manual` | 4×1 / 4 | |
| cores | 1 linha "Escala" (CMYK) | |
| chapas no cálculo do item | 4 (1 jogo) | |
| Folha do editor (`folha_calculo_grafico`) | `suporte_id` NULL, `aproveitamento` 0, chapas 8 (jogos 1), `numCores` 1 | valores próprios, diferentes do item |
| Atividade "Verniz" | `MATERIAL_KG` sem material próprio | gera a linha vazia no relatório |
| AFT70 | produção/h do cadastro 28.000, restrição Fundo Automático Normal | |

## 2. Referência (cálculo 14818)

| Linha | Fixo | Variável | Unit. | Total |
|---|---|---|---|---|
| Suporte "Billerud Board 251" | — | 9.352,26 kg | | |
| Matriz CD | 8 PC | | 49,50 | 396,00 |
| Tinta Escala | 0,80 kg | 20,25 kg | | 926,15 |
| Impressão Heidelberg CD 5 cores | 2,733 h (164 min) | 8,929 h | | 5.131,24 |
| Cortadeira (Grande) | 0,25 h | 23 h | | 2.632,13 |
| Verniz UV Total (Heidelberg LeterSet) | 0 | 15 h | | 2.325,00 |
| Bobst E | 2,5 h | 15 h | | 5.250,00 |
| Destacar | 0 | 7,5 h | | 375,00 |
| AFT70 | 1,5 h | 15 h | | 5.280,00 |
| Cola Branca (AFT70, medida 130) | | 11,70 kg | 29,15 | 341,06 |
| Verniz UV (F100) (atividade Verniz UV Total, cobertura 100%) | | 111,78 kg | 57,20 | 6.393,82 |
| Verniz Primer (F100) (atividade "Verniz", cobertura 100%) | | 111,78 kg | 17,49 | 1.955,03 |
| Caixa Padrão (300 por caixa) | | 1.000 UN | 7,70 | 7.700,00 |

Regras confirmadas na base:

- **Nome do suporte** = descrição do suporte + gramatura ("Billerud Board 251").
- **Atividade "Verniz" (cód. 42, tipo M, centro 2 = a própria impressora)**: não tem hora (produção 0);
  só carrega o material Verniz Primer. Não gera linha própria no pré-cálculo.
- **Produção/hora por faixa de tiragem** (`CentrosProducaoxTiragensProdHora`), com **interpolação
  linear** entre as faixas e multiplicada pelo fator da restrição (`AjustesProdutividade`). AFT70:
  faixas 5.000→7.000, 15.000→13.000, 30.000→20.000, 90.000→27.000, 200.000→40.000, 450.000→60.000.
  Conferido: 120.000 → 30.545/h; 60.000 → 23.500/h; 100.000 com "Fundo Automático Normal" (×0,715)
  → 20.150/h. Impressão CD 5 cores: 70.000 folhas em diante → 8.400/h.
- **Fatores de restrição da AFT70**: Fundo Automático Normal ×0,715 na produção; Lateral Simples Pequeno
  ×1,45; Cartucho Simples Pequeno ×2,323; restrições de acerto (Acoplado Colagem Lateral ×1,34, Acoplado
  Fundo Automático ×1,67, Trocando Versão ×3, Saindo Fundo Aut. para Lateral ×16).
- **Acerto da impressão** = nº de cores × 25 min (CD 5 cores) **+ (jogos − 1) × nº de cores × 16 min**.
  4 cores: 1 jogo = 100, 2 jogos = 164, 3 jogos = 228. 5 cores: 2 = 205, 3 = 285, 4 = 365, 8 = 685.
  Há cálculos com 21 min por cor na troca (184/230) — variação a confirmar com o Caio.
  Chapas cobradas = cores × jogos (8 = 4 × 2).
- A cortadeira de bobina conta metros (75.000 folhas × 0,92 m = 69.000 m ÷ 3.000 = 23 h); o Vizor já bate.

## 3. Causa de cada ponto do documento

| # | Ponto | Causa | Solução proposta |
|---|---|---|---|
| 1 | Nome do suporte divergente + aviso "Papel sem cadastro" | O relatório usa `papel_descricao` (texto antigo de 224 g) porque `papel_id` está vazio; sem `papel_id` o aviso aparece | Resolver o preço do papel pelo par suporte + gramatura (`PrecoMateriaPrima.suporte_id` + `gramatura`) sempre que o "Preço do Papel" não for escolhido; limpar `papel_descricao` ao trocar suporte/gramatura; nome no relatório = suporte + gramatura |
| 1b | Tinta 447 kg em vez de 0,80 + 20,25 | Sem `papel_id` o motor não acha o coeficiente do suporte e usa o modelo antigo de tinta | Mesma correção do item 1 (com o papel resolvido entra o modelo calibrado) |
| 2 | Verniz duplicado | Atividade "Verniz" cadastrada como material sem consumo próprio | Atividade de material que só leva materiais selecionados não gera linha; aparecem só os materiais (Verniz Primer) |
| 3 | Horários divergentes | (a) impressão sem o acerto da troca de jogo; (b) AFT70 sem o fator da restrição "Fundo Automático Normal" e sem a faixa por tiragem | Produção/h por faixa com interpolação + fator da restrição; acerto da impressão com os jogos de chapa |
| 4 | Editor só aceita o cartão pelo "Preço do Papel/Gramatura" e não salva | A folha do editor copia `papel_id` (vazio) → "Tipo/gramatura" vazio → erro ao salvar | A folha passa a usar o papel resolvido pelo item (item 1); o seletor do editor aceita suporte + gramatura |
| 5 | Editor só abre com o item salvo; precisa fechar e abrir para ver a alteração | As folhas são geradas a partir do item gravado; a tela do item não recarrega o que o editor gravou | Salvar o item automaticamente ao abrir o editor (rascunho) e recarregar a tela ao voltar do editor |
| 6 | Primeira parte e editor desalinhados (cores, processo, montagem) e risco de cobrar em dobro | Hoje há duas fontes: os campos do item (cálculo da primeira parte) e a folha do editor (aproveitamento 0, chapas 8, 1 cor) | **Uma fonte só**: no plano único a folha é o próprio item. Alterar no item reflete no editor e vice-versa; o custo é calculado uma vez (pelas folhas quando existem) |
| 7 | Montagem do item (4) não aparece no editor (Aproveit. B/C = 0; repetições 1x1) | A folha não herda `aproveitamento_manual`/montagem do item | Herdar a montagem do item na folha e nas repetições das atividades por folha |
| 8 | Tela da Offset diferente das demais | A impressão abre janela própria (cores, chapas, lavagens) | Manter as abas iguais e mostrar os campos da máquina escolhida; confirmar com o Caio o desenho |
| 9 | Janelas das atividades sem tiragem, produção/hora e repetições | A janela mostra só o que foi digitado | Mostrar os valores calculados (tiragem do item, produção/h da faixa × restrição, repetições da montagem, acertos do cadastro), editáveis; ao digitar vira "digitado" |

## 4. Respostas tiradas da base restaurada (antes eram perguntas ao Caio)

1. **Jogos de chapa (`CalculoAtvImpressao.quantChapasExc1`)**: padrão = 1 jogo (7.240 dos cálculos com
   impressão). Valores maiores são informados pelo usuário e seguem na cópia do cálculo (o 14818 herdou 2
   jogos do 14058, de onde foi copiado). Não há regra automática por tiragem. O 5670 cobrou 8 chapas
   (4 cores × 2 jogos), então foi orçado com 2 jogos.
2. **Acerto da impressão (Heidelberg CD 5 cores)**:
   `fixo = cores × 20 min + (jogos − 1) × cores × 16 min + quant. de acertos × tempo por acerto (5 min)`.
   A "quant. de acertos" é, por padrão, o nº de cores e pode ser digitada. Os casos de "21 min" eram
   quant. de acertos digitada em 8 (4 cores) ou 10 (5 cores): +4 × 5 = 20 min. Conferido: 100, 164, 184,
   205, 228, 230 e 285 batem.
3. **Preço do Billerud 251**: na base (abril/2026) a tabela tem 7,502 (Padrão) e 7,30 (Teste), e os
   cálculos cobram o preço da tabela × 1,03 (ex.: 7,502 → 7,7271; 7,30 → 7,519 no 14818). A origem do
   fator 1,03 não foi encontrada nos parâmetros. A folha 5670 é do próprio sistema de referência e cobra
   6,65 × 9.352,26 = 62.192,53: o preço mudou depois do backup. O 6,65 digitado está certo; o cadastro do
   Vizor (7,502) está desatualizado.
4. **AFT70 no 5670**: o cálculo não está na base, mas a regra está confirmada (100.000 → 20.150/h;
   18.000 → 10.296/h; 23.500 → 12.131/h, todos com "Fundo Automático Normal"). Para 300.000 peças:
   faixa interpolada 48.000/h × 0,715 = 34.320/h → **variável 08:44**, fixo 01:30. O Vizor deu 06:15
   porque não aplica o fator da restrição.

## 5. Implementado (08/12/2026)

Back `26dc06ce2`, `1e4eae80b`; front `3d03068`, `a0b9083`. Produção: preço do Billerud Board 251 = 6,65;
44 fatores de restrição e o tempo de troca de jogo de 10 máquinas de impressão gravados
(`scripts/importar-fatores-restricao-calcgraf.mjs`, idempotente, só preenche vazio).

1. Papel pelo suporte + gramatura quando o "Preço do Papel" não é escolhido (`papel-do-plano.ts`:
   `escolherPapelDoSuporte` — bobina pelo lado da folha, depois o genérico; nunca inventa). Relatório mostra
   "suporte + gramatura". O nome antigo de outra escolha é limpo.
2. Atividade de material sem consumo próprio não gera linha quando o item tem materiais escolhidos
   (verniz em linha).
3. Restrição: `fator_producao` (multiplica a produção/hora depois da faixa) e `fator_acerto` (multiplica
   o 1º acerto). Só os ajustes cujo nome bate EXATO no sistema de referência (ex.: "Normal Repetição " tem
   espaço no fim e lá nunca aplica — Bobst E fica 150 min). Impressão: `tempo_troca_jogo_por_cor_min`
   (CD5 16, CD7 20, KBA 14, RVU 25, SM 12) × (jogos − 1) × cores. Valor digitado no Editor não é ajustado.
4. Plano único: o plano do Editor É o item. Papel, gramatura, formato (C), montagem e impressão (máquina,
   processo, tintas) gravam no item; chapas, jogos e lavagens ficam no plano. Salvar/calcular o item regera
   e recalcula o plano; o resultado e o custo do item passam a ser os do plano (exceto item puxado de
   cálculo, que segue ancorado). Materiais escolhidos e acondicionamento entram no 1º plano.
5. Janela da atividade mostra o calculado (tiragem, produção/hora da faixa × restrição, repetições,
   acertos) e grava só o digitado. Entradas, tiragem e repetições digitadas mudam o custo (fator sobre as
   unidades processadas). Botão Editor grava o rascunho e abre o Editor.

Pendente: ponto 8 (tela da Offset igual às demais) — desenho a combinar com o Caio. Conferir o orçamento 43
na tela depois do deploy (recalcular o item).
