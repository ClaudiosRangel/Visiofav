import { prisma } from '../../../lib/prisma'
import { arred2, exigirOrcamentoDaEmpresa, paraNumero, type DbClient } from './hierarquia-common'
import { listarAgentesDoOrcamento } from '../../comissao-agentes/comissao-agentes.service'
import { obterFechamentoTotalizador } from './fechamento-totalizador.service'

/**
 * GET /:id/comissoes — agentes de comissão do orçamento (carregados do cliente na 1ª abertura,
 * % editável) e o valor da comissão de cada agente por tiragem (preço da tiragem × %).
 * A soma dos % entra no CEV do preço quando os itens são recalculados.
 */

export interface ComissaoLinhaDTO {
  origem: 'AGENTE'
  agenteId: string
  vendedorId: string
  descricao: string
  papel: string
  percentual: number
  base: number
  valor: number
}

export interface ComissaoTiragemDTO {
  tiragem: number
  valorTotal: number
  /** Valor por agente, na mesma ordem de `linhas`. */
  valores: number[]
  total: number
}

export interface ComissoesDTO {
  linhas: ComissaoLinhaDTO[]
  percentualTotal: number
  tiragens: ComissaoTiragemDTO[]
}

/** Função pura: comissão de cada agente sobre uma base. */
export function calcularComissoesAgentes(
  agentes: Array<{ id: string; vendedorId: string; vendedorNome: string; papel: string; percentual: number }>,
  base: unknown,
): ComissaoLinhaDTO[] {
  const b = arred2(paraNumero(base) ?? 0)
  return agentes
    .filter((a) => a.percentual > 0)
    .map((a) => ({
      origem: 'AGENTE',
      agenteId: a.id,
      vendedorId: a.vendedorId,
      descricao: a.vendedorNome,
      papel: a.papel,
      percentual: a.percentual,
      base: b,
      valor: arred2((b * a.percentual) / 100),
    }))
}

export async function obterComissoes(orcamentoId: string, empresaId: string, db: DbClient = prisma): Promise<ComissoesDTO> {
  const orc = await exigirOrcamentoDaEmpresa(db, orcamentoId, empresaId)
  const agentes = await listarAgentesDoOrcamento(db as never, empresaId, orcamentoId)
  const linhas = calcularComissoesAgentes(agentes, orc.valorTotalConsolidado)
  const percentualTotal = Math.round(linhas.reduce((s, l) => s + l.percentual, 0) * 10000) / 10000

  let tiragens: ComissaoTiragemDTO[] = []
  try {
    const fech = await obterFechamentoTotalizador(orcamentoId, empresaId)
    tiragens = fech.linhas.map((t) => {
      const valores = linhas.map((l) => arred2((t.valorTotal * l.percentual) / 100))
      return { tiragem: t.tiragem, valorTotal: t.valorTotal, valores, total: arred2(valores.reduce((s, v) => s + v, 0)) }
    })
  } catch {
    tiragens = []
  }
  return { linhas, percentualTotal, tiragens }
}
