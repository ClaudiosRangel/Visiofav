import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseGprintPdf } from './gprint-parser'
import { extrairTextoPdf } from '../pdf-extractor.service'

// OP 3270 (Parte 1 / Parte 2): "(Todos os planos)" e grupo "(Cartão 01,Cartão 02)"
// que quebrou de linha no PDF. Usa o PDF real da raiz do projeto quando presente.
const PDF = join(__dirname, '../../../../../OP 3270.pdf')

describe.skipIf(!existsSync(PDF))('parser GPrint — OP 3270 (todos os planos)', () => {
  it('desmembra as operações por plano', async () => {
    const { texto } = await extrairTextoPdf(readFileSync(PDF))
    const d = parseGprintPdf(texto)
    const porMaquina = (m: string) => d.etapas.filter((e) => (e.maquina ?? '').startsWith(m)).map((e) => e.planoNome)

    expect(d.planos?.map((p) => p.nome)).toEqual(['Cartão 01', 'Cartão 01 (C)', 'Cartão 02', 'Cartão 02 (C)'])
    const todos = ['Cartão 01', 'Cartão 01 (C)', 'Cartão 02', 'Cartão 02 (C)']
    expect(porMaquina('Heidelberg')).toEqual(todos)
    expect(porMaquina('Cortadeira (Grande)')).toEqual(todos)
    expect(porMaquina('Guilhotina maior')).toEqual(todos)
    expect(porMaquina('Verniz')).toEqual(todos)
    expect(porMaquina('Bobst')).toEqual(['Cartão 01', 'Cartão 02'])
    expect(porMaquina('Jato')).toEqual(['Cartão 01', 'Cartão 02'])
    expect(porMaquina('Destacar')).toEqual(['Cartão 01', 'Cartão 02'])
    // nome do centro sem "(Todos os planos)" nem "(Cartão" pendurado
    expect(d.etapas.some((e) => /todos os planos|\(Cart(ão)?\s*$/i.test(e.maquina ?? ''))).toBe(false)
  }, 30_000) // lê e extrai um PDF real: pode passar de 5s quando a suíte inteira roda junto
})
