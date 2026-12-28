# Ajuste de Produção da OP — Design

## Antes e depois da OP (28/12/2026)
O ajuste pertence ao ITEM do orçamento. Sem OP, só grava o ajuste (e confere estoque); a emissão (`emitirOpDoCalculo`) aplica os ajustes
ativos na cópia em memória, então a OP nasce ajustada. Com OP, aplica-se a diferença. `ordem_producao_id` é opcional.

## Camada de sobreposição (sem tocar o orçamento)
- `ajuste_producao_op`: um registro por campo ajustado e **ativo**. Chave lógica: `(ordemProducaoId, escopo, alvoId, campo)`.
  Colunas: `valorOrcado` (Json), `valorProducao` (Json), `justificativa`, `ativo`, autoria, datas de criação e reversão.
- `log_ajuste_producao_op`: somente inserção. Ação (`AJUSTAR`, `REVERTER_CAMPO`, `REVERTER_TUDO`, `AUTORIZAR_FALTA`,
  `FICHA`), antes, depois, justificativa, autorizador e faltas.

## Visão de produção (função pura)
`aplicarAjustes(item, planos, ajustes)` copia o item e os planos em memória e aplica cada ajuste. Não escreve no banco.
Campos fixos e dinâmicos (`tinta:<cor>`, `impressao:<etapa>`, `acabamento:<etapa>`), com validação por campo.

## Aplicação na OP: apenas a diferença
1. Gera a produção **antes** (ajustes ativos atuais) e **depois** (novo conjunto) com o mesmo gerador da emissão
   (`criarFilhasDaOp`), numa OP descartável dentro da transação. Não há segunda regra de negócio.
2. Compara as duas gerações e aplica à OP real só o que mudou: planos (por sequência), etapas (por descrição),
   materiais (por tipo + descrição), quantidade da OP. Respeita as travas do requisito 5.
3. Remove a OP descartável antes de confirmar a transação.

## Fluxo de `aplicar`
Permissão → OP (empresa, status) → validar campos e referências (suporte, centro) → gerar antes/depois → diferença →
conferir estoque (falta sem autorização = 409 `FALTA_ESTOQUE`) → aplicar → gravar ajustes e logs. No modo simulação,
a transação é desfeita e só o relatório é devolvido.

## Estoque
Material PAPEL liga ao produto por `PrecoMateriaPrima.produtoId` do suporte de produção. Saldo via `calcularSaldo`
(WMS, senão ERP; menos reservas de outras OPs). Tinta e demais sem vínculo: aviso.

## Rotas (`/api/pcp/pedidos-andamento/:id/producao`)
`GET /` visão e ajustes ativos · `GET /historico` · `POST /simular` · `POST /aplicar` · `POST /reverter` (ajusteId) ·
`POST /reverter-tudo` · `GET /campos` (catálogo de campos).
A Ficha Master (`PUT /:id/ficha`) passa a gravar antes/depois no log.

## Pendências conhecidas (fases seguintes)
- Telas do ERP em "modo produção" (repositório do front).
- Reservas de produção ativas: hoje só avisa; ajuste automático por diferença depende de vínculo produto-material.
- Tempo de etapa não é recalculado pelo motor quando troca a máquina: o ajuste de tempo é informado.
