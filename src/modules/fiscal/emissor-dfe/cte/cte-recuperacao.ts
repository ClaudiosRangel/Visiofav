/**
 * Funções puras de apoio à recuperação de CT-e já autorizado na SEFAZ.
 *
 * Contexto: se uma transmissão é autorizada mas a resposta se perde (timeout, queda,
 * falha ao gravar), a nova tentativa gera outra chave de acesso para o mesmo número
 * e a SEFAZ responde cStat 539 ("Duplicidade de CT-e, com diferença na Chave de Acesso")
 * ou cStat 204 ("Duplicidade de CT-e", mesma chave). Em ambos os casos o CT-e JÁ está
 * autorizado: o correto é recuperar o protocolo, nunca emitir de novo.
 */

export const CSTAT_DUPLICIDADE = 204
export const CSTAT_DUPLICIDADE_CHAVE_DIFERENTE = 539

export interface DadosDuplicidade {
  /** Chave do CT-e que a SEFAZ já tem autorizado (só no 539) */
  chCTe?: string
  nProt?: string
  dhProt?: string
}

/** Extrai [chCTe=..][nProt=..][dhProt=..] do xMotivo da rejeição 539/204. */
export function extrairDadosDuplicidade(motivo: string | null | undefined): DadosDuplicidade {
  if (!motivo) return {}
  // Formato real da SEFAZ: "...[chCTe:3326...][nProt:3332...][dhAut:2026-12-21T16:20:16-03:00]"
  // (aceita também "=" como separador).
  const chave = motivo.match(/chCTe\s*[:=]\s*(\d{44})/i)?.[1]
  const nProt = motivo.match(/nProt\s*[:=]\s*(\d{10,20})/i)?.[1]
  const dhProt = motivo.match(/dh(?:Prot|Aut|Recbto)\s*[:=]\s*([0-9T:\-+.]+)/i)?.[1]
  return { chCTe: chave, nProt, dhProt }
}

export function isRejeicaoDuplicidade(cStat: number | null | undefined): boolean {
  return cStat === CSTAT_DUPLICIDADE || cStat === CSTAT_DUPLICIDADE_CHAVE_DIFERENTE
}

/** cCT (8 dígitos) da chave de 44 dígitos: posições 35..42. */
export function extrairCCTDaChave(chave: string | null | undefined): string | null {
  if (!chave || !/^\d{44}$/.test(chave)) return null
  return chave.substring(35, 43)
}

/** AAMM da chave (posições 2..5). */
function aammDaChave(chave: string): string {
  return chave.substring(2, 6)
}

function aammBrasilia(data: Date): string {
  const br = new Date(data.getTime() - 3 * 60 * 60 * 1000)
  return String(br.getUTCFullYear()).slice(2) + String(br.getUTCMonth() + 1).padStart(2, '0')
}

const JANELA_REUSO_DATA_MS = 24 * 60 * 60 * 1000

/**
 * Define o cCT e a data de emissão da transmissão.
 *
 * Se já houve tentativa anterior do MESMO documento (chave gravada), reutiliza o cCT
 * e, quando recente, a data de emissão: assim a chave não muda entre tentativas
 * (evita o 539) e o XML reenviado é igual ao da tentativa que pode ter sido autorizada.
 * Se o mês virou, a chave muda inevitavelmente (AAMM faz parte dela); nesse caso a
 * consulta prévia à SEFAZ (feita antes do envio) é a proteção.
 */
export function resolverIdentidadeTransmissao(params: {
  chaveAnterior: string | null | undefined
  dataEmissaoAnterior: Date | null | undefined
  agora: Date
  gerarCodigo: () => string
}): { cCT: string; dataEmissao: Date; reaproveitada: boolean } {
  const { chaveAnterior, dataEmissaoAnterior, agora, gerarCodigo } = params
  const cCTAnterior = extrairCCTDaChave(chaveAnterior)
  if (!cCTAnterior || !chaveAnterior) {
    return { cCT: gerarCodigo(), dataEmissao: agora, reaproveitada: false }
  }

  const dataRecente =
    dataEmissaoAnterior &&
    agora.getTime() - dataEmissaoAnterior.getTime() >= 0 &&
    agora.getTime() - dataEmissaoAnterior.getTime() < JANELA_REUSO_DATA_MS &&
    aammBrasilia(dataEmissaoAnterior) === aammDaChave(chaveAnterior)

  return {
    cCT: cCTAnterior,
    dataEmissao: dataRecente ? (dataEmissaoAnterior as Date) : agora,
    reaproveitada: true,
  }
}

/** Extrai o <cteProc>...</cteProc> de uma resposta de consulta, se a SEFAZ o devolveu. */
export function extrairCteProc(xmlRetorno: string | null | undefined): string | null {
  if (!xmlRetorno) return null
  const m = xmlRetorno.match(/<cteProc[\s\S]*?<\/cteProc>/)
  return m ? `<?xml version="1.0" encoding="UTF-8"?>${m[0]}` : null
}
