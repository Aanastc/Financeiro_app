import { supabase } from "./supabase";
import { dataLocalISO, diaNoMes } from "../utils/datas";

/**
 * Assinaturas: cobranças que se repetem todo mês (ou todo ano).
 *  - RECEBER: alguém te paga (ex.: Luana na sua conta Google, R$ 20 dia 15)
 *  - PAGAR:   você paga alguém (ex.: Spotify da Rafaela, dia 05)
 *  - MINHA:   cobrada no seu cartão/conta (ex.: Google One)
 */
export type TipoAssinatura = "RECEBER" | "PAGAR" | "MINHA";

export interface Assinatura {
	id: string;
	usuario_id: string;
	nome: string;
	tipo: TipoAssinatura;
	valor: number;
	dia_vencimento: number;
	periodicidade: "MENSAL" | "ANUAL";
	mes_anual: number | null;
	contato_id: string | null;
	pessoa_nome: string | null;
	cartao_id: string | null;
	conta_id: string | null;
	chave_extrato: string | null;
	vinculada_id: string | null;
	inicio: string;
	ativa: boolean;
	observacao: string | null;
}

export interface PagamentoAssinatura {
	id: string;
	assinatura_id: string;
	competencia: string;
	valor: number;
	pago_em: string;
	transacao_id: string | null;
}

export interface TxExtrato {
	id: string;
	data: string;
	descricao: string;
	valor: number;
	tipo: string;
	conta_id: string | null;
	cartao_id: string | null;
}

/** Assinatura encontrada sozinha no extrato do cartão/conta */
export interface AssinaturaDetectada {
	chave: string;
	descricao: string;
	valor: number;
	ultimaData: string;
	cartao_id: string | null;
	conta_id: string | null;
	meses: number;
	conhecida: boolean;
}

/** Serviços de assinatura conhecidos: bastam aparecer uma vez */
const SERVICOS = [
	"google one", "google storage", "youtube", "spotify", "netflix", "disney", "hbo", "max.com", "prime video", "amazon prime",
	"amazonprime", "apple.com", "icloud", "deezer", "globoplay", "paramount", "crunchyroll", "star+", "chatgpt", "openai",
	"anthropic", "claude.ai", "microsoft", "xbox", "playstation", "psn", "nintendo", "adobe", "canva", "notion", "dropbox",
	"duolingo", "tinder", "bumble", "linkedin", "smart fit", "smartfit", "gympass", "wellhub", "ifood club", "uber one",
	"meli+", "mercado pago assinatura", "kindle", "audible", "tidal", "telecine", "mubi", "twitch", "patreon", "github",
];

export const normalizar = (s: string) =>
	(s || "")
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase();

/**
 * Chave para reconhecer a mesma cobrança em meses diferentes:
 * "GOOGLE *Google One 12/11" → "google google one".
 */
export function chaveDescricao(descricao: string): string {
	return normalizar(descricao)
		.replace(/[*_\-|/\\.,:;#()[\]]+/g, " ")
		.split(/\s+/)
		.filter((p) => p && !/\d/.test(p) && p.length > 1)
		.slice(0, 3)
		.join(" ");
}

export const competenciaDe = (mesRef: string) => `${mesRef.slice(0, 7)}-01`;

/** Data de vencimento da assinatura num mês AAAA-MM */
export const vencimentoNoMes = (a: Assinatura, mesRef: string) => diaNoMes(mesRef.slice(0, 7), a.dia_vencimento);

/** A assinatura cobra neste mês? (anual só no mês dela) */
export const cobraNoMes = (a: Assinatura, mesRef: string) =>
	a.periodicidade !== "ANUAL" || Number(mesRef.slice(5, 7)) === (a.mes_anual || Number(a.inicio.slice(5, 7)));

/** Valor por mês (anual dividido por 12) */
export const valorMensal = (a: Assinatura) => (a.periodicidade === "ANUAL" ? Number(a.valor) / 12 : Number(a.valor));

/** Meses AAAA-MM do início da assinatura até o mês informado, em que ela cobra */
export function mesesDevidos(a: Assinatura, ateMes: string): string[] {
	const out: string[] = [];
	let [ano, mes] = a.inicio.slice(0, 7).split("-").map(Number);
	const [anoFim, mesFim] = ateMes.slice(0, 7).split("-").map(Number);
	while (ano < anoFim || (ano === anoFim && mes <= mesFim)) {
		const ref = `${ano}-${String(mes).padStart(2, "0")}`;
		if (cobraNoMes(a, ref)) out.push(ref);
		mes++;
		if (mes > 12) {
			mes = 1;
			ano++;
		}
	}
	return out;
}

/** A cobrança "MINHA" bate com este lançamento do extrato? */
export function lancamentoEhDaAssinatura(a: Assinatura, t: TxExtrato): boolean {
	if (t.tipo !== "DESPESA") return false;
	const chave = normalizar(a.chave_extrato || "");
	if (!chave) return false;
	if (a.cartao_id && t.cartao_id && a.cartao_id !== t.cartao_id) return false;
	return normalizar(t.descricao).includes(chave) || chaveDescricao(t.descricao) === chaveDescricao(chave);
}

const primeiroNome = (nome: string | null | undefined) => normalizar(nome || "").split(/\s+/)[0] || "";

/**
 * Procura no extrato o pagamento de uma cobrança entre pessoas (RECEBER: entrada,
 * PAGAR: saída) com o mesmo valor, até 10 dias antes/depois do vencimento.
 * Se a descrição tiver o nome da pessoa, vem primeiro.
 */
export function candidatosPagamento(a: Assinatura, mesRef: string, txs: TxExtrato[], usados: Set<string>): TxExtrato[] {
	const venc = new Date(`${vencimentoNoMes(a, mesRef)}T12:00:00`).getTime();
	const tipoTx = a.tipo === "RECEBER" ? "RECEITA" : "DESPESA";
	const nome = primeiroNome(a.pessoa_nome);
	return txs
		.filter(
			(t) =>
				t.tipo === tipoTx &&
				!usados.has(t.id) &&
				Math.abs(Number(t.valor) - Number(a.valor)) < 0.01 &&
				Math.abs(new Date(`${t.data.slice(0, 10)}T12:00:00`).getTime() - venc) <= 10 * 86_400_000,
		)
		.sort((x, y) => Number(normalizar(y.descricao).includes(nome)) - Number(normalizar(x.descricao).includes(nome)));
}

/** O candidato é forte o bastante para sugerir sozinho (nome da pessoa na descrição)? */
export const candidatoForte = (a: Assinatura, t: TxExtrato) => {
	const nome = primeiroNome(a.pessoa_nome);
	return nome.length >= 3 && normalizar(t.descricao).includes(nome);
};

/**
 * Acha assinaturas no extrato: a mesma cobrança em 2 ou mais meses com valor
 * parecido, ou um serviço conhecido (Google One, Spotify...). Compras parceladas
 * ficam de fora.
 */
export function detectarAssinaturas(txs: TxExtrato[], jaAcompanhadas: Assinatura[]): AssinaturaDetectada[] {
	const grupos = new Map<string, TxExtrato[]>();
	for (const t of txs) {
		if (t.tipo !== "DESPESA") continue;
		if (/\b\d{1,2}\s*\/\s*\d{1,2}\b/.test(t.descricao) && /parc/i.test(t.descricao)) continue;
		if (/\bparcela\b/i.test(t.descricao)) continue;
		const chave = chaveDescricao(t.descricao);
		if (!chave) continue;
		if (!grupos.has(chave)) grupos.set(chave, []);
		grupos.get(chave)!.push(t);
	}

	const chavesAcompanhadas = jaAcompanhadas
		.filter((a) => a.tipo === "MINHA" && a.chave_extrato)
		.map((a) => normalizar(a.chave_extrato!));

	const achadas: AssinaturaDetectada[] = [];
	grupos.forEach((lista, chave) => {
		const ordenada = [...lista].sort((a, b) => b.data.localeCompare(a.data));
		const ultima = ordenada[0];
		const meses = new Set(lista.map((t) => t.data.slice(0, 7)));
		const conhecida = SERVICOS.some((s) => normalizar(ultima.descricao).includes(s) || chave.includes(s));
		// Mais de uma cobrança no mesmo mês costuma ser compra avulsa (mercado, uber...)
		const umaPorMes = meses.size >= lista.length - 1;
		const valores = lista.map((t) => Number(t.valor)).sort((a, b) => a - b);
		const mediana = valores[Math.floor(valores.length / 2)];
		const valorEstavel = valores.every((v) => Math.abs(v - mediana) <= Math.max(1, mediana * 0.2));
		const recorrente = meses.size >= 2 && umaPorMes && valorEstavel;
		if (!recorrente && !(conhecida && umaPorMes)) return;
		if (chavesAcompanhadas.some((c) => chave.includes(chaveDescricao(c)) || normalizar(ultima.descricao).includes(c))) return;
		achadas.push({
			chave,
			descricao: ultima.descricao,
			valor: Number(ultima.valor),
			ultimaData: ultima.data.slice(0, 10),
			cartao_id: ultima.cartao_id,
			conta_id: ultima.conta_id,
			meses: meses.size,
			conhecida,
		});
	});
	return achadas.sort((a, b) => Number(b.conhecida) - Number(a.conhecida) || b.meses - a.meses || b.valor - a.valor);
}

export const assinaturasService = {
	async listar(usuario_id: string) {
		const [{ data: assinaturas, error }, { data: pagamentos, error: e2 }] = await Promise.all([
			supabase.from("assinaturas").select("*").eq("usuario_id", usuario_id).order("dia_vencimento"),
			supabase.from("assinatura_pagamentos").select("*").eq("usuario_id", usuario_id).order("competencia", { ascending: false }),
		]);
		if (error) throw error;
		if (e2) throw e2;
		return {
			assinaturas: (assinaturas || []).map((a: any) => ({ ...a, valor: Number(a.valor) })) as Assinatura[],
			pagamentos: (pagamentos || []).map((p: any) => ({ ...p, valor: Number(p.valor) })) as PagamentoAssinatura[],
		};
	},

	/** Lançamentos dos últimos meses, para achar cobranças e pagamentos */
	async extratoRecente(usuario_id: string, meses = 5): Promise<TxExtrato[]> {
		const de = new Date();
		de.setMonth(de.getMonth() - meses);
		de.setDate(1);
		const { data, error } = await supabase
			.from("transacoes")
			.select("id, data, descricao, valor, tipo, conta_id, cartao_id")
			.eq("usuario_id", usuario_id)
			.in("tipo", ["DESPESA", "RECEITA"])
			.eq("terceiro", false)
			.gte("data", dataLocalISO(de))
			.order("data", { ascending: false })
			.limit(3000);
		if (error) throw error;
		return (data || []).map((t: any) => ({ ...t, valor: Number(t.valor) || 0 }));
	},

	async salvar(usuario_id: string, dados: Partial<Assinatura>, id?: string) {
		const linha = { ...dados, usuario_id };
		const q = id ? supabase.from("assinaturas").update(linha).eq("id", id).eq("usuario_id", usuario_id) : supabase.from("assinaturas").insert([linha]);
		const { error } = await q;
		if (error) throw error;
	},

	async apagar(usuario_id: string, id: string) {
		const { error } = await supabase.from("assinaturas").delete().eq("id", id).eq("usuario_id", usuario_id);
		if (error) throw error;
	},

	async marcarPago(usuario_id: string, p: { assinatura_id: string; mesRef: string; valor: number; pago_em: string; transacao_id?: string | null }) {
		const { error } = await supabase.from("assinatura_pagamentos").upsert(
			[
				{
					usuario_id,
					assinatura_id: p.assinatura_id,
					competencia: competenciaDe(p.mesRef),
					valor: p.valor,
					pago_em: p.pago_em,
					transacao_id: p.transacao_id || null,
				},
			],
			{ onConflict: "assinatura_id,competencia" },
		);
		if (error) throw error;
	},

	/** Desfaz a marcação de pago (o lançamento no extrato, se houver, continua lá) */
	async desmarcarPago(usuario_id: string, pagamento_id: string) {
		const { error } = await supabase.from("assinatura_pagamentos").delete().eq("id", pagamento_id).eq("usuario_id", usuario_id);
		if (error) throw error;
	},
};
