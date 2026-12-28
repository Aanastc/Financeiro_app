import { supabase } from "./supabase";
import { dataLocalISO, diaNoMes, mesAtualISO } from "../utils/datas";
import { despesasCompartilhadasService, type Grupo } from "./despesas-compartilhadas.service";

/**
 * Assinaturas: cobranças que se repetem todo mês (ou todo ano).
 *  - RECEBER: alguém te paga (ex.: Luana na sua conta Google, R$ 20 dia 15)
 *  - PAGAR:   você paga alguém (ex.: Spotify da Rafaela, dia 05)
 *  - MINHA:   cobrada no seu cartão/conta (ex.: Google One)
 *  - GRUPO:   dividida num grupo de despesas (ex.: internet do apto 69): todo mês
 *             o app lança sozinho a despesa no grupo, já com a parte de cada um
 */
export type TipoAssinatura = "RECEBER" | "PAGAR" | "MINHA" | "GRUPO";

/** Parte de cada membro do grupo (sem lista = igual entre todos os membros) */
export interface DivisaoGrupo {
	id: string;
	valor: number;
}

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
	grupo_id?: string | null;
	/** Membro do grupo (grupo_membros.id) que paga a conta */
	grupo_pagador_id?: string | null;
	grupo_divisao?: DivisaoGrupo[] | null;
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
	categoria?: string | null;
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
	/** Veio da categoria "Assinaturas" do lançamento */
	porCategoria: boolean;
	categoria: string | null;
}

/** Categoria que o próprio usuário usa para assinaturas (inclui internet/telefonia recorrente) */
function categoriaDeAssinatura(cat?: string | null) {
	const c = normalizar(cat || "");
	return /assinatura|streaming|servicos? digita|apps? e servicos|internet|fibra|banda larga|telefon|celular|plano movel/.test(c);
}

/** Categorias que nunca são assinatura, mesmo se o gasto se repetir todo mês */
function categoriaQueNaoEhAssinatura(cat?: string | null) {
	const c = normalizar(cat || "");
	if (!c) return false;
	// Se a categoria/subcategoria menciona internet/telefonia (ex.: "Casa - Conta Internet"), pode ser assinatura
	if (/internet|fibra|banda larga|telefon|celular/.test(c)) return false;
	return /mercado|aliment|restaurante|lanche|delivery|ifood|padaria|transporte|uber|combust|gasolina|posto|estacion|farmacia|saude|medic|roupa|vestu|casa|moradia|aluguel|condominio|luz|energia|agua|gas|educa|escola|faculdade|curso|pet|beleza|presente|viagem|imposto|taxa|tarifa|juros|emprestimo|financiamento|cartao|fatura|transfer|pix|investiment|divida/.test(
		c,
	);
}

/** Serviços de assinatura conhecidos: bastam aparecer uma vez */
const SERVICOS = [
	"google one", "google storage", "youtube", "spotify", "netflix", "disney", "hbo", "max.com", "prime video", "amazon prime",
	"amazonprime", "apple.com", "icloud", "deezer", "globoplay", "paramount", "crunchyroll", "star+", "chatgpt", "openai",
	"anthropic", "claude.ai", "microsoft", "xbox", "playstation", "psn", "nintendo", "adobe", "canva", "notion", "dropbox",
	"duolingo", "tinder", "bumble", "linkedin", "smart fit", "smartfit", "gympass", "wellhub", "ifood club", "uber one",
	"meli+", "mercado pago assinatura", "kindle", "audible", "tidal", "telecine", "mubi", "twitch", "patreon", "github",
	"vivo fibra", "claro net", "claro resid", "claro s a", "oi fibra", "tim live", "starlink", "brisanet", "algar telecom",
	"vero internet", "desktop internet", "unifique", "sky banda",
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
/**
 * Nomes com que a cobrança aparece no extrato. Ficam em chave_extrato separados
 * por "|" (ex.: "claro s a | claro sa"): o app aprende um novo a cada lançamento
 * que você liga à assinatura com o nome do banco diferente do seu.
 */
/** Texto só com letras e espaços: "Pix Enviado: CLARO S.A. 12/26" → "pix enviado claro s a" */
const limparTexto = (t: string) =>
	normalizar(t)
		.replace(/[^a-z0-9 ]+/g, " ")
		.replace(/\d+/g, " ")
		.replace(/\s+/g, " ")
		.trim();

/** Começos que o banco põe antes do nome e não identificam a cobrança */
const PREFIXOS_BANCO =
	/^(?:(?:pix|ted|doc|transf\w*|pagamento|pagto|pgto|compra|debito|d[eé]bito automatico|deb aut|automatico|enviado|enviada|recebido|recebida|boleto|para|de|a|no|na|em|cartao|credito)\s+)+/;

/** Nome a aprender de uma descrição do banco ("Pix enviado CLARO S A" → "claro s a") */
export const apelidoDaDescricao = (descricao: string) => limparTexto(descricao).replace(PREFIXOS_BANCO, "").trim();

export const apelidosDaAssinatura = (a: Pick<Assinatura, "chave_extrato">): string[] =>
	(a.chave_extrato || "")
		.split("|")
		.map((x) => limparTexto(x))
		.filter((x) => x.length >= 2);

/** A descrição bate com algum nome da assinatura no extrato? (palavras inteiras) */
export function descricaoEhDaAssinatura(a: Pick<Assinatura, "chave_extrato">, descricao: string): boolean {
	const d = ` ${limparTexto(descricao)} `;
	const k = chaveDescricao(descricao);
	return apelidosDaAssinatura(a).some((ap) => d.includes(` ${ap} `) || (ap.includes(" ") && k && k === chaveDescricao(ap)));
}

export function lancamentoEhDaAssinatura(a: Assinatura, t: TxExtrato): boolean {
	if (t.tipo !== "DESPESA") return false;
	if (a.cartao_id && t.cartao_id && a.cartao_id !== t.cartao_id) return false;
	return descricaoEhDaAssinatura(a, t.descricao);
}

/**
 * Assinatura que um lançamento provavelmente é (para já sugerir no Importador):
 * pelo nome no extrato ou, nas cobranças entre pessoas, pelo nome da pessoa + mesmo valor.
 */
export function sugerirAssinatura(lista: Assinatura[], l: { descricao: string; valor: number; entrada: boolean }): Assinatura | null {
	const candidatas = lista.filter((a) => a.ativa && (l.entrada ? a.tipo === "RECEBER" : a.tipo !== "RECEBER"));
	const porNome = candidatas.filter((a) => descricaoEhDaAssinatura(a, l.descricao));
	if (porNome.length) return porNome.sort((x, y) => Math.abs(x.valor - l.valor) - Math.abs(y.valor - l.valor))[0];
	const d = normalizar(l.descricao);
	return (
		candidatas.find((a) => {
			const nome = primeiroNome(a.pessoa_nome);
			return nome.length >= 3 && d.includes(nome) && Math.abs(Number(a.valor) - l.valor) < 0.01;
		}) || null
	);
}

const primeiroNome = (nome: string | null | undefined) => normalizar(nome || "").split(/\s+/)[0] || "";

/**
 * Procura no extrato o pagamento de uma cobrança (RECEBER: entrada,
 * PAGAR/MINHA: saída em conta ou fatura) com o mesmo valor, até 10 dias antes/depois do vencimento.
 * Se a descrição tiver o nome da pessoa ou da assinatura, vem primeiro.
 */
export function candidatosPagamento(a: Assinatura, mesRef: string, txs: TxExtrato[], usados: Set<string>): TxExtrato[] {
	const venc = new Date(`${vencimentoNoMes(a, mesRef)}T12:00:00`).getTime();
	const tipoTx = a.tipo === "RECEBER" ? "RECEITA" : "DESPESA";
	const nome = primeiroNome(a.pessoa_nome);
	return txs
		.filter((t) => {
			if (t.tipo !== tipoTx || usados.has(t.id)) return false;
			const difDias = Math.abs(new Date(`${t.data.slice(0, 10)}T12:00:00`).getTime() - venc) / 86_400_000;
			const mesmoValor = Math.abs(Number(t.valor) - Number(a.valor)) < 0.01;
			if (a.tipo === "MINHA") {
				// Para assinaturas próprias (cartão ou débito), aceita mesmo nome no mês ou mesmo valor perto do vencimento
				const mesmoMes = t.data.slice(0, 7) === mesRef;
				return (mesmoMes && descricaoEhDaAssinatura(a, t.descricao)) || (mesmoValor && difDias <= 15);
			}
			return mesmoValor && difDias <= 10;
		})
		.sort((x, y) => {
			const sx = Number(descricaoEhDaAssinatura(a, x.descricao)) * 2 + Number(nome.length >= 3 && normalizar(x.descricao).includes(nome));
			const sy = Number(descricaoEhDaAssinatura(a, y.descricao)) * 2 + Number(nome.length >= 3 && normalizar(y.descricao).includes(nome));
			return sy - sx || Math.abs(Number(x.valor) - Number(a.valor)) - Math.abs(Number(y.valor) - Number(a.valor));
		});
}

/**
 * Busca ampla de lançamentos do extrato/fatura para vincular manualmente à assinatura
 * (funciona mesmo se o valor mudou ou se o pagamento caiu fora da janela de vencimento).
 */
export function buscarLancamentosParaAssinatura(
	a: Assinatura,
	mesRef: string,
	txs: TxExtrato[],
	usados: Set<string>,
	busca: string,
): TxExtrato[] {
	const tipoTx = a.tipo === "RECEBER" ? "RECEITA" : "DESPESA";
	const q = normalizar(busca.trim());
	const venc = new Date(`${vencimentoNoMes(a, mesRef)}T12:00:00`).getTime();
	const nome = primeiroNome(a.pessoa_nome);
	return txs
		.filter((t) => {
			if (t.tipo !== tipoTx || usados.has(t.id)) return false;
			if (!q) return true;
			const desc = normalizar(`${t.descricao} ${t.categoria || ""}`);
			const valStr = Number(t.valor).toFixed(2).replace(".", ",");
			return desc.includes(q) || valStr.includes(q) || t.data.includes(q);
		})
		.sort((x, y) => {
			const score = (t: TxExtrato) => {
				let s = 0;
				if (descricaoEhDaAssinatura(a, t.descricao)) s += 10;
				if (nome.length >= 3 && normalizar(t.descricao).includes(nome)) s += 8;
				if (Math.abs(Number(t.valor) - Number(a.valor)) < 0.01) s += 6;
				if (t.data.slice(0, 7) === mesRef) s += 4;
				const dias = Math.abs(new Date(`${t.data.slice(0, 10)}T12:00:00`).getTime() - venc) / 86_400_000;
				if (dias <= 15) s += 2;
				return s;
			};
			return score(y) - score(x) || y.data.localeCompare(x.data);
		});
}

/** O candidato é forte o bastante para sugerir sozinho (nome da pessoa na descrição)? */
export const candidatoForte = (a: Assinatura, t: TxExtrato) => {
	const nome = primeiroNome(a.pessoa_nome);
	return (nome.length >= 3 && normalizar(t.descricao).includes(nome)) || descricaoEhDaAssinatura(a, t.descricao);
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
		.filter((a) => a.chave_extrato)
		.flatMap((a) => apelidosDaAssinatura(a));

	const achadas: AssinaturaDetectada[] = [];
	grupos.forEach((lista, chave) => {
		const ordenada = [...lista].sort((a, b) => b.data.localeCompare(a.data));
		const ultima = ordenada[0];
		const meses = new Set(lista.map((t) => t.data.slice(0, 7)));
		const conhecida = SERVICOS.some((s) => normalizar(ultima.descricao).includes(s) || chave.includes(s));
		// 1) O que você mesma marcou com a categoria Assinaturas entra sempre
		const comCategoria = lista.find((t) => categoriaDeAssinatura(t.categoria));
		const porCategoria = !!comCategoria;
		const categoria = (comCategoria || ultima).categoria || null;
		const bloqueada = !porCategoria && lista.some((t) => categoriaQueNaoEhAssinatura(t.categoria));
		const semCategoria = lista.every((t) => !normalizar(t.categoria || "") || /^outros?$/.test(normalizar(t.categoria || "")));
		// Mais de uma cobrança no mesmo mês costuma ser compra avulsa (mercado, uber...)
		const umaPorMes = meses.size >= lista.length - 1;
		const valores = lista.map((t) => Number(t.valor)).sort((a, b) => a - b);
		const mediana = valores[Math.floor(valores.length / 2)];
		const valorFixo = valores.every((v) => Math.abs(v - mediana) <= Math.max(0.5, mediana * 0.05));
		// 2) Serviço conhecido (Netflix, Spotify, Google One...) cobrado no máximo 1x por mês
		const servico = conhecida && umaPorMes && !bloqueada;
		// 3) Sem categoria: só se repetir o MESMO valor por 3+ meses, 1x por mês
		const recorrente = semCategoria && meses.size >= 3 && meses.size === lista.length && valorFixo;
		if (!porCategoria && !servico && !recorrente) return;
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
			porCategoria,
			categoria,
		});
	});
	return achadas.sort(
		(a, b) =>
			Number(b.porCategoria) - Number(a.porCategoria) ||
			Number(b.conhecida) - Number(a.conhecida) ||
			b.meses - a.meses ||
			b.valor - a.valor,
	);
}

let gerando: Promise<string[]> | null = null;

const nomeSemVoce = (nome?: string | null) => (nome || "").replace(/\s*\(Você\)$/, "");

/** Valor de cada participante: a divisão salva (reescalada ao valor atual) ou igual entre todos */
export function partesDoGrupo(a: Pick<Assinatura, "valor" | "grupo_divisao">, grupo: Grupo): { id: string; valor: number }[] {
	const membros = grupo.membros || [];
	const total = Math.round(Number(a.valor) * 100);
	const salvos = (a.grupo_divisao || []).filter((d) => membros.some((m) => m.id === d.id) && Number(d.valor) > 0);
	if (salvos.length) {
		const soma = salvos.reduce((s, d) => s + Number(d.valor), 0);
		const cent = salvos.map((d) => Math.floor((Number(d.valor) / soma) * total));
		let resto = total - cent.reduce((s, c) => s + c, 0);
		for (let i = 0; resto > 0; i = (i + 1) % cent.length, resto--) cent[i]++;
		return salvos.map((d, i) => ({ id: d.id, valor: cent[i] / 100 }));
	}
	if (!membros.length) return [];
	const base = Math.floor(total / membros.length);
	let resto = total - base * membros.length;
	return membros.map((m) => ({ id: m.id, valor: (base + (resto-- > 0 ? 1 : 0)) / 100 }));
}

/** Monta o lançamento do mês no grupo, no mesmo formato do formulário "Dividir despesa" */
export function montarLancamentoDoGrupo(a: Assinatura, grupo: Grupo, ref: string, usuario_id: string) {
	const membros = grupo.membros || [];
	const eu = membros.find((m) => m.is_user);
	const pagador = membros.find((m) => m.id === a.grupo_pagador_id) || eu;
	if (!pagador) return null;
	const participantes = partesDoGrupo(a, grupo).map((p) => {
		const m = membros.find((x) => x.id === p.id)!;
		return { id: m.id, nome: nomeSemVoce(m.nome), valor_devido: p.valor, contato_id: m.contato_id || null, is_user: Boolean(m.is_user) };
	});
	const total = Number(a.valor);
	const meuConsumo = participantes.find((p) => p.is_user)?.valor_devido || 0;
	const vocePagou = Boolean(pagador.is_user);
	const dosOutros = Math.round((total - meuConsumo) * 100) / 100;
	if (vocePagou ? dosOutros <= 0 : meuConsumo <= 0) return null;
	const data = vencimentoNoMes(a, ref);
	const meta: any = {
		is_split: true,
		split_tipo: "grupo",
		grupo_id: grupo.id,
		grupo_nome: grupo.nome,
		autor_membro_id: eu?.id || null,
		descricao_original: a.nome,
		valor_total: total,
		pago_por_id: pagador.id,
		pago_por_nome: nomeSemVoce(pagador.nome) || "Participante",
		voce_pagou: vocePagou,
		metodo_divisao: a.grupo_divisao?.length ? "EXATO" : "IGUAL",
		participantes,
		criado_em: new Date().toISOString(),
		recorrente: true,
		recorrencia_tipo: "MENSAL",
		recorrencia_dia: a.dia_vencimento,
		assinatura_id: a.id,
		competencia: competenciaDe(ref),
		...(a.observacao ? { nota: a.observacao } : {}),
	};
	const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
	const descricao = `${a.nome} (${MES[Number(ref.slice(5, 7)) - 1]}/${ref.slice(2, 4)}) [${grupo.nome}]`;
	if (vocePagou) {
		// A conta em si já cai no seu cartão/conta: aqui fica só o que os outros te devem
		return {
			usuario_id,
			tipo: "DESPESA",
			descricao,
			valor: dosOutros,
			data,
			categoria_id: null,
			conta_id: null,
			cartao_id: null,
			considerar_soma: false,
			terceiro: true,
			terceiro_pago: false,
			observacao: JSON.stringify({ ...meta, ja_no_extrato: true }),
			status: "confirmada",
		};
	}
	return {
		usuario_id,
		tipo: "DESPESA",
		descricao,
		valor: meuConsumo,
		data,
		categoria_id: null,
		terceiro: false,
		terceiro_pago: false,
		observacao: JSON.stringify({ ...meta, parceria_credor_id: pagador.contato_id || pagador.id, parceria_credor_nome: nomeSemVoce(pagador.nome) }),
		status: "confirmada",
	};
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
			.select("id, data, descricao, valor, tipo, conta_id, cartao_id, categorias(nome)")
			.eq("usuario_id", usuario_id)
			.in("tipo", ["DESPESA", "RECEITA"])
			.eq("terceiro", false)
			.gte("data", dataLocalISO(de))
			.order("data", { ascending: false })
			.limit(3000);
		if (error) throw error;
		return (data || []).map((t: any) => {
			const { categorias, ...resto } = t;
			const cat = Array.isArray(categorias) ? categorias[0] : categorias;
			return { ...resto, valor: Number(t.valor) || 0, categoria: cat?.nome ?? null };
		});
	},

	async salvar(usuario_id: string, dados: Partial<Assinatura>, id?: string): Promise<string> {
		const linha = { ...dados, usuario_id };
		const q = id
			? supabase.from("assinaturas").update(linha).eq("id", id).eq("usuario_id", usuario_id).select("id").single()
			: supabase.from("assinaturas").insert([linha]).select("id").single();
		const { data, error } = await q;
		if (error) throw error;
		return (data as any)?.id || id || "";
	},

	/** Meses (AAAA-MM) já lançados no grupo, por assinatura */
	async mesesLancadosNoGrupo(usuario_id: string): Promise<Record<string, string[]>> {
		const { data, error } = await supabase
			.from("transacoes")
			.select("observacao")
			.eq("usuario_id", usuario_id)
			.ilike("observacao", '%"assinatura_id"%')
			.limit(5000);
		if (error) throw error;
		const out: Record<string, string[]> = {};
		for (const t of data || []) {
			try {
				const m = JSON.parse((t as any).observacao || "{}");
				if (!m.assinatura_id || !m.competencia) continue;
				(out[m.assinatura_id] ||= []).push(String(m.competencia).slice(0, 7));
			} catch {
				/* observação que não é JSON */
			}
		}
		return out;
	},

	/**
	 * Lança no grupo os meses que ainda faltam das assinaturas do tipo GRUPO
	 * (do mês de início até o mês atual; no máximo os últimos 12).
	 * Roda ao abrir Assinaturas e Devedores. Devolve os ids criados.
	 */
	async gerarLancamentosDeGrupo(usuario_id: string): Promise<string[]> {
		if (gerando) return gerando;
		gerando = (async () => {
			const { data: lista, error } = await supabase
				.from("assinaturas")
				.select("*")
				.eq("usuario_id", usuario_id)
				.eq("tipo", "GRUPO")
				.eq("ativa", true)
				.not("grupo_id", "is", null);
			if (error || !lista?.length) return [];
			const [grupos, lancados] = await Promise.all([
				despesasCompartilhadasService.getGrupos(usuario_id),
				assinaturasService.mesesLancadosNoGrupo(usuario_id),
			]);
			const linhas: any[] = [];
			for (const bruto of lista as any[]) {
				const a: Assinatura = { ...bruto, valor: Number(bruto.valor) };
				const grupo = grupos.find((g) => g.id === a.grupo_id);
				if (!grupo) continue;
				const ja = new Set(lancados[a.id] || []);
				for (const ref of mesesDevidos(a, mesAtualISO()).slice(-12)) {
					if (ja.has(ref)) continue;
					const tx = montarLancamentoDoGrupo(a, grupo, ref, usuario_id);
					if (tx) linhas.push(tx);
				}
			}
			if (!linhas.length) return [];
			const { data: criadas, error: e2 } = await supabase.from("transacoes").insert(linhas).select("id");
			if (e2) throw e2;
			return (criadas || []).map((t: any) => t.id as string);
		})().finally(() => {
			setTimeout(() => (gerando = null), 0);
		});
		return gerando;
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

	/**
	 * Liga um lançamento (do Importador ou do formulário) à assinatura:
	 * marca o mês como pago com esse lançamento e aprende o nome com que a
	 * cobrança vem no banco (ex.: "Claro S A"), para reconhecer sozinho nos próximos meses.
	 */
	async vincularLancamento(
		usuario_id: string,
		p: { assinatura_id: string; transacao_id: string | null; data: string; valor: number; descricoes: (string | null | undefined)[] },
	) {
		const { data: a, error } = await supabase
			.from("assinaturas")
			.select("id, chave_extrato, tipo, nome")
			.eq("id", p.assinatura_id)
			.eq("usuario_id", usuario_id)
			.maybeSingle();
		if (error) throw error;
		if (!a) return;
		await assinaturasService.marcarPago(usuario_id, {
			assinatura_id: a.id,
			mesRef: p.data.slice(0, 7),
			valor: Math.abs(Number(p.valor) || 0),
			pago_em: p.data.slice(0, 10),
			transacao_id: p.transacao_id,
		});
		// Aprende os nomes que ainda não reconhece (o do banco vem primeiro em descricoes)
		const apelidos = apelidosDaAssinatura(a as any);
		const novos: string[] = [];
		for (const d of p.descricoes) {
			const k = apelidoDaDescricao(d || "");
			if (!k || k.length < 3) continue;
			if (descricaoEhDaAssinatura({ chave_extrato: [...apelidos, ...novos].join(" | ") }, d || "")) continue;
			novos.push(k);
		}
		if (novos.length) {
			const chave = [...apelidos, ...novos].slice(-8).join(" | ");
			const { error: e2 } = await supabase.from("assinaturas").update({ chave_extrato: chave }).eq("id", a.id).eq("usuario_id", usuario_id);
			if (e2) throw e2;
		}
	},

	/** Desfaz a marcação de pago (o lançamento no extrato, se houver, continua lá) */
	async desmarcarPago(usuario_id: string, pagamento_id: string) {
		const { error } = await supabase.from("assinatura_pagamentos").delete().eq("id", pagamento_id).eq("usuario_id", usuario_id);
		if (error) throw error;
	},
};
