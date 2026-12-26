// Modo de operação do Checkout neste aparelho — spec `checkout-perfil-operacional`.
//
// - TERMINAL (padrão, comportamento de sempre): o supervisor ativa a máquina e o operador usa o PIN.
// - LOGIN: o operador entra com o próprio usuário e senha e escolhe a máquina entre as do perfil dele.
//
// Tudo fica em localStorage. Sem `checkout_modo`, o app se comporta exatamente como antes
// (modo TERMINAL), então quem nunca usa o login do operador não percebe diferença.

export type ModoCheckout = 'TERMINAL' | 'LOGIN'

export const MODO_STORAGE_KEY = 'checkout_modo'
/** Último modo usado. NÃO é apagado no logout: decide para qual tela de entrada voltar. */
export const ULTIMO_MODO_STORAGE_KEY = 'checkout_ultimo_modo'
export const CENTRO_STORAGE_KEY = 'checkout_centro_producao_id'
export const SESSAO_STORAGE_KEY = 'checkout_sessao_terminal_id'
export const EXPIRA_STORAGE_KEY = 'checkout_expira_em'
export const MAQUINA_STORAGE_KEY = 'checkout_maquina_info'
export const LOGIN_EXPIRA_STORAGE_KEY = 'checkout_login_expira_em'
export const FUNCIONARIO_ID_STORAGE_KEY = 'checkout_funcionario_identificado_id'
export const FUNCIONARIO_NOME_STORAGE_KEY = 'checkout_funcionario_identificado_nome'

/** Marca usada no lugar do id da sessão de terminal, que não existe no Modo Login. */
export const SESSAO_MODO_LOGIN = 'login-operador'

export const ROTA_LOGIN_TERMINAL = '/login-terminal'
export const ROTA_LOGIN_OPERADOR = '/login-operador'

export interface MaquinaSalva {
  codigo: string
  descricao: string
  tipoProcesso: string | null
}

function storage(): Storage | null {
  return typeof window === 'undefined' ? null : window.localStorage
}

export function obterModo(): ModoCheckout {
  return storage()?.getItem(MODO_STORAGE_KEY) === 'LOGIN' ? 'LOGIN' : 'TERMINAL'
}

export function definirUltimoModo(modo: ModoCheckout): void {
  storage()?.setItem(ULTIMO_MODO_STORAGE_KEY, modo)
}

/** Tela de entrada correta para o último modo usado (padrão: login do terminal). */
export function rotaDeEntrada(): string {
  return storage()?.getItem(ULTIMO_MODO_STORAGE_KEY) === 'LOGIN' ? ROTA_LOGIN_OPERADOR : ROTA_LOGIN_TERMINAL
}

/** Lê o instante de expiração (`exp`) do JWT. Sem `exp` legível, assume 12h a partir de agora. */
export function expiracaoDoToken(token: string, agora: number = Date.now()): Date {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const json = typeof atob === 'function' ? atob(base64) : Buffer.from(base64, 'base64').toString('utf8')
    const exp = (JSON.parse(json) as { exp?: number }).exp
    if (typeof exp === 'number' && Number.isFinite(exp)) return new Date(exp * 1000)
  } catch {
    // cai no padrão abaixo
  }
  return new Date(agora + 12 * 60 * 60 * 1000)
}

/** Guarda o operador autenticado. A máquina é escolhida depois, na tela de máquinas. */
export function iniciarModoLogin(operador: { funcionarioId: string; nome: string }, expiraEm: Date): void {
  const s = storage()
  if (!s) return
  s.setItem(MODO_STORAGE_KEY, 'LOGIN')
  s.setItem(ULTIMO_MODO_STORAGE_KEY, 'LOGIN')
  s.setItem(FUNCIONARIO_ID_STORAGE_KEY, operador.funcionarioId)
  s.setItem(FUNCIONARIO_NOME_STORAGE_KEY, operador.nome)
  s.setItem(LOGIN_EXPIRA_STORAGE_KEY, expiraEm.toISOString())
}

export function obterExpiracaoLogin(): Date | null {
  const bruto = storage()?.getItem(LOGIN_EXPIRA_STORAGE_KEY)
  if (!bruto) return null
  const d = new Date(bruto)
  return Number.isNaN(d.getTime()) ? null : d
}

export function salvarMaquina(centroProducaoId: string, maquina: MaquinaSalva): void {
  const s = storage()
  if (!s) return
  s.setItem(CENTRO_STORAGE_KEY, centroProducaoId)
  s.setItem(MAQUINA_STORAGE_KEY, JSON.stringify(maquina))
}

export function obterMaquinaSalva(): MaquinaSalva | null {
  const bruto = storage()?.getItem(MAQUINA_STORAGE_KEY)
  if (!bruto) return null
  try {
    return JSON.parse(bruto) as MaquinaSalva
  } catch {
    return null
  }
}

export function obterCentroSalvo(): string | null {
  return storage()?.getItem(CENTRO_STORAGE_KEY) ?? null
}

/** Apaga tudo do Modo Login (inclusive os dados de sessão que ele reaproveita). Mantém o último modo. */
export function limparDadosModoLogin(): void {
  const s = storage()
  if (!s) return
  for (const chave of [
    MODO_STORAGE_KEY,
    MAQUINA_STORAGE_KEY,
    LOGIN_EXPIRA_STORAGE_KEY,
    FUNCIONARIO_ID_STORAGE_KEY,
    FUNCIONARIO_NOME_STORAGE_KEY,
    CENTRO_STORAGE_KEY,
    SESSAO_STORAGE_KEY,
    EXPIRA_STORAGE_KEY,
  ]) {
    s.removeItem(chave)
  }
}
