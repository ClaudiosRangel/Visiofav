import { describe, it, expect } from 'vitest'
import { avaliarEfetivacao, avaliarTransformacao, podeAlterarComissao } from './efetivacao.motor'

describe('avaliarEfetivacao', () => {
  it('libera com orcamento aprovado em pedido ativo', () => {
    expect(avaliarEfetivacao({ estadoPedido: 'ACEITO', statusOrcamento: 'APROVADO' })).toEqual({ ok: true })
    expect(avaliarEfetivacao({ estadoPedido: 'PROPOSTA_ENVIADA', statusOrcamento: 'APROVADO' })).toEqual({ ok: true })
  })
  it('bloqueia pedido encerrado, sem orcamento, ja efetivado, recusado ou nao aceito', () => {
    const cod = (e: Parameters<typeof avaliarEfetivacao>[0]) => {
      const r = avaliarEfetivacao(e)
      return r.ok ? 'OK' : r.code
    }
    expect(cod({ estadoPedido: 'CANCELADO', statusOrcamento: 'APROVADO' })).toBe('PEDIDO_ENCERRADO')
    expect(cod({ estadoPedido: 'PERDIDO', statusOrcamento: 'APROVADO' })).toBe('PEDIDO_ENCERRADO')
    expect(cod({ estadoPedido: 'ACEITO', statusOrcamento: null })).toBe('SEM_ORCAMENTO')
    expect(cod({ estadoPedido: 'ACEITO', statusOrcamento: 'CONVERTIDO' })).toBe('JA_EFETIVADO')
    expect(cod({ estadoPedido: 'ACEITO', statusOrcamento: 'RECUSADO' })).toBe('ORCAMENTO_RECUSADO')
    expect(cod({ estadoPedido: 'ACEITO', statusOrcamento: 'ENVIADO' })).toBe('ORCAMENTO_NAO_APROVADO')
    expect(cod({ estadoPedido: 'ACEITO', statusOrcamento: 'RASCUNHO' })).toBe('ORCAMENTO_NAO_APROVADO')
  })
  it('traz sempre uma mensagem quando bloqueia', () => {
    const r = avaliarEfetivacao({ estadoPedido: 'ACEITO', statusOrcamento: 'RASCUNHO' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.motivo.length).toBeGreaterThan(5)
  })
})

describe('avaliarTransformacao', () => {
  const ok = { statusOrcamento: 'RASCUNHO', pedidoPropostaId: null, temCliente: true }
  it('rascunho sem proposta e com cliente pode virar proposta', () => {
    expect(avaliarTransformacao(ok)).toEqual({ ok: true })
  })
  it('bloqueia quando ja tem proposta, nao e rascunho ou falta cliente', () => {
    const cod = (e: Parameters<typeof avaliarTransformacao>[0]) => {
      const r = avaliarTransformacao(e)
      return r.ok ? 'OK' : r.code
    }
    expect(cod({ ...ok, pedidoPropostaId: 'x' })).toBe('JA_VINCULADO')
    expect(cod({ ...ok, statusOrcamento: 'ENVIADO' })).toBe('ORCAMENTO_NAO_RASCUNHO')
    expect(cod({ ...ok, statusOrcamento: 'APROVADO' })).toBe('ORCAMENTO_NAO_RASCUNHO')
    expect(cod({ ...ok, temCliente: false })).toBe('SEM_CLIENTE')
  })
})

describe('podeAlterarComissao', () => {
  const base = { usuarioId: 'u1', responsaveisIds: ['u2', null], perfil: 'OPERADOR', temPermissao: false }
  it('admin e responsavel pelo orcamento alteram', () => {
    expect(podeAlterarComissao({ ...base, perfil: 'ADMIN' })).toBe(true)
    expect(podeAlterarComissao({ ...base, perfil: 'SUPER_ADMIN' })).toBe(true)
    expect(podeAlterarComissao({ ...base, responsaveisIds: ['u2', 'u1'] })).toBe(true)
  })
  it('supervisor ou outro usuario so com a permissao', () => {
    expect(podeAlterarComissao({ ...base, perfil: 'SUPERVISOR' })).toBe(false)
    expect(podeAlterarComissao({ ...base, perfil: 'SUPERVISOR', temPermissao: true })).toBe(true)
    expect(podeAlterarComissao(base)).toBe(false)
  })
  it('responsavel vazio nunca casa com usuario vazio', () => {
    expect(podeAlterarComissao({ usuarioId: '', responsaveisIds: ['', null, undefined], perfil: 'OPERADOR', temPermissao: false })).toBe(false)
  })
})
