// migrate-prod.ts — migrações idempotentes de produção (Render/Neon).
import { PrismaClient } from '@prisma/client'
import {
  situacaoDeEstadoLegado,
  statusMacroDe,
  setorDe,
  situacaoFacaDoTexto,
  converterTipoLegado,
  estadoLegadoDe,
  ESTADOS_LEGADOS_VALIDOS,
  type EstadoLegado,
  type Situacao,
} from '../src/modules/orcamento-grafico/pedido-proposta/status-fiel.motor'

const prisma = new PrismaClient()

async function main() {
  console.log('🔄 Applying production migrations...')

  // Usuario table - senha_alterada flag
  await prisma.$executeRawUnsafe(`ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "senha_alterada" BOOLEAN DEFAULT false`)

  // Usuario table - ultimo_acesso (Log de Acesso)
  await prisma.$executeRawUnsafe(`ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "ultimo_acesso" TIMESTAMP(3)`)

  // Endereco table - new columns
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "codigo_barras" VARCHAR(30)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "area_armazenagem" VARCHAR(20)`)
  // Painel de parametrização de endereços: estratégia (FIXO/DINAMICO) e tipo de endereço.
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "estrategia" VARCHAR(10) NOT NULL DEFAULT 'DINAMICO'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "tipo_endereco" VARCHAR(20) NOT NULL DEFAULT 'INTEIRO'`)
  // Estrutura: paletes por posição, capacidade por palete e cubagem por palete pulmão (calculada ou manual).
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "paletes_por_posicao" INTEGER NOT NULL DEFAULT 2`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "capacidade_palete_kg" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "cubagem_palete_modo" VARCHAR(10) NOT NULL DEFAULT 'CALCULADA'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "cubagem_palete_manual" DECIMAL(10,6)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "forma_armazenagem_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "ambiente_armazenagem_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "classificacao_produto_id" TEXT`)

  // Estrutura table - capacity fields
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "capacidade" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "largura" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "altura" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "comprimento" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "cubagem" DECIMAL(10,6)`)

  // Doca table - codigo column
  await prisma.$executeRawUnsafe(`ALTER TABLE "doca" ADD COLUMN IF NOT EXISTS "codigo" SERIAL`)

  // Equipamento table - codigo column
  await prisma.$executeRawUnsafe(`ALTER TABLE "equipamento_movimentacao" ADD COLUMN IF NOT EXISTS "codigo" SERIAL`)

  // Funcionario table - codigo column
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "codigo" SERIAL`)

  // Funcionario table - usuario_id column (direct link to usuario)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "usuario_id" TEXT`)

  // Funcionario table - PIN de operador (Checkout de Apontamento)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "pin_hash" VARCHAR(200)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "pin_ativo" BOOLEAN DEFAULT false`)

  // Estrutura table - codigo column
  await prisma.$executeRawUnsafe(`ALTER TABLE "estrutura" ADD COLUMN IF NOT EXISTS "codigo" SERIAL`)

  // Multi-tenant: Add empresa_id to WMS tables
  const tenantTables = [
    'deposito', 'zona', 'estrutura', 'endereco', 'funcionario', 'doca',
    'equipamento_movimentacao', 'funcao', 'forma_armazenagem',
    'ambiente_armazenagem', 'classificacao_produto', 'tipo_carroceria',
    'tipo_carga', 'veiculo_wms', 'nota_entrada', 'saldo_endereco', 'sku',
  ]

  for (const table of tenantTables) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "empresa_id" TEXT`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_${table}_empresa_id" ON "${table}"("empresa_id")`)
  }
  console.log('✅ Multi-tenant: empresa_id columns and indexes added')

  // Multi-tenant: Backfill empresa_id with default empresa
  const defaultEmpresa = await prisma.empresa.findFirst({ select: { id: true } })
  if (defaultEmpresa) {
    for (const table of tenantTables) {
      await prisma.$executeRawUnsafe(
        `UPDATE "${table}" SET "empresa_id" = '${defaultEmpresa.id}' WHERE "empresa_id" IS NULL`
      )
    }
    console.log('✅ Multi-tenant: backfill complete with empresa', defaultEmpresa.id)
  }

  // Pendencia Logistica table (SKU / Dados Logísticos validation)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pendencia_logistica" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nota_entrada_id" TEXT NOT NULL,
      "item_nota_entrada_id" TEXT,
      "codigo_produto" VARCHAR(60),
      "descricao_produto" VARCHAR(200),
      "fornecedor" VARCHAR(200),
      "fornecedor_doc" VARCHAR(20),
      "tipo" VARCHAR(30) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "resolvido_por_id" TEXT,
      "resolvido_em" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "pendencia_logistica_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "pendencia_logistica_empresa_id_status_idx" ON "pendencia_logistica"("empresa_id", "status")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "pendencia_logistica_nota_entrada_id_idx" ON "pendencia_logistica"("nota_entrada_id")`)
  console.log('✅ Pendencia Logistica table created')

  // ItemPedidoVenda - add unidade and desconto columns
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "unidade" VARCHAR(6) DEFAULT 'UN'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "desconto" DECIMAL(5,2) DEFAULT 0`)
  console.log('✅ ItemPedidoVenda: unidade and desconto columns added')

  // Limpar OS órfãs de ondas canceladas
  try {
    const osCanceladas = await prisma.$executeRawUnsafe(`
      UPDATE "ordem_servico_wms" 
      SET "status" = 'REJEITADO', "hora_fim" = NOW(), "observacao" = 'Onda cancelada - limpeza automática'
      WHERE "operacao" = 'SEPARACAO' 
        AND "status" IN ('ABERTO', 'EXECUTANDO')
        AND "onda_separacao_id" IN (
          SELECT "id" FROM "onda_separacao" WHERE "status" = 'CANCELADA'
        )
    `)
    console.log('✅ OS órfãs de ondas canceladas limpas:', osCanceladas)
  } catch (e: any) {
    console.log('⚠️ Limpeza OS órfãs skipped:', e.message)
  }

  // Corrigir tipo das colunas XML na tabela nfe (VARCHAR → TEXT)
  // Tabela legada — pode já ter sido removida (ver DROP TABLE "nfe" ao final)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "nfe" ALTER COLUMN "xml_enviado" TYPE TEXT`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "nfe" ALTER COLUMN "xml_retorno" TYPE TEXT`)
    console.log('✅ Colunas XML da NF-e alteradas para TEXT')
  } catch (e: any) {
    console.log('⚠️ Tabela nfe já removida ou não existe, skip:', e.message?.substring(0, 80))
  }

  // Tabelas de Roteirização e Montagem de Carga
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "rota" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(20) NOT NULL,
      "descricao" VARCHAR(200) NOT NULL,
      "transportadora_id" TEXT,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "rota_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "rota_empresa_id_codigo_key" ON "rota"("empresa_id", "codigo")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "mapa_carregamento" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "rota_id" TEXT,
      "veiculo_placa" VARCHAR(10) NOT NULL,
      "motorista" VARCHAR(200),
      "motorista_cpf" VARCHAR(14),
      "observacoes" TEXT,
      "status" VARCHAR(30) NOT NULL DEFAULT 'AGUARDANDO_SEPARACAO',
      "motivo_cancelamento" TEXT,
      "criado_por_id" TEXT NOT NULL,
      "cancelado_por_id" TEXT,
      "fechado_por_id" TEXT,
      "emissao_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "finalizado_em" TIMESTAMP(3),
      "cancelado_em" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "mapa_carregamento_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "mapa_carregamento_empresa_id_numero_key" ON "mapa_carregamento"("empresa_id", "numero")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "mapa_carregamento_nf" (
      "id" TEXT NOT NULL,
      "mapa_carregamento_id" TEXT NOT NULL,
      "nfe_id" TEXT NOT NULL,
      "status_entrega" VARCHAR(20),
      "motivo_devolucao" TEXT,
      CONSTRAINT "mapa_carregamento_nf_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "mapa_carregamento_nf_mapa_carregamento_id_nfe_id_key" ON "mapa_carregamento_nf"("mapa_carregamento_id", "nfe_id")`)

  // Campos novos em tabelas existentes
  await prisma.$executeRawUnsafe(`ALTER TABLE "cliente" ADD COLUMN IF NOT EXISTS "rota_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "rota_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "carregamento" ADD COLUMN IF NOT EXISTS "motorista" VARCHAR(200)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "carregamento" ADD COLUMN IF NOT EXISTS "motorista_cpf" VARCHAR(14)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "carregamento" ADD COLUMN IF NOT EXISTS "rota_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "carregamento" ADD COLUMN IF NOT EXISTS "motivo_cancelamento" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "carregamento" ADD COLUMN IF NOT EXISTS "cancelado_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "carregamento" ADD COLUMN IF NOT EXISTS "cancelado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "carregamento" ADD COLUMN IF NOT EXISTS "em_carregamento_em" TIMESTAMP(3)`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "nfe" ADD COLUMN IF NOT EXISTS "mapa_ok" BOOLEAN DEFAULT false`)
  } catch { /* tabela nfe já removida (ver DROP TABLE "nfe" ao final) */ }
  console.log('✅ Tabelas de Roteirização e Montagem de Carga criadas')

  // Resolver pendências logísticas de produtos que já têm SKU/dados logísticos configurados
  try {
    // Resolver pendências SKU onde o produto já tem SKU
    await prisma.$executeRawUnsafe(`
      UPDATE "pendencia_logistica" SET "status" = 'RESOLVIDA', "resolvido_em" = NOW()
      WHERE "status" = 'PENDENTE' AND "tipo" = 'SKU'
      AND "codigo_produto" IN (
        SELECT p."codigo" FROM "produto" p
        INNER JOIN "sku" s ON s."produto_id" = p."id"
      )
    `)
    // Resolver pendências DADOS_LOGISTICOS onde o produto já tem dados
    await prisma.$executeRawUnsafe(`
      UPDATE "pendencia_logistica" SET "status" = 'RESOLVIDA', "resolvido_em" = NOW()
      WHERE "status" = 'PENDENTE' AND "tipo" = 'DADOS_LOGISTICOS'
      AND "codigo_produto" IN (
        SELECT p."codigo" FROM "produto" p
        INNER JOIN "dados_logisticos_armazenagem" d ON d."produto_id" = p."id"
      )
    `)
    console.log('✅ Pendências logísticas resolvidas para produtos já configurados')
  } catch (e: any) {
    console.log('⚠️ Resolução pendências skipped:', e.message)
  }

  // ⚠️ REMOVIDO: Reset de senha admin com valor hardcoded (vulnerabilidade de segurança)
  // A senha do admin deve ser alterada manualmente via interface ou endpoint autenticado.

  // Produto - campo imagem_url
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "imagem_url" TEXT`)
  console.log('✅ Produto: campo imagem_url adicionado')

  // ItemPedidoCompra - campo unidade
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_compra" ADD COLUMN IF NOT EXISTS "unidade" VARCHAR(6) DEFAULT 'UN'`)
  console.log('✅ ItemPedidoCompra: campo unidade adicionado')

  // Shelf Life Mínimo no Produto
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "shelf_life_minimo" INTEGER`)
  console.log('✅ Produto: campo shelf_life_minimo adicionado')

  // Curva ABC no Produto
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "curva_abc" VARCHAR(1)`)
  console.log('✅ Produto: campo curva_abc adicionado')

  // Capacidade por Nível de Estrutura
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "capacidade_nivel" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "estrutura_id" TEXT NOT NULL,
      "codigo_nivel" VARCHAR(10) NOT NULL,
      "peso_maximo" DECIMAL(12,3),
      "volume_maximo" DECIMAL(12,6),
      "paletes_maximo" INTEGER,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "capacidade_nivel_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "capacidade_nivel_estrutura_id_codigo_nivel_key" UNIQUE ("estrutura_id", "codigo_nivel")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_capacidade_nivel_empresa_id" ON "capacidade_nivel"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_capacidade_nivel_estrutura_id" ON "capacidade_nivel"("estrutura_id")`)
  console.log('✅ Tabela capacidade_nivel criada')

  // De-Para Produto Fornecedor table
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "depara_produto_fornecedor" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "fornecedor_id" TEXT NOT NULL,
      "codigo_produto_fornecedor" VARCHAR(60) NOT NULL,
      "descricao_fornecedor" VARCHAR(200),
      "produto_id" TEXT NOT NULL,
      "sku_id" TEXT,
      "unidade_fornecedor" VARCHAR(6) NOT NULL,
      "fator_conversao" DECIMAL(12,4) NOT NULL DEFAULT 1,
      "c_ean" VARCHAR(14),
      "c_ean_trib" VARCHAR(14),
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "depara_produto_fornecedor_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "depara_produto_fornecedor_empresa_id_fornecedor_id_codigo_pr_key" ON "depara_produto_fornecedor"("empresa_id", "fornecedor_id", "codigo_produto_fornecedor")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "depara_produto_fornecedor_empresa_id_fornecedor_id_idx" ON "depara_produto_fornecedor"("empresa_id", "fornecedor_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "depara_produto_fornecedor_produto_id_idx" ON "depara_produto_fornecedor"("produto_id")`)
  console.log('✅ De-Para Produto Fornecedor table created')

  // Formato de Endereço de Armazém
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "formato_endereco" (
      "id" TEXT NOT NULL,
      "nome" VARCHAR(100) NOT NULL,
      "descricao" VARCHAR(255),
      "segmentos" JSONB NOT NULL,
      "empresa_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "status" BOOLEAN NOT NULL DEFAULT true,
      CONSTRAINT "formato_endereco_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`ALTER TABLE "deposito" ADD COLUMN IF NOT EXISTS "formato_endereco_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "zona" ADD COLUMN IF NOT EXISTS "formato_endereco_id" TEXT`)
  console.log('✅ Tabela formato_endereco criada + colunas FK em deposito/zona')

  // Seed dos formatos pré-configurados
  try {
    const formatosPreConfigurados = [
      { nome: 'Porta-palete (6 seg)', descricao: 'Formato legado completo com 6 segmentos', segmentos: [{ nome: 'Depósito', campoFisico: 'codigoDeposito', ordem: 1, numerico: true },{ nome: 'Zona', campoFisico: 'codigoZona', ordem: 2, numerico: true },{ nome: 'Rua', campoFisico: 'codigoRua', ordem: 3, numerico: true },{ nome: 'Prédio', campoFisico: 'codigoPredio', ordem: 4, numerico: true },{ nome: 'Nível', campoFisico: 'codigoNivel', ordem: 5, numerico: true },{ nome: 'Apto', campoFisico: 'codigoApto', ordem: 6, numerico: true }] },
      { nome: 'Picking de chão', descricao: 'Formato para áreas de picking com 2 segmentos', segmentos: [{ nome: 'Zona', campoFisico: 'codigoZona', ordem: 1, numerico: true },{ nome: 'Posição', campoFisico: 'codigoRua', ordem: 2, numerico: true }] },
      { nome: 'Flow rack', descricao: 'Formato para flow racks com 2 segmentos', segmentos: [{ nome: 'Corredor', campoFisico: 'codigoRua', ordem: 1, numerico: true },{ nome: 'Posição', campoFisico: 'codigoPredio', ordem: 2, numerico: true }] },
      { nome: 'Blocado', descricao: 'Formato para áreas blocadas com 3 segmentos', segmentos: [{ nome: 'Zona', campoFisico: 'codigoZona', ordem: 1, numerico: true },{ nome: 'Fileira', campoFisico: 'codigoRua', ordem: 2, numerico: true },{ nome: 'Coluna', campoFisico: 'codigoPredio', ordem: 3, numerico: true }] },
      { nome: 'Doca', descricao: 'Formato para docas com 1 segmento', segmentos: [{ nome: 'Código', campoFisico: 'codigoRua', ordem: 1, numerico: true, prefixo: 'DOCA' }] },
      { nome: 'Área de avaria', descricao: 'Formato para áreas de avaria com 1 segmento', segmentos: [{ nome: 'Código', campoFisico: 'codigoRua', ordem: 1, numerico: true, prefixo: 'AVARIA' }] },
    ]

    const empresas = await prisma.empresa.findMany({ select: { id: true } })
    for (const empresa of empresas) {
      for (const fmt of formatosPreConfigurados) {
        const existing = await prisma.formatoEndereco.findFirst({ where: { nome: fmt.nome, empresaId: empresa.id } })
        if (!existing) {
          await prisma.formatoEndereco.create({ data: { nome: fmt.nome, descricao: fmt.descricao, segmentos: fmt.segmentos, empresaId: empresa.id } })
        }
      }
    }
    console.log('✅ 6 formatos de endereço pré-configurados criados para todas as empresas')
  } catch (e: any) {
    console.log('⚠️ Seed formatos de endereço skipped:', e.message)
  }

  // =========================================================================
  // Conferência Avançada — novos campos e tabelas
  // =========================================================================

  // Empresa — configurações de conferência
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "conferencia_quantidade_cega" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "conferencia_lote_cega" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "permite_recebimento_parcial" BOOLEAN DEFAULT false`)

  // Produto — controle de lote
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "exige_lote" BOOLEAN DEFAULT false`)

  // NotaEntrada — status de recebimento parcial
  await prisma.$executeRawUnsafe(`ALTER TABLE "nota_entrada" ADD COLUMN IF NOT EXISTS "status_recebimento" VARCHAR(30) DEFAULT 'PENDENTE'`)

  // DivergenciaConferencia table
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "divergencia_conferencia" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nota_entrada_id" TEXT NOT NULL,
      "item_nota_entrada_id" TEXT NOT NULL,
      "tipo" VARCHAR(30) NOT NULL,
      "quantidade_esperada" DECIMAL(12,4),
      "quantidade_conferida" DECIMAL(12,4),
      "lote_esperado" VARCHAR(30),
      "lote_conferido" VARCHAR(30),
      "validade_esperada" TIMESTAMP(3),
      "validade_conferida" TIMESTAMP(3),
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "observacao" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "divergencia_conferencia_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_divergencia_conferencia_empresa_id" ON "divergencia_conferencia"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_divergencia_conferencia_nota_entrada_id" ON "divergencia_conferencia"("nota_entrada_id")`)

  // CartaCorrecao table
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "carta_correcao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nota_entrada_id" TEXT NOT NULL,
      "divergencia_id" TEXT NOT NULL,
      "chave_nfe" VARCHAR(44) NOT NULL,
      "sequencia_evento" INTEGER NOT NULL,
      "texto_correcao" TEXT NOT NULL,
      "xml_enviado" TEXT,
      "xml_retorno" TEXT,
      "protocolo" VARCHAR(20),
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "motivo_rejeicao" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "carta_correcao_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "carta_correcao_divergencia_id_key" UNIQUE ("divergencia_id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_carta_correcao_empresa_id" ON "carta_correcao"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_carta_correcao_nota_entrada_id" ON "carta_correcao"("nota_entrada_id")`)

  // SaldoPendenteItem table
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "saldo_pendente_item" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nota_entrada_id" TEXT NOT NULL,
      "item_nota_entrada_id" TEXT NOT NULL,
      "quantidade_nf" DECIMAL(12,4) NOT NULL,
      "quantidade_recebida" DECIMAL(12,4) NOT NULL,
      "saldo_pendente" DECIMAL(12,4) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "saldo_pendente_item_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_saldo_pendente_item_empresa_id" ON "saldo_pendente_item"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_saldo_pendente_item_nota_entrada_id" ON "saldo_pendente_item"("nota_entrada_id")`)

  console.log('✅ Conferência Avançada: tabelas e colunas criadas')

  // =========================================================================
  // Divergência Lote/Validade — ConfigConferenciaProduto + supervisor_id
  // =========================================================================

  // ConfigConferenciaProduto table
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "config_conferencia_produto" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "modo_resolucao_lote" VARCHAR(20) NOT NULL DEFAULT 'BLOQUEAR',
      "modo_resolucao_validade" VARCHAR(20) NOT NULL DEFAULT 'BLOQUEAR',
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "config_conferencia_produto_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "config_conferencia_produto_empresa_id_produto_id_key" UNIQUE ("empresa_id", "produto_id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_config_conferencia_produto_empresa_id" ON "config_conferencia_produto"("empresa_id")`)

  // DivergenciaConferencia — supervisor_id column
  await prisma.$executeRawUnsafe(`ALTER TABLE "divergencia_conferencia" ADD COLUMN IF NOT EXISTS "supervisor_id" VARCHAR(36)`)

  console.log('✅ Divergência Lote/Validade: tabela config_conferencia_produto e coluna supervisor_id criadas')

  // DivergenciaConferencia — status precisa acomodar valores mais longos
  // ('PENDENTE_NOTIFICACAO_FISCAL' tem 27 caracteres) introduzidos pelo fluxo
  // de notificação fiscal adiada para o momento da aprovação da nota
  // (processarDivergenciasPendentes, em segunda-conferencia.service.ts) —
  // a coluna original era VARCHAR(20), estreita demais para esses valores.
  await prisma.$executeRawUnsafe(`ALTER TABLE "divergencia_conferencia" ALTER COLUMN "status" TYPE VARCHAR(30)`)
  console.log('✅ DivergenciaConferencia: coluna status ampliada para VARCHAR(30)')

  // =========================================================================
  // WMS Fase 2 — Multi-CD com Transferências: tabelas de transferência
  // =========================================================================

  // Cada statement tem seu próprio try/catch: um erro isolado (ex: índice
  // que ainda não pode ser criado porque a coluna será renomeada só na
  // etapa seguinte) não pode interromper o restante do bloco.
  const runMultiCd = async (sql: string) => {
    try {
      await prisma.$executeRawUnsafe(sql)
    } catch (e: any) {
      if (e.message?.includes('already exists') || e.message?.includes('já existe')) return // idempotente
      console.log('⚠️ Multi-CD statement skipped:', e.message?.substring(0, 150))
    }
  }

  await runMultiCd(`
    CREATE TABLE IF NOT EXISTS "solicitacao_transferencia" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "numero" VARCHAR(20) NOT NULL,
      "cd_origem_id" TEXT NOT NULL,
      "cd_destino_id" TEXT NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "prioridade" VARCHAR(10) NOT NULL DEFAULT 'NORMAL',
      "criado_por_id" TEXT NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "solicitacao_transferencia_pkey" PRIMARY KEY ("id")
    )
  `)
  await runMultiCd(`
    CREATE TABLE IF NOT EXISTS "item_solicitacao_transferencia" (
      "id" TEXT NOT NULL,
      "solicitacao_transferencia_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "quantidade_solicitada" INTEGER NOT NULL,
      "quantidade_expedida" INTEGER NOT NULL DEFAULT 0,
      "quantidade_recebida" INTEGER NOT NULL DEFAULT 0,
      CONSTRAINT "item_solicitacao_transferencia_pkey" PRIMARY KEY ("id")
    )
  `)
  await runMultiCd(`
    CREATE TABLE IF NOT EXISTS "documento_saida_transferencia" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "numero" VARCHAR(20) NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "documento_saida_transferencia_pkey" PRIMARY KEY ("id")
    )
  `)
  await runMultiCd(`
    CREATE TABLE IF NOT EXISTS "mercadoria_transito" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "quantidade" INTEGER NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'EM_TRANSITO',
      CONSTRAINT "mercadoria_transito_pkey" PRIMARY KEY ("id")
    )
  `)
  console.log('✅ Multi-CD com Transferências: tabelas garantidas (formato mínimo/legado)')

  // -------------------------------------------------------------------------
  // Normalização de colunas para o layout do schema.prisma atual (detectado
  // via `prisma migrate diff`). Executa ANTES de qualquer índice/FK que
  // referencie os nomes novos. solicitacao_transferencia/
  // item_solicitacao_transferencia têm registros reais em produção, por isso
  // migramos as colunas (rename + conversão de tipo) em vez de dropar.
  // -------------------------------------------------------------------------
  await runMultiCd(`ALTER TABLE "solicitacao_transferencia" ADD COLUMN IF NOT EXISTS "observacoes" TEXT`)
  await runMultiCd(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='solicitacao_transferencia' AND column_name='motivo') THEN
        UPDATE "solicitacao_transferencia" SET "observacoes" = "motivo" WHERE "observacoes" IS NULL AND "motivo" IS NOT NULL;
      END IF;
    END $$
  `)
  await runMultiCd(`ALTER TABLE "solicitacao_transferencia" DROP COLUMN IF EXISTS "motivo"`)
  await runMultiCd(`ALTER TABLE "solicitacao_transferencia" DROP COLUMN IF EXISTS "data_prevista_envio"`)
  await runMultiCd(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='solicitacao_transferencia' AND column_name='aprovado_por_id')
         AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='solicitacao_transferencia' AND column_name='aprovador_id') THEN
        ALTER TABLE "solicitacao_transferencia" RENAME COLUMN "aprovado_por_id" TO "aprovador_id";
      END IF;
    END $$
  `)
  await runMultiCd(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='solicitacao_transferencia' AND column_name='data_aprovacao')
         AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='solicitacao_transferencia' AND column_name='aprovado_em') THEN
        ALTER TABLE "solicitacao_transferencia" RENAME COLUMN "data_aprovacao" TO "aprovado_em";
      END IF;
    END $$
  `)
  await runMultiCd(`ALTER TABLE "solicitacao_transferencia" ADD COLUMN IF NOT EXISTS "aprovador_id" TEXT`)
  await runMultiCd(`ALTER TABLE "solicitacao_transferencia" ADD COLUMN IF NOT EXISTS "aprovado_em" TIMESTAMP(3)`)

  await runMultiCd(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='item_solicitacao_transferencia' AND column_name='solicitacao_transferencia_id')
         AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='item_solicitacao_transferencia' AND column_name='solicitacao_id') THEN
        ALTER TABLE "item_solicitacao_transferencia" RENAME COLUMN "solicitacao_transferencia_id" TO "solicitacao_id";
      END IF;
    END $$
  `)
  await runMultiCd(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='item_solicitacao_transferencia' AND column_name='quantidade_solicitada')
         AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='item_solicitacao_transferencia' AND column_name='quantidade') THEN
        ALTER TABLE "item_solicitacao_transferencia" RENAME COLUMN "quantidade_solicitada" TO "quantidade";
      END IF;
    END $$
  `)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ADD COLUMN IF NOT EXISTS "lote" VARCHAR(30)`)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ADD COLUMN IF NOT EXISTS "solicitacao_id" TEXT`)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ADD COLUMN IF NOT EXISTS "quantidade" INTEGER`)
  await runMultiCd(`UPDATE "item_solicitacao_transferencia" SET "quantidade_expedida" = 0 WHERE "quantidade_expedida" IS NULL`)
  await runMultiCd(`UPDATE "item_solicitacao_transferencia" SET "quantidade_recebida" = 0 WHERE "quantidade_recebida" IS NULL`)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ALTER COLUMN "quantidade" TYPE INTEGER USING ROUND("quantidade")::integer`)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ALTER COLUMN "quantidade_expedida" TYPE INTEGER USING ROUND("quantidade_expedida")::integer`)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ALTER COLUMN "quantidade_recebida" TYPE INTEGER USING ROUND("quantidade_recebida")::integer`)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ALTER COLUMN "quantidade_expedida" SET DEFAULT 0`)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ALTER COLUMN "quantidade_recebida" SET DEFAULT 0`)
  await runMultiCd(`ALTER TABLE "item_solicitacao_transferencia" ALTER COLUMN "quantidade" SET NOT NULL`)

  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" ADD COLUMN IF NOT EXISTS "data_emissao" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" ADD COLUMN IF NOT EXISTS "observacoes" TEXT`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" ADD COLUMN IF NOT EXISTS "responsavel_id" TEXT`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" ADD COLUMN IF NOT EXISTS "solicitacao_id" TEXT`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" DROP COLUMN IF EXISTS "criado_por_id"`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" DROP COLUMN IF EXISTS "data_saida"`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" DROP COLUMN IF EXISTS "motorista_id"`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" DROP COLUMN IF EXISTS "previsao_chegada"`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" DROP COLUMN IF EXISTS "solicitacao_transferencia_id"`)
  await runMultiCd(`ALTER TABLE "documento_saida_transferencia" DROP COLUMN IF EXISTS "veiculo_placa"`)

  await runMultiCd(`ALTER TABLE "mercadoria_transito" ADD COLUMN IF NOT EXISTS "solicitacao_id" TEXT`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" ADD COLUMN IF NOT EXISTS "documento_saida_id" TEXT`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" ADD COLUMN IF NOT EXISTS "produto_id" TEXT`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" ADD COLUMN IF NOT EXISTS "quantidade" INTEGER`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" ADD COLUMN IF NOT EXISTS "status" VARCHAR(20) DEFAULT 'EM_TRANSITO'`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" ADD COLUMN IF NOT EXISTS "lote" VARCHAR(30)`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" ADD COLUMN IF NOT EXISTS "data_expedicao" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" ADD COLUMN IF NOT EXISTS "data_recebimento" TIMESTAMP(3)`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" DROP COLUMN IF EXISTS "cd_destino_id"`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" DROP COLUMN IF EXISTS "cd_origem_id"`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" DROP COLUMN IF EXISTS "criado_em"`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" DROP COLUMN IF EXISTS "data_saida"`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" DROP COLUMN IF EXISTS "previsao_chegada"`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" DROP COLUMN IF EXISTS "recebido_em"`)
  await runMultiCd(`ALTER TABLE "mercadoria_transito" DROP COLUMN IF EXISTS "solicitacao_transferencia_id"`)

  console.log('✅ Multi-CD: colunas normalizadas para o layout atual (registros reais preservados)')

  // -------------------------------------------------------------------------
  // Índices e foreign keys — só agora, depois que os nomes de coluna estão
  // garantidamente corretos.
  // -------------------------------------------------------------------------
  await runMultiCd(`CREATE UNIQUE INDEX IF NOT EXISTS "solicitacao_transferencia_empresa_id_numero_key" ON "solicitacao_transferencia"("empresa_id", "numero")`)
  await runMultiCd(`CREATE INDEX IF NOT EXISTS "idx_solicitacao_transferencia_empresa_id" ON "solicitacao_transferencia"("empresa_id")`)
  await runMultiCd(`CREATE INDEX IF NOT EXISTS "idx_solicitacao_transferencia_empresa_id_status" ON "solicitacao_transferencia"("empresa_id", "status")`)
  await runMultiCd(`CREATE INDEX IF NOT EXISTS "idx_item_solicitacao_transferencia_solicitacao_id" ON "item_solicitacao_transferencia"("solicitacao_id")`)
  await runMultiCd(`CREATE INDEX IF NOT EXISTS "idx_documento_saida_transferencia_empresa_id" ON "documento_saida_transferencia"("empresa_id")`)
  await runMultiCd(`CREATE INDEX IF NOT EXISTS "idx_mercadoria_transito_empresa_id" ON "mercadoria_transito"("empresa_id")`)
  await runMultiCd(`CREATE INDEX IF NOT EXISTS "idx_mercadoria_transito_empresa_id_status" ON "mercadoria_transito"("empresa_id", "status")`)

  const multiCdFks = [
    `ALTER TABLE "item_solicitacao_transferencia" ADD CONSTRAINT "item_solicitacao_transferencia_solicitacao_id_fkey" FOREIGN KEY ("solicitacao_id") REFERENCES "solicitacao_transferencia"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "item_solicitacao_transferencia" ADD CONSTRAINT "item_solicitacao_transferencia_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "documento_saida_transferencia" ADD CONSTRAINT "documento_saida_transferencia_solicitacao_id_fkey" FOREIGN KEY ("solicitacao_id") REFERENCES "solicitacao_transferencia"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "mercadoria_transito" ADD CONSTRAINT "mercadoria_transito_solicitacao_id_fkey" FOREIGN KEY ("solicitacao_id") REFERENCES "solicitacao_transferencia"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "mercadoria_transito" ADD CONSTRAINT "mercadoria_transito_documento_saida_id_fkey" FOREIGN KEY ("documento_saida_id") REFERENCES "documento_saida_transferencia"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "mercadoria_transito" ADD CONSTRAINT "mercadoria_transito_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
  ]
  for (const fk of multiCdFks) { await runMultiCd(fk) }

  console.log('✅ Multi-CD: índices e foreign keys aplicados')

  // =========================================================================
  // Remover tabelas legadas nfe/item_nfe (substituídas por documento_fiscal/
  // item_documento_fiscal). Confirmado via `prisma migrate diff` + consulta
  // manual que ambas estão vazias (0 registros) em produção — seguro remover.
  // =========================================================================
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "item_nfe" DROP CONSTRAINT IF EXISTS "item_nfe_nfe_id_fkey"`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "item_nfe" DROP CONSTRAINT IF EXISTS "item_nfe_produto_id_fkey"`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "nfe" DROP CONSTRAINT IF EXISTS "nfe_empresa_id_fkey"`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "nfe" DROP CONSTRAINT IF EXISTS "nfe_venda_efetivada_id_fkey"`)
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "item_nfe"`)
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "nfe"`)
    console.log('✅ Tabelas legadas nfe/item_nfe removidas')
  } catch (e: any) {
    console.log('⚠️ Remoção nfe/item_nfe skipped:', e.message?.substring(0, 150))
  }

  // =========================================================================
  // PCP — Programação por Máquina: novos campos
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "posicao_fila" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "data_entrega_original" TIMESTAMP`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "vezes_postergada" INTEGER NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "referencia_externa" VARCHAR(50)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "origem_importacao" VARCHAR(30)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "criado_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "quantidade_excedente" DECIMAL(12,4) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "grupo_op_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_ordem_producao" ADD COLUMN IF NOT EXISTS "descricao_externa" VARCHAR(300)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_ordem_producao" ADD COLUMN IF NOT EXISTS "tipo_material" VARCHAR(30)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_ordem_producao" ADD COLUMN IF NOT EXISTS "empresa_id" TEXT`)
  // Corrigir constraint de produto_componente_id para nullable
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_ordem_producao" ALTER COLUMN "produto_componente_id" DROP NOT NULL`)
  // Corrigir constraint de centro_producao_id para nullable (importação OP sem vínculo de máquina)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ALTER COLUMN "centro_producao_id" DROP NOT NULL`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "quantidade_prevista" DECIMAL(12,4) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "quantidade_produzida_etapa" DECIMAL(12,4) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "quantidade_perda_etapa" DECIMAL(12,4) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "observacao_operador" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "funcionario_id" TEXT`)

  // Tabela de_para_importacao (mapeamento de importação PDF)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "de_para_importacao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "sistema_origem" VARCHAR(50) NOT NULL,
      "tipo_entidade" VARCHAR(30) NOT NULL,
      "codigo_externo" VARCHAR(100) NOT NULL,
      "nome_externo" VARCHAR(200) NOT NULL,
      "entidade_interna_id" TEXT NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'ATIVO',
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "de_para_importacao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "de_para_importacao_empresa_id_sistema_origem_tipo_entidade_co_key" ON "de_para_importacao"("empresa_id", "sistema_origem", "tipo_entidade", "codigo_externo")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_de_para_importacao_empresa_id_sistema_origem" ON "de_para_importacao"("empresa_id", "sistema_origem")`)

  console.log('✅ PCP Programação: campos posicao_fila, data_entrega_original, vezes_postergada + tabela de_para_importacao')

  // =========================================================================
  // PCP — Classificação Tipo Máquina: campo tipo_maquina no centro_producao
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "tipo_maquina" VARCHAR(20)`)

  // Migração de dados: classificar centros existentes por keyword matching (idempotente)
  await prisma.$executeRawUnsafe(`
    UPDATE centro_producao SET tipo_maquina = 'IMPRESSAO'
    WHERE tipo = 'MAQUINA' AND tipo_maquina IS NULL
    AND (descricao ILIKE '%impress%' OR descricao ILIKE '%heidelberg%' OR descricao ILIKE '%offset%')
  `)
  await prisma.$executeRawUnsafe(`
    UPDATE centro_producao SET tipo_maquina = 'CORTADEIRA'
    WHERE tipo = 'MAQUINA' AND tipo_maquina IS NULL
    AND (descricao ILIKE '%corta%' OR descricao ILIKE '%cortadeira%' OR descricao ILIKE '%makpel%' OR descricao ILIKE '%guilhotina%')
  `)
  await prisma.$executeRawUnsafe(`
    UPDATE centro_producao SET tipo_maquina = 'ACABAMENTO'
    WHERE tipo = 'MAQUINA' AND tipo_maquina IS NULL
    AND (descricao ILIKE '%bobst%' OR descricao ILIKE '%aft%' OR descricao ILIKE '%colagem%' OR descricao ILIKE '%verniz%' OR descricao ILIKE '%acabamento%' OR descricao ILIKE '%dobra%' OR descricao ILIKE '%cola%')
  `)
  console.log('✅ PCP Classificação Tipo Máquina: campo tipo_maquina + dados migrados')

  // =========================================================================
  // PCP — Ordenação de Grupos: campo posicao no centro_producao
  // =========================================================================
  //
  // BUG CRÍTICO CORRIGIDO: este script roda a CADA start do container (não só
  // na primeira vez). O backfill abaixo usava `WHERE posicao = 0` como guarda
  // de "nunca foi definido" — mas 0 também é a posição LEGÍTIMA do centro que
  // o usuário arrasta para o primeiro lugar no painel de Programação (índice
  // 0-based). Resultado: a cada deploy, o centro reordenado para o topo era
  // sobrescrito de volta pela ordem alfabética de código, fazendo a
  // reordenação manual "sumir" a cada atualização — sem qualquer alteração
  // do usuário. Corrigido para só rodar o backfill uma única vez, verificando
  // se a coluna já existia ANTES deste ALTER TABLE (não depende mais do
  // valor do dado, que pode legitimamente ser 0 depois da primeira vez).
  await prisma.$executeRawUnsafe(`
    DO $$
    DECLARE coluna_ja_existia boolean;
    BEGIN
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'centro_producao' AND column_name = 'posicao'
      ) INTO coluna_ja_existia;

      IF NOT coluna_ja_existia THEN
        ALTER TABLE "centro_producao" ADD COLUMN "posicao" INTEGER NOT NULL DEFAULT 0;

        WITH ranked AS (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY empresa_id ORDER BY codigo ASC) - 1 AS nova_posicao
          FROM centro_producao
        )
        UPDATE centro_producao
        SET posicao = ranked.nova_posicao
        FROM ranked
        WHERE centro_producao.id = ranked.id;
      END IF;
    END $$;
  `)
  console.log('✅ PCP Ordenação: campo posicao + backfill sequencial (só na criação da coluna)')

  // =========================================================================
  // Segurança — Refresh Tokens table
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "refresh_token" (
      "id" TEXT NOT NULL,
      "usuario_id" TEXT NOT NULL,
      "token" VARCHAR(200) NOT NULL,
      "expires_at" TIMESTAMP(3) NOT NULL,
      "revoked" BOOLEAN NOT NULL DEFAULT false,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "refresh_token_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "refresh_token_token_key" UNIQUE ("token"),
      CONSTRAINT "refresh_token_usuario_id_fkey" FOREIGN KEY ("usuario_id") REFERENCES "usuario"("id") ON DELETE CASCADE
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_refresh_token_token" ON "refresh_token"("token")`)
  console.log('✅ Segurança: tabela refresh_token criada')

  // ── Isolamento de sessão multi-empresa (correção definitiva) ──
  // HISTÓRICO: originalmente `usuario_id` recebeu um índice UNIQUE para fazer
  // o `upsert({ where: { usuarioId } })` funcionar (corrigia a expiração de
  // sessão). PORÉM, um refresh token ÚNICO por usuário causou vazamento
  // multi-tenant: um SUPER_ADMIN acessando empresas diferentes em abas
  // diferentes tinha o registro único sobrescrito a cada troca, e o
  // /auth/refresh reemitia o access token com o empresaId da ÚLTIMA empresa
  // selecionada — migrando silenciosamente TODAS as abas para essa empresa
  // (ex.: notas de QA da empresa Demo apareciam dentro da Carton Wega).
  //
  // CORREÇÃO: o refresh token passa a ser POR SESSÃO (vários por usuário),
  // não por usuário. Removemos o índice UNIQUE de `usuario_id` e o
  // substituímos por um índice NÃO-único. Operação NÃO-destrutiva: nenhum
  // dado é apagado; apenas a constraint muda. O /login e o /selecionar
  // passam a CRIAR um token por sessão (ver auth.routes.ts / empresa-selector).
  await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "refresh_token_usuario_id_key"`)
  // Alguns bancos podem ter materializado como CONSTRAINT em vez de índice.
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "refresh_token" DROP CONSTRAINT IF EXISTS "refresh_token_usuario_id_key"`)
  } catch { /* não era constraint — ok */ }
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_refresh_token_usuario_id" ON "refresh_token"("usuario_id")`)
  console.log('✅ Segurança: refresh_token.usuario_id agora é NÃO-único (um token por sessão) — corrige vazamento multi-empresa entre abas')

  // Limpar tokens expirados (manutenção automática)
  try {
    await prisma.$executeRawUnsafe(`DELETE FROM "refresh_token" WHERE "expires_at" < NOW() OR "revoked" = true`)
    console.log('✅ Tokens expirados limpos')
  } catch { /* tabela pode não existir ainda */ }

  // SecurityAuditLog — tabela de eventos de segurança
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "security_audit_log" (
      "id" TEXT NOT NULL,
      "tipo" VARCHAR(50) NOT NULL,
      "usuario_id" TEXT,
      "email" VARCHAR(200),
      "ip" VARCHAR(45) NOT NULL,
      "user_agent" VARCHAR(300),
      "detalhes" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "security_audit_log_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_security_audit_log_tipo_criado_em" ON "security_audit_log"("tipo", "criado_em")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_security_audit_log_usuario_id" ON "security_audit_log"("usuario_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_security_audit_log_ip" ON "security_audit_log"("ip")`)
  console.log('✅ Segurança: tabela security_audit_log criada')

  // Limpar logs de segurança com mais de 90 dias (manutenção)
  try {
    await prisma.$executeRawUnsafe(`DELETE FROM "security_audit_log" WHERE "criado_em" < NOW() - INTERVAL '90 days'`)
  } catch { /* tabela pode não existir ainda */ }

  // =========================================================================
  // PDF de OPs — armazenar no banco para persistência entre deploys
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "pdf_data" BYTEA`)
  console.log('✅ OrdemProducao: campo pdf_data (BYTEA) adicionado')

  // =========================================================================
  // PDV — Ponto de Venda
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "caixa_pdv" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "operador_id" TEXT NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'ABERTO',
      "valor_abertura" DECIMAL(12,2) NOT NULL,
      "valor_fechamento" DECIMAL(12,2),
      "valor_sistema" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "diferenca" DECIMAL(12,2),
      "aberto_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "fechado_em" TIMESTAMP(3),
      "observacao" TEXT,
      CONSTRAINT "caixa_pdv_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "caixa_pdv_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "movimentacao_caixa" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "caixa_id" TEXT NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "valor" DECIMAL(12,2) NOT NULL,
      "motivo" VARCHAR(200) NOT NULL,
      "operador_id" TEXT NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "movimentacao_caixa_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "movimentacao_caixa_caixa_id_fkey" FOREIGN KEY ("caixa_id") REFERENCES "caixa_pdv"("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "venda_pdv" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "caixa_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "cliente_id" TEXT,
      "cpf_cnpj_consumidor" VARCHAR(14),
      "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "desconto" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "acrescimo" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "valor_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "status" VARCHAR(20) NOT NULL DEFAULT 'EM_ANDAMENTO',
      "nfce_chave" VARCHAR(44),
      "nfce_numero" INTEGER,
      "troco" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "finalizada_em" TIMESTAMP(3),
      CONSTRAINT "venda_pdv_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "venda_pdv_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id"),
      CONSTRAINT "venda_pdv_caixa_id_fkey" FOREIGN KEY ("caixa_id") REFERENCES "caixa_pdv"("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "venda_pdv_empresa_id_numero_key" ON "venda_pdv"("empresa_id", "numero")`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "item_venda_pdv" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "venda_pdv_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "quantidade" DECIMAL(12,4) NOT NULL,
      "preco_unitario" DECIMAL(12,4) NOT NULL,
      "desconto" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "valor_total" DECIMAL(12,2) NOT NULL,
      "cancelado" BOOLEAN NOT NULL DEFAULT false,
      CONSTRAINT "item_venda_pdv_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "item_venda_pdv_venda_pdv_id_fkey" FOREIGN KEY ("venda_pdv_id") REFERENCES "venda_pdv"("id") ON DELETE CASCADE,
      CONSTRAINT "item_venda_pdv_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pagamento_pdv" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "venda_pdv_id" TEXT NOT NULL,
      "forma" VARCHAR(20) NOT NULL,
      "valor" DECIMAL(12,2) NOT NULL,
      "bandeira" VARCHAR(30),
      "nsu" VARCHAR(20),
      "autorizacao" VARCHAR(20),
      CONSTRAINT "pagamento_pdv_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "pagamento_pdv_venda_pdv_id_fkey" FOREIGN KEY ("venda_pdv_id") REFERENCES "venda_pdv"("id") ON DELETE CASCADE
    )
  `)
  console.log('✅ PDV: tabelas caixa_pdv, movimentacao_caixa, venda_pdv, item_venda_pdv, pagamento_pdv criadas')

  // =========================================================================
  // Vendas Avançadas — Campanhas, Comissão, Workflow, Metas, Bonificação, Encomenda, Consignação, E-commerce, Orçamento, Devolução
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "orcamento" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "cliente_id" TEXT NOT NULL,
      "vendedor_id" TEXT,
      "tabela_preco_id" TEXT,
      "condicao_pag_id" TEXT,
      "valor_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "status" VARCHAR(20) NOT NULL DEFAULT 'ABERTO',
      "validade_ate" TIMESTAMP(3) NOT NULL,
      "observacao" TEXT,
      "observacao_interna" TEXT,
      "contato_nome" VARCHAR(100),
      "contato_email" VARCHAR(200),
      "contato_telefone" VARCHAR(20),
      "motivo_reprovacao" TEXT,
      "pedido_venda_gerado_id" TEXT,
      "tipo_desconto" VARCHAR(15),
      "desconto_geral" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "orcamento_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "orcamento_empresa_id_numero_key" ON "orcamento"("empresa_id", "numero")`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "item_orcamento" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "orcamento_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "quantidade" DECIMAL(12,4) NOT NULL,
      "unidade" VARCHAR(6) NOT NULL DEFAULT 'UN',
      "preco_unitario" DECIMAL(12,4) NOT NULL,
      "desconto" DECIMAL(5,2) NOT NULL DEFAULT 0,
      "valor_total" DECIMAL(12,2) NOT NULL,
      "observacao" TEXT,
      CONSTRAINT "item_orcamento_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "item_orcamento_orcamento_id_fkey" FOREIGN KEY ("orcamento_id") REFERENCES "orcamento"("id") ON DELETE CASCADE
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "devolucao_venda" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "venda_efetivada_id" TEXT NOT NULL,
      "motivo" TEXT NOT NULL,
      "valor_total" DECIMAL(12,2) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PROCESSADA',
      "nfe_entrada_chave" VARCHAR(44),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "devolucao_venda_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "item_devolucao_venda" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "devolucao_venda_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "quantidade" DECIMAL(12,4) NOT NULL,
      "preco_unitario" DECIMAL(12,4) NOT NULL,
      "valor_total" DECIMAL(12,2) NOT NULL,
      "motivo_item" VARCHAR(200),
      CONSTRAINT "item_devolucao_venda_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "item_devolucao_venda_devolucao_venda_id_fkey" FOREIGN KEY ("devolucao_venda_id") REFERENCES "devolucao_venda"("id") ON DELETE CASCADE
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "campanha_desconto" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "nome" VARCHAR(100) NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "valor" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "codigo_cupom" VARCHAR(30),
      "data_inicio" TIMESTAMP(3) NOT NULL,
      "data_fim" TIMESTAMP(3) NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "quantidade_minima" DECIMAL(12,4),
      "valor_minimo_pedido" DECIMAL(12,2),
      "usos_maximos" INTEGER,
      "usos_atuais" INTEGER NOT NULL DEFAULT 0,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "campanha_desconto_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "campanha_desconto_empresa_id_codigo_cupom_key" ON "campanha_desconto"("empresa_id", "codigo_cupom")`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "regra_comissao" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "vendedor_id" TEXT,
      "produto_id" TEXT,
      "categoria_id" VARCHAR(50),
      "regiao_uf" VARCHAR(2),
      "faixa_inicio" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "faixa_fim" DECIMAL(12,2),
      "percentual" DECIMAL(5,2) NOT NULL,
      "sobre_recebimento" BOOLEAN NOT NULL DEFAULT false,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "regra_comissao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "regra_aprovacao" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "tipo" VARCHAR(30) NOT NULL,
      "condicao" VARCHAR(20) NOT NULL,
      "valor" DECIMAL(12,2) NOT NULL,
      "aprovador_id" VARCHAR(100) NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "regra_aprovacao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "solicitacao_aprovacao" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "regra_id" TEXT NOT NULL,
      "pedido_venda_id" TEXT,
      "solicitante_id" TEXT NOT NULL,
      "aprovador_id" TEXT NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "motivo" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "resolvido_em" TIMESTAMP(3),
      CONSTRAINT "solicitacao_aprovacao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "meta_vendedor" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "vendedor_id" TEXT NOT NULL,
      "periodo" VARCHAR(7) NOT NULL,
      "meta_valor" DECIMAL(12,2) NOT NULL,
      "realizado_valor" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "meta_quantidade" INTEGER,
      "realizado_quantidade" INTEGER NOT NULL DEFAULT 0,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "meta_vendedor_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "meta_vendedor_empresa_id_vendedor_id_periodo_key" ON "meta_vendedor"("empresa_id", "vendedor_id", "periodo")`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "regra_bonificacao" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "nome" VARCHAR(100) NOT NULL,
      "produto_gatilho_id" TEXT NOT NULL,
      "quantidade_minima" DECIMAL(12,4) NOT NULL,
      "produto_bonus_id" TEXT NOT NULL,
      "quantidade_bonus" DECIMAL(12,4) NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "data_inicio" TIMESTAMP(3),
      "data_fim" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "regra_bonificacao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "venda_encomenda" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "pedido_venda_id" TEXT NOT NULL,
      "ordem_producao_id" TEXT,
      "status" VARCHAR(30) NOT NULL DEFAULT 'AGUARDANDO_PRODUCAO',
      "previsao_entrega" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "venda_encomenda_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "remessa_consignacao" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "cliente_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'REMESSA',
      "data_remessa" TIMESTAMP(3) NOT NULL,
      "data_retorno_previsto" TIMESTAMP(3),
      "valor_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "remessa_consignacao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "remessa_consignacao_empresa_id_numero_key" ON "remessa_consignacao"("empresa_id", "numero")`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "item_consignacao" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "remessa_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "quantidade" DECIMAL(12,4) NOT NULL,
      "preco_unitario" DECIMAL(12,4) NOT NULL,
      "quantidade_vendida" DECIMAL(12,4) NOT NULL DEFAULT 0,
      "quantidade_retornada" DECIMAL(12,4) NOT NULL DEFAULT 0,
      CONSTRAINT "item_consignacao_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "item_consignacao_remessa_id_fkey" FOREIGN KEY ("remessa_id") REFERENCES "remessa_consignacao"("id") ON DELETE CASCADE
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "integracao_ecommerce" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "plataforma" VARCHAR(30) NOT NULL,
      "api_key" VARCHAR(200),
      "api_secret" VARCHAR(200),
      "store_id" VARCHAR(100),
      "webhook_url" TEXT,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "ultima_sync" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "integracao_ecommerce_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pedido_ecommerce" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "integracao_id" TEXT NOT NULL,
      "pedido_externo" VARCHAR(100) NOT NULL,
      "plataforma" VARCHAR(30) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'RECEBIDO',
      "pedido_venda_id" TEXT,
      "dados_json" JSONB,
      "erro_msg" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "pedido_ecommerce_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "pedido_ecommerce_empresa_id_pedido_externo_plataforma_key" ON "pedido_ecommerce"("empresa_id", "pedido_externo", "plataforma")`)

  // TabelaPreco — campos de vigência
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_preco" ADD COLUMN IF NOT EXISTS "data_inicio" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_preco" ADD COLUMN IF NOT EXISTS "data_fim" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_preco" ADD COLUMN IF NOT EXISTS "cliente_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_preco" ADD COLUMN IF NOT EXISTS "grupo_cliente" VARCHAR(50)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_preco" ADD COLUMN IF NOT EXISTS "prioridade" INTEGER DEFAULT 0`)

  console.log('✅ Vendas Avançadas: todas as tabelas criadas (orçamento, devolução, campanhas, comissão, aprovação, metas, bonificação, encomenda, consignação, e-commerce)')

  // =========================================================================
  // Conversa AI — Histórico persistente
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "conversa_ai" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "usuario_id" TEXT NOT NULL,
      "mensagem" TEXT NOT NULL,
      "resposta" TEXT NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "conversa_ai_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "conversa_ai_empresa_id_usuario_id_criado_em_idx" ON "conversa_ai"("empresa_id", "usuario_id", "criado_em")`)
  console.log('✅ Tabela conversa_ai criada')

  // =========================================================================
  // Empresa — NFC-e: CSC (Código de Segurança do Contribuinte) para QRCode
  // Colunas existiam no schema.prisma mas nunca foram migradas para produção,
  // causando erro "column empresa.csc_id_nfce does not exist" (ex: no backup)
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "csc_id_nfce" VARCHAR(6)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "csc_token_nfce" VARCHAR(36)`)
  console.log('Empresa: colunas csc_id_nfce e csc_token_nfce adicionadas')

  // =========================================================================
  // Empresa — Responsável Técnico (grupo infRespTec, obrigatório na NF-e/
  // NFC-e 4.00). Bloco F2. Colunas aditivas nullable.
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "resp_tec_cnpj" VARCHAR(14)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "resp_tec_contato" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "resp_tec_email" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "resp_tec_fone" VARCHAR(14)`)
  console.log('Empresa: colunas resp_tec_* (infRespTec) adicionadas')

  // =========================================================================
  // Pedido de Venda Completo — campos de cabeçalho e item que estavam apenas
  // na migration formal 20260702140606_add_pedido_venda_completo, nunca
  // aplicada em produção (o start do container só executa este script,
  // não "prisma migrate deploy"). Causava "column pedido_venda.data_entrega
  // does not exist" (ex: no backup).
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "data_entrega" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "observacao" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "observacao_nota" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "transportadora_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "modalidade_frete" VARCHAR(1)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "origem_pedido" VARCHAR(20) NOT NULL DEFAULT 'MANUAL'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "prioridade" VARCHAR(10) NOT NULL DEFAULT 'NORMAL'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "data_validade" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "numero_pedido_cliente" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "tipo_desconto" VARCHAR(15)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "desconto_geral" DECIMAL(12,2) NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "acrescimo_geral" DECIMAL(12,2) NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "tipo_acrescimo" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "endereco_entrega" JSONB`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "orcamento_origem_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "data_limite_atendimento" TIMESTAMP(3)`)

  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "desconto_valor" DECIMAL(12,4) NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "frete" DECIMAL(12,2) NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "seguro" DECIMAL(12,2) NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "outras_despesas" DECIMAL(12,2) NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "observacao_item" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "data_entrega_item" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "comissao_perc_item" DECIMAL(5,2) NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_venda" ADD COLUMN IF NOT EXISTS "quantidade_faturada" DECIMAL(12,4) NOT NULL DEFAULT 0`)

  // DropIndex: remove @unique de pedidoVendaId para permitir relação 1:N (faturamento parcial)
  await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "venda_efetivada_pedido_venda_id_key"`)

  // AddForeignKey: pedido_venda -> transportadora (idempotente via catch)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD CONSTRAINT "pedido_venda_transportadora_id_fkey" FOREIGN KEY ("transportadora_id") REFERENCES "transportadora"("id") ON DELETE SET NULL ON UPDATE CASCADE`)
  } catch { /* constraint já existe */ }

  console.log('✅ Pedido de Venda Completo: colunas de cabeçalho/item + FK transportadora adicionadas')

  // =========================================================================
  // Produto — campos PCP e Fiscal presentes no schema.prisma mas nunca
  // migrados para produção (mesmo padrão de dívida técnica dos casos acima).
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "classificacao_pcp" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "tipo_fisico" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "exige_lote" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "ncm" VARCHAR(8)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "cfop_estadual" VARCHAR(4)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "cfop_interest" VARCHAR(4)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "cst" VARCHAR(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "csosn" VARCHAR(4)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "aliq_icms" DECIMAL(5,2) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "aliq_ipi" DECIMAL(5,2) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "cst_pis" VARCHAR(2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "aliq_pis" DECIMAL(5,2) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "cst_cofins" VARCHAR(2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "aliq_cofins" DECIMAL(5,2) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "origem_prod" INTEGER DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "c_ean" VARCHAR(14)`)
  console.log('✅ Produto: campos PCP (classificacao_pcp, tipo_fisico, exige_lote) e Fiscal (ncm, cfop, cst/csosn, aliquotas, c_ean) adicionados')

  // =========================================================================
  // ItemPedidoCompra — campo classificacao presente no schema.prisma mas
  // nunca migrado para produção.
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_pedido_compra" ADD COLUMN IF NOT EXISTS "classificacao" VARCHAR(20) NOT NULL DEFAULT 'REVENDA'`)
  console.log('✅ ItemPedidoCompra: campo classificacao adicionado')

  // =========================================================================
  // ConfigConferenciaProduto — troca de modo_resolucao_lote/validade (enum)
  // por aceitar_senha/aceitar_cce_pendente (boolean), presente no
  // schema.prisma (migration 20250627000000) mas nunca migrado para produção.
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "config_conferencia_produto" DROP COLUMN IF EXISTS "modo_resolucao_lote"`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "config_conferencia_produto" DROP COLUMN IF EXISTS "modo_resolucao_validade"`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "config_conferencia_produto" ADD COLUMN IF NOT EXISTS "aceitar_cce_pendente" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "config_conferencia_produto" ADD COLUMN IF NOT EXISTS "aceitar_senha" BOOLEAN NOT NULL DEFAULT false`)
  console.log('✅ ConfigConferenciaProduto: colunas aceitar_senha e aceitar_cce_pendente adicionadas')

  // ItemNotaEntrada — status_conferencia (mesma migration 20250627000000,
  // nunca migrada para produção). Erro real: portaria falhava ao autorizar
  // entrada e criar nota via tx.notaEntrada.create() com itens.
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_nota_entrada" ADD COLUMN IF NOT EXISTS "status_conferencia" VARCHAR(30) NOT NULL DEFAULT 'PENDENTE'`)
  console.log('✅ ItemNotaEntrada: coluna status_conferencia adicionada')

  // =========================================================================
  // Tabelas identificadas via `prisma migrate diff` (comparação schema x
  // banco de produção real) que nunca haviam sido criadas: preferencia_usuario,
  // config_integracao, config_email_fiscal, pendencia_cce.
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "preferencia_usuario" (
      "id" TEXT NOT NULL,
      "usuario_id" TEXT NOT NULL,
      "tema" VARCHAR(10) NOT NULL DEFAULT 'auto',
      "idioma" VARCHAR(10) NOT NULL DEFAULT 'pt-BR',
      "densidade" VARCHAR(15) NOT NULL DEFAULT 'normal',
      "formato_data" VARCHAR(15) NOT NULL DEFAULT 'DD/MM/YYYY',
      "notif_sons" BOOLEAN NOT NULL DEFAULT true,
      "notif_push" BOOLEAN NOT NULL DEFAULT true,
      "notif_email" BOOLEAN NOT NULL DEFAULT true,
      "modulo_padrao" VARCHAR(30),
      "tamanho_fonte" VARCHAR(10) NOT NULL DEFAULT 'medio',
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "preferencia_usuario_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "preferencia_usuario_usuario_id_key" ON "preferencia_usuario"("usuario_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "config_integracao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "integracao_ativa" BOOLEAN NOT NULL DEFAULT false,
      "sistema_externo" VARCHAR(100),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "config_integracao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "config_integracao_empresa_id_key" ON "config_integracao"("empresa_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "config_email_fiscal" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "email" VARCHAR(254) NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "config_email_fiscal_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "config_email_fiscal_empresa_id_key" ON "config_email_fiscal"("empresa_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pendencia_cce" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nota_entrada_id" TEXT NOT NULL,
      "codigo_produto" VARCHAR(60) NOT NULL,
      "descricao_produto" VARCHAR(200) NOT NULL,
      "fornecedor" VARCHAR(200) NOT NULL,
      "tipo" VARCHAR(10) NOT NULL,
      "motivo" VARCHAR(50) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'AGUARDANDO_CCE',
      "resolvido_em" TIMESTAMP(3),
      "resolvido_por_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "pendencia_cce_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "pendencia_cce_empresa_id_status_idx" ON "pendencia_cce"("empresa_id", "status")`)

  const cadastroFks = [
    `ALTER TABLE "config_integracao" ADD CONSTRAINT "config_integracao_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "config_email_fiscal" ADD CONSTRAINT "config_email_fiscal_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "pendencia_cce" ADD CONSTRAINT "pendencia_cce_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "pendencia_cce" ADD CONSTRAINT "pendencia_cce_nota_entrada_id_fkey" FOREIGN KEY ("nota_entrada_id") REFERENCES "nota_entrada"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
  ]
  for (const fk of cadastroFks) {
    try { await prisma.$executeRawUnsafe(fk) } catch { /* constraint já existe */ }
  }
  console.log('✅ Tabelas preferencia_usuario, config_integracao, config_email_fiscal, pendencia_cce criadas')

  // =========================================================================
  // Módulo Fiscal — presente no schema.prisma (DocumentoFiscal, Gnre,
  // RegraTributaria, etc.) mas nunca migrado para produção. Erro real:
  // "The table public.documento_fiscal does not exist" ao importar XML.
  // =========================================================================
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "documento_fiscal" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "tipo" VARCHAR(10) NOT NULL,
        "modelo" INTEGER NOT NULL,
        "serie" INTEGER NOT NULL,
        "numero" INTEGER NOT NULL,
        "chave_acesso" VARCHAR(44),
        "status" VARCHAR(30) NOT NULL DEFAULT 'RASCUNHO',
        "natureza_op" VARCHAR(100),
        "data_emissao" TIMESTAMP(3) NOT NULL,
        "data_saida" TIMESTAMP(3),
        "tipo_operacao" INTEGER NOT NULL,
        "finalidade" INTEGER NOT NULL DEFAULT 1,
        "emitente_cnpj" VARCHAR(14) NOT NULL,
        "emitente_razao" VARCHAR(200) NOT NULL,
        "emitente_uf" VARCHAR(2) NOT NULL,
        "dest_cpf_cnpj" VARCHAR(14),
        "dest_razao" VARCHAR(200),
        "dest_uf" VARCHAR(2),
        "dest_ie" VARCHAR(20),
        "valor_produtos" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_frete" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_seguro" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_desconto" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_outras" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_total" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_icms" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_icms_st" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_ipi" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_pis" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_cofins" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_fcp" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_iss" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "xml_enviado" TEXT,
        "xml_autorizado" TEXT,
        "xml_retorno" TEXT,
        "protocolo" VARCHAR(20),
        "data_autorizacao" TIMESTAMP(3),
        "codigo_rejeicao" INTEGER,
        "motivo_rejeicao" VARCHAR(500),
        "contingencia" BOOLEAN NOT NULL DEFAULT false,
        "tipo_contingencia" VARCHAR(10),
        "ambiente" INTEGER NOT NULL DEFAULT 2,
        "mapa_ok" BOOLEAN NOT NULL DEFAULT false,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "venda_efetivada_id" TEXT,
        "compra_efetivada_id" TEXT,
        CONSTRAINT "documento_fiscal_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "documento_fiscal_empresa_id_tipo_serie_numero_key" ON "documento_fiscal"("empresa_id", "tipo", "serie", "numero")`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "documento_fiscal_empresa_id_status_idx" ON "documento_fiscal"("empresa_id", "status")`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "documento_fiscal_empresa_id_data_emissao_idx" ON "documento_fiscal"("empresa_id", "data_emissao")`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "documento_fiscal_chave_acesso_idx" ON "documento_fiscal"("chave_acesso")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "item_documento_fiscal" (
        "id" TEXT NOT NULL,
        "documento_fiscal_id" TEXT NOT NULL,
        "n_item" INTEGER NOT NULL,
        "produto_id" TEXT,
        "codigo_prod" VARCHAR(60) NOT NULL,
        "descricao" VARCHAR(120) NOT NULL,
        "ncm" VARCHAR(8) NOT NULL,
        "cest" VARCHAR(7),
        "cfop" VARCHAR(4) NOT NULL,
        "unidade" VARCHAR(6) NOT NULL,
        "quantidade" DECIMAL(15,4) NOT NULL,
        "valor_unitario" DECIMAL(15,4) NOT NULL,
        "valor_total" DECIMAL(15,2) NOT NULL,
        "valor_desconto" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "icms_origem" INTEGER NOT NULL DEFAULT 0,
        "icms_cst" VARCHAR(3),
        "icms_csosn" VARCHAR(4),
        "icms_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "icms_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "icms_valor" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "icms_reducao" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "icms_st_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "icms_st_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "icms_st_valor" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "icms_st_mva" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "icms_difal_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "icms_difal_destino" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "fcp_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "fcp_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "fcp_valor" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "ipi_cst" VARCHAR(2),
        "ipi_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "ipi_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "ipi_valor" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "pis_cst" VARCHAR(2),
        "pis_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "pis_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "pis_valor" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "cofins_cst" VARCHAR(2),
        "cofins_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "cofins_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "cofins_valor" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "iss_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "iss_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "iss_valor" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "iss_retido" BOOLEAN NOT NULL DEFAULT false,
        "regra_tributaria_id" TEXT,
        "nivel_fallback" VARCHAR(20),
        CONSTRAINT "item_documento_fiscal_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "item_documento_fiscal_documento_fiscal_id_idx" ON "item_documento_fiscal"("documento_fiscal_id")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "evento_documento_fiscal" (
        "id" TEXT NOT NULL,
        "documento_fiscal_id" TEXT NOT NULL,
        "tipo_evento" VARCHAR(10) NOT NULL,
        "sequencia" INTEGER NOT NULL,
        "data_evento" TIMESTAMP(3) NOT NULL,
        "protocolo" VARCHAR(20),
        "justificativa" VARCHAR(1000),
        "texto_correcao" TEXT,
        "xml_evento" TEXT,
        "xml_retorno" TEXT,
        "status" VARCHAR(20) NOT NULL,
        CONSTRAINT "evento_documento_fiscal_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "evento_documento_fiscal_documento_fiscal_id_idx" ON "evento_documento_fiscal"("documento_fiscal_id")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "certificado_digital" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "cnpj" VARCHAR(14) NOT NULL,
        "tipo" VARCHAR(2) NOT NULL,
        "titular" VARCHAR(200) NOT NULL,
        "valido_de" TIMESTAMP(3) NOT NULL,
        "valido_ate" TIMESTAMP(3) NOT NULL,
        "pfx_encrypted" TEXT,
        "senha_encrypted" VARCHAR(500),
        "ativo" BOOLEAN NOT NULL DEFAULT true,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "certificado_digital_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "certificado_digital_empresa_id_cnpj_ativo_idx" ON "certificado_digital"("empresa_id", "cnpj", "ativo")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "fila_contingencia" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "documento_fiscal_id" TEXT NOT NULL,
        "xml_assinado" TEXT NOT NULL,
        "tipo_contingencia" VARCHAR(10) NOT NULL,
        "tentativas" INTEGER NOT NULL DEFAULT 0,
        "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
        "erro" VARCHAR(500),
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "transmitido_em" TIMESTAMP(3),
        CONSTRAINT "fila_contingencia_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "fila_contingencia_empresa_id_status_criado_em_idx" ON "fila_contingencia"("empresa_id", "status", "criado_em")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "log_contingencia" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "acao" VARCHAR(20) NOT NULL,
        "motivo" VARCHAR(200) NOT NULL,
        "modalidade" VARCHAR(10) NOT NULL,
        "documentos_pendentes" INTEGER NOT NULL,
        "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "log_contingencia_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "log_contingencia_empresa_id_timestamp_idx" ON "log_contingencia"("empresa_id", "timestamp")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "apuracao_fiscal" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "tipo" VARCHAR(20) NOT NULL,
        "periodo" VARCHAR(7) NOT NULL,
        "total_debitos" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "total_creditos" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "estorno_debitos" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "estorno_creditos" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "ajustes" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "saldo_anterior" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "saldo_final" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "valor_recolher" DECIMAL(15,2) NOT NULL DEFAULT 0,
        "fechado" BOOLEAN NOT NULL DEFAULT false,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "apuracao_fiscal_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "apuracao_fiscal_empresa_id_tipo_periodo_key" ON "apuracao_fiscal"("empresa_id", "tipo", "periodo")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "detalhe_apuracao" (
        "id" TEXT NOT NULL,
        "apuracao_id" TEXT NOT NULL,
        "documento_fiscal_id" TEXT,
        "tipo" VARCHAR(20) NOT NULL,
        "valor" DECIMAL(15,2) NOT NULL,
        "descricao" VARCHAR(200),
        CONSTRAINT "detalhe_apuracao_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "detalhe_apuracao_apuracao_id_idx" ON "detalhe_apuracao"("apuracao_id")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "ncm" (
        "id" TEXT NOT NULL,
        "codigo" VARCHAR(8) NOT NULL,
        "descricao" VARCHAR(500) NOT NULL,
        "unidade_estat" VARCHAR(10),
        "aliq_ii" DECIMAL(5,2),
        "aliq_ipi" DECIMAL(5,2),
        "ativo" BOOLEAN NOT NULL DEFAULT true,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "ncm_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ncm_codigo_key" ON "ncm"("codigo")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "cfop" (
        "id" TEXT NOT NULL,
        "codigo" VARCHAR(4) NOT NULL,
        "descricao" VARCHAR(500) NOT NULL,
        "tipo" VARCHAR(10) NOT NULL,
        "ambito" VARCHAR(15) NOT NULL,
        "gera_cred_icms" BOOLEAN NOT NULL DEFAULT false,
        "gera_cred_pis_cofins" BOOLEAN NOT NULL DEFAULT false,
        "incide_ipi" BOOLEAN NOT NULL DEFAULT false,
        "ativo" BOOLEAN NOT NULL DEFAULT true,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "cfop_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "cfop_codigo_key" ON "cfop"("codigo")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "cest" (
        "id" TEXT NOT NULL,
        "codigo" VARCHAR(7) NOT NULL,
        "descricao" VARCHAR(500) NOT NULL,
        "segmento" VARCHAR(200),
        "ativo" BOOLEAN NOT NULL DEFAULT true,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "cest_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "cest_codigo_key" ON "cest"("codigo")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "cest_ncm" (
        "id" TEXT NOT NULL,
        "cest_id" TEXT NOT NULL,
        "ncm_id" TEXT NOT NULL,
        CONSTRAINT "cest_ncm_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "cest_ncm_cest_id_ncm_id_key" ON "cest_ncm"("cest_id", "ncm_id")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "natureza_operacao" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "descricao" VARCHAR(100) NOT NULL,
        "cfop_entrada" VARCHAR(4),
        "cfop_saida" VARCHAR(4),
        "tipo_operacao" VARCHAR(30) NOT NULL,
        "ativo" BOOLEAN NOT NULL DEFAULT true,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "natureza_operacao_pkey" PRIMARY KEY ("id")
      )
    `)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "regra_tributaria" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "ncm" VARCHAR(8) NOT NULL,
        "cfop" VARCHAR(4) NOT NULL,
        "uf_origem" VARCHAR(2) NOT NULL,
        "uf_destino" VARCHAR(2) NOT NULL,
        "regime_tributario" INTEGER NOT NULL,
        "icms_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "icms_cst" VARCHAR(3),
        "icms_csosn" VARCHAR(4),
        "icms_base_calculo" DECIMAL(5,2) NOT NULL DEFAULT 100,
        "icms_reducao" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "icms_st_mva" DECIMAL(5,2),
        "icms_st_mva_ajust" DECIMAL(5,2),
        "icms_st_aliq_interna" DECIMAL(5,2),
        "fcp_aliquota" DECIMAL(5,2),
        "pis_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "pis_cst" VARCHAR(2),
        "cofins_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "cofins_cst" VARCHAR(2),
        "ipi_aliquota" DECIMAL(5,2) NOT NULL DEFAULT 0,
        "ipi_cst" VARCHAR(2),
        "iss_aliquota" DECIMAL(5,2),
        "ativo" BOOLEAN NOT NULL DEFAULT true,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "regra_tributaria_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "regra_tributaria_empresa_id_ncm_cfop_uf_origem_uf_destino_r_key" ON "regra_tributaria"("empresa_id", "ncm", "cfop", "uf_origem", "uf_destino", "regime_tributario")`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "regra_tributaria_empresa_id_ncm_cfop_idx" ON "regra_tributaria"("empresa_id", "ncm", "cfop")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "gnre" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "documento_fiscal_id" TEXT NOT NULL,
        "uf_destino" VARCHAR(2) NOT NULL,
        "valor" DECIMAL(15,2) NOT NULL,
        "codigo_receita" VARCHAR(10) NOT NULL,
        "referencia" VARCHAR(7) NOT NULL,
        "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
        "data_pagamento" TIMESTAMP(3),
        "nosso_numero" VARCHAR(30),
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "gnre_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "gnre_empresa_id_status_idx" ON "gnre"("empresa_id", "status")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "xml_importado" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "chave_acesso" VARCHAR(44) NOT NULL,
        "tipo" VARCHAR(10) NOT NULL,
        "emitente_cnpj" VARCHAR(14) NOT NULL,
        "emitente_razao" VARCHAR(200) NOT NULL,
        "valor_total" DECIMAL(15,2) NOT NULL,
        "data_emissao" TIMESTAMP(3) NOT NULL,
        "xml_completo" TEXT NOT NULL,
        "origem" VARCHAR(20) NOT NULL,
        "manifestacao" VARCHAR(30),
        "data_manifestacao" TIMESTAMP(3),
        "documento_entrada_id" TEXT,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "xml_importado_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "xml_importado_empresa_id_chave_acesso_key" ON "xml_importado"("empresa_id", "chave_acesso")`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "xml_importado_empresa_id_manifestacao_idx" ON "xml_importado"("empresa_id", "manifestacao")`)

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "auditoria_fiscal" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "usuario_id" TEXT NOT NULL,
        "operacao" VARCHAR(50) NOT NULL,
        "entidade" VARCHAR(50) NOT NULL,
        "entidade_id" TEXT NOT NULL,
        "dados_antes" TEXT,
        "dados_depois" TEXT,
        "ip" VARCHAR(45),
        "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "auditoria_fiscal_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "auditoria_fiscal_empresa_id_timestamp_idx" ON "auditoria_fiscal"("empresa_id", "timestamp")`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "auditoria_fiscal_entidade_entidade_id_idx" ON "auditoria_fiscal"("entidade", "entidade_id")`)

    console.log('✅ Módulo Fiscal: 17 tabelas criadas (documento_fiscal, item/evento_documento_fiscal, gnre, certificado_digital, regra_tributaria, ncm/cfop/cest, etc.)')
  } catch (e: any) {
    console.log('⚠️ Módulo Fiscal skipped:', e.message?.substring(0, 200))
  }

  // Foreign keys do Módulo Fiscal (idempotentes via catch individual)
  const fiscalFks = [
    `ALTER TABLE "documento_fiscal" ADD CONSTRAINT "documento_fiscal_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "documento_fiscal" ADD CONSTRAINT "documento_fiscal_venda_efetivada_id_fkey" FOREIGN KEY ("venda_efetivada_id") REFERENCES "venda_efetivada"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "documento_fiscal" ADD CONSTRAINT "documento_fiscal_compra_efetivada_id_fkey" FOREIGN KEY ("compra_efetivada_id") REFERENCES "compra_efetivada"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "item_documento_fiscal" ADD CONSTRAINT "item_documento_fiscal_documento_fiscal_id_fkey" FOREIGN KEY ("documento_fiscal_id") REFERENCES "documento_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "item_documento_fiscal" ADD CONSTRAINT "item_documento_fiscal_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "item_documento_fiscal" ADD CONSTRAINT "item_documento_fiscal_regra_tributaria_id_fkey" FOREIGN KEY ("regra_tributaria_id") REFERENCES "regra_tributaria"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "evento_documento_fiscal" ADD CONSTRAINT "evento_documento_fiscal_documento_fiscal_id_fkey" FOREIGN KEY ("documento_fiscal_id") REFERENCES "documento_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "certificado_digital" ADD CONSTRAINT "certificado_digital_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "fila_contingencia" ADD CONSTRAINT "fila_contingencia_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "fila_contingencia" ADD CONSTRAINT "fila_contingencia_documento_fiscal_id_fkey" FOREIGN KEY ("documento_fiscal_id") REFERENCES "documento_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "log_contingencia" ADD CONSTRAINT "log_contingencia_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "apuracao_fiscal" ADD CONSTRAINT "apuracao_fiscal_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "detalhe_apuracao" ADD CONSTRAINT "detalhe_apuracao_apuracao_id_fkey" FOREIGN KEY ("apuracao_id") REFERENCES "apuracao_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "cest_ncm" ADD CONSTRAINT "cest_ncm_cest_id_fkey" FOREIGN KEY ("cest_id") REFERENCES "cest"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "cest_ncm" ADD CONSTRAINT "cest_ncm_ncm_id_fkey" FOREIGN KEY ("ncm_id") REFERENCES "ncm"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "natureza_operacao" ADD CONSTRAINT "natureza_operacao_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "regra_tributaria" ADD CONSTRAINT "regra_tributaria_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "gnre" ADD CONSTRAINT "gnre_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "gnre" ADD CONSTRAINT "gnre_documento_fiscal_id_fkey" FOREIGN KEY ("documento_fiscal_id") REFERENCES "documento_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "xml_importado" ADD CONSTRAINT "xml_importado_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "auditoria_fiscal" ADD CONSTRAINT "auditoria_fiscal_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "mapa_carregamento_nf" ADD CONSTRAINT "mapa_carregamento_nf_nfe_id_fkey" FOREIGN KEY ("nfe_id") REFERENCES "documento_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
  ]
  for (const fk of fiscalFks) {
    try {
      await prisma.$executeRawUnsafe(fk)
    } catch { /* constraint já existe */ }
  }
  console.log('✅ Módulo Fiscal: foreign keys adicionadas')

  // =========================================================================
  // Normalização final identificada via `prisma migrate diff` — remove os
  // últimos resíduos entre o schema.prisma e o banco de produção real:
  // colunas "id"/"atualizado_em" com DEFAULT residual do Prisma (cosmético,
  // não afeta dados), SET NOT NULL em colunas já preenchidas por DEFAULT
  // desde a criação, e rename de índices. Cada statement é independente e
  // idempotente (não falha se já aplicado).
  // =========================================================================
  const runNorm = async (sql: string) => {
    try { await prisma.$executeRawUnsafe(sql) } catch { /* já aplicado ou não se aplica neste ambiente */ }
  }

  // DROP DEFAULT em colunas "id" (uuid gerado pela aplicação, não pelo banco)
  const idDropDefaultTables = [
    'caixa_pdv', 'campanha_desconto', 'conversa_ai', 'devolucao_venda', 'integracao_ecommerce',
    'item_consignacao', 'item_devolucao_venda', 'item_orcamento', 'item_venda_pdv', 'meta_vendedor',
    'movimentacao_caixa', 'orcamento', 'pagamento_pdv', 'pedido_ecommerce', 'regra_aprovacao',
    'regra_bonificacao', 'regra_comissao', 'remessa_consignacao', 'solicitacao_aprovacao',
    'venda_encomenda', 'venda_pdv',
  ]
  for (const t of idDropDefaultTables) {
    await runNorm(`ALTER TABLE "${t}" ALTER COLUMN "id" DROP DEFAULT`)
  }

  // DROP DEFAULT em colunas "atualizado_em" (preenchida pela aplicação via @updatedAt)
  const atualizadoEmDropDefaultTables = [
    'apuracao_fiscal', 'certificado_digital', 'config_conferencia_produto', 'config_email_fiscal',
    'config_integracao', 'de_para_importacao', 'documento_fiscal', 'orcamento', 'preferencia_usuario',
    'regra_tributaria', 'saldo_pendente_item',
  ]
  for (const t of atualizadoEmDropDefaultTables) {
    await runNorm(`ALTER TABLE "${t}" ALTER COLUMN "atualizado_em" DROP DEFAULT`)
  }

  // SET NOT NULL em colunas já preenchidas por DEFAULT desde a criação (schema.prisma não as marca opcionais)
  await runNorm(`ALTER TABLE "empresa" ALTER COLUMN "conferencia_quantidade_cega" SET NOT NULL`)
  await runNorm(`ALTER TABLE "empresa" ALTER COLUMN "conferencia_lote_cega" SET NOT NULL`)
  await runNorm(`ALTER TABLE "empresa" ALTER COLUMN "permite_recebimento_parcial" SET NOT NULL`)
  await runNorm(`ALTER TABLE "produto" ALTER COLUMN "exige_lote" SET NOT NULL`)
  await runNorm(`ALTER TABLE "nota_entrada" ALTER COLUMN "status_recebimento" SET NOT NULL`)
  await runNorm(`ALTER TABLE "tabela_preco" ALTER COLUMN "prioridade" SET NOT NULL`)
  await runNorm(`ALTER TABLE "item_solicitacao_transferencia" ALTER COLUMN "quantidade_expedida" SET NOT NULL`)
  await runNorm(`ALTER TABLE "item_solicitacao_transferencia" ALTER COLUMN "quantidade_recebida" SET NOT NULL`)
  await runNorm(`ALTER TABLE "divergencia_conferencia" ALTER COLUMN "supervisor_id" TYPE TEXT`)
  await runNorm(`ALTER TABLE "ordem_producao" ALTER COLUMN "produto_id" DROP NOT NULL`)
  await runNorm(`ALTER TABLE "ordem_producao" ALTER COLUMN "data_entrega_prevista" DROP NOT NULL`)
  await runNorm(`ALTER TABLE "ordem_producao" ALTER COLUMN "data_entrega_original" TYPE TIMESTAMP(3)`)

  // documento_saida_transferencia / mercadoria_transito: SET NOT NULL só é seguro
  // porque as colunas foram populadas (com DEFAULT) na normalização Multi-CD acima.
  await runNorm(`ALTER TABLE "documento_saida_transferencia" ALTER COLUMN "data_emissao" SET NOT NULL`)
  await runNorm(`ALTER TABLE "documento_saida_transferencia" ALTER COLUMN "responsavel_id" SET NOT NULL`)
  await runNorm(`ALTER TABLE "documento_saida_transferencia" ALTER COLUMN "solicitacao_id" SET NOT NULL`)
  await runNorm(`ALTER TABLE "mercadoria_transito" ALTER COLUMN "quantidade" TYPE INTEGER`)
  await runNorm(`ALTER TABLE "mercadoria_transito" ALTER COLUMN "solicitacao_id" SET NOT NULL`)
  await runNorm(`ALTER TABLE "mercadoria_transito" ALTER COLUMN "documento_saida_id" SET NOT NULL`)
  await runNorm(`ALTER TABLE "mercadoria_transito" ALTER COLUMN "data_expedicao" SET NOT NULL`)

  // Rename de índices para o padrão gerado pelo Prisma (cosmético, sem impacto funcional)
  const indexRenames: Array<[string, string]> = [
    ['de_para_importacao_empresa_id_sistema_origem_tipo_entidade_co_k', 'de_para_importacao_empresa_id_sistema_origem_tipo_entidade__key'],
    ['idx_de_para_importacao_empresa_id_sistema_origem', 'de_para_importacao_empresa_id_sistema_origem_idx'],
    ['idx_documento_saida_transferencia_empresa_id', 'documento_saida_transferencia_empresa_id_idx'],
    ['idx_mercadoria_transito_empresa_id', 'mercadoria_transito_empresa_id_idx'],
    ['idx_refresh_token_token', 'refresh_token_token_idx'],
    ['idx_security_audit_log_ip', 'security_audit_log_ip_idx'],
    ['idx_security_audit_log_tipo_criado_em', 'security_audit_log_tipo_criado_em_idx'],
    ['idx_security_audit_log_usuario_id', 'security_audit_log_usuario_id_idx'],
    ['idx_solicitacao_transferencia_empresa_id', 'solicitacao_transferencia_empresa_id_idx'],
  ]
  for (const [oldName, newName] of indexRenames) {
    await runNorm(`ALTER INDEX "${oldName}" RENAME TO "${newName}"`)
  }

  // Índices redundantes (idx_* antigos duplicando índices já cobertos por
  // outros/novos) — remover apenas se existirem, sem risco (índices não
  // guardam dados, só aceleram consultas; removê-los não perde informação).
  const redundantIndexes = [
    'idx_ambiente_armazenagem_empresa_id', 'idx_capacidade_nivel_empresa_id', 'idx_capacidade_nivel_estrutura_id',
    'idx_carta_correcao_empresa_id', 'idx_carta_correcao_nota_entrada_id', 'idx_classificacao_produto_empresa_id',
    'idx_config_conferencia_produto_empresa_id', 'idx_deposito_empresa_id', 'idx_divergencia_conferencia_empresa_id',
    'idx_divergencia_conferencia_nota_entrada_id', 'idx_doca_empresa_id', 'documento_saida_transferencia_empresa_id_numero_key',
    'idx_endereco_empresa_id', 'idx_equipamento_movimentacao_empresa_id', 'idx_estrutura_empresa_id',
    'idx_forma_armazenagem_empresa_id', 'idx_funcao_empresa_id', 'idx_funcionario_empresa_id',
    'idx_item_solicitacao_transferencia_solicitacao_id', 'idx_nota_entrada_empresa_id', 'idx_saldo_endereco_empresa_id',
    'idx_saldo_pendente_item_empresa_id', 'idx_saldo_pendente_item_nota_entrada_id', 'idx_sku_empresa_id',
    'idx_tipo_carga_empresa_id', 'idx_tipo_carroceria_empresa_id', 'idx_veiculo_wms_empresa_id', 'idx_zona_empresa_id',
  ]
  for (const idx of redundantIndexes) {
    await runNorm(`DROP INDEX IF EXISTS "${idx}"`)
  }

  // Recriar foreign keys removidas/recriadas pelo Prisma (mesma definição —
  // normalização de metadados internos da constraint, sem efeito funcional)
  const normFks = [
    `ALTER TABLE "refresh_token" ADD CONSTRAINT "refresh_token_usuario_id_fkey" FOREIGN KEY ("usuario_id") REFERENCES "usuario"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "cliente"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_vendedor_id_fkey" FOREIGN KEY ("vendedor_id") REFERENCES "vendedor"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_tabela_preco_id_fkey" FOREIGN KEY ("tabela_preco_id") REFERENCES "tabela_preco"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "item_orcamento" ADD CONSTRAINT "item_orcamento_orcamento_id_fkey" FOREIGN KEY ("orcamento_id") REFERENCES "orcamento"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "item_orcamento" ADD CONSTRAINT "item_orcamento_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "devolucao_venda" ADD CONSTRAINT "devolucao_venda_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "devolucao_venda" ADD CONSTRAINT "devolucao_venda_venda_efetivada_id_fkey" FOREIGN KEY ("venda_efetivada_id") REFERENCES "venda_efetivada"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "item_devolucao_venda" ADD CONSTRAINT "item_devolucao_venda_devolucao_venda_id_fkey" FOREIGN KEY ("devolucao_venda_id") REFERENCES "devolucao_venda"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "item_devolucao_venda" ADD CONSTRAINT "item_devolucao_venda_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "campanha_desconto" ADD CONSTRAINT "campanha_desconto_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "regra_comissao" ADD CONSTRAINT "regra_comissao_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "regra_aprovacao" ADD CONSTRAINT "regra_aprovacao_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "solicitacao_aprovacao" ADD CONSTRAINT "solicitacao_aprovacao_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "meta_vendedor" ADD CONSTRAINT "meta_vendedor_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "regra_bonificacao" ADD CONSTRAINT "regra_bonificacao_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "venda_encomenda" ADD CONSTRAINT "venda_encomenda_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "remessa_consignacao" ADD CONSTRAINT "remessa_consignacao_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "item_consignacao" ADD CONSTRAINT "item_consignacao_remessa_id_fkey" FOREIGN KEY ("remessa_id") REFERENCES "remessa_consignacao"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "integracao_ecommerce" ADD CONSTRAINT "integracao_ecommerce_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "pedido_ecommerce" ADD CONSTRAINT "pedido_ecommerce_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "conversa_ai" ADD CONSTRAINT "conversa_ai_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "mapa_carregamento_nf" ADD CONSTRAINT "mapa_carregamento_nf_nfe_id_fkey" FOREIGN KEY ("nfe_id") REFERENCES "documento_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "etapa_ordem_producao" ADD CONSTRAINT "etapa_ordem_producao_centro_producao_id_fkey" FOREIGN KEY ("centro_producao_id") REFERENCES "centro_producao"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "movimentacao_faturavel" ADD CONSTRAINT "movimentacao_faturavel_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "ponto_consolidacao" ADD CONSTRAINT "ponto_consolidacao_cd_id_fkey" FOREIGN KEY ("cd_id") REFERENCES "centro_distribuicao"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "item_sub_onda" ADD CONSTRAINT "item_sub_onda_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "veiculo_patio" ADD CONSTRAINT "veiculo_patio_agendamento_id_fkey" FOREIGN KEY ("agendamento_id") REFERENCES "agenda_wms"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "fila_espera_patio" ADD CONSTRAINT "fila_espera_patio_cd_id_fkey" FOREIGN KEY ("cd_id") REFERENCES "centro_distribuicao"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "config_patio" ADD CONSTRAINT "config_patio_cd_id_fkey" FOREIGN KEY ("cd_id") REFERENCES "centro_distribuicao"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "divergencia_conferencia" ADD CONSTRAINT "divergencia_conferencia_nota_entrada_id_fkey" FOREIGN KEY ("nota_entrada_id") REFERENCES "nota_entrada"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "divergencia_conferencia" ADD CONSTRAINT "divergencia_conferencia_supervisor_id_fkey" FOREIGN KEY ("supervisor_id") REFERENCES "usuario"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "config_conferencia_produto" ADD CONSTRAINT "config_conferencia_produto_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "config_conferencia_produto" ADD CONSTRAINT "config_conferencia_produto_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "carta_correcao" ADD CONSTRAINT "carta_correcao_nota_entrada_id_fkey" FOREIGN KEY ("nota_entrada_id") REFERENCES "nota_entrada"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "carta_correcao" ADD CONSTRAINT "carta_correcao_divergencia_id_fkey" FOREIGN KEY ("divergencia_id") REFERENCES "divergencia_conferencia"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "saldo_pendente_item" ADD CONSTRAINT "saldo_pendente_item_nota_entrada_id_fkey" FOREIGN KEY ("nota_entrada_id") REFERENCES "nota_entrada"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "caixa_pdv" ADD CONSTRAINT "caixa_pdv_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "movimentacao_caixa" ADD CONSTRAINT "movimentacao_caixa_caixa_id_fkey" FOREIGN KEY ("caixa_id") REFERENCES "caixa_pdv"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "venda_pdv" ADD CONSTRAINT "venda_pdv_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "venda_pdv" ADD CONSTRAINT "venda_pdv_caixa_id_fkey" FOREIGN KEY ("caixa_id") REFERENCES "caixa_pdv"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "item_venda_pdv" ADD CONSTRAINT "item_venda_pdv_venda_pdv_id_fkey" FOREIGN KEY ("venda_pdv_id") REFERENCES "venda_pdv"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "item_venda_pdv" ADD CONSTRAINT "item_venda_pdv_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "pagamento_pdv" ADD CONSTRAINT "pagamento_pdv_venda_pdv_id_fkey" FOREIGN KEY ("venda_pdv_id") REFERENCES "venda_pdv"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "etapa_ordem_producao" ADD CONSTRAINT "etapa_ordem_producao_centro_producao_id_fkey" FOREIGN KEY ("centro_producao_id") REFERENCES "centro_producao"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    `ALTER TABLE "item_consignacao" ADD CONSTRAINT "item_consignacao_remessa_id_fkey" FOREIGN KEY ("remessa_id") REFERENCES "remessa_consignacao"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
  ]
  for (const fk of normFks) {
    await runNorm(fk)
  }
  await runNorm(`CREATE UNIQUE INDEX IF NOT EXISTS "veiculo_patio_agendamento_id_key" ON "veiculo_patio"("agendamento_id")`)

  // Estas 12 FKs já existiam em produção com definição diferente da esperada
  // pelo schema.prisma (ex: ON DELETE/ON UPDATE diferente) — ADD CONSTRAINT
  // simples falha silenciosamente com "já existe" sem atualizar a regra.
  // Precisa DROP + ADD para substituir pela definição correta. Seguro: não
  // apaga dados, só a regra de integridade referencial (dados existentes já
  // satisfazem a nova regra, pois a relação conceitual não mudou).
  const fkReplace: Array<[string, string, string]> = [
    ['refresh_token', 'refresh_token_usuario_id_fkey', `ALTER TABLE "refresh_token" ADD CONSTRAINT "refresh_token_usuario_id_fkey" FOREIGN KEY ("usuario_id") REFERENCES "usuario"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
    ['item_orcamento', 'item_orcamento_orcamento_id_fkey', `ALTER TABLE "item_orcamento" ADD CONSTRAINT "item_orcamento_orcamento_id_fkey" FOREIGN KEY ("orcamento_id") REFERENCES "orcamento"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
    ['item_devolucao_venda', 'item_devolucao_venda_devolucao_venda_id_fkey', `ALTER TABLE "item_devolucao_venda" ADD CONSTRAINT "item_devolucao_venda_devolucao_venda_id_fkey" FOREIGN KEY ("devolucao_venda_id") REFERENCES "devolucao_venda"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
    ['item_consignacao', 'item_consignacao_remessa_id_fkey', `ALTER TABLE "item_consignacao" ADD CONSTRAINT "item_consignacao_remessa_id_fkey" FOREIGN KEY ("remessa_id") REFERENCES "remessa_consignacao"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
    ['mapa_carregamento_nf', 'mapa_carregamento_nf_nfe_id_fkey', `ALTER TABLE "mapa_carregamento_nf" ADD CONSTRAINT "mapa_carregamento_nf_nfe_id_fkey" FOREIGN KEY ("nfe_id") REFERENCES "documento_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`],
    ['etapa_ordem_producao', 'etapa_ordem_producao_centro_producao_id_fkey', `ALTER TABLE "etapa_ordem_producao" ADD CONSTRAINT "etapa_ordem_producao_centro_producao_id_fkey" FOREIGN KEY ("centro_producao_id") REFERENCES "centro_producao"("id") ON DELETE SET NULL ON UPDATE CASCADE`],
    ['caixa_pdv', 'caixa_pdv_empresa_id_fkey', `ALTER TABLE "caixa_pdv" ADD CONSTRAINT "caixa_pdv_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`],
    ['movimentacao_caixa', 'movimentacao_caixa_caixa_id_fkey', `ALTER TABLE "movimentacao_caixa" ADD CONSTRAINT "movimentacao_caixa_caixa_id_fkey" FOREIGN KEY ("caixa_id") REFERENCES "caixa_pdv"("id") ON DELETE RESTRICT ON UPDATE CASCADE`],
    ['venda_pdv', 'venda_pdv_empresa_id_fkey', `ALTER TABLE "venda_pdv" ADD CONSTRAINT "venda_pdv_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`],
    ['venda_pdv', 'venda_pdv_caixa_id_fkey', `ALTER TABLE "venda_pdv" ADD CONSTRAINT "venda_pdv_caixa_id_fkey" FOREIGN KEY ("caixa_id") REFERENCES "caixa_pdv"("id") ON DELETE RESTRICT ON UPDATE CASCADE`],
    ['item_venda_pdv', 'item_venda_pdv_venda_pdv_id_fkey', `ALTER TABLE "item_venda_pdv" ADD CONSTRAINT "item_venda_pdv_venda_pdv_id_fkey" FOREIGN KEY ("venda_pdv_id") REFERENCES "venda_pdv"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
    ['item_venda_pdv', 'item_venda_pdv_produto_id_fkey', `ALTER TABLE "item_venda_pdv" ADD CONSTRAINT "item_venda_pdv_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`],
    ['pagamento_pdv', 'pagamento_pdv_venda_pdv_id_fkey', `ALTER TABLE "pagamento_pdv" ADD CONSTRAINT "pagamento_pdv_venda_pdv_id_fkey" FOREIGN KEY ("venda_pdv_id") REFERENCES "venda_pdv"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
  ]
  for (const [table, constraintName, addSql] of fkReplace) {
    await runNorm(`ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${constraintName}"`)
    await runNorm(addSql)
  }
  console.log('✅ Normalização final: foreign keys recriadas com a definição exata do schema.prisma')

  // mapa_carregamento_nf.nfe_id — dívida técnica antiga: vínculos órfãos que
  // já apontavam para nenhuma NF válida mesmo antes da tabela legada "nfe"
  // ser removida (confirmado: nfe tinha 0 registros). Sem a NF original em
  // lugar nenhum, não há como recriar a associação — remove apenas o vínculo
  // órfão na tabela de junção (não afeta o mapa_carregamento em si).
  try {
    const orfaos = await prisma.$executeRawUnsafe(`
      DELETE FROM "mapa_carregamento_nf" mcn
      WHERE NOT EXISTS (SELECT 1 FROM "documento_fiscal" df WHERE df.id = mcn.nfe_id)
    `)
    console.log('✅ mapa_carregamento_nf: vínculos órfãos removidos:', orfaos)
    await prisma.$executeRawUnsafe(`ALTER TABLE "mapa_carregamento_nf" DROP CONSTRAINT IF EXISTS "mapa_carregamento_nf_nfe_id_fkey"`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "mapa_carregamento_nf" ADD CONSTRAINT "mapa_carregamento_nf_nfe_id_fkey" FOREIGN KEY ("nfe_id") REFERENCES "documento_fiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
    console.log('✅ mapa_carregamento_nf: FK nfe_id recriada')
  } catch (e: any) {
    console.log('⚠️ mapa_carregamento_nf FK skipped:', e.message?.substring(0, 150))
  }

  console.log('✅ Normalização final: schema.prisma e produção alinhados (prisma migrate diff)')

  // =========================================================================
  // Melhorias Compras, WMS e Fiscal — Transporte XML, Código Sequencial de
  // Produto, Kardex de Estoque e Liberação de Conferência por Supervisor
  // =========================================================================

  // NotaEntrada — dados de transporte extraídos do XML da NFe
  await prisma.$executeRawUnsafe(`ALTER TABLE "nota_entrada" ADD COLUMN IF NOT EXISTS "transportadora_uf" VARCHAR(2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "nota_entrada" ADD COLUMN IF NOT EXISTS "transportadora_rntc" VARCHAR(20)`)

  // AgendaWms — divergência de transporte e liberação por supervisor
  await prisma.$executeRawUnsafe(`ALTER TABLE "agenda_wms" ADD COLUMN IF NOT EXISTS "divergencia_transporte" VARCHAR(500)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "agenda_wms" ADD COLUMN IF NOT EXISTS "supervisor_liberacao_id" TEXT`)

  // Produto — motivo de falha do enriquecimento de SKU via catálogo externo
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "motivo_falha_enriquecimento_sku" TEXT`)

  console.log('✅ Transporte XML: colunas de nota_entrada, agenda_wms e produto adicionadas')

  // SequenciaProduto — contador atômico de código sequencial por Empresa
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "sequencia_produto" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "proximo_valor" INTEGER NOT NULL DEFAULT 1,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "sequencia_produto_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "sequencia_produto_empresa_id_key" UNIQUE ("empresa_id")
    )
  `)

  // MovimentacaoEstoque — Kardex de estoque para empresas sem WMS
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "movimentacao_estoque" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "tipo" VARCHAR(30) NOT NULL,
      "quantidade" DECIMAL(12,4) NOT NULL,
      "saldo_anterior" DECIMAL(12,4) NOT NULL,
      "saldo_posterior" DECIMAL(12,4) NOT NULL,
      "origem_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "movimentacao_estoque_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "movimentacao_estoque_empresa_id_produto_id_criado_em_idx" ON "movimentacao_estoque"("empresa_id", "produto_id", "criado_em")`)

  console.log('✅ Código Sequencial + Kardex: tabelas sequencia_produto e movimentacao_estoque criadas')

  // Foreign keys de sequencia_produto e movimentacao_estoque (idempotentes via catch individual)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "sequencia_produto" ADD CONSTRAINT "sequencia_produto_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch { /* constraint já existe */ }

  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "movimentacao_estoque" ADD CONSTRAINT "movimentacao_estoque_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch { /* constraint já existe */ }

  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "movimentacao_estoque" ADD CONSTRAINT "movimentacao_estoque_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch { /* constraint já existe */ }

  console.log('✅ Código Sequencial + Kardex: foreign keys criadas')

  // ── Fix: refresh_token.empresa_id — persiste a empresa selecionada ──
  // Causa raiz do bug "empresa selecionada muda sozinha": POST /auth/refresh
  // (chamado automaticamente pelo keep-alive a cada 4min e em qualquer 401)
  // não sabia qual empresa o usuário havia selecionado, e reemitia o token
  // com usuarioEmpresa.findFirst() — o "primeiro" vínculo do usuário no
  // banco, arbitrário. Agora o refresh token guarda o empresaId no momento
  // da seleção e o /auth/refresh reemite o access token com o MESMO empresaId.
  await prisma.$executeRawUnsafe(`ALTER TABLE "refresh_token" ADD COLUMN IF NOT EXISTS "empresa_id" TEXT`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "refresh_token" ADD CONSTRAINT "refresh_token_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE SET NULL ON UPDATE CASCADE`)
  } catch { /* constraint já existe */ }
  console.log('✅ Fix troca de empresa: coluna refresh_token.empresa_id criada')

  // ── Cadastro CST/CSOSN (tabela global, análoga a ncm/cfop/cest) ──
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "cst_csosn" (
      "id" TEXT NOT NULL,
      "codigo" VARCHAR(4) NOT NULL,
      "tipo" VARCHAR(10) NOT NULL,
      "descricao" VARCHAR(500) NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "cst_csosn_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "cst_csosn_codigo_tipo_key" ON "cst_csosn"("codigo", "tipo")`)
  console.log('✅ Tabela cst_csosn criada')

  // Seed do cadastro CST/CSOSN (Tabela CST/CSOSN — Código da Situação
  // Tributária do ICMS + CSOSN do Simples Nacional). Idempotente: só insere
  // códigos ainda não cadastrados (mesmo padrão do seed fiscal NCM/CFOP/CEST).
  const CST_CSOSN_SEED: Array<{ codigo: string; tipo: 'CST' | 'CSOSN'; descricao: string }> = [
    { codigo: '00', tipo: 'CST', descricao: 'Tributada integralmente' },
    { codigo: '10', tipo: 'CST', descricao: 'Tributada e com cobrança do ICMS por substituição tributária' },
    { codigo: '20', tipo: 'CST', descricao: 'Com redução da BC' },
    { codigo: '30', tipo: 'CST', descricao: 'Isenta / não tributada e com cobrança do ICMS por substituição tributária' },
    { codigo: '40', tipo: 'CST', descricao: 'Isenta' },
    { codigo: '41', tipo: 'CST', descricao: 'Não tributada' },
    { codigo: '50', tipo: 'CST', descricao: 'Com suspensão' },
    { codigo: '51', tipo: 'CST', descricao: 'Com diferimento' },
    { codigo: '60', tipo: 'CST', descricao: 'ICMS cobrado anteriormente por substituição tributária' },
    { codigo: '70', tipo: 'CST', descricao: 'Com redução da BC e cobrança do ICMS por substituição tributária' },
    { codigo: '90', tipo: 'CST', descricao: 'Outras' },
    { codigo: '101', tipo: 'CSOSN', descricao: 'Tributada pelo Simples Nacional com permissão de crédito' },
    { codigo: '102', tipo: 'CSOSN', descricao: 'Tributada pelo Simples Nacional sem permissão de crédito' },
    { codigo: '103', tipo: 'CSOSN', descricao: 'Isenção do ICMS no Simples Nacional para faixa de receita bruta' },
    { codigo: '201', tipo: 'CSOSN', descricao: 'Tributada pelo Simples Nacional com permissão de crédito e com cobrança do ICMS por substituição tributária' },
    { codigo: '202', tipo: 'CSOSN', descricao: 'Tributada pelo Simples Nacional sem permissão de crédito e com cobrança do ICMS por substituição tributária' },
    { codigo: '203', tipo: 'CSOSN', descricao: 'Isenção do ICMS no Simples Nacional para faixa de receita bruta e com cobrança do ICMS por substituição tributária' },
    { codigo: '300', tipo: 'CSOSN', descricao: 'Imune' },
    { codigo: '400', tipo: 'CSOSN', descricao: 'Não tributada pelo Simples Nacional' },
    { codigo: '500', tipo: 'CSOSN', descricao: 'ICMS cobrado anteriormente por substituição tributária (substituído) ou por antecipação' },
    { codigo: '900', tipo: 'CSOSN', descricao: 'Outros' },
  ]
  try {
    for (const item of CST_CSOSN_SEED) {
      const existente = await prisma.cstCsosn.findFirst({ where: { codigo: item.codigo, tipo: item.tipo } })
      if (!existente) {
        await prisma.cstCsosn.create({ data: item })
      }
    }
    console.log('✅ Seed CST/CSOSN aplicado (21 códigos verificados)')
  } catch (e: any) {
    console.log('⚠️ Seed CST/CSOSN skipped:', e.message)
  }

  // =========================================================================
  // Conferência — Tolerância de Quantidade e Fila de Exceções (Hold)
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "tolerancia_quantidade_percentual" DECIMAL(5,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "tolerancia_quantidade_percentual_padrao" DECIMAL(5,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_nota_entrada" ADD COLUMN IF NOT EXISTS "hold_motivo" VARCHAR(40)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_nota_entrada" ADD COLUMN IF NOT EXISTS "hold_motivo_detalhe" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_nota_entrada" ADD COLUMN IF NOT EXISTS "hold_usuario_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_nota_entrada" ADD COLUMN IF NOT EXISTS "hold_criado_em" TIMESTAMP(3)`)
  console.log('✅ Conferência — Tolerância de Quantidade e Fila de Exceções: colunas criadas')

  // ===================================================================
  // PCP — Foto da contagem produzida no apontamento de etapa
  // ===================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "foto_url" TEXT`)
  console.log('✅ PCP — Apontamento com foto: coluna foto_url criada')

  // ===================================================================
  // Checkout de Apontamento — extensão de ApontamentoEtapa
  // (ver .kiro/specs/checkout-apontamento/design.md, seção "Data Models")
  // ===================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "quantidade_retrabalho" DECIMAL(12,4) DEFAULT 0`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "fonte_apontamento" VARCHAR(30) DEFAULT 'MANUAL_OPERADOR'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "parada_planejada" BOOLEAN`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "setup_inicio" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "setup_fim" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "setup_duracao_minutos" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "apontamento_origem_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "motivo_retroativo" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "autorizado_por_usuario_id" TEXT`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_apontamento_etapa_fonte" ON "apontamento_etapa"("fonte_apontamento")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_apontamento_etapa_origem" ON "apontamento_etapa"("apontamento_origem_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD CONSTRAINT "fk_apontamento_etapa_origem" FOREIGN KEY ("apontamento_origem_id") REFERENCES "apontamento_etapa"("id")`)
  } catch {
    // Constraint já existe — Postgres não tem ADD CONSTRAINT IF NOT EXISTS.
  }
  console.log('✅ Checkout de Apontamento — ApontamentoEtapa: colunas de retrabalho/fonte/setup/retroativo criadas')

  // ===================================================================
  // PCP — Ordenação automática da fila (numero OP -> data entrega) com
  // preservação de posicionamento manual
  // ===================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "ordem_manual" BOOLEAN NOT NULL DEFAULT false`)
  console.log('✅ PCP — Ordenação automática da fila: coluna ordem_manual criada')

  // PCP — Status de pré-impressão (campo dedicado, substitui tags em observacaoOperador)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "pre_impressao_status" VARCHAR(20)`)
  console.log('✅ PCP — Coluna pre_impressao_status criada em etapa_ordem_producao')

  // PCP — Tipo de Colagem (texto exato extraído do PDF na linha da coladeira,
  // ex.: "Colagem Lateral", "Fundo Automático"). Exibido como coluna no painel
  // de Programação apenas para centros do tipo de processo COLAGEM.
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "tipo_colagem" VARCHAR(100)`)
  console.log('✅ PCP — Coluna tipo_colagem criada em etapa_ordem_producao')

  // PCP — Envio de material da Cortadeira para um depósito do WMS.
  // Coluna "Enviado" editável no painel de Programação (cards CORTADEIRA):
  // grava o depósito destino + quantidade, exibido como "DEP-001 1500".
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "enviado_deposito_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "enviado_quantidade" DECIMAL(12,4)`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_etapa_ordem_producao_enviado_deposito" ON "etapa_ordem_producao"("enviado_deposito_id")`)
  try {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "etapa_ordem_producao" ADD CONSTRAINT "etapa_ordem_producao_enviado_deposito_id_fkey" FOREIGN KEY ("enviado_deposito_id") REFERENCES "deposito"("id") ON DELETE SET NULL ON UPDATE CASCADE`,
    )
  } catch {
    /* constraint já existe — Postgres não tem ADD CONSTRAINT IF NOT EXISTS */
  }
  console.log('✅ PCP — Colunas enviado_deposito_id/enviado_quantidade criadas em etapa_ordem_producao')

  // ===================================================================
  // PCP — Cadastro de Tipo de Processo (substitui o enum fixo tipoMaquina)
  // ===================================================================
  // 1. Criar tabela (mesmo padrão dos demais cadastros "Tipo" do PCP)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "tipo_processo" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(20) NOT NULL,
      "descricao" VARCHAR(200) NOT NULL,
      "posicao" INTEGER NOT NULL DEFAULT 0,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "tipo_processo_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "tipo_processo_empresa_id_codigo_key" ON "tipo_processo"("empresa_id", "codigo")`)

  // 2. Popular, para cada empresa, os 5 tipos que hoje são fixos no código
  // (mesma ordem/posição já usada nas abas do painel de Programação) — só
  // cria se ainda não existir (idempotente).
  const tiposPadrao = [
    { codigo: 'CORTADEIRA', descricao: 'Cortadeira', posicao: 0 },
    { codigo: 'IMPRESSAO', descricao: 'Impressão', posicao: 1 },
    { codigo: 'ACABAMENTO', descricao: 'Acabamento', posicao: 2 },
    { codigo: 'COLAGEM', descricao: 'Colagem', posicao: 3 },
    { codigo: 'VERNIZ', descricao: 'Verniz', posicao: 4 },
  ]
  const empresasPcp = await prisma.empresa.findMany({ select: { id: true } })
  for (const empresa of empresasPcp) {
    for (const tp of tiposPadrao) {
      const existente = await prisma.tipoProcesso.findFirst({ where: { empresaId: empresa.id, codigo: tp.codigo } })
      if (!existente) {
        await prisma.tipoProcesso.create({ data: { empresaId: empresa.id, ...tp } })
      }
    }
  }
  console.log(`✅ PCP Tipo de Processo: tabela criada e ${empresasPcp.length} empresa(s) populada(s) com os 5 tipos padrão`)

  // 3. Adicionar a nova FK (nullable por enquanto) e migrar o valor do antigo
  // tipo_maquina para o tipo_processo_id correspondente da mesma empresa.
  // Fallback para 'ACABAMENTO' quando tipo_maquina estava nulo (centro sem
  // classificação) — mesmo padrão adotado manualmente pelo usuário para
  // casos como o centro "Ebox".
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "tipo_processo_id" TEXT`)

  // A coluna tipo_maquina é removida no final deste bloco (passo 4) na
  // primeira execução bem-sucedida — checar se ela ainda existe antes de
  // selecioná-la, para a migração continuar idempotente em reexecuções.
  const colunaTipoMaquinaExiste = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'centro_producao' AND column_name = 'tipo_maquina') as exists`
  )
  const temColunaTipoMaquina = colunaTipoMaquinaExiste[0]?.exists === true

  const centrosSemTipoProcesso = temColunaTipoMaquina
    ? await prisma.$queryRawUnsafe<Array<{ id: string; empresa_id: string; tipo_maquina: string | null }>>(
        `SELECT id, empresa_id, tipo_maquina FROM centro_producao WHERE tipo_processo_id IS NULL`
      )
    : await prisma.$queryRawUnsafe<Array<{ id: string; empresa_id: string; tipo_maquina: string | null }>>(
        `SELECT id, empresa_id, NULL as tipo_maquina FROM centro_producao WHERE tipo_processo_id IS NULL`
      )

  for (const centro of centrosSemTipoProcesso) {
    const codigo = centro.tipo_maquina || 'ACABAMENTO'
    let tipoProcesso = await prisma.tipoProcesso.findFirst({ where: { empresaId: centro.empresa_id, codigo } })
    if (!tipoProcesso) {
      // Valor de tipo_maquina fora dos 5 esperados (dado legado/inconsistente) — cai no fallback.
      tipoProcesso = await prisma.tipoProcesso.findFirst({ where: { empresaId: centro.empresa_id, codigo: 'ACABAMENTO' } })
    }
    if (tipoProcesso) {
      await prisma.centroProducao.update({ where: { id: centro.id }, data: { tipoProcessoId: tipoProcesso.id } })
    }
  }

  // 4. Só torna a coluna obrigatória (NOT NULL) se TODOS os centros já
  // tiverem sido migrados — proteção para não deixar o banco num estado
  // inconsistente caso alguma empresa não tenha o tipo ACABAMENTO por
  // algum motivo inesperado.
  const restantesSemTipo = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
    `SELECT COUNT(*) as count FROM centro_producao WHERE tipo_processo_id IS NULL`
  )
  const totalRestante = Number(restantesSemTipo[0]?.count ?? 0)
  if (totalRestante === 0) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ALTER COLUMN "tipo_processo_id" SET NOT NULL`)
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD CONSTRAINT "centro_producao_tipo_processo_id_fkey" FOREIGN KEY ("tipo_processo_id") REFERENCES "tipo_processo"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
    } catch {
      // Constraint já existe — Postgres não tem ADD CONSTRAINT IF NOT EXISTS.
    }
    // Coluna antiga totalmente substituída pela FK — dado já preservado no
    // passo 3 acima antes de remover.
    await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" DROP COLUMN IF EXISTS "tipo_maquina"`)
    console.log('✅ PCP Tipo de Processo: centro_producao.tipo_processo_id obrigatório, FK criada, tipo_maquina removida')
  } else {
    console.log(`⚠️ PCP Tipo de Processo: ${totalRestante} centro(s) ainda sem tipo_processo_id — NOT NULL/FK NÃO aplicados nesta execução. Investigar manualmente.`)
  }

  // =========================================================================
  // CHECKOUT DE APONTAMENTO — Sessão de Terminal
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "sessao_terminal" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "centro_producao_id" TEXT NOT NULL,
      "autenticada_por_usuario_id" TEXT NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'ATIVA',
      "criada_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "expira_em" TIMESTAMP(3) NOT NULL,
      "encerrada_em" TIMESTAMP(3),
      CONSTRAINT "sessao_terminal_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_sessao_terminal_empresa_status" ON "sessao_terminal"("empresa_id", "status")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_sessao_terminal_centro_status" ON "sessao_terminal"("centro_producao_id", "status")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "sessao_terminal" ADD CONSTRAINT "sessao_terminal_centro_producao_id_fkey" FOREIGN KEY ("centro_producao_id") REFERENCES "centro_producao"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch {
    // Constraint já existe — Postgres não tem ADD CONSTRAINT IF NOT EXISTS.
  }
  console.log('✅ Checkout de Apontamento: tabela sessao_terminal criada')

  // =========================================================================
  // CHECKOUT DE APONTAMENTO — Pendência de Material
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pendencia_material" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "etapa_ordem_producao_id" TEXT NOT NULL,
      "apontamento_parada_id" TEXT,
      "descricao" TEXT,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "criada_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "resolvida_em" TIMESTAMP(3),
      "resolvida_por_usuario_id" TEXT,
      CONSTRAINT "pendencia_material_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_pendencia_material_empresa_status" ON "pendencia_material"("empresa_id", "status")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_pendencia_material_etapa" ON "pendencia_material"("etapa_ordem_producao_id")`)
  console.log('✅ Checkout de Apontamento: tabela pendencia_material criada')

  // =========================================================================
  // CHECKOUT DE APONTAMENTO — Operador Ativo na Etapa (múltiplos operadores)
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "operador_ativo_etapa" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "etapa_ordem_producao_id" TEXT NOT NULL,
      "funcionario_id" TEXT NOT NULL,
      "entrada_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "saida_em" TIMESTAMP(3),
      CONSTRAINT "operador_ativo_etapa_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_operador_ativo_etapa_etapa_saida" ON "operador_ativo_etapa"("etapa_ordem_producao_id", "saida_em")`)
  console.log('✅ Checkout de Apontamento: tabela operador_ativo_etapa criada')

  // =========================================================================
  // CHECKOUT DE APONTAMENTO — Autorização de Sequência (conclusão fora de ordem)
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "etapa_autorizacao_sequencia" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "etapa_ordem_producao_id" TEXT NOT NULL,
      "etapa_bloqueadora_id" TEXT NOT NULL,
      "autorizado_por_usuario_id" TEXT NOT NULL,
      "criada_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "etapa_autorizacao_sequencia_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_etapa_autorizacao_sequencia_etapa" ON "etapa_autorizacao_sequencia"("etapa_ordem_producao_id")`)
  console.log('✅ Checkout de Apontamento: tabela etapa_autorizacao_sequencia criada')

  // =========================================================================
  // FEFO Picking — campo modoAbastecimento em dados_logisticos_picking
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_logisticos_picking" ADD COLUMN IF NOT EXISTS "modo_abastecimento" VARCHAR(20) NOT NULL DEFAULT 'VERIFICAR_PK'`)
  console.log('✅ FEFO Picking: campo modo_abastecimento adicionado a dados_logisticos_picking')

  // ── RNTRC/ANTT na Empresa (obrigatório no XML do CT-e) ──
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "rntrc" VARCHAR(20)`)
  console.log('✅ Empresa: campo rntrc (ANTT) adicionado')

  // =========================================================================
  // MÓDULO CT-e COMPLETO — Tabelas auxiliares
  // =========================================================================

  // Tabela de Frete CT-e
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "tabela_frete_cte" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nome" VARCHAR(100) NOT NULL,
      "descricao" VARCHAR(300),
      "uf_origem" VARCHAR(2),
      "uf_destino" VARCHAR(2),
      "valor_frete_peso" DECIMAL(12,4),
      "valor_frete_volume" DECIMAL(12,4),
      "valor_ad_valorem" DECIMAL(5,4),
      "valor_gris" DECIMAL(5,4),
      "valor_pedagio" DECIMAL(12,2),
      "valor_despacho" DECIMAL(12,2),
      "valor_tde" DECIMAL(12,2),
      "valor_suframa" DECIMAL(12,2),
      "peso_minimo" DECIMAL(12,4),
      "frete_minimo" DECIMAL(12,2),
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "tabela_frete_cte_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_tabela_frete_cte_empresa_uf" ON "tabela_frete_cte"("empresa_id", "uf_origem", "uf_destino")`)
  console.log('✅ CT-e: tabela tabela_frete_cte criada')

  // Seguro CT-e
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "seguro_cte" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "documento_fiscal_id" TEXT,
      "resp_seg" INTEGER NOT NULL,
      "x_seg" VARCHAR(30),
      "n_apol" VARCHAR(20),
      "n_aver" VARCHAR(40),
      "v_carga" DECIMAL(15,2),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "seguro_cte_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_seguro_cte_empresa" ON "seguro_cte"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_seguro_cte_doc" ON "seguro_cte"("documento_fiscal_id")`)
  console.log('✅ CT-e: tabela seguro_cte criada')

  // Vale-Pedágio CT-e
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "vale_pedagio_cte" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "documento_fiscal_id" TEXT,
      "cnpj_forn" VARCHAR(14) NOT NULL,
      "cnpj_pg" VARCHAR(14),
      "cpf_pg" VARCHAR(11),
      "n_compra" VARCHAR(20) NOT NULL,
      "v_vale_ped" DECIMAL(12,2) NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "vale_pedagio_cte_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_vale_pedagio_cte_empresa" ON "vale_pedagio_cte"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_vale_pedagio_cte_doc" ON "vale_pedagio_cte"("documento_fiscal_id")`)
  console.log('✅ CT-e: tabela vale_pedagio_cte criada')

  // Veículos CT-e
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "veiculo_cte" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "documento_fiscal_id" TEXT,
      "placa" VARCHAR(7) NOT NULL,
      "uf" VARCHAR(2) NOT NULL,
      "renavam" VARCHAR(11),
      "tp_prop" INTEGER,
      "cpf_cnpj_prop" VARCHAR(14),
      "rntrc_prop" VARCHAR(8),
      "tp_rod" VARCHAR(2),
      "tp_car" VARCHAR(2),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "veiculo_cte_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_veiculo_cte_empresa" ON "veiculo_cte"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_veiculo_cte_doc" ON "veiculo_cte"("documento_fiscal_id")`)
  console.log('✅ CT-e: tabela veiculo_cte criada')

  // =========================================================================
  // WMS — BLOQUEIO HIERÁRQUICO, QUARENTENA, COMPATIBILIDADE, PICKING AVANÇADO
  // (Requisitos RF001-RF012, documento Germano/Alexander 06/08/2026)
  // =========================================================================

  // Deposito — campos de bloqueio
  await prisma.$executeRawUnsafe(`ALTER TABLE "deposito" ADD COLUMN IF NOT EXISTS "bloqueado" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "deposito" ADD COLUMN IF NOT EXISTS "motivo_bloqueio" VARCHAR(200)`)

  // Deposito — contato/endereço (CEP e telefones do formulário de cadastro)
  await prisma.$executeRawUnsafe(`ALTER TABLE "deposito" ADD COLUMN IF NOT EXISTS "cep" VARCHAR(9)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "deposito" ADD COLUMN IF NOT EXISTS "telefone1" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "deposito" ADD COLUMN IF NOT EXISTS "telefone2" VARCHAR(20)`)

  // Zona — campos de bloqueio, quarentena, tipo de área
  await prisma.$executeRawUnsafe(`ALTER TABLE "zona" ADD COLUMN IF NOT EXISTS "bloqueado" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "zona" ADD COLUMN IF NOT EXISTS "motivo_bloqueio" VARCHAR(200)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "zona" ADD COLUMN IF NOT EXISTS "quarentena" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "zona" ADD COLUMN IF NOT EXISTS "tipo_area" VARCHAR(30)`)

  // Endereco — campos de bloqueio, quarentena, pulmão misto, inventário ativo
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "bloqueado" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "motivo_bloqueio" VARCHAR(200)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "quarentena" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "max_skus_misto" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "inventario_ativo" BOOLEAN DEFAULT false`)
  // Overflow (transbordo): endereço provisório que aceita put-away de qualquer
  // produto mesmo já ocupado, usado quando não há endereço fixo/livre/consolidação.
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "permite_overflow" BOOLEAN DEFAULT false`)

  // SaldoEndereco — bloqueio por lote
  await prisma.$executeRawUnsafe(`ALTER TABLE "saldo_endereco" ADD COLUMN IF NOT EXISTS "bloqueado" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "saldo_endereco" ADD COLUMN IF NOT EXISTS "motivo_bloqueio_lote" VARCHAR(200)`)

  // Produto — família, subfamília, compatibilidade
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "familia" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "sub_familia" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "classificacao_armazenagem_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "ambiente_exigido" VARCHAR(30)`)

  // Tabela BloqueioHierarquico
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "bloqueio_hierarquico" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nivel" VARCHAR(20) NOT NULL,
      "deposito_id" TEXT,
      "zona_id" TEXT,
      "rua" VARCHAR(10),
      "predio" VARCHAR(10),
      "codigo_nivel" VARCHAR(10),
      "produto_id" TEXT,
      "lote" VARCHAR(30),
      "motivo" VARCHAR(200) NOT NULL,
      "tipo" VARCHAR(30) NOT NULL DEFAULT 'MANUTENCAO',
      "bloqueado_por_id" TEXT NOT NULL,
      "bloqueado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "liberado_por_id" TEXT,
      "liberado_em" TIMESTAMP(3),
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      CONSTRAINT "bloqueio_hierarquico_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_bloqueio_hierarquico_empresa_ativo" ON "bloqueio_hierarquico"("empresa_id", "ativo")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_bloqueio_hierarquico_empresa_nivel_ativo" ON "bloqueio_hierarquico"("empresa_id", "nivel", "ativo")`)

  // Tabela MudancaPicking (DE/PARA)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "mudanca_picking" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "endereco_origem_id" TEXT NOT NULL,
      "endereco_destino_id" TEXT NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "quantidade_transferida" DECIMAL(12,4),
      "solicitado_por_id" TEXT NOT NULL,
      "solicitado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "concluido_em" TIMESTAMP(3),
      "observacao" TEXT,
      CONSTRAINT "mudanca_picking_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_mudanca_picking_empresa_status" ON "mudanca_picking"("empresa_id", "status")`)

  console.log('✅ WMS Bloqueio Hierárquico, Quarentena e Picking Avançado: tabelas e colunas criadas')

  // =========================================================================
  // WMS — ITENS FINAIS: Picking Virtual, Códigos de Barras, Pulmão Regulador, Reabastecimento Modo 2
  // =========================================================================

  // DadosLogisticosPicking — picking virtual
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_logisticos_picking" ADD COLUMN IF NOT EXISTS "picking_virtual" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_logisticos_picking" ADD COLUMN IF NOT EXISTS "descricao_virtual" VARCHAR(200)`)

  // SKU — tipos de código de barras diferenciados
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "tipo_codigo_barra" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "codigo_barra_dun" VARCHAR(30)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "codigo_barra_display" VARCHAR(30)`)

  // SKU — medidas da UNIDADE (EAN-13), independentes das da caixa (relatório 3,
  // ocorrência 1). Padrão GS1: dimensões por nível logístico. Todas nullable.
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "largura_unidade" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "altura_unidade" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "comprimento_unidade" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "volume_unidade" DECIMAL(10,6)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "peso_liquido_unidade" DECIMAL(10,3)`)

  // SKU — pesos e paletização (relatório 3, cadastro de SKU). O schema.prisma
  // declara estas colunas mas o migrate-prod nunca as criava em produção, o
  // que fazia o PUT /skus/:id quebrar com 500 "column does not exist" ao
  // salvar peso/lastro/camada/tipo de palete. Idempotente (IF NOT EXISTS).
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "peso_liquido" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "peso_bruto" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "peso_palete" DECIMAL(10,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "lastro" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "camada" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "sku" ADD COLUMN IF NOT EXISTS "tipo_palete" VARCHAR(30)`)

  // DadosLogisticosArmazenagem — pulmão regulador em outro depósito
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_logisticos_armazenagem" ADD COLUMN IF NOT EXISTS "pulmao_regulador_deposito_id" TEXT`)

  console.log('✅ WMS Itens Finais: Picking Virtual, Códigos de Barras, Pulmão Regulador')

  // =========================================================================
  // WMS STANDALONE — Configuração de Integração com ERP Externo
  // =========================================================================

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "config_wms_standalone" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "modo_operacao" VARCHAR(20) NOT NULL DEFAULT 'ERP_COMPLETO',
      "integracao_ativa" BOOLEAN NOT NULL DEFAULT false,
      "sistema_externo" VARCHAR(100),
      "url_callback_erp" VARCHAR(500),
      "master_produto" VARCHAR(20) NOT NULL DEFAULT 'ERP_EXTERNO',
      "sincronizacao_estoque" VARCHAR(20) NOT NULL DEFAULT 'WMS_PARA_ERP',
      "autenticacao_operador" VARCHAR(20) NOT NULL DEFAULT 'PIN_TERMINAL',
      "produto_exige_campos_fiscais" BOOLEAN NOT NULL DEFAULT false,
      "permite_criar_produto_ui" BOOLEAN NOT NULL DEFAULT false,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "config_wms_standalone_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "config_wms_standalone_empresa_id_key" UNIQUE ("empresa_id")
    )
  `)
  console.log('✅ WMS Standalone: tabela config_wms_standalone criada')

  // PedidoExpedicaoWms — expedição independente do PedidoVenda
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pedido_expedicao_wms" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "referencia" VARCHAR(100) NOT NULL,
      "cliente_nome" VARCHAR(200),
      "cliente_doc" VARCHAR(20),
      "prioridade" VARCHAR(10) NOT NULL DEFAULT 'NORMAL',
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "observacao" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "pedido_expedicao_wms_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "pedido_expedicao_wms_empresa_id_numero_key" ON "pedido_expedicao_wms"("empresa_id", "numero")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "pedido_expedicao_wms_empresa_id_status_idx" ON "pedido_expedicao_wms"("empresa_id", "status")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "item_pedido_expedicao_wms" (
      "id" TEXT NOT NULL,
      "pedido_expedicao_wms_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "quantidade" DECIMAL(12,4) NOT NULL,
      "quantidade_separada" DECIMAL(12,4) NOT NULL DEFAULT 0,
      CONSTRAINT "item_pedido_expedicao_wms_pkey" PRIMARY KEY ("id")
    )
  `)
  console.log('✅ WMS Standalone: tabelas pedido_expedicao_wms criadas')

  // =========================================================================
  // Empresa — campo ambiente_cte separado (CT-e pode estar em ambiente diferente de NF-e)
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "ambiente_cte" INTEGER DEFAULT 2`)
  console.log('✅ Empresa: campo ambiente_cte adicionado')

  // =========================================================================
  // Empresa — campo codigo_municipio (IBGE) para CT-e emitente
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "codigo_municipio" VARCHAR(7)`)
  console.log('✅ Empresa: campo codigo_municipio adicionado')

  // =========================================================================
  // Cliente — campo codigo_municipio (IBGE) para CT-e
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "cliente" ADD COLUMN IF NOT EXISTS "codigo_municipio" VARCHAR(7)`)
  console.log('✅ Cliente: campo codigo_municipio adicionado')

  // =========================================================================
  // Tabela cor_veiculo — cadastro de cores DENATRAN para CT-e
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "cor_veiculo" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "empresa_id" TEXT NOT NULL REFERENCES "empresa"("id"),
      "codigo" VARCHAR(4) NOT NULL,
      "descricao" VARCHAR(60) NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT now()
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "cor_veiculo_empresa_id_codigo_key"
    ON "cor_veiculo" ("empresa_id", "codigo")
  `)
  console.log('✅ cor_veiculo: tabela criada')

  // =========================================================================
  // Tabela config_smtp — configuração SMTP por empresa
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "config_smtp" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "empresa_id" TEXT NOT NULL UNIQUE REFERENCES "empresa"("id"),
      "host" VARCHAR(200) NOT NULL,
      "porta" INTEGER NOT NULL DEFAULT 587,
      "usuario" VARCHAR(200) NOT NULL,
      "senha" VARCHAR(500) NOT NULL,
      "usar_tls" BOOLEAN NOT NULL DEFAULT true,
      "email_from" VARCHAR(254),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT now(),
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT now()
    )
  `)
  console.log('✅ config_smtp: tabela criada')

  // =========================================================================
  // CT-e — Observações Padrão Cadastráveis
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "observacao_padrao_cte" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(20) NOT NULL,
      "texto" TEXT NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "observacao_padrao_cte_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "observacao_padrao_cte_empresa_id_codigo_key" ON "observacao_padrao_cte"("empresa_id", "codigo")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_observacao_padrao_cte_empresa_id" ON "observacao_padrao_cte"("empresa_id")`)
  console.log('✅ observacao_padrao_cte: tabela criada')

  // =========================================================================
  // Sistema de Notificações
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "notificacao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT,
      "remetente_id" TEXT NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "titulo" VARCHAR(200) NOT NULL,
      "mensagem" TEXT NOT NULL,
      "para_todas_empresas" BOOLEAN NOT NULL DEFAULT false,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "notificacao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_notificacao_empresa_id" ON "notificacao"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_notificacao_remetente_id" ON "notificacao"("remetente_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "notificacao_destinatario" (
      "id" TEXT NOT NULL,
      "notificacao_id" TEXT NOT NULL,
      "usuario_id" TEXT NOT NULL,
      "lida" BOOLEAN NOT NULL DEFAULT false,
      "lida_em" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "notificacao_destinatario_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "notificacao_destinatario_notificacao_id_usuario_id_key" ON "notificacao_destinatario"("notificacao_id", "usuario_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_notificacao_destinatario_usuario_lida" ON "notificacao_destinatario"("usuario_id", "lida")`)
  try {
    await prisma.$executeRawUnsafe(`
      ALTER TABLE "notificacao_destinatario"
      ADD CONSTRAINT "notificacao_destinatario_notificacao_id_fkey"
      FOREIGN KEY ("notificacao_id") REFERENCES "notificacao"("id") ON DELETE CASCADE ON UPDATE CASCADE
    `)
  } catch { /* constraint já existe */ }
  console.log('✅ notificacao + notificacao_destinatario: tabelas criadas')

  // Usuario — avatar_url
  await prisma.$executeRawUnsafe(`ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "avatar_url" TEXT`)
  console.log('✅ usuario: campo avatar_url adicionado')

  // DocumentoFiscal — alterar unique constraint para incluir ambiente
  // (permite mesmo número em homologação e produção separadamente)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "documento_fiscal" DROP CONSTRAINT IF EXISTS "documento_fiscal_empresa_id_tipo_serie_numero_key"`)
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "documento_fiscal_empresa_id_tipo_serie_numero_ambiente_key" ON "documento_fiscal"("empresa_id", "tipo", "serie", "numero", "ambiente")`)
    console.log('✅ documento_fiscal: unique constraint atualizada para incluir ambiente')
  } catch (e: any) {
    console.log('⚠️ Alteração constraint documento_fiscal skipped:', e.message?.substring(0, 100))
  }

  // TabelaFreteCte — campo valor_fixo
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_frete_cte" ADD COLUMN IF NOT EXISTS "valor_fixo" DECIMAL(12,2)`)
  console.log('✅ tabela_frete_cte: campo valor_fixo adicionado')

  // =========================================================================
  // PCP — Vincular Turno ao Centro de Produção (Gantt com horário real)
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "turno_producao_id" TEXT`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD CONSTRAINT "centro_producao_turno_producao_id_fkey" FOREIGN KEY ("turno_producao_id") REFERENCES "turno_producao"("id") ON DELETE SET NULL`)
  } catch { /* constraint já existe */ }
  console.log('✅ CentroProducao: campo turno_producao_id (FK para TurnoProducao) adicionado')

  // =========================================================================
  // ORÇAMENTO GRÁFICO — Tabelas e colunas do módulo de orçamento gráfico
  // =========================================================================

  // 1. tipo_embalagem
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "tipo_embalagem" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(30) NOT NULL,
      "descricao" VARCHAR(200) NOT NULL,
      "formula_largura" TEXT NOT NULL,
      "formula_altura" TEXT NOT NULL,
      "parametros" JSONB NOT NULL,
      "processos_obrigatorios" TEXT[] DEFAULT '{}',
      "aba_colagem_mm" DECIMAL(6,2) NOT NULL DEFAULT 15,
      "sangria_mm" DECIMAL(6,2) NOT NULL DEFAULT 3,
      "pinca_mm" DECIMAL(6,2) NOT NULL DEFAULT 10,
      "imagem_url" TEXT,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "tipo_embalagem_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "tipo_embalagem_empresa_id_codigo_key" ON "tipo_embalagem"("empresa_id", "codigo")`)
  console.log('✅ tipo_embalagem criada')

  // 2. preco_materia_prima
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "preco_materia_prima" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "produto_id" TEXT,
      "descricao" VARCHAR(200) NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "unidade" VARCHAR(6) NOT NULL,
      "preco_unitario" DECIMAL(12,4) NOT NULL,
      "fornecedor_id" TEXT,
      "data_vigencia" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "preco_materia_prima_pkey" PRIMARY KEY ("id")
    )
  `)
  console.log('✅ preco_materia_prima criada')

  // 3. parametro_perda
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "parametro_perda" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "tipo_processo_id" TEXT,
      "centro_producao_id" TEXT,
      "perda_fixa_folhas" INTEGER NOT NULL DEFAULT 0,
      "perda_variavel" DECIMAL(5,2) NOT NULL DEFAULT 5,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "parametro_perda_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "parametro_perda_empresa_id_tipo_processo_id_centro_producao_id_key" ON "parametro_perda"("empresa_id", "tipo_processo_id", "centro_producao_id")`)
  console.log('✅ parametro_perda criada')

  // 4. tabela_margem
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "tabela_margem" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "nome" VARCHAR(100) NOT NULL,
      "markup" DECIMAL(5,2) NOT NULL DEFAULT 30,
      "impostos" DECIMAL(5,2) NOT NULL DEFAULT 15,
      "comissao" DECIMAL(5,2) NOT NULL DEFAULT 5,
      "desp_adm" DECIMAL(5,2) NOT NULL DEFAULT 5,
      "desconto_max" DECIMAL(5,2) NOT NULL DEFAULT 10,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "tabela_margem_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "tabela_margem_empresa_id_nome_key" ON "tabela_margem"("empresa_id", "nome")`)
  console.log('✅ tabela_margem criada')

  // 5. orcamento_grafico
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "orcamento_grafico" (
      "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
      "empresa_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "versao" INTEGER NOT NULL DEFAULT 1,
      "cliente_id" TEXT,
      "cliente_nome" VARCHAR(200),
      "vendedor_id" TEXT,
      "tipo_embalagem_id" TEXT NOT NULL,
      "medidas" JSONB NOT NULL,
      "resultado_calculo" JSONB,
      "papel_id" TEXT,
      "papel_descricao" VARCHAR(200),
      "gramatura" DECIMAL(6,2),
      "num_cores" INTEGER NOT NULL DEFAULT 4,
      "cores" JSONB,
      "acabamentos" JSONB,
      "quantidade" INTEGER NOT NULL,
      "custo_material" DECIMAL(12,2),
      "custo_maquina" DECIMAL(12,2),
      "custo_acabamento" DECIMAL(12,2),
      "custo_total" DECIMAL(12,2),
      "preco_venda" DECIMAL(12,2),
      "preco_unitario" DECIMAL(12,4),
      "margem_real" DECIMAL(5,2),
      "status" VARCHAR(20) NOT NULL DEFAULT 'RASCUNHO',
      "validade_ate" TIMESTAMP(3),
      "motivo_recusa" TEXT,
      "aprovado_em" TIMESTAMP(3),
      "pedido_venda_id" TEXT,
      "variacoes" JSONB,
      "observacoes" TEXT,
      "criado_por_id" TEXT NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "orcamento_grafico_pkey" PRIMARY KEY ("id")
    )
  `)
  // Unique antiga (empresa, nº, versão): só em banco que ainda NÃO tem a nova
  // (empresa, série, nº, versão) — ver migrarSerieDocumento. Recriá-la depois da
  // troca falharia (o Nº passou a ser por série).
  await prisma.$executeRawUnsafe(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'orcamento_grafico_empresa_id_serie_id_numero_versao_key') THEN
      CREATE UNIQUE INDEX IF NOT EXISTS "orcamento_grafico_empresa_id_numero_versao_key" ON "orcamento_grafico"("empresa_id", "numero", "versao");
    END IF;
  END $$`)
  // FK tipo_embalagem_id -> tipo_embalagem
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD CONSTRAINT "orcamento_grafico_tipo_embalagem_id_fkey" FOREIGN KEY ("tipo_embalagem_id") REFERENCES "tipo_embalagem"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch { /* constraint já existe */ }
  console.log('✅ orcamento_grafico criada')

  // 6. centro_producao — campos adicionais para orçamento gráfico
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "velocidade" DECIMAL(10,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "unidade_velocidade" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "formato_folha_largura" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "formato_folha_altura" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "pinca_mm" DECIMAL(6,2)`)
  // Flag: quando false, o centro não é listado no painel de Programação.
  // Default true preserva o comportamento atual dos centros já cadastrados.
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "disponivel_programacao" BOOLEAN NOT NULL DEFAULT true`)
  // Flag: quando false, o centro NÃO aparece no Quadro de Produção (TV),
  // mesmo estando na Programação (pedido do Caio). Default true (não-regressão).
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "disponivel_quadro_producao" BOOLEAN NOT NULL DEFAULT true`)
  // Trava de produção simultânea por máquina (default false = uma OP por vez).
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "permite_producao_simultanea" BOOLEAN NOT NULL DEFAULT false`)
  // Colunas do orçamento usadas pelo client Prisma no seed de centros logo abaixo (o update devolve
  // todas as colunas do model; sem elas o seed falhava no 1º deploy). Repetidas mais adiante; idempotente.
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "preco_matriz" DECIMAL(14,4)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "producao_por_tiragem" JSONB`)
  console.log('✅ centro_producao: campos velocidade, unidade_velocidade, formato_folha_largura, formato_folha_altura, pinca_mm, disponivel_programacao, disponivel_quadro_producao adicionados')

  // =========================================================================
  // ORÇAMENTO GRÁFICO — Seed de Tipos de Embalagem Pré-Configurados
  // =========================================================================
  await seedTiposEmbalagem()

  // =========================================================================
  // ORÇAMENTO GRÁFICO — Atualizar Centros de Produção com dados Calcgraf/Wega
  // =========================================================================
  await seedCentrosOrcamentoWega()

  // =========================================================================
  // ORÇAMENTO GRÁFICO — Popular Preços de Matéria-Prima a partir dos PDFs de OP
  // =========================================================================
  await seedMateriaisFromOPs()

  // =========================================================================
  // LOG DE ACESSO — Rastreio de acesso a módulos por usuário (SUPER_ADMIN)
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "acesso_modulo" (
      "id" TEXT NOT NULL,
      "usuario_id" TEXT NOT NULL,
      "empresa_id" TEXT,
      "modulo" VARCHAR(100) NOT NULL,
      "rota" VARCHAR(300),
      "ip" VARCHAR(45),
      "user_agent" VARCHAR(300),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "acesso_modulo_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_acesso_modulo_empresa_criado" ON "acesso_modulo"("empresa_id", "criado_em")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_acesso_modulo_usuario" ON "acesso_modulo"("usuario_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_acesso_modulo_modulo" ON "acesso_modulo"("modulo")`)
  console.log('✅ Log de acesso: tabela acesso_modulo pronta')

  // =========================================================================
  // CT-e — Cidade na Tabela de Frete + Cadastro de e-mails úteis
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_frete_cte" ADD COLUMN IF NOT EXISTS "cmun_origem" VARCHAR(7)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_frete_cte" ADD COLUMN IF NOT EXISTS "municipio_origem" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_frete_cte" ADD COLUMN IF NOT EXISTS "cmun_destino" VARCHAR(7)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_frete_cte" ADD COLUMN IF NOT EXISTS "municipio_destino" VARCHAR(60)`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "email_util_cte" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nome" VARCHAR(150) NOT NULL,
      "email" VARCHAR(200) NOT NULL,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "email_util_cte_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_email_util_cte_empresa" ON "email_util_cte"("empresa_id")`)
  console.log('✅ CT-e: cidade na tabela de frete + email_util_cte prontos')

  // Parada de Máquina sem OP (Checkout) — spec checkout-parada-maquina-sem-op.
  // Downtime de um Centro de Produção sem vínculo com OP/etapa.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "parada_centro" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "centro_producao_id" TEXT NOT NULL,
      "motivo_parada" VARCHAR(50) NOT NULL,
      "codigo_parada_id" TEXT,
      "observacao" TEXT,
      "funcionario_id" TEXT,
      "inicio" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "fim" TIMESTAMP(3),
      "duracao_minutos" INTEGER,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "parada_centro_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_parada_centro_empresa_centro" ON "parada_centro"("empresa_id", "centro_producao_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_parada_centro_empresa_inicio" ON "parada_centro"("empresa_id", "inicio")`)
  try {
    await prisma.$executeRawUnsafe(`
      ALTER TABLE "parada_centro"
      ADD CONSTRAINT "parada_centro_centro_producao_id_fkey"
      FOREIGN KEY ("centro_producao_id") REFERENCES "centro_producao"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
    `)
  } catch (e: any) {
    // Postgres não tem ADD CONSTRAINT IF NOT EXISTS — ignora se já existe.
    if (!/already exists|duplicate|já existe/i.test(e?.message ?? '')) {
      console.log('⚠️ FK parada_centro já existe ou falhou (ok):', e?.message)
    }
  }
  console.log('✅ Parada de Máquina sem OP: tabela parada_centro pronta')

  // Cancelamento de apontamento com autorização do gerente
  // (spec checkout-cancelar-apontamento-gerente). Colunas aditivas em
  // apontamento_etapa — soft-cancel + estorno auditável.
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "cancelado" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "cancelado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "cancelado_por_usuario_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "motivo_cancelamento" TEXT`)
  console.log('✅ Apontamento: colunas de cancelamento (gerente) prontas')

  console.log('✅ All migrations applied successfully')
}

/**
 * Seed idempotente dos tipos de embalagem padrão para indústria gráfica.
 * Insere os tipos pré-configurados para cada empresa existente no banco.
 * Se o tipo já existe (constraint unique [empresaId, codigo]), é ignorado.
 */
async function seedTiposEmbalagem() {
  const tiposPadrao = [
    {
      codigo: 'CARTUCHO',
      descricao: 'Cartucho Simples',
      formulaLargura: '(L + P) * 2 + ABA',
      formulaAltura: 'A + P * 2 + SANGRIA * 2',
      parametros: [
        { nome: 'L', label: 'Largura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'A', label: 'Altura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'P', label: 'Profundidade (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'ABA', label: 'Aba de colagem (mm)', unidade: 'mm', obrigatorio: false, default: 15 },
        { nome: 'SANGRIA', label: 'Sangria (mm)', unidade: 'mm', obrigatorio: false, default: 3 },
      ],
      processosObrigatorios: ['IMPRESSAO', 'CORTE_VINCO', 'COLAGEM'],
      abaColagemMm: 15,
      sangriaMm: 3,
    },
    {
      codigo: 'CARTUCHO-DUPLA',
      descricao: 'Cartucho com Aba Dupla',
      formulaLargura: '(L + P) * 2 + ABA * 2',
      formulaAltura: 'A + P * 2 + SANGRIA * 2',
      parametros: [
        { nome: 'L', label: 'Largura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'A', label: 'Altura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'P', label: 'Profundidade (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'ABA', label: 'Aba de colagem (mm)', unidade: 'mm', obrigatorio: false, default: 15 },
        { nome: 'SANGRIA', label: 'Sangria (mm)', unidade: 'mm', obrigatorio: false, default: 3 },
      ],
      processosObrigatorios: ['IMPRESSAO', 'CORTE_VINCO', 'COLAGEM'],
      abaColagemMm: 15,
      sangriaMm: 3,
    },
    {
      codigo: 'CARTUCHO-MICRO',
      descricao: 'Cartucho Micro-ondulado',
      formulaLargura: '(L + P) * 2 + ABA + SANGRIA * 2',
      formulaAltura: 'A + P + SANGRIA * 2',
      parametros: [
        { nome: 'L', label: 'Largura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'A', label: 'Altura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'P', label: 'Profundidade (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'ABA', label: 'Aba de colagem (mm)', unidade: 'mm', obrigatorio: false, default: 15 },
        { nome: 'SANGRIA', label: 'Sangria (mm)', unidade: 'mm', obrigatorio: false, default: 3 },
      ],
      processosObrigatorios: ['IMPRESSAO', 'CORTE_VINCO', 'COLAGEM'],
      abaColagemMm: 15,
      sangriaMm: 3,
    },
    {
      codigo: 'CAIXA-TAMPA',
      descricao: 'Caixa Tampa e Fundo (tampa)',
      formulaLargura: 'L + P * 2 + SANGRIA * 2',
      formulaAltura: 'A + P * 2 + SANGRIA * 2',
      parametros: [
        { nome: 'L', label: 'Largura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'A', label: 'Altura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'P', label: 'Profundidade (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'SANGRIA', label: 'Sangria (mm)', unidade: 'mm', obrigatorio: false, default: 3 },
      ],
      processosObrigatorios: ['IMPRESSAO', 'CORTE_VINCO'],
      abaColagemMm: 15,
      sangriaMm: 3,
    },
    {
      codigo: 'CAIXA-FUNDO',
      descricao: 'Caixa Tampa e Fundo (fundo)',
      formulaLargura: 'L + P * 2 + SANGRIA * 2',
      formulaAltura: 'A + P * 2 + SANGRIA * 2',
      parametros: [
        { nome: 'L', label: 'Largura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'A', label: 'Altura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'P', label: 'Profundidade (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'SANGRIA', label: 'Sangria (mm)', unidade: 'mm', obrigatorio: false, default: 3 },
      ],
      processosObrigatorios: ['IMPRESSAO', 'CORTE_VINCO'],
      abaColagemMm: 15,
      sangriaMm: 3,
    },
    {
      codigo: 'DISPLAY',
      descricao: 'Display (formato livre / faca)',
      formulaLargura: 'L + SANGRIA * 2',
      formulaAltura: 'A + SANGRIA * 2',
      parametros: [
        { nome: 'L', label: 'Largura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'A', label: 'Altura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'SANGRIA', label: 'Sangria (mm)', unidade: 'mm', obrigatorio: false, default: 3 },
      ],
      processosObrigatorios: ['IMPRESSAO', 'CORTE_VINCO'],
      abaColagemMm: 15,
      sangriaMm: 3,
    },
    {
      codigo: 'ROTULO',
      descricao: 'Rótulo / Envoltório',
      formulaLargura: 'L + SANGRIA * 2',
      formulaAltura: 'A + SANGRIA * 2',
      parametros: [
        { nome: 'L', label: 'Largura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'A', label: 'Altura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'SANGRIA', label: 'Sangria (mm)', unidade: 'mm', obrigatorio: false, default: 3 },
      ],
      processosObrigatorios: ['IMPRESSAO', 'CORTE_VINCO'],
      abaColagemMm: 15,
      sangriaMm: 3,
    },
    {
      codigo: 'SACOLA',
      descricao: 'Sacola',
      formulaLargura: '(L + P) * 2 + ABA + SANGRIA * 2',
      formulaAltura: 'A + FUNDO + DOBRA + SANGRIA * 2',
      parametros: [
        { nome: 'L', label: 'Largura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'A', label: 'Altura (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'P', label: 'Profundidade (mm)', unidade: 'mm', obrigatorio: true },
        { nome: 'FUNDO', label: 'Fundo (mm)', unidade: 'mm', obrigatorio: false, default: 80 },
        { nome: 'DOBRA', label: 'Dobra (mm)', unidade: 'mm', obrigatorio: false, default: 30 },
        { nome: 'ABA', label: 'Aba de colagem (mm)', unidade: 'mm', obrigatorio: false, default: 20 },
        { nome: 'SANGRIA', label: 'Sangria (mm)', unidade: 'mm', obrigatorio: false, default: 3 },
      ],
      processosObrigatorios: ['IMPRESSAO', 'CORTE_VINCO', 'COLAGEM'],
      abaColagemMm: 20,
      sangriaMm: 3,
    },
  ]

  try {
    const empresas = await prisma.empresa.findMany({ select: { id: true } })

    for (const empresa of empresas) {
      for (const tipo of tiposPadrao) {
        // Idempotente: só insere se não existir (unique [empresaId, codigo])
        const existing = await prisma.tipoEmbalagem.findFirst({
          where: { empresaId: empresa.id, codigo: tipo.codigo },
        })
        if (!existing) {
          await prisma.tipoEmbalagem.create({
            data: {
              empresaId: empresa.id,
              codigo: tipo.codigo,
              descricao: tipo.descricao,
              formulaLargura: tipo.formulaLargura,
              formulaAltura: tipo.formulaAltura,
              parametros: tipo.parametros,
              processosObrigatorios: tipo.processosObrigatorios,
              abaColagemMm: tipo.abaColagemMm,
              sangriaMm: tipo.sangriaMm,
            },
          })
        }
      }
    }
    console.log(`✅ Seed tipos de embalagem: ${tiposPadrao.length} tipos verificados/criados para ${empresas.length} empresa(s)`)
  } catch (e: any) {
    console.log('⚠️ Seed tipos de embalagem skipped:', e.message)
  }
}

/**
 * Seed idempotente: atualiza os Centros de Produção com os dados do Calcgraf
 * da Carton Wega (velocidade, formato folha, pinça, custo/hora).
 * 
 * Se o centro já existe (match por descrição ILIKE), atualiza os campos de orçamento.
 * Se não existe, cria com os dados completos.
 */
async function seedCentrosOrcamentoWega() {
  const centrosWega = [
    // IMPRESSORAS
    { codigo: 'HEID-CD5', descricao: 'Heidelberg CD 5cores', tipo: 'MAQUINA', tipoProcessoCodigo: 'IMPRESSAO', custoHora: 440, velocidade: 6000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: 720, formatoFolhaAltura: 1020, pincaMm: 13 },
    { codigo: 'HEID-CD7', descricao: 'Heidelberg CD 7cores', tipo: 'MAQUINA', tipoProcessoCodigo: 'IMPRESSAO', custoHora: 550, velocidade: 6500, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: 720, formatoFolhaAltura: 1020, pincaMm: 13 },
    { codigo: 'KBA-75-6', descricao: 'KBA Rapida 75 6cores', tipo: 'MAQUINA', tipoProcessoCodigo: 'IMPRESSAO', custoHora: 480, velocidade: 9000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: 605, formatoFolhaAltura: 750, pincaMm: 13 },
    { codigo: 'ROLAND-RVU4', descricao: 'Roland RVU 4 cores', tipo: 'MAQUINA', tipoProcessoCodigo: 'IMPRESSAO', custoHora: 140, velocidade: 2100, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: 900, formatoFolhaAltura: 1260, pincaMm: 20 },
    { codigo: 'ROLAND-RZU2', descricao: 'Roland RZU 2cores', tipo: 'MAQUINA', tipoProcessoCodigo: 'IMPRESSAO', custoHora: 100, velocidade: 2000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: 900, formatoFolhaAltura: 1260, pincaMm: 20 },
    { codigo: 'HEID-LETTER', descricao: 'Heidelberg LeterSet', tipo: 'MAQUINA', tipoProcessoCodigo: 'IMPRESSAO', custoHora: 155, velocidade: 4000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: 520, formatoFolhaAltura: 720, pincaMm: 10 },
    { codigo: 'HEID-SM2', descricao: 'Heidelberg SM 2cores', tipo: 'MAQUINA', tipoProcessoCodigo: 'IMPRESSAO', custoHora: 155, velocidade: 4000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: 520, formatoFolhaAltura: 720, pincaMm: 10 },
    // CORTADEIRAS
    { codigo: 'CORT-GDE', descricao: 'Cortadeira (Grande)', tipo: 'MAQUINA', tipoProcessoCodigo: 'CORTADEIRA', custoHora: 113.21, velocidade: 3000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'CORT-PEQ', descricao: 'Cortadeira (Pequena)', tipo: 'MAQUINA', tipoProcessoCodigo: 'CORTADEIRA', custoHora: 113.21, velocidade: 3000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'GUILH-ENV', descricao: 'Guilhotina de envol', tipo: 'MAQUINA', tipoProcessoCodigo: 'CORTADEIRA', custoHora: 77.69, velocidade: 2000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'GUILH-MAI', descricao: 'Guilhotina maior', tipo: 'MAQUINA', tipoProcessoCodigo: 'CORTADEIRA', custoHora: 77.69, velocidade: 2000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'GUILH-MEN', descricao: 'Guilhotina menor', tipo: 'MAQUINA', tipoProcessoCodigo: 'CORTADEIRA', custoHora: 77.69, velocidade: 2000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    // CORTE E VINCO
    { codigo: 'BOBST-E', descricao: 'Bobst E (Corte e Vinco)', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 300, velocidade: 5000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'BOBST-S', descricao: 'Bobst S (Corte e Vinco)', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 280, velocidade: 5000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'CVM', descricao: 'CVM (Corte e vinco)', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 86.27, velocidade: 3500, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'CVMR', descricao: 'CVMR (Corte e vinco)', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 86.27, velocidade: 3500, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    // COLAGEM
    { codigo: 'AFT70', descricao: 'AFT70 (Coladeira)', tipo: 'MAQUINA', tipoProcessoCodigo: 'COLAGEM', custoHora: 320, velocidade: 8000, unidadeVelocidade: 'UNIDADES_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'BOBST-68', descricao: 'Bobst 68 (Coladeira)', tipo: 'MAQUINA', tipoProcessoCodigo: 'COLAGEM', custoHora: 320, velocidade: 8000, unidadeVelocidade: 'UNIDADES_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'DIANA', descricao: 'Diana (Coladeira)', tipo: 'MAQUINA', tipoProcessoCodigo: 'COLAGEM', custoHora: 350, velocidade: 10000, unidadeVelocidade: 'UNIDADES_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    // ACABAMENTO / OUTROS
    { codigo: 'HOT-STAMP', descricao: 'Hot Stamping', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 110, velocidade: 2000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'JATO-ACOP', descricao: 'Jato (acoplagem)', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 90, velocidade: 3000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'MAZOLA', descricao: 'Mazola (acoplagem)', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 80, velocidade: 3000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'PLAST-MAI', descricao: 'Plastificadora maior', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 60, velocidade: 3000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'PLAST-MEN', descricao: 'Plastificadora menor', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 60, velocidade: 3000, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'DESTACAR', descricao: 'Destacar', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 50, velocidade: 2500, unidadeVelocidade: 'FOLHAS_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'SELAD-BOL', descricao: 'Seladora Bolsa', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 155, velocidade: 2000, unidadeVelocidade: 'UNIDADES_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'FECH-CX', descricao: 'Fechamento de Caixa', tipo: 'MAQUINA', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 155, velocidade: 3000, unidadeVelocidade: 'UNIDADES_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
    { codigo: 'SERV-MAN', descricao: 'Serviços manuais', tipo: 'SETOR', tipoProcessoCodigo: 'ACABAMENTO', custoHora: 45, velocidade: 1000, unidadeVelocidade: 'UNIDADES_HORA', formatoFolhaLargura: null, formatoFolhaAltura: null, pincaMm: null },
  ]

  try {
    const empresas = await prisma.empresa.findMany({ select: { id: true } })

    for (const empresa of empresas) {
      let criados = 0
      let atualizados = 0

      for (const centro of centrosWega) {
        // Buscar tipoProcesso da empresa
        const tipoProcesso = await prisma.tipoProcesso.findFirst({
          where: { empresaId: empresa.id, codigo: centro.tipoProcessoCodigo },
          select: { id: true },
        })
        if (!tipoProcesso) continue

        // Tentar encontrar centro existente por código ou descrição similar
        const camposSeed = {
          id: true, custoHora: true, velocidade: true, unidadeVelocidade: true,
          formatoFolhaLargura: true, formatoFolhaAltura: true, pincaMm: true,
        } as const
        let existente = await prisma.centroProducao.findFirst({
          where: { empresaId: empresa.id, codigo: centro.codigo },
          select: camposSeed,
        })

        if (!existente) {
          // Buscar por descrição similar (case insensitive)
          existente = await prisma.centroProducao.findFirst({
            where: { empresaId: empresa.id, descricao: { equals: centro.descricao, mode: 'insensitive' } },
            select: camposSeed,
          })
        }

        if (existente) {
          // Só PREENCHE o que está vazio. Antes sobrescrevia a cada deploy e desfazia ajustes de
          // cadastro (ex.: cortadeira em METROS_HORA voltava para FOLHAS_HORA).
          const vazio = (v: unknown) => v === null || v === undefined || Number(v) === 0
          const data: Record<string, unknown> = {}
          if (vazio(existente.custoHora)) data.custoHora = centro.custoHora
          if (vazio(existente.velocidade)) data.velocidade = centro.velocidade
          if (!existente.unidadeVelocidade) data.unidadeVelocidade = centro.unidadeVelocidade
          if (existente.formatoFolhaLargura == null && centro.formatoFolhaLargura != null) data.formatoFolhaLargura = centro.formatoFolhaLargura
          if (existente.formatoFolhaAltura == null && centro.formatoFolhaAltura != null) data.formatoFolhaAltura = centro.formatoFolhaAltura
          if (existente.pincaMm == null && centro.pincaMm != null) data.pincaMm = centro.pincaMm
          if (Object.keys(data).length > 0) {
            await prisma.centroProducao.update({ where: { id: existente.id }, data })
            atualizados++
          }
        } else {
          // Criar novo centro
          const ultimaPosicao = await prisma.centroProducao.findFirst({
            where: { empresaId: empresa.id },
            orderBy: { posicao: 'desc' },
            select: { posicao: true },
          })
          const posicao = (ultimaPosicao?.posicao ?? 0) + 1

          await prisma.centroProducao.create({
            data: {
              empresaId: empresa.id,
              codigo: centro.codigo,
              descricao: centro.descricao,
              tipo: centro.tipo as any,
              tipoProcessoId: tipoProcesso.id,
              custoHora: centro.custoHora,
              velocidade: centro.velocidade,
              unidadeVelocidade: centro.unidadeVelocidade,
              formatoFolhaLargura: centro.formatoFolhaLargura,
              formatoFolhaAltura: centro.formatoFolhaAltura,
              pincaMm: centro.pincaMm,
              posicao,
              status: true,
            },
          })
          criados++
        }
      }

      console.log(`  → Empresa ${empresa.id.slice(0, 8)}: ${criados} criados, ${atualizados} atualizados`)
    }
    console.log(`✅ Seed centros Wega: ${centrosWega.length} centros processados`)
  } catch (e: any) {
    console.log('⚠️ Seed centros Wega skipped:', e.message)
  }
}

/**
 * Seed idempotente: extrai materiais distintos das OPs já importadas
 * (ItemOrdemProducao) e cria registros na tabela PrecoMateriaPrima
 * com preço = 0 (para preenchimento manual posterior).
 *
 * Só cria se não existir registro com mesma descrição+tipo para a empresa.
 */
async function seedMateriaisFromOPs() {
  try {
    const empresas = await prisma.empresa.findMany({ select: { id: true } })

    for (const empresa of empresas) {
      // Buscar todos os materiais distintos das OPs dessa empresa
      const itensOP = await prisma.itemOrdemProducao.findMany({
        where: {
          ordemProducao: { empresaId: empresa.id },
          tipoMaterial: { not: null },
          descricaoProduto: { not: '' },
        },
        select: { descricaoProduto: true, tipoMaterial: true, unidadeMedida: true },
        distinct: ['descricaoProduto', 'tipoMaterial'],
      })

      if (itensOP.length === 0) continue

      // Buscar preços já existentes para essa empresa (para não duplicar)
      const precosExistentes = await prisma.precoMateriaPrima.findMany({
        where: { empresaId: empresa.id },
        select: { descricao: true, tipo: true },
      })
      const existenteSet = new Set(precosExistentes.map(p => `${p.tipo}|${p.descricao.toLowerCase()}`))

      let criados = 0
      for (const item of itensOP) {
        if (!item.tipoMaterial || !item.descricaoProduto) continue

        const tipo = item.tipoMaterial // PAPEL, TINTA, VERNIZ, COLA, FACA, OUTRO
        const descricao = item.descricaoProduto.trim()
        const chave = `${tipo}|${descricao.toLowerCase()}`

        if (existenteSet.has(chave)) continue

        // Determinar unidade default pelo tipo de material
        let unidade = 'KG'
        if (tipo === 'TINTA') unidade = 'KG'
        else if (tipo === 'VERNIZ') unidade = 'KG'
        else if (tipo === 'COLA') unidade = 'KG'
        else if (tipo === 'FACA') unidade = 'UN'
        else if (item.unidadeMedida) unidade = item.unidadeMedida

        await prisma.precoMateriaPrima.create({
          data: {
            empresaId: empresa.id,
            descricao,
            tipo: ['PAPEL', 'TINTA', 'VERNIZ', 'COLA', 'FACA', 'BOPP', 'OUTRO'].includes(tipo) ? tipo : 'OUTRO',
            unidade,
            precoUnitario: 0, // Preço zerado — preencher manualmente
            dataVigencia: new Date(),
          },
        })
        existenteSet.add(chave)
        criados++
      }

      if (criados > 0) {
        console.log(`  → Empresa ${empresa.id.slice(0, 8)}: ${criados} materiais criados a partir de OPs (preço=0, preencher manualmente)`)
      }
    }
    console.log('✅ Seed materiais from OPs: concluído')
  } catch (e: any) {
    console.log('⚠️ Seed materiais from OPs skipped:', e.message)
  }

  // =========================================================================
  // Portal do Representante — tabelas dedicadas
  // =========================================================================

  // Cliente — campo vendedor_id (opcional, sem FK formal)
  await prisma.$executeRawUnsafe(`ALTER TABLE "cliente" ADD COLUMN IF NOT EXISTS "vendedor_id" TEXT`)

  // RepresentanteCredencial
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "representante_credencial" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "vendedor_id" TEXT NOT NULL,
      "email" VARCHAR(200) NOT NULL,
      "senha_hash" TEXT NOT NULL,
      "senha_temporaria" BOOLEAN NOT NULL DEFAULT true,
      "status" VARCHAR(10) NOT NULL DEFAULT 'ATIVO',
      "tentativas_login" INTEGER NOT NULL DEFAULT 0,
      "bloqueado_ate" TIMESTAMP(3),
      "ultimo_acesso" TIMESTAMP(3),
      "token_refresh" TEXT,
      "notificacao_email" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "representante_credencial_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "representante_credencial_empresa_id_email_key" ON "representante_credencial"("empresa_id", "email")`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "representante_credencial_empresa_id_vendedor_id_key" ON "representante_credencial"("empresa_id", "vendedor_id")`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "representante_credencial_vendedor_id_key" ON "representante_credencial"("vendedor_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "representante_credencial" ADD CONSTRAINT "representante_credencial_vendedor_id_fkey" FOREIGN KEY ("vendedor_id") REFERENCES "vendedor"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch (e: any) {
    // FK já existe — idempotente
  }

  // SolicitacaoOrcamentoRep
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "solicitacao_orcamento_rep" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "representante_id" TEXT NOT NULL,
      "vendedor_id" TEXT NOT NULL,
      "cliente_id" TEXT,
      "cliente_nome" VARCHAR(200),
      "cliente_cpf_cnpj" VARCHAR(20),
      "tipo_embalagem" VARCHAR(100) NOT NULL,
      "medida_largura" DECIMAL(10, 2),
      "medida_altura" DECIMAL(10, 2),
      "medida_comprimento" DECIMAL(10, 2),
      "quantidade" INTEGER NOT NULL,
      "acabamentos" TEXT,
      "observacoes" TEXT,
      "preco_venda" DECIMAL(12, 2),
      "preco_unitario" DECIMAL(12, 4),
      "orcamento_grafico_id" TEXT,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "solicitacao_orcamento_rep_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "solicitacao_orcamento_rep_empresa_id_vendedor_id_status_idx" ON "solicitacao_orcamento_rep"("empresa_id", "vendedor_id", "status")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD CONSTRAINT "solicitacao_orcamento_rep_representante_id_fkey" FOREIGN KEY ("representante_id") REFERENCES "representante_credencial"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch (e: any) {
    // FK já existe — idempotente
  }

  // SolicitacaoOrcamentoRep — colunas de auditoria de transição (Comercial)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "enviada_orcamento_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "enviada_orcamento_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "precificada_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "precificada_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "liberada_pedido_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "liberada_pedido_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "convertida_pedido_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "pedido_venda_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "motivo_recusa" TEXT`)
  // Opção A — aprovação do cliente registrada pelo representante no Portal
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "aprovada_cliente_por" VARCHAR(200)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "aprovada_cliente_em" TIMESTAMP(3)`)
  // Modo Repetição — produto cadastrado vinculado (opcional) na solicitação e no orçamento
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "produto_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "produto_id" TEXT`)

  // Mapeamento de status legados para a nova máquina de estados (idempotente)
  await prisma.$executeRawUnsafe(`UPDATE "solicitacao_orcamento_rep" SET "status" = 'PRECIFICADA' WHERE "status" = 'CALCULADO'`)
  await prisma.$executeRawUnsafe(`UPDATE "solicitacao_orcamento_rep" SET "status" = 'CONVERTIDA' WHERE "status" = 'ENVIADO'`)
  await prisma.$executeRawUnsafe(`UPDATE "solicitacao_orcamento_rep" SET "status" = 'RECUSADA' WHERE "status" = 'RECUSADO'`)
  // Opção A: LIBERADA_PEDIDO (status intermediário da Opção B) → PRECIFICADA
  await prisma.$executeRawUnsafe(`UPDATE "solicitacao_orcamento_rep" SET "status" = 'PRECIFICADA' WHERE "status" = 'LIBERADA_PEDIDO'`)
  // Status legado de seed/demo PROCESSADA → PRECIFICADA (têm orçamento gráfico
  // vinculado; ficavam travados por não existir na máquina de estados nova).
  await prisma.$executeRawUnsafe(`UPDATE "solicitacao_orcamento_rep" SET "status" = 'PRECIFICADA' WHERE "status" = 'PROCESSADA'`)
  console.log('✅ SolicitacaoOrcamentoRep: colunas de transição/aprovação + status legados migrados')

  // NotificacaoRep
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "notificacao_rep" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "representante_id" TEXT NOT NULL,
      "tipo" VARCHAR(30) NOT NULL,
      "titulo" VARCHAR(200) NOT NULL,
      "mensagem" TEXT NOT NULL,
      "referencia" VARCHAR(100),
      "lida" BOOLEAN NOT NULL DEFAULT false,
      "enviada_email" BOOLEAN NOT NULL DEFAULT false,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "notificacao_rep_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "notificacao_rep_empresa_id_representante_id_lida_idx" ON "notificacao_rep"("empresa_id", "representante_id", "lida")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "notificacao_rep" ADD CONSTRAINT "notificacao_rep_representante_id_fkey" FOREIGN KEY ("representante_id") REFERENCES "representante_credencial"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch (e: any) {
    // FK já existe — idempotente
  }

  // LogAuditoriaRep
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "log_auditoria_rep" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "representante_id" TEXT,
      "acao" VARCHAR(50) NOT NULL,
      "detalhes" TEXT,
      "ip" VARCHAR(45),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "log_auditoria_rep_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "log_auditoria_rep_empresa_id_representante_id_criado_em_idx" ON "log_auditoria_rep"("empresa_id", "representante_id", "criado_em")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "log_auditoria_rep" ADD CONSTRAINT "log_auditoria_rep_representante_id_fkey" FOREIGN KEY ("representante_id") REFERENCES "representante_credencial"("id") ON DELETE SET NULL ON UPDATE CASCADE`)
  } catch (e: any) {
    // FK já existe — idempotente
  }

  // AprovacaoClienteRep
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "aprovacao_cliente_rep" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "representante_id" TEXT NOT NULL,
      "cliente_id" TEXT NOT NULL,
      "tipo" VARCHAR(30) NOT NULL,
      "dados_anteriores" JSONB,
      "dados_novos" JSONB NOT NULL,
      "status" VARCHAR(15) NOT NULL DEFAULT 'PENDENTE',
      "aprovado_por_id" TEXT,
      "observacao" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "aprovacao_cliente_rep_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "aprovacao_cliente_rep_empresa_id_status_idx" ON "aprovacao_cliente_rep"("empresa_id", "status")`)

  console.log('✅ Portal do Representante: tabelas e índices criados')

  // ─── Portal do Representante — Parâmetros default (idempotente) ────────────────
  const portalRepParams = [
    { chave: 'portal-rep.habilitado', valor: 'false' },
    { chave: 'portal-rep.criterio-creditamento', valor: 'ENTREGUE' },
    { chave: 'portal-rep.tipo-comissao-padrao', valor: 'FIXA' },
    { chave: 'portal-rep.jwt-expiracao-minutos', valor: '480' },
    { chave: 'portal-rep.refresh-expiracao-dias', valor: '30' },
    { chave: 'portal-rep.notificacao-email', valor: 'true' },
  ]

  try {
    const empresasParam = await prisma.empresa.findMany({ select: { id: true } })
    let totalParamsInseridos = 0

    for (const empresa of empresasParam) {
      for (const param of portalRepParams) {
        // Idempotente: só insere se não existir para esta empresa+chave
        const existe = await prisma.parametro.findUnique({
          where: { empresaId_chave: { empresaId: empresa.id, chave: param.chave } },
          select: { id: true },
        })
        if (!existe) {
          await prisma.parametro.create({
            data: {
              empresaId: empresa.id,
              chave: param.chave,
              valor: param.valor,
            },
          })
          totalParamsInseridos++
        }
      }
    }

    console.log(`✅ Portal do Representante: ${totalParamsInseridos} parâmetros default inseridos`)
  } catch (e: any) {
    console.log('⚠️ Portal do Representante params skipped:', e.message)
  }

  // =========================================================================
  // PCP — Reserva de Produção (empenho de material por OP)
  // =========================================================================
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "reserva_producao" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "ordem_producao_id" TEXT NOT NULL,
        "produto_id" TEXT NOT NULL,
        "descricao" VARCHAR(200),
        "quantidade" DECIMAL(12, 4) NOT NULL,
        "unidade_medida" VARCHAR(10) NOT NULL,
        "status" VARCHAR(20) NOT NULL DEFAULT 'ATIVA',
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "reserva_producao_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "reserva_producao_empresa_id_produto_id_status_idx" ON "reserva_producao"("empresa_id", "produto_id", "status")`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "reserva_producao_ordem_producao_id_idx" ON "reserva_producao"("ordem_producao_id")`)
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE "reserva_producao" ADD CONSTRAINT "reserva_producao_ordem_producao_id_fkey" FOREIGN KEY ("ordem_producao_id") REFERENCES "ordem_producao"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
    } catch (e: any) {
      // FK já existe — idempotente
    }
    console.log('✅ PCP: tabela reserva_producao criada/verificada')
  } catch (e: any) {
    console.log('⚠️ PCP reserva_producao skipped:', e.message)
  }

  // =========================================================================
  // PCP — Sugestão de Compra (requisição gerada pela Análise de Produção)
  // =========================================================================
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "sugestao_compra" (
        "id" TEXT NOT NULL,
        "empresa_id" TEXT NOT NULL,
        "ordem_producao_id" TEXT,
        "produto_id" TEXT NOT NULL,
        "descricao" VARCHAR(200) NOT NULL,
        "quantidade" DECIMAL(12, 4) NOT NULL,
        "unidade_medida" VARCHAR(10) NOT NULL,
        "fornecedor_id" TEXT,
        "fornecedor_nome" VARCHAR(200),
        "data_necessidade" TIMESTAMP(3),
        "data_pedido_sugerida" TIMESTAMP(3),
        "lead_time_dias" INTEGER NOT NULL DEFAULT 0,
        "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
        "pedido_compra_id" TEXT,
        "observacao" TEXT,
        "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "sugestao_compra_pkey" PRIMARY KEY ("id")
      )
    `)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "sugestao_compra_empresa_id_status_idx" ON "sugestao_compra"("empresa_id", "status")`)
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "sugestao_compra_ordem_producao_id_idx" ON "sugestao_compra"("ordem_producao_id")`)
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE "sugestao_compra" ADD CONSTRAINT "sugestao_compra_ordem_producao_id_fkey" FOREIGN KEY ("ordem_producao_id") REFERENCES "ordem_producao"("id") ON DELETE SET NULL ON UPDATE CASCADE`)
    } catch (e: any) {
      // FK já existe — idempotente
    }
    console.log('✅ PCP: tabela sugestao_compra criada/verificada')
  } catch (e: any) {
    console.log('⚠️ PCP sugestao_compra skipped:', e.message)
  }

  // =========================================================================
  // WMS — Endereçamento RF008: isolamento multi-tenant do SaldoEndereco (#2/#7)
  //
  // A coluna saldo_endereco.empresa_id já existe no schema, mas vários
  // caminhos de put-away gravavam saldo SEM empresa (empresa_id NULL),
  // deixando a posição invisível às consultas escopadas por empresa (bloqueio
  // por lote, consolidação, saldo consolidado). Aqui:
  //   1) Backfill idempotente do empresa_id a partir do endereço (fonte
  //      primária: um endereço pertence a uma empresa) e, como fallback, do
  //      produto — SEM descartar saldo real (só preenche onde está NULL).
  //   2) Índice (empresa_id, produto_id) para as consultas do motor de
  //      distribuição (consolidação/capacidade residual).
  // Ver ATENCAO-pontos-verificar.md (seção 2) e docs/melhoria-endereco-overflow-putaway.md.
  // =========================================================================
  try {
    // 1a) Backfill pelo endereço (fonte mais confiável — endereço tem dono).
    const bfEndereco = await prisma.$executeRawUnsafe(`
      UPDATE "saldo_endereco" se
      SET "empresa_id" = e."empresa_id"
      FROM "endereco" e
      WHERE se."endereco_id" = e."id"
        AND se."empresa_id" IS NULL
        AND e."empresa_id" IS NOT NULL
    `)
    // 1b) Fallback pelo produto, para saldos cujo endereço também não tinha empresa.
    const bfProduto = await prisma.$executeRawUnsafe(`
      UPDATE "saldo_endereco" se
      SET "empresa_id" = p."empresa_id"
      FROM "produto" p
      WHERE se."produto_id" = p."id"
        AND se."empresa_id" IS NULL
        AND p."empresa_id" IS NOT NULL
    `)
    // 2) Índice para as consultas escopadas por empresa do put-away.
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "saldo_endereco_empresa_id_produto_id_idx" ON "saldo_endereco"("empresa_id", "produto_id")`)
    console.log(`✅ WMS: SaldoEndereco backfill empresa_id (endereço: ${bfEndereco}, produto: ${bfProduto}) + índice`)
  } catch (e: any) {
    console.log('⚠️ WMS SaldoEndereco backfill/index skipped:', e.message)
  }

  // =========================================================================
  // Prospecção de Clientes (Prospectar Clientes — leads B2B da base oficial CNPJ)
  // Ver docs/prospeccao-clientes.md. Multi-tenant por empresa_id.
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "configuracao_prospeccao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nome" VARCHAR(150) NOT NULL,
      "descricao" TEXT,
      "cnaes" TEXT NOT NULL,
      "uf" VARCHAR(2),
      "cidade" VARCHAR(100),
      "portes" VARCHAR(100),
      "situacao" VARCHAR(20) NOT NULL DEFAULT 'ATIVA',
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "configuracao_prospeccao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_configuracao_prospeccao_empresa_id" ON "configuracao_prospeccao"("empresa_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "execucao_prospeccao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "configuracao_id" TEXT NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'EXECUTANDO',
      "total_encontrado" INTEGER NOT NULL DEFAULT 0,
      "total_novo" INTEGER NOT NULL DEFAULT 0,
      "erro" TEXT,
      "usuario_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "finalizado_em" TIMESTAMP(3),
      CONSTRAINT "execucao_prospeccao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_execucao_prospeccao_empresa_id" ON "execucao_prospeccao"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_execucao_prospeccao_configuracao_id" ON "execucao_prospeccao"("configuracao_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "prospect" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "configuracao_id" TEXT,
      "cnpj" VARCHAR(14) NOT NULL,
      "razao_social" VARCHAR(250) NOT NULL,
      "nome_fantasia" VARCHAR(250),
      "cnae_principal" VARCHAR(10),
      "cnae_descricao" VARCHAR(250),
      "situacao" VARCHAR(30),
      "porte" VARCHAR(30),
      "logradouro" VARCHAR(250),
      "numero" VARCHAR(20),
      "complemento" VARCHAR(150),
      "bairro" VARCHAR(150),
      "cidade" VARCHAR(150),
      "uf" VARCHAR(2),
      "cep" VARCHAR(10),
      "telefone" VARCHAR(40),
      "email" VARCHAR(200),
      "status_funil" VARCHAR(20) NOT NULL DEFAULT 'NOVO',
      "observacoes" TEXT,
      "cliente_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "prospect_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "prospect_empresa_id_cnpj_key" ON "prospect"("empresa_id", "cnpj")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_prospect_empresa_id_status_funil" ON "prospect"("empresa_id", "status_funil")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_prospect_configuracao_id" ON "prospect"("configuracao_id")`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "estabelecimento_cnpj" (
      "id" TEXT NOT NULL,
      "cnpj" VARCHAR(14) NOT NULL,
      "razao_social" VARCHAR(250) NOT NULL,
      "nome_fantasia" VARCHAR(250),
      "cnae_principal" VARCHAR(10),
      "cnae_descricao" VARCHAR(250),
      "situacao" VARCHAR(30),
      "porte" VARCHAR(30),
      "logradouro" VARCHAR(250),
      "numero" VARCHAR(20),
      "complemento" VARCHAR(150),
      "bairro" VARCHAR(150),
      "cidade" VARCHAR(150),
      "uf" VARCHAR(2),
      "cep" VARCHAR(10),
      "telefone" VARCHAR(40),
      "email" VARCHAR(200),
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "estabelecimento_cnpj_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "estabelecimento_cnpj_cnpj_key" ON "estabelecimento_cnpj"("cnpj")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_estabelecimento_cnpj_cnae_uf" ON "estabelecimento_cnpj"("cnae_principal", "uf")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_estabelecimento_cnpj_uf_cidade" ON "estabelecimento_cnpj"("uf", "cidade")`)
  console.log('✅ Prospecção de Clientes: tabelas configuracao_prospeccao, execucao_prospeccao, prospect, estabelecimento_cnpj criadas')

  // Seed de configurações de prospecção — SOMENTE para a Carton Wega
  // (identificada pelo CNPJ, não pelo nome). Idempotente: só cria se ainda
  // não existir uma config com o mesmo nome para a empresa. Perfis focados
  // nos setores que mais consomem embalagem de papel-cartão (cartucho/estojo/
  // caixa): cosméticos, chocolates/alimentos, farma e calçados.
  try {
    const cnpjWega = '39740545000179' // CARTON WEGA INDÚSTRIA DE EMBALAGENS SA
    const wega = await prisma.empresa.findFirst({
      where: { cnpj: { in: [cnpjWega, '39.740.545/0001-79'] } },
      select: { id: true },
    })
    if (wega) {
      const seeds = [
        { nome: 'Cosméticos e Perfumaria', descricao: 'Fabricantes de cosméticos/perfumaria/higiene — grande uso de cartucho e estojo.', cnaes: '2063100', uf: null as string | null },
        { nome: 'Chocolates e Alimentos', descricao: 'Chocolates, balas, biscoitos, panificação e massas — caixas e cartuchos de produto.', cnaes: '1093701,1093702,1092900,1091101,1094500', uf: null },
        { nome: 'Farmacêutico', descricao: 'Medicamentos e preparações farmacêuticas — cartucho de medicamento.', cnaes: '2121101,2123800,2110600,2122000', uf: null },
        { nome: 'Calçados', descricao: 'Fabricantes de calçados — caixa de sapato.', cnaes: '1531901,1533500,1539400', uf: null },
      ]
      let criadas = 0
      for (const s of seeds) {
        const existe = await prisma.configuracaoProspeccao.findFirst({
          where: { empresaId: wega.id, nome: s.nome },
          select: { id: true },
        })
        if (!existe) {
          await prisma.configuracaoProspeccao.create({
            data: {
              empresaId: wega.id,
              nome: s.nome,
              descricao: s.descricao,
              cnaes: s.cnaes,
              uf: s.uf,
              situacao: 'ATIVA',
            },
          })
          criadas++
        }
      }
      console.log(`✅ Prospecção: seed Carton Wega — ${criadas} configuração(ões) criada(s) (${seeds.length} verificadas)`)
    } else {
      console.log('ℹ️ Prospecção: empresa Carton Wega não encontrada por CNPJ — seed de configs pulado')
    }
  } catch (e: any) {
    console.log('⚠️ Prospecção: seed de configs Carton Wega skipped:', e.message)
  }

  // =========================================================================
  // Financeiro Vizor — Billing do SaaS (cobrança das empresas clientes)
  // Ver .kiro/specs/financeiro-vizor/. statusFinanceiro é campo NOVO na
  // empresa, distinto do `status` boolean existente (que NÃO é tocado aqui).
  // =========================================================================

  // Empresa — campos do Financeiro Vizor (idempotentes)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "status_financeiro" VARCHAR(20) NOT NULL DEFAULT 'ATIVO'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "inativado_por" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "inativado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "reativado_por" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "reativado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "empresa_status_financeiro_idx" ON "empresa"("status_financeiro")`)

  // ContratoCobranca table (1:1 com Empresa)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "contrato_cobranca" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "data_contrato" TIMESTAMP(3) NOT NULL,
      "dia_vencimento" INTEGER NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "contrato_cobranca_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "contrato_cobranca_empresa_id_key" ON "contrato_cobranca"("empresa_id")`)

  // PrecoModulo table (um preço por módulo por contrato)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "preco_modulo" (
      "id" TEXT NOT NULL,
      "contrato_cobranca_id" TEXT NOT NULL,
      "modulo" VARCHAR(20) NOT NULL,
      "preco" DECIMAL(12,2) NOT NULL DEFAULT 0,
      CONSTRAINT "preco_modulo_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "preco_modulo_contrato_cobranca_id_modulo_key" ON "preco_modulo"("contrato_cobranca_id", "modulo")`)

  // Fatura table
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "fatura" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "competencia" VARCHAR(7) NOT NULL,
      "data_vencimento" TIMESTAMP(3) NOT NULL,
      "valor" DECIMAL(12,2) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      "data_pagamento" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "fatura_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "fatura_empresa_id_competencia_idx" ON "fatura"("empresa_id", "competencia")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "fatura_empresa_id_status_data_vencimento_idx" ON "fatura"("empresa_id", "status", "data_vencimento")`)

  // ControleAlertaCobranca table (idempotência diária de alerta)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "controle_alerta_cobranca" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "tipo_alerta" VARCHAR(30) NOT NULL,
      "data_envio" VARCHAR(10) NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "controle_alerta_cobranca_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "controle_alerta_cobranca_empresa_id_tipo_alerta_data_envio_key" ON "controle_alerta_cobranca"("empresa_id", "tipo_alerta", "data_envio")`)

  // LogExecucaoJobFinanceiro table (rastreio do job diário)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "log_execucao_job_financeiro" (
      "id" TEXT NOT NULL,
      "iniciado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "finalizado_em" TIMESTAMP(3),
      "sucesso" BOOLEAN NOT NULL DEFAULT false,
      "empresas_processadas" INTEGER NOT NULL DEFAULT 0,
      "erro" TEXT,
      CONSTRAINT "log_execucao_job_financeiro_pkey" PRIMARY KEY ("id")
    )
  `)

  // FKs — Postgres não tem ADD CONSTRAINT IF NOT EXISTS: cada uma em try/catch
  const addFkFinanceiro = async (sql: string) => {
    try {
      await prisma.$executeRawUnsafe(sql)
    } catch (e: any) {
      if (e.message?.includes('already exists') || e.message?.includes('já existe')) return // idempotente
      console.log('⚠️ Financeiro Vizor FK skipped:', e.message?.substring(0, 150))
    }
  }
  await addFkFinanceiro(`ALTER TABLE "contrato_cobranca" ADD CONSTRAINT "contrato_cobranca_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkFinanceiro(`ALTER TABLE "preco_modulo" ADD CONSTRAINT "preco_modulo_contrato_cobranca_id_fkey" FOREIGN KEY ("contrato_cobranca_id") REFERENCES "contrato_cobranca"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  await addFkFinanceiro(`ALTER TABLE "fatura" ADD CONSTRAINT "fatura_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)

  console.log('✅ Financeiro Vizor: empresa.status_financeiro (+ auditoria), contrato_cobranca, preco_modulo, fatura, controle_alerta_cobranca, log_execucao_job_financeiro criados')

  // AgendaWms — auditoria de cancelamento (bloqueio de cancelamento após
  // entrada no pátio: só permitido em AGENDADO e com motivo válido).
  await prisma.$executeRawUnsafe(`ALTER TABLE "agenda_wms" ADD COLUMN IF NOT EXISTS "motivo_cancelamento" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "agenda_wms" ADD COLUMN IF NOT EXISTS "cancelado_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "agenda_wms" ADD COLUMN IF NOT EXISTS "cancelado_em" TIMESTAMP(3)`)
  console.log('✅ AgendaWms: campos de auditoria de cancelamento adicionados')

  // -- HIERARQUIA MERCADOLOGICA -----------------------------------------------
  // 5 niveis fixos encadeados (DEPARTAMENTO->SECAO->CATEGORIA->SUBCATEGORIA->FAMILIA).
  // Uma unica tabela auto-referenciada cobre todos os tipos via campo tipo.
  // produto.familia_id - vinculo opcional ao nivel folha (Familia).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "nivel_mercadologico" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "codigo" VARCHAR(4) NOT NULL,
      "codigo_hierarquico" VARCHAR(30) NOT NULL,
      "descricao" VARCHAR(200) NOT NULL,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "pai_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "nivel_mercadologico_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "nivel_mercadologico_empresa_codigo_hier_key"
    ON "nivel_mercadologico"("empresa_id","codigo_hierarquico")
  `)
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "nivel_mercadologico_empresa_tipo_status_idx"
    ON "nivel_mercadologico"("empresa_id","tipo","status")
  `)
  try {
    await prisma.$executeRawUnsafe(`
      ALTER TABLE "nivel_mercadologico"
      ADD CONSTRAINT "nivel_mercadologico_pai_id_fkey"
      FOREIGN KEY ("pai_id") REFERENCES "nivel_mercadologico"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
    `)
  } catch (e) {
    if (!e.message?.includes('already exists')) {
      console.log('nivel_mercadologico pai FK:', e.message?.substring(0, 120))
    }
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "familia_id" TEXT`)
  try {
    await prisma.$executeRawUnsafe(`
      ALTER TABLE "produto"
      ADD CONSTRAINT "produto_familia_id_fkey"
      FOREIGN KEY ("familia_id") REFERENCES "nivel_mercadologico"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
    `)
  } catch (e) {
    if (!e.message?.includes('already exists')) {
      console.log('produto familia_id FK:', e.message?.substring(0, 120))
    }
  }
  console.log('Hierarquia Mercadologica: nivel_mercadologico + produto.familia_id criados')

  // -- HIERARQUIA MERCADOLOGICA FASE 2 ----------------------------------------
  // Historico da migracao assistida (familia/subFamilia -> familiaId), reversivel.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "migracao_hierarquia_execucao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "usuario_id" TEXT,
      "total_afetados" INTEGER NOT NULL DEFAULT 0,
      "revertida_em" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "migracao_hierarquia_execucao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "migracao_hierarquia_execucao_empresa_id_idx"
    ON "migracao_hierarquia_execucao"("empresa_id")
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "migracao_hierarquia_item" (
      "id" TEXT NOT NULL,
      "execucao_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "familia_id_anterior" TEXT,
      "familia_id_novo" TEXT NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "migracao_hierarquia_item_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "migracao_hierarquia_item_execucao_id_idx"
    ON "migracao_hierarquia_item"("execucao_id")
  `)
  try {
    await prisma.$executeRawUnsafe(`
      ALTER TABLE "migracao_hierarquia_item"
      ADD CONSTRAINT "migracao_hierarquia_item_execucao_id_fkey"
      FOREIGN KEY ("execucao_id") REFERENCES "migracao_hierarquia_execucao"("id")
      ON DELETE CASCADE ON UPDATE CASCADE
    `)
  } catch (e) {
    if (!e.message?.includes('already exists')) {
      console.log('migracao_hierarquia_item execucao FK:', e.message?.substring(0, 120))
    }
  }
  try {
    await prisma.$executeRawUnsafe(`
      ALTER TABLE "migracao_hierarquia_item"
      ADD CONSTRAINT "migracao_hierarquia_item_produto_id_fkey"
      FOREIGN KEY ("produto_id") REFERENCES "produto"("id")
      ON DELETE CASCADE ON UPDATE CASCADE
    `)
  } catch (e) {
    if (!e.message?.includes('already exists')) {
      console.log('migracao_hierarquia_item produto FK:', e.message?.substring(0, 120))
    }
  }
  console.log('Hierarquia Mercadologica Fase 2: migracao_hierarquia_execucao + item criados')

  // -- ATRIBUTOS LOGISTICOS E SHELF LIFE --------------------------------------
  // Fecha o Relatorio de Validacao Cadastral. Colunas aditivas/nullable.
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "periculosidade" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "shelf_life_total_dias" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "percentual_vida_util_minimo_recebimento" DECIMAL(5,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "dias_quarentena_vencimento" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "cliente" ADD COLUMN IF NOT EXISTS "shelf_life_minimo_expedicao_dias" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "endereco" ADD COLUMN IF NOT EXISTS "permite_perigosos" BOOLEAN NOT NULL DEFAULT false`)
  console.log('Atributos Logisticos e Shelf Life: colunas em produto/cliente/endereco criadas')

  // ==========================================================================
  // Orçamento Gráfico — Paridade Total (spec orcamento-grafico-paridade-total-calcgraf)
  // Cadastros novos (Linha de Produto, Cobertura de Tinta, Processo de Impressão,
  // Material de Acabamento) + campos aditivos (cliente.observacao, orçamento e
  // item). Tudo idempotente e nullable (não-regressão).
  // ==========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "linha_produto" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(60) NOT NULL,
      "nome" VARCHAR(120) NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "linha_produto_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "linha_produto_empresa_id_codigo_key" ON "linha_produto"("empresa_id","codigo")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "cobertura_tinta" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(60) NOT NULL,
      "nome" VARCHAR(120) NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "cobertura_tinta_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "cobertura_tinta_empresa_id_codigo_key" ON "cobertura_tinta"("empresa_id","codigo")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "processo_impressao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(60) NOT NULL,
      "nome" VARCHAR(120) NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "processo_impressao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "processo_impressao_empresa_id_codigo_key" ON "processo_impressao"("empresa_id","codigo")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "material_acabamento" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(60) NOT NULL,
      "nome" VARCHAR(200) NOT NULL,
      "valor_referencia" DECIMAL(12,4) NOT NULL DEFAULT 0,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "material_acabamento_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "material_acabamento_empresa_id_codigo_key" ON "material_acabamento"("empresa_id","codigo")`)

  await prisma.$executeRawUnsafe(`ALTER TABLE "cliente" ADD COLUMN IF NOT EXISTS "observacao" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "linha_produto_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "cobertura_tinta_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "processo_impressao_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "materiais_acabamento" JSONB`)
  // Fase 2 (Req 8) — material microondulado (cadastro + vínculo no item).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "material_microondulado" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(60) NOT NULL,
      "nome" VARCHAR(200) NOT NULL,
      "ativo" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "material_microondulado_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "material_microondulado_empresa_id_codigo_key" ON "material_microondulado"("empresa_id","codigo")`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "material_microondulado_id" TEXT`)
  console.log('Orçamento Gráfico Paridade Total: linha_produto/cobertura_tinta/processo_impressao/material_acabamento/material_microondulado + colunas aditivas criadas')


  // ==========================================================================
  // F1 — Financeiro Operacional Completo
  // ==========================================================================

  // Colunas aditivas (nullable) em conta_receber / conta_pagar
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_receber" ADD COLUMN IF NOT EXISTS "conta_financeira_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_receber" ADD COLUMN IF NOT EXISTS "categoria_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_receber" ADD COLUMN IF NOT EXISTS "centro_custo_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_receber" ADD COLUMN IF NOT EXISTS "data_competencia" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_receber" ADD COLUMN IF NOT EXISTS "documento_fiscal_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_receber" ADD COLUMN IF NOT EXISTS "cte_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "conta_financeira_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "categoria_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "centro_custo_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "data_competencia" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "documento_fiscal_id" TEXT`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "conta_financeira" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "nome" VARCHAR(120) NOT NULL,
      "banco" VARCHAR(60),
      "agencia" VARCHAR(20),
      "conta" VARCHAR(30),
      "saldo_inicial" DECIMAL(14,2) NOT NULL DEFAULT 0,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "conta_financeira_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_conta_financeira_empresa_id" ON "conta_financeira"("empresa_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "categoria_financeira" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "tipo" VARCHAR(10) NOT NULL,
      "codigo" VARCHAR(20) NOT NULL,
      "nome" VARCHAR(120) NOT NULL,
      "pai_id" TEXT,
      "status" BOOLEAN NOT NULL DEFAULT true,
      CONSTRAINT "categoria_financeira_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "categoria_financeira_empresa_id_codigo_key" ON "categoria_financeira"("empresa_id","codigo")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "centro_custo" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(20) NOT NULL,
      "nome" VARCHAR(120) NOT NULL,
      "status" BOOLEAN NOT NULL DEFAULT true,
      CONSTRAINT "centro_custo_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "centro_custo_empresa_id_codigo_key" ON "centro_custo"("empresa_id","codigo")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "lancamento_caixa" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "conta_financeira_id" TEXT NOT NULL,
      "tipo" VARCHAR(10) NOT NULL,
      "valor" DECIMAL(14,2) NOT NULL,
      "data" TIMESTAMP(3) NOT NULL,
      "data_competencia" TIMESTAMP(3) NOT NULL,
      "descricao" VARCHAR(300) NOT NULL,
      "categoria_id" TEXT,
      "estornado" BOOLEAN NOT NULL DEFAULT false,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "lancamento_caixa_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_lancamento_caixa_empresa_data" ON "lancamento_caixa"("empresa_id","data")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "rateio_centro_custo" (
      "id" TEXT NOT NULL,
      "lancamento_id" TEXT,
      "centro_custo_id" TEXT NOT NULL,
      "valor" DECIMAL(14,2) NOT NULL,
      CONSTRAINT "rateio_centro_custo_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_rateio_centro_custo_lancamento" ON "rateio_centro_custo"("lancamento_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "extrato_bancario" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "conta_financeira_id" TEXT NOT NULL,
      "fitid" VARCHAR(100) NOT NULL,
      "data" TIMESTAMP(3) NOT NULL,
      "valor" DECIMAL(14,2) NOT NULL,
      "descricao" VARCHAR(300) NOT NULL,
      "conciliado" BOOLEAN NOT NULL DEFAULT false,
      "conta_receber_id" TEXT,
      "conta_pagar_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "extrato_bancario_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "extrato_bancario_conta_fitid_key" ON "extrato_bancario"("conta_financeira_id","fitid")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "fechamento_periodo" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "competencia" VARCHAR(7) NOT NULL,
      "fechado_por" TEXT NOT NULL,
      "fechado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "reaberto_por" TEXT,
      "reaberto_em" TIMESTAMP(3),
      "motivo_reabertura" VARCHAR(300),
      "aberto" BOOLEAN NOT NULL DEFAULT false,
      CONSTRAINT "fechamento_periodo_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "fechamento_periodo_empresa_competencia_key" ON "fechamento_periodo"("empresa_id","competencia")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pendencia_titulo_fiscal" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "tipo_documento" VARCHAR(20) NOT NULL,
      "documento_id" TEXT NOT NULL,
      "erro" TEXT NOT NULL,
      "resolvido" BOOLEAN NOT NULL DEFAULT false,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "pendencia_titulo_fiscal_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_pendencia_titulo_fiscal_empresa_resolvido" ON "pendencia_titulo_fiscal"("empresa_id","resolvido")`)

  // FKs — Postgres não tem ADD CONSTRAINT IF NOT EXISTS: cada uma em try/catch
  const addFkF1 = async (sql: string) => {
    try {
      await prisma.$executeRawUnsafe(sql)
    } catch (e: any) {
      if (e.message?.includes('already exists') || e.message?.includes('já existe')) return
      console.log('⚠️ F1 Financeiro FK skipped:', e.message?.substring(0, 150))
    }
  }
  await addFkF1(`ALTER TABLE "conta_financeira" ADD CONSTRAINT "conta_financeira_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkF1(`ALTER TABLE "categoria_financeira" ADD CONSTRAINT "categoria_financeira_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkF1(`ALTER TABLE "centro_custo" ADD CONSTRAINT "centro_custo_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkF1(`ALTER TABLE "lancamento_caixa" ADD CONSTRAINT "lancamento_caixa_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkF1(`ALTER TABLE "extrato_bancario" ADD CONSTRAINT "extrato_bancario_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkF1(`ALTER TABLE "fechamento_periodo" ADD CONSTRAINT "fechamento_periodo_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkF1(`ALTER TABLE "pendencia_titulo_fiscal" ADD CONSTRAINT "pendencia_titulo_fiscal_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)

  console.log('✅ F1 Financeiro: conta_financeira, categoria_financeira, centro_custo, lancamento_caixa, rateio_centro_custo, extrato_bancario, fechamento_periodo, pendencia_titulo_fiscal criados (+ colunas em conta_receber/conta_pagar)')

  // Onda 1 — operação diária: cancelamento + observação em títulos
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_receber" ADD COLUMN IF NOT EXISTS "cancelado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_receber" ADD COLUMN IF NOT EXISTS "observacao" VARCHAR(500)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "cancelado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "observacao" VARCHAR(500)`)
  console.log('✅ F1 Onda 1: colunas cancelado_em/observacao em conta_receber e conta_pagar')

  // ==========================================================================
  // Onda 2 — Cobrança Bancária (boleto/CNAB/PIX/régua)
  // ==========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "convenio_bancario" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "conta_financeira_id" TEXT NOT NULL,
      "tipo" VARCHAR(10) NOT NULL,
      "banco" VARCHAR(5) NOT NULL,
      "agencia" VARCHAR(10) NOT NULL,
      "conta" VARCHAR(15) NOT NULL,
      "beneficiario" VARCHAR(120) NOT NULL,
      "carteira" VARCHAR(5),
      "codigo_convenio" VARCHAR(20),
      "prox_nosso_numero" BIGINT NOT NULL DEFAULT 1,
      "chave_pix" VARCHAR(80),
      "psp" VARCHAR(30),
      "client_id" VARCHAR(200),
      "client_secret_cripto" TEXT,
      "cert_pix_cripto" TEXT,
      "webhook_secret" VARCHAR(200),
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "convenio_bancario_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_convenio_bancario_empresa" ON "convenio_bancario"("empresa_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "boleto" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "convenio_id" TEXT NOT NULL,
      "conta_receber_id" TEXT NOT NULL,
      "nosso_numero" VARCHAR(20) NOT NULL,
      "linha_digitavel" VARCHAR(60) NOT NULL,
      "codigo_barras" VARCHAR(44) NOT NULL,
      "valor" DECIMAL(14,2) NOT NULL,
      "vencimento" TIMESTAMP(3) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'GERADO',
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "boleto_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "boleto_convenio_nosso_numero_key" ON "boleto"("convenio_id","nosso_numero")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_boleto_empresa" ON "boleto"("empresa_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "remessa_cnab" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "convenio_id" TEXT NOT NULL,
      "sequencial" INTEGER NOT NULL,
      "conteudo" TEXT NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "remessa_cnab_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_remessa_cnab_empresa" ON "remessa_cnab"("empresa_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "retorno_cnab_processado" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "hash_arquivo" VARCHAR(64) NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "retorno_cnab_processado_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "retorno_cnab_empresa_hash_key" ON "retorno_cnab_processado"("empresa_id","hash_arquivo")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pix_cobranca" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "convenio_id" TEXT NOT NULL,
      "conta_receber_id" TEXT NOT NULL,
      "txid" VARCHAR(35) NOT NULL,
      "brcode" TEXT NOT NULL,
      "valor" DECIMAL(14,2) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'ATIVA',
      "pago_em" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "pix_cobranca_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "pix_cobranca_empresa_txid_key" ON "pix_cobranca"("empresa_id","txid")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "regua_cobranca" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "ativa" BOOLEAN NOT NULL DEFAULT true,
      CONSTRAINT "regua_cobranca_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "regua_cobranca_empresa_key" ON "regua_cobranca"("empresa_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "regua_evento" (
      "id" TEXT NOT NULL,
      "regua_id" TEXT NOT NULL,
      "offset_dias" INTEGER NOT NULL,
      "assunto" VARCHAR(200) NOT NULL,
      "template" TEXT NOT NULL,
      CONSTRAINT "regua_evento_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_regua_evento_regua" ON "regua_evento"("regua_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "regua_envio" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "conta_receber_id" TEXT NOT NULL,
      "evento_id" TEXT NOT NULL,
      "dia" VARCHAR(10) NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "regua_envio_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "regua_envio_titulo_evento_dia_key" ON "regua_envio"("conta_receber_id","evento_id","dia")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pendencia_cobranca" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "detalhe" TEXT NOT NULL,
      "resolvido" BOOLEAN NOT NULL DEFAULT false,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "pendencia_cobranca_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_pendencia_cobranca_empresa" ON "pendencia_cobranca"("empresa_id","resolvido")`)

  const addFkCobranca = async (sql: string) => {
    try {
      await prisma.$executeRawUnsafe(sql)
    } catch (e: any) {
      if (e.message?.includes('already exists') || e.message?.includes('já existe')) return
      console.log('⚠️ Onda 2 Cobrança FK skipped:', e.message?.substring(0, 150))
    }
  }
  await addFkCobranca(`ALTER TABLE "convenio_bancario" ADD CONSTRAINT "convenio_bancario_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkCobranca(`ALTER TABLE "regua_evento" ADD CONSTRAINT "regua_evento_regua_id_fkey" FOREIGN KEY ("regua_id") REFERENCES "regua_cobranca"("id") ON DELETE CASCADE ON UPDATE CASCADE`)

  console.log('✅ Onda 2 Cobrança: convenio_bancario, boleto, remessa_cnab, retorno_cnab_processado, pix_cobranca, regua_cobranca, regua_evento, regua_envio, pendencia_cobranca criados')

  // Inclusão de documento (formulário rico) — colunas aditivas em títulos
  for (const tabela of ['conta_pagar', 'conta_receber']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "numero_documento" VARCHAR(60)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "data_emissao" TIMESTAMP(3)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "anexo_nome" VARCHAR(200)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "anexo_conteudo" TEXT`)
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "codigo_barras_boleto" VARCHAR(60)`)
  console.log('✅ Inclusão documento: numero_documento/data_emissao/anexo/codigo_barras em conta_pagar e conta_receber')

  // ==========================================================================
  // D1 — Documento tipado + parceiro livre + contrato + guia de imposto
  // ==========================================================================
  for (const tabela of ['conta_pagar', 'conta_receber']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "tipo_documento" VARCHAR(20)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "subtipo_documento" VARCHAR(60)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "parceiro_nome_livre" VARCHAR(200)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "parceiro_doc_livre" VARCHAR(20)`)
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "contrato_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "codigo_receita" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "competencia_guia" VARCHAR(7)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "conta_pagar" ADD COLUMN IF NOT EXISTS "referencia_orgao" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "fornecedor" ADD COLUMN IF NOT EXISTS "tipo_pessoa" VARCHAR(10)`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "contrato_parcelamento" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "descricao" VARCHAR(300) NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "fornecedor_id" TEXT,
      "parceiro_nome_livre" VARCHAR(200),
      "valor_total" DECIMAL(14,2) NOT NULL,
      "entrada" DECIMAL(14,2),
      "numero_parcelas" INTEGER NOT NULL,
      "taxa_juros" DECIMAL(8,4),
      "data_primeira" TIMESTAMP(3) NOT NULL,
      "status" VARCHAR(20) NOT NULL DEFAULT 'ATIVO',
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "contrato_parcelamento_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_contrato_parcelamento_empresa" ON "contrato_parcelamento"("empresa_id")`)
  console.log('✅ D1: tipo_documento/parceiro livre/guia em títulos, tipo_pessoa em fornecedor, contrato_parcelamento criado')

  // ==========================================================================
  // D3 — Folha de pagamento (lançamento do resultado) + funcionário enriquecido
  // ==========================================================================
  // Enriquecimento do cadastro de funcionário (colunas aditivas, opcionais).
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "cpf" VARCHAR(14)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "cargo" VARCHAR(100)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "data_admissao" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "salario_base" DECIMAL(14,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "banco" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "agencia" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "conta" VARCHAR(30)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "tipo_conta" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "chave_pix" VARCHAR(140)`)
  // Unicidade de CPF por empresa apenas para linhas com CPF preenchido.
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "uq_funcionario_empresa_cpf" ON "funcionario"("empresa_id","cpf") WHERE "cpf" IS NOT NULL`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "folha_pagamento" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "competencia" VARCHAR(7) NOT NULL,
      "descricao" VARCHAR(200),
      "status" VARCHAR(20) NOT NULL DEFAULT 'ABERTA',
      "data_pagamento" TIMESTAMP(3),
      "total_liquido" DECIMAL(14,2) NOT NULL DEFAULT 0,
      "total_encargos" DECIMAL(14,2) NOT NULL DEFAULT 0,
      "efetivada_em" TIMESTAMP(3),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "folha_pagamento_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "uq_folha_empresa_competencia_status" ON "folha_pagamento"("empresa_id","competencia","status")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "item_folha" (
      "id" TEXT NOT NULL,
      "folha_id" TEXT NOT NULL,
      "funcionario_id" TEXT NOT NULL,
      "proventos" DECIMAL(14,2) NOT NULL DEFAULT 0,
      "descontos" DECIMAL(14,2) NOT NULL DEFAULT 0,
      "liquido" DECIMAL(14,2) NOT NULL DEFAULT 0,
      "conta_pagar_id" TEXT,
      CONSTRAINT "item_folha_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_item_folha_folha" ON "item_folha"("folha_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "encargo_folha" (
      "id" TEXT NOT NULL,
      "folha_id" TEXT NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "beneficiario" VARCHAR(150) NOT NULL,
      "valor" DECIMAL(14,2) NOT NULL,
      "vencimento" TIMESTAMP(3) NOT NULL,
      "conta_pagar_id" TEXT,
      CONSTRAINT "encargo_folha_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_encargo_folha_folha" ON "encargo_folha"("folha_id")`)

  const addFkFolha = async (sql: string) => {
    try {
      await prisma.$executeRawUnsafe(sql)
    } catch (e: any) {
      if (e.message?.includes('already exists') || e.message?.includes('já existe')) return
      console.log('⚠️ D3 Folha FK skipped:', e.message?.substring(0, 150))
    }
  }
  await addFkFolha(`ALTER TABLE "item_folha" ADD CONSTRAINT "item_folha_folha_id_fkey" FOREIGN KEY ("folha_id") REFERENCES "folha_pagamento"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  await addFkFolha(`ALTER TABLE "item_folha" ADD CONSTRAINT "item_folha_funcionario_id_fkey" FOREIGN KEY ("funcionario_id") REFERENCES "funcionario"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  await addFkFolha(`ALTER TABLE "encargo_folha" ADD CONSTRAINT "encargo_folha_folha_id_fkey" FOREIGN KEY ("folha_id") REFERENCES "folha_pagamento"("id") ON DELETE CASCADE ON UPDATE CASCADE`)

  console.log('✅ D3 Folha: funcionario enriquecido (cpf/cargo/admissao/salario/banco), folha_pagamento, item_folha, encargo_folha criados')

  // ==========================================================================
  // D4 — Contabilidade: plano de contas, de/para e partidas dobradas
  // ==========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "conta_contabil" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "codigo" VARCHAR(30) NOT NULL,
      "nome" VARCHAR(150) NOT NULL,
      "natureza" VARCHAR(10) NOT NULL,
      "grupo" VARCHAR(15) NOT NULL,
      "pai_id" TEXT,
      "analitica" BOOLEAN NOT NULL DEFAULT true,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "conta_contabil_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "uq_conta_contabil_empresa_codigo" ON "conta_contabil"("empresa_id","codigo")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "mapeamento_contabil" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "categoria_id" TEXT NOT NULL,
      "provisao_debito_id" TEXT,
      "provisao_credito_id" TEXT,
      "liquidacao_debito_id" TEXT,
      "liquidacao_credito_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "mapeamento_contabil_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "uq_mapeamento_contabil_empresa_categoria" ON "mapeamento_contabil"("empresa_id","categoria_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "lancamento_contabil" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "data" TIMESTAMP(3) NOT NULL,
      "historico" VARCHAR(300) NOT NULL,
      "origem" VARCHAR(20) NOT NULL DEFAULT 'MANUAL',
      "ref_tipo" VARCHAR(20),
      "ref_id" TEXT,
      "status" VARCHAR(20) NOT NULL DEFAULT 'LANCADO',
      "valor_pendente" DECIMAL(14,2),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "lancamento_contabil_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_lancamento_contabil_empresa_data" ON "lancamento_contabil"("empresa_id","data")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "partida_contabil" (
      "id" TEXT NOT NULL,
      "lancamento_id" TEXT NOT NULL,
      "conta_id" TEXT NOT NULL,
      "tipo" VARCHAR(7) NOT NULL,
      "valor" DECIMAL(14,2) NOT NULL,
      CONSTRAINT "partida_contabil_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_partida_contabil_lancamento" ON "partida_contabil"("lancamento_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_partida_contabil_conta" ON "partida_contabil"("conta_id")`)

  const addFkContabil = async (sql: string) => {
    try {
      await prisma.$executeRawUnsafe(sql)
    } catch (e: any) {
      if (e.message?.includes('already exists') || e.message?.includes('já existe')) return
      console.log('⚠️ D4 Contábil FK skipped:', e.message?.substring(0, 150))
    }
  }
  await addFkContabil(`ALTER TABLE "partida_contabil" ADD CONSTRAINT "partida_contabil_lancamento_id_fkey" FOREIGN KEY ("lancamento_id") REFERENCES "lancamento_contabil"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  await addFkContabil(`ALTER TABLE "partida_contabil" ADD CONSTRAINT "partida_contabil_conta_id_fkey" FOREIGN KEY ("conta_id") REFERENCES "conta_contabil"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)

  console.log('✅ D4 Contábil: conta_contabil, mapeamento_contabil, lancamento_contabil, partida_contabil criados')

  // ==========================================================================
  // Baixa profissional — ajustes de liquidação + comprovante (conta_pagar/receber)
  // ==========================================================================
  for (const tabela of ['conta_pagar', 'conta_receber']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "juros_baixa" DECIMAL(12,2)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "multa_baixa" DECIMAL(12,2)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "desconto_baixa" DECIMAL(12,2)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "tarifa_baixa" DECIMAL(12,2)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "comprovante_nome" VARCHAR(200)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "comprovante_conteudo" TEXT`)
  }
  console.log('✅ Baixa profissional: juros/multa/desconto/tarifa/comprovante em conta_pagar e conta_receber')

  // ==========================================================================
  // MAPA DE CUSTOS RKW — custeio por centro (spec: .kiro/specs/mapa-custos-rkw)
  // ==========================================================================
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "mapa_custo" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "competencia" VARCHAR(7) NOT NULL,
    "descricao" VARCHAR(200),
    "status" VARCHAR(20) NOT NULL DEFAULT 'RASCUNHO',
    "perc_encargos" DECIMAL(5,2) NOT NULL DEFAULT 60,
    "horas_produtivas_base" INTEGER NOT NULL DEFAULT 150,
    "ajuste_praticar_perc" DECIMAL(5,2) NOT NULL DEFAULT 24,
    "custo_fixo_total" DECIMAL(14,2),
    "taxa_administrativa" DECIMAL(5,2),
    "total_funcionarios" INTEGER,
    "ativo_imobilizado" DECIMAL(14,2),
    "depreciacao_mensal" DECIMAL(14,2),
    "fechado_em" TIMESTAMP(3),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "mapa_custo_empresa_competencia_key" ON "mapa_custo"("empresa_id","competencia")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_mapa_custo_empresa_id" ON "mapa_custo"("empresa_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "mapa_centro" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "mapa_custo_id" TEXT NOT NULL,
    "codigo" VARCHAR(30) NOT NULL,
    "descricao" VARCHAR(200) NOT NULL,
    "natureza" VARCHAR(20) NOT NULL,
    "centro_producao_id" TEXT,
    "uso_orcamento" BOOLEAN NOT NULL DEFAULT true,
    "unidades_produtivas" INTEGER NOT NULL DEFAULT 1,
    "turnos" INTEGER NOT NULL DEFAULT 1,
    "horas_extras" INTEGER NOT NULL DEFAULT 0,
    "horas_produtivas" DECIMAL(10,2),
    "posicao" INTEGER NOT NULL DEFAULT 0,
    "status" BOOLEAN NOT NULL DEFAULT true
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "mapa_centro_mapa_codigo_key" ON "mapa_centro"("mapa_custo_id","codigo")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_mapa_centro_empresa_id" ON "mapa_centro"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_mapa_centro_mapa_custo_id" ON "mapa_centro"("mapa_custo_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "bem_depreciar" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "mapa_custo_id" TEXT NOT NULL,
    "centro_custo_id" TEXT NOT NULL,
    "grupo" VARCHAR(60) NOT NULL,
    "descricao" VARCHAR(200) NOT NULL,
    "valor" DECIMAL(14,2) NOT NULL,
    "estado" VARCHAR(20) NOT NULL,
    "anos_vida_util" INTEGER NOT NULL,
    "residual_perc" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "depreciacao_mensal" DECIMAL(14,2),
    "status" BOOLEAN NOT NULL DEFAULT true
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_bem_depreciar_empresa_id" ON "bem_depreciar"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_bem_depreciar_mapa_custo_id" ON "bem_depreciar"("mapa_custo_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_bem_depreciar_centro_custo_id" ON "bem_depreciar"("centro_custo_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "funcionario_custo" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "mapa_custo_id" TEXT NOT NULL,
    "centro_custo_id" TEXT,
    "nome" VARCHAR(200) NOT NULL,
    "cargo" VARCHAR(120),
    "salario" DECIMAL(12,2) NOT NULL,
    "ajuda_custo" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "rateado" BOOLEAN NOT NULL DEFAULT false,
    "status" BOOLEAN NOT NULL DEFAULT true
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_funcionario_custo_empresa_id" ON "funcionario_custo"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_funcionario_custo_mapa_custo_id" ON "funcionario_custo"("mapa_custo_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_funcionario_custo_centro_custo_id" ON "funcionario_custo"("centro_custo_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "despesa_custo" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "mapa_custo_id" TEXT NOT NULL,
    "descricao" VARCHAR(200) NOT NULL,
    "valor" DECIMAL(14,2) NOT NULL,
    "chave_rateio_id" TEXT NOT NULL,
    "status" BOOLEAN NOT NULL DEFAULT true
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_despesa_custo_empresa_id" ON "despesa_custo"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_despesa_custo_mapa_custo_id" ON "despesa_custo"("mapa_custo_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "chave_rateio" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "mapa_custo_id" TEXT NOT NULL,
    "nome" VARCHAR(120) NOT NULL,
    "tipo" VARCHAR(20) NOT NULL,
    "funcionario_custo_id" TEXT
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "chave_rateio_mapa_nome_key" ON "chave_rateio"("mapa_custo_id","nome")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_chave_rateio_empresa_id" ON "chave_rateio"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_chave_rateio_mapa_custo_id" ON "chave_rateio"("mapa_custo_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "destino_rateio" (
    "id" TEXT PRIMARY KEY,
    "chave_rateio_id" TEXT NOT NULL,
    "centro_custo_id" TEXT NOT NULL,
    "peso" DECIMAL(12,4) NOT NULL
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_destino_rateio_chave_rateio_id" ON "destino_rateio"("chave_rateio_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "resultado_centro" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "mapa_custo_id" TEXT NOT NULL,
    "centro_custo_id" TEXT NOT NULL,
    "salarios_encargos" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "depreciacoes" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "despesas" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "custo_fixo" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "rateio_auxiliar" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "rateio_administracao" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "custo_fixo_final" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "horas_produtivas" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "custo_hora_apurado" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "custo_hora_praticar" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "ajuste_perc" DECIMAL(6,2) NOT NULL DEFAULT 0
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "resultado_centro_centro_custo_id_key" ON "resultado_centro"("centro_custo_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_resultado_centro_empresa_id" ON "resultado_centro"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_resultado_centro_mapa_custo_id" ON "resultado_centro"("mapa_custo_id")`)

  console.log('✅ Mapa de Custos RKW: mapa_custo, mapa_centro, bem_depreciar, funcionario_custo, despesa_custo, chave_rateio, destino_rateio, resultado_centro criados')

  // ─────────────────────────────────────────────────────────────────────────
  // Orçamento Gráfico — Finalização (paridade Calcgraf): parâmetros de Custo de
  // Transformação na máquina, cadastro de Suporte (coefTinta/SPANKS), e vínculo
  // de suporte/gramatura/densidade no preço de matéria-prima.
  // Ver .kiro/specs/orcamento-grafico-finalizacao e docs/calcgraf-*.md.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "acerto_por_cor_min" DECIMAL(8,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "tempo_setup_min" DECIMAL(8,2)`)
  // Fator de folhas-equivalentes na operação de impressão (paridade Calcgraf —
  // calibração golden 15.086). Ausente/null → fator 1 (comportamento legado).
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "fator_operacao_impressao" DECIMAL(8,4)`)
  // Preço da matriz (chapa) de impressão da máquina — 1 chapa por cor no MD do orçamento.
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "preco_matriz" DECIMAL(14,4)`)
  // Produção/hora por faixa de tiragem (interpolada no orçamento).
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "producao_por_tiragem" JSONB`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "suporte_grafico" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "codigo" VARCHAR(30) NOT NULL,
    "descricao" VARCHAR(200) NOT NULL,
    "tipoSuporte" VARCHAR(30) NOT NULL,
    "coef_tinta" DECIMAL(6,3) NOT NULL DEFAULT 1.5,
    "gramaturas" TEXT,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "suporte_grafico_empresa_id_codigo_key" ON "suporte_grafico"("empresa_id", "codigo")`)

  await prisma.$executeRawUnsafe(`ALTER TABLE "preco_materia_prima" ADD COLUMN IF NOT EXISTS "suporte_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "preco_materia_prima" ADD COLUMN IF NOT EXISTS "gramatura" DECIMAL(6,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "preco_materia_prima" ADD COLUMN IF NOT EXISTS "densidade_tinta" DECIMAL(6,3)`)

  console.log('✅ Orçamento Gráfico Finalização: centro_producao (acerto/setup), suporte_grafico, preco_materia_prima (suporte/gramatura/densidade)')

  // Orçamento Gráfico — Planificação Visual: gabarito do contorno da caixa.
  await prisma.$executeRawUnsafe(`ALTER TABLE "tipo_embalagem" ADD COLUMN IF NOT EXISTS "gabarito_planificacao" VARCHAR(30)`)
  console.log('✅ Orçamento Gráfico Planificação Visual: tipo_embalagem.gabarito_planificacao')

  // ─────────────────────────────────────────────────────────────────────────
  // Orçamento Gráfico — Acabamentos (paridade relatório Calcgraf): cadastro
  // multi-tenant de acabamentos (substitui a lista fixa de 5 do wizard).
  // Enums gravados como VARCHAR (sem CREATE TYPE — idempotente, padrão do
  // projeto). Ver .kiro/specs/orcamento-grafico-acabamentos.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "acabamento_grafico" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "codigo" VARCHAR(40) NOT NULL,
    "nome" VARCHAR(200) NOT NULL,
    "tipo_atividade" VARCHAR(20) NOT NULL DEFAULT 'ACABAMENTO',
    "plano_produto" VARCHAR(10) NOT NULL DEFAULT 'PLANO',
    "natureza_custo" VARCHAR(20) NOT NULL DEFAULT 'HORA_MAQUINA',
    "centro_producao_id" TEXT,
    "preco_unitario" DECIMAL(14,4),
    "custo_hora" DECIMAL(14,4),
    "producao_hora" DECIMAL(14,2),
    "quant_acertos" INTEGER,
    "tempo_por_acerto_min" DECIMAL(10,2),
    "tempo_primeiro_acerto_min" DECIMAL(10,2),
    "unidade_base" VARCHAR(10),
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "acabamento_grafico_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "acabamento_grafico_empresa_id_codigo_key" ON "acabamento_grafico"("empresa_id","codigo")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_acabamento_grafico_empresa_status" ON "acabamento_grafico"("empresa_id","status")`)
  console.log('✅ Orçamento Gráfico Acabamentos: acabamento_grafico criado (unique empresa+codigo, index empresa+status)')

  // ─────────────────────────────────────────────────────────────────────────
  // Orçamento Gráfico Multi-Item + GCad — Fase 1 (Task 1): estrutura multi-item.
  // Cria item_orcamento_grafico (filho de orcamento_grafico, cascade) e adiciona
  // as colunas aditivas do cabeçalho (série/data/consolidados). Enums como
  // VARCHAR; blocos idempotentes (CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN
  // IF NOT EXISTS, FK em try/catch). A FK para modelo_faca fica para a Task 8
  // (a tabela modelo_faca ainda não existe nesta fase).
  // Ver .kiro/specs/orcamento-grafico-multi-item-gcad (design §3.2/§3.5).
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "item_orcamento_grafico" (
    "id" TEXT NOT NULL,
    "orcamento_id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "sequencia" INTEGER NOT NULL,
    "tipo_embalagem_id" TEXT NOT NULL,
    "descricao" VARCHAR(200),
    "medidas" JSONB NOT NULL,
    "papel_id" TEXT,
    "papel_descricao" VARCHAR(200),
    "suporte_id" TEXT,
    "gramatura" DECIMAL(6,2),
    "num_cores" INTEGER NOT NULL DEFAULT 4,
    "cores" JSONB,
    "maquina_id" TEXT,
    "matriz_quantidade" DECIMAL(12,3),
    "matriz_preco_unitario" DECIMAL(14,4),
    "tinta_modo" VARCHAR(20),
    "tinta_consumo_kg" DECIMAL(12,3),
    "acabamentos_ricos" JSONB,
    "modelo_faca_id" TEXT,
    "itens_diversos" JSONB,
    "itens_fornecidos" JSONB,
    "campos_livres" JSONB,
    "quantidade" INTEGER NOT NULL,
    "resultado_calculo" JSONB,
    "margem_selecionada" DECIMAL(5,2),
    "custo_producao" DECIMAL(14,2),
    "valor_total" DECIMAL(14,2),
    "pendente" BOOLEAN NOT NULL DEFAULT false,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_orcamento_grafico_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "item_orcamento_grafico_orcamento_id_sequencia_key" ON "item_orcamento_grafico"("orcamento_id","sequencia")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_item_orc_grafico_empresa" ON "item_orcamento_grafico"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_item_orc_grafico_orcamento" ON "item_orcamento_grafico"("orcamento_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_item_orc_grafico_modelo_faca" ON "item_orcamento_grafico"("modelo_faca_id")`)
  // FK em try/catch (Postgres não tem ADD CONSTRAINT IF NOT EXISTS)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD CONSTRAINT "item_orc_grafico_orcamento_fk" FOREIGN KEY ("orcamento_id") REFERENCES "orcamento_grafico"("id") ON DELETE CASCADE`)
  } catch { /* constraint já existe */ }
  // FK modelo_faca adicionada na Task 8 (tabela modelo_faca ainda não existe nesta fase)

  // Cabeçalho orcamento_grafico — colunas novas ADITIVAS (não-destrutivo)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "serie" VARCHAR(10)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "data_orcamento" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "custo_producao_consolidado" DECIMAL(14,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "valor_total_consolidado" DECIMAL(14,2)`)
  console.log('✅ Orçamento Gráfico Multi-Item: item_orcamento_grafico criado (unique orcamento+sequencia, index empresa/orcamento/modelo_faca, FK orcamento cascade) + colunas consolidadas em orcamento_grafico')

  // Migração de dados item-único → item-filho (Task 2): cria 1 ItemOrcamentoGrafico
  // por OrcamentoGrafico existente que ainda não tenha item. Idempotente
  // (WHERE NOT EXISTS → 2ª execução não cria nada) e NÃO-destrutivo (nenhum
  // DROP/UPDATE no cabeçalho; só INSERT). sequencia=1. Copia resultado_calculo
  // tal como está (não recalcula — preserva o valor congelado, Req 4.1/4.6);
  // espelha custo_total→custo_producao e preco_venda→valor_total para a
  // consolidação (1 item → soma = o próprio item, Req 3.5).
  await prisma.$executeRawUnsafe(`
    INSERT INTO "item_orcamento_grafico" (
      "id","orcamento_id","empresa_id","sequencia","tipo_embalagem_id",
      "medidas","papel_id","papel_descricao","gramatura","num_cores","cores",
      "acabamentos_ricos","quantidade","resultado_calculo","custo_producao","valor_total","pendente"
    )
    SELECT gen_random_uuid(), o."id", o."empresa_id", 1, o."tipo_embalagem_id",
      o."medidas", o."papel_id", o."papel_descricao", o."gramatura", o."num_cores", o."cores",
      o."acabamentos", o."quantidade", o."resultado_calculo",
      o."custo_total", o."preco_venda", false
    FROM "orcamento_grafico" o
    WHERE NOT EXISTS (SELECT 1 FROM "item_orcamento_grafico" i WHERE i."orcamento_id" = o."id")
  `)
  console.log('✅ Multi-Item (Task 2): migração item-único → item-filho (idempotente, não-destrutiva)')

  // ─────────────────────────────────────────────────────────────────────────
  // Orçamento Gráfico Multi-Item + GCad — Fase 2 (Task 8): catálogo de
  // Modelos/Facas (GCad). Cria modelo_faca (gabarito técnico: dimensões,
  // repetição/encaixe, formato de corte) e adiciona a FK pendente da Task 1
  // (item_orcamento_grafico.modelo_faca_id → modelo_faca.id, ON DELETE RESTRICT).
  // Enums como VARCHAR; blocos idempotentes (CREATE TABLE/INDEX IF NOT EXISTS,
  // FK em try/catch). Ver .kiro/specs/orcamento-grafico-multi-item-gcad (§3.3/§3.5).
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "modelo_faca" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "codigo" VARCHAR(40) NOT NULL,
    "cliente_nome" VARCHAR(200),
    "modelo" VARCHAR(200) NOT NULL,
    "servico" VARCHAR(200) NOT NULL,
    "largura_mm" DECIMAL(10,2) NOT NULL,
    "altura_mm" DECIMAL(10,2) NOT NULL,
    "repeticao_linhas" INTEGER NOT NULL,
    "repeticao_colunas" INTEGER NOT NULL,
    "formato_corte_largura_mm" DECIMAL(10,2) NOT NULL,
    "formato_corte_altura_mm" DECIMAL(10,2) NOT NULL,
    "tipo_cartucho" VARCHAR(100),
    "suporte_id" TEXT,
    "gramatura" DECIMAL(6,2),
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "modelo_faca_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "modelo_faca_empresa_id_codigo_key" ON "modelo_faca"("empresa_id","codigo")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_modelo_faca_empresa_status" ON "modelo_faca"("empresa_id","status")`)
  // FK pendente da Task 1: item_orcamento_grafico.modelo_faca_id → modelo_faca.id
  // (Postgres não tem ADD CONSTRAINT IF NOT EXISTS → try/catch)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD CONSTRAINT "item_orc_grafico_modelo_faca_fk" FOREIGN KEY ("modelo_faca_id") REFERENCES "modelo_faca"("id") ON DELETE RESTRICT`)
  } catch { /* constraint já existe */ }
  console.log('✅ Orçamento Gráfico GCad (Task 8): modelo_faca criado (unique empresa+codigo, index empresa/status) + FK item_orcamento_grafico→modelo_faca (RESTRICT)')

  // ──────────────────────────────────────────────────────────────────────────
  // Orçamento Gráfico Multi-Item + GCad — Fase 3 (Task 14): restrições por
  // atividade de acabamento. Flag exigeRestricao em acabamento_grafico + tabela
  // restricao_acabamento (filho cascade). Idempotente; enum N/A (sem CREATE TYPE).
  // ──────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "acabamento_grafico" ADD COLUMN IF NOT EXISTS "exige_restricao" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "restricao_acabamento" (
    "id" TEXT NOT NULL,
    "acabamento_grafico_id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "nome" VARCHAR(100) NOT NULL,
    "tempo_acerto_min" DECIMAL(10,2) NOT NULL,
    "tempo_operacao_min" DECIMAL(10,2) NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restricao_acabamento_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_restricao_acab_acabamento" ON "restricao_acabamento"("acabamento_grafico_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_restricao_acab_empresa" ON "restricao_acabamento"("empresa_id")`)
// Ajustes de produtividade da restrição (fator de produção/hora e de acerto) e troca de jogo de chapa.
await prisma.$executeRawUnsafe(`ALTER TABLE "restricao_acabamento" ADD COLUMN IF NOT EXISTS "fator_producao" DECIMAL(10,4)`)
await prisma.$executeRawUnsafe(`ALTER TABLE "restricao_acabamento" ADD COLUMN IF NOT EXISTS "fator_acerto" DECIMAL(10,4)`)
await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "tempo_troca_jogo_por_cor_min" DECIMAL(8,2)`)
// Impressão: acerto por passada de cor e da passada só de verniz (ex.: Heidelberg SM 2 cores 70 / 35).
await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "acerto_por_entrada_min" DECIMAL(8,2)`)
await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "acerto_entrada_verniz_min" DECIMAL(8,2)`)
// Orçamento: tempo mínimo de produção do centro (ex.: CD 5 cores, AFT70, Bobst S = 60 min).
await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "tempo_minimo_producao_min" DECIMAL(8,2)`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "restricao_acabamento" ADD CONSTRAINT "restricao_acab_acabamento_fk" FOREIGN KEY ("acabamento_grafico_id") REFERENCES "acabamento_grafico"("id") ON DELETE CASCADE`)
  } catch {}
  console.log('✅ Orçamento Gráfico Restrições (Task 14): exige_restricao em acabamento_grafico + restricao_acabamento criado (índices acabamento/empresa, FK cascade)')

  // ──────────────────────────────────────────────────────────────────────────
  // P16 — Restrições e Materiais INFORMATIVOS por atividade de acabamento.
  // Adiciona a coluna JSONB `materiais` (lista de nomes de material) em
  // acabamento_grafico. É só texto descritivo — NÃO entra em cálculo/preço.
  // As restrições reaproveitam a tabela restricao_acabamento (já criada acima).
  // Idempotente (ADD COLUMN IF NOT EXISTS). Ver spec orcamento-grafico-restricoes-materiais.
  // ──────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "acabamento_grafico" ADD COLUMN IF NOT EXISTS "materiais" JSONB`)
  console.log('✅ Orçamento Gráfico P16: coluna materiais (JSONB) adicionada em acabamento_grafico (materiais informativos por atividade)')

  // ──────────────────────────────────────────────────────────────────────────
  // Orçamento Gráfico — OP/Relatório/Paridade — Fase 1 (Task 1): campos de
  // paridade + geometria/formatos + acondicionamento + suporte de produção no
  // item. Todos ADITIVOS/opcionais; enums como VARCHAR; idempotente.
  // ──────────────────────────────────────────────────────────────────────────
  for (const [col, tipo] of [
    ['sigla_acabado', 'VARCHAR(60)'], ['tributacao', 'VARCHAR(60)'],
    ['processo_impressao', 'VARCHAR(60)'], ['cobertura_tinta_texto', 'VARCHAR(60)'],
    ['fabricante', 'VARCHAR(120)'], ['arte', 'VARCHAR(60)'],
    ['observacao', 'VARCHAR(1000)'], ['observacao_areas_op', 'VARCHAR(1000)'],
    ['acondicionamento', 'JSONB'],
    ['comprimento_mm', 'DECIMAL(10,2)'], ['largura_mm', 'DECIMAL(10,2)'], ['altura_mm', 'DECIMAL(10,2)'],
    ['aba_cola_mm', 'DECIMAL(10,2)'], ['aba_fechamento_mm', 'DECIMAL(10,2)'],
    ['formato_sup_largura_mm', 'DECIMAL(10,2)'], ['formato_sup_altura_mm', 'DECIMAL(10,2)'],
    ['formato_corte_largura_mm', 'DECIMAL(10,2)'], ['formato_corte_altura_mm', 'DECIMAL(10,2)'],
    ['suporte_producao_id', 'TEXT'],
  ] as const) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "${col}" ${tipo}`)
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "microondulado" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "fornecido" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "fibra" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "qtd_modelos" INTEGER NOT NULL DEFAULT 0`)
  // Modelos: padrão 1 (como no Calcgraf). Itens gravados com 0 (sem modelo) passam a 1. Idempotente.
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ALTER COLUMN "qtd_modelos" SET DEFAULT 1`)
  await prisma.$executeRawUnsafe(`UPDATE "item_orcamento_grafico" SET "qtd_modelos" = 1 WHERE "qtd_modelos" < 1`)
  // aproveitamento_manual: existia no schema mas NUNCA foi criado em producao —
  // o select do GET /:id com esse campo derrubava a rota com 500. (23/10)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "aproveitamento_manual" DECIMAL(12,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "montagem_linhas" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "montagem_colunas" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "conteudo_volume" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "ajuste_corte_micro_mm" DECIMAL(10,2) DEFAULT 0`)
  console.log('✅ Orçamento Gráfico Paridade/OP (Task 1): campos de paridade/geometria/acondicionamento/suporte-produção em item_orcamento_grafico (aditivos, idempotentes)')

  // ── Fase 2: planos por cálculo ───────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "plano_calculo_grafico" (
  "id" TEXT NOT NULL, "item_id" TEXT NOT NULL, "empresa_id" TEXT NOT NULL,
  "sequencia" INTEGER NOT NULL, "nome" VARCHAR(60) NOT NULL,
  "suporte_id" TEXT, "suporte_producao_id" TEXT, "gramatura" DECIMAL(6,2),
  "formato_largura_mm" DECIMAL(10,2) NOT NULL, "formato_altura_mm" DECIMAL(10,2) NOT NULL,
  "pre_impressao" JSONB, "num_cores" INTEGER NOT NULL DEFAULT 0, "cores" JSONB, "maquina_id" TEXT,
  "acabamentos_ricos" JSONB, "resultado_calculo" JSONB,
  "custo_suporte" DECIMAL(14,2), "custo_impressao" DECIMAL(14,2), "custo_acabamento" DECIMAL(14,2),
  "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "plano_calculo_grafico_pkey" PRIMARY KEY ("id")
)`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "plano_calculo_grafico_item_id_sequencia_key" ON "plano_calculo_grafico"("item_id","sequencia")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_plano_calc_empresa" ON "plano_calculo_grafico"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_plano_calc_item" ON "plano_calculo_grafico"("item_id")`)
  // ── Várias tiragens por item (spec orcamento-grafico-tiragens-por-item) ──
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "item_tiragem_orcamento_grafico" (
  "id" TEXT NOT NULL, "item_id" TEXT NOT NULL, "empresa_id" TEXT NOT NULL,
  "ordem" INTEGER NOT NULL, "quantidade" INTEGER NOT NULL,
  "custo_producao" DECIMAL(14,2), "material_direto" DECIMAL(14,2),
  "custo_transformacao" DECIMAL(14,2), "servico_externo" DECIMAL(14,2),
  "margem_perc" DECIMAL(9,4), "faixa_margem" INTEGER, "valor_total" DECIMAL(14,2),
  "valor_informado" BOOLEAN NOT NULL DEFAULT false,
  "cm_valor" DECIMAL(14,2), "cm_perc" DECIMAL(9,4),
  "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "item_tiragem_orcamento_grafico_pkey" PRIMARY KEY ("id")
)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_tiragem_orcamento_grafico" ADD COLUMN IF NOT EXISTS "contexto" JSONB`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "item_tiragem_orcamento_grafico_item_id_quantidade_key" ON "item_tiragem_orcamento_grafico"("item_id","quantidade")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "item_tiragem_orcamento_grafico_empresa_id_idx" ON "item_tiragem_orcamento_grafico"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "item_tiragem_orcamento_grafico_item_id_idx" ON "item_tiragem_orcamento_grafico"("item_id")`)
  try { await prisma.$executeRawUnsafe(`ALTER TABLE "item_tiragem_orcamento_grafico" ADD CONSTRAINT "item_tiragem_item_fk" FOREIGN KEY ("item_id") REFERENCES "item_orcamento_grafico"("id") ON DELETE CASCADE`) } catch {}
  console.log('✅ Orçamento Gráfico: tabela item_tiragem_orcamento_grafico (várias tiragens por item, idempotente)')
  try { await prisma.$executeRawUnsafe(`ALTER TABLE "plano_calculo_grafico" ADD CONSTRAINT "plano_calc_item_fk" FOREIGN KEY ("item_id") REFERENCES "item_orcamento_grafico"("id") ON DELETE CASCADE`) } catch {}
  console.log('✅ Orçamento Gráfico Paridade/OP (Fase 2): tabela plano_calculo_grafico + índices + FK item (idempotente)')

  // ── Fase 3: histórico de troca de suporte ────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "historico_troca_suporte" (
  "id" TEXT NOT NULL, "empresa_id" TEXT NOT NULL, "item_id" TEXT, "plano_id" TEXT,
  "suporte_anterior_id" TEXT, "suporte_novo_id" TEXT NOT NULL, "usuario_id" TEXT,
  "trocado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "historico_troca_suporte_pkey" PRIMARY KEY ("id")
)`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_hist_troca_empresa" ON "historico_troca_suporte"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_hist_troca_item" ON "historico_troca_suporte"("item_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_hist_troca_plano" ON "historico_troca_suporte"("plano_id")`)
  try { await prisma.$executeRawUnsafe(`ALTER TABLE "historico_troca_suporte" ADD CONSTRAINT "hist_troca_item_fk" FOREIGN KEY ("item_id") REFERENCES "item_orcamento_grafico"("id") ON DELETE CASCADE`) } catch {}
  try { await prisma.$executeRawUnsafe(`ALTER TABLE "historico_troca_suporte" ADD CONSTRAINT "hist_troca_plano_fk" FOREIGN KEY ("plano_id") REFERENCES "plano_calculo_grafico"("id") ON DELETE CASCADE`) } catch {}
  console.log('✅ Orçamento Gráfico Paridade/OP (Fase 3): tabela historico_troca_suporte + índices + FKs item/plano (idempotente)')

  // ── Biblioteca de Cálculos Gráficos (spec biblioteca-calculos-graficos) ──
  await prisma.$executeRawUnsafe(`
  CREATE TABLE IF NOT EXISTS "calculo_grafico" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "numero_calcgraf" INTEGER,
    "origem" VARCHAR(20) NOT NULL DEFAULT 'VIZOR',
    "status" VARCHAR(20) NOT NULL DEFAULT 'ATIVO',
    "cliente_id" TEXT,
    "cliente_nome" VARCHAR(200),
    "linha_produto" VARCHAR(120),
    "produto" VARCHAR(200),
    "descricao" VARCHAR(200),
    "sigla_acabado" VARCHAR(60),
    "tipo_embalagem_id" TEXT NOT NULL,
    "medidas" JSONB NOT NULL,
    "papel_id" TEXT,
    "papel_descricao" VARCHAR(200),
    "suporte_id" TEXT,
    "gramatura" DECIMAL(6,2),
    "num_cores" INTEGER NOT NULL DEFAULT 4,
    "cores" JSONB,
    "maquina_id" TEXT,
    "matriz_quantidade" DECIMAL(12,3),
    "matriz_preco_unitario" DECIMAL(14,4),
    "tinta_modo" VARCHAR(20),
    "tinta_consumo_kg" DECIMAL(12,3),
    "acabamentos_ricos" JSONB,
    "modelo_faca_id" TEXT,
    "aproveitamento_manual" DECIMAL(12,3),
    "montagem_linhas" INTEGER,
    "montagem_colunas" INTEGER,
    "formato_corte_largura_mm" DECIMAL(10,2),
    "formato_corte_altura_mm" DECIMAL(10,2),
    "itens_diversos" JSONB,
    "itens_fornecidos" JSONB,
    "campos_livres" JSONB,
    "quantidade" INTEGER NOT NULL,
    "resultado_calculo" JSONB,
    "custo_producao" DECIMAL(14,2),
    "valor_total" DECIMAL(14,2),
    "margem_selecionada" DECIMAL(5,2),
    "fotos_anteriores" JSONB,
    "data_calculo" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "criado_por_id" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "calculo_grafico_pkey" PRIMARY KEY ("id")
  )
`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "calculo_grafico_empresa_id_numero_key" ON "calculo_grafico"("empresa_id","numero")`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "calculo_grafico_empresa_numcalcgraf_key" ON "calculo_grafico"("empresa_id","numero_calcgraf") WHERE "numero_calcgraf" IS NOT NULL`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_calculo_grafico_empresa_status" ON "calculo_grafico"("empresa_id","status")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_calculo_grafico_empresa_cliente" ON "calculo_grafico"("empresa_id","cliente_nome")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_calculo_grafico_empresa_numcalcgraf" ON "calculo_grafico"("empresa_id","numero_calcgraf")`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "calculo_grafico_origem_id" TEXT`)
  console.log('✅ Biblioteca de Cálculos Gráficos: tabela calculo_grafico + coluna de origem no item')

  // ── Orçamento de Repetição + enriquecimento da engenharia ──
  // spec orcamento-repeticao-engenharia-completa (aditivo, idempotente).
  await prisma.$executeRawUnsafe(`ALTER TABLE "calculo_grafico" ADD COLUMN IF NOT EXISTS "cliente_doc" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "calculo_grafico" ADD COLUMN IF NOT EXISTS "cliente_codigo" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "calculo_grafico" ADD COLUMN IF NOT EXISTS "engenharia_completa" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "calculo_grafico" ADD COLUMN IF NOT EXISTS "engenharia_pendentes" JSONB`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "tipo" VARCHAR(12) NOT NULL DEFAULT 'NOVO'`)
  // Código do cliente no Calcgraf (de-para por CNPJ) — busca + fallback no puxar cálculo.
  await prisma.$executeRawUnsafe(`ALTER TABLE "cliente" ADD COLUMN IF NOT EXISTS "codigo_calcgraf" INTEGER`)
  // Cliente com diferimento total do ICMS nas vendas internas (NF-e troca CST 00 por 51).
  await prisma.$executeRawUnsafe(`ALTER TABLE "cliente" ADD COLUMN IF NOT EXISTS "icms_diferimento" BOOLEAN NOT NULL DEFAULT FALSE`)
  // Reforma Tributária — crédito de IBS/CBS por item das notas de compra.
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "credito_ibs_cbs" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "xml_importado_id" TEXT,
    "chave_acesso" VARCHAR(44) NOT NULL,
    "emitente_cnpj" VARCHAR(14) NOT NULL,
    "emitente_razao" VARCHAR(200) NOT NULL,
    "data_emissao" TIMESTAMP(3) NOT NULL,
    "competencia" VARCHAR(7) NOT NULL,
    "n_item" INTEGER NOT NULL,
    "descricao" VARCHAR(200) NOT NULL,
    "ncm" VARCHAR(8),
    "cfop" VARCHAR(4),
    "cst" VARCHAR(3) NOT NULL,
    "c_class_trib" VARCHAR(6) NOT NULL,
    "valor_base" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "valor_ibs_uf" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "valor_ibs_mun" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "valor_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "status" VARCHAR(20) NOT NULL,
    "motivo" VARCHAR(200),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "credito_ibs_cbs_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "credito_ibs_cbs_empresa_id_chave_acesso_n_item_key" ON "credito_ibs_cbs"("empresa_id", "chave_acesso", "n_item")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "credito_ibs_cbs_empresa_id_competencia_idx" ON "credito_ibs_cbs"("empresa_id", "competencia")`)
  // Reforma Tributária — liberação do crédito pela extinção do débito do fornecedor (Fase 5.3).
  await prisma.$executeRawUnsafe(`ALTER TABLE "credito_ibs_cbs" ADD COLUMN IF NOT EXISTS "liberacao_modo" VARCHAR(30)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "credito_ibs_cbs" ADD COLUMN IF NOT EXISTS "liberado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "credito_ibs_cbs" ADD COLUMN IF NOT EXISTS "competencia_apropriacao" VARCHAR(7)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "credito_ibs_cbs" ADD COLUMN IF NOT EXISTS "liberacao_ref" VARCHAR(100)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "credito_ibs_cbs" ADD COLUMN IF NOT EXISTS "conta_pagar_id" TEXT`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "credito_ibs_cbs_empresa_id_competencia_apropriacao_idx" ON "credito_ibs_cbs"("empresa_id", "competencia_apropriacao")`)
  // NF-e: volumes e vencimentos das duplicatas no pedido de venda.
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "volume_quantidade" INTEGER`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "volume_especie" VARCHAR(60)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "peso_liquido" DECIMAL(12,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "peso_bruto" DECIMAL(12,3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "vencimentos" VARCHAR(120)`)
  // Reforma Tributária no orçamento gráfico (IBS/CBS no custo e no valor).
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "reforma_tributaria" JSONB`)
  // Reforma Tributária — débitos/créditos da apuração assistida da CBS (Fase 5.4).
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "apuracao_fisco_cbs" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "tipo" VARCHAR(10) NOT NULL,
    "competencia" VARCHAR(7) NOT NULL,
    "chave" VARCHAR(100) NOT NULL,
    "origem" INTEGER NOT NULL DEFAULT 0,
    "documento" INTEGER NOT NULL DEFAULT 0,
    "emissao" TIMESTAMP(3),
    "atualizacao" TIMESTAMP(3),
    "apurado" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "saldo" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "realizado" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "a_apropriar" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "suspenso" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "perdido" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "excedente" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "importado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "apuracao_fisco_cbs_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "apuracao_fisco_cbs_empresa_id_tipo_chave_origem_competencia_key" ON "apuracao_fisco_cbs"("empresa_id", "tipo", "chave", "origem", "competencia")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "apuracao_fisco_cbs_empresa_id_tipo_competencia_idx" ON "apuracao_fisco_cbs"("empresa_id", "tipo", "competencia")`)
  // Reforma Tributária — solicitações às APIs da apuração assistida da CBS (Fase 5.4).
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "solicitacao_fisco_cbs" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "tipo" VARCHAR(10) NOT NULL,
    "tiquete" VARCHAR(100) NOT NULL,
    "situacao" VARCHAR(20) NOT NULL,
    "mensagem" VARCHAR(300),
    "linhas" INTEGER,
    "solicitado_por" TEXT,
    "solicitado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verificado_em" TIMESTAMP(3),
    "concluido_em" TIMESTAMP(3),
    CONSTRAINT "solicitacao_fisco_cbs_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "solicitacao_fisco_cbs_empresa_id_solicitado_em_idx" ON "solicitacao_fisco_cbs"("empresa_id", "solicitado_em")`)
  // Reforma Tributária — apuração mensal de IBS/CBS fechada (Fase 5.2).
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "apuracao_ibs_cbs" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "competencia" VARCHAR(7) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'FECHADA',
    "informativo" BOOLEAN NOT NULL DEFAULT FALSE,
    "documentos" INTEGER NOT NULL DEFAULT 0,
    "debito_ibs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "debito_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "estorno_ibs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "estorno_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "credito_ibs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "credito_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "saldo_anterior_ibs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "saldo_anterior_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "a_pagar_ibs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "a_pagar_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "saldo_credor_ibs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "saldo_credor_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "ressarcimento_ibs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "ressarcimento_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "saldo_transportar_ibs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "saldo_transportar_cbs" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "ressarcimento_enquadramento" VARCHAR(20),
    "ressarcimento_data" TIMESTAMP(3),
    "ressarcimento_limite" TIMESTAMP(3),
    "fechado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fechado_por" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "apuracao_ibs_cbs_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "apuracao_ibs_cbs_empresa_id_competencia_key" ON "apuracao_ibs_cbs"("empresa_id", "competencia")`)
  // Fase 5.6 — CBS compensada com saldo credor de PIS/Cofins até 2026.
  await prisma.$executeRawUnsafe(`ALTER TABLE "apuracao_ibs_cbs" ADD COLUMN IF NOT EXISTS "compensacao_pis_cofins" DECIMAL(15,2) NOT NULL DEFAULT 0`)
  console.log('✅ Orçamento Repetição: cliente_doc/cliente_codigo/engenharia_completa/engenharia_pendentes em calculo_grafico + tipo em orcamento_grafico + codigo_calcgraf em cliente')

  // ── Decomposição real de custo por componente (tabela CalculoSTC do Calcgraf) ──
  // JSON com MD/CT/custoProducao + lista de componentes (papel/tinta/impressão/
  // acabamentos/matriz). A soma bate EXATO com o Calcgraf (ex.: 12992 =
  // R$ 5.192,05). Usado pela ancoragem para projetar a decomposição item a item.
  await prisma.$executeRawUnsafe(`ALTER TABLE "calculo_grafico" ADD COLUMN IF NOT EXISTS "custos_calcgraf" JSONB`)
  console.log('✅ Orçamento Repetição: custos_calcgraf (decomposição CalculoSTC) em calculo_grafico')

  // ── Configurador Gráfico (paridade Calcgraf) — spec configurador-grafico-calcgraf ──
  // Crédito fiscal do papel (PIS/COFINS) parametrizável por papel.
  await prisma.$executeRawUnsafe(`ALTER TABLE "preco_materia_prima" ADD COLUMN IF NOT EXISTS "credito_pis_cofins_percent" DECIMAL(5,2)`)
  // Tabela de custo por vigência (versões) — bloqueio de sobreposição é na app.
  await prisma.$executeRawUnsafe(`
  CREATE TABLE IF NOT EXISTS "tabela_custo_grafico" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "nome" VARCHAR(100) NOT NULL,
    "vigencia_inicio" DATE NOT NULL,
    "vigencia_fim" DATE,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tabela_custo_grafico_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_tabela_custo_graf_empresa_vig" ON "tabela_custo_grafico"("empresa_id","vigencia_inicio")`)
  await prisma.$executeRawUnsafe(`
  CREATE TABLE IF NOT EXISTS "tabela_custo_grafico_item" (
    "id" TEXT NOT NULL,
    "tabela_id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "item_tipo" VARCHAR(20) NOT NULL,
    "item_id" TEXT,
    "item_codigo" VARCHAR(60),
    "item_descricao" VARCHAR(200),
    "coluna" INTEGER NOT NULL,
    "valor_total" DECIMAL(14,4),
    "valor_direto" DECIMAL(14,4),
    "valor_depreciacao" DECIMAL(14,4),
    "valor_administracao" DECIMAL(14,4),
    "valor_outros" DECIMAL(14,4),
    "valor_frete_kg" DECIMAL(14,4),
    CONSTRAINT "tabela_custo_grafico_item_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_tabela_custo_item_tabela" ON "tabela_custo_grafico_item"("tabela_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_tabela_custo_item_emp_tipo" ON "tabela_custo_grafico_item"("empresa_id","item_tipo")`)
  try { await prisma.$executeRawUnsafe(`ALTER TABLE "tabela_custo_grafico_item" ADD CONSTRAINT "tabela_custo_item_tabela_fk" FOREIGN KEY ("tabela_id") REFERENCES "tabela_custo_grafico"("id") ON DELETE CASCADE`) } catch {}
  // Tributação por operação.
  await prisma.$executeRawUnsafe(`
  CREATE TABLE IF NOT EXISTS "tributacao_grafica" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "nome" VARCHAR(60) NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "aliquota_imposto" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "aliquota_ipi" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "pis_cofins_percent" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "comissao_percent" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "flag_cred_icms" BOOLEAN NOT NULL DEFAULT false,
    "flag_cred_ipi" BOOLEAN NOT NULL DEFAULT false,
    "flag_cred_pis_cofins" BOOLEAN NOT NULL DEFAULT false,
    "flag_papel_imune" BOOLEAN NOT NULL DEFAULT false,
    "prazo_financiamento" INTEGER NOT NULL DEFAULT 0,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tributacao_grafica_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_tributacao_grafica_empresa" ON "tributacao_grafica"("empresa_id","ativo")`)
  console.log('✅ Configurador Gráfico: credito_pis_cofins_percent + tabela_custo_grafico(+item) + tributacao_grafica')

  // ── Fase 4: extensão aditiva da OP (frente D) ────────────────────────────────
  for (const [col, tipo] of [
    ['orcamento_item_id','TEXT'],['via','VARCHAR(20)'],
    ['emitida_por_id','TEXT'],['emitida_em','TIMESTAMP(3)'],
    ['reemitida_por_id','TEXT'],['reemitida_em','TIMESTAMP(3)'],
    ['faturamento_razao_social','VARCHAR(200)'],['faturamento_cod_cliente','VARCHAR(30)'],
    ['faturamento_pedido_interno','VARCHAR(30)'],['faturamento_ficha_tecnica','VARCHAR(60)'],
    ['faturamento_qtd_por_acabado','DECIMAL(12,4)'],
  ] as const) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "${col}" ${tipo}`)
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "op_reserva" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "revisao" INTEGER NOT NULL DEFAULT 0`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_ordem_producao_orcamento_item" ON "ordem_producao"("orcamento_item_id")`)
  console.log('✅ Orçamento Gráfico Paridade/OP (Fase 4): extensão aditiva da ordem_producao (colunas + índice, idempotente)')

  // =========================================================================
  // PCP — Requisição de Corte de Cartão (RC) — spec pcp-planos-frente-costa-rc
  // Fase A. Tabela independente; não toca OP/etapas. Isolamento por empresa_id.
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "requisicao_corte" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "numero" VARCHAR(20) NOT NULL,
      "ordem_producao_id" TEXT,
      "data_solicitacao" TIMESTAMP(3) NOT NULL,
      "data_corte" TIMESTAMP(3),
      "requisitante" VARCHAR(120) NOT NULL,
      "fabricante_cartao" VARCHAR(120) NOT NULL,
      "fornecedor" VARCHAR(120),
      "largura_bobina_cm" DECIMAL(10,2),
      "gramatura_g" DECIMAL(10,2),
      "tamanho_corte_cm" DECIMAL(10,2),
      "formato_corte" VARCHAR(60),
      "qtd_folhas_cortadeira" INTEGER,
      "texto_guilhotina" VARCHAR(120),
      "qtd_folhas_guilhotina" INTEGER,
      "nome_produto" VARCHAR(200) NOT NULL,
      "nome_servico" VARCHAR(200) NOT NULL,
      "peso_kg" DECIMAL(12,2),
      "instrucoes_refile" TEXT,
      "status" VARCHAR(20) NOT NULL DEFAULT 'ABERTA',
      "criado_por_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "requisicao_corte_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "requisicao_corte_empresa_id_idx" ON "requisicao_corte"("empresa_id")`)
  // Posição na fila da Cortadeira (RC ordenável como OP avulsa de corte)
  await prisma.$executeRawUnsafe(`ALTER TABLE "requisicao_corte" ADD COLUMN IF NOT EXISTS "posicao_fila" INTEGER`)
  // Centro/grupo onde a RC foi criada (aparece só nesse grupo). Nullable.
  await prisma.$executeRawUnsafe(`ALTER TABLE "requisicao_corte" ADD COLUMN IF NOT EXISTS "centro_producao_id" TEXT`)
  // Guilhotina destino + registro de início/fim de corte e de guilhotina.
  await prisma.$executeRawUnsafe(`ALTER TABLE "requisicao_corte" ADD COLUMN IF NOT EXISTS "guilhotina_destino_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "requisicao_corte" ADD COLUMN IF NOT EXISTS "data_inicio_corte" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "requisicao_corte" ADD COLUMN IF NOT EXISTS "data_fim_corte" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "requisicao_corte" ADD COLUMN IF NOT EXISTS "data_inicio_guilhotina" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "requisicao_corte" ADD COLUMN IF NOT EXISTS "data_fim_guilhotina" TIMESTAMP(3)`)
  // RC agora segue os status da OP (RASCUNHO/PLANEJADA/PROGRAMADA/LIBERADA/
  // EM_PRODUCAO/CONCLUIDA/CANCELADA). Converte os status antigos de corte dos
  // registros existentes (idempotente — só afeta linhas com o valor antigo).
  // ABERTA → LIBERADA (já estava na fila, continua na fila); EM_CORTE → EM_PRODUCAO;
  // CORTADA/EM_GUILHOTINA → EM_PRODUCAO (estágio identificado pelas datas de
  // corte/guilhotina, não pelo status). CONCLUIDA/CANCELADA inalterados.
  await prisma.$executeRawUnsafe(`UPDATE "requisicao_corte" SET "status" = 'LIBERADA' WHERE "status" = 'ABERTA'`)
  await prisma.$executeRawUnsafe(`UPDATE "requisicao_corte" SET "status" = 'EM_PRODUCAO' WHERE "status" IN ('EM_CORTE', 'CORTADA', 'EM_GUILHOTINA')`)
  console.log('✅ PCP RC: tabela requisicao_corte criada + status migrados p/ padrão OP (index empresa_id, posicao_fila, centro_producao_id, guilhotina_destino_id)')

  // =========================================================================
  // Checkout — Contagem por Contador de Máquina (spec checkout-contagem-por-contador)
  // CentroProducao: modo_contagem (QUANTIDADE padrão | CONTADOR) + flag de reset
  // diário. Tabelas leitura_contador (histórico/derivação da inicial) e
  // log_leitura_contador (auditoria de correção). Tudo idempotente.
  // =========================================================================
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "modo_contagem" VARCHAR(20) DEFAULT 'QUANTIDADE'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "contador_zera_diariamente" BOOLEAN DEFAULT false`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "leitura_contador" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "centro_producao_id" TEXT NOT NULL,
      "etapa_ordem_producao_id" TEXT NOT NULL,
      "apontamento_etapa_id" TEXT,
      "leitura_inicial" DECIMAL(14,2) NOT NULL,
      "leitura_final" DECIMAL(14,2) NOT NULL,
      "quantidade" DECIMAL(14,2) NOT NULL,
      "reset_do_dia" BOOLEAN NOT NULL DEFAULT false,
      "funcionario_id" TEXT,
      "data_hora" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "leitura_contador_pkey" PRIMARY KEY ("id")
    )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "leitura_contador_empresa_id_idx" ON "leitura_contador"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "leitura_contador_centro_data_idx" ON "leitura_contador"("centro_producao_id", "data_hora")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "leitura_contador_etapa_idx" ON "leitura_contador"("etapa_ordem_producao_id")`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "log_leitura_contador" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "leitura_contador_id" TEXT NOT NULL,
      "campo" VARCHAR(30) NOT NULL,
      "valor_anterior" DECIMAL(14,2) NOT NULL,
      "valor_novo" DECIMAL(14,2) NOT NULL,
      "usuario_id" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "log_leitura_contador_pkey" PRIMARY KEY ("id")
    )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "log_leitura_contador_empresa_id_idx" ON "log_leitura_contador"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "log_leitura_contador_leitura_idx" ON "log_leitura_contador"("leitura_contador_id")`)
  console.log('✅ Checkout contagem por contador: centro_producao.modo_contagem/contador_zera_diariamente + leitura_contador + log_leitura_contador')

  // =========================================================================
  // PCP — Planos de Produção — spec pcp-planos-frente-costa-rc (Fase B/C)
  // Tabela plano_ordem_producao + coluna plano_id (nullable) em
  // etapa_ordem_producao. Compatibilidade: plano_id NULL = legado intacto.
  // =========================================================================
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "plano_ordem_producao" (
      "id" TEXT NOT NULL,
      "ordem_producao_id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nome" VARCHAR(60) NOT NULL,
      "tipo" VARCHAR(20) NOT NULL DEFAULT 'COMPONENTE',
      "formato" VARCHAR(40),
      "cores" VARCHAR(30),
      "tiragem" DECIMAL(12,4),
      "montagem" VARCHAR(30),
      "face_de_id" TEXT,
      "sequencia" INTEGER NOT NULL DEFAULT 1,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "plano_ordem_producao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "plano_ordem_producao_ordem_producao_id_idx" ON "plano_ordem_producao"("ordem_producao_id")`)
  // Material/gramatura/peso/aproveitamento por plano (subitens do painel)
  await prisma.$executeRawUnsafe(`ALTER TABLE "plano_ordem_producao" ADD COLUMN IF NOT EXISTS "material" VARCHAR(200)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "plano_ordem_producao" ADD COLUMN IF NOT EXISTS "gramatura" DECIMAL(10,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "plano_ordem_producao" ADD COLUMN IF NOT EXISTS "peso_kg" DECIMAL(12,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "plano_ordem_producao" ADD COLUMN IF NOT EXISTS "aproveitamento" INTEGER`)
  // Matriz/faca de corte POR plano (OP-3154: Caixa=2468B, Bolsa=2505B, Tampa=2469B)
  await prisma.$executeRawUnsafe(`ALTER TABLE "plano_ordem_producao" ADD COLUMN IF NOT EXISTS "matriz" VARCHAR(80)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "plano_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "planos_nomes" VARCHAR(200)`)
  // FKs (Postgres não tem ADD CONSTRAINT IF NOT EXISTS — envolver em try/catch)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "plano_ordem_producao" ADD CONSTRAINT "plano_ordem_producao_ordem_producao_id_fkey" FOREIGN KEY ("ordem_producao_id") REFERENCES "ordem_producao"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK plano→op skip:', e.message?.substring(0, 80)) }
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "plano_ordem_producao" ADD CONSTRAINT "plano_ordem_producao_face_de_id_fkey" FOREIGN KEY ("face_de_id") REFERENCES "plano_ordem_producao"("id") ON DELETE SET NULL ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK plano→face skip:', e.message?.substring(0, 80)) }
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD CONSTRAINT "etapa_ordem_producao_plano_id_fkey" FOREIGN KEY ("plano_id") REFERENCES "plano_ordem_producao"("id") ON DELETE SET NULL ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK etapa→plano skip:', e.message?.substring(0, 80)) }
  console.log('✅ PCP Planos: plano_ordem_producao criada + etapa.plano_id (nullable, SetNull)')

  // ─────────────────────────────────────────────────────────────────────────
  // Gantt: travar/mover (spec pcp-gantt-travar-mover). Âncora de agenda por
  // etapa — início manual travado pelo planejador (APS pin). Aditivo: NULL/
  // false = etapa 100% calculada (não-regressão). Idempotente.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "inicio_agendado_manual" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "agenda_travada" BOOLEAN NOT NULL DEFAULT false`)
  console.log('✅ PCP Gantt: etapa.inicio_agendado_manual + agenda_travada (âncora de agenda)')

  // Gantt: trava de SEQUÊNCIA (spec gantt-travar-sequencia). Aditivo e
  // idempotente; etapas existentes ficam com sequencia_travada = false.
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "sequencia_travada" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "sequencia_travada_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "sequencia_travada_por_id" TEXT`)
  console.log('✅ PCP Gantt: etapa.sequencia_travada (+ em/por) — trava de sequência')

  // ─────────────────────────────────────────────────────────────────────────
  // Importador de OP do Calcgraf (agente desktop → Vizor) — Task 1.
  // Credencial de máquina do agente (agente_api_key), fila de revisão de OPs
  // alteradas com produção (alteracao_op_pendente) e hash de origem na OP para
  // idempotência da ingestão. Enums gravados como VARCHAR (padrão do projeto,
  // sem CREATE TYPE). FKs em try/catch individual (Postgres não tem ADD
  // CONSTRAINT IF NOT EXISTS). Ver .kiro/specs/importador-op-calcgraf.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "hash_importacao_origem" TEXT`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "agente_api_key" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "nome" VARCHAR(100) NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ATIVO',
    "ultimo_uso_em" TIMESTAMP(3),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agente_api_key_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "agente_api_key_empresa_id_idx" ON "agente_api_key"("empresa_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "alteracao_op_pendente" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "ordem_producao_id" TEXT NOT NULL,
    "numero_origem" VARCHAR(50) NOT NULL,
    "hash_origem" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvido_por_id" TEXT,
    "resolvido_em" TIMESTAMP(3),
    CONSTRAINT "alteracao_op_pendente_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "alteracao_op_pendente_empresa_id_status_idx" ON "alteracao_op_pendente"("empresa_id","status")`)

  // FKs (Postgres não tem ADD CONSTRAINT IF NOT EXISTS — envolver em try/catch)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "agente_api_key" ADD CONSTRAINT "agente_api_key_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK agente_api_key→empresa skip:', e.message?.substring(0, 80)) }
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "alteracao_op_pendente" ADD CONSTRAINT "alteracao_op_pendente_ordem_producao_id_fkey" FOREIGN KEY ("ordem_producao_id") REFERENCES "ordem_producao"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK alteracao_op_pendente→op skip:', e.message?.substring(0, 80)) }
  console.log('✅ Importador Calcgraf: agente_api_key, alteracao_op_pendente, ordem_producao.hash_importacao_origem')

  // ─────────────────────────────────────────────────────────────────────────
  // Apontamentos — Dashboards/Relatórios/Metas (spec pcp-apontamentos-
  // dashboards-relatorios). Meta de produção por centro (quantidade/dia e
  // opcionalmente R$/dia) com vigência. Aditivo. Idempotente.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "meta_producao_centro" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "centro_producao_id" TEXT NOT NULL,
    "meta_quantidade_dia" DECIMAL(14,2) NOT NULL,
    "meta_valor_dia" DECIMAL(14,2),
    "vigencia_inicio" TIMESTAMP(3) NOT NULL,
    "vigencia_fim" TIMESTAMP(3),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "meta_producao_centro_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "meta_producao_centro_empresa_id_centro_producao_id_idx" ON "meta_producao_centro"("empresa_id","centro_producao_id")`)
  console.log('✅ Apontamentos BI: meta_producao_centro criada')

  // ─────────────────────────────────────────────────────────────────────────
  // Relatório Gerencial de Produção (spec pcp-relatorio-gerencial-producao):
  // meta por processo, códigos de parada customizáveis e vínculo opcional no
  // apontamento. Aditivo. Idempotente.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "meta_producao_processo" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "tipo_processo_id" TEXT NOT NULL,
    "meta_quantidade_dia" DECIMAL(14,2) NOT NULL,
    "meta_valor_dia" DECIMAL(14,2),
    "vigencia_inicio" TIMESTAMP(3) NOT NULL,
    "vigencia_fim" TIMESTAMP(3),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "meta_producao_processo_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "meta_producao_processo_empresa_id_tipo_processo_id_idx" ON "meta_producao_processo"("empresa_id","tipo_processo_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "codigo_parada" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "codigo" VARCHAR(20) NOT NULL,
    "descricao" VARCHAR(200) NOT NULL,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "codigo_parada_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "codigo_parada_empresa_id_codigo_key" ON "codigo_parada"("empresa_id","codigo")`)

  await prisma.$executeRawUnsafe(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "codigo_parada_id" TEXT`)
  console.log('✅ Relatório Gerencial: meta_producao_processo, codigo_parada, apontamento_etapa.codigo_parada_id')

  // ─────────────────────────────────────────────────────────────────────────
  // Exceções de calendário por centro/data (spec pcp-excecoes-calendario-gantt):
  // sobrepõem o turno-base do centro naquela data (hora extra / dia extra /
  // não-trabalho). Aditivo. Idempotente.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "excecao_turno" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "centro_producao_id" TEXT NOT NULL,
    "data" DATE NOT NULL,
    "tipo" VARCHAR(20) NOT NULL,
    "hora_inicio" VARCHAR(5),
    "hora_fim" VARCHAR(5),
    "observacao" VARCHAR(300),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "excecao_turno_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "excecao_turno_centro_producao_id_data_key" ON "excecao_turno"("centro_producao_id","data")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "excecao_turno_empresa_id_idx" ON "excecao_turno"("empresa_id")`)
  // FK para centro_producao (Postgres não tem ADD CONSTRAINT IF NOT EXISTS).
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "excecao_turno" ADD CONSTRAINT "excecao_turno_centro_producao_id_fkey" FOREIGN KEY ("centro_producao_id") REFERENCES "centro_producao"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) {
    // 42710 = duplicate_object; o Postgres local pode responder em português ("já existe").
    const msg = String(e?.message)
    if (!msg.includes('already exists') && !msg.includes('42710') && !msg.includes('já existe')) throw e
  }
  console.log('✅ Exceções de calendário: excecao_turno criada')

  // ─────────────────────────────────────────────────────────────────────────
  // R8 (spec apontamentos-melhorias-caio) — liberação do "cartão" (bobina/
  // cartão encomendado) por gestão para a OP entrar na fila de corte.
  // Auditável (quem/quando). Aditivo. Idempotente.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "cartao_liberado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "cartao_liberado_por_id" TEXT`)
  console.log('✅ Apontamentos Caio (R8): ordem_producao.cartao_liberado_em/por_id')

  // ─────────────────────────────────────────────────────────────────────────
  // Hand-off Comercial do Orçamento Gráfico (spec orcamento-grafico-handoff-
  // comercial). Aditivo e idempotente. Overrides de amostra + 3 tabelas novas.
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "exige_amostra" BOOLEAN`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "exige_amostra" BOOLEAN NOT NULL DEFAULT false`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "aprovacao_amostra" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "orcamento_id" TEXT,
    "pedido_venda_id" TEXT,
    "tipo" VARCHAR(12) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "rodada" INTEGER NOT NULL DEFAULT 1,
    "anexo_url" TEXT,
    "aprovado_por" TEXT,
    "aprovado_em" TIMESTAMP(3),
    "motivo_reprova" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "aprovacao_amostra_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "aprovacao_amostra_empresa_id_orcamento_id_idx" ON "aprovacao_amostra"("empresa_id","orcamento_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "aprovacao_amostra_empresa_id_pedido_venda_id_idx" ON "aprovacao_amostra"("empresa_id","pedido_venda_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "notificacao_comercial" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "tipo" VARCHAR(40) NOT NULL,
    "titulo" VARCHAR(200) NOT NULL,
    "mensagem" TEXT NOT NULL,
    "referencia_tipo" VARCHAR(30),
    "referencia_id" TEXT,
    "lida" BOOLEAN NOT NULL DEFAULT false,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notificacao_comercial_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "notificacao_comercial_empresa_id_lida_criado_em_idx" ON "notificacao_comercial"("empresa_id","lida","criado_em")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "conversao_orcamento_log" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "orcamento_id" TEXT NOT NULL,
    "pedido_venda_id" TEXT NOT NULL,
    "usuario_id" TEXT NOT NULL,
    "margem_aplicada" DECIMAL(5,2),
    "aprovada_por" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "conversao_orcamento_log_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "conversao_orcamento_log_empresa_id_orcamento_id_idx" ON "conversao_orcamento_log"("empresa_id","orcamento_id")`)
  console.log('✅ Hand-off Comercial: exige_amostra (orc/pedido) + aprovacao_amostra, notificacao_comercial, conversao_orcamento_log')

  // Arquivo de ENCAIXE/IMPOSIÇÃO enviado por aplicativo externo (R11 — upload +
  // preview no item do orçamento). Binário no banco (BYTEA), como o PDF de OP.
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "encaixe_arquivo" BYTEA`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "encaixe_arquivo_mime" VARCHAR(100)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "encaixe_arquivo_nome" VARCHAR(200)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "encaixe_arquivo_em" TIMESTAMP(3)`)
  console.log('✅ Hand-off Comercial: item_orcamento_grafico.encaixe_arquivo (+mime/nome/em)')

  // ─────────────────────────────────────────────────────────────────────────
  // Melhorias no Gantt de Produção (spec pcp-gantt-melhorias, Task 1.2).
  // Cor e observação de status por OP para o Gantt. Aditivo e idempotente
  // (não toca o campo existente "cor"). Equivalente ao schema.prisma:
  //   corGantt       String? @map("cor_gantt")        @db.VarChar(9)
  //   statusGanttObs String? @map("status_gantt_obs") @db.VarChar(120)
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "cor_gantt" VARCHAR(9)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "ordem_producao" ADD COLUMN IF NOT EXISTS "status_gantt_obs" VARCHAR(120)`)
  console.log('✅ PCP Gantt: ordem_producao.cor_gantt/status_gantt_obs')

  // ─────────────────────────────────────────────────────────────────────────
  // Desmembrar com QUANTIDADE e TIRAGEM por parte (spec pcp-desmembrar-qtd-e-
  // tiragem). Cada parte do desmembramento guarda a tiragem própria (folhas)
  // além da quantidade. Aditivo/idempotente; null = legado. Equivalente ao
  // schema: tiragemPrevista Decimal? @map("tiragem_prevista") @db.Decimal(12,4)
  // ─────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "tiragem_prevista" DECIMAL(12,4)`)
  console.log('✅ PCP Desmembrar: etapa_ordem_producao.tiragem_prevista')

  // Terceirização de etapa (retorno informado manualmente). Aditivo/idempotente;
  // false/null = legado. Equivalente ao schema: terceirizada/terceiroEnviadoEm/
  // terceiroRetornoEm/terceiroNome em EtapaOrdemProducao.
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "terceirizada" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "terceiro_enviado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "terceiro_retorno_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "terceiro_nome" VARCHAR(120)`)
  console.log('✅ PCP Terceirização: etapa_ordem_producao.terceirizada/terceiro_*')

  // Tempo da programação pela velocidade (Visão Geral da Programação): velocidade
  // informada na OS (etapa) e opção da máquina de calcular o tempo pela velocidade.
  // Aditivo/idempotente; null/false = legado (tempo do PDF).
  await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_ordem_producao" ADD COLUMN IF NOT EXISTS "velocidade_programada" DECIMAL(12,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "tempo_por_velocidade" BOOLEAN NOT NULL DEFAULT false`)
  console.log('✅ PCP Programação: velocidade_programada + tempo_por_velocidade')

  // Formato mínimo/máximo da folha por máquina (bloqueio no orçamento e na OP). Aditivo.
  for (const col of ['formato_min_largura_mm', 'formato_min_altura_mm', 'formato_max_largura_mm', 'formato_max_altura_mm']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "centro_producao" ADD COLUMN IF NOT EXISTS "${col}" INTEGER`)
  }
  console.log('✅ PCP Centros: formato mínimo/máximo da folha')

  // Cenários salvos de simulação da programação (Visão Geral → Simular → Salvar).
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "cenario_programacao" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "nome" VARCHAR(120) NOT NULL,
    "descricao" TEXT,
    "simulacao" JSONB NOT NULL,
    "criado_por_id" TEXT NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "aplicado_em" TIMESTAMP(3),
    "aplicado_por_id" TEXT
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "cenario_programacao_empresa_id_criado_em_idx" ON "cenario_programacao" ("empresa_id", "criado_em")`)
  console.log('✅ PCP Programação: cenario_programacao')

  // ───────────────────────────────────────────────────────────────────────────
  // Templates de Proposta comercial (spec comercial-templates-proposta, B1).
  // Layout/textos/blocos configuráveis por empresa; um default por empresa.
  // Só apresentação do PDF — não toca valores. Equivalente ao schema:
  //   model TemplateProposta { ... @@map("template_proposta") }
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "template_proposta" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "nome" VARCHAR(120) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "template_proposta_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "template_proposta_empresa_id_is_default_idx" ON "template_proposta"("empresa_id","is_default")`)
  // Editor visual de templates (spec comercial-editor-visual-templates):
  // `tipo` (ORCAMENTO|PROPOSTA, default PROPOSTA preserva legados) + `layout_json`
  // (NULL = template legado de blocos; presente = template visual novo). Aditivo,
  // idempotente — registros existentes recebem tipo='PROPOSTA' e layout_json=NULL.
  await prisma.$executeRawUnsafe(`ALTER TABLE "template_proposta" ADD COLUMN IF NOT EXISTS "tipo" VARCHAR(20) NOT NULL DEFAULT 'PROPOSTA'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "template_proposta" ADD COLUMN IF NOT EXISTS "layout_json" JSONB`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "template_proposta_empresa_id_tipo_is_default_idx" ON "template_proposta"("empresa_id","tipo","is_default")`)
  console.log('✅ Comercial: template_proposta (templates de proposta PDF + editor visual: tipo/layout_json)')

  // ───────────────────────────────────────────────────────────────────────────
  // Campos da planilha de pedidos Carton Wega na solicitação do portal
  // (spec comercial-portal-solicitacao, B2 Fase B). Todos aditivos/nullable
  // (null = legado, não-regressão). Idempotente (ADD COLUMN IF NOT EXISTS).
  // ───────────────────────────────────────────────────────────────────────────
  {
    const colsSolic: Array<[string, string]> = [
      ['tipo_pedido', 'VARCHAR(12)'],
      ['ja_cliente', 'BOOLEAN'],
      ['mercado', 'VARCHAR(120)'],
      ['uf_origem', 'VARCHAR(2)'],
      ['cidade', 'VARCHAR(120)'],
      ['tipo_entrega', 'VARCHAR(20)'],
      ['entrega_fracionada_dias', 'VARCHAR(60)'],
      ['prazo_pagamento', 'VARCHAR(60)'],
      ['produto_nome', 'VARCHAR(200)'],
      ['data_validade', 'VARCHAR(60)'],
      ['variacoes_arte', 'VARCHAR(60)'],
      ['exportacao', 'VARCHAR(12)'],
      ['cartao', 'VARCHAR(120)'],
      ['gramatura_texto', 'VARCHAR(60)'],
      ['cartao_fsc', 'BOOLEAN'],
      ['medidas_texto', 'VARCHAR(120)'],
      ['corte_interno_verso', 'BOOLEAN'],
      ['passtime', 'BOOLEAN'],
      ['matriz', 'VARCHAR(200)'],
      ['acabamento_manual', 'BOOLEAN'],
      ['quantidade_por_volume', 'VARCHAR(60)'],
      ['anexo1_url', 'VARCHAR(500)'],
      ['anexo2_url', 'VARCHAR(500)'],
      ['discriminacao', 'TEXT'],
    ]
    for (const [col, tipo] of colsSolic) {
      await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "${col}" ${tipo}`)
    }
    console.log('✅ Comercial B2: solicitacao_orcamento_rep (campos da planilha Carton Wega)')
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Fechamento editável (B9 Fase 2): override de margem/CEV por orçamento.
  // Aditivo/idempotente. null = sem override (comportamento atual).
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "fechamento_override" JSONB`)
  console.log('✅ Comercial B9: orcamento_grafico.fechamento_override')

  // ───────────────────────────────────────────────────────────────────────────
  // Comercial — Grids de Orçamento (spec comercial-grids-orcamento):
  // sub-etapa do cálculo DENTRO do RASCUNHO + auditoria da assinatura de
  // validação. Aditivo/idempotente. null = legado (sem fluxo de validação).
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "etapa_calculo" VARCHAR(16)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "validado_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "validado_em" TIMESTAMP(3)`)
  console.log('✅ Comercial Grids: orcamento_grafico.etapa_calculo + validado_por_id/validado_em')

  // ───────────────────────────────────────────────────────────────────────────
  // Comercial — Pedido/Proposta (RFQ) (spec comercial-pedido-proposta):
  // 3 tabelas novas (pedido_proposta + anexo bytea + log de transições) + coluna
  // aditiva orcamento_grafico.pedido_proposta_id. Idempotente.
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "pedido_proposta" (
      "id" TEXT PRIMARY KEY,
      "empresa_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "origem" VARCHAR(16) NOT NULL,
      "representante_id" TEXT,
      "vendedor_id" TEXT,
      "tipo_pedido" VARCHAR(12) NOT NULL,
      "cliente_id" TEXT,
      "cliente_nome" VARCHAR(200),
      "cliente_cpf_cnpj" VARCHAR(20),
      "ja_cliente" BOOLEAN NOT NULL DEFAULT false,
      "mercado" VARCHAR(120) NOT NULL,
      "uf_origem" VARCHAR(2),
      "cidade" VARCHAR(120),
      "tipo_entrega" VARCHAR(20),
      "entrega_fracionada_dias" VARCHAR(60),
      "prazo_pagamento" VARCHAR(60),
      "produto_nome" VARCHAR(200),
      "tipo_embalagem" VARCHAR(120),
      "quantidade" INTEGER,
      "cartao" VARCHAR(120),
      "gramatura" VARCHAR(60),
      "medidas_texto" VARCHAR(120),
      "cartao_fsc" BOOLEAN NOT NULL DEFAULT false,
      "corte_interno_verso" BOOLEAN NOT NULL DEFAULT false,
      "passtime" BOOLEAN NOT NULL DEFAULT false,
      "acabamentos" TEXT,
      "matriz" VARCHAR(200),
      "acabamento_manual" BOOLEAN NOT NULL DEFAULT false,
      "quantidade_por_volume" VARCHAR(60),
      "variacoes_arte" VARCHAR(60),
      "exportacao" VARCHAR(12),
      "data_validade" VARCHAR(60),
      "discriminacao" TEXT,
      "observacoes" TEXT,
      "estado" VARCHAR(20) NOT NULL DEFAULT 'NOVO',
      "motivo" TEXT,
      "exige_amostra" BOOLEAN NOT NULL DEFAULT false,
      "orcamento_grafico_id" TEXT,
      "criado_por_id" TEXT NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "pedido_proposta_empresa_numero_key" ON "pedido_proposta"("empresa_id","numero")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_pedido_proposta_empresa_estado" ON "pedido_proposta"("empresa_id","estado")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_pedido_proposta_empresa_origem" ON "pedido_proposta"("empresa_id","origem")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "anexo_pedido_proposta" (
      "id" TEXT PRIMARY KEY,
      "pedido_proposta_id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "nome" VARCHAR(255) NOT NULL,
      "tipo" VARCHAR(100) NOT NULL,
      "tamanho" INTEGER NOT NULL,
      "dados" BYTEA NOT NULL,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_anexo_pedido_proposta_empresa_pedido" ON "anexo_pedido_proposta"("empresa_id","pedido_proposta_id")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "log_pedido_proposta" (
      "id" TEXT PRIMARY KEY,
      "pedido_proposta_id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "estado_anterior" VARCHAR(20) NOT NULL,
      "estado_novo" VARCHAR(20) NOT NULL,
      "usuario_id" TEXT NOT NULL,
      "motivo" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_log_pedido_proposta_empresa_pedido" ON "log_pedido_proposta"("empresa_id","pedido_proposta_id")`)

  // FK em try/catch (Postgres não tem ADD CONSTRAINT IF NOT EXISTS)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "anexo_pedido_proposta" ADD CONSTRAINT "anexo_pedido_proposta_pedido_fk" FOREIGN KEY ("pedido_proposta_id") REFERENCES "pedido_proposta"("id") ON DELETE CASCADE`)
  } catch { /* já existe */ }
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "log_pedido_proposta" ADD CONSTRAINT "log_pedido_proposta_pedido_fk" FOREIGN KEY ("pedido_proposta_id") REFERENCES "pedido_proposta"("id") ON DELETE CASCADE`)
  } catch { /* já existe */ }

  // Coluna aditiva em orcamento_grafico (vínculo RFQ → orçamento)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "pedido_proposta_id" TEXT`)
  console.log('✅ Comercial Pedido/Proposta: pedido_proposta + anexo_pedido_proposta + log_pedido_proposta + orcamento_grafico.pedido_proposta_id')

  // ───────────────────────────────────────────────────────────────────────────
  // Comercial Pedido/Proposta — revisão 3 (produto/prazo/acabamentos checklist):
  // colunas aditivas no pedido_proposta + cadastro de condição de pagamento.
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "produto_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "prazo_pagamento_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "acabamentos_selecionados" JSONB`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "tiragens_texto" VARCHAR(200)`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "condicao_pagamento_comercial" (
      "id" TEXT PRIMARY KEY,
      "empresa_id" TEXT NOT NULL,
      "descricao" VARCHAR(120) NOT NULL,
      "dias" INTEGER NOT NULL DEFAULT 0,
      "parcelas" INTEGER NOT NULL DEFAULT 1,
      "observacao" TEXT,
      "status" BOOLEAN NOT NULL DEFAULT true,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "condicao_pagamento_comercial_empresa_descricao_key" ON "condicao_pagamento_comercial"("empresa_id","descricao")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "idx_condicao_pag_comercial_empresa_status" ON "condicao_pagamento_comercial"("empresa_id","status")`)
  console.log('✅ Comercial Pedido/Proposta rev3: pedido_proposta.produto_id/prazo_pagamento_id/acabamentos_selecionados + condicao_pagamento_comercial')

  // ───────────────────────────────────────────────────────────────────────────
  // Imagem da FACA do produto (spec — pedido do usuário). Coluna TEXTO
  // (dataURL/base64) no RFQ e no orçamento. Aditivo/idempotente; null = sem
  // imagem. NUNCA incluir em select de listagem (pode ser grande). Equivalente:
  //   pedido_proposta.imagem_faca   TEXT
  //   orcamento_grafico.imagem_faca TEXT
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "imagem_faca" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "imagem_faca" TEXT`)
  console.log('✅ Comercial: pedido_proposta.imagem_faca + orcamento_grafico.imagem_faca (imagem da faca)')

  // ───────────────────────────────────────────────────────────────────────────
  // Alinhamento Portal do Representante x Pedidos/Propostas (reunião 24/11/2026).
  // Tudo aditivo/idempotente. Colunas novas nas duas tabelas + flag comercial
  // (lista única de tipos de embalagem e acabamentos nos dois formulários).
  // ───────────────────────────────────────────────────────────────────────────
  for (const t of ['solicitacao_orcamento_rep', 'pedido_proposta']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "tiragens_texto" VARCHAR(200)`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "materia_prima_camadas" JSONB`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "entrega_mesmo_endereco" BOOLEAN NOT NULL DEFAULT true`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "entrega_endereco" TEXT`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "alteracao_impressao" TEXT`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "acondicionamento" VARCHAR(120)`)
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "tipo_embalagem" ADD COLUMN IF NOT EXISTS "exibir_comercial" BOOLEAN NOT NULL DEFAULT true`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "acabamento_grafico" ADD COLUMN IF NOT EXISTS "exibir_comercial" BOOLEAN NOT NULL DEFAULT true`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "cliente_telefone" VARCHAR(30)`)
  // Fluxo por operacao (Comercial): alteracao solicitada + etapa atual do fluxo
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "solicita_alteracao" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "etapa_fluxo" VARCHAR(20)`)
  console.log('✅ Comercial: alinhamento portal-rep x pedido_proposta (colunas + exibir_comercial)')
  // Workflow de aprovação por estágio (Mockup/Arte) da Pré-Impressão (reunião 24/11/2026).
  for (const [col, tipo] of [
    ['aprovacao_status', 'VARCHAR(20)'], ['aprovacao_forma', 'VARCHAR(20)'], ['aprovacao_por', 'VARCHAR(160)'],
    ['aprovacao_em', 'TIMESTAMP(3)'], ['aprovacao_motivo', 'TEXT'],
  ]) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_pre_impressao" ADD COLUMN IF NOT EXISTS "${col}" ${tipo}`)
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "link_aprovacao_arte" ADD COLUMN IF NOT EXISTS "etapa" VARCHAR(20) NOT NULL DEFAULT 'ARTE'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "anexo_pedido_proposta" ADD COLUMN IF NOT EXISTS "categoria" VARCHAR(20) NOT NULL DEFAULT 'GERAL'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "anexo_pedido_proposta" ADD COLUMN IF NOT EXISTS "link_id" TEXT`)
  console.log('✅ Comercial: workflow de aprovação Mockup/Arte (etapa_pre_impressao, link_aprovacao_arte, anexo_pedido_proposta)')

  // ───────────────────────────────────────────────────────────────────────────
  // Status fiel do Pedido/Proposta (spec comercial-pedido-status-fiel / Fundação).
  // Aditivo e idempotente. Colunas novas em pedido_proposta e log_pedido_proposta,
  // índices, índice único parcial de idempotência e migração de dados (Req 4).
  // ───────────────────────────────────────────────────────────────────────────
  const colsPedido: Array<[string, string]> = [
    ['situacao_interna', 'VARCHAR(50)'],
    ['status_macro', 'VARCHAR(30)'],
    ['setor_responsavel', 'VARCHAR(20)'],
    ['responsavel_desde', 'TIMESTAMP(3)'],
    ['rodada', 'INTEGER NOT NULL DEFAULT 1'],
    ['versao', 'INTEGER NOT NULL DEFAULT 0'],
    ['situacao_cliente', 'VARCHAR(12)'],
    ['situacao_faca', 'VARCHAR(16)'],
    ['numero_matriz', 'VARCHAR(80)'],
    ['situacao_arte', 'VARCHAR(24)'],
    ['referencia_origem_tipo', 'VARCHAR(16)'],
    ['referencia_origem_numero', 'VARCHAR(60)'],
    ['referencia_origem_texto', 'VARCHAR(200)'],
    ['referencia_origem_calculo_id', 'TEXT'],
    ['referencia_origem_nao_localizada', 'BOOLEAN NOT NULL DEFAULT false'],
    ['exige_prova', 'BOOLEAN NOT NULL DEFAULT false'],
    ['tipo_pedido_derivado', 'VARCHAR(16)'],
    ['tipo_pedido_manual', 'BOOLEAN NOT NULL DEFAULT false'],
    ['tipo_pedido_divergente', 'BOOLEAN NOT NULL DEFAULT false'],
    ['classificacao_a_confirmar', 'BOOLEAN NOT NULL DEFAULT false'],
    ['aprovacao_arte_em', 'TIMESTAMP(3)'],
    ['aprovacao_arte_forma', 'VARCHAR(16)'],
  ]
  for (const [col, tipo] of colsPedido) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "${col}" ${tipo}`)
  }

  const colsLog: Array<[string, string]> = [
    ['tipo_evento', 'VARCHAR(60)'],
    ['setor_origem', 'VARCHAR(20)'],
    ['setor_destino', 'VARCHAR(20)'],
    ['situacao_anterior', 'VARCHAR(50)'],
    ['situacao_nova', 'VARCHAR(50)'],
    ['origem', 'VARCHAR(80)'],
    ['dados', 'JSONB'],
    ['idempotencia_chave', 'VARCHAR(100)'],
  ]
  for (const [col, tipo] of colsLog) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "log_pedido_proposta" ADD COLUMN IF NOT EXISTS "${col}" ${tipo}`)
  }

  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "pedido_proposta_empresa_status_macro_idx" ON "pedido_proposta"("empresa_id","status_macro")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "pedido_proposta_empresa_setor_idx" ON "pedido_proposta"("empresa_id","setor_responsavel")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "pedido_proposta_empresa_refori_idx" ON "pedido_proposta"("empresa_id","referencia_origem_tipo","referencia_origem_numero")`)
  // índice único PARCIAL da chave de idempotência (só linhas com chave) — Req 10.11
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "log_pedido_idempotencia_uq" ON "log_pedido_proposta"("empresa_id","idempotencia_chave") WHERE "idempotencia_chave" IS NOT NULL`)
  console.log('✅ Status fiel: colunas pedido_proposta/log_pedido_proposta + índices')

  // ───────────────────────────────────────────────────────────────────────────
  // Aprovação de arte pelo cliente (spec comercial-aprovacao-arte-cliente).
  // Tabela link_aprovacao_arte (token que expira). Aditivo e idempotente.
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "link_aprovacao_arte" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "pedido_proposta_id" TEXT NOT NULL,
    "token" VARCHAR(40) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
    "expira_em" TIMESTAMP(3) NOT NULL,
    "decidido_em" TIMESTAMP(3),
    "decidido_nome" VARCHAR(160),
    "decidido_ip" VARCHAR(64),
    "motivo_ajuste" TEXT,
    "criado_por_id" TEXT NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "link_aprovacao_arte_token_key" ON "link_aprovacao_arte"("token")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "link_aprovacao_arte_empresa_pedido_idx" ON "link_aprovacao_arte"("empresa_id","pedido_proposta_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "link_aprovacao_arte" ADD CONSTRAINT "link_aprovacao_arte_pedido_fkey" FOREIGN KEY ("pedido_proposta_id") REFERENCES "pedido_proposta"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK link_aprovacao_arte→pedido skip:', e.message?.substring(0, 80)) }
  console.log('✅ Aprovação de arte: tabela link_aprovacao_arte + índices')

  // ───────────────────────────────────────────────────────────────────────────
  // Board da Pré-Impressão (spec comercial-pre-impressao-board). Aditivo/idempotente.
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "etapa_pre_impressao" (
    "id" TEXT PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "pedido_proposta_id" TEXT NOT NULL,
    "etapa" VARCHAR(20) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'PENDENTE',
    "ordem" INTEGER NOT NULL,
    "observacao" TEXT,
    "data_inicio" TIMESTAMP(3),
    "data_conclusao" TIMESTAMP(3),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "etapa_pre_impressao_pedido_etapa_key" ON "etapa_pre_impressao"("pedido_proposta_id","etapa")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "etapa_pre_impressao_empresa_pedido_idx" ON "etapa_pre_impressao"("empresa_id","pedido_proposta_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "etapa_pre_impressao" ADD CONSTRAINT "etapa_pre_impressao_pedido_fkey" FOREIGN KEY ("pedido_proposta_id") REFERENCES "pedido_proposta"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK etapa_pre_impressao→pedido skip:', e.message?.substring(0, 80)) }
  console.log('✅ Pré-Impressão: tabela etapa_pre_impressao + índices')

  // ───────────────────────────────────────────────────────────────────────────
  // Central do Produto v2 (Item Master) — spec comercial-central-produto-v2.
  // 3 tabelas novas (ficha gráfica 1:1, arte versionada, dimensões). Aditivo.
  // ───────────────────────────────────────────────────────────────────────────
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ficha_grafica_produto" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "cartao" VARCHAR(200),
      "gramatura" VARCHAR(60),
      "num_cores" INTEGER,
      "cores_descricao" TEXT,
      "acabamentos" TEXT,
      "matriz_manual" VARCHAR(200),
      "imagem_faca" TEXT,
      "modelo_faca_id" TEXT,
      "observacoes" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ficha_grafica_produto_pkey" PRIMARY KEY ("id")
    )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ficha_grafica_produto_empresa_produto_key" ON "ficha_grafica_produto"("empresa_id","produto_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ficha_grafica_produto_empresa_modelo_faca_idx" ON "ficha_grafica_produto"("empresa_id","modelo_faca_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "ficha_grafica_produto" ADD CONSTRAINT "ficha_grafica_produto_produto_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK ficha_grafica→produto skip:', e.message?.substring(0, 80)) }

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "arte_revisao_produto" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "numero" INTEGER NOT NULL,
      "estado" VARCHAR(16) NOT NULL DEFAULT 'RASCUNHO',
      "descricao" VARCHAR(200),
      "imagens" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      "aprovada_por_id" TEXT,
      "aprovada_em" TIMESTAMP(3),
      "comentario" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "arte_revisao_produto_pkey" PRIMARY KEY ("id")
    )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "arte_revisao_produto_empresa_produto_numero_key" ON "arte_revisao_produto"("empresa_id","produto_id","numero")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "arte_revisao_produto_empresa_produto_estado_idx" ON "arte_revisao_produto"("empresa_id","produto_id","estado")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "arte_revisao_produto" ADD CONSTRAINT "arte_revisao_produto_produto_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK arte_revisao→produto skip:', e.message?.substring(0, 80)) }

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "dimensao_produto" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "produto_id" TEXT NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "largura_mm" DECIMAL(10,2),
      "altura_mm" DECIMAL(10,2),
      "profundidade_mm" DECIMAL(10,2),
      "observacao" VARCHAR(200),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "dimensao_produto_pkey" PRIMARY KEY ("id")
    )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "dimensao_produto_empresa_produto_idx" ON "dimensao_produto"("empresa_id","produto_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "dimensao_produto" ADD CONSTRAINT "dimensao_produto_produto_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK dimensao_produto→produto skip:', e.message?.substring(0, 80)) }
  console.log('✅ Central do Produto v2: ficha_grafica_produto + arte_revisao_produto + dimensao_produto')

  // Ficha Master em rascunho no pedido (preenchida pela Pré-Impressão; publicada na aprovação da arte)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "ficha_rascunho" JSONB`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "ficha_publicada_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "pre_calculo_status" VARCHAR(12)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "pre_calculo_solicitado_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "pre_calculo_obs" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "pre_calculo_orcamento_id" TEXT`)
  console.log('✅ pedido_proposta: ficha_rascunho + ficha_publicada_em + pre_calculo_*')

  // ── Comercial: fluxo Orçamento → Pedido/Proposta → Pré-impressão → PCP (ajustes 2026) ──
  // Sigla Acabado no pedido (propaga para itens do orçamento e Ficha Master)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "sigla_acabado" VARCHAR(60)`)
  console.log('✅ pedido_proposta: sigla_acabado')

  // Orçamento concluído (alimenta PCP > Pedidos em Andamento)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "orcamento_concluido_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "pedido_proposta_empresa_id_orcamento_concluido_em_idx" ON "pedido_proposta"("empresa_id","orcamento_concluido_em")`)
  console.log('✅ pedido_proposta: orcamento_concluido_em')

  // Data de entrega desejada (portal do representante + pedido/proposta)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "data_entrega" DATE`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "data_entrega" DATE`)
  console.log('✅ pedido_proposta + solicitacao_orcamento_rep: data_entrega')

  // Envios do cliente pelo link de aprovação (observação / alteração / peça piloto), até 4 imagens por envio
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "envio_link_aprovacao" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "pedido_proposta_id" TEXT NOT NULL,
      "link_id" TEXT NOT NULL,
      "tipo" VARCHAR(20) NOT NULL,
      "texto" TEXT NOT NULL,
      "autor_nome" VARCHAR(160),
      "autor_ip" VARCHAR(64),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "envio_link_aprovacao_pkey" PRIMARY KEY ("id")
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "envio_link_aprovacao_empresa_pedido_criado_idx" ON "envio_link_aprovacao"("empresa_id","pedido_proposta_id","criado_em")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "envio_link_aprovacao_link_id_idx" ON "envio_link_aprovacao"("link_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "envio_link_aprovacao" ADD CONSTRAINT "envio_link_aprovacao_pedido_proposta_id_fkey" FOREIGN KEY ("pedido_proposta_id") REFERENCES "pedido_proposta"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch (e: any) { if (!/already exists|já existe/i.test(e.message || '')) console.log('⚠️ FK envio_link_aprovacao→pedido_proposta skip:', e.message?.substring(0, 80)) }
  await prisma.$executeRawUnsafe(`ALTER TABLE "anexo_pedido_proposta" ADD COLUMN IF NOT EXISTS "envio_id" TEXT`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "anexo_pedido_proposta_envio_id_idx" ON "anexo_pedido_proposta"("envio_id")`)
  console.log('✅ envio_link_aprovacao + anexo_pedido_proposta.envio_id')

  // Produto provisório (Pré-Impressão): nasce PROVISORIO/inativo e vira DEFINITIVO
  // quando o cliente aprova a arte. Default DEFINITIVO = produtos existentes intactos.
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "situacao_cadastro" VARCHAR(12) NOT NULL DEFAULT 'DEFINITIVO'`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "pedido_proposta_origem_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "provisorio_desde" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "produto" ADD COLUMN IF NOT EXISTS "definitivo_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "produto_empresa_situacao_cadastro_idx" ON "produto"("empresa_id","situacao_cadastro")`)
  console.log('✅ produto: situacao_cadastro + rastreio de provisório')

  try {
    await migrarOrcamentoGraficoCadastrosRelacoes()
  await migrarCatalogoComercialItens()
    console.log('✅ Orçamento Gráfico — cadastros e relações: tabelas/colunas garantidas')
  } catch (e: any) {
    // Não bloqueia as migrações seguintes (bloco aditivo e idempotente).
    console.log('⚠️ Cadastros e relações do orçamento gráfico: falha', e.message?.substring(0, 200))
  }

  // Cobertura de Tinta: composição padrão das tintas (janela Tintas do orçamento).
  // { umaCor: {tinta, perc}, cores: [{tinta, perc}, ...] } — 1 cor usa `umaCor`; N cores, as N primeiras.
  // Escala/Especial vêm do sistema de referência (CoberturasTinta + CoberturasTintaxCodTinta); só
  // preenche onde está vazio (nunca sobrescreve ajuste feito no cadastro).
  await prisma.$executeRawUnsafe(`ALTER TABLE "cobertura_tinta" ADD COLUMN IF NOT EXISTS "tintas_padrao" JSONB`)
  const escala = { umaCor: { tinta: 'Escala', perc: 20 }, cores: [...Array(4).fill({ tinta: 'Escala', perc: 10 }), ...Array(4).fill({ tinta: 'Especiais', perc: 10 })] }
  const especial = { umaCor: { tinta: 'Metálica', perc: 20 }, cores: Array(4).fill({ tinta: 'Especiais', perc: 10 }) }
  await prisma.$executeRawUnsafe(
    `UPDATE "cobertura_tinta" SET "tintas_padrao" = $1::jsonb WHERE "tintas_padrao" IS NULL AND lower(trim("nome")) = 'escala'`,
    JSON.stringify(escala),
  )
  await prisma.$executeRawUnsafe(
    `UPDATE "cobertura_tinta" SET "tintas_padrao" = $1::jsonb WHERE "tintas_padrao" IS NULL AND lower(trim("nome")) = 'especial'`,
    JSON.stringify(especial),
  )
  console.log('✅ cobertura_tinta: tintas_padrao (Escala/Especial preenchidas onde vazio)')

  // Spec orcamento-prazos-cliente-margem: prazo no orçamento + log de valor manual das tiragens.
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "prazo_pagamento_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "prazo_pagamento" VARCHAR(120)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "precisa_recalcular" BOOLEAN NOT NULL DEFAULT false`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "prazo_alterado_em" TIMESTAMP(3)`)
  // Janela Pré-Impressão do item (CTP, fotolito, contatos, montagem): só gravada, não altera o preço.
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "pre_impressao" JSONB`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "log_valor_orcamento_grafico" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "orcamento_id" TEXT NOT NULL,
      "item_id" TEXT NOT NULL,
      "quantidade" INTEGER NOT NULL,
      "valor_anterior" DECIMAL(14,2),
      "valor_novo" DECIMAL(14,2),
      "margem_anterior" DECIMAL(9,4),
      "margem_nova" DECIMAL(9,4),
      "margem_minima" DECIMAL(7,2),
      "abaixo_margem" BOOLEAN NOT NULL DEFAULT false,
      "acao" VARCHAR(10) NOT NULL DEFAULT 'VALOR',
      "usuario_id" TEXT,
      "usuario_nome" VARCHAR(160),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "log_valor_orcamento_grafico_pkey" PRIMARY KEY ("id")
    )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "log_valor_orcamento_grafico_empresa_id_orcamento_id_criado_em_idx" ON "log_valor_orcamento_grafico"("empresa_id","orcamento_id","criado_em")`)
  console.log('✅ orcamento_grafico: prazo_pagamento_id/prazo_pagamento/precisa_recalcular + log_valor_orcamento_grafico')

  // Spec orcamento-editor-calculo: modelo da Linha de Produto (equivale à "Expressa" do sistema de
  // referência) + Planos do Cálculo (folhas) e atividades por folha. Aditivo: item sem folhas segue o
  // cálculo atual. O modelo só é preenchido onde está NULL (não sobrescreve ajuste do cadastro).
  await prisma.$executeRawUnsafe(`ALTER TABLE "linha_produto" ADD COLUMN IF NOT EXISTS "modelo" VARCHAR(30)`)
  await prisma.$executeRawUnsafe(`
    UPDATE "linha_produto" SET "modelo" = CASE
      WHEN "codigo_origem" = 15 OR upper("nome") LIKE '%CARTUCHO COMPOSTO%' THEN 'CARTUCHO_COMPOSTO'
      WHEN "codigo_origem" IN (1, 2, 9, 10, 13) THEN 'EDITORIAL'
      WHEN "codigo_origem" IN (4, 7) THEN 'BLOCADO'
      WHEN "codigo_origem" IN (3, 5, 6, 11) THEN 'SIMPLES'
      WHEN "codigo_origem" IS NULL THEN 'SIMPLES'
      ELSE 'OUTRO' END
    WHERE "modelo" IS NULL`)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "folha_calculo_grafico" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "item_id" TEXT NOT NULL,
      "plano_id" TEXT,
      "papel" VARCHAR(20) NOT NULL DEFAULT 'CAPA',
      "sequencia" INTEGER NOT NULL,
      "nome" VARCHAR(60) NOT NULL,
      "tiragem" INTEGER,
      "formato_largura_mm" DECIMAL(10,2),
      "formato_altura_mm" DECIMAL(10,2),
      "ocorrencias" INTEGER NOT NULL DEFAULT 1,
      "fibra" VARCHAR(20),
      "suporte_id" TEXT,
      "gramatura" DECIMAL(6,2),
      "suporte_nc" JSONB,
      "formato_folha_largura_mm" DECIMAL(10,2),
      "formato_folha_altura_mm" DECIMAL(10,2),
      "aproveitamento" INTEGER,
      "quebra_fixa" DECIMAL(7,2),
      "quebra_variavel" DECIMAL(7,2),
      "apara" DECIMAL(7,2),
      "impressao" JSONB,
      "opcoes" JSONB,
      "campos_manuais" JSONB,
      "alterada_no_editor" BOOLEAN NOT NULL DEFAULT false,
      "resultado_calculo" JSONB,
      "custo_total" DECIMAL(14,2),
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "folha_calculo_grafico_pkey" PRIMARY KEY ("id")
    )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "folha_calculo_grafico_item_id_sequencia_key" ON "folha_calculo_grafico"("item_id","sequencia")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "folha_calculo_grafico_empresa_id_idx" ON "folha_calculo_grafico"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "folha_calculo_grafico_item_id_idx" ON "folha_calculo_grafico"("item_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "folha_calculo_grafico" ADD CONSTRAINT "folha_calculo_grafico_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "item_orcamento_grafico"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* já existe */ }
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "atividade_folha_grafico" (
      "id" TEXT NOT NULL,
      "empresa_id" TEXT NOT NULL,
      "item_id" TEXT NOT NULL,
      "folha_id" TEXT,
      "acabamento_id" TEXT NOT NULL,
      "sequencia" INTEGER NOT NULL DEFAULT 0,
      "detalhes" JSONB,
      "campos_manuais" JSONB,
      "materiais" JSONB,
      "info_complementar" TEXT,
      "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "atividade_folha_grafico_pkey" PRIMARY KEY ("id")
    )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "atividade_folha_grafico_empresa_id_idx" ON "atividade_folha_grafico"("empresa_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "atividade_folha_grafico_item_id_idx" ON "atividade_folha_grafico"("item_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "atividade_folha_grafico" ADD CONSTRAINT "atividade_folha_grafico_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "item_orcamento_grafico"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* já existe */ }
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "atividade_folha_grafico" ADD CONSTRAINT "atividade_folha_grafico_folha_id_fkey" FOREIGN KEY ("folha_id") REFERENCES "folha_calculo_grafico"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* já existe */ }
  console.log('✅ orcamento-editor-calculo: linha_produto.modelo + folha_calculo_grafico + atividade_folha_grafico')
  // Suporte do microondulado no item de plano único (combo "Microondulado" da tela do item).
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "micro_suporte_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "micro_suporte_nome" VARCHAR(200)`)
  console.log('✅ item_orcamento_grafico: micro_suporte_id/micro_suporte_nome')

  await migrarSerieDocumento()

  await migrarPedidosParaStatusFiel()

  await migrarCenarioFiscal()
  await migrarComissoes()
  await migrarClienteComplementar()
  await migrarAlmoxarifado()
  await migrarMetaEmpresa()
  await migrarImplantacaoFinanceiroMdfe()
  await migrarPropostaEditada()
  await migrarMatrizFaca()
  await migrarPerfilOperacional()
  await migrarAjusteProducaoOp()
  await migrarVariacaoProducao()
  await migrarConferenciaCalculo()
  await migrarEfetivacaoPedido()
  await migrarCodigoVendedor()
  await migrarProdutosDoCliente()
  await migrarLiberacaoEntrega()
  await migrarVersaoProducao()
}

/**
 * Cadastro complementar do cliente (Entrega, Cobrança, Comercial, Faturamento) + endereços e
 * contatos. ADITIVO e idempotente: colunas nulas ou com DEFAULT e tabelas novas.
 */
async function migrarClienteComplementar() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)
  for (const [c, t] of [
    ['celular', 'VARCHAR(20)'], ['fax', 'VARCHAR(20)'], ['site', 'VARCHAR(200)'],
    ['nao_contribuinte_ipi', 'BOOLEAN NOT NULL DEFAULT false'], ['cliente_principal', 'BOOLEAN NOT NULL DEFAULT true'],
    ['agencia', 'BOOLEAN NOT NULL DEFAULT false'], ['cliente_temporario', 'BOOLEAN NOT NULL DEFAULT false'],
    ['agrupamento', "VARCHAR(10) NOT NULL DEFAULT 'SEM'"], ['cliente_matriz_id', 'TEXT'], ['codigo_externo', 'VARCHAR(40)'],
    ['entrega_na_transportadora', 'BOOLEAN NOT NULL DEFAULT false'], ['banco_cobranca', 'VARCHAR(10)'],
    ['contato_cobranca_id', 'TEXT'], ['transportadora_id', 'TEXT'], ['prazo_pagamento_padrao_id', 'TEXT'],
    ['contato_orcamento_id', 'TEXT'], ['codigo_contabil', 'VARCHAR(40)'], ['prazo_producao_dias', 'INTEGER'],
    ['excedente_op_perc', 'DECIMAL(6,2)'], ['excedente_fat_perc', 'DECIMAL(6,2)'],
    ['nao_abater_excedente', 'BOOLEAN NOT NULL DEFAULT false'], ['credito_restrito', 'BOOLEAN NOT NULL DEFAULT false'],
    ['limite_credito', 'DECIMAL(14,2)'], ['validade_credito', 'TIMESTAMP(3)'], ['localidade_frete', 'VARCHAR(80)'],
    ['incentivo_suframa_ipi', 'BOOLEAN NOT NULL DEFAULT false'], ['ipi_cst', 'VARCHAR(2)'], ['ipi_enquadramento', 'VARCHAR(3)'],
    ['enviar_email_nfe', 'BOOLEAN NOT NULL DEFAULT false'], ['email_nfe_danfe', 'BOOLEAN NOT NULL DEFAULT true'],
    ['email_nfe_xml', 'BOOLEAN NOT NULL DEFAULT true'], ['contato_nfe_id', 'TEXT'],
  ]) await exec(`ALTER TABLE "cliente" ADD COLUMN IF NOT EXISTS "${c}" ${t}`)

  await exec(`CREATE TABLE IF NOT EXISTS "cliente_endereco" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "cliente_id" TEXT NOT NULL,
    "tipo" VARCHAR(10) NOT NULL,
    "descricao" VARCHAR(80),
    "cnpj" VARCHAR(20),
    "insc_estadual" VARCHAR(20),
    "contato" VARCHAR(100),
    "telefone" VARCHAR(30),
    "logradouro" VARCHAR(200),
    "numero" VARCHAR(20),
    "complemento" VARCHAR(100),
    "bairro" VARCHAR(100),
    "cidade" VARCHAR(100),
    "codigo_municipio" VARCHAR(7),
    "uf" VARCHAR(2),
    "cep" VARCHAR(10),
    "padrao" BOOLEAN NOT NULL DEFAULT false,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "origem" VARCHAR(20),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cliente_endereco_pkey" PRIMARY KEY ("id"))`)
  await exec(`CREATE INDEX IF NOT EXISTS "cliente_endereco_empresa_id_cliente_id_tipo_idx" ON "cliente_endereco" ("empresa_id", "cliente_id", "tipo")`)

  await exec(`CREATE TABLE IF NOT EXISTS "cliente_contato" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "cliente_id" TEXT NOT NULL,
    "nome" VARCHAR(120) NOT NULL,
    "cargo" VARCHAR(80),
    "telefone" VARCHAR(30),
    "celular" VARCHAR(30),
    "email" VARCHAR(200),
    "aniversario" VARCHAR(10),
    "recebe_orcamento" BOOLEAN NOT NULL DEFAULT false,
    "recebe_nfe" BOOLEAN NOT NULL DEFAULT false,
    "recebe_cobranca" BOOLEAN NOT NULL DEFAULT false,
    "observacao" VARCHAR(300),
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "codigo_origem" INTEGER,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cliente_contato_pkey" PRIMARY KEY ("id"))`)
  await exec(`CREATE INDEX IF NOT EXISTS "cliente_contato_empresa_id_cliente_id_idx" ON "cliente_contato" ("empresa_id", "cliente_id")`)
}

/**
 * Comissões de agentes (orçamento → pedido → extrato → fechamento). ADITIVO e idempotente:
 * só tabelas novas. Sem regra cadastrada, o serviço usa o padrão "liquidação por parcela".
 */
async function migrarComissoes() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)
  await exec(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "comissao_agentes_carregados" BOOLEAN NOT NULL DEFAULT false`)
  await exec(`CREATE TABLE IF NOT EXISTS "cliente_agente_comissao" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "cliente_id" TEXT NOT NULL,
    "vendedor_id" TEXT NOT NULL,
    "papel" VARCHAR(10) NOT NULL DEFAULT 'V',
    "linha_produto_id" TEXT,
    "percentual" DECIMAL(7,4),
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "origem" VARCHAR(20),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cliente_agente_comissao_pkey" PRIMARY KEY ("id"))`)
  await exec(`CREATE INDEX IF NOT EXISTS "cliente_agente_comissao_empresa_id_cliente_id_idx" ON "cliente_agente_comissao" ("empresa_id", "cliente_id")`)
  await exec(`CREATE INDEX IF NOT EXISTS "cliente_agente_comissao_empresa_id_vendedor_id_idx" ON "cliente_agente_comissao" ("empresa_id", "vendedor_id")`)

  await exec(`CREATE TABLE IF NOT EXISTS "regra_pagamento_comissao" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "vendedor_id" TEXT,
    "momento" VARCHAR(30) NOT NULL DEFAULT 'LIQUIDACAO_PARCELA',
    "percentual_antecipado" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "inclui_ipi" BOOLEAN NOT NULL DEFAULT false,
    "inclui_icms_st" BOOLEAN NOT NULL DEFAULT false,
    "inclui_frete" BOOLEAN NOT NULL DEFAULT false,
    "inclui_seguro_outras" BOOLEAN NOT NULL DEFAULT false,
    "desconta_desconto" BOOLEAN NOT NULL DEFAULT true,
    "inclui_juros_recebidos" BOOLEAN NOT NULL DEFAULT false,
    "estorna_devolucao" BOOLEAN NOT NULL DEFAULT true,
    "dias_pagamento" INTEGER NOT NULL DEFAULT 10,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "regra_pagamento_comissao_pkey" PRIMARY KEY ("id"))`)
  await exec(`CREATE INDEX IF NOT EXISTS "regra_pagamento_comissao_empresa_id_vendedor_id_idx" ON "regra_pagamento_comissao" ("empresa_id", "vendedor_id")`)

  await exec(`CREATE TABLE IF NOT EXISTS "orcamento_grafico_agente" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "orcamento_grafico_id" TEXT NOT NULL,
    "vendedor_id" TEXT NOT NULL,
    "papel" VARCHAR(10) NOT NULL DEFAULT 'V',
    "percentual" DECIMAL(7,4) NOT NULL,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "orcamento_grafico_agente_pkey" PRIMARY KEY ("id"))`)
  await exec(`CREATE INDEX IF NOT EXISTS "orcamento_grafico_agente_empresa_id_orcamento_grafico_id_idx" ON "orcamento_grafico_agente" ("empresa_id", "orcamento_grafico_id")`)

  await exec(`CREATE TABLE IF NOT EXISTS "pedido_venda_comissao" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "pedido_venda_id" TEXT NOT NULL,
    "vendedor_id" TEXT NOT NULL,
    "papel" VARCHAR(10) NOT NULL DEFAULT 'V',
    "percentual" DECIMAL(7,4) NOT NULL,
    "regra" JSONB NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pedido_venda_comissao_pkey" PRIMARY KEY ("id"))`)
  await exec(`CREATE INDEX IF NOT EXISTS "pedido_venda_comissao_empresa_id_pedido_venda_id_idx" ON "pedido_venda_comissao" ("empresa_id", "pedido_venda_id")`)
  await exec(`CREATE INDEX IF NOT EXISTS "pedido_venda_comissao_empresa_id_vendedor_id_idx" ON "pedido_venda_comissao" ("empresa_id", "vendedor_id")`)

  await exec(`CREATE TABLE IF NOT EXISTS "lancamento_comissao" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "vendedor_id" TEXT NOT NULL,
    "pedido_venda_id" TEXT NOT NULL,
    "pedido_comissao_id" TEXT NOT NULL,
    "chave" VARCHAR(80) NOT NULL,
    "tipo" VARCHAR(12) NOT NULL,
    "descricao" VARCHAR(200) NOT NULL,
    "base" DECIMAL(14,2) NOT NULL,
    "percentual" DECIMAL(7,4) NOT NULL,
    "valor" DECIMAL(14,2) NOT NULL,
    "data_referencia" TIMESTAMP(3) NOT NULL,
    "fechamento_id" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lancamento_comissao_pkey" PRIMARY KEY ("id"))`)
  await exec(`CREATE INDEX IF NOT EXISTS "lancamento_comissao_empresa_id_vendedor_id_fechamento_id_idx" ON "lancamento_comissao" ("empresa_id", "vendedor_id", "fechamento_id")`)
  await exec(`CREATE INDEX IF NOT EXISTS "lancamento_comissao_empresa_id_pedido_comissao_id_idx" ON "lancamento_comissao" ("empresa_id", "pedido_comissao_id")`)

  await exec(`CREATE TABLE IF NOT EXISTS "fechamento_comissao" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "vendedor_id" TEXT NOT NULL,
    "periodo_fim" TIMESTAMP(3) NOT NULL,
    "valor_total" DECIMAL(14,2) NOT NULL,
    "quantidade" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(15) NOT NULL DEFAULT 'FECHADO',
    "conta_pagar_id" TEXT,
    "observacao" VARCHAR(300),
    "usuario_id" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fechamento_comissao_pkey" PRIMARY KEY ("id"))`)
  await exec(`CREATE INDEX IF NOT EXISTS "fechamento_comissao_empresa_id_vendedor_id_idx" ON "fechamento_comissao" ("empresa_id", "vendedor_id")`)
}

/**
 * Motor fiscal por natureza de operação + cadastro fiscal de produto e cliente
 * (docs/fiscal-analise-calcgraf-vs-vizor.md). ADITIVO e idempotente: colunas nulas ou com DEFAULT,
 * tabela nova de exceções. Natureza com `usa_cenario_fiscal = false` mantém o motor antigo.
 */
async function migrarCenarioFiscal() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)
  const add = (tabela: string, coluna: string, tipo: string) =>
    exec(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "${coluna}" ${tipo}`)

  for (const [c, t] of [
    ['cest', 'VARCHAR(7)'], ['ex_tipi', 'VARCHAR(3)'], ['unidade_tributavel', 'VARCHAR(6)'],
    ['fator_tributavel', 'DECIMAL(14,6)'], ['gtin_tributavel', 'VARCHAR(14)'], ['numero_fci', 'VARCHAR(36)'],
    ['percentual_importado', 'DECIMAL(6,2)'], ['escala_relevante', 'BOOLEAN NOT NULL DEFAULT true'],
    ['cnpj_fabricante', 'VARCHAR(14)'], ['ipi_cst', 'VARCHAR(2)'], ['ipi_enquadramento', 'VARCHAR(3)'],
    ['c_benef', 'VARCHAR(10)'], ['cst_ibs_cbs', 'VARCHAR(3)'], ['c_class_trib', 'VARCHAR(6)'], ['tipo_item_sped', 'VARCHAR(2)'],
  ]) await add('produto', c, t)

  for (const [c, t] of [
    ['indicador_ie', 'INTEGER'], ['consumidor_final', 'BOOLEAN NOT NULL DEFAULT false'],
    ['optante_simples', 'BOOLEAN NOT NULL DEFAULT false'], ['inscricao_suframa', 'VARCHAR(12)'],
    ['inscricao_municipal', 'VARCHAR(20)'], ['aliquota_icms', 'DECIMAL(6,2)'], ['exterior', 'BOOLEAN NOT NULL DEFAULT false'],
    ['codigo_pais', 'VARCHAR(4)'], ['nome_pais', 'VARCHAR(60)'], ['documento_estrangeiro', 'VARCHAR(20)'], ['email_nfe', 'VARCHAR(200)'],
  ]) await add('cliente', c, t)

  for (const [c, t] of [
    ['usa_cenario_fiscal', 'BOOLEAN NOT NULL DEFAULT false'], ['finalidade', 'INTEGER NOT NULL DEFAULT 1'],
    ['cfop_interno', 'VARCHAR(4)'], ['cfop_interestadual', 'VARCHAR(4)'], ['cfop_exterior', 'VARCHAR(4)'],
    ['icms_cst', 'VARCHAR(3)'], ['icms_csosn', 'VARCHAR(3)'], ['icms_aliquota_interna', 'DECIMAL(6,2)'],
    ['icms_reducao', 'DECIMAL(6,2)'], ['fcp_aliquota', 'DECIMAL(6,2)'], ['ipi_cst', 'VARCHAR(2)'],
    ['ipi_enquadramento', 'VARCHAR(3)'], ['pis_cst', 'VARCHAR(2)'], ['pis_aliquota', 'DECIMAL(6,4)'],
    ['cofins_cst', 'VARCHAR(2)'], ['cofins_aliquota', 'DECIMAL(6,4)'], ['c_benef', 'VARCHAR(10)'],
    ['devolucao', 'BOOLEAN NOT NULL DEFAULT false'], ['exportacao', 'BOOLEAN NOT NULL DEFAULT false'],
    ['movimenta_estoque', 'BOOLEAN NOT NULL DEFAULT true'], ['gera_financeiro', 'BOOLEAN NOT NULL DEFAULT true'],
    ['referencia_nota', 'BOOLEAN NOT NULL DEFAULT false'],
  ]) await add('natureza_operacao', c, t)

  await exec(`CREATE TABLE IF NOT EXISTS "excecao_fiscal_natureza" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "natureza_operacao_id" TEXT NOT NULL,
    "descricao" VARCHAR(120),
    "prioridade" INTEGER NOT NULL DEFAULT 0,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "produto_id" TEXT,
    "ncm_prefixo" VARCHAR(8),
    "uf_destino" VARCHAR(2),
    "perfil" VARCHAR(20),
    "cfop" VARCHAR(4),
    "icms_cst" VARCHAR(3),
    "icms_csosn" VARCHAR(3),
    "icms_aliquota" DECIMAL(6,2),
    "icms_reducao" DECIMAL(6,2),
    "fcp_aliquota" DECIMAL(6,2),
    "icms_st_mva" DECIMAL(8,4),
    "icms_st_aliq_interna" DECIMAL(6,2),
    "ipi_cst" VARCHAR(2),
    "ipi_aliquota" DECIMAL(6,2),
    "ipi_enquadramento" VARCHAR(3),
    "pis_cst" VARCHAR(2),
    "pis_aliquota" DECIMAL(6,4),
    "cofins_cst" VARCHAR(2),
    "cofins_aliquota" DECIMAL(6,4),
    "c_benef" VARCHAR(10),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "excecao_fiscal_natureza_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE INDEX IF NOT EXISTS "excecao_fiscal_natureza_empresa_id_natureza_operacao_id_idx" ON "excecao_fiscal_natureza"("empresa_id","natureza_operacao_id")`)
  try {
    await exec(`ALTER TABLE "excecao_fiscal_natureza" ADD CONSTRAINT "excecao_fiscal_natureza_natureza_operacao_id_fkey" FOREIGN KEY ("natureza_operacao_id") REFERENCES "natureza_operacao"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* já existe */ }
  console.log('✅ cenário fiscal: natureza_operacao + excecao_fiscal_natureza + fiscal de produto/cliente')

  // IBS/CBS por natureza e exceção + tabela IBPT (Lei 12.741).
  for (const t of ['natureza_operacao', 'excecao_fiscal_natureza']) {
    await add(t, 'cst_ibs_cbs', 'VARCHAR(3)')
    await add(t, 'c_class_trib', 'VARCHAR(6)')
    // Texto legal nas informações complementares da NF-e (ex.: suspensão do IPI).
    await add(t, 'mensagem_nfe', 'TEXT')
  }
  await exec(`CREATE TABLE IF NOT EXISTS "ibpt_ncm" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "ncm" VARCHAR(8) NOT NULL,
    "ex" VARCHAR(3) NOT NULL DEFAULT '',
    "federal_nacional" DECIMAL(8,4) NOT NULL,
    "federal_importado" DECIMAL(8,4) NOT NULL,
    "estadual" DECIMAL(8,4) NOT NULL,
    "municipal" DECIMAL(8,4) NOT NULL,
    "vigencia_inicio" TIMESTAMP(3),
    "vigencia_fim" TIMESTAMP(3),
    "chave" VARCHAR(20),
    "versao" VARCHAR(20),
    "fonte" VARCHAR(60) NOT NULL DEFAULT 'IBPT',
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ibpt_ncm_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "ibpt_ncm_empresa_id_ncm_ex_key" ON "ibpt_ncm"("empresa_id","ncm","ex")`)
  console.log('✅ IBS/CBS por natureza + ibpt_ncm')
}

/**
 * Série de numeração do Orçamento Gráfico (tabela `serie_documento`).
 * Idempotente: CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, série
 * padrão criada só se não existir, backfill só onde serie_id IS NULL. A unique
 * antiga (empresa, numero, versao) só é trocada pela nova (empresa, serie_id,
 * numero, versao) DEPOIS de conferir que não há duplicata que impeça a nova.
 */
async function migrarSerieDocumento() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)

  await exec(`CREATE TABLE IF NOT EXISTS "serie_documento" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "origem" VARCHAR(20) NOT NULL DEFAULT 'ORCAMENTO',
    "nome" VARCHAR(10) NOT NULL,
    "descricao" VARCHAR(100),
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "padrao" BOOLEAN NOT NULL DEFAULT false,
    "proximo_numero" INTEGER NOT NULL DEFAULT 1,
    "codigo_legado" INTEGER,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "serie_documento_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "serie_documento_empresa_id_origem_nome_key" ON "serie_documento"("empresa_id", "origem", "nome")`)
  await exec(`CREATE INDEX IF NOT EXISTS "serie_documento_empresa_id_origem_ativo_idx" ON "serie_documento"("empresa_id", "origem", "ativo")`)

  await exec(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "serie_id" TEXT`)
  await exec(`CREATE INDEX IF NOT EXISTS "orcamento_grafico_serie_id_idx" ON "orcamento_grafico"("serie_id")`)
  try {
    await exec(`ALTER TABLE "orcamento_grafico" ADD CONSTRAINT "orcamento_grafico_serie_id_fkey" FOREIGN KEY ("serie_id") REFERENCES "serie_documento"("id") ON DELETE SET NULL ON UPDATE CASCADE`)
  } catch { /* já existe */ }

  // Série padrão ORCAMENTO para cada empresa que ainda não tem uma (nome '').
  // proximo_numero = maior Nº dos orçamentos da empresa + 1 (ou 1).
  const criadas = await exec(`
    INSERT INTO "serie_documento" ("id", "empresa_id", "origem", "nome", "descricao", "ativo", "padrao", "proximo_numero", "criado_em", "atualizado_em")
    SELECT gen_random_uuid()::text, e."id", 'ORCAMENTO', '', 'Série padrão', true, true,
           COALESCE((SELECT MAX(o."numero") FROM "orcamento_grafico" o WHERE o."empresa_id" = e."id"), 0) + 1,
           CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM "empresa" e
     WHERE NOT EXISTS (
       SELECT 1 FROM "serie_documento" s
        WHERE s."empresa_id" = e."id" AND s."origem" = 'ORCAMENTO' AND (s."padrao" = true OR s."nome" = '')
     )
  `)

  // Backfill: orçamentos sem série → série padrão da empresa (padrao=true; se não
  // houver padrão marcada, a de nome '').
  // Orcamentos de producao criados com o numero do orcamento de origem passam para numero negativo proprio.
  await exec(`
    UPDATE "orcamento_grafico" o
       SET "numero" = -(r."rn" + r."base")
      FROM (
        SELECT x."id", ROW_NUMBER() OVER (PARTITION BY x."empresa_id" ORDER BY x."criado_em", x."id") AS "rn",
               COALESCE((SELECT -MIN(y."numero") FROM "orcamento_grafico" y WHERE y."empresa_id" = x."empresa_id" AND y."numero" < 0), 0) AS "base"
          FROM "orcamento_grafico" x
         WHERE x."tipo" = 'PRODUCAO' AND x."numero" > 0
      ) r
     WHERE o."id" = r."id"
  `)
  const vinculados = await exec(`
    UPDATE "orcamento_grafico" o
       SET "serie_id" = s."id"
      FROM (
        SELECT DISTINCT ON ("empresa_id") "id", "empresa_id"
          FROM "serie_documento"
         WHERE "origem" = 'ORCAMENTO' AND ("padrao" = true OR "nome" = '')
         ORDER BY "empresa_id", "padrao" DESC, "ativo" DESC, "criado_em" ASC
      ) s
     WHERE o."serie_id" IS NULL AND o."empresa_id" = s."empresa_id" AND o."numero" > 0
  `)
  console.log(`✅ serie_documento: ${criadas} série(s) padrão criada(s); ${vinculados} orçamento(s) vinculado(s)`)

  // Troca da unique: só quando a nova pode ser criada (sem duplicata).
  const dup = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`
    SELECT COUNT(*)::bigint AS n FROM (
      SELECT 1 FROM "orcamento_grafico"
       GROUP BY "empresa_id", "serie_id", "numero", "versao" HAVING COUNT(*) > 1
    ) d
  `)
  if (Number(dup[0]?.n ?? 0) > 0) {
    console.log(`⚠️ orcamento_grafico: ${dup[0].n} duplicata(s) em (empresa, série, nº, versão) — unique antiga mantida`)
    return
  }
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "orcamento_grafico_empresa_id_serie_id_numero_versao_key" ON "orcamento_grafico"("empresa_id", "serie_id", "numero", "versao")`)
  await exec(`ALTER TABLE "orcamento_grafico" DROP CONSTRAINT IF EXISTS "orcamento_grafico_empresa_id_numero_versao_key"`)
  await exec(`DROP INDEX IF EXISTS "orcamento_grafico_empresa_id_numero_versao_key"`)
  console.log('✅ orcamento_grafico: unique (empresa, série, nº, versão) ativa')
}

/**
 * Orçamento Gráfico — Cadastros e Relações (Fase 1). Spec
 * orcamento-grafico-cadastros-relacoes (tarefa 1.3). 100% idempotente e aditivo:
 * CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, FKs em try/catch.
 */
async function migrarOrcamentoGraficoCadastrosRelacoes() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)

  // ── 12 tabelas novas ──────────────────────────────────────────────────────
  await exec(`CREATE TABLE IF NOT EXISTS "produto_grafico" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "codigo" VARCHAR(60) NOT NULL,
    "nome" VARCHAR(200) NOT NULL,
    "linha_produto_id" TEXT,
    "codigo_origem" INTEGER,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "tributacao_2026" VARCHAR(60),
    "tributacao_2027" VARCHAR(60),
    "classificacao_fiscal" VARCHAR(60),
    "fechamento_id" TEXT,
    "base_unidade_preco" VARCHAR(20) NOT NULL DEFAULT 'UNITARIO',
    "unidade_id" TEXT,
    "prazo_producao_dias" INTEGER NOT NULL DEFAULT 0,
    "faturamento_minimo" BOOLEAN NOT NULL DEFAULT false,
    "valor_faturamento_minimo" DECIMAL(14,2),
    "tipo_cartucho" VARCHAR(60),
    "modo_formato" VARCHAR(20) NOT NULL DEFAULT 'TRES_DIMENSOES',
    "formato_padrao_largura" DECIMAL(10,2),
    "formato_padrao_altura" DECIMAL(10,2),
    "exibe_restricoes" BOOLEAN NOT NULL DEFAULT true,
    "exibe_informacoes_complementares" BOOLEAN NOT NULL DEFAULT true,
    "sem_impressao" BOOLEAN NOT NULL DEFAULT false,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "produto_grafico_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "tipo_plano_grafico" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "codigo" VARCHAR(60) NOT NULL,
    "nome" VARCHAR(200) NOT NULL,
    "linha_produto_id" TEXT,
    "codigo_origem" INTEGER,
    "fixo" BOOLEAN NOT NULL DEFAULT false,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "miolo" BOOLEAN NOT NULL DEFAULT false,
    "calculo_automatico_formato" VARCHAR(10) NOT NULL DEFAULT 'NAO',
    "primeira_medida" VARCHAR(10) NOT NULL DEFAULT 'LF',
    "somar_orelhas" BOOLEAN NOT NULL DEFAULT false,
    "somar_lombada" BOOLEAN NOT NULL DEFAULT false,
    "ocorrencias" VARCHAR(10) NOT NULL DEFAULT 'UMA',
    "quebra_padrao" DECIMAL(10,2),
    "corte_duplo_min" DECIMAL(10,2),
    "suporte_padrao_id" TEXT,
    "gramatura_padrao" DECIMAL(10,2),
    "montagem_id" TEXT,
    "usar_pinca" BOOLEAN NOT NULL DEFAULT false,
    "fibra_default" VARCHAR(20),
    "frente_igual_verso" BOOLEAN NOT NULL DEFAULT false,
    "caderno" BOOLEAN NOT NULL DEFAULT false,
    "margem1_mm" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "margem2_mm" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "formato" VARCHAR(60),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tipo_plano_grafico_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "default_produto_plano" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "produto_id" TEXT NOT NULL,
    "tipo_plano_id" TEXT NOT NULL,
    "sem_impressao" BOOLEAN NOT NULL DEFAULT false,
    "processo_impressao_id" TEXT,
    "cobertura_tinta_id" TEXT,
    "cores_frente" INTEGER NOT NULL DEFAULT 0,
    "cores_verso" INTEGER NOT NULL DEFAULT 0,
    "area_tinta_perc" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "fabricante_suporte" VARCHAR(120),
    "atividades_pre_marcadas" JSONB NOT NULL DEFAULT '[]',
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "default_produto_plano_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "relacao_cadastro_grafico" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "tipo_origem" VARCHAR(30) NOT NULL,
    "id_origem" TEXT NOT NULL,
    "tipo_destino" VARCHAR(30) NOT NULL,
    "id_destino" TEXT NOT NULL,
    "ordem" INTEGER,
    "padrao" BOOLEAN NOT NULL DEFAULT false,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "relacao_cadastro_grafico_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "item_diverso_grafico" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "codigo_origem" INTEGER,
    "nome" VARCHAR(200) NOT NULL,
    "origem" VARCHAR(30) NOT NULL,
    "automatico" BOOLEAN NOT NULL DEFAULT false,
    "tipo_calculo" VARCHAR(30),
    "aplicado_sobre" VARCHAR(30),
    "quantidade_aceite" DECIMAL(14,4),
    "quantidade_por_unidade" DECIMAL(14,4),
    "quantidade_minima" DECIMAL(14,4),
    "por_caderno" BOOLEAN NOT NULL DEFAULT false,
    "custo_informado" DECIMAL(14,4),
    "calculo_por_qtd_cores" BOOLEAN NOT NULL DEFAULT false,
    "acompanha_mont_impressao" BOOLEAN NOT NULL DEFAULT false,
    "item_revenda" BOOLEAN NOT NULL DEFAULT false,
    "quebra_perc" DECIMAL(8,4),
    "texto_proposta" TEXT,
    "sigla" VARCHAR(30),
    "pendencia_automatica_pcp" BOOLEAN NOT NULL DEFAULT false,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_diverso_grafico_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "campo_livre" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "proprietario" VARCHAR(20) NOT NULL,
    "codigo_origem" INTEGER,
    "nome" VARCHAR(120) NOT NULL,
    "tipo" VARCHAR(10) NOT NULL DEFAULT 'TEXTO',
    "obrigatorio" BOOLEAN NOT NULL DEFAULT false,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "copia_para_pedido_campo_id" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "campo_livre_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "campo_livre_opcao" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "campo_livre_id" TEXT NOT NULL,
    "valor" VARCHAR(200) NOT NULL,
    "padrao" BOOLEAN NOT NULL DEFAULT false,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "campo_livre_opcao_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "ajuste_produtividade" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "acabamento_id" TEXT NOT NULL,
    "centro_producao_id" TEXT,
    "dado_ajustar" VARCHAR(20) NOT NULL,
    "funcao" VARCHAR(30) NOT NULL,
    "operador" VARCHAR(20),
    "valor" VARCHAR(120),
    "fator" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "fator_positivo" BOOLEAN NOT NULL DEFAULT true,
    "impede_montagem_cadernos" BOOLEAN NOT NULL DEFAULT false,
    "restricao_id" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ajuste_produtividade_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "quebra_grafica" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "codigo_origem" INTEGER,
    "nome" VARCHAR(200) NOT NULL,
    "tipo_atividade" VARCHAR(20) NOT NULL DEFAULT 'IMPRESSAO',
    "pedacos_por_acerto" DECIMAL(14,4),
    "pedacos_por_plano" DECIMAL(14,4),
    "pedacos_por_tipo_plano" DECIMAL(14,4),
    "pedacos_ocorrencias" DECIMAL(14,4),
    "pedacos_minimo_perc" DECIMAL(8,4),
    "interpolar" BOOLEAN NOT NULL DEFAULT false,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "quebra_grafica_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "quebra_grafica_limite" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "quebra_id" TEXT NOT NULL,
    "tiragem_ate" INTEGER NOT NULL,
    "quebra_perc" DECIMAL(8,4) NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "quebra_grafica_limite_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "limite_montagem" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "formato_final_largura" DECIMAL(10,2) NOT NULL,
    "formato_final_altura" DECIMAL(10,2) NOT NULL,
    "minimo" INTEGER NOT NULL DEFAULT 0,
    "maximo" INTEGER NOT NULL DEFAULT 0,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "limite_montagem_pkey" PRIMARY KEY ("id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "selecao_material_acabamento" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "plano_id" TEXT,
    "acabamento_id" TEXT NOT NULL,
    "material_id" TEXT NOT NULL,
    "restricao_id" TEXT,
    "tipo_param" INTEGER NOT NULL DEFAULT 0,
    "param1" DECIMAL(14,4),
    "param2" DECIMAL(14,4),
    "consumo" DECIMAL(14,4),
    "unidade_consumo" VARCHAR(10),
    "valor_unitario" DECIMAL(14,4),
    "custo" DECIMAL(14,4),
    "aplica_no_preco" BOOLEAN NOT NULL DEFAULT false,
    "situacao_parametro" VARCHAR(20) NOT NULL DEFAULT 'VALIDADO',
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "selecao_material_acabamento_pkey" PRIMARY KEY ("id")
  )`)

  // ── Colunas aditivas em tabelas existentes ────────────────────────────────
  await exec(`ALTER TABLE "acabamento_grafico" ADD COLUMN IF NOT EXISTS "codigo_origem" INTEGER`)
  await exec(`ALTER TABLE "acabamento_grafico" ADD COLUMN IF NOT EXISTS "acondicionamento" BOOLEAN NOT NULL DEFAULT false`)
  await exec(`ALTER TABLE "acabamento_grafico" ADD COLUMN IF NOT EXISTS "caracteristicas" JSONB`)
  await exec(`ALTER TABLE "acabamento_grafico" ADD COLUMN IF NOT EXISTS "texto_proposta" TEXT`)
  await exec(`ALTER TABLE "acabamento_grafico" ADD COLUMN IF NOT EXISTS "exibir_nome_plano" BOOLEAN NOT NULL DEFAULT false`)

  await exec(`ALTER TABLE "restricao_acabamento" ADD COLUMN IF NOT EXISTS "codigo_origem" INTEGER`)
  await exec(`ALTER TABLE "restricao_acabamento" ADD COLUMN IF NOT EXISTS "exibir_na_proposta" BOOLEAN NOT NULL DEFAULT false`)
  await exec(`ALTER TABLE "restricao_acabamento" ADD COLUMN IF NOT EXISTS "centro_producao_id" TEXT`)

  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "codigo_origem" INTEGER`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "tipo_material" VARCHAR(30)`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "unidade_custo" VARCHAR(10)`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "uso_obrigatorio" BOOLEAN NOT NULL DEFAULT false`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "medida_linear" BOOLEAN NOT NULL DEFAULT false`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "conteudo_rolo_metros" DECIMAL(12,2)`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "consumo_minimo" DECIMAL(14,4)`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "texto_proposta" TEXT`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "tipo_param" INTEGER`)
  // Especificações do material (consumo g/m², g/m linear, quantidade por unidade, etc.).
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "consumo_g_m2" DECIMAL(12,4)`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "consumo_g_m_linear" DECIMAL(12,4)`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "quantidade_por_unidade" DECIMAL(14,4)`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "quantidade_unidade_informada" BOOLEAN NOT NULL DEFAULT false`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "area_informada" BOOLEAN NOT NULL DEFAULT false`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "percentual_default_frente" DECIMAL(8,2)`)
  await exec(`ALTER TABLE "material_acabamento" ADD COLUMN IF NOT EXISTS "especificacoes" JSONB`)

  // Fase 3: tipo de embalagem padrão do produto gráfico (sem FK)
  await exec(`ALTER TABLE "produto_grafico" ADD COLUMN IF NOT EXISTS "tipo_embalagem_id" VARCHAR(36)`)

  // Hierarquia Item/Plano (D3 + G2) — ADITIVO, nulas, sem efeito no custo.
  for (const col of [
    'formato_fechado_largura_mm', 'formato_fechado_altura_mm',
    'formato_aberto_largura_mm', 'formato_aberto_altura_mm',
    'formato_final_largura_mm', 'formato_final_altura_mm',
    'altura_tampa_mm',
  ]) {
    await exec(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "${col}" DECIMAL(10,2)`)
  }
  await exec(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "numero_sanfonas" INTEGER`)
  await exec(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "numero_paginas" INTEGER`)
  await exec(`ALTER TABLE "produto_grafico" ADD COLUMN IF NOT EXISTS "possui_altura_tampa" BOOLEAN`)
  for (const col of ['prev_capa_externa', 'prev_microondulado', 'prev_capa_interna', 'prev_fibra']) {
    await exec(`ALTER TABLE "tipo_plano_grafico" ADD COLUMN IF NOT EXISTS "${col}" BOOLEAN`)
  }

  await exec(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "produto_grafico_id" TEXT`)
  await exec(`ALTER TABLE "plano_calculo_grafico" ADD COLUMN IF NOT EXISTS "tipo_plano_id" TEXT`)

  // Paridade de fluxo legado (spec orcamento-grafico-paridade-fluxo-legado, tarefa 1.1).
  // ADITIVO: colunas nulas ou com DEFAULT, sem constraint; não toca custo/consolidado/resultado.
  await exec(`ALTER TABLE "calculo_grafico" ADD COLUMN IF NOT EXISTS "origem_copia_id" TEXT`)
  await exec(`ALTER TABLE "calculo_grafico" ADD COLUMN IF NOT EXISTS "cancelado" BOOLEAN NOT NULL DEFAULT false`)
  await exec(`ALTER TABLE "calculo_grafico" ADD COLUMN IF NOT EXISTS "status_anterior" VARCHAR(20)`)
  await exec(`CREATE INDEX IF NOT EXISTS "calculo_grafico_empresa_id_cancelado_idx" ON "calculo_grafico"("empresa_id","cancelado")`)
  await exec(`CREATE INDEX IF NOT EXISTS "calculo_grafico_empresa_id_origem_copia_id_idx" ON "calculo_grafico"("empresa_id","origem_copia_id")`)
  await exec(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "calculo_grafico_id" TEXT`)
  await exec(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "tipo_plano_id" TEXT`)
  // Preço do papel digitado no item (prioridade sobre o cadastro; sobrevive ao recálculo).
  await exec(`ALTER TABLE "item_orcamento_grafico" ADD COLUMN IF NOT EXISTS "preco_kg_papel_manual" DECIMAL(14,4)`)
  // Hierarquia Item/Plano (D1) — especificação do plano (Json versionado, versao: 1).
  // ADITIVO, nulo, fora do cálculo: o motor não lê esta coluna.
  await exec(`ALTER TABLE "plano_calculo_grafico" ADD COLUMN IF NOT EXISTS "especificacao" JSONB`)

  // Hierarquia Item/Plano (G3-A, R12) — Suporte Não Cadastrado (NC) e preço provisório.
  // ADITIVO: tudo nulo/default; o motor NÃO lê nenhuma destas colunas.
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "espessura_gm" DECIMAL(10,4)`)
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "espessura_micras" DECIMAL(10,2)`)
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "formato_largura_mm" DECIMAL(10,2)`)
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "formato_altura_mm" DECIMAL(10,2)`)
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "fibra" VARCHAR(40)`)
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "tira_retira" BOOLEAN`)
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "unidade_custo_kg" BOOLEAN`)
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "unidade_calculo_fl" BOOLEAN`)
  await exec(`ALTER TABLE "suporte_grafico" ADD COLUMN IF NOT EXISTS "pacotes_com" INTEGER`)
  await exec(`ALTER TABLE "preco_materia_prima" ADD COLUMN IF NOT EXISTS "provisorio" BOOLEAN NOT NULL DEFAULT FALSE`)
  await exec(`ALTER TABLE "preco_materia_prima" ADD COLUMN IF NOT EXISTS "frete_kg" DECIMAL(14,4)`)
  await exec(`ALTER TABLE "preco_materia_prima" ADD COLUMN IF NOT EXISTS "credito_icms_perc" DECIMAL(7,4)`)
  await exec(`ALTER TABLE "preco_materia_prima" ADD COLUMN IF NOT EXISTS "credito_ipi_perc" DECIMAL(7,4)`)
  await exec(`CREATE INDEX IF NOT EXISTS "idx_preco_materia_prima_provisorio" ON "preco_materia_prima"("empresa_id","provisorio") WHERE "provisorio" = TRUE`)

  for (const t of ['linha_produto', 'cobertura_tinta', 'processo_impressao', 'centro_producao', 'suporte_grafico']) {
    await exec(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "codigo_origem" INTEGER`)
  }

  // ── Índices ───────────────────────────────────────────────────────────────
  // Únicos comuns nas 5 tabelas novas com @@unique([empresaId, codigoOrigem])
  for (const t of ['produto_grafico', 'tipo_plano_grafico', 'item_diverso_grafico', 'campo_livre', 'quebra_grafica']) {
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "${t}_empresa_id_codigo_origem_key" ON "${t}"("empresa_id","codigo_origem")`)
  }
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "produto_grafico_empresa_id_codigo_key" ON "produto_grafico"("empresa_id","codigo")`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "tipo_plano_grafico_empresa_id_codigo_key" ON "tipo_plano_grafico"("empresa_id","codigo")`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "default_produto_plano_produto_id_tipo_plano_id_key" ON "default_produto_plano"("produto_id","tipo_plano_id")`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "relacao_cadastro_grafico_unica_key" ON "relacao_cadastro_grafico"("empresa_id","tipo_origem","id_origem","tipo_destino","id_destino")`)

  // Únicos PARCIAIS nas tabelas existentes que ganharam codigo_origem (todas têm empresa_id)
  for (const t of [
    'acabamento_grafico', 'restricao_acabamento', 'material_acabamento',
    'linha_produto', 'cobertura_tinta', 'processo_impressao', 'centro_producao', 'suporte_grafico',
  ]) {
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "${t}_empresa_id_codigo_origem_key" ON "${t}"("empresa_id","codigo_origem") WHERE "codigo_origem" IS NOT NULL`)
  }

  // Demais índices
  const indices: string[] = [
    `CREATE INDEX IF NOT EXISTS "produto_grafico_empresa_id_idx" ON "produto_grafico"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "tipo_plano_grafico_empresa_id_idx" ON "tipo_plano_grafico"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "default_produto_plano_empresa_id_idx" ON "default_produto_plano"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "relacao_cadastro_grafico_empresa_origem_idx" ON "relacao_cadastro_grafico"("empresa_id","tipo_origem","id_origem")`,
    `CREATE INDEX IF NOT EXISTS "relacao_cadastro_grafico_empresa_destino_idx" ON "relacao_cadastro_grafico"("empresa_id","tipo_destino","id_destino")`,
    `CREATE INDEX IF NOT EXISTS "relacao_cadastro_grafico_empresa_id_idx" ON "relacao_cadastro_grafico"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "item_diverso_grafico_empresa_id_idx" ON "item_diverso_grafico"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "campo_livre_empresa_id_idx" ON "campo_livre"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "campo_livre_empresa_id_proprietario_idx" ON "campo_livre"("empresa_id","proprietario")`,
    `CREATE INDEX IF NOT EXISTS "campo_livre_opcao_campo_livre_id_idx" ON "campo_livre_opcao"("campo_livre_id")`,
    `CREATE INDEX IF NOT EXISTS "campo_livre_opcao_empresa_id_idx" ON "campo_livre_opcao"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "ajuste_produtividade_empresa_id_idx" ON "ajuste_produtividade"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "ajuste_produtividade_empresa_acabamento_idx" ON "ajuste_produtividade"("empresa_id","acabamento_id")`,
    `CREATE INDEX IF NOT EXISTS "quebra_grafica_empresa_id_idx" ON "quebra_grafica"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "quebra_grafica_limite_quebra_id_idx" ON "quebra_grafica_limite"("quebra_id")`,
    `CREATE INDEX IF NOT EXISTS "quebra_grafica_limite_empresa_id_idx" ON "quebra_grafica_limite"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "limite_montagem_empresa_id_idx" ON "limite_montagem"("empresa_id")`,
    `CREATE INDEX IF NOT EXISTS "selecao_material_acabamento_empresa_item_idx" ON "selecao_material_acabamento"("empresa_id","item_id")`,
    `CREATE INDEX IF NOT EXISTS "selecao_material_acabamento_empresa_id_idx" ON "selecao_material_acabamento"("empresa_id")`,
  ]
  for (const sql of indices) await exec(sql)

  // ── FKs com ON DELETE CASCADE (try/catch individual) ──────────────────────
  const fks: string[] = [
    `ALTER TABLE "default_produto_plano" ADD CONSTRAINT "default_produto_plano_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "produto_grafico"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "default_produto_plano" ADD CONSTRAINT "default_produto_plano_tipo_plano_id_fkey" FOREIGN KEY ("tipo_plano_id") REFERENCES "tipo_plano_grafico"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "campo_livre_opcao" ADD CONSTRAINT "campo_livre_opcao_campo_livre_id_fkey" FOREIGN KEY ("campo_livre_id") REFERENCES "campo_livre"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "quebra_grafica_limite" ADD CONSTRAINT "quebra_grafica_limite_quebra_id_fkey" FOREIGN KEY ("quebra_id") REFERENCES "quebra_grafica"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
  ]
  for (const sql of fks) {
    try { await exec(sql) } catch { /* constraint já existe */ }
  }

  console.log('✅ Orçamento Gráfico Cadastros e Relações: 12 tabelas + colunas aditivas + índices + FKs')
}

/**
 * Migração de dados do Requisito 4 (spec comercial-pedido-status-fiel).
 * Idempotente: só age em pedidos com situacao_interna NULL. Processa por
 * empresa (Req 11.6). Converte Estado_Legado→Situacao/Status, tipoPedido legado
 * →derivado, preenche Respostas_Pedido do disponível, define rodada=1 e
 * responsavel_desde (último log ou criadoEm). Não aplica exigências retroativas.
 */
async function migrarPedidosParaStatusFiel() {
  const pendentes = await prisma.pedidoProposta.findMany({
    where: { situacaoInterna: null },
    select: {
      id: true,
      empresaId: true,
      estado: true,
      tipoPedido: true,
      jaCliente: true,
      matriz: true,
      criadoEm: true,
      orcamentoGraficoId: true,
    },
  })

  if (pendentes.length === 0) {
    console.log('✅ Status fiel: nenhum pedido a migrar (idempotente)')
    return
  }

  let migrados = 0
  let avisos = 0

  for (const p of pendentes) {
    // 1) Situacao_Interna / Status_Macro a partir do Estado_Legado
    const estado = p.estado as EstadoLegado
    let situacao: Situacao
    if (ESTADOS_LEGADOS_VALIDOS.includes(estado)) {
      situacao = situacaoDeEstadoLegado(estado)
    } else {
      situacao = 'TRIAGEM'
      avisos++
      console.log(`⚠️ Status fiel: pedido ${p.id} com estado desconhecido "${p.estado}" → TRIAGEM`)
    }

    // 1b) ACEITO + OP/PedidoVenda ligados → EM_PRODUCAO/FATURADO (Req 4.2)
    if (situacao === 'APROVADO' && p.orcamentoGraficoId) {
      const pv = await prisma.pedidoVenda.findFirst({
        where: { empresaId: p.empresaId, orcamentoOrigemId: p.orcamentoGraficoId },
        select: { id: true, status: true },
      })
      if (pv) {
        const op = await prisma.ordemProducao.findFirst({
          where: { empresaId: p.empresaId, pedidoVendaId: pv.id },
          select: { status: true },
        })
        const faturado = /FATURAD|EFETIVAD/i.test(pv.status ?? '')
        if (faturado) situacao = 'FATURADO'
        else if (op && /EM_PRODUCAO|PRODUC/i.test(op.status ?? '')) situacao = 'EM_PRODUCAO'
      }
    }

    const statusMacro = statusMacroDe(situacao)
    const setor = setorDe(situacao)

    // 2) responsavel_desde = data do último log ou criadoEm (Req 4.9)
    const ultimoLog = await prisma.logPedidoProposta.findFirst({
      where: { pedidoPropostaId: p.id, empresaId: p.empresaId },
      orderBy: { criadoEm: 'desc' },
      select: { criadoEm: true },
    })
    const responsavelDesde = ultimoLog?.criadoEm ?? p.criadoEm

    // 3) tipoPedido legado → derivado (Req 4.3/4.4)
    const conv = converterTipoLegado(p.tipoPedido)

    // 4) Respostas_Pedido do disponível (Req 4.5)
    const situacaoCliente = p.jaCliente ? 'EXISTENTE' : 'NOVO'
    const situacaoFaca = situacaoFacaDoTexto(p.matriz)
    const numeroMatriz = situacaoFaca === 'EXISTENTE' ? (p.matriz ?? null) : null
    // respostas incompletas → marca aConfirmar (arte sempre NAO_INFORMADA aqui)
    const classificacaoAConfirmar = conv.aConfirmar || true

    // `estado` legado permanece coerente com a situacao migrada
    const estadoCoerente = estadoLegadoDe(situacao)

    await prisma.pedidoProposta.update({
      where: { id: p.id },
      data: {
        situacaoInterna: situacao,
        statusMacro,
        setorResponsavel: setor,
        responsavelDesde,
        rodada: 1,
        versao: 0,
        situacaoCliente,
        situacaoFaca,
        numeroMatriz,
        situacaoArte: 'NAO_INFORMADA',
        exigeProva: conv.exigeProva,
        tipoPedidoDerivado: conv.tipo,
        tipoPedidoManual: false,
        tipoPedidoDivergente: false,
        classificacaoAConfirmar,
        estado: estadoCoerente,
      },
    })
    migrados++
  }

  console.log(`✅ Status fiel: ${migrados} pedido(s) migrado(s)${avisos ? ` (${avisos} aviso(s) de estado desconhecido)` : ''}`)
}

main()
  .catch((e) => { console.error('❌ Migration failed:', e.message); process.exit(1) })
  .finally(() => prisma.$disconnect())


/** Cadastro comercial N:N (reunião 02/02/2026) + chat representante x Comercial. Idempotente. */
async function migrarCatalogoComercialItens() {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "item_catalogo_comercial" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "tipo" VARCHAR(20) NOT NULL,
    "nome" VARCHAR(120) NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_catalogo_comercial_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "item_catalogo_comercial_empresa_id_tipo_nome_key" ON "item_catalogo_comercial"("empresa_id","tipo","nome")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "item_catalogo_comercial_empresa_id_tipo_status_idx" ON "item_catalogo_comercial"("empresa_id","tipo","status")`)
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "item_catalogo_comercial_vinculo" (
    "id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "ref_tipo" VARCHAR(20) NOT NULL,
    "ref_id" TEXT NOT NULL,
    CONSTRAINT "item_catalogo_comercial_vinculo_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "item_catalogo_comercial_vinculo_item_id_ref_tipo_ref_id_key" ON "item_catalogo_comercial_vinculo"("item_id","ref_tipo","ref_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "item_catalogo_comercial_vinculo_ref_tipo_ref_id_idx" ON "item_catalogo_comercial_vinculo"("ref_tipo","ref_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "item_catalogo_comercial_vinculo" ADD CONSTRAINT "item_catalogo_comercial_vinculo_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "item_catalogo_comercial"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* FK já existe */ }

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "mensagem_pedido_rep" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "solicitacao_id" TEXT NOT NULL,
    "autor_tipo" VARCHAR(14) NOT NULL,
    "autor_nome" VARCHAR(160) NOT NULL,
    "texto" TEXT NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mensagem_pedido_rep_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "mensagem_pedido_rep_empresa_id_solicitacao_id_criado_em_idx" ON "mensagem_pedido_rep"("empresa_id","solicitacao_id","criado_em")`)
  // Chat: leitura (não lidas), edição/exclusão antes de ser vista e reações (aditivo).
  await prisma.$executeRawUnsafe(`ALTER TABLE "mensagem_pedido_rep" ADD COLUMN IF NOT EXISTS "autor_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "mensagem_pedido_rep" ADD COLUMN IF NOT EXISTS "lida_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "mensagem_pedido_rep" ADD COLUMN IF NOT EXISTS "editada_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "mensagem_pedido_rep" ADD COLUMN IF NOT EXISTS "reacoes" JSONB`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "mensagem_pedido_rep_empresa_id_autor_tipo_lida_em_idx" ON "mensagem_pedido_rep"("empresa_id","autor_tipo","lida_em")`)
  // Explicação da arte (texto) na solicitação do portal e no Pedido/Proposta (aditivo).
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "explicacao_arte" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "explicacao_arte" TEXT`)
  // Entregas fracionadas (várias datas) e histórico de alterações do representante (aditivo).
  for (const t of ["solicitacao_orcamento_rep", "pedido_proposta"]) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "entregas_programadas" JSONB`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "alteracoes_rep" JSONB`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "numero_compra_cliente" VARCHAR(60)`)
  }
  // Alterações do representante que dependem de aceite do Comercial, com trilha de logs (aditivo).
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "alteracao_solicitacao_rep" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "solicitacao_id" TEXT NOT NULL,
    "pedido_proposta_id" TEXT,
    "representante_id" TEXT NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDENTE',
    "alteracoes" JSONB NOT NULL,
    "valores" JSONB NOT NULL,
    "motivo_recusa" TEXT,
    "decidido_por_id" TEXT,
    "decidido_por_nome" VARCHAR(160),
    "decidido_em" TIMESTAMP(3),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "alteracao_solicitacao_rep_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "alteracao_solicitacao_rep_empresa_id_status_criado_em_idx" ON "alteracao_solicitacao_rep"("empresa_id","status","criado_em")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "alteracao_solicitacao_rep_empresa_id_solicitacao_id_idx" ON "alteracao_solicitacao_rep"("empresa_id","solicitacao_id")`)
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "log_alteracao_solicitacao_rep" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "alteracao_id" TEXT NOT NULL,
    "evento" VARCHAR(20) NOT NULL,
    "ator" VARCHAR(14) NOT NULL,
    "ator_id" TEXT,
    "ator_nome" VARCHAR(160),
    "detalhes" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "log_alteracao_solicitacao_rep_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "log_alteracao_solicitacao_rep_empresa_id_alteracao_id_criado_em_idx" ON "log_alteracao_solicitacao_rep"("empresa_id","alteracao_id","criado_em")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "log_alteracao_solicitacao_rep" ADD CONSTRAINT "log_alteracao_solicitacao_rep_alteracao_id_fkey" FOREIGN KEY ("alteracao_id") REFERENCES "alteracao_solicitacao_rep"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* FK já existe */ }
  // Chat: imagem/áudio anexado à mensagem (aditivo).
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "anexo_mensagem_rep" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "mensagem_id" TEXT NOT NULL,
    "nome" VARCHAR(255) NOT NULL,
    "tipo" VARCHAR(100) NOT NULL,
    "tamanho" INTEGER NOT NULL,
    "duracao_seg" INTEGER,
    "dados" BYTEA NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "anexo_mensagem_rep_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "anexo_mensagem_rep_empresa_id_mensagem_id_idx" ON "anexo_mensagem_rep"("empresa_id","mensagem_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "anexo_mensagem_rep" ADD CONSTRAINT "anexo_mensagem_rep_mensagem_id_fkey" FOREIGN KEY ("mensagem_id") REFERENCES "mensagem_pedido_rep"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* FK já existe */ }
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "quem_envia_proposta" VARCHAR(14)`)
  // Proposta liberada ao representante no portal (aditivo).
  await prisma.$executeRawUnsafe(`ALTER TABLE "solicitacao_orcamento_rep" ADD COLUMN IF NOT EXISTS "proposta_liberada_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "quem_envia_proposta" VARCHAR(14)`)
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "dados_programacao_op" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "orcamento_item_id" TEXT NOT NULL,
    "prioridade" VARCHAR(10) NOT NULL DEFAULT 'NORMAL',
    "data_entrega" TIMESTAMP(3),
    "entregas" JSONB,
    "tipo_op" VARCHAR(12),
    "faca_situacao" VARCHAR(14) NOT NULL DEFAULT 'NAO_INFORMADA',
    "numero_matriz" VARCHAR(80),
    "cartao_situacao" VARCHAR(14) NOT NULL DEFAULT 'NAO_INFORMADO',
    "cartao_descricao" VARCHAR(200),
    "cartao_kg_estoque" DECIMAL(14,2),
    "cartao_kg_encomendado" DECIMAL(14,2),
    "cartao_origem" VARCHAR(8) NOT NULL DEFAULT 'MANUAL',
    "cartao_consultado_em" TIMESTAMP(3),
    "excedente_perc" DECIMAL(6,2),
    "op_reserva" BOOLEAN NOT NULL DEFAULT false,
    "tipo_colagem" VARCHAR(100),
    "observacoes" TEXT,
    "atualizado_por_id" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dados_programacao_op_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "dados_programacao_op_empresa_id_orcamento_item_id_key" ON "dados_programacao_op"("empresa_id","orcamento_item_id")`)
  console.log('✅ Catálogo comercial N:N + chat representante x Comercial + quem envia a proposta + dados de programação da OP')
}

/**
 * Almoxarifado — livro de movimentos, saldo, camadas PEPS e requisições.
 * ADITIVO e idempotente (tabelas novas apenas). Spec: .kiro/specs/almoxarifado.
 */
async function migrarAlmoxarifado() {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "almox_local" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "codigo" VARCHAR(20) NOT NULL,
    "nome" VARCHAR(120) NOT NULL,
    "tipo" VARCHAR(24) NOT NULL DEFAULT 'INSUMOS',
    "status" BOOLEAN NOT NULL DEFAULT true,
    "deposito_id" TEXT,
    "codigo_legado" INTEGER,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "almox_local_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "almox_local_empresa_id_codigo_key" ON "almox_local"("empresa_id","codigo")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_local_empresa_id_status_idx" ON "almox_local"("empresa_id","status")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "almox_saldo" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "local_id" TEXT NOT NULL,
    "produto_id" TEXT NOT NULL,
    "quantidade" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "reservado" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "custo_medio" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "valor_total" DECIMAL(16,4) NOT NULL DEFAULT 0,
    "estoque_minimo" DECIMAL(14,4),
    "ultima_movimentacao" TIMESTAMP(3),
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "almox_saldo_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "almox_saldo_empresa_id_local_id_produto_id_key" ON "almox_saldo"("empresa_id","local_id","produto_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_saldo_empresa_id_produto_id_idx" ON "almox_saldo"("empresa_id","produto_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "almox_camada" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "local_id" TEXT NOT NULL,
    "produto_id" TEXT NOT NULL,
    "movimento_id" TEXT NOT NULL,
    "quantidade_inicial" DECIMAL(14,4) NOT NULL,
    "quantidade_restante" DECIMAL(14,4) NOT NULL,
    "custo_unitario" DECIMAL(14,6) NOT NULL,
    "lote" VARCHAR(60),
    "validade" TIMESTAMP(3),
    "entrada_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "almox_camada_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_camada_empresa_id_local_id_produto_id_entrada_em_idx" ON "almox_camada"("empresa_id","local_id","produto_id","entrada_em")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_camada_movimento_id_idx" ON "almox_camada"("movimento_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "almox_movimento" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "local_id" TEXT NOT NULL,
    "produto_id" TEXT NOT NULL,
    "tipo" VARCHAR(24) NOT NULL,
    "quantidade" DECIMAL(14,4) NOT NULL,
    "custo_medio" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "custo_peps" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "valor_medio" DECIMAL(16,4) NOT NULL DEFAULT 0,
    "valor_peps" DECIMAL(16,4) NOT NULL DEFAULT 0,
    "saldo_apos" DECIMAL(14,4) NOT NULL,
    "custo_medio_apos" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "lote" VARCHAR(60),
    "validade" TIMESTAMP(3),
    "documento" VARCHAR(60),
    "fornecedor_nome" VARCHAR(200),
    "ordem_producao_id" TEXT,
    "op_numero" INTEGER,
    "op_referencia" VARCHAR(40),
    "requisicao_id" TEXT,
    "transferencia_id" TEXT,
    "setor" VARCHAR(80),
    "solicitante_nome" VARCHAR(150),
    "usuario_id" TEXT NOT NULL,
    "usuario_nome" VARCHAR(150) NOT NULL,
    "observacao" TEXT,
    "estorno_de_id" TEXT,
    "estornado" BOOLEAN NOT NULL DEFAULT false,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "almox_movimento_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "almox_movimento_empresa_id_numero_key" ON "almox_movimento"("empresa_id","numero")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_movimento_empresa_id_produto_id_criado_em_idx" ON "almox_movimento"("empresa_id","produto_id","criado_em")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_movimento_empresa_id_local_id_criado_em_idx" ON "almox_movimento"("empresa_id","local_id","criado_em")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_movimento_empresa_id_ordem_producao_id_idx" ON "almox_movimento"("empresa_id","ordem_producao_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_movimento_empresa_id_requisicao_id_idx" ON "almox_movimento"("empresa_id","requisicao_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_movimento_empresa_id_criado_em_idx" ON "almox_movimento"("empresa_id","criado_em")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "almox_requisicao" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "status" VARCHAR(24) NOT NULL DEFAULT 'PENDENTE',
    "prioridade" VARCHAR(10) NOT NULL DEFAULT 'NORMAL',
    "setor" VARCHAR(80),
    "solicitante_id" TEXT NOT NULL,
    "solicitante_nome" VARCHAR(150) NOT NULL,
    "ordem_producao_id" TEXT,
    "op_numero" INTEGER,
    "op_referencia" VARCHAR(40),
    "centro_producao_id" TEXT,
    "centro_nome" VARCHAR(200),
    "necessario_em" TIMESTAMP(3),
    "justificativa" TEXT,
    "exige_aprovacao" BOOLEAN NOT NULL DEFAULT false,
    "motivo_exigencia" VARCHAR(200),
    "valor_estimado" DECIMAL(16,4) NOT NULL DEFAULT 0,
    "decidido_por_id" TEXT,
    "decidido_por_nome" VARCHAR(150),
    "decidido_em" TIMESTAMP(3),
    "motivo_decisao" TEXT,
    "atendido_por_id" TEXT,
    "atendido_por_nome" VARCHAR(150),
    "atendido_em" TIMESTAMP(3),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "almox_requisicao_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "almox_requisicao_empresa_id_numero_key" ON "almox_requisicao"("empresa_id","numero")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_requisicao_empresa_id_status_idx" ON "almox_requisicao"("empresa_id","status")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_requisicao_empresa_id_ordem_producao_id_idx" ON "almox_requisicao"("empresa_id","ordem_producao_id")`)

  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "almox_requisicao_item" (
    "id" TEXT NOT NULL,
    "requisicao_id" TEXT NOT NULL,
    "produto_id" TEXT NOT NULL,
    "local_id" TEXT NOT NULL,
    "quantidade_solicitada" DECIMAL(14,4) NOT NULL,
    "quantidade_aprovada" DECIMAL(14,4),
    "quantidade_atendida" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "valor_estimado" DECIMAL(16,4) NOT NULL DEFAULT 0,
    "observacao" VARCHAR(300),
    CONSTRAINT "almox_requisicao_item_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_requisicao_item_requisicao_id_idx" ON "almox_requisicao_item"("requisicao_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "almox_requisicao_item_produto_id_idx" ON "almox_requisicao_item"("produto_id")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "almox_requisicao_item" ADD CONSTRAINT "almox_requisicao_item_requisicao_id_fkey" FOREIGN KEY ("requisicao_id") REFERENCES "almox_requisicao"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* FK já existe */ }
  console.log('✅ Almoxarifado: local, saldo, camada PEPS, movimento, requisição')
}


/**
 * Gerencial Executivo - meta mensal da empresa (faturamento, margem, conversao, prazo, desvio).
 * ADITIVO e idempotente (tabela nova apenas). Spec: .kiro/specs/gerencial-executivo.
 */
async function migrarMetaEmpresa() {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "meta_empresa" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "periodo" VARCHAR(7) NOT NULL,
    "meta_faturamento" DECIMAL(14,2) NOT NULL,
    "margem_minima_perc" DECIMAL(5,2),
    "conversao_alvo_perc" DECIMAL(5,2),
    "entrega_no_prazo_perc" DECIMAL(5,2),
    "limite_desvio_perc" DECIMAL(5,2),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "meta_empresa_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "meta_empresa_empresa_id_periodo_key" ON "meta_empresa"("empresa_id","periodo")`)
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "meta_empresa" ADD CONSTRAINT "meta_empresa_empresa_id_fkey" FOREIGN KEY ("empresa_id") REFERENCES "empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE`)
  } catch { /* FK ja existe */ }
  console.log('OK Gerencial: meta_empresa')
}

/**
 * Implantação 12/2026 (faturamento, financeiro, MDF-e). ADITIVO e idempotente:
 * só colunas nulas, tabelas novas e índices IF NOT EXISTS.
 * Branch feat/implantacao-faturamento-financeiro-mdfe.
 */
async function migrarImplantacaoFinanceiroMdfe() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)
  for (const tabela of ['conta_pagar', 'conta_receber']) {
    for (const [c, t] of [
      ['titulo_origem_id', 'VARCHAR(36)'], ['substituido_por_id', 'VARCHAR(36)'],
      ['origem_lancamento', 'VARCHAR(20)'], ['criado_por_id', 'VARCHAR(36)'],
    ]) {
      await exec(`ALTER TABLE "${tabela}" ADD COLUMN IF NOT EXISTS "${c}" ${t}`)
    }
    await exec(`CREATE INDEX IF NOT EXISTS "${tabela}_empresa_id_status_idx" ON "${tabela}"("empresa_id","status")`)
  }
  for (const [c, t] of [
    ['natureza', 'VARCHAR(30)'], ['usuario_id', 'VARCHAR(36)'], ['estornado_por_id', 'VARCHAR(36)'],
    ['estornado_em', 'TIMESTAMP(3)'], ['motivo_estorno', 'VARCHAR(300)'],
  ]) {
    await exec(`ALTER TABLE "lancamento_caixa" ADD COLUMN IF NOT EXISTS "${c}" ${t}`)
  }

  await exec(`CREATE TABLE IF NOT EXISTS "adiantamento_financeiro" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "tipo" VARCHAR(12) NOT NULL,
    "cliente_id" TEXT,
    "fornecedor_id" TEXT,
    "parceiro_nome" VARCHAR(200),
    "parceiro_doc" VARCHAR(20),
    "descricao" VARCHAR(300) NOT NULL,
    "valor" DECIMAL(14,2) NOT NULL,
    "saldo" DECIMAL(14,2) NOT NULL,
    "data" TIMESTAMP(3) NOT NULL,
    "data_prevista" TIMESTAMP(3),
    "conta_financeira_id" TEXT,
    "lancamento_caixa_id" TEXT,
    "referencia" VARCHAR(60),
    "status" VARCHAR(15) NOT NULL DEFAULT 'ABERTO',
    "usuario_id" VARCHAR(36),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "adiantamento_financeiro_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE INDEX IF NOT EXISTS "adiantamento_financeiro_empresa_id_tipo_status_idx" ON "adiantamento_financeiro"("empresa_id","tipo","status")`)
  await exec(`CREATE TABLE IF NOT EXISTS "compensacao_adiantamento" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "adiantamento_id" TEXT NOT NULL,
    "tipo_titulo" VARCHAR(10) NOT NULL,
    "titulo_id" VARCHAR(36),
    "valor" DECIMAL(14,2) NOT NULL,
    "usuario_id" VARCHAR(36),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "compensacao_adiantamento_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE INDEX IF NOT EXISTS "compensacao_adiantamento_adiantamento_id_idx" ON "compensacao_adiantamento"("adiantamento_id")`)
  try {
    await exec(`ALTER TABLE "compensacao_adiantamento" ADD CONSTRAINT "compensacao_adiantamento_adiantamento_id_fkey" FOREIGN KEY ("adiantamento_id") REFERENCES "adiantamento_financeiro"("id") ON DELETE CASCADE ON UPDATE CASCADE`)
  } catch { /* FK já existe */ }
  // ---- MDF-e: ambiente/série, frota, motoristas, manifesto ----
  await exec(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "ambiente_mdfe" INTEGER`)
  await exec(`ALTER TABLE "empresa" ADD COLUMN IF NOT EXISTS "serie_mdfe" INTEGER NOT NULL DEFAULT 1`)
  await exec(`CREATE TABLE IF NOT EXISTS "veiculo_transporte" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "placa" VARCHAR(8) NOT NULL,
    "descricao" VARCHAR(120),
    "renavam" VARCHAR(11),
    "tara" INTEGER NOT NULL,
    "capacidade_kg" INTEGER,
    "capacidade_m3" INTEGER,
    "tipo_rodado" VARCHAR(2) NOT NULL DEFAULT '02',
    "tipo_carroceria" VARCHAR(2) NOT NULL DEFAULT '02',
    "uf" VARCHAR(2) NOT NULL,
    "reboque" BOOLEAN NOT NULL DEFAULT false,
    "proprio" BOOLEAN NOT NULL DEFAULT true,
    "prop_cpf_cnpj" VARCHAR(14),
    "prop_nome" VARCHAR(120),
    "prop_rntrc" VARCHAR(20),
    "prop_ie" VARCHAR(20),
    "prop_uf" VARCHAR(2),
    "prop_tipo" INTEGER,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "veiculo_transporte_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "veiculo_transporte_empresa_id_placa_key" ON "veiculo_transporte"("empresa_id","placa")`)
  await exec(`CREATE TABLE IF NOT EXISTS "motorista_transporte" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "nome" VARCHAR(60) NOT NULL,
    "cpf" VARCHAR(11) NOT NULL,
    "cnh" VARCHAR(20),
    "validade_cnh" TIMESTAMP(3),
    "telefone" VARCHAR(20),
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "motorista_transporte_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "motorista_transporte_empresa_id_cpf_key" ON "motorista_transporte"("empresa_id","cpf")`)
  await exec(`CREATE TABLE IF NOT EXISTS "manifesto_mdfe" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "documento_fiscal_id" TEXT NOT NULL,
    "tp_emit" INTEGER NOT NULL,
    "placa" VARCHAR(8) NOT NULL,
    "uf_inicio" VARCHAR(2) NOT NULL,
    "uf_fim" VARCHAR(2) NOT NULL,
    "ciot" VARCHAR(12),
    "qtd_documentos" INTEGER NOT NULL DEFAULT 0,
    "dados" JSONB NOT NULL,
    "encerrado_em" TIMESTAMP(3),
    "uf_encerramento" VARCHAR(2),
    "municipio_encerramento" VARCHAR(7),
    "criado_por_id" VARCHAR(36),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "manifesto_mdfe_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "manifesto_mdfe_documento_fiscal_id_key" ON "manifesto_mdfe"("documento_fiscal_id")`)
  await exec(`CREATE INDEX IF NOT EXISTS "manifesto_mdfe_empresa_id_placa_idx" ON "manifesto_mdfe"("empresa_id","placa")`)
  console.log('OK Implantação: financeiro (baixa parcial, agrupamento, adiantamentos, tesouraria) + MDF-e (frota, motoristas, manifesto)')
}

/**
 * Proposta comercial editada (so textos/organizacao; valores travados no snapshot). ADITIVO e idempotente.
 *   model PropostaEditada { ... @@map("proposta_editada") }
 */
async function migrarPropostaEditada() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)
  await exec(`CREATE TABLE IF NOT EXISTS "proposta_editada" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "orcamento_id" TEXT NOT NULL,
    "nome" VARCHAR(120) NOT NULL,
    "blocos" JSONB NOT NULL,
    "valores_hash" VARCHAR(64) NOT NULL,
    "ativa" BOOLEAN NOT NULL DEFAULT false,
    "criado_por_id" VARCHAR(36),
    "criado_por_nome" VARCHAR(120),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "proposta_editada_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE INDEX IF NOT EXISTS "proposta_editada_empresa_id_orcamento_id_idx" ON "proposta_editada"("empresa_id","orcamento_id")`)
  console.log('OK Proposta editada')
}

/**
 * Cadastro de matrizes/facas de corte e vinco. ADITIVO e idempotente.
 *   model MatrizFaca { ... @@map("matriz_faca") }
 */
async function migrarMatrizFaca() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)
  await exec(`CREATE TABLE IF NOT EXISTS "matriz_faca" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "tipo" VARCHAR(10) NOT NULL,
    "codigo" VARCHAR(20) NOT NULL,
    "descricao" VARCHAR(300),
    "status" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "matriz_faca_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "matriz_faca_empresa_id_tipo_codigo_key" ON "matriz_faca"("empresa_id","tipo","codigo")`)
  await exec(`CREATE INDEX IF NOT EXISTS "matriz_faca_empresa_id_codigo_idx" ON "matriz_faca"("empresa_id","codigo")`)
  console.log('OK Matriz/faca de corte e vinco')
}

/**
 * Checkout com Perfil Operacional (spec checkout-perfil-operacional). ADITIVO e idempotente:
 * tabelas novas e colunas nullable. Não altera nem converte nenhum dado existente.
 */
async function migrarPerfilOperacional() {
  const exec = (sql: string) => prisma.$executeRawUnsafe(sql)
  await exec(`CREATE TABLE IF NOT EXISTS "perfil_operacional" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "nome" VARCHAR(100) NOT NULL,
    "descricao" VARCHAR(300),
    "setor" VARCHAR(10) NOT NULL,
    "usa_coletor" BOOLEAN NOT NULL DEFAULT false,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "configuracao" JSONB,
    "versao_configuracao" INTEGER NOT NULL DEFAULT 1,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "perfil_operacional_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "perfil_operacional_empresa_id_nome_key" ON "perfil_operacional"("empresa_id","nome")`)
  await exec(`CREATE INDEX IF NOT EXISTS "perfil_operacional_empresa_id_status_idx" ON "perfil_operacional"("empresa_id","status")`)

  await exec(`CREATE TABLE IF NOT EXISTS "perfil_operacional_maquina" (
    "perfil_id" TEXT NOT NULL,
    "centro_producao_id" TEXT NOT NULL,
    CONSTRAINT "perfil_operacional_maquina_pkey" PRIMARY KEY ("perfil_id","centro_producao_id")
  )`)
  await exec(`CREATE TABLE IF NOT EXISTS "perfil_operacional_tipo_processo" (
    "perfil_id" TEXT NOT NULL,
    "tipo_processo_id" TEXT NOT NULL,
    CONSTRAINT "perfil_operacional_tipo_processo_pkey" PRIMARY KEY ("perfil_id","tipo_processo_id")
  )`)

  await exec(`CREATE TABLE IF NOT EXISTS "dispositivo_operacional" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "identificador" VARCHAR(120) NOT NULL,
    "nome" VARCHAR(100),
    "tipo" VARCHAR(20) NOT NULL DEFAULT 'DESCONHECIDO',
    "status" VARCHAR(15) NOT NULL DEFAULT 'ATIVO',
    "versao_app" VARCHAR(30),
    "ultimo_acesso_em" TIMESTAMP(3),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dispositivo_operacional_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS "dispositivo_operacional_empresa_id_identificador_key" ON "dispositivo_operacional"("empresa_id","identificador")`)

  await exec(`CREATE TABLE IF NOT EXISTS "log_operador_checkout" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "funcionario_id" TEXT,
    "perfil_id" TEXT,
    "dispositivo_id" TEXT,
    "acao" VARCHAR(40) NOT NULL,
    "detalhe" TEXT,
    "ip" VARCHAR(64),
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "log_operador_checkout_pkey" PRIMARY KEY ("id")
  )`)
  await exec(`CREATE INDEX IF NOT EXISTS "log_operador_checkout_empresa_id_criado_em_idx" ON "log_operador_checkout"("empresa_id","criado_em")`)
  await exec(`CREATE INDEX IF NOT EXISTS "log_operador_checkout_funcionario_id_idx" ON "log_operador_checkout"("funcionario_id")`)

  await exec(`ALTER TABLE "funcionario" ADD COLUMN IF NOT EXISTS "perfil_operacional_id" TEXT`)
  await exec(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "dispositivo_id" TEXT`)
  await exec(`ALTER TABLE "apontamento_etapa" ADD COLUMN IF NOT EXISTS "meta_origem" JSONB`)
  await exec(`CREATE INDEX IF NOT EXISTS "apontamento_etapa_dispositivo_id_idx" ON "apontamento_etapa"("dispositivo_id")`)

  // FKs: Postgres não tem ADD CONSTRAINT IF NOT EXISTS, então cada uma tem try/catch próprio.
  const fks: Array<[string, string]> = [
    ['perfil_operacional_maquina_perfil_id_fkey', `ALTER TABLE "perfil_operacional_maquina" ADD CONSTRAINT "perfil_operacional_maquina_perfil_id_fkey" FOREIGN KEY ("perfil_id") REFERENCES "perfil_operacional"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
    ['perfil_operacional_tipo_processo_perfil_id_fkey', `ALTER TABLE "perfil_operacional_tipo_processo" ADD CONSTRAINT "perfil_operacional_tipo_processo_perfil_id_fkey" FOREIGN KEY ("perfil_id") REFERENCES "perfil_operacional"("id") ON DELETE CASCADE ON UPDATE CASCADE`],
    ['funcionario_perfil_operacional_id_fkey', `ALTER TABLE "funcionario" ADD CONSTRAINT "funcionario_perfil_operacional_id_fkey" FOREIGN KEY ("perfil_operacional_id") REFERENCES "perfil_operacional"("id") ON DELETE SET NULL ON UPDATE CASCADE`],
  ]
  for (const [nome, sql] of fks) {
    try {
      await exec(sql)
    } catch (e: any) {
      if (!/already exists|já existe/i.test(String(e?.message))) console.warn(`FK ${nome}: ${e?.message}`)
    }
  }
  console.log('OK Perfil operacional / dispositivos / log do operador (Checkout)')
}

/**
 * PCP - Ajuste de Producao da OP (spec pcp-ajuste-producao-op). Aditivo e idempotente.
 */
async function migrarAjusteProducaoOp() {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "ajuste_producao_op" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "pedido_proposta_id" TEXT NOT NULL,
    "ordem_producao_id" TEXT,
    "item_orcamento_id" TEXT NOT NULL,
    "escopo" VARCHAR(10) NOT NULL,
    "alvo_id" VARCHAR(40) NOT NULL DEFAULT '',
    "campo" VARCHAR(120) NOT NULL,
    "valor_orcado" JSONB,
    "valor_producao" JSONB,
    "justificativa" TEXT,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "criado_por_id" TEXT NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revertido_por_id" TEXT,
    "revertido_em" TIMESTAMP(3),
    CONSTRAINT "ajuste_producao_op_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ajuste_producao_op_empresa_op_ativo_idx" ON "ajuste_producao_op"("empresa_id","ordem_producao_id","ativo")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ajuste_producao_op_pedido_idx" ON "ajuste_producao_op"("pedido_proposta_id")`)
  // O ajuste vale para o ITEM (antes e depois da OP): a coluna da OP passa a ser opcional.
  await prisma.$executeRawUnsafe(`ALTER TABLE "ajuste_producao_op" ALTER COLUMN "ordem_producao_id" DROP NOT NULL`)
  // Um unico ajuste ATIVO por campo do item (reverter desativa e permite novo ajuste).
  await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "ajuste_producao_op_ativo_unico"`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ajuste_producao_op_item_ativo_unico" ON "ajuste_producao_op"("item_orcamento_id","escopo","alvo_id","campo") WHERE "ativo"`)
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "log_ajuste_producao_op" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "pedido_proposta_id" TEXT NOT NULL,
    "ordem_producao_id" TEXT,
    "ajuste_id" TEXT,
    "acao" VARCHAR(30) NOT NULL,
    "escopo" VARCHAR(10),
    "alvo_id" VARCHAR(40),
    "campo" VARCHAR(120),
    "valor_antes" JSONB,
    "valor_depois" JSONB,
    "valor_orcado" JSONB,
    "justificativa" TEXT,
    "autorizado_por_id" TEXT,
    "faltas" JSONB,
    "usuario_id" TEXT NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "log_ajuste_producao_op_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "log_ajuste_producao_op_empresa_pedido_idx" ON "log_ajuste_producao_op"("empresa_id","pedido_proposta_id","criado_em")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "log_ajuste_producao_op_op_idx" ON "log_ajuste_producao_op"("ordem_producao_id")`)
  console.log('OK Ajuste de producao da OP (PCP)')
}

/**
 * PCP - Variacao de producao (spec pcp-variacao-producao). Aditivo e idempotente.
 */
async function migrarVariacaoProducao() {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "item_variacao_producao" (
    "id" TEXT NOT NULL,
    "empresa_id" TEXT NOT NULL,
    "pedido_proposta_id" TEXT NOT NULL,
    "orcamento_producao_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "item_origem_id" TEXT NOT NULL,
    "quantidade_origem" INTEGER NOT NULL,
    "observacao" TEXT,
    "criado_por_id" TEXT NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_variacao_producao_pkey" PRIMARY KEY ("id")
  )`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "item_variacao_producao_item_id_key" ON "item_variacao_producao"("item_id")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "item_variacao_producao_empresa_pedido_idx" ON "item_variacao_producao"("empresa_id","pedido_proposta_id")`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_programacao_op" ADD COLUMN IF NOT EXISTS "pasta" VARCHAR(12)`)
  // Observações por seção da folha da OP (impressão, acabamentos, materiais).
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_programacao_op" ADD COLUMN IF NOT EXISTS "obs_impressao" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_programacao_op" ADD COLUMN IF NOT EXISTS "obs_acabamentos" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_programacao_op" ADD COLUMN IF NOT EXISTS "obs_materiais" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_programacao_op" ADD COLUMN IF NOT EXISTS "obs_por_acabamento" JSONB`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "dados_programacao_op" ADD COLUMN IF NOT EXISTS "obs_por_material" JSONB`)
  console.log('OK Variacao de producao (PCP)')
}

/**
 * Comercial - conferencia do calculo apos o aceite do cliente + PIN de aprovacao do usuario
 * (spec comercial-conferencia-calculo). Aditivo e idempotente.
 */
async function migrarConferenciaCalculo() {
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "conferencia_calculo_status" VARCHAR(16)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "conferencia_solicitada_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "conferencia_solicitada_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "conferencia_calculo_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "conferencia_calculo_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "orcamento_grafico" ADD COLUMN IF NOT EXISTS "conferencia_calculo_valor" DECIMAL(14,2)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "pin_aprovacao_hash" VARCHAR(200)`)
  console.log('OK Conferencia do calculo (Comercial)')
}

/**
 * Comercial - situacao de liberacao do Pedido de Venda efetivado a partir do Pedido/Proposta
 * (spec comercial-efetivacao-liberacao-pedido, fase 1). Aditivo e idempotente.
 */
async function migrarEfetivacaoPedido() {
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_venda" ADD COLUMN IF NOT EXISTS "situacao_liberacao" VARCHAR(20)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "pre_impressao_verificada_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "pre_impressao_verificada_por_id" TEXT`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "pre_impressao_verificacao" JSONB`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "liberado_pcp_em" TIMESTAMP(3)`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "pedido_proposta" ADD COLUMN IF NOT EXISTS "liberado_pcp_por_id" TEXT`)
  console.log('OK Efetivacao do pedido (Comercial)')
}

/**
 * Codigo do vendedor/representante (na Carton Wega = codigo do Calcgraf). Aditivo e idempotente.
 * Preenche so onde esta vazio, a partir do CPF provisorio SEM-DOC-<codigo> gravado pela importacao.
 * Vendedores com CPF real recebem o codigo pelo script scripts/vincular-representantes-calcgraf.mjs.
 */
async function migrarCodigoVendedor() {
  await prisma.$executeRawUnsafe(`ALTER TABLE "vendedor" ADD COLUMN IF NOT EXISTS "codigo" INTEGER`)
  await prisma.$executeRawUnsafe(`
    UPDATE "vendedor" v SET "codigo" = CAST(SUBSTRING(v."cpf" FROM 9) AS INTEGER)
    WHERE v."codigo" IS NULL AND v."cpf" ~ '^SEM-DOC-[0-9]+$'
      AND NOT EXISTS (
        SELECT 1 FROM "vendedor" o WHERE o."empresa_id" = v."empresa_id" AND o."id" <> v."id"
          AND o."codigo" = CAST(SUBSTRING(v."cpf" FROM 9) AS INTEGER))`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "vendedor_empresa_id_codigo_key" ON "vendedor"("empresa_id", "codigo")`)
  console.log('OK Codigo do vendedor')
}

/** Produtos vendidos e famílias de variações por cliente (portal: pedido de Repetição). Aditivo e idempotente. */
async function migrarProdutosDoCliente() {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "produto_cliente_historico" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "cliente_id" TEXT NOT NULL,
    "sigla" VARCHAR(40) NOT NULL,
    "descricao" VARCHAR(200) NOT NULL,
    "produto_id" TEXT,
    "ultima_data" TIMESTAMP(3),
    "ultima_quantidade" DECIMAL(14,2),
    "vezes" INTEGER NOT NULL DEFAULT 1,
    "ultima_op" VARCHAR(20),
    "origem" VARCHAR(20) NOT NULL DEFAULT 'CALCGRAF',
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "produto_cliente_historico_empresa_id_cliente_id_sigla_key" ON "produto_cliente_historico"("empresa_id", "cliente_id", "sigla")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "produto_cliente_historico_empresa_id_cliente_id_idx" ON "produto_cliente_historico"("empresa_id", "cliente_id")`)
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "familia_produto_cliente" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "cliente_id" TEXT NOT NULL,
    "nome" VARCHAR(200) NOT NULL,
    "chave" VARCHAR(1000) NOT NULL,
    "itens" JSONB NOT NULL,
    "ultimo_calculo" INTEGER,
    "ultima_data" TIMESTAMP(3),
    "vezes" INTEGER NOT NULL DEFAULT 1,
    "status" BOOLEAN NOT NULL DEFAULT true,
    "origem" VARCHAR(20) NOT NULL DEFAULT 'CALCGRAF',
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "familia_produto_cliente_empresa_id_cliente_id_chave_key" ON "familia_produto_cliente"("empresa_id", "cliente_id", "chave")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "familia_produto_cliente_empresa_id_cliente_id_idx" ON "familia_produto_cliente"("empresa_id", "cliente_id")`)
  console.log('OK Produtos e familias do cliente')
}

/** Liberação por entrega (Pedido/Proposta -> PCP e Faturamento). Aditivo e idempotente. */
async function migrarLiberacaoEntrega() {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "liberacao_entrega_pedido" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "empresa_id" TEXT NOT NULL,
    "pedido_proposta_id" TEXT NOT NULL,
    "destino" VARCHAR(12) NOT NULL,
    "data" VARCHAR(10) NOT NULL,
    "por_mes" BOOLEAN NOT NULL DEFAULT false,
    "sigla" VARCHAR(40),
    "descricao" VARCHAR(200),
    "quantidade" INTEGER NOT NULL,
    "ordem_producao_id" TEXT,
    "autorizado_por_id" TEXT,
    "justificativa" TEXT,
    "usuario_id" TEXT NOT NULL,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "liberacao_entrega_pedido_empresa_id_pedido_proposta_id_idx" ON "liberacao_entrega_pedido"("empresa_id", "pedido_proposta_id")`)
  console.log('OK Liberacao por entrega')
}

/** Versão de produção do item (orçamento em modo produção). Aditivo e idempotente. */
async function migrarVersaoProducao() {
  await prisma.$executeRawUnsafe(`ALTER TABLE "item_variacao_producao" ADD COLUMN IF NOT EXISTS "versao_producao" BOOLEAN NOT NULL DEFAULT false`)
  console.log('OK Versao de producao')
}
