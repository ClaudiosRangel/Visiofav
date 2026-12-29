/**
 * Conferencia do calculo apos o aceite do cliente (spec comercial-conferencia-calculo).
 *
 * Fluxo: Orcamento calcula e envia ao Pedido/Proposta; o Comercial recebe o aceite e SOLICITA a
 * conferencia; o orcamentista CONFERE com o PIN de aprovacao; o Comercial efetiva o pedido.
 * A efetivacao so e bloqueada quando a empresa liga o parametro `comercial.exigirConferenciaCalculo`
 * (padrao desligado, para nao travar pedidos em andamento).
 *
 * Isolamento por empresaId EXPLICITO em toda query (nao confiar so no prismaScoped).
 */
import bcrypt from 'bcryptjs'
import { prisma } from '../../../lib/prisma'
import { verificarPermissaoComercial } from '../permissoes-comercial.routes'
import {
  LimitadorPin,
  conferenciaLiberaEfetivacao,
  pinValido,
  podeConferirCalculo,
  situacaoDaConferencia,
  situacaoParaExibir,
  type SituacaoConferencia,
} from './conferencia-calculo.motor'

export const CHAVE_EXIGIR_CONFERENCIA = 'comercial.exigirConferenciaCalculo'
export const LOCAL_CADASTRO_PIN = 'Configurador > Usuarios (editar o usuario > PIN de aprovacao)'

export class ConferenciaCalculoError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message)
    this.name = 'ConferenciaCalculoError'
  }
}

const limitador = new LimitadorPin()
const ESTADOS_TERMINAIS = ['CANCELADO', 'PERDIDO']

// ---------------------------------------------------------------------------
// Parametro da empresa
// ---------------------------------------------------------------------------
export async function conferenciaCalculoExigida(empresaId: string): Promise<boolean> {
  const p = await prisma.parametro.findUnique({
    where: { empresaId_chave: { empresaId, chave: CHAVE_EXIGIR_CONFERENCIA } },
    select: { valor: true },
  })
  return p?.valor === 'true'
}

// ---------------------------------------------------------------------------
// Leitura: situacao da conferencia de um orcamento
// ---------------------------------------------------------------------------
const selectConferencia = {
  id: true,
  status: true,
  numero: true,
  pedidoPropostaId: true,
  criadoPorId: true,
  validadoPorId: true,
  valorTotalConsolidado: true,
  conferenciaCalculoStatus: true,
  conferenciaSolicitadaEm: true,
  conferenciaCalculoEm: true,
  conferenciaCalculoPorId: true,
  conferenciaCalculoValor: true,
} as const

export interface ResumoConferencia {
  situacao: 'EM_CONFERENCIA' | 'CONCLUIDA' | null
  /** true quando foi conferido e o total mudou depois (precisa conferir de novo). */
  invalidada: boolean
  solicitadaEm: Date | null
  conferidoEm: Date | null
  conferidoPorId: string | null
}

export function resumirConferencia(o: {
  conferenciaCalculoStatus?: string | null
  valorTotalConsolidado?: unknown
  conferenciaCalculoValor?: unknown
  conferenciaSolicitadaEm?: Date | null
  conferenciaCalculoEm?: Date | null
  conferenciaCalculoPorId?: string | null
}): ResumoConferencia {
  const bruta: SituacaoConferencia = situacaoDaConferencia({
    status: o.conferenciaCalculoStatus,
    valorAtual: o.valorTotalConsolidado as number | string | null | undefined,
    valorConferido: o.conferenciaCalculoValor as number | string | null | undefined,
  })
  const situacao = situacaoParaExibir(bruta)
  return {
    situacao,
    invalidada: bruta === 'INVALIDADA',
    solicitadaEm: o.conferenciaSolicitadaEm ?? null,
    conferidoEm: situacao === 'CONCLUIDA' ? o.conferenciaCalculoEm ?? null : null,
    conferidoPorId: situacao === 'CONCLUIDA' ? o.conferenciaCalculoPorId ?? null : null,
  }
}

/** Detalhe da conferencia para a tela do orcamento (inclui se o usuario logado pode conferir). */
export async function obterConferenciaDoOrcamento(
  empresaId: string,
  orcamentoId: string,
  usuario: { id: string; perfil?: string },
) {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: selectConferencia,
  })
  if (!orc) throw new ConferenciaCalculoError(404, 'Orcamento nao encontrado.', 'ORCAMENTO_NAO_ENCONTRADO')
  const resumo = resumirConferencia(orc)
  const temPermissao = await verificarPermissaoComercial(empresaId, usuario.id, usuario.perfil, 'podeConferirCalculo')
  const pode = podeConferirCalculo({
    usuarioId: usuario.id,
    calculistaId: orc.validadoPorId ?? orc.criadoPorId,
    perfil: usuario.perfil,
    temPermissao,
  })
  const conferente = resumo.conferidoPorId
    ? await prisma.usuario.findFirst({ where: { id: resumo.conferidoPorId }, select: { nome: true } })
    : null
  const eu = await prisma.usuario.findFirst({ where: { id: usuario.id }, select: { pinAprovacaoHash: true } })
  return {
    ...resumo,
    conferidoPorNome: conferente?.nome ?? null,
    exigida: await conferenciaCalculoExigida(empresaId),
    podeConferir: pode,
    possuiPin: !!eu?.pinAprovacaoHash,
    localCadastroPin: LOCAL_CADASTRO_PIN,
  }
}

// ---------------------------------------------------------------------------
// Solicitar (Comercial -> Orcamento)
// ---------------------------------------------------------------------------
async function registrarLog(params: {
  empresaId: string
  pedidoId: string
  estado: string
  usuarioId: string
  tipoEvento: string
  motivo: string
  dados?: Record<string, unknown>
}) {
  await prisma.logPedidoProposta.create({
    data: {
      pedidoPropostaId: params.pedidoId,
      empresaId: params.empresaId,
      estadoAnterior: params.estado,
      estadoNovo: params.estado,
      usuarioId: params.usuarioId,
      motivo: params.motivo,
      tipoEvento: params.tipoEvento,
      origem: `usuario:${params.usuarioId}`,
      dados: (params.dados ?? {}) as never,
    },
  })
}

export async function solicitarConferencia(empresaId: string, pedidoId: string, usuarioId: string) {
  const pedido = await prisma.pedidoProposta.findFirst({
    where: { id: pedidoId, empresaId },
    select: { id: true, numero: true, estado: true, orcamentoGraficoId: true },
  })
  if (!pedido) throw new ConferenciaCalculoError(404, 'Pedido/Proposta nao encontrado.', 'PEDIDO_NAO_ENCONTRADO')
  if (ESTADOS_TERMINAIS.includes(pedido.estado)) {
    throw new ConferenciaCalculoError(409, 'O pedido esta encerrado (perdido ou cancelado).', 'PEDIDO_ENCERRADO')
  }
  if (!pedido.orcamentoGraficoId) {
    throw new ConferenciaCalculoError(409, 'O pedido ainda nao tem orcamento vinculado.', 'SEM_ORCAMENTO')
  }
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: pedido.orcamentoGraficoId, empresaId },
    select: selectConferencia,
  })
  if (!orc) throw new ConferenciaCalculoError(404, 'Orcamento vinculado nao encontrado.', 'ORCAMENTO_NAO_ENCONTRADO')
  if (orc.status === 'RECUSADO') {
    throw new ConferenciaCalculoError(409, 'O orcamento foi recusado.', 'ORCAMENTO_RECUSADO')
  }
  if (orc.status === 'CONVERTIDO') {
    throw new ConferenciaCalculoError(409, 'O pedido ja foi efetivado.', 'JA_EFETIVADO')
  }
  const aceito = orc.status === 'APROVADO' || pedido.estado === 'ACEITO'
  if (!aceito) {
    throw new ConferenciaCalculoError(409, 'A conferencia so pode ser pedida depois do aceite do cliente.', 'SEM_ACEITE')
  }
  // Situacao bruta: uma conferencia INVALIDADA (total mudou) pode ser pedida de novo.
  const bruta = situacaoDaConferencia({
    status: orc.conferenciaCalculoStatus,
    valorAtual: orc.valorTotalConsolidado as never,
    valorConferido: orc.conferenciaCalculoValor as never,
  })
  if (bruta === 'CONCLUIDA') {
    throw new ConferenciaCalculoError(409, 'O calculo ja foi conferido.', 'JA_CONFERIDO')
  }
  if (bruta === 'EM_CONFERENCIA') {
    throw new ConferenciaCalculoError(409, 'A conferencia ja foi solicitada.', 'JA_SOLICITADA')
  }
  const agora = new Date()
  await prisma.orcamentoGrafico.updateMany({
    where: { id: orc.id, empresaId },
    data: {
      conferenciaCalculoStatus: 'EM_CONFERENCIA',
      conferenciaSolicitadaEm: agora,
      conferenciaSolicitadaPorId: usuarioId,
      conferenciaCalculoEm: null,
      conferenciaCalculoPorId: null,
      conferenciaCalculoValor: null,
    },
  })
  await registrarLog({
    empresaId,
    pedidoId: pedido.id,
    estado: pedido.estado,
    usuarioId,
    tipoEvento: 'CONFERENCIA_CALCULO_SOLICITADA',
    motivo: `Conferencia de calculo solicitada (orcamento ${orc.numero}).`,
    dados: { orcamentoId: orc.id },
  })
  return { orcamentoId: orc.id, situacao: 'EM_CONFERENCIA' as const, solicitadaEm: agora }
}

// ---------------------------------------------------------------------------
// Conferir (orcamentista, com o PIN de aprovacao)
// ---------------------------------------------------------------------------
export async function conferirCalculo(
  empresaId: string,
  orcamentoId: string,
  usuario: { id: string; perfil?: string },
  pin: unknown,
) {
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: selectConferencia,
  })
  if (!orc) throw new ConferenciaCalculoError(404, 'Orcamento nao encontrado.', 'ORCAMENTO_NAO_ENCONTRADO')
  const atual = resumirConferencia(orc)
  if (atual.situacao === null) {
    throw new ConferenciaCalculoError(409, 'O Comercial ainda nao pediu a conferencia deste calculo.', 'SEM_SOLICITACAO')
  }
  if (atual.situacao === 'CONCLUIDA') {
    throw new ConferenciaCalculoError(409, 'O calculo ja foi conferido.', 'JA_CONFERIDO')
  }
  const valor = orc.valorTotalConsolidado === null ? null : Number(orc.valorTotalConsolidado)
  if (valor === null || !(valor > 0)) {
    throw new ConferenciaCalculoError(409, 'O orcamento ainda nao tem valor calculado.', 'SEM_VALOR')
  }
  const temPermissao = await verificarPermissaoComercial(empresaId, usuario.id, usuario.perfil, 'podeConferirCalculo')
  const autorizado = podeConferirCalculo({
    usuarioId: usuario.id,
    calculistaId: orc.validadoPorId ?? orc.criadoPorId,
    perfil: usuario.perfil,
    temPermissao,
  })
  if (!autorizado) {
    throw new ConferenciaCalculoError(
      403,
      'Somente quem fez o calculo ou um orcamentista com a permissao "Conferir calculo" pode conferir.',
      'SEM_PERMISSAO_CONFERENCIA',
    )
  }
  const me = await prisma.usuario.findFirst({
    where: { id: usuario.id },
    select: { id: true, nome: true, pinAprovacaoHash: true },
  })
  if (!me) throw new ConferenciaCalculoError(401, 'Usuario nao encontrado.', 'USUARIO_NAO_ENCONTRADO')
  if (!me.pinAprovacaoHash) {
    throw new ConferenciaCalculoError(
      409,
      `Voce ainda nao tem PIN de aprovacao. Cadastre em: ${LOCAL_CADASTRO_PIN}.`,
      'PIN_NAO_CADASTRADO',
    )
  }
  const chave = `${empresaId}:${usuario.id}`
  const restante = limitador.minutosRestantes(chave, Date.now())
  if (restante > 0) {
    throw new ConferenciaCalculoError(429, `PIN bloqueado por tentativas incorretas. Tente de novo em ${restante} min.`, 'PIN_BLOQUEADO')
  }
  if (!pinValido(pin) || !bcrypt.compareSync(pin, me.pinAprovacaoHash)) {
    limitador.registrarFalha(chave, Date.now())
    throw new ConferenciaCalculoError(401, 'PIN incorreto.', 'PIN_INVALIDO')
  }
  limitador.limpar(chave)

  const agora = new Date()
  await prisma.orcamentoGrafico.updateMany({
    where: { id: orc.id, empresaId },
    data: {
      conferenciaCalculoStatus: 'CONFERIDO',
      conferenciaCalculoEm: agora,
      conferenciaCalculoPorId: me.id,
      conferenciaCalculoValor: valor,
    },
  })
  const pedido = orc.pedidoPropostaId
    ? await prisma.pedidoProposta.findFirst({ where: { id: orc.pedidoPropostaId, empresaId }, select: { id: true, estado: true } })
    : await prisma.pedidoProposta.findFirst({ where: { orcamentoGraficoId: orc.id, empresaId }, select: { id: true, estado: true } })
  if (pedido) {
    await registrarLog({
      empresaId,
      pedidoId: pedido.id,
      estado: pedido.estado,
      usuarioId: me.id,
      tipoEvento: 'CONFERENCIA_CALCULO_CONCLUIDA',
      motivo: `Calculo conferido por ${me.nome} (orcamento ${orc.numero}).`,
      dados: { orcamentoId: orc.id, valorConferido: valor },
    })
  }
  return { orcamentoId: orc.id, situacao: 'CONCLUIDA' as const, conferidoEm: agora, conferidoPorNome: me.nome, valorConferido: valor }
}

// ---------------------------------------------------------------------------
// Bloqueio da efetivacao
// ---------------------------------------------------------------------------
/** Situacao usada pelo bloqueio de efetivar (le o orcamento do banco). */
export async function avaliarConferenciaParaEfetivar(empresaId: string, orcamentoId: string) {
  const exigida = await conferenciaCalculoExigida(empresaId)
  if (!exigida) return { exigida: false, liberada: true, motivo: null as string | null }
  const orc = await prisma.orcamentoGrafico.findFirst({
    where: { id: orcamentoId, empresaId },
    select: selectConferencia,
  })
  if (!orc) return { exigida: true, liberada: false, motivo: 'Orcamento nao encontrado.' }
  const s = situacaoDaConferencia({
    status: orc.conferenciaCalculoStatus,
    valorAtual: orc.valorTotalConsolidado as never,
    valorConferido: orc.conferenciaCalculoValor as never,
  })
  if (conferenciaLiberaEfetivacao(s)) return { exigida: true, liberada: true, motivo: null }
  const motivo =
    s === 'INVALIDADA'
      ? 'O orcamento mudou depois da conferencia do calculo. Peca uma nova conferencia.'
      : s === 'EM_CONFERENCIA'
        ? 'O calculo esta em conferencia. Aguarde o orcamentista conferir.'
        : 'Peca a conferencia do calculo ao orcamento antes de efetivar o pedido.'
  return { exigida: true, liberada: false, motivo }
}

// ---------------------------------------------------------------------------
// PIN de aprovacao do usuario
// ---------------------------------------------------------------------------
export async function definirPinAprovacao(usuarioId: string, pin: unknown): Promise<void> {
  if (!pinValido(pin)) throw new ConferenciaCalculoError(400, 'O PIN deve ter exatamente 6 digitos numericos.', 'PIN_FORMATO')
  const hash = bcrypt.hashSync(pin, 10)
  await prisma.usuario.update({ where: { id: usuarioId }, data: { pinAprovacaoHash: hash } })
}

export async function removerPinAprovacao(usuarioId: string): Promise<void> {
  await prisma.usuario.update({ where: { id: usuarioId }, data: { pinAprovacaoHash: null } })
}

export async function usuarioTemPinAprovacao(usuarioId: string): Promise<boolean> {
  const u = await prisma.usuario.findFirst({ where: { id: usuarioId }, select: { pinAprovacaoHash: true } })
  return !!u?.pinAprovacaoHash
}

/** O usuario confirma a propria senha antes de trocar o PIN. */
export async function senhaDoUsuarioConfere(usuarioId: string, senha: unknown): Promise<boolean> {
  if (typeof senha !== 'string' || senha.length === 0) return false
  const u = await prisma.usuario.findFirst({ where: { id: usuarioId }, select: { senha: true } })
  return !!u && bcrypt.compareSync(senha, u.senha)
}
