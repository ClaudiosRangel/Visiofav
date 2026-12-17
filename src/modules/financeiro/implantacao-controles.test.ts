import { describe, it, expect, vi } from 'vitest'

vi.mock('../../lib/prisma', () => ({ prisma: {} }))

import { precisaDeAutorizador, diferencas, agruparDuplicados } from './controle-financeiro.service'
import { planoDeBaixa } from './titulo.service'
import { validarAgrupamento, chaveParceiro } from './agrupamento-titulos.service'
import { valorCompensavel } from './adiantamento.service'
import { interpretarCsvTitulos, lerValor, lerData } from './importacao-titulos.service'
import { interpretarRetornoCnab240, segmentoQPagador } from '../financeiro-cobranca/cnab240.service'
import { segredoConfere } from '../financeiro-cobranca/pix-cobranca.service'

describe('autorização', () => {
  it('ADMIN/SUPER_ADMIN decidem sozinhos; demais precisam de outro responsável', () => {
    expect(precisaDeAutorizador('ADMIN')).toBe(false)
    expect(precisaDeAutorizador('SUPER_ADMIN')).toBe(false)
    expect(precisaDeAutorizador('OPERADOR')).toBe(true)
    expect(precisaDeAutorizador('SUPERVISOR')).toBe(true)
    expect(precisaDeAutorizador(undefined)).toBe(true)
  })
})

describe('histórico', () => {
  it('registra só o que mudou', () => {
    const d = diferencas(
      { valor: 100, dataVencimento: new Date('2027-01-10T00:00:00Z'), descricao: 'A' },
      { valor: 100, dataVencimento: new Date('2027-01-20T00:00:00Z'), descricao: 'A' },
    )
    expect(Object.keys(d)).toEqual(['dataVencimento'])
  })
})

describe('baixa parcial', () => {
  it('parcial gera saldo', () => {
    expect(planoDeBaixa(1000, 600, true)).toEqual({ parcial: true, principalBaixado: 600, saldo: 400 })
  })
  it('sem a flag é baixa total (compatível com o comportamento anterior)', () => {
    expect(planoDeBaixa(1000, 600, false)).toEqual({ parcial: false, principalBaixado: 1000, saldo: 0 })
  })
  it('valor igual ou maior é total', () => {
    expect(planoDeBaixa(1000, 1000, true).parcial).toBe(false)
    expect(planoDeBaixa(1000, 1200, true).parcial).toBe(false)
  })
})

describe('agrupamento', () => {
  const t = (id: string, f: string | null, status = 'ABERTA') => ({ id, fornecedorId: f, status })
  it('exige mesmo parceiro e aberto', () => {
    expect(validarAgrupamento('PAGAR', [t('a', 'F1'), t('b', 'F1')], ['a', 'b'])).toBeNull()
    expect(validarAgrupamento('PAGAR', [t('a', 'F1'), t('b', 'F2')], ['a', 'b'])).toMatch(/diferentes/)
    expect(validarAgrupamento('PAGAR', [t('a', 'F1'), t('b', 'F1', 'PAGA')], ['a', 'b'])).toMatch(/aberto/)
    expect(validarAgrupamento('PAGAR', [t('a', 'F1')], ['a'])).toMatch(/2 títulos/)
  })
  it('parceiro livre pelo documento', () => {
    expect(chaveParceiro('PAGAR', { parceiroDocLivre: '12.345.678/0001-90' })).toBe('DOC:12345678000190')
  })
})

describe('duplicidade', () => {
  it('agrupa mesmo valor com vencimento próximo e mesmo documento', () => {
    const g = agruparDuplicados([
      { id: '1', parceiro: 'F', valor: 500, dataVencimento: new Date('2027-01-10'), numeroDocumento: null },
      { id: '2', parceiro: 'F', valor: 500, dataVencimento: new Date('2027-01-12'), numeroDocumento: null },
      { id: '3', parceiro: 'F', valor: 80, dataVencimento: new Date('2027-03-01'), numeroDocumento: 'NF9' },
      { id: '4', parceiro: 'F', valor: 81, dataVencimento: new Date('2027-05-01'), numeroDocumento: 'NF9' },
      { id: '5', parceiro: 'G', valor: 500, dataVencimento: new Date('2027-01-10'), numeroDocumento: null },
    ])
    expect(g.map((x) => x.map((y) => y.id))).toEqual([['1', '2'], ['3', '4']])
  })
})

describe('adiantamento', () => {
  it('compensa até o menor entre saldo e título', () => {
    expect(valorCompensavel(300, 1000)).toBe(300)
    expect(valorCompensavel(3000, 1000)).toBe(1000)
    expect(valorCompensavel(3000, 1000, 200)).toBe(200)
  })
})

describe('importação de títulos em aberto', () => {
  it('lê CSV com ; e vírgula decimal', () => {
    const csv = 'Tipo;CNPJ;Razão Social;Número;Emissão;Vencimento;Valor\nPAGAR;12.345.678/0001-90;Forn A;NF 10;01/12/2026;15/01/2027;1.234,56\nRECEBER;;Cliente X;;;2027-02-01;99.9\nPAGAR;123;Ruim;;;15/01/2027;10'
    const r = interpretarCsvTitulos(csv)
    expect(r.validas).toHaveLength(2)
    expect(r.validas[0]).toMatchObject({ tipo: 'PAGAR', documento: '12345678000190', valor: 1234.56, numeroDocumento: 'NF 10' })
    expect(r.validas[1]).toMatchObject({ tipo: 'RECEBER', documento: null, nome: 'Cliente X', valor: 99.9 })
    expect(r.erros).toHaveLength(1)
  })
  it('valor e data', () => {
    expect(lerValor('R$ 1.000,50')).toBe(1000.5)
    expect(lerData('31/01/2027')?.toISOString().slice(0, 10)).toBe('2027-01-31')
  })
})

describe('CNAB 240 retorno', () => {
  const linha = (preencher: (a: string[]) => void) => {
    const a = Array(240).fill(' ')
    preencher(a)
    return a.join('')
  }
  const put = (a: string[], pos1: number, s: string) => s.split('').forEach((c, i) => (a[pos1 - 1 + i] = c))
  it('liquidação 06 com juros e valor pago', () => {
    const t = linha((a) => { put(a, 1, '0010001300001T 06'); put(a, 38, '00000000000000001234'); put(a, 82, '000000000010000') })
    const u = linha((a) => { put(a, 1, '0010001300002U 06'); put(a, 18, '000000000000250'); put(a, 78, '000000000010250'); put(a, 138, '1501202716012027') })
    const [oc] = interpretarRetornoCnab240([t, u].join('\r\n'))
    expect(oc).toMatchObject({ nossoNumero: '1234', movimento: '06', valorTitulo: 100, juros: 2.5, valorPago: 102.5 })
    expect(oc.dataCredito?.toISOString().slice(0, 10)).toBe('2027-01-16')
  })
  it('segmento Q tem 223 posições (18 a 240)', () => {
    const q = segmentoQPagador({ cliente: { razaoSocial: 'Cliente Ação', cpfCnpj: '12345678000190', cep: '25600-000', uf: 'RJ' } })
    expect(q).toHaveLength(223)
    expect(q[0]).toBe('2')
    expect(q.substring(16, 28)).toBe('CLIENTE ACAO')
  })
})

describe('webhook Pix', () => {
  it('sem segredo configurado aceita; com segredo exige igual', () => {
    expect(segredoConfere(null, undefined)).toBe(true)
    expect(segredoConfere('abc', 'abc')).toBe(true)
    expect(segredoConfere('abc', 'abd')).toBe(false)
    expect(segredoConfere('abc', null)).toBe(false)
  })
})
