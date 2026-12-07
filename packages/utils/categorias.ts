/**
 * Chave para comparar nomes de categoria sem criar repetidas:
 * ignora maiúsculas, acentos, espaços extras e singular/plural.
 * "Assinaturas" = "assinatura" = "ASSINATURA " → "assinatura"
 * "Serviços" = "Servico" → "servico"
 */
export function chaveCategoria(nome: string | null | undefined): string {
	return String(nome || "")
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim()
		.split(" ")
		.map((p) => (p.length > 3 && p.endsWith("s") ? p.slice(0, -1) : p))
		.join(" ");
}

/** Lista de nomes sem repetidas (fica a primeira de cada; passe as do banco antes das padrão) */
export function semCategoriasRepetidas(nomes: string[]): string[] {
	const vistos = new Set<string>();
	const out: string[] = [];
	for (const n of nomes) {
		const k = chaveCategoria(n);
		if (!k || vistos.has(k)) continue;
		vistos.add(k);
		out.push(n);
	}
	return out;
}
