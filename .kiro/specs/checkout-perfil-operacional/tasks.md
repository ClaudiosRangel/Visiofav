# Tarefas — Checkout com Perfil Operacional

Ordem pensada para entregar valor e proteger o que já funciona. A flag
`pcp.checkoutModoLogin` fica desligada até a validação final.

- [x] 1. Schema e migração
  - [x] 1.1 Adicionar models `PerfilOperacional`, `PerfilOperacionalMaquina`,
        `PerfilOperacionalTipoProcesso`, `DispositivoOperacional`, `LogOperadorCheckout`.
  - [x] 1.2 Colunas nullable em `Funcionario` (`perfil_operacional_id`) e `ApontamentoEtapa` (`dispositivo_id`, `meta_origem`).\n        `Usuario` NÃO recebe coluna: o vínculo já existe em `Funcionario.usuarioId`. Colunas de credencial aguardam decisão (ver design, seção 12).
  - [x] 1.3 Atualizar `prisma/migrate-prod.ts` (idempotente, índices únicos parciais).
  - [x] 1.4 `prisma validate`/`generate` OK; `migrate-prod.ts` rodado 2x no banco local sem erro (idempotente).

- [x] 2. Correção de integridade no Modo Terminal (Requisito 7)
  - [x] 2.1 Validar `funcionarioId` contra a empresa da sessão em `checkout.service.ts`.
  - [x] 2.2 Testes: mesma empresa aceita, outra empresa recusada, contrato inalterado.

- [x] 3. Flags de configuração (Requisito 1)
  - [x] 3.1 `pcp.checkoutModoLogin` em `configuracao-pcp.routes.ts` (padrão `false`, só ADMIN grava) e helper
        `checkoutModoLoginAtivo`. A flag de aprovação de dispositivo foi retirada.

- [x] 4. Perfil Operacional (Requisitos 2 e 3) — backend
  - [x] 4.1 Service e rotas CRUD (`/api/pcp/perfis-operacionais`), com validação de empresa
        em máquinas e tipos de processo e bloqueio de exclusão em uso.
  - [x] 4.2 Vínculo `Funcionario.perfilOperacionalId` (`PUT /funcionarios/:funcionarioId`). O vínculo com o
        usuário já existe em `Funcionario.usuarioId`; não se cria `Usuario.funcionarioId`.
  - [x] 4.3 Testes de isolamento entre empresas (15 testes).

- [x] 5. Login do operador (Requisito 4) — reaproveita o `Usuario` (opção A)
  - [x] 5.1 Serviço de login: valida `Usuario` (bcrypt), resolve `Funcionario` por `usuarioId` + empresa,
        tentativas e bloqueio, `SecurityAuditLog`, `senhaAlterada`.
  - [x] 5.2 Rota pública `POST /checkout/login/operador`. A empresa vem da conta: `Funcionario.usuarioId` é único,
        então cada usuário tem uma só empresa e não há escolha.
  - [x] 5.3 Rotas autenticadas `trocar-senha`, `me` e logout.
  - [x] 5.4 Testes: sucesso, falha igual para usuário e senha, bloqueio, senha temporária, flag desligada.
  - [x] 5.5 Restringir os módulos do `UsuarioEmpresa` de operadores (autorizado pelo usuário em 16/12/2026). Feito em
        `restringirModulosDoOperador`, chamado ao ligar o perfil: só reduz `'*'`, só usuário com perfil OPERADOR,
        só na empresa do funcionário. PCP vira `CHECKOUT` e WMS mantém `WMS`.

- [x] 6. Autenticação e operação por perfil (Requisitos 5 e 6)
  - [x] 6.1 Estender `checkoutAuth` com o escopo `CHECKOUT_LOGIN` sem tocar no ramo atual.
  - [x] 6.2 `GET /checkout/maquinas` e validação de `x-centro-id` contra o perfil.
  - [x] 6.3 Guard `exigirAcaoDoPerfil` aplicado às ações do Checkout.
  - [x] 6.4 `funcionarioId` vem do token e o corpo é ignorado (iniciar, apontar, operadores). `fonteApontamento = CHECKOUT_LOGIN`
        gravada em iniciar/retomar, setup, produção, perda, retrabalho, contador, pausa e pendência de material.
  - [x] 6.5 Não regressão em nível de rota: `checkout.routes.modos.test.ts` (Fastify real com JWT; 15 testes) cobre o contrato do terminal
        e o Modo Login ponta a ponta (login, /me, máquina do perfil, ação negada, token que não abre o ERP).

- [x] 7. Dispositivo (Requisito 8)
  - [x] 7.1 Captura em `checkoutAuth` (os dois modos) e no login. Upsert em `DispositivoOperacional` no máximo a cada 5 min
        por aparelho; qualquer falha é engolida (o dispositivo nunca bloqueia).
  - [x] 7.2 `dispositivoId` e `metaOrigem` (IP, userAgent, versão, hora e desvio do relógio) gravados nos apontamentos e no log do login.
        Não cobertos: encerramento sem início pelo Gantt, apontamento retroativo e cancelamento (fluxos de supervisor).
  - [x] 7.3 `GET /api/pcp/dispositivos`, `GET /:id/apontamentos`, `PATCH /:id` (renomear, só ADMIN). Juntar dois registros do mesmo
        aparelho (Requisito 8.7) ficou de fora desta entrega.

- [~] 8. Resolvedor de autoria (Requisito 9.4)
  - [~] 8.1 Função `resolverAutor` e uso nas telas e relatórios que exibem o nome.

- [x] 9. Telas do ERP (repo `VisioFab.Wms.Front`)
  - [x] 9.1 Perfis Operacionais: `pcp/cadastros/perfis-operacionais` (lista, criar, editar, excluir; setor, coletor, máquinas, tipos, ações).
  - [x] 9.2 Em vez de alterar o formulário antigo de Funcionários, tela nova `pcp/cadastros/operadores`: perfil por funcionário e login com
        senha temporária. Motivo: o `PUT /funcionarios` antigo faz upsert global por e-mail e poderia trocar a senha de um supervisor.
        Backend novo: `GET/PUT /api/pcp/perfis-operacionais/funcionarios` e `PUT .../:id/credencial`.
  - [x] 9.3 Dispensada: o vínculo já existe em `Funcionario.usuarioId` e é criado pela tela de Operadores.
  - [x] 9.4 PCP → Configuração: chave "Login individual do operador no Checkout".
  - [x] 9.5 `pcp/cadastros/dispositivos`: lista, renomear, últimos apontamentos e alerta de relógio com desvio.

- [x] 10. App Checkout
  - [x] 10.1 `lib/dispositivo.ts` (UUID local) e `lib/modo-checkout.ts`; o interceptor envia `x-dispositivo-id`, `x-app-versao`, `x-hora-aparelho`
        em toda requisição e `x-centro-id` só no Modo Login.
  - [x] 10.2 Sem escolha de empresa (decisão da opção A: a empresa vem da conta). O login do terminal ganhou o atalho "Sou operador" e vice-versa;
        o servidor só aceita o login do operador com a flag da empresa ligada.
  - [x] 10.3 Telas `/login-operador`, `/trocar-senha`, `/maquinas`; o painel foi adaptado (máquina guardada no aparelho, sem links de PIN, "Trocar máquina").

- [~] 11. Validação final
  - [x] 11.1 Suítes de `src/modules/pcp` e `src/modules/checkout`: 482 testes passam. 2 falham em módulos que não tocamos e que não dependem de
        nada alterado aqui: `gerencial/relatorio-producao.service.test.ts` (mock sem `findMany`) e
        `importador-calcgraf/ingestao-op-calcgraf.service.test.ts` (banco em memória devolve "erro"). Parecem testes desatualizados; não foram
        rodados contra o commit anterior. App Checkout: 21 testes, `tsc` limpo e `next build` OK.
  - [x] 11.2 `migrate-prod.ts` rodado 2x no banco local sem erro (schema não mudou depois).
  - [ ] 11.3 Homologar na empresa de teste com flag ligada, antes de ligar na Carton Wega.
  - [x] 11.4 Atualizar `pcp-modulo.md` (seção 21) com o novo modo, perfis, dispositivos e riscos.
