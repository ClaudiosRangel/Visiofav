import PDFDocument from 'pdfkit'
import {
  consolidarSecoes,
  type RelatorioOrcamento,
  type RelatorioSecaoLinha,
} from './orcamento-grafico-relatorio.service'

/** Peso total (kg) dos suportes de todos os planos — base do preço por kg praticado. */
export function pesoSuportesKg(rel: Pick<RelatorioOrcamento, 'planos' | 'suporte'>): number {
  const linhas = rel.planos.some((p) => (p.suporte ?? []).length > 0)
    ? rel.planos.flatMap((p) => p.suporte ?? [])
    : rel.suporte ?? []
  const kg = linhas
    .filter((l) => (l.unidade ?? 'KG').toUpperCase() === 'KG')
    .reduce((s, l) => s + (Number(l.fixo) || 0) + (Number(l.variavel) || 0), 0)
  return Math.round(kg * 100) / 100
}

/**
 * PDF do "Relatório de Pré-cálculo de Orçamento": cabeçalho → Informações gerais (dois quadros) →
 * Planos de produção → Materiais e suportes (por plano) → Processos (impressão por plano e
 * acabamentos) → Resumo de custos (Custo de produção, Comissões e vendas, Prazos) → Simulação de
 * margens. Um relatório por item do orçamento, cada um em página nova.
 */
export function gerarRelatorioPdf(entrada: RelatorioOrcamento | RelatorioOrcamento[]): Promise<Buffer> {
  const relatorios = Array.isArray(entrada) ? entrada : [entrada]
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 32 })
      const chunks: Buffer[] = []
      doc.on('data', (c: Buffer) => chunks.push(c))
      doc.on('end', () => resolve(Buffer.concat(chunks)))

      const L = doc.page.margins.left
      const R = doc.page.width - doc.page.margins.right
      const W = R - L
      const FUNDO = doc.page.height - doc.page.margins.bottom
      const AZUL = '#1e3a5f'
      const CINZA_TXT = '#4a5568'
      const BORDA = '#cbd5e0'
      const FUNDO_CAB = '#e8edf3'
      const ZEBRA = '#f7f9fb'

      const money = (v: number | undefined | null) =>
        v == null ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      const rs = (v: number | undefined | null) => (v == null ? '' : `R$ ${money(v)}`)
      const num = (v: number | undefined | null, dec = 2) =>
        v == null ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec })
      const int = (v: number | undefined | null) => (v == null ? '' : Math.round(Number(v)).toLocaleString('pt-BR'))
      const hhmm = (v: number | undefined | null) => {
        if (v == null) return ''
        const min = Math.round(Number(v) * 60)
        return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
      }
      const qtd = (l: RelatorioSecaoLinha, v: number | undefined) =>
        l.unidade === 'H' ? hhmm(v) : num(v, l.unidade === 'KG' ? 2 : 0)

      const espaco = (h: number) => {
        if (doc.y + h > FUNDO) doc.addPage()
      }

      /** Título de seção com marcador redondo. */
      const titulo = (texto: string) => {
        espaco(40)
        doc.y += 8
        const y = doc.y
        doc.circle(L + 5, y + 5, 5).fill(AZUL)
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(AZUL).text(texto, L + 15, y + 0.5)
        doc.x = L
        doc.y = y + 15
      }

      type Col = { titulo: string; w: number; align?: 'left' | 'right' | 'center' }
      /** Tabela com cabeçalho cinza, linhas finas e zebra; `destaque` = linha com borda (opção escolhida). */
      const tabela = (cols: Col[], linhas: Array<{ valores: string[]; negrito?: boolean; destaque?: boolean }>) => {
        const total = cols.reduce((s, c) => s + c.w, 0)
        const xs: number[] = []
        let acc = L
        for (const c of cols) { xs.push(acc); acc += (c.w / total) * W }
        const larg = (i: number) => (cols[i].w / total) * W
        const linha = (valores: string[], opts: { cab?: boolean; negrito?: boolean; fundo?: string; destaque?: boolean }) => {
          doc.font(opts.cab || opts.negrito ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.6)
          const alt = Math.max(
            12,
            ...valores.map((v, i) => doc.heightOfString(v || ' ', { width: larg(i) - 6 }) + 4),
          )
          espaco(alt + 2)
          const y = doc.y
          if (opts.fundo) doc.rect(L, y, W, alt).fill(opts.fundo)
          doc.fillColor(opts.cab ? '#1a202c' : '#000')
          doc.font(opts.cab || opts.negrito ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.6)
          valores.forEach((v, i) => {
            doc.text(v ?? '', xs[i] + 3, y + 2.5, { width: larg(i) - 6, align: cols[i].align ?? 'left' })
          })
          doc.moveTo(L, y + alt).lineTo(R, y + alt).lineWidth(0.4).strokeColor(BORDA).stroke()
          if (opts.destaque) doc.rect(L, y, W, alt).lineWidth(1).strokeColor(AZUL).stroke()
          doc.x = L
          doc.y = y + alt
        }
        linha(cols.map((c) => c.titulo), { cab: true, fundo: FUNDO_CAB })
        linhas.forEach((l, i) => linha(l.valores, { negrito: l.negrito, destaque: l.destaque, fundo: i % 2 === 1 ? ZEBRA : undefined }))
      }

      /** Quadro arredondado com pares rótulo/valor. */
      const quadro = (
        x: number, y: number, w: number, h: number, cab: string | null,
        pares: Array<{ r: string; v: string; forte?: boolean; traco?: boolean }>,
      ) => {
        doc.roundedRect(x, y, w, h, 5).lineWidth(0.6).strokeColor(BORDA).stroke()
        let yy = y + 7
        if (cab) {
          doc.font('Helvetica-Bold').fontSize(8).fillColor(AZUL).text(cab, x + 8, yy, { width: w - 16 })
          yy += 13
        }
        for (const p of pares) {
          if (p.traco) {
            doc.moveTo(x + 8, yy - 2).lineTo(x + w - 8, yy - 2).lineWidth(0.4).strokeColor(BORDA).stroke()
          }
          doc.font(p.forte ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.8).fillColor('#000')
          doc.text(p.r, x + 8, yy, { width: w * 0.55 - 8 })
          doc.text(p.v, x + w * 0.45, yy, { width: w * 0.55 - 8, align: 'right' })
          yy += 12
        }
      }

      const desenhar = (rel: RelatorioOrcamento) => {
        const cab = rel.cabecalho
        const produtoDesc = [cab.produto, cab.descricao].filter(Boolean).join(' — ')

        // ── Cabeçalho ──
        const y0 = doc.y
        doc.font('Helvetica-Bold').fontSize(12.5).fillColor('#000').text(cab.empresa || 'Orçamento Gráfico', L, y0, { width: W * 0.6 })
        doc.font('Helvetica-Bold').fontSize(9.5).text('RELATÓRIO DE PRÉ-CÁLCULO DE ORÇAMENTO', L + W * 0.5, y0 + 2, { width: W * 0.5, align: 'right' })
        const y1 = Math.max(doc.y, y0 + 16)
        doc.font('Helvetica').fontSize(7.5).fillColor(CINZA_TXT)
          .text(['Vizor ERP — Pré-cálculo', cab.produto ? `Produto: ${cab.produto}` : null, cab.descricao].filter(Boolean).join(' | '), L, y1, { width: W * 0.56, height: 9, ellipsis: true })
        doc.text(
          [`Orçamento nº ${cab.numero ?? ''}`, cab.serie ? `Série ${cab.serie}` : null, cab.data].filter(Boolean).join(' — '),
          L + W * 0.58, y1, { width: W * 0.42, align: 'right' },
        )
        doc.y = y1 + 12
        doc.moveTo(L, doc.y).lineTo(R, doc.y).lineWidth(1).strokeColor(AZUL).stroke()
        doc.y += 2

        // ── Informações gerais ──
        titulo('INFORMAÇÕES GERAIS')
        const entrega = cab.programacaoEntrega && cab.programacaoEntrega.length > 0
          ? cab.programacaoEntrega.map((p) => `${int(p.quantidade)} em ${p.data}`).join(' | ')
          : 'A combinar'
        const esquerda = [
          { r: 'Cliente:', v: cab.cliente ?? '' },
          { r: 'Formato Final:', v: cab.formatoFinal ?? '' },
          { r: 'Progr. Entrega:', v: entrega },
        ]
        const direita = [
          { r: 'Produto:', v: produtoDesc },
          { r: 'Quantidade:', v: `${int(cab.quantidade)} un.` },
          { r: 'Elaborado por:', v: rel.incluidoPor ?? '' },
        ]
        if (cab.codigoAcabado) direita.push({ r: 'Código Acabado:', v: cab.codigoAcabado })
        if (cab.numeroOpVinculada != null) esquerda.push({ r: 'OP vinculada:', v: String(cab.numeroOpVinculada) })
        const linhasInfo = Math.max(esquerda.length, direita.length)
        const hInfo = 10 + linhasInfo * 15
        espaco(hInfo + 4)
        const yi = doc.y
        const wq = (W - 12) / 2
        const desenharInfo = (x: number, pares: Array<{ r: string; v: string }>) => {
          doc.roundedRect(x, yi, wq, hInfo, 5).lineWidth(0.6).strokeColor(BORDA).stroke()
          pares.forEach((p, i) => {
            const y = yi + 7 + i * 15
            doc.font('Helvetica-Bold').fontSize(7.8).fillColor('#000').text(p.r, x + 8, y, { width: 82 })
            doc.font('Helvetica').text(p.v, x + 92, y, { width: wq - 100, height: 10, ellipsis: true })
            if (i < pares.length - 1) doc.moveTo(x + 8, y + 11).lineTo(x + wq - 8, y + 11).lineWidth(0.3).strokeColor(BORDA).stroke()
          })
        }
        desenharInfo(L, esquerda)
        desenharInfo(L + wq + 12, direita)
        doc.x = L
        doc.y = yi + hInfo + 2

        // ── Planos de produção ──
        titulo(rel.planos.length > 1 ? 'PLANOS DE PRODUÇÃO (MÚLTIPLOS PLANOS)' : 'PLANO DE PRODUÇÃO')
        tabela(
          [
            { titulo: 'Plano', w: 11 }, { titulo: 'Cores', w: 6, align: 'center' }, { titulo: 'Formato', w: 9, align: 'center' },
            { titulo: 'Repet.', w: 6, align: 'center' }, { titulo: 'TR', w: 4, align: 'center' }, { titulo: 'Corte', w: 9, align: 'center' },
            { titulo: 'Aprov.', w: 6, align: 'center' }, { titulo: 'Tiragem', w: 8, align: 'right' }, { titulo: 'Impressora', w: 17 },
            { titulo: 'Prod/H', w: 7, align: 'right' }, { titulo: 'Quebra %', w: 8, align: 'right' }, { titulo: 'Apara %', w: 8, align: 'right' },
          ],
          rel.planos.map((p) => ({
            valores: [
              p.nome, p.cores ?? '', p.formato ?? '', p.repeticao ?? '', p.tr ? 'S' : 'N', p.corte ?? '', p.aprovacao ?? '',
              int(p.tiragem), p.maquina ?? '', int(p.producaoHora),
              p.quebraPerc != null ? `${num(p.quebraPerc)}%` : '', p.aparaPerc != null ? `${num(p.aparaPerc)}%` : '',
            ],
          })),
        )
        const trocas = rel.planos.filter((p) => p.trocaSuporte)
        for (const p of trocas) {
          doc.font('Helvetica').fontSize(7).fillColor('#c05621').text(`${p.nome}: ${p.trocaSuporte}`, L, doc.y + 2, { width: W })
        }

        // ── Materiais e suportes ──
        const secoes = consolidarSecoes(rel.planos)
        const linhasMat: Array<{ valores: string[] }> = []
        for (const p of rel.planos) {
          for (const l of p.suporte ?? []) {
            const quant = (l.fixo ?? 0) + (l.variavel ?? 0)
            linhasMat.push({
              valores: [
                `${l.item} (${p.nome})`, p.corte ?? l.formato ?? '',
                p.folhas != null || l.folhas != null ? `${int(p.folhas ?? l.folhas)} folh.` : '',
                `${num(quant)} ${l.unidade ?? ''}`.trim(), l.fixo ? num(l.fixo) : '', num(l.unitario), rs(l.subtotal),
              ],
            })
          }
        }
        const linhaMaterial = (l: RelatorioSecaoLinha) => ({
          valores: [
            l.item, '', '',
            l.variavel != null ? `${qtd(l, l.variavel)} ${l.unidade ?? 'UN'}` : '',
            l.fixo ? qtd(l, l.fixo) : '', num(l.unitario), rs(l.subtotal),
          ],
        })
        for (const l of secoes.matrizImpressao) linhasMat.push(linhaMaterial(l))
        for (const l of secoes.tinta) linhasMat.push(linhaMaterial({ ...l, item: `Tinta ${l.item}` }))
        for (const l of secoes.matAcabamento) linhasMat.push(linhaMaterial(l))
        if (linhasMat.length) {
          titulo(rel.planos.length > 1 ? 'DETALHAMENTO DE MATERIAIS & SUPORTES (POR PLANO)' : 'DETALHAMENTO DE MATERIAIS & SUPORTES')
          tabela(
            [
              { titulo: 'Material', w: 30 }, { titulo: 'Formato', w: 11, align: 'center' }, { titulo: 'Folhas', w: 11, align: 'right' },
              { titulo: 'Quant. Unid.', w: 14, align: 'right' }, { titulo: 'Fixo', w: 9, align: 'right' },
              { titulo: 'Unitário', w: 10, align: 'right' }, { titulo: 'Subtotal', w: 15, align: 'right' },
            ],
            linhasMat,
          )
        }

        // ── Processos: impressão por plano + acabamentos ──
        const linhasProc: Array<{ valores: string[] }> = []
        for (const p of rel.planos) {
          for (const l of p.impressao ?? []) {
            linhasProc.push({
              valores: [
                rel.planos.length > 1 ? `Impressão ${p.nome}` : l.item, hhmm(l.fixo), hhmm(l.variavel), rs(l.unitario), rs(l.subtotal),
              ],
            })
          }
        }
        for (const l of secoes.acabamento) {
          linhasProc.push({ valores: [l.item, hhmm(l.fixo), hhmm(l.variavel), rs(l.unitario), rs(l.subtotal)] })
        }
        if (linhasProc.length) {
          titulo('PROCESSOS / IMPRESSÃO & ACABAMENTO')
          tabela(
            [
              { titulo: 'Processo', w: 40 }, { titulo: 'Fixo', w: 13, align: 'right' }, { titulo: 'Var', w: 13, align: 'right' },
              { titulo: 'Custo/hora', w: 15, align: 'right' }, { titulo: 'Subtotal', w: 19, align: 'right' },
            ],
            linhasProc,
          )
        }
        if (rel.acabamentosInformativos?.length) {
          doc.y += 3
          doc.font('Helvetica').fontSize(7).fillColor(CINZA_TXT)
            .text(`Restrições / materiais: ${rel.acabamentosInformativos.map((i) => i.texto).join('; ')}`, L, doc.y, { width: W })
        }

        // ── Resumo de custos ──
        titulo('RESUMO DE CUSTOS & FECHAMENTO')
        const c = rel.custoProducao
        const cev = rel.cev
        const pz = rel.prazos ?? {}
        const custo = [
          { r: 'Mat. Direto', v: rs(c.materialDireto) },
          { r: 'C. Transf.', v: rs(c.custoTransformacao) },
          ...(c.servicoExterno ? [{ r: 'Serv. Externo', v: rs(c.servicoExterno) }] : []),
          { r: 'TOTAL C. PROD.:', v: rs(c.custoProducao), forte: true, traco: true },
          ...(c.creditoIcms ? [{ r: '(-) Cr. ICMS', v: rs(c.creditoIcms) }] : []),
          ...(c.creditoIpi ? [{ r: '(-) Cr. IPI', v: rs(c.creditoIpi) }] : []),
          ...(c.creditoPisCofins ? [{ r: '(-) Cr. PIS/COFINS', v: rs(c.creditoPisCofins) }] : []),
          ...(c.taxasProducao ? [{ r: 'Taxas Prod.', v: rs(c.taxasProducao) }] : []),
          ...(c.encargoFinanceiro
            ? [{ r: `Encargos${c.encargoFinanceiroPerc != null ? ` (${num(c.encargoFinanceiroPerc)}%)` : ''}`, v: rs(c.encargoFinanceiro) }]
            : []),
          { r: 'TOTAL GERAL:', v: rs(c.total), forte: true, traco: true },
        ]
        const vendas = [
          ...(rel.comissoes ?? []).map((v) => ({ r: v.vendedor, v: `${num(v.percentual)}%` })),
          ...(cev.icms != null ? [{ r: 'ICMS', v: `${num(cev.icms)}%` }] : []),
          ...(cev.impostos != null ? [{ r: 'Impostos', v: `${num(cev.impostos)}%` }] : []),
          ...(cev.pisCofins != null ? [{ r: 'PIS/Cofins', v: `${num(cev.pisCofins)}%` }] : []),
          ...(cev.juros ? [{ r: 'Juros', v: `${num(cev.juros)}%` }] : []),
          ...(cev.despAdm ? [{ r: 'Desp. Adm.', v: `${num(cev.despAdm)}%` }] : []),
          ...(!(rel.comissoes ?? []).length && cev.comissoes ? [{ r: 'Comissões', v: `${num(cev.comissoes)}%` }] : []),
          { r: 'TOTAL CEV:', v: `${num(cev.totalPerc)}%`, forte: true, traco: true },
          ...(cev.impostoIpi != null ? [{ r: 'IPI', v: `${num(cev.impostoIpi)}%` }] : []),
        ]
        const prazos = [
          { r: 'Produção', v: `${pz.producaoDias ?? 0} dias` },
          { r: 'Armazenamento', v: `${pz.armazenagemDias ?? 0} dias` },
          { r: 'Pagamento', v: `${pz.pagamentoDias ?? 0} dias` },
          ...(pz.financiamentoDias ? [{ r: 'Financiamento', v: `${pz.financiamentoDias} dias` }] : []),
          ...(rel.condicoesPagamento ? [{ r: 'Condição', v: rel.condicoesPagamento }] : []),
        ]
        const hResumo = 24 + Math.max(custo.length, vendas.length, prazos.length) * 12
        espaco(hResumo + 4)
        const yr = doc.y
        const g = 10
        const w1 = (W - 2 * g) * 0.38
        const w2 = (W - 2 * g) * 0.33
        const w3 = (W - 2 * g) * 0.29
        quadro(L, yr, w1, hResumo, 'CUSTO DE PRODUÇÃO', custo)
        quadro(L + w1 + g, yr, w2, hResumo, 'COMISSÕES & VENDAS', vendas)
        quadro(L + w1 + w2 + 2 * g, yr, w3, hResumo, 'PRAZOS', prazos)
        doc.x = L
        doc.y = yr + hResumo + 2

        // ── Simulação de margens (com o preço por kg praticado = valor total ÷ kg de suporte) ──
        const kg = pesoSuportesKg(rel)
        titulo('SIMULAÇÃO DE MARGENS E PREÇOS')
        tabela(
          [
            { titulo: 'Tiragem', w: 11 }, { titulo: 'Margem', w: 9, align: 'right' }, { titulo: 'Margem R$', w: 14, align: 'right' },
            { titulo: 'C.Marg.', w: 9, align: 'right' }, { titulo: 'C.Marg. R$', w: 14, align: 'right' },
            { titulo: 'Unitário', w: 11, align: 'right' }, { titulo: 'Preço/kg', w: 11, align: 'right' },
            { titulo: 'Total', w: 15, align: 'right' }, { titulo: '', w: 9, align: 'center' },
          ],
          rel.margens.map((m) => ({
            valores: [
              `${int(cab.quantidade)} un.`, `${num(m.markupPerc)}%`, rs(m.margemValor), `${num(m.cmPerc)}%`, rs(m.cmValor),
              `R$ ${num(m.precoUnitario, 3)}`, kg > 0 ? rs(m.precoTotal / kg) : '—', rs(m.precoTotal), m.selecionada ? 'Escolhida' : '',
            ],
            negrito: m.selecionada,
            destaque: m.selecionada,
          })),
        )
        if (kg > 0) {
          const escolhida = rel.margens.find((m) => m.selecionada) ?? rel.margens[rel.margens.length - 1]
          doc.font('Helvetica').fontSize(7.2).fillColor(CINZA_TXT).text(
            `Preço por kg praticado = valor total ÷ peso total de suporte (${num(kg)} kg)` +
              (escolhida ? `. Opção escolhida: ${rs(escolhida.precoTotal / kg)}/kg.` : '.'),
            L, doc.y + 4, { width: W },
          )
        }
        if (rel.alteradoPor) {
          doc.font('Helvetica').fontSize(7).fillColor(CINZA_TXT).text(`Alterado por: ${rel.alteradoPor}`, L, doc.y + 6)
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
