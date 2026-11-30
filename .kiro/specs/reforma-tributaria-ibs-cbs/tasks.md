# Reforma Tributária (IBS/CBS) — Tarefas

## Fase 1 — Configuração + CT-e (2026 e 2027)  ✅
- [x] 1.1 Módulo puro `src/modules/fiscal/reforma-tributaria/reforma-tributaria.ts` (enquadramento→CRT, alíquotas por ano,
      cálculo, total do documento) + testes.
- [x] 1.2 Configuração na tabela `Parametro` (`fiscal.enquadramento`, `fiscal.rtc.*`), sem mudança de schema; mantém
      `Empresa.regimeTributario` coerente. Rotas GET/PUT `/api/fiscal/reforma-tributaria/configuracao` (alteração só ADMIN).
- [x] 1.3 CRT pelo enquadramento em CT-e, NF-e, NFC-e, PDV e devolução (`crtDaEmpresa`). Validador aceita CRT 4 (MEI).
- [x] 1.4 CT-e: grupo IBSCBS + vTotDFe na emissão, na transmissão e na prévia do XML (`aplicarReformaNoCTe`).
- [x] 1.5 Tela: seção "Enquadramento e Reforma Tributária" na aba Fiscal do cadastro da empresa.
- [ ] 1.6 Homologar um CT-e com IBS/CBS (ambiente 2) antes de usar em produção; conferir CST/cClassTrib com a contabilidade.
- [ ] 1.7 DACTE: exibir IBS/CBS.

## Fase 2 — NF-e para 2026 e 2027
- [x] 2.1 Corrigir defeitos do XML da NF-e: ordem ICMS→IPI→PIS→COFINS, cEnq no IPI (padrão 999), totais = soma dos itens
      (vBC só de itens com ICMS destacado, vFCP, vBCST, vFCPST, DIFAL), rateio de frete/seguro/outras nos itens,
      ICMS 00/10/20/30/51/70/90 completos (FCP/FECP, pRedBC, ST com MVA, diferimento), grupo ICMSUFDest.
- [x] 2.1b Motor: PIS/Cofins sobre a base sem o ICMS (como o faturamento real da Wega); FCP e ICMS-ST da regra.
- [ ] 2.2 cClassTrib/CST IBS-CBS por produto/NCM/natureza de operação (hoje: padrão da empresa para todos os itens).
- [x] 2.3 Grupo IBSCBS por item + IBSCBSTot + vNFTot (2027+) — `aplicarReformaNaNFe`, mesma base do Calcgraf.
- [ ] 2.3b NFC-e e PDV com IBS/CBS (serviço próprio `nfce-emissao.service`).
- [ ] 2.4 DANFE da reforma (NT 2026.010). Devolução por item e notas de débito/crédito.
- [ ] 2.5 Homologação ponta a ponta.

## Fase 3 — Orçamento gráfico
- [ ] 3.1 CEV por etapa (usar a configuração da empresa e o ano de faturamento previsto).
- [ ] 3.2 Preço líquido + IBS/CBS por fora; crédito de CBS nos materiais (substitui o crédito de PIS/Cofins).
- [ ] 3.3 Flag "Reforma Tributária 2027" do orçamento com efeito no cálculo e na proposta.

## Fase 4 — NFS-e Nacional
- [ ] 4.1 Grupo IBS/CBS na NFS-e.
