# Homologação: Checkout em Modo Login (perfil operacional e dispositivos)

Roteiro para validar o Modo Login numa **empresa de teste** antes de ligar na Carton Wega.
Spec: `.kiro/specs/checkout-perfil-operacional/`. Contexto técnico: `pcp-modulo.md`, seção 21.

**Regra de segurança:** nenhum passo abaixo exige mexer na Carton Wega. Use a empresa de teste (sugestão:
VisioFab Demo). Enquanto a flag estiver desligada, o Checkout se comporta exatamente como hoje.

## 0. Antes de começar

| Item | Como conferir |
|---|---|
| Backend no ar com a versão nova | `GET /api/pcp/dispositivos` responde `200` com a empresa de teste selecionada |
| ERP (Vercel) e app Checkout no ar | as telas "Perfis Operacionais", "Operadores do Checkout" e "Dispositivos" aparecem em PCP > Cadastros |
| Você é ADMIN | só ADMIN/SUPER_ADMIN grava perfil, login e a flag |
| Um tablet ou celular com o app Checkout aberto | pode ser o navegador do computador para a primeira rodada |

**Ordem de deploy (já combinada):** backend (o `migrate-prod.ts` cria as tabelas no start) → ERP → app Checkout → só então ligar a flag.

### 0.1 Conferir a migração (somente leitura)

```sql
SELECT table_name FROM information_schema.tables
WHERE table_name IN ('perfil_operacional','perfil_operacional_maquina','perfil_operacional_tipo_processo',
                     'dispositivo_operacional','log_operador_checkout');           -- esperado: 5 linhas

SELECT table_name, column_name FROM information_schema.columns
WHERE (table_name = 'funcionario' AND column_name = 'perfil_operacional_id')
   OR (table_name = 'apontamento_etapa' AND column_name IN ('dispositivo_id','meta_origem'));  -- esperado: 3 linhas
```

## 1. Preparar a empresa de teste

1. **PCP > Configuração**, bloco "Checkout de Apontamento": ligue **Login individual do operador no Checkout**.
2. **PCP > Cadastros > Perfis Operacionais > Novo Perfil**:
   - Nome: `Teste Cortadeira`; Setor: **PCP**.
   - Marque **uma** máquina (a que tem OP na fila da programação) e deixe os tipos de processo vazios.
   - Ações: deixe iniciar, pausar, apontar e concluir ligadas; **finalizar desligada**.
3. Crie um segundo perfil `Teste Só Pausa` com **apontar desligado** (usado nos testes negativos).
4. **PCP > Cadastros > Operadores do Checkout**:
   - Escolha um funcionário de teste e o perfil `Teste Cortadeira`.
   - Clique na chave, informe um e-mail de teste e **copie a senha temporária mostrada** (ela aparece uma única vez).
   - A coluna "Situação da senha" deve mostrar **Temporária**.

> Esperado: o funcionário sem perfil não tem o botão de login habilitado ("Escolha o perfil antes").

## 2. Fluxo feliz do operador (no tablet)

| # | Passo | Esperado |
|---|---|---|
| 1 | Abrir o app Checkout e tocar em **Sou operador: entrar com meu usuário** | abre `/login-operador` |
| 2 | Entrar com o e-mail e a senha temporária | vai para **Defina sua senha** |
| 3 | Tentar senha nova com 5 caracteres | erro: mínimo de 6 |
| 4 | Informar nova senha válida e confirmar | vai para **Escolha a máquina** |
| 5 | Ver a lista de máquinas | **só** as máquinas do perfil. Uma máquina única entra direto no painel |
| 6 | Escolher a máquina | abre a fila, igual à Programação: mesma ordem, mesmas OPs |
| 7 | No topo, conferir máquina e operador | aparecem a máquina escolhida e o nome do operador; **não** aparece "Identificar-se" |
| 8 | Iniciar uma etapa | status passa a Em andamento |
| 9 | Apontar produção | aceita; o total da etapa sobe |
| 10 | Pausar com motivo e código de parada | etapa Pausada |
| 11 | Retomar e concluir | etapa Concluída |
| 12 | Tocar em **Trocar máquina** | volta à lista de máquinas do perfil |
| 13 | Tocar em **Encerrar sessão** | volta ao login do operador; o token antigo não funciona mais no app |

## 3. Conferir o que foi gravado (somente leitura)

Troque `<EMPRESA>` e `<ETAPA>` pelos ids de teste.

```sql
-- Os apontamentos do teste: autor, fonte, aparelho e relógio
SELECT a.data_hora, a.tipo, a.funcionario_id, a.fonte_apontamento, a.dispositivo_id,
       a.meta_origem->>'ip' AS ip, a.meta_origem->>'versaoApp' AS versao,
       a.meta_origem->>'desvioRelogioSegundos' AS desvio_relogio_s
FROM apontamento_etapa a
WHERE a.empresa_id = '<EMPRESA>' AND a.etapa_ordem_producao_id = '<ETAPA>'
ORDER BY a.data_hora;
```

Esperado em **todos** os apontamentos do operador:
- `funcionario_id` = o **Funcionário** de teste (não o id do supervisor);
- `fonte_apontamento` = `CHECKOUT_LOGIN`;
- `dispositivo_id` preenchido;
- `desvio_relogio_s` perto de zero (se passar de 300, o relógio do aparelho está errado).

```sql
-- Login e logout registrados
SELECT criado_em, acao, funcionario_id, dispositivo_id, ip
FROM log_operador_checkout WHERE empresa_id = '<EMPRESA>' ORDER BY criado_em DESC LIMIT 20;
-- esperado: LOGIN, SENHA_ALTERADA e LOGOUT
```

Na tela **PCP > Cadastros > Dispositivos**: o aparelho aparece com o tipo certo (tablet, celular ou computador),
o total de apontamentos e o último acesso. Renomeie para "Tablet Teste". Em **Ver apontamentos**, o autor aparece com o nome.

## 4. Testes negativos (devem ser bloqueados)

| # | Teste | Esperado |
|---|---|---|
| N1 | Entrar com senha errada | mensagem "Usuário ou senha inválidos" **e a mesma mensagem** para um e-mail que não existe |
| N2 | Errar a senha 5 vezes seguidas | na 6ª tentativa: "Muitas tentativas. Tente novamente em N minuto(s)" (libera em 15 min) |
| N3 | Trocar o perfil do operador para `Teste Só Pausa` e tentar apontar | **403** "Seu perfil não permite a ação apontar", **sem** precisar sair e entrar |
| N4 | Tirar a máquina do perfil e atualizar o painel | **403** "Esta máquina não está liberada para o seu perfil" |
| N5 | Inativar o funcionário e atualizar o painel | **403** imediato |
| N6 | Desligar a flag em Configuração PCP e atualizar o painel | **403** imediato; o terminal do supervisor continua funcionando |
| N7 | Abrir o ERP usando o token do operador (copiar o `Authorization` de uma chamada do Checkout para `/api/pcp/configuracao`) | **403** "token do Checkout não é válido para rotas do ERP" |
| N8 | Chamar `/api/checkout/sessao` com o token do operador | **403** "Disponível apenas no modo terminal" |
| N9 | Usuário de um supervisor ou admin em "Criar login" | a tela de Operadores recusa (**409**) e nada é alterado no usuário |
| N10 | Criar login com e-mail que já pertence a outro usuário | **409** "Este e-mail já pertence a outro usuário" |

Depois dos testes N3 a N6, **restaure** o perfil, a máquina, o funcionário e a flag.

## 5. O terminal não pode ter mudado (regressão)

Com a flag **ligada ou desligada**:

1. Em `/login-terminal`, entre como supervisor, escolha empresa e máquina, e identifique um operador pelo **PIN**.
2. Inicie e apontue uma etapa pela fila do terminal.
3. Confira no SQL do passo 3: `fonte_apontamento = 'MANUAL_OPERADOR'` e `dispositivo_id` preenchido (o terminal também registra o aparelho).
4. Com a flag **desligada**, tente `POST /api/checkout/login/operador` com um operador válido: deve responder **403** "Seu acesso ao Checkout não está habilitado".
5. O painel de Programação do ERP (iniciar, pausar, apontar) continua funcionando e continua gravando `MANUAL_OPERADOR`.

## 6. Voltar atrás (rollback)

- **Desligar a flag** em PCP > Configuração: o login do operador deixa de valer na hora. Não há nada a desfazer no banco; as tabelas e colunas novas são aditivas e nenhum dado antigo foi alterado.
- O terminal do supervisor nunca foi desligado.
- Apontamentos feitos em Modo Login ficam como histórico (`CHECKOUT_LOGIN`); não precisam ser apagados.

## 7. Critério de aceite para ligar na Carton Wega

Todos os itens abaixo marcados:

- [ ] Fluxo feliz (passos 1 a 13) sem erro, em ao menos um tablet real.
- [ ] Passo 3: autor, fonte, aparelho e relógio corretos.
- [ ] Negativos N1 a N10 bloqueados como descrito.
- [ ] Regressão do terminal (seção 5) sem diferença.
- [ ] Fila do operador idêntica à da Programação (mesma ordem e mesmas OPs).

## 8. Para a Carton Wega (depois de aprovado)

1. Hoje a Wega tem **0 funcionários** cadastrados. Cadastre os operadores primeiro (Configurador > Funcionários).
2. Crie os perfis reais (ex.: Cortadeira, Impressão, Acabamento, Colagem), marcando máquinas e tipos de processo.
3. Em **Operadores do Checkout**, ligue cada funcionário ao perfil e crie o login com senha temporária; entregue a senha pessoalmente.
4. Ligue a flag **só depois**, de preferência no início de um turno, e deixe o supervisor acompanhando o primeiro dia.
5. Mantenha o terminal do supervisor disponível como plano B.
6. Observação: há 52 etapas abertas na Wega (14 em andamento e 38 pausadas). Elas **não** são alteradas por esta mudança.

## Pontos conhecidos (não bloqueiam)

- Juntar dois registros do mesmo aparelho (quem limpa os dados do navegador gera um aparelho novo) ainda não existe.
- A origem do aparelho não é gravada nos fluxos de supervisor (apontamento retroativo, cancelamento e encerramento sem início pelo Gantt).
- O `PUT /api/funcionarios/:id` antigo, quando recebe `email`, faz upsert global por e-mail e pode trocar a senha de outro usuário. Por isso o login do operador é criado pela tela "Operadores do Checkout", não pelo cadastro antigo de funcionário.
