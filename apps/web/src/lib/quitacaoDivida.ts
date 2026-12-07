/**
 * Números de uma dívida parcelada: total do contrato, quanto falta e uma estimativa
 * de quanto sairia quitar hoje.
 *
 * Quitação antecipada: o banco é obrigado a tirar os juros das parcelas futuras
 * (CDC, art. 52, § 2º). Como a taxa não fica guardada na dívida, ela é deduzida do
 * próprio contrato (valor original x parcelas) e cada parcela futura é trazida para
 * hoje com essa taxa. Parcelas já vencidas entram pelo valor cheio. É estimativa:
 * o valor exato é o que o banco informar no boleto de quitação.
 */

const DIA = 86_400_000;
const centavos = (v: number) => Math.round(v * 100) / 100;
const dataDe = (iso: string) => new Date(`${String(iso).slice(0, 10)}T12:00:00`).getTime();

/** Meses (fracionados) entre duas datas. */
const meses = (de: number, ate: number) => (ate - de) / DIA / 30.4375;

interface Parcela {
	valor_esperado: number | string;
	data_vencimento?: string | null;
	status?: string;
}

/** Taxa mensal que faz as parcelas valerem o valor original um mês antes da 1ª parcela. */
export function taxaImplicita(valorOriginal: number, parcelas: Parcela[]): number {
	const comData = parcelas.filter((p) => p.data_vencimento && Number(p.valor_esperado) > 0);
	const total = comData.reduce((s, p) => s + Number(p.valor_esperado), 0);
	if (!(valorOriginal > 0) || comData.length === 0 || total <= valorOriginal + 0.01) return 0;

	const primeira = Math.min(...comData.map((p) => dataDe(p.data_vencimento!)));
	const inicio = primeira - 30.4375 * DIA;
	const valorPresente = (i: number) =>
		comData.reduce((s, p) => s + Number(p.valor_esperado) / Math.pow(1 + i, meses(inicio, dataDe(p.data_vencimento!))), 0);

	// valorPresente cai conforme a taxa sobe: busca binária entre 0% e 30% ao mês
	let baixo = 0;
	let alto = 0.3;
	if (valorPresente(alto) > valorOriginal) return alto;
	for (let k = 0; k < 80; k++) {
		const meio = (baixo + alto) / 2;
		if (valorPresente(meio) > valorOriginal) baixo = meio;
		else alto = meio;
	}
	return (baixo + alto) / 2;
}

export interface ResumoDivida {
	/** Soma de todas as parcelas (o que o contrato custa no total) */
	totalContrato: number;
	/** Soma das parcelas em aberto */
	falta: number;
	/** Estimativa para quitar hoje, sem os juros das parcelas futuras */
	quitarHoje: number;
	/** Quanto deixaria de pagar quitando hoje */
	economia: number;
	/** Taxa mensal deduzida do contrato (0 quando não dá para calcular) */
	taxaMensal: number;
}

export function resumoDivida(divida: { valor_original?: number | string | null; valor_atual?: number | string | null }, parcelas: Parcela[], hoje = new Date()): ResumoDivida {
	const pendentes = parcelas.filter((p) => p.status !== "paga");
	const totalContrato = centavos(parcelas.reduce((s, p) => s + (Number(p.valor_esperado) || 0), 0)) || Number(divida.valor_original) || 0;
	const falta = centavos(pendentes.reduce((s, p) => s + (Number(p.valor_esperado) || 0), 0)) || Number(divida.valor_atual) || 0;

	const taxaMensal = taxaImplicita(Number(divida.valor_original) || 0, parcelas);
	const agora = hoje.getTime();
	const quitarHoje = centavos(
		pendentes.reduce((s, p) => {
			const valor = Number(p.valor_esperado) || 0;
			if (!p.data_vencimento || taxaMensal <= 0) return s + valor;
			const m = meses(agora, dataDe(p.data_vencimento));
			return s + (m > 0 ? valor / Math.pow(1 + taxaMensal, m) : valor);
		}, 0),
	) || falta;

	return { totalContrato, falta, quitarHoje, economia: centavos(Math.max(0, falta - quitarHoje)), taxaMensal };
}
