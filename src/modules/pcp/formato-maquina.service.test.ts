import { describe, expect, it, vi } from 'vitest'
vi.mock('../../lib/prisma', () => ({ prisma: {} }))
import { folhaCabe, folhaDaEtapa, motivoForaDoFormato, parseFormato } from './formato-maquina.service'

const L = (minL: number | null, minA: number | null, maxL: number | null, maxA: number | null) =>
  ({ minLarguraMm: minL, minAlturaMm: minA, maxLarguraMm: maxL, maxAlturaMm: maxA })

describe('formato mínimo e máximo da máquina', () => {
  it('lê os formatos do PDF e do orçamento', () => {
    expect(parseFormato('600 x 910')).toEqual({ largura: 600, altura: 910 })
    expect(parseFormato('72,0 x 100,0 cm')).toEqual({ largura: 720, altura: 1000 })
    expect(parseFormato('650x1225 mm')).toEqual({ largura: 650, altura: 1225 })
    expect(parseFormato('sem formato')).toBeNull()
    expect(parseFormato(null)).toBeNull()
  })

  it('cabe dentro do mínimo e do máximo, em qualquer orientação', () => {
    const cd5 = L(300, 400, 720, 1020)
    expect(folhaCabe({ largura: 650, altura: 1000 }, cd5)).toBe(true)
    expect(folhaCabe({ largura: 1000, altura: 650 }, cd5)).toBe(true) // girada
    expect(folhaCabe({ largura: 650, altura: 1225 }, cd5)).toBe(false) // maior que o máximo
    expect(folhaCabe({ largura: 200, altura: 300 }, cd5)).toBe(false) // menor que o mínimo
    expect(folhaCabe({ largura: 720, altura: 1020 }, cd5)).toBe(true) // exatamente no limite
  })

  it('máquina sem limite ou folha desconhecida não bloqueia', () => {
    expect(motivoForaDoFormato({ largura: 5000, altura: 5000 }, L(null, null, null, null), 'X')).toBeNull()
    expect(motivoForaDoFormato(null, L(300, 400, 720, 1020), 'X')).toBeNull()
    // só máximo cadastrado
    expect(folhaCabe({ largura: 100, altura: 100 }, L(null, null, 720, 1020))).toBe(true)
  })

  it('a mensagem explica e orienta a trocar a máquina ou o formato', () => {
    const msg = motivoForaDoFormato({ largura: 650, altura: 1225 }, L(300, 400, 720, 1020), '10 - CD - 5 cores')!
    expect(msg).toContain('650 x 1.225 mm')
    expect(msg).toContain('"10 - CD - 5 cores"')
    expect(msg).toContain('mínimo 300 x 400')
    expect(msg).toContain('máximo 720 x 1.020')
    expect(msg).toContain('Troque a máquina ou o formato da folha')
  })

  it('folha da etapa: plano primeiro, depois a tag [Formato] da OP', () => {
    expect(folhaDaEtapa('780 x 480', '[Formato] 600 x 910')).toEqual({ largura: 780, altura: 480 })
    expect(folhaDaEtapa(null, '[Cliente] X\n[Formato] 600 x 910\n[Cores] 4x0')).toEqual({ largura: 600, altura: 910 })
    expect(folhaDaEtapa(null, '[Cliente] X')).toBeNull()
  })
})
