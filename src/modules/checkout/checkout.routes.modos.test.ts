/**
 * Teste de ROTA do Checkout nos dois modos (spec checkout-perfil-operacional, tarefa 6.5).
 *
 * Sobe um Fastify de verdade (JWT, multipart, as rotas reais do Checkout e do login do operador),
 * com o banco e os services de negócio mockados. Prova duas coisas:
 *  1. Modo Terminal (flag desligada, como hoje): o contrato das rotas não mudou.
 *  2. Modo Login: o operador vem do token, a máquina e as ações seguem o perfil e o token não abre o ERP.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import jwt from '@fastify/jwt'
import multipart from '@fastify/multipart'
import bcrypt from 'bcryptjs'

vi.mock('../../lib/prisma', () => ({
  prisma: {
    securityAuditLog: { findMany: vi.fn(), create: vi.fn() },
    usuario: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    funcionario: { findFirst: vi.fn() },
    usuarioEmpresa: { findUnique: vi.fn() },
    logOperadorCheckout: { create: vi.fn() },
    perfilOperacional: { findFirst: vi.fn() },
    centroProducao: { findMany: vi.fn() },
    dispositivoOperacional: { upsert: vi.fn() },
  },
}))
vi.mock('./sessao-terminal.service', async () => ({
  ...(await vi.importActual<object>('./sessao-terminal.service')),
  sessaoEstaAtiva: vi.fn().mockResolvedValue(true),
}))
vi.mock('../pcp/configuracao-pcp.routes', async () => ({
  ...(await vi.importActual<object>('../pcp/configuracao-pcp.routes')),
  checkoutModoLoginAtivo: vi.fn(),
}))
vi.mock('../pcp/etapa-operacional.service', async () => ({
  ...(await vi.importActual<object>('../pcp/etapa-operacional.service')),
  iniciarEtapa: vi.fn(),
}))
vi.mock('./checkout.service', async () => ({
  ...(await vi.importActual<object>('./checkout.service')),
  buscarEtapaDoTerminal: vi.fn().mockResolvedValue({ id: 'et1' }),
  listarPainelCheckout: vi.fn(),
  dadosDaSessaoCheckout: vi.fn(),
  registrarApontamentoProducao: vi.fn(),
}))

import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { checkoutModoLoginAtivo } from '../pcp/configuracao-pcp.routes'
import { iniciarEtapa } from '../pcp/etapa-operacional.service'
import { checkoutRoutes } from './checkout.routes'
import { loginOperadorRoutes } from './login-operador.routes'
import { dadosDaSessaoCheckout, listarPainelCheckout, registrarApontamentoProducao } from './checkout.service'

const mp = vi.mocked(prisma, true)
const flag = vi.mocked(checkoutModoLoginAtivo)
const iniciar = vi.mocked(iniciarEtapa)

const EMPRESA = 'empresa-a'
const ETAPA = '11111111-1111-4111-8111-111111111111'
const FUNC_OUTRA_EMPRESA = '99999999-9999-4999-8999-999999999999'
const SENHA_TEMP = 'temp123'
const HASH = bcrypt.hashSync(SENHA_TEMP, 4)
const MAQUINA = { id: 'centro-liberado', codigo: 'CT-1', descricao: 'Cortadeira', tipoProcessoId: 't1', tipoProcesso: { codigo: 'COR', descricao: 'Corte' } }

let app: FastifyInstance

beforeAll(async () => {
  app = Fastify()
  await app.register(jwt, { secret: 'segredo-de-teste' })
  await app.register(multipart)
  await app.register(checkoutRoutes, { prefix: '/api/checkout' })
  await app.register(loginOperadorRoutes, { prefix: '/api/checkout' })
  // Rota qualquer do ERP, protegida pelo `authenticate` real.
  app.get('/erp', { onRequest: authenticate }, async () => ({ ok: true }))
  await app.ready()
})
afterAll(() => app.close())

function tokenTerminal() {
  return app.jwt.sign({
    scope: 'CHECKOUT_OPERADOR', sessaoTerminalId: 's1', empresaId: EMPRESA,
    centroProducaoId: 'centro-do-terminal', autenticadaPorUsuarioId: 'usuario-supervisor',
  })
}
function tokenOperador(over: Record<string, unknown> = {}) {
  return app.jwt.sign({
    scope: 'CHECKOUT_LOGIN', usuarioId: 'u1', empresaId: EMPRESA, funcionarioId: 'f1',
    perfilOperacionalId: 'p1', trocaSenhaPendente: false, ...over,
  })
}
const auth = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...extra })

function perfilNoBanco(acoes: Record<string, boolean> = {}) {
  return {
    perfilOperacional: {
      nome: 'Cortadeira', status: true, setor: 'PCP',
      configuracao: { pcp: { acoes: { iniciar: true, pausar: true, apontar: true, concluir: true, finalizar: false, ...acoes } } },
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  flag.mockResolvedValue(false)
  iniciar.mockResolvedValue({ id: ETAPA, status: 'EM_ANDAMENTO' } as never)
  mp.securityAuditLog.findMany.mockResolvedValue([] as never)
  mp.funcionario.findFirst.mockResolvedValue(null as never)
  mp.usuario.findMany.mockResolvedValue([] as never)
  mp.usuario.findFirst.mockResolvedValue(null as never)
  mp.usuario.findUnique.mockResolvedValue({ status: true } as never)
  mp.perfilOperacional.findFirst.mockResolvedValue({ maquinas: [{ centroProducaoId: MAQUINA.id }], tiposProcesso: [] } as never)
  mp.centroProducao.findMany.mockResolvedValue([MAQUINA] as never)
  mp.dispositivoOperacional.upsert.mockResolvedValue({ id: 'disp-1' } as never)
})

describe('Modo Terminal (flag desligada): o contrato de sempre', () => {
  it('iniciar sem funcionarioId usa o supervisor que autenticou o terminal, como antes', async () => {
    const r = await app.inject({ method: 'PATCH', url: `/api/checkout/etapas/${ETAPA}/iniciar`, headers: auth(tokenTerminal()), payload: {} })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ id: ETAPA, status: 'EM_ANDAMENTO' })
    const [etapaId, empresaId, autor, origem] = iniciar.mock.calls[0]
    expect([etapaId, empresaId, autor]).toEqual([ETAPA, EMPRESA, 'usuario-supervisor'])
    expect(origem).toMatchObject({ fonte: 'MANUAL_OPERADOR' })
  })

  it('o terminal não precisa de x-centro-id nem de perfil, e a resposta do painel passa intacta', async () => {
    const fila = [{ id: 'e1', descricao: 'Corte' }]
    vi.mocked(listarPainelCheckout).mockResolvedValue(fila as never)
    const r = await app.inject({ method: 'GET', url: '/api/checkout/painel', headers: auth(tokenTerminal()) })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual(fila)
    expect(mp.perfilOperacional.findFirst).not.toHaveBeenCalled()
    expect(flag).not.toHaveBeenCalled()
  })

  it('/sessao continua disponível no terminal', async () => {
    vi.mocked(dadosDaSessaoCheckout).mockResolvedValue({ codigo: 'CT', descricao: 'X', tipoProcesso: null } as never)
    const r = await app.inject({ method: 'GET', url: '/api/checkout/sessao', headers: auth(tokenTerminal()) })
    expect(r.statusCode).toBe(200)
  })

  it('funcionarioId de outra empresa no corpo é recusado (400) e nada é iniciado', async () => {
    const r = await app.inject({
      method: 'PATCH', url: `/api/checkout/etapas/${ETAPA}/iniciar`, headers: auth(tokenTerminal()),
      payload: { funcionarioId: FUNC_OUTRA_EMPRESA },
    })
    expect(r.statusCode).toBe(400)
    expect(iniciar).not.toHaveBeenCalled()
  })

  it('funcionarioId da própria empresa continua aceito', async () => {
    mp.funcionario.findFirst.mockResolvedValue({ id: 'func-ok', nome: 'Op' } as never)
    const r = await app.inject({
      method: 'PATCH', url: `/api/checkout/etapas/${ETAPA}/iniciar`, headers: auth(tokenTerminal()),
      payload: { funcionarioId: FUNC_OUTRA_EMPRESA },
    })
    expect(r.statusCode).toBe(200)
    expect(iniciar.mock.calls[0][2]).toBe(FUNC_OUTRA_EMPRESA)
  })

  it('o login do operador não existe para quem não ligou a flag (403) e o token do terminal não serve nele', async () => {
    mp.usuario.findMany.mockResolvedValue([{ id: 'u1', nome: 'João', email: 'joao@wega.com', senha: HASH, status: true, senhaAlterada: true }] as never)
    mp.funcionario.findFirst.mockResolvedValue({
      id: 'f1', nome: 'João', empresaId: EMPRESA, perfilOperacionalId: 'p1',
      perfilOperacional: { id: 'p1', nome: 'Cortadeira', status: true, setor: 'PCP' },
    } as never)
    mp.usuarioEmpresa.findUnique.mockResolvedValue({ usuarioId: 'u1' } as never)
    const entrar = await app.inject({ method: 'POST', url: '/api/checkout/login/operador', payload: { email: 'joao@wega.com', senha: SENHA_TEMP } })
    expect(entrar.statusCode).toBe(403)

    const me = await app.inject({ method: 'GET', url: '/api/checkout/login/operador/me', headers: auth(tokenTerminal()) })
    expect(me.statusCode).toBe(403)
  })
})

describe('Modo Login', () => {
  beforeEach(() => {
    flag.mockResolvedValue(true)
    mp.funcionario.findFirst.mockResolvedValue(perfilNoBanco() as never)
  })

  it('fluxo completo: login → /me → iniciar com o operador do token e a máquina do perfil', async () => {
    mp.usuario.findMany.mockResolvedValue([{ id: 'u1', nome: 'João', email: 'joao@wega.com', senha: HASH, status: true, senhaAlterada: true }] as never)
    mp.funcionario.findFirst.mockResolvedValue({
      id: 'f1', nome: 'João', empresaId: EMPRESA, perfilOperacionalId: 'p1',
      perfilOperacional: { id: 'p1', nome: 'Cortadeira', status: true, setor: 'PCP', configuracao: perfilNoBanco().perfilOperacional.configuracao },
    } as never)
    mp.usuarioEmpresa.findUnique.mockResolvedValue({ usuarioId: 'u1' } as never)

    const login = await app.inject({
      method: 'POST', url: '/api/checkout/login/operador',
      headers: { 'x-dispositivo-id': 'tablet-0001-aaaa' }, payload: { email: 'joao@wega.com', senha: SENHA_TEMP },
    })
    expect(login.statusCode).toBe(200)
    const { token, trocaSenhaPendente, operador } = login.json()
    expect(trocaSenhaPendente).toBe(false)
    expect(operador).toMatchObject({ funcionarioId: 'f1', nome: 'João' })
    expect(mp.logOperadorCheckout.create).toHaveBeenCalledWith({ data: expect.objectContaining({ acao: 'LOGIN', dispositivoId: 'disp-1' }) })

    const me = await app.inject({ method: 'GET', url: '/api/checkout/login/operador/me', headers: auth(token) })
    expect(me.statusCode).toBe(200)
    expect(me.json().maquinas).toHaveLength(1)
    expect(me.json().acoes).toMatchObject({ iniciar: true, finalizar: false })

    const r = await app.inject({
      method: 'PATCH', url: `/api/checkout/etapas/${ETAPA}/iniciar`,
      headers: auth(token, { 'x-centro-id': MAQUINA.id, 'x-dispositivo-id': 'tablet-0001-aaaa' }),
      payload: { funcionarioId: FUNC_OUTRA_EMPRESA },
    })
    expect(r.statusCode).toBe(200)
    // o funcionário vem do token; o do corpo (forjado) é ignorado
    expect(iniciar.mock.calls[0][2]).toBe('f1')
    expect(iniciar.mock.calls[0][3]).toMatchObject({ fonte: 'CHECKOUT_LOGIN', funcionarioId: 'f1', dispositivoId: 'disp-1' })
  })

  it('apontar grava o operador do token, ignorando o funcionarioId do corpo', async () => {
    vi.mocked(registrarApontamentoProducao).mockResolvedValue({ id: 'ap1' } as never)
    const r = await app.inject({
      method: 'POST', url: `/api/checkout/etapas/${ETAPA}/apontar`,
      headers: auth(tokenOperador(), { 'x-centro-id': MAQUINA.id }),
      payload: { tipo: 'PRODUCAO', quantidade: 100, funcionarioId: FUNC_OUTRA_EMPRESA },
    })
    expect(r.statusCode).toBe(201)
    const [, checkoutUser, dados] = vi.mocked(registrarApontamentoProducao).mock.calls[0]
    expect(dados.funcionarioId).toBe('f1')
    expect((checkoutUser as { origem?: { fonte: string } }).origem?.fonte).toBe('CHECKOUT_LOGIN')
  })

  it('sem x-centro-id → 400; máquina fora do perfil → 403', async () => {
    const semCentro = await app.inject({ method: 'GET', url: '/api/checkout/painel', headers: auth(tokenOperador()) })
    expect(semCentro.statusCode).toBe(400)
    const fora = await app.inject({ method: 'GET', url: '/api/checkout/painel', headers: auth(tokenOperador(), { 'x-centro-id': 'centro-de-outro-perfil' }) })
    expect(fora.statusCode).toBe(403)
    expect(listarPainelCheckout).not.toHaveBeenCalled()
  })

  it('ação que o perfil não libera → 403, mesmo em chamada direta à API', async () => {
    mp.funcionario.findFirst.mockResolvedValue(perfilNoBanco({ apontar: false }) as never)
    const r = await app.inject({
      method: 'POST', url: `/api/checkout/etapas/${ETAPA}/apontar`,
      headers: auth(tokenOperador(), { 'x-centro-id': MAQUINA.id }), payload: { tipo: 'PRODUCAO', quantidade: 5 },
    })
    expect(r.statusCode).toBe(403)
    expect(registrarApontamentoProducao).not.toHaveBeenCalled()
  })

  it('funcionário inativado ou perfil trocado vale na hora, sem esperar o token expirar', async () => {
    mp.funcionario.findFirst.mockResolvedValue(null as never)
    const r = await app.inject({ method: 'GET', url: '/api/checkout/painel', headers: auth(tokenOperador(), { 'x-centro-id': MAQUINA.id }) })
    expect(r.statusCode).toBe(403)
  })

  it('flag desligada depois do login derruba o acesso do operador', async () => {
    flag.mockResolvedValue(false)
    const r = await app.inject({ method: 'GET', url: '/api/checkout/painel', headers: auth(tokenOperador(), { 'x-centro-id': MAQUINA.id }) })
    expect(r.statusCode).toBe(403)
  })

  it('senha temporária pendente bloqueia tudo, menos a troca de senha', async () => {
    const pendente = tokenOperador({ trocaSenhaPendente: true })
    const painel = await app.inject({ method: 'GET', url: '/api/checkout/painel', headers: auth(pendente, { 'x-centro-id': MAQUINA.id }) })
    expect(painel.statusCode).toBe(403)

    mp.usuario.findUnique.mockResolvedValue({ senha: HASH, status: true } as never)
    const trocar = await app.inject({
      method: 'POST', url: '/api/checkout/login/operador/trocar-senha', headers: auth(pendente), payload: { novaSenha: 'nova-senha-9' },
    })
    expect(trocar.statusCode).toBe(200)
    expect(trocar.json().trocaSenhaPendente).toBe(false)
    expect(mp.usuario.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ senhaAlterada: true }) }))
  })

  it('rotas que só existem no terminal respondem 403 para o operador', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/checkout/sessao', headers: auth(tokenOperador(), { 'x-centro-id': MAQUINA.id }) })
    expect(r.statusCode).toBe(403)
    expect(dadosDaSessaoCheckout).not.toHaveBeenCalled()
  })

  it('o token do operador NÃO abre rotas do ERP', async () => {
    const r = await app.inject({ method: 'GET', url: '/erp', headers: auth(tokenOperador()) })
    expect(r.statusCode).toBe(403)
  })
})
