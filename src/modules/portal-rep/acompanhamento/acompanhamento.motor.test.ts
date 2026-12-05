import { describe, it, expect } from 'vitest'
import { calcularFluxo, calcularEstatisticas, type EntradaFluxo } from './acompanhamento.motor'

const base: EntradaFluxo = { solicitacaoStatus: 'PENDENTE', passaPorPreImpressao: false }

describe('calcularFluxo', () => {
  it('solicitação recém-criada fica em SOLICITADA', () => {
    const f = calcularFluxo(base)
    expect(f.etapaAtual.chave).toBe('SOLICITADA')
    expect(f.desfecho).toBe('EM_ANDAMENTO')
  })

  it('orçamento em cálculo não mostra valor', () => {
    const f = calcularFluxo({ ...base, solicitacaoStatus: 'EM_ORCAMENTO', orcamento: { status: 'RASCUNHO', etapaCalculo: 'EM_CALCULO', valor: 1000 } })
    expect(f.etapaAtual.chave).toBe('CALCULO')
    expect(f.valor).toBeNull()
  })

  it('aguardando validação do cálculo', () => {
    const f = calcularFluxo({ ...base, orcamento: { status: 'RASCUNHO', etapaCalculo: 'VALIDAR', valor: 1000 } })
    expect(f.etapaAtual.chave).toBe('VALIDACAO')
    expect(f.valor).toBeNull()
  })

  it('cálculo validado: está no Comercial e o valor aparece', () => {
    const f = calcularFluxo({ ...base, orcamento: { status: 'RASCUNHO', etapaCalculo: 'VALIDADO', valor: 2500.5 } })
    expect(f.etapaAtual.chave).toBe('COMERCIAL')
    expect(f.valor).toBe(2500.5)
  })

  it('pré-impressão só aparece nos estágios quando o pedido passa por lá', () => {
    const sem = calcularFluxo(base)
    expect(sem.estagios.some((s) => s.chave === 'PRE_IMPRESSAO')).toBe(false)
    const com = calcularFluxo({
      ...base, passaPorPreImpressao: true,
      pedido: { situacaoInterna: 'PRE_IMPRESSAO_EM_ANDAMENTO', estado: 'EM_ANALISE', etapaFluxo: 'PRE_IMPRESSAO' },
      preImpressao: [{ etapa: 'ARTE', status: 'EM_ANDAMENTO', relevante: true }, { etapa: 'MOCKUP', status: 'PENDENTE', relevante: false }],
    })
    expect(com.etapaAtual.chave).toBe('PRE_IMPRESSAO')
    expect(com.preImpressao).toEqual([{ etapa: 'ARTE', status: 'EM_ANDAMENTO' }])
  })

  it('proposta enviada: aguarda o cliente', () => {
    const f = calcularFluxo({ ...base, orcamento: { status: 'ENVIADO', etapaCalculo: 'VALIDADO', valor: 100 } })
    expect(f.etapaAtual.chave).toBe('CLIENTE')
  })

  it('aprovado sem pedido de venda vira PEDIDO; com OPs vira PRODUCAO e CONCLUIDO', () => {
    const aprov = { ...base, orcamento: { status: 'APROVADO', etapaCalculo: 'VALIDADO', valor: 100 } }
    expect(calcularFluxo(aprov).etapaAtual.chave).toBe('PEDIDO')
    expect(calcularFluxo({ ...aprov, producao: { temPedidoVenda: true, totalOps: 2, opsConcluidas: 1 } }).etapaAtual.chave).toBe('PRODUCAO')
    const fim = calcularFluxo({ ...aprov, producao: { temPedidoVenda: true, totalOps: 2, opsConcluidas: 2 } })
    expect(fim.etapaAtual.chave).toBe('CONCLUIDO')
    expect(fim.estagios.at(-1)?.situacao).toBe('CONCLUIDO')
  })

  it('rejeitado traz o motivo e encerra o estágio atual', () => {
    const f = calcularFluxo({ ...base, orcamento: { status: 'RECUSADO', etapaCalculo: 'VALIDADO', motivoRecusa: 'Preço alto', valor: 100 } })
    expect(f.desfecho).toBe('REJEITADO')
    expect(f.motivo).toBe('Preço alto')
    expect(f.estagios.find((s) => s.situacao === 'ENCERRADO')).toBeTruthy()
  })

  it('pedido perdido usa o motivo do pedido', () => {
    const f = calcularFluxo({ ...base, pedido: { situacaoInterna: 'PERDIDO', estado: 'PERDIDO', motivo: 'Foi para concorrente', etapaFluxo: null } })
    expect(f.desfecho).toBe('REJEITADO')
    expect(f.motivo).toBe('Foi para concorrente')
  })
})

describe('calcularEstatisticas', () => {
  it('conta, soma valores, taxa e agrupa motivos', () => {
    const e = calcularEstatisticas([
      { desfecho: 'APROVADO', valor: 100, enviada: true, motivo: null },
      { desfecho: 'APROVADO', valor: 50, enviada: true, motivo: null },
      { desfecho: 'REJEITADO', valor: 200, enviada: true, motivo: 'Preço alto' },
      { desfecho: 'REJEITADO', valor: 10, enviada: true, motivo: '  preço   ALTO ' },
      { desfecho: 'REJEITADO', valor: 5, enviada: false, motivo: null },
      { desfecho: 'EM_ANDAMENTO', valor: 70, enviada: false, motivo: null },
      { desfecho: 'CANCELADO', valor: null, enviada: false, motivo: null },
    ])
    expect(e.total).toBe(7)
    expect(e.enviados).toBe(4)
    expect(e.aprovados).toBe(2)
    expect(e.rejeitados).toBe(3)
    expect(e.emAndamento).toBe(1)
    expect(e.cancelados).toBe(1)
    expect(e.valorAprovado).toBe(150)
    expect(e.valorRejeitado).toBe(215)
    expect(e.taxaConversao).toBe(40)
    expect(e.motivos[0]).toEqual({ motivo: 'Preço alto', quantidade: 2 })
    expect(e.motivos.find((m) => m.motivo === 'Sem motivo informado')?.quantidade).toBe(1)
  })

  it('sem decididos a taxa é nula', () => {
    expect(calcularEstatisticas([{ desfecho: 'EM_ANDAMENTO', valor: 1, enviada: false, motivo: null }]).taxaConversao).toBeNull()
  })
})
