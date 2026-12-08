# Almoxarifado

Módulo de controle de entrada, saída e saldo de materiais, com histórico completo
(quem pediu, quem aprovou, quem retirou, para qual OP). Código em
`src/modules/almoxarifado/`, rotas em `/api/almoxarifado`, telas em
`/almoxarifado/*` no front.

## Decisões

- **Livro imutável.** `almox_movimento` nunca é editado nem apagado. Correção = estorno
  (novo movimento ligado ao original, com motivo e autor). O saldo (`almox_saldo`) é uma
  projeção atualizada na mesma transação do movimento.
- **Dois custos em todo movimento.** Custo médio móvel (`custo_medio`) e PEPS
  (`custo_peps`, a partir das camadas em `almox_camada`). A configuração
  `almox.custoMetodo` só escolhe qual vira o valor "oficial" nos totais.
- **Reserva separada do físico.** Requisição aprovada reserva (`almox_saldo.reservado`);
  disponível = saldo − reservado. O atendimento baixa o estoque e consome a reserva.
- **Local próprio (`almox_local`) em vez de `Deposito`.** `Deposito` exige Centro de
  Distribuição e carrega endereçamento físico do WMS. O local do almoxarifado tem
  `deposito_id` opcional para ligar os dois depois.
- **Sem relações Prisma com `Empresa`/`Produto`.** O módulo é isolado; toda query filtra
  `empresaId` do token de forma explícita (regra do projeto: não depender só do
  `prismaScoped`).
- **Acesso:** usuário com módulo WMS, PCP ou COMPRAS (ou `*`).
- **Concorrência:** cada transação toma `pg_advisory_xact_lock` por empresa. A numeração
  (`numero`) de movimentos e requisições é sequencial por empresa sob esse lock.

## Regras configuráveis (tabela `parametro`, prefixo `almox.`)

| Chave | Padrão | Efeito |
|---|---|---|
| `custoMetodo` | `MEDIO` | `MEDIO` ou `PEPS` nos totais oficiais |
| `aprovacaoModo` | `POR_REGRA` | `NUNCA`, `SEMPRE` ou `POR_REGRA` |
| `aprovacaoValorMax` | `1000` | acima disso (R$ estimado) exige aprovação; 0 desliga |
| `aprovacaoQtdMax` | `0` | item acima dessa quantidade exige aprovação; 0 desliga |
| `perfisAprovadores` | `ADMIN,GERENTE,SUPERVISOR` | quem aprova; SUPER_ADMIN sempre pode; quem solicitou não aprova a própria (exceto ADMIN) |
| `permiteSaldoNegativo` | `false` | recusa saída acima do disponível |
| `exigeDestino` | `true` | saída e requisição precisam de OP, centro ou setor |
| `custoPadraoFonte` | `ULTIMA_ENTRADA` | custo de entrada sem valor: custo médio atual ou `Produto.precoBase` |

A ligação com `PrecoMateriaPrima` (preços do orçamento gráfico) ficou de fora de propósito:
não há vínculo produto ↔ preço no schema. Entra como nova opção em `custoPadraoFonte`
quando o critério de casamento for definido.

## Tipos de local

`INSUMOS`, `SUPORTES`, `ACABADOS`, `TRANSITO`, `TERCEIROS_NOSSO`, `NOSSO_EM_TERCEIROS`.
Os dois últimos só são cadastráveis. Não têm regra de negócio ainda.

## Endpoints

`GET/PUT /config` · `GET/POST/PUT /locais` · `GET /produtos` e `/ops` (busca) ·
`GET /saldos` · `PUT /saldos/minimo` · `GET /movimentos` ·
`POST /movimentos/{entrada,saida,transferencia,ajuste}` · `POST /movimentos/:id/estornar` ·
`GET /produtos/:id/raio-x` · `GET /ops/:id/consumo` ·
`GET/POST /requisicoes` · `GET /requisicoes/:id` ·
`POST /requisicoes/:id/{aprovar,rejeitar,atender,cancelar,encerrar}` · `GET /dashboard`.

## Migração

`prisma/migrate-prod.ts` → `migrarAlmoxarifado()` (somente tabelas novas, idempotente).

## Verificação feita

- Testes do motor de custo: `npx vitest run src/modules/almoxarifado` (7 testes).
- DDL da migração executado duas vezes em Postgres em memória (PGlite): sem erro.
- Fluxo completo (entradas, PEPS, reserva, requisição com e sem aprovação, atendimento,
  transferência, estorno, inventário, custo por OP, isolamento entre empresas) rodado por
  HTTP contra o schema Prisma inteiro em PGlite: 36 verificações, 0 falhas.
  Bug encontrado e corrigido nesse teste: `pg_advisory_xact_lock` devolve `void`, que o
  Prisma não lê em `$queryRaw`.
- Não rodado contra Postgres local nem contra produção.

## Pendente

- Importação do Calcgraf: 11 locais (`EstLocalEstoque`), itens, saldo de abertura (soma de
  `EstMovimentos` por local/item na data de corte), lotes abertos e estoque mínimo
  (`EstItensEstoqueMinimo`). Rodar sempre com `--dry-run` primeiro.
- Reposição automática: alimentar `SugestaoCompra` a partir do estoque mínimo.
- Integração da `LiberacaoMaterial` do PCP com requisições do almoxarifado.
- Entrada a partir da NF de compra (hoje o lançamento é manual).
- Lote e validade ficam no movimento e na camada, mas o saldo é por local + produto.
