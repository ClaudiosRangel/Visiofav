/**
 * Saneamento e conferência dos dados da NF-e antes de montar o XML — funções PURAS.
 *
 * Evita rejeições por dado de cadastro mal formatado (máscara em CNPJ/CEP/IE/telefone, IE "ISENTO" enviada como
 * número, município sem código IBGE, NCM zerado). Padrões conferidos nas 417 NF-e autorizadas da Wega
 * (set–nov/2026): destinatário com IE → indIEDest 1; sem IE → indIEDest 9 e consumidor final.
 */
import { destinatarioNoExterior, type DadosNFe, type DadosDestinatarioNFe } from './nfe-xml-builder'

const digitos = (v: string | null | undefined) => String(v ?? '').replace(/\D/g, '')

/** IE do destinatário: "ISENTO" vira indIEDest 2 sem a tag IE; vazia vira não contribuinte (9). */
export function normalizarIeDestinatario(ie: string | null | undefined): { ie?: string; indIEDest: 1 | 2 | 9 } {
  const t = String(ie ?? '').trim().toUpperCase()
  if (!t) return { indIEDest: 9 }
  if (t.startsWith('ISENT')) return { indIEDest: 2 }
  const d = t.replace(/[^0-9A-Z]/g, '')
  return d ? { ie: d, indIEDest: 1 } : { indIEDest: 9 }
}

/** Indicador da IE: o informado no cadastro do cliente vence o deduzido da IE (isento/não contribuinte sem tag IE). Puro. */
export function indicadorIeFinal(
  dest: Pick<DadosDestinatarioNFe, 'ie' | 'indIEDest' | 'indIEDestInformado'>,
): { ie?: string; indIEDest: 1 | 2 | 9 } {
  const deduzido = normalizarIeDestinatario(dest.ie)
  if (!dest.indIEDestInformado) return deduzido
  if (dest.indIEDest === 1) return { ie: deduzido.ie, indIEDest: 1 }
  if (dest.indIEDest === 2) return { indIEDest: 2 }
  if (dest.indIEDest === 9) return { ie: deduzido.ie, indIEDest: 9 }
  return deduzido
}

function sanearDest(dest: DadosDestinatarioNFe | undefined): DadosDestinatarioNFe | undefined {
  if (!dest) return dest
  if (destinatarioNoExterior(dest)) {
    return {
      ...dest,
      uf: 'EX',
      cpfCnpj: '',
      ie: undefined,
      indIEDest: 9,
      email: dest.email?.trim() || undefined,
      endereco: dest.endereco ? { ...dest.endereco, uf: 'EX', codigoMunicipio: '9999999', municipio: 'EXTERIOR', cep: '' } : dest.endereco,
    }
  }
  const ie = indicadorIeFinal(dest)
  const end = dest.endereco
  return {
    ...dest,
    cpfCnpj: dest.cpfCnpj ? digitos(dest.cpfCnpj) : dest.cpfCnpj,
    ie: ie.ie,
    indIEDest: ie.indIEDest,
    email: dest.email?.trim() || undefined,
    endereco: end
      ? {
          ...end,
          cep: digitos(end.cep),
          codigoMunicipio: digitos(end.codigoMunicipio),
          uf: String(end.uf ?? '').trim().toUpperCase(),
          telefone: end.telefone ? digitos(end.telefone) || undefined : undefined,
          logradouro: String(end.logradouro ?? '').trim(),
          numero: String(end.numero ?? '').trim() || 'S/N',
          bairro: String(end.bairro ?? '').trim(),
          municipio: String(end.municipio ?? '').trim(),
        }
      : end,
  }
}

/** Nome do destinatário exigido pela SEFAZ em homologação (senão: rejeição 598). */
export const NOME_DEST_HOMOLOGACAO = 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'

function destinatarioDoAmbiente(dest: DadosDestinatarioNFe | undefined, ambiente: unknown): DadosDestinatarioNFe | undefined {
  if (!dest || Number(ambiente) !== 2) return dest
  return { ...dest, razaoSocial: NOME_DEST_HOMOLOGACAO }
}

/**
 * XML da NF-e sem a declaração e sem espaços/quebras entre as tags (a SEFAZ rejeita com 588). Os textos dos
 * campos chegam escapados (sem "<"/">"), então só some o espaço entre tags. Puro.
 */
export function compactarXmlNfe(xml: string): string {
  return xml
    .replace(/^\uFEFF?\s*<\?xml[^>]*\?>\s*/i, '')
    .replace(/>\s+</g, '><')
    .trim()
}

export function sanearDadosNFe(d: DadosNFe): DadosNFe {
  const e = d.emitente
  return {
    ...d,
    emitente: {
      ...e,
      cnpj: digitos(e.cnpj),
      ie: e.ie ? e.ie.replace(/[^0-9A-Za-z]/g, '') || undefined : e.ie,
      endereco: e.endereco
        ? { ...e.endereco, cep: digitos(e.endereco.cep), codigoMunicipio: digitos(e.endereco.codigoMunicipio), telefone: e.endereco.telefone ? digitos(e.endereco.telefone) || undefined : undefined }
        : e.endereco,
    },
    destinatario: destinatarioDoAmbiente(sanearDest(d.destinatario), d.ambiente),
    itens: d.itens.map((i) => ({ ...i, ncm: digitos(i.ncm), cfop: digitos(i.cfop) })),
  }
}

export interface PendenciaNFe {
  campo: string
  mensagem: string
}

/**
 * Pendências de cadastro que a SEFAZ rejeitaria e que o validador geral não cobre (endereço do destinatário,
 * NCM zerado). Retorna lista vazia quando está tudo certo.
 */
export function pendenciasCadastroNFe(d: DadosNFe): PendenciaNFe[] {
  const p: PendenciaNFe[] = []
  const dest = d.destinatario
  if (dest) {
    if (!dest.razaoSocial?.trim()) p.push({ campo: 'destinatario.razaoSocial', mensagem: 'Razão social do cliente em branco' })
    const end = dest.endereco
    if (!end) {
      p.push({ campo: 'destinatario.endereco', mensagem: 'Endereço do cliente não cadastrado' })
    } else if (end.uf !== 'EX') {
      if (!end.logradouro) p.push({ campo: 'destinatario.endereco.logradouro', mensagem: 'Endereço (rua) do cliente em branco' })
      if (!end.bairro) p.push({ campo: 'destinatario.endereco.bairro', mensagem: 'Bairro do cliente em branco' })
      if (!/^\d{7}$/.test(end.codigoMunicipio)) p.push({ campo: 'destinatario.endereco.codigoMunicipio', mensagem: 'Código IBGE do município do cliente ausente ou inválido' })
      if (!end.municipio) p.push({ campo: 'destinatario.endereco.municipio', mensagem: 'Cidade do cliente em branco' })
      if (!/^[A-Z]{2}$/.test(end.uf)) p.push({ campo: 'destinatario.endereco.uf', mensagem: 'UF do cliente ausente ou inválida' })
      if (!/^\d{8}$/.test(end.cep)) p.push({ campo: 'destinatario.endereco.cep', mensagem: 'CEP do cliente deve ter 8 dígitos' })
    }
    if (dest.indIEDest === 1 && !dest.ie) p.push({ campo: 'destinatario.ie', mensagem: 'Cliente contribuinte sem Inscrição Estadual' })
    if (destinatarioNoExterior(dest)) {
      if (!/^\d{4}$/.test(String(dest.endereco?.codigoPais ?? ''))) p.push({ campo: 'destinatario.endereco.codigoPais', mensagem: 'Cliente no exterior sem código do país (tabela Bacen, 4 dígitos)' })
      if (!String(dest.endereco?.pais ?? '').trim()) p.push({ campo: 'destinatario.endereco.pais', mensagem: 'Cliente no exterior sem o nome do país' })
      if (!d.exportacao?.ufSaidaPais || !d.exportacao.localExportacao) {
        p.push({ campo: 'exportacao', mensagem: 'Exportação sem UF e local de embarque (Fiscal → configuração da exportação)' })
      }
    }
  }
  d.itens.forEach((i, idx) => {
    if (/^0{8}$/.test(i.ncm)) p.push({ campo: `itens[${idx}].ncm`, mensagem: `Item ${idx + 1} (${i.codigoProd}): NCM não cadastrado no produto` })
  })
  return p
}
