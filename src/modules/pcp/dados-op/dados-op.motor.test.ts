import { describe, it, expect } from 'vitest'
import {
  DadosOpError, avisosNaoBloqueantes, entregasParaOp, linhasBobina, montarObservacoesOp, normalizarDados,
  pendenciasBloqueantes, primeiraEntrega, quantidadeExcedente, sugerirCartao,
} from './dados-op.motor'

describe('normalizarDados', () => {
  it('aceita o mínimo e aplica padrões', () => {
    const d = normalizarDados({ dataEntrega: '2026-10-23' })
    expect(d.prioridade).toBe('NORMAL')
    expect(d.cartaoSituacao).toBe('NAO_INFORMADO')
    expect(d.facaSituacao).toBe('NAO_INFORMADA')
    expect(d.entregas).toEqual([])
  })

  it('recusa prioridade e data inválidas, com a lista de erros', () => {
    try {
      normalizarDados({ prioridade: 'XX', dataEntrega: '23/10/2026' })
      throw new Error('deveria falhar')
    } catch (e) {
      expect(e).toBeInstanceOf(DadosOpError)
      expect((e as DadosOpError).erros).toHaveLength(2)
    }
  })

  it('recusa 31 de fevereiro', () => {
    expect(() => normalizarDados({ dataEntrega: '2026-02-31' })).toThrow(DadosOpError)
  })

  it('faca existente exige o número da matriz; faca nova descarta o número', () => {
    expect(() => normalizarDados({ facaSituacao: 'EXISTENTE' })).toThrow(DadosOpError)
    expect(normalizarDados({ facaSituacao: 'EXISTENTE', numeroMatriz: ' 2529B ' }).numeroMatriz).toBe('2529B')
    expect(normalizarDados({ facaSituacao: 'NOVA', numeroMatriz: '2529B' }).numeroMatriz).toBeNull()
  })

  it('cartão: exige os kg conforme a situação e zera o que não se aplica', () => {
    expect(() => normalizarDados({ cartaoSituacao: 'EM_ESTOQUE' })).toThrow(DadosOpError)
    expect(() => normalizarDados({ cartaoSituacao: 'ENCOMENDADO' })).toThrow(DadosOpError)
    expect(() => normalizarDados({ cartaoSituacao: 'PARCIAL', cartaoKgEstoque: 10 })).toThrow(DadosOpError)
    const d = normalizarDados({ cartaoSituacao: 'ENCOMENDADO', cartaoKgEncomendado: 50, cartaoKgEstoque: 99 })
    expect(d.cartaoKgEstoque).toBeNull()
    expect(d.cartaoKgEncomendado).toBe(50)
  })

  it('entregas parciais: ordena por data e recusa quantidade zero', () => {
    const d = normalizarDados({ entregas: [{ data: '2026-11-10', quantidade: 5 }, { data: '2026-10-23', quantidade: 3 }] })
    expect(d.entregas.map((x) => x.data)).toEqual(['2026-10-23', '2026-11-10'])
    expect(() => normalizarDados({ entregas: [{ data: '2026-10-23', quantidade: 0 }] })).toThrow(DadosOpError)
  })

  it('excedente fora de 0..100 é recusado', () => {
    expect(() => normalizarDados({ excedentePerc: 101 })).toThrow(DadosOpError)
    expect(() => normalizarDados({ excedentePerc: -1 })).toThrow(DadosOpError)
  })
})

describe('pendências e entregas', () => {
  it('sem data nem entregas bloqueia; com qualquer uma libera', () => {
    expect(pendenciasBloqueantes(null)).toEqual(['Data de entrega'])
    expect(pendenciasBloqueantes({ dataEntrega: null, entregas: [] })).toEqual(['Data de entrega'])
    expect(pendenciasBloqueantes({ dataEntrega: '2026-10-23', entregas: [] })).toEqual([])
    expect(pendenciasBloqueantes({ dataEntrega: null, entregas: [{ data: '2026-10-23', quantidade: 1 }] })).toEqual([])
  })

  it('primeiraEntrega escolhe a menor data', () => {
    expect(primeiraEntrega({ dataEntrega: '2026-11-01', entregas: [{ data: '2026-10-23', quantidade: 1 }] })).toBe('2026-10-23')
    expect(primeiraEntrega({ dataEntrega: null, entregas: [] })).toBeNull()
  })

  it('sem parciais, gera uma entrega com o total', () => {
    expect(entregasParaOp({ dataEntrega: '2026-10-23', entregas: [] }, 400)).toEqual([{ data: '2026-10-23', quantidade: 400 }])
  })

  it('excedente em quantidade', () => {
    expect(quantidadeExcedente(1000, 5)).toBe(50)
    expect(quantidadeExcedente(1000, null)).toBe(0)
  })

  it('avisos: cartão e faca não informados', () => {
    expect(avisosNaoBloqueantes(null)).toHaveLength(2)
    expect(avisosNaoBloqueantes({ cartaoSituacao: 'EM_ESTOQUE', facaSituacao: 'NOVA', tipoOp: null })).toEqual([])
  })
})

describe('sugerirCartao', () => {
  it('estoque cobre tudo', () => expect(sugerirCartao(100, 150)).toEqual({ situacao: 'EM_ESTOQUE', kgEstoque: 100, kgEncomendado: null }))
  it('sem estoque', () => expect(sugerirCartao(100, 0)).toEqual({ situacao: 'ENCOMENDADO', kgEstoque: null, kgEncomendado: 100 }))
  it('parcial divide o necessário', () => expect(sugerirCartao(100, 40)).toEqual({ situacao: 'PARCIAL', kgEstoque: 40, kgEncomendado: 60 }))
  it('sem necessidade conhecida não sugere', () => expect(sugerirCartao(0, 40).situacao).toBe('NAO_INFORMADO'))
})

describe('linhasBobina — formato lido pelo painel', () => {
  // Mesma regex de analisarMaterial (etapa-operacional.routes.ts).
  const regex = /(?:\[Bobina\]\s*)?([^\n[]*?)\s*(?:em estoque|encomendad[oa])\s*\(([\d.,]+)\s*kg\)/gi

  it('gera linhas que a regex do painel reconhece, com kg corretos', () => {
    const linhas = linhasBobina({ cartaoSituacao: 'PARCIAL', cartaoDescricao: 'Nz Fibra Longa 183g', cartaoKgEstoque: 1234.5, cartaoKgEncomendado: 50 })
    expect(linhas).toHaveLength(2)
    const achados = [...linhas.join('\n').matchAll(regex)].map((m) => ({
      desc: m[1].trim(),
      kg: parseFloat(m[2].replace(/\./g, '').replace(',', '.')),
      enc: /encomendad/i.test(m[0]),
    }))
    expect(achados).toEqual([
      { desc: 'Nz Fibra Longa 183g', kg: 1234.5, enc: false },
      { desc: 'Nz Fibra Longa 183g', kg: 50, enc: true },
    ])
  })

  it('só estoque não contém a palavra "encomendad" (a OP não é retida)', () => {
    const linhas = linhasBobina({ cartaoSituacao: 'EM_ESTOQUE', cartaoDescricao: 'Cartão', cartaoKgEstoque: 10, cartaoKgEncomendado: null })
    expect(/encomendad/i.test(linhas.join('\n'))).toBe(false)
  })

  it('não gera nada quando não informado', () => {
    expect(linhasBobina({ cartaoSituacao: 'NAO_INFORMADO', cartaoDescricao: null, cartaoKgEstoque: null, cartaoKgEncomendado: null })).toEqual([])
  })
})

describe('montarObservacoesOp', () => {
  it('monta as tags no formato do importador de PDF', () => {
    const d = normalizarDados({
      dataEntrega: '2026-10-23', tipoOp: 'REPETICAO', facaSituacao: 'EXISTENTE', numeroMatriz: '2529B',
      cartaoSituacao: 'EM_ESTOQUE', cartaoKgEstoque: 23.4, cartaoDescricao: 'Nz Fibra Longa 183g', observacoes: 'Seguir pasta padrão',
    })
    const obs = montarObservacoesOp(
      { clienteNome: 'Carton Wega', produtoDescricao: 'Cinta Pistache', linhaNome: 'Cartuchos', montagem: 7, tiragemFolhas: 58, formato: '1110 x 465', cores: '4x0' },
      d,
    )
    expect(obs.split('\n')).toEqual([
      '[Cliente] Carton Wega', '[Produto] Cinta Pistache', '[Linha] Cartuchos', '[Montagem] 7', '[Tiragem] 58',
      '[TipoOp] REPETIÇÃO', '[Matriz] 2529B', '[Formato] 1110 x 465', '[Cores] 4x0',
      '[Bobina] Nz Fibra Longa 183g em estoque (23,40 kg)', 'Seguir pasta padrão',
    ])
  })

  it('omite o que não existe e marca faca nova', () => {
    const d = normalizarDados({ facaSituacao: 'NOVA' })
    const obs = montarObservacoesOp(
      { clienteNome: null, produtoDescricao: null, linhaNome: null, montagem: null, tiragemFolhas: null, formato: null, cores: null }, d,
    )
    expect(obs).toBe('[Matriz] Faca nova')
  })
})
