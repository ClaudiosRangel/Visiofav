# Folha da OP (impressão) — Requisitos

Origem: o operador do PCP escreve à mão, nas observações da OP, dados que o sistema já conhece (prints do Caio e OP 3.282 do
Calcgraf). A folha nova imprime tudo automático, no visual do Relatório de Pré-cálculo de Orçamento.

1. **Layout** do pré-cálculo (cabeçalho com linha azul, seções com marcador, quadros e tabelas com zebra). Conteúdo da OP antiga:
   cabeçalho (O.P., R de reemissão, via, data), cliente, vendedor, produto, descrição, formato final, quantidade (com excedente),
   pedido, cálculo, código de acabado, programação de entrega, planos (material e produção), impressão (fixo/variável),
   observações, acabamentos (com observação por atividade e tempos), acondicionamento, materiais, faturamento, emitido/reemitido por.
2. **Observações automáticas**: serviço (novo, repetição, alteração, piloto), bobina com situação do estoque (em estoque,
   encomendado, parcial) e kg, formato do micro, formato de corte, montagem, pasta (padrão, contratual, amostra) e observação livre.
3. **Observação por atividade**: informação complementar digitada no editor + regras automáticas (acoplagem: folhas e formato do micro;
   corte e vinco: matriz ou faca nova; cortadeira e guilhotina: folhas e formato; colagem: tipo; verniz: o verniz usado).
4. **Respeita o PCP**: a folha lê a OP já com os ajustes de produção e as variações; o orçamento não é alterado.
5. **Pasta**: novo campo "Pasta de impressão" nos Dados da OP. Vazio: amostra para pedido de mostruário e padrão nos demais.
6. **Onde imprimir**: botão "Imprimir OP" em Pedidos em Andamento > Gerar OP e os botões de PDF das telas de OP
   (`GET /ordens-producao/:id/pdf-gerado`). OP que não veio do orçamento (importada de PDF) segue no layout antigo.
