# Levantamento fiscal do faturamento da Carton Wega (base do Calcgraf de 30/11/2026)

Fonte: backup `cartoon/CartonWega-2026-11-30.bak` (fora do git), restaurado como `CalcgrafCartonWega2026` no SQL Server local
(`sqlcmd -S localhost -E -C -d CalcgrafCartonWega2026`). A base antiga (`CalcgrafCartonWega`) continua intacta.
Objetivo: reproduzir no Vizor a NF-e que a Wega emite hoje (spec `reforma-tributaria-ibs-cbs`, fase 2).

## Volume
| Ano | Saídas (NF) | Entradas (NF) |
|---|---|---|
| 2024 | 1.169 | 145 + 151 NF-e |
| 2025 | 2.125 | 378 + 243 NF-e |
| 2026 | 2.026 | 1.003 |

Tabelas: `DadosFiscais` (cabeçalho), `DadosFiscaisItens` (item, com todos os tributos), `FatCfop` (regras por CFOP),
`ClassFiscal` (NCM e IPI), `FatCClassTrib` (classificação IBS/CBS), `FatCstCbsIbs`, `TributacaoVenda`, `FisReformaTributaria`.
**O XML autorizado não fica na base** (`DadosFiscaisNFe` guarda só chave e protocolo).

## Operações de saída de 2026 (por itens)
| CFOP | Operação | Itens | ICMS (CST/alíquota) | IPI CST | PIS/Cofins |
|---|---|---|---|---|---|
| 6.101 | Venda de produção — fora do estado | 1.338 | CST 00; 12% (MG/SP/RS/ES/SC), 7% (BA/PE/SE/PI), 4% (conteúdo importado) | 50 | 1,65% / 7,6% |
| 5.101 | Venda de produção — RJ | 1.200 | CST 00; 20% (18% + 2% FECP) | 50 | 1,65% / 7,6% |
| 5.920 | Remessa de vasilhame/sacaria (paletes) | 226 | CST 00, sem destaque | — | — |
| 5.924 / 6.924 | Remessa p/ industrialização por conta e ordem | 189 / 167 | sem destaque | — | — |
| 5.122 / 6.122 | Venda de produção remetida p/ industrialização (conta e ordem) | 186 / 89 | 20% / 12% | — | 1,65% / 7,6% |
| 6.101 (sucata) | Venda de sucata | 73 | 12% | 53 | 1,65% / 7,6% |
| 6000 / 6001 / 5000 | "Romaneio" — código interno do Calcgraf, não é CFOP oficial (confirmar se vira NF-e) | 148 | — | — | — |
| 6.915 | Remessa p/ conserto | 33 | CST 50 (suspensão) | 53 | CST 08 |
| 6.116 | Venda originada de entrega futura | 26 | 12% | — | — |
| 5/6.910 | Bonificação/brinde | 21 | — | — | — |
| 5/6.901 | Remessa p/ industrialização por encomenda | 18 | — | — | — |
| 5/6.949, 6.922, 6905, 6.201 | Outras, simples faturamento, depósito, devolução | 21 | — | — | — |

Não houve, em 2026: ICMS-ST, DIFAL para não contribuinte, redução de base de ICMS.

## IPI por NCM (saídas 2026)
| NCM | Produto | IPI |
|---|---|---|
| 4819.20.00 | Caixas e cartonagens dobráveis (cartuchos) | 9,75% |
| 4819.40.00 | Sacos, bolsas e cartuchos | 9,75% |
| 4819.50.00 | Outras embalagens | 9,75% |
| 4819.10.00 | Caixas de papelão ondulado | 15% |
| 4805.19 / 4810.92 / 4805.24 | Papel/cartão (revenda) | 3,25% |
| 4911.10.90, 4821.10.00, 4415.20.00, 4707.90.00 | Impressos, etiquetas, paletes, aparas | 0% |
Em 2027 o IPI vai a zero (fora da ZFM): nenhum desses produtos está no Imposto Seletivo.

## IBS/CBS em 2026 (o Calcgraf já destaca)
- Todos os itens de saída de 2026 saem com CST IBS/CBS `000` e classificação `000001` ("tributadas integralmente"),
  CBS 0,9% e IBS 0,1%.
- **Base = valor do item − ICMS − PIS − Cofins**, com PIS/Cofins calculados sobre o valor sem ICMS.
  Conferido na nota de 6.101: 22.236,00 − 2.668,32 − 322,87 − 1.487,14 = 17.757,67 → CBS 159,82, IBS 17,76.
  O motor do Vizor (`reforma-tributaria.ts`) reproduz esse valor (teste "nota real de 2026").
- `FisReformaTributaria`: início da etapa 2027 em 01/01/2027; base do ICMS e do ISS **não** inclui IBS/CBS.
- `TributacaoVenda` (cálculo do orçamento): ainda sem alíquota de CBS cadastrada.

## O que os 183 XMLs autorizados mostraram (01/12/2026)
Pasta `cartoon/xml-emitidas` (fora do git), produção (tpAmb 1), versão 4.00, 166 normais + 17 devoluções (finNFe 4).
Script: `npx tsx scripts/analisar-xmls-nfe.ts`.
- **FECP do RJ vai separado e além dos 20%**: `pICMS=20.00` + `pFCP=2.00` (vFCP = 2% da base). O FCP não soma no vNF.
- **cBenef obrigatório no produto**: `RJ822377` nos itens com CST 00 (venda, devolução) e `RJ818377` no diferimento (CST 51).
  Remessas (CST 41) não levam cBenef.
- **Diferimento (CST 51)** em parte das vendas 5.101 (depende do cliente): `pRedBC=0.00`, `cBenefRBC=RJ818377`, `pDif=100`,
  `vICMS=0`, FCP cobrado normalmente.
- **Remessas** (5.920 paletes, 5/6.924 industrialização, 6.915 conserto, 5/6.949): ICMS **CST 41**, IPI **CST 53**, PIS/Cofins **CST 08** —
  embora o cadastro do CFOP no Calcgraf diga CST 00. Todas levam IBS/CBS (CST 000 / 000001) sobre o valor.
- **IPI**: `cEnq=999` sempre; 50 (tributado), 53 (aparas, remessas), 51 (impressos 4911 e 6.116).
- **Devolução de venda** (1.201/2.201, entrada própria): ICMS 00, IPI CST 00, PIS/Cofins CST 50 (PISOutr).
- **IBS/CBS**: em todas as notas; **sem vNFTot** em 2026; IBSCBSTot com o mesmo formato gerado pelo Vizor.
  Base = vProd − ICMS (sem FCP) − PIS − Cofins. Ex.: 44.235,00 − 8.847,00 − 583,90 − 2.689,49 = 32.114,61.
- **Sem infRespTec** (o RJ não está exigindo). `vTotTrib` (Lei 12.741) informado nas vendas.
- Pagamento: tPag 15 (boleto), 16 (depósito) e 90 (sem pagamento, remessas). Frete: modFrete 0 e 1.
- Texto fixo em infCpl: exclusão do ICMS da base do PIS/Cofins (RE 574.706/PR).

## Pendências para fechar a NF-e no Vizor
1. XMLs autorizados de exemplo (1 por operação acima) — a base não guarda o XML. Necessários para conferir o FECP do RJ
   (pFCP separado ou dentro do pICMS), o cEnq do IPI e os grupos de IBS/CBS como foram aceitos pela SEFAZ.
2. Confirmar com a contabilidade a classificação IBS/CBS de remessas (industrialização, vasilhame, conserto, bonificação),
   que hoje saem todas como `000001`, e a regra para 2027.
