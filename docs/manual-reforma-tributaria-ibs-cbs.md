# Reforma Tributária no Vizor (IBS e CBS) — manual rápido

Para quem cuida do fiscal. Leitura de 5 minutos.

## O que muda e quando

- **2026 (ano de teste):** IBS e CBS aparecem só para conferência. Nada é pago.
- **2027 em diante:** a CBS passa a valer de verdade. O crédito de uma compra só pode ser usado depois que o fornecedor pagar o imposto dele.

## Passo 1 — Configurar a empresa (uma vez só)

Menu **Configurador → Empresa → aba Fiscal**.

1. Em **Enquadramento**, confirme o regime da empresa (ex.: Lucro Real). Clique em **Salvar** dessa seção.
2. Em **Credencial da Receita Federal**, preencha o Client ID e o Client Secret (veja o Passo 2). Clique em **Gravar credencial** e depois em **Testar conexão**. Tem que aparecer "Conexão com a Receita OK".

## Passo 2 — Gerar a credencial na Receita (uma vez só)

Quem faz: alguém com o certificado digital da empresa (matriz).

1. Entre em **https://servicos.receitafederal.gov.br** (ou **https://consumo.tributos.gov.br**) com o certificado da empresa.
2. Procure o serviço **"Gerar Credencial de Acesso"**.
3. Gere a credencial. A Receita mostra o **Client ID** e o **Client Secret**.
4. Copie os dois e cole no Vizor (Passo 1, item 2).

O Client Secret aparece uma vez só na Receita. Guarde em lugar seguro e não mande em grupo de WhatsApp.
Se já existia credencial antiga, a Receita pede para cancelar e gerar uma nova.

## Passo 3 — Créditos das compras (todo mês)

Menu **Fiscal → Obrigações → Créditos IBS/CBS**.

- Escolha a competência (ex.: 2027-01). O Vizor lê sozinho as notas de compra já importadas ou baixadas da SEFAZ.
- **"Sem direito"**: use para item de uso ou consumo pessoal. Informe o motivo.
- Aba **"Aguardando pagamento do fornecedor"**: quando o fornecedor tiver pago o imposto, clique em **Liberar**, escolha como foi pago e a data. O crédito entra no mês dessa data.

## Passo 4 — Buscar a apuração da Receita e conferir (todo mês)

Menu **Fiscal → Obrigações → Apuração IBS/CBS → aba "Conferência com a Receita (CBS)"**.

1. Clique em **Solicitar à Receita**.
2. Aguarde. A Receita leva de alguns minutos até 4 horas.
3. Clique em **Buscar resultado**. Quando estiver pronto, o Vizor importa sozinho.
4. Veja cada nota:
   - **Confere** — o Vizor e a Receita batem.
   - **Diverge** — o valor é diferente. Confira a nota.
   - **Só na Receita** — a Receita tem uma nota que o Vizor não tem.
   - **Só no Vizor** — o Vizor tem uma nota que a Receita ainda não tem.

A Receita aceita no máximo **4 pedidos por dia**. Não clique em "Solicitar" várias vezes; use "Buscar resultado".
Sem credencial, dá para baixar o arquivo no portal da Receita e usar **Importar arquivo manualmente**.

## Passo 5 — Fechar o mês

Na aba **Apuração** da mesma tela:

- O Vizor mostra o **valor a pagar** ou o **saldo a recuperar**, separado para IBS e para CBS.
- Clique em **Fechar competência**. O saldo a recuperar passa para o mês seguinte.
- Para pedir ressarcimento, informe o valor e o enquadramento no momento do fechamento.
- Para corrigir algo depois, use **Reabrir**. Só dá para reabrir o último mês fechado.

## Passo 6 — Orçamento com IBS/CBS

Menu **Configurador → Empresa → aba Fiscal**, quadro **"Aplicar a Reforma Tributária no orçamento gráfico"**.

1. Ligue a opção e escolha o **ano de referência** (ex.: 2027).
2. Deixe ligados "Tirar PIS/Cofins do custo de venda" e "Abater o crédito de IBS/CBS dos materiais".
3. Clique em **Salvar configuração tributária**. Todos os orçamentos em aberto (Rascunho e Enviado) são refeitos na hora.

No orçamento, aba **Fechamento**, aparece o quadro **Reforma Tributária**: valor sem IBS/CBS, CBS, IBS, crédito dos materiais e o **total com IBS/CBS**, por item e por tiragem. Ao aprovar, o pedido recebe o valor sem IBS/CBS e a nota soma o tributo por fora. Em 2026 o quadro é só informativo.

## Passo 7 — Antes de emitir notas

- Menu **Fiscal → Obrigações → Diagnóstico do cadastro**: lista clientes e produtos com o que falta (IBGE, CEP, NCM, IE…). Corrija os vermelhos; os amarelos são avisos.
- No **pedido de venda**, aba Observações: informe **volumes** (quantidade, espécie, pesos) e **vencimentos** (ex.: 28/35/42). Sem vencimentos, vale o prazo do orçamento ou 30 dias por parcela.

## Passo 8 — Saldo de PIS/Cofins de 2026 (uma vez, em janeiro de 2027)

Na **Apuração IBS/CBS**, quadro **"Saldo credor de PIS/Cofins até 2026"** → **Informar saldo**: digite o saldo registrado na EFD-Contribuições de dezembro/2026. Ao fechar cada mês de 2027 em diante, o campo **"Pagar CBS com saldo de PIS/Cofins"** usa esse saldo para abater a CBS a pagar (não abate o IBS). O Vizor controla quanto já foi usado.

## Passo 9 — Nota de crédito ou de débito de IBS/CBS

Menu **Fiscal → NF-e**, na nota autorizada, botão **Crédito/Débito IBS/CBS**:

- **Nota de crédito** (reduz o imposto): ex.: desconto dado depois (04 — Redução de valores), cliente recusou a mercadoria (03 ou 06).
- **Nota de débito** (aumenta o imposto): ex.: multa e juros cobrados do cliente (04), perda em estoque (07).
- Informe o percentual da nota original, o CST e a classificação tributária (confirme com a contabilidade), clique em **Ver prévia** e depois **Emitir**.

A nota sai só com IBS/CBS e entra sozinha na apuração do mês (crédito reduz o débito; débito aumenta).

## Dúvidas comuns

- **"Receita recusou a credencial"**: gere uma credencial nova no Passo 2 e grave de novo.
- **"Limite de 4 consultas por dia"**: espere o dia seguinte.
- **Não aparece nota de compra**: importe o XML da nota ou baixe pelas Notas do Fornecedor (DF-e).
- **IBS não aparece na conferência**: é normal. Por enquanto a Receita só entrega a CBS; o IBS depende do Comitê Gestor.

---

## Texto curto para o grupo de WhatsApp

> 📌 *Reforma Tributária no Vizor (IBS/CBS)*
>
> *1) Configurar (uma vez):* Configurador → Empresa → aba Fiscal → confirme o Enquadramento e cadastre a *Credencial da Receita* (Client ID e Client Secret). Clique em *Testar conexão*.
>
> *2) Gerar a credencial (uma vez):* entre em servicos.receitafederal.gov.br com o certificado da empresa → "Gerar Credencial de Acesso" → copie o Client ID e o Client Secret e cole no Vizor. ⚠️ Não mande o Secret aqui no grupo.
>
> *3) Todo mês:* Fiscal → Obrigações → *Créditos IBS/CBS* (confira as compras e libere as pagas) → *Apuração IBS/CBS* → aba Conferência → *Solicitar à Receita* → depois *Buscar resultado* → confira → *Fechar competência*.
>
> Limite da Receita: 4 pedidos por dia. Em 2026 é só teste; vale de verdade a partir de 2027.
