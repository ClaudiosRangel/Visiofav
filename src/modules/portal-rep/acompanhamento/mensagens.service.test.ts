import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../lib/prisma', () => ({ prisma: {} }))
vi.mock('../../orcamento-grafico/handoff-comercial/notificacao-comercial.service', () => ({ criarNotificacaoComercial: vi.fn() }))
vi.mock('../../orcamento-grafico/pedido-proposta/encaminhar-orcamento.service', () => ({ extrairSolicitacaoId: vi.fn() }))

import { validarTexto, MensagemError } from './mensagens.service'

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
