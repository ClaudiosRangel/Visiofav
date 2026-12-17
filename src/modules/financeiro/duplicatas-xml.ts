/**
 * Leitura das duplicatas (`<cobr><dup>`) de um XML de NF-e.
 *
 * Fonte de verdade das parcelas de uma nota autorizada é o próprio XML: o
 * título do financeiro deve ter os MESMOS vencimentos e valores impressos no
 * DANFE (antes o título era gerado a 30×N dias e divergia da nota).
 *
 * Funções puras, sem Prisma. Usadas para NF-e de venda (contas a receber) e
 * para XML de fornecedor (contas a pagar).
 */

export interface DuplicataXml {
  numero: string
  vencimento: Date
  valor: number
}

function tag(bloco: string, nome: string): string | null {
  const m = bloco.match(new RegExp(`<(?:\\w+:)?${nome}>([^<]*)</(?:\\w+:)?${nome}>`))
  return m ? m[1].trim() : null
}

/**
 * Extrai as duplicatas do XML. Ignora duplicatas sem data válida ou com valor
 * <= 0. Ordena por vencimento. Retorna [] quando a nota não tem `<cobr>`.
 */
export function extrairDuplicatasXml(xml: string | null | undefined): DuplicataXml[] {
  if (!xml) return []
  const out: DuplicataXml[] = []
  const re = /<(?:\w+:)?dup>([\s\S]*?)<\/(?:\w+:)?dup>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const bloco = m[1]
    const dVenc = tag(bloco, 'dVenc')
    const vDup = Number(tag(bloco, 'vDup') ?? 'NaN')
    if (!dVenc || !/^\d{4}-\d{2}-\d{2}$/.test(dVenc) || !Number.isFinite(vDup) || vDup <= 0) continue
    // Meio-dia UTC: evita que o fuso desloque a data para o dia anterior
    const vencimento = new Date(`${dVenc}T12:00:00.000Z`)
    out.push({ numero: tag(bloco, 'nDup') ?? String(out.length + 1).padStart(3, '0'), vencimento, valor: vDup })
  }
  return out.sort((a, b) => a.vencimento.getTime() - b.vencimento.getTime())
}

/**
 * Confere se a soma das duplicatas bate com o valor esperado (tolerância de
 * 1 centavo por parcela). Usado para decidir se dá para confiar no XML.
 */
export function duplicatasConferemCom(dups: DuplicataXml[], valorEsperado: number): boolean {
  if (dups.length === 0) return false
  const soma = dups.reduce((s, d) => s + d.valor, 0)
  return Math.abs(soma - valorEsperado) <= 0.01 * dups.length + 0.001
}
