/**
 * Conferência da NF-e de fornecedor (reunião 16/12/2026): "conferir se as
 * notas recebidas foram emitidas corretamente". Função PURA sobre o XML:
 *
 * - Item a item: vProd ≈ qCom × vUnCom; ICMS ≈ vBC × pICMS; IPI ≈ vBC × pIPI;
 *   PIS/COFINS ≈ vBC × alíquota (tolerância de R$ 0,02 por arredondamento).
 * - Totais: soma dos itens = totais declarados (ICMSTot) e vNF fecha pela
 *   fórmula da SEFAZ.
 * - CFOP x UF: 5xxx dentro do estado, 6xxx entre estados, 7xxx exterior.
 * - CRT do emitente x grupo de ICMS (Simples usa CSOSN).
 * - Duplicatas: soma das parcelas não pode passar do valor da nota.
 *
 * Não substitui o contador; aponta divergência para conferência humana.
 */

export interface DivergenciaNota {
  nivel: 'erro' | 'aviso'
  item?: number
  campo: string
  mensagem: string
  esperado?: number
  informado?: number
}

const TOL = 0.02

function tag(xml: string, nome: string): string | null {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${nome}>`))
  return m ? m[1].trim() : null
}
const num = (v: string | null) => (v === null || v === '' ? 0 : Number(v))
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

/** Primeiro subgrupo de ICMS/PIS/COFINS/IPI (ex.: <ICMS><ICMS00>...</ICMS00></ICMS>). */
function subgrupo(det: string, grupo: string): { nome: string; conteudo: string } | null {
  const g = tag(det, grupo)
  if (!g) return null
  const m = g.match(/<(?:\w+:)?(\w+)>([\s\S]*?)<\/(?:\w+:)?\1>/)
  return m ? { nome: m[1], conteudo: m[2] } : null
}

export function conferirNotaFornecedor(xml: string) {
  const div: DivergenciaNota[] = []
  if (!xml || !/<(?:\w+:)?infNFe/.test(xml)) {
    return { ok: false, divergencias: [{ nivel: 'erro' as const, campo: 'xml', mensagem: 'XML não é de uma NF-e' }], totaisCalculados: null }
  }
  const crt = tag(tag(xml, 'emit') ?? '', 'CRT')
  const ufEmit = tag(tag(xml, 'enderEmit') ?? '', 'UF')
  const ufDest = tag(tag(xml, 'enderDest') ?? '', 'UF')
  const idDest = tag(xml, 'idDest')

  const soma = { vProd: 0, vBC: 0, vICMS: 0, vIPI: 0, vPIS: 0, vCOFINS: 0, vST: 0, vFrete: 0, vSeg: 0, vDesc: 0, vOutro: 0, vFCPST: 0 }
  const reDet = /<(?:\w+:)?det\s+nItem="(\d+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?det>/g
  let m: RegExpExecArray | null
  while ((m = reDet.exec(xml))) {
    const n = Number(m[1])
    const det = m[2]
    const prod = tag(det, 'prod') ?? ''
    const q = num(tag(prod, 'qCom'))
    const vUn = num(tag(prod, 'vUnCom'))
    const vProd = num(tag(prod, 'vProd'))
    if (q > 0 && vUn > 0 && Math.abs(r2(q * vUn) - vProd) > Math.max(TOL, vProd * 0.0001)) {
      div.push({ nivel: 'erro', item: n, campo: 'vProd', mensagem: 'Valor do produto difere de quantidade × valor unitário', esperado: r2(q * vUn), informado: vProd })
    }
    soma.vProd += vProd
    soma.vFrete += num(tag(prod, 'vFrete'))
    soma.vSeg += num(tag(prod, 'vSeg'))
    soma.vDesc += num(tag(prod, 'vDesc'))
    soma.vOutro += num(tag(prod, 'vOutro'))

    const cfop = tag(prod, 'CFOP') ?? ''
    if (cfop && ufEmit && ufDest) {
      const esperado = idDest === '3' ? '7' : ufEmit === ufDest ? '5' : '6'
      if (cfop[0] !== esperado) {
        div.push({ nivel: 'aviso', item: n, campo: 'CFOP', mensagem: `CFOP ${cfop} incompatível com operação ${esperado === '5' ? 'dentro do estado' : esperado === '6' ? 'interestadual' : 'com o exterior'} (${ufEmit} → ${ufDest})` })
      }
    }

    const icms = subgrupo(det, 'ICMS')
    if (icms) {
      const simples = /^ICMSSN/.test(icms.nome)
      if (crt === '3' && simples) div.push({ nivel: 'aviso', item: n, campo: 'ICMS', mensagem: 'Emitente do regime normal (CRT 3) usando CSOSN do Simples' })
      if ((crt === '1' || crt === '4') && !simples) div.push({ nivel: 'aviso', item: n, campo: 'ICMS', mensagem: 'Emitente do Simples (CRT 1) usando CST do regime normal' })
      const vBC = num(tag(icms.conteudo, 'vBC'))
      const p = num(tag(icms.conteudo, 'pICMS'))
      const v = num(tag(icms.conteudo, 'vICMS'))
      if (vBC > 0 && p > 0 && Math.abs(r2((vBC * p) / 100) - v) > TOL) {
        div.push({ nivel: 'erro', item: n, campo: 'vICMS', mensagem: `ICMS não confere com base × alíquota (${p}%)`, esperado: r2((vBC * p) / 100), informado: v })
      }
      soma.vBC += vBC
      soma.vICMS += v
      soma.vST += num(tag(icms.conteudo, 'vICMSST'))
      soma.vFCPST += num(tag(icms.conteudo, 'vFCPST'))
    }
    const ipi = tag(det, 'IPI')
    if (ipi) {
      const trib = tag(ipi, 'IPITrib')
      if (trib) {
        const vBC = num(tag(trib, 'vBC'))
        const p = num(tag(trib, 'pIPI'))
        const v = num(tag(trib, 'vIPI'))
        if (vBC > 0 && p > 0 && Math.abs(r2((vBC * p) / 100) - v) > TOL) {
          div.push({ nivel: 'erro', item: n, campo: 'vIPI', mensagem: `IPI não confere com base × alíquota (${p}%)`, esperado: r2((vBC * p) / 100), informado: v })
        }
        soma.vIPI += v
      }
    }
    for (const [grupo, campoP, campoV, chave] of [['PIS', 'pPIS', 'vPIS', 'vPIS'], ['COFINS', 'pCOFINS', 'vCOFINS', 'vCOFINS']] as const) {
      const g = subgrupo(det, grupo)
      if (!g) continue
      const vBC = num(tag(g.conteudo, 'vBC'))
      const p = num(tag(g.conteudo, campoP))
      const v = num(tag(g.conteudo, campoV))
      if (vBC > 0 && p > 0 && Math.abs(r2((vBC * p) / 100) - v) > TOL) {
        div.push({ nivel: 'erro', item: n, campo: campoV, mensagem: `${grupo} não confere com base × alíquota (${p}%)`, esperado: r2((vBC * p) / 100), informado: v })
      }
      soma[chave] += v
    }
  }

  const tot = tag(xml, 'ICMSTot') ?? ''
  const declarado = (c: string) => num(tag(tot, c))
  for (const [c, v] of Object.entries(soma)) {
    const d = declarado(c)
    if (tag(tot, c) !== null && Math.abs(r2(v) - d) > TOL) {
      div.push({ nivel: 'erro', campo: c, mensagem: `Total ${c} da nota difere da soma dos itens`, esperado: r2(v), informado: d })
    }
  }
  const vNF = declarado('vNF')
  const vII = declarado('vII')
  const vNFCalc = r2(declarado('vProd') - declarado('vDesc') + declarado('vST') + declarado('vFCPST') + declarado('vFrete') + declarado('vSeg') + declarado('vOutro') + vII + declarado('vIPI') + declarado('vIPIDevol'))
  if (tot && Math.abs(vNFCalc - vNF) > TOL) {
    div.push({ nivel: 'erro', campo: 'vNF', mensagem: 'Valor total da nota não fecha com a soma dos componentes', esperado: vNFCalc, informado: vNF })
  }

  const dups = [...xml.matchAll(/<(?:\w+:)?vDup>([\d.]+)</g)].map((x) => Number(x[1]))
  const somaDup = r2(dups.reduce((s, v) => s + v, 0))
  if (dups.length && somaDup - vNF > TOL) {
    div.push({ nivel: 'erro', campo: 'dup', mensagem: 'Soma das duplicatas maior que o valor da nota', esperado: vNF, informado: somaDup })
  }
  if (dups.length && Math.abs(somaDup - vNF) > TOL && somaDup < vNF) {
    div.push({ nivel: 'aviso', campo: 'dup', mensagem: 'Duplicatas somam menos que a nota (verifique pagamento à vista/adiantado)', esperado: vNF, informado: somaDup })
  }

  return {
    ok: !div.some((d) => d.nivel === 'erro'),
    divergencias: div,
    totaisCalculados: Object.fromEntries(Object.entries(soma).map(([k, v]) => [k, r2(v)])),
  }
}
