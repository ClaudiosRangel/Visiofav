import { describe, expect, it } from 'vitest'
import { exigeAceite, valoresParaGravar } from './portal-rep-solicitacao-edicao.service'
import { AlteracaoError, validarMotivoRecusa } from './alteracao-solicitacao.service'

describe('alteração do representante: quando exige aceite do Comercial', () => {
  it('pedido novo e ainda não iniciado: aplica direto', () => {
    expect(exigeAceite('PENDENTE', null, 'NOVO')).toBe(false)
    expect(exigeAceite('PENDENTE', null, undefined)).toBe(false)
  })
  it('orçamento iniciado exige aceite', () => {
    expect(exigeAceite('EM_ORCAMENTO', null, 'NOVO')).toBe(true)
    expect(exigeAceite('PENDENTE', 'orc-1', 'NOVO')).toBe(true)
  })
  it('pedido/proposta já liberado exige aceite', () => {
    expect(exigeAceite('PENDENTE', null, 'EM_ANALISE')).toBe(true)
    expect(exigeAceite('PENDENTE', null, 'ENVIADO_ORCAMENTO')).toBe(true)
  })
})

describe('valores a gravar', () => {
  it('normaliza data, entregas e vazio', () => {
    const v = valoresParaGravar(
      [
        { campo: 'dataEntrega', rotulo: 'Data', antes: '', depois: '' },
        { campo: 'entregasProgramadas', rotulo: 'Entregas', antes: '', depois: '' },
        { campo: 'acabamentos', rotulo: 'Acab', antes: '', depois: '' },
        { campo: 'quantidade', rotulo: 'Qtd', antes: '', depois: '' },
      ],
      {
        dataEntrega: '2027-02-01T12:00:00Z',
        entregasProgramadas: [{ data: '2027-03-01', quantidade: 10 }, { data: 'x', quantidade: 1 }],
        acabamentos: '  ',
        quantidade: 1500,
      },
    )
    expect(v).toEqual({ dataEntrega: '2027-02-01', entregasProgramadas: [{ data: '2027-03-01', quantidade: 10 }], acabamentos: null, quantidade: 1500 })
  })
})

describe('motivo da recusa', () => {
  it('exige ao menos 5 caracteres', () => {
    expect(() => validarMotivoRecusa('')).toThrow(AlteracaoError)
    expect(() => validarMotivoRecusa('não')).toThrow(AlteracaoError)
    expect(validarMotivoRecusa('  Já está em produção  ')).toBe('Já está em produção')
  })
})
