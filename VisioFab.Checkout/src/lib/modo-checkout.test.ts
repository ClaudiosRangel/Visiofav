import { describe, it, expect, beforeEach } from 'vitest'
import {
  definirUltimoModo,
  expiracaoDoToken,
  FUNCIONARIO_NOME_STORAGE_KEY,
  iniciarModoLogin,
  limparDadosModoLogin,
  obterCentroSalvo,
  obterMaquinaSalva,
  obterModo,
  rotaDeEntrada,
  salvarMaquina,
  ULTIMO_MODO_STORAGE_KEY,
} from './modo-checkout'

function jwtComExp(expSegundos: number): string {
  const corpo = btoa(JSON.stringify({ exp: expSegundos })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `cabecalho.${corpo}.assinatura`
}

beforeEach(() => window.localStorage.clear())

describe('modo do Checkout', () => {
  it('sem nada guardado é TERMINAL (comportamento de sempre) e a entrada é o login do terminal', () => {
    expect(obterModo()).toBe('TERMINAL')
    expect(rotaDeEntrada()).toBe('/login-terminal')
  })

  it('depois do login do operador o modo é LOGIN e a entrada passa a ser a do operador', () => {
    iniciarModoLogin({ funcionarioId: 'f1', nome: 'João' }, new Date('2026-12-17T08:00:00Z'))
    expect(obterModo()).toBe('LOGIN')
    expect(rotaDeEntrada()).toBe('/login-operador')
    expect(window.localStorage.getItem(FUNCIONARIO_NOME_STORAGE_KEY)).toBe('João')
  })

  it('o logout limpa o Modo Login mas lembra o último modo, para voltar à tela de entrada certa', () => {
    iniciarModoLogin({ funcionarioId: 'f1', nome: 'João' }, new Date())
    salvarMaquina('c1', { codigo: 'CT-1', descricao: 'Cortadeira', tipoProcesso: 'Corte' })
    limparDadosModoLogin()
    expect(obterModo()).toBe('TERMINAL')
    expect(obterMaquinaSalva()).toBeNull()
    expect(obterCentroSalvo()).toBeNull()
    expect(window.localStorage.getItem(FUNCIONARIO_NOME_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(ULTIMO_MODO_STORAGE_KEY)).toBe('LOGIN')
    expect(rotaDeEntrada()).toBe('/login-operador')
  })

  it('terminal ativado depois volta a apontar para o login do terminal', () => {
    iniciarModoLogin({ funcionarioId: 'f1', nome: 'João' }, new Date())
    limparDadosModoLogin()
    definirUltimoModo('TERMINAL')
    expect(rotaDeEntrada()).toBe('/login-terminal')
  })

  it('guarda e devolve a máquina escolhida', () => {
    salvarMaquina('c1', { codigo: 'CT-1', descricao: 'Cortadeira', tipoProcesso: 'Corte' })
    expect(obterCentroSalvo()).toBe('c1')
    expect(obterMaquinaSalva()).toEqual({ codigo: 'CT-1', descricao: 'Cortadeira', tipoProcesso: 'Corte' })
  })

  it('máquina salva corrompida não quebra a tela', () => {
    window.localStorage.setItem('checkout_maquina_info', '{nao-json')
    expect(obterMaquinaSalva()).toBeNull()
  })
})

describe('expiracaoDoToken', () => {
  it('lê o exp do JWT', () => {
    const exp = Math.floor(Date.parse('2026-12-17T20:00:00Z') / 1000)
    expect(expiracaoDoToken(jwtComExp(exp)).toISOString()).toBe('2026-12-17T20:00:00.000Z')
  })

  it('token ilegível assume 12h a partir de agora', () => {
    const agora = Date.parse('2026-12-17T08:00:00Z')
    expect(expiracaoDoToken('lixo', agora).toISOString()).toBe('2026-12-17T20:00:00.000Z')
  })
})
