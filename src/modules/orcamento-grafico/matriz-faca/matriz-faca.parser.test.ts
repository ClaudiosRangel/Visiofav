import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { extrairFacas, lerFacasDoDocx, paragrafosDoXml, proximoCodigoMatriz } from './matriz-faca.parser'

describe('proximoCodigoMatriz', () => {
  it('continua a numeração do tipo no mesmo padrão', () => {
    expect(proximoCodigoMatriz('MATRIZ', ['1700B', '2583B', '1761', '999B'])).toBe('2584B')
    expect(proximoCodigoMatriz('PROVA', ['M0003P', 'M0103P', 'M0034P'])).toBe('M0104P')
    expect(proximoCodigoMatriz('PILOTO', ['M179P', 'M188P', 'M0102P'])).toBe('M189P')
    expect(proximoCodigoMatriz('SACOLA', ['170', '176'])).toBe('177')
  })
  it('sem códigos usa o padrão inicial do tipo', () => {
    expect(proximoCodigoMatriz('MATRIZ', [])).toBe('1B')
    expect(proximoCodigoMatriz('PROVA', ['xx'])).toBe('M0001P')
  })
})

describe('extrairFacas', () => {
  it('reconhece matriz, prova, piloto e a seção de sacolas', () => {
    const r = extrairFacas([
      'Matriz 1700B – Euroderm Argan',
      'Matriz:2583B – POTE 10L AÇAI - TAMPA',
      'Matriz 1761 - Cinta Pet in Box',
      'MATRIZ DE SACOLAS',
      'Matriz 170 – Sacola Pequena',
      'MATRIZ DE PROVA',
      'Faca de Prova – M0034P – Cory Bala Icekiss 348g',
      'Faca de Prova – M0003P',
      'Faca Piloto – M179P – PILOTO CARTUCHO',
      'Faca Pilo – M113P – Haskell Kit 500',
      'Faca Piloto – M0102P – Sukest projeto relevo',
      'Faca de Prova – M0102P – Brasil Gourmet',
      'Texto qualquer',
    ])
    expect(r).toEqual([
      { tipo: 'MATRIZ', codigo: '1700B', descricao: 'Euroderm Argan' },
      { tipo: 'MATRIZ', codigo: '2583B', descricao: 'POTE 10L AÇAI - TAMPA' },
      { tipo: 'MATRIZ', codigo: '1761', descricao: 'Cinta Pet in Box' },
      { tipo: 'SACOLA', codigo: '170', descricao: 'Sacola Pequena' },
      { tipo: 'PROVA', codigo: 'M0034P', descricao: 'Cory Bala Icekiss 348g' },
      { tipo: 'PROVA', codigo: 'M0003P', descricao: null },
      { tipo: 'PILOTO', codigo: 'M179P', descricao: 'PILOTO CARTUCHO' },
      { tipo: 'PILOTO', codigo: 'M113P', descricao: 'Haskell Kit 500' },
      { tipo: 'PILOTO', codigo: 'M0102P', descricao: 'Sukest projeto relevo' },
      { tipo: 'PROVA', codigo: 'M0102P', descricao: 'Brasil Gourmet' },
    ])
  })

  it('ignora repetição do mesmo tipo + código', () => {
    expect(extrairFacas(['Matriz 1700B – A', 'Matriz 1700B – B'])).toEqual([{ tipo: 'MATRIZ', codigo: '1700B', descricao: 'A' }])
  })

  it('junta os pedaços de texto do parágrafo e decodifica entidades', () => {
    const xml = '<w:body><w:p><w:r><w:t>Matriz 1</w:t></w:r><w:r><w:t xml:space="preserve">700B – A &amp; B</w:t></w:r></w:p><w:p><w:r><w:t> </w:t></w:r></w:p></w:body>'
    expect(paragrafosDoXml(xml)).toEqual(['Matriz 1700B – A & B'])
  })
})

// Documento real (fica na raiz do projeto, não versionado): valida a leitura do zip ponta a ponta.
const DOCX = path.resolve(__dirname, '../../../../Número de Facas - Corte Vinco.docx')
describe.skipIf(!fs.existsSync(DOCX))('documento real "Número de Facas - Corte Vinco"', () => {
  it('lê as facas do .docx', () => {
    const facas = lerFacasDoDocx(fs.readFileSync(DOCX))
    expect(facas.length).toBeGreaterThan(1000)
    expect(facas).toContainEqual({ tipo: 'MATRIZ', codigo: '1700B', descricao: 'Euroderm Argan' })
    expect(facas.some((f) => f.tipo === 'SACOLA')).toBe(true)
    expect(facas.filter((f) => f.tipo === 'PILOTO').length).toBeGreaterThanOrEqual(85)
  })
})
