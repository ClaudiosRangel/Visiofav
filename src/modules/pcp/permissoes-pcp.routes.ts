import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { moduloGuard } from '../../middleware/modulo-guard'

/**
 * Permissões granulares do PCP Programação, por usuário e por empresa.
 * Armazenadas na tabela `Parametro` com chave `pcp.permissoes.<usuarioId>`,
 * valor é um JSON stringificado com a estrutura `PermissoesPcpUsuario`.
 *
 * Apenas ADMIN/SUPER_ADMIN podem ler/escrever permissões de outros usuários.
 * Qualquer usuário pode ler suas PRÓPRIAS permissões (necessário para o
 * frontend decidir o que mostrar/ocultar).
 */

export interface PermissoesPorProcesso {
  podeIniciar?: boolean
  podeFinalizar?: boolean
  podePausar?: boolean
  podeApontar?: boolean
  podeMover?: boolean
  podeDesmembrar?: boolean
  podeReextrair?: boolean
  podeAlterarPrioridade?: boolean
  podePostergarEntrega?: boolean
  podeEditarObservacao?: boolean
  // Voltar (retornar) uma etapa CONCLUÍDA para a fila. Quando o usuário tem
  // esta permissão, a ação dispensa a credencial de admin/supervisor.
  podeRetornarEtapa?: boolean
  // Travar/destravar a SEQUÊNCIA (posição na fila) de um split. Default false.
  podeTravarSequencia?: boolean
}

export interface PermissoesPcpUsuario {
  // Tipos de processo que o usuário pode visualizar (array de tipoProcessoId)
  // Se vazio ou ausente, pode ver todos
  tiposProcessoVisiveis: string[]
  // Ações permitidas na Programação (globais — usadas como fallback se não há
  // configuração específica por tipo de processo)
  podeIniciar: boolean
  podeFinalizar: boolean
  podePausar: boolean
  podeApontar: boolean
  podeMover: boolean
  podeDesmembrar: boolean
  podeReextrair: boolean
  podeAlterarPrioridade: boolean
  podePostergarEntrega: boolean
  podeEditarObservacao: boolean
  // Voltar (retornar) etapa CONCLUÍDA para a fila sem credencial de admin.
  podeRetornarEtapa: boolean
  // Travar/destravar a sequência de splits na fila (default false; admin sempre pode).
  podeTravarSequencia: boolean
  // Enviar uma OP para "Aguardando Cartão" pelo menu do botão direito (default false).
  podeAguardarCartao: boolean
  // Permissão para drag-and-drop (reordenar fila)
  podeReordenarFila: boolean
  podeReordenarGrupos: boolean
  // Permissão para criar novo grupo
  podeCriarGrupo: boolean
  // Flag: funcionário de pré-impressão (habilita ação "pintar matriz")
  isPreImpressao: boolean
  // Permissões granulares por Tipo de Processo (tipoProcessoId → flags)
  // Se definido, SOBRESCREVE as flags globais para aquele tipo de processo.
  permissoesPorProcesso?: Record<string, PermissoesPorProcesso>
}

const DEFAULT_PERMISSOES: PermissoesPcpUsuario = {
  tiposProcessoVisiveis: [],
  podeIniciar: true,
  podeFinalizar: true,
  podePausar: true,
  podeApontar: true,
  podeMover: true,
  podeDesmembrar: true,
  podeReextrair: true,
  podeAlterarPrioridade: true,
  podePostergarEntrega: true,
  podeEditarObservacao: true,
  // Default FALSE: sem configuração explícita, retornar etapa continua
  // exigindo credencial de admin/supervisor (não-regressão).
  podeRetornarEtapa: false,
  podeTravarSequencia: false,
  podeAguardarCartao: false,
  podeReordenarFila: true,
  podeReordenarGrupos: true,
  podeCriarGrupo: true,
  isPreImpressao: false,
}

function chavePermissoes(usuarioId: string) {
  return `pcp.permissoes.${usuarioId}`
}

export async function getPermissoes(empresaId: string, usuarioId: string): Promise<PermissoesPcpUsuario> {
  const param = await prisma.parametro.findUnique({
    where: { empresaId_chave: { empresaId, chave: chavePermissoes(usuarioId) } },
  })
  if (!param || !param.valor) return { ...DEFAULT_PERMISSOES }
  try {
    return { ...DEFAULT_PERMISSOES, ...JSON.parse(param.valor) }
  } catch {
    return { ...DEFAULT_PERMISSOES }
  }
}

/**
 * Verifica se o usuário tem permissão para executar uma ação específica,
 * considerando as permissões por tipo de processo (quando configuradas)
 * ou as permissões globais como fallback.
 *
 * @param permissoes - Permissões do usuário (resultado de getPermissoes)
 * @param acao - Nome do campo booleano (ex: 'podeIniciar', 'podePausar')
 * @param tipoProcessoId - ID do tipo de processo do centro (obtido da etapa)
 * @returns true se a ação é permitida
 */
export function verificarPermissaoAcao(
  permissoes: PermissoesPcpUsuario,
  acao: keyof PermissoesPorProcesso,
  tipoProcessoId?: string | null,
): boolean {
  // Se há configuração específica para este tipo de processo, usa ela
  if (tipoProcessoId && permissoes.permissoesPorProcesso?.[tipoProcessoId]) {
    const permsProcesso = permissoes.permissoesPorProcesso[tipoProcessoId]
    // Se o campo está definido (true/false), usa. Senão, fallback para global.
    if (acao in permsProcesso && permsProcesso[acao] !== undefined) {
      return permsProcesso[acao]!
    }
  }
  // Fallback: permissão global
  return permissoes[acao] ?? true
}

/**
 * Verifica se o usuário tem permissão para executar uma ação em um menu específico.
 * Retorna true se:
 * - O menu não está configurado em acessoMenus (default: tudo liberado)
 * - O menu está habilitado E a ação está na lista de ações permitidas
 *
 * @param empresaId - ID da empresa
 * @param usuarioId - ID do usuário
 * @param perfil - Perfil do usuário (ADMIN/SUPER_ADMIN bypass)
 * @param menu - Identificador do menu (ex: 'ordens-producao', 'importar-op')
 * @param acao - Ação desejada (ex: 'visualizar', 'criar', 'editar', 'excluir', 'alterar-status', 'cancelar')
 */
export async function verificarAcessoMenu(
  empresaId: string,
  usuarioId: string,
  perfil: string | undefined,
  menu: string,
  acao: string,
): Promise<boolean> {
  // ADMIN/SUPER_ADMIN sempre tem acesso total
  if (perfil === 'SUPER_ADMIN' || perfil === 'ADMIN') return true

  const permissoes = await getPermissoes(empresaId, usuarioId)
  const acessoMenus = (permissoes as any).acessoMenus as Record<string, { habilitado?: boolean; acoes?: string[] }> | undefined

  // Se não há configuração de acessoMenus, tudo liberado (backward-compatible)
  if (!acessoMenus) return true

  const menuConfig = acessoMenus[menu]
  // Se o menu não está configurado, liberado por default
  if (!menuConfig) return true

  // Se o menu está desabilitado, bloqueia tudo
  if (menuConfig.habilitado === false) return false

  // Se há lista de ações, a ação precisa estar nela
  if (menuConfig.acoes && !menuConfig.acoes.includes(acao)) return false

  return true
}

const permissoesSchema = z.object({
  tiposProcessoVisiveis: z.array(z.string()).optional(),
  podeIniciar: z.boolean().optional(),
  podeFinalizar: z.boolean().optional(),
  podePausar: z.boolean().optional(),
  podeApontar: z.boolean().optional(),
  podeMover: z.boolean().optional(),
  podeDesmembrar: z.boolean().optional(),
  podeReextrair: z.boolean().optional(),
  podeAlterarPrioridade: z.boolean().optional(),
  podePostergarEntrega: z.boolean().optional(),
  podeEditarObservacao: z.boolean().optional(),
  podeRetornarEtapa: z.boolean().optional(),
  podeTravarSequencia: z.boolean().optional(),
  podeAguardarCartao: z.boolean().optional(),
  podeReordenarFila: z.boolean().optional(),
  podeReordenarGrupos: z.boolean().optional(),
  podeCriarGrupo: z.boolean().optional(),
  isPreImpressao: z.boolean().optional(),
  permissoesPorProcesso: z.record(z.string(), z.object({
    podeIniciar: z.boolean().optional(),
    podeFinalizar: z.boolean().optional(),
    podePausar: z.boolean().optional(),
    podeApontar: z.boolean().optional(),
    podeMover: z.boolean().optional(),
    podeDesmembrar: z.boolean().optional(),
    podeReextrair: z.boolean().optional(),
    podeAlterarPrioridade: z.boolean().optional(),
    podePostergarEntrega: z.boolean().optional(),
    podeEditarObservacao: z.boolean().optional(),
    podeRetornarEtapa: z.boolean().optional(),
    podeTravarSequencia: z.boolean().optional(),
  })).optional(),
  // Controle de acesso granular por menu (Ordens de Produção, Importar OP, etc.)
  acessoMenus: z.record(z.string(), z.object({
    habilitado: z.boolean().optional(),
    acoes: z.array(z.string()).optional(),
  })).optional(),
})

export async function permissoesPcpRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)
  app.addHook('preHandler', moduloGuard('PCP'))

  // =========================================================================
  // GET /api/pcp/permissoes/minha — Retorna as permissões do usuário logado
  // (qualquer perfil pode acessar — é para o frontend saber o que mostrar)
  // =========================================================================
  app.get('/permissoes/minha', async (request) => {
    const user = request.user as { id: string; empresaId: string; perfil: string }
    // ADMIN/SUPER_ADMIN tem todas as permissões sempre
    if (['SUPER_ADMIN', 'ADMIN'].includes(user.perfil)) {
      return { ...DEFAULT_PERMISSOES, isAdmin: true }
    }
    const permissoes = await getPermissoes(user.empresaId, user.id)
    return { ...permissoes, isAdmin: false }
  })

  // =========================================================================
  // GET /api/pcp/permissoes — Lista permissões de todos os usuários da empresa
  // (só ADMIN)
  // =========================================================================
  app.get('/permissoes', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil: string }
    if (!['SUPER_ADMIN', 'ADMIN'].includes(user.perfil)) {
      return reply.status(403).send({ message: 'Apenas administradores' })
    }

    let usuarios: Array<{ id: string; nome: string; email: string; perfil: string; status: boolean }> = []

    // Tentar buscar via UsuarioEmpresa se empresaId existe
    if (user.empresaId) {
      const vinculos = await prisma.usuarioEmpresa.findMany({
        where: { empresaId: user.empresaId },
        include: { usuario: { select: { id: true, nome: true, email: true, perfil: true, status: true } } },
      })
      usuarios = vinculos.filter(v => v.usuario.status).map(v => v.usuario)
    }

    // Fallback: buscar todos os usuários ativos
    if (usuarios.length === 0) {
      usuarios = await prisma.usuario.findMany({
        where: { status: true },
        select: { id: true, nome: true, email: true, perfil: true, status: true },
      })
    }

    const empresaId = user.empresaId || 'default'
    const resultado = await Promise.all(
      usuarios.map(async (u) => {
          const permissoes = await getPermissoes(empresaId, u.id)
          return {
            usuarioId: u.id,
            nome: u.nome,
            email: u.email,
            perfil: u.perfil,
            permissoes,
          }
        })
    )

    return resultado
  })

  // =========================================================================
  // PUT /api/pcp/permissoes/:usuarioId — Define permissões de um usuário
  // (só ADMIN)
  // =========================================================================
  app.put('/permissoes/:usuarioId', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string; perfil: string }
    if (!['SUPER_ADMIN', 'ADMIN'].includes(user.perfil)) {
      return reply.status(403).send({ message: 'Apenas administradores' })
    }

    const { usuarioId } = z.object({ usuarioId: z.string().uuid() }).parse(request.params)
    const body = permissoesSchema.parse(request.body)

    // Mesclar com as permissões existentes
    const atual = await getPermissoes(user.empresaId, usuarioId)
    const novas = { ...atual, ...body }

    await prisma.parametro.upsert({
      where: { empresaId_chave: { empresaId: user.empresaId, chave: chavePermissoes(usuarioId) } },
      create: { empresaId: user.empresaId, chave: chavePermissoes(usuarioId), valor: JSON.stringify(novas) },
      update: { valor: JSON.stringify(novas) },
    })

    return { message: 'Permissões atualizadas', permissoes: novas }
  })

  // =========================================================================
  // POST /api/pcp/programacao/pintar-matriz — Define status de pré-impressão
  // da etapa. Usa campo dedicado `preImpressaoStatus` (não mais tags em observacaoOperador).
  // =========================================================================
  app.post('/programacao/pintar-matriz', async (request, reply) => {
    const user = request.user as { id: string; empresaId: string }
    const body = z.object({
      etapaId: z.string().uuid(),
      status: z.enum(['FINALIZADO', 'METADE', 'PROBLEMA']).optional().nullable(),
    }).parse(request.body)

    // Verificar que a etapa pertence à empresa
    const etapa = await prisma.etapaOrdemProducao.findFirst({
      where: { id: body.etapaId, ordemProducao: { empresaId: user.empresaId } },
      select: { id: true },
    })

    if (!etapa) {
      return reply.status(404).send({ message: 'Etapa não encontrada' })
    }

    await prisma.etapaOrdemProducao.update({
      where: { id: body.etapaId },
      data: { preImpressaoStatus: body.status || null },
    })

    // Log de auditoria — pré-impressão
    const etapaComOp = await prisma.etapaOrdemProducao.findFirst({
      where: { id: body.etapaId },
      select: { ordemProducaoId: true, descricao: true },
    })
    if (etapaComOp) {
      await prisma.logOrdemProducao.create({
        data: {
          ordemProducaoId: etapaComOp.ordemProducaoId,
          statusAnterior: '',
          statusNovo: '',
          usuarioId: user.id,
          observacao: `Pré-impressão: ${body.status || 'limpo'} — ${etapaComOp.descricao}`,
        },
      })
    }

    return { preImpressaoStatus: body.status || null }
  })
}
