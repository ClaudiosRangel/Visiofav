# Efetivação do pedido, acompanhamento da OP e liberações (Faturamento / Expedição)

Status: PROPOSTA, aguardando aprovação do usuário. Nada implementado ainda.
Decisões do usuário (28/12/2026) estão em "Decisões".

## Decisões do usuário
1. Campo novo (não mexe no status fiscal do pedido) com workflow curto: **Produzindo**, **Faturar Parcial**, **Faturar Completo**. Seguir padrão dos melhores ERPs.
2. A OP pode ser criada a partir da confirmação do orçamento pelo representante/cliente (já existe: PCP > Pedidos em Andamento > Gerar OP; o item gera OP por `emitirOpDoCalculo`).
3. Liberação parcial ou total, com controle do restante (saldo) e de novas parciais.
4. Nova tela na Expedição do WMS (pedidos liberados; funcionários com permissão direcionam a separação e o despacho). **Fica para implementação posterior**, junto de paletização/endereçamento por OP/pedido (manual ou app/coletor), etiquetas de caixa e palete.
5. Proposta direta: escolhe-se o representante/vendedor ao transformar o rascunho em proposta, e ele pode ser alterado depois. O **percentual de comissão** só muda pelo responsável do orçamento, supervisores ou admins autorizados.

## Regras de negócio
- O Orçamento **não converte** em pedido. Ele só transforma o rascunho em proposta (Pedido/Proposta `origem=INTERNA`, "Direta").
- **Efetivar** (no Pedido/Proposta) cria o Pedido de Venda (Vendas > Pedidos), `status` fiscal permanece o atual (RASCUNHO/CONFIRMADO...). O botão "Converter" some do orçamento.
- O Comercial decide liberar para **Faturamento** e para **Expedição** (dia de despacho). Sempre por quantidade, parcial ou total.

## Viabilidade e padrão de mercado
Viável, com uma ressalva: o workflow **não deve substituir** `PedidoVenda.status`.
- Em Vendas, `status` já tem sentido fiscal (CONFIRMADO, EM_SEPARACAO, EFETIVADO = faturado, FATURADO) e o faturamento parcial por NF-e (`faturamento-parcial.service.ts`, `quantidadeFaturada` por item) só aceita `CONFIRMADO`.
- Os grandes ERPs (SAP SD, TOTVS Protheus, Odoo) separam: saldo por linha (pedido, liberado, expedido, faturado) + documentos de liberação, e o status do cabeçalho é **derivado** desses saldos.

Por isso: o workflow é uma **situação de liberação derivada** (guardada no pedido para filtrar rápido, recalculada a cada liberação):

| Situação | Regra |
|---|---|
| PRODUZINDO | Nada liberado para faturar ainda |
| FATURAR_PARCIAL | Parte liberada e ainda há saldo a liberar |
| FATURAR_COMPLETO | Tudo liberado (saldo a liberar = 0) |

Depois da NF-e continua valendo o status fiscal do pedido (FATURADO etc.).

## Modelo de dados (aditivo)
- `PedidoVenda.situacaoLiberacao` VARCHAR(20), default `PRODUZINDO`.
- `LiberacaoPedido`: id, empresaId, pedidoVendaId, numero (sequencial por pedido), tipo `FATURAMENTO|EXPEDICAO`, status `LIBERADA|ATENDIDA|CANCELADA`, dataDespacho (só expedição), observacao, criadoPorId, criadoEm.
- `ItemLiberacaoPedido`: liberacaoId, itemPedidoVendaId, ordemProducaoId (opcional), quantidade.
- Saldo por item: `quantidade` (pedido) − liberado p/ faturamento (liberações não canceladas) = **saldo a liberar**. `quantidadeFaturada` (já existe) = faturado. Faturar só até o liberado ainda não faturado.
- Comissão: permissão nova `podeAlterarComissao` (Comercial > Permissões), além do responsável do orçamento e ADMIN.
- WMS (pré-requisito da fase 2): `NotaEntrada` de produção hoje **não guarda a OP**. Incluir `ordemProducaoId` na nota/itens e usá-lo no endereçamento para saber o saldo por OP.

## Correções necessárias em código existente
- `pcp/etapa-operacional.service.ts` (~l.566): ao concluir a OP marca o pedido como `EFETIVADO` ("pronto p/ faturar"). Em Vendas EFETIVADO = já faturado, o que bloqueia o faturamento parcial e distorce relatórios. Trocar por notificação + atualização do acompanhamento, sem mexer no status fiscal.
- `converter-orcamento.service.ts`: corrigido o 500 (select inexistente de `tipoEmbalagem` no item). Correção pronta, ainda sem commit/push.
- A entrada de produção no WMS usa a quantidade **planejada** da OP; passar a usar a apontada.

## Fases
1. **Efetivar + proposta direta**: botão Efetivar no Pedido/Proposta (cria o Pedido de Venda, com a OP já podendo ter sido emitida); orçamento transforma rascunho em proposta direta (escolha de representante/vendedor, alterável; trava de comissão); retirar "Converter" do orçamento; corrigir o gatilho de EFETIVADO.
2. **Acompanhamento da OP no Pedido/Proposta**: apontado (PCP) por OP/item; paletizado e endereçado (WMS), com o vínculo OP na nota de entrada.
3. **Liberações**: tabelas acima, tela de liberação parcial/total no Comercial com saldo e histórico, situação derivada, travar faturamento ao liberado. Tela da Expedição no WMS **em implementação separada**.

## Decisões 2 (usuário, 28/12/2026)
- **Liberar além do produzido/endereçado**: o sistema **alerta e bloqueia**; só segue com permissão especial (`podeLiberarSemEstoque`), com justificativa obrigatória e registro (quem, quando, quanto, justificativa).
- **Faturamento e Expedição são independentes** (um não exige o outro).
- O Comercial pode enviar para **os dois ao mesmo tempo**.
- Em **urgência**, o Faturamento já efetiva a venda com as emissões necessárias. O Comercial escolhe no momento da liberação.

## Duas trilhas independentes (padrão SAP/Protheus/Odoo)
Cada liberação é um documento com status próprio; o pedido mostra um resumo por trilha:

| Trilha | Status da liberação | Resumo no pedido |
|---|---|---|
| Faturamento | A FATURAR → FATURADA | Produzindo / Faturar Parcial / Faturar Completo / Faturado |
| Expedição | AGUARDANDO → EM SEPARAÇÃO → DESPACHADA | Sem expedição / Expedição Parcial / Despachado |

"Expedicionando" pertence à trilha da Expedição (a separação e o despacho acontecem lá), e não à do Faturamento.

## Modos ao liberar (o Comercial escolhe na hora)
1. **Só Faturamento**: fica A FATURAR até a NF-e.
2. **Só Expedição**: com o dia do despacho.
3. **Faturamento + Expedição**: uma ação cria as duas liberações, com as mesmas quantidades, ligadas entre si.
4. **Urgente, "Liberar e faturar agora"**: libera e dispara na hora a emissão da NF-e pelo faturamento parcial já existente (título, estoque e comissão pelo ponto único). Pode combinar com Expedição.
   - Exige permissão própria (`podeFaturarUrgente`) e assinatura com o **PIN de aprovação**.
   - Mostra um resumo (itens, quantidades, valor) antes de emitir.
   - NF-e autorizada não se desfaz por rollback: cancelamento segue o fluxo fiscal normal.
   - Mesma regra do bloqueio: sem produzido/endereçado suficiente só com `podeLiberarSemEstoque`.

## Observação fiscal (para validar com o contador)
Faturar antes de despachar exige que a mercadoria saia acompanhada da NF-e. Se um cliente fatura e retira depois, pode caber outro tratamento fiscal. Não decidido aqui.

## Pontos em aberto
- Nenhum de regra de negócio no momento. Falta aprovar o início da fase 1.

## Ajustes do Comercial (29/12/2026)
Decisões do usuário:
1. **Liberar para PCP e efetivar a venda são ações distintas.** Liberar para PCP (Pedido/Proposta) gera de fato as OPs dos itens
   do orçamento e grava `PedidoProposta.liberadoPcpEm/liberadoPcpPorId`. Sem a liberação nenhuma tela gera OP
   (`handoff-comercial/liberacao-pcp-gate.service.ts`: PCP > Pedidos em Andamento "Gerar OP", orçamento "Emitir OP" e lote).
   O botão de Vendas saiu; a rota antiga de Vendas responde 409 `LIBERACAO_NO_COMERCIAL`.
2. **Pré-impressão obrigatória.** Toda proposta (representante ou direta) passa pela verificação de faca e arte
   (NOVA | EXISTENTE | ALTERACAO), gravada em `preImpressaoVerificadaEm/PorId/Verificacao`. Sem ela o Comercial não conclui a
   etapa dele. A etapa não pode mais ser pulada nos Fluxos por Operação. A tela mostra a faca e a arte já cadastradas no produto.
3. **Etapa Ficha Técnica saiu da Pré-impressão**: a ficha técnica é a Ficha Master, construída ao longo dos setores.
4. **Ficha Master única** (`FichaMasterPedidoPanel`) em Comercial, Orçamento, Pré-impressão e PCP. Todos veem tudo; Comercial
   altera só a Sigla Acabado; Orçamento e Pré-impressão alteram dados técnicos e faca; PCP altera dados técnicos. Toda alteração
   vai para o histórico (`log_ajuste_producao_op`, ação FICHA) com o setor.
5. **Conferência de cálculo na relação de itens** do orçamento: selo "Conferir cálculo"/"Cálculo conferido" por item.

Pendente (próxima rodada, PCP > Pedidos em Andamento): acompanhar as fases da Pré-impressão (somente leitura) e os
preenchimentos da Ficha Master.
