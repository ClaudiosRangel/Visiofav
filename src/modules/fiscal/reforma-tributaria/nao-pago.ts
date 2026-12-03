/**
 * Apuração assistida: o que NÃO foi pago (Reforma Tributária) — funções PURAS.
 *
 * Débitos (notas emitidas): o Fisco apura a CBS de cada documento e mostra quanto foi extinto (split payment,
 * pagamento antecipado, compensação). O que sobra é o saldo devedor, a recolher na guia do período.
 * Créditos (notas de compra): o crédito só é apropriado quando o fornecedor paga (LC 214, art. 47). O que está
 * "a apropriar" é crédito retido esperando o pagamento do fornecedor.
 * Notas emitidas que o Fisco ainda não processou também ficam como pendência (valor do Vizor).
 */
import type { ItemConferencia } from './conferencia-fisco'

export interface ItemNaoPago {
  chave: string
  numero?: number | null
  participante?: string | null
  apurado: number
  pago: number
  pendente: number
  situacao: 'SALDO_DEVEDOR' | 'NAO_PROCESSADO' | 'CREDITO_RETIDO'
}

export interface ResumoNaoPago {
  debitos: { apurado: number; extinto: number; saldoDevedor: number; naoProcessado: number; aRecolher: number; documentos: number }
  creditos: { apurado: number; apropriado: number; retido: number; documentos: number }
  itensDebito: ItemNaoPago[]
  itensCredito: ItemNaoPago[]
}

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

type Deb = Pick<ItemConferencia, 'chave' | 'situacao' | 'vizor' | 'fisco' | 'fiscoRealizado' | 'fiscoSaldo'> & { numero?: number | null; destinatario?: string | null }
type Cred = Pick<ItemConferencia, 'chave' | 'situacao' | 'vizor' | 'fisco' | 'fiscoRealizado' | 'fiscoAApropriar'> & { fornecedor?: string | null }

export function resumoNaoPago(debitos: readonly Deb[], creditos: readonly Cred[]): ResumoNaoPago {
  const itensDebito: ItemNaoPago[] = []
  let apurado = 0
  let extinto = 0
  let saldo = 0
  let naoProc = 0
  for (const d of debitos) {
    if (d.situacao === 'SO_VIZOR') {
      // Emitida e ainda não processada pela Receita: o valor do Vizor fica pendente até o Fisco apurar.
      if (d.vizor > 0) {
        naoProc += d.vizor
        itensDebito.push({ chave: d.chave, numero: d.numero, participante: d.destinatario, apurado: r2(d.vizor), pago: 0, pendente: r2(d.vizor), situacao: 'NAO_PROCESSADO' })
      }
      continue
    }
    apurado += d.fisco
    extinto += d.fiscoRealizado
    saldo += d.fiscoSaldo
    if (d.fiscoSaldo > 0.005) {
      itensDebito.push({ chave: d.chave, numero: d.numero, participante: d.destinatario, apurado: r2(d.fisco), pago: r2(d.fiscoRealizado), pendente: r2(d.fiscoSaldo), situacao: 'SALDO_DEVEDOR' })
    }
  }
  const itensCredito: ItemNaoPago[] = []
  let cApurado = 0
  let cApropriado = 0
  let cRetido = 0
  for (const c of creditos) {
    if (c.situacao === 'SO_VIZOR') continue
    cApurado += c.fisco
    cApropriado += c.fiscoRealizado
    cRetido += c.fiscoAApropriar
    if (c.fiscoAApropriar > 0.005) {
      itensCredito.push({ chave: c.chave, participante: c.fornecedor, apurado: r2(c.fisco), pago: r2(c.fiscoRealizado), pendente: r2(c.fiscoAApropriar), situacao: 'CREDITO_RETIDO' })
    }
  }
  itensDebito.sort((a, b) => b.pendente - a.pendente)
  itensCredito.sort((a, b) => b.pendente - a.pendente)
  return {
    debitos: {
      apurado: r2(apurado),
      extinto: r2(extinto),
      saldoDevedor: r2(saldo),
      naoProcessado: r2(naoProc),
      aRecolher: r2(saldo),
      documentos: itensDebito.length,
    },
    creditos: { apurado: r2(cApurado), apropriado: r2(cApropriado), retido: r2(cRetido), documentos: itensCredito.length },
    itensDebito,
    itensCredito,
  }
}
