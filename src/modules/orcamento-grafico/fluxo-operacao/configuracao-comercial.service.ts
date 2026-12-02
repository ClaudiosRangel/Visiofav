/**
 * Flags de configuração do fluxo Comercial por empresa (tabela Parametro, prefixo "comercial.").
 *
 * - comercial.preOrcamentoVisivel: mostra o botão "Solicitar pré-orçamento" na Pré-impressão.
 *   Padrão DESLIGADO (oculto). Basta ligar a flag para voltar a usar, sem mexer em código.
 *
 * empresaId EXPLÍCITO em toda query.
 */
import { prisma } from '../../../lib/prisma'

export const CHAVE_PRE_ORCAMENTO_VISIVEL = 'comercial.preOrcamentoVisivel'

export interface ConfiguracaoComercial {
  preOrcamentoVisivel: boolean
}

export async function preOrcamentoVisivel(empresaId: string): Promise<boolean> {
  const p = await prisma.parametro.findUnique({
    where: { empresaId_chave: { empresaId, chave: CHAVE_PRE_ORCAMENTO_VISIVEL } },
    select: { valor: true },
  })
  return p?.valor === 'true'
}

export async function obterConfiguracaoComercial(empresaId: string): Promise<ConfiguracaoComercial> {
  return { preOrcamentoVisivel: await preOrcamentoVisivel(empresaId) }
}

export async function salvarConfiguracaoComercial(
  empresaId: string,
  dados: Partial<ConfiguracaoComercial>,
): Promise<ConfiguracaoComercial> {
  if (dados.preOrcamentoVisivel !== undefined) {
    const valor = dados.preOrcamentoVisivel ? 'true' : 'false'
    await prisma.parametro.upsert({
      where: { empresaId_chave: { empresaId, chave: CHAVE_PRE_ORCAMENTO_VISIVEL } },
      create: { empresaId, chave: CHAVE_PRE_ORCAMENTO_VISIVEL, valor },
      update: { valor },
    })
  }
  return obterConfiguracaoComercial(empresaId)
}
