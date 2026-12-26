import { describe, it, expect, vi, beforeEach } from 'vitest'

const tx = {
  perfilOperacionalMaquina: { deleteMany: vi.fn() },
  perfilOperacionalTipoProcesso: { deleteMany: vi.fn() },
  perfilOperacional: { update: vi.fn() },
}
vi.mock('../../../lib/prisma', () => ({
  prisma: {
    centroProducao: { count: vi.fn(), findMany: vi.fn() },
    tipoProcesso: { count: vi.fn() },
    usuario: { findUnique: vi.fn() },
    usuarioEmpresa: { updateMany: vi.fn() },
    perfilOperacional: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    funcionario: { count: vi.fn(), findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  },
}))

import { prisma } from '../../../lib/prisma'
import {
  ACOES_PCP_PADRAO,
  atualizarPerfil,
  criarPerfil,
  excluirPerfil,
  lerAcoesPcp,
  listarPerfis,
  montarConfiguracao,
  perfilBodySchema,
  vincularPerfilAoFuncionario,
} from './perfil-operacional.service'

const mp = vi.mocked(prisma, true)
const EMPRESA = 'empresa-a'
const M1 = '11111111-1111-4111-8111-111111111111'
const M2 = '22222222-2222-4222-8222-222222222222'
const T1 = '33333333-3333-4333-8333-333333333333'
const PERFIL = '44444444-4444-4444-8444-444444444444'

const perfilDb = (over: Record<string, unknown> = {}) => ({
  id: PERFIL,
  nome: 'Cortadeira',
  descricao: null,
  setor: 'PCP',
  usaColetor: false,
  status: true,
  configuracao: montarConfiguracao({ setor: 'PCP', acoesPcp: undefined }),
  versaoConfiguracao: 1,
  maquinas: [{ centroProducaoId: M1 }],
  tiposProcesso: [{ tipoProcessoId: T1 }],
  _count: { funcionarios: 0 },
  ...over,
})

const body = (over: Record<string, unknown> = {}) =>
  perfilBodySchema.parse({ nome: 'Cortadeira', setor: 'PCP', maquinaIds: [M1], tipoProcessoIds: [T1], ...over })

beforeEach(() => {
  vi.clearAllMocks()
  mp.centroProducao.count.mockResolvedValue(1 as never)
  mp.tipoProcesso.count.mockResolvedValue(1 as never)
  mp.perfilOperacional.create.mockResolvedValue(perfilDb() as never)
  tx.perfilOperacional.update.mockResolvedValue(perfilDb() as never)
})

describe('configuração do perfil', () => {
  it('PCP: ações padrão liberam iniciar/pausar/apontar/concluir e não liberam finalizar', () => {
    expect(ACOES_PCP_PADRAO).toEqual({
      iniciar: true, pausar: true, apontar: true, concluir: true, finalizar: false,
    })
  })

  it('PCP: sobrepõe somente as ações informadas', () => {
    const cfg = montarConfiguracao({ setor: 'PCP', acoesPcp: { apontar: false, finalizar: true } })
    expect(lerAcoesPcp(cfg)).toEqual({
      iniciar: true, pausar: true, apontar: false, concluir: true, finalizar: true,
    })
  })

  it('WMS: configuração fica vazia (funcionalidades a definir)', () => {
    expect(montarConfiguracao({ setor: 'WMS', acoesPcp: undefined })).toEqual({ wms: {} })
  })

  it('lerAcoesPcp tolera configuração ausente ou de outra versão', () => {
    expect(lerAcoesPcp(null)).toEqual(ACOES_PCP_PADRAO)
    expect(lerAcoesPcp({ pcp: { acoes: { apontar: 'sim' } } })).toEqual(ACOES_PCP_PADRAO)
  })
})

describe('isolamento por empresa', () => {
  it('criar recusa máquina de outra empresa (400) sem gravar', async () => {
    mp.centroProducao.count.mockResolvedValue(0 as never)
    await expect(criarPerfil(EMPRESA, body())).rejects.toMatchObject({ statusCode: 400 })
    expect(mp.perfilOperacional.create).not.toHaveBeenCalled()
    expect(mp.centroProducao.count).toHaveBeenCalledWith({ where: { id: { in: [M1] }, empresaId: EMPRESA } })
  })

  it('criar recusa tipo de processo de outra empresa (400)', async () => {
    mp.tipoProcesso.count.mockResolvedValue(0 as never)
    await expect(criarPerfil(EMPRESA, body())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('máquinas repetidas são deduplicadas antes de validar', async () => {
    mp.centroProducao.count.mockResolvedValue(2 as never)
    await criarPerfil(EMPRESA, body({ maquinaIds: [M1, M1, M2] }))
    expect(mp.centroProducao.count).toHaveBeenCalledWith({ where: { id: { in: [M1, M2] }, empresaId: EMPRESA } })
  })

  it('WMS ignora máquinas e tipos de processo', async () => {
    await criarPerfil(EMPRESA, body({ setor: 'WMS' }))
    expect(mp.centroProducao.count).not.toHaveBeenCalled()
    const data = mp.perfilOperacional.create.mock.calls[0][0].data as { maquinas: { create: unknown[] } }
    expect(data.maquinas.create).toEqual([])
  })

  it('atualizar perfil de outra empresa retorna 404', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue(null as never)
    await expect(atualizarPerfil(EMPRESA, PERFIL, body())).rejects.toMatchObject({ statusCode: 404 })
    expect(mp.perfilOperacional.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PERFIL, empresaId: EMPRESA } }),
    )
  })

  it('listar sempre filtra por empresaId', async () => {
    mp.perfilOperacional.findMany.mockResolvedValue([] as never)
    await listarPerfis(EMPRESA, { setor: 'PCP' })
    expect(mp.perfilOperacional.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { empresaId: EMPRESA, setor: 'PCP' } }),
    )
  })
})

describe('exclusão', () => {
  it('perfil em uso por funcionários não é excluído (409)', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue({ id: PERFIL } as never)
    mp.funcionario.count.mockResolvedValue(3 as never)
    await expect(excluirPerfil(EMPRESA, PERFIL)).rejects.toMatchObject({ statusCode: 409 })
    expect(mp.perfilOperacional.delete).not.toHaveBeenCalled()
  })

  it('perfil sem uso é excluído', async () => {
    mp.perfilOperacional.findFirst.mockResolvedValue({ id: PERFIL } as never)
    mp.funcionario.count.mockResolvedValue(0 as never)
    await excluirPerfil(EMPRESA, PERFIL)
    expect(mp.perfilOperacional.delete).toHaveBeenCalledWith({ where: { id: PERFIL } })
  })
})

describe('vínculo funcionário e perfil', () => {
  const FUNC = '55555555-5555-4555-8555-555555555555'

  it('recusa funcionário de outra empresa (404)', async () => {
    mp.funcionario.findFirst.mockResolvedValue(null as never)
    await expect(vincularPerfilAoFuncionario(EMPRESA, FUNC, PERFIL)).rejects.toMatchObject({ statusCode: 404 })
    expect(mp.funcionario.update).not.toHaveBeenCalled()
  })

  it('recusa perfil de outra empresa (404)', async () => {
    mp.funcionario.findFirst.mockResolvedValue({ id: FUNC } as never)
    mp.perfilOperacional.findFirst.mockResolvedValue(null as never)
    await expect(vincularPerfilAoFuncionario(EMPRESA, FUNC, PERFIL)).rejects.toMatchObject({ statusCode: 404 })
    expect(mp.funcionario.update).not.toHaveBeenCalled()
  })

  it('liga e desliga o perfil', async () => {
    mp.funcionario.findFirst.mockResolvedValue({ id: FUNC } as never)
    mp.perfilOperacional.findFirst.mockResolvedValue({ id: PERFIL } as never)
    await vincularPerfilAoFuncionario(EMPRESA, FUNC, PERFIL)
    expect(mp.funcionario.update).toHaveBeenLastCalledWith({ where: { id: FUNC }, data: { perfilOperacionalId: PERFIL } })
    await vincularPerfilAoFuncionario(EMPRESA, FUNC, null)
    expect(mp.funcionario.update).toHaveBeenLastCalledWith({ where: { id: FUNC }, data: { perfilOperacionalId: null } })
  })
})
