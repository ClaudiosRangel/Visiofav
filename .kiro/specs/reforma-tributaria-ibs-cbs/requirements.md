# Reforma Tributária (IBS/CBS) — Requisitos

Base legal: EC 132/2023, LC 214/2025. Leiautes: NT 2025.001 (CT-e) e NT 2025.002 (NF-e/NFC-e), NFS-e Nacional (NT 004/007).
Referência técnica do XML: fontes ACBr em `C:\Source\Acbr\Fontes\ACBrDFe` (ACBrCTe.XmlWriter.pas / ACBrNFe.XmlWriter.pas).

## Decisões do usuário (28/11/2026)
1. A configuração tributária fica no cadastro da empresa e conduz o cálculo. Atender todos os enquadramentos:
   MEI, Simples Nacional, Simples com excesso de sublimite, Lucro Presumido, Lucro Real.
2. O Vizor emite NF-e da Carton Wega a partir de 2027.
3. O CT-e já é emitido em produção: ajustar para agora (2026, ano de teste) e para 2027.

## Calendário
- 2026: CBS 0,9% + IBS 0,1% (UF), informativos. Grupo IBSCBS ainda não exigido na NF-e em produção (UB12-10 "implementação futura");
  no CT-e, quando informado, exige vTotDFe (NT 2025.001 v1.13, produção 02/03/2026).
- 2027–2028: CBS = referência (TCU 11,3%, Senado até 15/12/2026) − 0,1 = 11,2%; IBS 0,05% UF + 0,05% município. PIS/Cofins extintos;
  IPI zero (exceto ZFM). Imposto Seletivo para produtos específicos.
- 2029–2032: redução do ICMS/ISS e aumento do IBS; 2033: fim do ICMS/ISS.

## Requisitos
R1. Enquadramento da empresa (MEI/SN/SN excesso/LP/LR) com CRT correto: 4/1/2/3/3. Corrige o bug do campo antigo
    `regimeTributario` (2 = Lucro Presumido era enviado como CRT 2 = Simples com excesso).
R2. Configuração da reforma por empresa: Simples no DAS ou regime regular (2027+); informar em 2026; CST/cClassTrib padrão por
    operação (frete, venda); base sem ICMS e sem PIS/Cofins (2026); ajuste das alíquotas por ano.
R3. Motor puro de IBS/CBS (alíquota por ano, base, valores por UF/município/CBS, total do documento).
R4. CT-e: grupo IBSCBS + vTotDFe conforme a configuração (FEITO na fase 1).
R5. NF-e 2027: grupo IBSCBS por item + total IBSCBSTot; cClassTrib por produto/NCM/operação; sem PIS/Cofins em 2027;
    corrigir defeitos atuais do XML (cEnq no IPI, vBC/vBCST do total, FCP/DIFAL/ICMSUFDest não escritos, ICMS10/20/51/70 incompletos).
R6. Orçamento gráfico: CEV por etapa (2026 com PIS/Cofins; 2027 sem), IBS/CBS por fora do preço, crédito de CBS nos materiais,
    flag "Reforma Tributária 2027" passando a ter efeito.
R7. NFS-e Nacional e DACTE/DANFE com IBS/CBS.
R8. Notas de débito/crédito de IBS/CBS e devolução referenciando por item (NT 2025.002 v1.52/1.53).

## Fora do escopo agora
Imposto Seletivo (não se aplica a papel/embalagem), compras governamentais, ZFM/ALC, split payment.
