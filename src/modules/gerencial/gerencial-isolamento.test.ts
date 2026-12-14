import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Isolamento multi-tenant do Gerencial: toda consulta deve levar o empresaId explicito
 * (steering ATENCAO: o prismaScoped nao isola SUPER_ADMIN).
 */
const orcFindMany = vi.fn().mockResolvedValue([])
const vendFindMany = vi.fn().mockResolvedValue([])
const linhaFindMany = vi.fn().mockResolvedValue([])
const tipoFindMany = vi.fn().mockResolvedValue([])
const clienteFindMany = vi.fn().mockResolvedValue([])
const propostaFindMany = vi.fn().mockResolvedValue([])
const docFindMany = vi.fn().mockResolvedValue([])
const crFindMany = vi.fn().mockResolvedValue([])
const cpFindMany = vi.fn().mockResolvedValue([])
const crAgg = vi.fn().mockResolvedValue({ _sum: { valorRecebido: 0 } })
const cpAgg = vi.fn().mockResolvedValue({ _sum: { valorPago: 0 } })
const mapaFirst = vi.fn().mockResolvedValue(null)
const opFindMany = vi.fn().mockResolvedValue([])

vi.mock('../../lib/prisma', () => ({
  prisma: {
    orcamentoGrafico: { findMany: (...a: unknown[]) => orcFindMany(...a) },
    itemOrcamentoGrafico: { findMany: vi.fn().mockResolvedValue([]) },
    vendedor: { findMany: (...a: unknown[]) => vendFindMany(...a) },
    linhaProduto: { findMany: (...a: unknown[]) => linhaFindMany(...a) },
    tipoEmbalagem: { findMany: (...a: unknown[]) => tipoFindMany(...a) },
    cliente: { findMany: (...a: unknown[]) => clienteFindMany(...a) },
    pedidoProposta: { findMany: (...a: unknown[]) => propostaFindMany(...a) },
    documentoFiscal: { findMany: (...a: unknown[]) => docFindMany(...a) },
    contaReceber: { findMany: (...a: unknown[]) => crFindMany(...a), aggregate: (...a: unknown[]) => crAgg(...a) },
    contaPagar: { findMany: (...a: unknown[]) => cpFindMany(...a), aggregate: (...a: unknown[]) => cpAgg(...a) },
    mapaCusto: { findFirst: (...a: unknown[]) => mapaFirst(...a) },
    ordemProducao: { findMany: (...a: unknown[]) => opFindMany(...a) },
  },
}))

import { carregarOrcamentos } from './orcamentos-base'
import { obterComercial } from './comercial.service'
import { calcularFaturamento, obterFinanceiroGerencial } from './financeiro-gerencial.service'
import { obterProducaoOrcado } from './producao-orcado.service'
import { resolverPeriodo } from './gerencial-periodo'

const periodo = resolverPeriodo('2026-12-01', '2026-12-31')

beforeEach(() => vi.clearAllMocks())

describe('isolamento por empresa', () => {
  it('orcamentos filtram pela empresa informada', async () => {
    await carregarOrcamentos('empresa-A', periodo)
    expect(orcFindMany.mock.calls[0][0].where.empresaId).toBe('empresa-A')
  })

  it('comercial: orcamentos e propostas usam a mesma empresa', async () => {
    await obterComercial('empresa-B', periodo)
    expect(orcFindMany.mock.calls[0][0].where.empresaId).toBe('empresa-B')
    expect(propostaFindMany.mock.calls[0][0].where.empresaId).toBe('empresa-B')
  })

  it('faturamento so conta notas de saida autorizadas da empresa', async () => {
    await calcularFaturamento('empresa-C', periodo)
    const where = docFindMany.mock.calls[0][0].where
    expect(where.empresaId).toBe('empresa-C')
    expect(where.tipoOperacao).toBe(1)
    expect(where.status).toBe('AUTORIZADO')
    expect(where.finalidade).toBe(1)
  })

  it('financeiro filtra titulos, recebidos, pagos e mapa pela empresa', async () => {
    await obterFinanceiroGerencial('empresa-D', periodo, null)
    expect(crFindMany.mock.calls[0][0].where.empresaId).toBe('empresa-D')
    expect(cpFindMany.mock.calls[0][0].where.empresaId).toBe('empresa-D')
    expect(crAgg.mock.calls[0][0].where.empresaId).toBe('empresa-D')
    expect(cpAgg.mock.calls[0][0].where.empresaId).toBe('empresa-D')
    expect(mapaFirst.mock.calls[0][0].where.empresaId).toBe('empresa-D')
  })

  it('producao x orcado filtra as OPs pela empresa', async () => {
    await obterProducaoOrcado('empresa-E', periodo, 10)
    expect(opFindMany.mock.calls[0][0].where.empresaId).toBe('empresa-E')
  })
})
