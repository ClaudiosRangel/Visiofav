/**
 * Autoria de apontamento — spec `checkout-perfil-operacional` (Requisitos 7 e 9.4).
 *
 * `ApontamentoEtapa.funcionarioId` NÃO tem FK e hoje guarda dois tipos de id:
 *  - de `Funcionario` (operador identificado por PIN), ou
 *  - de `Usuario` (supervisor logado no ERP / que autenticou o terminal).
 *
 * Este módulo centraliza duas operações, sempre filtrando por `empresaId` explícito:
 *  - `validarAutorDaEmpresa`: garante que um id informado pelo cliente pertence à
 *    empresa da sessão (corrige a confiança cega no `funcionarioId` do corpo).
 *  - `resolverAutor`: converte o id em nome para exibição.
 *
 * Não altera nenhum dado existente.
 */
import { prisma } from '../../lib/prisma'
import { CheckoutError } from './checkout.service'

export type TipoAutor = 'FUNCIONARIO' | 'USUARIO'

export interface AutorResolvido {
  id: string
  nome: string
  tipo: TipoAutor
}

/**
 * Procura o id primeiro em `Funcionario` (da empresa) e depois em `Usuario` com
 * vínculo `UsuarioEmpresa` na empresa. Retorna `null` se não pertencer à empresa.
 */
export async function resolverAutor(
  empresaId: string,
  id: string,
): Promise<AutorResolvido | null> {
  const funcionario = await prisma.funcionario.findFirst({
    where: { id, empresaId },
    select: { id: true, nome: true },
  })
  if (funcionario) return { id: funcionario.id, nome: funcionario.nome, tipo: 'FUNCIONARIO' }

  const usuario = await prisma.usuario.findFirst({
    where: { id, empresas: { some: { empresaId } } },
    select: { id: true, nome: true },
  })
  if (usuario) return { id: usuario.id, nome: usuario.nome, tipo: 'USUARIO' }

  return null
}

/**
 * Define quem é o autor de uma ação do Checkout.
 *  - Modo Login: SEMPRE o funcionário do token; o corpo da requisição é ignorado.
 *  - Modo Terminal: o id do corpo, validado contra a empresa da sessão; sem id, `undefined`
 *    (cada rota decide o seu fallback, exatamente como antes).
 */
export async function resolverAutorDaRequisicao(
  checkoutUser: { modo?: 'LOGIN'; empresaId: string; funcionarioId?: string },
  funcionarioIdDoCorpo?: string,
): Promise<string | undefined> {
  if (checkoutUser.modo === 'LOGIN') return checkoutUser.funcionarioId
  await validarAutorDaEmpresa(checkoutUser.empresaId, funcionarioIdDoCorpo)
  return funcionarioIdDoCorpo
}

/**
 * Lança `CheckoutError(400)` quando o `funcionarioId` recebido do cliente não
 * pertence à empresa da sessão. `undefined`/`null` passam (o fallback ao usuário que
 * autenticou o terminal continua valendo, como hoje).
 */
export async function validarAutorDaEmpresa(
  empresaId: string,
  funcionarioId: string | null | undefined,
): Promise<void> {
  if (!funcionarioId) return
  const autor = await resolverAutor(empresaId, funcionarioId)
  if (!autor) {
    throw new CheckoutError(400, 'Funcionário não pertence à empresa deste terminal')
  }
}
