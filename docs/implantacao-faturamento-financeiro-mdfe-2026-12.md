# Implantação Wega — faturamento, financeiro, compras e MDF-e (dez/2026)

Origem: reunião de alinhamento de 16/12/2026 (faturamento primeiro, financeiro em paralelo, controles contra
fraude) + análise de MDF-e/CIOT. Branch `feat/implantacao-faturamento-financeiro-mdfe` (back e front).
**Nada foi publicado:** a branch não foi mesclada na `main`.

## O que mudou

### Faturamento (pedido → NF-e → título)
- **Contas a receber com os vencimentos da nota.** `gerarTituloDeNfe` lê as duplicatas (`<cobr><dup>`) do XML
  autorizado (`financeiro/duplicatas-xml.ts`). O cálculo 30×N dias ficou só como reserva.
- **Frete, seguro e outras despesas do item.** Saem em `vFrete`/`vSeg`/`vOutro` e `vProd = qCom × vUnCom`
  (`separarValoresDoItem`). Antes iam somados no `vProd` (risco de rejeição 629).
- **Faturamento parcial** (`pedido-venda/faturamento-parcial.service.ts`):
  - a emissão saiu da transação do banco;
  - checa o certificado antes de emitir;
  - nota rejeitada ou em homologação não consome saldo;
  - contingência não amarra o título antes da autorização.
- **Cancelar a NF-e devolve o saldo do pedido** (`pedido-venda/saldo-faturado.service.ts`). Se o pedido tinha
  fechado como EFETIVADO pelo parcial, ele volta a CONFIRMADO.
- **`/vendas/efetivar` bloqueado em pedido com faturamento parcial.** Antes faturava o pedido inteiro de novo.

### Financeiro: controles pedidos na reunião
- **Autorização de responsável** (`financeiro/controle-financeiro.service.ts`) para estornar baixa, excluir título,
  cancelar título vindo de documento, alterar o valor de título vindo de nota, desfazer conciliação e estornar
  lançamento de caixa.
  - ADMIN/SUPER_ADMIN decidem sozinhos, com motivo.
  - Os demais precisam do e-mail e da senha de OUTRO usuário (ADMIN, SUPER_ADMIN ou SUPERVISOR) da empresa.
- **Motivo obrigatório** na troca de vencimento ou de valor e em desconto na baixa.
- **Histórico de cada título** em `audit_log` (entidade CONTA_PAGAR/CONTA_RECEBER): quem, quando, antes → depois,
  motivo e quem autorizou. Rota `GET /api/financeiro/controle/titulos/:tipo/:id/historico`.
- **Pagamento repetido.** Ao lançar conta a pagar parecida (mesmo fornecedor + valor + vencimento a até 5 dias, ou
  mesmo nº de documento), o sistema responde 409 `POSSIVEL_DUPLICIDADE` e pede confirmação. Há também uma
  varredura em `GET /api/financeiro/controle/duplicidade/pagar`.
- **Relatório de lançamentos manuais** (o que não veio de nota, compra, venda, CT-e, folha ou contrato):
  `GET /api/financeiro/controle/lancamentos-manuais`.
- **Autoria na tesouraria.** Lançamento de caixa e transferência gravam o usuário e a natureza (TARIFA_BANCARIA,
  DESPESA_SEM_NOTA…). O estorno grava quem estornou e o motivo.
- **Front:** um modal global (`AutorizacaoFinanceiraModal` + interceptor `lib/autorizacao-financeira.ts`) abre
  quando o back responde `MOTIVO_OBRIGATORIO`, `AUTORIZACAO_NECESSARIA`/`RECUSADA` ou `POSSIVEL_DUPLICIDADE`, e
  refaz a mesma requisição. Os botões existentes não precisaram mudar.

### Financeiro: rotina
- **Baixa parcial.** Na baixa (flag `parcial`), o título fica com o valor quitado e nasce um título de saldo
  (`origemLancamento = BAIXA_PARCIAL`, `tituloOrigemId`). O estorno reincorpora o saldo, se ele ainda estiver em
  aberto. O campo fica no modal de baixa.
- **Agrupar títulos numa fatura** (`financeiro/agrupamento-titulos.service.ts`), por exemplo 20 CT-e em um boleto.
  Os originais ficam SUBSTITUIDA, com o histórico preservado, e o agrupamento pode ser desfeito enquanto a fatura
  está aberta.
- **Adiantamentos de cliente e de fornecedor** (`financeiro/adiantamento.service.ts`):
  - saldo por parceiro;
  - compensação com o título da nota (baixa com forma ADIANTAMENTO);
  - devolução do saldo;
  - alertas: data prevista vencida, aberto há mais de 30 dias, ou parceiro com título em aberto para compensar.
  - Tela: `/financeiro/adiantamentos`.
- **Importação de títulos em aberto (data de corte)** por CSV, com simulação, idempotente e marcada IMPORTACAO.
  Tela: `/financeiro/importar-titulos`.
- **Retorno CNAB 240:**
  - só os movimentos 06/17 (liquidação) baixam o título;
  - usa a data de crédito, os juros e o desconto do segmento U e a tarifa do segmento T;
  - gera pendência quando o valor pago diverge e quando há rejeição (movimento 03).
  - A remessa passou a levar o pagador no segmento Q.
- **Webhook Pix** valida o `webhookSecret` do convênio (header `x-webhook-secret` ou `?secret=`). Sem segredo
  cadastrado, o comportamento fica como antes.

### Compras / notas de fornecedor
- **Contas a pagar pelas duplicatas do XML** em `/compras/importar-xml` (antes não gerava título nenhum) e em
  `/compras/efetivar` quando há XML.
- **Conferência da nota do fornecedor** (`fiscal/importacao/conferencia-nota-fornecedor.ts`): ICMS, IPI,
  PIS e COFINS (base × alíquota), totais, vNF, CFOP × UF, CRT × CST e duplicatas. Vem em
  `conferencia` no `/compras/preview-xml`.
- **Manifestação do destinatário:** as rotas que a tela já chamava passaram a existir (`GET /api/fiscal/manifesto`,
  `POST /api/fiscal/manifesto/:chave/:evento`). Os eventos vão ao Ambiente Nacional com o ambiente do cadastro da
  empresa.
- **Busca de NF-e por chave** (`POST /api/fiscal/manifesto/consultar-chave/:chave`, consChNFe). Se a SEFAZ devolve
  só o resumo, o sistema registra a ciência e consulta de novo. O XML completo é baixado e gravado.
- **Distribuição DF-e por NSU:** o envelope SOAP ganhou o `nfeDistDFeInteresse` que faltava.

### MDF-e 3.00 (reescrito)
- **Núcleo puro** `fiscal/emissor-dfe/mdfe/mdfe-v3.ts`:
  - XML na ordem do XSD, chave, QR Code (`infMDFeSupl`), `infANTT` com RNTRC/CIOT/vale-pedágio/contratante/`infPag`,
    `prodPred` com `infLotacao`, `infRespTec`;
  - eventos de encerramento, cancelamento, inclusão de condutor, inclusão de NF-e e pagamento da operação;
  - consultas de situação, não encerrados e status;
  - SOAP síncrono (`MDFeRecepcaoSinc`, GZip+Base64), igual ao padrão validado no CT-e;
  - data/hora em Brasília, sem o bug de UTC.
- **Regras antes de transmitir:**
  - CIOT e RNTRC obrigatórios para carga de terceiros (NT 2026.001, rejeição 684);
  - pagamento do frete obrigatório na carga lotação (NT 2025.001);
  - produto predominante, placa, CPF do condutor;
  - bloqueio de outro MDF-e para uma placa sem encerramento.
- **Serviço** `mdfe-v3.service.ts`:
  - monta o manifesto a partir das NF-e autorizadas do próprio sistema (município de entrega, peso bruto e produto
    de maior valor lidos do XML);
  - ambiente único vindo do cadastro (`Empresa.ambienteMDFe`, ou o da NF-e quando vazio);
  - número sequencial por série.
- **Cadastros:** `VeiculoTransporte` (tração/reboque, próprio/terceiro) e `MotoristaTransporte` (CNH vencida
  bloqueia). Dados do manifesto em `ManifestoMdfe`.
- **Telas:** `/fiscal/mdfe` (lista e ações), `/fiscal/mdfe/nova` (marcar notas, veículo, motorista, prévia,
  emitir) e `/fiscal/mdfe/cadastros`.
- A assinatura passou a ir depois do `infMDFeSupl` (`xml-signer.ts`).
- **CIOT:** só por digitação. O CIOT é gerado fora (instituição de pagamento ou portal da ANTT) e informado no MDF-e.
  Não há integração com IPEF.

## Banco (migrate-prod.ts → `migrarImplantacaoFinanceiroMdfe`, aditivo e idempotente)
- `conta_pagar` / `conta_receber`: novas colunas `titulo_origem_id`, `substituido_por_id`, `origem_lancamento` e
  `criado_por_id`, mais o índice `(empresa_id, status)`.
- `lancamento_caixa`: novas colunas `natureza`, `usuario_id`, `estornado_por_id`, `estornado_em` e `motivo_estorno`.
- Novas tabelas: `adiantamento_financeiro`, `compensacao_adiantamento`, `veiculo_transporte`,
  `motorista_transporte` e `manifesto_mdfe`.
- `empresa`: novas colunas `ambiente_mdfe` (nula) e `serie_mdfe` (padrão 1).
- ⚠️ **Não foi possível rodar 2× localmente:** o Postgres local não respondia na hora do teste. Rode
  `npx tsx prisma/migrate-prod.ts` duas vezes antes do merge.

## Testes
- Testes novos: `financeiro/duplicatas-xml.test.ts`, `financeiro/implantacao-controles.test.ts`,
  `pedido-venda/saldo-faturado.service.test.ts` e `fiscal/emissor-dfe/mdfe/mdfe-v3.test.ts` (inclui a
  conferência da nota).
- Suítes financeiro, cobrança, pedido-venda, fiscal/integracao, MDF-e, manifesto, xml e sefaz: 481 testes.
  Duas falhas na primeira rodada:
  - um teste de webhook Pix, por falta do mock do convênio, corrigido;
  - um timeout da régua de cobrança por carga da máquina, que passou ao repetir.
- `tsc`: nenhum erro novo nos arquivos tocados (os erros restantes são anteriores).

## O que falta (precisa de ambiente real ou decisão)
1. **Homologação real com o certificado da Wega:** NF-e (natureza de venda/cenário fiscal), MDF-e, manifestação e
   consulta por chave. Os layouts seguem as normas, mas a SEFAZ é a prova final. Pontos a observar no MDF-e:
   - Id do evento com nSeqEvento de 2 dígitos;
   - ordem do grupo `infPag`;
   - ausência de `mdfeCabecMsg`.
2. **Remessa CNAB 240 por banco** (segmento P específico de cada banco) e CNAB 400: dependem do convênio e do
   manual do banco da Wega.
3. **Integração de CIOT com instituição de pagamento** (Pamcard, Repom, e-Frete, NDD…): exige contrato e credenciais.
4. **NFS-e de serviços tomados:** depende do padrão do município (Petrópolis/Rio) e do portal nacional.
5. ~~Permissão por ação~~ **Feito** (`financeiro-permissoes.service.ts`, tela `/financeiro/permissoes`): Parametro
   `financeiro.permissoes.<usuarioId>`; sem configuração = tudo liberado; ADMIN sempre tudo.
6. ~~Contabilização automática~~ **Feito** (de/para por categoria; sem de/para fica PENDENTE): liquidação dentro de
   `baixarTitulo` (cobre lote, CNAB, Pix), estorno de baixa e de caixa com partidas invertidas, tesouraria,
   adiantamentos (criação, compensação, devolução), provisão de receita da NF-e/CT-e (e estorno no cancelamento) e
   provisão das compras. Não contabiliza: agrupamento (só substitui títulos) e transferência entre contas.
7. O módulo antigo `mdfe-emissao.service.ts` / `mdfe-xml-builder.ts` ficou sem uso (só o teste antigo o importa).
   Remover depois de homologar o novo.
