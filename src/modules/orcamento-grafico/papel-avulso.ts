/**
 * Papel digitado na tela do item (descrição + preço, sem papel nem suporte do cadastro) é papel avulso:
 * o preço vira o preço manual do item, que é gravado e vale em todos os cálculos (item e Editor).
 * Sem isso o item calculava sem o coeficiente de tinta do suporte e divergia do Editor. Puro.
 */
export function aplicarPapelAvulsoDigitado(body: {
  papelId?: string | null
  suporteId?: string | null
  papelDescricao?: string | null
  precoKg?: number | null
  precoKgManual?: number | null
}): void {
  if (body.papelId || body.suporteId) return
  if (Number(body.precoKgManual ?? 0) > 0) return
  if (!String(body.papelDescricao ?? '').trim()) return
  const preco = Number(body.precoKg ?? 0)
  if (preco > 0) body.precoKgManual = preco
}
