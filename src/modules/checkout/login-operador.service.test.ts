import { describe, it, expect, vi, beforeEach } from 'vitest'
import bcrypt from 'bcryptjs'

vi.mock('../../lib/prisma', () => ({
  prisma: {
    securityAuditLog: { findMany: vi.fn(), create: vi.fn() },
    usuario: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    funcionario: { findFirst: vi.fn() },
    usuarioEmpresa: { findUnique: vi.fn() },
    logOperadorCheckout: { create: vi.fn() },
  },
}))
vi.mock('../pcp/configuracao-pcp.routes', () => ({ checkoutModoLoginAtivo: vi.fn() }))

import { prisma } from '../../lib/prisma'
import { checkoutModoLoginAtivo } from '../pcp/configuracao-pcp.routes'
import {
  MSG_ACESSO_NAO_HABILITADO,
  MSG_CREDENCIAIS_INVALIDAS,
  loginOperador,
  trocarSenhaOperador,
  ClaimsOperador,
} from './login-operador.service'

const mp = vi.mocked(prisma, true)
const flag = vi.mocked(checkoutModoLoginAtivo)

const SENHA = 'temp123'
const HASH = bcrypt.hashSync(SENHA, 4)
const EMPRESA = 'empresa-a'
const entrada = { email: 'Joao@Wega.com ', senha: SENHA, ip: '10.0.0.1' }

const usuarioDb = (over: Record<string, unknown> = {}) => ({
  id: 'u1', nome: 'João', email: 'joao@wega.com', senha: HASH, status: true, senhaAlterada: false, ...over,
})
const funcionarioDb = (over: Record<string, unknown> = {}) => ({
  id: 'f1', nome: 'João', empresaId: EMPRESA, perfilOperacionalId: 'p1',
  perfilOperacional: { id: 'p1', nome: 'Cortadeira', status: true, setor: 'PCP' },
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  mp.securityAuditLog.findMany.mockResolvedValue([] as never)
  mp.usuario.findMany.mockResolvedValue([usuarioDb()] as never)
  mp.funcionario.findFirst.mockResolvedValue(funcionarioDb() as never)
  mp.usuarioEmpresa.findUnique.mockResolvedValue({ usuarioId: 'u1' } as never)
  flag.mockResolvedValue(true)
})

describe('loginOperador', () => {
  it('registra o dispositivo no log do login e NUNCA bloqueia por causa dele', async () => {
    const resolver = vi.fn().mockResolvedValue('disp-9')
    await loginOperador({ ...entrada, resolverDispositivo: resolver })
    expect(resolver).toHaveBeenCalledWith(EMPRESA)
    expect(mp.logOperadorCheckout.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ acao: 'LOGIN', dispositivoId: 'disp-9' }),
    })
    // aparelho desconhecido (resolver devolve undefined) continua entrando
    await expect(loginOperador({ ...entrada, resolverDispositivo: async () => undefined })).resolves.toBeDefined()
  })

  it('entra com credenciais corretas e devolve claims do Checkout', async () => {
    const r = await loginOperador(entrada)
    expect(r.claims).toMatchObject({
      scope: 'CHECKOUT_LOGIN', usuarioId: 'u1', empresaId: EMPRESA, funcionarioId: 'f1', perfilOperacionalId: 'p1',
    })
    expect(r.operador).toEqual({ funcionarioId: 'f1', nome: 'João', perfilNome: 'Cortadeira' })
  })

  it('normaliza o e-mail antes de buscar', async () => {
    await loginOperador(entrada)
    expect(mp.usuario.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: { equals: 'joao@wega.com', mode: 'insensitive' } } }),
    )
  })

  it('senha temporária (senhaAlterada=false) marca troca pendente; senha definitiva não', async () => {
    expect((await loginOperador(entrada)).trocaSenhaPendente).toBe(true)
    mp.usuario.findMany.mockResolvedValue([usuarioDb({ senhaAlterada: true })] as never)
    expect((await loginOperador(entrada)).trocaSenhaPendente).toBe(false)
  })

  it('senha errada e usuário inexistente respondem IGUAL (401) e registram a falha', async () => {
    const erroSenha = await loginOperador({ ...entrada, senha: 'errada' }).catch((e) => e)
    mp.usuario.findMany.mockResolvedValue([] as never)
    const erroUsuario = await loginOperador(entrada).catch((e) => e)
    expect(erroSenha).toMatchObject({ statusCode: 401, message: MSG_CREDENCIAIS_INVALIDAS })
    expect(erroUsuario).toMatchObject({ statusCode: 401, message: MSG_CREDENCIAIS_INVALIDAS })
    expect(mp.securityAuditLog.create).toHaveBeenCalledTimes(2)
  })

  describe('e-mails que diferem só por maiúsculas (ex.: Caio@x.com ADMIN e caio@x.com OPERADOR)', () => {
    const admin = () => usuarioDb({ id: 'u-admin', email: 'Caio@wega.com', senha: bcrypt.hashSync('senha-do-admin', 4), senhaAlterada: true })
    const operador = () => usuarioDb({ id: 'u-op', email: 'caio@wega.com' })

    it('entra na conta do operador mesmo com o ADMIN de e-mail parecido listado primeiro', async () => {
      mp.usuario.findMany.mockResolvedValue([admin(), operador()] as never)
      const r = await loginOperador({ ...entrada, email: 'caio@wega.com' })
      expect(r.claims.usuarioId).toBe('u-op')
      expect(mp.funcionario.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ usuarioId: 'u-op' }) }),
      )
    })

    it('digitar com maiúscula também chega ao operador quando a senha é a dele', async () => {
      mp.usuario.findMany.mockResolvedValue([operador(), admin()] as never)
      const r = await loginOperador({ ...entrada, email: 'Caio@wega.com' })
      expect(r.claims.usuarioId).toBe('u-op')
    })

    it('com a senha do ADMIN a conta é reconhecida, mas não vira operador (403, não há funcionário)', async () => {
      mp.usuario.findMany.mockResolvedValue([admin(), operador()] as never)
      mp.funcionario.findFirst.mockResolvedValue(null as never)
      await expect(loginOperador({ ...entrada, email: 'Caio@wega.com', senha: 'senha-do-admin' })).rejects.toMatchObject({
        statusCode: 403,
      })
    })

    it('senha que não confere com nenhuma das contas → 401', async () => {
      mp.usuario.findMany.mockResolvedValue([admin(), operador()] as never)
      await expect(loginOperador({ ...entrada, senha: 'errada' })).rejects.toMatchObject({ statusCode: 401 })
    })
  })

  it('usuário inativo é tratado como credencial inválida', async () => {
    mp.usuario.findMany.mockResolvedValue([usuarioDb({ status: false })] as never)
    await expect(loginOperador(entrada)).rejects.toMatchObject({ statusCode: 401 })
  })

  it('bloqueia após 5 falhas do mesmo e-mail em 15 min (429)', async () => {
    const falhas = Array.from({ length: 5 }, (_, i) => ({
      criadoEm: new Date(Date.now() - i * 1000), detalhes: JSON.stringify({ email: 'joao@wega.com' }),
    }))
    mp.securityAuditLog.findMany.mockResolvedValue(falhas as never)
    await expect(loginOperador(entrada)).rejects.toMatchObject({ statusCode: 429 })
    expect(mp.usuario.findMany).not.toHaveBeenCalled()
  })

  it('falhas de OUTRO e-mail não bloqueiam', async () => {
    const falhas = Array.from({ length: 5 }, () => ({
      criadoEm: new Date(), detalhes: JSON.stringify({ email: 'outro@wega.com' }),
    }))
    mp.securityAuditLog.findMany.mockResolvedValue(falhas as never)
    await expect(loginOperador(entrada)).resolves.toBeDefined()
  })

  describe('acesso não habilitado (403, só depois de a senha estar correta)', () => {
    const negado = async () => {
      const e = await loginOperador(entrada).catch((err) => err)
      expect(e).toMatchObject({ statusCode: 403, message: MSG_ACESSO_NAO_HABILITADO })
    }
    it('sem funcionário', async () => { mp.funcionario.findFirst.mockResolvedValue(null as never); await negado() })
    it('funcionário sem perfil', async () => {
      mp.funcionario.findFirst.mockResolvedValue(funcionarioDb({ perfilOperacionalId: null, perfilOperacional: null }) as never)
      await negado()
    })
    it('perfil inativo', async () => {
      mp.funcionario.findFirst.mockResolvedValue(
        funcionarioDb({ perfilOperacional: { id: 'p1', nome: 'X', status: false, setor: 'PCP' } }) as never)
      await negado()
    })
    it('perfil de outro setor (WMS não opera o Checkout)', async () => {
      mp.funcionario.findFirst.mockResolvedValue(
        funcionarioDb({ perfilOperacional: { id: 'p1', nome: 'X', status: true, setor: 'WMS' } }) as never)
      await negado()
    })
    it('usuário sem vínculo com a empresa', async () => { mp.usuarioEmpresa.findUnique.mockResolvedValue(null as never); await negado() })
    it('flag do modo desligada na empresa', async () => { flag.mockResolvedValue(false); await negado() })
  })
})

describe('trocarSenhaOperador', () => {
  const claims = (pendente: boolean): ClaimsOperador => ({
    scope: 'CHECKOUT_LOGIN', usuarioId: 'u1', empresaId: EMPRESA, funcionarioId: 'f1',
    perfilOperacionalId: 'p1', trocaSenhaPendente: pendente,
  })
  beforeEach(() => mp.usuario.findUnique.mockResolvedValue({ senha: HASH, status: true } as never))

  it('exige no mínimo 6 caracteres', async () => {
    await expect(trocarSenhaOperador(claims(true), { novaSenha: '12345' })).rejects.toMatchObject({ statusCode: 400 })
    expect(mp.usuario.update).not.toHaveBeenCalled()
  })

  it('primeiro login (senha temporária) troca sem pedir a senha atual e marca senhaAlterada', async () => {
    const novas = await trocarSenhaOperador(claims(true), { novaSenha: 'nova-senha-1' })
    expect(novas.trocaSenhaPendente).toBe(false)
    const data = mp.usuario.update.mock.calls[0][0].data as { senha: string; senhaAlterada: boolean }
    expect(data.senhaAlterada).toBe(true)
    expect(bcrypt.compareSync('nova-senha-1', data.senha)).toBe(true)
  })

  it('troca voluntária exige a senha atual correta', async () => {
    await expect(trocarSenhaOperador(claims(false), { novaSenha: 'nova-senha-1' })).rejects.toMatchObject({ statusCode: 401 })
    await expect(
      trocarSenhaOperador(claims(false), { senhaAtual: 'errada', novaSenha: 'nova-senha-1' }),
    ).rejects.toMatchObject({ statusCode: 401 })
    await expect(
      trocarSenhaOperador(claims(false), { senhaAtual: SENHA, novaSenha: 'nova-senha-1' }),
    ).resolves.toBeDefined()
  })

  it('recusa nova senha igual à atual', async () => {
    await expect(trocarSenhaOperador(claims(true), { novaSenha: SENHA })).rejects.toMatchObject({ statusCode: 400 })
  })
})
