import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'
import { authenticate } from '../../middleware/authenticate'
import { coordenadasOptionalSchema } from '../geolocalizacao/coord-validation'

/** Cadastro fiscal do cliente (docs/fiscal-analise-calcgraf-vs-vizor.md §3.3). Todos opcionais. */
const camposFiscaisClienteSchema = z.object({
  indicadorIe: z.union([z.literal(1), z.literal(2), z.literal(9)]).nullable().optional(),
  consumidorFinal: z.boolean().optional(),
  optanteSimples: z.boolean().optional(),
  inscricaoSuframa: z.string().trim().max(12).nullable().optional(),
  inscricaoMunicipal: z.string().trim().max(20).nullable().optional(),
  aliquotaIcms: z.number().min(0).max(100).nullable().optional(),
  exterior: z.boolean().optional(),
  codigoPais: z.string().trim().max(4).nullable().optional(),
  nomePais: z.string().trim().max(60).nullable().optional(),
  documentoEstrangeiro: z.string().trim().max(20).nullable().optional(),
  emailNfe: z.string().trim().max(200).nullable().optional(),
})

const texto = (n: number) => z.string().trim().max(n).nullable().optional()
const idOpcional = z.string().uuid().nullable().optional().or(z.literal('').transform(() => null))

/** Cadastro complementar: classificação, Entrega, Cobrança, Comercial e Faturamento. Todos opcionais. */
const camposComplementaresSchema = z.object({
  celular: texto(20),
  fax: texto(20),
  site: texto(200),
  naoContribuinteIpi: z.boolean().optional(),
  clientePrincipal: z.boolean().optional(),
  agencia: z.boolean().optional(),
  clienteTemporario: z.boolean().optional(),
  agrupamento: z.enum(['SEM', 'MATRIZ', 'COLIGADA']).optional(),
  clienteMatrizId: idOpcional,
  codigoExterno: texto(40),
  entregaNaTransportadora: z.boolean().optional(),
  bancoCobranca: texto(10),
  contatoCobrancaId: idOpcional,
  transportadoraId: idOpcional,
  prazoPagamentoPadraoId: idOpcional,
  contatoOrcamentoId: idOpcional,
  codigoContabil: texto(40),
  prazoProducaoDias: z.number().int().min(0).max(3650).nullable().optional(),
  excedenteOpPerc: z.number().min(0).max(100).nullable().optional(),
  excedenteFatPerc: z.number().min(0).max(100).nullable().optional(),
  naoAbaterExcedente: z.boolean().optional(),
  creditoRestrito: z.boolean().optional(),
  limiteCredito: z.number().min(0).nullable().optional(),
  validadeCredito: z.coerce.date().nullable().optional(),
  localidadeFrete: texto(80),
  incentivoSuframaIpi: z.boolean().optional(),
  ipiCst: texto(2),
  ipiEnquadramento: texto(3),
  enviarEmailNfe: z.boolean().optional(),
  emailNfeDanfe: z.boolean().optional(),
  emailNfeXml: z.boolean().optional(),
  contatoNfeId: idOpcional,
})

/** Os ids vinculados (matriz, transportadora, prazo, contatos) precisam ser da mesma empresa. */
async function validarVinculos(empresaId: string, clienteId: string | null, d: Record<string, any>): Promise<string | null> {
  if (d.clienteMatrizId) {
    if (d.clienteMatrizId === clienteId) return 'O cliente não pode ser a própria matriz'
    if (!(await prisma.cliente.findFirst({ where: { id: d.clienteMatrizId, empresaId }, select: { id: true } }))) return 'Cliente matriz não encontrado'
  }
  if (d.transportadoraId && !(await prisma.transportadora.findFirst({ where: { id: d.transportadoraId, empresaId }, select: { id: true } }))) return 'Transportadora não encontrada'
  if (d.prazoPagamentoPadraoId && !(await prisma.condicaoPagamentoComercial.findFirst({ where: { id: d.prazoPagamentoPadraoId, empresaId }, select: { id: true } }))) return 'Condição de pagamento não encontrada'
  for (const campo of ['contatoCobrancaId', 'contatoOrcamentoId', 'contatoNfeId']) {
    if (!d[campo]) continue
    if (!clienteId) return 'Os contatos padrão só podem ser escolhidos depois de cadastrar os contatos do cliente'
    const ok = await prisma.clienteContato.findFirst({ where: { id: d[campo], empresaId, clienteId }, select: { id: true } })
    if (!ok) return 'Contato não pertence a este cliente'
  }
  return null
}

export async function clienteRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  app.get('/', async (request) => {
    const user = request.user as { id: string; empresaId?: string }
    const q = z.object({
      page: z.coerce.number().default(1),
      limit: z.coerce.number().default(20),
      busca: z.string().optional(),
      search: z.string().optional(),
      status: z.string().optional(),
    }).parse(request.query)

    const search = q.busca || q.search
    const where: any = {}
    if (user.empresaId) where.empresaId = user.empresaId
    if (search) {
      where.OR = [
        { razaoSocial: { contains: search, mode: 'insensitive' } },
        { nomeFantasia: { contains: search, mode: 'insensitive' } },
        { cpfCnpj: { contains: search } },
      ]
      // Busca pelo código do Calcgraf (de-para por CNPJ já importado): se o termo
      // for um número inteiro, casa exatamente pelo codigoCalcgraf também.
      const termoNumerico = search.trim()
      if (/^\d+$/.test(termoNumerico)) {
        where.OR.push({ codigoCalcgraf: Number(termoNumerico) })
      }
    }
    if (q.status) where.status = q.status === 'true'

    const [data, total] = await Promise.all([
      prisma.cliente.findMany({ where, skip: (q.page - 1) * q.limit, take: q.limit, orderBy: { razaoSocial: 'asc' } }),
      prisma.cliente.count({ where }),
    ])

    // Quando o termo buscado é um código exato (codigoCalcgraf), traz esse
    // cliente para o TOPO da lista — senão ele se perderia no corte alfabético
    // (orderBy razaoSocial + limit). Reordena só a página já carregada.
    const termoNumerico = (search || '').trim()
    if (/^\d+$/.test(termoNumerico)) {
      const cod = Number(termoNumerico)
      data.sort((a, b) => {
        const aExato = (a as { codigoCalcgraf?: number | null }).codigoCalcgraf === cod ? 0 : 1
        const bExato = (b as { codigoCalcgraf?: number | null }).codigoCalcgraf === cod ? 0 : 1
        return aExato - bExato
      })
    }

    return { data, total }
  })

  // Um cliente pelo id (rótulo do cliente selecionado nas telas com busca no servidor).
  app.get('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!user.empresaId) return reply.status(404).send({ message: 'Cliente não encontrado' })
    const cliente = await prisma.cliente.findFirst({ where: { id, empresaId: user.empresaId } })
    if (!cliente) return reply.status(404).send({ message: 'Cliente não encontrado' })
    return cliente
  })

  app.post('/', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    const baseSchema = z.object({
      razaoSocial: z.string().min(1),
      nomeFantasia: z.string().optional(),
      cpfCnpj: z.string().min(1),
      inscEstadual: z.string().optional(),
      logradouro: z.string().optional(),
      numero: z.string().optional(),
      complemento: z.string().optional(),
      bairro: z.string().optional(),
      cidade: z.string().optional(),
      codigoMunicipio: z.string().max(7).optional(),
      uf: z.string().optional(),
      cep: z.string().optional(),
      telefone: z.string().optional(),
      email: z.string().optional(),
      rotaId: z.string().uuid().optional().nullable(),
      // Shelf life mínimo de expedição exigido pelo cliente (dias). Opcional.
      shelfLifeMinimoExpedicaoDias: z.number().int().min(0).nullable().optional(),
      // Observação do cliente (paridade) — exibida como alerta no orçamento e
      // impressa na proposta. Texto livre, até 1000 caracteres.
      observacao: z.string().max(1000).optional().nullable(),
      // Diferimento total do ICMS nas vendas internas (a NF-e sai com CST 51).
      icmsDiferimento: z.boolean().optional(),
    }).merge(camposFiscaisClienteSchema).merge(camposComplementaresSchema)

    const schema = baseSchema.merge(coordenadasOptionalSchema.innerType()).refine(
      (data) => {
        const hasLat = data.latitude !== undefined && data.latitude !== null
        const hasLng = data.longitude !== undefined && data.longitude !== null
        return hasLat === hasLng
      },
      { message: 'Latitude e longitude devem ser fornecidas em conjunto' }
    )

    const data = schema.parse(request.body)

    if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })

    // Validate rotaId belongs to same empresa
    if (data.rotaId) {
      const rota = await prisma.rota.findFirst({
        where: { id: data.rotaId, empresaId: user.empresaId },
      })
      if (!rota) return reply.status(422).send({ message: 'Rota não encontrada ou não pertence a esta empresa' })
    }

    const erroVinculo = await validarVinculos(user.empresaId, null, data)
    if (erroVinculo) return reply.status(422).send({ message: erroVinculo })

    return reply.status(201).send(await prisma.cliente.create({ data: { ...data, empresaId: user.empresaId } }))
  })

  app.put('/:id', async (request, reply) => {
    const user = request.user as { id: string; empresaId?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const baseSchema = z.object({
      razaoSocial: z.string().optional(),
      nomeFantasia: z.string().optional(),
      cpfCnpj: z.string().optional(),
      inscEstadual: z.string().optional(),
      logradouro: z.string().optional(),
      numero: z.string().optional(),
      complemento: z.string().optional(),
      bairro: z.string().optional(),
      cidade: z.string().optional(),
      codigoMunicipio: z.string().max(7).optional(),
      uf: z.string().optional(),
      cep: z.string().optional(),
      telefone: z.string().optional(),
      email: z.string().optional(),
      rotaId: z.string().uuid().optional().nullable(),
      // Shelf life mínimo de expedição exigido pelo cliente (dias). Opcional.
      shelfLifeMinimoExpedicaoDias: z.number().int().min(0).nullable().optional(),
      // Observação do cliente (paridade) — exibida como alerta no orçamento e
      // impressa na proposta. Texto livre, até 1000 caracteres.
      observacao: z.string().max(1000).optional().nullable(),
      // Diferimento total do ICMS nas vendas internas (a NF-e sai com CST 51).
      icmsDiferimento: z.boolean().optional(),
    }).merge(camposFiscaisClienteSchema).merge(camposComplementaresSchema)

    const schema = baseSchema.merge(coordenadasOptionalSchema.innerType()).refine(
      (data) => {
        const hasLat = data.latitude !== undefined && data.latitude !== null
        const hasLng = data.longitude !== undefined && data.longitude !== null
        return hasLat === hasLng
      },
      { message: 'Latitude e longitude devem ser fornecidas em conjunto' }
    )

    const data = schema.parse(request.body)

    // Validate rotaId belongs to same empresa
    if (data.rotaId) {
      if (!user.empresaId) return reply.status(400).send({ message: 'Empresa não selecionada' })
      const rota = await prisma.rota.findFirst({
        where: { id: data.rotaId, empresaId: user.empresaId },
      })
      if (!rota) return reply.status(422).send({ message: 'Rota não encontrada ou não pertence a esta empresa' })
    }

    // Isolamento por empresa: só altera cliente da empresa do usuário.
    const doUsuario = await prisma.cliente.findFirst({ where: { id, empresaId: user.empresaId }, select: { id: true } })
    if (!doUsuario) return reply.status(404).send({ message: 'Cliente não encontrado' })
    const erroVinculo = await validarVinculos(user.empresaId as string, id, data)
    if (erroVinculo) return reply.status(422).send({ message: erroVinculo })
    const updated = await prisma.cliente.update({ where: { id }, data })

    // Invalidar sequências de entrega quando coordenadas são alteradas
    if (data.latitude !== undefined || data.longitude !== undefined) {
      // Buscar documentoFiscalIds vinculadas a este cliente (via DocumentoFiscal → vendaEfetivada → pedidoVenda → clienteId)
      const nfesDoCliente = await prisma.documentoFiscal.findMany({
        where: {
          empresaId: updated.empresaId,
          vendaEfetivada: {
            pedidoVenda: {
              clienteId: id,
            },
          },
        },
        select: { id: true },
      })

      if (nfesDoCliente.length > 0) {
        const nfeIds = nfesDoCliente.map((n) => n.id)

        // Buscar MapaCarregamentos em status AGUARDANDO_SEPARACAO ou EM_CARREGAMENTO
        // que contenham NFs desse cliente e tenham sequência válida
        const mapasAfetados = await prisma.mapaCarregamento.findMany({
          where: {
            empresaId: updated.empresaId,
            sequenciaValida: true,
            status: { in: ['AGUARDANDO_SEPARACAO', 'EM_CARREGAMENTO'] },
            nfs: {
              some: {
                nfeId: { in: nfeIds },
              },
            },
          },
          select: { id: true },
        })

        if (mapasAfetados.length > 0) {
          const mapaIds = mapasAfetados.map((m) => m.id)

          await prisma.$transaction([
            // Invalidar os mapas
            prisma.mapaCarregamento.updateMany({
              where: { id: { in: mapaIds } },
              data: { sequenciaValida: false, distanciaTotalKm: null },
            }),
            // Limpar ordemEntrega e distanciaParcialKm nas NFs desses mapas
            prisma.mapaCarregamentoNf.updateMany({
              where: { mapaCarregamentoId: { in: mapaIds } },
              data: { ordemEntrega: null, distanciaParcialKm: null },
            }),
          ])
        }
      }
    }

    return updated
  })

  app.patch('/:id/inativar', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const doUsuario = await prisma.cliente.findFirst({ where: { id, empresaId: user.empresaId }, select: { id: true } })
    if (!doUsuario) return reply.status(404).send({ message: 'Cliente não encontrado' })
    return prisma.cliente.update({ where: { id }, data: { status: false } })
  })

  app.delete('/:id', async (request, reply) => {
    const user = request.user as { empresaId?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const doUsuario = await prisma.cliente.findFirst({ where: { id, empresaId: user.empresaId }, select: { id: true } })
    if (!doUsuario) return reply.status(404).send({ message: 'Cliente não encontrado' })
    await prisma.$transaction([
      prisma.clienteEndereco.deleteMany({ where: { clienteId: id, empresaId: user.empresaId } }),
      prisma.clienteContato.deleteMany({ where: { clienteId: id, empresaId: user.empresaId } }),
      prisma.cliente.delete({ where: { id } }),
    ])
    return reply.status(204).send()
  })

  // ── Endereços de entrega/cobrança e contatos (lista inteira substituída a cada gravação) ──
  const enderecoSchema = z.object({
    tipo: z.enum(['ENTREGA', 'COBRANCA']),
    descricao: texto(80), cnpj: texto(20), inscEstadual: texto(20), contato: texto(100), telefone: texto(30),
    logradouro: texto(200), numero: texto(20), complemento: texto(100), bairro: texto(100), cidade: texto(100),
    codigoMunicipio: texto(7), uf: texto(2), cep: texto(10), padrao: z.boolean().optional(), ativo: z.boolean().optional(),
  })
  const contatoSchema = z.object({
    id: z.string().uuid().optional(),
    nome: z.string().trim().min(1, 'Nome do contato é obrigatório').max(120),
    cargo: texto(80), telefone: texto(30), celular: texto(30), email: texto(200), aniversario: texto(10),
    recebeOrcamento: z.boolean().optional(), recebeNfe: z.boolean().optional(), recebeCobranca: z.boolean().optional(),
    observacao: texto(300), ativo: z.boolean().optional(),
  })

  async function clienteDaEmpresa(request: any) {
    const user = request.user as { empresaId?: string }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    if (!user.empresaId) return null
    const c = await prisma.cliente.findFirst({ where: { id, empresaId: user.empresaId }, select: { id: true } })
    return c ? { clienteId: c.id, empresaId: user.empresaId } : null
  }

  app.get('/:id/enderecos', async (request, reply) => {
    const ctx = await clienteDaEmpresa(request)
    if (!ctx) return reply.status(404).send({ message: 'Cliente não encontrado' })
    return prisma.clienteEndereco.findMany({ where: ctx, orderBy: [{ tipo: 'asc' }, { padrao: 'desc' }, { criadoEm: 'asc' }] })
  })

  app.put('/:id/enderecos', async (request, reply) => {
    const ctx = await clienteDaEmpresa(request)
    if (!ctx) return reply.status(404).send({ message: 'Cliente não encontrado' })
    const { enderecos } = z.object({ enderecos: z.array(enderecoSchema).max(100) }).parse(request.body)
    // Só um padrão por tipo: o primeiro marcado (ou o primeiro da lista).
    const marcados = new Set<string>()
    const linhas = enderecos.map((e) => ({ ...e, padrao: !!e.padrao }))
    for (const tipo of ['ENTREGA', 'COBRANCA']) {
      const doTipo = linhas.filter((l) => l.tipo === tipo)
      const p = doTipo.find((l) => l.padrao) ?? doTipo[0]
      for (const l of doTipo) l.padrao = l === p
      if (p) marcados.add(tipo)
    }
    await prisma.$transaction([
      prisma.clienteEndereco.deleteMany({ where: ctx }),
      prisma.clienteEndereco.createMany({ data: linhas.map((l) => ({ ...l, ...ctx, origem: 'MANUAL' })) }),
    ])
    return prisma.clienteEndereco.findMany({ where: ctx, orderBy: [{ tipo: 'asc' }, { padrao: 'desc' }, { criadoEm: 'asc' }] })
  })

  app.get('/:id/contatos', async (request, reply) => {
    const ctx = await clienteDaEmpresa(request)
    if (!ctx) return reply.status(404).send({ message: 'Cliente não encontrado' })
    return prisma.clienteContato.findMany({ where: ctx, orderBy: { nome: 'asc' } })
  })

  app.put('/:id/contatos', async (request, reply) => {
    const ctx = await clienteDaEmpresa(request)
    if (!ctx) return reply.status(404).send({ message: 'Cliente não encontrado' })
    const { contatos } = z.object({ contatos: z.array(contatoSchema).max(200) }).parse(request.body)
    // Mantém o id dos contatos existentes (são referenciados como contato padrão no cliente).
    const existentes = await prisma.clienteContato.findMany({ where: ctx, select: { id: true } })
    const idsExistentes = new Set(existentes.map((e) => e.id))
    const manter = contatos.filter((c) => c.id && idsExistentes.has(c.id))
    const remover = [...idsExistentes].filter((id) => !manter.some((m) => m.id === id))
    await prisma.$transaction([
      prisma.clienteContato.deleteMany({ where: { ...ctx, id: { in: remover } } }),
      ...manter.map(({ id, ...d }) => prisma.clienteContato.update({ where: { id: id! }, data: d })),
      prisma.clienteContato.createMany({ data: contatos.filter((c) => !c.id || !idsExistentes.has(c.id)).map(({ id: _id, ...d }) => ({ ...d, ...ctx })) }),
      // Contato padrão removido deixa de ser padrão.
      prisma.cliente.updateMany({ where: { id: ctx.clienteId, empresaId: ctx.empresaId, contatoCobrancaId: { in: remover } }, data: { contatoCobrancaId: null } }),
      prisma.cliente.updateMany({ where: { id: ctx.clienteId, empresaId: ctx.empresaId, contatoOrcamentoId: { in: remover } }, data: { contatoOrcamentoId: null } }),
      prisma.cliente.updateMany({ where: { id: ctx.clienteId, empresaId: ctx.empresaId, contatoNfeId: { in: remover } }, data: { contatoNfeId: null } }),
    ])
    return prisma.clienteContato.findMany({ where: ctx, orderBy: { nome: 'asc' } })
  })
}
