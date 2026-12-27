# PCP — Ajuste de Produção na OP (decisões e pendência) — registrado em sessão

## ⏰ LEMBRETE PARA O ASSISTENTE (ler ao abrir sessão sobre Comercial/PCP/OP)
O usuário vai passar **pontos importantes sobre a criação da OP** antes da implementação.
**Lembrar o usuário disso no início da sessão** e perguntar por esses pontos ANTES de escrever
a spec (requirements/design/tasks). Não codar antes disso. Remover este lembrete quando os pontos forem recebidos.

## Objetivo (palavras do usuário)
Adaptar a produção à realidade do estoque e do processo no momento, entregando a mesma qualidade,
SEM alterar o que foi orçado/aprovado pelo representante/cliente. As alterações só impactam
PCP (produção) e estoque de matéria-prima.

## Regra central
- Edições feitas no menu **PCP > Pedidos em Andamento** gravam numa **cópia de produção** (congelada
  na geração da OP). Orçamento (`ItemOrcamentoGrafico`, `PlanoCalculoGrafico`, `resultadoCalculo`,
  valores consolidados, preço, margem, valor do pedido) é **somente leitura** nesse fluxo.
- A OP lê: campo alterado na cópia, senão o do orçamento.
- Telas reaproveitadas em "modo produção": item, incluir itens de orçamento, plano, atividades e
  Editor de Cálculo, mostrando ao lado o valor orçado.
- Etapas/roteiro/centros e materiais da OP (`ItemOrdemProducao`) são regerados a partir da versão de produção;
  reservas e requisições de compra ajustadas pela diferença.

## Decisões do usuário
1. **Ficha técnica/Ficha Master do pedido** é mantida e editável por esse menu; manter **histórico com
   "orçado" vs "utilizado"**.
2. **Quando editar:** qualquer etapa, desde que a OP **não esteja concluída**. Sempre com log e histórico.
3. **Permissões:** tudo parametrizado; cada ação com permissão própria (menu `pedidos-andamento`).
4. **Estoque:** conferir saldo do WMS e avisar faltas; permitir seguir **mediante senha de usuário
   supervisor com permissão**.
5. **Reversão:** "Voltar ao orçado" por campo **e** para a OP inteira.
6. **Pedidos com OP já gerada:** criar a cópia sob demanda na primeira edição; oferecer a opção de editar ao acessar.

## Log/histórico (obrigatório)
Toda alteração: quem, quando, campo, valor antes, valor depois, justificativa. Aba "Alterações de produção"
no pedido. Reusar `LogPedidoProposta` (tipoEvento próprio) ou tabela dedicada (decidir na spec).

## Travas (padrão do reextrair-pdf)
Materiais já liberados/consumidos não são recriados; etapas iniciadas/concluídas travadas; conflito = aviso.

## Estado (27/12/2026)
Fase 1 (backend) implementada, testada localmente (motor 16 + integração 13) e commitada. Detalhes em `pcp-modulo.md` §22 e
`.kiro/specs/pcp-ajuste-producao-op/`. Falta: telas do ERP em modo produção (front) e o ok do usuário. **Depois do ok, o usuário
passará os pontos de emissão e impressão da OP (lembrete acima continua valendo).**

## Em aberto para a spec
- Justificativa obrigatória? (sugerido: sim, parametrizável)
- Tabela dedicada de log vs `LogPedidoProposta`.
- Pontos de criação da OP que o usuário ainda vai informar.
- Toca schema: `schema.prisma` + `migrate-prod.ts` no mesmo commit; empresaId explícito em toda query.
