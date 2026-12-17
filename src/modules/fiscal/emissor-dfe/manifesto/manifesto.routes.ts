/**
 * Manifestação do Destinatário + busca de NF-e por chave (Distribuição DF-e).
 * Prefixo efetivo /api/fiscal (autenticação do plugin fiscal).
 *
 *   GET  /manifesto                         — NF-e recebidas (contra o CNPJ) e situação da manifestação
 *   POST /manifesto/:chave/:evento          — ciencia | confirmacao | desconhecimento | nao-realizada
 *   POST /manifesto/consultar-chave/:chave  — busca o XML pela chave (consChNFe); se só vier o resumo,
 *                                             registra a ciência e tenta de novo
 *
 * Eventos de manifestação vão ao Ambiente Nacional (cOrgao 91). O ambiente
 * vem do cadastro da empresa (ambienteNFe), nunca de variável de ambiente.
 */
import * as https from 'node:https'
import { gunzipSync } from 'node:zlib'
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../../../lib/prisma'
import { certificadoService } from '../../certificado/certificado.service'
import { criarSefazClient } from '../sefaz/sefaz-client'
import { AmbienteSefaz, ServicoSefaz, type SefazConfig } from '../sefaz/tipos'
import {
  registrarCiencia,
  confirmarOperacao,
  registrarDesconhecimento,
  registrarOperacaoNaoRealizada,
  TP_EVENTO_CIENCIA,
  TP_EVENTO_CONFIRMACAO,
  TP_EVENTO_DESCONHECIMENTO,
  TP_EVENTO_NAO_REALIZADA,
} from './manifesto-destinatario'

const URL_EVENTO_AN = {
  1: 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
  2: 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
} as const
const URL_DIST_AN = {
  1: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  2: 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
} as const

const SITUACAO: Record<string, string> = {
  [TP_EVENTO_CIENCIA]: 'CIENCIA',
  [TP_EVENTO_CONFIRMACAO]: 'CONFIRMADA',
  [TP_EVENTO_DESCONHECIMENTO]: 'DESCONHECIDA',
  [TP_EVENTO_NAO_REALIZADA]: 'NAO_REALIZADA',
}

const dig = (v: unknown) => String(v ?? '').replace(/\D/g, '')

async function contexto(empresaId: string) {
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } })
  if (!empresa) throw Object.assign(new Error('Empresa não encontrada'), { statusCode: 404 })
  const ambiente = (Number(empresa.ambienteNFe) === 1 ? 1 : 2) as 1 | 2
  const cert = await certificadoService.obterParaAssinatura(dig(empresa.cnpj), empresaId)
  return { empresa, ambiente, cert }
}

/** Lê os docZip (base64 + gzip) do retorno da distribuição. Função pura, exportada p/ teste. */
export function lerDocZips(xmlRetorno: string): Array<{ nsu: string; schema: string; xml: string }> {
  const out: Array<{ nsu: string; schema: string; xml: string }> = []
  const re = /<(?:\w+:)?docZip([^>]*)>([^<]+)<\/(?:\w+:)?docZip>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xmlRetorno))) {
    const attrs = m[1]
    const nsu = attrs.match(/NSU="(\d+)"/)?.[1] ?? ''
    const schema = attrs.match(/schema="([^"]+)"/)?.[1] ?? ''
    try {
      out.push({ nsu, schema, xml: gunzipSync(Buffer.from(m[2].trim(), 'base64')).toString('utf-8') })
    } catch {
      /* docZip corrompido: ignora */
    }
  }
  return out
}

function postSoap(url: string, acao: string, corpo: string, cert: { pfxBuffer: Buffer; senha: string }): Promise<string> {
  const u = new URL(url)
  const body = Buffer.from(corpo, 'utf-8')
  const agent = new https.Agent({ pfx: cert.pfxBuffer, passphrase: cert.senha, rejectUnauthorized: false, minVersion: 'TLSv1.2' })
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: u.hostname, port: 443, path: u.pathname, method: 'POST', agent, timeout: 30000,
        headers: { 'Content-Type': `application/soap+xml; charset=utf-8; action="${acao}"`, 'Content-Length': body.length },
      },
      (res) => {
        const partes: Buffer[] = []
        res.on('data', (c) => partes.push(c))
        res.on('end', () => resolve(Buffer.concat(partes).toString('utf-8')))
      },
    )
    req.on('timeout', () => req.destroy(new Error('Tempo esgotado na comunicação com a SEFAZ')))
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

async function consultarChave(empresaId: string, chave: string) {
  const { empresa, ambiente, cert } = await contexto(empresaId)
  const cUF = { RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17, MA: 21, PI: 22, CE: 23, RN: 24, PB: 25, PE: 26, AL: 27, SE: 28, BA: 29, MG: 31, ES: 32, RJ: 33, SP: 35, PR: 41, SC: 42, RS: 43, MS: 50, MT: 51, GO: 52, DF: 53 }[String(empresa.uf)] ?? 91
  const dist = `<distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>${ambiente}</tpAmb><cUFAutor>${cUF}</cUFAutor><CNPJ>${dig(empresa.cnpj)}</CNPJ><consChNFe><chNFe>${chave}</chNFe></consChNFe></distDFeInt>`
  const env = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe"><nfeDadosMsg>${dist}</nfeDadosMsg></nfeDistDFeInteresse></soap12:Body></soap12:Envelope>`
  const txt = await postSoap(URL_DIST_AN[ambiente], 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse', env, cert)
  const cStat = Number(txt.match(/<(?:\w+:)?cStat>(\d+)</)?.[1] ?? 0)
  const xMotivo = txt.match(/<(?:\w+:)?xMotivo>([^<]*)</)?.[1] ?? ''
  const docs = lerDocZips(txt)
  const completo = docs.find((d) => /procNFe/i.test(d.schema) || /<nfeProc/.test(d.xml))
  const resumo = docs.find((d) => /resNFe/i.test(d.schema))
  return { cStat, xMotivo, completo, resumo, empresa, ambiente, cert }
}

function deps(empresaId: string, ambiente: 1 | 2, cert: { pfxBuffer: Buffer; senha: string }) {
  const config: SefazConfig = {
    ambiente: ambiente === 1 ? AmbienteSefaz.PRODUCAO : AmbienteSefaz.HOMOLOGACAO,
    uf: 'AN',
    timeoutMs: 30000,
    maxRetentativas: 2,
    intervaloRetentativaMs: 3000,
    certificadoPfx: cert.pfxBuffer,
    certificadoSenha: cert.senha,
  } as SefazConfig
  const sefazClient = criarSefazClient(config, {
    resolverUrl: (_uf: string, servico: ServicoSefaz) => {
      if (servico !== ServicoSefaz.RECEPCAO_EVENTO) throw new Error(`Serviço não suportado na manifestação: ${servico}`)
      return URL_EVENTO_AN[ambiente]
    },
  })
  return { sefazClient, certificado: cert }
}

export async function manifestoRoutes(app: FastifyInstance) {
  app.get('/manifesto', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const q = z.object({
        situacao: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }).parse(request.query)
      const empresa = await prisma.empresa.findUnique({ where: { id: user.empresaId }, select: { cnpj: true } })
      const docs = await prisma.documentoFiscal.findMany({
        where: {
          empresaId: user.empresaId,
          tipo: 'NFE',
          tipoOperacao: 0,
          chaveAcesso: { not: null },
          status: { in: ['AUTORIZADO', 'ENTRADA_PENDENTE'] },
          NOT: { emitenteCnpj: dig(empresa?.cnpj) },
        },
        select: {
          id: true, chaveAcesso: true, emitenteRazao: true, emitenteCnpj: true, valorTotal: true, dataEmissao: true, status: true,
          eventos: { where: { status: 'REGISTRADO', tipoEvento: { in: Object.keys(SITUACAO) } }, orderBy: { dataEvento: 'desc' }, take: 1, select: { tipoEvento: true } },
        },
        orderBy: { dataEmissao: 'desc' },
        take: 2000,
      })
      let linhas = docs.map((d) => ({
        id: d.id,
        chaveAcesso: d.chaveAcesso!,
        emitente: d.emitenteRazao,
        emitenteCnpj: d.emitenteCnpj,
        valor: Number(d.valorTotal),
        dataEmissao: d.dataEmissao,
        xmlCompleto: d.status === 'AUTORIZADO',
        diasRestantes: Math.max(0, 180 - Math.floor((Date.now() - d.dataEmissao.getTime()) / 86400000)),
        situacaoManifesto: d.eventos[0] ? SITUACAO[d.eventos[0].tipoEvento] : 'SEM_MANIFESTO',
      }))
      if (q.situacao) linhas = linhas.filter((l) => l.situacaoManifesto === q.situacao)
      const total = linhas.length
      return { data: linhas.slice((q.page - 1) * q.limit, q.page * q.limit), total, page: q.page, limit: q.limit }
    } catch (e: any) {
      return reply.status(e?.statusCode ?? 500).send({ message: e?.message ?? 'Erro ao listar manifestações' })
    }
  })

  app.post('/manifesto/:chave/:evento', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { chave, evento } = z.object({
        chave: z.string().regex(/^\d{44}$/),
        evento: z.enum(['ciencia', 'confirmacao', 'desconhecimento', 'nao-realizada']),
      }).parse(request.params)
      const b = z.object({ justificativa: z.string().min(15).max(255).optional() }).parse(request.body ?? {})
      const { empresa, ambiente, cert } = await contexto(user.empresaId)
      const req = { chaveAcesso: chave, empresaId: user.empresaId, cnpjDestinatario: dig(empresa.cnpj), ambiente }
      const d = deps(user.empresaId, ambiente, cert)
      const r =
        evento === 'ciencia' ? await registrarCiencia(req, d)
        : evento === 'confirmacao' ? await confirmarOperacao(req, d)
        : evento === 'desconhecimento' ? await registrarDesconhecimento(req, d)
        : await registrarOperacaoNaoRealizada({ ...req, justificativa: b.justificativa ?? '' }, d)
      return reply.status(r.sucesso ? 200 : 422).send(r)
    } catch (e: any) {
      if (e?.name === 'ZodError') return reply.status(400).send({ message: 'Dados inválidos', issues: e.issues })
      return reply.status(e?.statusCode ?? 422).send({ message: e?.message ?? 'Erro na manifestação' })
    }
  })

  app.post('/manifesto/consultar-chave/:chave', async (request, reply) => {
    try {
      const user = request.user as { empresaId: string }
      const { chave } = z.object({ chave: z.string().regex(/^\d{44}$/) }).parse(request.params)
      let r = await consultarChave(user.empresaId, chave)
      let cienciaRegistrada = false
      if (!r.completo && r.resumo) {
        // Só o resumo: a SEFAZ libera o XML completo depois da ciência da operação
        const req = { chaveAcesso: chave, empresaId: user.empresaId, cnpjDestinatario: dig(r.empresa.cnpj), ambiente: r.ambiente }
        const ev = await registrarCiencia(req, deps(user.empresaId, r.ambiente, r.cert)).catch(() => null)
        cienciaRegistrada = !!ev?.sucesso
        if (cienciaRegistrada) r = await consultarChave(user.empresaId, chave)
      }
      if (r.completo) {
        const xml = r.completo.xml
        const emit = xml.match(/<emit>[\s\S]*?<CNPJ>(\d+)<\/CNPJ>[\s\S]*?<xNome>([^<]*)<\/xNome>/)
        const vNF = Number(xml.match(/<vNF>([\d.]+)<\/vNF>/)?.[1] ?? 0)
        const nNF = Number(xml.match(/<nNF>(\d+)<\/nNF>/)?.[1] ?? 0)
        const serie = Number(xml.match(/<serie>(\d+)<\/serie>/)?.[1] ?? 1)
        const dhEmi = xml.match(/<dhEmi>([^<]+)<\/dhEmi>/)?.[1]
        const existente = await prisma.documentoFiscal.findFirst({ where: { empresaId: user.empresaId, chaveAcesso: chave }, select: { id: true } })
        if (existente) {
          await prisma.documentoFiscal.update({ where: { id: existente.id }, data: { xmlAutorizado: xml, status: 'AUTORIZADO' } })
        } else {
          await prisma.documentoFiscal.create({
            data: {
              empresaId: user.empresaId, tipo: 'NFE', modelo: 55, serie, numero: nNF, chaveAcesso: chave, status: 'AUTORIZADO',
              dataEmissao: dhEmi ? new Date(dhEmi) : new Date(), tipoOperacao: 0,
              emitenteCnpj: emit?.[1] ?? chave.substring(6, 20), emitenteRazao: (emit?.[2] ?? 'Fornecedor').substring(0, 200),
              emitenteUf: 'XX', valorTotal: vNF, xmlAutorizado: xml, ambiente: r.ambiente,
            },
          }).catch(() => null)
        }
        return { encontrado: true, completo: true, cienciaRegistrada, xml }
      }
      return reply.status(r.resumo ? 202 : 404).send({
        encontrado: !!r.resumo,
        completo: false,
        cienciaRegistrada,
        cStat: r.cStat,
        message: r.resumo
          ? 'A SEFAZ devolveu só o resumo. Registre a ciência e consulte de novo em alguns minutos.'
          : `NF-e não encontrada na distribuição (${r.cStat} ${r.xMotivo}). Só aparecem notas emitidas contra o CNPJ da empresa.`,
      })
    } catch (e: any) {
      if (e?.name === 'ZodError') return reply.status(400).send({ message: 'Chave deve ter 44 dígitos' })
      return reply.status(e?.statusCode ?? 502).send({ message: e?.message ?? 'Erro na consulta da chave' })
    }
  })
}
