import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import {
  situacaoDaConferencia,
  situacaoParaExibir,
  conferenciaLiberaEfetivacao,
  podeConferirCalculo,
  podeSolicitarConferencia,
  pinValido,
  LimitadorPin,
  MAX_FALHAS_PIN,
  JANELA_BLOQUEIO_PIN_MS,
} from './conferencia-calculo.motor'

describe('situacaoDaConferencia', () => {
  it('sem status nao ha conferencia', () => {
    expect(situacaoDaConferencia({ status: null, valorAtual: 100, valorConferido: null })).toBeNull()
    expect(situacaoDaConferencia({ status: undefined, valorAtual: 100, valorConferido: 100 })).toBeNull()
  })
  it('EM_CONFERENCIA fica em conferencia', () => {
    expect(situacaoDaConferencia({ status: 'EM_CONFERENCIA', valorAtual: 100, valorConferido: null })).toBe('EM_CONFERENCIA')
  })
  it('CONFERIDO com o mesmo total conclui (aceita string do Decimal)', () => {
    expect(situacaoDaConferencia({ status: 'CONFERIDO', valorAtual: '999.24', valorConferido: 999.24 })).toBe('CONCLUIDA')
  })
  it('CONFERIDO com total diferente invalida', () => {
    expect(situacaoDaConferencia({ status: 'CONFERIDO', valorAtual: 1000, valorConferido: 999.24 })).toBe('INVALIDADA')
    expect(situacaoDaConferencia({ status: 'CONFERIDO', valorAtual: null, valorConferido: 10 })).toBe('INVALIDADA')
    expect(situacaoDaConferencia({ status: 'CONFERIDO', valorAtual: 10, valorConferido: null })).toBe('INVALIDADA')
  })
  it('propriedade: so libera efetivar quando conferido e o valor nao mudou', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('EM_CONFERENCIA', 'CONFERIDO', null),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        (status, a, b) => {
          const s = situacaoDaConferencia({ status, valorAtual: a / 100, valorConferido: b / 100 })
          expect(conferenciaLiberaEfetivacao(s)).toBe(status === 'CONFERIDO' && a === b)
        },
      ),
    )
  })
})

describe('situacaoParaExibir', () => {
  it('INVALIDADA volta a aparecer como em conferencia', () => {
    expect(situacaoParaExibir('INVALIDADA')).toBe('EM_CONFERENCIA')
    expect(situacaoParaExibir('CONCLUIDA')).toBe('CONCLUIDA')
    expect(situacaoParaExibir(null)).toBeNull()
  })
})

describe('podeConferirCalculo', () => {
  const base = { usuarioId: 'u1', calculistaId: 'u2', perfil: 'OPERADOR', temPermissao: false }
  it('quem fez o calculo confere', () => {
    expect(podeConferirCalculo({ ...base, calculistaId: 'u1' })).toBe(true)
  })
  it('orcamentista com a permissao confere', () => {
    expect(podeConferirCalculo({ ...base, temPermissao: true })).toBe(true)
  })
  it('ADMIN confere', () => {
    expect(podeConferirCalculo({ ...base, perfil: 'ADMIN' })).toBe(true)
    expect(podeConferirCalculo({ ...base, perfil: 'SUPER_ADMIN' })).toBe(true)
  })
  it('outro usuario sem permissao nao confere', () => {
    expect(podeConferirCalculo(base)).toBe(false)
    expect(podeConferirCalculo({ ...base, calculistaId: null })).toBe(false)
  })
})

describe('podeSolicitarConferencia', () => {
  const ok = { estadoPedido: 'ACEITO', statusOrcamento: 'APROVADO', situacao: null as never }
  it('libera apos o aceite do cliente, sem conferencia pedida', () => {
    expect(podeSolicitarConferencia(ok)).toBe(true)
    expect(podeSolicitarConferencia({ ...ok, statusOrcamento: 'ENVIADO' })).toBe(true) // pedido ACEITO
    expect(podeSolicitarConferencia({ ...ok, estadoPedido: 'PROPOSTA_ENVIADA' })).toBe(true) // orcamento APROVADO
  })
  it('nao libera sem aceite, sem orcamento ou com pedido encerrado', () => {
    expect(podeSolicitarConferencia({ ...ok, estadoPedido: 'PROPOSTA_ENVIADA', statusOrcamento: 'ENVIADO' })).toBe(false)
    expect(podeSolicitarConferencia({ ...ok, statusOrcamento: null })).toBe(false)
    expect(podeSolicitarConferencia({ ...ok, estadoPedido: 'CANCELADO' })).toBe(false)
    expect(podeSolicitarConferencia({ ...ok, statusOrcamento: 'RECUSADO' })).toBe(false)
    expect(podeSolicitarConferencia({ ...ok, statusOrcamento: 'CONVERTIDO' })).toBe(false)
  })
  it('nao repete enquanto em conferencia ou ja conferida; invalidada pode pedir de novo', () => {
    expect(podeSolicitarConferencia({ ...ok, situacao: 'EM_CONFERENCIA' })).toBe(false)
    expect(podeSolicitarConferencia({ ...ok, situacao: 'CONCLUIDA' })).toBe(false)
    expect(podeSolicitarConferencia({ ...ok, situacao: 'INVALIDADA' })).toBe(true)
  })
})

describe('pinValido', () => {
  it('exige exatamente 6 digitos', () => {
    expect(pinValido('123456')).toBe(true)
    expect(pinValido('12345')).toBe(false)
    expect(pinValido('1234567')).toBe(false)
    expect(pinValido('12345a')).toBe(false)
    expect(pinValido(123456)).toBe(false)
    expect(pinValido(undefined)).toBe(false)
  })
})

describe('LimitadorPin', () => {
  it('bloqueia depois de MAX_FALHAS_PIN falhas e libera apos a janela', () => {
    const l = new LimitadorPin()
    const t0 = 1_000_000
    for (let i = 0; i < MAX_FALHAS_PIN - 1; i++) l.registrarFalha('u', t0 + i)
    expect(l.minutosRestantes('u', t0 + 10)).toBe(0)
    l.registrarFalha('u', t0 + 20)
    expect(l.minutosRestantes('u', t0 + 30)).toBeGreaterThan(0)
    expect(l.minutosRestantes('u', t0 + JANELA_BLOQUEIO_PIN_MS + 1)).toBe(0)
  })
  it('acerto limpa e usuarios sao independentes', () => {
    const l = new LimitadorPin()
    for (let i = 0; i < MAX_FALHAS_PIN; i++) l.registrarFalha('a', 1000 + i)
    expect(l.minutosRestantes('a', 2000)).toBeGreaterThan(0)
    expect(l.minutosRestantes('b', 2000)).toBe(0)
    l.limpar('a')
    expect(l.minutosRestantes('a', 2000)).toBe(0)
  })
})
