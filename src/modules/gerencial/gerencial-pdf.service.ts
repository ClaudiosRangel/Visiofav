import PDFDocument from 'pdfkit'
import { prisma } from '../../lib/prisma'
import { resolverLogoBuffer } from '../orcamento-grafico/template-visual/logo-buffer'

/**
 * PDF generico das telas do Gerencial (spec gerencial-executivo, R2/R12).
 * Logo no topo: tenta o logo cadastrado na Empresa; senao o arquivo publico /logos/<cnpj>.png do front
 * (o mesmo usado no Portal do Representante); senao o nome da empresa em texto.
 */
export interface SecaoPdf {
  titulo: string
  colunas: string[]
  linhas: string[][]
}

export interface DadosPdf {
  titulo: string
  periodo: string
  kpis?: Array<{ rotulo: string; valor: string }>
  secoes: SecaoPdf[]
  avisos?: string[]
}

const COR_PRIMARIA = '#0D9488'
const COR_TEXTO = '#1F2937'
const COR_SUAVE = '#6B7280'

async function carregarLogo(empresa: { cnpj: string; logo: string | null }): Promise<Buffer | null> {
  const doBanco = await resolverLogoBuffer(empresa.logo)
  if (doBanco && doBanco.length > 0) return doBanco
  const digitos = (empresa.cnpj ?? '').replace(/\D/g, '')
  if (!digitos) return null
  const base = (process.env.PUBLIC_WEB_URL || 'https://visiofav-front-wofr.vercel.app').replace(/\/+$/, '')
  return resolverLogoBuffer(`${base}/logos/${digitos}.png`)
}

function cortar(texto: string, max: number): string {
  return texto.length > max ? `${texto.slice(0, Math.max(0, max - 1))}…` : texto
}

export async function gerarGerencialPdf(empresaId: string, dados: DadosPdf): Promise<Buffer> {
  const empresa = await prisma.empresa.findUnique({
    where: { id: empresaId },
    select: { razaoSocial: true, nomeFantasia: true, cnpj: true, logo: true },
  })
  const nome = empresa?.nomeFantasia || empresa?.razaoSocial || 'Empresa'
  const logo = empresa ? await carregarLogo(empresa) : null

  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true })
  const partes: Buffer[] = []
  doc.on('data', (c: Buffer) => partes.push(c))
  const fim = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(partes))))

  const largura = doc.page.width - 80

  // Cabecalho: logo (ou nome) + titulo.
  let logoDesenhado = false
  if (logo) {
    try {
      doc.image(logo, 40, 36, { fit: [140, 46] })
      logoDesenhado = true
    } catch {
      logoDesenhado = false
    }
  }
  if (!logoDesenhado) doc.font('Helvetica-Bold').fontSize(16).fillColor(COR_PRIMARIA).text(nome, 40, 44, { width: 240 })
  doc.font('Helvetica-Bold').fontSize(15).fillColor(COR_TEXTO).text(`Gerencial · ${dados.titulo}`, 200, 40, { width: largura - 160, align: 'right' })
  doc.font('Helvetica').fontSize(9).fillColor(COR_SUAVE).text(`${nome} · ${dados.periodo}`, 200, 60, { width: largura - 160, align: 'right' })
  doc.moveTo(40, 90).lineTo(40 + largura, 90).strokeColor(COR_PRIMARIA).lineWidth(1.5).stroke()
  doc.y = 100

  if (dados.kpis && dados.kpis.length > 0) {
    const porLinha = 4
    const w = largura / porLinha
    let x = 40
    let y = doc.y
    dados.kpis.forEach((k, i) => {
      if (i > 0 && i % porLinha === 0) {
        y += 44
        x = 40
      }
      doc.roundedRect(x + 2, y, w - 6, 38, 4).fillColor('#F3F4F6').fill()
      doc.font('Helvetica').fontSize(7.5).fillColor(COR_SUAVE).text(cortar(k.rotulo, 30), x + 8, y + 5, { width: w - 18 })
      doc.font('Helvetica-Bold').fontSize(12).fillColor(COR_TEXTO).text(cortar(k.valor, 20), x + 8, y + 18, { width: w - 18 })
      x += w
    })
    doc.y = y + 50
  }

  for (const secao of dados.secoes) {
    if (doc.y > doc.page.height - 120) doc.addPage()
    doc.moveDown(0.4)
    doc.font('Helvetica-Bold').fontSize(11).fillColor(COR_PRIMARIA).text(secao.titulo, 40, doc.y)
    doc.moveDown(0.3)
    if (secao.linhas.length === 0) {
      doc.font('Helvetica-Oblique').fontSize(9).fillColor(COR_SUAVE).text('Sem dados no período.', 40)
      continue
    }
    const colW = largura / secao.colunas.length
    const desenharCabecalho = () => {
      const y = doc.y
      doc.rect(40, y, largura, 16).fillColor(COR_PRIMARIA).fill()
      secao.colunas.forEach((c, i) => {
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF').text(cortar(c, 24), 44 + i * colW, y + 4, { width: colW - 8, lineBreak: false })
      })
      doc.y = y + 18
    }
    desenharCabecalho()
    secao.linhas.forEach((linha, idx) => {
      if (doc.y > doc.page.height - 70) {
        doc.addPage()
        desenharCabecalho()
      }
      const y = doc.y
      if (idx % 2 === 0) doc.rect(40, y - 1, largura, 14).fillColor('#F9FAFB').fill()
      linha.forEach((cel, i) => {
        doc.font('Helvetica').fontSize(8).fillColor(COR_TEXTO).text(cortar(cel, Math.floor(colW / 4.2)), 44 + i * colW, y + 2, { width: colW - 8, lineBreak: false })
      })
      doc.y = y + 14
    })
  }

  if (dados.avisos?.length) {
    doc.moveDown(0.8)
    for (const a of dados.avisos) {
      doc.font('Helvetica-Oblique').fontSize(8).fillColor(COR_SUAVE).text(a, 40, doc.y, { width: largura })
    }
  }

  // Rodape com numeracao.
  const total = doc.bufferedPageRange().count
  for (let i = 0; i < total; i++) {
    doc.switchToPage(i)
    doc.font('Helvetica').fontSize(7.5).fillColor(COR_SUAVE).text(
      `${nome} · Vizor ERP · gerado em ${new Date().toLocaleString('pt-BR')} · página ${i + 1} de ${total}`,
      40, doc.page.height - 30, { width: largura, align: 'center', lineBreak: false },
    )
  }
  doc.end()
  return fim
}

export function fmtMoeda(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

export function fmtPerc(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return `${v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`
}
