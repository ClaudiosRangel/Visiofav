import { describe, it, expect, vi, beforeEach } from 'vitest'

const db = vi.hoisted(() => ({
  mensagemPedidoRep: {
    findFirst: vi.fn(),
    findFirstOrThrow: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
    update: vi.fn(),
    findMany: vi.fn(),
  },
  solicitacaoOrcamentoRep: { findFirst: vi.fn() },
}))
vi.mock('../../../lib/prisma', () => ({ prisma: db }))
vi.mock('../../orcamento-grafico/handoff-comercial/notificacao-comercial.service', () => ({ criarNotificacaoComercial: vi.fn() }))
vi.mock('../../orcamento-grafico/pedido-proposta/encaminhar-orcamento.service', () => ({ extrairSolicitacaoId: vi.fn() }))

import {
  validarTexto, MensagemError, paraTela, editarMensagem, excluirMensagem, reagirMensagem, listarMensagens, type Ator,
} from './mensagens.service'

const EMP = 'emp-1'
const SOL = 'sol-1'
const comercial: Ator = { tipo: 'COMERCIAL', autorId: 'user-1', nome: 'Ana' }
const rep: Ator = { tipo: 'REPRESENTANTE', autorId: 'vend-1', nome: 'João' }

function msg(over: Record<string, unknown> = {}) {
  return {
    id: 'm1', autorTipo: 'COMERCIAL', autorNome: 'Ana', autorId: 'user-1', texto: 'oi',
    criadoEm: new Date('2026-12-09T10:00:00Z'), lidaEm: null, editadaEm: null, reacoes: null, ...over,
  }
}

beforeEach(() => { vi.clearAllMocks() })

describe('validarTexto', () => {
  it('remove espaços nas pontas', () => {
    expect(validarTexto('  oi  ')).toBe('oi')
  })
  it('recusa vazio', () => {
    expect(() => validarTexto('   ')).toThrow(MensagemError)
  })
  it('recusa acima de 2000 caracteres', () => {
    expect(() => validarTexto('a'.repeat(2001))).toThrow(MensagemError)
    expect(validarTexto('a'.repeat(2000)).length).toBe(2000)
  })
})

describe('paraTela', () => {
  it('autor pode alterar enquanto não foi lida', () => {
    expect(paraTela(msg(), comercial).podeAlterar).toBe(true)
  })
  it('não pode alterar depois de lida', () => {
    expect(paraTela(msg({ lidaEm: new Date() }), comercial).podeAlterar).toBe(false)
  })
  it('outro usuário do mesmo lado não pode alterar', () => {
    expect(paraTela(msg(), { ...comercial, autorId: 'user-2' }).podeAlterar).toBe(false)
  })
  it('o outro lado nunca pode alterar', () => {
    expect(paraTela(msg(), rep).podeAlterar).toBe(false)
  })
})

describe('editar e excluir', () => {
  it('recusa editar mensagem já lida', async () => {
    db.mensagemPedidoRep.findFirst.mockResolvedValue(msg({ lidaEm: new Date() }))
    await expect(editarMensagem(EMP, SOL, 'm1', comercial, 'novo')).rejects.toMatchObject({ code: 'JA_LIDA' })
    expect(db.mensagemPedidoRep.updateMany).not.toHaveBeenCalled()
  })
  it('recusa excluir mensagem de outro autor', async () => {
    db.mensagemPedidoRep.findFirst.mockResolvedValue(msg())
    await expect(excluirMensagem(EMP, SOL, 'm1', rep)).rejects.toMatchObject({ code: 'NAO_E_AUTOR' })
  })
  it('edita mensagem não lida e marca editadaEm (filtrando lidaEm null)', async () => {
    db.mensagemPedidoRep.findFirst.mockResolvedValue(msg())
    db.mensagemPedidoRep.updateMany.mockResolvedValue({ count: 1 })
    db.mensagemPedidoRep.findFirstOrThrow.mockResolvedValue(msg({ texto: 'novo', editadaEm: new Date() }))
    const r = await editarMensagem(EMP, SOL, 'm1', comercial, ' novo ')
    expect(r.texto).toBe('novo')
    const arg = db.mensagemPedidoRep.updateMany.mock.calls[0][0]
    expect(arg.where).toMatchObject({ id: 'm1', empresaId: EMP, solicitacaoId: SOL, lidaEm: null })
    expect(arg.data.texto).toBe('novo')
  })
  it('se o outro lado leu no meio do caminho, a edição é recusada', async () => {
    db.mensagemPedidoRep.findFirst.mockResolvedValue(msg())
    db.mensagemPedidoRep.updateMany.mockResolvedValue({ count: 0 })
    await expect(editarMensagem(EMP, SOL, 'm1', comercial, 'x')).rejects.toMatchObject({ code: 'JA_LIDA' })
  })
})

describe('reagir', () => {
  it('não reage à própria mensagem', async () => {
    db.mensagemPedidoRep.findFirst.mockResolvedValue(msg())
    await expect(reagirMensagem(EMP, SOL, 'm1', comercial, 'AMEI')).rejects.toMatchObject({ code: 'PROPRIA_MENSAGEM' })
  })
  it('grava a reação do lado de quem reagiu e marca como lida', async () => {
    db.mensagemPedidoRep.findFirst.mockResolvedValue(msg())
    db.mensagemPedidoRep.update.mockImplementation(async ({ data }: any) => msg({ reacoes: data.reacoes, lidaEm: data.lidaEm }))
    const r = await reagirMensagem(EMP, SOL, 'm1', rep, 'JOIA')
    expect(r.reacoes).toEqual({ REPRESENTANTE: 'JOIA' })
    expect(r.lidaEm).toBeInstanceOf(Date)
  })
  it('a mesma reação de novo remove', async () => {
    db.mensagemPedidoRep.findFirst.mockResolvedValue(msg({ reacoes: { REPRESENTANTE: 'JOIA' }, lidaEm: new Date() }))
    db.mensagemPedidoRep.update.mockImplementation(async ({ data }: any) => msg({ reacoes: data.reacoes }))
    const r = await reagirMensagem(EMP, SOL, 'm1', rep, 'JOIA')
    expect(r.reacoes).toEqual({})
  })
})

describe('listar', () => {
  it('marca como lidas só as mensagens do outro lado, isolado por empresa', async () => {
    db.mensagemPedidoRep.updateMany.mockResolvedValue({ count: 2 })
    db.mensagemPedidoRep.findMany.mockResolvedValue([msg()])
    await listarMensagens(EMP, SOL, rep)
    expect(db.mensagemPedidoRep.updateMany.mock.calls[0][0].where).toEqual({ empresaId: EMP, solicitacaoId: SOL, autorTipo: 'COMERCIAL', lidaEm: null })
  })
})
