# Orçamento gráfico — Plano, atividades e máquinas (regras do cliente)

Fonte: documento da Carton Wega (Egnaldo/Caio, 02/12/2026, 3 páginas com telas do sistema de referência)
+ mensagens do Caio e do Egnaldo sobre o orçamento 33. Respostas conferidas na base restaurada
(`CalcgrafCartonWega2026`). Vale junto com `.kiro/steering/orcamento-grafico-visao-front-calcgraf.md`
(hierarquia Orçamento → Item → Plano).

## 1. Janela do Plano

- **Formato (A)**: formato do plano/peça (ex.: 790 × 490).
- **Formato (C)** (bloco Suporte): o primeiro formato do corte.
  - Bobina: 1ª medida = largura da bobina; 2ª medida = corte feito na cortadeira (ex.: 830 × 520).
  - Suporte em folha ("... Formato"): a folha escolhida entre as do cadastro do suporte
    (ex.: MCM Formato 600×970 / 660×960 / 830×1260; Billerud Board Formato 470×810).
  - O papel é cobrado pela área do Formato (C) (folhas × C × gramatura).
- **Repetições** (por atividade, ex.: 1x1): peças por folha. Folhas = tiragem ÷ repetições
  (97.000 peças, 1x1 → 97.000 folhas).
- **Apara %**: CALCULADA pelo sistema, só informativa (não entra no custo; o sistema de referência não
  grava a apara em nenhuma tabela do cálculo):
  `apara = 1 − (área útil da peça × peças por folha) ÷ área do Formato (C)`.
  - Peça plana: área = A1 × A2. Ex. do cliente: 1 − (790×490×1)/(830×520) = **10,31%**.
  - Cartucho: área = planificação recortada (mesma da tinta). Cálculo 15654: 1 − (63.640×4)/(470×710) = **23,72%**.

## 2. Grade de atividades do plano

Colunas: Atividade · Repetições · **Formato (B)** · **Centro de produção** · **Cores** · **T/R** · **Entradas**.

- **Formato (B)**: formato final do papel que entra naquela máquina. Diferente do C = houve refile;
  igual = vai direto para a máquina. NÃO altera a produção/hora (o cadastro de máquinas do sistema de
  referência não tem campo de formato; a velocidade varia só por faixa de tiragem).
- Cores e T/R só têm valor na linha de impressão.

## 3. Campos que alteram o custo (todas as máquinas)

Tiragem, produção/hora, entradas, repetição, tempo do 1º acerto, quantidade de acertos, tempo por
acerto, quebra fixa/variável, formato de corte. Alterar qualquer um deve mudar o preço.

## 4. Janela da IMPRESSÃO (só offset)

- **Centro de produção**: lista para escolher a máquina (Heidelberg CD 7 cores, KBA, Roland…). Cada
  máquina tem a sua configuração e o seu valor (custo/hora, produção, acertos, chapa). (Caio)
- **Cores** (ex.: 6x0) e **tira/retira**. Quantidade de acertos acompanha o nº de cores.
- **Quantidade de lavagens**: segue o nº de cores.
- **Chapa** (tipo da máquina, ex.: "CD 7 Cores") + **Quant.** × **"x"** (jogos):
  chapas cobradas = quantidade × jogos (5 cores × 4 jogos = 20, cálc. 15672; 6 × 14 = 84, cálc. 15565).
  Padrão: quantidade = nº de cores, jogos = 1; ambos editáveis (~10% dos cálculos foram digitados).
  Custo fixo: não cresce com a tiragem.
- A máquina de impressão é obrigatória (só 0,6% das impressões da base estão sem máquina).
- Na estrutura de custo, a impressão aparece com o NOME da máquina e as chapas entram no Material Direto
  (Egnaldo, orçamento 33: "faltando matriz de impressão (chapa)", "Impressão (qual a máquina?)").

## 5. Janela das DEMAIS máquinas (ex.: Bobst E, Bimac)

- Mesmos campos de tempo/quebra/formato de corte do item 3, **sem cores** (se tivesse, o sistema poderia
  cobrar as cores em todas as máquinas).
- **Restrições** da máquina (ex.: Bobst E — Onda E/B Acoplado Novo/Repetição).
- **Materiais** da máquina: o material só é calculado na máquina onde foi marcado
  (ex.: Bimac (Acoplagem) → Cola Vegetal Acoplagem, área de cobertura Frente 60% / Verso 0%).
