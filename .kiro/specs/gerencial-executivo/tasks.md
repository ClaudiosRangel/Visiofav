# Tarefas — Módulo Gerencial

Back e front em repositórios separados.

- [x] 1. Confirmar fontes: status `RASCUNHO/ENVIADO/APROVADO/CONVERTIDO/RECUSADO/VENCIDO`; propostas `estado` ACEITO/PERDIDO/CANCELADO; faturamento = `DocumentoFiscal` saída AUTORIZADO
- [x] 2. Schema `MetaEmpresa` + `migrate-prod.ts` idempotente (rodado 2× local)
- [x] 3. `Modulo 'GERENCIAL'` (curinga `*` não inclui) + permissão por tela (`gerencial-acesso.service.ts`, `telaGuard`)
- [x] 4. Funções puras: período/variação, semáforo, funil, motivos, desvio, rankings (+ testes vitest e fast-check)
- [x] 5. `comercial.service.ts`
- [x] 6. `rentabilidade.service.ts`
- [x] 7. `producao-orcado.service.ts` (custo real estimado)
- [x] 8. `producao.service.ts` e `financeiro-gerencial.service.ts`
- [x] 9. `alertas.service.ts` e `executiva.service.ts`
- [x] 10. `metas.service.ts` + rotas (só ADMIN grava)
- [x] 11. `gerencial-pdf.service.ts` (logo) + `gerencial-pdf-telas.ts`; CSV no front
- [x] 12. Testes: isolamento por empresa e 403 por tela
- [x] 13. Front: cartão em `/modulos`, módulo na tela de Usuários, sidebar filtrada, cabeçalho com logo
- [x] 14–19. Front: Visão Executiva, Comercial, Rentabilidade, Produção × Orçado, Produção, Financeiro, Alertas, Metas, Permissões
- [x] 20. Links para Relatório Mensal, Mapa de Custos e Análise RKW
- [ ] 21. Build do front + QA `test_52_gerencial.py` contra produção (após deploy)
- [x] 22. Steering `gerencial-executivo.md`
