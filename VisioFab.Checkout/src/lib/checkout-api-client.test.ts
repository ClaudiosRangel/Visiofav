import { describe, it, expect, beforeEach } from 'vitest'
import type { InternalAxiosRequestConfig } from 'axios'
import { AxiosHeaders } from 'axios'
import { checkoutApiClient } from './checkout-api-client'
import { cabecalhosDispositivo, DISPOSITIVO_STORAGE_KEY, obterIdentificadorDispositivo } from './dispositivo'
import { iniciarModoLogin, salvarMaquina } from './modo-checkout'

// Executa só o interceptor de requisição, como o axios faria antes de enviar.
function passarPeloInterceptor(): InternalAxiosRequestConfig {
  const handlers = (checkoutApiClient.interceptors.request as unknown as {
    handlers: Array<{ fulfilled: (c: InternalAxiosRequestConfig) => InternalAxiosRequestConfig } | null>
  }).handlers
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig
  return handlers.reduce((c, h) => (h ? h.fulfilled(c) : c), config)
}

beforeEach(() => window.localStorage.clear())

describe('identificação do aparelho', () => {
  it('gera o identificador uma vez e reaproveita nas chamadas seguintes', () => {
    const a = obterIdentificadorDispositivo()
    const b = obterIdentificadorDispositivo()
    expect(a).toMatch(/^[A-Za-z0-9._:-]{8,120}$/)
    expect(b).toBe(a)
    expect(window.localStorage.getItem(DISPOSITIVO_STORAGE_KEY)).toBe(a)
  })

  it('identificador guardado em formato inválido é substituído', () => {
    window.localStorage.setItem(DISPOSITIVO_STORAGE_KEY, "abc'; DROP")
    expect(obterIdentificadorDispositivo()).toMatch(/^[A-Za-z0-9._:-]{8,120}$/)
  })

  it('cabeçalhos trazem aparelho, versão do app e hora do aparelho', () => {
    const h = cabecalhosDispositivo(new Date('2026-12-17T10:00:00Z'))
    expect(h['x-dispositivo-id']).toBeTruthy()
    expect(h['x-app-versao']).toBeTruthy()
    expect(h['x-hora-aparelho']).toBe('2026-12-17T10:00:00.000Z')
  })
})

describe('interceptor de requisição do Checkout', () => {
  it('Modo Terminal (padrão): envia o aparelho e NÃO envia x-centro-id (nada muda para quem usa o terminal)', () => {
    window.localStorage.setItem('checkout_token', 'tok-terminal')
    const config = passarPeloInterceptor()
    expect(config.headers.get('Authorization')).toBe('Bearer tok-terminal')
    expect(config.headers.get('x-dispositivo-id')).toBeTruthy()
    expect(config.headers.get('x-centro-id')).toBeUndefined()
  })

  it('Modo Terminal não manda x-centro-id nem se sobrar um centro guardado', () => {
    window.localStorage.setItem('checkout_centro_producao_id', 'c-do-terminal')
    expect(passarPeloInterceptor().headers.get('x-centro-id')).toBeUndefined()
  })

  it('Modo Login: envia a máquina escolhida em x-centro-id', () => {
    window.localStorage.setItem('checkout_token', 'tok-operador')
    iniciarModoLogin({ funcionarioId: 'f1', nome: 'João' }, new Date())
    salvarMaquina('centro-1', { codigo: 'CT-1', descricao: 'Cortadeira', tipoProcesso: null })
    const config = passarPeloInterceptor()
    expect(config.headers.get('x-centro-id')).toBe('centro-1')
    expect(config.headers.get('Authorization')).toBe('Bearer tok-operador')
  })

  it('Modo Login sem máquina escolhida ainda não envia x-centro-id', () => {
    iniciarModoLogin({ funcionarioId: 'f1', nome: 'João' }, new Date())
    expect(passarPeloInterceptor().headers.get('x-centro-id')).toBeUndefined()
  })
})
