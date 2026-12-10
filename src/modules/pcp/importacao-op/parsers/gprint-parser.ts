/**
 * Parser para PDFs de OP gerados pelo sistema GPrint (Calcograf).
 *
 * Layout típico do GPrint:
 * - Cabeçalho: empresa, OP, cliente, produto, descrição, formato, quantidade, pedido
 * - Programação de Entrega
 * - Materiais: papel (tipo, formato, gramatura, peso), tintas (CMYK + Pantone), vernizes, colas
 * - Impressão: tipo, máquina, tempos fixo/variável
 * - Acabamentos: lista de operações com tempos
 * - Cortadeira: detalhes de corte
 * - Observações
 * - Múltiplas vias (1ª via produção, 2ª via faturamento)
 */

// ============================================================================
// TIPOS
// ============================================================================

export interface DadosOpGprint {
  sistemaOrigem: 'GPRINT'
  cabecalho: CabecalhoOp
  materiais: MaterialOp[]
  etapas: EtapaOp[]
  // Planos da OS (ex.: TAMPA, CAIXA, BOLSA). Preenchido SÓ quando o PDF tem
  // 2+ planos na tabela de processo (OS multi-componente). Para OS de plano
  // único fica vazio e o fluxo atual (etapas[] achatado) é usado — garante
  // não-regressão. Spec pcp-planos-frente-costa-rc (Fase B/C).
  planos: PlanoOp[]
  cortadeira: CortadeiraOp | null
  montagem: MontagemOp | null
  tiragem: number | null
  observacoes: ObservacoesOp
  embalagem: EmbalagemOp | null
  confianca: number // 0-100%
  avisos: string[]
}

export interface PlanoOp {
  nome: string            // "TAMPA", "CAIXA", "BOLSA"
  formato: string | null  // "780 x 480"
  cores: string | null    // "4x0 +V"
  tiragem: number | null
  montagem: string | null // "2x2"
  acabamentoTexto: string | null // texto bruto da coluna Acabamento
  etapas: EtapaOp[]       // etapas derivadas do acabamentoTexto
  // Frente/costa (Fase C): true quando Cores é NxM com N>0 e M>0 (retiração).
  frenteCosta: boolean
  coresFrente: string | null // "7x0"
  coresCosta: string | null  // "5x0"
  // Material PRINCIPAL do plano (da tabela "Plano/Material/Formato/Quant(Kg)").
  // É o cartão real (ex.: "NZ Fibra Longa 200"), NÃO o Micro Pardo do plano
  // "(M)" de acoplagem. Preenchido ao casar o nome do plano com a tabela de
  // materiais do PDF. Spec pcp-planos-frente-costa-rc.
  material: string | null
  gramatura: number | null // extraída do nome do material (ex.: 200)
  pesoKg: number | null    // Quant(Kg) do plano
  aproveitamento: number | null // coluna "Aprov" (peças por folha) — p/ tiragem
  matriz: string | null    // faca/matriz de corte DESTE plano (ex.: "2468B - Caixa")
}

export interface CabecalhoOp {
  numeroOp: string | null
  revisao: string | null
  cliente: string | null
  codigoCliente: string | null
  produto: string | null
  descricao: string | null
  formatoFinal: string | null
  quantidade: number | null
  excedente: number | null
  pedido: string | null
  codigoAcabado: string | null
  // Todos os códigos acabados do PDF. Quando > 1, a OP agrupa múltiplos
  // produtos (ex.: 1031707/4471/4472) e NÃO deve ser vinculada a um único
  // produto cadastrado — a descrição do PDF prevalece.
  codigosAcabados: string[]
  vendedor: string | null
  calculo: string | null
  dataEmissao: string | null
  programacaoEntrega: ProgramacaoEntrega[]
}

export interface ProgramacaoEntrega {
  quantidade: number
  data: string
}

export interface MaterialOp {
  descricao: string
  quantidade: number
  unidade: string
  tipo: 'PAPEL' | 'TINTA' | 'VERNIZ' | 'COLA' | 'FACA' | 'OUTRO'
  detalhes?: {
    gramatura?: number
    larguraMm?: number
    comprimentoMm?: number
    aproveitamento?: number
    corPantone?: string
    percentual?: number
    tipoCor?: string // CMYK, PANTONE
  }
}

export interface EtapaOp {
  sequencia: number
  descricao: string
  tipo: 'IMPRESSAO' | 'ACABAMENTO' | 'CORTADEIRA' | 'COLAGEM' | 'VERNIZ' | 'OUTRO'
  maquina: string | null
  tempoFixoMin: number
  tempoVariavelMin: number
  detalhes: string | null
  // Quando a OS é multi-plano, indica a qual plano (nome) esta etapa pertence.
  // null para OS de plano único (fluxo legado). Spec pcp-planos-frente-costa-rc.
  planoNome?: string | null
  // Nomes dos planos/componentes que esta etapa atende, extraídos do sufixo
  // "(TAMPA,CAIXA,BOLSA)" do nome da operação. Uma operação física (ex.:
  // Cortadeira) processa vários planos numa passagem. [] quando não é
  // multi-plano. Spec pcp-planos-frente-costa-rc (modelo Opção 1).
  planosNomes?: string[]
  // Linhas visuais de continuação da operação, na ordem do PDF (também são
  // anexadas a `detalhes`). Usadas para reconhecer o grupo de planos que
  // quebrou de linha, ex.: "Jato ... (Cartão" + "01,Cartão 02)" (OP 3270).
  continuacoes?: string[]
  // Só para etapas de COLAGEM: o texto exato do tipo de colagem extraído do
  // PDF (o trecho após a "/" na linha da coladeira, ex.: "Colagem Lateral",
  // "Fundo Automático"). null para etapas que não são de colagem.
  tipoColagem: string | null
}

export interface CortadeiraOp {
  linhas: Array<{
    quantidade: number
    gramatura: number
    larguraCm: number
    comprimentoCm: number
    observacao: string | null
  }>
  totalFolhas: number
}

export interface MontagemOp {
  descricao: string
  aproveitamento: number
  quantidade: number
}

export interface ObservacoesOp {
  gerais: string[]
  producao: string[]
  bobinas: string[]
  expedicao: string[]
  tipoOp: string | null   // NOVO, REPETIÇÃO, ALTERAÇÃO, PILOTO, etc. (extraído de "Obs.: Serviço ...")
  matriz: string | null   // Ex: "1376B", "2529B - COM BRAILLE" (extraído da seção Acabamentos)
  formatoPlano: string | null // Ex: "600 x 910" (extraído de Form.Corte do Plano)
  coresPlano: string | null // Ex: "6x0", "5x0 +V" (extraído da coluna Cores do Plano)
  // Formato do MICRO (linha "(M)" da tabela de planos — ex.: "Cartão (M)
  // Micro Pardo Formato 290  795 x 655 ..."). Usado na folha de ACOPLAGEM
  // (pedido do Caio). Null quando a OS não tem plano de micro.
  formatoMicro: string | null
  /** Formato (folha) do cartão: 1ª linha da tabela de planos que não é micro. */
  formatoCartao?: string | null
}

export interface EmbalagemOp {
  tipoCaixa: string | null
  quantidadePorCaixa: number | null
  tipoColagem: string | null
  observacao: string | null
}

// ============================================================================
// DETECÇÃO DO SISTEMA
// ============================================================================

export function isGprintPdf(texto: string): boolean {
  return texto.includes('GPrint') || texto.includes('Calcograf') || texto.includes('Calcgraf') || texto.includes('Sistema Calcograf') || texto.includes('Sistema Calcgraf')
}

// ============================================================================
// PARSER PRINCIPAL
// ============================================================================

export function parseGprintPdf(texto: string): DadosOpGprint {
  const avisos: string[] = []
  let camposEncontrados = 0
  const camposTotal = 10 // campos obrigatórios esperados

  const cabecalho = extrairCabecalho(texto, avisos)
  if (cabecalho.numeroOp) camposEncontrados++
  if (cabecalho.cliente) camposEncontrados++
  if (cabecalho.produto || cabecalho.descricao) camposEncontrados++
  if (cabecalho.quantidade) camposEncontrados++
  if (cabecalho.pedido) camposEncontrados++

  const materiais = extrairMateriais(texto, avisos)
  if (materiais.length > 0) camposEncontrados += 2

  let etapas = extrairEtapas(texto, avisos)

  // Planos (multi-componente). Aditivo: só populado quando há 2+ planos.
  const planos = extrairPlanos(texto)

  // Modelo Opção 2 (confirmado com o cliente): cada plano é controlado
  // SEPARADAMENTE (iniciar/apontar/concluir por plano). A operação do GPrint
  // traz o SUFIXO "(PLANO1,PLANO2,...)" com os planos que atende; nós
  // DESMEMBRAMOS a operação em UMA ETAPA POR PLANO (ex.: "Cortadeira
  // (BOLSA,CAIXA,TAMPA)" → 3 etapas: Cortadeira [BOLSA], [CAIXA], [TAMPA]).
  // A OP só conclui quando TODAS as etapas de TODOS os planos fecharem.
  if (planos.length >= 2 && etapas.length > 0) {
    const nomesPlanosValidos = new Set(planos.map((p) => p.nome.toUpperCase().replace(/\s*\(M\)\s*$/i, '').trim()))
    const expandidas: EtapaOp[] = []
    let seq = 1
    for (const e of etapas) {
      // O sufixo "(PLANO1,PLANO2,...)" pode estar no NOME da operação
      // (ex.: "Cortadeira (Grande) (BOLSA,CAIXA,TAMPA)") OU no DETALHE depois
      // da "/" (ex.: "Verniz / Heidelberg CD 5cores (TAMPA)" e "Fechadora de
      // Caixa / Diana (Coladeira) (CAIXA)"). Procuramos nos dois: primeiro no
      // nome; se não achar, no detalhe. Validado com a OP-3133 real.
      let nomes = extrairPlanosDoSufixo(e.descricao, nomesPlanosValidos)
      if (nomes.length === 0 && e.detalhes) {
        // Só aceita o sufixo do DETALHE quando ele é um grupo "(PLANO,...)" no
        // FINAL do texto do detalhe (ex.: "Heidelberg CD 5cores (TAMPA)" e
        // "Diana (Coladeira) (CAIXA)"). Isso evita pegar um "(BOLSA,CAIXA,
        // TAMPA)" que apareça NO MEIO de um detalhe longo (ex.: a linha de
        // continuação do Dayuan "...Acoplado Repetição (BOLSA,CAIXA,TAMPA)
        // 2477B - Tampa / 2478B - Bolsa", que não é o plano real da operação).
        nomes = extrairPlanosSufixoFinal(e.detalhes, nomesPlanosValidos)
      }
      // Grupo de planos que QUEBROU de linha no PDF (OP 3270):
      //   "Jato (acoplagem) ... (Cartão" + continuação "01,Cartão 02)"
      //   "Bobst E ... Repetição / Matriz: ..." + continuação "(Cartão 01,Cartão 02)  2"
      const quebra = nomes.length === 0 ? planosDeGrupoQuebrado(e, nomesPlanosValidos) : null
      if (quebra) nomes = quebra.nomes
      // "(Todos os planos)" no nome ou no detalhe: a operação vale para CADA
      // plano da OS (mesmo desmembramento do sufixo com todos os planos).
      if (nomes.length === 0 && reTodosPlanos.test(`${e.descricao} ${e.detalhes ?? ''}`)) {
        nomes = planos.map((p) => p.nome)
      }
      // Nome base da operação SEM o sufixo de planos (ex.: "Cortadeira (Grande)").
      let nomeBase = removerSufixoPlanos(e.descricao, nomesPlanosValidos).replace(reTodosPlanosGlobal, '').trim()
      if (quebra?.cortarNomeEmParentese) nomeBase = nomeBase.replace(/\s*\([^()]*$/, '').trim()
      // `maquina` é a fonte do NOME DO CENTRO na confirmação — tem que ser o
      // nome-base LIMPO (sem o sufixo de planos), senão o centro é criado como
      // "Destacar (BOLSA,CAIXA,TAMPA)" em vez de "Destacar".
      const maquinaBase = extrairNomeMaquina(nomeBase)
      if (nomes.length >= 2) {
        // Desmembra: uma etapa por plano, vinculada ao plano (planoNome).
        for (const nomePlano of nomes) {
          expandidas.push({
            ...e,
            sequencia: seq++,
            descricao: `${nomeBase} — ${nomePlano}`,
            maquina: maquinaBase,
            planoNome: nomePlano,
            planosNomes: [nomePlano],
          })
        }
      } else if (nomes.length === 1) {
        expandidas.push({ ...e, sequencia: seq++, descricao: `${nomeBase} — ${nomes[0]}`, maquina: maquinaBase, planoNome: nomes[0], planosNomes: nomes })
      } else {
        // Sem sufixo de plano reconhecível — mantém a etapa como está.
        expandidas.push({ ...e, sequencia: seq++ })
      }
    }
    etapas = expandidas

    // CASO OP-3143: multi-plano cujas operações da seção "Acabamentos" NÃO
    // trazem o sufixo "(PLANO)" — então NENHUMA etapa recebeu plano acima.
    // Nesse caso, cada plano tem o SEU roteiro na tabela de processo
    // (plano.etapas, da coluna Acabamento). Geramos as etapas POR PLANO: o
    // roteiro de cada plano + impressão desmembrada em FRENTE/COSTA quando o
    // plano é retiração (frenteCosta). Assim CARTUCHO e BERÇO (ambos 5x5)
    // ficam cada um com suas etapas e 2 passagens na impressão.
    const nenhumaComPlano = etapas.every((e) => !e.planoNome)
    const todosPlanosTemEtapas = planos.every((p) => p.etapas && p.etapas.length > 0)
    if (nenhumaComPlano && todosPlanosTemEtapas) {
      const porPlano: EtapaOp[] = []
      let seqP = 1
      // Etapa de IMPRESSÃO achatada (comum) — serve de molde para as faces.
      const impressaoMolde = etapas.find((e) => e.tipo === 'IMPRESSAO')
      for (const p of planos) {
        // Impressão do plano: se frente/costa, 2 passagens; senão 1.
        if (impressaoMolde) {
          if (p.frenteCosta) {
            for (const face of ['FRENTE', 'COSTA']) {
              porPlano.push({ ...impressaoMolde, sequencia: seqP++, descricao: `${impressaoMolde.descricao} — ${p.nome} ${face}`, planoNome: `${p.nome} ${face}`, planosNomes: [`${p.nome} ${face}`] })
            }
          } else {
            porPlano.push({ ...impressaoMolde, sequencia: seqP++, descricao: `${impressaoMolde.descricao} — ${p.nome}`, planoNome: p.nome, planosNomes: [p.nome] })
          }
        }
        // Demais etapas do roteiro do plano (uma por operação, sem desmembrar
        // por face — a folha já é uma só do acabamento em diante).
        for (const e of p.etapas) {
          porPlano.push({ ...e, sequencia: seqP++, descricao: `${e.descricao} — ${p.nome}`, maquina: extrairNomeMaquina(e.descricao), planoNome: p.nome, planosNomes: [p.nome] })
        }
      }
      if (porPlano.length > 0) etapas = porPlano
    }
  }

  // ── FRENTE/COSTA de PLANO ÚNICO (retiração — ex.: OP-3092 cores 5x1) ──
  // Regra confirmada pelo usuário (05/10/2026): a retiração é um fenômeno da
  // IMPRESSORA (a mesma folha passa 2× na máquina). Portanto só a etapa de
  // IMPRESSÃO é desmembrada em 2 (FRENTE e COSTA), controláveis
  // separadamente; os demais centros (cortadeira/acabamento/colagem) ficam
  // com UMA etapa única (a folha já é uma só). A OP só conclui quando as 2
  // faces + as etapas únicas fecharem (regra every(CONCLUIDA) existente).
  //
  // Só se aplica quando há EXATAMENTE 1 plano e ele é frenteCosta — o caso
  // multi-componente (2+ planos) já foi tratado acima e tem sua própria
  // lógica de faces na confirmação, se necessário.
  if (planos.length === 1 && planos[0].frenteCosta && etapas.length > 0) {
    const expandidas: EtapaOp[] = []
    let seq = 1
    for (const e of etapas) {
      if (e.tipo === 'IMPRESSAO') {
        // Desmembra a impressão em FRENTE e COSTA (2 passagens).
        for (const face of ['FRENTE', 'COSTA']) {
          expandidas.push({
            ...e,
            sequencia: seq++,
            descricao: `${e.descricao} — ${face}`,
            planoNome: face,
            planosNomes: [face],
          })
        }
      } else {
        // Demais centros: etapa única, vinculada à FRENTE (default).
        expandidas.push({ ...e, sequencia: seq++, planoNome: 'FRENTE', planosNomes: ['FRENTE'] })
      }
    }
    etapas = expandidas
  }

  // Fallback (OS tipo A, raro): multi-plano SEM seção de acabamentos — usa as
  // etapas derivadas da tabela de planos, cada uma marcada com planoNome.
  if (planos.length >= 2 && etapas.length === 0) {
    const etapasDePlanos: EtapaOp[] = []
    let seq = 1
    for (const p of planos) {
      for (const e of p.etapas) {
        etapasDePlanos.push({ ...e, sequencia: seq++, planoNome: p.nome, planosNomes: [p.nome] })
      }
    }
    if (etapasDePlanos.length > 0) etapas = etapasDePlanos
  }

  if (etapas.length > 0) camposEncontrados += 2

  const cortadeira = extrairCortadeira(texto)
  const montagem = extrairMontagem(texto)
  const tiragem = extrairTiragem(texto)
  const observacoes = extrairObservacoes(texto)
  const embalagem = extrairEmbalagem(texto)

  if (observacoes.gerais.length > 0 || observacoes.producao.length > 0) camposEncontrados++

  const confianca = Math.round((camposEncontrados / camposTotal) * 100)

  return {
    sistemaOrigem: 'GPRINT',
    cabecalho,
    materiais,
    etapas,
    planos,
    cortadeira,
    montagem,
    tiragem,
    observacoes,
    embalagem,
    confianca,
    avisos,
  }
}

// ============================================================================
// EXTRAÇÃO DO CABEÇALHO
// ============================================================================

function extrairCabecalho(texto: string, avisos: string[]): CabecalhoOp {
  const cabecalho: CabecalhoOp = {
    numeroOp: null,
    revisao: null,
    cliente: null,
    codigoCliente: null,
    produto: null,
    descricao: null,
    formatoFinal: null,
    quantidade: null,
    excedente: null,
    pedido: null,
    codigoAcabado: null,
    codigosAcabados: [],
    vendedor: null,
    calculo: null,
    dataEmissao: null,
    programacaoEntrega: [],
  }

  // Número da OP: "O.P.: 2.849 R" ou "O.P.: 2849" ou "O.P.: 4/101"
  const matchOp = texto.match(/O\.P\.?:?\s*([\d.,/\-]+)\s*([A-Z])?/i)
  if (matchOp) {
    cabecalho.numeroOp = matchOp[1].replace(/\./g, '')
    cabecalho.revisao = matchOp[2] || null
  } else {
    avisos.push('Número da OP não encontrado')
  }

  // Cliente
  const matchCliente = texto.match(/Cliente:\s*(.+?)(?:\s{2,}|Cód|Fone|$)/i)
  if (matchCliente) {
    cabecalho.cliente = matchCliente[1].trim()
  }

  // Código do Cliente
  const matchCodCliente = texto.match(/Cód\.?\s*Cliente:?\s*(\d+)/i)
  if (matchCodCliente) {
    cabecalho.codigoCliente = matchCodCliente[1]
  }

  // Produto
  const matchProduto = texto.match(/Produto:\s*(.+?)(?:\s{2,}|Descrição|$)/i)
  if (matchProduto) {
    const prod = matchProduto[1].trim()
    // Campo "Produto:" vazio no PDF: a regex captura o rótulo seguinte da linha
    // (ex.: "RM:"). Rótulo terminado em ":" não é valor — fica null.
    cabecalho.produto = /:$/.test(prod) ? null : prod
  }

  // Descrição — pode quebrar em VÁRIAS linhas visuais no PDF.
  // A 1ª linha traz "Descrição:  <texto>  [Cód. Acabado: NNNN]" (o rótulo do
  // código acabado costuma vir na MESMA linha). Quando o texto do produto é
  // longo, ele continua nas linhas SEGUINTES — que não são um novo rótulo
  // (Formato/Quantidade/Programação/Plano/Materiais) NEM um número puro (esses
  // números são os códigos acabados adicionais, capturados mais abaixo).
  // Ex. real (OP-2963): "CARTUCHOS BROMOPRIDA / CLORIDRATO DE AMBROXOL 7,5ML"
  // + linha seguinte "SOLUÇÃO ORAL 50ML" → descrição completa concatenada.
  {
    const linhasDesc = texto.split('\n')
    const idxDesc = linhasDesc.findIndex((l) => /Descri[çc][ãa]o:/i.test(l))
    if (idxDesc >= 0) {
      // 1ª linha: tudo após "Descrição:" e antes de "Cód. Acabado" (se estiver na mesma linha)
      const m1 = linhasDesc[idxDesc].match(/Descri[çc][ãa]o:\s*(.+?)(?:\s{2,}C[óo]d\.?\s*Acabado|$)/i)
      const partes: string[] = []
      if (m1 && m1[1].trim()) partes.push(m1[1].trim())

      // Rótulos que marcam o FIM do bloco de descrição (início de outra seção).
      const ehNovaSecao = (t: string) =>
        /^(Formato|Quantidade|Pedido|Programa[çc][ãa]o|Plano|Materiais|Cliente|Produto|Fone|Contato|Vendedor|Obs\.)/i.test(t)

      for (let i = idxDesc + 1; i < Math.min(linhasDesc.length, idxDesc + 5); i++) {
        const t = linhasDesc[i].trim()
        if (!t) continue
        if (ehNovaSecao(t)) break // chegou noutra seção
        if (/^\d{3,}$/.test(t)) continue // código acabado empilhado, não é descrição
        partes.push(t) // linha de continuação da descrição
      }

      if (partes.length > 0) {
        cabecalho.descricao = partes.join(' ').replace(/\s{2,}/g, ' ').trim()
      }
    }
  }

  // Formato Final
  const matchFormato = texto.match(/Formato\s*Final:?\s*([\d.,]+\s*x\s*[\d.,]+(?:\s*x?\s*[\d.,]+)?)\s*mm/i)
  if (matchFormato) {
    cabecalho.formatoFinal = matchFormato[1].trim()
  }

  // Quantidade
  // Padrão "Quantidade: 16.000 + 1.600 (excedente)" — soma principal + excedente
  const matchQtdExcedente = texto.match(/Quantidade:?\s*([\d.,]+)\s*\+\s*([\d.,]+)/i)
  if (matchQtdExcedente) {
    const principal = parseNumero(matchQtdExcedente[1])
    const exc = parseNumero(matchQtdExcedente[2])
    cabecalho.quantidade = principal + exc
    cabecalho.excedente = exc
  } else {
    const matchQtd = texto.match(/Quantidade:?\s*([\d.,]+)/i)
    if (matchQtd) {
      cabecalho.quantidade = parseNumero(matchQtd[1])
    } else {
      avisos.push('Quantidade não encontrada')
    }
  }

  // Excedente (fallback para formato alternativo onde número vem depois da palavra)
  if (!cabecalho.excedente) {
    const matchExcedente = texto.match(/\(excedente\)\s*([\d.,]+)/i) || texto.match(/excedente:?\s*([\d.,]+)/i)
    if (matchExcedente) {
      cabecalho.excedente = parseNumero(matchExcedente[1])
      // Se o excedente ainda não foi somado à quantidade, somar
      if (cabecalho.quantidade && !matchQtdExcedente) {
        cabecalho.quantidade += cabecalho.excedente
      }
    }
  }

  // Pedido
  const matchPedido = texto.match(/Pedido:?\s*([\d.,]+)/i)
  if (matchPedido) {
    cabecalho.pedido = matchPedido[1].replace(/\./g, '')
  }

  // Código(s) Acabado(s). O GPrint pode listar VÁRIOS códigos empilhados
  // (ex.: 1031707 / 4471 / 4472) quando a OP agrupa múltiplos produtos. O
  // primeiro vem na linha "Cód. Acabado:"; os demais nas linhas seguintes,
  // só com o número. Capturamos todos.
  const linhas = texto.split('\n')
  const idxAcab = linhas.findIndex((l) => /C[óo]d\.?\s*Acabado/i.test(l))
  const codigosAcabados: string[] = []
  if (idxAcab >= 0) {
    // Número na própria linha do rótulo
    const m0 = linhas[idxAcab].match(/C[óo]d\.?\s*Acabado:?\s*(\d+)/i)
    if (m0) codigosAcabados.push(m0[1])
    // Linhas seguintes: os códigos acabados empilhados vêm como números puros,
    // mas podem estar INTERCALADOS com linhas de continuação da DESCRIÇÃO do
    // produto (texto não-numérico) — ver OP-2963 real: "Cód. Acabado: 4694" /
    // "SOLUÇÃO ORAL 50ML" (continuação) / "4688" (2º código). Por isso NÃO
    // paramos no 1º texto não-numérico: coletamos todos os números puros e só
    // encerramos ao chegar num novo rótulo de seção (Formato/Quantidade/etc.).
    const ehNovaSecao = (t: string) =>
      /^(Formato|Quantidade|Pedido|Programa[çc][ãa]o|Plano|Materiais|Vendedor|Obs\.)/i.test(t)
    for (let i = idxAcab + 1; i < Math.min(linhas.length, idxAcab + 8); i++) {
      const t = linhas[i].trim()
      if (!t) continue
      if (ehNovaSecao(t)) break // fim do bloco de cabeçalho
      if (/^\d{3,}$/.test(t)) codigosAcabados.push(t) // código acabado empilhado
      // senão: linha de continuação da descrição — ignorar aqui (tratada acima)
    }
  }
  if (codigosAcabados.length > 0) {
    cabecalho.codigosAcabados = codigosAcabados
    // codigoAcabado: chave usada no de-para. Com 1 código = o próprio; com
    // vários (extensão de códigos abaixo) = concatenados por espaço, na ordem
    // do PDF (ex.: "1031707 4471 4472"). Assim o de-para distingue o produto
    // único do agrupamento multi-produto.
    cabecalho.codigoAcabado =
      codigosAcabados.length === 1 ? codigosAcabados[0] : codigosAcabados.join(' ')
  }

  // Vendedor
  const matchVendedor = texto.match(/Vendedor:?\s*(.+?)(?:\s{2,}|Pedido|$)/i)
  if (matchVendedor) {
    cabecalho.vendedor = matchVendedor[1].trim()
  }

  // Cálculo
  const matchCalculo = texto.match(/C[áa]lculo:?\s*([\d.,]+)/i)
  if (matchCalculo) {
    cabecalho.calculo = matchCalculo[1]
  }

  // Programação de entrega:
  // Formato 1: "4590 - 1.200.000 para 06/07/26, 1.000.000 para 02/08/26"
  // Formato 2: "4617 - 01/07/26" (código - data, sem quantidade)
  const progTexto = capturarTextoProgramacaoEntrega(texto)
  if (progTexto) {
    // Formato 1: quantidade + "para" + data
    const partes = progTexto.matchAll(/([\d.,]+)\s*(?:para|p\/)\s*(\d{2}\/\d{2}\/\d{2,4})/gi)
    for (const parte of partes) {
      cabecalho.programacaoEntrega.push({
        quantidade: parseNumero(parte[1]),
        data: parte[2],
      })
    }
    // Formato 2 (fallback): código - data (sem "para")
    if (cabecalho.programacaoEntrega.length === 0) {
      const matchSimples = progTexto.match(/(\d{2}\/\d{2}\/\d{2,4})/)
      if (matchSimples) {
        cabecalho.programacaoEntrega.push({
          quantidade: cabecalho.quantidade || 0,
          data: matchSimples[1],
        })
      }
    }
  }

  return cabecalho
}

/**
 * Captura o texto da "Programação de Entrega" incluindo linhas de continuação.
 * Quando há muitas entregas o PDF quebra a lista em mais de uma linha
 * (ex.: "... 26.000 para" / "07/12/26, 26.000 para 08/12/26").
 */
export function capturarTextoProgramacaoEntrega(texto: string): string | null {
  const m = texto.match(/Programa[çc][ãa]o\s*de\s*Entrega:?([^\n]*)/i)
  if (!m || m.index === undefined) return null
  let acumulado = m[1].replace(/\bMaterial.*$|\bPlano.*$/i, '').trim()
  const resto = texto.slice(m.index + m[0].length).split('\n')
  const continuacao = /^\s*(?:(?:[\d.,]+\s*)?(?:para|p\/)\b|[\d.,]+\s*(?:para|p\/)|\d{2}\/\d{2}\/\d{2,4})/i
  for (const linha of resto.slice(1)) {
    if (!linha.trim()) break
    if (!continuacao.test(linha)) break
    acumulado += ' ' + linha.trim()
  }
  return acumulado || null
}

// ============================================================================
// EXTRAÇÃO DE MATERIAIS
// ============================================================================

function extrairMateriais(texto: string, avisos: string[]): MaterialOp[] {
  const materiais: MaterialOp[] = []

  // O PDF GPrint pode ter diferentes cabeçalhos de materiais:
  // "Materiais   Qtde." OU "Materiais   Quant.   Unid." OU "Materiais Diretos   Quant.   Unid."
  // Delimitador final: próxima seção conhecida ou nome da empresa repetida
  const secaoMateriais = texto.match(
    /Materiais(?:\s+Diretos)?\s+(?:Qtde\.|Quant\.?\s*Unid\.?)([\s\S]*?)(?=Obs\.\:|CARTON WEGA|Emitido\s*por|Reemitido|C[óo]d\.\s*do\s*cliente|Numero\s*do\s*pedido|O\.P\.:\s*[\d]|$)/i
  )
  if (!secaoMateriais) {
    avisos.push('Seção de materiais não encontrada')
    return materiais
  }

  const conteudo = secaoMateriais[1]

  // Estratégia 1: Formato tabular com nome + quantidade + unidade na mesma linha
  // Ex: "Stora Enzo Bobina 191   1.921,47   KG"
  const regexLinhaTabular = /^(.+?)\s{2,}([\d.,]+)\s{1,}(KG|PC|UN|LT|ML|M2?|CX|RSM|PÇ|PCS?)$/gim
  const matchesTabular = [...conteudo.matchAll(regexLinhaTabular)]

  if (matchesTabular.length > 0) {
    for (const m of matchesTabular) {
      let nome = m[1].trim()
      const qtd = parseNumero(m[2])
      let unid = m[3].toUpperCase()

      // Extrair detalhe de cor inline: "Escala (CMYK) (25%)" ou "Pantone 01 (CW030S- LARANJA) (70%)"
      // Manter a descrição completa com a informação de cor
      let corPantone: string | undefined
      let percentual: number | undefined
      let tipoCor: string | undefined
      let nomeParaTipo = nome // nome sem parenteses para classificar o tipo

      const matchCorInline = nome.match(/^(.+?)\s+\(([^)]+)\)\s*\((\d+)%\)$/)
      if (matchCorInline) {
        nomeParaTipo = matchCorInline[1].trim()
        const corInfo = matchCorInline[2].trim()
        percentual = parseFloat(matchCorInline[3])
        // Detectar CMYK/CYMK (variações comuns) ou nome "Escala"
        if (/^C[YM][YM]K$/i.test(corInfo) || /^escala$/i.test(nomeParaTipo)) {
          tipoCor = 'CMYK'
        } else {
          tipoCor = 'PANTONE'
          corPantone = corInfo
        }
        // nome continua com a info completa: "Escala (CMYK) (25%)"
      }

      // Ignorar linhas de header ou rodapé
      if (/^(Obs|Emitido|Reemitido|Caixa Padr|Seguir)/i.test(nomeParaTipo)) continue

      let tipo: MaterialOp['tipo'] = 'OUTRO'
      if (/cola/i.test(nomeParaTipo)) tipo = 'COLA'
      else if (/verniz|primer/i.test(nomeParaTipo)) tipo = 'VERNIZ'
      else if (/escala|pantone|tinta|cmyk/i.test(nomeParaTipo)) tipo = 'TINTA'
      else if (/faca|clich[eê]|destacador/i.test(nomeParaTipo)) tipo = 'FACA'
      else if (/bobina|stora|suzano|klabin|papel|micro\s*pardo|micro\s*maculado|accurate|billerud|silverpack|triplex|duplex|cart[aã]o|fibra\s*longa|\bnz\b|reciclato|kraft|couch[eê]|supremo|avanta|ensocoat|kromopak|ningbo/i.test(nomeParaTipo)) tipo = 'PAPEL'
      else if (/^CD$/i.test(nomeParaTipo)) tipo = 'FACA'

      if (tipo === 'FACA') unid = 'UN'

      materiais.push({
        descricao: nome,
        quantidade: qtd,
        unidade: unid,
        tipo,
        detalhes: (tipoCor || corPantone || percentual) ? { tipoCor, corPantone, percentual } : undefined,
      })
    }

    if (materiais.length === 0) {
      avisos.push('Nenhum material encontrado no PDF')
    }
    return materiais
  }

  // Estratégia 2 (fallback): Formato separado — nomes, quantidades e unidades em blocos distintos
  // Extrair nomes dos materiais (linhas que não são números nem unidades)
  // Extrair detalhes de cor (linhas que começam com "(")
  // Extrair quantidades (números decimais)
  // Extrair unidades (KG, PC, UN, etc.)

  const linhas = conteudo.split(/\s{2,}|\n/).map(s => s.trim()).filter(s => s.length > 0)

  const nomes: string[] = []
  const detalhes: string[] = []
  const quantidades: number[] = []
  const unidades: string[] = []

  for (const linha of linhas) {
    // É unidade?
    if (/^(KG|PC|UN|LT|ML|M|M2|CX|RSM)$/i.test(linha)) {
      unidades.push(linha.toUpperCase())
      continue
    }
    // É número/quantidade?
    if (/^[\d.,]+$/.test(linha) && !linha.includes('/')) {
      quantidades.push(parseNumero(linha))
      continue
    }
    // É detalhe de cor? (começa com "(")
    if (/^\(/.test(linha)) {
      detalhes.push(linha)
      continue
    }
    // É nome de material (não é header, não é "Obs", não é data)
    if (linha.length > 2 && !/^(Materiais|Qtde|Quant|Unid|Obs|Emitido|Reemitido|Caixa Padr)/i.test(linha)) {
      nomes.push(linha)
    }
  }

  // Montar materiais pareando nomes com quantidades e unidades
  // Completar unidades faltantes com KG (padrão da indústria gráfica)
  while (unidades.length < nomes.length) unidades.push('KG')

  for (let i = 0; i < nomes.length; i++) {
    const nome = nomes[i]
    const qtd = quantidades[i] ?? 0
    let unid = unidades[i] ?? 'KG'

    let tipo: MaterialOp['tipo'] = 'OUTRO'
    if (/cola/i.test(nome)) tipo = 'COLA'
    else if (/verniz|primer/i.test(nome)) tipo = 'VERNIZ'
    else if (/escala|pantone|tinta|cmyk/i.test(nome)) tipo = 'TINTA'
    else if (/faca|clich[eê]|destacador/i.test(nome)) tipo = 'FACA'
    else if (/bobina|stora|suzano|klabin|papel|micro\s*pardo|micro\s*maculado|accurate|billerud|silverpack|triplex|duplex|cart[aã]o|fibra\s*longa|\bnz\b|reciclato|kraft|couch[eê]|supremo|avanta|ensocoat|kromopak|ningbo/i.test(nome)) tipo = 'PAPEL'

    // Corrige unidade para FACA (sempre UN)
    if (tipo === 'FACA') unid = 'UN'

    // Buscar detalhe de cor associado (Escala → (CMYK)(60%), Pantone → (CW0288...))
    const detalhe = tipo === 'TINTA' && detalhes.length > 0 ? detalhes.shift() : undefined
    let corPantone: string | undefined
    let percentual: number | undefined
    let tipoCor: string | undefined
    let descricaoFinal = nome

    if (detalhe) {
      const matchCmyk = detalhe.match(/\(C[YM][YM]K\)\s*\((\d+)%\)/i)
      const matchPantone = detalhe.match(/\(([^)]+)\)\s*\((\d+)%\)/i)
      if (matchCmyk) {
        tipoCor = 'CMYK'
        percentual = parseFloat(matchCmyk[1])
      } else if (matchPantone) {
        tipoCor = 'PANTONE'
        corPantone = matchPantone[1]
        percentual = parseFloat(matchPantone[2])
      }
      // Incluir informação de cor na descrição
      descricaoFinal = `${nome} ${detalhe}`
    }

    materiais.push({
      descricao: descricaoFinal,
      quantidade: qtd,
      unidade: unid,
      tipo,
      detalhes: (tipoCor || corPantone || percentual) ? { tipoCor, corPantone, percentual } : undefined,
    })
  }

  if (materiais.length === 0) {
    avisos.push('Nenhum material encontrado no PDF')
  }

  return materiais
}

// ============================================================================
// EXTRAÇÃO DE ETAPAS
// ============================================================================

function extrairEtapas(texto: string, avisos: string[]): EtapaOp[] {
  const etapas: EtapaOp[] = []
  let seq = 1

  // Impressão — "Offset Plana Heidelberg CD 7cores   03:30   10:29"
  const matchImpressao = texto.match(/(Offset|Digital|Flexo|Rotativa)\s+(.+?)\s+(\d{2}:\d{2})\s+(\d{2}:\d{2})/i)
  if (matchImpressao) {
    etapas.push({
      sequencia: seq++,
      descricao: `Impressão - ${matchImpressao[1]} ${matchImpressao[2].trim()}`,
      tipo: 'IMPRESSAO',
      maquina: extrairNomeMaquina(`${matchImpressao[1]} ${matchImpressao[2]}`),
      tempoFixoMin: tempoParaMinutos(matchImpressao[3]),
      tempoVariavelMin: tempoParaMinutos(matchImpressao[4]),
      detalhes: null,
      tipoColagem: null,
    })
  }

  // Acabamentos — cada etapa ocupa uma linha visual no PDF, no formato:
  //   "NOME  / DETALHE  HH:MM  HH:MM"
  // Quando o detalhe é longo, o PDF quebra em mais de uma linha visual (ex:
  // "Cortadeira (Grande) (Impressos)  / 13.640 folhas 65,8 x 121,0 cm -  00:15  05:23"
  // seguida de "entrando direto em máquina" na linha seguinte). Uma linha de
  // continuação não termina em dois tempos HH:MM — é reanexada à linha anterior
  // antes de extrair nome/detalhe/tempos.
  // Delimitador: "Obs.:" (com dois-pontos) ou "Materiais" — NUNCA apenas
  // "Obs." sem dois-pontos. Linhas de acabamento legítimas frequentemente
  // contêm a palavra "obs." minúscula no meio da frase (ex.: "Cortadeira
  // (Grande) / Segue obs. de impressão"), referindo-se à observação da
  // impressão, não ao campo real de observações do documento. Com a versão
  // antiga (`Obs\.` sem ":", case-insensitive), essa menção incidental era
  // confundida com o fim da seção, descartando todas as etapas seguintes
  // (ex.: Destacar, Guilhotina, Laminação maior/menor ficavam de fora).
  // O parser de Materiais já usa `Obs\.\:` por este mesmo motivo — replicado
  // aqui para manter a mesma regra nos dois pontos do arquivo.
  const secaoAcab = texto.match(/Acabamentos\s+Fixo\s+Vari[áa]vel([\s\S]*?)(?:Obs\.:|Materiais)/i)
  if (secaoAcab) {
    const linhasBrutasRaw = secaoAcab[1].split('\n').map((l) => l.trim()).filter((l) => l.length > 0)

    // COSTURA CIRÚRGICA de grupo de planos "(M)" quebrado (bug real OP-3154 —
    // Bimac/Acoplagem). O grupo "(CAIXA (M),TAMPA (M))" abre no fim do NOME de
    // uma linha e FECHA numa linha seguinte curta, com os tempos no meio:
    //   "Bimac (Acoplagem) Cartão+Micro Fornecido (CAIXA  / Segue obs  00:30  05:30"
    //   "(M),TAMPA (M))"
    // Só costuramos quando a PRÓXIMA linha é claramente a cauda de um grupo de
    // acoplagem "(M)": casa `^\(M\)` ou termina em "(M))". Isso é restrito o
    // bastante para NÃO afetar nomes com "(" legítimo e aberto como "Dayuan
    // (Corte e Vinc" (cuja próxima linha NÃO começa com "(M)"). A cauda entra
    // ANTES dos dois tempos, reconstruindo o grupo íntegro.
    const reCaudaMicro = /^\(M\)|^\([^)]*\(M\)|\(M\)\)\s*$/i
    const reTempos = /\s+(\d{2,3}:\d{2})\s+(\d{2,3}:\d{2})\s*$/
    const linhasBrutas: string[] = []
    for (let i = 0; i < linhasBrutasRaw.length; i++) {
      let linha = linhasBrutasRaw[i]
      const prox = linhasBrutasRaw[i + 1]
      // Linha com "(" aberto não fechado E próxima linha é cauda de "(M)".
      const abertos = (linha.match(/\(/g)?.length || 0) - (linha.match(/\)/g)?.length || 0)
      if (abertos > 0 && prox && reCaudaMicro.test(prox.trim())) {
        const cauda = prox.trim()
        // A cauda fecha o grupo que ficou ABERTO no NOME da operação (antes do
        // primeiro " / " de detalhe). Então inserimos a cauda logo ANTES do
        // primeiro " / " — assim "(CAIXA" + "(M),TAMPA (M))" vira
        // "(CAIXA (M),TAMPA (M))" DENTRO do nome. Se não houver " / ", inserimos
        // antes dos tempos; se também não houver, concatenamos ao fim.
        const idxBarra = linha.indexOf(' / ')
        const mT = linha.match(reTempos)
        if (idxBarra >= 0) {
          linha = linha.slice(0, idxBarra) + ' ' + cauda + linha.slice(idxBarra)
        } else if (mT && mT.index !== undefined) {
          linha = linha.slice(0, mT.index) + ' ' + cauda + mT[0]
        } else {
          linha = `${linha} ${cauda}`
        }
        i++ // consumiu a cauda
      }
      linhasBrutas.push(linha)
    }

    // Índice, no array `etapas`, da última etapa criada dentro desta seção —
    // usado para anexar linhas de continuação de detalhe (texto que quebrou
    // em mais de uma linha visual no PDF e não casa no padrão "nome + tempos").
    let ultimaEtapaIdx: number | null = null

    for (const linha of linhasBrutas) {
      if (/^Caixa\s*Padr/i.test(linha)) continue
      if (/^(Obs|Embalagem)/i.test(linha)) continue

      // Tempos podem ter 2 ou 3 dígitos de hora (ex: "133:20" = 133 minutos e
      // 20 segundos, ou "02:05"), então o padrão aceita \d{2,3} antes dos ":".
      //
      // IMPORTANTE: o separador entre o nome/detalhe e os dois tempos usa
      // \s+ (1 ou mais espaços), não \s{2,} (2 ou mais). O número exato de
      // espaços inseridos pelo pdf-extractor depende do kerning entre o
      // último caractere do texto e o "HH:MM" seguinte — variação de
      // renderização de fonte que NADA tem a ver com a estrutura real da
      // linha. Usar \s{2,} aqui já causou o mesmo texto (com o mesmo
      // conteúdo lógico) ser parseado como etapa própria em uma execução e
      // como "continuação" (perdendo a etapa) em outra, sem nenhuma mudança
      // no PDF de origem. Como a âncora "$" já garante que os dois tempos
      // estão no fim da linha, \s+ é suficiente e não depende de kerning.
      const matchLinha = linha.match(/^(.+?)\s+(\d{2,3}:\d{2})\s+(\d{2,3}:\d{2})\s*$/)
      if (!matchLinha) {
        // Não bate no padrão de etapa (nome + 2 tempos) — é continuação do
        // detalhe da última etapa já reconhecida nesta seção.
        if (ultimaEtapaIdx !== null) {
          const etapaAnterior = etapas[ultimaEtapaIdx]
          etapaAnterior.detalhes = etapaAnterior.detalhes ? `${etapaAnterior.detalhes} ${linha}` : linha
          etapaAnterior.continuacoes = [...(etapaAnterior.continuacoes ?? []), linha]
        }
        continue
      }

      const resto = matchLinha[1].trim()
      const tempoFixoMin = tempoParaMinutos(matchLinha[2])
      const tempoVariavelMin = tempoParaMinutos(matchLinha[3])

      // Nome = tudo antes da primeira "/"; detalhe = restante (pode ter mais "/")
      const partesBarra = resto.split(/\s*\/\s*/)
      const nome = partesBarra[0].trim()
      const detalhe = partesBarra.length > 1 ? partesBarra.slice(1).join(' / ').trim() : null

      if (nome.length <= 3) continue

      let tipo: EtapaOp['tipo'] = 'ACABAMENTO'
      if (/cortadeira|corte/i.test(nome)) tipo = 'CORTADEIRA'
      else if (/colagem|cola|coladeira/i.test(nome)) tipo = 'COLAGEM'
      else if (/verniz/i.test(nome)) tipo = 'VERNIZ'

      // Para etapas de colagem, o detalhe após a "/" É o tipo de colagem
      // (ex.: "AFT70 (Coladeira) Lateral Simples / Colagem Lateral" → detalhe
      // "Colagem Lateral"). Guarda o texto exato. Para máquinas de colagem
      // cujo tipo vem no próprio nome (ex.: "Fundo Automático") sem "/",
      // usa o nome como fallback.
      let tipoColagem: string | null = null
      if (tipo === 'COLAGEM') {
        tipoColagem = detalhe || nome
      }

      etapas.push({
        sequencia: seq++,
        descricao: nome,
        tipo,
        maquina: extrairNomeMaquina(nome),
        tempoFixoMin,
        tempoVariavelMin,
        detalhes: detalhe,
        tipoColagem,
      })
      ultimaEtapaIdx = etapas.length - 1
    }
  }

  if (etapas.length === 0) {
    avisos.push('Nenhuma etapa de produção encontrada no PDF')
  }

  return etapas
}

/**
 * Extrai os nomes de planos do sufixo "(PLANO1,PLANO2,...)" de uma descrição
 * de etapa. Ex.: "Cortadeira (Grande) (BOLSA,CAIXA,TAMPA)" → ["BOLSA","CAIXA",
 * "TAMPA"]. Só considera grupos entre parênteses cujos itens (separados por
 * vírgula) sejam TODOS nomes de planos conhecidos — assim "(Grande)" ou
 * "(Corte e Vinc)" não são confundidos com planos. Retorna [] se não achar.
 */
function extrairPlanosSufixoFinal(detalhe: string, nomesValidos: Set<string>): string[] {
  // O detalhe pode ter vários segmentos separados por "/" (ex.:
  // "Heidelberg CD 5cores (CAIXA,TAMPA) / Verniz Primer"). O grupo de planos
  // "(PLANO,...)" costuma vir ao FIM de UM desses segmentos — não
  // necessariamente ao fim absoluto do detalhe. Testamos o fim de CADA
  // segmento. Isso casa o Verniz ("...5cores (CAIXA,TAMPA)" é fim do 1º
  // segmento) MAS NÃO casa o Dayuan ("...Acoplado Repetição (BOLSA,CAIXA,
  // TAMPA)  2469B - Tampa" — o grupo NÃO está no fim de nenhum segmento,
  // pois é seguido de "2469B - Tampa" no mesmo segmento), evitando o
  // falso-positivo. Pega o 1º segmento que casar.
  const norm = (s: string) => s.toUpperCase().replace(/\s*\(M\)\s*$/i, '').trim()
  const segmentos = detalhe.split('/').map((s) => s.trim()).filter(Boolean)
  for (const seg of segmentos) {
    const m = seg.match(/\(([^()]+)\)\s*$/)
    if (!m) continue
    const itens = m[1].split(',').map((s) => s.trim()).filter(Boolean)
    if (itens.length === 0) continue
    const todosSaoPlanos = itens.every((it) => nomesValidos.has(norm(it)))
    if (todosSaoPlanos) return itens
  }
  return []
}

const reTodosPlanos = /\(\s*todos\s+os\s+planos\s*\)/i
const reTodosPlanosGlobal = /\s*\(\s*todos\s+os\s+planos\s*\)/gi

/**
 * Reconhece o grupo "(PLANO1,PLANO2)" que o PDF quebrou em duas linhas. Só olha
 * a 1ª linha de continuação da operação e só aceita quando todos os itens são
 * planos conhecidos — assim continuações que trazem um grupo NO MEIO do texto
 * (ex.: Dayuan da OP-3133, "...Repetição (BOLSA,CAIXA,TAMPA) 2477B") ficam de fora.
 *  - Nome termina com "(" aberto e a continuação fecha o grupo:
 *      "... (Cartão" + "01,Cartão 02)"  →  ["Cartão 01", "Cartão 02"]
 *  - A continuação COMEÇA com o grupo inteiro:
 *      "(Cartão 01,Cartão 02)  2"       →  ["Cartão 01", "Cartão 02"]
 */
function planosDeGrupoQuebrado(
  e: EtapaOp,
  nomesValidos: Set<string>,
): { nomes: string[]; cortarNomeEmParentese: boolean } | null {
  const norm = (s: string) => s.toUpperCase().replace(/\s*\(M\)\s*$/i, '').replace(/\s+/g, ' ').trim()
  const prox = e.continuacoes?.[0]?.trim()
  if (!prox) return null
  const validos = (itens: string[]) => itens.length > 0 && itens.every((it) => nomesValidos.has(norm(it)))

  const aberto = e.descricao.match(/\(([^()]*)$/)
  const fecha = prox.match(/^([^()]*)\)/)
  if (aberto && fecha) {
    const itens = `${aberto[1]} ${fecha[1]}`.split(',').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
    if (validos(itens)) return { nomes: itens, cortarNomeEmParentese: true }
  }

  const inicio = prox.match(/^\(([^()]+)\)/)
  if (inicio) {
    const itens = inicio[1].split(',').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
    if (validos(itens)) return { nomes: itens, cortarNomeEmParentese: false }
  }
  return null
}

function extrairPlanosDoSufixo(descricao: string, nomesValidos: Set<string>): string[] {
  const norm = (s: string) => s.toUpperCase().replace(/\s*\(M\)\s*$/i, '').trim()

  // Caso ACOPLAGEM (Bimac): o grupo FINAL contém sub-parênteses "(M)", ex.:
  // "...Fornecido (CAIXA (M),TAMPA (M))". O regex simples abaixo não captura
  // grupos aninhados; aqui tentamos primeiro o grupo externo no FIM da string,
  // tolerando 1 nível de aninhamento. Cada item ("CAIXA (M)") é normalizado
  // removendo o "(M)" → "CAIXA", e validado contra os planos conhecidos.
  const mAninhado = descricao.match(/\(([^()]*(?:\([^()]*\)[^()]*)+)\)\s*$/)
  if (mAninhado) {
    const itens = mAninhado[1].split(',').map((s) => s.trim()).filter(Boolean)
    if (itens.length > 0 && itens.every((it) => nomesValidos.has(norm(it)))) {
      return itens.map((it) => norm(it))
    }
  }

  const grupos = [...descricao.matchAll(/\(([^()]+)\)/g)]
  for (let i = grupos.length - 1; i >= 0; i--) {
    const itens = grupos[i][1].split(',').map((s) => s.trim()).filter(Boolean)
    if (itens.length === 0) continue
    const todosSaoPlanos = itens.every((it) => nomesValidos.has(norm(it)))
    if (todosSaoPlanos) {
      // Mantém a ordem/caixa original dos itens do PDF.
      return itens
    }
  }
  return []
}

/**
 * Remove o sufixo "(PLANO1,PLANO2,...)" do nome da operação, preservando o
 * resto (ex.: "Cortadeira (Grande) (BOLSA,CAIXA,TAMPA)" → "Cortadeira
 * (Grande)"). Remove apenas o grupo entre parênteses cujos itens são TODOS
 * planos conhecidos. Se não houver, devolve a descrição original (trim).
 */
function removerSufixoPlanos(descricao: string, nomesValidos: Set<string>): string {
  const norm = (s: string) => s.toUpperCase().replace(/\s*\(M\)\s*$/i, '').trim()
  // 1º: remove grupo FINAL com "(M)" aninhado (acoplagem Bimac):
  // "...Fornecido (CAIXA (M),TAMPA (M))" → "...Fornecido".
  let base = descricao.replace(/\s*\(([^()]*(?:\([^()]*\)[^()]*)+)\)\s*$/, (match, conteudo) => {
    const itens = String(conteudo).split(',').map((s) => s.trim()).filter(Boolean)
    if (itens.length > 0 && itens.every((it) => nomesValidos.has(norm(it)))) return ''
    return match
  })
  // 2º: remove grupos simples de planos "(BOLSA,CAIXA,TAMPA)".
  base = base.replace(/\s*\(([^()]+)\)/g, (match, conteudo) => {
    const itens = String(conteudo).split(',').map((s) => s.trim()).filter(Boolean)
    if (itens.length > 0 && itens.every((it) => nomesValidos.has(norm(it)))) {
      return '' // é grupo de planos → remove
    }
    return match // mantém (ex.: "(Grande)")
  })
  return base.replace(/\s{2,}/g, ' ').trim()
}

// ============================================================================
// EXTRAÇÃO DE PLANOS (multi-componente: TAMPA, CAIXA, BOLSA...)
// ============================================================================

/**
 * Extrai os planos da tabela de processo do GPrint. Layout típico (uma linha
 * por plano), colunas separadas por 2+ espaços no texto reconstruído:
 *
 *   Plano   Formato   Mont.  Tiragem   Cores   Máq.Impr.   Chapa  Acabamento
 *   TAMPA   780 x 480  2x2   1.375     4x0 +V  Heidelberg  4      Cortadeira, Guilhotina, ...
 *   CAIXA   831 x 585  1x2   2.750     4x0     Heidelberg  4      Cortadeira, SG, ...
 *   BOLSA   648 x 830  2x1   2.750     0x0                        Cortadeira, Plastificadora, ...
 *
 * Retorna [] (lista vazia) quando há 0 ou 1 plano reconhecível — nesse caso o
 * fluxo atual (etapas[] achatado) é usado, garantindo NÃO-REGRESSÃO para OS de
 * plano único. Só retorna planos quando identifica 2+.
 *
 * O (M) nas linhas "TAMPA (M)" / "CAIXA (M)" é o plano de MICRO (acoplagem) e
 * costuma ter cores 0x0 — é agregado ao plano-pai pela raiz do nome quando o
 * acabamento é só "Bimac (Acoplagem)" (não gera plano separado).
 */
/**
 * Extrai a matriz/faca de corte POR plano. No PDF, a operação de corte/vinco
 * lista as matrizes com o NOME do plano ao lado, ex.:
 *   "Matriz: 2468B - Caixa / 2505B - Bolsa / 2469B - Tampa"
 * Retorna um mapa NOME-DO-PLANO (maiúsculo, sem "(M)") → "2468B - Caixa".
 * Casa códigos no formato <dígitos>[letra opcional] seguidos de "- <plano>".
 * O nome do plano casado é usado como chave (normalizado). Só mapeia nomes de
 * planos que fazem sentido (até ~20 chars, sem dígitos no nome).
 */
function extrairMatrizesPorPlano(texto: string): Map<string, string> {
  const mapa = new Map<string, string>()
  const norm = (s: string) => s.toUpperCase().replace(/\s*\(M\)\s*$/i, '').trim()
  // Ex.: "2468B - Caixa", "2505 - Bolsa", "M2469B - Tampa"
  const re = /\b(M?\d{3,5}[A-Z]?)\s*[-–]\s*([A-Za-zÀ-ú]{3,20})\b/g
  for (const m of texto.matchAll(re)) {
    const codigo = m[1].trim()
    const planoNome = norm(m[2])
    // Ignora nomes que claramente não são plano (palavras comuns do detalhe).
    if (/^(FACA|NOVA|BRAILLE|COM|SEM|ONDA|CORTE|VINCO|VINC|REPETI|ACOPLAD)/i.test(planoNome)) continue
    if (!mapa.has(planoNome)) mapa.set(planoNome, `${codigo} - ${m[2].trim()}`)
  }
  return mapa
}

function extrairPlanos(texto: string): PlanoOp[] {
  // Materiais por plano (tabela "Plano/Material/Formato/Quant(Kg)/..."): mapa
  // nome-do-plano → { material, gramatura, pesoKg, aproveitamento }. Usado
  // para cada plano mostrar o SEU cartão (não o Micro Pardo do (M)).
  const materiaisPorPlano = extrairMateriaisPorPlano(texto)
  // Matriz/faca por plano (ex.: "2468B - Caixa / 2505B - Bolsa / 2469B - Tampa")
  const matrizesPorPlano = extrairMatrizesPorPlano(texto)

  // Isola a seção da tabela de processo: do cabeçalho que contém
  // "Mont." "Tiragem" "Cores" ... "Acabamento" até a próxima seção conhecida.
  const secao = texto.match(/Formato\s+Mont\.?\s+Tiragem\s+Cores[\s\S]*?Acabamento([\s\S]*?)(?=Obs\.?:|Materiais|Emitido\s*por|Reemitido|CARTON WEGA|$)/i)
  if (!secao) return []

  const bruto = secao[1]
  const linhas = bruto.split('\n').map((l) => l.trim()).filter((l) => l.length > 0)

  // Agrupa linhas por plano: uma nova linha de plano começa quando casa o
  // padrão "NOME  <formato NNNxNNN>". Linhas que não casam são continuação do
  // acabamento do plano corrente (o GPrint quebra a coluna Acabamento em
  // várias linhas visuais).
  type Acc = { nome: string; formato: string | null; resto: string }
  const grupos: Acc[] = []
  // Nome do plano: letras/espaços/parênteses (ex.: "TAMPA", "CAIXA (M)", "BOLSA")
  const reInicioPlano = /^([A-ZÀ-Ú][A-ZÀ-Ú0-9\s()\/]+?)\s{2,}(\d{2,4})\s*x\s*(\d{2,4})\b(.*)$/i

  // Linha que marca o FIM da tabela de processo (início da seção Impressão).
  // Sem isso, o acabamento do ÚLTIMO plano "engole" a seção Impressão inteira
  // (bug OP-3143: BERÇO absorvia "Impressão Fixo Variável Offset Plana...").
  const reFimTabela = /^(Impress[ãa]o\b|Fixo\s+Vari[áa]vel|Offset\s+Plana|Digital\b|Flexo\b|Rotativa\b)/i
  let fimTabela = false
  for (const linha of linhas) {
    if (fimTabela) break
    if (reFimTabela.test(linha)) { fimTabela = true; break }
    const m = linha.match(reInicioPlano)
    if (m) {
      grupos.push({
        nome: m[1].trim(),
        formato: `${m[2]} x ${m[3]}`,
        resto: (m[4] || '').trim(),
      })
    } else if (grupos.length > 0) {
      // continuação do acabamento do plano corrente
      grupos[grupos.length - 1].resto += ' ' + linha
    }
  }

  // O "(M)" é o plano de MICRO (acoplagem), NÃO um plano/componente separado —
  // ele acompanha um plano-pai de mesma raiz (ex.: "Cartão (M)" acompanha
  // "Cartão"; "TAMPA (M)" acompanha "TAMPA"). Removemos os grupos "(M)" cuja
  // raiz já existe como plano principal, para não inflar a contagem de planos.
  // Bug real OP-3145: "Cartão" + "Cartão (M)" eram contados como 2 planos →
  // painel mostrava pai/filho numa OS de plano ÚNICO. Agora sobra só "Cartão".
  const raizDe = (nome: string) => nome.toUpperCase().replace(/\s*\(M\)\s*$/i, '').trim()
  const raizesPrincipais = new Set(grupos.filter((g) => !/\(M\)\s*$/i.test(g.nome)).map((g) => raizDe(g.nome)))
  const gruposFiltrados = grupos.filter((g) => {
    const ehMicro = /\(M\)\s*$/i.test(g.nome)
    // Remove o "(M)" se há um plano principal de mesma raiz (caso normal).
    return !(ehMicro && raizesPrincipais.has(raizDe(g.nome)))
  })
  grupos.length = 0
  grupos.push(...gruposFiltrados)

  // Regra de ativação dos planos:
  // - 2+ grupos → multi-componente (TAMPA/CAIXA/BOLSA): sempre processa.
  // - 1 grupo → só processa se for RETIRAÇÃO (frente/costa): cores `NxM` com
  //   N>0 e M>0 (ex.: 5x1). Caso contrário (OS de plano único SEM retiração,
  //   cores `Nx0`), retorna [] e segue o fluxo legado de etapas achatadas
  //   (NÃO-REGRESSÃO). `grupoUnicoEhRetiracao` usa a MESMA heurística de cores
  //   do loop abaixo (lookbehind p/ não confundir tiragem "16.500 x 2").
  if (grupos.length === 0) return []
  if (grupos.length === 1) {
    const coresMatches1 = [...grupos[0].resto.matchAll(/(?<![\d.])(\d)\s*x\s*(\d)(?![\d.])\s*(\+V[^\s]*)?/g)]
    const cor1 = coresMatches1.length >= 2 ? coresMatches1[1] : coresMatches1[0]
    const ehRetiracao = !!cor1 && parseInt(cor1[1]) > 0 && parseInt(cor1[2]) > 0
    if (!ehRetiracao) return []
  }

  const planos: PlanoOp[] = []
  let seq = 1
  for (const g of grupos) {
    const resto = g.resto

    // Montagem: primeiro NxN (ex.: 2x2, 1x2) na linha, sem casar dígito que
    // seja parte de número maior (ex.: tiragem "8.250 x 2").
    const mMont = resto.match(/(?<![\d.])(\d)\s*x\s*(\d)(?![\d.])/)
    const montagem = mMont ? `${mMont[1]}x${mMont[2]}` : null

    // Tiragem: número >= 100, possivelmente "N x 2" (duas passagens / retiração)
    const mTir = resto.match(/\b([\d.]{2,})\s*(?:x\s*2)?\b/)
    let tiragem: number | null = null
    for (const mm of resto.matchAll(/([\d.]{2,})(?:\s*x\s*2)?/g)) {
      const val = parseNumero(mm[1])
      if (val >= 100 && !/^\d+x\d+$/.test(mm[1])) { tiragem = val; break }
    }

    // Cores: NxM (com opcional +V). Pega o 1º NxM que não seja a montagem.
    // IMPORTANTE: o dígito à esquerda NÃO pode ser precedido por outro dígito
    // ou ponto — senão "8.250 x 2" (tiragem com 2 passagens) casaria como
    // "0x2" e seria confundido com cores. Usamos lookbehind negativo.
    let cores: string | null = null
    let frenteCosta = false
    let coresFrente: string | null = null
    let coresCosta: string | null = null
    const coresMatches = [...resto.matchAll(/(?<![\d.])(\d)\s*x\s*(\d)(?![\d.])\s*(\+V[^\s]*)?/g)]
    // A 1ª ocorrência costuma ser a montagem; a 2ª as cores. Se só houver uma,
    // e ela não for claramente a montagem, usa-a.
    const corCand = coresMatches.length >= 2 ? coresMatches[1] : coresMatches[0]
    if (corCand) {
      const n = parseInt(corCand[1])
      const mcor = parseInt(corCand[2])
      const v = corCand[3] ? ' ' + corCand[3].trim() : ''
      cores = `${n}x${mcor}${v}`
      if (n > 0 && mcor > 0) {
        frenteCosta = true
        coresFrente = `${n}x0`
        coresCosta = `${mcor}x0`
      }
    }

    // Acabamento: tudo após a última ocorrência de Máq.Impr./Chapa é difícil
    // de isolar por regex de coluna; heurística = pegar o trecho textual com
    // nomes de operação (após remover formato/mont/tiragem/cores/chapa/máquina).
    // Limpa resíduo "Ncores" (ex.: "7cores" da máquina de impressão
    // "Heidelberg CD 7cores" cuja quebra de linha vazou para o acabamento —
    // "Guilhotina 7cores maior" → "Guilhotina maior"). "Ncores" nunca faz
    // parte do nome de uma operação de acabamento.
    const acabamentoTexto = (extrairAcabamentoDoResto(resto) || '')
      .replace(/\b\d+\s*cores\b/gi, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim() || null
    const etapasPlano = derivarEtapasDeAcabamento(acabamentoTexto)

    // Material do plano (casado pelo nome, ignorando o sufixo "(M)").
    const chaveMat = g.nome.toUpperCase().replace(/\s*\(M\)\s*$/i, '').trim()
    const mat = materiaisPorPlano.get(chaveMat) || null
    const matrizPlano = matrizesPorPlano.get(chaveMat) ?? null

    planos.push({
      nome: g.nome,
      formato: g.formato,
      cores,
      tiragem,
      montagem,
      acabamentoTexto,
      etapas: etapasPlano,
      frenteCosta,
      coresFrente,
      coresCosta,
      matriz: matrizPlano,
      material: mat?.material ?? null,
      gramatura: mat?.gramatura ?? null,
      pesoKg: mat?.pesoKg ?? null,
      aproveitamento: mat?.aproveitamento ?? null,
    })
    seq++
  }

  return planos
}

/**
 * Extrai a tabela de materiais por plano do GPrint:
 *   "Plano  Material  Formato  Quant(Kg)  TR  Form. Corte  Form  Aprov"
 *   "TAMPA  NZ Fibra Longa 200  787 x 480  103,88  N  780 x 480  1/1  4"
 * Retorna mapa nome-do-plano (sem "(M)") → dados do material PRINCIPAL. Como
 * o plano "(M)" (Micro) vem DEPOIS do principal na tabela, e usamos a chave
 * sem "(M)", o principal é inserido primeiro e NÃO é sobrescrito pelo (M)
 * (guardamos só a 1ª ocorrência de cada chave = o cartão real).
 */
function extrairMateriaisPorPlano(texto: string): Map<string, { material: string; gramatura: number | null; pesoKg: number | null; aproveitamento: number | null }> {
  const mapa = new Map<string, { material: string; gramatura: number | null; pesoKg: number | null; aproveitamento: number | null }>()
  const secao = texto.match(/Plano\s+Material\s+Formato\s+Quant\(Kg\)[\s\S]*?Aprov([\s\S]*?)(?=Plano\s+Formato\s+Mont|Impress[ãa]o|Obs\.?:|$)/i)
  if (!secao) return mapa

  const linhas = secao[1].split('\n').map((l) => l.trim()).filter(Boolean)
  // Linha: NOME  MATERIAL...  FFF x FFF  PESO  TR  Form.Corte  Form  Aprov
  // Ex.: "TAMPA  NZ Fibra Longa 200  787 x 480  103,88  N  780 x 480  1/1  4"
  const re = /^([A-ZÀ-Ú][A-ZÀ-Ú0-9\s()\/]+?)\s{2,}(.+?)\s{2,}\d{2,4}\s*x\s*\d{2,4}\s+([\d.,]+)\s+[NS]\s+.*?(\d+)\s*$/i
  for (const linha of linhas) {
    const m = linha.match(re)
    if (!m) continue
    const nome = m[1].trim()
    const chave = nome.toUpperCase().replace(/\s*\(M\)\s*$/i, '').trim()
    if (mapa.has(chave)) continue // mantém o 1º (material principal, não o (M))
    const material = m[2].trim()
    const gramMatch = material.match(/(\d{2,4})\s*$/)
    mapa.set(chave, {
      material,
      gramatura: gramMatch ? parseInt(gramMatch[1]) : null,
      pesoKg: parseNumero(m[3]),
      aproveitamento: m[4] ? parseInt(m[4]) : null,
    })
  }
  return mapa
}

/**
 * Isola o texto da coluna Acabamento a partir do "resto" da linha do plano.
 * O resto contém: montagem, tiragem, cores, (máquina), (chapa) e o acabamento.
 * Heurística: o acabamento é a sequência de nomes de operação; localizamos o
 * primeiro nome de operação conhecido e pegamos dali até o fim.
 */
function extrairAcabamentoDoResto(resto: string): string | null {
  const reOperacao = /(Cortadeira|Guilhotina|Verniz|Lamina[çc][ãa]o|SG\b|Dayuan|Bobst|Destacar|Destacador|Plastificadora|Seladora|Fechadora|Bimac|Acoplag|Mazola|Corte\s*e\s*Vinc|Relevo|Clich[eê])/i
  const m = resto.match(reOperacao)
  if (!m || m.index === undefined) return null
  return resto.slice(m.index).replace(/\s{2,}/g, ' ').trim() || null
}

/**
 * Deriva etapas (EtapaOp) a partir do texto da coluna Acabamento de um plano.
 * Ex.: "Cortadeira (Grande), Guilhotina maior, Verniz, SG (Laminadora),
 * Dayuan (Corte e Vinc), Destacar" → 6 etapas. Split por vírgula respeitando
 * parênteses. Classifica o tipo pela mesma heurística de extrairEtapas.
 */
function derivarEtapasDeAcabamento(acabamento: string | null): EtapaOp[] {
  if (!acabamento) return []
  // Split por vírgula que NÃO esteja dentro de parênteses — PROTEGE
  // "Dayuan (Corte e Vinco)" de ser dividido no "e Vinco". Mas se os
  // parênteses estiverem DESBALANCEADOS (ex.: "Bobst E (Corte e Vi" com "("
  // aberto sem fechar — truncamento do GPrint), o controle por profundidade
  // ficaria "preso" e não separaria "Destacar"/"AFT70" seguintes (bug real
  // OP-3143 no plano BERÇO). Nesse caso, dividimos por vírgula ignorando os
  // parênteses.
  const abre = (acabamento.match(/\(/g) || []).length
  const fecha = (acabamento.match(/\)/g) || []).length
  const parensBalanceados = abre === fecha
  const tokens: string[] = []
  let depth = 0
  let atual = ''
  for (const ch of acabamento) {
    if (parensBalanceados) {
      if (ch === '(') depth++
      if (ch === ')') depth = Math.max(0, depth - 1)
    }
    if (ch === ',' && depth === 0) {
      if (atual.trim()) tokens.push(atual.trim())
      atual = ''
    } else {
      atual += ch
    }
  }
  if (atual.trim()) tokens.push(atual.trim())

  const etapas: EtapaOp[] = []
  let seq = 1
  for (const tRaw of tokens) {
    const nome = tRaw.trim()
    if (nome.length < 3) continue
    let tipo: EtapaOp['tipo'] = 'ACABAMENTO'
    if (/cortadeira|corte/i.test(nome)) tipo = 'CORTADEIRA'
    else if (/colagem|cola|coladeira/i.test(nome)) tipo = 'COLAGEM'
    else if (/verniz/i.test(nome)) tipo = 'VERNIZ'
    etapas.push({
      sequencia: seq++,
      descricao: nome,
      tipo,
      maquina: extrairNomeMaquina(nome),
      tempoFixoMin: 0,
      tempoVariavelMin: 0,
      detalhes: null,
      tipoColagem: tipo === 'COLAGEM' ? nome : null,
    })
  }
  return etapas
}

// ============================================================================
// EXTRAÇÃO CORTADEIRA
// ============================================================================

function extrairCortadeira(texto: string): CortadeiraOp | null {
  const linhas: CortadeiraOp['linhas'] = []

  // Padrão: "86.200 folhas Stora Enzo 222g 72,0 x 100,0 cm - entrando direto em máquina"
  const matchesCort = texto.matchAll(/([\d.,]+)\s*folhas?\s*(.+?)\s*(\d{2,3})g?\s*([\d.,]+)\s*x\s*([\d.,]+)\s*cm\s*(?:-\s*(.+?))?(?:\n|$)/gi)
  for (const m of matchesCort) {
    linhas.push({
      quantidade: parseNumero(m[1]),
      gramatura: parseFloat(m[3]),
      larguraCm: parseNumero(m[4]),
      comprimentoCm: parseNumero(m[5]),
      observacao: m[6]?.trim() || null,
    })
  }

  // Total de folhas
  const matchTotal = texto.match(/Total:?\s*([\d.,]+)\s*folhas/i)
  const totalFolhas = matchTotal ? parseNumero(matchTotal[1]) : linhas.reduce((s, l) => s + l.quantidade, 0)

  return linhas.length > 0 ? { linhas, totalFolhas } : null
}

// ============================================================================
// EXTRAÇÃO TIRAGEM (do Plano)
// ============================================================================

function extrairTiragem(texto: string): number | null {
  // A tiragem está na tabela "Plano" do PDF, na coluna "Tiragem" após "Mont."
  // O texto pode vir com múltiplos planos lado a lado:
  //   "2x2  2x2  16.500  16.500  5x0 +V  0x0" (dois planos agrupados por coluna)
  // Ou sequencial: "7x3   115.239   5x0 +V+V" (um plano por vez)
  
  const secaoPlano = texto.match(/Mont\.\s+Tiragem\s+Cores([\s\S]*?)(?:Impressão|Obs\.|$)/i)
  if (secaoPlano) {
    const conteudo = secaoPlano[1]
    
    // Estratégia: encontrar todos os números no conteúdo e pegar o primeiro >= 100
    // que NÃO seja parte de um formato (NNN x NNN) e NÃO seja um formato como "600"
    // A tiragem é tipicamente > 1000 para gráfica industrial
    const numeros = conteudo.matchAll(/([\d.,]+)/g)
    for (const m of numeros) {
      const raw = m[1]
      // Ignorar se é parte de formato "NNN x NNN" (olhar contexto)
      const posInicio = m.index!
      const contextoAntes = conteudo.substring(Math.max(0, posInicio - 5), posInicio)
      const contextoDepois = conteudo.substring(posInicio + raw.length, posInicio + raw.length + 5)
      
      // Pular se parece dimensão (precedido/seguido por "x" com espaço)
      // "20.000 x 2" é tiragem com 2 passagens (retiração), NÃO dimensão: o
      // multiplicador de passagem tem 1-2 dígitos, dimensão tem 3+ (ex.: 430 x 620).
      const contextoDepoisLongo = conteudo.substring(posInicio + raw.length, posInicio + raw.length + 8)
      const ehDimensaoAFrente = /^\s*x\s*\d{3,}/.test(contextoDepoisLongo)
      const ehPassagem = /^\s*x\s*\d{1,2}(?![\d.,])/.test(contextoDepoisLongo)
      if (/x\s*$/.test(contextoAntes) || ehDimensaoAFrente || (/^\s*x/.test(contextoDepois) && !ehPassagem)) continue
      
      // Pular se é formato NxN (como 2x2, 5x0)
      if (/^\d+x\d+$/.test(raw)) continue
      
      const valor = parseNumero(raw)
      // Tiragem em gráfica é tipicamente > 1000 folhas
      if (valor >= 1000) return valor
    }
  }

  return null
}

// ============================================================================
// EXTRAÇÃO MONTAGEM
// ============================================================================

function extrairMontagem(texto: string): MontagemOp | null {
  // Padrão: "Montagem: Cartucho Super Fresh 90G Menta - (21) - 2.200.000 un"
  // Ou:     "Montagem: Cartucho Microondulado 30CM X 100CM (4) - 60.000 un"
  const match = texto.match(/Montagem:?\s*(.+?)\s*-?\s*\((\d+)\)\s*-\s*([\d.,]+)\s*(?:un|pç)/i)
  if (match) {
    return {
      descricao: match[1].trim(),
      aproveitamento: parseInt(match[2]),
      quantidade: parseNumero(match[3]),
    }
  }
  return null
}

// ============================================================================
// EXTRAÇÃO DE OBSERVAÇÕES
// ============================================================================

function extrairObservacoes(texto: string): ObservacoesOp {
  const obs: ObservacoesOp = { gerais: [], producao: [], bobinas: [], expedicao: [], tipoOp: null, matriz: null, formatoPlano: null, coresPlano: null, formatoMicro: null }

  // Tipo OP: "Obs.: Serviço Novo" / "Serviço Repetição" / "Serviço Alteração" / "Serviço Piloto" etc.
  const matchTipoOp = texto.match(/Servi[çc]o\s+(Novo|Repeti[çc][ãa]o|Altera[çc][ãa]o|Piloto|Piloto\s*\/\s*Em\s*branco|[Vv]enda\s*de\s*cart[ãa]o)(?:\s*\/\s*(Novo|Repeti[çc][ãa]o|Altera[çc][ãa]o|Piloto))?/i)
  if (matchTipoOp) {
    let tipo = matchTipoOp[1].trim()
    if (matchTipoOp[2]) tipo += ' / ' + matchTipoOp[2].trim()
    obs.tipoOp = tipo.toUpperCase()
      .replace('REPETIÇÃO', 'REPETIÇÃO')
      .replace('REPETICAO', 'REPETIÇÃO')
      .replace('ALTERAÇÃO', 'ALTERAÇÃO')
      .replace('ALTERACAO', 'ALTERAÇÃO')
  }

  // Matriz: extrair do texto da seção de Acabamentos
  // Padrões: "/ Matriz: M2508", "/ Matriz 1376B", "/ Matriz 2529B - COM BRAILLE", "/ Matriz: M1376B - FACA NOVA"
  // "/ Matriz - 2367B" (com traço separador antes do código)
  const matchMatriz = texto.match(/Matriz[\s:]*[-–]?\s*(M?\d[\dA-Z]*(?:\s*[-–]\s*[A-Za-z\s]+)?)/i)
  if (matchMatriz) {
    obs.matriz = matchMatriz[1].trim().toUpperCase()
  } else {
    // Fallback: Buscar FACA no material como referência de matriz (ex: "2529B - COM BRAILLE")
    const matchFaca = texto.match(/(\d{3,5}[A-Z]?)\s*[-–]\s*(FACA NOVA|COM BRAILLE|SEM BRAILLE|NOVA)/i)
    if (matchFaca) {
      obs.matriz = `${matchFaca[1]} - ${matchFaca[2]}`.toUpperCase()
    }
  }

  // Formato do Plano: "Form.Corte" ou "Formato" na tabela do Plano — ex: "600 x 910", "500 x 970"
  // Prioridade 1: Form.Corte (formato da folha cortada) — números inteiros de 3+ dígitos
  const matchFormCorte = texto.match(/Form\.?\s*Corte:?\s*(\d{3,4})\s*x\s*(\d{3,4})/i)
  if (matchFormCorte) {
    obs.formatoPlano = `${matchFormCorte[1]} x ${matchFormCorte[2]}`
  } else {
    // Prioridade 2: Formato na tabela do Plano (próximo a "Material")
    const matchFormatoTab = texto.match(/Formato\s+([\d.]+)\s*x\s*([\d.]+)\s+(?:Quant|N|S)/i)
    if (matchFormatoTab) {
      obs.formatoPlano = `${matchFormatoTab[1]} x ${matchFormatoTab[2]}`
    } else {
      // Prioridade 3: qualquer "NNN x NNN" com dígitos >= 3 (formato de folha)
      const matchFormGenerico = texto.match(/(\d{3,4})\s*x\s*(\d{3,4})(?:\s|$)/i)
      if (matchFormGenerico) {
        obs.formatoPlano = `${matchFormGenerico[1]} x ${matchFormGenerico[2]}`
      }
    }
  }

  // Cores do Plano: "Cores" na tabela — ex: "6x0", "5x0 +V", "5x0+V+V"
  // Na seção entre Mont./Tiragem/Cores e Impressão, os dados vêm na ordem:
  //   Mont.(2x1)  Tiragem(40.000)  Cores(5x0 +V+V)  Máq.Impr.(Heidelberg...)
  // Cores é sempre NxN onde N é 1-9 e N2 é tipicamente 0 (impressão só frente)
  // Diferencia de Montagem (que tem padrões como 2x1, 4x2, 7x3 — N2 >= 1)
  const secaoCores = texto.match(/Mont\.\s+Tiragem\s+Cores([\s\S]*?)(?:Impressão|Obs\.|$)/i)
  if (secaoCores) {
    // Buscar padrão NxN com N2=0 seguido opcionalmente de +V (mais específico para cores)
    const matchCoresZero = secaoCores[1].match(/(\d)\s*x\s*0\s*(\+V[^a-z]*)?/i)
    if (matchCoresZero) {
      obs.coresPlano = `${matchCoresZero[1]}x0${matchCoresZero[2] ? ' ' + matchCoresZero[2].trim() : ''}`
    } else {
      // Fallback: buscar NxN com +V (se imprime frente e verso com verniz)
      const matchCoresComV = secaoCores[1].match(/(\d)\s*x\s*(\d)\s*(\+V[^a-z]+)/i)
      if (matchCoresComV) {
        obs.coresPlano = `${matchCoresComV[1]}x${matchCoresComV[2]} ${matchCoresComV[3].trim()}`
      }
    }
  }
  // Fallback: buscar na seção "Plano" após "Cores"
  if (!obs.coresPlano) {
    const matchCoresFallback = texto.match(/Cores\s+(\d+)\s*x\s*(\d+)\s*(\+V[^a-z]*)?/i)
    if (matchCoresFallback) {
      obs.coresPlano = `${matchCoresFallback[1]}x${matchCoresFallback[2]}${matchCoresFallback[3] ? ' ' + matchCoresFallback[3].trim() : ''}`
    }
  }

  // Obs gerais: "Obs.:   Serviço Novo" — captura só até próximo campo conhecido
  const matchObsGerais = texto.matchAll(/Obs\.?:?\s{1,5}([A-Z][^O][^\n]{2,40})(?=\s{2,}|Bobina|LXL|Montagem|Cortadeira|$)/gi)
  for (const m of matchObsGerais) {
    const val = m[1].trim()
    // Filtra textos que são dados de produção, não observações
    if (val.length > 2 && val.length < 80 &&
        !val.startsWith('Faturamento') &&
        !val.startsWith('Colagem') &&
        !/^\d/.test(val) &&
        !/Offset|Impressão|Heidelberg|Stora|CARTON|GPrint/i.test(val)) {
      obs.gerais.push(val)
    }
  }

  // Colagem como observação de embalagem
  const matchColagem = texto.match(/Colagem:\s*(.+?)(?=\s{2,}|Materiais|$)/i)
  if (matchColagem && matchColagem[1].trim().length < 50) {
    obs.gerais.push(`Colagem: ${matchColagem[1].trim()}`)
  }

  // Formato do MICRO: linha "(M)" da tabela de planos (Plano/Material/Formato).
  // Ex.: "Cartão (M)  Micro Pardo Formato 290  795 x 655  9.966,68  N  795 x 655  1/1  2"
  // O nome termina com "(M)" e o material contém "Micro". Pega o 1º "NNN x NNN"
  // (coluna Formato). Só a 1ª ocorrência (plano único de micro). Pedido do Caio
  // (folha de ACOPLAGEM exibe o formato do micro, não o do cartão).
  {
    const secaoPlanos = texto.match(/Plano\s+Material\s+Formato\s+Quant\(Kg\)[\s\S]*?Aprov([\s\S]*?)(?=Plano\s+Formato\s+Mont|Impress[ãa]o|Obs\.?:|$)/i)
    if (secaoPlanos) {
      const linhas = secaoPlanos[1].split('\n').map((l) => l.trim()).filter(Boolean)
      for (const linha of linhas) {
        // Linha de micro: nome termina com "(M)" e tem "Micro" no material.
        if (!/\(M\)\s{2,}/i.test(linha) && !/\(M\)\s+Micro/i.test(linha)) continue
        if (!/micro/i.test(linha)) continue
        const mFmt = linha.match(/(\d{3,4})\s*x\s*(\d{3,4})/)
        if (mFmt) {
          obs.formatoMicro = `${mFmt[1]} x ${mFmt[2]}`
          break
        }
      }
    }
  }

  // Formato do CARTÃO: 1ª linha da tabela de planos que não é micro (nem "(M)").
  {
    const secaoPlanos = texto.match(/Plano\s+Material\s+Formato\s+Quant\(Kg\)[\s\S]*?Aprov([\s\S]*?)(?=Plano\s+Formato\s+Mont|Impress[ãa]o|Obs\.?:|$)/i)
    if (secaoPlanos) {
      for (const linha of secaoPlanos[1].split('\n').map((l) => l.trim()).filter(Boolean)) {
        if (/\(M\)/i.test(linha) || /micro/i.test(linha)) continue
        const mFmt = linha.match(/(\d{3,4})\s*x\s*(\d{3,4})/)
        if (mFmt) {
          obs.formatoCartao = `${mFmt[1]} x ${mFmt[2]}`
          break
        }
      }
    }
  }

  // Bobinas em estoque/encomendadas — formato: "Bobina Stora Enzo 222g - 72,0 cm em estoque (13.793,0 kg)"
  const matchBobinas = texto.matchAll(/Bobina\s+([\w\s]+\d+g\s*-\s*[\d.,]+\s*cm\s+(?:em estoque|encomendad[oa])\s*\([\d.,]+\s*kg\))/gi)
  for (const m of matchBobinas) {
    obs.bobinas.push(m[1].trim())
  }

  // Indicações de produção
  if (texto.includes('Seguir contratual')) {
    obs.producao.push('Seguir contratual')
  }

  // Expedição
  const matchExp = texto.match(/Faturamento:\s*([A-Za-z\s]+?)(?=\s{2,}|Cód|$)/i)
  if (matchExp) {
    obs.expedicao.push(`Faturamento: ${matchExp[1].trim()}`)
  }

  return obs
}

// ============================================================================
// EXTRAÇÃO DE EMBALAGEM
// ============================================================================

function extrairEmbalagem(texto: string): EmbalagemOp | null {
  // "Caixa Padrão com 900 / Embalagens" ou "Colagem: Caixa 011 com 900 un"
  const matchCaixa = texto.match(/Caixa\s*Padr[ãa]o?\s*(?:com)?\s*(\d+)/i)
  const matchColagem = texto.match(/Colagem:?\s*(.+?)(?:\n|$)/i)

  if (matchCaixa || matchColagem) {
    return {
      tipoCaixa: matchCaixa ? 'Caixa Padrão' : null,
      quantidadePorCaixa: matchCaixa ? parseInt(matchCaixa[1]) : null,
      tipoColagem: matchColagem ? matchColagem[1].trim() : null,
      observacao: null,
    }
  }
  return null
}

// ============================================================================
// UTILITÁRIOS
// ============================================================================

/**
 * Converte string numérica brasileira para number.
 * "18.419,87" → 18419.87
 * "2.200.000" → 2200000
 */
function parseNumero(str: string): number {
  if (!str) return 0
  const limpo = str.trim()

  // Se tem vírgula como decimal: "18.419,87" → remover pontos, trocar vírgula por ponto
  if (limpo.includes(',')) {
    return parseFloat(limpo.replace(/\./g, '').replace(',', '.'))
  }

  // Se só tem pontos como separador de milhar: "2.200.000"
  // Heurística: se o último grupo após ponto tem 3 dígitos, é milhar
  const partes = limpo.split('.')
  if (partes.length > 1 && partes[partes.length - 1].length === 3) {
    return parseFloat(limpo.replace(/\./g, ''))
  }

  return parseFloat(limpo) || 0
}

/**
 * Converte tempo "HH:MM" para minutos.
 */
function tempoParaMinutos(tempo: string): number {
  const partes = tempo.split(':')
  if (partes.length !== 2) return 0
  return parseInt(partes[0]) * 60 + parseInt(partes[1])
}

/**
 * Extrai nome da máquina de uma string descritiva.
 *
 * IMPORTANTE (bug real corrigido 05/10/2026): máquinas gráficas com MODELO
 * entre parênteses logo após o nome — ex.: "Cortadeira (Grande)",
 * "Cortadeira (Pequena)" — são MÁQUINAS DIFERENTES (centros de produção
 * distintos). O regex antigo `(${m}[\w\s]*?\d*)` parava no "(" e devolvia só
 * "Cortadeira", fazendo TODAS as cortadeiras caírem no MESMO centro genérico
 * "Cortadeira" (e criando/duplicando esse centro). Agora preservamos um grupo
 * "(modelo)" imediatamente após o nome, de modo que "Cortadeira (Grande)"
 * resolva para o centro certo. Nomes sem parênteses continuam iguais.
 */
function extrairNomeMaquina(desc: string): string {
  // Tenta extrair nomes comuns de máquinas gráficas
  const maquinas = ['Heidelberg', 'KBA', 'Komori', 'Bobst', 'BOBST', 'AFT', 'Cortadeira']
  for (const m of maquinas) {
    if (desc.toLowerCase().includes(m.toLowerCase())) {
      // Pega o nome + modelo. Permite UM grupo "(modelo)" opcional logo após o
      // nome (ex.: "Cortadeira (Grande)") — mas não arrasta parênteses de
      // outras partes da descrição (o `\s*` só casa espaços entre o nome e o
      // "(", e `[^()]+` não entra em grupos aninhados).
      const regex = new RegExp(`(${m}[\\w\\s]*?\\d*(?:\\s*\\([^()]+\\))?)`, 'i')
      const match = desc.match(regex)
      return match ? match[1].trim() : m
    }
  }
  return desc.substring(0, 50).trim()
}
