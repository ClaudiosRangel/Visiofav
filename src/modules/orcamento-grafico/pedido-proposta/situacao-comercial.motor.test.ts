import { describe, expect, it } from 'vitest'
import { situacaoComercial } from './situacao-comercial.motor'

const base = { estado: 'EM_ANDAMENTO', orcamentoGraficoId: 'o1' }

describe('situação comercial', () => {
  it('segue o andamento real do pedido', () => {
    expect(situacaoComercial({ estado: 'RECEBIDO' }).codigo).toBe('RECEBIDO')
    expect(situacaoComercial({ estado: 'X', statusMacro: 'EM_PRE_IMPRESSAO' }).codigo).toBe('EM_PRE_IMPRESSAO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'RASCUNHO' }).codigo).toBe('EM_ORCAMENTO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'RASCUNHO', orcamentoConcluidoEm: new Date() }).codigo).toBe('ENVIO_PROPOSTA')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'ENVIADO' }).codigo).toBe('PROPOSTA_ENVIADA')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'APROVADO' }).codigo).toBe('APROVADO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'APROVADO', conferencia: 'EM_CONFERENCIA' }).codigo).toBe('CONFERINDO_CALCULO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'APROVADO', conferencia: 'CONCLUIDA' }).codigo).toBe('CALCULO_CONFERIDO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'RECUSADO' }).codigo).toBe('REJEITADO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'APROVADO', liberadoPcpEm: new Date() }).codigo).toBe('PRODUZINDO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'APROVADO', liberadoPcpEm: new Date(), faturamentoLiberado: true }).codigo).toBe('FATURANDO')
    // Liberado para o PCP sem OP: nada está sendo produzido, fica a última etapa comercial.
    expect(situacaoComercial({ ...base, orcamentoStatus: 'APROVADO', liberadoPcpEm: new Date(), temOp: false }).codigo).toBe('APROVADO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'APROVADO', conferencia: 'CONCLUIDA', liberadoPcpEm: new Date(), temOp: false }).codigo).toBe('CALCULO_CONFERIDO')
    expect(situacaoComercial({ ...base, orcamentoStatus: 'APROVADO', liberadoPcpEm: new Date(), temOp: true }).codigo).toBe('PRODUZINDO')
    expect(situacaoComercial({ ...base, liberadoPcpEm: new Date(), pedidoVendaStatus: 'EFETIVADO' }).codigo).toBe('FATURADO')
  })
  it('cancelado e perdido valem sobre o resto', () => {
    expect(situacaoComercial({ ...base, estado: 'CANCELADO', liberadoPcpEm: new Date() }).codigo).toBe('CANCELADO')
    expect(situacaoComercial({ ...base, estado: 'PERDIDO', orcamentoStatus: 'APROVADO' }).codigo).toBe('PERDIDO')
  })
})
