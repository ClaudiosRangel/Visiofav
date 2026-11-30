/**
 * Diagnóstico do cadastro para emissão de NF-e — regras PURAS. Mesmas regras que a emissão usa para barrar
 * a transmissão (nfe-saneamento) mais as que a SEFAZ costuma rejeitar.
 */
import { validarCNPJ, validarCPF } from '../emissor-dfe/nfe/nfe-validador'

const dig = (v: unknown) => String(v ?? '').replace(/\D/g, '')

export interface ClienteDiag {
  id: string
  razaoSocial: string
  cpfCnpj: string
  inscEstadual: string | null
  logradouro: string | null
  numero: string | null
  bairro: string | null
  cidade: string | null
  codigoMunicipio: string | null
  uf: string | null
  cep: string | null
  email: string | null
}

export interface ProdutoDiag {
  id: string
  codigo: string
  nome: string
  ncm: string | null
  cfopEstadual: string | null
  cfopInterest: string | null
  unidade: string | null
}

/** Problemas que IMPEDEM a emissão (a nota é barrada ou rejeitada). */
export function problemasCliente(c: ClienteDiag): string[] {
  const p: string[] = []
  const doc = dig(c.cpfCnpj)
  if (doc.length === 14) {
    if (!validarCNPJ(doc)) p.push('CNPJ inválido')
  } else if (doc.length === 11) {
    if (!validarCPF(doc)) p.push('CPF inválido')
  } else {
    p.push('CPF/CNPJ com tamanho errado')
  }
  if (!c.razaoSocial?.trim()) p.push('Razão social em branco')
  if (!c.logradouro?.trim()) p.push('Endereço em branco')
  if (!c.bairro?.trim()) p.push('Bairro em branco')
  if (!c.cidade?.trim()) p.push('Cidade em branco')
  if (!/^[A-Za-z]{2}$/.test(String(c.uf ?? '').trim())) p.push('UF ausente')
  if (dig(c.cep).length !== 8) p.push('CEP inválido')
  if (!/^\d{7}$/.test(dig(c.codigoMunicipio))) p.push('Código IBGE do município ausente')
  return p
}

/** Avisos (não barram, mas a nota sai diferente do esperado). */
export function avisosCliente(c: ClienteDiag): string[] {
  const a: string[] = []
  const doc = dig(c.cpfCnpj)
  if (doc.length === 14 && !String(c.inscEstadual ?? '').trim()) a.push('PJ sem Inscrição Estadual (sai como não contribuinte)')
  if (!c.numero?.trim()) a.push('Número em branco (sai S/N)')
  if (!c.email?.trim()) a.push('Sem e-mail (o XML não é enviado ao cliente)')
  return a
}

export function problemasProduto(p: ProdutoDiag): string[] {
  const r: string[] = []
  const ncm = dig(p.ncm)
  if (ncm.length !== 8 || /^0{8}$/.test(ncm)) r.push('NCM ausente ou inválido')
  if (!String(p.unidade ?? '').trim()) r.push('Unidade em branco')
  return r
}

export function avisosProduto(p: ProdutoDiag): string[] {
  const a: string[] = []
  if (!/^\d{4}$/.test(dig(p.cfopEstadual))) a.push('Sem CFOP estadual (usa 5102)')
  if (!/^\d{4}$/.test(dig(p.cfopInterest))) a.push('Sem CFOP interestadual (usa 6102)')
  return a
}
