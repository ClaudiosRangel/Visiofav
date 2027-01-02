/**
 * PDF da Folha da Ordem de Produção. Mesmo visual do Relatório de Pré-cálculo de Orçamento (cabeçalho com linha azul,
 * seções com marcador redondo, quadros arredondados, tabelas com cabeçalho cinza e zebra), com o conteúdo da OP.
 */
import PDFDocument from 'pdfkit'
import type { FolhaOpModelo } from './folha-op.motor'

const AZUL = '#1e3a5f'
const CINZA_TXT = '#4a5568'
const BORDA = '#cbd5e0'
const FUNDO_CAB = '#e8edf3'
const ZEBRA = '#f7f9fb'

type Col = { titulo: string; w: number; align?: 'left' | 'right' | 'center' }

export function renderizarFolhaOp(m: FolhaOpModelo): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 32, bufferPages: true })
      const chunks: Buffer[] = []
      doc.on('data', (c: Buffer) => chunks.push(c))
      doc.on('end', () => resolve(Buffer.concat(chunks)))
      doc.on('error', reject)

      const L = doc.page.margins.left
      const R = doc.page.width - doc.page.margins.right
      const W = R - L
      const FUNDO = doc.page.height - doc.page.margins.bottom - 14

      const espaco = (h: number) => {
        if (doc.y + h > FUNDO) doc.addPage()
      }

      const titulo = (texto: string) => {
        espaco(44)
        doc.y += 8
        const y = doc.y
        doc.circle(L + 5, y + 5, 5).fill(AZUL)
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(AZUL).text(texto, L + 15, y + 0.5)
        doc.x = L
        doc.y = y + 15
      }

      const tabela = (cols: Col[], linhas: string[][]) => {
        const total = cols.reduce((s, c) => s + c.w, 0)
        const xs: number[] = []
        let acc = L
        for (const c of cols) {
          xs.push(acc)
          acc += (c.w / total) * W
        }
        const larg = (i: number) => (cols[i].w / total) * W
        const linha = (valores: string[], cab: boolean, fundo?: string) => {
          doc.font(cab ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.6)
          const alt = Math.max(12, ...valores.map((v, i) => doc.heightOfString(v || ' ', { width: larg(i) - 6 }) + 4))
          espaco(alt + 2)
          const y = doc.y
          if (fundo) doc.rect(L, y, W, alt).fill(fundo)
          doc.fillColor(cab ? '#1a202c' : '#000')
          doc.font(cab ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.6)
          valores.forEach((v, i) => doc.text(v ?? '', xs[i] + 3, y + 2.5, { width: larg(i) - 6, align: cols[i].align ?? 'left' }))
          doc.moveTo(L, y + alt).lineTo(R, y + alt).lineWidth(0.4).strokeColor(BORDA).stroke()
          doc.x = L
          doc.y = y + alt
        }
        linha(cols.map((c) => c.titulo), true, FUNDO_CAB)
        linhas.forEach((l, i) => linha(l, false, i % 2 === 1 ? ZEBRA : undefined))
      }

      // ── Cabeçalho ──
      const y0 = doc.y
      doc.font('Helvetica-Bold').fontSize(12.5).fillColor('#000').text(m.empresa, L, y0, { width: W * 0.58 })
      doc.font('Helvetica-Bold').fontSize(9.5).text('ORDEM DE PRODUÇÃO', L + W * 0.5, y0 + 1, { width: W * 0.5, align: 'right' })
      doc.font('Helvetica-Bold').fontSize(13).fillColor(AZUL).text(`O.P.: ${m.numeroOp}`, L + W * 0.5, y0 + 13, { width: W * 0.5, align: 'right' })
      const y1 = Math.max(doc.y, y0 + 30)
      doc.font('Helvetica').fontSize(7.5).fillColor(CINZA_TXT)
        .text(m.subtitulo, L, y1, { width: W * 0.58, height: 9, ellipsis: true, lineBreak: false })
      doc.text(`${m.emitidoEm} — ${m.via}`, L + W * 0.58, y1, { width: W * 0.42, align: 'right', lineBreak: false })
      doc.y = y1 + 12
      doc.moveTo(L, doc.y).lineTo(R, doc.y).lineWidth(1).strokeColor(AZUL).stroke()
      doc.y += 2

      // ── Informações gerais ──
      titulo('INFORMAÇÕES GERAIS')
      const linhasInfo = Math.max(m.esquerda.length, m.direita.length)
      const hInfo = 10 + linhasInfo * 15
      espaco(hInfo + 4)
      const yi = doc.y
      const wq = (W - 12) / 2
      const desenharInfo = (x: number, pares: Array<{ r: string; v: string }>) => {
        doc.roundedRect(x, yi, wq, hInfo, 5).lineWidth(0.6).strokeColor(BORDA).stroke()
        pares.forEach((p, i) => {
          const y = yi + 7 + i * 15
          doc.font('Helvetica-Bold').fontSize(7.8).fillColor('#000').text(p.r, x + 8, y, { width: 78 })
          doc.font('Helvetica').text(p.v, x + 88, y, { width: wq - 96, height: 10, ellipsis: true })
          if (i < pares.length - 1) doc.moveTo(x + 8, y + 11).lineTo(x + wq - 8, y + 11).lineWidth(0.3).strokeColor(BORDA).stroke()
        })
      }
      desenharInfo(L, m.esquerda)
      desenharInfo(L + wq + 12, m.direita)
      doc.x = L
      doc.y = yi + hInfo + 2

      // ── Programação de entrega ──
      titulo('PROGRAMAÇÃO DE ENTREGA')
      doc.font('Helvetica').fontSize(8).fillColor('#000')
        .text(m.entregas.length ? m.entregas.join('  |  ') : 'A combinar', L + 4, doc.y, { width: W - 8 })
      doc.x = L

      // ── Planos ──
      titulo(m.planosMaterial.length > 1 ? 'PLANOS DE PRODUÇÃO (MÚLTIPLOS PLANOS)' : 'PLANO DE PRODUÇÃO')
      tabela(
        [
          { titulo: 'Plano', w: 10 }, { titulo: 'Material', w: 24 }, { titulo: 'Formato', w: 11, align: 'center' },
          { titulo: 'Quant. (Kg)', w: 10, align: 'right' }, { titulo: 'TR', w: 4, align: 'center' },
          { titulo: 'Form. Corte', w: 11, align: 'center' }, { titulo: 'Form.', w: 5, align: 'center' }, { titulo: 'Aprov.', w: 6, align: 'center' },
        ],
        m.planosMaterial,
      )
      doc.y += 4
      tabela(
        [
          { titulo: 'Plano', w: 10 }, { titulo: 'Formato', w: 11, align: 'center' }, { titulo: 'Mont.', w: 6, align: 'center' },
          { titulo: 'Tiragem', w: 9, align: 'right' }, { titulo: 'Cores', w: 8, align: 'center' }, { titulo: 'Máq. Impr.', w: 20 },
          { titulo: 'Chapa', w: 6, align: 'center' }, { titulo: 'Acabamento', w: 30 },
        ],
        m.planosProducao,
      )

      // Observação digitada de uma seção ("Obs.: ..."), logo abaixo da tabela.
      const obsSecao = (texto: string) => {
        doc.font('Helvetica-Bold').fontSize(8.4).fillColor('#000')
        const h = doc.heightOfString(`Obs.: ${texto}`, { width: W - 12 })
        espaco(h + 4)
        doc.text(`Obs.: ${texto}`, L + 6, doc.y + 2, { width: W - 12 })
        doc.y += 2
        doc.x = L
      }

      // ── Impressão ──
      if (m.impressao.length) {
        titulo('IMPRESSÃO')
        tabela([{ titulo: 'Máquina', w: 70 }, { titulo: 'Fixo', w: 15, align: 'center' }, { titulo: 'Variável', w: 15, align: 'center' }], m.impressao)
      }

      // ── Observações automáticas ──
      titulo('OBSERVAÇÕES PARA IMPRESSÃO')
      for (const o of m.observacoes) {
        doc.font(o.forte ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.4).fillColor('#000')
        const h = doc.heightOfString(`• ${o.texto}`, { width: W - 14 })
        espaco(h + 3)
        doc.text(`• ${o.texto}`, L + 6, doc.y, { width: W - 14 })
        doc.y += 2
      }
      doc.x = L

      // ── Acabamentos ──
      if (m.acabamentos.length) {
        titulo('ACABAMENTOS')
        tabela(
          [{ titulo: 'Acabamento', w: 30 }, { titulo: 'Observação', w: 44 }, { titulo: 'Fixo', w: 13, align: 'center' }, { titulo: 'Variável', w: 13, align: 'center' }],
          m.acabamentos,
        )
      }
      if (m.obsAcabamentos) obsSecao(m.obsAcabamentos)

      if (m.acondicionamento) {
        titulo('ACONDICIONAMENTO')
        doc.font('Helvetica').fontSize(8.4).fillColor('#000').text(m.acondicionamento, L + 6, doc.y, { width: W - 12 })
        doc.x = L
      }

      // ── Materiais ──
      if (m.materiais.length) {
        titulo('MATERIAIS')
        tabela(
          m.materiaisComObs
            ? [{ titulo: 'Material', w: 36 }, { titulo: 'Complemento', w: 14 }, { titulo: 'Observação', w: 28 }, { titulo: 'Quant.', w: 13, align: 'right' }, { titulo: 'Unid.', w: 9, align: 'center' }]
            : [{ titulo: 'Material', w: 52 }, { titulo: 'Complemento', w: 20 }, { titulo: 'Quant.', w: 16, align: 'right' }, { titulo: 'Unid.', w: 12, align: 'center' }],
          m.materiais,
        )
      }
      if (m.obsMateriais) obsSecao(m.obsMateriais)

      // ── Faturamento ──
      if (m.faturamento.length) {
        titulo('OBSERVAÇÕES DE FATURAMENTO')
        for (const f of m.faturamento) {
          doc.font('Helvetica').fontSize(8.2).fillColor('#000')
          espaco(14)
          doc.text(f, L + 6, doc.y, { width: W - 12 })
          doc.y += 1
        }
        doc.x = L
      }

      // ── Rodapé (todas as páginas) ──
      const range = doc.bufferedPageRange()
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i)
        // O rodapé fica dentro da margem inferior: sem zerá-la, o pdfkit abre uma página nova a cada texto.
        doc.page.margins.bottom = 0
        const yr = doc.page.height - 26
        doc.font('Helvetica').fontSize(7).fillColor(CINZA_TXT)
        doc.text(m.rodape.join('   |   '), L, yr, { width: W * 0.78, lineBreak: false })
        doc.text(`O.P. ${m.numeroOp} — Página ${i + 1} de ${range.count}`, L + W * 0.55, yr, { width: W * 0.45, align: 'right', lineBreak: false })
      }
      doc.end()
    } catch (e) {
      reject(e)
    }
  })
}
