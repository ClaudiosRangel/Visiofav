import { describe, it, expect, vi } from 'vitest'

vi.mock('../../lib/prisma', () => ({ prisma: {} }))
vi.mock('./template-proposta.service', () => ({ obterConfigTemplate: vi.fn() }))
vi.mock('./proposta-dados.service', () => ({ camposPdfDosItens: vi.fn(), montarItensProposta: vi.fn() }))

import { assinarLinkProposta, htmlDeTexto, lerLinkProposta, textoProntoProposta } from './proposta-envio.service'

const EMP = '75848e24-742e-461d-b913-1642c5b83ae9'
const ORC = 'b0fc81ca-42c6-45dd-929e-000000000042'

describe('link público da proposta', () => {
  it('lê o próprio token', () => {
    expect(lerLinkProposta(assinarLinkProposta(EMP, ORC))).toEqual({ empresaId: EMP, orcamentoId: ORC })
  })
  it('recusa token alterado', () => {
    const t = assinarLinkProposta(EMP, ORC)
    const [corpo, sig] = t.split('.')
    const outro = Buffer.from(`${EMP}.outro-orcamento.${Math.floor(Date.now() / 1000) + 999}`).toString('base64url')
    expect(lerLinkProposta(`${outro}.${sig}`)).toBeNull()
    expect(lerLinkProposta(`${corpo}.x${sig.slice(1)}`)).toBeNull()
    expect(lerLinkProposta('lixo')).toBeNull()
  })
  it('token compacto cabe no limite de parâmetro de rota (100)', () => {
    expect(assinarLinkProposta(EMP, '6f9e7939-8200-4488-9131-40215ae65308').length).toBeLessThan(100)
  })
  it('continua aceitando o formato longo dos primeiros links', () => {
    const corpo = Buffer.from(`${EMP}.${ORC}.${Math.floor(Date.now() / 1000) + 999}`).toString('base64url')
    const { createHmac } = require('node:crypto')
    const sig = createHmac('sha256', process.env.PROPOSTA_LINK_SECRET || process.env.JWT_SECRET || 'secret').update(corpo).digest('base64url')
    expect(lerLinkProposta(`${corpo}.${sig}`)).toEqual({ empresaId: EMP, orcamentoId: ORC })
  })
  it('recusa token vencido', () => {
    const t = assinarLinkProposta(EMP, ORC, 1, Date.now() - 2 * 86400 * 1000)
    expect(lerLinkProposta(t)).toBeNull()
  })
})

describe('texto pronto', () => {
  it('traz cliente, número, valor e link', () => {
    const t = textoProntoProposta({ clienteNome: 'Leite de Rosas', numero: 5435, url: 'https://x/p/1', empresaRazao: 'Carton Wega', valorTotal: 20860 })
    expect(t).toContain('Olá, Leite de Rosas!')
    expect(t).toContain('nº 5435')
    expect(t).toContain('R$')
    expect(t).toContain('https://x/p/1')
  })
  it('html escapa e cria link', () => {
    expect(htmlDeTexto('a <b>\nhttps://x.y/z')).toContain('&lt;b&gt;<br><a href="https://x.y/z">')
  })
})
