/**
 * Integracao REAL (Postgres local): verificacao da Pre-impressao, bloqueio da OP sem liberacao e fases da liberacao.
 * So roda com `INTEGRACAO_LOCAL=1`. Cria massa temporaria e apaga no fim. Nunca aponte DATABASE_URL para producao.
 *
 *   $env:INTEGRACAO_LOCAL='1'; npx vitest run src/modules/orcamento-grafico/handoff-comercial/liberacao-pcp.integracao-local.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../../lib/prisma'
import { exigirLiberacaoPcp, LiberacaoPcpPendenteError } from './liberacao-pcp-gate.service'
import { liberarPedidoDePedidoProposta } from '../pedido-proposta/liberar-pedido-proposta.service'
import { desfazerVerificacao, exigirPreImpressaoVerificada, obterVerificacao, verificarPreImpressao } from '../pedido-proposta/pre-impressao-verificacao.service'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })
const rodar = process.env.INTEGRACAO_LOCAL === '1'
const sufixo = `${Date.now()}`.slice(-7)

async function codigo(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'SEM_ERRO'
  } catch (e) {
    return (e as { code?: string }).code ?? `OUTRO:${(e as Error).message}`
  }
}

describe.skipIf(!rodar)('liberacao ao PCP e verificacao da Pre-impressao — integracao real', () => {
  let empresaId = ''
  let usuarioId = ''
  const ids = { tipoEmb: '', orcamento: '', item: '', pedido: '', orcSemPedido: '', itemSemPedido: '' }

  beforeAll(async () => {
    const e = await prisma.empresa.findFirst({ select: { id: true }, orderBy: { criadoEm: 'asc' } })
    empresaId = e!.id
    usuarioId = (await prisma.usuario.create({ data: { nome: `QA lib ${sufixo}`, email: `lib-${sufixo}@qa.local`, senha: 'x', perfil: 'ADMIN' } as never })).id
    ids.tipoEmb = (await prisma.tipoEmbalagem.create({
      data: { empresaId, codigo: `QAL${sufixo}`, descricao: 'QA lib', formulaLargura: 'L', formulaAltura: 'A', parametros: [] } as never,
    })).id
    const mkOrc = async (n: number) =>
      (await prisma.orcamentoGrafico.create({
        data: { empresaId, numero: Number(sufixo) + n, tipoEmbalagemId: ids.tipoEmb, medidas: { L: 10, A: 10 }, quantidade: 1000, criadoPorId: usuarioId, status: 'RASCUNHO' } as never,
      })).id
    const mkItem = async (orcamentoId: string) =>
      (await prisma.itemOrcamentoGrafico.create({
        data: { orcamentoId, empresaId, sequencia: 1, tipoEmbalagemId: ids.tipoEmb, medidas: { L: 10, A: 10 }, quantidade: 1000, descricao: 'Item QA' } as never,
      })).id
    ids.orcamento = await mkOrc(41)
    ids.item = await mkItem(ids.orcamento)
    ids.orcSemPedido = await mkOrc(42)
    ids.itemSemPedido = await mkItem(ids.orcSemPedido)
    ids.pedido = (await prisma.pedidoProposta.create({
      data: {
        empresaId, numero: Number(sufixo) + 41, origem: 'INTERNA', tipoPedido: 'NOVO', mercado: 'QA', criadoPorId: usuarioId,
        orcamentoGraficoId: ids.orcamento, situacaoFaca: 'EXISTENTE', situacaoArte: 'EXISTENTE_COM_ALTERACAO',
      } as never,
    })).id
    await prisma.orcamentoGrafico.update({ where: { id: ids.orcamento }, data: { pedidoPropostaId: ids.pedido } as never })
  })

  afterAll(async () => {
    await prisma.logPedidoProposta.deleteMany({ where: { pedidoPropostaId: ids.pedido } }).catch(() => undefined)
    await prisma.pedidoProposta.deleteMany({ where: { id: ids.pedido } }).catch(() => undefined)
    await prisma.itemOrcamentoGrafico.deleteMany({ where: { id: { in: [ids.item, ids.itemSemPedido] } } }).catch(() => undefined)
    await prisma.orcamentoGrafico.deleteMany({ where: { id: { in: [ids.orcamento, ids.orcSemPedido] } } }).catch(() => undefined)
    await prisma.tipoEmbalagem.deleteMany({ where: { id: ids.tipoEmb } }).catch(() => undefined)
    await prisma.usuario.deleteMany({ where: { id: usuarioId } }).catch(() => undefined)
    await prisma.$disconnect()
  })

  it('sem Pedido/Proposta ou sem liberacao, nenhuma OP e gerada', async () => {
    expect(await codigo(exigirLiberacaoPcp(empresaId, ids.itemSemPedido))).toBe('SEM_PEDIDO_PROPOSTA')
    const err = await exigirLiberacaoPcp(empresaId, ids.item).catch((e) => e)
    expect(err).toBeInstanceOf(LiberacaoPcpPendenteError)
    expect((err as LiberacaoPcpPendenteError).code).toBe('PCP_NAO_LIBERADO')
  })

  it('a liberacao lista as fases pendentes, inclusive a Pre-impressao', async () => {
    const err = (await liberarPedidoDePedidoProposta(empresaId, ids.pedido, usuarioId, 'ADMIN').catch((e) => e)) as { code: string; fasesPendentes?: Array<{ fase: string }> }
    expect(err.code).toBe('FASES_PENDENTES')
    const fases = (err.fasesPendentes ?? []).map((f) => f.fase)
    expect(fases).toContain('ACEITE_CLIENTE')
    expect(fases).toContain('PRE_IMPRESSAO')
  })

  it('verificacao: sugestao pelas respostas, ok com log, bloqueio e desfazer', async () => {
    const antes = await obterVerificacao(empresaId, ids.pedido)
    expect(antes.verificada).toBe(false)
    expect(antes.sugestao).toEqual({ faca: 'EXISTENTE', arte: 'ALTERACAO' })
    expect(await codigo(exigirPreImpressaoVerificada(empresaId, ids.pedido))).toBe('PRE_IMPRESSAO_NAO_VERIFICADA')
    expect(await codigo(verificarPreImpressao(empresaId, ids.pedido, usuarioId, { faca: 'X', arte: 'NOVA' }))).toBe('VERIFICACAO_FACA')

    const v = await verificarPreImpressao(empresaId, ids.pedido, usuarioId, { faca: 'EXISTENTE', arte: 'ALTERACAO', observacao: 'faca conferida' })
    expect(v.verificada).toBe(true)
    expect(v.verificacao).toEqual({ faca: 'EXISTENTE', arte: 'ALTERACAO', observacao: 'faca conferida' })
    expect(await codigo(exigirPreImpressaoVerificada(empresaId, ids.pedido))).toBe('SEM_ERRO')

    expect(await codigo(desfazerVerificacao(empresaId, ids.pedido, usuarioId, 'curt'))).toBe('MOTIVO_OBRIGATORIO')
    const d = await desfazerVerificacao(empresaId, ids.pedido, usuarioId, 'arte mudou de novo')
    expect(d.verificada).toBe(false)
    const logs = await prisma.logPedidoProposta.findMany({ where: { pedidoPropostaId: ids.pedido }, select: { tipoEvento: true } })
    expect(logs.map((l) => l.tipoEvento)).toEqual(expect.arrayContaining(['PRE_IMPRESSAO_VERIFICADA', 'PRE_IMPRESSAO_VERIFICACAO_DESFEITA']))
  })

  it('liberado, o PCP pode gerar a OP do item; liberar de novo e recusado', async () => {
    await prisma.pedidoProposta.update({ where: { id: ids.pedido }, data: { liberadoPcpEm: new Date(), liberadoPcpPorId: usuarioId } as never })
    expect(await codigo(exigirLiberacaoPcp(empresaId, ids.item))).toBe('SEM_ERRO')
    expect(await codigo(liberarPedidoDePedidoProposta(empresaId, ids.pedido, usuarioId, 'ADMIN'))).toBe('JA_LIBERADO')
  })
})
