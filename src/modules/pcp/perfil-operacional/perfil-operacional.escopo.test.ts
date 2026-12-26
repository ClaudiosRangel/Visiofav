import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../lib/prisma', () => ({
  prisma: {
    perfilOperacional: { findFirst: vi.fn() },
    centroProducao: { findMany: vi.fn() },
    funcionario: { findFirst: vi.fn() },
    usuario: { findUnique: vi.fn() },
    usuarioEmpresa: { updateMany: vi.fn() },
  },
}))

import { prisma } from '../../../lib/prisma'
import { resolverMaquinasDoPerfil, restringirModulosDoOperador } from './perfil-operacional.service'

const mp = vi.mocked(prisma, true)
const EMPRESA = 'empresa-a'
const perfilComEscopo = (maquinaIds: string[], tipoIds: string[]) => ({
  maquinas: maquinaIds.map((centroProducaoId) => ({ centroProducaoId })),
  tiposProcesso: tipoIds.map((tipoProcessoId) => ({ tipoProcessoId })),
})

beforeEach(() => {
  vi.clearAllMocks()
  mp.centroProducao.findMany.mockResolvedValue([] as never)
})

describe('resolverMaquinasDoPerfil', () => {
  const whereUsado = () => (mp.centroProducao.findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where

  it('só máquinas marcadas: libera exatamente elas, ativas e disponíveis para programação', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue(perfilComEscopo(['m1', 'm2'], []) as never)
    await resolverMaquinasDoPerfil(EMPRESA, 'p1')
    expect(whereUsado()).toEqual({
      empresaId: EMPRESA, status: true, disponivelProgramacao: true, id: { in: ['m1', 'm2'] },
    })
  })

  it('máquinas + tipos: a máquina precisa ser de um dos tipos (interseção)', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue(perfilComEscopo(['m1'], ['t1']) as never)
    await resolverMaquinasDoPerfil(EMPRESA, 'p1')
    expect(whereUsado()).toMatchObject({ id: { in: ['m1'] }, tipoProcessoId: { in: ['t1'] } })
  })

  it('só tipos: libera todas as máquinas desses tipos', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue(perfilComEscopo([], ['t1', 't2']) as never)
    await resolverMaquinasDoPerfil(EMPRESA, 'p1')
    const w = whereUsado()
    expect(w.tipoProcessoId).toEqual({ in: ['t1', 't2'] })
    expect(w.id).toBeUndefined()
  })

  it('sem máquinas e sem tipos: não libera nada e nem consulta centros', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue(perfilComEscopo([], []) as never)
    expect(await resolverMaquinasDoPerfil(EMPRESA, 'p1')).toEqual([])
    expect(mp.centroProducao.findMany).not.toHaveBeenCalled()
  })

  it('perfil inativo ou de outra empresa: nada liberado', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue(null as never)
    expect(await resolverMaquinasDoPerfil(EMPRESA, 'p1')).toEqual([])
    expect(mp.perfilOperacional.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'p1', empresaId: EMPRESA, status: true } }),
    )
  })
})

describe('restringirModulosDoOperador', () => {
  beforeEach(() => {
    mp.funcionario.findFirst.mockResolvedValue({ usuarioId: 'u1' } as never)
    mp.perfilOperacional.findFirst.mockResolvedValue({ setor: 'PCP' } as never)
    mp.usuario.findUnique.mockResolvedValue({ perfil: 'OPERADOR' } as never)
  })

  it('operador com perfil PCP sai de "*" para CHECKOUT, só no vínculo da empresa e só se for "*"', async () => {
    await restringirModulosDoOperador(EMPRESA, 'f1', 'p1')
    expect(mp.usuarioEmpresa.updateMany).toHaveBeenCalledWith({
      where: { usuarioId: 'u1', empresaId: EMPRESA, modulos: '*' },
      data: { modulos: 'CHECKOUT' },
    })
  })

  it('perfil WMS mantém o módulo WMS (coletor)', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue({ setor: 'WMS' } as never)
    await restringirModulosDoOperador(EMPRESA, 'f1', 'p1')
    expect(mp.usuarioEmpresa.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { modulos: 'WMS' } }),
    )
  })

  it.each(['ADMIN', 'SUPER_ADMIN', 'SUPERVISOR'])('não mexe no acesso de %s', async (perfil) => {
    mp.usuario.findUnique.mockResolvedValue({ perfil } as never)
    await restringirModulosDoOperador(EMPRESA, 'f1', 'p1')
    expect(mp.usuarioEmpresa.updateMany).not.toHaveBeenCalled()
  })

  it('funcionário sem usuário ligado: nada a fazer', async () => {
    mp.funcionario.findFirst.mockResolvedValue({ usuarioId: null } as never)
    await restringirModulosDoOperador(EMPRESA, 'f1', 'p1')
    expect(mp.usuarioEmpresa.updateMany).not.toHaveBeenCalled()
  })

  it('consulta funcionário e perfil sempre com empresaId explícito', async () => {
    await restringirModulosDoOperador(EMPRESA, 'f1', 'p1')
    expect(mp.funcionario.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'f1', empresaId: EMPRESA } }))
    expect(mp.perfilOperacional.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p1', empresaId: EMPRESA } }))
  })
})
