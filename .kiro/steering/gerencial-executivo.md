# Módulo Gerencial (visão executiva) — o que saber antes de mexer

Spec: `.kiro/specs/gerencial-executivo/`. Camada de LEITURA para CEO, diretoria e gerentes autorizados.
Não altera dados de Comercial, PCP ou Financeiro. Única tabela nova: `meta_empresa`.

## Acesso (duas camadas)
1. **Módulo `GERENCIAL`** no `UsuarioEmpresa.modulos`. O curinga `*` **NÃO** inclui o Gerencial
   (dados executivos exigem concessão explícita): `*` = todos os outros; `*,GERENCIAL` = todos + Gerencial.
   Regra aplicada em `modulo-guard.ts`, `empresa-selector.routes.ts` (`GET /empresas/:id/modulos`),
   `usuario.routes.ts` (grava `*,GERENCIAL` quando tudo marcado) e no front da tela de Usuários.
   SUPER_ADMIN sempre vê (bypass no guard e `GERENCIAL` adicionado na lista de módulos).
2. **Permissão por tela**: `Parametro` `gerencial.permissoes.<usuarioId>` = `{ telas: [...] }`
   (`gerencial-acesso.service.ts`). ADMIN/SUPER_ADMIN: todas. Sem registro: todas menos `metas`.
   `metas` e a tela de Permissões são só de ADMIN. Guard por rota: `telaGuard('<tela>')`.

## Rotas (`/api/gerencial`, `src/modules/gerencial/`)
`GET /executiva|comercial|rentabilidade|producao-orcado|producao|financeiro|alertas?inicio&fim` (YYYY-MM-DD,
default = mês corrente), `GET/PUT /metas`, `POST /metas/copiar`, `GET /permissoes/minhas|usuarios`,
`PUT /permissoes/:usuarioId`, `GET /pdf/:tela` (aceita `?token=`; logo da Empresa ou `/logos/<cnpj>.png` do front).
Todas filtram `empresaId` explícito.

## Fontes e regras (não reinventar)
- Cohort comercial = `OrcamentoGrafico.criadoEm`. Ganho = `APROVADO|CONVERTIDO`; enviados = ENVIADO+decididos.
  Valor = `valorTotalConsolidado ?? precoVenda`; custo = `custoProducaoConsolidado ?? custoTotal` (preserva a ancoragem).
- Motivo de recusa: `OrcamentoGrafico.motivoRecusa`; propostas perdidas: `PedidoProposta.motivo` com `estado=PERDIDO`.
- CM %: `resultadoCalculo.contribuicaoMarginalPerc` do cabeçalho; multi-item = média ponderada dos itens (limite 400).
- Faturamento: `DocumentoFiscal` `tipoOperacao=1`, `finalidade=1`, `status=AUTORIZADO`, tipo NFE/NFSE/NFCE.
  Remessas sem venda também entram (limitação conhecida).
- Produção × Orçado: OPs `CONCLUIDA` no período (`dataFimReal`) ligadas pelo `pedidoVendaId`. Custo real de
  transformação **estimado** = (produção ÷ velocidade do centro, ou tempo calculado, + setup) × custo-hora.
  Material fica o orçado. Centro sem custo-hora = sem estimativa (aviso na linha).
- Produção (quadros mensais) reusa `pcp/gerencial/relatorio-producao.service.ts` no mês do fim do período.
- Ponto de equilíbrio: último `MapaCusto.custoFixoTotal` ÷ CM média dos aprovados.
- Meta mensal só vale quando o período é um mês completo; senão semáforos ficam neutros.

## Front (`(interna)/gerencial/`)
`_componentes/gerencial-ui.tsx` concentra cabeçalho com `LogoEmpresa`, seletor de período (sessionStorage),
cartões com semáforo, CSV/PDF e `useAcessoTela`. Menu em `ModuleSidebar` (`gerencial`), filtrado pelas telas.
Itens de PCP (Relatório Mensal, Mapa de Custos, Análise RKW) são só links.

## Testes
Back: `src/modules/gerencial/*.test.ts` (puros + isolamento + acesso). QA: `tests/e2e-qa/test_52_gerencial.py` (front).
