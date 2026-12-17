/**
 * MDF-e 3.00 — orquestração (banco + certificado + SEFAZ SVRS).
 *
 * Fluxo de emissão:
 *   montar (a partir das NF-e do próprio sistema ou de chaves digitadas)
 *   → validar regras de negócio (CIOT, pagamento, produto predominante…)
 *   → gerar XML + QR → assinar → gravar DocumentoFiscal (MDFE)
 *   → transmitir SÍNCRONO (MDFeRecepcaoSinc) → gravar protocolo/rejeição.
 *
 * Ambiente: UMA fonte (o cadastro da empresa: `ambienteMDFe` ou, se vazio, o
 * da NF-e). O XML e a URL do webservice usam o MESMO valor (lição do CT-e,
 * cStat 252).
 *
 * Multi-tenant: `empresaId` explícito em toda query; o documento é sempre da
 * empresa do usuário.
 */
import * as https from 'node:https'
import { prisma } from '../../../../lib/prisma'
import { assinarXML } from '../xml/xml-signer'
import { certificadoService } from '../../certificado/certificado.service'
import {
  type DadosMdfeV3,
  type PagamentoFreteMdfe,
  type ServicoMdfe,
  TP_EVENTO,
  UF_CODIGO,
  montarXmlMdfe,
  validarDadosMdfe,
  gerarCodigoNumerico,
  envelopeSoapMdfe,
  urlWebserviceMdfe,
  soapActionMdfe,
  lerRetornoMdfe,
  lerNaoEncerrados,
  montarMdfeProc,
  montarProcEvento,
  montarXmlEvento,
  detEncerramento,
  detCancelamento,
  detInclusaoCondutor,
  detInclusaoDFe,
  detPagamentoOperacao,
  xmlConsultaNaoEncerrados,
  xmlConsultaSituacao,
  xmlStatusServico,
} from './mdfe-v3'

export class ErroMdfe extends Error {
  constructor(public status: number, message: string, public detalhes?: unknown) {
    super(message)
  }
}

const dig = (v: unknown) => String(v ?? '').replace(/\D/g, '')

// ─── Transporte HTTPS (mTLS) ─────────────────────────────────────────────────

export async function chamarSefazMdfe(
  servico: ServicoMdfe,
  ambiente: number,
  xml: string,
  cert: { pfxBuffer: Buffer; senha: string },
  timeoutMs = Number(process.env.SEFAZ_TIMEOUT_MS) || 30000,
): Promise<string> {
  const url = new URL(urlWebserviceMdfe(servico, ambiente))
  const acao = soapActionMdfe(servico)
  const corpo = Buffer.from(envelopeSoapMdfe(servico, xml), 'utf-8')
  const agent = new https.Agent({
    pfx: cert.pfxBuffer,
    passphrase: cert.senha,
    rejectUnauthorized: false, // cadeia da SEFAZ nem sempre reconhecida pelo Node (mesma regra do CT-e)
    minVersion: 'TLSv1.2',
  })
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname,
        method: 'POST',
        agent,
        timeout: timeoutMs,
        headers: {
          'Content-Type': `application/soap+xml; charset=utf-8; action="${acao}"`,
          SOAPAction: `"${acao}"`,
          'Content-Length': corpo.length,
        },
      },
      (res) => {
        const partes: Buffer[] = []
        res.on('data', (c) => partes.push(c))
        res.on('end', () => {
          const texto = Buffer.concat(partes).toString('utf-8')
          // HTTP 4xx/5xx com <cStat> no corpo é rejeição processável (padrão do CT-e)
          if ((res.statusCode ?? 0) >= 400 && !/<(?:\w+:)?cStat>/.test(texto)) {
            reject(new ErroMdfe(502, `SEFAZ respondeu HTTP ${res.statusCode}`, texto.substring(0, 2000)))
          } else resolve(texto)
        })
      },
    )
    req.on('timeout', () => req.destroy(new ErroMdfe(504, 'Tempo esgotado na comunicação com a SEFAZ')))
    req.on('error', (e) => reject(e instanceof ErroMdfe ? e : new ErroMdfe(502, `Falha de comunicação com a SEFAZ: ${e.message}`)))
    req.write(corpo)
    req.end()
  })
}

// ─── Empresa / ambiente ──────────────────────────────────────────────────────

async function carregarEmpresa(empresaId: string) {
  const e = await prisma.empresa.findUnique({ where: { id: empresaId } })
  if (!e) throw new ErroMdfe(404, 'Empresa não encontrada')
  const faltando = [
    ['CNPJ', e.cnpj], ['Inscrição Estadual', e.inscEstadual], ['UF', e.uf], ['Código IBGE do município', e.codigoMunicipio],
    ['Cidade', e.cidade], ['Logradouro', e.logradouro], ['Bairro', e.bairro],
  ].filter(([, v]) => !v).map(([n]) => n)
  if (faltando.length) throw new ErroMdfe(422, `Cadastro da empresa incompleto para MDF-e: ${faltando.join(', ')}`)
  const ambiente = (Number((e as any).ambienteMDFe ?? e.ambienteNFe) === 1 ? 1 : 2) as 1 | 2
  return { empresa: e, ambiente }
}

async function proximoNumero(empresaId: string, serie: number, ambiente: number) {
  const ultimo = await prisma.documentoFiscal.findFirst({
    where: { empresaId, tipo: 'MDFE', serie, ambiente },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  return (ultimo?.numero ?? 0) + 1
}

// ─── Entrada da emissão ──────────────────────────────────────────────────────

export interface EntradaEmissaoMdfe {
  /** NF-e autorizadas do próprio sistema a transportar (carga própria). */
  documentoFiscalIds?: string[]
  /** Chaves digitadas (NF-e de terceiros ou CT-e), com o município de descarga. */
  chavesAvulsas?: Array<{ chave: string; tipo: 'NFE' | 'CTE'; codigoMunicipio: string; municipio: string; uf: string }>
  tpEmit?: 1 | 2 | 3
  tpTransp?: 1 | 2 | 3
  veiculoId: string
  reboqueIds?: string[]
  motoristaIds: string[]
  ufsPercurso?: string[]
  dataInicioViagem?: string
  ciot?: Array<{ ciot: string; cpfCnpj: string }>
  valePedagio?: DadosMdfeV3['valePedagio']
  contratantes?: DadosMdfeV3['contratantes']
  pagamentos?: PagamentoFreteMdfe[]
  seguros?: DadosMdfeV3['seguros']
  produto?: Partial<DadosMdfeV3['produto']>
  /** Sobrescreve totais calculados das notas */
  valorCarga?: number
  pesoCargaKg?: number
  lacres?: string[]
  infCpl?: string
  autorizadosXml?: string[]
}

function tagXml(xml: string | null | undefined, caminho: string[]): string | null {
  let atual = xml ?? ''
  for (const t of caminho) {
    const m = atual.match(new RegExp(`<(?:\\w+:)?${t}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${t}>`))
    if (!m) return null
    atual = m[1]
  }
  return atual.trim()
}

/** Dados de descarga/peso/produto lidos do XML da NF-e (função pura, exportada p/ teste). */
export function dadosDaNfeParaMdfe(xml: string | null | undefined) {
  const cMun = tagXml(xml, ['dest', 'enderDest', 'cMun'])
  const xMun = tagXml(xml, ['dest', 'enderDest', 'xMun'])
  const uf = tagXml(xml, ['dest', 'enderDest', 'UF'])
  // Local de entrega (grupo <entrega>) tem prioridade sobre o endereço do destinatário
  const cMunEnt = tagXml(xml, ['entrega', 'cMun'])
  const xMunEnt = tagXml(xml, ['entrega', 'xMun'])
  const ufEnt = tagXml(xml, ['entrega', 'UF'])
  const cepEnt = tagXml(xml, ['entrega', 'CEP']) ?? tagXml(xml, ['dest', 'enderDest', 'CEP'])
  let peso = 0
  const reVol = /<(?:\w+:)?vol>([\s\S]*?)<\/(?:\w+:)?vol>/g
  let m: RegExpExecArray | null
  while ((m = reVol.exec(xml ?? ''))) {
    const pb = Number(tagXml(m[1], ['pesoB']) ?? tagXml(m[1], ['pesoL']) ?? 0)
    if (Number.isFinite(pb)) peso += pb
  }
  // Produto de maior valor = produto predominante
  let melhor: { xProd: string; ncm: string | null; ean: string | null; v: number } | null = null
  const reDet = /<(?:\w+:)?prod>([\s\S]*?)<\/(?:\w+:)?prod>/g
  while ((m = reDet.exec(xml ?? ''))) {
    const v = Number(tagXml(m[1], ['vProd']) ?? 0)
    if (!melhor || v > melhor.v) {
      const ean = tagXml(m[1], ['cEAN'])
      melhor = { xProd: tagXml(m[1], ['xProd']) ?? '', ncm: tagXml(m[1], ['NCM']), ean: ean && /^\d{8,14}$/.test(ean) ? ean : null, v }
    }
  }
  return {
    codigoMunicipio: cMunEnt ?? cMun,
    municipio: xMunEnt ?? xMun,
    uf: ufEnt ?? uf,
    cep: cepEnt ? dig(cepEnt) : null,
    pesoKg: Math.round(peso * 10000) / 10000,
    produto: melhor,
  }
}

async function montarDados(empresaId: string, entrada: EntradaEmissaoMdfe) {
  const { empresa, ambiente } = await carregarEmpresa(empresaId)
  const tpEmit = entrada.tpEmit ?? 2

  const veiculo = await prisma.veiculoTransporte.findFirst({ where: { id: entrada.veiculoId, empresaId, status: true } })
  if (!veiculo) throw new ErroMdfe(404, 'Veículo não encontrado (cadastre em Fiscal → MDF-e → Veículos)')
  if (veiculo.reboque) throw new ErroMdfe(422, 'O veículo de tração não pode ser um reboque')
  const reboques = entrada.reboqueIds?.length
    ? await prisma.veiculoTransporte.findMany({ where: { id: { in: entrada.reboqueIds }, empresaId, status: true } })
    : []
  const motoristas = await prisma.motoristaTransporte.findMany({ where: { id: { in: entrada.motoristaIds }, empresaId, status: true } })
  if (!motoristas.length) throw new ErroMdfe(422, 'Informe ao menos um motorista cadastrado')
  const cnhVencida = motoristas.find((m) => m.validadeCnh && m.validadeCnh.getTime() < Date.now())
  if (cnhVencida) throw new ErroMdfe(422, `CNH do motorista ${cnhVencida.nome} está vencida`)

  // Documentos: NF-e do sistema
  const descargas = new Map<string, { codigoMunicipio: string; municipio: string; uf: string; nfe: string[]; cte: string[]; cep: string | null }>()
  let valorCarga = 0
  let pesoCarga = 0
  let produto: { xProd: string; ncm: string | null; ean: string | null; v: number } | null = null
  const ufs: string[] = []
  if (entrada.documentoFiscalIds?.length) {
    const notas = await prisma.documentoFiscal.findMany({
      where: { id: { in: entrada.documentoFiscalIds }, empresaId, tipo: 'NFE', status: 'AUTORIZADO' },
      select: { id: true, chaveAcesso: true, numero: true, valorTotal: true, xmlAutorizado: true, xmlEnviado: true, ambiente: true, destUf: true },
    })
    if (notas.length !== entrada.documentoFiscalIds.length) {
      throw new ErroMdfe(422, 'Alguma NF-e selecionada não está autorizada ou não é desta empresa')
    }
    for (const n of notas) {
      if (n.ambiente !== ambiente) throw new ErroMdfe(422, `NF-e ${n.numero} é de outro ambiente (homologação × produção)`)
      if (!n.chaveAcesso) throw new ErroMdfe(422, `NF-e ${n.numero} sem chave de acesso`)
      const d = dadosDaNfeParaMdfe(n.xmlAutorizado ?? n.xmlEnviado)
      if (!d.codigoMunicipio || !d.municipio) throw new ErroMdfe(422, `NF-e ${n.numero}: município de destino não encontrado no XML`)
      const k = d.codigoMunicipio
      const g = descargas.get(k) ?? { codigoMunicipio: k, municipio: d.municipio, uf: d.uf ?? n.destUf ?? '', nfe: [], cte: [], cep: d.cep }
      g.nfe.push(n.chaveAcesso)
      descargas.set(k, g)
      valorCarga += Number(n.valorTotal)
      pesoCarga += d.pesoKg
      if (d.produto && (!produto || d.produto.v > produto.v)) produto = d.produto
      if (g.uf) ufs.push(g.uf)
    }
  }
  for (const c of entrada.chavesAvulsas ?? []) {
    if (!/^\d{44}$/.test(c.chave)) throw new ErroMdfe(422, `Chave inválida: ${c.chave}`)
    const g = descargas.get(c.codigoMunicipio) ?? { codigoMunicipio: c.codigoMunicipio, municipio: c.municipio, uf: c.uf, nfe: [], cte: [], cep: null }
    ;(c.tipo === 'CTE' ? g.cte : g.nfe).push(c.chave)
    descargas.set(c.codigoMunicipio, g)
    ufs.push(c.uf)
  }
  if (!descargas.size) throw new ErroMdfe(422, 'Selecione as NF-e (ou informe as chaves) que vão no caminhão')

  const ufFim = ufs[ufs.length - 1] ?? empresa.uf!
  const totalDocs = [...descargas.values()].reduce((s, g) => s + g.nfe.length + g.cte.length, 0)
  const unica = totalDocs === 1 ? [...descargas.values()][0] : null

  const dados: DadosMdfeV3 = {
    uf: empresa.uf!,
    ambiente,
    tpEmit,
    tpTransp: entrada.tpTransp,
    serie: (empresa as any).serieMDFe ?? 1,
    numero: 0, // definido na emissão
    codigoNumerico: '00000000',
    dataEmissao: new Date(),
    ufInicio: empresa.uf!,
    ufFim,
    municipiosCarregamento: [{ codigo: empresa.codigoMunicipio!, nome: empresa.cidade! }],
    ufsPercurso: entrada.ufsPercurso,
    dataInicioViagem: entrada.dataInicioViagem ? new Date(entrada.dataInicioViagem) : undefined,
    emitente: {
      cnpj: empresa.cnpj,
      ie: empresa.inscEstadual!,
      razaoSocial: empresa.razaoSocial,
      nomeFantasia: empresa.nomeFantasia ?? undefined,
      endereco: {
        logradouro: empresa.logradouro!,
        numero: empresa.numero || 'S/N',
        complemento: empresa.complemento ?? undefined,
        bairro: empresa.bairro!,
        codigoMunicipio: empresa.codigoMunicipio!,
        municipio: empresa.cidade!,
        cep: empresa.cep ?? undefined,
        uf: empresa.uf!,
        telefone: empresa.telefone ?? undefined,
        email: empresa.email ?? undefined,
      },
    },
    rntrc: tpEmit === 2 ? undefined : empresa.rntrc ?? undefined,
    ciot: entrada.ciot,
    valePedagio: entrada.valePedagio,
    contratantes: entrada.contratantes,
    pagamentos: entrada.pagamentos,
    veiculo: {
      placa: veiculo.placa,
      renavam: veiculo.renavam ?? undefined,
      tara: veiculo.tara,
      capKG: veiculo.capacidadeKg ?? undefined,
      capM3: veiculo.capacidadeM3 ?? undefined,
      proprietario: veiculo.proprio
        ? undefined
        : { cpfCnpj: veiculo.propCpfCnpj ?? '', nome: veiculo.propNome ?? '', rntrc: veiculo.propRntrc ?? undefined, ie: veiculo.propIe ?? undefined, uf: veiculo.propUf ?? veiculo.uf, tpProp: (veiculo.propTipo ?? 2) as 0 | 1 | 2 },
      condutores: motoristas.map((m) => ({ nome: m.nome, cpf: m.cpf })),
      tpRod: veiculo.tipoRodado,
      tpCar: veiculo.tipoCarroceria,
      uf: veiculo.uf,
    },
    reboques: reboques.map((r) => ({
      placa: r.placa,
      renavam: r.renavam ?? undefined,
      tara: r.tara,
      capKG: r.capacidadeKg ?? 0,
      capM3: r.capacidadeM3 ?? undefined,
      tpCar: r.tipoCarroceria,
      uf: r.uf,
      proprietario: r.proprio ? undefined : { cpfCnpj: r.propCpfCnpj ?? '', nome: r.propNome ?? '', rntrc: r.propRntrc ?? undefined, ie: r.propIe ?? undefined, uf: r.propUf ?? r.uf, tpProp: (r.propTipo ?? 2) as 0 | 1 | 2 },
    })),
    descargas: [...descargas.values()].map((g) => ({ codigoMunicipio: g.codigoMunicipio, municipio: g.municipio, nfe: g.nfe, cte: g.cte })),
    seguros: entrada.seguros,
    produto: {
      tpCarga: entrada.produto?.tpCarga ?? '05',
      descricao: entrada.produto?.descricao ?? produto?.xProd ?? 'MERCADORIAS DIVERSAS',
      ncm: entrada.produto?.ncm ?? produto?.ncm ?? undefined,
      ean: entrada.produto?.ean ?? produto?.ean ?? undefined,
      lotacao: entrada.produto?.lotacao ?? (unica ? { cepCarrega: dig(empresa.cep), cepDescarrega: unica.cep ?? undefined } : undefined),
    },
    totais: {
      valorCarga: Math.round((entrada.valorCarga ?? valorCarga) * 100) / 100,
      unidade: 'KG',
      pesoCarga: entrada.pesoCargaKg ?? pesoCarga,
    },
    lacres: entrada.lacres,
    autorizadosXml: entrada.autorizadosXml,
    infCpl: entrada.infCpl,
    responsavelTecnico: empresa.respTecCnpj
      ? { cnpj: empresa.respTecCnpj, contato: empresa.respTecContato ?? '', email: empresa.respTecEmail ?? '', fone: empresa.respTecFone ?? '' }
      : undefined,
  }
  return { dados, empresa, ambiente }
}

// ─── Emissão ─────────────────────────────────────────────────────────────────

export async function previaMdfe(empresaId: string, entrada: EntradaEmissaoMdfe) {
  const { dados } = await montarDados(empresaId, entrada)
  const pendencias = validarDadosMdfe(dados)
  const naoEncerrado = await manifestoAbertoDaPlaca(empresaId, dados.veiculo.placa)
  if (naoEncerrado) pendencias.push(`Placa ${dados.veiculo.placa} tem MDF-e nº ${naoEncerrado.numero} sem encerramento: encerre antes de emitir outro`)
  return { dados, pendencias, podeEmitir: pendencias.length === 0 }
}

async function manifestoAbertoDaPlaca(empresaId: string, placa: string) {
  const m = await prisma.manifestoMdfe.findFirst({
    where: { empresaId, placa: placa.toUpperCase().replace(/[^A-Z0-9]/g, ''), encerradoEm: null },
    orderBy: { criadoEm: 'desc' },
  })
  if (!m) return null
  const doc = await prisma.documentoFiscal.findFirst({ where: { id: m.documentoFiscalId, empresaId }, select: { status: true, numero: true } })
  return doc?.status === 'AUTORIZADO' ? doc : null
}

export async function emitirMdfe(empresaId: string, usuarioId: string, entrada: EntradaEmissaoMdfe) {
  const { dados, empresa, ambiente } = await montarDados(empresaId, entrada)
  const pendencias = validarDadosMdfe(dados)
  const aberto = await manifestoAbertoDaPlaca(empresaId, dados.veiculo.placa)
  if (aberto) pendencias.push(`Placa ${dados.veiculo.placa} tem MDF-e nº ${aberto.numero} sem encerramento`)
  if (pendencias.length) throw new ErroMdfe(422, `MDF-e com pendências: ${pendencias.join('; ')}`, pendencias)

  dados.numero = await proximoNumero(empresaId, dados.serie, ambiente)
  dados.codigoNumerico = gerarCodigoNumerico(dados.numero)
  const { xml, chave } = montarXmlMdfe(dados)
  const cert = await certificadoService.obterParaAssinatura(dig(empresa.cnpj), empresaId)
  const { xmlAssinado } = assinarXML({ xml, pfxBuffer: cert.pfxBuffer, senha: cert.senha, tagParaAssinar: 'infMDFe' })

  const doc = await prisma.documentoFiscal.create({
    data: {
      empresaId,
      tipo: 'MDFE',
      modelo: 58,
      serie: dados.serie,
      numero: dados.numero,
      chaveAcesso: chave,
      status: 'PROCESSANDO',
      naturezaOp: dados.tpEmit === 2 ? 'Transporte de carga própria' : 'Transporte de carga de terceiros',
      dataEmissao: dados.dataEmissao,
      tipoOperacao: 1,
      emitenteCnpj: dig(empresa.cnpj),
      emitenteRazao: empresa.razaoSocial.substring(0, 200),
      emitenteUf: empresa.uf!,
      destUf: dados.ufFim,
      valorTotal: dados.totais.valorCarga,
      xmlEnviado: xmlAssinado,
      ambiente,
    },
  })
  const qtd = dados.descargas.reduce((s, x) => s + (x.nfe?.length ?? 0) + (x.cte?.length ?? 0), 0)
  await prisma.manifestoMdfe.create({
    data: {
      empresaId,
      documentoFiscalId: doc.id,
      tpEmit: dados.tpEmit,
      placa: dados.veiculo.placa.toUpperCase().replace(/[^A-Z0-9]/g, ''),
      ufInicio: dados.ufInicio,
      ufFim: dados.ufFim,
      ciot: dados.ciot?.[0]?.ciot ?? null,
      qtdDocumentos: qtd,
      dados: JSON.parse(JSON.stringify({ ...dados, entrada })),
      criadoPorId: usuarioId,
    },
  })

  let retornoTxt: string
  try {
    retornoTxt = await chamarSefazMdfe('RECEPCAO_SINC', ambiente, xmlAssinado, cert)
  } catch (e: any) {
    await prisma.documentoFiscal.update({ where: { id: doc.id }, data: { status: 'PENDENTE', motivoRejeicao: String(e?.message ?? e).substring(0, 500) } })
    throw new ErroMdfe(502, `MDF-e gravado, mas a SEFAZ não respondeu: ${e?.message ?? e}. Use "Consultar" para conferir a situação.`, { documentoFiscalId: doc.id })
  }
  return processarRetornoAutorizacao(doc.id, xmlAssinado, retornoTxt)
}

async function processarRetornoAutorizacao(documentoFiscalId: string, xmlAssinado: string, retornoTxt: string) {
  const r = lerRetornoMdfe(retornoTxt)
  const cStat = r.cStatProt ?? r.cStat
  const motivo = r.xMotivoProt ?? r.xMotivo
  if (cStat === 100 && r.xmlProtocolo) {
    const atualizado = await prisma.documentoFiscal.update({
      where: { id: documentoFiscalId },
      data: {
        status: 'AUTORIZADO',
        protocolo: r.protocolo,
        dataAutorizacao: r.dataRecebimento ? new Date(r.dataRecebimento) : new Date(),
        xmlAutorizado: montarMdfeProc(xmlAssinado, r.xmlProtocolo),
        xmlRetorno: retornoTxt.substring(0, 100000),
        codigoRejeicao: null,
        motivoRejeicao: null,
      },
    })
    return { sucesso: true, status: 'AUTORIZADO', documentoFiscalId, chaveAcesso: atualizado.chaveAcesso, protocolo: r.protocolo, numero: atualizado.numero }
  }
  await prisma.documentoFiscal.update({
    where: { id: documentoFiscalId },
    data: { status: 'REJEITADO', codigoRejeicao: cStat ?? undefined, motivoRejeicao: motivo?.substring(0, 500) ?? 'Sem motivo', xmlRetorno: retornoTxt.substring(0, 100000) },
  })
  return { sucesso: false, status: 'REJEITADO', documentoFiscalId, codigoRejeicao: cStat, motivoRejeicao: motivo }
}

/** Reenvia um MDF-e REJEITADO/PENDENTE com os MESMOS dados (gera novo número). */
export async function reenviarMdfe(empresaId: string, usuarioId: string, documentoFiscalId: string) {
  const m = await prisma.manifestoMdfe.findFirst({ where: { documentoFiscalId, empresaId } })
  if (!m) throw new ErroMdfe(404, 'MDF-e não encontrado')
  const doc = await prisma.documentoFiscal.findFirst({ where: { id: documentoFiscalId, empresaId } })
  if (!doc || !['REJEITADO', 'PENDENTE'].includes(doc.status)) throw new ErroMdfe(409, 'Só MDF-e rejeitado ou pendente pode ser reenviado')
  const entrada = (m.dados as any)?.entrada as EntradaEmissaoMdfe
  if (!entrada) throw new ErroMdfe(422, 'Dados originais do MDF-e não encontrados')
  // O manifesto rejeitado sai do controle de placa aberta
  await prisma.manifestoMdfe.update({ where: { id: m.id }, data: { encerradoEm: new Date() } })
  return emitirMdfe(empresaId, usuarioId, entrada)
}

// ─── Eventos ────────────────────────────────────────────────────────────────

async function documentoAutorizado(empresaId: string, documentoFiscalId: string) {
  const doc = await prisma.documentoFiscal.findFirst({ where: { id: documentoFiscalId, empresaId, tipo: 'MDFE' } })
  if (!doc) throw new ErroMdfe(404, 'MDF-e não encontrado')
  if (doc.status !== 'AUTORIZADO') throw new ErroMdfe(409, `MDF-e está ${doc.status}; o evento exige MDF-e autorizado`)
  if (!doc.chaveAcesso || !doc.protocolo) throw new ErroMdfe(422, 'MDF-e sem chave/protocolo')
  return doc
}

async function proximaSequencia(documentoFiscalId: string, tpEvento: string) {
  const n = await prisma.eventoDocumentoFiscal.count({ where: { documentoFiscalId, tipoEvento: tpEvento, status: 'REGISTRADO' } })
  return n + 1
}

async function enviarEvento(empresaId: string, documentoFiscalId: string, tpEvento: string, det: string) {
  const doc = await documentoAutorizado(empresaId, documentoFiscalId)
  const sequencia = await proximaSequencia(doc.id, tpEvento)
  const xml = montarXmlEvento({ chave: doc.chaveAcesso!, cnpj: doc.emitenteCnpj, ambiente: doc.ambiente, tpEvento, sequencia, det })
  const cert = await certificadoService.obterParaAssinatura(doc.emitenteCnpj, empresaId)
  const { xmlAssinado } = assinarXML({ xml, pfxBuffer: cert.pfxBuffer, senha: cert.senha, tagParaAssinar: 'infEvento' })
  const retornoTxt = await chamarSefazMdfe('EVENTO', doc.ambiente, xmlAssinado, cert)
  const r = lerRetornoMdfe(retornoTxt)
  const cStat = r.cStatProt ?? r.cStat
  const ok = cStat === 135 || cStat === 136
  await prisma.eventoDocumentoFiscal.create({
    data: {
      documentoFiscalId: doc.id,
      tipoEvento: tpEvento,
      sequencia,
      dataEvento: new Date(),
      protocolo: r.protocolo,
      xmlEvento: ok && r.xmlProtocolo ? montarProcEvento(xmlAssinado, r.xmlProtocolo) : xmlAssinado,
      xmlRetorno: retornoTxt.substring(0, 100000),
      status: ok ? 'REGISTRADO' : 'REJEITADO',
    } as any,
  })
  return { sucesso: ok, cStat, motivo: r.xMotivoProt ?? r.xMotivo, protocolo: r.protocolo, doc }
}

export async function encerrarMdfe(empresaId: string, documentoFiscalId: string, p: { uf?: string; codigoMunicipio?: string; data?: Date }) {
  const m = await prisma.manifestoMdfe.findFirst({ where: { documentoFiscalId, empresaId } })
  const ultimaDescarga = (m?.dados as any)?.descargas?.slice(-1)?.[0]
  const uf = p.uf ?? (m?.ufFim as string)
  const cMun = p.codigoMunicipio ?? ultimaDescarga?.codigoMunicipio
  if (!uf || !UF_CODIGO[uf] || !/^\d{7}$/.test(String(cMun ?? ''))) throw new ErroMdfe(422, 'Informe UF e município (IBGE) do encerramento')
  const doc0 = await documentoAutorizado(empresaId, documentoFiscalId)
  const r = await enviarEvento(empresaId, documentoFiscalId, TP_EVENTO.ENCERRAMENTO, detEncerramento({ protocolo: doc0.protocolo!, dataEncerramento: p.data ?? new Date(), uf, codigoMunicipio: cMun }))
  if (r.sucesso) {
    await prisma.documentoFiscal.update({ where: { id: documentoFiscalId }, data: { status: 'ENCERRADO' } })
    if (m) await prisma.manifestoMdfe.update({ where: { id: m.id }, data: { encerradoEm: new Date(), ufEncerramento: uf, municipioEncerramento: cMun } })
  }
  return { sucesso: r.sucesso, cStat: r.cStat, motivo: r.motivo, protocolo: r.protocolo }
}

export async function cancelarMdfe(empresaId: string, documentoFiscalId: string, justificativa: string) {
  const j = justificativa.trim()
  if (j.length < 15 || j.length > 255) throw new ErroMdfe(422, 'Justificativa deve ter de 15 a 255 caracteres')
  const doc0 = await documentoAutorizado(empresaId, documentoFiscalId)
  const r = await enviarEvento(empresaId, documentoFiscalId, TP_EVENTO.CANCELAMENTO, detCancelamento({ protocolo: doc0.protocolo!, justificativa: j }))
  if (r.sucesso) {
    await prisma.documentoFiscal.update({ where: { id: documentoFiscalId }, data: { status: 'CANCELADO' } })
    await prisma.manifestoMdfe.updateMany({ where: { documentoFiscalId, empresaId }, data: { encerradoEm: new Date() } })
  }
  return { sucesso: r.sucesso, cStat: r.cStat, motivo: r.motivo, protocolo: r.protocolo }
}

export async function incluirCondutorMdfe(empresaId: string, documentoFiscalId: string, motoristaId: string) {
  const mot = await prisma.motoristaTransporte.findFirst({ where: { id: motoristaId, empresaId } })
  if (!mot) throw new ErroMdfe(404, 'Motorista não encontrado')
  const r = await enviarEvento(empresaId, documentoFiscalId, TP_EVENTO.INCLUSAO_CONDUTOR, detInclusaoCondutor({ nome: mot.nome, cpf: mot.cpf }))
  return { sucesso: r.sucesso, cStat: r.cStat, motivo: r.motivo, protocolo: r.protocolo }
}

export async function incluirNfeMdfe(empresaId: string, documentoFiscalId: string, notaIds: string[]) {
  const doc0 = await documentoAutorizado(empresaId, documentoFiscalId)
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } })
  const notas = await prisma.documentoFiscal.findMany({
    where: { id: { in: notaIds }, empresaId, tipo: 'NFE', status: 'AUTORIZADO' },
    select: { chaveAcesso: true, numero: true, xmlAutorizado: true, xmlEnviado: true },
  })
  if (!notas.length) throw new ErroMdfe(422, 'Nenhuma NF-e autorizada selecionada')
  const descargas = notas.map((n) => {
    const d = dadosDaNfeParaMdfe(n.xmlAutorizado ?? n.xmlEnviado)
    if (!d.codigoMunicipio || !n.chaveAcesso) throw new ErroMdfe(422, `NF-e ${n.numero}: sem município de destino/chave`)
    return { codigoMunicipio: d.codigoMunicipio, municipio: d.municipio ?? '', chaveNFe: n.chaveAcesso }
  })
  const r = await enviarEvento(
    empresaId, documentoFiscalId, TP_EVENTO.INCLUSAO_DFE,
    detInclusaoDFe({ protocolo: doc0.protocolo!, codigoMunicipioCarrega: empresa!.codigoMunicipio!, municipioCarrega: empresa!.cidade!, descargas }),
  )
  return { sucesso: r.sucesso, cStat: r.cStat, motivo: r.motivo, protocolo: r.protocolo }
}

export async function registrarPagamentoOperacao(empresaId: string, documentoFiscalId: string, p: { qtdViagens: number; numeroViagem: number; pagamentos: PagamentoFreteMdfe[] }) {
  const doc0 = await documentoAutorizado(empresaId, documentoFiscalId)
  const r = await enviarEvento(empresaId, documentoFiscalId, TP_EVENTO.PAGAMENTO_OPERACAO, detPagamentoOperacao({ protocolo: doc0.protocolo!, ...p }))
  return { sucesso: r.sucesso, cStat: r.cStat, motivo: r.motivo, protocolo: r.protocolo }
}

// ─── Consultas ──────────────────────────────────────────────────────────────

export async function consultarSituacaoMdfe(empresaId: string, documentoFiscalId: string) {
  const doc = await prisma.documentoFiscal.findFirst({ where: { id: documentoFiscalId, empresaId, tipo: 'MDFE' } })
  if (!doc?.chaveAcesso) throw new ErroMdfe(404, 'MDF-e não encontrado')
  const cert = await certificadoService.obterParaAssinatura(doc.emitenteCnpj, empresaId)
  const txt = await chamarSefazMdfe('CONSULTA', doc.ambiente, xmlConsultaSituacao(doc.ambiente, doc.chaveAcesso), cert)
  const r = lerRetornoMdfe(txt)
  // Autorizado na SEFAZ mas pendente aqui (queda de comunicação): regulariza
  if (r.cStatProt === 100 && r.xmlProtocolo && doc.xmlEnviado && ['PENDENTE', 'PROCESSANDO'].includes(doc.status)) {
    await processarRetornoAutorizacao(doc.id, doc.xmlEnviado, txt)
  }
  return { cStat: r.cStat, motivo: r.xMotivo, cStatProtocolo: r.cStatProt, protocolo: r.protocolo }
}

export async function consultarNaoEncerrados(empresaId: string) {
  const { empresa, ambiente } = await carregarEmpresa(empresaId)
  const cert = await certificadoService.obterParaAssinatura(dig(empresa.cnpj), empresaId)
  const txt = await chamarSefazMdfe('NAO_ENCERRADOS', ambiente, xmlConsultaNaoEncerrados(ambiente, empresa.cnpj), cert)
  const r = lerRetornoMdfe(txt)
  const lista = lerNaoEncerrados(txt)
  const docs = lista.length
    ? await prisma.documentoFiscal.findMany({ where: { empresaId, tipo: 'MDFE', chaveAcesso: { in: lista.map((l) => l.chave) } }, select: { id: true, chaveAcesso: true, numero: true } })
    : []
  const porChave = new Map(docs.map((d) => [d.chaveAcesso, d]))
  return { cStat: r.cStat, motivo: r.xMotivo, manifestos: lista.map((l) => ({ ...l, documentoFiscalId: porChave.get(l.chave)?.id ?? null, numero: porChave.get(l.chave)?.numero ?? null })) }
}

export async function statusServicoMdfe(empresaId: string) {
  const { empresa, ambiente } = await carregarEmpresa(empresaId)
  const cert = await certificadoService.obterParaAssinatura(dig(empresa.cnpj), empresaId)
  const txt = await chamarSefazMdfe('STATUS', ambiente, xmlStatusServico(ambiente), cert)
  const r = lerRetornoMdfe(txt)
  return { ambiente, cStat: r.cStat, motivo: r.xMotivo }
}

export async function listarMdfe(empresaId: string, f: { status?: string; page: number; limit: number }) {
  const where = { empresaId, tipo: 'MDFE', ...(f.status ? { status: f.status } : {}) }
  const [docs, total] = await Promise.all([
    prisma.documentoFiscal.findMany({
      where,
      orderBy: { criadoEm: 'desc' },
      skip: (f.page - 1) * f.limit,
      take: f.limit,
      select: { id: true, numero: true, serie: true, chaveAcesso: true, status: true, dataEmissao: true, dataAutorizacao: true, protocolo: true, valorTotal: true, ambiente: true, codigoRejeicao: true, motivoRejeicao: true, destUf: true, emitenteUf: true },
    }),
    prisma.documentoFiscal.count({ where }),
  ])
  const manif = docs.length
    ? await prisma.manifestoMdfe.findMany({ where: { empresaId, documentoFiscalId: { in: docs.map((d) => d.id) } } })
    : []
  const porDoc = new Map(manif.map((m) => [m.documentoFiscalId, m]))
  return {
    data: docs.map((d) => {
      const m = porDoc.get(d.id)
      return {
        ...d,
        valorTotal: Number(d.valorTotal),
        placa: m?.placa ?? null,
        ufInicio: m?.ufInicio ?? d.emitenteUf,
        ufFim: m?.ufFim ?? d.destUf,
        qtdDocumentos: m?.qtdDocumentos ?? 0,
        ciot: m?.ciot ?? null,
        encerradoEm: m?.encerradoEm ?? null,
        motoristas: ((m?.dados as any)?.veiculo?.condutores ?? []).map((c: any) => c.nome),
      }
    }),
    total,
  }
}

/** O que falta para emitir o primeiro MDF-e (checklist da homologação). */
export async function prontidaoMdfe(empresaId: string) {
  const e = await prisma.empresa.findUnique({ where: { id: empresaId } })
  if (!e) throw new ErroMdfe(404, 'Empresa não encontrada')
  const itens: Array<{ item: string; ok: boolean; detalhe?: string }> = []
  const campos: Array<[string, unknown]> = [
    ['CNPJ', e.cnpj], ['Inscrição Estadual', e.inscEstadual], ['UF', e.uf], ['Código IBGE do município', e.codigoMunicipio],
    ['Cidade', e.cidade], ['Logradouro', e.logradouro], ['Bairro', e.bairro], ['CEP', e.cep],
  ]
  const faltando = campos.filter(([, v]) => !v).map(([n]) => n)
  itens.push({ item: 'Cadastro da empresa', ok: !faltando.length, detalhe: faltando.length ? `Falta: ${faltando.join(', ')}` : undefined })
  const cert = await prisma.certificadoDigital.findFirst({
    where: { empresaId, ativo: true },
    orderBy: { validoAte: 'desc' },
    select: { validoAte: true },
  })
  const dias = cert ? Math.floor((cert.validoAte.getTime() - Date.now()) / 86400000) : -1
  itens.push({
    item: 'Certificado digital A1',
    ok: dias > 0,
    detalhe: !cert ? 'Nenhum certificado ativo' : dias <= 0 ? 'Certificado vencido' : dias < 30 ? `Vence em ${dias} dias` : `Válido por ${dias} dias`,
  })
  const ambiente = Number((e as any).ambienteMDFe ?? e.ambienteNFe) === 1 ? 1 : 2
  itens.push({ item: 'Ambiente', ok: true, detalhe: ambiente === 1 ? 'Produção (MDF-e com valor fiscal)' : 'Homologação (teste, sem valor fiscal)' })
  const [veiculos, motoristas] = await Promise.all([
    prisma.veiculoTransporte.count({ where: { empresaId, status: true, reboque: false } }),
    prisma.motoristaTransporte.count({ where: { empresaId, status: true } }),
  ])
  itens.push({ item: 'Veículos cadastrados', ok: veiculos > 0, detalhe: `${veiculos} ativo(s)` })
  itens.push({ item: 'Motoristas cadastrados', ok: motoristas > 0, detalhe: `${motoristas} ativo(s)` })
  itens.push({ item: 'Responsável técnico (opcional)', ok: true, detalhe: e.respTecCnpj ? 'Informado' : 'Não informado' })
  itens.push({ item: 'RNTRC (só carga de terceiros)', ok: true, detalhe: e.rntrc ? `RNTRC ${e.rntrc}` : 'Não informado: necessário apenas para transporte de terceiros' })
  return { ambiente, pronto: itens.every((i) => i.ok), itens }
}

/** NF-e autorizadas sem MDF-e ainda, para escolher na tela. */
export async function notasDisponiveisParaMdfe(empresaId: string, dias = 15) {
  const desde = new Date(Date.now() - dias * 86400000)
  const notas = await prisma.documentoFiscal.findMany({
    where: { empresaId, tipo: 'NFE', status: 'AUTORIZADO', tipoOperacao: 1, dataEmissao: { gte: desde } },
    orderBy: { dataEmissao: 'desc' },
    take: 300,
    select: { id: true, numero: true, serie: true, chaveAcesso: true, destRazao: true, destUf: true, valorTotal: true, dataEmissao: true, ambiente: true, xmlAutorizado: true },
  })
  const manifestos = await prisma.manifestoMdfe.findMany({ where: { empresaId, criadoEm: { gte: new Date(desde.getTime() - 15 * 86400000) } }, select: { dados: true, documentoFiscalId: true } })
  const docsOk = new Set(
    (await prisma.documentoFiscal.findMany({ where: { empresaId, id: { in: manifestos.map((m) => m.documentoFiscalId) }, status: { in: ['AUTORIZADO', 'ENCERRADO'] } }, select: { id: true } })).map((d) => d.id),
  )
  const jaManifestadas = new Set<string>()
  for (const m of manifestos) {
    if (!docsOk.has(m.documentoFiscalId)) continue
    for (const x of (m.dados as any)?.descargas ?? []) for (const c of x.nfe ?? []) jaManifestadas.add(c)
  }
  return notas.map((n) => {
    const d = dadosDaNfeParaMdfe(n.xmlAutorizado)
    return {
      id: n.id, numero: n.numero, serie: n.serie, chaveAcesso: n.chaveAcesso, cliente: n.destRazao, uf: d.uf ?? n.destUf,
      municipio: d.municipio, valor: Number(n.valorTotal), pesoKg: d.pesoKg, dataEmissao: n.dataEmissao, ambiente: n.ambiente,
      jaManifestada: n.chaveAcesso ? jaManifestadas.has(n.chaveAcesso) : false,
    }
  })
}
