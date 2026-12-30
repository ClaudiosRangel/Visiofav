SET NOCOUNT ON;
IF OBJECT_ID('tempdb..#fam') IS NOT NULL DROP TABLE #fam;
WITH ult AS (
  SELECT h.Codigo, h.NumCalculo, h.DataHoraGravacao, h.CodSolicitacao FROM CalculoHeader h
  WHERE h.NumCalculo IS NOT NULL AND h.DataHoraGravacao >= '2025-01-01'
    AND h.Codigo = (SELECT MAX(h2.Codigo) FROM CalculoHeader h2 WHERE h2.NumCalculo = h.NumCalculo)
)
SELECT u.Codigo, u.NumCalculo, u.DataHoraGravacao, u.CodSolicitacao, COUNT(*) AS Qtd,
  STRING_AGG(CAST(e.CodExternoAcabado AS varchar(40)), ',') WITHIN GROUP (ORDER BY e.CodExternoAcabado) AS Siglas,
  MIN(e.Descricao) AS Descr
INTO #fam
FROM ult u JOIN CalculoAcabadosEstoque e ON e.Codigo = u.Codigo
GROUP BY u.Codigo, u.NumCalculo, u.DataHoraGravacao, u.CodSolicitacao HAVING COUNT(*) >= 2;

SELECT COUNT(DISTINCT Siglas) AS FamiliasDistintas, COUNT(*) AS CalcsMultiAcabado FROM #fam;

IF OBJECT_ID('tempdb..#g') IS NOT NULL DROP TABLE #g;
SELECT s.CodClientePrincipal AS Cli, f.Siglas, f.Qtd, COUNT(*) AS Calcs, MAX(f.NumCalculo) AS UltCalc,
  MAX(f.DataHoraGravacao) AS Ult, MIN(f.Descr) AS Descr, MAX(f.CodSolicitacao) AS UltSol
INTO #g
FROM #fam f LEFT JOIN Solicitacao s ON s.Codigo = f.CodSolicitacao
GROUP BY s.CodClientePrincipal, f.Siglas, f.Qtd;

SELECT TOP 60 LEFT(ISNULL(nc.RazaoSocial,'(sem cliente)'),30) AS Cliente,
  a.CodAgente AS CodRep, LEFT(ISNULL(na.RazaoSocial,'-'),24) AS Rep,
  g.Qtd AS Var, g.Calcs, g.UltCalc, CONVERT(char(10), g.Ult, 103) AS Ult, LEFT(g.Descr,42) AS Exemplo
FROM #g g
LEFT JOIN Nomes nc ON nc.Codigo = g.Cli
OUTER APPLY (SELECT TOP 1 sa.CodAgente FROM SolicitacaoAgentes sa WHERE sa.CodSolicitacao = g.UltSol AND sa.CodAgente > 0 ORDER BY sa.TipoAgente) a0 OUTER APPLY (SELECT TOP 1 x.CodAgente FROM NomesxClientesxAgentes x WHERE x.CodNome = g.Cli AND x.CodAgente > 0 ORDER BY x.TipoAgente) a1 OUTER APPLY (SELECT ISNULL(a0.CodAgente, a1.CodAgente) AS CodAgente) a
LEFT JOIN Nomes na ON na.Codigo = a.CodAgente
WHERE g.Calcs >= 2 OR g.Qtd >= 5
ORDER BY g.Calcs DESC, g.Qtd DESC;

SELECT a.CodAgente AS CodRep, LEFT(ISNULL(na.RazaoSocial,'-'),30) AS Rep, COUNT(*) AS Familias, SUM(g.Calcs) AS Calcs
FROM #g g
OUTER APPLY (SELECT TOP 1 sa.CodAgente FROM SolicitacaoAgentes sa WHERE sa.CodSolicitacao = g.UltSol AND sa.CodAgente > 0 ORDER BY sa.TipoAgente) a0 OUTER APPLY (SELECT TOP 1 x.CodAgente FROM NomesxClientesxAgentes x WHERE x.CodNome = g.Cli AND x.CodAgente > 0 ORDER BY x.TipoAgente) a1 OUTER APPLY (SELECT ISNULL(a0.CodAgente, a1.CodAgente) AS CodAgente) a
LEFT JOIN Nomes na ON na.Codigo = a.CodAgente
GROUP BY a.CodAgente, na.RazaoSocial ORDER BY COUNT(*) DESC;

