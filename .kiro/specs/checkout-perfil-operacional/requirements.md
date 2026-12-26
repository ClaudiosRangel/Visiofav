# Requisitos — Checkout com Perfil Operacional (login individual do operador)

## Introdução

Hoje o Checkout de Apontamentos (`VisioFab.Checkout`) opera no **Modo Terminal**:
um Supervisor/Admin autentica o terminal (e-mail + senha), escolhe a máquina
(Centro de Produção) e cria uma `SessaoTerminal` de 12h; os operadores só digitam
um PIN de 6 dígitos para se identificar.

Este spec cria um **segundo modo de operação**, o **Modo Login**, configurado por
empresa em PCP → Configuração. Nele, o operador entra com o próprio login e senha,
e tudo o que ele vê e pode fazer vem de um **Perfil Operacional** cadastrado e
ligado ao seu cadastro de Funcionário. O mesmo mecanismo servirá ao app PCP e,
futuramente, ao app WMS (coletor).

### Decisões já tomadas com o usuário

1. O operador normalmente NÃO usa o ERP (Vizor); usa o Checkout ou o coletor. O vínculo
   entre `Usuario` e `Funcionario` já existe em `Funcionario.usuarioId` (campo único).
2. O operador vê TODAS as máquinas marcadas no perfil dele (não há terminal fixo).
3. O modo é escolhido por configuração da empresa (flag dedicada).
4. O Perfil terá setor PCP e WMS desde já; as funcionalidades do WMS serão definidas
   depois. A estrutura precisa crescer sem mudar o schema a cada novo detalhe.
5. Mesmo app (`VisioFab.Checkout`); a autenticação muda conforme a configuração.
6. O perfil é seguido rigorosamente: o que o operador enxerga é o que o perfil
   permite. Acrescentar ou remover trabalho de outras máquinas é feito no perfil.
7. Todo apontamento do Modo Login registra o funcionário logado, com log completo.
8. NADA do que funciona hoje pode quebrar, e nenhum apontamento já feito ou em
   andamento pode ser alterado.
9. É preciso saber de qual aparelho (tablet, coletor, etc.) partiu cada apontamento.

### Achados da investigação em produção (Carton Wega, só leitura, 16/12/2026)

- A Wega tem 0 funcionários cadastrados; 1.778 apontamentos existentes, todos
  `MANUAL_OPERADOR`.
- `apontamento_etapa.funcionario_id` não tem FK e guarda dois tipos de id: de
  `Funcionario` (1.464 apontamentos) e de `Usuario` (supervisores logados no
  painel, ou o supervisor que autenticou o terminal).
- 1.464 apontamentos da Wega apontam para um Funcionário da empresa VisioFab
  Logística. A causa não foi determinada: o app Checkout não envia `funcionarioId`
  nos apontamentos, e a busca por PIN já filtra por empresa. O registro de dispositivo
  (Requisito 8) vai permitir rastrear casos assim daqui para frente.
- 52 etapas abertas na Wega (14 EM_ANDAMENTO, 38 PAUSADA), todas com
  `funcionario_id` preenchido.
- `sessao_terminal` não registra nenhum dado do aparelho.
- O coletor (`VisioFab.App`) já entra por `POST /auth/login` com e-mail e senha, e o
  `Usuario` já tem `senhaAlterada` (troca de senha no primeiro login).

## Glossário

- **Modo Terminal**: modo atual (supervisor autentica terminal + PIN do operador).
- **Modo Login**: novo modo (operador entra com login e senha; perfil define o acesso).
- **Perfil Operacional**: cadastro de permissões e escopo de trabalho por setor.
- **Dispositivo**: aparelho (tablet, coletor, celular, desktop) que dispara apontamentos.
- **Fonte de apontamento**: valor de `ApontamentoEtapa.fonteApontamento`.

## Requisitos

### Requisito 1 — Configuração do modo de operação

**História:** Como administrador, quero escolher por empresa se o Checkout opera em
Modo Terminal ou em Modo Login, para migrar sem afetar quem opera hoje.

Critérios de aceitação:
1. Existe a flag `pcp.checkoutModoLogin` na tabela `Parametro` da empresa, lida e
   gravada pelas rotas de `configuracao-pcp.routes.ts`, com valor padrão
   `false` (Modo Terminal). Ela é uma flag dedicada, sem reutilizar flags existentes.
2. Com a flag desligada, o comportamento de todas as rotas e telas do Checkout e do
   painel de Programação é idêntico ao atual.
3. Somente ADMIN e SUPER_ADMIN alteram a flag.
4. O app Checkout oferece as duas formas de entrada (terminal do supervisor e login do
   operador); o servidor só aceita o login do operador quando a flag da empresa está ligada.
5. Alterar a flag não encerra sessões já abertas nem altera etapas em andamento.

### Requisito 2 — Cadastro de Perfil Operacional

**História:** Como administrador, quero cadastrar perfis que definem setor, escopo e
permissões, para controlar o que cada operador vê e faz.

Critérios de aceitação:
1. Existe o cadastro `PerfilOperacional` por empresa: nome, descrição, status
   (ativo/inativo), setor (`PCP` ou `WMS`) e indicador "usa coletor".
2. Nome é único por empresa. Todo acesso filtra por `empresaId` explícito.
3. Para o setor PCP o perfil define: tipos de processo permitidos, máquinas
   (Centros de Produção) permitidas e permissões de ação (iniciar, pausar, apontar,
   concluir, finalizar), reaproveitando o modelo de `permissoes-pcp.routes.ts`.
4. Para o setor WMS o cadastro existe e grava os campos básicos; as funcionalidades
   do WMS ficam em uma estrutura extensível, vazia nesta entrega.
5. Os detalhes específicos de cada setor ficam em um campo JSON versionado
   (`configuracao` + `versaoConfiguracao`), para acrescentar parâmetros sem alterar
   o schema.
6. Máquinas e tipos de processo do perfil são relações explícitas ao Centro de
   Produção e ao Tipo de Processo, validadas contra a empresa do perfil.
7. Perfil inativo ou com máquinas inativas não concede acesso a elas.
8. Existe tela de cadastro (listar, criar, editar, inativar) no ERP.
9. Um perfil em uso por funcionários não pode ser excluído; só inativado.

### Requisito 3 — Vínculo entre Perfil, Funcionário e Usuário

**História:** Como administrador, quero ligar um perfil ao funcionário e, quando
aplicável, ao usuário do Vizor.

Critérios de aceitação:
1. `Funcionario` ganha `perfilOperacionalId`, nullable. Funcionários existentes
   continuam sem perfil e sem alteração de comportamento.
2. O vínculo com o usuário do Vizor é o `Funcionario.usuarioId` já existente. Não se cria
   campo novo em `Usuario`.
3. Um funcionário só pode ser ligado a um perfil da mesma empresa.
4. Alterar o perfil de um funcionário vale para os próximos acessos e não altera
   apontamentos já gravados.

### Requisito 4 — Login do operador (reaproveita o `Usuario` existente)

**História:** Como operador, quero entrar com meu usuário e senha em qualquer aparelho
(celular, tablet, coletor ou computador), sem depender do supervisor.

Decisão (16/12/2026, opção A): a credencial é o `Usuario` já existente (e-mail e senha),
ligado ao Funcionário por `Funcionario.usuarioId`. É o mesmo login que o coletor
(`VisioFab.App`, `POST /auth/login`) já usa. Não há senha nova no Funcionário.

Critérios de aceitação:
1. Quem cadastra o funcionário informa e-mail e **senha temporária**, como o cadastro de
   funcionário já faz hoje. A senha é guardada somente como hash (bcrypt).
2. A senha é temporária enquanto `Usuario.senhaAlterada = false`. No primeiro login o
   operador é obrigado a definir uma nova senha antes de usar o Checkout. Depois pode
   trocá-la quando quiser. O administrador pode redefinir, e a senha volta a ser temporária.
3. A empresa vem da própria conta: o login resolve o Funcionário por `usuarioId` e
   `empresaId` e só aceita empresas em que o usuário tem acesso (`UsuarioEmpresa`). Se o
   operador tiver funcionário em mais de uma empresa, escolhe entre as dele depois de
   autenticar. Não existe lista pública de empresas.
4. A credencial só é aceita se o funcionário estiver ativo, tiver perfil ativo e a flag
   `pcp.checkoutModoLogin` da empresa estiver ligada.
5. Após o login, o servidor emite um token de sessão do Checkout que carrega `empresaId`,
   `funcionarioId` e `perfilOperacionalId`, com expiração de 12 horas. Esse token só vale
   para o Checkout e não dá acesso às rotas do ERP.
6. Senha: mínimo de 6 caracteres. Há limite de tentativas e bloqueio temporário, com
   registro em `SecurityAuditLog`, no mesmo padrão do PIN.
7. A mensagem de erro de login não revela se o usuário existe.
8. O PIN do Modo Terminal continua funcionando sem alterações.
9. O login não depende do aparelho: qualquer dispositivo com usuário e senha corretos entra.
10. Usuários de operador não podem herdar acesso amplo ao ERP. Hoje o cadastro de
    funcionário sem centro de distribuição cria `UsuarioEmpresa.modulos = '*'`. Para
    funcionário com perfil operacional, o acesso deve ficar restrito aos módulos do perfil.
    A alteração no cadastro de funcionário só será feita após confirmação do usuário.

### Requisito 5 — Operação conforme o perfil

**História:** Como operador, quero ver somente as máquinas e ações do meu perfil e
trabalhar na mesma sequência da Programação.

Critérios de aceitação:
1. Após o login, o operador vê a lista das máquinas liberadas pelo perfil e escolhe
   em qual trabalhar; pode trocar de máquina entre as liberadas.
2. A fila de cada máquina é exatamente a do painel de Programação, na mesma regra
   (`posicaoFila`, prioridade, sequência; OPs `PROGRAMADA`, `LIBERADA`,
   `EM_PRODUCAO`; centros ativos e disponíveis para programação).
3. Máquinas, tipos de processo ou ações fora do perfil são recusados pelo servidor
   com 403, mesmo que o cliente envie a requisição direta.
4. As ações (iniciar, pausar, apontar, concluir, setup, RC, contador, código de
   parada) reutilizam os serviços existentes, sem duplicar regra de negócio. As
   regras de base de contagem, contador de máquina, pausa de fim de turno e
   permissão por tipo de processo permanecem as mesmas.
5. Acrescentar ou remover máquinas do operador é feito somente editando o perfil,
   e vale no próximo acesso ou renovação do token.
6. Um funcionário sem perfil, com perfil inativo ou sem máquinas liberadas vê uma
   mensagem clara e não opera.

### Requisito 6 — Autoria do apontamento e auditoria

**História:** Como gestor, quero saber exatamente quem apontou cada coisa e de
onde.

Critérios de aceitação:
1. No Modo Login, o `funcionarioId` gravado vem do token validado pelo servidor.
   O corpo da requisição não pode informar nem sobrescrever o operador.
2. Os apontamentos do Modo Login usam `fonteApontamento = 'CHECKOUT_LOGIN'`,
   distinguindo-os do histórico (`MANUAL_OPERADOR`).
3. Cada ação (login, logout, iniciar, pausar, apontar, concluir, falha de acesso)
   gera log com funcionário, empresa, perfil, dispositivo, IP e horário.
4. `empresaId` gravado é sempre o da entidade real (OP/RC), nunca o do login.
5. Quando a etapa foi iniciada por outra pessoa, o histórico de apontamentos
   anteriores é preservado; o novo apontamento registra o novo autor.

### Requisito 7 — Correção de integridade no Modo Terminal

**História:** Como gestor, quero que o funcionário informado no Modo Terminal seja
validado, para impedir autoria incorreta ou forjada.

Critérios de aceitação:
1. Nas rotas do Checkout em Modo Terminal que recebem `funcionarioId`, o servidor
   verifica que o id pertence à `empresaId` da sessão (Funcionário da empresa ou Usuário com
   acesso à empresa, pois o campo hoje guarda os dois). Caso contrário responde 400 sem gravar.
2. O contrato do corpo das requisições não muda; clientes atuais continuam
   funcionando. O fallback atual ao usuário que autenticou o terminal permanece.
3. Nenhum dado histórico é alterado, corrigido ou migrado por esta mudança.
4. Há teste cobrindo: funcionário da mesma empresa (aceito) e de outra empresa
   (recusado).

### Requisito 8 — Registro do dispositivo (rastreabilidade, sem bloqueio)

**História:** Como gestor, quero saber de qual aparelho partiu cada apontamento, sem
que isso impeça o operador de trabalhar.

Critérios de aceitação:
1. O app gera um identificador único na primeira abertura, guarda-o localmente e o
   envia em toda requisição. Em app nativo ou coletor, envia também o identificador
   do aparelho quando exposto (por exemplo, serial ou ANDROID_ID).
2. O servidor cria ou atualiza automaticamente um registro em
   `DispositivoOperacional` (por empresa): identificador, tipo estimado (tablet,
   coletor, celular, desktop), nome opcional, última atividade e versão do app.
3. O dispositivo NUNCA bloqueia o login nem o apontamento. Não há aprovação.
4. Cada apontamento e cada log gravam `dispositivoId` (nulo no histórico) e
   metadados: `userAgent`, IP, versão do app e horário informado pelo aparelho
   (para detectar relógio incorreto).
5. Existe tela no ERP para listar dispositivos, renomear e ver os últimos
   apontamentos de cada um.
6. O Modo Terminal também registra o dispositivo.
7. Limitação aceita: em navegador o identificador é local e pode se perder se o
   usuário limpar os dados do site. Nesse caso é criado um novo registro e o
   administrador pode juntar os dois.

### Requisito 9 — Não regressão e dados existentes

**História:** Como cliente em produção, preciso que o que opera hoje continue igual.

Critérios de aceitação:
1. Todas as alterações de schema são aditivas e nullable (novas tabelas e colunas),
   sem renomear, remover ou converter coluna existente.
2. `schema.prisma` e `prisma/migrate-prod.ts` mudam no mesmo commit, com SQL
   idempotente, e o script roda duas vezes sem erro em banco local.
3. Nenhum apontamento, etapa em andamento, sessão de terminal ou PIN existente é
   alterado. Não há backfill de `funcionario_id`.
4. Para exibição, um resolvedor único converte o `funcionarioId` em nome, tentando
   `Funcionario` e depois `Usuario`, filtrando por empresa, pois o campo hoje
   mistura os dois tipos.
5. Os testes existentes do Checkout (PIN, contador, RC, base de contagem,
   tempo trabalhável) continuam passando.
6. Com a flag `pcp.checkoutModoLogin` desligada, um teste automatizado confirma que
   as respostas das rotas atuais do Checkout não mudam de formato.

### Requisito 10 — Isolamento multi-tenant

**História:** Como responsável pelo sistema, não posso permitir vazamento entre
empresas.

Critérios de aceitação:
1. Toda consulta e gravação nova filtra por `empresaId` explícito (não depende só de
   `prismaScoped`, que não isola SUPER_ADMIN).
2. Perfil, funcionário, máquinas, tipos de processo e dispositivo informados são
   validados contra a empresa do token.
3. Entidades filhas sem `empresaId` próprio são filtradas pela relação com a
   entidade pai.
4. Testes cobrem acesso cruzado entre duas empresas em cada rota nova.

## Fora do escopo desta entrega

- Funcionalidades do WMS no perfil e o app do coletor WMS (só a estrutura do perfil).
- Atribuição de OPs a operadores específicos (o escopo vem somente do perfil).
- Correção ou migração do histórico de `funcionario_id`.
- Login do operador com biometria ou crachá.
- Aprovação ou bloqueio de dispositivos.

## Decisões fechadas com o usuário (16/12/2026)

1. Credencial: reaproveitar o `Usuario` existente (opção A). Quem cadastra o funcionário
   define o e-mail e a senha temporária; a troca no primeiro login usa `senhaAlterada`.
2. Token do operador expira em 12 horas.
3. Senha com mínimo de 6 caracteres e troca opcional depois do primeiro login.
4. Dispositivo só registra de onde veio o apontamento. Qualquer aparelho entra com
   usuário e senha corretos.
5. A empresa vem da conta do operador; a lista pública de empresas foi descartada.

## Ponto em aberto

Nenhum.
