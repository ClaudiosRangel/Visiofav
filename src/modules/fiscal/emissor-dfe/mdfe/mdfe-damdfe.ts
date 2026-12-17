/**
 * DAMDFE — Documento Auxiliar do MDF-e (PDF, A4 retrato).
 *
 * Tudo sai do XML autorizado (fonte de verdade do que a SEFAZ aprovou):
 * emitente, modal rodoviário (placa, RNTRC, CIOT, condutores, reboques),
 * percurso, municípios de carregamento/descarga, chaves das NF-e/CT-e,
 * totais, protocolo e QR Code (`infMDFeSupl/qrCodMDFe`).
 * Homologação sai com a tarja "SEM VALOR FISCAL"; encerrado/cancelado com carimbo.
 */

import PDFDocument from 'pdfkit'
import * as bwipjs from 'bwip-js'

export interface DocumentoMDFe {
  id: string
  chaveAcesso: string | null
  numero: number
  serie: number
  emitenteCnpj?: string | null
  emitenteRazao?: string | null
  emitenteUf?: string | null
  dataEmissao: Date
  protocolo: string | null
  dataAutorizacao: Date | null
  valorTotal: unknown
  xmlAutorizado: string | null
  xmlEnviado?: string | null
  ambiente?: number | null
  status?: string | null
}

// ---------- leitura do XML ----------

const bloco = (xml: string, tag: string): string => xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`))?.[1] ?? ''
const blocos = (xml: string, tag: string): string[] => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1])
const valor = (xml: string, tag: string): string => {
  const v = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1] ?? ''
  return v.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
}

export interface DadosDamdfe {
  tpAmb: string
  tpEmit: string
  modal: string
  ufIni: string
  ufFim: string
  dhEmi: string
  dhIniViagem: string
  percurso: string[]
  carregamento: string[]
  emit: { cnpj: string; ie: string; nome: string; endereco: string; municipio: string; uf: string; cep: string; fone: string }
  rntrc: string
  ciot: Array<{ ciot: string; doc: string }>
  tracao: { placa: string; renavam: string; uf: string; tara: string; rntrc: string } | null
  reboques: Array<{ placa: string; renavam: string; uf: string; tara: string }>
  condutores: Array<{ nome: string; cpf: string }>
  descargas: Array<{ municipio: string; nfe: string[]; cte: string[] }>
  qNFe: number
  qCTe: number
  vCarga: number
  cUnid: string
  qCarga: number
  infAdFisco: string
  infCpl: string
  qrCode: string
  protocolo: string
  dhRecbto: string
  chave: string
}

export function extrairDadosDamdfe(xml: string): DadosDamdfe {
  const ide = bloco(xml, 'ide')
  const emit = bloco(xml, 'emit')
  const end = bloco(emit, 'enderEmit')
  const rodo = bloco(xml, 'rodo')
  const infANTT = bloco(rodo, 'infANTT')
  const tracao = bloco(rodo, 'veicTracao')
  const tot = bloco(xml, 'tot')
  const prot = bloco(xml, 'infProt')
  const infAdic = bloco(xml, 'infAdic')
  const id = xml.match(/<infMDFe[^>]*Id="MDFe(\d{44})"/)?.[1] ?? ''

  const docFmt = (b: string) => valor(b, 'CNPJ') || valor(b, 'CPF')
  return {
    tpAmb: valor(ide, 'tpAmb'),
    tpEmit: valor(ide, 'tpEmit'),
    modal: valor(ide, 'modal'),
    ufIni: valor(ide, 'UFIni'),
    ufFim: valor(ide, 'UFFim'),
    dhEmi: valor(ide, 'dhEmi'),
    dhIniViagem: valor(ide, 'dhIniViagem'),
    percurso: blocos(ide, 'infPercurso').map((b) => valor(b, 'UFPer')).filter(Boolean),
    carregamento: blocos(ide, 'infMunCarrega').map((b) => valor(b, 'xMunCarrega')).filter(Boolean),
    emit: {
      cnpj: docFmt(emit),
      ie: valor(emit, 'IE'),
      nome: valor(emit, 'xNome'),
      endereco: [valor(end, 'xLgr'), valor(end, 'nro'), valor(end, 'xCpl'), valor(end, 'xBairro')].filter(Boolean).join(', '),
      municipio: valor(end, 'xMun'),
      uf: valor(end, 'UF'),
      cep: valor(end, 'CEP'),
      fone: valor(end, 'fone'),
    },
    rntrc: valor(infANTT, 'RNTRC'),
    ciot: blocos(infANTT, 'infCIOT').map((b) => ({ ciot: valor(b, 'CIOT'), doc: docFmt(b) })),
    tracao: tracao
      ? { placa: valor(tracao, 'placa'), renavam: valor(tracao, 'RENAVAM'), uf: valor(tracao, 'UF'), tara: valor(tracao, 'tara'), rntrc: valor(bloco(tracao, 'prop'), 'RNTRC') }
      : null,
    reboques: blocos(rodo, 'veicReboque').map((b) => ({ placa: valor(b, 'placa'), renavam: valor(b, 'RENAVAM'), uf: valor(b, 'UF'), tara: valor(b, 'tara') })),
    condutores: blocos(tracao, 'condutor').map((b) => ({ nome: valor(b, 'xNome'), cpf: valor(b, 'CPF') })),
    descargas: blocos(xml, 'infMunDescarga').map((b) => ({
      municipio: valor(b, 'xMunDescarga'),
      nfe: [...b.matchAll(/<chNFe>(\d{44})<\/chNFe>/g)].map((m) => m[1]),
      cte: [...b.matchAll(/<chCTe>(\d{44})<\/chCTe>/g)].map((m) => m[1]),
    })),
    qNFe: Number(valor(tot, 'qNFe') || 0),
    qCTe: Number(valor(tot, 'qCTe') || 0),
    vCarga: Number(valor(tot, 'vCarga') || 0),
    cUnid: valor(tot, 'cUnid'),
    qCarga: Number(valor(tot, 'qCarga') || 0),
    infAdFisco: valor(infAdic, 'infAdFisco'),
    infCpl: valor(infAdic, 'infCpl'),
    qrCode: valor(xml, 'qrCodMDFe'),
    protocolo: valor(prot, 'nProt'),
    dhRecbto: valor(prot, 'dhRecbto'),
    chave: id || valor(prot, 'chMDFe'),
  }
}

// ---------- formatação ----------

const dig = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')
function fmtDoc(s: string | null | undefined): string {
  const d = dig(s)
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`
  return s ?? ''
}
const fmtChave = (c: string) => c.match(/.{1,4}/g)?.join(' ') ?? c
/** Data/hora do XML (já com fuso -03:00) exibida sem conversão. */
function fmtDhXml(s: string): string {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/)
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}` : s
}
function fmtData(d: Date | null | undefined): string {
  if (!d) return ''
  return new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
}
const brl = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const num4 = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
const fmtPlaca = (p: string) => (p.length === 7 ? `${p.slice(0, 3)}-${p.slice(3)}` : p)

async function png(bcid: 'code128' | 'qrcode', text: string): Promise<Buffer | null> {
  try {
    return await bwipjs.toBuffer(bcid === 'code128'
      ? { bcid, text, scale: 3, height: 12, includetext: false }
      : { bcid, text, scale: 4, eclevel: 'M' })
  } catch {
    return null
  }
}

// ---------- PDF ----------

export async function gerarDamdfePdf(documento: DocumentoMDFe): Promise<Buffer> {
  const xml = documento.xmlAutorizado ?? documento.xmlEnviado ?? ''
  const x = extrairDadosDamdfe(xml)
  const chave = dig(documento.chaveAcesso) || x.chave
  const homologacao = (documento.ambiente ?? Number(x.tpAmb || 1)) === 2
  const barcode = chave ? await png('code128', chave) : null
  const qr = x.qrCode ? await png('qrcode', x.qrCode) : null

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 20 })
      const chunks: Buffer[] = []
      doc.on('data', (c: Buffer) => chunks.push(c))
      doc.on('end', () => resolve(Buffer.concat(chunks)))
      doc.on('error', reject)

      const L = 20
      const W = 555
      let y = 20

      const caixa = (cx: number, cy: number, w: number, h: number) => doc.lineWidth(0.6).rect(cx, cy, w, h).stroke()
      const rotulo = (t: string, cx: number, cy: number, w: number) =>
        doc.font('Helvetica').fontSize(6).fillColor('#444').text(t.toUpperCase(), cx + 3, cy + 2, { width: w - 6 })
      const texto = (t: string, cx: number, cy: number, w: number, size = 8, bold = false) =>
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor('#000').text(t || '—', cx + 3, cy + 10, { width: w - 6, lineBreak: true })
      const campo = (t: string, v: string, cx: number, cy: number, w: number, h = 24, size = 8, bold = false) => {
        caixa(cx, cy, w, h); rotulo(t, cx, cy, w); texto(v, cx, cy, w, size, bold)
      }
      const secao = (t: string) => {
        doc.rect(L, y, W, 12).fillAndStroke('#e9ecef', '#000')
        doc.font('Helvetica-Bold').fontSize(7).fillColor('#000').text(t, L + 4, y + 3)
        y += 12
      }
      const garantir = (h: number) => {
        if (y + h > 800) { doc.addPage(); y = 20 }
      }

      // Tarja de homologação / situação
      const tarja = (txt: string, cor: string) => {
        doc.save()
        doc.rotate(-35, { origin: [297, 420] })
        doc.font('Helvetica-Bold').fontSize(48).fillColor(cor).opacity(0.18).text(txt, 40, 400, { width: 520, align: 'center' })
        doc.restore()
        doc.opacity(1)
      }

      // ===== Cabeçalho =====
      caixa(L, y, 330, 78)
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#000').text(x.emit.nome || documento.emitenteRazao || '', L + 6, y + 6, { width: 318 })
      doc.font('Helvetica').fontSize(7.5)
        .text(`CNPJ: ${fmtDoc(x.emit.cnpj || documento.emitenteCnpj)}    IE: ${x.emit.ie}`, L + 6, doc.y + 3, { width: 318 })
        .text(x.emit.endereco, { width: 318 })
        .text(`${x.emit.municipio}${x.emit.uf ? ` - ${x.emit.uf}` : ''}${x.emit.cep ? `   CEP: ${x.emit.cep}` : ''}${x.emit.fone ? `   Fone: ${x.emit.fone}` : ''}`, { width: 318 })
      if (x.rntrc) doc.text(`RNTRC: ${x.rntrc}`, { width: 318 })

      caixa(L + 330, y, W - 330, 78)
      const wTit = W - 330 - 80
      doc.font('Helvetica-Bold').fontSize(14).text('DAMDFE', L + 334, y + 14, { width: wTit, align: 'center' })
      doc.font('Helvetica').fontSize(7).text('Documento Auxiliar do Manifesto', L + 334, y + 34, { width: wTit, align: 'center' })
        .text('Eletrônico de Documentos Fiscais', { width: wTit, align: 'center' })
      if (qr) doc.image(qr, L + W - 74, y + 6, { width: 66, height: 66 })
      y += 78

      // Código de barras + chave
      caixa(L, y, W, 52)
      if (barcode) doc.image(barcode, L + 30, y + 5, { width: W - 60, height: 26 })
      rotulo('Chave de acesso', L, y + 32, W)
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#000').text(fmtChave(chave), L, y + 40, { width: W, align: 'center' })
      y += 52

      // Identificação
      const c6 = W / 6
      campo('Modelo', '58', L, y, c6 * 0.6)
      campo('Série', String(documento.serie), L + c6 * 0.6, y, c6 * 0.6)
      campo('Número', String(documento.numero), L + c6 * 1.2, y, c6 * 0.8, 24, 9, true)
      campo('FL', '1/1', L + c6 * 2, y, c6 * 0.5)
      campo('Data e hora de emissão', x.dhEmi ? fmtDhXml(x.dhEmi) : fmtData(documento.dataEmissao), L + c6 * 2.5, y, c6 * 1.4)
      campo('UF carreg.', x.ufIni, L + c6 * 3.9, y, c6 * 0.7)
      campo('UF descarr.', x.ufFim, L + c6 * 4.6, y, c6 * 0.7)
      campo('Modal', x.modal === '1' || !x.modal ? 'Rodoviário' : x.modal, L + c6 * 5.3, y, c6 * 0.7)
      y += 24
      const tipoEmit = x.tpEmit === '1' ? 'Prestador de serviço de transporte' : x.tpEmit === '3' ? 'Prestador (CT-e globalizado)' : 'Transportador de carga própria'
      const prot = x.protocolo || documento.protocolo || ''
      const dhProt = x.dhRecbto ? fmtDhXml(x.dhRecbto) : fmtData(documento.dataAutorizacao)
      campo('Tipo do emitente', tipoEmit, L, y, W * 0.4)
      campo('Protocolo de autorização', prot ? `${prot}  ${dhProt}` : 'Não autorizado', L + W * 0.4, y, W * 0.6, 24, 8, true)
      y += 24
      campo('Percurso', [x.ufIni, ...x.percurso, x.ufFim].filter(Boolean).join(' > '), L, y, W * 0.5)
      campo('Municípios de carregamento', x.carregamento.join(', '), L + W * 0.5, y, W * 0.5)
      y += 24

      // Totais
      const c5 = W / 5
      campo('Qtd. NF-e', String(x.qNFe), L, y, c5)
      campo('Qtd. CT-e', String(x.qCTe), L + c5, y, c5)
      campo(`Peso total (${x.cUnid === '02' ? 'TON' : 'KG'})`, num4(x.qCarga), L + c5 * 2, y, c5)
      campo('Valor total da carga (R$)', brl(x.vCarga || Number(documento.valorTotal ?? 0)), L + c5 * 3, y, c5 * 2, 24, 9, true)
      y += 30

      // ===== Modal rodoviário =====
      secao('MODAL RODOVIÁRIO DE CARGA')
      const veiculos = [...(x.tracao ? [{ ...x.tracao, tipo: 'Tração' }] : []), ...x.reboques.map((r) => ({ ...r, rntrc: '', tipo: 'Reboque' }))]
      const hVeic = 14 + Math.max(1, veiculos.length) * 11
      const hCond = 14 + Math.max(1, x.condutores.length) * 11
      const h = Math.max(hVeic, hCond)
      garantir(h)
      caixa(L, y, W / 2, h); caixa(L + W / 2, y, W / 2, h)
      doc.font('Helvetica-Bold').fontSize(7).fillColor('#000')
      doc.text('VEÍCULO', L + 4, y + 3).text('PLACA', L + 52, y + 3).text('RENAVAM', L + 102, y + 3)
        .text('UF', L + 170, y + 3).text('TARA (KG)', L + 198, y + 3)
        .text('CONDUTOR', L + W / 2 + 4, y + 3).text('CPF', L + W / 2 + 190, y + 3)
      doc.font('Helvetica').fontSize(7.5)
      veiculos.forEach((v, i) => {
        const yy = y + 14 + i * 11
        doc.text(v.tipo, L + 4, yy).text(fmtPlaca(v.placa), L + 52, yy).text(v.renavam || '—', L + 102, yy)
          .text(v.uf || '—', L + 170, yy).text(v.tara || '—', L + 198, yy)
      })
      x.condutores.forEach((c, i) => {
        const yy = y + 14 + i * 11
        doc.text(c.nome, L + W / 2 + 4, yy, { width: 180 }).text(fmtDoc(c.cpf), L + W / 2 + 190, yy)
      })
      if (!veiculos.length) doc.text('—', L + 4, y + 14)
      if (!x.condutores.length) doc.text('—', L + W / 2 + 4, y + 14)
      y += h

      if (x.ciot.length || x.tpEmit === '1') {
        garantir(24)
        campo('CIOT', x.ciot.map((c) => `${c.ciot} (${fmtDoc(c.doc)})`).join('   ') || 'Não informado', L, y, W)
        y += 24
      }
      y += 6

      // ===== Documentos =====
      secao('DOCUMENTOS VINCULADOS (CHAVES DE ACESSO)')
      for (const d of x.descargas) {
        garantir(14)
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#000').text(`Descarga em: ${d.municipio}`, L + 4, y + 3)
        y += 13
        const chaves = [...d.nfe.map((c) => `NF-e  ${fmtChave(c)}`), ...d.cte.map((c) => `CT-e  ${fmtChave(c)}`)]
        for (let i = 0; i < chaves.length; i += 2) {
          garantir(11)
          doc.font('Helvetica').fontSize(7.5).text(chaves[i], L + 6, y).text(chaves[i + 1] ?? '', L + W / 2 + 6, y)
          y += 11
        }
      }
      if (!x.descargas.length) { doc.font('Helvetica').fontSize(7.5).text('—', L + 4, y + 3); y += 13 }
      doc.lineWidth(0.6).moveTo(L, y + 2).lineTo(L + W, y + 2).stroke()
      y += 8

      // ===== Observações =====
      const obs = [x.infCpl, x.infAdFisco].filter(Boolean).join('\n')
      if (obs) {
        secao('INFORMAÇÕES COMPLEMENTARES')
        const hObs = doc.font('Helvetica').fontSize(7.5).heightOfString(obs, { width: W - 8 }) + 8
        garantir(hObs)
        caixa(L, y, W, hObs)
        doc.text(obs, L + 4, y + 4, { width: W - 8 })
        y += hObs + 6
      }

      if (homologacao) {
        garantir(20)
        doc.font('Helvetica-Bold').fontSize(9).fillColor('#c00')
          .text('EMITIDO EM AMBIENTE DE HOMOLOGAÇÃO — SEM VALOR FISCAL', L, y + 4, { width: W, align: 'center' })
        y += 20
      }
      doc.font('Helvetica').fontSize(6.5).fillColor('#666')
        .text(`Consulte a autenticidade em https://dfe-portal.svrs.rs.gov.br/mdfe/qrCode  ·  Impresso pelo Vizor ERP em ${fmtData(new Date())}`, L, y + 4, { width: W, align: 'center' })

      if (homologacao) tarja('SEM VALOR FISCAL', '#c00')
      if (documento.status === 'CANCELADO') tarja('CANCELADO', '#c00')
      else if (documento.status === 'ENCERRADO') tarja('ENCERRADO', '#555')

      doc.end()
    } catch (err) {
      reject(err)
    }
  })
}
