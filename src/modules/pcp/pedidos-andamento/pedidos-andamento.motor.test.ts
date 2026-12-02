import { describe, expect, it } from 'vitest'
import { derivarSituacao, podeAlterarDados, type EntradaSituacao } from './pedidos-andamento.motor'

const base: EntradaSituacao = {
  etapaFluxo: 'PRE_IMPRESSAO',
  estado: 'ENVIADO_ORCAMENTO',
  linkPendente: false,
  clienteAprovou: false,
  opGerada: false,
  opsConcluidas: false,
}

describe('pedidos-andamento.motor', () => {
  it('deriva a etapa quando nada mais aconteceu', () => {
    expect(derivarSituacao({ ...base, etapaFluxo: 'COMERCIAL' })).toBe('NO_COMERCIAL')
    expect(derivarSituacao({ ...base, etapaFluxo: 'ORCAMENTO' })).toBe('EM_ORCAMENTO')
    expect(derivarSituacao(base)).toBe('NA_PRE_IMPRESSAO')
    expect(derivarSituacao({ ...base, etapaFluxo: null })).toBe('NO_COMERCIAL')
  })

  it('link pendente = aguardando o cliente, em qualquer etapa de setor', () => {
    expect(derivarSituacao({ ...base, linkPendente: true })).toBe('AGUARDANDO_CLIENTE')
    expect(derivarSituacao({ ...base, etapaFluxo: 'COMERCIAL', linkPendente: true })).toBe('AGUARDANDO_CLIENTE')
  })

  it('aprovação do cliente vence o link pendente; OP gerada vence a aprovação', () => {
    expect(derivarSituacao({ ...base, linkPendente: true, clienteAprovou: true })).toBe('APROVADO_CLIENTE')
    expect(derivarSituacao({ ...base, clienteAprovou: true, opGerada: true })).toBe('OP_GERADA')
    expect(derivarSituacao({ ...base, clienteAprovou: true, opGerada: true, opsConcluidas: true })).toBe('PRODUCAO_CONCLUIDA')
  })

  it('etapa OP/PCP sem OP espera aprovação ou geração', () => {
    expect(derivarSituacao({ ...base, etapaFluxo: 'OP_PCP' })).toBe('AGUARDANDO_CLIENTE')
    expect(derivarSituacao({ ...base, etapaFluxo: 'OP_PCP', clienteAprovou: true })).toBe('AGUARDANDO_OP')
  })

  it('faturamento, concluído e encerrado', () => {
    expect(derivarSituacao({ ...base, etapaFluxo: 'FATURAMENTO', clienteAprovou: true, opGerada: true })).toBe('EM_FATURAMENTO')
    expect(derivarSituacao({ ...base, etapaFluxo: 'CONCLUIDO' })).toBe('CONCLUIDO')
    expect(derivarSituacao({ ...base, estado: 'CANCELADO', etapaFluxo: 'CONCLUIDO' })).toBe('ENCERRADO')
    expect(derivarSituacao({ ...base, estado: 'PERDIDO' })).toBe('ENCERRADO')
  })

  it('só altera dados com cliente aprovado E OP gerada', () => {
    expect(podeAlterarDados({ clienteAprovou: false, opGerada: false })).toBe(false)
    expect(podeAlterarDados({ clienteAprovou: true, opGerada: false })).toBe(false)
    expect(podeAlterarDados({ clienteAprovou: false, opGerada: true })).toBe(false)
    expect(podeAlterarDados({ clienteAprovou: true, opGerada: true })).toBe(true)
  })
})
