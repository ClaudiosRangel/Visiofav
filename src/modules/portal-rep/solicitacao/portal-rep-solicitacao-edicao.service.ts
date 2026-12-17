/**
 * Edição da solicitação de orçamento pelo representante (enquanto o orçamento ainda não foi enviado ao cliente).
 * Regras:
 * - só PENDENTE ou EM_ORCAMENTO (depois de PRECIFICADA o preço já foi calculado; a mudança passa pelo Comercial);
 * - só o dono (empresa + vendedor do token) edita;
 * - o Pedido/Proposta espelhado recebe as mesmas alterações;
 * - cada alteração gera aviso ao Comercial no setor Orçamento e no Pedido/Proposta, listando o que mudou.
 */
import { prisma } from '../../../lib/prisma'
import { PortalRepUser } from '../auth/portal-rep-auth.middleware'
import { criarNotificacaoComercial } from '../../orcamento-grafico/handoff-comercial/notificacao-comercial.service'
import { normalizarEntregas, textoProgramacaoEntrega } from '../../orcamento-grafico/pedido-proposta/entrega-pedido'
import { DataEntregaError, parseDataEntrega, validarDataEntregaFutura } from '../../orcamento-grafico/pedido-proposta/data-entrega'

/** Na repetição o produto mantém material, medidas e acabamentos: só impressão, quantidade e entrega mudam. */
export const CAMPOS_BLOQUEADOS_REPETICAO = ['tipoEmbalagem', 'produtoNome', 'medidasTexto', 'cartao', 'gramaturaTexto', 'acabamentos', 'acondicionamento', 'quantidadePorVolume']

export const STATUS_EDITAVEIS = ['PENDENTE', 'EM_ORCAMENTO'] as const

/** Campos que o representante pode alterar: coluna da solicitação, rótulo e coluna equivalente no Pedido/Proposta. */
export const CAMPOS_EDITAVEIS: Array<{ campo: string; rotulo: string; pedido?: string }> = [
  { campo: 'quantidade', rotulo: 'Quantidade', pedido: 'quantidade' },
  { campo: 'tiragensTexto', rotulo: 'Tiragens', pedido: 'tiragensTexto' },
  { campo: 'tipoEmbalagem', rotulo: 'Tipo de embalagem', pedido: 'tipoEmbalagem' },
  { campo: 'produtoNome', rotulo: 'Produto', pedido: 'produtoNome' },
  { campo: 'medidasTexto', rotulo: 'Medidas', pedido: 'medidasTexto' },
  { campo: 'cartao', rotulo: 'Cartão', pedido: 'cartao' },
  { campo: 'gramaturaTexto', rotulo: 'Gramatura', pedido: 'gramatura' },
  { campo: 'variacoesArte', rotulo: 'Cores / variações de arte', pedido: 'variacoesArte' },
  { campo: 'acabamentos', rotulo: 'Acabamentos', pedido: 'acabamentos' },
  { campo: 'acondicionamento', rotulo: 'Acondicionamento', pedido: 'acondicionamento' },
  { campo: 'quantidadePorVolume', rotulo: 'Quantidade por volume', pedido: 'quantidadePorVolume' },
  { campo: 'dataEntrega', rotulo: 'Data de entrega', pedido: 'dataEntrega' },
  { campo: 'entregasProgramadas', rotulo: 'Entregas programadas', pedido: 'entregasProgramadas' },
  { campo: 'entregaMesmoEndereco', rotulo: 'Entrega no mesmo endereço', pedido: 'entregaMesmoEndereco' },
  { campo: 'entregaEndereco', rotulo: 'Endereço de entrega', pedido: 'entregaEndereco' },
  { campo: 'alteracaoImpressao', rotulo: 'Alteração na impressão', pedido: 'alteracaoImpressao' },
  { campo: 'explicacaoArte', rotulo: 'Explicação da arte', pedido: 'explicacaoArte' },
  { campo: 'numeroCompraCliente', rotulo: 'Nº de compra do cliente', pedido: 'numeroCompraCliente' },
  { campo: 'discriminacao', rotulo: 'Discriminação', pedido: 'discriminacao' },
  { campo: 'quemEnviaProposta', rotulo: 'Quem envia a proposta', pedido: 'quemEnviaProposta' },
  { campo: 'observacoes', rotulo: 'Observações' },
]

export interface Alteracao { campo: string; rotulo: string; antes: string; depois: string }

function texto(v: unknown): string {
  if (v == null) return ''
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não'
  if (Array.isArray(v)) return textoProgramacaoEntrega(normalizarEntregas(v)) ?? ''
  return String(v).trim()
}

/** Compara só os campos enviados; devolve o que realmente mudou. */
export function calcularAlteracoes(atual: Record<string, unknown>, novo: Record<string, unknown>): Alteracao[] {
  const out: Alteracao[] = []
  for (const c of CAMPOS_EDITAVEIS) {
    if (novo[c.campo] === undefined) continue
    const antes = texto(atual[c.campo])
    const depois = texto(novo[c.campo])
    if (antes !== depois) out.push({ campo: c.campo, rotulo: c.rotulo, antes, depois })
  }
  return out
}

function curto(t: string, n = 70): string {
  const s = t || 'vazio'
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

export function resumoAlteracoes(alts: Alteracao[]): string {
  return alts.map((a) => `${a.rotulo}: ${curto(a.antes)} → ${curto(a.depois)}`).join(' | ')
}

export type EdicaoInput = Partial<Record<string, string | number | boolean | null>>

export async function editarSolicitacao(
  id: string,
  dados: EdicaoInput,
  user: PortalRepUser,
  ip?: string,
): Promise<{ alterados: number; alteracoes: Alteracao[]; pendente: boolean; alteracaoId?: string }> {
  const { empresaId, vendedorId, representanteId } = user
  const sol = await prisma.solicitacaoOrcamentoRep.findFirst({
    where: { id, empresaId, vendedorId },
    select: {
      id: true, status: true, clienteNome: true, orcamentoGraficoId: true, tipoPedido: true,
      quantidade: true, tiragensTexto: true, tipoEmbalagem: true, produtoNome: true, medidasTexto: true,
      cartao: true, gramaturaTexto: true, variacoesArte: true, acabamentos: true, acondicionamento: true,
      quantidadePorVolume: true, dataEntrega: true, entregaMesmoEndereco: true, entregaEndereco: true,
      alteracaoImpressao: true, explicacaoArte: true, discriminacao: true, quemEnviaProposta: true, observacoes: true,
      entregasProgramadas: true, alteracoesRep: true, numeroCompraCliente: true,
    },
  })
  if (!sol) throw { statusCode: 404, message: 'Solicitação não encontrada' }
  if (!(STATUS_EDITAVEIS as readonly string[]).includes(sol.status)) {
    throw {
      statusCode: 409,
      message: 'Este orçamento já foi precificado ou encerrado e não pode mais ser editado. Fale com o Comercial pelo chat.',
      code: 'STATUS_NAO_EDITAVEL',
    }
  }

  if (String(sol.tipoPedido || '').toUpperCase() === 'REPETICAO') {
    const proibidos = CAMPOS_BLOQUEADOS_REPETICAO.filter((c) => (dados as Record<string, unknown>)[c] !== undefined)
    if (proibidos.length) {
      throw { statusCode: 400, message: 'Na repetição o produto não muda (material, medidas, acabamentos). Só a impressão, a quantidade e a entrega podem ser alteradas.', code: 'REPETICAO_CAMPO_BLOQUEADO' }
    }
  }
  // Normalizações e validações
  const novo: Record<string, unknown> = { ...dados }
  if (novo.quantidade !== undefined) {
    const q = Number(novo.quantidade)
    if (!Number.isFinite(q) || q <= 0) throw { statusCode: 400, message: 'Informe uma quantidade válida.', code: 'QUANTIDADE_INVALIDA' }
    novo.quantidade = Math.round(q)
  }
  if (novo.entregaMesmoEndereco === false && novo.entregaEndereco !== undefined && !texto(novo.entregaEndereco)) {
    throw { statusCode: 400, message: 'Informe o endereço de entrega.', code: 'ENDERECO_ENTREGA_OBRIGATORIO' }
  }
  if (novo.entregaMesmoEndereco === true) novo.entregaEndereco = null
  let dataEntrega: Date | null | undefined
  if (novo.dataEntrega !== undefined) {
    try {
      const raw = novo.dataEntrega ? String(novo.dataEntrega).slice(0, 10) : null
      // Só valida "não pode ser passado" quando a data mudou (não trava edição de outros campos).
      if (texto(raw) !== texto(sol.dataEntrega)) validarDataEntregaFutura(raw)
      dataEntrega = parseDataEntrega(raw)
      novo.dataEntrega = raw
    } catch (e) {
      if (e instanceof DataEntregaError) throw { statusCode: 400, message: e.message, code: 'DATA_ENTREGA_INVALIDA' }
      throw e
    }
  }

  if (novo.entregasProgramadas !== undefined) {
    const lista = normalizarEntregas(novo.entregasProgramadas)
    try {
      const antigas = new Set(normalizarEntregas(sol.entregasProgramadas).map((e) => e.data))
      for (const e of lista) if (!antigas.has(e.data)) validarDataEntregaFutura(e.data)
    } catch (e) {
      if (e instanceof DataEntregaError) throw { statusCode: 400, message: e.message, code: 'DATA_ENTREGA_INVALIDA' }
      throw e
    }
    novo.entregasProgramadas = lista
    // A primeira entrega é a data de entrega do pedido (usada na produção e na proposta).
    if (lista.length) { novo.dataEntrega = lista[0].data; dataEntrega = parseDataEntrega(lista[0].data) }
  }
  const alteracoes = calcularAlteracoes(sol as unknown as Record<string, unknown>, novo)
  if (alteracoes.length === 0) return { alterados: 0, alteracoes: [], pendente: false }
  const valores = valoresParaGravar(alteracoes, novo)
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { empresaId, representanteId, observacoes: { contains: id } },
    select: { id: true, numero: true, estado: true, alteracoesRep: true },
  })
  // Orçamento já iniciado ou pedido já liberado: o Comercial precisa aceitar a alteração.
  if (exigeAceite(sol.status, sol.orcamentoGraficoId, pedido?.estado)) {
    const jaPendente = await prisma.alteracaoSolicitacaoRep.findFirst({
      where: { empresaId, solicitacaoId: sol.id, status: 'PENDENTE' }, select: { id: true },
    })
    if (jaPendente) {
      throw { statusCode: 409, message: 'Já existe uma alteração aguardando a análise do Comercial. Aguarde a resposta ou cancele a anterior.', code: 'ALTERACAO_PENDENTE' }
    }
    const rep = await prisma.vendedor.findFirst({ where: { id: vendedorId, empresaId }, select: { nome: true } })
    const criada = await prisma.alteracaoSolicitacaoRep.create({
      data: {
        empresaId, solicitacaoId: sol.id, pedidoPropostaId: pedido?.id ?? null, representanteId,
        alteracoes: alteracoes as never, valores: valores as never,
      },
      select: { id: true },
    })
    await registrarLogAlteracao({
      empresaId, alteracaoId: criada.id, evento: 'CRIADA', ator: 'REPRESENTANTE', atorId: representanteId,
      atorNome: rep?.nome ?? 'Representante', detalhes: resumoAlteracoes(alteracoes),
    })
    const resumoP = resumoAlteracoes(alteracoes)
    const clienteP = sol.clienteNome ? ` (${sol.clienteNome})` : ''
    try {
      let numeroOrc: number | null = null
      if (sol.orcamentoGraficoId) {
        const o = await prisma.orcamentoGrafico.findFirst({ where: { id: sol.orcamentoGraficoId, empresaId }, select: { numero: true } })
        numeroOrc = o?.numero ?? null
      }
      await criarNotificacaoComercial({
        empresaId, tipo: 'ALTERACAO_AGUARDANDO_ORCAMENTO',
        titulo: `Alteração aguardando sua decisão (Orçamento${numeroOrc ? ` nº ${numeroOrc}` : ''})${clienteP}`,
        mensagem: resumoP.slice(0, 1000),
        referenciaTipo: sol.orcamentoGraficoId ? 'ORCAMENTO_GRAFICO' : 'SOLICITACAO_REP',
        referenciaId: sol.orcamentoGraficoId ?? sol.id,
      })
      await criarNotificacaoComercial({
        empresaId, tipo: 'ALTERACAO_AGUARDANDO_PEDIDO',
        titulo: `Alteração aguardando sua decisão (Pedido/Proposta${pedido ? ` nº ${pedido.numero}` : ''})${clienteP}`,
        mensagem: resumoP.slice(0, 1000),
        referenciaTipo: pedido ? 'PEDIDO_PROPOSTA' : 'SOLICITACAO_REP',
        referenciaId: pedido?.id ?? sol.id,
      })
    } catch (e) {
      console.error('[portal-rep] aviso de alteração pendente falhou (ignorado):', (e as Error)?.message)
    }
    await prisma.logAuditoriaRep.create({
      data: { empresaId, representanteId, acao: 'ALTERACAO_SOLICITADA', detalhes: `Solicitação ${id}: ${resumoP}`.slice(0, 1000), ip: ip || null },
    })
    return { alterados: alteracoes.length, alteracoes, pendente: true, alteracaoId: criada.id }
  }
  await aplicarAlteracoes({
    empresaId, vendedorId, representanteId, sol, pedido: pedido ?? null, alteracoes, valores,
    observacoesTexto: texto(novo.observacoes), ip, notificarComercial: true,
  })
  return { alterados: alteracoes.length, alteracoes, pendente: false }
}

/** Orçamento iniciado (EM_ORCAMENTO / já com orçamento) ou Pedido/Proposta já liberado (além de NOVO). */
export function exigeAceite(statusSolicitacao: string, orcamentoGraficoId: string | null | undefined, estadoPedido: string | null | undefined): boolean {
  if (statusSolicitacao === 'EM_ORCAMENTO') return true
  if (orcamentoGraficoId) return true
  return !!estadoPedido && estadoPedido !== 'NOVO'
}

/** Valores a gravar (seguros para JSON): data em AAAA-MM-DD, entregas normalizadas, vazio vira null. */
export function valoresParaGravar(alteracoes: Alteracao[], novo: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const a of alteracoes) {
    const v = novo[a.campo]
    if (a.campo === 'entregasProgramadas') {
      const l = normalizarEntregas(v)
      out[a.campo] = l.length ? l : null
    } else if (a.campo === 'dataEntrega') {
      out[a.campo] = v ? String(v).slice(0, 10) : null
    } else {
      out[a.campo] = typeof v === 'string' && v.trim() === '' ? null : v
    }
  }
  return out
}

export async function registrarLogAlteracao(p: {
  empresaId: string; alteracaoId: string; evento: string; ator: 'REPRESENTANTE' | 'COMERCIAL' | 'SISTEMA'
  atorId?: string | null; atorNome?: string | null; detalhes?: string | null
}) {
  await prisma.logAlteracaoSolicitacaoRep.create({
    data: {
      empresaId: p.empresaId, alteracaoId: p.alteracaoId, evento: p.evento, ator: p.ator,
      atorId: p.atorId ?? null, atorNome: p.atorNome?.slice(0, 160) ?? null, detalhes: p.detalhes?.slice(0, 2000) ?? null,
    },
  })
}

type SolParaAplicar = { id: string; clienteNome: string | null; orcamentoGraficoId: string | null; alteracoesRep: unknown }

/**
 * Grava as alterações na solicitação e no Pedido/Proposta espelhado, registra o histórico e (opcionalmente) avisa o Comercial.
 * Usada na edição direta e quando o Comercial aceita uma alteração pendente.
 */
export async function aplicarAlteracoes(p: {
  empresaId: string; vendedorId: string; representanteId: string
  sol: SolParaAplicar
  pedido: { id: string; numero: number; alteracoesRep: unknown } | null
  alteracoes: Alteracao[]
  valores: Record<string, unknown>
  observacoesTexto?: string
  ip?: string
  notificarComercial: boolean
}) {
  const { empresaId, vendedorId, representanteId, sol, pedido, alteracoes, valores } = p
  const dadosSol: Record<string, unknown> = {}
  for (const a of alteracoes) {
    const v = valores[a.campo]
    dadosSol[a.campo] = a.campo === 'dataEntrega' ? (v ? parseDataEntrega(String(v)) : null) : v
  }
  const registro = { em: new Date().toISOString(), itens: alteracoes.map((a) => ({ rotulo: a.rotulo, antes: a.antes, depois: a.depois })) }
  dadosSol.alteracoesRep = (Array.isArray(sol.alteracoesRep) ? (sol.alteracoesRep as unknown[]) : []).concat(registro).slice(-30)
  await prisma.solicitacaoOrcamentoRep.updateMany({ where: { id: sol.id, empresaId, vendedorId }, data: dadosSol as never })

  if (pedido) {
    const dadosPed: Record<string, unknown> = {}
    for (const a of alteracoes) {
      const def = CAMPOS_EDITAVEIS.find((c) => c.campo === a.campo)
      if (def?.pedido) dadosPed[def.pedido] = dadosSol[a.campo]
    }
    if (alteracoes.some((a) => a.campo === 'observacoes')) {
      // Mantém a referência da solicitação nas observações (é o vínculo entre as duas telas).
      const ref = `Solicitação do portal do representante: ${sol.id}`
      dadosPed.observacoes = [p.observacoesTexto ?? texto(valores.observacoes), ref].filter(Boolean).join('\n')
    }
    dadosPed.alteracoesRep = (Array.isArray(pedido.alteracoesRep) ? (pedido.alteracoesRep as unknown[]) : []).concat(registro).slice(-30)
    await prisma.pedidoProposta.updateMany({ where: { id: pedido.id, empresaId }, data: dadosPed as never })
  }

  const resumo = resumoAlteracoes(alteracoes)
  if (p.notificarComercial) {
    const cliente = sol.clienteNome ? ` (${sol.clienteNome})` : ''
    try {
      let numeroOrc: number | null = null
      if (sol.orcamentoGraficoId) {
        const o = await prisma.orcamentoGrafico.findFirst({ where: { id: sol.orcamentoGraficoId, empresaId }, select: { numero: true } })
        numeroOrc = o?.numero ?? null
      }
      await criarNotificacaoComercial({
        empresaId, tipo: 'SOLICITACAO_ALTERADA_ORCAMENTO',
        titulo: `Orçamento alterado pelo representante${numeroOrc ? ` · nº ${numeroOrc}` : ''}${cliente}`,
        mensagem: `${numeroOrc ? 'Revise o cálculo. ' : ''}${resumo}`.slice(0, 1000),
        referenciaTipo: sol.orcamentoGraficoId ? 'ORCAMENTO_GRAFICO' : 'SOLICITACAO_REP',
        referenciaId: sol.orcamentoGraficoId ?? sol.id,
      })
      await criarNotificacaoComercial({
        empresaId, tipo: 'SOLICITACAO_ALTERADA_PEDIDO',
        titulo: `Pedido/Proposta alterado pelo representante${pedido ? ` · nº ${pedido.numero}` : ''}${cliente}`,
        mensagem: resumo.slice(0, 1000),
        referenciaTipo: pedido ? 'PEDIDO_PROPOSTA' : 'SOLICITACAO_REP',
        referenciaId: pedido?.id ?? sol.id,
      })
    } catch (e) {
      console.error('[portal-rep] aviso de alteração ao Comercial falhou (ignorado):', (e as Error)?.message)
    }
  }
  await prisma.logAuditoriaRep.create({
    data: { empresaId, representanteId, acao: 'SOLICITACAO_ALTERADA', detalhes: `Solicitação ${sol.id}: ${resumo}`.slice(0, 1000), ip: p.ip || null },
  })
}
