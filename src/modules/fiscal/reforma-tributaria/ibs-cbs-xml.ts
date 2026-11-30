/**
 * XML do grupo IBSCBS (item da NF-e/NFC-e e imp do CT-e) e do total IBSCBSTot da NF-e — função PURA.
 * Ordem dos campos conforme NT 2025.002 (NF-e) e NT 2025.001 (CT-e), conferida com os fontes ACBr:
 *   IBSCBS: CST, cClassTrib, gIBSCBS{vBC, gIBSUF{pIBSUF, vIBSUF}, gIBSMun{pIBSMun, vIBSMun}, vIBS, gCBS{pCBS, vCBS}}
 *   IBSCBSTot: vBCIBSCBS, gIBS{gIBSUF{vDif, vDevTrib, vIBSUF}, gIBSMun{vDif, vDevTrib, vIBSMun}, vIBS, vCredPres,
 *              vCredPresCondSus}, gCBS{vDif, vDevTrib, vCBS, vCredPres, vCredPresCondSus}
 */
import { CST_COM_VALORES, type GrupoIbsCbs } from './reforma-tributaria'

const d2 = (v: number) => (Math.round((v + Number.EPSILON) * 100) / 100).toFixed(2)
const d4 = (v: number) => v.toFixed(4)

export function buildGrupoIBSCBS(g: GrupoIbsCbs): string {
  let xml = '<IBSCBS>\n'
  xml += `<CST>${g.cst}</CST>\n`
  xml += `<cClassTrib>${g.cClassTrib}</cClassTrib>\n`
  if (CST_COM_VALORES.has(g.cst)) {
    xml += '<gIBSCBS>\n'
    xml += `<vBC>${d2(g.vBC)}</vBC>\n`
    xml += `<gIBSUF>\n<pIBSUF>${d4(g.pIBSUF)}</pIBSUF>\n<vIBSUF>${d2(g.vIBSUF)}</vIBSUF>\n</gIBSUF>\n`
    xml += `<gIBSMun>\n<pIBSMun>${d4(g.pIBSMun)}</pIBSMun>\n<vIBSMun>${d2(g.vIBSMun)}</vIBSMun>\n</gIBSMun>\n`
    xml += `<vIBS>${d2(g.vIBS)}</vIBS>\n`
    xml += `<gCBS>\n<pCBS>${d4(g.pCBS)}</pCBS>\n<vCBS>${d2(g.vCBS)}</vCBS>\n</gCBS>\n`
    xml += '</gIBSCBS>\n'
  }
  xml += '</IBSCBS>\n'
  return xml
}

export interface TotaisIbsCbs {
  vBC: number
  vIBSUF: number
  vIBSMun: number
  vIBS: number
  vCBS: number
}

export function somarIbsCbs(grupos: ReadonlyArray<GrupoIbsCbs | null | undefined>): TotaisIbsCbs | null {
  const validos = grupos.filter((g): g is GrupoIbsCbs => !!g)
  if (validos.length === 0) return null
  const r = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
  const t = { vBC: 0, vIBSUF: 0, vIBSMun: 0, vIBS: 0, vCBS: 0 }
  for (const g of validos) {
    t.vBC += g.vBC
    t.vIBSUF += g.vIBSUF
    t.vIBSMun += g.vIBSMun
    t.vCBS += g.vCBS
  }
  t.vBC = r(t.vBC)
  t.vIBSUF = r(t.vIBSUF)
  t.vIBSMun = r(t.vIBSMun)
  t.vIBS = r(t.vIBSUF + t.vIBSMun)
  t.vCBS = r(t.vCBS)
  return t
}

export function buildIBSCBSTot(t: TotaisIbsCbs): string {
  let xml = '<IBSCBSTot>\n'
  xml += `<vBCIBSCBS>${d2(t.vBC)}</vBCIBSCBS>\n`
  if (t.vIBS > 0) {
    xml += '<gIBS>\n'
    xml += `<gIBSUF>\n<vDif>0.00</vDif>\n<vDevTrib>0.00</vDevTrib>\n<vIBSUF>${d2(t.vIBSUF)}</vIBSUF>\n</gIBSUF>\n`
    xml += `<gIBSMun>\n<vDif>0.00</vDif>\n<vDevTrib>0.00</vDevTrib>\n<vIBSMun>${d2(t.vIBSMun)}</vIBSMun>\n</gIBSMun>\n`
    xml += `<vIBS>${d2(t.vIBS)}</vIBS>\n<vCredPres>0.00</vCredPres>\n<vCredPresCondSus>0.00</vCredPresCondSus>\n`
    xml += '</gIBS>\n'
  }
  if (t.vCBS > 0) {
    xml += '<gCBS>\n'
    xml += `<vDif>0.00</vDif>\n<vDevTrib>0.00</vDevTrib>\n<vCBS>${d2(t.vCBS)}</vCBS>\n<vCredPres>0.00</vCredPres>\n<vCredPresCondSus>0.00</vCredPresCondSus>\n`
    xml += '</gCBS>\n'
  }
  xml += '</IBSCBSTot>\n'
  return xml
}
