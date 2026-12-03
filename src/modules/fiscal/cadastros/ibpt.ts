/**
 * Tabela do IBPT ("De Olho no Imposto", Lei 12.741/2012) — leitura do CSV oficial, função PURA.
 * Layout: codigo;ex;tipo;descricao;nacionalfederal;importadosfederal;estadual;municipal;vigenciainicio;vigenciafim;chave;versao;fonte
 * Só as linhas de NCM (tipo 0) interessam à NF-e de produto.
 */

export interface LinhaIbpt {
  ncm: string
  ex: string
  federalNacional: number
  federalImportado: number
  estadual: number
  municipal: number
  vigenciaInicio: Date | null
  vigenciaFim: Date | null
  chave: string
  versao: string
  fonte: string
}

const num = (v: string | undefined) => {
  const n = Number(String(v ?? '').trim().replace(',', '.'))
  return Number.isFinite(n) && n >= 0 ? n : 0
}
const data = (v: string | undefined): Date | null => {
  const m = String(v ?? '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  return m ? new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]))) : null
}

export function lerCsvIbpt(conteudo: string): { linhas: LinhaIbpt[]; ignoradas: number } {
  const linhas: LinhaIbpt[] = []
  let ignoradas = 0
  const texto = conteudo.replace(/^\uFEFF/, '')
  const partes = texto.split(/\r?\n/).filter((l) => l.trim() !== '')
  if (partes.length === 0) return { linhas, ignoradas }
  const cab = partes[0].toLowerCase().split(';').map((c) => c.trim())
  const idx = (n: string) => cab.indexOf(n)
  const temCab = idx('codigo') >= 0
  const pos = temCab
    ? {
        codigo: idx('codigo'), ex: idx('ex'), tipo: idx('tipo'), nac: idx('nacionalfederal'), imp: idx('importadosfederal'),
        est: idx('estadual'), mun: idx('municipal'), ini: idx('vigenciainicio'), fim: idx('vigenciafim'), chave: idx('chave'),
        versao: idx('versao'), fonte: idx('fonte'),
      }
    : { codigo: 0, ex: 1, tipo: 2, nac: 4, imp: 5, est: 6, mun: 7, ini: 8, fim: 9, chave: 10, versao: 11, fonte: 12 }
  for (const l of temCab ? partes.slice(1) : partes) {
    const c = l.split(';')
    const ncm = String(c[pos.codigo] ?? '').replace(/\D/g, '')
    const tipo = String(c[pos.tipo] ?? '0').trim()
    if (ncm.length !== 8 || tipo !== '0') {
      ignoradas++
      continue
    }
    linhas.push({
      ncm,
      ex: String(c[pos.ex] ?? '').trim(),
      federalNacional: num(c[pos.nac]),
      federalImportado: num(c[pos.imp]),
      estadual: num(c[pos.est]),
      municipal: num(c[pos.mun]),
      vigenciaInicio: data(c[pos.ini]),
      vigenciaFim: data(c[pos.fim]),
      chave: String(c[pos.chave] ?? '').trim().slice(0, 20),
      versao: String(c[pos.versao] ?? '').trim().slice(0, 20),
      fonte: String(c[pos.fonte] ?? '').trim().slice(0, 60) || 'IBPT',
    })
  }
  return { linhas, ignoradas }
}

/** Texto das informações complementares (Lei 12.741): total, federal, estadual e municipal + fonte. Puro. */
export function textoTributosAproximados(
  t: { federal: number; estadual: number; municipal: number; total: number },
  fonte: string,
  chave?: string | null,
): string {
  const m = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  return `Valor aproximado dos tributos: ${m(t.total)} (Federal ${m(t.federal)}, Estadual ${m(t.estadual)}, Municipal ${m(t.municipal)}). Fonte: ${fonte}${chave ? ` ${chave}` : ''}.`
}
