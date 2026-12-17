import PDFDocument from 'pdfkit'
import {
  consolidarSecoes,
  type RelatorioOrcamento,
  type RelatorioSecaoLinha,
} from './orcamento-grafico-relatorio.service'

/**
 * PDF do pré-cálculo do orçamento gráfico, no layout do sistema de referência da Wega:
 * cabeçalho → tabela de planos (cores, formato, repetição, corte, aproveitamento, tiragem, máquina,
 * produção/hora, quebra e apara) → seções com todos os planos juntos (Suporte, Matriz, Tinta,
 * Mat.Acabamento, Impressão, Acabamento) → quadro de Custo de Produção, Prazos, Comissões e Custos de
 * Venda → margens por tiragem. Um relatório por item do orçamento, cada um em página nova.
 */
export function gerarRelatorioPdf(entrada: RelatorioOrcamento | RelatorioOrcamento[]): Promise<Buffer> {
  const relatorios = Array.isArray(entrada) ? entrada : [entrada]
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 28 })
      const chunks: Buffer[] = []
      doc.on('data', (c: Buffer) => chunks.push(c))
      doc.on('end', () => resolve(Buffer.concat(chunks)))

      const L = doc.page.margins.left
      const R = doc.page.width - doc.page.margins.right
      const W = R - L
      const FUNDO = doc.page.height - doc.page.margins.bottom

      const money = (v: number | undefined | null) =>
        v == null ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      const num = (v: number | undefined | null, dec = 2) =>
        v == null ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec })
      const int = (v: number | undefined | null) => (v == null ? '' : Math.round(Number(v)).toLocaleString('pt-BR'))
      const hhmm = (v: number | undefined | null) => {
        if (v == null) return ''
        const min = Math.round(Number(v) * 60)
        return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
      }
      const quantidade = (l: RelatorioSecaoLinha, v: number | undefined) =>
        l.unidade === 'H' ? hhmm(v) : num(v, l.unidade === 'KG' ? 2 : 0)

      /** Garante espaço; senão abre página nova. */
      const espaco = (h: number) => {
        if (doc.y + h > FUNDO) doc.addPage()
      }

      /** Linha de células alinhadas (x relativo em fração de W). */
      type Col = { x: number; w: number; align?: 'left' | 'right' | 'center' }
      const celulas = (cols: Col[], valores: string[], opts: { bold?: boolean; size?: number; cor?: string } = {}) => {
        const y = doc.y
        doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size ?? 7.5).fillColor(opts.cor ?? '#000')
        let alt = 0
        cols.forEach((c, i) => {
          const txt = valores[i] ?? ''
          const w = c.w * W - 2
          doc.text(txt, L + c.x * W, y, { width: w, align: c.align ?? 'left', lineBreak: true })
          alt = Math.max(alt, doc.heightOfString(txt || ' ', { width: w }))
        })
        doc.x = L
        doc.y = y + alt + 1.5
      }
      const traco = (cor = '#999') => {
        doc.moveTo(L, doc.y).lineTo(R, doc.y).lineWidth(0.5).strokeColor(cor).stroke()
        doc.y += 1.5
      }

      const desenhar = (rel: RelatorioOrcamento) => {
        const cab = rel.cabecalho

        // ── Cabeçalho ──
        const y0 = doc.y
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#000').text(cab.empresa || 'Orçamento Gráfico', L, y0, { width: W * 0.65 })
        doc.font('Helvetica').fontSize(8).text(cab.data, L, y0, { width: W, align: 'right' })
        doc.y = Math.max(doc.y, y0 + 13)
        const y1 = doc.y
        doc.font('Helvetica').fontSize(7.5).fillColor('#444').text('Vizor ERP - Pré-cálculo', L, y1)
        doc.font('Helvetica-Bold').fillColor('#000')
          .text(`Orçamento nº ${cab.numero ?? ''}${cab.serie ? `   Série ${cab.serie}` : ''}`, L, y1, { width: W, align: 'right' })
        doc.y = y1 + 11
        traco('#000')
        const campo = (rotulo: string, valor?: string | number | null) => {
          if (valor == null || valor === '') return
          const y = doc.y
          doc.font('Helvetica-Bold').fontSize(8).fillColor('#000').text(`${rotulo}:`, L, y, { width: 80 })
          doc.font('Helvetica').text(String(valor), L + 82, y, { width: W - 82 })
          doc.x = L
        }
        campo('Cliente', cab.cliente)
        campo('Formato Final', cab.formatoFinal)
        campo('Produto', cab.produto)
        campo('Descrição', cab.descricao)
        campo('Código Acabado', cab.codigoAcabado)
        campo('Quantidade', `${int(cab.quantidade)}${cab.excedente ? `   Excedente: ${int(cab.excedente)}` : ''}`)
        campo(
          'Progr. Entrega',
          cab.programacaoEntrega && cab.programacaoEntrega.length > 0
            ? cab.programacaoEntrega.map((p) => `${int(p.quantidade)} em ${p.data}`).join(' | ')
            : 'a combinar',
        )
        if (cab.numeroOpVinculada != null) campo('OP vinculada', String(cab.numeroOpVinculada))
        doc.y += 3

        // ── Tabela de planos ──
        const cp: Col[] = [
          { x: 0, w: 0.13 }, { x: 0.13, w: 0.06, align: 'center' }, { x: 0.19, w: 0.09, align: 'center' },
          { x: 0.28, w: 0.05, align: 'center' }, { x: 0.33, w: 0.03, align: 'center' }, { x: 0.36, w: 0.09, align: 'center' },
          { x: 0.45, w: 0.05, align: 'right' }, { x: 0.5, w: 0.08, align: 'right' }, { x: 0.59, w: 0.19 },
          { x: 0.78, w: 0.07, align: 'right' }, { x: 0.85, w: 0.075, align: 'right' }, { x: 0.925, w: 0.075, align: 'right' },
        ]
        espaco(30)
        traco()
        celulas(cp, ['Planos', 'Cores', 'Formato', 'Repet.', 'TR', 'Corte', 'Aprov.', 'Tiragem', 'Impr.', 'Prod/H', 'Quebra%', 'Apara%'], { bold: true })
        traco()
        for (const p of rel.planos) {
          espaco(12)
          celulas(cp, [
            p.nome, p.cores ?? '', p.formato ?? '', p.repeticao ?? '', p.tr ? 'S' : 'N', p.corte ?? '',
            p.aprovacao ?? '', int(p.tiragem), p.maquina ?? '', int(p.producaoHora), num(p.quebraPerc), num(p.aparaPerc),
          ])
          if (p.trocaSuporte) celulas([{ x: 0, w: 1 }], [p.trocaSuporte], { cor: '#c05621', size: 7 })
        }
        traco()

        // ── Seções (todos os planos juntos) ──
        const secoes = consolidarSecoes(rel.planos)
        const cs: Col[] = [
          { x: 0, w: 0.34 }, { x: 0.34, w: 0.1, align: 'center' }, { x: 0.44, w: 0.08, align: 'right' },
          { x: 0.52, w: 0.09, align: 'right' }, { x: 0.61, w: 0.05, align: 'center' }, { x: 0.66, w: 0.08, align: 'right' },
          { x: 0.74, w: 0.09, align: 'right' }, { x: 0.83, w: 0.07, align: 'right' }, { x: 0.9, w: 0.1, align: 'right' },
        ]
        const c6: Col[] = [
          { x: 0, w: 0.52 }, { x: 0.61, w: 0.05, align: 'center' }, { x: 0.66, w: 0.08, align: 'right' },
          { x: 0.74, w: 0.09, align: 'right' }, { x: 0.83, w: 0.07, align: 'right' }, { x: 0.9, w: 0.1, align: 'right' },
        ]
        const aviso = (l: RelatorioSecaoLinha) => {
          if (l.aviso) celulas([{ x: 0, w: 1 }], [l.aviso], { cor: '#b45309', size: 6.5 })
        }
        if (secoes.suporte.length) {
          espaco(30)
          celulas(cs, ['SUPORTE', 'FORMATO', 'FOLHAS', 'QUANT', 'UNID.', 'FIXO', 'VARIÁVEL', 'UNITÁRIO', 'SUBTOTAL'], { bold: true })
          for (const l of secoes.suporte) {
            espaco(12)
            const quant = (l.fixo ?? 0) + (l.variavel ?? 0)
            celulas(cs, [l.item, l.formato ?? '', int(l.folhas), num(quant), l.unidade ?? '', num(l.fixo), num(l.variavel), num(l.unitario), money(l.subtotal)])
            aviso(l)
          }
        }
        const secao = (titulo: string, linhas: RelatorioSecaoLinha[]) => {
          if (!linhas.length) return
          espaco(24)
          celulas(c6, [titulo, '', '', '', '', ''], { bold: true })
          for (const l of linhas) {
            espaco(12)
            celulas(c6, [l.item, l.unidade ?? '', quantidade(l, l.fixo), quantidade(l, l.variavel), num(l.unitario), money(l.subtotal)])
            aviso(l)
          }
        }
        secao('MATRIZ IMPRESSÃO', secoes.matrizImpressao)
        secao('TINTA', secoes.tinta)
        secao('MAT.ACABAMENTO', secoes.matAcabamento)
        secao('IMPRESSÃO', secoes.impressao)
        secao('ACABAMENTO', secoes.acabamento)

        if (rel.acabamentosInformativos?.length) {
          espaco(20)
          celulas([{ x: 0, w: 1 }], ['RESTRIÇÕES / MATERIAIS DO ACABAMENTO'], { bold: true })
          for (const i of rel.acabamentosInformativos) celulas([{ x: 0, w: 1 }], [`• ${i.texto}`])
        }

        // ── Quadro: Custo de Produção | Prazos | Comissões | Custos de Venda ──
        const c = rel.custoProducao
        const cev = rel.cev
        const pz = rel.prazos ?? {}
        const blocos: Array<{ titulo: string; linhas: Array<[string, string]> }> = [
          {
            titulo: 'CUSTO DE PRODUÇÃO',
            linhas: [
              ['Mat.Dir.', money(c.materialDireto)],
              ['C.Transf.', money(c.custoTransformacao)],
              ['Servex', money(c.servicoExterno)],
              ['C.PROD.', money(c.custoProducao)],
              ['Cr.ICMS', money(c.creditoIcms ?? 0)],
              ['Cr.IPI', money(c.creditoIpi ?? 0)],
              ['Cr.PIS/COFINS', money(c.creditoPisCofins ?? 0)],
              ['Taxas Prod.', money(c.taxasProducao ?? 0)],
              [`Encargo Fin.${c.encargoFinanceiroPerc != null ? ` (${num(c.encargoFinanceiroPerc)}%)` : ''}`, money(c.encargoFinanceiro)],
              ['TOTAL', money(c.total)],
            ],
          },
          {
            titulo: 'Prazos (dias)',
            linhas: [
              ['Produção', String(pz.producaoDias ?? 0)],
              ['Armazenamento', String(pz.armazenagemDias ?? 0)],
              ['Pagamento', String(pz.pagamentoDias ?? 0)],
              ['Financiamento', String(pz.financiamentoDias ?? 0)],
              ['TOTAL', String(pz.totalDias ?? (pz.producaoDias ?? 0) + (pz.armazenagemDias ?? 0) + (pz.pagamentoDias ?? 0) + (pz.financiamentoDias ?? 0))],
            ],
          },
          {
            titulo: 'Comissões',
            linhas: (rel.comissoes ?? []).length
              ? (rel.comissoes ?? []).map((v, i) => [`Vend.${i + 1} - ${v.vendedor}`, `${num(v.percentual)}%`] as [string, string])
              : [['—', '']],
          },
          {
            titulo: 'Custos de Venda (%)',
            linhas: [
              ...(cev.icms != null ? [['ICMS', num(cev.icms)] as [string, string]] : []),
              ...(cev.impostos != null ? [['Impostos', num(cev.impostos)] as [string, string]] : []),
              ['Juros', num(cev.juros ?? 0)],
              ...(cev.pisCofins != null ? [['Pis / Cofins', num(cev.pisCofins)] as [string, string]] : []),
              ['Comissões', num(cev.comissoes ?? 0)],
              ...(cev.despAdm ? [['Desp. Adm.', num(cev.despAdm)] as [string, string]] : []),
              ['TOTAL CEV', num(cev.totalPerc)],
              ...(cev.impostoIpi != null ? [['Imposto IPI', num(cev.impostoIpi)] as [string, string]] : []),
            ],
          },
        ]
        const alturaQuadro = 12 + Math.max(...blocos.map((b) => b.linhas.length)) * 10
        espaco(alturaQuadro + 8)
        doc.y += 4
        traco('#000')
        const yq = doc.y
        const larguras = [0.3, 0.2, 0.28, 0.22]
        let xq = L
        blocos.forEach((b, i) => {
          const w = larguras[i] * W
          doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#000').text(b.titulo, xq + 2, yq, { width: w - 4 })
          let yl = yq + 11
          for (const [rot, val] of b.linhas) {
            const forte = /^(C\.PROD\.|TOTAL)/.test(rot)
            doc.font(forte ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.2)
            doc.text(rot, xq + 2, yl, { width: w * 0.6 - 2, lineBreak: false, ellipsis: true })
            doc.text(val, xq + w * 0.55, yl, { width: w * 0.45 - 4, align: 'right' })
            yl += 10
          }
          if (i > 0) doc.moveTo(xq, yq - 1).lineTo(xq, yq + alturaQuadro).lineWidth(0.5).strokeColor('#999').stroke()
          xq += w
        })
        doc.x = L
        doc.y = yq + alturaQuadro + 2
        traco('#000')
        if (rel.condicoesPagamento) celulas([{ x: 0, w: 1 }], [`Condição de pagamento: ${rel.condicoesPagamento}`])

        // ── Margens por tiragem ──
        const cm: Col[] = [
          { x: 0, w: 0.12, align: 'right' }, { x: 0.12, w: 0.1, align: 'right' }, { x: 0.22, w: 0.13, align: 'right' },
          { x: 0.35, w: 0.1, align: 'right' }, { x: 0.45, w: 0.13, align: 'right' }, { x: 0.58, w: 0.12, align: 'center' },
          { x: 0.7, w: 0.12, align: 'right' }, { x: 0.82, w: 0.18, align: 'right' },
        ]
        espaco(30 + rel.margens.length * 11)
        doc.y += 4
        celulas(cm, ['Tiragem(s)', 'Margem %', 'Margem $', 'C.Marg.%', 'C.Marg.$', 'Cond.Pagto', 'Unitário', 'Valor Total'], { bold: true })
        traco()
        for (const m of rel.margens) {
          espaco(12)
          celulas(
            cm,
            [
              int(cab.quantidade), `${num(m.markupPerc)}${m.selecionada ? ' *' : ''}`, money(m.margemValor), num(m.cmPerc),
              money(m.cmValor), rel.prazos?.pagamentoDias != null ? `${rel.prazos.pagamentoDias}d` : '', num(m.precoUnitario, 3),
              money(m.precoTotal),
            ],
            { bold: m.selecionada },
          )
        }
        traco()

        if (rel.incluidoPor || rel.alteradoPor) {
          doc.y += 4
          if (rel.incluidoPor) celulas([{ x: 0, w: 1 }], [`Incluído por: ${rel.incluidoPor}`], { size: 7, cor: '#555' })
          if (rel.alteradoPor) celulas([{ x: 0, w: 1 }], [`Alterado por: ${rel.alteradoPor}`], { size: 7, cor: '#555' })
        }
      }

      relatorios.forEach((r, idx) => {
        if (idx > 0) doc.addPage()
        desenhar(r)
      })
      doc.end()
    } catch (e) {
      reject(e)
    }
  })
}
