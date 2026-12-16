import { describe, expect, it } from 'vitest'
import { calcularAlteracoes, resumoAlteracoes } from './portal-rep-solicitacao-edicao.service'

describe('edição da solicitação', () => {
  const atual = { quantidade: 1000, tiragensTexto: '1000, 2000', dataEntrega: new Date('2027-01-10T12:00:00Z'), entregaMesmoEndereco: true, acabamentos: null }

  it('só lista o que mudou', () => {
    const a = calcularAlteracoes(atual, { quantidade: 1500, tiragensTexto: '1000, 2000' })
    expect(a).toHaveLength(1)
    expect(a[0]).toMatchObject({ campo: 'quantidade', antes: '1000', depois: '1500' })
  })
  it('ignora campos não enviados e campos fora da lista', () => {
    expect(calcularAlteracoes(atual, { empresaId: 'x', status: 'APROVADA' })).toEqual([])
  })
  it('data e booleano comparam como texto legível', () => {
    expect(calcularAlteracoes(atual, { dataEntrega: '2027-01-10' })).toEqual([])
    const a = calcularAlteracoes(atual, { dataEntrega: '2027-02-01', entregaMesmoEndereco: false })
    expect(a.map((x) => x.campo)).toEqual(['dataEntrega', 'entregaMesmoEndereco'])
    expect(a[1]).toMatchObject({ antes: 'Sim', depois: 'Não' })
  })
  it('vazio e nulo são iguais', () => {
    expect(calcularAlteracoes(atual, { acabamentos: '' })).toEqual([])
  })
  it('resumo legível e truncado', () => {
    const r = resumoAlteracoes([{ campo: 'acabamentos', rotulo: 'Acabamentos', antes: '', depois: 'x'.repeat(200) }])
    expect(r).toContain('Acabamentos: vazio → ')
    expect(r.length).toBeLessThan(120)
  })
})
