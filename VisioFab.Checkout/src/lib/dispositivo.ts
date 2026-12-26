// Identificação do aparelho — spec `checkout-perfil-operacional`, Requisito 8.
//
// O app gera um identificador único na primeira abertura e o envia em toda requisição, para o
// servidor registrar de qual tablet/coletor/celular partiu cada apontamento. Serve só para
// rastreabilidade: o dispositivo nunca bloqueia login nem apontamento.
//
// Limitação aceita: no navegador o identificador mora no localStorage e se perde se o usuário
// limpar os dados do site. Nesse caso nasce um novo registro de aparelho.

export const DISPOSITIVO_STORAGE_KEY = 'checkout_dispositivo_id'
export const VERSAO_APP = process.env.NEXT_PUBLIC_APP_VERSION || '0.1.0'

/** Formato aceito pelo servidor: 8 a 120 caracteres entre letras, números e . _ : - */
const FORMATO_VALIDO = /^[A-Za-z0-9._:-]{8,120}$/

function gerarIdentificador(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  // Fallback para navegadores sem randomUUID (contexto não seguro, WebViews antigos).
  const aleatorio = () => Math.random().toString(16).slice(2, 10).padEnd(8, '0')
  return `${aleatorio()}-${aleatorio()}-${Date.now().toString(16)}`
}

/** Devolve o identificador do aparelho, criando e guardando um na primeira chamada. */
export function obterIdentificadorDispositivo(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const guardado = window.localStorage.getItem(DISPOSITIVO_STORAGE_KEY)
    if (guardado && FORMATO_VALIDO.test(guardado)) return guardado
    const novo = gerarIdentificador()
    window.localStorage.setItem(DISPOSITIVO_STORAGE_KEY, novo)
    return novo
  } catch {
    // localStorage bloqueado: segue sem identificador (o servidor apenas não registra o aparelho).
    return null
  }
}

/** Cabeçalhos de origem enviados em toda requisição. Sem identificador, só versão e hora. */
export function cabecalhosDispositivo(agora: Date = new Date()): Record<string, string> {
  const cabecalhos: Record<string, string> = {
    'x-app-versao': VERSAO_APP,
    'x-hora-aparelho': agora.toISOString(),
  }
  const id = obterIdentificadorDispositivo()
  if (id) cabecalhos['x-dispositivo-id'] = id
  return cabecalhos
}
