/**
 * Dados PÚBLICOS da empresa exibidos em páginas sem login (link de aprovação) e no Portal do
 * Representante: nome, CNPJ (só dígitos, usado pelo front para achar o logo) e contato comercial.
 * Funções PURAS. Nunca incluir dados sensíveis (certificado, e-mail fiscal, etc.).
 */
export interface EmpresaPublica {
  nome: string
  /** Só dígitos. O front procura /logos/<cnpj>.png. */
  cnpj: string
  /** Só dígitos (com DDI 55 quando faltar), para wa.me. null quando ausente/curto demais. */
  whatsapp: string | null
  telefone: string | null
  email: string | null
}

export function soDigitos(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

/** Telefone brasileiro -> dígitos com DDI 55. 10 ou 11 dígitos viram 55+número; outro formato -> null. */
export function telefoneParaWhatsapp(v: string | null | undefined): string | null {
  const d = soDigitos(v)
  if (d.length === 10 || d.length === 11) return `55${d}`
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) return d
  return null
}

export function montarEmpresaPublica(e: {
  razaoSocial: string
  nomeFantasia?: string | null
  cnpj: string
  telefone?: string | null
  email?: string | null
}): EmpresaPublica {
  const email = (e.email ?? '').trim()
  return {
    nome: (e.nomeFantasia ?? '').trim() || e.razaoSocial,
    cnpj: soDigitos(e.cnpj),
    whatsapp: telefoneParaWhatsapp(e.telefone),
    telefone: (e.telefone ?? '').trim() || null,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
  }
}
