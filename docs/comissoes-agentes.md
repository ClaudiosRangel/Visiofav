# Comissões de agentes (vendedor / representante)

Fluxo: **cliente → orçamento → pedido → extrato → fechamento (conta a pagar)**. Módulo
`src/modules/comissao-agentes/`.

## Cadastro
- **Agente** = `Vendedor` (o `comissao` é o % padrão do agente).
- **Agentes do cliente** (`cliente_agente_comissao`): papel (V, V1, V2, P1, P2, A, C), linha de
  produto opcional e % (vazio = % do agente). Tela: Cadastro de cliente → aba Comissões.
- **Regra de pagamento** (`regra_pagamento_comissao`): padrão da empresa (`vendedor_id` nulo) +
  exceção por agente. Sem regra cadastrada vale liquidação por parcela. Tela: Vendas → Comissões →
  Regras de pagamento.
  - Momentos: aprovação do pedido, faturamento (NF-e autorizada), entrega, liquidação por parcela
    (proporcional a cada parcela recebida), liquidação total (todas as parcelas recebidas).
  - Antecipação: % liberado já no faturamento; o restante segue o momento.
  - Base: produtos da NF-e (− desconto), com opção de somar IPI, ICMS-ST, frete, seguro/outras;
    juros/multa recebidos opcionais; devolução estorna proporcional (opcional).

## Orçamento
- Na 1ª abertura da aba Comissões os agentes do cliente são copiados para
  `orcamento_grafico_agente` (`orcamento_grafico.comissao_agentes_carregados = true`).
  Sem agentes no cliente, usa o vendedor do orçamento com o % dele.
- A soma dos % substitui o % de comissão da tabela de margem no CEV do preço
  (`orcamento-grafico-item.service.ts`), só depois de recalcular os itens. Itens ancorados
  (puxados de cálculo) mantêm o valor ancorado.

## Pedido e extrato
- `pedido_venda_comissao`: agentes, % e a **regra vigente congelada** (JSON). Gravado na conversão
  do orçamento / aprovação, ou na confirmação do pedido; mudar o cadastro depois não altera a venda.
- `lancamento_comissao`: extrato com liberações (+) e estornos (−), por `chave` de evento
  (`PEDIDO`, `FAT`, `ENT`, `LIQ`, `PARC:<título>`). A reconciliação
  (`reconciliarComissoesDoPedido`) calcula o alvo pelo motor puro (`comissao-calculo.ts`) e grava só
  a diferença: é idempotente.
- Ganchos que reconciliam: confirmar/cancelar pedido, autorização e cancelamento da NF-e
  (`amarrarPosAutorizacaoNfe` / `reverterPosAutorizacaoNfe`), baixa/estorno/cancelamento de título a
  receber (`titulo.service.ts`), devolução de venda e entrega. Botão "Reprocessar" refaz tudo.

## Fechamento
- `fechamento_comissao`: fecha os lançamentos em aberto até a data e gera `conta_pagar`
  (tipo `COMISSAO`, parceiro livre = agente, vencimento = hoje + dias da regra). Cancelar só se a
  conta ainda não foi paga; os lançamentos voltam para o saldo.

## Importação (Carton Wega)
`scripts/importar-comissoes-calcgraf.mjs`: `--exportar` lê a base antiga
(`NomesxClientesxAgentes` + `NomesxClientesxComissoes`), depois `--empresa <id> [--apply]` grava
agentes (casados por CPF/nome; novos com CPF provisório `CG<código>`), % padrão, vínculos
cliente × agente × papel (+ % por linha de produto) e a regra padrão "liquidação por parcela".
Vínculos de clientes sem CNPJ no Vizor ficam de fora.
