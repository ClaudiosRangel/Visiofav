'use client'
// Escolha da máquina no Modo Login. Lista só as máquinas que o Perfil Operacional do operador
// libera (o servidor também confere a máquina em toda requisição). O operador pode voltar aqui
// pelo painel para trocar de máquina sem sair da sessão.
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { checkoutApiClient, obterToken } from '@/lib/checkout-api-client'
import { useSessaoTerminal } from '@/contexts/sessao-terminal-context'
import {
  obterExpiracaoLogin,
  obterModo,
  salvarMaquina,
  SESSAO_MODO_LOGIN,
} from '@/lib/modo-checkout'
import { mensagemDeErro } from '@/lib/mensagem-erro'
import styles from '../login-terminal/login-terminal.module.css'

interface MaquinaDoPerfil {
  id: string
  codigo: string
  descricao: string
  tipoProcesso: { codigo: string; descricao: string }
}

export default function MaquinasPage() {
  const router = useRouter()
  const { iniciarSessao, encerrarSessao } = useSessaoTerminal()
  const [maquinas, setMaquinas] = useState<MaquinaDoPerfil[]>([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState<string | null>(null)

  function escolher(m: MaquinaDoPerfil) {
    salvarMaquina(m.id, { codigo: m.codigo, descricao: m.descricao, tipoProcesso: m.tipoProcesso?.descricao ?? null })
    // Reaproveita o contexto de sessão do app: no Modo Login a "sessão" dura o mesmo que o token.
    const expiraEm = obterExpiracaoLogin() ?? new Date(Date.now() + 12 * 60 * 60 * 1000)
    iniciarSessao({ centroProducaoId: m.id, sessaoTerminalId: SESSAO_MODO_LOGIN, expiraEm })
    router.replace('/painel')
  }

  useEffect(() => {
    if (!obterToken() || obterModo() !== 'LOGIN') {
      router.replace('/login-operador')
      return
    }
    let ativo = true
    checkoutApiClient
      .get<MaquinaDoPerfil[]>('/maquinas')
      .then((r) => {
        if (!ativo) return
        setMaquinas(r.data)
        // Uma única máquina liberada: entra direto.
        if (r.data.length === 1) escolher(r.data[0])
      })
      .catch((err) => ativo && setErro(mensagemDeErro(err, 'Não foi possível carregar as máquinas.')))
      .finally(() => ativo && setCarregando(false))
    return () => {
      ativo = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>Escolha a máquina</h1>
        <p className={styles.subtitle}>Estas são as máquinas liberadas para o seu perfil</p>
        {carregando && <p className={styles.subtitle}>Carregando...</p>}
        {erro && <p className={styles.errorMessage} role="alert">{erro}</p>}
        {!carregando && !erro && maquinas.length === 0 && (
          <p className={styles.errorMessage} role="alert">
            Nenhuma máquina liberada para o seu perfil. Fale com o supervisor.
          </p>
        )}
        <div className={styles.form}>
          {maquinas.map((m) => (
            <button key={m.id} type="button" className={styles.submitButton} onClick={() => escolher(m)}>
              {m.codigo} — {m.descricao}
              {m.tipoProcesso ? ` (${m.tipoProcesso.descricao})` : ''}
            </button>
          ))}
        </div>
        <button type="button" className={styles.voltarButton} onClick={encerrarSessao}>
          Sair
        </button>
      </div>
    </div>
  )
}
