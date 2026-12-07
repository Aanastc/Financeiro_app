/**
 * Leitura de "parcela n/N" na descrição — num lugar só.
 *
 * "dd/mm" parece parcela e não é: "Juros ... (Período: 03/09 a 02/10/26)" virava
 * "parcela 3/9" e geraria as parcelas 4..9. Por isso, antes de procurar:
 *  - tudo depois de "Período" sai;
 *  - intervalos "03/09 a 02/10", datas completas "02/10/26" e "04/11 08:23" saem.
 * Com a palavra "parcela/parc" vale em qualquer lugar; o "n/N" solto só no fim do texto
 * (padrão de fatura: "LOJA X 02/06") e nunca quando `exigirPalavra` (extrato de conta,
 * onde "10/10 supermercado" é a data da compra no débito).
 */

export type ParcelaLida = { atual: number; total: number; trecho: string };

export function semDatas(texto: string): string {
	return String(texto || "")
		.replace(/per[ií]odo\b[\s\S]*$/i, " ")
		.replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s*(?:a|at[eé]|-|–)\s*\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/gi, " ")
		.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ")
		.replace(/\b\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}\b/g, " ");
}

export function lerParcelaDaDescricao(texto: string | null | undefined, opts: { exigirPalavra?: boolean } = {}): ParcelaLida | null {
	const t = semDatas(String(texto || ""));
	let m = t.match(/[-–—]?\s*(?:parcela|parc\.?)\s*\(?(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\)?/i);
	if (!m && !opts.exigirPalavra) {
		m = t.match(/[-–—]?\s*\(?(\d{1,2})\s*\/\s*(\d{1,2})\)?\s*$/) || t.match(/[-–—]?\s*\b(\d{1,2})\s+de\s+(\d{1,2})\s*$/i);
	}
	if (!m) return null;
	const atual = Number(m[1]);
	const total = Number(m[2]);
	if (!(total >= 2 && atual >= 1 && atual <= total)) return null;
	return { atual, total, trecho: m[0] };
}

/** Descrição sem o pedaço "- Parcela n/N" (só se for parcela de verdade). */
export function descricaoSemParcela(texto: string | null | undefined): string {
	const s = String(texto || "");
	const p = lerParcelaDaDescricao(s);
	if (!p) return s.trim();
	return s.replace(p.trecho, " ").replace(/\s+/g, " ").replace(/\s*[-–—]\s*$/, "").trim();
}

/**
 * Tira da conta as parcelas PREVISTAS (status "pendente") de cartão que já têm a parcela real
 * lançada: mesmo cartão, mesma compra (descrição sem a parcela), mesmo número "n/N" e valor
 * parecido. Ex.: "Fiap 3/3" prevista para 22/12 e "Fiap - Parcela 3/3" importada da fatura em 27/11
 * — sem isso a mesma parcela somava duas vezes na fatura. Também conta uma vez só a parcela
 * prevista que duas importações geraram repetida. Não apaga nada: só não conta.
 */
export function semParcelasPrevistasRepetidas<T extends { id?: any; cartao_id?: any; descricao?: any; valor?: any; status?: any; tipo?: any }>(lista: T[]): T[] {
	const chave = (t: T) => {
		const p = lerParcelaDaDescricao(t.descricao);
		if (!p || !t.cartao_id) return "";
		return `${t.cartao_id}|${descricaoSemParcela(t.descricao).toLowerCase().replace(/[^a-z0-9]/g, "")}|${p.atual}/${p.total}`;
	};
	const reais = new Map<string, number[]>();
	for (const t of lista) {
		if (t.status === "pendente" || t.tipo === "ESTORNO") continue;
		const k = chave(t);
		if (k) reais.set(k, [...(reais.get(k) || []), Math.abs(Number(t.valor) || 0)]);
	}
	const parecido = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.1, b * 0.02);
	// Previstas repetidas entre si (duas importações geraram a mesma 3/6): conta uma só
	const previstas = new Map<string, number[]>();
	return lista.filter((t) => {
		if (t.status !== "pendente") return true;
		const k = chave(t);
		if (!k) return true;
		const v = Math.abs(Number(t.valor) || 0);
		if ((reais.get(k) || []).some((r) => parecido(r, v))) return false;
		const vistas = previstas.get(k) || [];
		if (vistas.some((r) => parecido(r, v))) return false;
		previstas.set(k, [...vistas, v]);
		return true;
	});
}
