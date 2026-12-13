import { describe, expect, it } from 'vitest'
import { descricaoDaMensagem, textoDaMensagem, validarAnexoMensagem, MensagemError } from './mensagens.service'

const buf = (n: number) => Buffer.alloc(n, 1)

describe('anexos do chat', () => {
  it('aceita imagem e áudio', () => {
    expect(validarAnexoMensagem({ nome: 'a.png', mime: 'image/png', buffer: buf(10) })).toBe('image/png')
    expect(validarAnexoMensagem({ nome: 'a.webm', mime: 'audio/webm;codecs=opus', buffer: buf(10) })).toBe('audio/webm')
  })
  it('recusa SVG, PDF, vazio e arquivo grande', () => {
    expect(() => validarAnexoMensagem({ nome: 'a.svg', mime: 'image/svg+xml', buffer: buf(10) })).toThrow(MensagemError)
    expect(() => validarAnexoMensagem({ nome: 'a.pdf', mime: 'application/pdf', buffer: buf(10) })).toThrow(MensagemError)
    expect(() => validarAnexoMensagem({ nome: 'a.png', mime: 'image/png', buffer: buf(0) })).toThrow(MensagemError)
    expect(() => validarAnexoMensagem({ nome: 'a.png', mime: 'image/png', buffer: buf(10 * 1024 * 1024 + 1) })).toThrow(MensagemError)
  })
  it('texto é opcional só com anexo', () => {
    expect(textoDaMensagem('', true)).toBe('')
    expect(() => textoDaMensagem('  ', false)).toThrow(MensagemError)
    expect(textoDaMensagem(' oi ', true)).toBe('oi')
  })
  it('descreve mensagens sem texto', () => {
    expect(descricaoDaMensagem('', 'audio/webm')).toBe('🎤 Áudio')
    expect(descricaoDaMensagem('', 'image/png')).toBe('📷 Imagem')
    expect(descricaoDaMensagem('olá', 'image/png')).toBe('olá')
  })
})
