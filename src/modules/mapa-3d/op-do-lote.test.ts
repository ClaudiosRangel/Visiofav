import { describe, it, expect } from 'vitest'
import { referenciaDoLote, tagObservacao, indexarOps, type OpResumo } from './op-do-lote'

const op = (p: Partial<OpResumo>): OpResumo => ({
  id: 'x', numero: 10, referenciaExterna: null, lote: null, observacoes: null, clienteNome: null,
  status: 'PROGRAMADA', quantidade: 1000, dataEntregaPrevista: null, ...p,
})

describe('referenciaDoLote', () => {
  it('aceita variações de "OP <ref>"', () => {
    expect(referenciaDoLote('OP 3274')).toBe('3274')
    expect(referenciaDoLote('op-4-101')).toBe('4-101')
    expect(referenciaDoLote('OP:AV-3')).toBe('AV-3')
    expect(referenciaDoLote('L2026-01')).toBeNull()
    expect(referenciaDoLote(null)).toBeNull()
  })
})

describe('tagObservacao', () => {
  it('lê a tag da linha certa', () => {
    const obs = '[Cliente] Gerdau Riograndense\r\n[Produto] Rótulo p/ farpado\n[Cores] 3x0'
    expect(tagObservacao(obs, 'Cliente')).toBe('Gerdau Riograndense')
    expect(tagObservacao(obs, 'Produto')).toBe('Rótulo p/ farpado')
    expect(tagObservacao(obs, 'Matriz')).toBeNull()
  })
})

describe('indexarOps', () => {
  it('prioriza o lote exato da OP e usa a tag de cliente antes do cadastro', () => {
    const buscar = indexarOps([
      op({ id: 'a', lote: 'L-77', referenciaExterna: '3274', observacoes: '[Cliente] Vapza', clienteNome: 'Cadastro' }),
      op({ id: 'b', numero: 55, referenciaExterna: '4-101', clienteNome: 'Cliente B' }),
    ])
    expect(buscar('l-77')?.id).toBe('a')
    expect(buscar('L-77')?.cliente).toBe('Vapza')
    expect(buscar('OP 3274')?.id).toBe('a')
    expect(buscar('OP 4-101')?.cliente).toBe('Cliente B')
    expect(buscar('OP 55')?.id).toBe('b')
    expect(buscar('sem-op')).toBeNull()
  })
})
