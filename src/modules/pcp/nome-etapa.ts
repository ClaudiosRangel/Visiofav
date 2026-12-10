/**
 * Nome exibido da etapa conforme a MÁQUINA onde ela está de fato.
 *
 * A descrição da etapa vem do PDF/roteiro ("Guilhotina maior (Cartão)",
 * "Impressão - Offset Plana Heidelberg CD 5cores (Cartão)"). Quando o PCP move a
 * etapa para outra máquina (ex.: Guilhotina Tigger, CD - 7 CORES), a descrição
 * original passa a divergir. Este helper só DERIVA o nome para exibição; o dado
 * gravado não é alterado.
 */

const FAMILIA_GUILHOTINA = /^\s*guilhotina\b/i
const FAMILIA_CORTADEIRA = /^\s*cortadeira\b/i

export interface CentroParaNome {
  descricao: string | null | undefined
  tipoProcessoCodigo?: string | null
}

export function nomeEtapaPelaMaquina(descricao: string, centro: CentroParaNome | null | undefined): string {
  const maquina = centro?.descricao?.trim()
  if (!descricao || !maquina) return descricao

  // Guilhotina / Cortadeira: reconhecidas pelo NOME (sem tipo de processo próprio).
  for (const familia of [FAMILIA_GUILHOTINA, FAMILIA_CORTADEIRA]) {
    if (familia.test(descricao) && familia.test(maquina)) {
      const m = descricao.match(/^\s*(?:guilhotina|cortadeira)(?:\s+(?:maior|menor|de\s+\w+))?(?:\s*\((?:grande|pequena)\))?/i)
      if (m) return `${maquina}${descricao.slice(m[0].length)}`
    }
  }

  // Impressão: "Impressão - <máquina do roteiro> [(Cartão)]" → troca só o miolo.
  const tipo = (centro?.tipoProcessoCodigo || '').toUpperCase()
  if (!tipo || tipo === 'IMPRESSAO') {
    const m = descricao.match(/^(\s*Impress[ãa]o\s*-\s*)(.*?)(\s*(?:\(|\[).*)?$/i)
    if (m && m[2].trim()) return `${m[1]}${maquina}${m[3] ?? ''}`
  }

  return descricao
}
