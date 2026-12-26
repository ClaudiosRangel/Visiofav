# Design — Checkout com Perfil Operacional (Modo Login)

Referência: `requirements.md` desta pasta. Backend em `VisioFab.Wms.Back`, app em
`VisioFab.Wms.Back/VisioFab.Checkout`, telas do ERP em `VisioFab.Wms.Front`.

## 1. Princípio de não regressão

O Modo Terminal não muda. O Modo Login entra por **um segundo escopo de token**
(`CHECKOUT_LOGIN`) aceito pelo mesmo middleware `checkoutAuth`. O ramo do escopo
`CHECKOUT_OPERADOR` permanece com o código atual, sem alteração. As rotas e os services
existentes (hoje 60 usos de `request.checkoutUser`) são reaproveitados: no Modo Login o
middleware monta o mesmo objeto `checkoutUser`, só que com mais campos.

## 2. Modelo de dados (somente adições, tudo nullable ou tabela nova)

```prisma
model PerfilOperacional {
  id                  String   @id @default(uuid())
  empresaId           String   @map("empresa_id")
  nome                String   @db.VarChar(100)
  descricao           String?  @db.VarChar(300)
  setor               String   @db.VarChar(10)           // PCP | WMS
  usaColetor          Boolean  @default(false) @map("usa_coletor")
  status              Boolean  @default(true)
  configuracao        Json?                                // extensível por setor
  versaoConfiguracao  Int      @default(1) @map("versao_configuracao")
  criadoEm            DateTime @default(now()) @map("criado_em")
  atualizadoEm        DateTime @updatedAt @map("atualizado_em")
  maquinas            PerfilOperacionalMaquina[]
  tiposProcesso       PerfilOperacionalTipoProcesso[]
  funcionarios        Funcionario[]
  @@unique([empresaId, nome])
  @@map("perfil_operacional")
}
model PerfilOperacionalMaquina {       // sem empresaId próprio: filtra pelo perfil pai
  perfilId String @map("perfil_id"); centroProducaoId String @map("centro_producao_id")
  @@id([perfilId, centroProducaoId]); @@map("perfil_operacional_maquina")
}
model PerfilOperacionalTipoProcesso {
  perfilId String @map("perfil_id"); tipoProcessoId String @map("tipo_processo_id")
  @@id([perfilId, tipoProcessoId]); @@map("perfil_operacional_tipo_processo")
}
model DispositivoOperacional {
  id            String   @id @default(uuid())
  empresaId     String   @map("empresa_id")
  identificador String   @db.VarChar(120)               // UUID local do app (+ id nativo)
  nome          String?  @db.VarChar(100)
  tipo          String   @default("DESCONHECIDO") @db.VarChar(20)
  status        String   @default("ATIVO") @db.VarChar(15)  // ATIVO | BLOQUEADO (sem efeito nesta entrega)
  versaoApp     String?  @map("versao_app") @db.VarChar(30)
  ultimoAcessoEm DateTime? @map("ultimo_acesso_em")
  criadoEm      DateTime @default(now()) @map("criado_em")
  @@unique([empresaId, identificador]); @@map("dispositivo_operacional")
}
```

Colunas novas em tabelas existentes (todas nullable, sem default que reescreva dados):
- `Funcionario`: apenas `perfilOperacionalId`. Credencial = `Usuario` via `Funcionario.usuarioId`.
- `Usuario`: sem alteração. O vínculo já existe em `Funcionario.usuarioId` (único), usado hoje
  pelo cadastro de funcionário com e-mail e senha para o coletor (`funcionario.routes.ts`).
- `ApontamentoEtapa`: `dispositivoId` (nullable) e `metaOrigem` (Json: userAgent, ip,
  versaoApp, horaAparelho). Sem alterar `funcionario_id` nem os dados existentes.
- `LogOperadorCheckout` (tabela nova): `empresaId`, `funcionarioId`, `perfilId`,
  `dispositivoId`, `acao`, `detalhe`, `ip`, `criadoEm`. Auditoria de login, logout, falhas
  e ações. Os apontamentos continuam em `ApontamentoEtapa`.

`migrate-prod.ts` recebe o SQL equivalente de forma idempotente (`CREATE TABLE IF NOT
EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE UNIQUE INDEX IF NOT EXISTS`) e roda duas vezes
em banco local antes do commit. `schema.prisma` e `migrate-prod.ts` vão no mesmo commit.

Nada recebe backfill. `funcionario_id` de apontamentos antigos permanece como está.

## 3. Configuração

Em `configuracao-pcp.routes.ts`, nas flags `pcp.*` da tabela `Parametro`:
- `pcp.checkoutModoLogin` (padrão `false`). A flag de aprovação de dispositivo foi retirada.

Somente ADMIN e SUPER_ADMIN gravam. Ligar a flag não encerra sessões nem altera etapas.

## 4. Autenticação (opção A: reaproveita `Usuario`)

Rotas novas em `src/modules/checkout/login-operador.routes.ts` (prefixo `/checkout`):

| Rota | Auth | Função |
|---|---|---|
| `POST /login/operador` | pública | `{ email, senha, empresaId? }`. Valida o `Usuario` e resolve o Funcionário. Se houver mais de uma empresa e nenhuma escolhida, devolve a lista das empresas da conta. |
| `POST /login/operador/trocar-senha` | token | Troca a senha e marca `senhaAlterada = true`. Obrigatória no primeiro login. |
| `GET /login/operador/me` | token | Funcionário, perfil, máquinas e ações liberadas. |
| `DELETE /login/operador` | token | Logout com log. |

Não há rota pública que liste empresas.

**Login:** `bcrypt.compareSync` contra `Usuario.senha`, mesma lib do `pre-login`. Busca
`Funcionario` por `{ usuarioId, empresaId }` com `UsuarioEmpresa` correspondente. Usuário
inexistente e senha errada respondem igual. Tentativas, bloqueio temporário e
`SecurityAuditLog` seguem `pin-operador.service.ts`. Exige funcionário ativo, perfil ativo
e a flag `pcp.checkoutModoLogin` ligada.

**Token:** JWT com `scope: 'CHECKOUT_LOGIN'`, `empresaId`, `funcionarioId`,
`perfilOperacionalId`, expiração de 12h. Se `senhaAlterada = false`, o token sai com
`trocaSenhaPendente: true` e o middleware só aceita a rota de troca de senha. O escopo
próprio impede o uso do token nas rotas do ERP.

**Middleware `checkoutAuth` (extensão aditiva):**
```
se scope == CHECKOUT_OPERADOR  -> caminho atual, inalterado
se scope == CHECKOUT_LOGIN     -> valida funcionário ativo, perfil ativo, flag ligada;
                                  lê header x-centro-id, valida contra as máquinas do perfil
                                  (senão 403); monta request.checkoutUser com
                                  { empresaId, centroProducaoId, funcionarioId, perfilId,
                                    dispositivoId, modo: 'LOGIN' }
```
`autenticadaPorUsuarioId` não é preenchido no Modo Login; os pontos que o usam como
fallback de `funcionarioId` passam a usar `checkoutUser.funcionarioId` quando `modo=LOGIN`.

**Restrição de acesso ao ERP:** o cadastro de funcionário com e-mail e senha cria
`UsuarioEmpresa.modulos = '*'` quando não há centro de distribuição. Para operadores com
perfil, os módulos do `UsuarioEmpresa` devem ser limitados. Mudança em
`funcionario.routes.ts` só com confirmação do usuário.

## 5. Operação conforme o perfil

- `GET /checkout/maquinas`: máquinas do perfil, ativas e `disponivelProgramacao = true`.
- O app escolhe a máquina e envia `x-centro-id` em toda chamada. Trocar de máquina não
  gera novo token.
- Fila, apontar, pausar, concluir, setup, RC e contador reutilizam
  `listarPainelCheckout` e os demais services com o `centroProducaoId` validado. A ordem
  (`posicaoFila → prioridade → sequência`) e os filtros de status são os mesmos.
- **Autorização por ação:** um guard `exigirAcaoDoPerfil('apontar' | 'iniciar' | ...)` lê
  as permissões do perfil e responde 403. Tipos de processo fora do perfil respondem 403 mesmo em
  chamada direta. A permissão existente `podeFinalizar` por tipo de processo continua valendo.
- No Modo Login, `funcionarioId` do corpo é **ignorado** e o servidor usa o do token. A
  `fonteApontamento` é `CHECKOUT_LOGIN`. `empresaId` gravado continua sendo o da OP/RC.
- Retomar uma etapa iniciada por outra pessoa: o histórico é preservado, o novo apontamento
  registra o novo autor.

## 6. Dispositivo

O app gera um UUID na primeira abertura (`localStorage`), e em app nativo acrescenta o id
do aparelho quando disponível. Envia `x-dispositivo-id`, `x-app-versao` e
`x-hora-aparelho`. Um hook global (`onRequest`) do Checkout faz upsert em
`DispositivoOperacional` (a cada 5 minutos por aparelho, para não pesar) e anexa
`dispositivoId` e `metaOrigem` (userAgent, IP, hora) aos apontamentos. O dispositivo nunca
bloqueia. A mesma captura vale para o Modo Terminal.

## 7. Correção do Modo Terminal (Requisito 7)

Em `checkout.routes.ts`/`checkout.service.ts`, onde chega `funcionarioId` do corpo:
verificar `funcionario.findFirst({ id, empresaId: sessão })`; se não existir, 400 sem gravar.
O contrato do corpo e o fallback ao supervisor da sessão ficam como estão.

## 8. Resolvedor de autoria

`resolverAutor(empresaId, id)`: tenta `Funcionario` (da empresa) e depois `Usuario` (com
`UsuarioEmpresa` da empresa). Usado nas telas e relatórios que exibem o nome de quem
apontou, para tratar o campo que hoje mistura os dois tipos.

## 9. Telas

**ERP (`VisioFab.Wms.Front`):**
- PCP → Cadastros → **Perfis Operacionais**: lista e formulário (setor, usa coletor,
  tipos de processo, máquinas, ações).
- **Funcionários**: seleção do perfil, login do operador, senha temporária e redefinição.
- **Usuários**: campo para ligar ao Funcionário.
- PCP → Configuração: chave do Modo Login.
- PCP → **Dispositivos**: lista, renomear, últimos apontamentos por aparelho.

**Checkout (`VisioFab.Checkout`):** a tela inicial oferece "Terminal do supervisor" (atual) e "Entrar como operador". No login do operador: e-mail e senha, troca de senha obrigatória quando temporária, seleção de máquina entre as do perfil e o painel atual da fila.

## 10. Segurança e isolamento

- Toda query nova filtra `empresaId` explícito. Perfil, máquinas, tipos de processo,
  funcionário e dispositivo são conferidos contra a empresa do token.
- Nenhuma rota pública expõe dados de empresa (a lista pública foi descartada com a opção A).
- Senha somente em hash; nunca em log. Mensagens de erro de login iguais para usuário e
  senha inválidos.

## 11. Testes

- Unitários: login (sucesso, falha, bloqueio, senha temporária), guard de perfil,
  resolvedor de autoria, validação do `funcionarioId` no Modo Terminal.
- Isolamento: acesso cruzado entre duas empresas em cada rota nova.
- Não regressão: com a flag desligada, as rotas atuais do Checkout respondem com o mesmo
  formato; testes existentes (PIN, contador, RC, base de contagem, tempo trabalhável)
  continuam verdes.
- Migração: `migrate-prod.ts` executado 2x sem erro em banco local.

## 12. Correções e decisões (16/12/2026)

- **Vínculo Usuário-Funcionário:** já existe em `Funcionario.usuarioId` (único). Não criamos `Usuario.funcionarioId`.
- **Credencial:** decidido reaproveitar o `Usuario` (opção A). O coletor já entra por `POST /auth/login` e o `Usuario` já tem `senhaAlterada` (troca no primeiro login).
- **Risco existente:** em `funcionario.routes.ts`, sem centro de distribuição, o usuário criado recebe `UsuarioEmpresa.modulos = '*'` (todos os módulos do ERP). Precisa ser restringido para operadores, com confirmação do usuário.
