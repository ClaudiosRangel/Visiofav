/**
 * Leitura do documento "Número de Facas - Corte Vinco" (.docx) — funções puras.
 *
 * Um .docx é um zip: lê só `word/document.xml` com zlib (sem dependência nova) e extrai uma faca por
 * parágrafo. Formatos reconhecidos (traço comum ou travessão, "Matriz:" com dois-pontos aceito):
 *   "Matriz 1700B – Euroderm Argan"           → MATRIZ (ou SACOLA dentro da seção "MATRIZ DE SACOLAS")
 *   "Faca de Prova – M0034P – Cory Bala"      → PROVA
 *   "Faca Piloto – M179P – Cartucho ..."      → PILOTO ("Faca Pilo" também, erro de digitação do documento)
 * Títulos de seção ("MATRIZ DE SACOLAS", "MATRIZ DE PROVA") mudam o contexto e não viram faca.
 */
import { inflateRawSync } from 'node:zlib'

export type TipoMatriz = 'MATRIZ' | 'SACOLA' | 'PROVA' | 'PILOTO'
export interface FacaLida { tipo: TipoMatriz; codigo: string; descricao: string | null }

/** Extrai um arquivo de dentro de um zip pelo diretório central (deflate ou sem compressão). */
export function lerArquivoDoZip(zip: Buffer, nome: string): Buffer | null {
  // Fim do diretório central: assinatura 0x06054b50 nos últimos ~64 KB.
  let fim = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { fim = i; break }
  }
  if (fim < 0) return null
  const total = zip.readUInt16LE(fim + 10)
  let p = zip.readUInt32LE(fim + 16)
  for (let n = 0; n < total && p + 46 <= zip.length; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) return null
    const metodo = zip.readUInt16LE(p + 10)
    const tamComprimido = zip.readUInt32LE(p + 20)
    const lenNome = zip.readUInt16LE(p + 28)
    const lenExtra = zip.readUInt16LE(p + 30)
    const lenComent = zip.readUInt16LE(p + 32)
    const offLocal = zip.readUInt32LE(p + 42)
    const nomeEntrada = zip.subarray(p + 46, p + 46 + lenNome).toString('utf8')
    if (nomeEntrada === nome) {
      const ini = offLocal + 30 + zip.readUInt16LE(offLocal + 26) + zip.readUInt16LE(offLocal + 28)
      const dados = zip.subarray(ini, ini + tamComprimido)
      if (metodo === 0) return Buffer.from(dados)
      if (metodo === 8) return inflateRawSync(dados)
      return null
    }
    p += 46 + lenNome + lenExtra + lenComent
  }
  return null
}

const ENTIDADES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" }

/** Texto de cada parágrafo do document.xml, já sem marcação e com espaços normalizados. */
export function paragrafosDoXml(xml: string): string[] {
  const out: string[] = []
  for (const m of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const texto = [...m[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join('')
    const limpo = texto.replace(/&(amp|lt|gt|quot|apos);/g, (e) => ENTIDADES[e]).replace(/\s+/g, ' ').trim()
    if (limpo) out.push(limpo)
  }
  return out
}

const RE_FACA = /^(Matriz|Faca\s+Pilo(?:to)?|Faca\s+de\s+Prova)\s*:?\s*[–—-]?\s*([A-Za-z]?\d+[A-Za-z]*)\s*(?:[–—-]\s*(.*))?$/i

/**
 * Próximo código de um tipo, seguindo o padrão já usado nele: prefixo + número + sufixo
 * (ex.: matriz 2583B → 2584B; prova M0103P → M0104P). Usa o padrão do maior número encontrado e
 * mantém a largura com zeros à esquerda. Sem códigos, usa o padrão inicial do tipo.
 */
export function proximoCodigoMatriz(tipo: TipoMatriz, codigos: string[]): string {
  let melhor: { pre: string; num: bigint; largura: number; suf: string } | null = null
  for (const c of codigos) {
    const m = (c ?? '').trim().toUpperCase().match(/^([A-Z]*)(\d+)([A-Z]*)$/)
    if (!m) continue
    const num = BigInt(m[2])
    if (!melhor || num > melhor.num) melhor = { pre: m[1], num, largura: m[2].length, suf: m[3] }
  }
  if (!melhor) return ({ MATRIZ: '1B', SACOLA: '1', PROVA: 'M0001P', PILOTO: 'M001P' } as const)[tipo]
  const prox = (melhor.num + 1n).toString().padStart(melhor.largura, '0')
  return `${melhor.pre}${prox}${melhor.suf}`
}

/** Converte os parágrafos em facas. Repetido (mesmo tipo + código) fica com a primeira ocorrência. */
export function extrairFacas(paragrafos: string[]): FacaLida[] {
  let secaoSacola = false
  const vistos = new Set<string>()
  const out: FacaLida[] = []
  for (const p of paragrafos) {
    if (/^MATRIZ\s+DE\s+SACOLAS?$/i.test(p)) { secaoSacola = true; continue }
    if (/^MATRIZ\s+DE\s+PROVA$/i.test(p)) { secaoSacola = false; continue }
    const m = p.match(RE_FACA)
    if (!m) continue
    const rot = m[1].toLowerCase()
    const tipo: TipoMatriz = rot.startsWith('faca de') ? 'PROVA' : rot.startsWith('faca') ? 'PILOTO' : secaoSacola ? 'SACOLA' : 'MATRIZ'
    const codigo = m[2].toUpperCase().slice(0, 20)
    const chave = `${tipo}|${codigo}`
    if (vistos.has(chave)) continue
    vistos.add(chave)
    const descricao = (m[3] ?? '').trim().slice(0, 300) || null
    out.push({ tipo, codigo, descricao })
  }
  return out
}

/** Lê o .docx inteiro e devolve as facas. Lança se não for um .docx válido. */
export function lerFacasDoDocx(docx: Buffer): FacaLida[] {
  const xml = lerArquivoDoZip(docx, 'word/document.xml')
  if (!xml) throw new Error('Arquivo não é um .docx válido (word/document.xml não encontrado).')
  return extrairFacas(paragrafosDoXml(xml.toString('utf8')))
}
