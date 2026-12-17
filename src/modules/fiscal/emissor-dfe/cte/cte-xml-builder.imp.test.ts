import { describe, it, expect } from 'vitest'
import { buildImp } from './cte-xml-builder'

// NT CT-e 2026.004 v1.02 (produção 14/12/2026): vRec é comparado com vTotDFe (rej. 531).
// Sem <vTotDFe> o autorizador assume 0 e rejeita.
const icms00 = { cst: '00', baseCalculo: 500, aliquota: 12, valor: 60 }

describe('buildImp — vTotDFe', () => {
  it('emite vTotDFe = vTPrest quando não há grupo IBSCBS', () => {
    const xml = buildImp({ icms: icms00, vTotTrib: 60, ibsCbs: null } as any, 500)
    expect(xml).toContain('<vTotDFe>500.00</vTotDFe>')
    expect(xml).not.toContain('<IBSCBS>')
  })

  it('vTotDFe é o último filho de <imp>', () => {
    const xml = buildImp({ icms: icms00 } as any, 750.5)
    expect(xml.trim().endsWith('<vTotDFe>750.50</vTotDFe>\n</imp>')).toBe(true)
  })

  it('usa o vTotDFe informado quando existe (cálculo da reforma)', () => {
    const xml = buildImp({ icms: icms00, vTotDFe: 512.34 } as any, 500)
    expect(xml).toContain('<vTotDFe>512.34</vTotDFe>')
    expect(xml.match(/<vTotDFe>/g)).toHaveLength(1)
  })

  it('vRec <= vTotDFe no caso típico (vRec = vTPrest)', () => {
    const vRec = 500
    const m = buildImp({ icms: icms00 } as any, 500).match(/<vTotDFe>([\d.]+)<\/vTotDFe>/)
    expect(vRec).toBeLessThanOrEqual(Number(m![1]))
  })
})
