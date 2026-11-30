import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  aliquotasDoAno,
  anoBrasilia,
  calcularIbsCbs,
  configPadrao,
  crtDoEnquadramento,
  deveInformarIbsCbs,
  enquadramentoEfetivo,
  validarClassificacao,
  valorTotalDocumento,
} from './reforma-tributaria'
import { buildIBSCBSCTe } from '../emissor-dfe/cte/cte-xml-builder'

describe('enquadramento e CRT', () => {
  it('CRT de cada enquadramento', () => {
    expect(crtDoEnquadramento('MEI')).toBe(4)
    expect(crtDoEnquadramento('SIMPLES')).toBe(1)
    expect(crtDoEnquadramento('SIMPLES_EXCESSO')).toBe(2)
    expect(crtDoEnquadramento('PRESUMIDO')).toBe(3)
    expect(crtDoEnquadramento('REAL')).toBe(3)
  })
  it('campo antigo: 2 = Lucro Presumido vira CRT 3 (e não Simples com excesso)', () => {
    expect(crtDoEnquadramento(enquadramentoEfetivo(null, 2))).toBe(3)
    expect(crtDoEnquadramento(enquadramentoEfetivo(null, 1))).toBe(1)
    expect(crtDoEnquadramento(enquadramentoEfetivo(null, 3))).toBe(3)
    expect(enquadramentoEfetivo('MEI', 3)).toBe('MEI')
    expect(enquadramentoEfetivo('XYZ', 1)).toBe('SIMPLES')
  })
})

describe('quando informar o IBS/CBS', () => {
  it('regime normal: 2026 conforme a opção, 2027 sempre', () => {
    const cfg = configPadrao('REAL')
    expect(deveInformarIbsCbs(cfg, 2025)).toBe(false)
    expect(deveInformarIbsCbs(cfg, 2026)).toBe(false)
    expect(deveInformarIbsCbs({ ...cfg, informarEm2026: true }, 2026)).toBe(true)
    expect(deveInformarIbsCbs({ ...cfg, informarEm2026: false }, 2027)).toBe(true)
  })
  it('Simples/MEI: só destaca em 2027 se optou pelo regime regular', () => {
    for (const e of ['SIMPLES', 'MEI'] as const) {
      const cfg = configPadrao(e)
      expect(deveInformarIbsCbs(cfg, 2026)).toBe(false)
      expect(deveInformarIbsCbs(cfg, 2027)).toBe(false)
      expect(deveInformarIbsCbs({ ...cfg, simplesRegular: true }, 2027)).toBe(true)
    }
    expect(deveInformarIbsCbs(configPadrao('SIMPLES_EXCESSO'), 2027)).toBe(true)
  })
})

describe('alíquotas e cálculo', () => {
  it('padrões de 2026 e 2027 e ajuste por empresa', () => {
    expect(aliquotasDoAno(2026)).toEqual({ cbs: 0.9, ibsUf: 0.1, ibsMun: 0 })
    expect(aliquotasDoAno(2027)).toEqual({ cbs: 11.2, ibsUf: 0.05, ibsMun: 0.05 })
    expect(aliquotasDoAno(2027, { '2027': { cbs: 11.3 } })).toEqual({ cbs: 11.3, ibsUf: 0.05, ibsMun: 0.05 })
    expect(aliquotasDoAno(2030)).toBeNull()
    expect(aliquotasDoAno(2030, { '2030': { cbs: 8.8, ibsUf: 5 } })).toEqual({ cbs: 8.8, ibsUf: 5, ibsMun: 0 })
  })

  it('frete de R$ 1.000 em 2026, Lucro Real, ICMS de R$ 120', () => {
    const g = calcularIbsCbs({ valor: 1000, valorIcms: 120, ano: 2026, cst: '000', cClassTrib: '000001' }, configPadrao('REAL'))!
    // PIS/Cofins sobre (1000 − 120) × 9,25% = 81,40 → base = 1000 − 120 − 81,40 = 798,60
    expect(g.vBC).toBe(798.6)
    expect(g.vCBS).toBe(7.19)
    expect(g.vIBSUF).toBe(0.8)
    expect(g.vIBSMun).toBe(0)
    expect(g.vIBS).toBe(0.8)
    expect(valorTotalDocumento(1000, g, 2026)).toBe(1000)
  })

  it('nota real de 2026 da Wega (6.101): mesma base e mesmos valores do Calcgraf', () => {
    const cfg = configPadrao('REAL')
    const g = calcularIbsCbs({ valor: 22236, valorIcms: 2668.32, valorPisCofins: 322.87 + 1487.14, ano: 2026, cst: '000', cClassTrib: '000001' }, cfg)!
    expect(g.vBC).toBe(17757.67)
    expect(g.vCBS).toBe(159.82)
    expect(g.vIBSUF).toBe(17.76)
    // Sem informar o PIS/Cofins, o percentual do regime chega ao mesmo valor.
    expect(calcularIbsCbs({ valor: 22236, valorIcms: 2668.32, ano: 2026, cst: '000', cClassTrib: '000001' }, cfg)!.vBC).toBe(17757.67)
  })

  it('2027: sem PIS/Cofins na base e tributos somados por fora', () => {
    const g = calcularIbsCbs({ valor: 1000, valorIcms: 120, ano: 2027, cst: '000', cClassTrib: '000001' }, configPadrao('REAL'))!
    expect(g.vBC).toBe(880)
    expect(g.vCBS).toBe(98.56)
    expect(g.vIBS).toBe(0.88)
    expect(valorTotalDocumento(1000, g, 2027)).toBe(1099.44)
  })

  it('CST sem valores leva só CST e classificação', () => {
    const g = calcularIbsCbs({ valor: 1000, ano: 2027, cst: '410', cClassTrib: '410001' }, configPadrao('REAL'))!
    expect(g.vBC).toBe(0)
    expect(g.vCBS).toBe(0)
  })

  it('propriedade: valores nunca negativos e IBS = UF + Município', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1e7, noNaN: true }),
        fc.double({ min: 0, max: 1e7, noNaN: true }),
        fc.constantFrom(2026, 2027, 2028),
        (valor, icms, ano) => {
          const g = calcularIbsCbs({ valor, valorIcms: icms, ano, cst: '000', cClassTrib: '000001' }, configPadrao('PRESUMIDO'))!
          expect(g.vBC).toBeGreaterThanOrEqual(0)
          expect(g.vCBS).toBeGreaterThanOrEqual(0)
          expect(Math.abs(g.vIBS - (g.vIBSUF + g.vIBSMun))).toBeLessThan(0.011)
        },
      ),
    )
  })

  it('classificação tributária', () => {
    expect(validarClassificacao('000', '000001')).toBeNull()
    expect(validarClassificacao('00', '000001')).toBeTruthy()
    expect(validarClassificacao('000', '410001')).toBeTruthy()
  })

  it('ano de Brasília vira 2027 só às 0h de Brasília', () => {
    expect(anoBrasilia(new Date('2027-01-01T02:59:00Z'))).toBe(2026)
    expect(anoBrasilia(new Date('2027-01-01T03:00:00Z'))).toBe(2027)
  })
})

describe('XML do grupo IBSCBS do CT-e', () => {
  it('segue a ordem do leiaute', () => {
    const g = calcularIbsCbs({ valor: 1000, valorIcms: 120, ano: 2026, cst: '000', cClassTrib: '000001' }, configPadrao('REAL'))!
    const xml = buildIBSCBSCTe(g).replace(/\n/g, '')
    expect(xml).toBe(
      '<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>798.60</vBC>' +
        '<gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>0.80</vIBSUF></gIBSUF>' +
        '<gIBSMun><pIBSMun>0.0000</pIBSMun><vIBSMun>0.00</vIBSMun></gIBSMun>' +
        '<vIBS>0.80</vIBS><gCBS><pCBS>0.9000</pCBS><vCBS>7.19</vCBS></gCBS></gIBSCBS></IBSCBS>',
    )
  })
  it('CST sem valores não leva gIBSCBS', () => {
    const xml = buildIBSCBSCTe({ cst: '410', cClassTrib: '410001', vBC: 0, pIBSUF: 0, vIBSUF: 0, pIBSMun: 0, vIBSMun: 0, vIBS: 0, pCBS: 0, vCBS: 0 })
    expect(xml).not.toContain('gIBSCBS')
  })
})
