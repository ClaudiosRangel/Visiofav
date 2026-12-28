# Tarefas — Ajuste de Produção da OP

- [x] 1. Schema `AjusteProducaoOp` e `LogAjusteProducaoOp` + `migrate-prod.ts` idempotente (mesmo commit)
- [x] 2. Motor puro `ajuste-producao.motor.ts` + testes
- [x] 3. Exportar `criarFilhasDaOp` do serviço de emissão (sem mudar comportamento)
- [x] 4. Serviço: simular, aplicar, reverter campo, reverter tudo, histórico, faltas, supervisor
- [x] 5. Rotas e permissões (`ajustar-producao`, `reverter-producao`, `autorizar-falta-estoque`), registro no `server.ts`
- [x] 6. Log antes/depois na Ficha Master (`alterarFicha`)
- [x] 7. Testes do serviço (diferença, travas, estoque, isolamento por empresa)
- [x] 8. Rodar `migrate-prod.ts` 2x, testes, commit e push
- [x] 9. (front) Telas em modo produção — repositório `VisioFab.Wms.Front`
- [ ] 10. Pontos de emissão/impressão da OP (a serem informados pelo usuário após o ok)
