import { describe, expect, it } from 'vitest'
import { calcularDifal, resolverCenario, tabelaDifal, tributosAproximados, type NaturezaFiscal } from './cenario-fiscal'
import { lerCsvIbpt, textoTributosAproximados } from '../cadastros/ibpt'
import { RegimeTributario } from './tipos'

describe('DIFAL', () => {
  const tabela = tabelaDifal({ MG: { fcp: 2 } })
  it('não contribuinte de outra UF: (interna − interestadual) × base, FCP do destino', () => {
    const d = calcularDifal({ idDest: 2, perfis: ['NAO_CONTRIBUINTE'], ufDestino: 'MG', base: 1000, aliquotaInterestadual: 12, tabela })!
    expect(d).toEqual({ vBCUFDest: 1000, pFCPUFDest: 2, pICMSUFDest: 18, pICMSInter: 12, vFCPUFDest: 20, vICMSUFDest: 60, vICMSUFRemet: 0 })
  })
  it('padrão 2026: RJ 20% + FCP 2%; ajuste da empresa vence', () => {
    expect(tabelaDifal(null).RJ).toEqual({ interna: 20, fcp: 2 })
    expect(tabelaDifal({ SP: { interna: 18.5 } }).SP).toEqual({ interna: 18.5, fcp: 0 })
  })
  it('não se aplica: contribuinte, interna, exterior, sem base', () => {
    const b = { perfis: ['NAO_CONTRIBUINTE'] as const, ufDestino: 'MG', base: 1000, aliquotaInterestadual: 12, tabela }
    expect(calcularDifal({ ...b, idDest: 2, perfis: ['CONTRIBUINTE'] })).toBeNull()
    expect(calcularDifal({ ...b, idDest: 1 })).toBeNull()
    expect(calcularDifal({ ...b, idDest: 3 })).toBeNull()
    expect(calcularDifal({ ...b, idDest: 2, base: 0 })).toBeNull()
    expect(calcularDifal({ ...b, idDest: 2, perfis: ['ISENTO'], consumidorFinal: true })).not.toBeNull()
  })
})

describe('IBS/CBS por natureza e exceção', () => {
  const nat: NaturezaFiscal = {
    id: 'v', descricao: 'Venda', finalidade: 1, cfopInterno: '5101', cfopInterestadual: '6101', cfopExterior: '7101',
    icmsCst: '00', icmsAliquotaInterna: 20, ipiCst: '50', pisCst: '01', cofinsCst: '01', cstIbsCbs: '000', cClassTrib: '000001',
  }
  it('exceção de exportação: 410/410004; natureza fica como padrão', () => {
    const base = { natureza: nat, produto: { id: 'p', ncm: '48192000' }, ufOrigem: 'RJ', regime: RegimeTributario.NORMAL }
    const exp = resolverCenario({ ...base, excecoes: [{ id: 'e', perfil: 'EXTERIOR', cstIbsCbs: '410', cClassTrib: '410004' }], destinatario: { uf: 'EX', perfis: ['EXTERIOR'] } })
    expect(exp.ibsCbsExcecao).toEqual({ cst: '410', cClassTrib: '410004' })
    const rj = resolverCenario({ ...base, excecoes: [], destinatario: { uf: 'RJ', perfis: ['CONTRIBUINTE'] } })
    expect(rj.ibsCbsExcecao).toEqual({ cst: null, cClassTrib: null })
    expect(rj.ibsCbsNatureza).toEqual({ cst: '000', cClassTrib: '000001' })
  })
})

describe('IBPT', () => {
  const csv = 'codigo;ex;tipo;descricao;nacionalfederal;importadosfederal;estadual;municipal;vigenciainicio;vigenciafim;chave;versao;fonte\n' +
    '48192000;;0;Caixas;13,45;15,45;20,00;0,00;01/11/2026;31/12/2026;A1B2C3;26.2.A;IBPT/empresometro.com.br\n' +
    '0101;;1;Servico;1;1;1;1;01/11/2026;31/12/2026;X;26.2.A;IBPT\n'
  it('lê só NCM (tipo 0) com vírgula decimal e datas', () => {
    const r = lerCsvIbpt(csv)
    expect(r.ignoradas).toBe(1)
    expect(r.linhas[0]).toMatchObject({ ncm: '48192000', federalNacional: 13.45, federalImportado: 15.45, estadual: 20, versao: '26.2.A' })
    expect(r.linhas[0].vigenciaFim?.toISOString().slice(0, 10)).toBe('2026-12-31')
  })
  it('valor aproximado: federal nacional ou importado + estadual + municipal', () => {
    const a = { federalNacional: 13.45, federalImportado: 15.45, estadual: 20, municipal: 0 }
    expect(tributosAproximados(1000, 0, a)).toEqual({ federal: 134.5, estadual: 200, municipal: 0, total: 334.5 })
    expect(tributosAproximados(1000, 1, a)!.federal).toBe(154.5)
    expect(tributosAproximados(1000, 0, null)).toBeNull()
    expect(textoTributosAproximados({ federal: 134.5, estadual: 200, municipal: 0, total: 334.5 }, 'IBPT')).toContain('Valor aproximado dos tributos: R$')
  }, 30000)
})
