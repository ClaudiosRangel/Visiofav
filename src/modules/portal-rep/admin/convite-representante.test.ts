import { describe, expect, it } from 'vitest'
import { htmlConvite, linkWhatsApp, normalizarTelefone, textoConvite, urlLogoEmpresa, type DadosConvite } from './convite-representante.service'

const dados: DadosConvite = {
  empresaNome: 'Carton Wega',
  representanteNome: 'João da Silva',
  email: 'joao@x.com',
  senhaTemporaria: 'Ab3<&>x',
  portalUrl: 'https://representante.vizorerp.com.br/portal-rep',
  logoUrl: 'https://web/logos/23787041000175.png',
}

describe('convite do representante', () => {
  it('normaliza telefone brasileiro', () => {
    expect(normalizarTelefone('(24) 99999-0000')).toBe('5524999990000')
    expect(normalizarTelefone('+55 24 3333-4444')).toBe('552433334444')
    expect(normalizarTelefone('123')).toBeNull()
    expect(normalizarTelefone(null)).toBeNull()
  })
  it('texto traz link, usuário e senha', () => {
    const t = textoConvite(dados)
    expect(t).toContain(dados.portalUrl)
    expect(t).toContain('Usuário: joao@x.com')
    expect(t).toContain('Senha provisória: Ab3<&>x')
    expect(t).toContain('Olá, João!')
  })
  it('html escapa a senha e inclui a logo', () => {
    const h = htmlConvite(dados)
    expect(h).toContain('Ab3&lt;&amp;&gt;x')
    expect(h).not.toContain('Ab3<&>x')
    expect(h).toContain('/logos/23787041000175.png')
  })
  it('html sem logo usa o nome da empresa', () => {
    expect(htmlConvite({ ...dados, logoUrl: null })).toContain('Carton Wega')
  })
  it('link do WhatsApp codifica a mensagem', () => {
    const u = linkWhatsApp('5524999990000', 'a b\nc')
    expect(u).toBe('https://wa.me/5524999990000?text=a%20b%0Ac')
  })
  it('logo pública pelo CNPJ', () => {
    expect(urlLogoEmpresa('23.787.041/0001-75')).toMatch(/\/logos\/23787041000175\.png$/)
    expect(urlLogoEmpresa('')).toBeNull()
  })
})
