/**
 * Cenário fiscal — leitura do banco e aplicação nos itens da NF-e (motor por natureza de operação).
 * As regras são puras em `cenario-fiscal.ts`; aqui só carregamos natureza, exceções, produtos e NCMs.
 * `empresaId` explícito em toda consulta.
 */
import { prisma } from '../../../lib/prisma'
import { ErroFiscal, CodigoErroFiscal } from '../erros'
import type { ResultadoBuscaRegra } from './motor-tributario.service'
import {
  PERFIS_DESTINATARIO,
  resolverCenario,
  tabelaDifal,
  type AliquotaIbpt,
  type ExcecaoFiscal,
  type NaturezaFiscal,
  type PerfilDestinatario,
  type ResultadoCenario,
} from './cenario-fiscal'
import type { RegimeTributario } from './tipos'

const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** Natureza de operação com o cenário fiscal ligado (com as exceções ativas). `null` = não usa cenário. */
export async function carregarNaturezaFiscal(
  empresaId: string,
  naturezaId: string,
): Promise<{ natureza: NaturezaFiscal; excecoes: ExcecaoFiscal[] } | null> {
  const n = await prisma.naturezaOperacao.findFirst({
    where: { id: naturezaId, empresaId, ativo: true, usaCenarioFiscal: true },
    include: { excecoesFiscais: { where: { ativo: true, empresaId } } },
  })
  if (!n) return null
  const natureza: NaturezaFiscal = {
    id: n.id,
    descricao: n.descricao,
    finalidade: n.finalidade,
    cfopInterno: n.cfopInterno ?? n.cfopSaida,
    cfopInterestadual: n.cfopInterestadual,
    cfopExterior: n.cfopExterior,
    icmsCst: n.icmsCst,
    icmsCsosn: n.icmsCsosn,
    icmsAliquotaInterna: num(n.icmsAliquotaInterna),
    icmsReducao: num(n.icmsReducao),
    fcpAliquota: num(n.fcpAliquota),
    ipiCst: n.ipiCst,
    ipiEnquadramento: n.ipiEnquadramento,
    pisCst: n.pisCst,
    pisAliquota: num(n.pisAliquota),
    cofinsCst: n.cofinsCst,
    cofinsAliquota: num(n.cofinsAliquota),
    cBenef: n.cBenef,
    cstIbsCbs: n.cstIbsCbs,
    cClassTrib: n.cClassTrib,
  }
  const excecoes: ExcecaoFiscal[] = n.excecoesFiscais.map((x) => ({
    id: x.id,
    prioridade: x.prioridade,
    produtoId: x.produtoId,
    ncmPrefixo: x.ncmPrefixo,
    ufDestino: x.ufDestino,
    perfil: PERFIS_DESTINATARIO.includes(x.perfil as PerfilDestinatario) ? (x.perfil as PerfilDestinatario) : null,
    cfop: x.cfop,
    icmsCst: x.icmsCst,
    icmsCsosn: x.icmsCsosn,
    icmsAliquota: num(x.icmsAliquota),
    icmsReducao: num(x.icmsReducao),
    fcpAliquota: num(x.fcpAliquota),
    icmsStMva: num(x.icmsStMva),
    icmsStAliqInterna: num(x.icmsStAliqInterna),
    ipiCst: x.ipiCst,
    ipiAliquota: num(x.ipiAliquota),
    ipiEnquadramento: x.ipiEnquadramento,
    pisCst: x.pisCst,
    pisAliquota: num(x.pisAliquota),
    cofinsCst: x.cofinsCst,
    cofinsAliquota: num(x.cofinsAliquota),
    cBenef: x.cBenef,
    cstIbsCbs: x.cstIbsCbs,
    cClassTrib: x.cClassTrib,
  }))
  return { natureza, excecoes }
}

/**
 * Natureza usada na venda: a do parâmetro `fiscal.naturezaVendaId` ou a 1ª natureza de VENDA com o cenário
 * ligado. `null` = a empresa ainda usa as regras por NCM (motor antigo).
 */
export async function naturezaDeVenda(empresaId: string): Promise<{ id: string; descricao: string } | null> {
  const p = await prisma.parametro.findFirst({ where: { empresaId, chave: 'fiscal.naturezaVendaId' }, select: { valor: true } })
  if (p?.valor) {
    const n = await prisma.naturezaOperacao.findFirst({
      where: { id: p.valor, empresaId, ativo: true, usaCenarioFiscal: true },
      select: { id: true, descricao: true },
    })
    if (n) return n
  }
  return prisma.naturezaOperacao.findFirst({
    where: { empresaId, ativo: true, usaCenarioFiscal: true, tipoOperacao: 'VENDA' },
    orderBy: { criadoEm: 'asc' },
    select: { id: true, descricao: true },
  })
}

/** Tabela de DIFAL da empresa: padrão 2026 + ajustes de `fiscal.difal.ufs` (JSON {UF:{interna,fcp}}). */
export async function tabelaDifalDaEmpresa(empresaId: string) {
  const p = await prisma.parametro.findFirst({ where: { empresaId, chave: 'fiscal.difal.ufs' }, select: { valor: true } })
  let ajustes: Record<string, { interna?: number; fcp?: number }> | null = null
  try {
    ajustes = p?.valor ? JSON.parse(p.valor) : null
  } catch {
    ajustes = null
  }
  return tabelaDifal(ajustes)
}

/** Alíquotas do IBPT por NCM (vigentes) para os NCMs informados. */
export async function aliquotasIbpt(empresaId: string, ncms: string[]) {
  const lista = [...new Set(ncms.map((n) => n.replace(/\D/g, '')).filter((n) => n.length === 8))]
  if (lista.length === 0) return new Map<string, AliquotaIbpt & { fonte: string; chave: string | null }>()
  const rows = await prisma.ibptNcm.findMany({ where: { empresaId, ncm: { in: lista }, ex: '' } })
  return new Map(
    rows.map((r) => [
      r.ncm,
      {
        federalNacional: Number(r.federalNacional),
        federalImportado: Number(r.federalImportado),
        estadual: Number(r.estadual),
        municipal: Number(r.municipal),
        fonte: r.fonte,
        chave: r.chave,
      },
    ]),
  )
}

export interface ItemParaCenario {
  nItem: number
  codigoProd: string
  ncm: string
  cfop: string
  cest?: string
  cBenef?: string
  origem?: number
}

export interface DestinatarioParaCenario {
  uf: string
  perfis: readonly PerfilDestinatario[]
  aliquotaIcmsPropria?: number | null
}

/**
 * Resolve o cenário de cada item e grava no próprio item CFOP, NCM, CEST, cBenef e origem (vindos da
 * natureza/produto). Devolve a regra por item para o cálculo dos valores. Natureza sem cenário → erro.
 */
export async function aplicarCenarioNosItens(params: {
  empresaId: string
  naturezaOperacaoId: string
  ufOrigem: string
  regime: RegimeTributario
  destinatario: DestinatarioParaCenario
  itens: ItemParaCenario[]
}): Promise<Map<number, { busca: ResultadoBuscaRegra; cenario: ResultadoCenario; ibsCbs: { cst?: string; cClassTrib?: string } }>> {
  const { empresaId } = params
  const carregada = await carregarNaturezaFiscal(empresaId, params.naturezaOperacaoId)
  if (!carregada) {
    throw new ErroFiscal(
      CodigoErroFiscal.REGRA_NAO_ENCONTRADA,
      'Natureza de operação sem cenário fiscal configurado (ou inativa).',
      { naturezaOperacaoId: params.naturezaOperacaoId },
    )
  }
  const codigos = [...new Set(params.itens.map((i) => i.codigoProd))]
  const produtos = await prisma.produto.findMany({
    where: { empresaId, codigo: { in: codigos } },
    select: {
      id: true, codigo: true, ncm: true, cest: true, origemProd: true, aliqIPI: true,
      ipiCst: true, ipiEnquadramento: true, cBenef: true, cstIbsCbs: true, cClassTrib: true,
    },
  })
  const porCodigo = new Map(produtos.map((p) => [p.codigo, p]))
  const ncms = [...new Set([...produtos.map((p) => p.ncm), ...params.itens.map((i) => i.ncm)].filter((x): x is string => !!x))]
  const tabelaNcm = ncms.length
    ? new Map((await prisma.ncm.findMany({ where: { codigo: { in: ncms } }, select: { codigo: true, aliqIPI: true } })).map((n) => [n.codigo, num(n.aliqIPI)]))
    : new Map<string, number | null>()

  const saida = new Map<number, { busca: ResultadoBuscaRegra; cenario: ResultadoCenario; ibsCbs: { cst?: string; cClassTrib?: string } }>()
  for (const item of params.itens) {
    const p = porCodigo.get(item.codigoProd)
    const ncm = (p?.ncm || item.ncm || '').replace(/\D/g, '')
    const cenario = resolverCenario({
      natureza: carregada.natureza,
      excecoes: carregada.excecoes,
      produto: {
        id: p?.id ?? null,
        ncm,
        cest: p?.cest ?? item.cest ?? null,
        origem: p?.origemProd ?? item.origem ?? 0,
        // aliqIPI do produto tem default 0 no cadastro: só vale quando > 0; senão a alíquota do NCM (TIPI).
        ipiAliquota: Number(p?.aliqIPI ?? 0) > 0 ? num(p?.aliqIPI) : null,
        ipiCst: p?.ipiCst ?? null,
        ipiEnquadramento: p?.ipiEnquadramento ?? null,
        cBenef: p?.cBenef ?? item.cBenef ?? null,
      },
      destinatario: params.destinatario,
      ufOrigem: params.ufOrigem,
      regime: params.regime,
      ipiAliquotaNcm: tabelaNcm.get(ncm) ?? null,
    })
    if (cenario.avisos.length > 0) {
      throw new ErroFiscal(CodigoErroFiscal.REGRA_NAO_ENCONTRADA, cenario.avisos.join(' '), { nItem: item.nItem })
    }
    saida.set(item.nItem, {
      busca: { regra: cenario.regra, nivelFallback: 'CENARIO' },
      cenario,
      // Precedência: exceção > produto > natureza > configuração da empresa.
      ibsCbs: {
        cst: cenario.ibsCbsExcecao.cst || p?.cstIbsCbs || cenario.ibsCbsNatureza.cst || undefined,
        cClassTrib: cenario.ibsCbsExcecao.cClassTrib || p?.cClassTrib || cenario.ibsCbsNatureza.cClassTrib || undefined,
      },
    })
  }
  return saida
}
