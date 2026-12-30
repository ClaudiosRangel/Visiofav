/**
 * Integracao REAL (Postgres local) da conferencia do calculo apos o aceite.
 * Spec comercial-conferencia-calculo.
 *
 * So roda com `INTEGRACAO_LOCAL=1`. Cria massa temporaria na primeira empresa do banco e apaga tudo no fim.
 * Nunca aponte DATABASE_URL para producao.
 *
 *   $env:INTEGRACAO_LOCAL='1'; npx vitest run src/modules/orcamento-grafico/handoff-comercial/conferencia-calculo.integracao-local.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../../lib/prisma'
import { obterPedidoProposta, listarPedidosProposta } from '../pedido-proposta/pedido-proposta.service'
import {
  CHAVE_EXIGIR_CONFERENCIA,
  ConferenciaCalculoError,
  avaliarConferenciaParaEfetivar,
  conferirCalculo,
  definirPinAprovacao,
  obterConferenciaDoOrcamento,
  solicitarConferencia,
} from './conferencia-calculo.service'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })
const rodar = process.env.INTEGRACAO_LOCAL === '1'
const sufixo = `${Date.now()}`.slice(-7)

async function codigoDoErro(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'SEM_ERRO'
  } catch (e) {
    return e instanceof ConferenciaCalculoError ? e.code : `OUTRO:${(e as Error).message}`
  }
}

describe.skipIf(!rodar)('conferencia do calculo — integracao real', () => {
  let empresaId = ''
  let outraEmpresaId = ''
  const u = { calc: '', outro: '', orcamentista: '', comercial: '' }
  const ids = { tipoEmb: '', orcamento: '', pedido: '' }
  let parametroAnterior: string | null | undefined

  beforeAll(async () => {
    const empresas = await prisma.empresa.findMany({ select: { id: true }, take: 2, orderBy: { criadoEm: 'asc' } })
    empresaId = empresas[0].id
    outraEmpresaId = empresas[1]?.id ?? '00000000-0000-4000-8000-000000000000'
    const mk = async (nome: string) =>
      (await prisma.usuario.create({ data: { nome: `QA ${nome} ${sufixo}`, email: `${nome}-${sufixo}@qa.local`, senha: 'x', perfil: 'OPERADOR' } as never })).id
    u.calc = await mk('calc')
    u.outro = await mk('outro')
    u.orcamentista = await mk('orcamentista')
    u.comercial = await mk('comercial')
    await prisma.parametro.create({
      data: { empresaId, chave: `comercial.permissoes.${u.orcamentista}`, valor: JSON.stringify({ podeConferirCalculo: true }) },
    })
    const te = await prisma.tipoEmbalagem.create({
      data: { empresaId, codigo: `QAC${sufixo}`, descricao: 'QA conferencia', formulaLargura: 'L', formulaAltura: 'A', parametros: [] } as never,
    })
    ids.tipoEmb = te.id
    const orc = await prisma.orcamentoGrafico.create({
      data: {
        empresaId, numero: Number(sufixo) + 7, tipoEmbalagemId: te.id, medidas: { L: 10, A: 10 }, quantidade: 1000,
        criadoPorId: u.calc, status: 'ENVIADO', valorTotalConsolidado: 1000,
      } as never,
    })
    ids.orcamento = orc.id
    const ped = await prisma.pedidoProposta.create({
      data: {
        empresaId, numero: Number(sufixo) + 7, origem: 'INTERNA', tipoPedido: 'NOVO', mercado: 'QA', criadoPorId: u.comercial,
        orcamentoGraficoId: orc.id, orcamentoConcluidoEm: new Date(), estado: 'PROPOSTA_ENVIADA',
      } as never,
    })
    ids.pedido = ped.id
    const p = await prisma.parametro.findUnique({ where: { empresaId_chave: { empresaId, chave: CHAVE_EXIGIR_CONFERENCIA } } })
    parametroAnterior = p?.valor ?? null
  })

  afterAll(async () => {
    await prisma.logPedidoProposta.deleteMany({ where: { pedidoPropostaId: ids.pedido } }).catch(() => undefined)
    await prisma.pedidoProposta.deleteMany({ where: { id: ids.pedido } }).catch(() => undefined)
    await prisma.orcamentoGrafico.deleteMany({ where: { id: ids.orcamento } }).catch(() => undefined)
    await prisma.tipoEmbalagem.deleteMany({ where: { id: ids.tipoEmb } }).catch(() => undefined)
    await prisma.parametro.deleteMany({ where: { empresaId, chave: `comercial.permissoes.${u.orcamentista}` } }).catch(() => undefined)
    if (parametroAnterior === null) {
      await prisma.parametro.deleteMany({ where: { empresaId, chave: CHAVE_EXIGIR_CONFERENCIA } }).catch(() => undefined)
    } else if (parametroAnterior !== undefined) {
      await prisma.parametro.update({ where: { empresaId_chave: { empresaId, chave: CHAVE_EXIGIR_CONFERENCIA } }, data: { valor: parametroAnterior } }).catch(() => undefined)
    }
    await prisma.usuario.deleteMany({ where: { id: { in: Object.values(u).filter(Boolean) } } }).catch(() => undefined)
    await prisma.$disconnect()
  })

  const orc = () => prisma.orcamentoGrafico.findUniqueOrThrow({ where: { id: ids.orcamento } })
  const usr = (id: string) => ({ id, perfil: 'OPERADOR' })

  it('nao deixa pedir a conferencia antes do aceite do cliente', async () => {
    expect(await codigoDoErro(solicitarConferencia(empresaId, ids.pedido, u.comercial))).toBe('SEM_ACEITE')
    const p = await obterPedidoProposta(empresaId, ids.pedido)
    expect(p.podeSolicitarConferencia).toBe(false)
    expect(p.conferenciaCalculo).toBeNull()
  })

  it('apos o aceite o Comercial pede e o pedido passa a "em conferencia"', async () => {
    await prisma.orcamentoGrafico.update({ where: { id: ids.orcamento }, data: { status: 'APROVADO' } })
    await prisma.pedidoProposta.update({ where: { id: ids.pedido }, data: { estado: 'ACEITO' } })
    const antes = await obterPedidoProposta(empresaId, ids.pedido)
    expect(antes.podeSolicitarConferencia).toBe(true)

    await solicitarConferencia(empresaId, ids.pedido, u.comercial)
    expect(await codigoDoErro(solicitarConferencia(empresaId, ids.pedido, u.comercial))).toBe('JA_SOLICITADA')

    const p = await obterPedidoProposta(empresaId, ids.pedido)
    expect(p.conferenciaCalculo).toBe('EM_CONFERENCIA')
    expect(p.podeSolicitarConferencia).toBe(false)
    const lista = await listarPedidosProposta(empresaId, {})
    expect(lista.find((l) => l.id === ids.pedido)?.conferenciaCalculo).toBe('EM_CONFERENCIA')

    const visao = await obterConferenciaDoOrcamento(empresaId, ids.orcamento, usr(u.calc))
    expect(visao.situacao).toBe('EM_CONFERENCIA')
    expect(visao.podeConferir).toBe(true)
    expect((await obterConferenciaDoOrcamento(empresaId, ids.orcamento, usr(u.outro))).podeConferir).toBe(false)
    expect((await obterConferenciaDoOrcamento(empresaId, ids.orcamento, usr(u.orcamentista))).podeConferir).toBe(true)
  })

  it('efetivar fica bloqueado so quando a empresa exige', async () => {
    await prisma.parametro.upsert({
      where: { empresaId_chave: { empresaId, chave: CHAVE_EXIGIR_CONFERENCIA } },
      create: { empresaId, chave: CHAVE_EXIGIR_CONFERENCIA, valor: 'false' },
      update: { valor: 'false' },
    })
    expect((await avaliarConferenciaParaEfetivar(empresaId, ids.orcamento)).liberada).toBe(true)
    await prisma.parametro.update({ where: { empresaId_chave: { empresaId, chave: CHAVE_EXIGIR_CONFERENCIA } }, data: { valor: 'true' } })
    const r = await avaliarConferenciaParaEfetivar(empresaId, ids.orcamento)
    expect(r.liberada).toBe(false)
    expect(r.motivo).toMatch(/conferencia/i)
  })

  it('quem nao fez o calculo e nao tem a permissao nao confere', async () => {
    expect(await codigoDoErro(conferirCalculo(empresaId, ids.orcamento, usr(u.outro), '123456'))).toBe('SEM_PERMISSAO_CONFERENCIA')
  })

  it('sem PIN cadastrado o sistema avisa onde cadastrar', async () => {
    const err = (await conferirCalculo(empresaId, ids.orcamento, usr(u.calc), '123456').catch((e) => e)) as ConferenciaCalculoError
    expect(err).toBeInstanceOf(ConferenciaCalculoError)
    expect(err.code).toBe('PIN_NAO_CADASTRADO')
    expect(err.message).toMatch(/Configurador/)
  })

  it('PIN errado e recusado; PIN certo confere e libera a efetivacao', async () => {
    await definirPinAprovacao(u.calc, '246810')
    expect(await codigoDoErro(conferirCalculo(empresaId, ids.orcamento, usr(u.calc), '000000'))).toBe('PIN_INVALIDO')
    const r = await conferirCalculo(empresaId, ids.orcamento, usr(u.calc), '246810')
    expect(r.situacao).toBe('CONCLUIDA')
    expect(Number(r.valorConferido)).toBe(1000)

    const p = await obterPedidoProposta(empresaId, ids.pedido)
    expect(p.conferenciaCalculo).toBe('CONCLUIDA')
    expect((await avaliarConferenciaParaEfetivar(empresaId, ids.orcamento)).liberada).toBe(true)
    expect(await codigoDoErro(conferirCalculo(empresaId, ids.orcamento, usr(u.calc), '246810'))).toBe('JA_CONFERIDO')

    const logs = await prisma.logPedidoProposta.findMany({ where: { pedidoPropostaId: ids.pedido }, select: { tipoEvento: true } })
    expect(logs.map((l) => l.tipoEvento)).toEqual(expect.arrayContaining(['CONFERENCIA_CALCULO_SOLICITADA', 'CONFERENCIA_CALCULO_CONCLUIDA']))
  })

  it('se o total mudar depois de conferido, a conferencia deixa de valer', async () => {
    await prisma.orcamentoGrafico.update({ where: { id: ids.orcamento }, data: { valorTotalConsolidado: 1100 } })
    const p = await obterPedidoProposta(empresaId, ids.pedido)
    expect(p.conferenciaCalculo).toBe('EM_CONFERENCIA')
    expect(p.conferenciaInvalidada).toBe(true)
    const r = await avaliarConferenciaParaEfetivar(empresaId, ids.orcamento)
    expect(r.liberada).toBe(false)
    expect(r.motivo).toMatch(/mudou/i)
  })

  it('orcamentista com a permissao confere (nao precisa ser quem calculou) e o isolamento por empresa vale', async () => {
    await definirPinAprovacao(u.orcamentista, '135790')
    expect(await codigoDoErro(conferirCalculo(outraEmpresaId, ids.orcamento, usr(u.orcamentista), '135790'))).toBe('ORCAMENTO_NAO_ENCONTRADO')
    const r = await conferirCalculo(empresaId, ids.orcamento, usr(u.orcamentista), '135790')
    expect(r.situacao).toBe('CONCLUIDA')
    expect(Number(r.valorConferido)).toBe(1100)
    expect((await avaliarConferenciaParaEfetivar(empresaId, ids.orcamento)).liberada).toBe(true)
  })

  it('apos varias tentativas erradas o PIN e bloqueado', async () => {
    await prisma.orcamentoGrafico.update({ where: { id: ids.orcamento }, data: { valorTotalConsolidado: 1200 } })
    for (let i = 0; i < 5; i++) {
      expect(await codigoDoErro(conferirCalculo(empresaId, ids.orcamento, usr(u.orcamentista), '999999'))).toBe('PIN_INVALIDO')
    }
    expect(await codigoDoErro(conferirCalculo(empresaId, ids.orcamento, usr(u.orcamentista), '135790'))).toBe('PIN_BLOQUEADO')
  })
})
