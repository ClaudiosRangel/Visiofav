import { describe, it, expect, vi } from 'vitest'

vi.mock('../../lib/prisma', () => ({ prisma: {} }))

import { acaoDaRota, normalizarAcoes } from './financeiro-permissoes.service'

describe('acaoDaRota', () => {
  it('consulta é livre', () => {
    expect(acaoDaRota('GET', '/api/contas-pagar')).toBeNull()
    expect(acaoDaRota('GET', '/api/financeiro/controle/lancamentos-manuais')).toBeNull()
  })
  it('títulos', () => {
    expect(acaoDaRota('POST', '/api/contas-pagar')).toBe('INCLUIR')
    expect(acaoDaRota('PATCH', '/api/contas-pagar/:id/pagar')).toBe('BAIXAR')
    expect(acaoDaRota('PATCH', '/api/contas-receber/:id/receber')).toBe('BAIXAR')
    expect(acaoDaRota('POST', '/api/contas-receber/baixar-lote')).toBe('BAIXAR')
    expect(acaoDaRota('PATCH', '/api/contas-pagar/:id/estornar')).toBe('ESTORNAR')
    expect(acaoDaRota('PATCH', '/api/contas-pagar/:id/cancelar')).toBe('CANCELAR')
    expect(acaoDaRota('DELETE', '/api/contas-receber/:id')).toBe('EXCLUIR')
    expect(acaoDaRota('PUT', '/api/contas-pagar/:id')).toBe('EDITAR')
    expect(acaoDaRota('POST', '/api/contas-pagar/interpretar-boleto')).toBeNull()
  })
  it('tesouraria, conciliação e controles', () => {
    expect(acaoDaRota('POST', '/api/financeiro/lancamentos')).toBe('TESOURARIA')
    expect(acaoDaRota('POST', '/api/financeiro/contas/transferir')).toBe('TESOURARIA')
    expect(acaoDaRota('PATCH', '/api/financeiro/lancamentos/:id/estornar')).toBe('ESTORNAR')
    expect(acaoDaRota('POST', '/api/financeiro/conciliacao/:id/desfazer')).toBe('ESTORNAR')
    expect(acaoDaRota('POST', '/api/financeiro/conciliacao/conciliar')).toBe('CONCILIAR')
    expect(acaoDaRota('POST', '/api/financeiro/controle/agrupar')).toBe('AGRUPAR')
    expect(acaoDaRota('POST', '/api/financeiro/controle/adiantamentos/:id/compensar')).toBe('ADIANTAMENTO')
    expect(acaoDaRota('POST', '/api/financeiro/controle/importar-titulos')).toBe('IMPORTAR')
    expect(acaoDaRota('PUT', '/api/financeiro/controle/permissoes/:usuarioId')).toBeNull()
    expect(acaoDaRota('POST', '/api/financeiro/categorias')).toBeNull()
  })
  it('normaliza ações', () => {
    expect(normalizarAcoes(['BAIXAR', 'XPTO', 'BAIXAR', 1])).toEqual(['BAIXAR'])
  })
})
