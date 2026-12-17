/**
 * Financeiro Onda 2 — CNAB 240 (remessa e retorno).
 * Layout FEBRABAN genérico (header arquivo/lote, segmentos P/Q na remessa;
 * segmentos T/U no retorno). Baixa automática idempotente por hash de arquivo.
 * Ajustes de banco específico entram na homologação do convênio.
 */
import crypto from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { ErroFinanceiro } from '../financeiro/conta-financeira.service'
import { baixarTitulo } from '../financeiro/titulo.service'

function pad(v: string | number, len: number, char = ' ', dir: 'L' | 'R' = 'L'): string {
  const s = String(v)
  return dir === 'L' ? s.padEnd(len, char).substring(0, len) : s.padStart(len, char).substring(0, len)
}
function num(v: string | number, len: number): string {
  return pad(String(v).replace(/\D/g, ''), len, '0', 'R')
}

const semAcento = (s: string | null | undefined) =>
  String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()

/** Parte variável do segmento Q (posições 18-240). Função pura, exportada p/ teste. */
export function segmentoQPagador(t: any): string {
  const c = t?.cliente
  const doc = String(c?.cpfCnpj ?? t?.parceiroDocLivre ?? '').replace(/\D/g, '')
  const tipoInsc = doc.length === 11 ? '1' : doc.length === 14 ? '2' : '0'
  const endereco = [c?.logradouro, c?.numero].filter(Boolean).join(', ')
  const cep = String(c?.cep ?? '').replace(/\D/g, '').padStart(8, '0').slice(-8)
  return (
    tipoInsc +
    num(doc || '0', 15) +
    pad(semAcento(c?.razaoSocial ?? t?.parceiroNomeLivre), 40) +
    pad(semAcento(endereco), 40) +
    pad(semAcento(c?.bairro), 15) +
    cep +
    pad(semAcento(c?.cidade), 15) +
    pad(semAcento(c?.uf), 2) +
    '0' + num('0', 15) + pad('', 40) + '000' + pad('', 20) + pad('', 8)
  )
}

/** Gera arquivo de remessa CNAB 240 para N boletos de um convênio. */
export async function gerarRemessa(prisma: PrismaClient, empresaId: string, convenioId: string, boletoIds: string[]) {
  const convenio = await prisma.convenioBancario.findFirst({ where: { id: convenioId, empresaId } })
  if (!convenio) throw new ErroFinanceiro(404, 'Convênio não encontrado')

  const boletos = await prisma.boleto.findMany({ where: { empresaId, convenioId, id: { in: boletoIds }, status: 'GERADO' } })
  if (boletos.length === 0) throw new ErroFinanceiro(422, 'Nenhum boleto elegível (status GERADO) para remessa')

  const seq = await prisma.remessaCnab.count({ where: { empresaId, convenioId } }) + 1
  const banco = num(convenio.banco, 3)
  const linhas: string[] = []

  // Header de Arquivo (registro tipo 0)
  linhas.push(banco + '0000' + '0' + pad('', 9) + '2' + num(convenio.conta, 14) + pad('', 5) + pad(convenio.beneficiario, 30) + pad('VIZOR ERP', 30) + pad('', 10) + '1' + num(seq, 6) + pad('', 111))

  // Header de Lote (registro tipo 1)
  linhas.push(banco + '0001' + '1' + 'R' + '01' + '  ' + '030' + ' ' + '2' + num(convenio.conta, 14) + pad('', 5) + pad(convenio.beneficiario, 30) + pad('', 140))

  // Pagador de cada boleto (segmento Q): cliente do título
  const titulos = await prisma.contaReceber.findMany({
    where: { empresaId, id: { in: boletos.map((b) => b.contaReceberId) } },
    select: {
      id: true, parceiroNomeLivre: true, parceiroDocLivre: true,
      cliente: { select: { razaoSocial: true, cpfCnpj: true, logradouro: true, numero: true, bairro: true, cep: true, cidade: true, uf: true } },
    },
  })
  const pagadorDe = new Map(titulos.map((t) => [t.id, t]))

  let seqReg = 1
  for (const b of boletos) {
    seqReg++
    // Segmento P (registro tipo 3)
    linhas.push(banco + '0001' + '3' + num(seqReg, 5) + 'P' + ' ' + '01' + num(convenio.agencia, 5) + num(convenio.conta, 12) + num(b.nossoNumero, 20) + pad(convenio.carteira ?? '1', 1) + num(b.nossoNumero, 15) + num((b.vencimento).toISOString().slice(0,10).replace(/-/g,''), 8).slice(-8) + num(Math.round(Number(b.valor.toString()) * 100), 15) + pad('', 110))
    seqReg++
    // Segmento Q (registro tipo 3) — dados do pagador (FEBRABAN 240: 18 tipo inscrição,
    // 19-33 inscrição, 34-73 nome, 74-113 endereço, 114-128 bairro, 129-136 CEP,
    // 137-151 cidade, 152-153 UF)
    linhas.push(banco + '0001' + '3' + num(seqReg, 5) + 'Q' + ' ' + '01' + segmentoQPagador(pagadorDe.get(b.contaReceberId)))
  }

  // Trailer de Lote (registro tipo 5)
  linhas.push(banco + '0001' + '5' + pad('', 9) + num(seqReg + 1, 6) + pad('', 217))
  // Trailer de Arquivo (registro tipo 9)
  linhas.push(banco + '9999' + '9' + pad('', 9) + num(1, 6) + num(seqReg + 3, 6) + pad('', 205))

  // Normaliza para 240 posições cada linha
  const conteudo = linhas.map((l) => l.padEnd(240, ' ').substring(0, 240)).join('\r\n')

  await prisma.$transaction(async (tx) => {
    await tx.remessaCnab.create({ data: { empresaId, convenioId, sequencial: seq, conteudo } })
    await tx.boleto.updateMany({ where: { id: { in: boletos.map((b) => b.id) } }, data: { status: 'REGISTRADO' } })
  })

  return { sequencial: seq, nomeArquivo: `CB${banco}_${String(seq).padStart(6, '0')}.REM`, conteudo, boletos: boletos.length }
}

/** Códigos de movimento de retorno FEBRABAN que significam pagamento. */
export const MOVIMENTOS_LIQUIDACAO = new Set(['06', '17'])

export interface OcorrenciaRetorno {
  nossoNumero: string
  movimento: string
  valorTitulo: number
  valorPago: number
  juros: number
  desconto: number
  abatimento: number
  outrasDespesas: number
  tarifa: number
  dataOcorrencia: Date | null
  dataCredito: Date | null
}

const centavos = (s: string) => {
  const n = Number(String(s ?? '').replace(/\D/g, '') || '0')
  return Math.round(n) / 100
}
const dataDDMMAAAA = (s: string): Date | null => {
  const t = String(s ?? '').replace(/\D/g, '')
  if (t.length !== 8 || t === '00000000') return null
  const d = new Date(`${t.slice(4, 8)}-${t.slice(2, 4)}-${t.slice(0, 2)}T12:00:00.000Z`)
  return isNaN(d.getTime()) ? null : d
}

/**
 * Lê o retorno CNAB 240 (FEBRABAN): junta o segmento T (movimento, nosso
 * número, valor do título, tarifa) com o U seguinte (juros, desconto,
 * abatimento, valor pago, datas). Função pura, exportada p/ teste.
 * Posições (1-based) do layout FEBRABAN 240 v10: T 16-17 movimento, 38-57 nosso
 * número, 82-96 valor, 199-213 tarifa; U 18-32 juros, 33-47 desconto, 48-62
 * abatimento, 78-92 valor pago, 108-122 outras despesas, 138-145 ocorrência,
 * 146-153 crédito.
 */
export function interpretarRetornoCnab240(conteudo: string): OcorrenciaRetorno[] {
  const linhas = conteudo.split(/\r?\n/).filter((l) => l.length >= 60)
  const out: OcorrenciaRetorno[] = []
  let atual: OcorrenciaRetorno | null = null
  for (const linha of linhas) {
    if (linha[7] !== '3') continue
    const seg = linha[13]
    if (seg === 'T') {
      if (atual) out.push(atual)
      const nn = linha.substring(37, 57).trim()
      atual = {
        nossoNumero: nn.replace(/^0+/, '') || nn,
        movimento: linha.substring(15, 17),
        valorTitulo: centavos(linha.substring(81, 96)),
        valorPago: 0,
        juros: 0,
        desconto: 0,
        abatimento: 0,
        outrasDespesas: 0,
        tarifa: centavos(linha.substring(198, 213)),
        dataOcorrencia: null,
        dataCredito: null,
      }
    } else if (seg === 'U' && atual) {
      atual.juros = centavos(linha.substring(17, 32))
      atual.desconto = centavos(linha.substring(32, 47))
      atual.abatimento = centavos(linha.substring(47, 62))
      atual.valorPago = centavos(linha.substring(77, 92))
      atual.outrasDespesas = centavos(linha.substring(107, 122))
      atual.dataOcorrencia = dataDDMMAAAA(linha.substring(137, 145))
      atual.dataCredito = dataDDMMAAAA(linha.substring(145, 153))
      out.push(atual)
      atual = null
    }
  }
  if (atual) out.push(atual)
  return out
}

/**
 * Processa arquivo de retorno CNAB 240: só os movimentos de LIQUIDAÇÃO (06/17)
 * baixam o título, pelo valor efetivamente pago (juros e desconto vindos do
 * banco). Demais movimentos (entrada confirmada, rejeição, baixa) viram
 * pendência informativa. Idempotente por hash do arquivo.
 */
export async function processarRetorno(prisma: PrismaClient, empresaId: string, conteudo: string) {
  const hash = crypto.createHash('sha256').update(conteudo).digest('hex')
  const jaProcessado = await prisma.retornoCnabProcessado.findFirst({ where: { empresaId, hashArquivo: hash } })
  if (jaProcessado) return { liquidados: 0, orfaos: 0, outrosMovimentos: 0, jaProcessado: true }

  let liquidados = 0
  let orfaos = 0
  let outrosMovimentos = 0

  for (const oc of interpretarRetornoCnab240(conteudo)) {
    const boleto = await prisma.boleto.findFirst({
      where: {
        empresaId,
        nossoNumero: { in: [oc.nossoNumero, oc.nossoNumero.padStart(10, '0'), oc.nossoNumero.padStart(20, '0')] },
        status: { in: ['GERADO', 'REGISTRADO'] },
      },
    })
    if (!MOVIMENTOS_LIQUIDACAO.has(oc.movimento)) {
      outrosMovimentos++
      if (oc.movimento === '03') {
        await prisma.pendenciaCobranca.create({ data: { empresaId, tipo: 'RETORNO_REJEITADO', detalhe: `Boleto nosso número ${oc.nossoNumero} rejeitado pelo banco (movimento 03)` } }).catch(() => {})
      }
      continue
    }
    if (!boleto) {
      orfaos++
      await prisma.pendenciaCobranca.create({ data: { empresaId, tipo: 'RETORNO_ORFAO', detalhe: `Nosso número ${oc.nossoNumero} não casou com boleto` } }).catch(() => {})
      continue
    }

    try {
      const valorBoleto = Number(boleto.valor.toString())
      const desconto = Number((oc.desconto + oc.abatimento).toFixed(2))
      const juros = Number((oc.juros + oc.outrasDespesas).toFixed(2))
      await baixarTitulo(prisma, empresaId, 'RECEBER', boleto.contaReceberId, {
        valor: valorBoleto,
        formaPagamento: 'BOLETO',
        contaFinanceiraId: undefined,
        data: oc.dataCredito ?? oc.dataOcorrencia ?? undefined,
        ...(juros > 0 ? { juros } : {}),
        ...(desconto > 0 ? { desconto } : {}),
        ...(oc.tarifa > 0 ? { tarifa: oc.tarifa } : {}),
      })
      await prisma.boleto.update({ where: { id: boleto.id }, data: { status: 'LIQUIDADO' } })
      liquidados++
      const esperado = Number((valorBoleto + juros - desconto).toFixed(2))
      if (oc.valorPago > 0 && Math.abs(oc.valorPago - esperado) > 0.01) {
        await prisma.pendenciaCobranca.create({
          data: { empresaId, tipo: 'RETORNO_DIVERGENTE', detalhe: `Nosso número ${oc.nossoNumero}: banco informou pago R$ ${oc.valorPago.toFixed(2)}, esperado R$ ${esperado.toFixed(2)}` },
        }).catch(() => {})
      }
    } catch {
      // título já baixado/cancelado — conta como órfão de negócio, não falha o lote
      orfaos++
    }
  }

  await prisma.retornoCnabProcessado.create({ data: { empresaId, hashArquivo: hash } })
  return { liquidados, orfaos, outrosMovimentos, jaProcessado: false }
}
