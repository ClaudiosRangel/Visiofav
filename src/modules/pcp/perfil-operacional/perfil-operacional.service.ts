/**
 * Perfil Operacional — spec `checkout-perfil-operacional` (Requisitos 2 e 3).
 *
 * O perfil define setor (PCP/WMS), indicador de coletor, máquinas e tipos de processo
 * permitidos e as ações liberadas. `configuracao` é JSON versionado, para crescer sem
 * alterar o schema.
 *
 * Isolamento multi-tenant: TODA consulta filtra `empresaId` explícito. Máquinas e tipos de
 * processo informados são validados contra a empresa do perfil. As tabelas filhas
 * (`PerfilOperacionalMaquina`/`TipoProcesso`) não têm `empresaId` próprio; o isolamento vem
 * do perfil pai.
 */
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { prisma } from '../../../lib/prisma'

export class PerfilOperacionalError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
    this.name = 'PerfilOperacionalError'
  }
}

export const SETORES = ['PCP', 'WMS'] as const

/** Ações do Checkout que o perfil pode liberar. `finalizar` nasce desligada (conservador). */
export const ACOES_PCP = ['iniciar', 'pausar', 'apontar', 'concluir', 'finalizar'] as const
export type AcaoPcp = (typeof ACOES_PCP)[number]

export const ACOES_PCP_PADRAO: Record<AcaoPcp, boolean> = {
  iniciar: true,
  pausar: true,
  apontar: true,
  concluir: true,
  finalizar: false,
}

const acoesPcpSchema = z
  .object({
    iniciar: z.boolean(),
    pausar: z.boolean(),
    apontar: z.boolean(),
    concluir: z.boolean(),
    finalizar: z.boolean(),
  })
  .partial()

export const perfilBodySchema = z.object({
  nome: z.string().trim().min(1, 'Nome é obrigatório').max(100),
  descricao: z.string().trim().max(300).nullable().optional(),
  setor: z.enum(SETORES),
  usaColetor: z.boolean().default(false),
  status: z.boolean().default(true),
  acoesPcp: acoesPcpSchema.optional(),
  maquinaIds: z.array(z.string().uuid()).default([]),
  tipoProcessoIds: z.array(z.string().uuid()).default([]),
})
export type PerfilBody = z.infer<typeof perfilBodySchema>

const VERSAO_CONFIGURACAO = 1

/** Monta o JSON de `configuracao` conforme o setor. WMS fica vazio até as funcionalidades serem definidas. */
export function montarConfiguracao(body: Pick<PerfilBody, 'setor' | 'acoesPcp'>): Prisma.InputJsonValue {
  if (body.setor === 'PCP') {
    return { pcp: { acoes: { ...ACOES_PCP_PADRAO, ...(body.acoesPcp ?? {}) } } }
  }
  return { wms: {} }
}

/** Lê as ações liberadas de um perfil PCP, tolerando `configuracao` ausente ou de outra versão. */
export function lerAcoesPcp(configuracao: unknown): Record<AcaoPcp, boolean> {
  const acoes = (configuracao as { pcp?: { acoes?: Partial<Record<AcaoPcp, unknown>> } } | null)?.pcp?.acoes
  const resultado = { ...ACOES_PCP_PADRAO }
  if (acoes) {
    for (const a of ACOES_PCP) {
      if (typeof acoes[a] === 'boolean') resultado[a] = acoes[a] as boolean
    }
  }
  return resultado
}

function unicos(ids: string[]): string[] {
  return [...new Set(ids)]
}

/** Garante que máquinas e tipos de processo pertencem à empresa do perfil. */
async function validarEscopo(empresaId: string, maquinaIds: string[], tipoProcessoIds: string[]) {
  if (maquinaIds.length > 0) {
    const n = await prisma.centroProducao.count({ where: { id: { in: maquinaIds }, empresaId } })
    if (n !== maquinaIds.length) {
      throw new PerfilOperacionalError(400, 'Há máquinas que não pertencem a esta empresa')
    }
  }
  if (tipoProcessoIds.length > 0) {
    const n = await prisma.tipoProcesso.count({ where: { id: { in: tipoProcessoIds }, empresaId } })
    if (n !== tipoProcessoIds.length) {
      throw new PerfilOperacionalError(400, 'Há tipos de processo que não pertencem a esta empresa')
    }
  }
}

function escopoDoBody(body: PerfilBody) {
  // WMS não usa máquinas/tipos de processo.
  if (body.setor !== 'PCP') return { maquinaIds: [] as string[], tipoProcessoIds: [] as string[] }
  return { maquinaIds: unicos(body.maquinaIds), tipoProcessoIds: unicos(body.tipoProcessoIds) }
}

const include = {
  maquinas: { select: { centroProducaoId: true } },
  tiposProcesso: { select: { tipoProcessoId: true } },
  _count: { select: { funcionarios: true } },
} satisfies Prisma.PerfilOperacionalInclude

type PerfilComRelacoes = Prisma.PerfilOperacionalGetPayload<{ include: typeof include }>

export function serializarPerfil(p: PerfilComRelacoes) {
  return {
    id: p.id,
    nome: p.nome,
    descricao: p.descricao,
    setor: p.setor,
    usaColetor: p.usaColetor,
    status: p.status,
    versaoConfiguracao: p.versaoConfiguracao,
    acoesPcp: p.setor === 'PCP' ? lerAcoesPcp(p.configuracao) : null,
    maquinaIds: p.maquinas.map((m) => m.centroProducaoId),
    tipoProcessoIds: p.tiposProcesso.map((t) => t.tipoProcessoId),
    totalFuncionarios: p._count.funcionarios,
  }
}

function traduzirErroUnico(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    throw new PerfilOperacionalError(409, 'Já existe um perfil com este nome')
  }
  throw err
}

export async function listarPerfis(
  empresaId: string,
  filtros: { setor?: string; status?: boolean; busca?: string } = {},
) {
  const where: Prisma.PerfilOperacionalWhereInput = { empresaId }
  if (filtros.setor) where.setor = filtros.setor
  if (filtros.status !== undefined) where.status = filtros.status
  if (filtros.busca) where.nome = { contains: filtros.busca, mode: 'insensitive' }
  const perfis = await prisma.perfilOperacional.findMany({ where, include, orderBy: { nome: 'asc' } })
  return perfis.map(serializarPerfil)
}

export async function obterPerfil(empresaId: string, id: string) {
  const perfil = await prisma.perfilOperacional.findFirst({ where: { id, empresaId }, include })
  if (!perfil) throw new PerfilOperacionalError(404, 'Perfil não encontrado')
  return serializarPerfil(perfil)
}

export async function criarPerfil(empresaId: string, body: PerfilBody) {
  const { maquinaIds, tipoProcessoIds } = escopoDoBody(body)
  await validarEscopo(empresaId, maquinaIds, tipoProcessoIds)
  try {
    const perfil = await prisma.perfilOperacional.create({
      data: {
        empresaId,
        nome: body.nome,
        descricao: body.descricao ?? null,
        setor: body.setor,
        usaColetor: body.usaColetor,
        status: body.status,
        configuracao: montarConfiguracao(body),
        versaoConfiguracao: VERSAO_CONFIGURACAO,
        maquinas: { create: maquinaIds.map((centroProducaoId) => ({ centroProducaoId })) },
        tiposProcesso: { create: tipoProcessoIds.map((tipoProcessoId) => ({ tipoProcessoId })) },
      },
      include,
    })
    return serializarPerfil(perfil)
  } catch (err) {
    return traduzirErroUnico(err)
  }
}

export async function atualizarPerfil(empresaId: string, id: string, body: PerfilBody) {
  const existente = await prisma.perfilOperacional.findFirst({ where: { id, empresaId }, select: { id: true } })
  if (!existente) throw new PerfilOperacionalError(404, 'Perfil não encontrado')

  const { maquinaIds, tipoProcessoIds } = escopoDoBody(body)
  await validarEscopo(empresaId, maquinaIds, tipoProcessoIds)
  try {
    const perfil = await prisma.$transaction(async (tx) => {
      await tx.perfilOperacionalMaquina.deleteMany({ where: { perfilId: id } })
      await tx.perfilOperacionalTipoProcesso.deleteMany({ where: { perfilId: id } })
      return tx.perfilOperacional.update({
        where: { id },
        data: {
          nome: body.nome,
          descricao: body.descricao ?? null,
          setor: body.setor,
          usaColetor: body.usaColetor,
          status: body.status,
          configuracao: montarConfiguracao(body),
          versaoConfiguracao: VERSAO_CONFIGURACAO,
          maquinas: { create: maquinaIds.map((centroProducaoId) => ({ centroProducaoId })) },
          tiposProcesso: { create: tipoProcessoIds.map((tipoProcessoId) => ({ tipoProcessoId })) },
        },
        include,
      })
    })
    return serializarPerfil(perfil)
  } catch (err) {
    return traduzirErroUnico(err)
  }
}

/** Perfil em uso por funcionários não pode ser excluído; só inativado. */
export async function excluirPerfil(empresaId: string, id: string) {
  const perfil = await prisma.perfilOperacional.findFirst({ where: { id, empresaId }, select: { id: true } })
  if (!perfil) throw new PerfilOperacionalError(404, 'Perfil não encontrado')
  const emUso = await prisma.funcionario.count({ where: { perfilOperacionalId: id, empresaId } })
  if (emUso > 0) {
    throw new PerfilOperacionalError(
      409,
      `Perfil em uso por ${emUso} funcionário(s). Inative o perfil em vez de excluir.`,
    )
  }
  await prisma.perfilOperacional.delete({ where: { id } })
}

/** Liga (ou desliga, com `null`) um perfil a um funcionário, sempre dentro da mesma empresa. */
export async function vincularPerfilAoFuncionario(
  empresaId: string,
  funcionarioId: string,
  perfilId: string | null,
) {
  const funcionario = await prisma.funcionario.findFirst({
    where: { id: funcionarioId, empresaId },
    select: { id: true },
  })
  if (!funcionario) throw new PerfilOperacionalError(404, 'Funcionário não encontrado')
  if (perfilId) {
    const perfil = await prisma.perfilOperacional.findFirst({
      where: { id: perfilId, empresaId },
      select: { id: true },
    })
    if (!perfil) throw new PerfilOperacionalError(404, 'Perfil não encontrado')
  }
  await prisma.funcionario.update({
    where: { id: funcionarioId },
    data: { perfilOperacionalId: perfilId },
  })
  if (perfilId) await restringirModulosDoOperador(empresaId, funcionarioId, perfilId)
}

/** Módulo concedido a um operador no ERP conforme o setor do perfil. PCP opera só pelo Checkout. */
export const MODULO_ERP_POR_SETOR: Record<string, string> = { PCP: 'CHECKOUT', WMS: 'WMS' }

/**
 * Operador com perfil não deve herdar acesso amplo ao ERP. Hoje o cadastro de funcionário cria o
 * `UsuarioEmpresa` com `modulos = '*'` quando não há centro de distribuição.
 *
 * Regras (só reduz, nunca amplia):
 *  - só mexe quando `modulos` é exatamente `'*'`; listas explícitas definidas por um admin ficam;
 *  - só em usuário com perfil `OPERADOR`; ADMIN, SUPER_ADMIN e SUPERVISOR mantêm o acesso;
 *  - só no vínculo da empresa do funcionário.
 */
export async function restringirModulosDoOperador(
  empresaId: string,
  funcionarioId: string,
  perfilId: string,
): Promise<void> {
  const funcionario = await prisma.funcionario.findFirst({
    where: { id: funcionarioId, empresaId },
    select: { usuarioId: true },
  })
  if (!funcionario?.usuarioId) return
  const perfil = await prisma.perfilOperacional.findFirst({
    where: { id: perfilId, empresaId },
    select: { setor: true },
  })
  const modulo = perfil ? MODULO_ERP_POR_SETOR[perfil.setor] : undefined
  if (!modulo) return
  const usuario = await prisma.usuario.findUnique({
    where: { id: funcionario.usuarioId },
    select: { perfil: true },
  })
  if (!usuario || usuario.perfil !== 'OPERADOR') return
  await prisma.usuarioEmpresa.updateMany({
    where: { usuarioId: funcionario.usuarioId, empresaId, modulos: '*' },
    data: { modulos: modulo },
  })
}

export interface MaquinaDoPerfil {
  id: string
  codigo: string
  descricao: string
  tipoProcessoId: string
  tipoProcesso: { codigo: string; descricao: string }
}

/**
 * Máquinas que o perfil libera, sempre ativas e disponíveis para programação (mesma regra do
 * painel de Programação).
 *  - com máquinas marcadas: só elas; se também houver tipos de processo, a máquina precisa ser de um deles;
 *  - sem máquinas e com tipos: todas as máquinas desses tipos;
 *  - sem nenhum dos dois: nenhuma.
 */
export async function resolverMaquinasDoPerfil(empresaId: string, perfilId: string): Promise<MaquinaDoPerfil[]> {
  const perfil = await prisma.perfilOperacional.findFirst({
    where: { id: perfilId, empresaId, status: true },
    select: {
      maquinas: { select: { centroProducaoId: true } },
      tiposProcesso: { select: { tipoProcessoId: true } },
    },
  })
  if (!perfil) return []
  const maquinaIds = perfil.maquinas.map((m) => m.centroProducaoId)
  const tipoIds = perfil.tiposProcesso.map((t) => t.tipoProcessoId)
  if (maquinaIds.length === 0 && tipoIds.length === 0) return []

  const where: Prisma.CentroProducaoWhereInput = { empresaId, status: true, disponivelProgramacao: true }
  if (maquinaIds.length > 0) where.id = { in: maquinaIds }
  if (tipoIds.length > 0) where.tipoProcessoId = { in: tipoIds }

  return prisma.centroProducao.findMany({
    where,
    select: {
      id: true,
      codigo: true,
      descricao: true,
      tipoProcessoId: true,
      tipoProcesso: { select: { codigo: true, descricao: true } },
    },
    orderBy: [{ posicao: 'asc' }, { codigo: 'asc' }],
  })
}

export async function listarFuncionariosDoPerfil(empresaId: string, perfilId: string) {
  await obterPerfil(empresaId, perfilId)
  return prisma.funcionario.findMany({
    where: { empresaId, perfilOperacionalId: perfilId },
    select: { id: true, nome: true, codigo: true, matricula: true, status: true, usuarioId: true },
    orderBy: { nome: 'asc' },
  })
}

// ───────────────────────── Credencial do operador (login no Checkout) ─────────────────────────

export const SENHA_MINIMA_OPERADOR = 6

export const credencialBodySchema = z.object({
  email: z.string().trim().toLowerCase().email('E-mail inválido').max(200).optional(),
  senhaTemporaria: z.string().min(SENHA_MINIMA_OPERADOR, `A senha deve ter ao menos ${SENHA_MINIMA_OPERADOR} caracteres`).max(200),
})
export type CredencialBody = z.infer<typeof credencialBodySchema>

/** Funcionários da empresa com perfil e situação do login (sem expor senha nem hash). */
export async function listarOperadores(empresaId: string) {
  const funcionarios = await prisma.funcionario.findMany({
    where: { empresaId },
    select: {
      id: true, nome: true, codigo: true, matricula: true, status: true,
      perfilOperacionalId: true, usuarioId: true,
    },
    orderBy: { nome: 'asc' },
  })
  const usuarioIds = funcionarios.map((f) => f.usuarioId).filter((x): x is string => !!x)
  const usuarios = usuarioIds.length
    ? await prisma.usuario.findMany({
        where: { id: { in: usuarioIds }, empresas: { some: { empresaId } } },
        select: { id: true, email: true, perfil: true, senhaAlterada: true, status: true },
      })
    : []
  const porId = new Map(usuarios.map((u) => [u.id, u]))
  return funcionarios.map((f) => {
    const u = f.usuarioId ? porId.get(f.usuarioId) : undefined
    return {
      id: f.id,
      nome: f.nome,
      codigo: f.codigo,
      matricula: f.matricula,
      status: f.status,
      perfilOperacionalId: f.perfilOperacionalId,
      login: u ? { email: u.email, senhaTemporaria: !u.senhaAlterada, ativo: u.status, perfilUsuario: u.perfil } : null,
    }
  })
}

/**
 * Define (ou redefine) o login do operador: cria o `Usuario` quando não existe, ou troca a senha
 * do usuário já ligado ao funcionário. A senha informada é SEMPRE temporária (`senhaAlterada = false`):
 * o operador é obrigado a trocá-la no primeiro login.
 *
 * Segurança (por isso não reaproveita o upsert por e-mail do cadastro de funcionário):
 *  - e-mail de OUTRO usuário nunca é reaproveitado (409), para não trocar a senha de supervisor/admin;
 *  - só altera usuário ligado com perfil `OPERADOR`;
 *  - o acesso ao ERP nasce restrito ao módulo do setor do perfil, nunca `'*'`;
 *  - a senha só existe em hash.
 */
export async function definirCredencialOperador(empresaId: string, funcionarioId: string, body: CredencialBody) {
  const funcionario = await prisma.funcionario.findFirst({
    where: { id: funcionarioId, empresaId },
    select: { id: true, nome: true, usuarioId: true, perfilOperacional: { select: { setor: true, status: true } } },
  })
  if (!funcionario) throw new PerfilOperacionalError(404, 'Funcionário não encontrado')
  if (!funcionario.perfilOperacional) {
    throw new PerfilOperacionalError(400, 'Defina o perfil operacional do funcionário antes de criar o login')
  }
  const modulo = MODULO_ERP_POR_SETOR[funcionario.perfilOperacional.setor] ?? 'CHECKOUT'
  const hash = bcrypt.hashSync(body.senhaTemporaria, 10)

  if (funcionario.usuarioId) {
    const usuario = await prisma.usuario.findUnique({
      where: { id: funcionario.usuarioId },
      select: { id: true, email: true, perfil: true },
    })
    if (!usuario) throw new PerfilOperacionalError(409, 'O usuário ligado a este funcionário não existe mais')
    if (usuario.perfil !== 'OPERADOR') {
      throw new PerfilOperacionalError(
        409,
        `O usuário ligado tem perfil ${usuario.perfil}. Altere a senha dele em Usuários, não aqui.`,
      )
    }
    const dados: { senha: string; senhaAlterada: boolean; email?: string } = { senha: hash, senhaAlterada: false }
    if (body.email && body.email.toLowerCase() !== usuario.email.toLowerCase()) {
      const emUso = await prisma.usuario.findFirst({
        where: { email: { equals: body.email, mode: 'insensitive' }, id: { not: usuario.id } },
        select: { id: true },
      })
      if (emUso) throw new PerfilOperacionalError(409, 'Este e-mail já pertence a outro usuário')
      dados.email = body.email
    }
    await prisma.usuario.update({ where: { id: usuario.id }, data: dados })
    await garantirVinculoRestrito(usuario.id, empresaId, modulo)
    return { usuarioId: usuario.id, email: dados.email ?? usuario.email, senhaTemporaria: true }
  }

  if (!body.email) throw new PerfilOperacionalError(400, 'Informe o e-mail de login do operador')
  const emUso = await prisma.usuario.findFirst({
    where: { email: { equals: body.email, mode: 'insensitive' } },
    select: { id: true },
  })
  if (emUso) throw new PerfilOperacionalError(409, 'Este e-mail já pertence a outro usuário')

  const criado = await prisma.usuario.create({
    data: { nome: funcionario.nome, email: body.email, senha: hash, perfil: 'OPERADOR', senhaAlterada: false },
    select: { id: true },
  })
  await garantirVinculoRestrito(criado.id, empresaId, modulo)
  await prisma.funcionario.update({ where: { id: funcionarioId }, data: { usuarioId: criado.id } })
  return { usuarioId: criado.id, email: body.email, senhaTemporaria: true }
}

/** Cria o vínculo com a empresa só se não existir, já restrito. Nunca amplia um vínculo existente. */
async function garantirVinculoRestrito(usuarioId: string, empresaId: string, modulo: string) {
  await prisma.usuarioEmpresa.upsert({
    where: { usuarioId_empresaId: { usuarioId, empresaId } },
    update: {},
    create: { usuarioId, empresaId, modulos: modulo },
  })
}
