/**
 * Analisa XMLs autorizados de NF-e (pasta local, fora do git) e resume como cada operação foi emitida:
 * CFOP, grupos/CST de ICMS (com FCP), IPI (cEnq/CST), PIS/Cofins, IBS/CBS, totais, versão e responsável técnico.
 * Somente leitura. Uso: npx tsx scripts/analisar-xmls-nfe.ts [--pasta cartoon/xml-emitidas]
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { XMLParser } from 'fast-xml-parser'

const i = process.argv.indexOf('--pasta')
const pasta = i >= 0 ? process.argv[i + 1] : join('cartoon', 'xml-emitidas')
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false })
const lista = <T>(v: T | T[] | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v])

type Cont = Map<string, number>
const inc = (m: Cont, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n)
const porCfop = new Map<string, { itens: number; icms: Cont; ipi: Cont; pis: Cont; ibs: Cont }>()
const geral = { notas: 0, tpAmb: new Map() as Cont, versao: new Map() as Cont, finNFe: new Map() as Cont, respTec: 0, ibsTot: 0, vNFTot: 0, ufDest: new Map() as Cont, pag: new Map() as Cont, modFrete: new Map() as Cont }
const exemplos: string[] = []
const fcp: Cont = new Map()

for (const arq of readdirSync(pasta).filter((f) => f.toLowerCase().endsWith('.xml'))) {
  const doc = parser.parse(readFileSync(join(pasta, arq), 'utf8'))
  const nfe = doc.nfeProc?.NFe ?? doc.NFe
  const inf = nfe?.infNFe
  if (!inf) continue
  geral.notas++
  inc(geral.versao, String(inf['@versao']))
  inc(geral.tpAmb, String(inf.ide?.tpAmb))
  inc(geral.finNFe, String(inf.ide?.finNFe))
  inc(geral.ufDest, String(inf.dest?.enderDest?.UF ?? '-'))
  inc(geral.modFrete, String(inf.transp?.modFrete ?? '-'))
  for (const d of lista(inf.pag?.detPag)) inc(geral.pag, String((d as Record<string, unknown>).tPag))
  if (inf.infRespTec) geral.respTec++
  if (inf.total?.IBSCBSTot) geral.ibsTot++
  if (inf.total?.vNFTot) geral.vNFTot++
  for (const det of lista(inf.det)) {
    const cfop = String(det.prod?.CFOP)
    const c = porCfop.get(cfop) ?? { itens: 0, icms: new Map(), ipi: new Map(), pis: new Map(), ibs: new Map() }
    c.itens++
    const icms = det.imposto?.ICMS ?? {}
    const grupo = Object.keys(icms)[0] ?? '-'
    const g = icms[grupo] ?? {}
    const temFcp = g.pFCP != null ? ` pFCP=${g.pFCP}` : ''
    inc(c.icms, `${grupo} CST=${g.CST ?? g.CSOSN} pICMS=${g.pICMS ?? '-'}${temFcp}${g.pRedBC ? ` pRedBC=${g.pRedBC}` : ''}`)
    if (g.pFCP != null) inc(fcp, `${cfop} pICMS=${g.pICMS} pFCP=${g.pFCP}`)
    const ipi = det.imposto?.IPI
    if (ipi) {
      const t = ipi.IPITrib ? `IPITrib CST=${ipi.IPITrib.CST} pIPI=${ipi.IPITrib.pIPI}` : `IPINT CST=${ipi.IPINT?.CST}`
      inc(c.ipi, `cEnq=${ipi.cEnq} ${t}`)
    } else inc(c.ipi, 'sem IPI')
    const pis = det.imposto?.PIS ?? {}
    const pg = Object.keys(pis)[0] ?? '-'
    inc(c.pis, `${pg} CST=${pis[pg]?.CST} pPIS=${pis[pg]?.pPIS ?? '-'}`)
    const ib = det.imposto?.IBSCBS
    if (ib) {
      const gi = ib.gIBSCBS
      inc(c.ibs, `CST=${ib.CST} cClassTrib=${ib.cClassTrib} pCBS=${gi?.gCBS?.pCBS ?? '-'} pIBSUF=${gi?.gIBSUF?.pIBSUF ?? '-'} pIBSMun=${gi?.gIBSMun?.pIBSMun ?? '-'}`)
      if (exemplos.length < 2 && gi) {
        const vProd = Number(det.prod?.vProd ?? 0)
        exemplos.push(`${cfop}: vProd=${vProd} vICMS=${g.vICMS ?? 0} vPIS=${pis[pg]?.vPIS ?? 0} vCOFINS=${(Object.values(det.imposto?.COFINS ?? {})[0] as Record<string, unknown>)?.vCOFINS ?? 0} vFrete=${det.prod?.vFrete ?? 0} → vBC IBS/CBS=${gi.vBC} vCBS=${gi.gCBS?.vCBS} vIBSUF=${gi.gIBSUF?.vIBSUF}`)
      }
    } else inc(c.ibs, 'sem IBSCBS')
    porCfop.set(cfop, c)
  }
}

const mostra = (m: Cont) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `    ${n}× ${k}`).join('\n')
console.log(`Notas: ${geral.notas} | versão ${[...geral.versao.keys()].join(',')} | tpAmb ${[...geral.tpAmb.entries()].map(([k, n]) => `${k}:${n}`).join(' ')} | finNFe ${[...geral.finNFe.entries()].map(([k, n]) => `${k}:${n}`).join(' ')}`)
console.log(`infRespTec em ${geral.respTec} | IBSCBSTot em ${geral.ibsTot} | vNFTot em ${geral.vNFTot}`)
console.log(`UF destino: ${[...geral.ufDest.entries()].map(([k, n]) => `${k}:${n}`).join(' ')} | modFrete: ${[...geral.modFrete.entries()].map(([k, n]) => `${k}:${n}`).join(' ')} | tPag: ${[...geral.pag.entries()].map(([k, n]) => `${k}:${n}`).join(' ')}`)
console.log(`FCP: ${fcp.size ? mostra(fcp) : 'nenhum item com pFCP'}`)
for (const [cfop, c] of [...porCfop.entries()].sort((a, b) => b[1].itens - a[1].itens)) {
  console.log(`\nCFOP ${cfop} — ${c.itens} itens\n  ICMS:\n${mostra(c.icms)}\n  IPI:\n${mostra(c.ipi)}\n  PIS:\n${mostra(c.pis)}\n  IBS/CBS:\n${mostra(c.ibs)}`)
}
console.log(`\nExemplos de base IBS/CBS:\n  ${exemplos.join('\n  ')}`)
