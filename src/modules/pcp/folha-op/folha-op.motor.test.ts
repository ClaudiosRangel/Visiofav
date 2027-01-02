import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  dimCm,
  hhmm,
  montarFolhaOp,
  observacaoDaAtividade,
  observacoesAutomaticas,
  pastaEfetiva,
  textoAcondicionamento,
  type FolhaOpDados,
} from './folha-op.motor'

function base(): FolhaOpDados {
  return {
    empresa: 'CARTON WEGA INDUSTRIA DE EMBALAGENS SA',
    op: { numero: 3282, revisao: 1, emitidaEm: new Date('2026-12-14T15:44:00Z'), emitidaPor: 'Caio Rangel', reemitidaEm: new Date('2026-12-14T16:25:00Z'), reemitidaPor: 'Caio Rangel', quantidade: 30000, excedente: 3000, opReserva: false },
    cliente: 'GUDAY FILIAL', telefone: '(11)50541799', vendedor: 'ISADORA ANDRADE', linhaProduto: 'Cartucho Composto',
    descricao: 'CAIXA E-COMMERCE GUDAY 4 POTES', formatoFinal: '225 x 154 x 135 mm', calculoNumero: 15677, pedidoNumero: 3050, codigoAcabado: '3535',
    entregas: [{ data: new Date('2027-01-20T12:00:00Z'), quantidade: 10000 }, { data: new Date('2027-02-20T12:00:00Z'), quantidade: 10000 }],
    planos: [
      { nome: 'Cartão', micro: false, material: 'Stora Enzo Bobina', gramatura: 191, pesoKg: 2728.57, formatoFolhaMm: [740, 585], formatoCorteMm: [735, 585], aproveitamento: 1, tr: false, ocorrencias: 1, tiragem: 33000, cores: '4x0 +V', maquina: 'KBA Rapida 75 6cores', chapas: 4, formato: '735 x 585', montagem: '1x1', acabamentos: ['Cortadeira (Grande)', 'Bobst E'] },
      { nome: 'Cartão (M)', micro: true, material: 'Micro Pardo Formato 245', gramatura: null, pesoKg: 3370.43, formatoFolhaMm: [725, 575], formatoCorteMm: [725, 575], aproveitamento: 1, tr: false, ocorrencias: 1, tiragem: 33000, cores: '0x0', maquina: null, chapas: null, formato: '725 x 575', montagem: '1x1', acabamentos: ['Bimac (Acoplagem)'] },
    ],
    etapas: [
      { descricao: 'Cartão / Impressão', planoNome: 'Cartão', centro: 'Offset Plana KBA Rapida 75 6cores', tipoProcesso: 'IMPRESSAO', fixoMin: 115, variavelMin: 220, infoComplementar: null },
      { descricao: 'Cartão / Bimac (Acoplagem)', planoNome: 'Cartão (M)', centro: 'Bimac', tipoProcesso: 'ACABAMENTO', fixoMin: 15, variavelMin: 330, infoComplementar: null },
      { descricao: 'Cartão / Bobst E (Corte e Vinco)', planoNome: 'Cartão', centro: 'Bobst E', tipoProcesso: 'ACABAMENTO', fixoMin: 90, variavelMin: 660, infoComplementar: null },
      { descricao: 'Cartão / Cortadeira (Grande)', planoNome: 'Cartão', centro: 'Cortadeira (Grande)', tipoProcesso: 'CORTADEIRA', fixoMin: 15, variavelMin: 386, infoComplementar: 'Segue obs de impressão' },
      { descricao: 'Cartão / Verniz', planoNome: 'Cartão', centro: 'Verniz', tipoProcesso: 'VERNIZ', fixoMin: 0, variavelMin: 0, infoComplementar: null },
    ],
    materiais: [
      { descricao: 'Stora Enzo Bobina 191', quantidade: 2728.57, unidade: 'KG', tipo: 'PAPEL', complemento: null },
      { descricao: "Verniz Base D'Água Fosco (F100)", quantidade: 42.57, unidade: 'KG', tipo: 'VERNIZ', complemento: null },
    ],
    dados: {
      tipoOp: 'REPETICAO', pasta: null, cartaoSituacao: 'ENCOMENDADO', cartaoDescricao: 'Stora Enzo 191g - 74,0 cm',
      cartaoKgEstoque: null, cartaoKgEncomendado: 2753.37, numeroMatriz: '2316B', facaSituacao: 'EXISTENTE', tipoColagem: null, observacoes: null,
    },
    tipoPedido: 'REPETICAO',
    acondicionamento: 'Acondicionamento em pallet com 650 unidades',
    faturamento: { razaoSocial: 'Carton wega', pedidoInterno: '3050', fichaTecnica: '553' },
  }
}

describe('formatadores', () => {
  it('hh:mm, centímetros e acondicionamento', () => {
    expect(hhmm(115)).toBe('01:55')
    expect(hhmm(0)).toBe('00:00')
    expect(hhmm(null)).toBe('00:00')
    expect(dimCm([585, 735])).toBe('58,5 x 73,5 cm')
    expect(dimCm(null)).toBeNull()
    expect(textoAcondicionamento({ descricao: 'Acondicionamento em pallet' }, 650)).toBe('Acondicionamento em pallet com 650 unidades')
    expect(textoAcondicionamento(null, null)).toBeNull()
  })

  it('pasta: informada vale; sem informação, amostra para mostruário e padrão nos demais', () => {
    expect(pastaEfetiva('CONTRATUAL', 'NOVO')).toBe('CONTRATUAL')
    expect(pastaEfetiva(null, 'MOSTRUARIO')).toBe('AMOSTRA')
    expect(pastaEfetiva(null, 'REPETICAO')).toBe('PADRAO')
    expect(pastaEfetiva(undefined, null)).toBe('PADRAO')
  })
})

describe('observações automáticas (o que o operador escrevia à mão)', () => {
  it('monta serviço, bobina encomendada, micro, corte, montagem e pasta', () => {
    const obs = observacoesAutomaticas(base()).map((o) => o.texto)
    expect(obs[0]).toBe('Serviço Repetição')
    expect(obs).toContain('Bobina Stora Enzo 191g - 74,0 cm encomendado (2.753,37 kg)')
    expect(obs.some((o) => o.startsWith('Formato Micro Pardo Formato 245') && o.includes('72,5 x 57,5 cm') && o.includes('(3.370,43 kg)'))).toBe(true)
    expect(obs).toContain('Formato de corte: 73,5 x 58,5 cm')
    expect(obs).toContain('Montagem: CAIXA E-COMMERCE GUDAY 4 POTES - (1) - 30.000 un')
    expect(obs[obs.length - 1]).toBe('Seguir pasta padrão')
  })

  it('bobina em estoque e parcial geram as duas linhas', () => {
    const d = base()
    d.dados!.cartaoSituacao = 'PARCIAL'
    d.dados!.cartaoKgEstoque = 1000
    d.dados!.cartaoKgEncomendado = 500
    const obs = observacoesAutomaticas(d).map((o) => o.texto)
    expect(obs.filter((o) => o.startsWith('Bobina')).length).toBe(2)
  })

  it('sem dados da OP ainda imprime o cartão do plano e a pasta padrão', () => {
    const d = base()
    d.dados = null
    d.tipoPedido = 'NOVO'
    const obs = observacoesAutomaticas(d).map((o) => o.texto)
    expect(obs[0]).toBe('Serviço Novo')
    expect(obs.some((o) => o.startsWith('Cartão Stora Enzo Bobina 191g'))).toBe(true)
    expect(obs).toContain('Seguir pasta padrão')
  })

  it('observação livre vem por último e a pasta informada prevalece', () => {
    const d = base()
    d.dados!.observacoes = 'Versão sem glúten'
    d.dados!.pasta = 'AMOSTRA'
    const obs = observacoesAutomaticas(d).map((o) => o.texto)
    expect(obs.slice(-2)).toEqual(['Seguir pasta amostra', 'Versão sem glúten'])
  })
})

describe('observações para impressão digitadas', () => {
  it('o texto digitado substitui as linhas automáticas, sem repetir', () => {
    const d = base()
    d.dados!.obsImpressao = 'Serviço Repetição\n\nBobina X encomendado\nSeguir pasta padrão'
    d.dados!.observacoes = 'Versão sem glúten'
    const obs = observacoesAutomaticas(d).map((o) => o.texto)
    expect(obs).toEqual(['Serviço Repetição', 'Bobina X encomendado', 'Seguir pasta padrão', 'Versão sem glúten'])
  })
  it('vazio: usa as automáticas', () => {
    const d = base()
    d.dados!.obsImpressao = '   '
    expect(observacoesAutomaticas(d)[0].texto).toBe('Serviço Repetição')
  })
})

describe('observação por material', () => {
  it('a tabela ganha a coluna Observação só quando há texto', () => {
    const d = base()
    expect(montarFolhaOp(d).materiaisComObs).toBe(false)
    const alvo = d.materiais[0]
    d.dados!.obsPorMaterial = [{ chave: alvo.descricao.toLowerCase().replace(/\s+/g, ' ').trim(), texto: 'Usar sobra do lote anterior' }]
    const m = montarFolhaOp(d)
    expect(m.materiaisComObs).toBe(true)
    expect(m.materiais[0][2]).toBe('Usar sobra do lote anterior')
    expect(m.materiais[0]).toHaveLength(5)
  })
})

describe('observação por atividade', () => {
  it('acoplagem, corte e vinco, cortadeira e verniz saem automáticos; a manual vem junto', () => {
    const d = base()
    const por = (nome: string) => d.etapas.find((e) => e.descricao.includes(nome))!
    expect(observacaoDaAtividade(por('Bimac'), d)).toBe('33.000 folhas Micro Pardo Formato 245 72,5 x 57,5 cm')
    expect(observacaoDaAtividade(por('Bobst'), d)).toBe('Matriz: 2316B')
    expect(observacaoDaAtividade(por('Cortadeira'), d)).toBe('Segue obs de impressão - 33.000 folhas 73,5 x 58,5 cm')
    expect(observacaoDaAtividade(por('Verniz'), d)).toBe("Verniz Base D'Água Fosco (F100)")
  })

  it('faca nova e tipo de colagem', () => {
    const d = base()
    d.dados!.facaSituacao = 'NOVA'
    d.dados!.tipoColagem = 'Colagem Lateral'
    expect(observacaoDaAtividade({ ...d.etapas[2] }, d)).toBe('Faca nova')
    expect(observacaoDaAtividade({ descricao: 'Plano / Coladeira AFT70', planoNome: null, centro: 'AFT70', tipoProcesso: 'COLAGEM', fixoMin: 0, variavelMin: 0, infoComplementar: null }, d)).toBe('Colagem Lateral')
  })

  it('observação digitada para o acabamento sai na linha dele, depois da automática', () => {
    const d = base()
    const bobst = d.etapas.find((e) => e.descricao.includes('Bobst'))!
    const bimac = d.etapas.find((e) => e.descricao.includes('Bimac'))!
    d.dados!.obsPorAcabamento = [{ chave: bobst.descricao.toLowerCase(), texto: 'Conferir vinco com a amostra' }]
    expect(observacaoDaAtividade(bobst, d)).toBe('Matriz: 2316B - Conferir vinco com a amostra')
    expect(observacaoDaAtividade(bimac, d)).toBe('33.000 folhas Micro Pardo Formato 245 72,5 x 57,5 cm')
  })
})

describe('montarFolhaOp', () => {
  it('separa impressão de acabamentos e monta cabeçalho, entregas, materiais e rodapé', () => {
    const m = montarFolhaOp(base())
    expect(m.numeroOp).toBe('3.282 R')
    expect(m.via).toBe('2ª via')
    expect(m.entregas).toEqual(['10.000 para 20/01/27', '10.000 para 20/02/27'])
    expect(m.impressao).toEqual([['Offset Plana KBA Rapida 75 6cores', '01:55', '03:40']])
    expect(m.acabamentos.length).toBe(4)
    expect(m.acabamentos[0][0]).toBe('Bimac (Acoplagem) (Cartão (M))')
    expect(m.planosMaterial[0]).toEqual(['Cartão', 'Stora Enzo Bobina 191g', '740 x 585', '2.728,57', 'N', '735 x 585', '1', '1'])
    expect(m.materiais[0]).toEqual(['Stora Enzo Bobina 191', '', '2.728,57', 'KG'])
    expect(m.esquerda.find((p) => p.r === 'Quantidade:')?.v).toBe('30.000 un. (+3.000 excedente)')
    expect(m.rodape.length).toBe(2)
    expect(m.faturamento).toContain('Ficha técnica: 553')
  })

  it('primeira emissão: sem R, 1ª via e sem linha de reemissão (propriedade)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 999999 }), (n) => {
        const d = base()
        d.op.numero = n
        d.op.revisao = 0
        d.op.reemitidaEm = null
        d.op.reemitidaPor = null
        const m = montarFolhaOp(d)
        return !m.numeroOp.endsWith('R') && m.via === '1ª via' && m.rodape.length === 1
      }),
    )
  })
})
