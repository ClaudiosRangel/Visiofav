# Análise fiscal: sistema de referência (base restaurada) × Vizor

Data: 02/12/2026. Fonte: base `CalcgrafCartonWega2026` (somente leitura) + código e schema do Vizor.
Motivo: o contador da Carton Wega apontou que o motor tributário e o cadastro fiscal de produto/cliente do
Vizor estão incompletos (CEST só por NCM, NCM como campo-chave, falta exportação, devolução de
optante do Simples), além de pedir apuração assistida da Reforma e comissão de representante no orçamento.

---

## 1. Como o sistema de referência decide a tributação

O cálculo NÃO é uma regra por NCM. São quatro fontes combinadas no momento da nota:

| Fonte | Tabela | O que define |
|---|---|---|
| **Operação (CFOP / natureza)** | `FatCfop` (78 ativos) | CST ICMS (regime normal) e CSOSN (Simples), CST IPI e `cEnqIPI`, CST PIS e COFINS, redução de base do ICMS, % de diferimento (CST 51), ICMS sobre IPI, origem padrão, cBenef (`CodBeneficioFiscal`), flags: devolução, devolução simbólica, retorno, remessa, exportação indireta, transferência, beneficiamento, referencia NF de aquisição, anula NF de devolução, crédito PIS/Cofins na entrada, gera fatura/movimenta estoque |
| **Classificação fiscal (NCM)** | `ClassFiscal` (208) | alíquota e isenção de IPI, redução de base do ICMS, CEST, ICMS sobre IPI, alíquota IBPT (nacional/importado), unidade tributável |
| **Destinatário** | `Nomes` + `NomesxClientes` | contribuinte ou não de ICMS/IPI, optante do Simples, Suframa (inscrição e desconto), alíquota de ICMS do cliente (`ICMS = -2` = automática pela UF; 1.018 clientes), incentivo/CST IPI/`cEnqIPI` do cliente |
| **Item (produto acabado)** | `EstItensEstoque` + `EstItensComplIntermAcabado` | NCM do item, isenção/alíquota de IPI do item, **origem da mercadoria**, **número FCI** e % de conteúdo importado, GTIN, unidade de faturamento e coeficiente para a unidade tributável, alíquota de crédito ICMS/IPI, RECOPI |
| Complementos | `FatSubstituicaoTributaria` (NCM × UF: MVA, alíquota ST, flag Simples), `FatBeneficiosFiscais` (cBenef RJ822377/818377/823377/801377), `FatCad` + `FatCadxCst` + `FatCadxUF` (1.458 cBenef por CST e UF), `FatCClassTrib` (176) e `FatCstCbsIbs` (19) para IBS/CBS, `FisReformaTributaria` (início 2027, base ICMS/ISS com ou sem IBS/CBS, data para zerar IPI) | |

Em resumo: **a operação manda nos CSTs; o NCM manda no IPI e no CEST; o cliente manda na alíquota de ICMS
e nos indicadores; o item manda na origem/FCI**. O NCM nunca é chave de busca da regra.

### 1.1 O que a Wega emite de verdade (notas desde 01/2025, base restaurada)

| CFOP | Uso | ICMS | IPI | PIS/COFINS |
|---|---|---|---|---|
| 5.101 | venda RJ | CST 00 20% (18% + 2% FECP) ou CST 51 (diferimento) | 9,75%, 15% ou 0 conforme NCM | 1,65 / 7,6 |
| 6.101 | venda interestadual | 12% / 7% (alíquota da UF do cliente) | idem | idem |
| 5.122 / 6.122 + 5.924 / 6.924 | venda com remessa por conta e ordem | 00 + 41 na remessa | | |
| 5.920 / 1.921 | vasilhame/sacaria (paletes) | 41 | | |
| 6.116 | venda originada de encomenda para entrega futura | 12% | | |
| 5.915 / 6.915 | remessa para conserto | 41 / 50 | | |
| 1.201 / 2.201 | **devolução de venda** (entrada) | mesma alíquota da venda (20 / 12 / 7) | mesma | mesma |
| 6.201 | devolução de compra | 12% / 4% | | |
| 3.101 | importação | CST 51 | | |
| 7.101 | **exportação**: cadastrada (CST 0 / IPI 50 / PIS-COFINS 1), mas nenhuma nota emitida | | | |

Observações dos dados (não do código):
- **Nenhum cliente com nota está marcado como optante do Simples** (`FlagOptanteSimplesNacional`
  = −1 em só 6 cadastros). A devolução de micro empresa hoje não é tratada por regra, e sim nota a nota.
- **CEST e ST vazios**: `ClassFiscal.CEST` preenchido em 0 de 208 e `FatSubstituicaoTributaria` com 0
  linhas. Embalagem de papel (capítulo 48) não está nos anexos do Convênio ICMS 142/2018 — por isso não é
  usado. O campo existe e precisa existir no Vizor.
- **Exportação**: as tabelas `DadosFiscaisExportacao` estão vazias. Confirma o que o contador disse: o
  sistema de referência não emite exportação (nem MDF-e: `MDFexDadosFiscais` vazio).
- Devolução de venda é registrada com vínculo item a item na nota original (`DadosFiscaisItensDevolucao`,
  543 linhas, com a chave da NF-e de origem) e com as mesmas alíquotas da venda.

---

## 2. Vizor hoje

| Peça | Situação |
|---|---|
| `RegraTributaria` | chave = **NCM + CFOP + UF origem + UF destino + regime**. Guarda ICMS/CST/CSOSN/redução/MVA/FCP/PIS/COFINS/IPI/ISS. Fallbacks: exato → NCM parcial → CFOP genérico → mesma operação → padrão. Resultado: 79 regras para cobrir um único cenário real. |
| `NaturezaOperacao` | só descrição + CFOP de entrada/saída + tipo. Não carrega CST, cBenef, finalidade, flags. |
| `Produto` | ncm, cfopEstadual/Interest, cst, csosn, aliquotas, origemProd, cEAN. **Falta**: CEST, EX TIPI, unidade e quantidade tributável (fator), GTIN tributável, FCI/% importado, indicador de escala relevante + CNPJ fabricante, cBenef, cClassTrib/CST IBS-CBS, tipo do item SPED, código de enquadramento IPI. |
| `Cliente` | cpfCnpj, IE, endereço, UF. **Falta**: indicador de IE (contribuinte / isento / não contribuinte), consumidor final, optante do Simples, Suframa (inscrição), país e documento estrangeiro (`idEstrangeiro`), código do país, regime/CRT, e-mail de NF-e, inscrição municipal. |
| Emissor NF-e | deriva `indIEDest` só da IE. Não monta grupo `exporta`, `idEstrangeiro`, endereço no exterior (cPais/xPais/cMun 9999999/UF EX), nem crédito do Simples na devolução. |
| Reforma | apuração IBS/CBS, créditos de entrada, conferência com a apuração assistida da CBS (Receita, API v2) e nota de ajuste já existem. **Falta** a visão "o que não foi pago": débitos com saldo devedor, por documento, depois do split payment / pagamentos. |
| Comissão | `Vendedor.comissao` (%) + `RegraComissao` (vendedor/produto/UF/faixa, `sobreRecebimento`). Sem agentes múltiplos por cliente, sem regra por margem, sem liberação na liquidação, sem conta corrente. |

---

## 3. Lacunas e o que fazer (por prioridade)

### 3.1 Motor tributário — trocar a chave
Modelo usado por ERPs maduros (Protheus TES, Sankhya, Conta Azul "regra por natureza + exceção por NCM/produto"):

1. **Regra principal = Natureza de Operação** (o "CFOP do sistema de referência"): CFOP interno/interestadual/
   exterior, CST/CSOSN ICMS, CST IPI + cEnq, CST PIS/COFINS, CST IBS/CBS + cClassTrib, finalidade
   (normal/devolução/ajuste/complementar), flags (devolução, retorno, remessa, exportação, movimenta
   estoque, gera financeiro, referencia nota, crédito na entrada), diferimento %, redução %, cBenef.
2. **Exceções opcionais**, em ordem de prioridade: produto → NCM (ou prefixo) → UF destino → perfil do
   cliente (contribuinte / não contribuinte / Simples / Suframa / exterior). Cada exceção sobrescreve só os
   campos preenchidos.
3. **Alíquota de ICMS** pela UF de origem × destino (tabela interestadual 4/7/12 + interna da UF + FCP),
   com 4% automático quando a origem do produto for importada (1, 2, 3, 8) e override no cliente — igual
   ao `ICMS = -2` do sistema de referência.
4. **IPI e CEST pelo produto**, com o NCM só como padrão de preenchimento. CEST deixa de ser só do NCM
   (o mesmo NCM pode ter CEST diferentes por descrição de produto, Convênio ICMS 142/2018).
5. As 79 regras atuais viram: ~6 naturezas (venda, venda conta e ordem + remessa, devolução de venda,
   devolução de compra, remessa/retorno, exportação) + exceções de IPI por NCM. Migração automática a
   partir das regras existentes, mantendo o resultado fiscal (testes de equivalência nota a nota).

### 3.2 Cadastro de produto (aba Fiscal)
NCM (com busca), EX TIPI, CEST (lista filtrada pelo NCM, editável), origem, FCI + % importado, unidade
tributável + fator, GTIN e GTIN tributável, escala relevante + CNPJ fabricante, IPI (alíquota/isento/cEnq),
cBenef por UF, cClassTrib/CST IBS-CBS, tipo do item SPED. Preencher em lote a partir da base de referência
(`EstItensEstoque.CodClassificacaoFiscal` + `EstItensComplIntermAcabado.origemProduto/GTIN/numeroFCI`),
casando pelo código do produto (já é o mesmo código).

### 3.3 Cadastro de cliente (aba Fiscal)
Indicador de IE (1 contribuinte, 2 isento, 9 não contribuinte), consumidor final, optante do Simples,
Suframa, alíquota de ICMS própria (vazio = automática), país + documento estrangeiro, inscrição municipal,
e-mail de NF-e. Importar da base: `Nomes.FlagOptanteSimplesNacional`, `flagNaoContribuinteICMS`,
`NomesxClientes.InscricaoSuframa/FlagSujeitoSuframa/ICMS`, casando por CNPJ (de-para já usado).

### 3.4 Exportação (novo — o sistema de referência não faz)
CFOP 7.101/7.102 (e 7.501 para comercial exportadora), ICMS CST 41, IPI 53, PIS/COFINS 08 (referência:
Tecnospeed). Destinatário estrangeiro (`idEstrangeiro`, cPais/xPais, município 9999999, UF "EX"),
`idDest = 3`, grupo `exporta` com UF e local de embarque (rejeição 355 se faltar), opcional `detExport`
(drawback). Moeda/câmbio só informativos. A NF-e vai depois para a DU-E (Portal Único).

### 3.5 Devolução de micro empresa (Simples Nacional)
- **Cliente do Simples devolvendo à Wega**: a nota do cliente deve vir com CSOSN 900 e base/ICMS da
  nota original destacados em campos próprios (SEFAZ-SP, respostas a consultas 23606/2021 e 33346/2026).
  O Vizor deve aceitar esse crédito na entrada e, quando a Wega emitir a nota de entrada própria
  (1.201/2.201, cliente sem NF-e), repetir as alíquotas da venda original pelo vínculo item a item.
- **Wega devolvendo compra a fornecedor do Simples**: ICMS da devolução = crédito aproveitado na entrada
  (`pCredSN`/`vCredICMSSN` da nota do fornecedor), CST 00/90 conforme orientação do contador.
- Nos dois casos: referência obrigatória à chave da nota original (`refNFe`), finalidade 4, quantidade
  limitada ao saldo não devolvido.

### 3.6 Apuração assistida do que não foi pago (Reforma)
Já importamos débitos e créditos da apuração assistida da CBS. Falta o painel por competência:
débito apurado − extinto por split payment − pagamento antecipado = **saldo devedor por documento**, com
total a recolher, alerta de diferença entre o que o Vizor destacou e o que a Receita apurou, e a mesma
visão para créditos não apropriados (fornecedor não pagou). IBS fica pendente até o Comitê Gestor abrir
a API.

### 3.7 Comissão de representante/vendedor no orçamento
Como o sistema de referência faz:
- **Agentes por cliente** (`NomesxClientesxComissoes`, 9.050 linhas): até 6 papéis por cliente
  (V1/V2 vendedores, P1/P2 parceiros, A agência, C coordenador), cada um com alíquota específica ou
  "conforme cadastro do agente", por linha de produto.
- **No cálculo/orçamento** (`CalculoAgentes`): % de comissão por papel (V1 média 2,9%, máx. 15%), que
  entra no CEV do preço (taxa −7 = comissões). Há regra que varia a comissão com a margem
  (`RegraComVend`: comissão 1% a 3% conforme margem, interpolada).
- **No pedido** (`Comissoes`/`ComissoesItem`, 6.194 pedidos): congela base, alíquota e agente.
- **Pagamento**: regras "Liq. Parceria" e "Liquidação Full" com base de pagamento **L = na liquidação do
  título** (comissão liberada proporcional ao recebido). O módulo de conta corrente de comissão
  (`ComissaoHeader/Movimento/Fechamento`) está vazio — a Wega não usa.

Para o Vizor:
1. Agentes do cliente (vendedor e representantes com papel e %), por linha de produto opcional.
2. No orçamento: bloco "Comissões" (já previsto na tela do orçamento) com cada agente, %, valor por
   tiragem; a soma entra no CEV (substitui o % fixo de comissão da tabela de margem quando houver agente).
3. No pedido: congelar agentes e %.
4. **Forma de pagamento configurável por agente ou regra**: no faturamento, na liquidação (proporcional
   ao recebido) ou em parcelas; base com ou sem IPI/frete; abatimentos. Gera um extrato por agente e
   período com status a pagar / pago.

---

## 3.8 Respostas encontradas na base (02/12/2026)
- **cBenef por CST** (saídas desde 2025): CST 00 → RJ822377 (~5.100 itens); CST 51 → RJ818377 (~510);
  RJ823377 uma vez (6.915 CST 50); RJ801377 sem uso. Já configurado em `fiscal.cBenefPorCst`.
- **CEST**: NCMs vendidos (4819.10/20/40/50, 4911.10, 4821.10, 4415.20, 4707.90, 4805, 4810) fora do
  Convênio 142/2018; conferir só o 4818.20.00 (6 itens).
- **Comissão**: paga na liquidação do título (regras "Liq. Parceria" e "Liquidação Full", base L).
- Sem dados na base: venda a cliente do Simples, devolução de compra a fornecedor do Simples, exportação,
  comissão com/sem IPI e na devolução.

## 3.9 Implementado (03/12/2026) — motor por natureza (fase 1)
- `NaturezaOperacao` ganhou o cenário fiscal (CFOP interno/interestadual/exterior, CSTs, alíquota interna,
  FCP, redução, PIS/COFINS, cBenef, finalidade, flags) e `ExcecaoFiscalNatureza` (condições produto / NCM /
  UF / perfil do cliente). Cálculo puro em `motor-tributario/cenario-fiscal.ts`: ICMS interestadual
  automático (4% importado, 7% Sul/Sudeste→N/NE/CO/ES, 12% demais), IPI e CEST do produto, IPI 50 com
  alíquota zero vira 53 (prática da Wega).
- Emissão: natureza de venda com o cenário ligado (`fiscal.naturezaVendaId` ou a 1ª natureza VENDA
  ligada) → a NF-e usa o cenário; sem natureza ligada, segue a regra por NCM (sem mudança).
- Produto e cliente ganharam os campos fiscais (§3.2, §3.3) e telas.
- Scripts: `preencher-fiscal-calcgraf.mjs` (IPI/origem/CEST/GTIN/FCI do produto e perfil do cliente, só
  campo vazio) e `seed-naturezas-fiscais-wega.ts` (cria as naturezas desligadas e confere a equivalência
  com as 79 regras por NCM).
- Falta: exportação no XML (grupo `exporta`, `idEstrangeiro`), devolução do Simples, painel da apuração
  assistida, comissão.

## 4. Perguntas para o contador (fechar antes de codar)
1. Venda para cliente optante do Simples: alguma diferença de CST/alíquota além do crédito na devolução?
2. Devolução de compra a fornecedor do Simples: CST 00 com o crédito do `pCredSN` ou CST 90?
3. Exportação: direta (7.101) apenas, ou também via comercial exportadora (5.501/6.501 com fim
   específico)? Drawback?
4. CEST: algum produto da Wega está nos anexos do Convênio 142/2018 (ex.: itens de papelaria)?
5. cBenef por CST: confirmar os quatro códigos RJ e em quais CFOPs cada um vale.
6. Comissão: base com ou sem IPI; paga sobre o recebido ou sobre o faturado; o que acontece com
   devolução/cancelamento.

---

## Fontes
- [CFOP 7.101 — regra tributária (Tecnospeed)](https://atendimento.tecnospeed.com.br/hc/pt-br/articles/360013412634)
- [Rejeição 355 — local de saída do país (Tecnospeed)](https://atendimento.tecnospeed.com.br/hc/pt-br/articles/360014547094)
- [NF-e que instruem a DU-E (Receita Federal)](https://www.gov.br/receitafederal/pt-br/assuntos/aduana-e-comercio-exterior/manuais/exportacao-portal-unico/elaboracao-da-due/notas-fiscais-eletronicas-que-instruem-a-du-e-possibilidades)
- [SEFAZ-SP RC 23606/2021 — devolução por optante do Simples](https://legislacao.fazenda.sp.gov.br/Paginas/RC23606_2021.aspx)
- [SEFAZ-SP RC 33346/2026 — CSOSN 900 na devolução](https://legislacao.fazenda.sp.gov.br/Paginas/RC33346_2026.aspx)
- [SEFAZ-SP RC 31038/2024 — CEST por mercadoria (Conv. 142/2018)](https://legislacao.fazenda.sp.gov.br/Paginas/RC31038_2024.aspx)
- [Regra por natureza de operação + exceções por NCM/produto (Conta Azul)](https://ajuda.contaazul.com/hc/pt-br/articles/45620424847373)
- [Operação fiscal define cClassTrib e CST IBS/CBS (Teksystem)](https://homepage.teksystem.com.br/erp/4569/)
