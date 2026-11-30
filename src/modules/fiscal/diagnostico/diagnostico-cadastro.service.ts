/**
 * Diagnóstico do cadastro para emissão de NF-e: clientes, produtos, empresa e configuração fiscal.
 * Somente leitura; empresaId explícito em toda query.
 */
import { prisma } from '../../../lib/prisma'
import { carregarConfigReforma } from '../reforma-tributaria/reforma-tributaria-config.service'
import { avisosCliente, avisosProduto, problemasCliente, problemasProduto } from './diagnostico-cadastro'

const dig = (v: unknown) => String(v ?? '').replace(/\D/g, '')

export async function diagnosticoCadastro(empresaId: string) {
  const [empresa, clientes, produtos, regras, cert, cfg] = await Promise.all([
    prisma.empresa.findUnique({
      where: { id: empresaId },
      select: { cnpj: true, inscEstadual: true, logradouro: true, numero: true, bairro: true, cidade: true, codigoMunicipio: true, uf: true, cep: true, ambienteNFe: true, serieNFe: true, respTecCnpj: true },
    }),
    prisma.cliente.findMany({
      where: { empresaId, status: true },
      select: { id: true, razaoSocial: true, cpfCnpj: true, inscEstadual: true, logradouro: true, numero: true, bairro: true, cidade: true, codigoMunicipio: true, uf: true, cep: true, email: true },
      orderBy: { razaoSocial: 'asc' },
    }),
    prisma.produto.findMany({
      where: { empresaId, status: true },
      select: { id: true, codigo: true, nome: true, ncm: true, cfopEstadual: true, cfopInterest: true, unidade: true },
      orderBy: { codigo: 'asc' },
    }),
    prisma.regraTributaria.count({ where: { empresaId } }).catch(() => 0),
    prisma.certificadoDigital.findFirst({ where: { empresaId }, select: { id: true, validoAte: true } }).catch(() => null),
    carregarConfigReforma(empresaId).catch(() => null),
  ])

  const listaClientes = clientes
    .map((c) => ({ id: c.id, nome: c.razaoSocial, documento: c.cpfCnpj, erros: problemasCliente(c), avisos: avisosCliente(c) }))
    .filter((c) => c.erros.length > 0 || c.avisos.length > 0)
  const listaProdutos = produtos
    .map((p) => ({ id: p.id, codigo: p.codigo, nome: p.nome, erros: problemasProduto(p), avisos: avisosProduto(p) }))
    .filter((p) => p.erros.length > 0 || p.avisos.length > 0)

  const empresaPend: string[] = []
  if (empresa) {
    if (dig(empresa.cnpj).length !== 14) empresaPend.push('CNPJ da empresa inválido')
    if (!String(empresa.inscEstadual ?? '').trim()) empresaPend.push('Inscrição Estadual da empresa em branco')
    if (!empresa.logradouro || !empresa.bairro || !empresa.cidade) empresaPend.push('Endereço da empresa incompleto')
    if (!/^\d{7}$/.test(dig(empresa.codigoMunicipio))) empresaPend.push('Código IBGE do município da empresa ausente')
    if (dig(empresa.cep).length !== 8) empresaPend.push('CEP da empresa inválido')
    if (!empresa.respTecCnpj) empresaPend.push('Responsável técnico (infRespTec) não informado')
  }
  const fiscal: string[] = []
  if (!cert) fiscal.push('Certificado digital A1 não cadastrado (sem ele não há emissão)')
  else if ((cert as { validoAte?: Date | null }).validoAte && (cert as { validoAte: Date }).validoAte < new Date()) fiscal.push('Certificado digital vencido')
  if (regras === 0) fiscal.push('Nenhuma regra tributária cadastrada')
  if (empresa?.ambienteNFe === 2) fiscal.push('Ambiente da NF-e em homologação (notas sem valor fiscal)')
  if (cfg && !(await prisma.parametro.findFirst({ where: { empresaId, chave: 'fiscal.enquadramento' }, select: { id: true } }))) {
    fiscal.push('Enquadramento tributário não confirmado (Configurador → Empresa → aba Fiscal)')
  }

  return {
    resumo: {
      clientesAtivos: clientes.length,
      clientesComErro: listaClientes.filter((c) => c.erros.length > 0).length,
      clientesComAviso: listaClientes.filter((c) => c.erros.length === 0).length,
      produtosAtivos: produtos.length,
      produtosComErro: listaProdutos.filter((p) => p.erros.length > 0).length,
      produtosComAviso: listaProdutos.filter((p) => p.erros.length === 0).length,
      regrasTributarias: regras,
    },
    empresa: empresaPend,
    fiscal,
    clientes: listaClientes,
    produtos: listaProdutos,
  }
}
