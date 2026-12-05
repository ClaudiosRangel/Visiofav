import { z } from 'zod'
import { MODALIDADES_FRETE, ORIGENS_PEDIDO, PRIORIDADES, TIPOS_DESCONTO, TIPOS_ACRESCIMO, UFS_VALIDAS } from './pedido-venda.constants'

export const enderecoEntregaSchema = z.object({
  logradouro: z.string().min(1, 'Logradouro é obrigatório').max(200, 'Logradouro deve ter no máximo 200 caracteres'),
  numero: z.string().min(1, 'Número é obrigatório').max(20, 'Número deve ter no máximo 20 caracteres'),
  complemento: z.string().max(100, 'Complemento deve ter no máximo 100 caracteres').optional(),
  bairro: z.string().min(1, 'Bairro é obrigatório').max(100, 'Bairro deve ter no máximo 100 caracteres'),
  cidade: z.string().min(1, 'Cidade é obrigatória').max(100, 'Cidade deve ter no máximo 100 caracteres'),
  uf: z.string()
    .length(2, 'UF deve ter exatamente 2 caracteres')
    .regex(/^[A-Z]{2}$/, 'UF deve conter 2 caracteres maiúsculos')
    .refine((val) => (UFS_VALIDAS as readonly string[]).includes(val), { message: 'UF brasileira inválida' }),
  cep: z.string().regex(/^\d{8}$/, 'CEP deve conter exatamente 8 dígitos numéricos'),
  codigoIbge: z.string().regex(/^\d{7}$/, 'Código IBGE deve conter exatamente 7 dígitos').optional(),
})

export type EnderecoEntrega = z.infer<typeof enderecoEntregaSchema>

// ── Tolerância de formato do que a tela envia ─────────────────────────────────
// Data: aceita "AAAA-MM-DD" (campo de data) além de ISO completo; dia puro vira meio-dia UTC
// (não muda de dia no fuso de Brasília). Vazio = não informado.
const vazioParaUndefined = (v: unknown) => (v === '' || v === null ? undefined : v)
export const dataFlexivel = z.preprocess((v) => {
  const x = vazioParaUndefined(v)
  if (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.trim())) return `${x.trim()}T12:00:00.000Z`
  if (x instanceof Date) return x.toISOString()
  return x
}, z.string().datetime({ message: 'data inválida' }).optional())
// Modalidade de frete: aceita número (0, 1, 9) ou texto ("0").
const modalidadeFreteFlexivel = z.preprocess((v) => {
  const x = vazioParaUndefined(v)
  return typeof x === 'number' ? String(x) : x
}, z.enum(MODALIDADES_FRETE).optional())
const uuidOpcional = z.preprocess(vazioParaUndefined, z.string().uuid().optional())
// Endereço alternativo todo em branco = não informado (usa o do cliente).
const enderecoEntregaOpcional = z.preprocess((v) => {
  if (!v || typeof v !== 'object') return undefined
  const algum = Object.values(v as Record<string, unknown>).some((x) => typeof x === 'string' ? x.trim() !== '' : x != null)
  if (!algum) return undefined
  const limpo: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x === 'string') {
      const t = x.trim()
      if (t === '') continue
      limpo[k] = k === 'cep' ? t.replace(/\D/g, '') : k === 'uf' ? t.toUpperCase() : t
    } else if (x != null) limpo[k] = x
  }
  return limpo
}, enderecoEntregaSchema.optional())

// Item schema for creation/edit
export const itemPedidoVendaSchema = z.object({
  produtoId: z.string().uuid(),
  quantidade: z.number().positive('Quantidade deve ser maior que zero'),
  unidade: z.string().max(6).optional(),
  precoUnitario: z.number().min(0).optional(),
  desconto: z.number().min(0).max(100).optional().default(0),
  // Novos campos de item
  descontoValor: z.number().min(0).optional().default(0),
  frete: z.number().min(0).optional().default(0),
  seguro: z.number().min(0).optional().default(0),
  outrasDespesas: z.number().min(0).optional().default(0),
  observacaoItem: z.string().max(1000, 'Observação do item deve ter no máximo 1000 caracteres').optional(),
  dataEntregaItem: dataFlexivel,
  comissaoPercItem: z.number().min(0).max(100).optional().default(0),
})

// Acrescimo geral schema
export const acrescimoGeralSchema = z.object({
  tipoAcrescimo: z.enum(TIPOS_ACRESCIMO),
  valor: z.number().positive('Valor do acréscimo deve ser maior que zero'),
})

// Create pedido schema
export const createPedidoVendaSchema = z.object({
  clienteId: z.string().uuid(),
  vendedorId: uuidOpcional,
  tabelaPrecoId: z.string().uuid(),
  condicaoPagId: uuidOpcional,
  rotaId: z.string().uuid().optional().nullable(),
  itens: z.array(itemPedidoVendaSchema).min(1, 'Pelo menos um item é obrigatório'),
  // Novos campos de cabeçalho
  dataEntrega: dataFlexivel,
  observacao: z.string().max(1000, 'Observação deve ter no máximo 1000 caracteres').optional(),
  observacaoNota: z.string().max(2000, 'Observação fiscal deve ter no máximo 2000 caracteres').optional(),
  transportadoraId: uuidOpcional,
  modalidadeFrete: modalidadeFreteFlexivel,
  origemPedido: z.enum(ORIGENS_PEDIDO).optional().default('MANUAL'),
  prioridade: z.enum(PRIORIDADES).optional().default('NORMAL'),
  dataValidade: dataFlexivel,
  numeroPedidoCliente: z.string().max(60, 'Número do pedido do cliente deve ter no máximo 60 caracteres').optional(),
  tipoDesconto: z.enum(TIPOS_DESCONTO).optional(),
  descontoGeral: z.number().min(0).optional(),
  acrescimoGeral: acrescimoGeralSchema.optional(),
  enderecoEntrega: enderecoEntregaOpcional,
  orcamentoOrigemId: z.string().uuid().optional(),
  // Nota fiscal: volumes (grupo vol) e vencimentos das duplicatas (dias após a emissão, ex.: "28/35/42").
  volumeQuantidade: z.number().int().min(0).max(999999).nullable().optional(),
  volumeEspecie: z.string().max(60).nullable().optional(),
  pesoLiquido: z.number().min(0).max(99999999).nullable().optional(),
  pesoBruto: z.number().min(0).max(99999999).nullable().optional(),
  vencimentos: z
    .string()
    .max(120)
    .regex(/^\s*((\d{1,3}\s*[/;, ]\s*)*\d{1,3})?\s*$/, 'Vencimentos: dias separados por barra, ex.: 28/35/42')
    .nullable()
    .optional(),
})

// Edit pedido schema (partial, except itens which when provided must be complete)
export const editPedidoVendaSchema = createPedidoVendaSchema.partial()

export type CreatePedidoVendaInput = z.infer<typeof createPedidoVendaSchema>
export type EditPedidoVendaInput = z.infer<typeof editPedidoVendaSchema>
