'use client'
// Troca de senha obrigatória no primeiro acesso do operador (senha temporária definida pelo
// administrador). O servidor só aceita esta rota enquanto a senha for temporária.
import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { checkoutApiClient, obterToken, salvarToken } from '@/lib/checkout-api-client'
import { obterModo, expiracaoDoToken, LOGIN_EXPIRA_STORAGE_KEY } from '@/lib/modo-checkout'
import { mensagemDeErro } from '@/lib/mensagem-erro'
import styles from '../login-terminal/login-terminal.module.css'

const SENHA_MINIMA = 6

export default function TrocarSenhaPage() {
  const router = useRouter()
  const [novaSenha, setNovaSenha] = useState('')
  const [confirmacao, setConfirmacao] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  // Sem login de operador ativo, não há o que trocar.
  useEffect(() => {
    if (!obterToken() || obterModo() !== 'LOGIN') router.replace('/login-operador')
  }, [router])

  async function handleSalvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setErro(null)
    if (novaSenha.length < SENHA_MINIMA) {
      setErro(`A senha deve ter ao menos ${SENHA_MINIMA} caracteres.`)
      return
    }
    if (novaSenha !== confirmacao) {
      setErro('A confirmação não confere com a nova senha.')
      return
    }
    setSalvando(true)
    try {
      const { data } = await checkoutApiClient.post<{ token: string }>('/login/operador/trocar-senha', { novaSenha })
      // O token novo já vem sem a pendência de troca.
      salvarToken(data.token)
      window.localStorage.setItem(LOGIN_EXPIRA_STORAGE_KEY, expiracaoDoToken(data.token).toISOString())
      router.replace('/maquinas')
    } catch (err) {
      setErro(mensagemDeErro(err, 'Não foi possível trocar a senha. Tente novamente.'))
    } finally {
      setSalvando(false)
    }
  }

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>Defina sua senha</h1>
        <p className={styles.subtitle}>Sua senha atual é temporária. Escolha uma nova para continuar.</p>
        <form className={styles.form} onSubmit={handleSalvar}>
          {erro && <p className={styles.errorMessage} role="alert">{erro}</p>}
          <div className={styles.field}>
            <label className={styles.label} htmlFor="novaSenha">Nova senha</label>
            <input
              id="novaSenha"
              type="password"
              className={styles.input}
              value={novaSenha}
              onChange={(e) => setNovaSenha(e.target.value)}
              autoComplete="new-password"
              minLength={SENHA_MINIMA}
              required
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="confirmacao">Repita a nova senha</label>
            <input
              id="confirmacao"
              type="password"
              className={styles.input}
              value={confirmacao}
              onChange={(e) => setConfirmacao(e.target.value)}
              autoComplete="new-password"
              required
            />
          </div>
          <button type="submit" className={styles.submitButton} disabled={salvando}>
            {salvando ? 'Salvando...' : 'Salvar e continuar'}
          </button>
        </form>
      </div>
    </div>
  )
}
