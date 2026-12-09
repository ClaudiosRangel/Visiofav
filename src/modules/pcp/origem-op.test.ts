import { describe, it, expect } from 'vitest'
import { ORIGENS_CALCGRAF, classificarOrigemOp, filtroOrigemCalcgraf, filtroOrigemVizor } from './origem-op'

describe('classificarOrigemOp', () => {
  it('PDF e agente são Calcgraf e não nasceram no Vizor', () => {
    const pdf = classificarOrigemOp('PDF_GPRINT')
    expect(pdf).toMatchObject({ grupo: 'CALCGRAF_PDF', rotulo: 'Calcgraf', nasceuNoVizor: false })
    const agente = classificarOrigemOp('AGENTE_CALCGRAF')
    expect(agente).toMatchObject({ grupo: 'CALCGRAF_AGENTE', rotulo: 'Calcgraf', nasceuNoVizor: false })
  })

  it('os dois caminhos de emissão do Vizor, avulsa e manual são Vizor', () => {
    for (const v of ['NATIVA_CALCULO', 'ORCAMENTO_GRAFICO', 'AVULSA', 'MANUAL']) {
      const o = classificarOrigemOp(v)
      expect(o.grupo).toBe('VIZOR')
      expect(o.rotulo).toBe('Vizor')
      expect(o.nasceuNoVizor).toBe(true)
      expect(o.valor).toBe(v)
    }
  })

  it('OP sem origem registrada é Vizor (criada direto no ERP)', () => {
    expect(classificarOrigemOp(null)).toMatchObject({ grupo: 'VIZOR', nasceuNoVizor: true, valor: null })
    expect(classificarOrigemOp(undefined).nasceuNoVizor).toBe(true)
  })

  it('valor desconhecido não vira Calcgraf', () => {
    expect(classificarOrigemOp('OUTRA_COISA').grupo).toBe('VIZOR')
  })

  it('cada caminho de criação tem um detalhe legível', () => {
    expect(classificarOrigemOp('NATIVA_CALCULO').detalhe).toMatch(/orçamento/i)
    expect(classificarOrigemOp('AVULSA').detalhe).toMatch(/avulsa/i)
    expect(classificarOrigemOp('PDF_GPRINT').detalhe).toMatch(/PDF/)
  })
})

describe('filtros Prisma', () => {
  it('o filtro Vizor inclui os nulos e exclui só os dois do Calcgraf', () => {
    expect(filtroOrigemVizor().OR).toEqual([{ origemImportacao: null }, { origemImportacao: { notIn: ['PDF_GPRINT', 'AGENTE_CALCGRAF'] } }])
  })

  it('o filtro Calcgraf usa exatamente os dois valores', () => {
    expect(filtroOrigemCalcgraf().origemImportacao.in).toEqual([...ORIGENS_CALCGRAF])
  })

  it('cada chamada devolve um objeto novo (o Prisma pode mutar)', () => {
    expect(filtroOrigemVizor()).not.toBe(filtroOrigemVizor())
  })

  it('Vizor e Calcgraf nunca se sobrepõem', () => {
    const todos = ['PDF_GPRINT', 'AGENTE_CALCGRAF', 'NATIVA_CALCULO', 'ORCAMENTO_GRAFICO', 'AVULSA', 'MANUAL', null]
    for (const v of todos) {
      const vizor = !ORIGENS_CALCGRAF.includes(v as string)
      expect(classificarOrigemOp(v).nasceuNoVizor).toBe(vizor)
    }
  })
})
