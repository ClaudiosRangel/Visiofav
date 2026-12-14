# Requisitos — Módulo Gerencial (visão executiva da indústria gráfica)

## Objetivo
Novo módulo **Gerencial** em `/modulos`, para CEOs, diretores e gerentes autorizados. Consolida dados de
Comercial, Produção (PCP), Faturamento e Financeiro em dashboards, com semáforos, comparação com o período
anterior e metas. Toda tela exibe a logo da empresa (a mesma usada no Portal do Representante e nos links).

## Decisões do usuário (confirmadas)
1. Acesso liberado **por usuário e por tela**.
2. Entrega **completa de uma vez** (todas as telas abaixo).
3. Os itens "Gerencial" do PCP (Mapa de Custos, Análise Gerencial, Relatório Mensal) **ficam onde estão**; o novo módulo só os **linka**.
4. **Meta da empresa = cadastro novo.** Verificado: não existe meta global de faturamento. Existem só `MetaVendedor`,
   `MetaProducaoCentro` e `MetaProducaoProcesso`.

## Glossário
- **CM**: Contribuição Marginal (custo de transformação + lucro), já calculada nos orçamentos.
- **Orçado × Real**: valores do orçamento aprovado comparados ao que a produção apontou na OP.
- **Semáforo**: verde / âmbar / vermelho conforme a meta cadastrada.

## Requisitos

### R1 — Módulo e acesso
1. Existe o módulo `GERENCIAL`, com cartão em `/modulos`, visível só a quem o recebeu na tela de Usuários.
2. SUPER_ADMIN e ADMIN da empresa têm acesso a todas as telas.
3. Para os demais, o ADMIN define **quais telas** cada usuário vê (Visão Executiva, Comercial, Rentabilidade, Produção × Orçado,
   Produção, Financeiro, Alertas, Metas). Sem permissão de tela, a rota responde 403 e o item some do menu.
4. Todas as consultas filtram por `empresaId` do usuário, explícito (nunca só `prismaScoped`).

### R2 — Identidade visual
1. Cabeçalho de toda tela mostra a logo da empresa (`LogoEmpresa`, CNPJ da empresa ativa, variante clara/escura conforme o tema).
2. Sem arquivo de logo, mostra o nome da empresa em texto.
3. PDFs gerados pelo módulo levam a logo no topo.

### R3 — Visão Executiva (home)
Cartões com valor, variação sobre o período anterior e semáforo: faturamento do mês × meta, margem média, CM média,
taxa de conversão de orçamentos, entregas no prazo, caixa (a receber − a pagar), inadimplência, OPs atrasadas.
Filtro de período (mês, trimestre, ano, intervalo livre).

### R4 — Comercial
1. Funil: orçamentos criados → enviados → aprovados / recusados, em quantidade e valor.
2. Taxa de aproveitamento (quantidade e valor).
3. Ranking dos motivos de recusa (agrupa `motivoRecusa` de orçamentos e `motivo` de propostas perdidas).
4. Ranking por representante, vendedor, cliente e linha de produto.
5. Tempo médio entre envio e decisão.

### R5 — Rentabilidade por cálculo
1. Lista cada cálculo aprovado e recusado com preço, custo de produção, margem e CM.
2. Ranking de margem por produto, cliente e linha de produto (quem gera e quem consome margem).
3. Destaca aprovados abaixo da margem mínima cadastrada.
4. Comparativo "o que deixamos de ganhar" nos recusados (margem potencial perdida).

### R6 — Produção × Orçado
1. Para cada OP vinculada a um orçamento aprovado: quantidade, tempo de máquina e custo orçados × realizados.
2. O custo realizado é **estimado** por custo-hora do centro × horas apontadas (o PCP não grava custo realizado).
   A tela informa isso, e marca "sem realizado" quando faltar custo-hora ou apontamento.
3. Desvio em % e em R$, com semáforo, e margem realizada estimada por OP.

### R7 — Produção
Produção por processo × meta, paradas (pareto por código), OPs atrasadas, carga por máquina, perdas.
Reaproveita os serviços do Relatório Mensal de Produção, sem duplicar regra.

### R8 — Faturamento e Financeiro
Faturamento por período, contas a receber e a pagar (aberto, vencido, a vencer), fluxo de caixa projetado,
inadimplência por faixa de atraso, ponto de equilíbrio (reusa a Análise Gerencial RKW).

### R9 — Alertas
Lista do que exige decisão: aprovado com margem abaixo do mínimo, OP com desvio acima do limite, título vencido acima do
limite, meta do mês em risco, OP atrasada. Cada alerta leva à tela de origem.

### R10 — Metas (cadastro novo)
1. Meta por empresa e mês: faturamento, margem mínima %, conversão alvo %, entrega no prazo alvo %, limite de desvio orçado × real %.
2. Só ADMIN edita. Sem meta cadastrada, os semáforos ficam neutros (cinza) e a tela avisa.

### R11 — Links
A Visão Executiva e o menu lateral linkam Mapa de Custos, Análise Gerencial (RKW) e Relatório Mensal de Produção do PCP.

### R12 — Exportação
Cada tela principal exporta PDF (com logo) e o dado de tabela em CSV.

## Fora de escopo
- Gravar custo realizado no PCP (hoje é estimado; pode virar spec futura).
- Alterar o motor de orçamento, o Mapa de Custos ou o PCP.
- BI com consulta livre.

## Restrições do projeto (obrigatórias)
- Mudou `schema.prisma` → mesmo commit altera `prisma/migrate-prod.ts` (idempotente, testar 2×).
- Rotas filtram `empresaId` explícito (steering ATENCAO).
- Front e back em repositórios separados.
