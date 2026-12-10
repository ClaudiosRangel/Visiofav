import { describe, it, expect } from 'vitest'
import { calcularStatusEntregas, produzidoUltimaEtapaEmUnidades } from './entregas-status.motor'

const ent = (id: string, dia: number, quantidade: number, status = 'PENDENTE') => ({ id, dataEntrega: new Date(2026, 11, dia), quantidade, status })

describe('calcularStatusEntregas', () => {
  it('OP de 80.000 com 4 entregas e 40.000 produzidos atende as duas primeiras', () => {
    const r = calcularStatusEntregas([ent('a', 1, 20000), ent('b', 2, 20000), ent('c', 3, 20000), ent('d', 4, 20000)], 40000)
    expect(r.map((x) => x.statusCalculado)).toEqual(['PRODUZIDA', 'PRODUZIDA', 'PENDENTE', 'PENDENTE'])
  })
  it('parcial quando cobre só parte da entrega', () => {
    const r = calcularStatusEntregas([ent('a', 1, 20000), ent('b', 2, 20000)], 30000)
    expect(r.map((x) => x.statusCalculado)).toEqual(['PRODUZIDA', 'PARCIAL'])
    expect(r[1].atendido).toBe(10000)
  })
  it('ordena por data independentemente da ordem recebida', () => {
    const r = calcularStatusEntregas([ent('b', 2, 100), ent('a', 1, 100)], 100)
    expect(r.find((x) => x.id === 'a')!.statusCalculado).toBe('PRODUZIDA')
    expect(r.find((x) => x.id === 'b')!.statusCalculado).toBe('PENDENTE')
  })
  it('respeita status manual e expedido', () => {
    const r = calcularStatusEntregas([ent('a', 1, 100, 'EXPEDIDO'), ent('b', 2, 100, 'PRODUZIDO'), ent('c', 3, 100)], 0)
    expect(r.map((x) => x.statusCalculado)).toEqual(['EXPEDIDO', 'PRODUZIDA', 'PENDENTE'])
  })
  it('sem produção tudo pendente', () => {
    expect(calcularStatusEntregas([ent('a', 1, 100)], 0)[0].statusCalculado).toBe('PENDENTE')
  })
})

describe('produzidoUltimaEtapaEmUnidades', () => {
  it('soma etapa original e saldo da mesma sequência e converte folhas em unidades', () => {
    const etapas = [
      { posicaoProcesso: 1, sequencia: 1, descricao: 'Impressão', base: 'TIRAGEM' as const, produzido: 99999 },
      { posicaoProcesso: 3, sequencia: 5, descricao: 'Laminação maior', base: 'TIRAGEM' as const, produzido: 3360 },
      { posicaoProcesso: 3, sequencia: 5, descricao: 'Laminação maior [saldo 9974 folhas / 29921 un]', base: 'TIRAGEM' as const, produzido: 1000 },
      { posicaoProcesso: 3, sequencia: 4, descricao: 'Guilhotina', base: 'TIRAGEM' as const, produzido: 5000 },
    ]
    // 40.000 un / 13.334 folhas ≈ 3 un por folha
    expect(produzidoUltimaEtapaEmUnidades(etapas, 40000, 13334)).toBeCloseTo((3360 + 1000) * (40000 / 13334), 5)
  })
  it('sem etapas retorna 0', () => {
    expect(produzidoUltimaEtapaEmUnidades([], 100, 100)).toBe(0)
  })
})
