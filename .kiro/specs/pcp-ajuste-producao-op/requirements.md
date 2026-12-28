# Ajuste de Produção da OP — Requisitos

Origem: pedido do usuário (Comercial/PCP). Decisões fechadas em `.kiro/steering/pcp-ajuste-producao-op.md`.

## Objetivo
Permitir que o PCP adapte a OP ao estoque e ao processo do momento, **sem alterar o que foi orçado e aprovado**.
O ajuste só afeta a produção (etapas, planos, materiais da OP) e a conferência de estoque de matéria-prima.

## Escopo desta entrega (fase 1, backend)
Fora do escopo: emissão/impressão da OP e demais pontos que o usuário informará **depois** do ok desta fase.

## Requisitos

1. **Orçamento intocado.** Nenhuma escrita em `ItemOrcamentoGrafico`, `PlanoCalculoGrafico`, `resultadoCalculo`,
   valores consolidados, preço, margem ou pedido de venda. Os ajustes ficam em tabela própria (camada de sobreposição).
2. **Leitura "ajustado, senão orçado".** A produção usa o valor ajustado do campo; sem ajuste, usa o do orçamento.
3. **Alvos ajustáveis.** Item (quantidade da OP, descrição), plano/folha (suporte de produção, gramatura, máquina de
   impressão, nº de cores, formato, folhas, aproveitamento, formato da folha), tintas por cor, etapas de impressão e de
   acabamento (tempos, inclusão e remoção), e a Ficha Master do pedido.
4. **Quando editar.** OP que não esteja `CONCLUIDA` nem `CANCELADA`. Também vale ANTES da OP: o ajuste fica no item e a OP já nasce com ele na emissão.
5. **Travas.** Etapa `CONCLUIDA`: nada muda. Etapa iniciada ou com apontamento: só tempos; não troca de centro nem remove.
   Material com consumo: nada muda. Material liberado: só aumenta (nunca abaixo do liberado). Conflitos viram aviso.
6. **Efeito mínimo.** O sistema aplica na OP somente a **diferença** entre a produção antes e depois do ajuste.
   O que o PCP mexeu à mão (fila, desmembramento, prioridade) e não faz parte da diferença fica intacto.
7. **Histórico (log).** Todo ajuste, reversão e autorização grava quem, quando, alvo, campo, valor antes, valor depois,
   justificativa e, se houver, o supervisor que autorizou. O log é somente-inserção.
8. **Orçado × utilizado.** Cada ajuste guarda o valor orçado e o valor de produção lado a lado. A Ficha Master também
   guarda o antes/depois a cada alteração.
9. **Permissões parametrizadas.** Ações do menu `pedidos-andamento`: `ajustar-producao`, `reverter-producao`,
   `autorizar-falta-estoque`. Ficam **negadas por padrão** para quem não é ADMIN/SUPER_ADMIN e é liberada em PCP > Permissões.
   Parâmetros por empresa: ajuste ligado/desligado e justificativa obrigatória (padrão: sim).
10. **Estoque.** Antes de aplicar, conferir o saldo (WMS e ERP, menos reservas de outras OPs) do material que aumenta.
    Havendo falta, bloquear com a lista de faltas. Prosseguir só com e-mail e senha de supervisor que tenha a ação
    `autorizar-falta-estoque`. Material sem vínculo com produto de estoque gera aviso, sem bloqueio.
11. **Reversão.** "Voltar ao orçado" por ajuste (campo) e para a OP inteira. Reverter também aplica só a diferença e gera log.
12. **Pré-visualização.** Simular o ajuste (diferenças, avisos, faltas) sem gravar nada.
13. **Multiempresa.** `empresaId` explícito em toda consulta; o `empresaId` gravado é o da OP real.
14. **Pedidos que já têm OP.** Sem migração: a camada de ajuste nasce vazia e vale a partir do primeiro ajuste.
