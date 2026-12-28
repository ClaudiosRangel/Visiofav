# Variações de produção — Requisitos

Origem: o operador do PCP precisa criar novos cálculos derivados do item aprovado (outra quantidade, outros códigos de
acabado, outro plano), cada um com a sua OP, como faz no Calcgraf (campo "Gerado a partir do cálculo"). Na base restaurada
do Calcgraf: orçamento 4477, item 13484 (Pedido 2535) e itens 13514, 13519, 13522... copiados em cadeia
(`CalculoHeader.CodCalculoOrigemLer`), cada um com a própria OP.

## Requisitos
1. **Orçamento intocado.** A variação nunca altera o orçamento aprovado, o preço, a margem, o fechamento ou o pedido.
2. **Cópia completa.** A variação é um item completo (planos, folhas, atividades, seleções de material, cálculo próprio),
   editável no editor do orçamento. Pode ser criada a partir do item aprovado ou de outra variação.
3. **Livre.** Quantidade e código de acabado são livres. Não há limite pela quantidade aprovada.
4. **Amarrada ao pedido de origem**, antes e depois de gerar a OP. A OP da variação aparece na situação do pedido.
5. **Invisível ao Comercial.** Listagens, funil, indicadores e gerencial comercial ignoram o orçamento de produção.
   PCP e Gerencial veem o custo da variação.
6. **Comparação** com a origem, lado a lado.
7. **Recalcular antes da OP.** Variação com quantidade diferente da origem só gera OP depois de recalculada no editor.
8. **Exclusão** só sem OP.
9. **Permissão** própria no menu `pedidos-andamento`: `gerenciar-variacao` (negada por padrão; ADMIN passa).
10. **Ajuste de produção** (spec pcp-ajuste-producao-op) também funciona sobre a variação.
