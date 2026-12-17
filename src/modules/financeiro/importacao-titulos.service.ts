/**
 * Importação de títulos em aberto de outro sistema (ex.: Radar/WK) na data de
 * corte da implantação. Lê um CSV, resolve o parceiro pelo CPF/CNPJ (cliente
 * para RECEBER, fornecedor para PAGAR) e cria os títulos ABERTOS marcados
 * `origemLancamento = 'IMPORTACAO'`.
 *
 * - `simular = true` só valida e mostra o que seria criado (nada é gravado).
 * - Idempotente: uma linha igual (tipo + parceiro + nº documento + vencimento +
 *   valor) já importada antes é ignorada.
 *
 * Colunas (cabeçalho obrigatório, separador `;` ou `,`, ordem livre):
 *   tipo (PAGAR|RECEBER), documento (CPF/CNPJ), nome, numero_documento,
 *   emissao, vencimento, valor, descricao, parcela, observacao
 * Datas em DD/MM/AAAA ou AAAA-MM-DD. Valor aceita "1.234,56" ou "1234.56".
 */
import type { PrismaClient } from '@prisma/client'
import { ErroFinanceiro } from './conta-financeira.service'

export interface LinhaTituloImportado {
  linha: number
  tipo: 'PAGAR' | 'RECEBER'
  documento: string | null
  nome: string | null
  numeroDocumento: string | null
  emissao: Date | null
  vencimento: Date
  valor: number
  descricao: string
  parcela: number
  observacao: string | null
}

export interface ErroLinha {
  linha: number
  erro: string
}

const norm = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

const ALIAS: Record<string, string> = {
  tipo: 'tipo', natureza: 'tipo',
  documento: 'documento', cnpj: 'documento', cpf: 'documento', cpfcnpj: 'documento', cnpjcpf: 'documento',
  nome: 'nome', razaosocial: 'nome', parceiro: 'nome', cliente: 'nome', fornecedor: 'nome',
  numerodocumento: 'numeroDocumento', documentonumero: 'numeroDocumento', numero: 'numeroDocumento', titulo: 'numeroDocumento', nf: 'numeroDocumento', notafiscal: 'numeroDocumento',
  emissao: 'emissao', dataemissao: 'emissao',
  vencimento: 'vencimento', datavencimento: 'vencimento', venc: 'vencimento',
  valor: 'valor', valoraberto: 'valor', saldo: 'valor', valorsaldo: 'valor',
  descricao: 'descricao', historico: 'descricao',
  parcela: 'parcela',
  observacao: 'observacao', obs: 'observacao',
}

/** Divide uma linha CSV respeitando aspas (função pura). */
export function dividirCsv(linha: string, sep: string): string[] {
  const out: string[] = []
  let atual = ''
  let aspas = false
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i]
    if (c === '"') {
      if (aspas && linha[i + 1] === '"') { atual += '"'; i++ } else aspas = !aspas
    } else if (c === sep && !aspas) {
      out.push(atual)
      atual = ''
    } else atual += c
  }
  out.push(atual)
  return out.map((x) => x.trim())
}

export function lerData(s: string | undefined): Date | null {
  if (!s) return null
  const t = s.trim()
  let m = t.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}T12:00:00.000Z`)
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00.000Z`)
  return null
}

export function lerValor(s: string | undefined): number {
  if (!s) return NaN
  let t = s.replace(/[R$\s]/g, '')
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  return Number(t)
}

/** Interpreta o CSV (função pura, exportada p/ teste). */
export function interpretarCsvTitulos(conteudo: string, tipoPadrao?: 'PAGAR' | 'RECEBER') {
  const linhas = conteudo.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '')
  if (linhas.length < 2) throw new ErroFinanceiro(422, 'Arquivo vazio: informe o cabeçalho e ao menos uma linha')
  const sep = (linhas[0].match(/;/g)?.length ?? 0) >= (linhas[0].match(/,/g)?.length ?? 0) ? ';' : ','
  const cab = dividirCsv(linhas[0], sep).map((h) => ALIAS[norm(h)] ?? null)
  if (!cab.includes('vencimento') || !cab.includes('valor')) {
    throw new ErroFinanceiro(422, 'Cabeçalho precisa ter ao menos as colunas "vencimento" e "valor"')
  }
  const validas: LinhaTituloImportado[] = []
  const erros: ErroLinha[] = []
  for (let i = 1; i < linhas.length; i++) {
    const cols = dividirCsv(linhas[i], sep)
    const r: Record<string, string> = {}
    cab.forEach((c, idx) => { if (c) r[c] = cols[idx] ?? '' })
    const linha = i + 1
    const tipoTxt = norm(r.tipo ?? '')
    const tipo = tipoTxt.startsWith('pag') || tipoTxt === 'cp' || tipoTxt === 'p'
      ? 'PAGAR'
      : tipoTxt.startsWith('rec') || tipoTxt === 'cr' || tipoTxt === 'r'
        ? 'RECEBER'
        : tipoPadrao
    if (!tipo) { erros.push({ linha, erro: 'tipo não informado (PAGAR ou RECEBER)' }); continue }
    const vencimento = lerData(r.vencimento)
    if (!vencimento) { erros.push({ linha, erro: `vencimento inválido: "${r.vencimento ?? ''}"` }); continue }
    const valor = lerValor(r.valor)
    if (!Number.isFinite(valor) || valor <= 0) { erros.push({ linha, erro: `valor inválido: "${r.valor ?? ''}"` }); continue }
    const documento = (r.documento ?? '').replace(/\D/g, '') || null
    if (documento && documento.length !== 11 && documento.length !== 14) { erros.push({ linha, erro: `CPF/CNPJ inválido: "${r.documento}"` }); continue }
    const nome = r.nome?.trim() || null
    if (!documento && !nome) { erros.push({ linha, erro: 'informe o CPF/CNPJ ou o nome do parceiro' }); continue }
    const numeroDocumento = r.numeroDocumento?.trim() || null
    validas.push({
      linha,
      tipo,
      documento,
      nome,
      numeroDocumento,
      emissao: lerData(r.emissao),
      vencimento,
      valor: Math.round(valor * 100) / 100,
      descricao: (r.descricao?.trim() || `${tipo === 'PAGAR' ? 'A pagar' : 'A receber'} ${numeroDocumento ?? ''} ${nome ?? ''}`).trim().substring(0, 280),
      parcela: Math.max(1, parseInt(r.parcela ?? '1', 10) || 1),
      observacao: r.observacao?.trim() || null,
    })
  }
  return { validas, erros, separador: sep }
}

export async function importarTitulosEmAberto(
  prisma: PrismaClient,
  empresaId: string,
  p: { conteudo: string; dataCorte: Date; simular: boolean; tipoPadrao?: 'PAGAR' | 'RECEBER'; usuarioId: string },
) {
  const { validas, erros } = interpretarCsvTitulos(p.conteudo, p.tipoPadrao)
  const docs = [...new Set(validas.map((v) => v.documento).filter(Boolean))] as string[]
  const variantes = docs.flatMap((d) =>
    d.length === 14
      ? [d, d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')]
      : [d, d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')],
  )
  const [clientes, fornecedores] = await Promise.all([
    docs.length ? prisma.cliente.findMany({ where: { empresaId, cpfCnpj: { in: variantes } }, select: { id: true, cpfCnpj: true } }) : [],
    docs.length ? prisma.fornecedor.findMany({ where: { empresaId, cnpj: { in: variantes } }, select: { id: true, cnpj: true } }) : [],
  ])
  const cli = new Map(clientes.map((c) => [String(c.cpfCnpj).replace(/\D/g, ''), c.id]))
  const forn = new Map(fornecedores.map((f) => [String(f.cnpj).replace(/\D/g, ''), f.id]))

  const resultado: Array<LinhaTituloImportado & { parceiroId: string | null; situacao: 'CRIAR' | 'JA_IMPORTADO' }> = []
  for (const v of validas) {
    const parceiroId = v.documento ? (v.tipo === 'PAGAR' ? forn.get(v.documento) : cli.get(v.documento)) ?? null : null
    const d: any = v.tipo === 'PAGAR' ? prisma.contaPagar : prisma.contaReceber
    const existente = await d.findFirst({
      where: {
        empresaId,
        origemLancamento: 'IMPORTACAO',
        valor: v.valor,
        dataVencimento: v.vencimento,
        numeroDocumento: v.numeroDocumento,
        ...(parceiroId
          ? { [v.tipo === 'PAGAR' ? 'fornecedorId' : 'clienteId']: parceiroId }
          : { parceiroDocLivre: v.documento, parceiroNomeLivre: v.documento ? undefined : v.nome }),
      },
      select: { id: true },
    })
    resultado.push({ ...v, parceiroId, situacao: existente ? 'JA_IMPORTADO' : 'CRIAR' })
  }

  const criar = resultado.filter((r) => r.situacao === 'CRIAR')
  const resumo = {
    linhasValidas: validas.length,
    erros,
    criar: criar.length,
    jaImportados: resultado.length - criar.length,
    semCadastro: criar.filter((r) => !r.parceiroId).length,
    totalPagar: Number(criar.filter((r) => r.tipo === 'PAGAR').reduce((s, r) => s + r.valor, 0).toFixed(2)),
    totalReceber: Number(criar.filter((r) => r.tipo === 'RECEBER').reduce((s, r) => s + r.valor, 0).toFixed(2)),
    linhas: resultado.slice(0, 500),
  }
  if (p.simular) return { simulacao: true, ...resumo }

  const corte = p.dataCorte.toISOString().slice(0, 10).split('-').reverse().join('/')
  for (const tipo of ['PAGAR', 'RECEBER'] as const) {
    const lote = criar.filter((r) => r.tipo === tipo)
    if (!lote.length) continue
    const data = lote.map((r) => ({
      empresaId,
      descricao: r.descricao,
      valor: r.valor,
      dataVencimento: r.vencimento,
      dataEmissao: r.emissao,
      dataCompetencia: r.emissao ?? r.vencimento,
      status: 'ABERTA',
      parcela: r.parcela,
      totalParcelas: r.parcela,
      numeroDocumento: r.numeroDocumento,
      parceiroNomeLivre: r.parceiroId ? null : r.nome,
      parceiroDocLivre: r.parceiroId ? null : r.documento,
      tipoDocumento: 'OUTRO',
      observacao: `Saldo em aberto migrado do sistema anterior (corte ${corte})${r.observacao ? ` — ${r.observacao}` : ''}`.substring(0, 500),
      origemLancamento: 'IMPORTACAO',
      criadoPorId: p.usuarioId,
      ...(tipo === 'PAGAR' ? { fornecedorId: r.parceiroId } : { clienteId: r.parceiroId }),
    }))
    for (let i = 0; i < data.length; i += 500) {
      const parte = data.slice(i, i + 500)
      if (tipo === 'PAGAR') await prisma.contaPagar.createMany({ data: parte as any })
      else await prisma.contaReceber.createMany({ data: parte as any })
    }
  }
  await prisma.auditLog
    .create({
      data: {
        empresaId, entidade: 'IMPORTACAO_TITULOS', entidadeId: empresaId.substring(0, 36), acao: 'IMPORTAR',
        descricao: `Importados ${criar.length} títulos em aberto (corte ${corte})`, usuarioId: p.usuarioId,
        dados: JSON.stringify({ criar: criar.length, totalPagar: resumo.totalPagar, totalReceber: resumo.totalReceber, erros: erros.length }),
      },
    })
    .catch(() => {})
  return { simulacao: false, ...resumo }
}
