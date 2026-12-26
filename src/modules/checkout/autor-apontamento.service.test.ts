import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../lib/prisma', () => ({
  prisma: {
    funcionario: { findFirst: vi.fn() },
    usuario: { findFirst: vi.fn() },
  },
}))
vi.mock('./checkout.service', () => ({
  CheckoutError: class CheckoutError extends Error {
    statusCode: number
    constructor(statusCode: number, message: string) {
      super(message)
      this.statusCode = statusCode
    }
  },
}))

import { prisma } from '../../lib/prisma'
import { resolverAutor, resolverAutorDaRequisicao, validarAutorDaEmpresa } from './autor-apontamento.service'

const mp = vi.mocked(prisma, true)
const EMPRESA_A = 'empresa-a'

beforeEach(() => {
  vi.clearAllMocks()
  mp.funcionario.findFirst.mockResolvedValue(null as never)
  mp.usuario.findFirst.mockResolvedValue(null as never)
})

describe('resolverAutor', () => {
  it('resolve Funcionario da empresa filtrando por empresaId explícito', async () => {
    mp.funcionario.findFirst.mockResolvedValue({ id: 'f1', nome: 'Operador' } as never)
    const r = await resolverAutor(EMPRESA_A, 'f1')
    expect(r).toEqual({ id: 'f1', nome: 'Operador', tipo: 'FUNCIONARIO' })
    expect(mp.funcionario.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'f1', empresaId: EMPRESA_A } }),
    )
  })

  it('cai para Usuario com vínculo na empresa quando não é Funcionario', async () => {
    mp.usuario.findFirst.mockResolvedValue({ id: 'u1', nome: 'Supervisor' } as never)
    const r = await resolverAutor(EMPRESA_A, 'u1')
    expect(r).toEqual({ id: 'u1', nome: 'Supervisor', tipo: 'USUARIO' })
    expect(mp.usuario.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u1', empresas: { some: { empresaId: EMPRESA_A } } },
      }),
    )
  })

  it('retorna null quando o id não pertence à empresa', async () => {
    expect(await resolverAutor(EMPRESA_A, 'x')).toBeNull()
  })
})

describe('resolverAutorDaRequisicao', () => {
  it('Modo Login: usa SEMPRE o funcionário do token e ignora o corpo (sem consultar o banco)', async () => {
    const autor = await resolverAutorDaRequisicao(
      { modo: 'LOGIN', empresaId: EMPRESA_A, funcionarioId: 'f-token' },
      'f-forjado-no-corpo',
    )
    expect(autor).toBe('f-token')
    expect(mp.funcionario.findFirst).not.toHaveBeenCalled()
  })

  it('Modo Terminal: devolve o id do corpo depois de validar a empresa', async () => {
    mp.funcionario.findFirst.mockResolvedValue({ id: 'f1', nome: 'Op' } as never)
    expect(await resolverAutorDaRequisicao({ empresaId: EMPRESA_A }, 'f1')).toBe('f1')
  })

  it('Modo Terminal: id de outra empresa é recusado', async () => {
    await expect(resolverAutorDaRequisicao({ empresaId: EMPRESA_A }, 'f-outra')).rejects.toMatchObject({
      statusCode: 400,
    })
  })

  it('Modo Terminal: sem id no corpo devolve undefined (a rota decide o fallback, como antes)', async () => {
    expect(await resolverAutorDaRequisicao({ empresaId: EMPRESA_A }, undefined)).toBeUndefined()
  })
})

describe('validarAutorDaEmpresa', () => {
  it('aceita funcionário da mesma empresa', async () => {
    mp.funcionario.findFirst.mockResolvedValue({ id: 'f1', nome: 'Op' } as never)
    await expect(validarAutorDaEmpresa(EMPRESA_A, 'f1')).resolves.toBeUndefined()
  })

  it('aceita usuário com acesso à empresa (comportamento legado do campo)', async () => {
    mp.usuario.findFirst.mockResolvedValue({ id: 'u1', nome: 'Sup' } as never)
    await expect(validarAutorDaEmpresa(EMPRESA_A, 'u1')).resolves.toBeUndefined()
  })

  it('recusa funcionário de outra empresa com 400', async () => {
    await expect(validarAutorDaEmpresa(EMPRESA_A, 'f-outra-empresa')).rejects.toMatchObject({
      statusCode: 400,
    })
  })

  it('não consulta o banco quando funcionarioId não é informado (fallback preservado)', async () => {
    await expect(validarAutorDaEmpresa(EMPRESA_A, undefined)).resolves.toBeUndefined()
    await expect(validarAutorDaEmpresa(EMPRESA_A, null)).resolves.toBeUndefined()
    expect(mp.funcionario.findFirst).not.toHaveBeenCalled()
    expect(mp.usuario.findFirst).not.toHaveBeenCalled()
  })
})
