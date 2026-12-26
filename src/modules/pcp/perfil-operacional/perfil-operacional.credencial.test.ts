import { describe, it, expect, vi, beforeEach } from 'vitest'
import bcrypt from 'bcryptjs'

vi.mock('../../../lib/prisma', () => ({
  prisma: {
    funcionario: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    usuario: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    usuarioEmpresa: { upsert: vi.fn() },
  },
}))

import { prisma } from '../../../lib/prisma'
import { credencialBodySchema, definirCredencialOperador, listarOperadores } from './perfil-operacional.service'

const mp = vi.mocked(prisma, true)
const EMPRESA = 'empresa-a'
const FUNC = 'func-1'
const corpo = (over: Record<string, unknown> = {}) =>
  credencialBodySchema.parse({ email: 'Joao@Wega.com', senhaTemporaria: 'temp123', ...over })

const funcionario = (over: Record<string, unknown> = {}) => ({
  id: FUNC, nome: 'João', usuarioId: null, perfilOperacional: { setor: 'PCP', status: true }, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  mp.funcionario.findFirst.mockResolvedValue(funcionario() as never)
  mp.usuario.findFirst.mockResolvedValue(null as never)
  mp.usuario.create.mockResolvedValue({ id: 'u-novo' } as never)
})

describe('credencialBodySchema', () => {
  it('normaliza o e-mail e exige senha de ao menos 6 caracteres', () => {
    expect(corpo().email).toBe('joao@wega.com')
    expect(() => corpo({ senhaTemporaria: '12345' })).toThrow()
    expect(() => corpo({ email: 'sem-arroba' })).toThrow()
  })
})

describe('definirCredencialOperador: criação', () => {
  it('cria o Usuario OPERADOR com senha TEMPORÁRIA em hash, acesso restrito e liga ao funcionário', async () => {
    const r = await definirCredencialOperador(EMPRESA, FUNC, corpo())
    expect(r).toEqual({ usuarioId: 'u-novo', email: 'joao@wega.com', senhaTemporaria: true })

    const data = mp.usuario.create.mock.calls[0][0].data as { senha: string; senhaAlterada: boolean; perfil: string }
    expect(data.perfil).toBe('OPERADOR')
    expect(data.senhaAlterada).toBe(false)
    expect(data.senha).not.toBe('temp123')
    expect(bcrypt.compareSync('temp123', data.senha)).toBe(true)

    // acesso ao ERP restrito ao módulo do setor, nunca '*'
    expect(mp.usuarioEmpresa.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: { usuarioId: 'u-novo', empresaId: EMPRESA, modulos: 'CHECKOUT' } }),
    )
    expect(mp.funcionario.update).toHaveBeenCalledWith({ where: { id: FUNC }, data: { usuarioId: 'u-novo' } })
  })

  it('perfil WMS concede só o módulo WMS', async () => {
    mp.funcionario.findFirst.mockResolvedValue(funcionario({ perfilOperacional: { setor: 'WMS', status: true } }) as never)
    await definirCredencialOperador(EMPRESA, FUNC, corpo())
    expect(mp.usuarioEmpresa.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ modulos: 'WMS' }) }),
    )
  })

  it('e-mail que já pertence a outro usuário é recusado (409) e nada é alterado', async () => {
    mp.usuario.findFirst.mockResolvedValue({ id: 'admin-1' } as never)
    await expect(definirCredencialOperador(EMPRESA, FUNC, corpo())).rejects.toMatchObject({ statusCode: 409 })
    expect(mp.usuario.create).not.toHaveBeenCalled()
    expect(mp.usuario.update).not.toHaveBeenCalled()
    expect(mp.funcionario.update).not.toHaveBeenCalled()
  })

  it('sem e-mail na criação → 400', async () => {
    await expect(definirCredencialOperador(EMPRESA, FUNC, corpo({ email: undefined }))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('funcionário sem perfil não ganha login (400)', async () => {
    mp.funcionario.findFirst.mockResolvedValue(funcionario({ perfilOperacional: null }) as never)
    await expect(definirCredencialOperador(EMPRESA, FUNC, corpo())).rejects.toMatchObject({ statusCode: 400 })
    expect(mp.usuario.create).not.toHaveBeenCalled()
  })

  it('funcionário de outra empresa → 404 (filtra por empresaId)', async () => {
    mp.funcionario.findFirst.mockResolvedValue(null as never)
    await expect(definirCredencialOperador(EMPRESA, FUNC, corpo())).rejects.toMatchObject({ statusCode: 404 })
    expect(mp.funcionario.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: FUNC, empresaId: EMPRESA } }))
  })
})

describe('definirCredencialOperador: redefinição', () => {
  beforeEach(() => {
    mp.funcionario.findFirst.mockResolvedValue(funcionario({ usuarioId: 'u1' }) as never)
    mp.usuario.findUnique.mockResolvedValue({ id: 'u1', email: 'joao@wega.com', perfil: 'OPERADOR' } as never)
  })

  it('troca a senha e volta a ser temporária (senhaAlterada=false)', async () => {
    await definirCredencialOperador(EMPRESA, FUNC, corpo({ email: undefined, senhaTemporaria: 'nova-temp-9' }))
    const { data } = mp.usuario.update.mock.calls[0][0] as { data: { senha: string; senhaAlterada: boolean; email?: string } }
    expect(data.senhaAlterada).toBe(false)
    expect(bcrypt.compareSync('nova-temp-9', data.senha)).toBe(true)
    expect(data.email).toBeUndefined()
  })

  it('NÃO mexe em usuário que não é OPERADOR (supervisor/admin) → 409', async () => {
    mp.usuario.findUnique.mockResolvedValue({ id: 'u1', email: 'sup@wega.com', perfil: 'SUPERVISOR' } as never)
    await expect(definirCredencialOperador(EMPRESA, FUNC, corpo())).rejects.toMatchObject({ statusCode: 409 })
    expect(mp.usuario.update).not.toHaveBeenCalled()
  })

  it('trocar para e-mail de outro usuário → 409', async () => {
    mp.usuario.findFirst.mockResolvedValue({ id: 'outro' } as never)
    await expect(definirCredencialOperador(EMPRESA, FUNC, corpo({ email: 'outro@wega.com' }))).rejects.toMatchObject({ statusCode: 409 })
    expect(mp.usuario.update).not.toHaveBeenCalled()
  })

  it('não amplia um vínculo existente com a empresa (update vazio no upsert)', async () => {
    await definirCredencialOperador(EMPRESA, FUNC, corpo({ email: undefined }))
    expect(mp.usuarioEmpresa.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: {} }))
  })
})

describe('listarOperadores', () => {
  it('filtra por empresa e nunca devolve senha nem hash', async () => {
    mp.funcionario.findMany.mockResolvedValue([
      { id: 'f1', nome: 'A', codigo: 1, matricula: '1', status: true, perfilOperacionalId: 'p1', usuarioId: 'u1' },
      { id: 'f2', nome: 'B', codigo: 2, matricula: '2', status: true, perfilOperacionalId: null, usuarioId: null },
    ] as never)
    mp.usuario.findMany.mockResolvedValue([
      { id: 'u1', email: 'a@wega.com', perfil: 'OPERADOR', senhaAlterada: false, status: true },
    ] as never)
    const r = await listarOperadores(EMPRESA)
    expect(mp.funcionario.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { empresaId: EMPRESA } }))
    expect(mp.usuario.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['u1'] }, empresas: { some: { empresaId: EMPRESA } } } }),
    )
    expect(r[0].login).toEqual({ email: 'a@wega.com', senhaTemporaria: true, ativo: true, perfilUsuario: 'OPERADOR' })
    expect(r[1].login).toBeNull()
    expect(JSON.stringify(r)).not.toMatch(/senha"|hash/i)
  })
})
