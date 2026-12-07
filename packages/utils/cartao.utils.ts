/**
 * Utilitários para cálculos matemáticos de ciclos de cartão de crédito.
 */

/**
 * Retorna as datas de início e fim do ciclo de uma fatura, com base no mês de referência (mês do vencimento).
 * @param mesReferencia Mês de referência no formato "YYYY-MM" (representa o mês em que a fatura VENCE)
 * @param fechamentoDia Dia em que a fatura fecha
 * @param vencimentoDia Dia em que a fatura vence
 * @returns Objeto com { dataInicio: string, dataFim: string } no formato "YYYY-MM-DD"
 */
const isoLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const somarMesesRef = (mesRef: string, n: number) => {
    const [a, m] = mesRef.split("-").map(Number);
    const d = new Date(a, m - 1 + n, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/**
 * Bancos que fecham a fatura N dias ANTES do vencimento (ex.: Nubank, 7 dias):
 * o dia do fechamento muda conforme o tamanho do mês (vence dia 4 → fecha 28/10, 27/11, 25/02...).
 * Data em que fecha a fatura que vence no mês `mesRef`.
 */
function fechamentoPorAntecedencia(mesRef: string, vencimentoDia: number, diasAntes: number): string {
    const [a, m] = mesRef.split("-").map(Number);
    const venc = new Date(a, m - 1, Math.min(vencimentoDia, new Date(a, m, 0).getDate()));
    venc.setDate(venc.getDate() - diasAntes);
    return isoLocal(venc);
}

/** Fatura (mês do vencimento) de uma compra quando o fechamento é N dias antes do vencimento */
function mesReferenciaPorAntecedencia(dataCompra: string, vencimentoDia: number, diasAntes: number): string {
    const compra = String(dataCompra).slice(0, 10);
    // A primeira fatura que fecha DEPOIS da compra (compra no dia do fechamento vai para a próxima)
    let ref = somarMesesRef(compra.slice(0, 7), -1);
    for (let i = 0; i < 4; i++, ref = somarMesesRef(ref, 1)) {
        if (compra < fechamentoPorAntecedencia(ref, vencimentoDia, diasAntes)) return ref;
    }
    return ref;
}

/** Período de compras da fatura que vence em `mesRef` (fechamento N dias antes do vencimento) */
function cicloPorAntecedencia(mesRef: string, vencimentoDia: number, diasAntes: number): { dataInicio: string, dataFim: string } {
    const fim = new Date(`${fechamentoPorAntecedencia(mesRef, vencimentoDia, diasAntes)}T12:00:00`);
    fim.setDate(fim.getDate() - 1);
    return { dataInicio: fechamentoPorAntecedencia(somarMesesRef(mesRef, -1), vencimentoDia, diasAntes), dataFim: isoLocal(fim) };
}

function cicloPorDias(mesReferencia: string, fechamentoDia: number, vencimentoDia: number): { dataInicio: string, dataFim: string } {
    const [ano, mes] = mesReferencia.split("-").map(Number);
    
    let closingMonth = mes;
    let closingYear = ano;

    // Se o fechamento é maior que o vencimento, significa que a fatura fecha no mês anterior ao do vencimento.
    if (fechamentoDia > vencimentoDia) {
        closingMonth -= 1;
        if (closingMonth < 1) {
            closingMonth = 12;
            closingYear -= 1;
        }
    }

    // Compra NO dia do fechamento já entra na próxima fatura (igual a mesReferenciaPorDias,
    // que é o que distribui as compras): o ciclo termina na véspera do fechamento.
    const lastDayOfClosingMonth = new Date(closingYear, closingMonth, 0).getDate();
    const actualFechamentoDia = Math.min(fechamentoDia, lastDayOfClosingMonth);
    const fimDate = new Date(closingYear, closingMonth - 1, actualFechamentoDia);
    fimDate.setDate(fimDate.getDate() - 1);
    const dataFimStr = isoLocal(fimDate);

    // A data de início do ciclo é o dia seguinte ao fechamento do mês anterior
    let startMonth = closingMonth - 1;
    let startYear = closingYear;
    if (startMonth < 1) {
        startMonth = 12;
        startYear -= 1;
    }

    const lastDayOfStartMonth = new Date(startYear, startMonth, 0).getDate();
    const actualPrevFechamentoDia = Math.min(fechamentoDia, lastDayOfStartMonth);
    
    // O ciclo começa no dia do fechamento anterior
    const dataInicioStr = isoLocal(new Date(startYear, startMonth - 1, actualPrevFechamentoDia));

    return { dataInicio: dataInicioStr, dataFim: dataFimStr };
}

/**
 * Dada a data de uma compra, retorna o Mês de Referência da fatura (mês do vencimento) em que ela cairá.
 * @param dataCompra Data da compra no formato "YYYY-MM-DD"
 * @param fechamentoDia Dia em que a fatura fecha
 * @param vencimentoDia Dia em que a fatura vence
 * @returns Mês de referência no formato "YYYY-MM"
 */
function mesReferenciaPorDias(dataCompra: string, fechamentoDia: number, vencimentoDia: number): string {
    const [year, month, day] = dataCompra.split("-").map(Number);
    let refMonth = month;
    let refYear = year;

    const lastDayOfMonth = new Date(year, month, 0).getDate();
    const actualFechamentoDia = Math.min(fechamentoDia, lastDayOfMonth);

    // Se o dia da compra for >= dia do fechamento efetivo, 
    // a compra só entra na fatura que fechará no MÊS SEGUINTE.
    if (day >= actualFechamentoDia) {
        refMonth += 1;
        if (refMonth > 12) {
            refMonth = 1;
            refYear += 1;
        }
    }

    // refMonth/refYear agora apontam para o mês em que a fatura FECHA.
    // Mas o vencimento da fatura pode cair no mês seguinte se fechamento > vencimento.
    if (fechamentoDia > vencimentoDia) {
        refMonth += 1;
        if (refMonth > 12) {
            refMonth = 1;
            refYear += 1;
        }
    }

    return `${refYear}-${String(refMonth).padStart(2, '0')}`;
}

/**
 * Banco que muda o vencimento do cartão (ex.: Nubank de "vence 19" para "vence 4"):
 * compras ANTES de `ciclo_mudou_em` seguem os dias antigos; a partir dela, os novos.
 * Sem esses campos, tudo funciona como antes (um par de dias só).
 */
export type MudancaDeCiclo = {
    ciclo_anterior_fechamento?: number | null;
    ciclo_anterior_vencimento?: number | null;
    ciclo_mudou_em?: string | null;
    /** Fecha N dias antes do vencimento (em vez de um dia fixo do mês). Ex.: Nubank = 7 */
    fechamento_dias_antes?: number | null;
};

const diasAntesDe = (c?: MudancaDeCiclo | null) => {
    const n = Number(c?.fechamento_dias_antes);
    return n > 0 && n < 28 ? n : 0;
};

/** Regra atual do cartão: N dias antes do vencimento, se configurado; senão, dia fixo */
function refAtual(dataCompra: string, fechamentoDia: number, vencimentoDia: number, c?: MudancaDeCiclo | null) {
    const n = diasAntesDe(c);
    return n ? mesReferenciaPorAntecedencia(dataCompra, vencimentoDia, n) : mesReferenciaPorDias(dataCompra, fechamentoDia, vencimentoDia);
}
function cicloAtual(mesRef: string, fechamentoDia: number, vencimentoDia: number, c?: MudancaDeCiclo | null) {
    const n = diasAntesDe(c);
    return n ? cicloPorAntecedencia(mesRef, vencimentoDia, n) : cicloPorDias(mesRef, fechamentoDia, vencimentoDia);
}

function temMudanca(c?: MudancaDeCiclo | null): c is Required<MudancaDeCiclo> {
    return Boolean(c && c.ciclo_mudou_em && Number(c.ciclo_anterior_fechamento) > 0 && Number(c.ciclo_anterior_vencimento) > 0);
}

/** Mês de referência (mês do vencimento) da fatura em que a compra cai. */
export function getFaturaMesReferencia(dataCompra: string, fechamentoDia: number, vencimentoDia: number, mudanca?: MudancaDeCiclo | null): string {
    if (temMudanca(mudanca) && String(dataCompra).slice(0, 10) < String(mudanca.ciclo_mudou_em).slice(0, 10)) {
        return mesReferenciaPorDias(dataCompra, Number(mudanca.ciclo_anterior_fechamento), Number(mudanca.ciclo_anterior_vencimento));
    }
    return refAtual(dataCompra, fechamentoDia, vencimentoDia, mudanca);
}

/** Período de compras da fatura que vence no mês informado (a fatura da troca começa no dia da mudança). */
export function getFaturaCycle(mesReferencia: string, fechamentoDia: number, vencimentoDia: number, mudanca?: MudancaDeCiclo | null): { dataInicio: string, dataFim: string } {
    const novo = cicloAtual(mesReferencia, fechamentoDia, vencimentoDia, mudanca);
    if (!temMudanca(mudanca)) return novo;
    const virada = String(mudanca.ciclo_mudou_em).slice(0, 10);
    if (novo.dataInicio >= virada) return novo;
    const antigo = cicloPorDias(mesReferencia, Number(mudanca.ciclo_anterior_fechamento), Number(mudanca.ciclo_anterior_vencimento));
    if (antigo.dataFim < virada) return antigo;
    return { dataInicio: virada, dataFim: novo.dataFim };
}

/** Dia do vencimento da fatura daquele mês (o antigo, para faturas antes da troca). */
export function getVencimentoDiaDoMes(mesReferencia: string, fechamentoDia: number, vencimentoDia: number, mudanca?: MudancaDeCiclo | null): number {
    if (!temMudanca(mudanca)) return vencimentoDia;
    const virada = String(mudanca.ciclo_mudou_em).slice(0, 10);
    const novo = cicloAtual(mesReferencia, fechamentoDia, vencimentoDia, mudanca);
    if (novo.dataInicio >= virada) return vencimentoDia;
    const antigo = cicloPorDias(mesReferencia, Number(mudanca.ciclo_anterior_fechamento), Number(mudanca.ciclo_anterior_vencimento));
    return antigo.dataFim < virada ? Number(mudanca.ciclo_anterior_vencimento) : vencimentoDia;
}

/**
 * Data para a parcela que cai `deslocamento` faturas depois da fatura de `dataBase`.
 * Tenta o mesmo dia nos meses seguintes; se essa data cair em outra fatura (fechamento
 * variável, fim de mês), usa o primeiro dia do ciclo certo — é como o banco lança.
 */
export function dataDaParcelaNaFatura(dataBase: string, deslocamento: number, fechamentoDia: number, vencimentoDia: number, cartao?: MudancaDeCiclo | null): string {
    const base = String(dataBase).slice(0, 10);
    if (!deslocamento) return base;
    const alvo = somarMesesRef(getFaturaMesReferencia(base, fechamentoDia, vencimentoDia, cartao), deslocamento);
    const [a, m, d] = base.split("-").map(Number);
    const tentativa = new Date(a, m - 1 + deslocamento, 1);
    tentativa.setDate(Math.min(d, new Date(tentativa.getFullYear(), tentativa.getMonth() + 1, 0).getDate()));
    const candidata = isoLocal(tentativa);
    if (getFaturaMesReferencia(candidata, fechamentoDia, vencimentoDia, cartao) === alvo) return candidata;
    return getFaturaCycle(alvo, fechamentoDia, vencimentoDia, cartao).dataInicio;
}
