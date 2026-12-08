import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/prisma', () => ({ prisma: {} }))

import { gerarFolhas, juntarImpressaoDoItem, type TipoPlanoEntrada } from './gerar-folhas'
import { fatorOperacaoDigitado, pecasDaRepeticao } from './editor-calculo.service'

const tipoUnico = (p: Partial<TipoPlanoEntrada> = {}): TipoPlanoEntrada => ({
  planoId: null,
  nome: 'CARTUCHO',
  tiragem: null,
  ocorrencias: 1,
  formatoLarguraMm: 467,
  formatoAlturaMm: 244,
  formatoFolhaLarguraMm: 540,
  formatoFolhaAlturaMm: 920,
  aproveitamento: 4,
  capa: { suporteId: 'papel-251', gramatura: 251 },
  impressao: { cores: '4x0', processoImpressao: 'Offset Plana', coberturaTinta: null, maquinaId: 'cd5', numCores: 1, tintas: [{ nome: 'Escala' }] },
  atividades: [],
  ...p,
})

describe('plano único: o plano do Editor acompanha o item', () => {
  it('herda papel, formato e montagem (peças por folha) do item', () => {
    const { folhas } = gerarFolhas('SIMPLES', [tipoUnico()])
    expect(folhas[0]).toMatchObject({ suporteId: 'papel-251', gramatura: 251, formatoFolhaLarguraMm: 540, aproveitamento: 4 })
  })

  it('impressão digitada no Editor: máquina e cores seguem o item; chapas e jogos ficam do Editor', () => {
    const existente = {
      id: 'f1', planoId: null, papel: 'CAPA' as const, sequencia: 1, camposManuais: ['impressao'],
      valores: { impressao: [{ cores: '1x0', maquinaId: 'kba', chapasQuantidade: 4, chapasJogos: 2, lavagens: 4 }] },
    }
    const { folhas } = gerarFolhas('SIMPLES', [tipoUnico()], [existente])
    expect(folhas[0].impressao?.[0]).toMatchObject({ cores: '4x0', maquinaId: 'cd5', chapasQuantidade: 4, chapasJogos: 2, lavagens: 4 })
  })

  it('juntar impressão sem nada digitado devolve a do item', () => {
    const gerada = [{ cores: '4x0', processoImpressao: 'Offset', coberturaTinta: null }]
    expect(juntarImpressaoDoItem(gerada, null)).toEqual(gerada)
  })
})

describe('valores digitados na janela da atividade mudam o custo', () => {
  const ctx = { quantidade: 300000, aproveitamento: 4 }
  it('sem nada digitado: fator 1', () => {
    expect(fatorOperacaoDigitado({}, 'FOLHA', ctx)).toBe(1)
  })
  it('2 entradas dobram as passagens', () => {
    expect(fatorOperacaoDigitado({ entradas: 2 }, 'FOLHA', ctx)).toBe(2)
  })
  it('tiragem digitada troca a do item', () => {
    expect(fatorOperacaoDigitado({ tiragem: 150000 }, 'PRODUTO', ctx)).toBe(0.5)
  })
  it('repetições digitadas trocam as peças por folha (por folha) ou dividem as peças (por produto)', () => {
    expect(fatorOperacaoDigitado({ repeticoes: '2x1' }, 'FOLHA', ctx)).toBe(2)
    expect(fatorOperacaoDigitado({ repeticoes: '2x1' }, 'PRODUTO', ctx)).toBe(0.5)
  })
  it('lê "AxB"', () => {
    expect(pecasDaRepeticao('2x2')).toBe(4)
    expect(pecasDaRepeticao('4 × 1')).toBe(4)
    expect(pecasDaRepeticao('x')).toBeNull()
  })
})
