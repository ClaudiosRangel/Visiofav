import { describe, it, expect } from 'vitest'
import * as fc from 'fast-check'
import { resolverPeriodo, periodoAnterior, variacaoPerc, mesCorrente, periodoDaMeta, ehMesCompleto, diasDoPeriodo } from './gerencial-periodo'
import { semaforo } from './gerencial-semaforo'
import { calcularFunil, agruparMotivos, margemBrutaPerc, desvioPerc, faixaAtraso, mediaPonderada, rankingPor } from './gerencial-calculo'

describe('periodo', () => {
  it('sem parametros usa o mes corrente', () => {
    const agora = new Date('2026-12-15T10:00:00Z')
    const p = resolverPeriodo(undefined, undefined, agora)
    expect(p.inicio.toISOString()).toBe('2026-12-01T00:00:00.000Z')
    expect(p.fim.toISOString()).toBe('2026-12-31T23:59:59.999Z')
    expect(ehMesCompleto(p)).toBe(true)
    expect(periodoDaMeta(p)).toBe('2026-12')
  })

  it('inverte inicio e fim quando trocados', () => {
    const p = resolverPeriodo('2026-03-31', '2026-03-01')
    expect(p.inicio.toISOString().slice(0, 10)).toBe('2026-03-01')
    expect(p.fim.toISOString().slice(0, 10)).toBe('2026-03-31')
  })

  it('periodo anterior tem a mesma duracao e termina um instante antes do inicio', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 800 }), fc.integer({ min: 0, max: 200 }), (offset, dur) => {
        const base = Date.UTC(2024, 0, 1) + offset * 86_400_000
        const ini = new Date(base).toISOString().slice(0, 10)
        const fim = new Date(base + dur * 86_400_000).toISOString().slice(0, 10)
        const p = resolverPeriodo(ini, fim)
        const a = periodoAnterior(p)
        expect(diasDoPeriodo(a)).toBe(diasDoPeriodo(p))
        expect(a.fim.getTime()).toBe(p.inicio.getTime() - 1)
      }),
    )
  })

  it('variacao percentual', () => {
    expect(variacaoPerc(110, 100)).toBe(10)
    expect(variacaoPerc(90, 100)).toBe(-10)
    expect(variacaoPerc(10, 0)).toBeNull()
    expect(variacaoPerc(10, null)).toBeNull()
  })

  it('mesCorrente cobre fevereiro bissexto', () => {
    const p = mesCorrente(new Date('2028-02-10T00:00:00Z'))
    expect(p.fim.getUTCDate()).toBe(29)
  })
})

describe('semaforo', () => {
  it('maior melhor', () => {
    expect(semaforo(100, 100)).toBe('verde')
    expect(semaforo(95, 100)).toBe('ambar')
    expect(semaforo(80, 100)).toBe('vermelho')
  })
  it('menor melhor', () => {
    expect(semaforo(5, 5, 'menor')).toBe('verde')
    expect(semaforo(5.4, 5, 'menor')).toBe('ambar')
    expect(semaforo(9, 5, 'menor')).toBe('vermelho')
  })
  it('sem meta e neutro', () => {
    expect(semaforo(10, null)).toBe('neutro')
    expect(semaforo(null, 10)).toBe('neutro')
    expect(semaforo(10, 0)).toBe('neutro')
  })
  it('propriedade: com meta fixa, valor maior nunca piora a cor (sentido maior)', () => {
    const ordem = { vermelho: 0, ambar: 1, verde: 2, neutro: -1 } as const
    fc.assert(
      fc.property(fc.double({ min: 1, max: 1e6, noNaN: true }), fc.double({ min: 0, max: 2e6, noNaN: true }), fc.double({ min: 0, max: 2e6, noNaN: true }), (meta, a, b) => {
        const [menor, maior] = a <= b ? [a, b] : [b, a]
        expect(ordem[semaforo(maior, meta)]).toBeGreaterThanOrEqual(ordem[semaforo(menor, meta)])
      }),
    )
  })
})

describe('funil', () => {
  it('conta etapas e conversao', () => {
    const f = calcularFunil([
      { status: 'RASCUNHO', valor: 100 },
      { status: 'ENVIADO', valor: 200 },
      { status: 'APROVADO', valor: 300 },
      { status: 'CONVERTIDO', valor: 400 },
      { status: 'RECUSADO', valor: 500 },
      { status: 'VENCIDO', valor: 600 },
    ])
    expect(f.criados).toBe(6)
    expect(f.enviados).toBe(5)
    expect(f.aprovados).toBe(2)
    expect(f.recusados).toBe(1)
    expect(f.vencidos).toBe(1)
    expect(f.valorAprovados).toBe(700)
    expect(f.conversaoQtdPerc).toBe(40)
  })

  it('propriedade: conversao fica entre 0 e 100 e aprovados+recusados+vencidos <= enviados', () => {
    const status = fc.constantFrom('RASCUNHO', 'ENVIADO', 'APROVADO', 'CONVERTIDO', 'RECUSADO', 'VENCIDO')
    fc.assert(
      fc.property(fc.array(fc.record({ status, valor: fc.double({ min: 0, max: 1e6, noNaN: true }) })), (itens) => {
        const f = calcularFunil(itens)
        expect(f.conversaoQtdPerc).toBeGreaterThanOrEqual(0)
        expect(f.conversaoQtdPerc).toBeLessThanOrEqual(100)
        expect(f.conversaoValorPerc).toBeLessThanOrEqual(100)
        expect(f.aprovados + f.recusados + f.vencidos).toBeLessThanOrEqual(f.enviados)
        expect(f.criados).toBe(itens.length)
      }),
    )
  })
})

describe('motivos', () => {
  it('agrupa ignorando caixa e espacos, e rotula vazio', () => {
    const r = agruparMotivos([
      { motivo: 'Preço alto', valor: 10 },
      { motivo: '  preço   alto ', valor: 20 },
      { motivo: null, valor: 5 },
      { motivo: '', valor: 5 },
    ])
    expect(r[0].quantidade).toBe(2)
    expect(r[0].valor).toBe(30)
    expect(r[1].motivo).toBe('Sem motivo informado')
    expect(r[1].quantidade).toBe(2)
    expect(r.reduce((s, m) => s + m.percentual, 0)).toBeCloseTo(100, 1)
  })
})

describe('margem e desvio', () => {
  it('margem bruta', () => {
    expect(margemBrutaPerc(1000, 800)).toBe(20)
    expect(margemBrutaPerc(0, 10)).toBeNull()
  })
  it('desvio', () => {
    expect(desvioPerc(100, 110)).toBe(10)
    expect(desvioPerc(100, 90)).toBe(-10)
    expect(desvioPerc(0, 10)).toBeNull()
  })
})

describe('faixas, media e ranking', () => {
  it('faixa de atraso', () => {
    expect(faixaAtraso(1)).toBe('0-30')
    expect(faixaAtraso(31)).toBe('31-60')
    expect(faixaAtraso(61)).toBe('61-90')
    expect(faixaAtraso(120)).toBe('90+')
  })
  it('media ponderada ignora sem valor', () => {
    expect(mediaPonderada([{ valor: 10, peso: 1 }, { valor: 20, peso: 3 }, { valor: null, peso: 100 }])).toBe(17.5)
    expect(mediaPonderada([])).toBeNull()
  })
  it('ranking ordena por valor e limita', () => {
    const r = rankingPor(
      [{ k: 'a', v: 10 }, { k: 'b', v: 50 }, { k: 'a', v: 5 }, { k: null, v: 1 }],
      (i) => i.k,
      (c) => c.toUpperCase(),
      (i) => i.v,
      2,
    )
    expect(r).toHaveLength(2)
    expect(r[0].rotulo).toBe('B')
    expect(r[1].quantidade).toBe(2)
  })
})
