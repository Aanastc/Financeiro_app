import { useEffect, useMemo, useRef, useState } from "react";
import {
	AlertCircle,
	Bot,
	Calendar,
	CheckCircle2,
	ChevronRight,
	Loader2,
	RotateCcw,
	Send,
	ShieldCheck,
	Sparkles,
	User,
	X,
} from "lucide-react";
import { toast } from "react-hot-toast";
import { aiService } from "../../../../packages/services/ai.service";
import SeletorCategoria from "./SeletorCategoria";
import { supabase } from "../../../../packages/services/supabase";
import { notificarDivisaoPorEmail } from "../../../../packages/services/convite.service";
import { notificacoesService } from "../../../../packages/services/notificacoes.service";
import { procurarParecidos, textoAviso } from "../lib/duplicados";
import SeletorLancamentoExtrato from "./divisao/SeletorLancamentoExtrato";
import type { Grupo, GrupoMembro } from "../../../../packages/services/despesas-compartilhadas.service";

/* ============================================================================
 * Assistente de divisão de contas
 * ----------------------------------------------------------------------------
 * Conversa guiada: um RASCUNHO vai sendo preenchido a cada mensagem e o app
 * (não a IA) decide qual informação ainda falta e pergunta, com botões de
 * resposta rápida. Respostas simples ("05/11/2026 todas", "meio a meio", "3x",
 * "eu paguei") são entendidas localmente; texto livre vai para a IA, que só
 * atualiza o rascunho. Nada é gravado antes da confirmação no resumo final.
 * ========================================================================== */

interface ChatAcordosIaModalProps {
	isOpen: boolean;
	onClose: () => void;
	onSuccess: () => void;
	userId?: string;
	contatosDisponiveis?: any[];
	/** Grupos do usuário: permite dizer "no grupo X" */
	grupos?: Grupo[];
	/** Grupo aberto na tela (o assistente já assume esse grupo) */
	grupoInicial?: Grupo | null;
}

type Divisao = "IGUAL" | "VALOR" | "PERCENTUAL";

interface ItemDivisao {
	id: string;
	descricao: string;
	valorTotal: number | null;
	dataCompra: string | null; // AAAA-MM-DD
	parcelas: number | null;
	divisao: Divisao | null;
	valorOutro: number | null;
	percentualOutro: number | null;
	opcional: boolean;
}

interface PagamentoAcordo {
	data: string; // DD/MM ou DD/MM/AAAA
	valor: number;
	observacao?: string;
	pago?: boolean;
}

interface Rascunho {
	modo: "DIVISAO" | "ACORDO" | null;
	pessoaNome: string | null;
	contatoId: string | null;
	grupoId: string | null;
	membroId: string | null;
	quemPagou: "EU" | "OUTRO" | null;
	jaNoExtrato: boolean | null;
	/** Dia do mês em que vencem as parcelas (0 = mesmo dia da compra) */
	diaVencimento: number | null;
	/** Data específica do 1º vencimento (AAAA-MM-DD), caso o usuário tenha informado com mês/ano (ex.: 29/11/2026) */
	dataPrimeiroVencimento?: string | null;
	/** Quando true, empurra o 1º vencimento para o mês seguinte (ex.: fatura do cartão já fechou) */
	faturaFechada?: boolean;
	/** Como você pagou: no cartão (vence com a fatura) ou à vista no Pix/débito (vence na data da compra) */
	formaPagamento?: "CARTAO" | "PIX";
	/** Observação livre do lançamento (vai para todos os lançamentos gerados) */
	nota?: string | null;
	/** Categoria opcional aplicada a todos os lançamentos gerados */
	categoriaId?: string;
	/** Pix/débito: até quando a outra pessoa deve te pagar (AAAA-MM-DD). Vazio = no dia da compra */
	prazoPix?: string | null;
	/** Lançamento do extrato que é esta compra (Pix/débito já importado) */
	extratoTxId?: string | null;
	opcionaisDecididos: boolean;
	/** Já perguntamos se a divisão é dentro de um grupo em que a pessoa está */
	grupoDecidido: boolean;
	itens: ItemDivisao[];
	tipoRelacao: "DEVO_PARA_ELE" | "ELE_ME_DEVE" | null;
	cronograma: PagamentoAcordo[];
	/** Valores já emprestados/adiantados que ABATEM das próximas parcelas (ex.: "emprestei 200 dia 03/11") */
	creditos: CreditoAcordo[];
}

interface CreditoAcordo {
	data: string; // DD/MM ou DD/MM/AAAA
	valor: number;
	descricao?: string;
}

type Pergunta =
	| "itens"
	| "pessoa"
	| "membro"
	| "grupo"
	| "valor"
	| "data"
	| "parcelas"
	| "vencimento"
	| "divisao"
	| "valorOutro"
	| "quemPagou"
	| "extrato"
	| "opcionais"
	| "tipoRelacao"
	| "confirmar";

interface Chip {
	rotulo: string;
	aplicar: (r: Rascunho) => Rascunho | "MARCAR_OPCIONAIS";
}

interface Mensagem {
	id: string;
	autor: "user" | "ai";
	texto: string;
	chips?: Chip[];
	widget?: "opcionais" | "resumo";
	hora: string;
}

interface Lancamento {
	/** Quanto desta parcela já foi abatido por um empréstimo/adiantamento */
	compensado?: number;
	compensacaoData?: string;
	compensacaoDescricao?: string;
	/** Sobra de crédito: vira dívida no sentido contrário (a outra pessoa te deve) */
	inverso?: boolean;
	itemId?: string;
	data: string; // AAAA-MM-DD
	descricao: string;
	valor: number;
	opcional: boolean;
	pago: boolean;
	parcela: number;
	totalParcelas: number;
}

/* ------------------------------- utilidades ------------------------------- */

const pad = (n: number) => String(n).padStart(2, "0");
const isoDe = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hojeISO = () => isoDe(new Date());
const ontemISO = () => {
	const d = new Date();
	d.setDate(d.getDate() - 1);
	return isoDe(d);
};
const dataBR = (iso: string) => {
	const [a, m, d] = iso.split("-");
	return `${d}/${m}/${a}`;
};
const moeda = (v: number) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const centavos = (v: number) => Math.round(v * 100) / 100;
const agora = () => new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const novoId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const semAcento = (t: string) =>
	String(t || "")
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.trim();

/** Mesmo dia N meses depois (31/01 + 1 mês = 28/02). */
const somarMeses = (iso: string, n: number) => {
	const [a, m, d] = iso.split("-").map(Number);
	const alvo = new Date(a, m - 1 + n, 1);
	const ultimoDia = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
	return `${alvo.getFullYear()}-${pad(alvo.getMonth() + 1)}-${pad(Math.min(d, ultimoDia))}`;
};

/** "05/11/2026", "5/11", "hoje", "ontem" -> AAAA-MM-DD */
const lerData = (texto: string): string | null => {
	const t = semAcento(texto);
	if (/\bhoje\b/.test(t)) return hojeISO();
	if (/\bontem\b/.test(t)) return ontemISO();
	const iso = t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
	if (iso) {
		const [a, me, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
		return me >= 1 && me <= 12 && d >= 1 && d <= 31 ? `${a}-${pad(me)}-${pad(d)}` : null;
	}
	const m = t.match(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/);
	if (!m) return null;
	const dia = Number(m[1]);
	const mes = Number(m[2]);
	let ano = m[3] ? Number(m[3]) : new Date().getFullYear();
	if (ano < 100) ano += 2000;
	if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
	return `${ano}-${pad(mes)}-${pad(dia)}`;
};

const todasAsDatas = (texto: string) =>
	[...semAcento(texto).matchAll(/\b\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?\b/g)].map((m) => lerData(m[0])).filter(Boolean) as string[];

/** "me paga até dia 20", "pagar até 20/12", "prazo até o dia 10" (texto sem acento) */
const PRAZO_RE_G =
	/\b(?:(?:ela|ele)\s+)?(?:me\s+)?(?:paga|pagar|pague|paguem|devolve|devolver|prazo)\s+(?:(?:para|pra)\s+(?:me\s+)?pagar\s+)?ate\s+(?:o\s+)?(?:dia\s+)?\d{1,2}(?:[/.]\d{1,2}(?:[/.]\d{2,4})?)?\b/g;

/** Prazo de pagamento da outra pessoa: "até 20/12" ou "até dia 10" (próximo dia 10 depois da compra). */
const lerPrazo = (texto: string, dataCompra: string): string | null => {
	const trecho = semAcento(texto).match(new RegExp(PRAZO_RE_G.source))?.[0];
	if (!trecho) return null;
	const completa = lerData(trecho);
	if (completa) {
		if (completa >= dataCompra) return completa;
		// "até 10/01" numa compra de dezembro: é janeiro do ano seguinte
		const semAno = !/\d{1,2}[/.]\d{1,2}[/.]\d{2,4}/.test(trecho);
		const proximoAno = `${Number(completa.slice(0, 4)) + 1}${completa.slice(4)}`;
		return semAno && proximoAno >= dataCompra ? proximoAno : null;
	}
	const dia = Number(trecho.match(/(\d{1,2})\s*$/)?.[1]);
	if (!(dia >= 1 && dia <= 31)) return null;
	const [a, m, d] = dataCompra.split("-").map(Number);
	const alvo = new Date(a, m - 1 + (dia > d ? 0 : 1), 1);
	const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
	return `${alvo.getFullYear()}-${pad(alvo.getMonth() + 1)}-${pad(Math.min(dia, ultimo))}`;
};

/** "R$ 1.600,00", "320", "320,5", "45.90" -> número */
const lerValor = (texto: string): number | null => {
	const m = String(texto).match(/(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i);
	if (!m) return null;
	const bruto = m[1];
	const n = bruto.includes(",")
		? Number(bruto.replace(/\./g, "").replace(",", "."))
		: /^\d{1,3}(\.\d{3})+$/.test(bruto)
			? Number(bruto.replace(/\./g, ""))
			: Number(bruto);
	return Number.isFinite(n) && n > 0 ? n : null;
};

const numeroSeguro = (v: any): number | null => {
	if (v === null || v === undefined || v === "") return null;
	if (typeof v === "number") return Number.isFinite(v) ? v : null;
	return lerValor(String(v));
};

const rascunhoVazio = (): Rascunho => ({
	modo: null,
	pessoaNome: null,
	contatoId: null,
	grupoId: null,
	membroId: null,
	quemPagou: null,
	jaNoExtrato: null,
	diaVencimento: null,
	dataPrimeiroVencimento: null,
	faturaFechada: false,
	formaPagamento: "CARTAO",
	extratoTxId: null,
	opcionaisDecididos: false,
	grupoDecidido: false,
	itens: [],
	tipoRelacao: null,
	cronograma: [],
	creditos: [],
});

const aplicarEmTodos = (r: Rascunho, campo: keyof ItemDivisao, valor: any, soVazios = true): Rascunho => ({
	...r,
	itens: r.itens.map((i) => (soVazios && i[campo] !== null && i[campo] !== undefined ? i : { ...i, [campo]: valor })),
});

/** Parte da outra pessoa em um item. */
const parteDoOutro = (i: ItemDivisao) => {
	const total = i.valorTotal || 0;
	if (i.divisao === "VALOR") return Math.min(total, i.valorOutro || 0);
	if (i.divisao === "PERCENTUAL") return centavos((total * (i.percentualOutro || 0)) / 100);
	return centavos(total / 2);
};

/** "DD/MM" do acordo -> ISO, virando o ano quando o mês "volta" (10, 11, 12, 01...). */
const datasDoAcordo = (cronograma: PagamentoAcordo[]) => {
	const anoAtual = new Date().getFullYear();
	let ano = anoAtual;
	let mesAnterior = 0;
	return cronograma.map((p) => {
		const [d, m, a] = p.data.split("/");
		const mes = Number(m);
		if (a) {
			ano = Number(a.length === 2 ? `20${a}` : a);
		} else if (mesAnterior && mes < mesAnterior) {
			ano += 1;
		}
		mesAnterior = mes;
		return `${ano}-${pad(mes)}-${pad(Number(d))}`;
	});
};

/**
 * N-ésima parcela com vencimento no dia `dia`: a 1ª vence no próprio mês da
 * compra se o dia ainda não passou, senão no mês seguinte (dia 31 em fevereiro = 28/29).
 * Se houver uma data específica de 1º vencimento (AAAA-MM-DD), avança a partir dela.
 */
const vencimento = (
	dataCompra: string,
	dia: number,
	n: number,
	dataPrimeiroVenc?: string | null,
	faturaFechada = false
) => {
	const deslocamento = faturaFechada ? 1 : 0;
	if (dataPrimeiroVenc) {
		return somarMeses(dataPrimeiroVenc, n + deslocamento);
	}
	const [a, m, d] = dataCompra.split("-").map(Number);
	const inicio = (d <= dia ? 0 : 1) + deslocamento;
	const alvo = new Date(a, m - 1 + inicio + n, 1);
	const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
	return `${alvo.getFullYear()}-${pad(alvo.getMonth() + 1)}-${pad(Math.min(dia, ultimo))}`;
};

/** "03/11" ou "03/11/2026" -> ISO (sem ano: o ano corrente) */
const dataCreditoISO = (d: string) => {
	const [dia, mes, ano] = d.split("/");
	const a = ano ? Number(ano.length === 2 ? `20${ano}` : ano) : new Date().getFullYear();
	return `${a}-${pad(Number(mes))}-${pad(Number(dia))}`;
};

const gerarLancamentos = (r: Rascunho): Lancamento[] => {
	if (r.modo === "ACORDO") {
		const datas = datasDoAcordo(r.cronograma);
		const parcelas: Lancamento[] = r.cronograma.map((p, idx) => ({
			data: datas[idx],
			descricao: `Acordo ${idx + 1}/${r.cronograma.length}${p.observacao ? ` — ${p.observacao}` : ""}`,
			valor: centavos(p.valor),
			opcional: false,
			pago: Boolean(p.pago),
			parcela: idx + 1,
			totalParcelas: r.cronograma.length,
		}));
		// Créditos (empréstimo/adiantamento) abatem as próximas parcelas em aberto, a partir da data do crédito
		const ordenadas = [...parcelas].sort((a, b) => a.data.localeCompare(b.data));
		const sobras: Lancamento[] = [];
		for (const c of [...(r.creditos || [])].sort((a, b) => dataCreditoISO(a.data).localeCompare(dataCreditoISO(b.data)))) {
			const dataC = dataCreditoISO(c.data);
			let resta = centavos(c.valor);
			for (const l of ordenadas) {
				if (resta <= 0) break;
				if (l.pago || l.data < dataC) continue;
				const livre = centavos(l.valor - (l.compensado || 0));
				if (livre <= 0) continue;
				const usar = Math.min(resta, livre);
				l.compensado = centavos((l.compensado || 0) + usar);
				l.compensacaoData = dataC;
				l.compensacaoDescricao = c.descricao || "Empréstimo/adiantamento";
				resta = centavos(resta - usar);
			}
			if (resta > 0) {
				sobras.push({
					data: dataC,
					descricao: `Saldo de ${(c.descricao || "empréstimo").toLowerCase()}`,
					valor: resta,
					opcional: false,
					pago: false,
					parcela: 1,
					totalParcelas: 1,
					inverso: true,
				});
			}
		}
		return [...parcelas, ...sobras];
	}
	const out: Lancamento[] = [];
	for (const i of r.itens) {
		if (!i.valorTotal || !i.dataCompra) continue;
		const outro = parteDoOutro(i);
		const devido = r.quemPagou === "OUTRO" ? centavos(i.valorTotal - outro) : outro;
		if (devido <= 0) continue;
		const n = Math.max(1, i.parcelas || 1);
		const base = centavos(devido / n);
		const dia = r.diaVencimento ? r.diaVencimento : (r.dataPrimeiroVencimento ? Number(r.dataPrimeiroVencimento.slice(8, 10)) : 0);
		for (let p = 0; p < n; p++) {
			out.push({
				itemId: i.id,
				data:
					// Pix/débito à vista: a parte do outro vence no dia da compra (parcelado: mesmo dia nos meses seguintes)
					r.formaPagamento === "PIX"
						? somarMeses(r.prazoPix && r.prazoPix >= i.dataCompra ? r.prazoPix : i.dataCompra, p)
						: dia > 0 || r.dataPrimeiroVencimento
						? vencimento(i.dataCompra, dia || 1, p, r.dataPrimeiroVencimento, Boolean(r.faturaFechada))
						: somarMeses(i.dataCompra, p + (r.faturaFechada ? 1 : 0)),
				descricao: n > 1 ? `${i.descricao} (${p + 1}/${n})` : i.descricao,
				valor: p === n - 1 ? centavos(devido - base * (n - 1)) : base,
				opcional: r.quemPagou === "EU" && i.opcional,
				pago: false,
				parcela: p + 1,
				totalParcelas: n,
			});
		}
	}
	return out;
};

/** Agrupa as parcelas por data de vencimento (para o resumo não virar uma lista de 180 linhas). */
const porData = (lanc: Lancamento[]) => {
	const mapa = new Map<string, { data: string; total: number; opcional: number; compensado: number; itens: Lancamento[] }>();
	for (const l of lanc) {
		const g = mapa.get(l.data) || { data: l.data, total: 0, opcional: 0, compensado: 0, itens: [] };
		g.total = centavos(g.total + l.valor);
		g.compensado = centavos(g.compensado + (l.compensado || 0));
		if (l.opcional) g.opcional = centavos(g.opcional + l.valor);
		g.itens.push(l);
		mapa.set(l.data, g);
	}
	return [...mapa.values()].sort((a, b) => a.data.localeCompare(b.data));
};

/* ------------------------------- componente ------------------------------- */

export default function ChatAcordosIaModal({
	isOpen,
	onClose,
	onSuccess,
	userId = "",
	contatosDisponiveis = [],
	grupos = [],
	grupoInicial = null,
}: ChatAcordosIaModalProps) {
	const contatos = contatosDisponiveis || [];
	const [input, setInput] = useState("");
	const [pensando, setPensando] = useState(false);
	const [salvando, setSalvando] = useState(false);
	const [rascunho, setRascunho] = useState<Rascunho>(rascunhoVazio);
	const rascunhoAtual = rascunho;
	const [pergunta, setPergunta] = useState<Pergunta>("itens");
	const [mensagens, setMensagens] = useState<Mensagem[]>([]);
	const [marcados, setMarcados] = useState<Set<string>>(new Set());
	const fimRef = useRef<HTMLDivElement>(null);

	const grupoAtual = useMemo(() => grupos.find((g) => g.id === rascunho.grupoId) || null, [grupos, rascunho.grupoId]);
	const outrosDoGrupo = (g: Grupo | null) => (g?.membros || []).filter((m) => !m.is_user);
	const meuMembro = (g: Grupo | null) => (g?.membros || []).find((m) => m.is_user);
	const nomeOutro = rascunho.pessoaNome || "a outra pessoa";
	const primeiroNome = nomeOutro.split(" ")[0];

	/* ----------------------- pessoa, contato e grupo ----------------------- */

	const encontrarContato = (texto: string) => {
		const alvo = semAcento(texto);
		const completo = contatos
			.filter((c) => c.nome && alvo.includes(semAcento(c.nome)))
			.sort((a, b) => b.nome.length - a.nome.length)[0];
		if (completo) return completo;
		const palavras = new Set(alvo.split(/[^a-z0-9]+/).filter(Boolean));
		const porPrimeiro = contatos.filter((c) => c.nome && palavras.has(semAcento(c.nome).split(/\s+/)[0]));
		return porPrimeiro.length === 1 ? porPrimeiro[0] : null;
	};

	const encontrarGrupo = (texto: string): Grupo | null => {
		const t = semAcento(texto);
		const m = t.match(/grupo\s+["'“]?([^"'”\n,.;!?]+)/);
		if (m) {
			const nome = m[1].trim();
			const g =
				grupos.find((x) => semAcento(x.nome) === nome) ||
				grupos.find((x) => nome.startsWith(`${semAcento(x.nome)} `));
			if (g) return g;
		}
		return grupos.find((x) => semAcento(x.nome) === t) || null;
	};

	const definirMembro = (r: Rascunho, membro: GrupoMembro): Rascunho => {
		const contato = contatos.find((c) => c.id === membro.contato_id);
		const mesmoNome = semAcento(r.pessoaNome || "") === semAcento(membro.nome);
		return {
			...r,
			membroId: membro.id,
			contatoId: contato?.id || (mesmoNome ? r.contatoId : null),
			pessoaNome: contato?.nome || membro.nome,
		};
	};

	/** Liga ao grupo; com só uma outra pessoa no grupo, ela já é a contraparte. */
	const definirGrupo = (r: Rascunho, g: Grupo, texto = ""): Rascunho => {
		const outros = outrosDoGrupo(g);
		const base: Rascunho = { ...r, grupoId: g.id, membroId: null };
		if (outros.length === 1) return definirMembro(base, outros[0]);
		const alvo = semAcento(texto || r.pessoaNome || "");
		const citado = outros.find((o) => alvo && alvo.includes(semAcento(o.nome)));
		return citado ? definirMembro(base, citado) : { ...base, pessoaNome: null, contatoId: null };
	};

	const definirPessoa = (r: Rascunho, nome: string): Rascunho => {
		const g = grupos.find((x) => x.id === r.grupoId) || null;
		if (g) {
			const membro = outrosDoGrupo(g).find(
				(o) => semAcento(o.nome) === semAcento(nome) || semAcento(o.nome).split(" ")[0] === semAcento(nome).split(" ")[0],
			);
			if (membro) return definirMembro(r, membro);
		}
		const c = encontrarContato(nome);
		return { ...r, contatoId: c?.id || null, pessoaNome: c?.nome || nome.trim() };
	};

	/* ------------------------------ perguntas ------------------------------ */

	const gruposDaPessoa = (r: Rascunho) =>
		r.grupoId || !r.pessoaNome
			? []
			: grupos.filter((g) =>
					outrosDoGrupo(g).some(
						(m) => (r.contatoId && m.contato_id === r.contatoId) || semAcento(m.nome) === semAcento(r.pessoaNome || ""),
					),
				);

	const proximaPergunta = (r: Rascunho): Pergunta => {
		if (r.modo === "ACORDO" ? r.cronograma.length === 0 : r.itens.length === 0) return "itens";
		if (!r.pessoaNome) return r.grupoId && outrosDoGrupo(grupos.find((g) => g.id === r.grupoId) || null).length > 1 ? "membro" : "pessoa";
		if (!r.grupoDecidido && gruposDaPessoa(r).length > 0) return "grupo";
		if (r.modo === "ACORDO") return r.tipoRelacao ? "confirmar" : "tipoRelacao";
		if (r.itens.some((i) => !i.valorTotal)) return "valor";
		if (r.itens.some((i) => !i.dataCompra)) return "data";
		if (r.itens.some((i) => !i.parcelas)) return "parcelas";
		if (r.itens.some((i) => (i.parcelas || 1) > 1) && r.diaVencimento === null && !r.dataPrimeiroVencimento) return "vencimento";
		if (r.itens.some((i) => !i.divisao)) return "divisao";
		if (r.itens.some((i) => (i.divisao === "VALOR" && i.valorOutro === null) || (i.divisao === "PERCENTUAL" && i.percentualOutro === null)))
			return "valorOutro";
		if (!r.quemPagou) return "quemPagou";
		if (r.quemPagou === "EU" && r.jaNoExtrato === null) return "extrato";
		// Opcional só faz sentido com várias compras (a pessoa recusa uma delas)
		if (r.quemPagou === "EU" && !r.opcionaisDecididos && r.itens.length > 1) return "opcionais";
		return "confirmar";
	};

	const listaItens = (itens: ItemDivisao[]) =>
		itens.map((i) => `• ${i.descricao}${i.valorTotal ? ` — ${moeda(i.valorTotal)}` : ""}`).join("\n");

	const montarPergunta = (p: Pergunta, r: Rascunho): Omit<Mensagem, "id" | "autor" | "hora"> => {
		const nome = r.pessoaNome || "a outra pessoa";
		const pn = nome.split(" ")[0];
		const varios = r.itens.length > 1;
		const g = grupos.find((x) => x.id === r.grupoId) || null;
		switch (p) {
			case "itens": {
				const exemplos = r.grupoId
					? [
							"Supermercado 561,38 no pix dia 05/12",
							"Uber 42,90 no cartão, dividir igual",
							"Airbnb 1.200 em 4x no cartão",
						]
					: [
							`Jantar 180,00 meio a meio com ${r.pessoaNome ? pn : "a Julia"}, paguei no pix`,
							`Tênis 450 em 3x no cartão, ${r.pessoaNome ? pn : "ela"} me paga tudo`,
							"Ifood 86,50 ontem, cada um paga metade",
						];
				return {
					texto:
						"O que você quer dividir? Me mande a **descrição e o valor** de cada compra (pode ser uma por linha). Se quiser, já diga a data, como pagou (pix ou cartão, parcelas), como dividir e uma observação (obs: ...).\n\n" +
						`**Exemplos${r.grupoId ? " para o grupo" : ""}:**\n` +
						exemplos.map((e) => `• ${e}`).join("\n") +
						"\n\nSe for um acordo com cronograma de pagamentos, é só colar o texto.",
				};
			}
			case "pessoa":
				return {
					texto: `${r.modo === "ACORDO" ? "Com quem é esse acordo?" : "Com quem você vai dividir?"} Escolha abaixo ou escreva o nome (se for alguém novo, eu cadastro).`,
					chips: [
						...grupos.slice(0, 6).map((gr) => ({ rotulo: `Grupo ${gr.nome}`, aplicar: (x: Rascunho) => definirGrupo(x, gr) })),
						...contatos.slice(0, 10).map((c) => ({ rotulo: c.nome, aplicar: (x: Rascunho) => ({ ...x, contatoId: c.id, pessoaNome: c.nome }) })),
					],
				};
			case "grupo": {
				const gs = gruposDaPessoa(r);
				return {
					texto:
						gs.length === 1
							? `${pn} está no grupo **${gs[0].nome}**. Quer lançar dentro do grupo? Assim aparece no balanço e nas despesas do grupo.`
							: `${pn} está em mais de um grupo. Quer lançar dentro de algum deles?`,
					chips: [
						...gs.map((gr) => ({
							rotulo: gs.length === 1 ? `Sim, no grupo ${gr.nome}` : `Grupo ${gr.nome}`,
							aplicar: (x: Rascunho) => ({ ...definirGrupo(x, gr, x.pessoaNome || ""), grupoDecidido: true }),
						})),
						{ rotulo: "Não, só entre nós", aplicar: (x: Rascunho) => ({ ...x, grupoDecidido: true }) },
					],
				};
			}
			case "membro":
				return {
					texto: `Com quem do grupo **${g?.nome}** é essa divisão?`,
					chips: outrosDoGrupo(g).map((m) => ({ rotulo: m.nome, aplicar: (x: Rascunho) => definirMembro(x, m) })),
				};
			case "valor": {
				const item = r.itens.find((i) => !i.valorTotal)!;
				return { texto: `Qual o valor total de **${item.descricao}**?` };
			}
			case "data": {
				const faltam = r.itens.filter((i) => !i.dataCompra);
				return {
					texto: varios
						? `Qual a **data da compra**?\n${listaItens(faltam)}\n\nSe for a mesma para todas, mande só a data (ex.: 05/11/2026).`
						: `Qual a **data da compra** de ${r.itens[0].descricao}?`,
					chips: [
						{ rotulo: `Hoje (${dataBR(hojeISO()).slice(0, 5)})`, aplicar: (x) => aplicarEmTodos(x, "dataCompra", hojeISO()) },
						{ rotulo: `Ontem (${dataBR(ontemISO()).slice(0, 5)})`, aplicar: (x) => aplicarEmTodos(x, "dataCompra", ontemISO()) },
					],
				};
			}
			case "parcelas":
				return {
					texto: varios
						? "Foi **à vista ou parcelado**? Se cada compra for diferente, me diga (ex.: \"mercado à vista, tênis em 3x\")."
						: `${r.itens[0].descricao} foi **à vista ou parcelado**?`,
					chips: [
						{ rotulo: varios ? "Tudo à vista" : "À vista", aplicar: (x) => aplicarEmTodos(x, "parcelas", 1, false) },
						...[2, 3, 4, 5, 6, 10, 12].map((n) => ({ rotulo: `${n}x`, aplicar: (x: Rascunho) => aplicarEmTodos(x, "parcelas", n, false) })),
					],
				};
			case "vencimento": {
				const diaCompra = Number((r.itens.find((i) => (i.parcelas || 1) > 1)?.dataCompra || hojeISO()).slice(8, 10));
				return {
					texto: "Em que **dia do mês** vencem as parcelas? (ex.: \"todo dia 29\")",
					chips: [
						{ rotulo: "Dia 29", aplicar: (x) => ({ ...x, diaVencimento: 29 }) },
						{ rotulo: `Mesmo dia da compra (${diaCompra})`, aplicar: (x) => ({ ...x, diaVencimento: 0 }) },
						...[5, 10, 15, 20, 25].map((d) => ({ rotulo: `Dia ${d}`, aplicar: (x: Rascunho) => ({ ...x, diaVencimento: d }) })),
					],
				};
			}
			case "divisao":
				return {
					texto: `Como dividir com ${pn}?`,
					chips: [
						{ rotulo: varios ? "Meio a meio em tudo" : "Meio a meio", aplicar: (x) => aplicarEmTodos(x, "divisao", "IGUAL") },
						{ rotulo: "Valor exato", aplicar: (x) => aplicarEmTodos(x, "divisao", "VALOR") },
						{ rotulo: "Porcentagem", aplicar: (x) => aplicarEmTodos(x, "divisao", "PERCENTUAL") },
						{
							rotulo: `${pn} pagou, eu devo tudo`,
							aplicar: (x) => ({
								...x,
								quemPagou: "OUTRO",
								jaNoExtrato: false,
								opcionaisDecididos: true,
								itens: x.itens.map((i) => (i.divisao ? i : { ...i, divisao: "VALOR", valorOutro: 0, percentualOutro: null })),
							}),
						},
						{
							rotulo: `Eu paguei, ${pn} me deve tudo`,
							aplicar: (x) => ({
								...x,
								quemPagou: "EU",
								itens: x.itens.map((i) => (i.divisao ? i : { ...i, divisao: "VALOR", valorOutro: i.valorTotal || 0, percentualOutro: null })),
							}),
						},
					],
				};
			case "valorOutro": {
				const item = r.itens.find(
					(i) => (i.divisao === "VALOR" && i.valorOutro === null) || (i.divisao === "PERCENTUAL" && i.percentualOutro === null),
				)!;
				return {
					texto:
						item.divisao === "PERCENTUAL"
							? `Quantos **%** de ${item.descricao} (${moeda(item.valorTotal || 0)}) ficam para ${pn}?`
							: `Quanto de **${item.descricao}** (${moeda(item.valorTotal || 0)}) é de ${pn}? (o consumo dela, não importa quem pagou)\n\nPode escrever também: "eu devo a ela o valor total", "ela me deve 50", "é tudo meu".`,
					chips: [
						{ rotulo: "Meio a meio neste", aplicar: (x) => ({ ...x, itens: x.itens.map((i) => (i.id === item.id ? { ...i, divisao: "IGUAL" } : i)) }) },
						{
							rotulo: `É tudo meu (${pn} pagou, eu devo tudo)`,
							aplicar: (x) => ({
								...x,
								quemPagou: "OUTRO",
								jaNoExtrato: false,
								opcionaisDecididos: true,
								itens: x.itens.map((i) => (i.id === item.id ? { ...i, divisao: "VALOR", valorOutro: 0, percentualOutro: null } : i)),
							}),
						},
						{
							rotulo: `É tudo de ${pn} (eu paguei, ${pn} me deve tudo)`,
							aplicar: (x) => ({
								...x,
								quemPagou: "EU",
								itens: x.itens.map((i) => (i.id === item.id ? { ...i, divisao: "VALOR", valorOutro: i.valorTotal || 0, percentualOutro: null } : i)),
							}),
						},
					],
				};
			}
			case "quemPagou":
				return {
					texto: "Quem pagou?",
					chips: [
						{ rotulo: "Eu paguei", aplicar: (x) => ({ ...x, quemPagou: "EU" }) },
						{ rotulo: `${pn} pagou`, aplicar: (x) => ({ ...x, quemPagou: "OUTRO", jaNoExtrato: false, opcionaisDecididos: true }) },
					],
				};
			case "extrato":
				return {
					texto:
						"Essa compra **já está (ou vai entrar) no seu extrato ou fatura**?\n\nSe sim, eu registro só o que te devem — sem somar de novo nos seus gastos quando você importar o extrato.",
					chips: [
						{ rotulo: "Sim, não duplicar", aplicar: (x) => ({ ...x, jaNoExtrato: true }) },
						{ rotulo: "Não, contar como gasto", aplicar: (x) => ({ ...x, jaNoExtrato: false }) },
					],
				};
			case "opcionais":
				return {
					texto: `Estes são os itens que ${pn} vai te pagar:\n${r.itens
						.map((i) => `• ${i.descricao} — ${moeda(parteDoOutro(i))}${(i.parcelas || 1) > 1 ? ` em ${i.parcelas}x` : ""}`)
						.join("\n")}\n\nQuer marcar algum como **opcional**? Cobranças opcionais podem ser **recusadas** por ${pn} no app.`,
					chips: [
						{ rotulo: "Nenhum é opcional", aplicar: (x) => ({ ...x, opcionaisDecididos: true, itens: x.itens.map((i) => ({ ...i, opcional: false })) }) },
						{ rotulo: "Marcar agora", aplicar: () => "MARCAR_OPCIONAIS" },
						{ rotulo: "Decidir depois", aplicar: (x) => ({ ...x, opcionaisDecididos: true }) },
					],
				};
			case "tipoRelacao":
				return {
					texto: "Nesse acordo, quem deve para quem?",
					chips: [
						{ rotulo: `Eu devo para ${pn}`, aplicar: (x) => ({ ...x, tipoRelacao: "DEVO_PARA_ELE" }) },
						{ rotulo: `${pn} me deve`, aplicar: (x) => ({ ...x, tipoRelacao: "ELE_ME_DEVE" }) },
					],
				};
			case "confirmar":
				return {
					texto: "Pronto! Confira o resumo. Se quiser mudar algo, é só me dizer (ex.: \"o mercado foi em 3x\").",
					widget: "resumo",
				};
		}
	};

	const enviarAi = (texto: string, extra?: Partial<Mensagem>) =>
		setMensagens((prev) => [...prev, { id: novoId(), autor: "ai", texto, hora: agora(), ...extra }]);

	/** Aplica o novo rascunho e faz a próxima pergunta. */
	const avancar = (r: Rascunho, prefixo = "") => {
		const p = proximaPergunta(r);
		setRascunho(r);
		setPergunta(p);
		const q = montarPergunta(p, r);
		enviarAi(prefixo ? `${prefixo}\n\n${q.texto}` : q.texto, { chips: q.chips, widget: q.widget });
	};

	/* --------------------- interpretação local (sem IA) --------------------- */

	const interpretarLocal = (p: Pergunta, texto: string, r: Rascunho): Rascunho | null => {
		const t = semAcento(texto);
		const curto = texto.length <= 80;
		const paraTodos = /\b(todas?|todos?|tudo|mesma|ambas?|ambos)\b/.test(t) || r.itens.filter((i) => !i.dataCompra).length <= 1;
		switch (p) {
			case "pessoa": {
				const g = encontrarGrupo(texto);
				if (g) return definirGrupo(r, g, texto);
				if (!curto || /\d/.test(t)) return null;
				const c = encontrarContato(texto);
				if (c) return { ...r, contatoId: c.id, pessoaNome: c.nome };
				const nome = texto.replace(/^(?:[eé]\s+)?(?:com|para|pra|de)\s+(?:[oa]\s+)?/i, "").replace(/[.!?]+$/, "").trim();
				return nome.length >= 2 && nome.split(/\s+/).length <= 6 ? { ...r, contatoId: null, pessoaNome: nome } : null;
			}
			case "grupo": {
				const gs = gruposDaPessoa(r);
				const citado = encontrarGrupo(texto);
				if (citado) return { ...definirGrupo(r, citado, r.pessoaNome || ""), grupoDecidido: true };
				if (/^(sim|s|isso|pode|no grupo)\b/.test(t) && gs.length === 1)
					return { ...definirGrupo(r, gs[0], r.pessoaNome || ""), grupoDecidido: true };
				if (/^(nao|n|so entre|só entre)\b/.test(t)) return { ...r, grupoDecidido: true };
				return null;
			}
			case "membro": {
				const membro = outrosDoGrupo(grupoAtual).find((o) => t.includes(semAcento(o.nome).split(" ")[0]));
				return membro ? definirMembro(r, membro) : null;
			}
			case "valor": {
				const v = curto ? lerValor(texto) : null;
				if (!v) return null;
				const alvo = r.itens.find((i) => !i.valorTotal)!;
				return { ...r, itens: r.itens.map((i) => (i.id === alvo.id ? { ...i, valorTotal: v } : i)) };
			}
			case "data": {
				const datas = todasAsDatas(texto);
				const d = datas.length <= 1 ? lerData(texto) : null;
				// Só a data (com ou sem "todas") vale para todas as compras sem data
				const resto = t
					.replace(/\b\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?\b/g, "")
					.replace(/\b(todas?|todos?|tudo|mesma|data|ambas?|ambos|as|os|e|de|para|pra|hoje|ontem|foi|foram)\b/g, "")
					.replace(/[^a-z]/g, "");
				if (!d || (!paraTodos && resto.length > 0)) return null;
				return aplicarEmTodos(r, "dataCompra", d);
			}
			case "parcelas": {
				if (!curto) return null;
				if (/\b(a vista|avista|vista)\b/.test(t) && !/\d+\s*x/.test(t)) return aplicarEmTodos(r, "parcelas", 1);
				const ns = [...t.matchAll(/(\d{1,2})\s*(?:x|vezes|parcelas?)\b/g)].map((m) => Number(m[1]));
				return ns.length === 1 && ns[0] >= 1 && ns[0] <= 48 ? aplicarEmTodos(r, "parcelas", ns[0]) : null;
			}
			case "vencimento": {
				if (!curto) return null;
				if (/mesmo dia|da compra/.test(t)) return { ...r, diaVencimento: 0 };
				const dataC = lerData(texto);
				if (dataC) {
					const dia = Number(dataC.slice(8, 10));
					return { ...r, diaVencimento: dia, dataPrimeiroVencimento: dataC };
				}
				const d = t.match(/\b(\d{1,2})\b/);
				return d && Number(d[1]) >= 1 && Number(d[1]) <= 31 ? { ...r, diaVencimento: Number(d[1]) } : null;
			}
			case "divisao":
				if (!curto) return null;
				if (/meio a meio|metade|50 ?%|igual/.test(t)) return aplicarEmTodos(r, "divisao", "IGUAL");
				if (/porcent|%/.test(t)) return aplicarEmTodos(r, "divisao", "PERCENTUAL");
				if (/valor|exato/.test(t)) return aplicarEmTodos(r, "divisao", "VALOR");
				return null;
			case "valorOutro": {
				const item = r.itens.find(
					(i) => (i.divisao === "VALOR" && i.valorOutro === null) || (i.divisao === "PERCENTUAL" && i.percentualOutro === null),
				)!;
				// "nada" / "zero" / "0" e "tudo" / "o total"
				const zero = curto && /^\s*(?:r\$\s*)?(?:nada|zero|0+(?:[.,]0+)?|nenhum\w*)\s*\.?\s*$/.test(t);
				const tudoP = curto && /^\s*(?:tudo|o\s+total|total|todo\s+o\s+valor|100\s*%?)\s*\.?\s*$/.test(t);
				const v = zero ? 0 : tudoP ? (item.divisao === "PERCENTUAL" ? 100 : item.valorTotal || 0) : curto ? lerValor(texto) : null;
				if (v === null || v === undefined) return null;
				if (item.divisao === "PERCENTUAL" && v > 100) return null;
				if (item.divisao === "VALOR" && v > (item.valorTotal || 0)) return null;
				return {
					...r,
					itens: r.itens.map((i) =>
						i.id === item.id ? (i.divisao === "PERCENTUAL" ? { ...i, percentualOutro: v } : { ...i, valorOutro: v }) : i,
					),
				};
			}
			case "quemPagou":
				if (!curto) return null;
				if (/^(eu|fui eu|eu paguei|paguei)\b/.test(t)) return { ...r, quemPagou: "EU" };
				if (/\b(ela|ele)\b/.test(t) || (r.pessoaNome && t.includes(semAcento(r.pessoaNome).split(" ")[0])))
					return { ...r, quemPagou: "OUTRO", jaNoExtrato: false, opcionaisDecididos: true };
				return null;
			case "extrato":
				if (/^(sim|s|ja|já|esta|está|vai)\b/.test(t)) return { ...r, jaNoExtrato: true };
				if (/^(nao|não|n)\b/.test(t)) return { ...r, jaNoExtrato: false };
				return null;
			case "opcionais":
				if (/^(nenhum|nao|não)\b/.test(t)) return { ...r, opcionaisDecididos: true, itens: r.itens.map((i) => ({ ...i, opcional: false })) };
				if (/depois/.test(t)) return { ...r, opcionaisDecididos: true };
				if (/^(todos?|todas?)\b/.test(t)) return { ...r, opcionaisDecididos: true, itens: r.itens.map((i) => ({ ...i, opcional: true })) };
				return null;
			case "tipoRelacao":
				if (/eu devo|devo/.test(t)) return { ...r, tipoRelacao: "DEVO_PARA_ELE" };
				if (/me deve|deve pra mim|deve para mim/.test(t)) return { ...r, tipoRelacao: "ELE_ME_DEVE" };
				return null;
			default:
				return null;
		}
	};

	/**
	 * Ajustes citando o item, sem IA: "tênis em 3x, o resto à vista",
	 * "mercado dia 03/11", "uber meio a meio". Trechos com "resto/demais/outros"
	 * valem para os itens não citados.
	 */
	const ajustesPorItem = (texto: string, r: Rascunho): Rascunho | null => {
		if (r.modo !== "DIVISAO" || r.itens.length === 0) return null;
		const trechos = semAcento(texto)
			.split(/[,;\n]|\s+e\s+(?=\S+\s)/)
			.map((t) => t.trim())
			.filter(Boolean);
		const citados = new Set<string>();
		let mudou = false;
		let itens = r.itens.map((i) => ({ ...i }));
		const aplicar = (alvo: ItemDivisao, trecho: string) => {
			const n = trecho.match(/(\d{1,2})\s*(?:x|vezes|parcelas?)\b/);
			if (n && Number(n[1]) >= 1 && Number(n[1]) <= 48) {
				alvo.parcelas = Number(n[1]);
				mudou = true;
			} else if (/\b(a vista|avista)\b/.test(trecho)) {
				alvo.parcelas = 1;
				mudou = true;
			}
			const d = lerData(trecho);
			if (d) {
				alvo.dataCompra = d;
				mudou = true;
			}
			if (/meio a meio|metade/.test(trecho)) {
				alvo.divisao = "IGUAL";
				mudou = true;
			}
		};
		for (const trecho of trechos) {
			const item = itens.find((i) => {
				const palavras = semAcento(i.descricao).split(/\s+/).filter((p) => p.length >= 3);
				return palavras.length > 0 && palavras.some((p) => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(trecho));
			});
			if (item) {
				citados.add(item.id);
				aplicar(item, trecho);
			}
		}
		for (const trecho of trechos) {
			if (!/\b(resto|demais|outros|outras|restante)\b/.test(trecho)) continue;
			itens = itens.map((i) => {
				if (citados.has(i.id)) return i;
				const copia = { ...i };
				aplicar(copia, trecho);
				return copia;
			});
		}
		return mudou ? { ...r, itens } : null;
	};

	/* ------------------------------ IA (texto livre) ------------------------------ */

	const normalizarDaIa = (bruto: any, anterior: Rascunho): Rascunho => {
		const b = bruto && typeof bruto === "object" ? bruto : {};
		const porDescricao = new Map(anterior.itens.map((i) => [semAcento(i.descricao), i]));
		const itensIa: ItemDivisao[] = (Array.isArray(b.itens) ? b.itens : [])
			.filter((i: any) => i && String(i.descricao || "").trim())
			.map((i: any, idx: number) => {
				const ant = porDescricao.get(semAcento(i.descricao)) || anterior.itens[idx];
				const div = ["IGUAL", "VALOR", "PERCENTUAL"].includes(i.divisao) ? (i.divisao as Divisao) : (ant?.divisao ?? null);
				const parcelas = numeroSeguro(i.parcelas);
				const data = typeof i.dataCompra === "string" ? lerData(i.dataCompra) : null;
				return {
					id: ant?.id || novoId(),
					descricao: String(i.descricao).trim(),
					valorTotal: numeroSeguro(i.valorTotal) ?? ant?.valorTotal ?? null,
					dataCompra: data ?? ant?.dataCompra ?? null,
					parcelas: parcelas ? Math.min(48, Math.max(1, Math.round(parcelas))) : (ant?.parcelas ?? null),
					divisao: div,
					valorOutro: numeroSeguro(i.valorOutro) ?? ant?.valorOutro ?? null,
					percentualOutro: numeroSeguro(i.percentualOutro) ?? ant?.percentualOutro ?? null,
					opcional: typeof i.opcional === "boolean" ? i.opcional : (ant?.opcional ?? false),
				};
			});
		const creditos: CreditoAcordo[] = (Array.isArray(b.creditos) ? b.creditos : [])
			.filter((c: any) => c && /^\d{1,2}\/\d{1,2}(\/\d{2,4})?$/.test(String(c.data || "").trim()))
			.map((c: any) => ({ data: String(c.data).trim(), valor: numeroSeguro(c.valor) || 0, descricao: c.descricao ? String(c.descricao) : undefined }))
			.filter((c: CreditoAcordo) => c.valor > 0);
		const cronograma: PagamentoAcordo[] = (Array.isArray(b.cronograma) ? b.cronograma : [])
			.filter((p: any) => p && /^\d{1,2}\/\d{1,2}(\/\d{2,4})?$/.test(String(p.data || "").trim()))
			.map((p: any) => ({
				data: String(p.data).trim(),
				valor: numeroSeguro(p.valor) || 0,
				observacao: p.observacao ? String(p.observacao) : undefined,
				pago: Boolean(p.pago),
			}))
			.filter((p: PagamentoAcordo) => p.valor > 0);

		const modo = b.modo === "ACORDO" || b.modo === "DIVISAO" ? b.modo : anterior.modo;
		let r: Rascunho = {
			...anterior,
			modo: modo || (cronograma.length ? "ACORDO" : itensIa.length ? "DIVISAO" : null),
			itens: itensIa.length ? itensIa : anterior.itens,
			cronograma: cronograma.length ? cronograma : anterior.cronograma,
			creditos: creditos.length ? creditos : anterior.creditos || [],
			quemPagou: b.quemPagou === "EU" || b.quemPagou === "OUTRO" ? b.quemPagou : anterior.quemPagou,
			jaNoExtrato: typeof b.jaNoExtrato === "boolean" ? b.jaNoExtrato : anterior.jaNoExtrato,
			diaVencimento: (() => {
				const d = numeroSeguro(b.diaVencimento);
				return d && d >= 1 && d <= 31 ? Math.round(d) : anterior.diaVencimento;
			})(),
			dataPrimeiroVencimento: anterior.dataPrimeiroVencimento,
			tipoRelacao: b.tipoRelacao === "DEVO_PARA_ELE" || b.tipoRelacao === "ELE_ME_DEVE" ? b.tipoRelacao : anterior.tipoRelacao,
		};
		if (r.quemPagou === "OUTRO") r = { ...r, jaNoExtrato: false, opcionaisDecididos: true };
		if (itensIa.some((i) => i.opcional)) r = { ...r, opcionaisDecididos: true };
		// "paguei no pix / débito / à vista": sem fatura, vence na data da compra
		if (b.formaPagamento === "PIX") {
			r = { ...aplicarEmTodos(r, "parcelas", 1, false), formaPagamento: "PIX", diaVencimento: null, dataPrimeiroVencimento: null, faturaFechada: false };
		} else if (b.formaPagamento === "CARTAO") {
			r = { ...r, formaPagamento: "CARTAO", extratoTxId: null };
		}

		const g = typeof b.grupoNome === "string" ? encontrarGrupo(`grupo ${b.grupoNome}`) : null;
		if (g && g.id !== r.grupoId) r = definirGrupo(r, g, b.pessoaNome || "");
		const nome = typeof b.pessoaNome === "string" ? b.pessoaNome.trim() : "";
		if (nome && semAcento(nome) !== semAcento(r.pessoaNome || "")) r = definirPessoa(r, nome);
		return r;
	};

	const perguntarIa = async (texto: string, r: Rascunho): Promise<{ rascunho: Rascunho; comentario?: string } | null> => {
		const historico = mensagens
			.slice(-8)
			.map((m) => `${m.autor === "user" ? "Usuário" : "Assistente"}: ${m.texto}`)
			.join("\n");
		const { contatoId: _c, membroId: _m, grupoId: _g, ...visivel } = r;
		const prompt = `Você ajuda a registrar divisões de despesas entre o usuário e OUTRA pessoa, em português do Brasil.
Hoje é ${dataBR(hojeISO())} (em AAAA-MM-DD: ${hojeISO()}).
Contatos do usuário: ${contatos.map((c) => c.nome).join("; ") || "nenhum"}
Grupos: ${grupos.map((g) => `${g.nome} (membros: ${(g.membros || []).map((m) => m.nome).join(", ")})`).join("; ") || "nenhum"}
Grupo atual: ${grupoAtual?.nome || "nenhum"}

Rascunho atual (JSON):
${JSON.stringify({ ...visivel, grupoNome: grupoAtual?.nome || null })}

Última pergunta feita ao usuário: "${montarPergunta(pergunta, r).texto.replace(/\*\*/g, "").slice(0, 300)}"

Conversa recente:
${historico}

Nova mensagem do usuário:
"""
${texto}
"""

Atualize o rascunho com as informações da nova mensagem e responda SOMENTE um JSON:
{ "rascunho": { "modo", "pessoaNome", "grupoNome", "quemPagou", "jaNoExtrato", "formaPagamento", "diaVencimento", "tipoRelacao", "itens": [...], "cronograma": [...], "creditos": [...] }, "comentario": string ou null }

Regras:
- Mantenha tudo o que já está preenchido, a não ser que o usuário peça para mudar. NUNCA invente valores: use null quando não souber.
- "modo": "DIVISAO" quando o usuário lista compras/gastos para dividir; "ACORDO" quando cola um acordo/cronograma de pagamentos com datas e valores.
- "itens" (DIVISAO), um por compra: { "descricao", "valorTotal" (valor TOTAL da compra, número), "dataCompra" ("AAAA-MM-DD"; se disser "todas"/"tudo", aplique a todos os itens; sem ano, use ${new Date().getFullYear()}), "parcelas" (número de parcelas SE o usuário especificou explicitamente, ex: 1 para à vista, 6 para 6x. NUNCA assuma 1 nem à vista se o usuário não disse: se ele NÃO mencionou se foi à vista ou parcelado, RETORNE null para o assistente perguntar!), "divisao" ("IGUAL" = meio a meio, "VALOR" ou "PERCENTUAL"), "valorOutro" (quanto fica para a outra pessoa, quando VALOR), "percentualOutro" (quando PERCENTUAL), "opcional" (true quando o item estiver marcado como "(Opcional)" ou o usuário disser que a pessoa pode recusar) }.
- "diaVencimento": dia do mês em que vencem as parcelas, se o usuário disser (ex.: "vence todo dia 29" ou "vencimento dia 29/11/2026" → 29); senão null.
- Se o usuário remover um item, não o devolva. Se adicionar, inclua.
- "pessoaNome": nome da OUTRA pessoa (nunca o próprio usuário). "grupoNome": se citar um grupo.
- "quemPagou": "EU" se o usuário pagou, "OUTRO" se a outra pessoa pagou.
- "jaNoExtrato": true se a compra já está/vai estar no extrato ou fatura do usuário.
- Pix, débito, dinheiro ou transferência é sempre à vista: "parcelas" 1.
- "valorOutro" é o CONSUMO da outra pessoa na compra (não quem pagou). Exemplos:
  * "eu devo a ela o valor total" / "é tudo meu" / "ela pagou e é só meu" → "quemPagou": "OUTRO", "divisao": "VALOR", "valorOutro": 0.
  * "ela me deve tudo" / "é tudo dela" (e o usuário pagou) → "quemPagou": "EU", "divisao": "VALOR", "valorOutro": valorTotal.
  * "eu devo 50 pra ela" → "quemPagou": "OUTRO", "divisao": "VALOR", "valorOutro": valorTotal − 50.
  * "ela me deve 50" → "quemPagou": "EU", "divisao": "VALOR", "valorOutro": 50.
- "formaPagamento": "PIX" se o usuário pagou à vista por Pix, débito, dinheiro ou transferência (não tem fatura nem parcelas); "CARTAO" se foi no cartão de crédito; null se não disse.
- ACORDO: "cronograma": [{ "data": "DD/MM" ou "DD/MM/AAAA", "valor", "observacao", "pago" }], "tipoRelacao": "DEVO_PARA_ELE" ou "ELE_ME_DEVE".
  * Cada item do cronograma é UMA parcela com o seu valor CHEIO (ex.: celular R$ 333,50 + seguro R$ 48,45 = R$ 381,95). Não junte empréstimos ou adiantamentos no valor da parcela.
  * "creditos": [{ "data", "valor", "descricao" }] = dinheiro que já foi EMPRESTADO, ADIANTADO ou transferido a mais e que vai ABATER das próximas parcelas.
    Ex.: "emprestei R$ 200 para ele dia 03/11, que desconta da próxima parcela" -> creditos [{ "data": "03/11", "valor": 200, "descricao": "Empréstimo" }].
    O crédito é sempre no sentido contrário da dívida: se o usuário deve as parcelas, o crédito é algo que ele adiantou/emprestou.
- "comentario": no máximo 1 frase curta, só se o usuário perguntou algo; senão null.`;

		try {
			const resposta: any = await Promise.race([
				aiService.gerarJson<any>("acordo", [prompt]),
				new Promise((_, rej) => setTimeout(() => rej(new Error("tempo esgotado")), 60_000)),
			]);
			const bruto = resposta?.rascunho ?? resposta;
			return { rascunho: normalizarDaIa(bruto, r), comentario: typeof resposta?.comentario === "string" ? resposta.comentario : undefined };
		} catch (e) {
			console.warn("[Assistente de divisão] IA indisponível:", e);
			return null;
		}
	};

	/**
	 * Sem IA: entende listas como "Mercado 120,50", "Supermercado 561,38 no pix dia 05/12",
	 * "Tênis 450 em 3x no cartão, ela me paga tudo" ou "Descrição" + "R$ 18,90 (Opcional)"
	 * na linha de baixo. De cada linha sai a descrição limpa (sem "no pix", "dia 05/12",
	 * "meio a meio"...) e o que der para entender: data, parcelas e divisão.
	 * Linhas longas sem "R$" são tratadas como instrução, não item.
	 */
	const itensLocais = (texto: string): ItemDivisao[] => {
		const itens: ItemDivisao[] = [];
		let descricaoPendente = "";
		const nomesConhecidos = [
			...contatos.map((c) => c.nome),
			...(grupoAtual?.membros || []).map((m) => m.nome),
			rascunho.pessoaNome || "",
		]
			.map((n) => semAcento(String(n || "")).split(/\s+/)[0])
			.filter((n) => n && n.length >= 3);
		const escapar = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const nomeRe = nomesConhecidos.length ? `(?:ela|ele|${nomesConhecidos.map(escapar).join("|")})` : "(?:ela|ele)";
		const linhas = texto
			.split(/\n|;/)
			.map((x) => x.trim())
			.filter(Boolean);
		// Linha só com o valor ("R$38,25", "38,25 (Opcional)")
		const soValor = (x: string) => /^\s*(?:r\$\s*)?\d[\d.,]*\s*(?:\(?\s*opcional\s*\)?)?\s*$/i.test(x);
		for (let k = 0; k < linhas.length; k++) {
			const l = linhas[k];
			const f = semAcento(l);
			const temReal = /r\$/i.test(l);
			const opcional = /\(?\s*opcional\s*\)?/i.test(l);
			const semDatasEParcelas = f
				.replace(/\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/g, " ")
				.replace(/\b\d{1,3}\s*(?:x|vezes|parcelas?|%)/g, " ")
				.replace(/\bdia\s+\d{1,2}\b/g, " ")
				// Medidas não são preço: "2 Metros", "28mm", "500ml", "1kg", "55 polegadas", "128gb"
				.replace(
					/\b\d+(?:[.,]\d+)?\s*(?:mm|cm|m|mt|mts|metros?|km|kg|g|gr|gramas?|ml|l|lt|litros?|un|und|unid\w*|pc|pcs|pecas?|polegadas?|pol|gb|tb|mb|w|v|mah|hz|lugares|portas?|camadas?|folhas?|rolos?)\b/g,
					" ",
				);
			const palavras = l.split(/\s+/).length;
			// Sem "R$" e com a linha de baixo trazendo só o valor: esta linha é a descrição
			const proximaEhValor = !temReal && k + 1 < linhas.length && soValor(linhas[k + 1]) && !soValor(l);
			const ehLinhaDeValor = !proximaEhValor && (temReal || (/\d/.test(semDatasEParcelas) && palavras <= 16));
			if (!ehLinhaDeValor) {
				descricaoPendente = l;
				continue;
			}

			// Valor: o que vem depois de "R$", ou o primeiro número que não é data, parcela ou %
			const v = temReal ? lerValor(l.replace(/^.*?(?=r\$)/i, "")) : lerValor(semDatasEParcelas);

			// Descrição: tira do texto original tudo o que já foi entendido
			const lixo: RegExp[] = [
				/\(?\s*opcional\s*\)?/g,
				/r\$\s*\d[\d.,]*/g,
				/\b(?:no|na|em|dia|de)?\s*\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/g,
				/\b(?:foi\s+)?(?:parcelad[oa]\s+)?(?:em\s+)?\d{1,2}\s*(?:x|vezes|parcelas?)\b/g,
				/\b(?:eu\s+)?paguei\b/g,
				/\b(?:no|na|via|pelo|pela|por|com|em)?\s*(?:pix|debito|dinheiro|especie|transferencia|ted)\b/g,
				/\b(?:no|na|pelo|com\s+o)?\s*cartao(?:\s+de\s+credito)?\b/g,
				/\b(?:foi\s+)?a\s+vista\b/g,
				/\b(?:dividir|dividido|divide|divido|rachar|rachado)(?:\s+(?:meio a meio|igual(?:mente)?|no meio|entre\s+(?:nos|todos|a gente)))?\b/g,
				/\bcada\s+um\s+paga\s+(?:a\s+)?metade\b/g,
				/\bmeio a meio\b|\bmetade\b|\bigualmente\b|\bigual\b/g,
				PRAZO_RE_G,
				/\beu\s+(?:que\s+)?(?:devo|to devendo|estou devendo)(?:\s+(?:a|pra|para))?(?:\s+(?:ela|ele))?(?:\s+o)?(?:\s+valor)?(?:\s+(?:total|tudo|todo|inteiro))?(?:\s+disso)?\b/g,
				/\b(?:e|eh|foi)\s+(?:tudo\s+|so\s+)?(?:meu|minha|dela|dele)\b|\btudo\s+(?:meu|dela|dele)\b/g,
				/\bme\s+deve\s+(?:tudo|o\s+total|o\s+valor\s+total)\b/g,
				new RegExp(String.raw`\b${nomeRe}\s+(?=(?:me\s+)?(?:paga|pagar|pague|devolve)\s+ate\b)`, "g"),
				new RegExp(String.raw`\b${nomeRe}\s+me\s+paga\s+(?:tudo|o\s+total|tudo\s+sozinh[oa])\b`, "g"),
				new RegExp(String.raw`\b(?:eu|${nomeRe})\s+pag[ao]\s+\d{1,3}\s*%`, "g"),
				new RegExp(String.raw`\b(?:(?:a|o|quem)\s+)?${nomeRe}\s+(?:que\s+)?pagou\b|\bquem\s+pagou\s+foi\s+(?:a\s+|o\s+)?${nomeRe}\b`, "g"),
				new RegExp(String.raw`\bcom\s+(?:a\s+|o\s+)?${nomeRe}\b`, "g"),
				/\b(?:hoje|ontem)\b/g,
			];
			// Corta os trechos no texto original (semAcento mantém o tamanho quando o texto já vem composto)
			const corte = l.normalize("NFC");
			const fc = corte.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
			const marcas =fc.length === corte.length ? fc : null;
			let descricao = corte;
			if (marcas) {
				const remover: Array<[number, number]> = [];
				for (const re of lixo) for (const m of marcas.matchAll(re)) if (m[0].trim()) remover.push([m.index!, m.index! + m[0].length]);
				// Valor sem "R$": o primeiro número com cara de dinheiro
				if (!temReal && v) {
					const numeros = [...marcas.matchAll(/(?<![\d/.,])\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?(?![\d/x%]|\s*(?:x|vezes|parcelas?|%))|(?<![\d/.,])\d+(?:[.,]\d{1,2})?(?![\d/x%]|\s*(?:x|vezes|parcelas?|%))/g)];
					const alvo = numeros.find((m) => Math.abs((lerValor(m[0]) || 0) - v) < 0.001);
					if (alvo) remover.push([alvo.index!, alvo.index! + alvo[0].length]);
				}
				const chars = corte.split("");
				for (const [a, b] of remover) for (let k = a; k < b; k++) chars[k] = "\u0000";
				descricao = chars.join("").replace(/\u0000+/g, " ");
			} else {
				descricao = corte.replace(/r\$\s*\d[\d.,]*/gi, " ").replace(/\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/g, " ");
			}
			descricao = descricao
				.replace(/\s+/g, " ")
				.replace(/(\s*[,;:—–-]\s*)+/g, ", ")
				.replace(/\b(?:dia|no|na|em|de|e|foi|com|pra|para)\s*(?=,|$)/gi, "")
				.replace(/^[\s,;:—–-]+|[\s,;:—–-]+$/g, "")
				.replace(/(?:,\s*)+$/g, "")
				.trim();
			// Depois de tirar "dia" do fim, pode sobrar outra palavra solta
			descricao = descricao.replace(/\s+\b(?:dia|no|na|em|de|e|foi|com)\b\s*$/i, "").replace(/[\s,]+$/, "").trim();
			if (!descricao || !/[a-zà-ÿ]/i.test(descricao)) descricao = descricaoPendente;
			descricaoPendente = "";
			if (!v || !descricao) continue;

			// O que a linha já diz sobre a compra
			let parcelas: number | null = null;
			const ehDimensao = /\d+\s*x\s*\d+/.test(f);
			const nParc = !ehDimensao ? f.match(/\b(\d{1,2})\s*(?:x|vezes|parcelas)\b/) : null;
			if (nParc && Number(nParc[1]) >= 1 && Number(nParc[1]) <= 48) parcelas = Number(nParc[1]);
			else if (/\b(pix|debito|dinheiro|especie|transferencia|ted)\b|\ba\s+vista\b|\bavista\b/.test(f)) parcelas = 1;

			let divisao: Divisao | null = null;
			let valorOutro: number | null = null;
			let percentualOutro: number | null = null;
			const euPago = f.match(/\beu\s+pago\s+(\d{1,3})\s*%/);
			const outroPaga = f.match(new RegExp(String.raw`\b${nomeRe}\s+paga\s+(\d{1,3})\s*%`));
			if (new RegExp(String.raw`\b${nomeRe}\s+me\s+paga\s+(?:tudo|o\s+total)`).test(f)) {
				divisao = "VALOR";
				valorOutro = v;
			} else if (euPago && Number(euPago[1]) <= 100) {
				divisao = "PERCENTUAL";
				percentualOutro = 100 - Number(euPago[1]);
			} else if (outroPaga && Number(outroPaga[1]) <= 100) {
				divisao = "PERCENTUAL";
				percentualOutro = Number(outroPaga[1]);
			} else if (/meio a meio|metade|igual|\bdividir\b|\brachar\b|50\s*%/.test(f)) divisao = "IGUAL";

			itens.push({
				id: novoId(),
				descricao: descricao.length > 90 ? `${descricao.slice(0, 87).trim()}...` : descricao,
				valorTotal: v,
				// A data do prazo ("me paga até 20/12") não é a data da compra
				dataCompra: lerData(semAcento(l).replace(PRAZO_RE_G, " ")),
				parcelas,
				divisao,
				valorOutro,
				percentualOutro,
				opcional,
			});
		}
		return itens;
	};

	/** Sem IA: "coloca tudo com a data de hoje, divido entre eu e Fulana, 6x, vence todo dia 29". */
	const instrucoesGerais = (texto: string, r: Rascunho): Rascunho => {
		const t = semAcento(texto);
		let x = r;
		if (/\bhoje\b/.test(t)) x = aplicarEmTodos(x, "dataCompra", hojeISO());
		else if (/\bontem\b/.test(t)) x = aplicarEmTodos(x, "dataCompra", ontemISO());
		const ehFracao = /\d+\s*\/\s*\d+\s*x|x\s*\d+\s*\/\s*\d+|\d+\s*x\s*\d+/i.test(t);
		const n = !ehFracao ? (t.match(/\b(?:parcelad[oa]\s+(?:em|de)\s+|em\s+)(\d{1,2})\s*(?:x|vezes)\b/) || t.match(/\b(\d{1,2})\s*(?:vezes|parcelas)\b/)) : null;
		if (n && Number(n[1]) >= 1 && Number(n[1]) <= 48) x = aplicarEmTodos(x, "parcelas", Number(n[1]));
		else if (/\ba vista\b/.test(t)) x = aplicarEmTodos(x, "parcelas", 1);
		const venc = t.match(/vence\w*\s+(?:todo\s+)?(?:o\s+)?dia\s+(\d{1,2})/);
		if (venc && Number(venc[1]) <= 31) x = { ...x, diaVencimento: Number(venc[1]) };
		if (/meio a meio|metade|divid\w*\s+entre\s+(?:eu|mim)/.test(t)) x = aplicarEmTodos(x, "divisao", "IGUAL");
		if (/\b(eu paguei|paguei)\b/.test(t)) x = { ...x, quemPagou: "EU" };
		else if (/\b(?!quem\b|eu\b)[a-z]{3,}\s+(?:que\s+)?pagou\b|\b(ela|ele)\s+pagou\b|\bquem\s+pagou\s+foi\s+(?!eu\b)/.test(t)) x = { ...x, quemPagou: "OUTRO", jaNoExtrato: false, opcionaisDecididos: true };
		// Forma de pagamento: Pix/débito/dinheiro = à vista sem fatura; cartão = fatura
		const pix = /\b(pix|debito|dinheiro|especie|transferencia|ted)\b/.test(t);
		const cartao = /\bcartao\b|\bcredito\b/.test(t);
		if (pix && !cartao) {
			x = { ...aplicarEmTodos(x, "parcelas", 1), formaPagamento: "PIX", diaVencimento: null, dataPrimeiroVencimento: null, faturaFechada: false };
		} else if (cartao && !pix) x = { ...x, formaPagamento: "CARTAO" };
		// Pagou no Pix ou no cartão: quem pagou foi você, a não ser que diga o contrário
		if ((pix || cartao) && !x.quemPagou) x = { ...x, quemPagou: "EU" };
		// "ela me paga até dia 20" / "até 20/12": prazo da parte dela (compra à vista)
		const prazo = lerPrazo(texto, x.itens[0]?.dataCompra || hojeISO());
		if (prazo) x = { ...x, prazoPix: prazo };
		if (/\b(dividir|rachar)\b(?!\s+em\s+\d)|\bigualmente\b|cada um paga/.test(t)) x = aplicarEmTodos(x, "divisao", "IGUAL");
		if (!x.pessoaNome) {
			const g = encontrarGrupo(texto);
			if (g) x = definirGrupo(x, g, texto);
			else {
				const c = encontrarContato(texto);
				if (c) x = { ...x, contatoId: c.id, pessoaNome: c.nome };
				else {
					const m = texto.match(/entre\s+(?:eu|mim)\s+e\s+(?:a\s+|o\s+)?([A-ZÀ-Ý][\wÀ-ÿ]+(?:\s+(?:de|da|do|dos|das|e)?\s*[A-ZÀ-Ý][\wÀ-ÿ]+)*)/);
					if (m) x = { ...x, pessoaNome: m[1].trim() };
				}
			}
		}
		if (x.itens.some((i) => i.opcional)) x = { ...x, opcionaisDecididos: true };
		return x;
	};

	/* ------------------------------- fluxo ------------------------------- */

	const reiniciar = () => {
		let r = rascunhoVazio();
		if (grupoInicial) r = definirGrupo(r, grupoInicial);
		setRascunho(r);
		setPergunta("itens");
		setMarcados(new Set());
		const contexto = grupoInicial
			? `Vamos lançar no grupo **${grupoInicial.nome}**${r.pessoaNome ? ` (com ${r.pessoaNome})` : ""}. `
			: "";
		setMensagens([
			{
				id: novoId(),
				autor: "ai",
				hora: agora(),
				texto: `Olá! Sou seu assistente de divisão de contas. ${contexto}Vou te perguntando o que faltar e, no fim, mostro um resumo para você confirmar antes de lançar.\n\n${montarPergunta("itens", r).texto}`,
			},
		]);
	};

	useEffect(() => {
		if (isOpen) reiniciar();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isOpen]);

	useEffect(() => {
		if (isOpen) setTimeout(() => fimRef.current?.scrollIntoView({ behavior: "smooth" }), 80);
	}, [isOpen, mensagens, pensando]);

	if (!isOpen) return null;

	const ultimaAi = [...mensagens].reverse().find((m) => m.autor === "ai");

	const usarChip = (chip: Chip) => {
		if (pensando || salvando) return;
		setMensagens((prev) => [...prev, { id: novoId(), autor: "user", texto: chip.rotulo, hora: agora() }]);
		const resultado = chip.aplicar(rascunho);
		if (resultado === "MARCAR_OPCIONAIS") {
			setMarcados(new Set(rascunho.itens.filter((i) => i.opcional).map((i) => i.id)));
			enviarAi(`Marque os itens que ${primeiroNome} poderá recusar:`, { widget: "opcionais" });
			return;
		}
		avancar(resultado);
	};

	const salvarOpcionais = () => {
		const r = { ...rascunho, opcionaisDecididos: true, itens: rascunho.itens.map((i) => ({ ...i, opcional: marcados.has(i.id) })) };
		const qtd = marcados.size;
		setMensagens((prev) => [...prev, { id: novoId(), autor: "user", texto: qtd ? `${qtd} item(ns) opcional(is)` : "Nenhum opcional", hora: agora() }]);
		avancar(r);
	};

	/**
	 * Entende comandos diretos de ajuste em qualquer momento da conversa:
	 * "o vencimento é dia 29/11/2026", "vence dia 29", "em 6x", "à vista", etc.
	 */
	const interpretarAjusteQualquerMomento = (texto: string, r: Rascunho): Rascunho | null => {
		// Se não há itens ainda, o usuário está inserindo as compras, nunca é um comando de ajuste
		if (r.itens.length === 0) return null;

		// Se o texto parece uma nova lista de itens com R$, não é comando de ajuste
		if (/r\$\s*\d/i.test(texto) || itensLocais(texto).length > 0) return null;

		const t = semAcento(texto);
		let alterou = false;
		let x = { ...r };

		// 1. Parcelas: "em 6x", "6x", "6 vezes", "6 parcelas", "parcelar em 6", "a vista", "1x"
		// Ignora frações como 1/2 x 1/4 ou dimensões como 55x35cm
		const ehFracaoOuDimensao = /\d+\s*\/\s*\d+\s*x|x\s*\d+\s*\/\s*\d+|\d+\s*x\s*\d+/i.test(t);
		if (!ehFracaoOuDimensao) {
			const mParc =
				t.match(/\b(?:parcelad[oa]\s+(?:em|de)\s+|parcelar\s+(?:em\s+)?|dividir\s+em\s+|em\s+)(\d{1,2})\s*(?:x|vezes|parcelas?)?\b/) ||
				t.match(/^\s*(?:em\s+)?(\d{1,2})\s*x\s*$/) ||
				t.match(/\b(\d{1,2})\s*(?:vezes|parcelas)\b/);

			if (mParc && Number(mParc[1]) >= 1 && Number(mParc[1]) <= 48) {
				x = aplicarEmTodos(x, "parcelas", Number(mParc[1]), false);
				alterou = true;
			} else if (/\b(a vista|avista|vista|1x)\b/.test(t) && !/\d+\s*x/.test(t)) {
				x = aplicarEmTodos(x, "parcelas", 1, false);
				alterou = true;
			}
		}

		// 2. Vencimento: "o vencimento e dia 29/11/2026", "vencimento dia 29", "vence dia 29", "vence em 29/11"
		const dataCompleta = lerData(texto);
		const mVenc =
			t.match(/\b(?:vencimento|vence\w*|vencer|pagar\s+dia|dia\s+do\s+vencimento)\s+(?:e\s+)?(?:no\s+dia\s+|o\s+dia\s+|dia\s+|em\s+)?(\d{1,2})(?:[/.-](\d{1,2}))?/) ||
			t.match(/\bdia\s+(\d{1,2})\s+(?:de\s+)?(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)/) ||
			(/^\s*(?:dia\s+)?(\d{1,2})\s*$/.test(t) ? t.match(/(\d{1,2})/) : null);

		if (dataCompleta && /\b(venc\w*|vence\w*)\b/.test(t)) {
			const dia = Number(dataCompleta.slice(8, 10));
			x.diaVencimento = dia;
			x.dataPrimeiroVencimento = dataCompleta;
			alterou = true;
		} else if (mVenc) {
			const dia = Number(mVenc[1]);
			if (dia >= 1 && dia <= 31) {
				x.diaVencimento = dia;
				if (dataCompleta) {
					x.dataPrimeiroVencimento = dataCompleta;
				}
				alterou = true;
			}
		}

		// 3. Divisão: "meio a meio", "50%"
		if (/meio a meio|metade|50 ?%|igual/.test(t)) {
			x = aplicarEmTodos(x, "divisao", "IGUAL", false);
			alterou = true;
		}

		// 4. Quem pagou
		if (/\b(eu paguei|paguei)\b/.test(t)) {
			x.quemPagou = "EU";
			alterou = true;
		}

		return alterou ? x : null;
	};

	/**
	 * Frases sobre quem deve para quem, em qualquer momento da conversa:
	 *  - "eu devo a ela o valor total" / "é tudo meu" / "ela que pagou, é só meu" → ela pagou e você deve tudo
	 *  - "eu devo 50 pra ela" → ela pagou e você deve 50
	 *  - "ela me deve tudo" / "é tudo dela" / "ela paga tudo" → você pagou e ela deve tudo
	 *  - "ela me deve 50" → você pagou e ela deve 50
	 * Vale para as compras ainda sem divisão definida (ou todas, se já estiverem definidas).
	 */
	const quemDeveLocal = (texto: string, r: Rascunho, ignorarNumero = false): { rascunho: Rascunho; aviso: string } | null => {
		if (r.modo !== "DIVISAO" || r.itens.length === 0) return null;
		const t = semAcento(texto);
		const pn = semAcento(r.pessoaNome || "").split(/\s+/)[0];
		const outro = `(?:ela|ele${pn.length >= 3 ? `|${pn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` : ""})`;
		const euDevo =
			/\beu\s+(?:que\s+)?(?:devo|to devendo|estou devendo|fico devendo)\b|\b(?:tenho|preciso)\s+(?:que\s+|de\s+)?(?:pagar|devolver)\b|\bdevo\s+(?:a|pra|para)\s/.test(t) ||
			new RegExp(String.raw`\b${outro}\s+(?:que\s+)?pagou\b`).test(t);
		const eleDeve =
			/\bme\s+deve\b/.test(t) || new RegExp(String.raw`\b${outro}\s+(?:que\s+)?(?:deve|me\s+paga|paga|vai\s+(?:me\s+)?pagar|tem\s+que\s+(?:me\s+)?pagar|me\s+devolve)\b`).test(t);
		const tudoMeu = /\b(?:e|eh|foi)\s+(?:tudo\s+|so\s+)?(?:meu|minha|pra\s+mim)\b|\btudo\s+meu\b|\bso\s+meu\b|\bso\s+pra\s+mim\b/.test(t);
		const tudoDele = new RegExp(String.raw`\b(?:e|eh|foi)\s+(?:tudo\s+|so\s+)?(?:dela|dele|pra\s+${outro})\b|\btudo\s+(?:dela|dele)\b`).test(t);
		const ehTudo = /\b(tudo|total|todo\s+o\s+valor|valor\s+(?:todo|total|inteiro|cheio)|inteiro|integral|100\s*%)\b/.test(t);
		const numero = ignorarNumero ? null : lerValor(t.replace(/\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/g, " ").replace(/\d+\s*%/g, " "));

		let sentido: "EU_DEVO" | "ELE_DEVE" | null = null;
		if (tudoMeu || (euDevo && !eleDeve)) sentido = "EU_DEVO";
		else if (tudoDele || (eleDeve && !euDevo)) sentido = "ELE_DEVE";
		if (!sentido) return null;
		// Porcentagem ("ela paga 30%") e "meio a meio" ficam com os outros leitores
		if (/\d\s*%|meio a meio|metade/.test(t) && !/100\s*%/.test(t)) return null;
		const tudo = ehTudo || tudoMeu || tudoDele;
		// "eu devo ela" / "ela que pagou" sem valor e sem "tudo": só diz quem pagou
		const soQuemPagou = !tudo && !numero;

		const alvos = r.itens.filter((i) => !i.divisao || (i.divisao === "VALOR" && i.valorOutro === null) || (i.divisao === "PERCENTUAL" && i.percentualOutro === null));
		const ids = new Set((alvos.length ? alvos : r.itens).map((i) => i.id));
		const nome = r.pessoaNome?.split(" ")[0] || "a outra pessoa";
		let itens = r.itens;
		if (!soQuemPagou) {
			itens = r.itens.map((i) => {
				if (!ids.has(i.id)) return i;
				const total = i.valorTotal || 0;
				// valorOutro = consumo da outra pessoa
				const valorOutro =
					sentido === "EU_DEVO" ? (tudo ? 0 : Math.max(0, centavos(total - (numero || 0)))) : tudo ? total : Math.min(total, numero || 0);
				return { ...i, divisao: "VALOR" as Divisao, valorOutro, percentualOutro: null };
			});
		}
		const novo: Rascunho =
			sentido === "EU_DEVO"
				? { ...r, itens, quemPagou: "OUTRO", jaNoExtrato: false, opcionaisDecididos: true }
				: { ...r, itens, quemPagou: "EU" };
		const valorDevido = itens.filter((i) => ids.has(i.id)).reduce((s, i) => s + (sentido === "EU_DEVO" ? (i.valorTotal || 0) - (i.valorOutro || 0) : i.valorOutro || 0), 0);
		const aviso = soQuemPagou
			? sentido === "EU_DEVO"
				? `Certo: ${nome} pagou.`
				: "Certo: você pagou."
			: sentido === "EU_DEVO"
				? `Certo: ${nome} pagou e você deve ${moeda(valorDevido)} para ela.`
				: `Certo: você pagou e ${nome} te deve ${moeda(valorDevido)}.`;
		return { rascunho: novo, aviso };
	};

	/** "Entendi: Concerto banheiro — R$ 420,00 · 05/12 · Pix · meio a meio." */
	const resumoEntendido = (r: Rascunho) => {
		const linhas = r.itens.map((i) => {
			const partes = [`${i.descricao} — ${moeda(i.valorTotal || 0)}`];
			if (i.dataCompra) partes.push(dataBR(i.dataCompra).slice(0, 5));
			if (i.parcelas === 1) partes.push(r.formaPagamento === "PIX" ? "Pix (à vista)" : "à vista");
			else if (i.parcelas) partes.push(`${i.parcelas}x`);
			if (i.divisao === "IGUAL") partes.push("meio a meio");
			else if (i.divisao === "VALOR" && i.valorOutro !== null) partes.push(`${i.valorOutro >= (i.valorTotal || 0) ? "a outra pessoa paga tudo" : `${moeda(i.valorOutro)} para a outra pessoa`}`);
			else if (i.divisao === "PERCENTUAL" && i.percentualOutro !== null) partes.push(`${i.percentualOutro}% para a outra pessoa`);
			return `• ${partes.join(" · ")}`;
		});
		const quem = r.quemPagou === "EU" ? "\nQuem pagou: você." : r.quemPagou === "OUTRO" ? `\nQuem pagou: ${r.pessoaNome?.split(" ")[0] || "a outra pessoa"}.` : "";
		const prazo = r.formaPagamento === "PIX" && r.prazoPix ? `\nPrazo para pagar: ${dataBR(r.prazoPix)}.` : "";
		const obs = r.nota?.trim() ? `\nObservação: “${r.nota.trim()}”.` : "";
		return `Entendi:\n${linhas.join("\n")}${quem}${prazo}${obs}`;
	};

	const enviar = async () => {
		const digitado = input.trim();
		if (!digitado || pensando || salvando) return;
		setMensagens((prev) => [...prev, { id: novoId(), autor: "user", texto: digitado, hora: agora() }]);
		setInput("");

		// "obs: ela paga quando receber" / "observação - ...": vira a observação do lançamento
		const mObs = digitado.match(/(?:^|[\s,;.])(?:obs\.?|observa[cç](?:[aã]o|oes|ões))\s*[:\-–—]\s*([\s\S]+)$/i);
		const texto = mObs ? digitado.slice(0, mObs.index).replace(/[\s,;.]+$/, "").trim() : digitado;
		// Daqui em diante, o rascunho já leva a observação
		const rascunho = mObs ? { ...rascunhoAtual, nota: mObs[1].trim().slice(0, 500) } : rascunhoAtual;
		if (mObs && !texto) {
			avancar(rascunho, `Anotei a observação: “${rascunho.nota}”.`);
			return;
		}

		// Se está na etapa de itens ou ainda não tem itens, e o texto tem itens com valores: extrai direto localmente!
		if (pergunta === "itens" || rascunho.itens.length === 0) {
			const itens = itensLocais(texto);
			if (itens.length > 0) {
				let novo = instrucoesGerais(texto, { ...rascunho, modo: "DIVISAO", itens });
				// "Lavagem 141,58, a Julia pagou, eu devo tudo": o número da frase é o preço, não o que se deve
				const qd = quemDeveLocal(texto, novo, true);
				if (qd) novo = qd.rascunho;
				avancar(novo, resumoEntendido(novo));
				return;
			}
		}

		// 0) Quem deve para quem: "eu devo a ela o valor total", "é tudo meu", "ela me deve 50"...
		const quemDeve = quemDeveLocal(texto, rascunho);
		if (quemDeve) {
			avancar(quemDeve.rascunho, quemDeve.aviso);
			return;
		}

		// 1) Ajuste geral em qualquer momento (ex.: "em 6x", "vencimento dia 29/11/2026")
		const ajusteGeral = interpretarAjusteQualquerMomento(texto, rascunho);
		if (ajusteGeral) {
			const avisos: string[] = [];
			if (ajusteGeral.diaVencimento !== rascunho.diaVencimento || ajusteGeral.dataPrimeiroVencimento !== rascunho.dataPrimeiroVencimento) {
				avisos.push(`vencimento dia ${ajusteGeral.diaVencimento}`);
			}
			const parcNovo = ajusteGeral.itens[0]?.parcelas;
			const parcAntigo = rascunho.itens[0]?.parcelas;
			if (parcNovo !== parcAntigo && parcNovo) {
				avisos.push(`parcelado em ${parcNovo === 1 ? "à vista" : `${parcNovo}x`}`);
			}
			const prefixo = avisos.length ? `Atualizei o resumo: ${avisos.join(", ")}.` : "Atualizei o resumo.";
			avancar(ajusteGeral, prefixo);
			return;
		}

		// 2) Resposta simples à pergunta pendente: resolve sem IA
		const local = ajustesPorItem(texto, rascunho) || interpretarLocal(pergunta, texto, rascunho);
		if (local) {
			avancar(local, pergunta === "confirmar" ? "Atualizei o resumo." : "");
			return;
		}

		// 2) Texto livre: IA atualiza o rascunho
		setPensando(true);
		try {
			const ia = await perguntarIa(texto, rascunho);
			if (ia) {
				const mudou = JSON.stringify(ia.rascunho) !== JSON.stringify(rascunho);
				avancar(ia.rascunho, ia.comentario || (mudou ? "" : "Não consegui tirar nada novo dessa mensagem."));
				return;
			}
			// IA fora do ar: tenta entender a lista de itens localmente
			if (pergunta === "itens") {
				// Cronograma colado: "05/12 — R$ 379,61 — Quitação celular"
				const cronograma: PagamentoAcordo[] = texto
					.split("\n")
					.map((l) => l.replace(/[*_]/g, "").trim())
					.map((l) => l.match(/(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s*[:—–-]\s*(?:R\$\s*)?([\d.,]+)\s*(?:[—–-]\s*(.*))?$/i))
					.filter(Boolean)
					.map((m) => ({
						data: m![1],
						valor: lerValor(m![2]) || 0,
						observacao: m![3]?.trim() || undefined,
						pago: /pago|transferido/i.test(m![3] || ""),
					}))
					.filter((p) => p.valor > 0);
				if (cronograma.length >= 2) {
					// "emprestei R$ 200 dia 03/11" / "adiantei 150 em 10/11": crédito que abate as próximas parcelas
					const creditos: CreditoAcordo[] = texto
						.split("\n")
						.filter((l) => /emprest|adiant|transferi a mais|paguei adiantado/i.test(l))
						.map((l) => {
							const data = l.match(/\b(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b/)?.[1];
							const valor = lerValor(l.replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ""));
							return data && valor ? { data, valor, descricao: /adiant/i.test(l) ? "Adiantamento" : "Empréstimo" } : null;
						})
						.filter(Boolean) as CreditoAcordo[];
					avancar({ ...rascunho, modo: "ACORDO", cronograma, creditos });
					return;
				}
				const itens = itensLocais(texto);
				if (itens.length) {
					avancar(instrucoesGerais(texto, { ...rascunho, modo: "DIVISAO", itens }));
					return;
				}
			}
			avancar(rascunho, "Não consegui falar com a IA agora. Responda usando os botões ou de forma mais direta.");
		} finally {
			setPensando(false);
		}
	};

	/* ------------------------------- gravação ------------------------------- */

	const confirmar = async () => {
		const r = rascunho;
		let lancamentos = gerarLancamentos(r);
		if (!r.pessoaNome || lancamentos.length === 0) {
			toast.error("Faltam informações para lançar.");
			return;
		}
		setSalvando(true);
		try {
			let uid = userId;
			if (!uid) uid = (await supabase.auth.getUser()).data.user?.id || "";
			if (!uid) throw new Error("Sessão expirada.");

			// Aviso de repetidos: pode pular só os parecidos, lançar tudo ou voltar para revisar
			const parecidos = await procurarParecidos(uid, lancamentos).catch(() => []);
			if (parecidos.length > 0) {
				const aviso = textoAviso(parecidos);
				if (window.confirm(`${aviso}\n\nOK = lançar só os NOVOS (pular os ${parecidos.length} repetidos)\nCancelar = ver outras opções`)) {
					const repetidos = new Set(parecidos.map((p) => p.candidato));
					lancamentos = lancamentos.filter((l) => !repetidos.has(l));
					if (lancamentos.length === 0) {
						toast("Tudo já estava lançado: nada novo para gravar.");
						return;
					}
				} else if (!window.confirm("Lançar TUDO mesmo assim, inclusive os que parecem repetidos?\n\nCancelar = voltar e revisar.")) {
					return;
				}
			}

			// Contato: usa o existente ou cadastra
			let contatoId = r.contatoId;
			if (!contatoId) {
				const { data, error } = await supabase.from("contatos").insert([{ usuario_id: uid, nome: r.pessoaNome }]).select("id").single();
				if (error) throw error;
				contatoId = data.id;
			}
			const g = grupoAtual;
			// Liga o membro do grupo ao contato (para convite, avisos e relatórios); só no grupo próprio (RLS)
			if (r.membroId && !g?.compartilhado) {
				await supabase.from("grupo_membros").update({ contato_id: contatoId }).eq("id", r.membroId).is("contato_id", null);
			}
			const eu = meuMembro(g);
			const hoje = hojeISO();
			const itensPorId = new Map(r.itens.map((i) => [i.id, i]));
			const devoEu = r.modo === "ACORDO" ? r.tipoRelacao === "DEVO_PARA_ELE" : r.quemPagou === "OUTRO";
			const loteId = crypto.randomUUID();

			const linhas = lancamentos.map((l) => {
				const item = l.itemId ? itensPorId.get(l.itemId) : undefined;
				// No grupo, a compra entra inteira: a parte de quem deve (l.valor) e a de quem pagou
				const parteDeQuemPagou = item?.valorTotal
					? Math.max(0, centavos(item.valorTotal / l.totalParcelas - l.valor))
					: 0;
				// Nome de verdade: o lançamento também aparece para os outros membros do grupo
				const meuNome = (eu?.nome || "").replace(/\s*\(Você\)$/, "") || "Você";
				const eu_ = { id: eu?.id, nome: meuNome, is_user: true };
				const outro_ = { id: r.membroId, nome: r.pessoaNome, contato_id: contatoId };
				const metaGrupo = g
					? {
							grupo_id: g.id,
							grupo_nome: g.nome,
							valor_total: centavos(l.valor + parteDeQuemPagou),
							autor_membro_id: eu?.id || null,
							pago_por_id: devoEu ? r.membroId : eu?.id,
							pago_por_nome: devoEu ? r.pessoaNome : meuNome,
							participantes: devoEu
								? [
										{ ...eu_, valor_devido: l.valor },
										{ ...outro_, valor_devido: parteDeQuemPagou },
									]
								: [
										{ ...outro_, valor_devido: l.valor },
										{ ...eu_, valor_devido: parteDeQuemPagou },
									],
						}
					: {};
				const meta: Record<string, any> = {
					is_split: true,
					split_tipo: "amigo",
					origem: "assistente_ia",
					lote_id: loteId,
					descricao_original: item?.descricao || l.descricao,
					valor_total: l.valor,
					contato_id: contatoId,
					contato_nome: r.pessoaNome,
					parcela: l.parcela,
					total_parcelas: l.totalParcelas,
					...metaGrupo,
				};
				if (item) {
					meta.valor_compra = item.valorTotal;
					meta.metodo_divisao = item.divisao;
					meta.data_compra = item.dataCompra;
				}
				if (r.modo === "ACORDO") meta.acordo_ia = true;
				if (r.nota?.trim()) meta.nota = r.nota.trim();
				// Parte da parcela já abatida por empréstimo/adiantamento
				const compensado = l.compensado || 0;
				if (compensado > 0) {
					meta.valor_pago = compensado;
					meta.data_pagamento = l.compensacaoData;
					meta.pagamentos = [{ valor: compensado, data: l.compensacaoData, tipo: "compensacao", descricao: l.compensacaoDescricao }];
				}
				const quitadoPorCompensacao = compensado >= l.valor - 0.005;
				const sentidoDevo = l.inverso ? !devoEu : devoEu;

				const base = {
					usuario_id: uid,
					tipo: "DESPESA",
					valor: l.valor,
					data: l.data,
					categoria_id: r.categoriaId || null,
					status: l.pago || quitadoPorCompensacao || l.data <= hoje ? "confirmada" : "pendente",
				};
				if (sentidoDevo) {
					// Eu devo à outra pessoa: aparece em "A quem você deve"
					return {
						...base,
						descricao: `${l.descricao} - ${r.pessoaNome}`,
						terceiro: false,
						terceiro_pago: l.pago || quitadoPorCompensacao,
						observacao: JSON.stringify({ ...meta, pago_por: "AMIGO", parceria_credor_id: contatoId, parceria_credor_nome: r.pessoaNome }),
					};
				}
				// A outra pessoa me deve: aparece em "Quem te deve"
				const jaNoExtrato = r.modo === "ACORDO" || Boolean(r.extratoTxId) ? true : r.jaNoExtrato !== false;
				return {
					...base,
					descricao: `${l.descricao} (Parte ${r.pessoaNome})`,
					considerar_soma: !jaNoExtrato,
					terceiro: true,
					terceiro_pago: l.pago || quitadoPorCompensacao,
					contato_id: contatoId,
					observacao: JSON.stringify({
						...meta,
						pago_por: "VOCE",
						ja_no_extrato: jaNoExtrato,
						opcional: l.opcional,
						...(r.formaPagamento === "PIX" ? { forma_pagamento: "PIX" } : {}),
						...(r.extratoTxId ? { extrato_tx_id: r.extratoTxId } : {}),
					}),
				};
			});

			const { data: inseridas, error } = await supabase.from("transacoes").insert(linhas).select("id");
			if (error) throw error;
			const idsInseridos = (inseridas || []).map((t: any) => t.id);
			notificarDivisaoPorEmail(idsInseridos);
			notificacoesService.avisarDivisaoVinculados(idsInseridos);

			toast.success(`${linhas.length} lançamento(s) registrado(s)!`);
			onSuccess();
			onClose();
		} catch (e) {
			console.error("Erro ao registrar divisão:", e);
			toast.error("Não foi possível salvar. Tente novamente.");
		} finally {
			setSalvando(false);
		}
	};

	/* --------------------------------- UI --------------------------------- */

	const negrito = (texto: string) =>
		texto.split(/\*\*(.+?)\*\*/g).map((parte, i) => (i % 2 === 1 ? <strong key={i}>{parte}</strong> : parte));

	const resumo = () => {
		const r = rascunho;
		const todos = gerarLancamentos(r);
		const lanc = todos.filter((l) => !l.inverso);
		const sobras = todos.filter((l) => l.inverso);
		const total = lanc.reduce((s, l) => s + l.valor - (l.compensado || 0), 0);
		const abatido = lanc.reduce((s, l) => s + (l.compensado || 0), 0);
		const devoEu = r.modo === "ACORDO" ? r.tipoRelacao === "DEVO_PARA_ELE" : r.quemPagou === "OUTRO";
		const podeOpcional = r.modo === "DIVISAO" && r.quemPagou === "EU";
		return (
			<div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-purple-200 dark:border-purple-800/80 shadow-md space-y-4">
				<div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
					<div className="flex items-center gap-2">
						<ShieldCheck size={18} className="text-purple-600 dark:text-purple-400" />
						<h4 className="font-black text-xs sm:text-sm text-slate-800 dark:text-slate-100 uppercase tracking-wider">Resumo</h4>
					</div>
					<span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-300">
						Com {r.pessoaNome}
						{grupoAtual ? ` · ${grupoAtual.nome}` : ""}
					</span>
				</div>

				{r.modo === "DIVISAO" && (
					<>
						{/* CONTROLE RÁPIDO DE PARCELAS E VENCIMENTO */}
						<div className="p-3.5 rounded-2xl bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800/60 space-y-3">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="text-xs font-black uppercase tracking-wider text-purple-900 dark:text-purple-300 flex items-center gap-1.5">
									<Calendar size={14} className="text-purple-600 dark:text-purple-400" /> Parcelamento e Vencimento
								</span>
								<span className="text-[11px] font-black text-purple-700 dark:text-purple-300 bg-purple-100 dark:bg-purple-900/60 px-2 py-0.5 rounded-full">
									{r.formaPagamento === "PIX" ? "Pix / débito · " : ""}
									{r.itens.length > 0 && (r.itens[0].parcelas || 1) > 1 ? `${r.itens[0].parcelas}x` : "À vista (1x)"}
									{r.diaVencimento ? ` · Vence dia ${r.diaVencimento}` : (r.dataPrimeiroVencimento ? ` · Vence ${dataBR(r.dataPrimeiroVencimento)}` : "")}
									{r.faturaFechada ? " · Próximo mês" : ""}
								</span>
							</div>

							{/* Como foi pago: cartão (fatura) ou à vista no Pix/débito */}
							{(
								<div>
									<span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1.5">
										{r.quemPagou === "OUTRO" ? `Como ${primeiroNome} pagou?` : "Como foi pago?"}
									</span>
									<div className="flex flex-wrap gap-1.5">
										{([
											["CARTAO", "Cartão de crédito"],
											["PIX", "Pix ou débito (à vista)"],
										] as const).map(([forma, rotulo]) => {
											const ativo = (r.formaPagamento || "CARTAO") === forma;
											return (
												<button
													key={forma}
													type="button"
													onClick={() =>
														setRascunho((prev) => {
															if (forma === "CARTAO") return { ...prev, formaPagamento: "CARTAO", extratoTxId: null };
															// À vista: uma parcela, vence na data da compra
															return { ...aplicarEmTodos(prev, "parcelas", 1, false), formaPagamento: "PIX", diaVencimento: null, dataPrimeiroVencimento: null, faturaFechada: false };
														})
													}
													className={`px-2.5 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer ${
														ativo
															? "bg-purple-600 text-white shadow-sm ring-2 ring-purple-400"
															: "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-purple-300"
													}`}>
													{rotulo}
												</button>
											);
										})}
									</div>
								</div>
							)}

							{r.formaPagamento === "PIX" ? (
								<div className="space-y-2">
									<div className="space-y-1.5">
										<span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
											{r.quemPagou === "OUTRO" ? `Até quando você paga ${primeiroNome}?` : `Até quando ${primeiroNome} te paga?`}
										</span>
										<div className="flex flex-wrap items-center gap-1.5">
											{(() => {
												const compra = r.itens[0]?.dataCompra || hojeISO();
												const somarDias = (n: number) => {
													const d = new Date(`${compra}T12:00:00`);
													d.setDate(d.getDate() + n);
													return isoDe(d);
												};
												const atual = r.prazoPix || compra;
												return (
													<>
														{[
															["No dia da compra", compra],
															["Em 7 dias", somarDias(7)],
															["Em 15 dias", somarDias(15)],
															["Em 30 dias", somarDias(30)],
														].map(([rot, iso]) => (
															<button
																key={rot}
																type="button"
																onClick={() => setRascunho((prev) => ({ ...prev, prazoPix: iso === compra ? null : iso }))}
																className={`px-2.5 py-1.5 rounded-lg text-xs font-black cursor-pointer transition-all ${
																	atual === iso
																		? "bg-purple-600 text-white ring-2 ring-purple-400"
																		: "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-purple-300"
																}`}>
																{rot}
															</button>
														))}
														<input
															type="date"
															min={compra}
															value={atual}
															onChange={(e) => setRascunho((prev) => ({ ...prev, prazoPix: e.target.value && e.target.value !== compra ? e.target.value : null }))}
															className="px-2 py-1 rounded-lg text-xs font-bold bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700"
														/>
													</>
												);
											})()}
										</div>
										<p className="text-[11px] font-semibold text-purple-800 dark:text-purple-300">
											Pago à vista, sem fatura nem parcelas.{" "}
											{r.quemPagou === "OUTRO" ? `O que você deve a ${primeiroNome} vence em ` : `A parte de ${primeiroNome} vence em `}
											{dataBR(r.prazoPix || r.itens[0]?.dataCompra || hojeISO())}.
										</p>
									</div>
									{r.itens[0]?.dataCompra && r.quemPagou !== "OUTRO" && (
										<SeletorLancamentoExtrato
											origem="conta"
											data={r.itens[0].dataCompra}
											valor={r.itens.reduce((s, it) => s + (Number(it.valorTotal) || 0), 0)}
											value={r.extratoTxId || null}
											onChange={(id) => setRascunho((prev) => ({ ...prev, extratoTxId: id, ...(id ? { jaNoExtrato: true } : {}) }))}
										/>
									)}
								</div>
							) : (
							<>
							{/* Seletor de Parcelas */}
							<div>
								<span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1.5">
									Número de parcelas:
								</span>
								<div className="flex flex-wrap gap-1.5">
									{[1, 2, 3, 4, 5, 6, 10, 12].map((num) => {
										const ativo = (r.itens[0]?.parcelas || 1) === num && r.itens.every((it) => (it.parcelas || 1) === num);
										return (
											<button
												key={num}
												type="button"
												onClick={() => {
													setRascunho((prev) => aplicarEmTodos(prev, "parcelas", num, false));
												}}
												className={`px-2.5 py-1 rounded-lg text-xs font-black transition-all cursor-pointer ${
													ativo
														? "bg-purple-600 text-white shadow-sm ring-2 ring-purple-400"
														: "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-purple-300"
												}`}>
												{num === 1 ? "À vista (1x)" : `${num}x`}
											</button>
										);
									})}
								</div>
							</div>

							{/* Seletor de Dia de Vencimento */}
							<div>
								<span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1.5">
									Dia de vencimento da fatura/parcela:
								</span>
								<div className="flex flex-wrap items-center gap-1.5">
									{[5, 10, 15, 20, 25, 29].map((dia) => {
										const ativo = r.diaVencimento === dia;
										return (
											<button
												key={dia}
												type="button"
												onClick={() => {
													setRascunho((prev) => ({ ...prev, diaVencimento: dia, dataPrimeiroVencimento: null }));
												}}
												className={`px-2.5 py-1 rounded-lg text-xs font-black transition-all cursor-pointer ${
													ativo
														? "bg-purple-600 text-white shadow-sm ring-2 ring-purple-400"
														: "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-purple-300"
												}`}>
												Dia {dia}
											</button>
										);
									})}
									<div className="flex items-center gap-1 ml-auto">
										<span className="text-[11px] text-slate-500 font-medium">Outro dia:</span>
										<input
											type="number"
											min={1}
											max={31}
											placeholder="ex: 29"
											value={r.diaVencimento || ""}
											onChange={(e) => {
												const val = parseInt(e.target.value, 10);
												if (!isNaN(val) && val >= 1 && val <= 31) {
													setRascunho((prev) => ({ ...prev, diaVencimento: val, dataPrimeiroVencimento: null }));
												} else if (e.target.value === "") {
													setRascunho((prev) => ({ ...prev, diaVencimento: null }));
												}
											}}
											className="w-16 px-2 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold text-center"
										/>
									</div>
								</div>
							</div>

							{/* Seletor de Fatura Aberta vs Fatura Já Fechada (empurra 1ª parcela para o mês seguinte) */}
							{(() => {
								const dataRef = r.itens[0]?.dataCompra;
								const diaRef = r.diaVencimento || (r.dataPrimeiroVencimento ? Number(r.dataPrimeiroVencimento.slice(8, 10)) : 0);
								const dataAtual =
									dataRef && (diaRef > 0 || r.dataPrimeiroVencimento)
										? vencimento(dataRef, diaRef || 1, 0, r.dataPrimeiroVencimento, false)
										: dataRef
											? somarMeses(dataRef, 0)
											: null;
								const dataProx =
									dataRef && (diaRef > 0 || r.dataPrimeiroVencimento)
										? vencimento(dataRef, diaRef || 1, 0, r.dataPrimeiroVencimento, true)
										: dataRef
											? somarMeses(dataRef, 1)
											: null;
								return (
									<div>
										<span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1.5">
											1ª parcela vence em (fatura do cartão):
										</span>
										<div className="flex flex-wrap gap-1.5">
											<button
												type="button"
												onClick={() => setRascunho((prev) => ({ ...prev, faturaFechada: false }))}
												className={`px-2.5 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer ${
													!r.faturaFechada
														? "bg-purple-600 text-white shadow-sm ring-2 ring-purple-400"
														: "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-purple-300"
												}`}>
												Fatura atual{dataAtual ? ` (${dataBR(dataAtual)})` : ""}
											</button>
											<button
												type="button"
												onClick={() => setRascunho((prev) => ({ ...prev, faturaFechada: true }))}
												className={`px-2.5 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer ${
													r.faturaFechada
														? "bg-purple-600 text-white shadow-sm ring-2 ring-purple-400"
														: "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-purple-300"
												}`}>
												Fatura já fechou · próximo mês{dataProx ? ` (${dataBR(dataProx)})` : ""}
											</button>
										</div>
									</div>
								);
							})()}
							</>
							)}
						</div>

						{/* LISTA DE ITENS */}
						<div className="space-y-1.5 max-h-64 overflow-y-auto pr-1 custom-scrollbar">
							{r.itens.map((i) => (
								<div
									key={i.id}
									className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-700/60 text-xs flex items-start justify-between gap-3">
									<div className="min-w-0">
										<p className="font-bold text-slate-800 dark:text-slate-100 truncate">{i.descricao}</p>
										<p className="text-[11px] text-slate-500 dark:text-slate-400">
											{moeda(i.valorTotal || 0)} · {i.dataCompra ? `Compra: ${dataBR(i.dataCompra)}` : "—"} ·{" "}
											{(i.parcelas || 1) > 1 
												? `${i.parcelas}x (${moeda(centavos(parteDoOutro(i) / (i.parcelas || 1)))}/mês${r.diaVencimento ? ` · vence dia ${r.diaVencimento}` : ""})` 
												: `à vista${r.diaVencimento ? ` (vence dia ${r.diaVencimento})` : ""}`} ·{" "}
											{i.divisao === "IGUAL" ? "meio a meio" : i.divisao === "PERCENTUAL" ? `${i.percentualOutro}% para ${primeiroNome}` : `${moeda(i.valorOutro || 0)} para ${primeiroNome}`}
										</p>
									</div>
									{podeOpcional && (
										<label className="shrink-0 flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer select-none">
											<input
												type="checkbox"
												className="accent-purple-600"
												checked={i.opcional}
												onChange={(e) =>
													setRascunho({ ...r, itens: r.itens.map((x) => (x.id === i.id ? { ...x, opcional: e.target.checked } : x)) })
												}
											/>
											Opcional
										</label>
									)}
								</div>
							))}
						</div>
					</>
				)}

				<div className="space-y-2">
					<div className="flex items-center justify-between text-[10px] font-black uppercase text-slate-400 dark:text-slate-500">
						<span>{devoEu ? `Você vai pagar a ${primeiroNome}` : `${primeiroNome} vai te pagar`}</span>
						<span className="tabular-nums">{moeda(total)}</span>
					</div>
					<div className="max-h-56 overflow-y-auto space-y-1.5 pr-1 custom-scrollbar">
						{porData(lanc).map((g) => {
							const primeiroItem = g.itens[0];
							const totalParc = primeiroItem?.totalParcelas || 1;
							const parcNum = primeiroItem?.parcela || 1;
							return (
								<div
									key={g.data}
									className="p-2.5 rounded-xl border bg-slate-50 dark:bg-slate-800/40 border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
									<div className="flex items-center gap-2 min-w-0">
										<div className="flex items-center gap-1.5 shrink-0">
											<Calendar size={13} className="text-purple-600 dark:text-purple-400" />
											<span className="text-[10px] font-bold uppercase text-slate-400">Vence:</span>
											<span className="font-black text-purple-600 dark:text-purple-400 tabular-nums">{dataBR(g.data)}</span>
										</div>
										{totalParc > 1 && (
											<span className="shrink-0 text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300">
												{parcNum}/{totalParc}
											</span>
										)}
										<span className="truncate text-slate-600 dark:text-slate-300">
											{g.itens.length === 1 ? g.itens[0].descricao : `${g.itens.length} itens`}
										</span>
										{g.opcional > 0 && (
											<span className="shrink-0 text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
												{g.itens.length === 1 ? "Opcional" : `${moeda(g.opcional)} opcional`}
											</span>
										)}
									</div>
									{g.compensado > 0 ? (
										<span className="text-right shrink-0 leading-tight">
											<span className="block text-[10px] text-slate-400 line-through tabular-nums">{moeda(g.total)}</span>
											<span className="block font-black tabular-nums text-slate-800 dark:text-slate-100">{moeda(g.total - g.compensado)}</span>
											<span className="block text-[10px] font-bold text-emerald-600 dark:text-emerald-400">− {moeda(g.compensado)} abatido</span>
										</span>
									) : (
										<span className="font-black tabular-nums text-slate-800 dark:text-slate-100 shrink-0">{moeda(g.total)}</span>
									)}
								</div>
							);
						})}
					</div>
					{abatido > 0 && (
						<p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
							{moeda(abatido)} abatido de {(r.creditos || []).map((c) => `${(c.descricao || "empréstimo").toLowerCase()} de ${c.data}`).join(", ")}.
						</p>
					)}
					{sobras.map((s, k) => (
						<p key={k} className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">
							Sobram {moeda(s.valor)} do crédito: fica registrado que {devoEu ? `${primeiroNome} te deve` : `você deve a ${primeiroNome}`} esse valor.
						</p>
					))}
					{r.modo === "DIVISAO" && r.quemPagou === "EU" && (
						<p className="text-[11px] text-slate-500 dark:text-slate-400">
							{r.extratoTxId
								? "Ligado ao lançamento do extrato escolhido: a compra não é somada de novo nos seus gastos."
								: r.jaNoExtrato !== false
								? "A compra já está no seu extrato/fatura: seus gastos não serão somados de novo."
								: "A parte de " + primeiroNome + " entra nos seus gastos até ser paga."}
						</p>
					)}
				</div>

				<div className="space-y-1">
					<span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
						Categoria <span className="normal-case font-semibold">(opcional)</span>
					</span>
					<SeletorCategoria
						usuarioId={userId}
						tipo="DESPESA"
						value={r.categoriaId || ""}
						onChange={(v) => setRascunho((prev) => ({ ...prev, categoriaId: v }))}
						textoVazio="Sem categoria (Outros)"
						className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 outline-none focus:border-purple-500"
					/>
				</div>

				<label className="block space-y-1">
					<span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
						Observação <span className="normal-case font-semibold">(opcional)</span>
					</span>
					<textarea
						value={r.nota || ""}
						onChange={(e) => setRascunho((prev) => ({ ...prev, nota: e.target.value.slice(0, 500) }))}
						rows={2}
						placeholder='Ex.: ela paga quando receber o salário. No chat: "obs: ..."'
						className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-purple-500 resize-none"
					/>
				</label>

				<button
					onClick={confirmar}
					disabled={salvando}
					className="w-full flex items-center justify-center gap-2 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl font-black text-xs uppercase tracking-wider shadow-md transition-all cursor-pointer">
					{salvando ? (
						<>
							<Loader2 size={16} className="animate-spin" /> Registrando...
						</>
					) : (
						<>
							<CheckCircle2 size={16} /> Confirmar e lançar
						</>
					)}
				</button>
			</div>
		);
	};

	const seletorOpcionais = () => (
		<div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 space-y-3">
			<div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-bold text-xs">
				<AlertCircle size={15} />
				<span>{primeiroNome} poderá recusar os itens marcados</span>
			</div>
			<div className="space-y-1.5">
				{rascunho.itens.map((i) => (
					<label
						key={i.id}
						className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-amber-200/60 dark:border-amber-800/50 text-xs cursor-pointer">
						<span className="flex items-center gap-2 min-w-0">
							<input
								type="checkbox"
								className="accent-purple-600"
								checked={marcados.has(i.id)}
								onChange={(e) => {
									const novo = new Set(marcados);
									if (e.target.checked) novo.add(i.id);
									else novo.delete(i.id);
									setMarcados(novo);
								}}
							/>
							<span className="font-bold text-slate-800 dark:text-slate-100 truncate">{i.descricao}</span>
						</span>
						<span className="font-bold tabular-nums text-slate-600 dark:text-slate-300 shrink-0">{moeda(parteDoOutro(i))}</span>
					</label>
				))}
			</div>
			<button
				onClick={salvarOpcionais}
				className="w-full py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-black text-xs cursor-pointer">
				Salvar escolha
			</button>
		</div>
	);

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-200">
			<div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl w-full max-w-3xl h-[88vh] max-h-[800px] flex flex-col shadow-2xl overflow-hidden">
				{/* CABEÇALHO */}
				<div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/50 dark:bg-slate-900/50">
					<div className="flex items-center gap-3 min-w-0">
						<div className="w-10 h-10 shrink-0 rounded-xl bg-purple-100 dark:bg-purple-950/50 text-purple-600 dark:text-purple-400 flex items-center justify-center">
							<Sparkles size={20} />
						</div>
						<div className="min-w-0">
							<h3 className="font-black text-base text-slate-800 dark:text-slate-100 truncate">Assistente de Divisão</h3>
							<p className="text-xs text-slate-500 dark:text-slate-400 truncate">
								Divida compras ou registre acordos conversando — você confirma antes de lançar.
							</p>
						</div>
					</div>
					<div className="flex items-center gap-1 shrink-0">
						<button
							onClick={reiniciar}
							title="Recomeçar"
							aria-label="Recomeçar conversa"
							className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer">
							<RotateCcw size={17} />
						</button>
						<button
							onClick={onClose}
							aria-label="Fechar"
							className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer">
							<X size={18} />
						</button>
					</div>
				</div>

				{/* MENSAGENS */}
				<div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 custom-scrollbar">
					{mensagens.map((msg) => {
						const ativa = msg.id === ultimaAi?.id && !pensando;
						return (
							<div key={msg.id} className={`flex gap-3 ${msg.autor === "user" ? "justify-end" : "justify-start"}`}>
								{msg.autor === "ai" && (
									<div className="w-8 h-8 rounded-xl bg-purple-100 dark:bg-purple-950/50 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0 mt-1">
										<Bot size={16} />
									</div>
								)}
								<div className="max-w-[88%] sm:max-w-[78%] space-y-3">
									<div
										className={`p-3.5 sm:p-4 rounded-2xl text-xs sm:text-sm leading-relaxed whitespace-pre-wrap ${
											msg.autor === "user"
												? "bg-purple-600 text-white font-medium"
												: "bg-slate-100 dark:bg-slate-800/80 text-slate-800 dark:text-slate-200 border border-slate-200/50 dark:border-slate-700/50"
										}`}>
										{negrito(msg.texto)}
									</div>

									{ativa && msg.chips && msg.chips.length > 0 && (
										<div className="flex flex-wrap gap-2">
											{msg.chips.map((c) => (
												<button
													key={c.rotulo}
													onClick={() => usarChip(c)}
													className="px-3 py-1.5 rounded-full border border-purple-300 dark:border-purple-700 bg-white dark:bg-slate-900 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/40 text-xs font-bold transition-colors cursor-pointer flex items-center gap-1">
													{c.rotulo}
													<ChevronRight size={12} />
												</button>
											))}
										</div>
									)}

									{ativa && msg.widget === "opcionais" && seletorOpcionais()}
									{ativa && msg.widget === "resumo" && resumo()}
								</div>
								{msg.autor === "user" && (
									<div className="w-8 h-8 rounded-xl bg-purple-600 text-white flex items-center justify-center shrink-0 mt-1">
										<User size={16} />
									</div>
								)}
							</div>
						);
					})}

					{pensando && (
						<div className="flex items-center gap-2 text-xs font-bold text-purple-600 dark:text-purple-400 p-2">
							<Loader2 size={16} className="animate-spin" />
							<span>Entendendo sua mensagem...</span>
						</div>
					)}
					<div ref={fimRef} />
				</div>

				{/* ENTRADA */}
				<div className="p-3 sm:p-4 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
					<form
						onSubmit={(e) => {
							e.preventDefault();
							enviar();
						}}
						className="flex items-end gap-2">
						<textarea
							value={input}
							onChange={(e) => setInput(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.shiftKey) {
									e.preventDefault();
									enviar();
								}
							}}
							placeholder="Responda aqui ou use os botões acima..."
							rows={2}
							className="flex-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-800 dark:text-slate-100 placeholder-slate-400 outline-none focus:ring-2 focus:ring-purple-500 resize-none"
						/>
						<button
							type="submit"
							disabled={!input.trim() || pensando || salvando}
							aria-label="Enviar"
							className="h-10 w-10 sm:h-11 sm:w-11 rounded-2xl bg-purple-600 hover:bg-purple-700 disabled:opacity-40 text-white flex items-center justify-center shadow-md transition-all cursor-pointer shrink-0">
							<Send size={18} />
						</button>
					</form>
				</div>
			</div>
		</div>
	);
}
