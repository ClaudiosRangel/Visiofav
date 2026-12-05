/**
 * DANFE completo, retrato (A4), no layout padrão usado pelo ACBr / Manual de Orientação do Contribuinte:
 * canhoto, quadro do emitente com logo, quadro DANFE (entrada/saída, número, série, folha), código de barras
 * e chave de acesso, natureza e protocolo, IE / IE ST / CNPJ, destinatário, fatura/duplicatas, cálculo do
 * imposto, transportador/volumes, dados dos produtos (com quebra de página e "Folha x/y") e dados adicionais.
 *
 * A fonte é o XML da NF-e (nfeProc autorizado ou NFe gerada na pré-visualização): o DANFE mostra exatamente
 * o que vai/foi para a SEFAZ. `lerNFeDoXml` é puro; `gerarDanfeRetrato` só desenha.
 */
import PDFDocument from 'pdfkit'
import bwipjs from 'bwip-js'
import { XMLParser } from 'fast-xml-parser'

// ─── Dados ──────────────────────────────────────────────────────────────────────

export interface DanfeEndereco {
  logradouro: string
  numero: string
  complemento: string
  bairro: string
  municipio: string
  uf: string
  cep: string
  fone: string
}

export interface DanfeProduto {
  codigo: string
  descricao: string
  ncm: string
  oCst: string
  cfop: string
  unidade: string
  quantidade: number
  valorUnitario: number
  valorTotal: number
  bcIcms: number
  valorIcms: number
  valorIpi: number
  aliqIcms: number
  aliqIpi: number
}

export interface DanfeDados {
  chave: string
  numero: number
  serie: number
  tpNF: number
  naturezaOp: string
  dhEmi: string
  dhSaiEnt: string
  ambiente: number
  emit: { razao: string; fantasia: string; cnpj: string; ie: string; iest: string; endereco: DanfeEndereco }
  dest: { razao: string; doc: string; ie: string; email: string; endereco: DanfeEndereco }
  total: Record<string, number>
  transp: {
    modFrete: number
    nome: string
    doc: string
    ie: string
    endereco: string
    municipio: string
    uf: string
    placa: string
    placaUf: string
    antt: string
    volumes: { quantidade: string; especie: string; marca: string; numeracao: string; pesoBruto: number; pesoLiquido: number }
  }
  fatura: { numero: string; valorOriginal: number; valorDesconto: number; valorLiquido: number } | null
  duplicatas: Array<{ numero: string; vencimento: string; valor: number }>
  pagamentos: Array<{ tPag: string; valor: number }>
  produtos: DanfeProduto[]
  infCpl: string
  infAdFisco: string
  protocolo: { numero: string; data: string } | null
}

const arr = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v])
const str = (v: unknown): string => (v == null ? '' : String(v))
const n = (v: unknown): number => {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}

function endereco(e: any): DanfeEndereco {
  return {
    logradouro: str(e?.xLgr),
    numero: str(e?.nro),
    complemento: str(e?.xCpl),
    bairro: str(e?.xBairro),
    municipio: str(e?.xMun),
    uf: str(e?.UF),
    cep: str(e?.CEP),
    fone: str(e?.fone),
  }
}

/** Primeiro (único) grupo filho de um nó (ICMS00, ICMS20, ICMSSN102...). */
function grupo(no: any): any {
  if (!no || typeof no !== 'object') return {}
  const k = Object.keys(no).find((x) => !x.startsWith('@_'))
  return k ? no[k] ?? {} : {}
}

/** Lê o XML da NF-e (nfeProc ou NFe). */
export function lerNFeDoXml(xml: string): DanfeDados {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseTagValue: false,
    removeNSPrefix: true,
    isArray: (nome) => ['det', 'dup', 'vol', 'detPag'].includes(nome),
  })
  const raiz = parser.parse(xml)
  const nfe = raiz?.nfeProc?.NFe ?? raiz?.NFe ?? raiz?.enviNFe?.NFe
  const inf = (Array.isArray(nfe) ? nfe[0] : nfe)?.infNFe
  if (!inf) throw new Error('XML não contém infNFe')
  const ide = inf.ide ?? {}
  const emit = inf.emit ?? {}
  const dest = inf.dest ?? {}
  const tot = inf.total?.ICMSTot ?? {}
  const transp = inf.transp ?? {}
  const transporta = transp.transporta ?? {}
  const vol = arr(transp.vol)
  const cobr = inf.cobr ?? null
  const prot = raiz?.nfeProc?.protNFe?.infProt ?? null

  const produtos: DanfeProduto[] = arr(inf.det).map((d: any) => {
    const p = d.prod ?? {}
    const icms = grupo(d.imposto?.ICMS)
    const ipiTrib = d.imposto?.IPI?.IPITrib ?? {}
    const cst = str(icms.CSOSN ?? icms.CST)
    const desc = [str(p.xProd), str(d.infAdProd)].filter(Boolean).join(' ')
    return {
      codigo: str(p.cProd),
      descricao: desc,
      ncm: str(p.NCM),
      oCst: `${str(icms.orig)}${cst}`,
      cfop: str(p.CFOP),
      unidade: str(p.uCom),
      quantidade: n(p.qCom),
      valorUnitario: n(p.vUnCom),
      valorTotal: n(p.vProd),
      bcIcms: n(icms.vBC),
      valorIcms: n(icms.vICMS),
      valorIpi: n(ipiTrib.vIPI),
      aliqIcms: n(icms.pICMS),
      aliqIpi: n(ipiTrib.pIPI),
    }
  })

  const somaVol = (campo: string) => vol.reduce((t: number, v: any) => t + n(v?.[campo]), 0)
  const id = str(inf['@_Id'])
  return {
    chave: id.replace(/^NFe/, ''),
    numero: n(ide.nNF),
    serie: n(ide.serie),
    tpNF: n(ide.tpNF),
    naturezaOp: str(ide.natOp),
    dhEmi: str(ide.dhEmi),
    dhSaiEnt: str(ide.dhSaiEnt),
    ambiente: n(ide.tpAmb),
    emit: {
      razao: str(emit.xNome),
      fantasia: str(emit.xFant),
      cnpj: str(emit.CNPJ ?? emit.CPF),
      ie: str(emit.IE),
      iest: str(emit.IEST),
      endereco: endereco(emit.enderEmit),
    },
    dest: {
      razao: str(dest.xNome),
      doc: str(dest.CNPJ ?? dest.CPF ?? dest.idEstrangeiro),
      ie: str(dest.IE),
      email: str(dest.email),
      endereco: endereco(dest.enderDest),
    },
    total: Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, n(v)])),
    transp: {
      modFrete: n(transp.modFrete ?? 9),
      nome: str(transporta.xNome),
      doc: str(transporta.CNPJ ?? transporta.CPF),
      ie: str(transporta.IE),
      endereco: str(transporta.xEnder),
      municipio: str(transporta.xMun),
      uf: str(transporta.UF),
      placa: str(transp.veicTransp?.placa),
      placaUf: str(transp.veicTransp?.UF),
      antt: str(transp.veicTransp?.RNTC),
      volumes: {
        quantidade: vol.length ? String(somaVol('qVol') || '') : '',
        especie: str(vol[0]?.esp),
        marca: str(vol[0]?.marca),
        numeracao: str(vol[0]?.nVol),
        pesoBruto: somaVol('pesoB'),
        pesoLiquido: somaVol('pesoL'),
      },
    },
    fatura: cobr?.fat
      ? { numero: str(cobr.fat.nFat), valorOriginal: n(cobr.fat.vOrig), valorDesconto: n(cobr.fat.vDesc), valorLiquido: n(cobr.fat.vLiq) }
      : null,
    duplicatas: arr(cobr?.dup).map((d: any) => ({ numero: str(d.nDup), vencimento: str(d.dVenc), valor: n(d.vDup) })),
    pagamentos: arr(inf.pag?.detPag).map((p: any) => ({ tPag: str(p.tPag), valor: n(p.vPag) })),
    produtos,
    infCpl: str(inf.infAdic?.infCpl),
    infAdFisco: str(inf.infAdic?.infAdFisco),
    protocolo: prot ? { numero: str(prot.nProt), data: str(prot.dhRecbto) } : null,
  }
}

// ─── Formatação ─────────────────────────────────────────────────────────────────

const fmt = (v: number, casas = 2) =>
  v.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })
const dig = (s: string) => s.replace(/\D/g, '')
export function fmtDoc(doc: string): string {
  const d = dig(doc)
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  return doc
}
const fmtCep = (c: string) => (dig(c).length === 8 ? dig(c).replace(/^(\d{5})(\d{3})$/, '$1-$2') : c)
const fmtChave = (c: string) => dig(c).replace(/(\d{4})(?=\d)/g, '$1 ')
/** "2026-12-08T10:15:00-03:00" → data e hora como escritas no XML (sem conversão de fuso). */
function dataHora(dh: string): { data: string; hora: string } {
  const m = dh.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}:\d{2}))?/)
  if (!m) return { data: '', hora: '' }
  return { data: `${m[3]}/${m[2]}/${m[1]}`, hora: m[4] ?? '' }
}
const fmtData = (d: string) => dataHora(d).data
const FRETE: Record<number, string> = {
  0: '0-Por conta do Rem',
  1: '1-Por conta do Dest',
  2: '2-Por conta de Terceiros',
  3: '3-Próprio por conta do Rem',
  4: '4-Próprio por conta do Dest',
  9: '9-Sem Transporte',
}
const TPAG: Record<string, string> = {
  '01': 'Dinheiro', '02': 'Cheque', '03': 'Cartão de Crédito', '04': 'Cartão de Débito', '05': 'Crédito Loja',
  '10': 'Vale Alimentação', '11': 'Vale Refeição', '12': 'Vale Presente', '13': 'Vale Combustível', '15': 'Boleto Bancário',
  '16': 'Depósito Bancário', '17': 'PIX', '18': 'Transferência', '19': 'Fidelidade', '90': 'Sem pagamento', '99': 'Outros',
}

// ─── Desenho ────────────────────────────────────────────────────────────────────

type Doc = InstanceType<typeof PDFDocument>

const PW = 595.28
const PH = 841.89
const M = 14
const W = PW - M * 2
const ROTULO = 5.2
const VALOR = 7.6
const H = 19 // altura padrão de um campo

function caixa(doc: Doc, x: number, y: number, w: number, h: number) {
  doc.lineWidth(0.5).rect(x, y, w, h).stroke()
}

/** Campo do DANFE: rótulo pequeno no topo e valor embaixo. */
function campo(
  doc: Doc,
  x: number,
  y: number,
  w: number,
  h: number,
  rotulo: string,
  valor: string,
  o: { align?: 'left' | 'right' | 'center'; bold?: boolean; size?: number } = {},
) {
  caixa(doc, x, y, w, h)
  doc.font('Helvetica').fontSize(ROTULO).fillColor('black').text(rotulo, x + 2, y + 1.5, { width: w - 4, lineBreak: false, ellipsis: true })
  doc.font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.size ?? VALOR)
  doc.text(valor ?? '', x + 2, y + h - (o.size ?? VALOR) - 3, { width: w - 4, align: o.align ?? 'left', lineBreak: false, ellipsis: true })
}

function titulo(doc: Doc, y: number, texto: string): number {
  doc.font('Helvetica-Bold').fontSize(6).text(texto, M, y + 1, { lineBreak: false })
  return y + 8
}

/** Linha de campos com larguras proporcionais que somam W. */
function linha(doc: Doc, y: number, campos: Array<[string, string, number, ('left' | 'right' | 'center')?, boolean?]>, h = H): number {
  const total = campos.reduce((t, c) => t + c[2], 0)
  let x = M
  campos.forEach(([rot, val, peso, align, bold], i) => {
    const w = i === campos.length - 1 ? M + W - x : (W * peso) / total
    campo(doc, x, y, w, h, rot, val, { align, bold })
    x += w
  })
  return y + h
}

function imagemDoLogo(logo: string | null | undefined): Buffer | null {
  if (!logo) return null
  const m = logo.match(/^data:image\/(png|jpe?g);base64,(.+)$/i)
  try {
    if (m) return Buffer.from(m[2], 'base64')
    if (/^[A-Za-z0-9+/=\s]+$/.test(logo) && logo.length > 100) return Buffer.from(logo, 'base64')
  } catch { /* logo inválido: sem logo */ }
  return null
}

const COLS: Array<{ rot: string; w: number; align: 'left' | 'right' | 'center' }> = [
  { rot: 'CÓDIGO PRODUTO', w: 50, align: 'left' },
  { rot: 'DESCRIÇÃO DO PRODUTO / SERVIÇO', w: 140, align: 'left' },
  { rot: 'NCM/SH', w: 38, align: 'center' },
  { rot: 'O/CST', w: 25, align: 'center' },
  { rot: 'CFOP', w: 25, align: 'center' },
  { rot: 'UN', w: 20, align: 'center' },
  { rot: 'QUANT.', w: 40, align: 'right' },
  { rot: 'VALOR UNIT.', w: 40, align: 'right' },
  { rot: 'VALOR TOTAL', w: 42, align: 'right' },
  { rot: 'B.CÁLC ICMS', w: 40, align: 'right' },
  { rot: 'VALOR ICMS', w: 35, align: 'right' },
  { rot: 'VALOR IPI', w: 30, align: 'right' },
  { rot: 'ALÍQ. ICMS', w: 20, align: 'right' },
  { rot: 'ALÍQ. IPI', w: 20, align: 'right' },
]
const escalaCols = W / COLS.reduce((t, c) => t + c.w, 0)
const FONTE_ITEM = 6.2

function valoresProduto(p: DanfeProduto): string[] {
  return [
    p.codigo,
    p.descricao,
    p.ncm,
    p.oCst,
    p.cfop,
    p.unidade,
    fmt(p.quantidade, 4),
    fmt(p.valorUnitario, 4),
    fmt(p.valorTotal),
    fmt(p.bcIcms),
    fmt(p.valorIcms),
    fmt(p.valorIpi),
    fmt(p.aliqIcms),
    fmt(p.aliqIpi),
  ]
}

function alturaProduto(doc: Doc, p: DanfeProduto): number {
  doc.font('Helvetica').fontSize(FONTE_ITEM)
  const vals = valoresProduto(p)
  let h = 0
  COLS.forEach((c, i) => {
    if (i <= 1) h = Math.max(h, doc.heightOfString(vals[i], { width: c.w * escalaCols - 3 }))
  })
  return Math.max(h, FONTE_ITEM + 1) + 3
}

export interface OpcoesDanfe {
  preVisualizacao?: boolean
  logo?: string | null
  /** Nome do sistema no rodapé. */
  sistema?: string
}

export async function gerarDanfeRetrato(d: DanfeDados, op: OpcoesDanfe = {}): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false, info: { Title: `DANFE - NF-e ${d.numero}`, Author: d.emit.razao } })
  const chunks: Buffer[] = []
  doc.on('data', (c: Buffer) => chunks.push(c))
  const pronto = new Promise<Buffer>((res, rej) => {
    doc.on('end', () => res(Buffer.concat(chunks)))
    doc.on('error', rej)
  })

  let barras: Buffer | null = null
  if (dig(d.chave).length === 44) {
    try {
      barras = await bwipjs.toBuffer({ bcid: 'code128', text: dig(d.chave), scale: 3, height: 10, includetext: false })
    } catch { barras = null }
  }
  const logo = imagemDoLogo(op.logo)

  // ── Paginação dos itens ──
  const ALT_RODAPE_P1 = 92 // dados adicionais (só na 1ª folha)
  const LIMITE = PH - M - 10
  doc.addPage({ size: 'A4', margin: 0 })
  const alturas = d.produtos.map((p) => alturaProduto(doc, p))
  // Posições fixas do layout (ver o desenho abaixo): itens da folha 1 começam depois de canhoto,
  // cabeçalho, destinatário, fatura, imposto e transporte; nas demais, logo após o cabeçalho.
  const linhasDup = Math.ceil(Math.min(d.duplicatas.length, 14) / 7)
  const inicioItensP1 = 446 + (linhasDup ? linhasDup * 24 - 14 : 0)
  const inicioItensPn = 190
  const limiteItensP1 = LIMITE - ALT_RODAPE_P1 - 10
  const paginas: number[][] = [[]]
  let disponivel = limiteItensP1 - inicioItensP1
  alturas.forEach((h, idx) => {
    if (h > disponivel && paginas[paginas.length - 1].length > 0) {
      paginas.push([])
      disponivel = LIMITE - inicioItensPn
    }
    paginas[paginas.length - 1].push(idx)
    disponivel -= h
  })
  const totalFolhas = paginas.length

  const marca = () => {
    if (!op.preVisualizacao && d.ambiente !== 2) return
    doc.save()
    doc.rotate(-35, { origin: [PW / 2, PH / 2] })
    doc.font('Helvetica-Bold').fontSize(46).fillColor('#c0392b').opacity(0.15)
    doc.text(op.preVisualizacao ? 'SEM VALOR FISCAL' : 'HOMOLOGAÇÃO', 0, PH / 2 - 40, { width: PW, align: 'center', lineBreak: false })
    doc.fontSize(20).text(op.preVisualizacao ? 'PRÉ-VISUALIZAÇÃO' : 'SEM VALOR FISCAL', 0, PH / 2 + 14, { width: PW, align: 'center', lineBreak: false })
    doc.restore()
    doc.opacity(1).fillColor('black')
  }

  const emi = dataHora(d.dhEmi)
  const sai = dataHora(d.dhSaiEnt)

  const cabecalho = (folha: number, y0: number): number => {
    let y = y0
    // Emitente
    const wEmit = 232
    const wDanfe = 100
    const wChave = W - wEmit - wDanfe
    const hCab = 112
    caixa(doc, M, y, wEmit, hCab)
    doc.font('Helvetica').fontSize(ROTULO).text('IDENTIFICAÇÃO DO EMITENTE', M + 2, y + 2, { width: wEmit - 4, align: 'center' })
    let yt = y + 12
    let xt = M + 4
    let wt = wEmit - 8
    if (logo) {
      try {
        doc.image(logo, M + 4, y + 14, { fit: [70, 60], align: 'center', valign: 'center' })
        xt = M + 78
        wt = wEmit - 82
      } catch { /* sem logo */ }
    }
    const e = d.emit.endereco
    doc.font('Helvetica-Bold').fontSize(9).text(d.emit.razao, xt, yt + 4, { width: wt, align: 'center' })
    yt = doc.y + 3
    doc.font('Helvetica').fontSize(6.8)
    const linhas = [
      [e.logradouro, e.numero, e.complemento].filter(Boolean).join(', '),
      [e.bairro, fmtCep(e.cep)].filter(Boolean).join(' - '),
      [e.municipio, e.uf].filter(Boolean).join(' - '),
      e.fone ? `Fone: ${e.fone}` : '',
    ].filter(Boolean)
    doc.text(linhas.join('\n'), xt, yt, { width: wt, align: 'center' })

    // Quadro DANFE
    const xD = M + wEmit
    caixa(doc, xD, y, wDanfe, hCab)
    doc.font('Helvetica-Bold').fontSize(13).text('DANFE', xD, y + 6, { width: wDanfe, align: 'center' })
    doc.font('Helvetica').fontSize(6.2).text('DOCUMENTO AUXILIAR DA\nNOTA FISCAL ELETRÔNICA', xD + 2, y + 22, { width: wDanfe - 4, align: 'center' })
    doc.fontSize(6.8).text('0 - ENTRADA\n1 - SAÍDA', xD + 10, y + 46, { width: 55 })
    caixa(doc, xD + 70, y + 46, 16, 16)
    doc.font('Helvetica-Bold').fontSize(11).text(String(d.tpNF), xD + 70, y + 49, { width: 16, align: 'center' })
    doc.fontSize(8.5).text(`Nº ${String(d.numero).padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1.$2.$3')}`, xD, y + 70, { width: wDanfe, align: 'center' })
    doc.text(`SÉRIE ${String(d.serie).padStart(3, '0')}`, xD, y + 82, { width: wDanfe, align: 'center' })
    doc.font('Helvetica').fontSize(7.5).text(`FOLHA ${folha}/${totalFolhas}`, xD, y + 96, { width: wDanfe, align: 'center' })

    // Código de barras + chave
    const xC = xD + wDanfe
    caixa(doc, xC, y, wChave, 44)
    if (barras) doc.image(barras, xC + 8, y + 5, { width: wChave - 16, height: 34 })
    campo(doc, xC, y + 44, wChave, 22, 'CHAVE DE ACESSO', fmtChave(d.chave), { align: 'center', bold: true, size: 8 })
    caixa(doc, xC, y + 66, wChave, hCab - 66)
    doc.font('Helvetica').fontSize(7.2).text(
      'Consulta de autenticidade no portal nacional da NF-e www.nfe.fazenda.gov.br/portal ou no site da Sefaz Autorizadora',
      xC + 6, y + 76, { width: wChave - 12, align: 'center' },
    )
    y += hCab

    // Natureza / protocolo
    const protocolo = op.preVisualizacao
      ? 'PRÉ-VISUALIZAÇÃO — NOTA NÃO TRANSMITIDA'
      : d.protocolo
        ? `${d.protocolo.numero} - ${dataHora(d.protocolo.data).data} ${dataHora(d.protocolo.data).hora}`
        : ''
    y = linha(doc, y, [
      ['NATUREZA DA OPERAÇÃO', d.naturezaOp, 332],
      ['PROTOCOLO DE AUTORIZAÇÃO DE USO', protocolo, wChave, 'center', true],
    ])
    y = linha(doc, y, [
      ['INSCRIÇÃO ESTADUAL', d.emit.ie, 1],
      ['INSCRIÇÃO ESTADUAL DO SUBST. TRIBUT.', d.emit.iest, 1],
      ['CNPJ', fmtDoc(d.emit.cnpj), 1],
    ])
    return y
  }

  const cabecalhoItens = (y: number): number => {
    y = titulo(doc, y, 'DADOS DO PRODUTO / SERVIÇO')
    let x = M
    const h = 14
    doc.font('Helvetica').fontSize(5)
    for (const c of COLS) {
      const w = c.w * escalaCols
      caixa(doc, x, y, w, h)
      doc.text(c.rot, x + 1, y + 2, { width: w - 2, align: 'center', height: h - 2 })
      x += w
    }
    return y + h
  }

  const desenharItens = (indices: number[], y: number, limite: number): void => {
    const topo = y
    doc.font('Helvetica').fontSize(FONTE_ITEM)
    for (const idx of indices) {
      const p = d.produtos[idx]
      const vals = valoresProduto(p)
      let x = M
      COLS.forEach((c, i) => {
        const w = c.w * escalaCols
        doc.text(vals[i], x + 1.5, y + 1.5, { width: w - 3, align: c.align })
        x += w
      })
      y += alturas[idx]
      doc.lineWidth(0.2).strokeColor('#bbbbbb').moveTo(M, y).lineTo(M + W, y).stroke().strokeColor('black').lineWidth(0.5)
    }
    // Colunas até o fim da área dos itens
    let x = M
    for (const c of COLS) {
      const w = c.w * escalaCols
      caixa(doc, x, topo, w, limite - topo)
      x += w
    }
  }

  // ── Folha 1 ──
  marca()
  let y = M
  // Canhoto
  const hCanhoto = 44
  const wNum = 96
  caixa(doc, M, y, W - wNum, 22)
  doc.font('Helvetica').fontSize(6).text(
    `RECEBEMOS DE ${d.emit.razao.toUpperCase()} OS PRODUTOS E/OU SERVIÇOS CONSTANTES DA NOTA FISCAL ELETRÔNICA INDICADA ABAIXO. ` +
      `EMISSÃO: ${emi.data}  VALOR TOTAL: R$ ${fmt(d.total.vNF ?? 0)}  DESTINATÁRIO: ${d.dest.razao}`,
    M + 3, y + 3, { width: W - wNum - 6, height: 18 },
  )
  campo(doc, M, y + 22, 110, 22, 'DATA DE RECEBIMENTO', '')
  campo(doc, M + 110, y + 22, W - wNum - 110, 22, 'IDENTIFICAÇÃO E ASSINATURA DO RECEBEDOR', '')
  caixa(doc, M + W - wNum, y, wNum, hCanhoto)
  doc.font('Helvetica-Bold').fontSize(11).text('NF-e', M + W - wNum, y + 5, { width: wNum, align: 'center' })
  doc.fontSize(8.5).text(`Nº ${String(d.numero).padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1.$2.$3')}`, M + W - wNum, y + 20, { width: wNum, align: 'center' })
  doc.text(`SÉRIE ${String(d.serie).padStart(3, '0')}`, M + W - wNum, y + 31, { width: wNum, align: 'center' })
  y += hCanhoto + 4
  doc.lineWidth(0.5).dash(3, { space: 2 }).moveTo(M, y).lineTo(M + W, y).stroke().undash()
  y += 4

  y = cabecalho(1, y)

  // Destinatário
  const de = d.dest.endereco
  y = titulo(doc, y + 2, 'DESTINATÁRIO / REMETENTE')
  y = linha(doc, y, [['NOME / RAZÃO SOCIAL', d.dest.razao, 335, 'left', true], ['CNPJ / CPF', fmtDoc(d.dest.doc), 150, 'center'], ['DATA DA EMISSÃO', emi.data, 80, 'center']])
  y = linha(doc, y, [
    ['ENDEREÇO', [de.logradouro, de.numero, de.complemento].filter(Boolean).join(', '), 265],
    ['BAIRRO / DISTRITO', de.bairro, 150],
    ['CEP', fmtCep(de.cep), 70, 'center'],
    ['DATA DA SAÍDA/ENTRADA', sai.data, 80, 'center'],
  ])
  y = linha(doc, y, [
    ['MUNICÍPIO', de.municipio, 205],
    ['FONE / FAX', de.fone, 110],
    ['UF', de.uf, 30, 'center'],
    ['INSCRIÇÃO ESTADUAL', d.dest.ie, 140],
    ['HORA DA SAÍDA/ENTRADA', sai.hora, 80, 'center'],
  ])

  // Fatura / duplicatas
  y = titulo(doc, y + 2, 'FATURA / DUPLICATA')
  if (d.duplicatas.length) {
    const porLinha = 7
    const wd = W / porLinha
    const hd = 24
    d.duplicatas.slice(0, porLinha * 2).forEach((dp, i) => {
      const xx = M + (i % porLinha) * wd
      const yy = y + Math.floor(i / porLinha) * hd
      caixa(doc, xx, yy, wd, hd)
      doc.font('Helvetica').fontSize(5.6)
      doc.text(`Núm.: ${dp.numero}`, xx + 2, yy + 2, { width: wd - 4, lineBreak: false })
      doc.text(`Venc.: ${fmtData(dp.vencimento)}`, xx + 2, yy + 9, { width: wd - 4, lineBreak: false })
      doc.font('Helvetica-Bold').text(`Valor: R$ ${fmt(dp.valor)}`, xx + 2, yy + 16, { width: wd - 4, lineBreak: false })
    })
    y += Math.ceil(Math.min(d.duplicatas.length, porLinha * 2) / porLinha) * hd
  } else {
    const pag = d.pagamentos.map((p) => `${TPAG[p.tPag] ?? p.tPag}: R$ ${fmt(p.valor)}`).join('   ')
    caixa(doc, M, y, W, 14)
    doc.font('Helvetica').fontSize(6.5).text(pag || 'PAGAMENTO À VISTA', M + 3, y + 4, { width: W - 6, lineBreak: false })
    y += 14
  }

  // Cálculo do imposto
  const t = d.total
  y = titulo(doc, y + 2, 'CÁLCULO DO IMPOSTO')
  y = linha(doc, y, [
    ['BASE DE CÁLC. DO ICMS', fmt(t.vBC ?? 0), 1, 'right'],
    ['VALOR DO ICMS', fmt(t.vICMS ?? 0), 1, 'right'],
    ['BASE DE CÁLC. ICMS S.T.', fmt(t.vBCST ?? 0), 1, 'right'],
    ['VALOR DO ICMS SUBST.', fmt(t.vST ?? 0), 1, 'right'],
    ['V. IMP. IMPORTAÇÃO', fmt(t.vII ?? 0), 1, 'right'],
    ['V. ICMS UF REMET.', fmt(t.vICMSUFRemet ?? 0), 1, 'right'],
    ['V. FCP UF DEST.', fmt(t.vFCPUFDest ?? 0), 1, 'right'],
    ['V. TOTAL PRODUTOS', fmt(t.vProd ?? 0), 1, 'right', true],
  ])
  y = linha(doc, y, [
    ['VALOR DO FRETE', fmt(t.vFrete ?? 0), 1, 'right'],
    ['VALOR DO SEGURO', fmt(t.vSeg ?? 0), 1, 'right'],
    ['DESCONTO', fmt(t.vDesc ?? 0), 1, 'right'],
    ['OUTRAS DESPESAS', fmt(t.vOutro ?? 0), 1, 'right'],
    ['VALOR TOTAL IPI', fmt(t.vIPI ?? 0), 1, 'right'],
    ['V. ICMS UF DEST.', fmt(t.vICMSUFDest ?? 0), 1, 'right'],
    ['V. TOT. TRIB.', fmt(t.vTotTrib ?? 0), 1, 'right'],
    ['V. TOTAL DA NOTA', fmt(t.vNF ?? 0), 1, 'right', true],
  ])

  // Transportador / volumes
  const tr = d.transp
  y = titulo(doc, y + 2, 'TRANSPORTADOR / VOLUMES TRANSPORTADOS')
  y = linha(doc, y, [
    ['NOME / RAZÃO SOCIAL', tr.nome, 190],
    ['FRETE POR CONTA', FRETE[tr.modFrete] ?? String(tr.modFrete), 90],
    ['CÓDIGO ANTT', tr.antt, 60],
    ['PLACA DO VEÍCULO', tr.placa, 60],
    ['UF', tr.placaUf, 25, 'center'],
    ['CNPJ / CPF', fmtDoc(tr.doc), 140],
  ])
  y = linha(doc, y, [
    ['ENDEREÇO', tr.endereco, 255],
    ['MUNICÍPIO', tr.municipio, 150],
    ['UF', tr.uf, 25, 'center'],
    ['INSCRIÇÃO ESTADUAL', tr.ie, 135],
  ])
  const v = tr.volumes
  y = linha(doc, y, [
    ['QUANTIDADE', v.quantidade, 70, 'right'],
    ['ESPÉCIE', v.especie, 100],
    ['MARCA', v.marca, 100],
    ['NUMERAÇÃO', v.numeracao, 95],
    ['PESO BRUTO', v.pesoBruto ? fmt(v.pesoBruto, 3) : '', 100, 'right'],
    ['PESO LÍQUIDO', v.pesoLiquido ? fmt(v.pesoLiquido, 3) : '', 100, 'right'],
  ])

  // Itens da folha 1
  y = cabecalhoItens(y + 2)
  desenharItens(paginas[0], y, limiteItensP1)

  // Dados adicionais (folha 1)
  let yA = limiteItensP1 + 2
  yA = titulo(doc, yA, 'DADOS ADICIONAIS')
  const hA = LIMITE - yA
  const wInf = W * 0.66
  caixa(doc, M, yA, wInf, hA)
  caixa(doc, M + wInf, yA, W - wInf, hA)
  doc.font('Helvetica').fontSize(ROTULO).text('INFORMAÇÕES COMPLEMENTARES', M + 2, yA + 1.5)
  doc.text('RESERVADO AO FISCO', M + wInf + 2, yA + 1.5)
  const infCpl = [
    op.preVisualizacao ? 'PRÉ-VISUALIZAÇÃO: nota não assinada e não transmitida à SEFAZ. SEM VALOR FISCAL.' : '',
    d.ambiente === 2 ? 'NF-e emitida em ambiente de homologação - sem valor fiscal.' : '',
    d.infCpl,
    d.dest.email ? `E-mail do destinatário: ${d.dest.email}` : '',
  ].filter(Boolean).join('\n')
  doc.fontSize(6).text(infCpl, M + 3, yA + 9, { width: wInf - 6, height: hA - 11, ellipsis: true })
  if (d.infAdFisco) doc.text(d.infAdFisco, M + wInf + 3, yA + 9, { width: W - wInf - 6, height: hA - 11, ellipsis: true })

  const rodape = () => {
    const agora = new Date()
    const txt = `Impresso em ${agora.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} às ${agora.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`
    doc.font('Helvetica').fontSize(5.5).text(txt, M, PH - M - 6, { width: W / 2, lineBreak: false })
    doc.text(op.sistema ?? 'Vizor ERP', M + W / 2, PH - M - 6, { width: W / 2, align: 'right', lineBreak: false })
  }
  rodape()

  // ── Folhas seguintes ──
  for (let f = 1; f < paginas.length; f++) {
    doc.addPage({ size: 'A4', margin: 0 })
    marca()
    let yy = cabecalho(f + 1, M)
    yy = cabecalhoItens(yy + 4)
    desenharItens(paginas[f], yy, LIMITE)
    rodape()
  }

  doc.end()
  return pronto
}
