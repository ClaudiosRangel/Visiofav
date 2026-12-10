import { describe, it, expect } from 'vitest'
import { capturarTextoProgramacaoEntrega } from './gprint-parser'

describe('capturarTextoProgramacaoEntrega', () => {
  it('junta a linha de continuação (caso OP 3260)', () => {
    const texto = [
      'Programação de Entrega:   3231 - 26.000 para 03/12/26, 26.000 para 04/12/26, 26.000 para 05/12/26, 26.000 para',
      '07/12/26, 26.000 para 08/12/26',
      'Materiais',
    ].join('\n')
    const t = capturarTextoProgramacaoEntrega(texto)!
    const datas = [...t.matchAll(/([\d.,]+)\s*(?:para|p\/)\s*(\d{2}\/\d{2}\/\d{2,4})/gi)].map((m) => m[2])
    expect(datas).toEqual(['03/12/26', '04/12/26', '05/12/26', '07/12/26', '08/12/26'])
  })

  it('não consome a linha seguinte quando não é continuação', () => {
    const texto = 'Programação de Entrega: 4590 - 1.200.000 para 06/07/26\nMateriais   Qtd\n'
    expect(capturarTextoProgramacaoEntrega(texto)).toBe('4590 - 1.200.000 para 06/07/26')
  })

  it('retorna null sem o campo', () => {
    expect(capturarTextoProgramacaoEntrega('sem nada')).toBeNull()
  })
})
