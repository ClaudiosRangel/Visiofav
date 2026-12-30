/**
 * Integracao REAL (Postgres local) da proposta direta e dos bloqueios da efetivacao.
 * Spec comercial-efetivacao-liberacao-pedido (fase 1).
 *
 * So roda com `INTEGRACAO_LOCAL=1`. Cria massa temporaria na primeira empresa do banco e apaga tudo no fim.
 * Nunca aponte DATABASE_URL para producao.
 *
 *   $env:INTEGRACAO_LOCAL='1'; npx vitest run src/modules/orcamento-grafico/handoff-comercial/efetivacao.integracao-local.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../../lib/prisma'
import { obterPedidoProposta } from '../pedido-proposta/pedido-proposta.service'
import {
  EfetivacaoError,
  efetivarPedidoDeProposta,
  pedidoVendaDoPedidoProposta,
  responsaveisDoOrcamento,
  transformarOrcamentoEmProposta,
} from './efetivacao.service'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })
const rodar = process.env.INTEGRACAO_LOCAL === '1'
const sufixo = `${Date.now()}`.slice(-7)

async function codigoDoErro(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'SEM_ERRO'
  } catch (e) {
    return e instanceof EfetivacaoError ? e.code : `OUTRO:${(e as Error).message}`
  }
}

describe.skipIf(!rodar)('efetivacao e proposta direta — integracao real', () => {
  let empresaId = ''
  let outraEmpresaId = ''
  let usuarioId = ''
  let vendedorId = ''
  const ids = { tipoEmb: '', orcamento: '', orcamentoSemCliente: '', orcamentoEnviado: '', pedidoCriado: '' }

  beforeAll(async () => {
    const empresas = await prisma.empresa.findMany({ select: { id: true }, take: 2, orderBy: { criadoEm: 'asc' } })
    empresaId = empresas[0].id
    outraEmpresaId = empresas[1]?.id ?? '00000000-0000-4000-8000-000000000000'
    usuarioId = (await prisma.usuario.create({ data: { nome: `QA efet ${sufixo}`, email: `efet-${sufixo}@qa.local`, senha: 'x', perfil: 'OPERADOR' } as never })).id
    vendedorId = (await prisma.vendedor.create({ data: { empresaId, nome: `QA Vend ${sufixo}`, cpf: '00000000000', comissao: 3 } as never })).id
    ids.tipoEmb = (await prisma.tipoEmbalagem.create({
      data: { empresaId, codigo: `QAF${sufixo}`, descricao: 'Caixa QA', formulaLargura: 'L', formulaAltura: 'A', parametros: [] } as never,
    })).id
    const mk = async (n: number, extra: Record<string, unknown>) =>
      (await prisma.orcamentoGrafico.create({
        data: { empresaId, numero: Number(sufixo) + n, tipoEmbalagemId: ids.tipoEmb, medidas: { L: 10, A: 10 }, quantidade: 1500, criadoPorId: usuarioId, ...extra } as never,
      })).id
    ids.orcamento = await mk(21, { clienteNome: 'Cliente QA Direto', valorTotalConsolidado: 900 })
    ids.orcamentoSemCliente = await mk(22, {})
    ids.orcamentoEnviado = await mk(23, { clienteNome: 'Cliente QA', status: 'ENVIADO' })
  })

  afterAll(async () => {
    const orcIds = [ids.orcamento, ids.orcamentoSemCliente, ids.orcamentoEnviado]
    const peds = await prisma.pedidoProposta.findMany({ where: { orcamentoGraficoId: { in: orcIds } }, select: { id: true } })
    const pedIds = peds.map((p) => p.id)
    await prisma.logPedidoProposta.deleteMany({ where: { pedidoPropostaId: { in: pedIds } } }).catch(() => undefined)
    await prisma.pedidoProposta.deleteMany({ where: { id: { in: pedIds } } }).catch(() => undefined)
    await prisma.orcamentoGrafico.deleteMany({ where: { id: { in: orcIds } } }).catch(() => undefined)
    await prisma.tipoEmbalagem.deleteMany({ where: { id: ids.tipoEmb } }).catch(() => undefined)
    await prisma.vendedor.deleteMany({ where: { id: vendedorId } }).catch(() => undefined)
    await prisma.usuario.deleteMany({ where: { id: usuarioId } }).catch(() => undefined)
    await prisma.$disconnect()
  })

  it('rascunho com cliente vira proposta direta (interna) com o responsavel escolhido', async () => {
    const r = await transformarOrcamentoEmProposta(empresaId, ids.orcamento, usuarioId, { vendedorId })
    ids.pedidoCriado = r.pedidoPropostaId
    const p = await obterPedidoProposta(empresaId, r.pedidoPropostaId)
    expect(p.origem).toBe('INTERNA')
    expect(p.vendedorId).toBe(vendedorId)
    expect(p.orcamentoGraficoId).toBe(ids.orcamento)
    expect(p.clienteNome).toBe('Cliente QA Direto')
    expect(p.quantidade).toBe(1500)
    const orc = await prisma.orcamentoGrafico.findUniqueOrThrow({ where: { id: ids.orcamento } })
    expect(orc.pedidoPropostaId).toBe(r.pedidoPropostaId)
    const logs = await prisma.logPedidoProposta.findMany({ where: { pedidoPropostaId: r.pedidoPropostaId }, select: { tipoEvento: true } })
    expect(logs.map((l) => l.tipoEvento)).toContain('PROPOSTA_DIRETA_CRIADA')
  })

  it('nao transforma duas vezes, nem sem cliente, nem fora do rascunho', async () => {
    expect(await codigoDoErro(transformarOrcamentoEmProposta(empresaId, ids.orcamento, usuarioId, {}))).toBe('JA_VINCULADO')
    expect(await codigoDoErro(transformarOrcamentoEmProposta(empresaId, ids.orcamentoSemCliente, usuarioId, {}))).toBe('SEM_CLIENTE')
    expect(await codigoDoErro(transformarOrcamentoEmProposta(empresaId, ids.orcamentoEnviado, usuarioId, {}))).toBe('ORCAMENTO_NAO_RASCUNHO')
  })

  it('valida o responsavel e isola por empresa', async () => {
    expect(
      await codigoDoErro(transformarOrcamentoEmProposta(empresaId, ids.orcamentoSemCliente, usuarioId, { vendedorId: '00000000-0000-4000-8000-000000000001' })),
    ).toMatch(/SEM_CLIENTE|VENDEDOR_NAO_ENCONTRADO/)
    expect(await codigoDoErro(transformarOrcamentoEmProposta(outraEmpresaId, ids.orcamentoEnviado, usuarioId, {}))).toBe('ORCAMENTO_NAO_ENCONTRADO')
  })

  it('efetivar so com o orcamento aprovado pelo cliente', async () => {
    // Orcamento ainda RASCUNHO (nao aceito): bloqueia.
    expect(await codigoDoErro(efetivarPedidoDeProposta(empresaId, ids.pedidoCriado, usuarioId))).toBe('ORCAMENTO_NAO_APROVADO')
    // Outra empresa nao enxerga o pedido.
    expect(await codigoDoErro(efetivarPedidoDeProposta(outraEmpresaId, ids.pedidoCriado, usuarioId))).toBe('PEDIDO_NAO_ENCONTRADO')
    // Pedido encerrado nao efetiva.
    await prisma.pedidoProposta.update({ where: { id: ids.pedidoCriado }, data: { estado: 'CANCELADO' } })
    expect(await codigoDoErro(efetivarPedidoDeProposta(empresaId, ids.pedidoCriado, usuarioId))).toBe('PEDIDO_ENCERRADO')
    await prisma.pedidoProposta.update({ where: { id: ids.pedidoCriado }, data: { estado: 'ENVIADO_ORCAMENTO' } })
    // Sem Pedido de Venda ainda.
    expect(await pedidoVendaDoPedidoProposta(empresaId, ids.pedidoCriado)).toBeNull()
  })

  it('responsaveis do orcamento = criador e quem concluiu o calculo', async () => {
    expect(await responsaveisDoOrcamento(empresaId, ids.orcamento)).toEqual([usuarioId])
    expect(await responsaveisDoOrcamento(outraEmpresaId, ids.orcamento)).toBeNull()
  })
})
