import { describe, it, expect, vi, beforeEach } from 'vitest'

const findUnique = vi.fn()
const upsert = vi.fn()
vi.mock('../../lib/prisma', () => ({
  prisma: { parametro: { findUnique: (...a: unknown[]) => findUnique(...a), upsert: (...a: unknown[]) => upsert(...a) } },
}))

import {
  ehAdmin, gravarTelasDoUsuario, normalizarTelas, TELAS_GERENCIAL, TELAS_PADRAO, telaGuard, telasDoUsuario,
} from './gerencial-acesso.service'

function reply() {
  const r = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this }, send(b: unknown) { this.body = b; return this } }
  return r
}

beforeEach(() => {
  findUnique.mockReset()
  upsert.mockReset()
})

describe('acesso por tela', () => {
  it('admin e super admin veem todas as telas sem consultar o banco', async () => {
    expect(await telasDoUsuario('e1', 'u1', 'ADMIN')).toEqual([...TELAS_GERENCIAL])
    expect(await telasDoUsuario('e1', 'u1', 'SUPER_ADMIN')).toEqual([...TELAS_GERENCIAL])
    expect(findUnique).not.toHaveBeenCalled()
    expect(ehAdmin('SUPERVISOR')).toBe(false)
  })

  it('sem registro, usuario comum recebe o padrao (sem metas)', async () => {
    findUnique.mockResolvedValue(null)
    const t = await telasDoUsuario('e1', 'u1', 'SUPERVISOR')
    expect(t).toEqual(TELAS_PADRAO)
    expect(t).not.toContain('metas')
  })

  it('usa as telas gravadas, ignora invalidas e nunca concede metas', async () => {
    findUnique.mockResolvedValue({ valor: JSON.stringify({ telas: ['comercial', 'metas', 'inexistente', 'comercial'] }) })
    expect(await telasDoUsuario('e1', 'u1', 'OPERADOR')).toEqual(['comercial'])
  })

  it('consulta a permissao da empresa do usuario (isolamento)', async () => {
    findUnique.mockResolvedValue(null)
    await telasDoUsuario('empresa-A', 'u1', 'OPERADOR')
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { empresaId_chave: { empresaId: 'empresa-A', chave: 'gerencial.permissoes.u1' } },
    }))
  })

  it('JSON corrompido cai no padrao', async () => {
    findUnique.mockResolvedValue({ valor: '{nao-json' })
    expect(await telasDoUsuario('e1', 'u1', 'OPERADOR')).toEqual(TELAS_PADRAO)
  })

  it('gravar remove metas e grava na chave do usuario da empresa', async () => {
    await gravarTelasDoUsuario('e1', 'u9', ['executiva', 'metas'])
    const arg = upsert.mock.calls[0][0]
    expect(arg.where.empresaId_chave).toEqual({ empresaId: 'e1', chave: 'gerencial.permissoes.u9' })
    expect(JSON.parse(arg.create.valor)).toEqual({ telas: ['executiva'] })
  })

  it('normalizarTelas aceita so telas validas e remove duplicatas', () => {
    expect(normalizarTelas(['executiva', 'executiva', 'x', 3])).toEqual(['executiva'])
    expect(normalizarTelas('nada')).toEqual([])
  })
})

describe('telaGuard', () => {
  const req = (perfil: string, empresaId: string | null = 'e1') => ({ user: { id: 'u1', perfil, empresaId: empresaId ?? undefined } }) as never

  it('403 quando a tela nao esta liberada', async () => {
    findUnique.mockResolvedValue({ valor: JSON.stringify({ telas: ['comercial'] }) })
    const r = reply()
    await telaGuard('financeiro')(req('OPERADOR'), r as never)
    expect(r.statusCode).toBe(403)
  })

  it('libera quando a tela esta na lista', async () => {
    findUnique.mockResolvedValue({ valor: JSON.stringify({ telas: ['comercial'] }) })
    const r = reply()
    await telaGuard('comercial')(req('OPERADOR'), r as never)
    expect(r.statusCode).toBe(200)
  })

  it('403 sem empresa selecionada', async () => {
    const r = reply()
    await telaGuard('executiva')(req('ADMIN', null), r as never)
    expect(r.statusCode).toBe(403)
  })

  it('ADMIN acessa metas', async () => {
    const r = reply()
    await telaGuard('metas')(req('ADMIN'), r as never)
    expect(r.statusCode).toBe(200)
  })

  it('usuario comum nunca acessa metas', async () => {
    findUnique.mockResolvedValue({ valor: JSON.stringify({ telas: ['metas'] }) })
    const r = reply()
    await telaGuard('metas')(req('SUPERVISOR'), r as never)
    expect(r.statusCode).toBe(403)
  })
})
