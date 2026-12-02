import { describe, expect, it } from 'vitest'
import { resolverMime } from './anexo-pedido-proposta.service'

describe('resolverMime', () => {
  it('mantém o tipo informado quando é válido', () => {
    expect(resolverMime('foto.png', 'image/png')).toBe('image/png')
    expect(resolverMime('x.pdf', 'application/pdf')).toBe('application/pdf')
  })

  it('deduz pela extensão quando o navegador não informa o tipo (HEIC no Windows)', () => {
    expect(resolverMime('IMG_0001.HEIC', '')).toBe('image/heic')
    expect(resolverMime('arte.tif', 'application/octet-stream')).toBe('image/tiff')
    expect(resolverMime('proposta.PDF', undefined)).toBe('application/pdf')
  })

  it('extensão desconhecida continua sem tipo válido', () => {
    expect(resolverMime('planilha.xlsx', '')).toBe('')
  })
})
