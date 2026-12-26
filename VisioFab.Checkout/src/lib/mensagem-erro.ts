// Texto de erro amigável a partir de uma falha de requisição do Checkout.
import axios from 'axios'

/** Mensagem do servidor (senha errada, bloqueio por tentativas, acesso não habilitado) ou um texto padrão. */
export function mensagemDeErro(err: unknown, padrao: string): string {
  if (axios.isAxiosError(err)) {
    const msg = (err.response?.data as { message?: string } | undefined)?.message
    if (msg) return msg
    if (!err.response) return 'Sem conexão com o servidor. Verifique a rede e tente de novo.'
  }
  return padrao
}
