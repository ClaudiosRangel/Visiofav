/**
 * Renderiza a proposta editada (lista de blocos) em PDF A4 com pdfkit.
 * Só desenha; os valores da tabela vêm prontos do snapshot travado.
 */
import PDFDocument from 'pdfkit'
import type { BlocoProposta, TabelaBloco } from './proposta-editada.types'

const LEFT = 50
const FONTE = 10

type Doc = PDFKit.PDFDocument

/** Garante espaço mínimo na página; senão abre uma nova. */
function garantirEspaco(doc: Doc, minimo: number) {
  if (doc.y + minimo > doc.page.height - 50) doc.addPage()
}

/** Escreve texto multilinha com **negrito** inline. Linha vazia vira espaço em branco. */
function escreverRico(doc: Doc, texto: string, x: number, largura: number, align: 'left' | 'right' = 'left', tamanho = FONTE) {
  doc.fontSize(tamanho)
  for (const linha of texto.split('\n')) {
    const partes = linha.split('**').map((t, i) => ({ t, negrito: i % 2 === 1 })).filter((p) => p.t !== '')
    if (partes.length === 0) {
      doc.font('Helvetica').text(' ', x, doc.y, { width: largura })
      continue
    }
    partes.forEach((p, k) => {
      doc.font(p.negrito ? 'Helvetica-Bold' : 'Helvetica')
      const ultimo = k === partes.length - 1
      if (k === 0) doc.text(p.t, x, doc.y, { width: largura, align, continued: !ultimo })
      else doc.text(p.t, { width: largura, align, continued: !ultimo })
    })
  }
}

/** Altura estimada de um texto rico (sem marcadores) para posicionar colunas lado a lado. */
function alturaRica(doc: Doc, texto: string, largura: number, tamanho = FONTE): number {
  doc.fontSize(tamanho).font('Helvetica')
  return texto.split('\n').reduce((s, l) => s + doc.heightOfString(l.replace(/\*\*/g, '') || ' ', { width: largura }), 0)
}

function desenharLogo(doc: Doc, logo: Buffer | null) {
  if (!logo) return
  try {
    const img = (doc as unknown as { openImage: (b: Buffer) => { width: number; height: number } }).openImage(logo)
    const escala = Math.min(130 / img.width, 70 / img.height)
    const w = img.width * escala
    const h = img.height * escala
    doc.image(logo, (doc.page.width - w) / 2, doc.y, { width: w })
    doc.y += h + 12
  } catch { /* logo inválido: ignora */ }
}

function desenharTabela(doc: Doc, t: TabelaBloco, pageWidth: number) {
  const n = t.colunas.length
  const larguras = n === 4
    ? [70, pageWidth - 70 - 70 - 90, 70, 90]
    : Array.from({ length: n }, () => pageWidth / n)
  const xs = larguras.map((_, i) => LEFT + larguras.slice(0, i).reduce((s, w) => s + w, 0))
  const cabecalho = () => {
    const y = doc.y
    doc.fontSize(FONTE).font('Helvetica-Bold')
    t.colunas.forEach((c, i) => doc.text(c, xs[i], y, { width: larguras[i] - 4 }))
    doc.moveTo(LEFT, y + 15).lineTo(LEFT + pageWidth, y + 15).stroke()
    doc.y = y + 20
  }
  garantirEspaco(doc, 60)
  cabecalho()
  doc.font('Helvetica')
  for (const linha of t.linhas) {
    const alturas = linha.map((c, i) => doc.heightOfString(c || ' ', { width: larguras[i] - 4 }))
    const h = Math.max(14, ...alturas)
    if (doc.y + h > doc.page.height - 60) { doc.addPage(); cabecalho(); doc.font('Helvetica') }
    const y = doc.y
    linha.forEach((c, i) => doc.text(c, xs[i], y, { width: larguras[i] - 4 }))
    doc.y = y + h + 4
  }
  doc.moveDown(0.5)
}

export async function renderizarBlocosPdf(blocos: BlocoProposta[], logo: Buffer | null): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 50 })
      const chunks: Buffer[] = []
      doc.on('data', (c: Buffer) => chunks.push(c))
      doc.on('end', () => resolve(Buffer.concat(chunks)))
      doc.on('error', reject)
      const pageWidth = doc.page.width - 100
      const direita = doc.page.width - 50

      for (const b of blocos) {
        if (!b.visivel) continue
        garantirEspaco(doc, 40)
        switch (b.tipo) {
          case 'LOGO':
            desenharLogo(doc, logo)
            break
          case 'CABECALHO': {
            const y = doc.y
            const esq = b.texto ?? ''
            const dir = b.textoDireita ?? ''
            escreverRico(doc, esq, LEFT, 320)
            const yEsq = doc.y
            doc.y = y
            if (dir) escreverRico(doc, dir, 360, direita - 360, 'right')
            doc.y = Math.max(yEsq, doc.y, y + alturaRica(doc, dir, direita - 360)) + 10
            break
          }
          case 'TEXTO': {
            if (b.titulo) doc.fontSize(FONTE).font('Helvetica-Bold').text(b.titulo, LEFT, doc.y, { width: pageWidth })
            if (b.texto) escreverRico(doc, b.texto, LEFT, pageWidth)
            doc.moveDown(0.8)
            break
          }
          case 'CAMPOS': {
            if (b.titulo) doc.fontSize(FONTE).font('Helvetica-Bold').text(b.titulo, LEFT, doc.y, { width: pageWidth })
            for (const c of b.campos ?? []) {
              doc.fontSize(FONTE).font('Helvetica')
              const h = Math.max(doc.heightOfString(c.valor || ' ', { width: pageWidth - 125 }), 12)
              garantirEspaco(doc, h + 4)
              const y = doc.y
              doc.font('Helvetica-Bold').text(c.rotulo, LEFT, y, { width: 120 })
              doc.font('Helvetica').text(c.valor, LEFT + 125, y, { width: pageWidth - 125 })
              doc.y = y + h + 2
            }
            doc.moveDown(0.8)
            break
          }
          case 'TABELA_VALORES':
            if (b.tabela) desenharTabela(doc, b.tabela, pageWidth)
            doc.moveDown(0.5)
            break
          case 'ASSINATURA': {
            garantirEspaco(doc, 70)
            doc.moveDown(2)
            doc.moveTo(LEFT, doc.y).lineTo(LEFT + 300, doc.y).stroke()
            doc.moveDown(0.3)
            doc.fontSize(FONTE).font('Helvetica').text(b.titulo || 'Assinatura', LEFT, doc.y, { width: pageWidth })
            doc.moveDown(1)
            break
          }
        }
      }
      doc.end()
    } catch (e) {
      reject(e)
    }
  })
}
