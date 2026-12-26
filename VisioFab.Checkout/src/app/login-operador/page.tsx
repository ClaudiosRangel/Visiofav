'use client'
// Login do operador (Modo Login) — spec `checkout-perfil-operacional`.
//
// O operador entra com o próprio usuário (e-mail) e senha, sem depender do supervisor. O que ele
// vê depois (máquinas e ações) vem do Perfil Operacional ligado ao cadastro dele. Funciona em
// qualquer aparelho: celular, tablet, coletor ou computador.
//
// Só vale quando a empresa ligou "Login individual do operador" em PCP > Configuração; senão o
// servidor responde que o acesso não está habilitado. O terminal do supervisor segue disponível.
import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { checkoutApiClient, salvarToken } from '@/lib/checkout-api-client'
import { mensagemDeErro } from '@/lib/mensagem-erro'
import { expiracaoDoToken, iniciarModoLogin } from '@/lib/modo-checkout'
import styles from '../login-terminal/login-terminal.module.css'

interface RespostaLogin {
  token: string
  operador: { funcionarioId: string; nome: string; perfilNome: string }
  trocaSenhaPendente: boolean
}

export default function LoginOperadorPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [entrando, setEntrando] = useState(false)

  async function handleEntrar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setErro(null)
    setEntrando(true)
    try {
      const { data } = await checkoutApiClient.post<RespostaLogin>('/login/operador', { email: email.trim(), senha })
      salvarToken(data.token)
      iniciarModoLogin(
        { funcionarioId: data.operador.funcionarioId, nome: data.operador.nome },
        expiracaoDoToken(data.token),
      )
      // Senha temporária: o operador é obrigado a trocar antes de seguir.
      router.replace(data.trocaSenhaPendente ? '/trocar-senha' : '/maquinas')
    } catch (err) {
      setErro(mensagemDeErro(err, 'Não foi possível entrar. Tente novamente.'))
    } finally {
      setEntrando(false)
    }
  }

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>Entrar como operador</h1>
        <p className={styles.subtitle}>Use o seu usuário e a sua senha</p>
        <form className={styles.form} onSubmit={handleEntrar}>
          {erro && <p className={styles.errorMessage} role="alert">{erro}</p>}
          <div className={styles.field}>
            <label className={styles.label} htmlFor="email">Usuário (e-mail)</label>
            <input
              id="email"
              type="email"
              className={styles.input}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              required
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="senha">Senha</label>
            <input
              id="senha"
              type="password"
              className={styles.input}
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          <button type="submit" className={styles.submitButton} disabled={entrando}>
            {entrando ? 'Entrando...' : 'Entrar'}
          </button>
        </form>
        <Link href="/login-terminal" className={styles.voltarButton}>
          Sou supervisor: ativar o terminal
        </Link>
      </div>
    </div>
  )
}
