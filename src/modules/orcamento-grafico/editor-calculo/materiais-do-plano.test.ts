import { describe, expect, it } from 'vitest'
import { consumosDosMateriaisDoPlano, idsDeMateriaisDosAcabamentos, type CadastroMaterialPlano } from './materiais-do-plano'

const cadastro = new Map<string, CadastroMaterialPlano>([
  ['cola-branca', { nome: 'Cola Branca', unidade: 'KG', natureza: 'COLA', preco: 29.15, consumoGM2: null, consumoGMLinear: null }],
  ['cola-vegetal', { nome: 'Cola Vegetal Acoplagem', unidade: 'KG', natureza: 'COLA', preco: 10, consumoGM2: 20, consumoGMLinear: null }],
  ['sem-preco', { nome: 'Sem preço', unidade: 'KG', natureza: 'COLA', preco: null, consumoGM2: 20, consumoGMLinear: null }],
])

describe('consumosDosMateriaisDoPlano', () => {
  it('linha de cola (tipo 3) usa a medida da atividade: 450.000 × 0,13 m × 0,3 g/m = 17,55 kg', () => {
    const r = consumosDosMateriaisDoPlano(
      [{ medidaMm: 130, materiais: [{ materialId: 'cola-branca', tipoParam: 3, param1: null }] }],
      cadastro,
      { tiragem: 450000, areaImpressaM2: 0 },
    )
    expect(r).toHaveLength(1)
    expect(r[0].quantidade).toBeCloseTo(17.55, 4)
    expect(r[0].valorUnitario).toBe(29.15)
  })

  it('cobertura (tipo 1) em KG usa o consumo g/m² do cadastro', () => {
    const r = consumosDosMateriaisDoPlano(
      [{ materiais: [{ materialId: 'cola-vegetal', tipoParam: 1, param1: 100, param2: 0 }] }],
      cadastro,
      { tiragem: 3000, areaImpressaM2: 1000 },
    )
    expect(r).toHaveLength(1)
    expect(r[0].quantidade).toBeGreaterThan(0)
  })

  it('não cobra material já cobrado no item nem material sem preço; não repete', () => {
    const r = consumosDosMateriaisDoPlano(
      [
        { medidaMm: 130, materiais: [{ materialId: 'cola-branca', tipoParam: 3 }] },
        { medidaMm: 130, materiais: [{ materialId: 'cola-branca', tipoParam: 3 }] },
        { materiais: [{ materialId: 'sem-preco', tipoParam: 1, param1: 100 }] },
        { materiais: [{ materialId: 'cola-vegetal', tipoParam: 1, param1: 100 }] },
      ],
      cadastro,
      { tiragem: 1000, areaImpressaM2: 100, jaComputados: new Set(['cola-vegetal']) },
    )
    expect(r.map((c) => c.materialAcabamentoId)).toEqual(['cola-branca'])
  })

  it('ids citados', () => {
    expect(idsDeMateriaisDosAcabamentos([{ materiais: [{ materialId: 'a' }, { materialId: 'b' }] }, { materiais: null }])).toEqual(['a', 'b'])
  })
})
