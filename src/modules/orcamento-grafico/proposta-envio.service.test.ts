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
