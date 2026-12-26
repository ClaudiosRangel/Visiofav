import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../lib/prisma', () => ({
  prisma: {
    dispositivoOperacional: { upsert: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    apontamentoEtapa: { groupBy: vi.fn(), findMany: vi.fn() },
    funcionario: { findMany: vi.fn() },
    usuario: { findMany: vi.fn() },
  },
}))

import { prisma } from '../../lib/prisma'
import { camposOrigem } from './origem-apontamento'
import {
  _limparCacheDispositivos,
  estimarTipo,
  lerInfoDispositivo,
  listarDispositivos,
  montarMeta,
  montarOrigem,
  registrarDispositivo,
  renomearDispositivo,
  ultimosApontamentosDoDispositivo,
} from './dispositivo.service'

const mp = vi.mocked(prisma, true)
const EMPRESA = 'empresa-a'
const ID_APP = 'a1b2c3d4-e5f6-4789-8abc-def012345678'

const req = (headers: Record<string, string> = {}) => ({ headers, ip: '10.1.1.1' }) as never

beforeEach(() => {
  vi.clearAllMocks()
  _limparCacheDispositivos()
  mp.dispositivoOperacional.upsert.mockResolvedValue({ id: 'disp-1' } as never)
})

describe('camposOrigem', () => {
  it('sem origem grava exatamente o que os services já gravavam (não regressão)', () => {
    expect(camposOrigem()).toEqual({ fonteApontamento: 'MANUAL_OPERADOR' })
    expect(camposOrigem(undefined)).toEqual({ fonteApontamento: 'MANUAL_OPERADOR' })
  })

  it('Modo Terminal: mantém MANUAL_OPERADOR e acrescenta dispositivo e metadados', () => {
    expect(camposOrigem({ fonte: 'MANUAL_OPERADOR', dispositivoId: 'd1', meta: { ip: '1.1.1.1' } })).toEqual({
      fonteApontamento: 'MANUAL_OPERADOR', dispositivoId: 'd1', metaOrigem: { ip: '1.1.1.1' },
    })
  })

  it('Modo Login: fonte CHECKOUT_LOGIN', () => {
    expect(camposOrigem({ fonte: 'CHECKOUT_LOGIN' }).fonteApontamento).toBe('CHECKOUT_LOGIN')
  })

  it('não grava dispositivoId nem metaOrigem vazios', () => {
    expect(Object.keys(camposOrigem({ fonte: 'CHECKOUT_LOGIN' }))).toEqual(['fonteApontamento'])
  })
})

describe('estimarTipo', () => {
  it('tipo informado pelo app tem prioridade', () => {
    expect(estimarTipo('Mozilla/5.0 (Windows NT 10.0)', 'coletor')).toBe('COLETOR')
  })
  it('estima pelo userAgent', () => {
    expect(estimarTipo('Mozilla/5.0 (iPad; CPU OS 17)')).toBe('TABLET')
    expect(estimarTipo('Mozilla/5.0 (Linux; Android 13; SM-T500)')).toBe('TABLET')
    expect(estimarTipo('Mozilla/5.0 (Linux; Android 13) Mobile Safari')).toBe('CELULAR')
    expect(estimarTipo('Mozilla/5.0 (Windows NT 10.0; Win64)')).toBe('DESKTOP')
    expect(estimarTipo(undefined)).toBe('DESCONHECIDO')
  })
  it('tipo informado inválido é ignorado', () => {
    expect(estimarTipo('Mozilla/5.0 (Windows NT 10.0)', 'GELADEIRA')).toBe('DESKTOP')
  })
})

describe('lerInfoDispositivo', () => {
  it('sem cabeçalho não há dispositivo', () => {
    expect(lerInfoDispositivo(req())).toBeNull()
  })
  it('rejeita identificador curto ou com caracteres perigosos', () => {
    expect(lerInfoDispositivo(req({ 'x-dispositivo-id': 'curto' }))).toBeNull()
    expect(lerInfoDispositivo(req({ 'x-dispositivo-id': "abc'; DROP TABLE x;--" }))).toBeNull()
  })
  it('lê identificador, versão e hora do aparelho', () => {
    const info = lerInfoDispositivo(
      req({ 'x-dispositivo-id': ID_APP, 'x-app-versao': '1.4.0', 'x-hora-aparelho': '2026-12-16T10:00:00Z', 'user-agent': 'Mozilla/5.0 (iPad)' }),
    )
    expect(info).toMatchObject({ identificador: ID_APP, versaoApp: '1.4.0', tipo: 'TABLET', ip: '10.1.1.1' })
  })
})

describe('registrarDispositivo', () => {
  const info = { identificador: ID_APP, tipo: 'TABLET' as const }

  it('faz upsert pela chave empresa + identificador e devolve o id', async () => {
    expect(await registrarDispositivo(EMPRESA, info)).toBe('disp-1')
    expect(mp.dispositivoOperacional.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { empresaId_identificador: { empresaId: EMPRESA, identificador: ID_APP } } }),
    )
  })

  it('não repete o upsert dentro da janela de 5 minutos', async () => {
    await registrarDispositivo(EMPRESA, info)
    await registrarDispositivo(EMPRESA, info)
    expect(mp.dispositivoOperacional.upsert).toHaveBeenCalledTimes(1)
  })

  it('o mesmo aparelho em outra empresa é outro registro', async () => {
    await registrarDispositivo(EMPRESA, info)
    await registrarDispositivo('empresa-b', info)
    expect(mp.dispositivoOperacional.upsert).toHaveBeenCalledTimes(2)
  })

  it('NUNCA bloqueia: falha no banco devolve undefined sem lançar', async () => {
    mp.dispositivoOperacional.upsert.mockRejectedValue(new Error('banco fora'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(registrarDispositivo(EMPRESA, info)).resolves.toBeUndefined()
  })
})

describe('montarMeta / montarOrigem', () => {
  it('calcula o desvio do relógio do aparelho em segundos', () => {
    const agora = new Date('2026-12-16T10:00:00Z')
    const meta = montarMeta(
      { identificador: ID_APP, tipo: 'TABLET', horaAparelho: '2026-12-16T10:05:00Z' },
      req({ 'user-agent': 'ua' }),
      agora,
    )
    expect(meta.desvioRelogioSegundos).toBe(300)
    expect(meta.ip).toBe('10.1.1.1')
  })

  it('hora do aparelho inválida não gera desvio', () => {
    const meta = montarMeta({ identificador: ID_APP, tipo: 'TABLET', horaAparelho: 'ontem' }, req())
    expect(meta.desvioRelogioSegundos).toBeUndefined()
  })

  it('sem cabeçalho do aparelho, segue sem dispositivo mas com IP', async () => {
    const o = await montarOrigem(req(), EMPRESA, 'MANUAL_OPERADOR')
    expect(o.dispositivoId).toBeUndefined()
    expect(o.meta).toMatchObject({ ip: '10.1.1.1' })
    expect(mp.dispositivoOperacional.upsert).not.toHaveBeenCalled()
  })

  it('Modo Login: fonte, funcionário do token e dispositivo', async () => {
    const o = await montarOrigem(req({ 'x-dispositivo-id': ID_APP }), EMPRESA, 'CHECKOUT_LOGIN', 'f1')
    expect(o).toMatchObject({ fonte: 'CHECKOUT_LOGIN', funcionarioId: 'f1', dispositivoId: 'disp-1' })
  })
})

describe('administração de dispositivos (isolamento por empresa)', () => {
  it('listar filtra por empresa e conta apontamentos só dos aparelhos listados', async () => {
    mp.dispositivoOperacional.findMany.mockResolvedValue([{ id: 'd1', identificador: ID_APP, tipo: 'TABLET' }] as never)
    mp.apontamentoEtapa.groupBy.mockResolvedValue([{ dispositivoId: 'd1', _count: { _all: 7 } }] as never)
    const r = await listarDispositivos(EMPRESA)
    expect(mp.dispositivoOperacional.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { empresaId: EMPRESA } }))
    expect(mp.apontamentoEtapa.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { empresaId: EMPRESA, dispositivoId: { in: ['d1'] } } }),
    )
    expect(r[0].totalApontamentos).toBe(7)
  })

  it('renomear dispositivo de outra empresa → 404', async () => {
    mp.dispositivoOperacional.findFirst.mockResolvedValue(null as never)
    await expect(renomearDispositivo(EMPRESA, 'd-outra', 'X')).rejects.toMatchObject({ statusCode: 404 })
    expect(mp.dispositivoOperacional.update).not.toHaveBeenCalled()
  })

  it('renomear grava o nome sem espaços; vazio limpa o nome', async () => {
    mp.dispositivoOperacional.findFirst.mockResolvedValue({ id: 'd1' } as never)
    expect(await renomearDispositivo(EMPRESA, 'd1', '  Tablet Cortadeira 1 ')).toEqual({ id: 'd1', nome: 'Tablet Cortadeira 1' })
    expect(await renomearDispositivo(EMPRESA, 'd1', '   ')).toEqual({ id: 'd1', nome: null })
  })

  it('últimos apontamentos: filtra por empresa e resolve o nome do autor (Funcionário ou Usuário)', async () => {
    mp.dispositivoOperacional.findFirst.mockResolvedValue({ id: 'd1' } as never)
    mp.apontamentoEtapa.findMany.mockResolvedValue([
      { id: 'a1', funcionarioId: 'f1' }, { id: 'a2', funcionarioId: 'u1' }, { id: 'a3', funcionarioId: null },
    ] as never)
    mp.funcionario.findMany.mockResolvedValue([{ id: 'f1', nome: 'João' }] as never)
    mp.usuario.findMany.mockResolvedValue([{ id: 'u1', nome: 'Amanda' }] as never)
    const r = await ultimosApontamentosDoDispositivo(EMPRESA, 'd1')
    expect(r.map((a) => a.autorNome)).toEqual(['João', 'Amanda', null])
    expect(mp.apontamentoEtapa.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { empresaId: EMPRESA, dispositivoId: 'd1' } }),
    )
    expect(mp.funcionario.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['f1', 'u1'] }, empresaId: EMPRESA } }),
    )
  })

  it('últimos apontamentos de dispositivo de outra empresa → 404', async () => {
    mp.dispositivoOperacional.findFirst.mockResolvedValue(null as never)
    await expect(ultimosApontamentosDoDispositivo(EMPRESA, 'd-outra')).rejects.toMatchObject({ statusCode: 404 })
  })
})
