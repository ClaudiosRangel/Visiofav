# Variações de produção — Design

## Modelo
- A variação é um `ItemOrcamentoGrafico` copiado (`copiarItemEntreOrcamentos`, que reaproveita `copiarUmaVez`) para um
  **orçamento de produção** do pedido: `OrcamentoGrafico` com `tipo = 'PRODUCAO'`, `status = 'PRODUCAO'`, sem série, sem
  pedido/proposta, mesmo número do orçamento de origem. Um só por pedido, reaproveitado nas próximas variações.
- Folhas e atividades do Editor de Cálculo (não copiadas pela cópia padrão) são copiadas pelo serviço.
- `item_variacao_producao` liga a variação ao pedido (`pedido_proposta_id`), ao orçamento de produção, ao item de origem e à
  quantidade de origem.

## Por que um orçamento escondido
Todo o editor, o cálculo e a emissão de OP trabalham sobre `ItemOrcamentoGrafico`. Manter a variação num orçamento próprio
evita que o fechamento do orçamento aprovado some a variação. Só as consultas comerciais precisam ignorar `tipo = 'PRODUCAO'`:
lista de orçamentos, funil/indicadores, bases do gerencial comercial e análise gerencial do PCP.

## Fluxo
Criar (cópia + quantidade/sigla/descrição) → abrir no editor e recalcular se a quantidade mudou → "Dados e gerar OP"
(mesma rota dos demais itens; `OGV-<número>-<seq>` como referência) → a OP entra na situação do pedido.

## Recalcular
`variacaoPrecisaCalcular`: quantidade ≠ origem e item não tocado depois da criação (`atualizadoEm <= criadoEm`). Bloqueia a
geração da OP (409 `VARIACAO_PRECISA_CALCULAR`).

## Rotas (`/api/pcp/pedidos-andamento/:id/variacoes`)
`GET` (origens e variações) · `POST` · `GET /:itemId/comparar` · `DELETE /:itemId`. Lista "Gerar OP" (`/pcp/dados-op/pedido/:id/itens`)
inclui as variações com `variacao` e `precisaCalcular`.

## Pendências
- Gerencial: tela própria de variações (custo × orçado) e tratamento da comparação "produção × orçado" quando há variações.
- Acesso do operador de PCP às telas do editor do orçamento depende do módulo do usuário.
