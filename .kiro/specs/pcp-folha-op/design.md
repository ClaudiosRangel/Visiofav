# Folha da OP — Design

- `folha-op.motor.ts` (puro, testado): `montarFolhaOp(dados)` → modelo; `observacoesAutomaticas`, `observacaoDaAtividade`, `pastaEfetiva`,
  formatadores (hh:mm, cm, datas).
- `folha-op.service.ts`: `carregarDadosFolhaOp` junta OP, etapas, planos, materiais, entregas, item do orçamento com os ajustes
  aplicados (`aplicarAjustes`), Dados da OP, cliente, vendedor, pedido, cálculo e usuários; `gerarFolhaOpPdf` devolve null para OP
  sem `orcamentoItemId`.
- `folha-op.pdf.ts`: render pdfkit (A4, margem 32). O rodapé zera a margem inferior para não abrir página nova.
- `gerarOpPdf` (op-pdf-gerado.service) delega para a folha nova e cai no layout antigo quando ela devolve null.
- Campo novo `dados_programacao_op.pasta` (PADRAO | CONTRATUAL | AMOSTRA).

## Pendências
- Vários materiais por plano (Cartão e Micro) com medida e quantidade como dado estruturado (hoje a bobina vem de Dados da OP e dos planos).
- Observações por atividade vindas de outros setores (laminação, relevo) além do que o editor já guarda.
- Ajuste fino do layout com os pontos que o usuário informar.
