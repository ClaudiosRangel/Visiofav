import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import LoginOperadorPage from './page'

const replaceMock = vi.fn()
const postMock = vi.fn()

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: replaceMock, push: vi.fn() }) }))
vi.mock('next/link', () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}))
vi.mock('@/lib/checkout-api-client', () => ({
  checkoutApiClient: { post: (...args: unknown[]) => postMock(...args) },
  salvarToken: (t: string) => window.localStorage.setItem('checkout_token', t),
}))

function jwtComExp(expSegundos: number) {
  const corpo = btoa(JSON.stringify({ exp: expSegundos })).replace(/=/g, '')
  return `h.${corpo}.s`
}

function preencherEEnviar(email = 'joao@wega.com', senha = 'temp123') {
  fireEvent.change(screen.getByLabelText('Usuário (e-mail)'), { target: { value: email } })
  fireEvent.change(screen.getByLabelText('Senha'), { target: { value: senha } })
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
})

describe('Login do operador', () => {
  it('oferece o caminho de volta ao terminal do supervisor', () => {
    render(<LoginOperadorPage />)
    expect(screen.getByRole('link', { name: /supervisor/i })).toHaveAttribute('href', '/login-terminal')
  })

  it('login normal: guarda token e operador e vai escolher a máquina', async () => {
    postMock.mockResolvedValue({
      data: {
        token: jwtComExp(Math.floor(Date.now() / 1000) + 3600),
        operador: { funcionarioId: 'f1', nome: 'João', perfilNome: 'Cortadeira' },
        trocaSenhaPendente: false,
      },
    })
    render(<LoginOperadorPage />)
    preencherEEnviar()
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/maquinas'))
    expect(postMock).toHaveBeenCalledWith('/login/operador', { email: 'joao@wega.com', senha: 'temp123' })
    expect(window.localStorage.getItem('checkout_token')).toBeTruthy()
    expect(window.localStorage.getItem('checkout_modo')).toBe('LOGIN')
    expect(window.localStorage.getItem('checkout_funcionario_identificado_nome')).toBe('João')
  })

  it('senha temporária: obriga a trocar antes de escolher a máquina', async () => {
    postMock.mockResolvedValue({
      data: {
        token: jwtComExp(Math.floor(Date.now() / 1000) + 3600),
        operador: { funcionarioId: 'f1', nome: 'João', perfilNome: 'Cortadeira' },
        trocaSenhaPendente: true,
      },
    })
    render(<LoginOperadorPage />)
    preencherEEnviar()
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/trocar-senha'))
  })

  it('mostra a mensagem do servidor e não guarda nada quando o login falha', async () => {
    postMock.mockRejectedValue(
      Object.assign(new Error('401'), {
        isAxiosError: true,
        response: { status: 401, data: { message: 'Usuário ou senha inválidos' } },
      }),
    )
    render(<LoginOperadorPage />)
    preencherEEnviar('joao@wega.com', 'errada')
    expect(await screen.findByRole('alert')).toHaveTextContent('Usuário ou senha inválidos')
    expect(replaceMock).not.toHaveBeenCalled()
    expect(window.localStorage.getItem('checkout_token')).toBeNull()
    expect(window.localStorage.getItem('checkout_modo')).toBeNull()
  })
})
