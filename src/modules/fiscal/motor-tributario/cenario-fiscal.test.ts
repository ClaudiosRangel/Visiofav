import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { RegimeTributario } from './tipos'
import {
  aliquotaInterestadual, excecaoCasa, perfisDoDestinatario, resolverCenario,
  type EntradaCenario, type ExcecaoFiscal, type NaturezaFiscal,
} from './cenario-fiscal'

// Venda de produção como a Wega emite (base de referência, notas de 2025-2026).
const venda: NaturezaFiscal = {
  id: 'venda', descricao: 'Venda de produção', finalidade: 1,
  cfopInterno: '5101', cfopInterestadual: '6101', cfopExterior: '7101',
  icmsCst: '00', icmsCsosn: '101', icmsAliquotaInterna: 20, fcpAliquota: 0,
  ipiCst: '50', pisCst: '01', pisAliquota: 1.65, cofinsCst: '01', cofinsAliquota: 7.6,
}
const base = (p: Partial<EntradaCenario> = {}): EntradaCenario => ({
  natureza: venda,
  excecoes: [],
  produto: { id: 'p1', ncm: '48192000', origem: 0, ipiAliquota: 9.75 },
  destinatario: { uf: 'RJ', perfis: ['CONTRIBUINTE'] },
  ufOrigem: 'RJ',
  regime: RegimeTributario.NORMAL,
  ...p,
})

describe('aliquotaInterestadual', () => {
  it('RJ→SP 12, RJ→BA 7, importado 4, mesma UF e exterior null', () => {
    expect(aliquotaInterestadual('RJ', 'SP')).toBe(12)
    expect(aliquotaInterestadual('RJ', 'BA')).toBe(7)
    expect(aliquotaInterestadual('RJ', 'ES')).toBe(7)
    expect(aliquotaInterestadual('BA', 'RJ')).toBe(12)
    expect(aliquotaInterestadual('RJ', 'SP', 1)).toBe(4)
    expect(aliquotaInterestadual('RJ', 'RJ')).toBeNull()
    expect(aliquotaInterestadual('RJ', 'EX')).toBeNull()
  })
})

describe('perfisDoDestinatario', () => {
  it('IE, isento, sem IE, Simples, Suframa e exterior', () => {
    expect(perfisDoDestinatario({ inscEstadual: '123' })).toEqual(['CONTRIBUINTE'])
    expect(perfisDoDestinatario({ inscEstadual: 'ISENTO' })).toEqual(['ISENTO'])
    expect(perfisDoDestinatario({})).toEqual(['NAO_CONTRIBUINTE'])
    expect(perfisDoDestinatario({ inscEstadual: '1', optanteSimples: true, inscricaoSuframa: '200' })).toEqual(['CONTRIBUINTE', 'SIMPLES', 'SUFRAMA'])
    expect(perfisDoDestinatario({ uf: 'EX' })).toEqual(['EXTERIOR'])
    expect(perfisDoDestinatario({ indicadorIe: 9, inscEstadual: '123' })).toEqual(['NAO_CONTRIBUINTE'])
  })
})

describe('resolverCenario', () => {
  it('5.101 RJ: CST 00 20%, IPI do produto, PIS/COFINS da natureza', () => {
    const r = resolverCenario(base())
    expect(r.cfop).toBe('5101')
    expect(r.idDest).toBe(1)
    expect(r.regra.icms).toMatchObject({ cst: '00', aliquota: 20 })
    expect(r.regra.ipi).toEqual({ cst: '50', aliquota: 9.75 })
    expect(r.regra.pis.aliquota).toBe(1.65)
  })
  it('6.101: alíquota pela UF de destino, sem FCP', () => {
    const r = resolverCenario(base({ destinatario: { uf: 'BA', perfis: ['CONTRIBUINTE'] }, natureza: { ...venda, fcpAliquota: 2 } }))
    expect(r.cfop).toBe('6101')
    expect(r.regra.icms.aliquota).toBe(7)
    expect(r.regra.fcp).toBeUndefined()
  })
  it('IPI do NCM quando o produto não tem; alíquota do cliente quando informada', () => {
    const r = resolverCenario(base({ produto: { id: 'p', ncm: '49111090' }, ipiAliquotaNcm: 0, destinatario: { uf: 'SP', perfis: ['CONTRIBUINTE'], aliquotaIcmsPropria: 4 } }))
    expect(r.regra.ipi.aliquota).toBe(0)
    expect(r.regra.icms.aliquota).toBe(4)
  })
  it('exterior: CFOP 7.101 e ICMS zerado', () => {
    const r = resolverCenario(base({ destinatario: { uf: 'EX', perfis: ['EXTERIOR'] } }))
    expect(r.cfop).toBe('7101')
    expect(r.idDest).toBe(3)
    expect(r.regra.icms.aliquota).toBe(0)
  })
  it('exceções: NCM mais longo vence o mais curto; produto vence NCM; condições somam', () => {
    const ex: ExcecaoFiscal[] = [
      { id: 'ncm4', ncmPrefixo: '4819', ipiAliquota: 15 },
      { id: 'ncm8', ncmPrefixo: '48192000', ipiAliquota: 0, ipiCst: '51' },
      { id: 'prod', produtoId: 'p1', cBenef: 'RJ818377' },
      { id: 'sp', ufDestino: 'SP', perfil: 'SIMPLES', icmsCst: '90' },
    ]
    const r = resolverCenario(base({ excecoes: ex }))
    expect(r.excecoesAplicadas).toEqual(['ncm4', 'ncm8', 'prod'])
    expect(r.regra.ipi).toEqual({ cst: '51', aliquota: 0 })
    expect(r.cBenef).toBe('RJ818377')
    const sp = resolverCenario(base({ excecoes: ex, destinatario: { uf: 'SP', perfis: ['CONTRIBUINTE', 'SIMPLES'] } }))
    expect(sp.regra.icms.cst).toBe('90')
    expect(sp.regra.icms.aliquota).toBe(12)
  })
  it('CST sem ICMS zera a alíquota; Simples usa CSOSN', () => {
    expect(resolverCenario(base({ natureza: { ...venda, icmsCst: '41' } })).regra.icms.aliquota).toBe(0)
    expect(resolverCenario(base({ regime: RegimeTributario.SIMPLES_NACIONAL })).regra.icms.cst).toBe('101')
  })
  it('sem CFOP para o destino gera aviso', () => {
    const r = resolverCenario(base({ natureza: { ...venda, cfopExterior: null }, destinatario: { uf: 'EX', perfis: ['EXTERIOR'] } }))
    expect(r.avisos.length).toBe(1)
  })
  it('propriedade: exceção que não casa nunca muda o resultado', () => {
    fc.assert(
      fc.property(fc.constantFrom('SP', 'MG', 'BA', 'AM'), fc.double({ min: 0, max: 30, noNaN: true }), (uf, aliq) => {
        const ex: ExcecaoFiscal = { id: 'x', ufDestino: uf, perfil: 'SUFRAMA', icmsAliquota: aliq }
        const dest = { uf: 'RJ', perfis: ['CONTRIBUINTE'] as const }
        expect(excecaoCasa(ex, base().produto, { ...dest, perfis: [...dest.perfis] })).toBe(false)
        const a = resolverCenario(base())
        const b = resolverCenario(base({ excecoes: [ex] }))
        return JSON.stringify(a.regra) === JSON.stringify(b.regra)
      }),
    )
  })
})

describe('valor aproximado sem tabela IBPT (impostos do próprio item)', () => {
  it('reproduz a nota do sistema de referência: ICMS + PIS + COFINS', async () => {
    const { tributosDoProprioItem } = await import('./cenario-fiscal')
    expect(tributosDoProprioItem({ icms: 2019.6, ipi: 0, pis: 244.37, cofins: 1125.59 })).toEqual({
      federal: 1369.96, estadual: 2019.6, municipal: 0, total: 3389.56,
    })
  })
  it('inclui o IPI no federal', async () => {
    const { tributosDoProprioItem } = await import('./cenario-fiscal')
    expect(tributosDoProprioItem({ icms: 1109.64, ipi: 1545.58, pis: 243.25, cofins: 1120.42 })?.total).toBe(4018.89)
  })
  it('sem imposto → nulo (não escreve vTotTrib)', async () => {
    const { tributosDoProprioItem } = await import('./cenario-fiscal')
    expect(tributosDoProprioItem({})).toBeNull()
  })
})
