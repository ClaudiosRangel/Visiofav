/**
 * Integração REAL (Postgres local) do Ajuste de Produção da OP.
 * Spec pcp-ajuste-producao-op.
 *
 * Só roda com `INTEGRACAO_LOCAL=1`. Cria uma massa temporária na primeira empresa do banco e apaga tudo no fim.
 * Nunca aponte DATABASE_URL para produção.
 *
 *   $env:INTEGRACAO_LOCAL='1'; npx vitest run src/modules/pcp/ajuste-producao/ajuste-producao.integracao-local.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import bcrypt from 'bcryptjs'
import { prisma } from '../../../lib/prisma'
import { criarFilhasDaOp } from '../../orcamento-grafico/orcamento-grafico-op.service'
import {
  AjusteProducaoError,
  ajustarProducao,
  listarHistoricoAjustes,
  obterVisaoProducao,
  reverterAjuste,
} from './ajuste-producao.service'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })
const rodar = process.env.INTEGRACAO_LOCAL === '1'
const sufixo = `${Date.now()}`.slice(-7)

describe.skipIf(!rodar)('ajuste de produção — integração real', () => {
  let empresaId = ''
  let outraEmpresaId = ''
  let usuarioId = ''
  let supervisorId = ''
  let supSemPermissaoId = ''
  const emailSup = `sup-${sufixo}@qa.local`
  const emailSemPerm = `semperm-${sufixo}@qa.local`
  const senha = 'SenhaQA123'

  const ids = {
    tipoProcesso: '', centroA: '', centroB: '', centroGuilhotina: '', suporteA: '', suporteB: '', precoA: '', precoB: '',
    produto: '', tipoEmb: '', orcamento: '', item: '', plano: '', pedido: '', op: '',
  }

  async function snapshotOrcamento() {
    const [item, planos, orc] = await Promise.all([
      prisma.itemOrcamentoGrafico.findUnique({ where: { id: ids.item } }),
      prisma.planoCalculoGrafico.findMany({ where: { itemId: ids.item }, orderBy: { sequencia: 'asc' } }),
      prisma.orcamentoGrafico.findUnique({ where: { id: ids.orcamento } }),
    ])
    return JSON.stringify({ item, planos, orc })
  }

  const materiais = () => prisma.itemOrdemProducao.findMany({ where: { ordemProducaoId: ids.op }, orderBy: { descricaoProduto: 'asc' } })
  const etapas = () => prisma.etapaOrdemProducao.findMany({ where: { ordemProducaoId: ids.op }, orderBy: { sequencia: 'asc' } })
  const base = () => ({ empresaId, usuarioId, pedidoId: ids.pedido, opId: ids.op })

  beforeAll(async () => {
    const empresas = await prisma.empresa.findMany({ select: { id: true }, take: 2, orderBy: { criadoEm: 'asc' } })
    empresaId = empresas[0].id
    outraEmpresaId = empresas[1]?.id ?? '00000000-0000-4000-8000-000000000000'
    const u = await prisma.usuario.create({ data: { nome: `QA Operador ${sufixo}`, email: `op-${sufixo}@qa.local`, senha: 'x', perfil: 'ADMIN' } as never })
    usuarioId = u.id
    const hash = await bcrypt.hash(senha, 4)
    const sup = await prisma.usuario.create({ data: { nome: `QA Sup ${sufixo}`, email: emailSup, senha: hash, perfil: 'SUPERVISOR' } as never })
    const sup2 = await prisma.usuario.create({ data: { nome: `QA Sup2 ${sufixo}`, email: emailSemPerm, senha: hash, perfil: 'SUPERVISOR' } as never })
    supervisorId = sup.id
    supSemPermissaoId = sup2.id
    for (const uid of [sup.id, sup2.id]) await prisma.usuarioEmpresa.create({ data: { usuarioId: uid, empresaId } as never })
    await prisma.parametro.create({
      data: {
        empresaId,
        chave: `pcp.permissoes.${supervisorId}`,
        valor: JSON.stringify({ acessoMenus: { 'pedidos-andamento': { habilitado: true, acoes: ['visualizar', 'autorizar-falta-estoque'] } } }),
      },
    })

    const tp = await prisma.tipoProcesso.create({ data: { empresaId, codigo: `QA${sufixo}`.slice(0, 20), descricao: 'QA ajuste' } as never })
    ids.tipoProcesso = tp.id
    const centro = (codigo: string, descricao: string) =>
      prisma.centroProducao.create({ data: { empresaId, codigo, descricao, tipo: 'MAQUINA', tipoProcessoId: tp.id } as never })
    ids.centroA = (await centro(`QA-A${sufixo}`, `Impressora A ${sufixo}`)).id
    ids.centroB = (await centro(`QA-B${sufixo}`, `Impressora B ${sufixo}`)).id
    ids.centroGuilhotina = (await centro(`QA-G${sufixo}`, `Guilhotina QA ${sufixo}`)).id

    const sA = await prisma.suporteGrafico.create({ data: { empresaId, codigo: `SA${sufixo}`, descricao: 'Cartão A', tipoSuporte: 'CARTAO' } as never })
    const sB = await prisma.suporteGrafico.create({ data: { empresaId, codigo: `SB${sufixo}`, descricao: 'Cartão B', tipoSuporte: 'CARTAO' } as never })
    ids.suporteA = sA.id
    ids.suporteB = sB.id
    const prod = await prisma.produto.create({ data: { empresaId, codigo: `QAPAPEL${sufixo}`, nome: 'Cartão B QA' } as never })
    ids.produto = prod.id
    await prisma.estoque.create({ data: { empresaId, produtoId: prod.id, quantidade: 100 } as never })
    const pA = await prisma.precoMateriaPrima.create({
      data: { empresaId, descricao: 'Cartão A', tipo: 'PAPEL', unidade: 'KG', precoUnitario: 5, suporteId: sA.id, gramatura: 350 } as never,
    })
    const pB = await prisma.precoMateriaPrima.create({
      data: { empresaId, descricao: 'Cartão B', tipo: 'PAPEL', unidade: 'KG', precoUnitario: 6, suporteId: sB.id, gramatura: 350, produtoId: prod.id } as never,
    })
    ids.precoA = pA.id
    ids.precoB = pB.id

    const te = await prisma.tipoEmbalagem.create({
      data: { empresaId, codigo: `QAE${sufixo}`, descricao: 'QA', formulaLargura: 'L', formulaAltura: 'A', parametros: [] } as never,
    })
    ids.tipoEmb = te.id
    const orc = await prisma.orcamentoGrafico.create({
      data: { empresaId, numero: Number(sufixo), tipoEmbalagemId: te.id, medidas: { L: 100, A: 100 }, quantidade: 4000, criadoPorId: usuarioId } as never,
    })
    ids.orcamento = orc.id
    const item = await prisma.itemOrcamentoGrafico.create({
      data: { orcamentoId: orc.id, empresaId, sequencia: 1, tipoEmbalagemId: te.id, medidas: { L: 100, A: 100 }, quantidade: 4000, descricao: 'Rótulo QA' } as never,
    })
    ids.item = item.id
    const plano = await prisma.planoCalculoGrafico.create({
      data: {
        itemId: item.id, empresaId, sequencia: 1, nome: 'Capa', suporteId: sA.id, suporteProducaoId: sA.id, gramatura: 350,
        formatoLarguraMm: 650, formatoAlturaMm: 1225, numCores: 4, maquinaId: ids.centroA,
        resultadoCalculo: {
          encaixe: { folhasNecessarias: 1000, aproveitamento: 3, layout: { folhaLarguraMm: 650, folhaAlturaMm: 1225 } },
          tinta: { detalhePorCor: [{ cor: 'Pantone 01', consumoKg: 1.5 }] },
          maquinas: { detalhePorEtapa: [{ etapa: 'Impressão', setupMin: 30, operacaoMin: 60 }] },
          acabamentosCentros: { detalhePorEtapa: [{ etapa: `Guilhotina QA ${sufixo}`, setupMin: 5, operacaoMin: 20 }] },
        },
      } as never,
    })
    ids.plano = plano.id

    const pedido = await prisma.pedidoProposta.create({
      data: {
        empresaId, numero: Number(sufixo), origem: 'INTERNA', tipoPedido: 'NOVO', mercado: 'QA', criadoPorId: usuarioId,
        orcamentoGraficoId: orc.id, orcamentoConcluidoEm: new Date(),
      } as never,
    })
    ids.pedido = pedido.id

    const op = await prisma.ordemProducao.create({
      data: { empresaId, numero: 900_000_000 + Number(sufixo), quantidade: 4000, unidadeMedida: 'UN', status: 'PROGRAMADA', orcamentoItemId: item.id, origemImportacao: 'NATIVA_CALCULO' } as never,
    })
    ids.op = op.id
    const itemCompleto = await prisma.itemOrcamentoGrafico.findFirstOrThrow({ where: { id: item.id }, include: { orcamento: true, planos: true } })
    await prisma.$transaction((tx) =>
      criarFilhasDaOp(tx, { opId: op.id, empresaId, item: itemCompleto, planos: itemCompleto.planos, quantidade: 4000, descricaoItem: 'Rótulo QA', avisos: [], dadosOp: null }),
    )
  })

  afterAll(async () => {
    await prisma.logAjusteProducaoOp.deleteMany({ where: { pedidoPropostaId: ids.pedido } }).catch(() => undefined)
    await prisma.ajusteProducaoOp.deleteMany({ where: { pedidoPropostaId: ids.pedido } }).catch(() => undefined)
    await prisma.reservaProducao.deleteMany({ where: { ordemProducaoId: ids.op } }).catch(() => undefined)
    if (ids.op) await prisma.ordemProducao.delete({ where: { id: ids.op } }).catch(() => undefined)
    if (ids.pedido) await prisma.pedidoProposta.delete({ where: { id: ids.pedido } }).catch(() => undefined)
    if (ids.item) await prisma.itemOrcamentoGrafico.delete({ where: { id: ids.item } }).catch(() => undefined)
    if (ids.orcamento) await prisma.orcamentoGrafico.delete({ where: { id: ids.orcamento } }).catch(() => undefined)
    if (ids.tipoEmb) await prisma.tipoEmbalagem.delete({ where: { id: ids.tipoEmb } }).catch(() => undefined)
    await prisma.precoMateriaPrima.deleteMany({ where: { id: { in: [ids.precoA, ids.precoB].filter(Boolean) } } }).catch(() => undefined)
    if (ids.produto) {
      await prisma.estoque.deleteMany({ where: { produtoId: ids.produto } }).catch(() => undefined)
      await prisma.produto.delete({ where: { id: ids.produto } }).catch(() => undefined)
    }
    await prisma.suporteGrafico.deleteMany({ where: { id: { in: [ids.suporteA, ids.suporteB].filter(Boolean) } } }).catch(() => undefined)
    await prisma.centroProducao.deleteMany({ where: { id: { in: [ids.centroA, ids.centroB, ids.centroGuilhotina].filter(Boolean) } } }).catch(() => undefined)
    if (ids.tipoProcesso) await prisma.tipoProcesso.delete({ where: { id: ids.tipoProcesso } }).catch(() => undefined)
    await prisma.parametro.deleteMany({ where: { empresaId, chave: { startsWith: `pcp.permissoes.${supervisorId}` } } }).catch(() => undefined)
    await prisma.usuarioEmpresa.deleteMany({ where: { usuarioId: { in: [supervisorId, supSemPermissaoId].filter(Boolean) } } }).catch(() => undefined)
    await prisma.usuario.deleteMany({ where: { id: { in: [usuarioId, supervisorId, supSemPermissaoId].filter(Boolean) } } }).catch(() => undefined)
    await prisma.$disconnect()
  })

  it('a OP nasce com papel A, tinta e 2 etapas', async () => {
    const m = await materiais()
    expect(m.map((x) => x.tipoMaterial).sort()).toEqual(['PAPEL', 'TINTA'])
    expect((await etapas()).length).toBe(2)
  })

  it('visão mostra orçado × produção por campo', async () => {
    const v = await obterVisaoProducao(empresaId, ids.pedido, { opId: ids.op })
    expect(v.alvos.map((a) => a.escopo)).toEqual(['ITEM', 'PLANO'])
    const plano = v.alvos[1]
    expect(plano.fixos.find((c) => c.campo === 'gramatura')?.orcado).toBe(350)
    expect(plano.dinamicos.map((c) => c.campo)).toContain('tinta:Pantone 01')
  })

  it('exige justificativa (padrão da empresa)', async () => {
    await expect(
      ajustarProducao({ ...base(), alteracoes: [{ escopo: 'PLANO', alvoId: ids.plano, campo: 'tinta:Pantone 01', valor: 3 }] }),
    ).rejects.toMatchObject({ code: 'JUSTIFICATIVA_OBRIGATORIA' })
  })

  it('simular não grava nada e avisa a falta de estoque', async () => {
    const antes = await materiais()
    const r = await ajustarProducao({
      ...base(), simular: true,
      alteracoes: [{ escopo: 'PLANO', alvoId: ids.plano, campo: 'suporteProducaoId', valor: ids.suporteB }],
    })
    expect(r.simulado).toBe(true)
    expect(r.diferenca.materiais.adicionados.length).toBe(1)
    expect(r.diferenca.materiais.removidos.length).toBe(1)
    expect(r.faltas.length).toBe(1)
    expect(r.faltas[0].disponivel).toBe(100)
    expect(await ajusteContagem()).toBe(0)
    expect((await materiais()).map((x) => x.id)).toEqual(antes.map((x) => x.id))
  })

  const ajusteContagem = () => prisma.ajusteProducaoOp.count({ where: { ordemProducaoId: ids.op, ativo: true } })

  it('falta de estoque bloqueia sem autorização e nada é gravado', async () => {
    const snap = await snapshotOrcamento()
    await expect(
      ajustarProducao({
        ...base(), justificativa: 'Falta do cartão A no estoque',
        alteracoes: [{ escopo: 'PLANO', alvoId: ids.plano, campo: 'suporteProducaoId', valor: ids.suporteB }],
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'FALTA_ESTOQUE' })
    expect(await ajusteContagem()).toBe(0)
    expect(await snapshotOrcamento()).toBe(snap)
  })

  it('supervisor sem a permissão não autoriza; credencial errada é recusada', async () => {
    const alteracoes = [{ escopo: 'PLANO' as const, alvoId: ids.plano, campo: 'suporteProducaoId', valor: ids.suporteB }]
    await expect(
      ajustarProducao({ ...base(), alteracoes, justificativa: 'Troca de cartão', autorizacao: { email: emailSemPerm, senha } }),
    ).rejects.toMatchObject({ code: 'AUTORIZACAO_SEM_PERMISSAO' })
    await expect(
      ajustarProducao({ ...base(), alteracoes, justificativa: 'Troca de cartão', autorizacao: { email: emailSup, senha: 'errada' } }),
    ).rejects.toMatchObject({ code: 'AUTORIZACAO_INVALIDA' })
    expect(await ajusteContagem()).toBe(0)
  })

  it('com supervisor autorizado aplica, loga e não toca o orçamento', async () => {
    const snap = await snapshotOrcamento()
    const r = await ajustarProducao({
      ...base(), justificativa: 'Cartão A em falta, usar cartão B',
      alteracoes: [{ escopo: 'PLANO', alvoId: ids.plano, campo: 'suporteProducaoId', valor: ids.suporteB }],
      autorizacao: { email: emailSup, senha },
    })
    expect(r.autorizadoPor).toBe(supervisorId)
    const m = await materiais()
    const papel = m.filter((x) => x.tipoMaterial === 'PAPEL')
    expect(papel.length).toBe(1)
    expect(papel[0].descricaoProduto).toContain('Cartão B')
    expect(await ajusteContagem()).toBe(1)
    expect(await snapshotOrcamento()).toBe(snap)
    const hist = await listarHistoricoAjustes(empresaId, ids.pedido)
    expect(hist.map((h) => h.acao).sort()).toEqual(['AJUSTAR', 'AUTORIZAR_FALTA'])
    const aj = hist.find((h) => h.acao === 'AJUSTAR')!
    expect(aj.valorOrcado).toBe(ids.suporteA)
    expect(aj.valorDepois).toBe(ids.suporteB)
    expect(aj.autorizadoPor).toBe(`QA Sup ${sufixo}`)
  })

  it('voltar ao orçado por campo restaura o papel A e desativa o ajuste', async () => {
    const visao = await obterVisaoProducao(empresaId, ids.pedido, { opId: ids.op })
    const ajusteId = visao.ajustesAtivos[0].id
    await reverterAjuste({ ...base(), ajusteId, justificativa: 'Chegou o cartão A' })
    const papel = (await materiais()).filter((x) => x.tipoMaterial === 'PAPEL')
    expect(papel.length).toBe(1)
    expect(papel[0].descricaoProduto).toContain('Cartão A')
    expect(await ajusteContagem()).toBe(0)
    const hist = await listarHistoricoAjustes(empresaId, ids.pedido)
    expect(hist.some((h) => h.acao === 'REVERTER_CAMPO')).toBe(true)
  })

  it('etapa iniciada: tempo muda, máquina não; aviso explica', async () => {
    const imp = (await etapas()).find((e) => e.centroProducaoId === ids.centroA)!
    await prisma.etapaOrdemProducao.update({ where: { id: imp.id }, data: { status: 'EM_ANDAMENTO' } })
    const r = await ajustarProducao({
      ...base(), justificativa: 'Trocar a máquina e o tempo',
      alteracoes: [
        { escopo: 'PLANO', alvoId: ids.plano, campo: 'maquinaId', valor: ids.centroB },
        { escopo: 'PLANO', alvoId: ids.plano, campo: 'impressao:Impressão', valor: { setupMin: 45, operacaoMin: 90 } },
      ],
    })
    const depois = (await etapas()).find((e) => e.id === imp.id)!
    expect(depois.centroProducaoId).toBe(ids.centroA)
    expect(Number(depois.tempoSetupMinutos)).toBe(45)
    expect(Number(depois.tempoOperacaoCalculado)).toBe(90)
    expect(r.avisos.join(' ')).toContain('a máquina não mudou')
    await prisma.etapaOrdemProducao.update({ where: { id: imp.id }, data: { status: 'PENDENTE' } })
  })

  it('material liberado não cai abaixo do liberado', async () => {
    const papel = (await materiais()).find((x) => x.tipoMaterial === 'PAPEL')!
    await prisma.itemOrdemProducao.update({ where: { id: papel.id }, data: { quantidadeLiberada: 200 } })
    const r = await ajustarProducao({
      ...base(), justificativa: 'Reduzir folhas',
      alteracoes: [{ escopo: 'PLANO', alvoId: ids.plano, campo: 'folhas', valor: 100 }],
    })
    const depois = (await materiais()).find((x) => x.id === papel.id)!
    expect(Number(depois.quantidade)).toBe(Number(papel.quantidade))
    expect(r.avisos.join(' ')).toContain('já tem 200')
  })

  it('voltar ao orçado da OP inteira zera os ajustes', async () => {
    const r = await reverterAjuste({ ...base(), tudo: true, justificativa: 'Voltar tudo' })
    expect(r.ajustesAtivos).toBe(0)
    expect(await ajusteContagem()).toBe(0)
    const hist = await listarHistoricoAjustes(empresaId, ids.pedido)
    expect(hist.filter((h) => h.acao === 'REVERTER_TUDO').length).toBeGreaterThan(0)
  })

  it('parâmetros da empresa: justificativa opcional e ajuste desligado', async () => {
    const chaveJ = 'pcp.ajusteProducaoJustificativa'
    const chaveA = 'pcp.ajusteProducaoAtivo'
    const alteracoes = [{ escopo: 'PLANO' as const, alvoId: ids.plano, campo: 'tinta:Pantone 01', valor: 2 }]
    try {
      await prisma.parametro.upsert({ where: { empresaId_chave: { empresaId, chave: chaveJ } }, create: { empresaId, chave: chaveJ, valor: 'false' }, update: { valor: 'false' } })
      const r = await ajustarProducao({ ...base(), alteracoes })
      expect(r.simulado).toBe(false)
      await reverterAjuste({ ...base(), tudo: true })
      await prisma.parametro.upsert({ where: { empresaId_chave: { empresaId, chave: chaveA } }, create: { empresaId, chave: chaveA, valor: 'false' }, update: { valor: 'false' } })
      await expect(ajustarProducao({ ...base(), alteracoes, justificativa: 'Teste desligado' })).rejects.toMatchObject({ code: 'AJUSTE_DESATIVADO' })
    } finally {
      await prisma.parametro.deleteMany({ where: { empresaId, chave: { in: [chaveJ, chaveA] } } })
    }
  })

  it('ajuste ANTES da OP: vale na emissão e depois continua ajustável', async () => {
    const item2 = await prisma.itemOrcamentoGrafico.create({
      data: { orcamentoId: ids.orcamento, empresaId, sequencia: 2, tipoEmbalagemId: ids.tipoEmb, medidas: { L: 100, A: 100 }, quantidade: 2000, descricao: 'Rótulo QA 2' } as never,
    })
    const plano2 = await prisma.planoCalculoGrafico.create({
      data: {
        itemId: item2.id, empresaId, sequencia: 1, nome: 'Capa', suporteId: ids.suporteA, suporteProducaoId: ids.suporteA, gramatura: 350,
        formatoLarguraMm: 650, formatoAlturaMm: 1225, numCores: 4, maquinaId: ids.centroA,
        resultadoCalculo: {
          encaixe: { folhasNecessarias: 500, aproveitamento: 3, layout: { folhaLarguraMm: 650, folhaAlturaMm: 1225 } },
          tinta: { detalhePorCor: [{ cor: 'Pantone 01', consumoKg: 1.5 }] },
          maquinas: { detalhePorEtapa: [{ etapa: 'Impressão', setupMin: 30, operacaoMin: 60 }] },
        },
      } as never,
    })
    await prisma.dadosProgramacaoOp.create({ data: { empresaId, orcamentoItemId: item2.id, dataEntrega: new Date('2027-03-01') } as never })
    const snapItem2 = async () => JSON.stringify(await prisma.planoCalculoGrafico.findUnique({ where: { id: plano2.id } }))
    const antes = await snapItem2()
    try {
      // 1) Ajusta sem OP.
      const visao0 = await obterVisaoProducao(empresaId, ids.pedido, { itemId: item2.id })
      expect(visao0.op).toBeNull()
      expect(visao0.itens.length).toBe(2)
      const r = await ajustarProducao({
        ...base(), opId: undefined, itemId: item2.id, justificativa: 'Mais tinta por causa do papel',
        alteracoes: [{ escopo: 'PLANO', alvoId: plano2.id, campo: 'tinta:Pantone 01', valor: 4 }],
      })
      expect(r.avisos.join(' ')).toContain('ainda não foi gerada')
      const aj = await prisma.ajusteProducaoOp.findFirstOrThrow({ where: { itemOrcamentoId: item2.id, ativo: true } })
      expect(aj.ordemProducaoId).toBeNull()
      expect(await snapItem2()).toBe(antes)

      // 2) A OP já nasce com o ajuste.
      const { emitirOpDoCalculo } = await import('../../orcamento-grafico/orcamento-grafico-op.service')
      const emitida = await emitirOpDoCalculo(item2.id, {}, usuarioId, empresaId)
      const tintas = await prisma.itemOrdemProducao.findMany({ where: { ordemProducaoId: emitida.op.id, tipoMaterial: 'TINTA' } })
      expect(tintas.map((x) => Number(x.quantidade))).toEqual([4])
      expect((await prisma.ajusteProducaoOp.findUniqueOrThrow({ where: { id: aj.id } })).ordemProducaoId).toBe(emitida.op.id)
      expect(await snapItem2()).toBe(antes)

      // 3) Depois da OP, ajusta de novo: só a diferença chega à OP.
      await ajustarProducao({
        ...base(), opId: undefined, itemId: item2.id, justificativa: 'Mudou a estratégia',
        alteracoes: [{ escopo: 'PLANO', alvoId: plano2.id, campo: 'tinta:Pantone 01', valor: 6 }],
      })
      const tintas2 = await prisma.itemOrdemProducao.findMany({ where: { ordemProducaoId: emitida.op.id, tipoMaterial: 'TINTA' } })
      expect(tintas2.map((x) => Number(x.quantidade))).toEqual([6])
      expect(await snapItem2()).toBe(antes)
    } finally {
      await prisma.ajusteProducaoOp.deleteMany({ where: { itemOrcamentoId: item2.id } })
      await prisma.ordemProducao.deleteMany({ where: { orcamentoItemId: item2.id } })
      await prisma.dadosProgramacaoOp.deleteMany({ where: { orcamentoItemId: item2.id } })
      await prisma.itemOrcamentoGrafico.delete({ where: { id: item2.id } })
    }
  })

  it('variação de produção: cópia do item sem tocar no orçamento, com OP própria amarrada ao pedido', async () => {
    const V = await import('../variacao-producao/variacao-producao.service')
    const { emitirOpDoCalculo } = await import('../../orcamento-grafico/orcamento-grafico-op.service')
    const { detalharPedidoEmAndamento } = await import('../pedidos-andamento/pedidos-andamento.service')
    const snap = await snapshotOrcamento()
    const orcAntes = await prisma.orcamentoGrafico.findUniqueOrThrow({ where: { id: ids.orcamento }, select: { valorTotalConsolidado: true, custoProducaoConsolidado: true } })
    const criadas: string[] = []
    let orcProducaoId = ''
    try {
      // 1) cria a variação: outra quantidade e outro código de acabado
      const v1 = await V.criarVariacao({ empresaId, usuarioId, pedidoId: ids.pedido, itemOrigemId: ids.item, quantidade: 1000, siglaAcabado: 'ACAB-QA-1' })
      criadas.push(v1.itemId)
      orcProducaoId = v1.orcamentoProducaoId
      expect(v1.precisaCalcular).toBe(true)
      expect(await snapshotOrcamento()).toBe(snap)
      const orcProd = await prisma.orcamentoGrafico.findUniqueOrThrow({ where: { id: orcProducaoId } })
      expect(orcProd.tipo).toBe('PRODUCAO')
      expect(orcProd.numero).toBeLessThan(0)
      expect(orcProd.serieId).toBeNull()
      expect(orcProd.pedidoPropostaId).toBeNull()
      const item = await prisma.itemOrcamentoGrafico.findUniqueOrThrow({ where: { id: v1.itemId }, include: { planos: true } })
      expect(item.quantidade).toBe(1000)
      expect(item.siglaAcabado).toBe('ACAB-QA-1')
      expect(item.planos.length).toBe(1)

      // 2) a OP só sai depois de recalcular (quantidade diferente)
      await expect(V.exigirVariacaoCalculada(empresaId, v1.itemId)).rejects.toMatchObject({ code: 'VARIACAO_PRECISA_CALCULAR' })
      await new Promise((r) => setTimeout(r, 700))
      await prisma.itemOrcamentoGrafico.update({ where: { id: v1.itemId }, data: { descricao: 'Rótulo QA variação (recalculada)' } })
      await expect(V.exigirVariacaoCalculada(empresaId, v1.itemId)).resolves.toBeUndefined()

      // 3) variação a partir de outra variação
      const v2 = await V.criarVariacao({ empresaId, usuarioId, pedidoId: ids.pedido, itemOrigemId: v1.itemId, quantidade: 1000, siglaAcabado: 'ACAB-QA-2' })
      criadas.push(v2.itemId)
      expect(v2.orcamentoProducaoId).toBe(orcProducaoId)
      expect(v2.precisaCalcular).toBe(false)

      // 4) comparação com a origem
      const comp = await V.compararVariacao(empresaId, ids.pedido, v1.itemId)
      expect(comp.find((c) => c.campo === 'quantidade')).toMatchObject({ origem: '4.000', variacao: '1.000', diferente: true })

      // 5) gera a OP da variação: continua amarrada ao pedido de origem
      await prisma.dadosProgramacaoOp.create({ data: { empresaId, orcamentoItemId: v1.itemId, dataEntrega: new Date('2027-03-01') } as never })
      const emitida = await emitirOpDoCalculo(v1.itemId, {}, usuarioId, empresaId)
      const op = await prisma.ordemProducao.findUniqueOrThrow({ where: { id: emitida.op.id } })
      expect(op.referenciaExterna).toMatch(/^OGV-/)
      expect(Number(op.quantidade)).toBe(1000)
      const lista = await V.listarVariacoes(empresaId, ids.pedido)
      expect(lista.variacoes.length).toBe(2)
      expect(lista.variacoes.find((x) => x.itemId === v1.itemId)?.op?.id).toBe(emitida.op.id)
      const det = await detalharPedidoEmAndamento(empresaId, ids.pedido)
      expect(det.ops.map((o) => o.id)).toContain(emitida.op.id)

      // 6) a variação aparece na lista de itens do pedido e pode ser ajustada
      const { listarItensDoPedido } = await import('../dados-op/dados-op.service')
      const itens = await listarItensDoPedido(empresaId, ids.pedido)
      expect(itens.itens.filter((i) => i.variacao).length).toBe(2)
      const visao = await obterVisaoProducao(empresaId, ids.pedido, { itemId: v1.itemId })
      expect(visao.itens.filter((i) => i.variacao).length).toBe(2)
      expect(visao.op?.id).toBe(emitida.op.id)

      // 7) exclusão: com OP não pode; sem OP pode
      await expect(V.excluirVariacao(empresaId, ids.pedido, v1.itemId)).rejects.toMatchObject({ code: 'VARIACAO_COM_OP' })
      await V.excluirVariacao(empresaId, ids.pedido, v2.itemId)
      criadas.pop()

      // o orçamento aprovado segue idêntico
      expect(await snapshotOrcamento()).toBe(snap)
      const orcDepois = await prisma.orcamentoGrafico.findUniqueOrThrow({ where: { id: ids.orcamento }, select: { valorTotalConsolidado: true, custoProducaoConsolidado: true } })
      expect(JSON.stringify(orcDepois)).toBe(JSON.stringify(orcAntes))
    } finally {
      await prisma.ajusteProducaoOp.deleteMany({ where: { itemOrcamentoId: { in: criadas } } })
      await prisma.ordemProducao.deleteMany({ where: { orcamentoItemId: { in: criadas } } })
      await prisma.dadosProgramacaoOp.deleteMany({ where: { orcamentoItemId: { in: criadas } } })
      await prisma.itemVariacaoProducao.deleteMany({ where: { pedidoPropostaId: ids.pedido } })
      await prisma.itemOrcamentoGrafico.deleteMany({ where: { id: { in: criadas } } })
      if (orcProducaoId) await prisma.orcamentoGrafico.deleteMany({ where: { id: orcProducaoId } })
    }
  })

  it('folha da OP: PDF automático, com os ajustes de produção e sem escrever nada à mão', async () => {
    const { gerarFolhaOpPdf } = await import('../folha-op/folha-op.service')
    const { gerarOpPdf } = await import('../../ordem-producao/op-pdf-gerado.service')
    const { extrairTextoPdf } = await import('../importacao-op/pdf-extractor.service')
    const texto = async (buf: Buffer | null) => {
      expect(buf).not.toBeNull()
      expect(buf!.subarray(0, 4).toString()).toBe('%PDF')
      return (await extrairTextoPdf(buf!)).texto.replace(/\s+/g, ' ')
    }
    const antes = await texto(await gerarFolhaOpPdf(ids.op, empresaId))
    expect(antes).toContain('ORDEM DE PRODUÇÃO')
    expect(antes).toContain('O.P.:')
    expect(antes).toContain('Seguir pasta padrão')
    expect(antes).toContain('Pantone 01')
    expect(antes).toContain('1,50')

    // o que o PCP ajustou aparece na folha; o orçamento não muda
    await ajustarProducao({
      ...base(), justificativa: 'Mais tinta para a folha',
      alteracoes: [{ escopo: 'PLANO', alvoId: ids.plano, campo: 'tinta:Pantone 01', valor: 4 }],
    })
    const depois = await texto(await gerarOpPdf(ids.op, empresaId))
    expect(depois).toContain('4,00')
    expect(depois).not.toContain('1,50')
    await reverterAjuste({ ...base(), tudo: true, justificativa: 'Voltar tudo' })

    // OP que não veio do orçamento usa o layout antigo
    expect(await gerarFolhaOpPdf('00000000-0000-4000-8000-000000000000', empresaId)).toBeNull()
  })

  it('emissão com cliente cadastrado (id longo) não estoura o campo de faturamento', async () => {
    const { emitirOpDoCalculo } = await import('../../orcamento-grafico/orcamento-grafico-op.service')
    const cli = await prisma.cliente.create({ data: { empresaId, razaoSocial: `Cliente QA ${sufixo}`, cpfCnpj: `QA${sufixo}` } as never })
    const antesCliente = await prisma.orcamentoGrafico.findUniqueOrThrow({ where: { id: ids.orcamento }, select: { clienteId: true, clienteNome: true } })
    await prisma.orcamentoGrafico.update({ where: { id: ids.orcamento }, data: { clienteId: cli.id, clienteNome: cli.razaoSocial } })
    const item3 = await prisma.itemOrcamentoGrafico.create({
      data: { orcamentoId: ids.orcamento, empresaId, sequencia: 3, tipoEmbalagemId: ids.tipoEmb, medidas: { L: 100, A: 100 }, quantidade: 500, descricao: 'Item com cliente', siglaAcabado: 'X'.repeat(10) } as never,
    })
    await prisma.planoCalculoGrafico.create({
      data: {
        itemId: item3.id, empresaId, sequencia: 1, nome: 'Capa', suporteId: ids.suporteA, suporteProducaoId: ids.suporteA, gramatura: 350,
        formatoLarguraMm: 650, formatoAlturaMm: 1225, numCores: 4, maquinaId: ids.centroA,
        resultadoCalculo: { encaixe: { folhasNecessarias: 100, aproveitamento: 3, layout: { folhaLarguraMm: 650, folhaAlturaMm: 1225 } } },
      } as never,
    })
    await prisma.dadosProgramacaoOp.create({ data: { empresaId, orcamentoItemId: item3.id, dataEntrega: new Date('2027-03-01') } as never })
    try {
      const r = await emitirOpDoCalculo(item3.id, {}, usuarioId, empresaId)
      const op = await prisma.ordemProducao.findUniqueOrThrow({ where: { id: r.op.id } })
      expect(op.clienteId).toBe(cli.id)
      expect((op.faturamentoCodCliente ?? '').length).toBeLessThanOrEqual(30)
    } finally {
      await prisma.ordemProducao.deleteMany({ where: { orcamentoItemId: item3.id } })
      await prisma.dadosProgramacaoOp.deleteMany({ where: { orcamentoItemId: item3.id } })
      await prisma.itemOrcamentoGrafico.delete({ where: { id: item3.id } })
      await prisma.orcamentoGrafico.update({ where: { id: ids.orcamento }, data: antesCliente })
      await prisma.cliente.delete({ where: { id: cli.id } })
    }
  })

  it('OP de outra empresa não é visível', async () => {
    await expect(obterVisaoProducao(outraEmpresaId, ids.pedido, { opId: ids.op })).rejects.toBeInstanceOf(AjusteProducaoError)
  })

  it('OP concluída não aceita ajuste', async () => {
    await prisma.ordemProducao.update({ where: { id: ids.op }, data: { status: 'CONCLUIDA' } })
    await expect(
      ajustarProducao({ ...base(), justificativa: 'Teste de OP concluída', alteracoes: [{ escopo: 'PLANO', alvoId: ids.plano, campo: 'gramatura', valor: 300 }] }),
    ).rejects.toMatchObject({ code: 'OP_ENCERRADA' })
    await prisma.ordemProducao.update({ where: { id: ids.op }, data: { status: 'PROGRAMADA' } })
  })
})
