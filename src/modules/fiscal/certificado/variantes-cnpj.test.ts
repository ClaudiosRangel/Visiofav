import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/prisma', () => ({ prisma: {} }))

import { variantesCnpj } from './certificado.service'

describe('CNPJ do certificado com ou sem máscara', () => {
  it('formatado na empresa casa com o certificado só em dígitos (e vice-versa)', () => {
    expect(variantesCnpj('23.787.041/0001-75')).toEqual(expect.arrayContaining(['23787041000175', '23.787.041/0001-75']))
    expect(variantesCnpj('23787041000175')).toEqual(expect.arrayContaining(['23787041000175', '23.787.041/0001-75']))
  })
  it('vazio não gera forma', () => {
    expect(variantesCnpj(null)).toEqual([])
  })
})
