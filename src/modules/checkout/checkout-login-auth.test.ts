import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../lib/prisma', () => ({
  prisma: {
    funcionario: { findFirst: vi.fn() },
    usuario: { findUnique: vi.fn() },
  },
}))
vi.mock('../pcp/configuracao-pcp.routes', () => ({ checkoutModoLoginAtivo: vi.fn() }))
vi.mock('../pcp/perfil-operacional/perfil-operacional.service', async () => {
  const real = await vi.importActual<typeof import('../pcp/perfil-operacional/perfil-operacional.service')>(
    '../pcp/perfil-operacional/perfil-operacional.service',
  )
  return { ...real, resolverMaquinasDoPerfil: vi.fn() }
})

import { prisma } from '../../lib/prisma'
import { checkoutModoLoginAtivo } from '../pcp/configuracao-pcp.routes'
import { resolverMaquinasDoPerfil, montarConfiguracao } from '../pcp/perfil-operacional/perfil-operacional.service'
import {
  autenticarOperadorLogin,
  exigirAcao,
  exigirModoTerminal,
  validarOperadorLogin,
} from './checkout-login-auth'

const mp = vi.mocked(prisma, true)
const flag = vi.mocked(checkoutModoLoginAtivo)
const maquinas = vi.mocked(resolverMaquinasDoPerfil)

const payload = {
  scope: 'CHECKOUT_LOGIN', usuarioId: 'u1', empresaId: 'emp-a', funcionarioId: 'f1',
  perfilOperacionalId: 'p1', trocaSenhaPendente: false,
}
const perfilDb = (over: Record<string, unknown> = {}) => ({
  perfilOperacional: {
    nome: 'Cortadeira', status: true, setor: 'PCP',
    configuracao: montarConfiguracao({ setor: 'PCP', acoesPcp: { apontar: false } }), ...over,
  },
})

function fakeReply() {
  const reply = { statusCode: 0, body: undefined as unknown, status(c: number) { this.statusCode = c; return this }, send(b: unknown) { this.body = b; return this } }
  return reply
}
const fakeRequest = (headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  ({ headers, checkoutUser: undefined, ...extra }) as never

beforeEach(() => {
  vi.clearAllMocks()
  mp.funcionario.findFirst.mockResolvedValue(perfilDb() as never)
  mp.usuario.findUnique.mockResolvedValue({ status: true } as never)
  flag.mockResolvedValue(true)
  maquinas.mockResolvedValue([{ id: 'c1' }] as never)
})

describe('validarOperadorLogin', () => {
  it('revalida no banco filtrando por empresa e usuário do token', async () => {
    const r = await validarOperadorLogin(payload)
    expect(r.ok).toBe(true)
    expect(mp.funcionario.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'f1', empresaId: 'emp-a', usuarioId: 'u1', status: true, perfilOperacionalId: 'p1' },
      }),
    )
  })

  it('token incompleto → 403', async () => {
    expect(await validarOperadorLogin({ ...payload, funcionarioId: undefined })).toMatchObject({ ok: false, status: 403 })
  })

  it.each([
    ['funcionário inativado ou perfil trocado', () => mp.funcionario.findFirst.mockResolvedValue(null as never)],
    ['perfil inativo', () => mp.funcionario.findFirst.mockResolvedValue(perfilDb({ status: false }) as never)],
    ['perfil de outro setor', () => mp.funcionario.findFirst.mockResolvedValue(perfilDb({ setor: 'WMS' }) as never)],
    ['flag do modo desligada', () => flag.mockResolvedValue(false)],
  ])('bloqueia na hora quando %s', async (_n, preparar) => {
    preparar()
    expect(await validarOperadorLogin(payload)).toMatchObject({ ok: false, status: 403 })
  })

  it('usuário inativo → 401', async () => {
    mp.usuario.findUnique.mockResolvedValue({ status: false } as never)
    expect(await validarOperadorLogin(payload)).toMatchObject({ ok: false, status: 401 })
  })
})

describe('autenticarOperadorLogin', () => {
  const opcoes = { exigeCentro: true, permitirTrocaPendente: false }

  it('monta checkoutUser do Modo Login com a máquina informada', async () => {
    const req = fakeRequest({ 'x-centro-id': 'c1' })
    const reply = fakeReply()
    await autenticarOperadorLogin(req, reply as never, payload, opcoes)
    expect(reply.statusCode).toBe(0)
    expect((req as any).checkoutUser).toMatchObject({
      modo: 'LOGIN', empresaId: 'emp-a', centroProducaoId: 'c1', funcionarioId: 'f1',
      autenticadaPorUsuarioId: 'u1', perfilOperacionalId: 'p1', sessaoTerminalId: '',
    })
    expect((req as any).checkoutUser.acoes.apontar).toBe(false)
  })

  it('sem x-centro-id → 400', async () => {
    const reply = fakeReply()
    await autenticarOperadorLogin(fakeRequest(), reply as never, payload, opcoes)
    expect(reply.statusCode).toBe(400)
  })

  it('máquina fora do perfil → 403, mesmo em chamada direta', async () => {
    const reply = fakeReply()
    await autenticarOperadorLogin(fakeRequest({ 'x-centro-id': 'outra' }), reply as never, payload, opcoes)
    expect(reply.statusCode).toBe(403)
  })

  it('consulta as máquinas do perfil na empresa do token', async () => {
    await autenticarOperadorLogin(fakeRequest({ 'x-centro-id': 'c1' }), fakeReply() as never, payload, opcoes)
    expect(maquinas).toHaveBeenCalledWith('emp-a', 'p1')
  })

  it('senha temporária pendente → 403, exceto na rota de troca de senha', async () => {
    const pendente = { ...payload, trocaSenhaPendente: true }
    const bloqueada = fakeReply()
    await autenticarOperadorLogin(fakeRequest(), bloqueada as never, pendente, { exigeCentro: false, permitirTrocaPendente: false })
    expect(bloqueada.statusCode).toBe(403)
    const liberada = fakeReply()
    await autenticarOperadorLogin(fakeRequest(), liberada as never, pendente, { exigeCentro: false, permitirTrocaPendente: true })
    expect(liberada.statusCode).toBe(0)
  })

  it('rotas sem máquina não exigem x-centro-id', async () => {
    const reply = fakeReply()
    await autenticarOperadorLogin(fakeRequest(), reply as never, payload, { exigeCentro: false, permitirTrocaPendente: false })
    expect(reply.statusCode).toBe(0)
  })
})

describe('exigirAcao', () => {
  const acoes = { iniciar: true, pausar: true, apontar: false, concluir: true, finalizar: false }

  it('Modo Terminal: não interfere (comportamento atual preservado)', async () => {
    const reply = fakeReply()
    await exigirAcao('apontar')(fakeRequest({}, { checkoutUser: { empresaId: 'e' } }), reply as never)
    expect(reply.statusCode).toBe(0)
  })

  it('Modo Login: nega ação que o perfil não libera (403)', async () => {
    const reply = fakeReply()
    await exigirAcao('apontar')(fakeRequest({}, { checkoutUser: { modo: 'LOGIN', acoes } }), reply as never)
    expect(reply.statusCode).toBe(403)
  })

  it('Modo Login: permite ação liberada', async () => {
    const reply = fakeReply()
    await exigirAcao('iniciar')(fakeRequest({}, { checkoutUser: { modo: 'LOGIN', acoes } }), reply as never)
    expect(reply.statusCode).toBe(0)
  })
})

describe('exigirModoTerminal', () => {
  it('bloqueia no Modo Login e libera no Terminal', async () => {
    const login = fakeReply()
    await exigirModoTerminal(fakeRequest({}, { checkoutUser: { modo: 'LOGIN' } }), login as never)
    expect(login.statusCode).toBe(403)
    const terminal = fakeReply()
    await exigirModoTerminal(fakeRequest({}, { checkoutUser: {} }), terminal as never)
    expect(terminal.statusCode).toBe(0)
  })
})
