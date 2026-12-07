import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "react-hot-toast";
import { ArrowDownLeft, ArrowUpRight, Check, CreditCard, Pencil, Plus, Repeat, Sparkles, Trash2, X } from "lucide-react";
import { supabase } from "../../../../../packages/services/supabase";
import { financeService } from "../../../../../packages/services/finance.service";
import {
	assinaturasService,
	candidatoForte,
	candidatosPagamento,
	cobraNoMes,
	detectarAssinaturas,
	lancamentoEhDaAssinatura,
	mesesDevidos,
	valorMensal,
	vencimentoNoMes,
	type Assinatura,
	type AssinaturaDetectada,
	type PagamentoAssinatura,
	type TipoAssinatura,
	type TxExtrato,
} from "../../../../../packages/services/assinaturas.service";
import { hojeISO, mesAtualISO } from "../../../../../packages/utils/datas";
import InputMoeda, { lerMoeda } from "../../components/InputMoeda";
import PageLoader from "../../components/PageLoader";

const brl = (v: number) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBR = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR");
const ddmm = (iso: string) => dataBR(iso).slice(0, 5);
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const nomeMes = (ref: string) => `${MESES[Number(ref.slice(5, 7)) - 1]}/${ref.slice(2, 4)}`;
const diasAte = (iso: string) => Math.round((new Date(`${iso}T12:00:00`).getTime() - new Date(`${hojeISO()}T12:00:00`).getTime()) / 86_400_000);
const tituloBonito = (s: string) =>
	s
		.toLowerCase()
		.replace(/[*_]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

const CHAVE_IGNORADAS = "assinaturas_ignoradas";

const TIPOS: Record<TipoAssinatura, { rotulo: string; curto: string; cor: string; fundo: string; icone: typeof ArrowDownLeft }> = {
	RECEBER: { rotulo: "Alguém me paga", curto: "Me pagam", cor: "text-emerald-600 dark:text-emerald-400", fundo: "bg-emerald-50 dark:bg-emerald-500/10", icone: ArrowDownLeft },
	PAGAR: { rotulo: "Eu pago alguém", curto: "Eu pago", cor: "text-rose-600 dark:text-rose-400", fundo: "bg-rose-50 dark:bg-rose-500/10", icone: ArrowUpRight },
	MINHA: { rotulo: "No meu cartão/conta", curto: "No meu cartão", cor: "text-violet-600 dark:text-violet-400", fundo: "bg-violet-50 dark:bg-violet-500/10", icone: CreditCard },
};

interface Situacao {
	pendentes: string[]; // meses AAAA-MM sem pagamento
	atrasados: string[];
	pagoNoMes: PagamentoAssinatura | null;
	proximoVenc: string | null;
	sugestao: { mesRef: string; tx: TxExtrato } | null;
	// MINHA
	cobrancaMes: TxExtrato | null;
	ultimaCobranca: TxExtrato | null;
}

export default function Assinaturas() {
	const [userId, setUserId] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [assinaturas, setAssinaturas] = useState<Assinatura[]>([]);
	const [pagamentos, setPagamentos] = useState<PagamentoAssinatura[]>([]);
	const [extrato, setExtrato] = useState<TxExtrato[]>([]);
	const [contatos, setContatos] = useState<any[]>([]);
	const [cartoes, setCartoes] = useState<any[]>([]);
	const [contas, setContas] = useState<any[]>([]);
	const [aba, setAba] = useState<"TODAS" | TipoAssinatura>("TODAS");
	const [form, setForm] = useState<Partial<Assinatura> | null>(null);
	const [pagando, setPagando] = useState<{ a: Assinatura; mesRef: string } | null>(null);
	const [ignoradas, setIgnoradas] = useState<string[]>(() => {
		try {
			return JSON.parse(localStorage.getItem(CHAVE_IGNORADAS) || "[]");
		} catch {
			return [];
		}
	});

	const carregar = useCallback(async () => {
		try {
			const {
				data: { user },
			} = await supabase.auth.getUser();
			if (!user) return;
			setUserId(user.id);
			const [lista, tx, cts, crt, cnt] = await Promise.all([
				assinaturasService.listar(user.id),
				assinaturasService.extratoRecente(user.id),
				financeService.getContatos(user.id).catch(() => []),
				financeService.getCartoes(user.id).catch(() => []),
				financeService.getContasBancarias(user.id).catch(() => []),
			]);
			setAssinaturas(lista.assinaturas);
			setPagamentos(lista.pagamentos);
			setExtrato(tx);
			setContatos(cts || []);
			setCartoes(crt || []);
			setContas(cnt || []);
		} catch (e: any) {
			const msg = String(e?.message || "");
			toast.error(
				/assinatura/i.test(msg) && /exist|relation|schema/i.test(msg)
					? "A tabela de assinaturas ainda não existe: rode a seção 22 do ajustes_supabase.sql no Supabase."
					: msg || "Não foi possível carregar as assinaturas.",
			);
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		carregar();
	}, [carregar]);

	const mesAtual = mesAtualISO();
	const hoje = hojeISO();
	const nomeCartao = (id: string | null) => cartoes.find((c) => c.id === id)?.nome || null;
	const nomeConta = (id: string | null) => contas.find((c) => c.id === id)?.nome || null;

	const situacoes = useMemo(() => {
		const usados = new Set(pagamentos.map((p) => p.transacao_id).filter(Boolean) as string[]);
		const mapa = new Map<string, Situacao>();
		for (const a of assinaturas) {
			const pags = pagamentos.filter((p) => p.assinatura_id === a.id);
			const pagoEm = (ref: string) => pags.find((p) => p.competencia.slice(0, 7) === ref) || null;
			const s: Situacao = { pendentes: [], atrasados: [], pagoNoMes: null, proximoVenc: null, sugestao: null, cobrancaMes: null, ultimaCobranca: null };
			if (a.tipo === "MINHA") {
				const cobrancas = extrato.filter((t) => lancamentoEhDaAssinatura(a, t));
				s.ultimaCobranca = cobrancas[0] || null;
				s.cobrancaMes = cobrancas.find((t) => t.data.slice(0, 7) === mesAtual) || null;
			} else if (a.ativa) {
				const devidos = mesesDevidos(a, mesAtual);
				s.pendentes = devidos.filter((ref) => !pagoEm(ref));
				s.atrasados = s.pendentes.filter((ref) => vencimentoNoMes(a, ref) < hoje);
				s.pagoNoMes = pagoEm(mesAtual);
				for (const ref of s.pendentes) {
					const c = candidatosPagamento(a, ref, extrato, usados).find((t) => candidatoForte(a, t));
					if (c) {
						s.sugestao = { mesRef: ref, tx: c };
						usados.add(c.id);
						break;
					}
				}
			}
			// Próximo vencimento a partir de hoje
			for (let k = 0; k < 13 && a.ativa; k++) {
				const d = new Date(`${mesAtual}-01T12:00:00`);
				d.setMonth(d.getMonth() + k);
				const ref = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
				if (!cobraNoMes(a, ref)) continue;
				const venc = vencimentoNoMes(a, ref);
				if (venc >= hoje || (a.tipo !== "MINHA" && !pagoEm(ref) && ref === mesAtual)) {
					s.proximoVenc = venc;
					break;
				}
			}
			mapa.set(a.id, s);
		}
		return mapa;
	}, [assinaturas, pagamentos, extrato, mesAtual, hoje]);

	const ativas = assinaturas.filter((a) => a.ativa);
	const soma = (tipo: TipoAssinatura) => ativas.filter((a) => a.tipo === tipo).reduce((s, a) => s + valorMensal(a), 0);
	const emAberto = (tipo: TipoAssinatura) =>
		ativas.filter((a) => a.tipo === tipo).reduce((s, a) => s + (situacoes.get(a.id)?.pendentes.length || 0) * Number(a.valor), 0);
	const recebo = soma("RECEBER");
	const pagoPessoas = soma("PAGAR");
	const minhas = soma("MINHA");

	const detectadas: AssinaturaDetectada[] = useMemo(
		() => detectarAssinaturas(extrato, assinaturas).filter((d) => !ignoradas.includes(d.chave)),
		[extrato, assinaturas, ignoradas],
	);

	const ignorar = (chave: string) => {
		const novas = [...ignoradas, chave];
		setIgnoradas(novas);
		localStorage.setItem(CHAVE_IGNORADAS, JSON.stringify(novas));
	};

	const acompanhar = (d: AssinaturaDetectada) =>
		setForm({
			tipo: "MINHA",
			nome: tituloBonito(d.descricao.replace(/\d+/g, " ")).slice(0, 60),
			valor: d.valor,
			dia_vencimento: Number(d.ultimaData.slice(8, 10)),
			cartao_id: d.cartao_id,
			conta_id: d.cartao_id ? null : d.conta_id,
			chave_extrato: d.chave,
			periodicidade: "MENSAL",
		});

	const apagar = async (a: Assinatura) => {
		if (!userId) return;
		if (!window.confirm(`Apagar "${a.nome}"?\n\nO histórico de pagamentos dela também sai. Os lançamentos do extrato continuam lá.\n\nSe só parou de cobrar, use "Encerrar".`)) return;
		try {
			await assinaturasService.apagar(userId, a.id);
			toast.success("Assinatura apagada.");
			carregar();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível apagar.");
		}
	};

	const alternarAtiva = async (a: Assinatura) => {
		if (!userId) return;
		try {
			await assinaturasService.salvar(userId, { ativa: !a.ativa }, a.id);
			toast.success(a.ativa ? "Encerrada. O histórico fica guardado." : "Reativada.");
			carregar();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível alterar.");
		}
	};

	const confirmarSugestao = async (a: Assinatura, mesRef: string, tx: TxExtrato) => {
		if (!userId) return;
		try {
			await assinaturasService.marcarPago(userId, { assinatura_id: a.id, mesRef, valor: tx.valor, pago_em: tx.data.slice(0, 10), transacao_id: tx.id });
			toast.success(`${nomeMes(mesRef)} marcado como pago.`);
			carregar();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível marcar.");
		}
	};

	const desmarcar = async (p: PagamentoAssinatura) => {
		if (!userId) return;
		if (!window.confirm(`Desfazer o pagamento de ${nomeMes(p.competencia.slice(0, 7))}?\n\nSe houver lançamento no extrato, ele continua lá.`)) return;
		try {
			await assinaturasService.desmarcarPago(userId, p.id);
			carregar();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível desfazer.");
		}
	};

	const atualizarValor = async (a: Assinatura, valor: number) => {
		if (!userId) return;
		try {
			await assinaturasService.salvar(userId, { valor }, a.id);
			toast.success(`Valor atualizado para ${brl(valor)}.`);
			carregar();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível atualizar.");
		}
	};

	if (loading) return <PageLoader />;

	const visiveis = assinaturas
		.filter((a) => aba === "TODAS" || a.tipo === aba)
		.sort((x, y) => Number(y.ativa) - Number(x.ativa) || (situacoes.get(x.id)?.proximoVenc || "9").localeCompare(situacoes.get(y.id)?.proximoVenc || "9"));

	return (
		<div className="space-y-6 pb-20">
			{/* CABEÇALHO */}
			<div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white dark:bg-slate-900 p-5 sm:p-8 rounded-3xl sm:rounded-[40px] shadow-sm border border-violet-50 dark:border-slate-800">
				<div className="space-y-1">
					<div className="flex items-center gap-3">
						<div className="bg-violet-100 dark:bg-violet-950/40 p-2 rounded-xl text-violet-600 dark:text-violet-400">
							<Repeat size={24} />
						</div>
						<h1 className="text-2xl sm:text-3xl font-black text-slate-800 dark:text-slate-100">Assinaturas</h1>
					</div>
					<p className="text-slate-400 dark:text-slate-500 font-medium text-sm sm:ml-12">
						Quem te paga todo mês, quem você paga e o que cai no seu cartão
					</p>
				</div>
				<button
					onClick={() => setForm({ tipo: "RECEBER", periodicidade: "MENSAL", inicio: `${mesAtual}-01` })}
					className="px-6 py-3.5 bg-violet-600 hover:bg-violet-700 text-white rounded-2xl font-black flex items-center justify-center gap-2 transition-all cursor-pointer">
					<Plus size={18} /> Nova assinatura
				</button>
			</div>

			{/* RESUMO */}
			<div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
				<Kpi titulo="Me pagam por mês" valor={recebo} cor="text-emerald-600 dark:text-emerald-400" detalhe={emAberto("RECEBER") ? `${brl(emAberto("RECEBER"))} em aberto` : "tudo em dia"} />
				<Kpi titulo="Pago a pessoas" valor={pagoPessoas} cor="text-rose-600 dark:text-rose-400" detalhe={emAberto("PAGAR") ? `${brl(emAberto("PAGAR"))} em aberto` : "tudo em dia"} />
				<Kpi titulo="No meu cartão/conta" valor={minhas} cor="text-violet-600 dark:text-violet-400" detalhe={`${ativas.filter((a) => a.tipo === "MINHA").length} assinatura(s)`} />
				<Kpi titulo="Custo real por mês" valor={pagoPessoas + minhas - recebo} cor="text-slate-800 dark:text-slate-100" detalhe="o que você paga menos o que te pagam" />
			</div>

			{/* ENCONTRADAS NO EXTRATO */}
			{detectadas.length > 0 && (
				<div className="bg-white dark:bg-slate-900 rounded-3xl border border-amber-200/70 dark:border-amber-500/30 p-4 sm:p-5 space-y-3">
					<div className="flex items-center gap-2">
						<Sparkles size={16} className="text-amber-500" />
						<h2 className="text-sm font-black text-slate-800 dark:text-slate-100">Encontrei no seu cartão/extrato</h2>
						<span className="text-[11px] text-slate-400 font-semibold">cobranças que se repetem: acompanhe ou ignore</span>
					</div>
					<div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-2">
						{detectadas.slice(0, 9).map((d) => (
							<div key={d.chave} className="flex items-center gap-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 px-3 py-2.5">
								<div className="flex-1 min-w-0">
									<p className="text-xs font-black text-slate-800 dark:text-slate-100 truncate">{d.descricao}</p>
									<p className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
										{brl(d.valor)} · última {ddmm(d.ultimaData)} · {d.meses > 1 ? `${d.meses} meses` : "serviço de assinatura"}
										{d.cartao_id && nomeCartao(d.cartao_id) ? ` · ${nomeCartao(d.cartao_id)}` : ""}
									</p>
								</div>
								<button onClick={() => acompanhar(d)} className="text-[11px] font-black px-2.5 py-1.5 rounded-xl bg-violet-600 text-white hover:bg-violet-700 cursor-pointer">
									Acompanhar
								</button>
								<button onClick={() => ignorar(d.chave)} title="Não é assinatura" className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer">
									<X size={14} />
								</button>
							</div>
						))}
					</div>
				</div>
			)}

			{/* ABAS */}
			<div className="flex bg-slate-100 dark:bg-slate-800 p-1.5 rounded-2xl border border-slate-200 dark:border-slate-700 overflow-x-auto gap-1">
				{(["TODAS", "RECEBER", "PAGAR", "MINHA"] as const).map((t) => (
					<button
						key={t}
						onClick={() => setAba(t)}
						className={`px-4 py-2.5 rounded-xl font-black text-xs whitespace-nowrap cursor-pointer transition-all ${
							aba === t ? "bg-white dark:bg-slate-900 text-violet-600 dark:text-violet-400 shadow-sm" : "text-slate-600 dark:text-slate-400"
						}`}>
						{t === "TODAS" ? "Todas" : TIPOS[t].curto} ({t === "TODAS" ? assinaturas.length : assinaturas.filter((a) => a.tipo === t).length})
					</button>
				))}
			</div>

			{/* LISTA */}
			{visiveis.length === 0 ? (
				<div className="bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-200 dark:border-slate-700 p-10 text-center space-y-2">
					<Repeat className="mx-auto text-slate-300" size={36} />
					<p className="font-black text-slate-700 dark:text-slate-200">Nenhuma assinatura aqui ainda</p>
					<p className="text-sm text-slate-400">
						Ex.: "Luana me paga R$ 20 todo dia 15 pela conta Google" ou "pago o Spotify da Rafaela todo dia 05".
					</p>
				</div>
			) : (
				<div className="grid lg:grid-cols-2 gap-3 sm:gap-4">
					{visiveis.map((a) => (
						<CartaoAssinatura
							key={a.id}
							a={a}
							s={situacoes.get(a.id)!}
							pagamentos={pagamentos.filter((p) => p.assinatura_id === a.id)}
							rateio={assinaturas.filter((x) => x.vinculada_id === a.id && x.ativa)}
							vinculada={assinaturas.find((x) => x.id === a.vinculada_id) || null}
							origem={a.tipo === "MINHA" ? nomeCartao(a.cartao_id) || nomeConta(a.conta_id) : null}
							onEditar={() => setForm(a)}
							onApagar={() => apagar(a)}
							onAtiva={() => alternarAtiva(a)}
							onPagar={(mesRef) => setPagando({ a, mesRef })}
							onSugestao={(mesRef, tx) => confirmarSugestao(a, mesRef, tx)}
							onDesmarcar={desmarcar}
							onAtualizarValor={(v) => atualizarValor(a, v)}
						/>
					))}
				</div>
			)}

			{form && userId && (
				<FormAssinatura
					userId={userId}
					inicial={form}
					contatos={contatos}
					cartoes={cartoes}
					contas={contas}
					minhas={assinaturas.filter((x) => x.tipo === "MINHA" && x.id !== form.id)}
					onFechar={() => setForm(null)}
					onSalvo={() => {
						setForm(null);
						carregar();
					}}
				/>
			)}

			{pagando && userId && (
				<PagamentoModal
					userId={userId}
					a={pagando.a}
					mesRef={pagando.mesRef}
					extrato={extrato}
					usados={new Set(pagamentos.map((p) => p.transacao_id).filter(Boolean) as string[])}
					contas={contas}
					onFechar={() => setPagando(null)}
					onSalvo={() => {
						setPagando(null);
						carregar();
					}}
				/>
			)}
		</div>
	);
}

function Kpi({ titulo, valor, cor, detalhe }: { titulo: string; valor: number; cor: string; detalhe: string }) {
	return (
		<div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm min-w-0">
			<p className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-1">{titulo}</p>
			<p className={`text-xl sm:text-2xl font-black ${cor} truncate`}>{brl(valor)}</p>
			<p className="text-[11px] text-slate-400 font-semibold mt-0.5 truncate">{detalhe}</p>
		</div>
	);
}

/* ------------------------------- cartão ------------------------------- */

function CartaoAssinatura(props: {
	a: Assinatura;
	s: Situacao;
	pagamentos: PagamentoAssinatura[];
	rateio: Assinatura[];
	vinculada: Assinatura | null;
	origem: string | null;
	onEditar: () => void;
	onApagar: () => void;
	onAtiva: () => void;
	onPagar: (mesRef: string) => void;
	onSugestao: (mesRef: string, tx: TxExtrato) => void;
	onDesmarcar: (p: PagamentoAssinatura) => void;
	onAtualizarValor: (v: number) => void;
}) {
	const { a, s, pagamentos, rateio, vinculada, origem } = props;
	const tipo = TIPOS[a.tipo];
	const Icone = tipo.icone;
	const recorrencia = a.periodicidade === "ANUAL" ? `todo ano, ${a.dia_vencimento}/${MESES[(a.mes_anual || 1) - 1]}` : `todo dia ${String(a.dia_vencimento).padStart(2, "0")}`;
	const verbo = a.tipo === "RECEBER" ? "Recebi" : "Paguei";

	// Últimos 6 meses em que cobra
	const historico = (() => {
		const out: string[] = [];
		const d = new Date(`${mesAtualISO()}-01T12:00:00`);
		for (let k = 0; out.length < 6 && k < 24; k++) {
			const ref = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
			if (ref < a.inicio.slice(0, 7)) break;
			if (cobraNoMes(a, ref)) out.unshift(ref);
			d.setMonth(d.getMonth() - 1);
		}
		return out;
	})();

	let status: { texto: string; cls: string };
	if (!a.ativa) status = { texto: "Encerrada", cls: "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400" };
	else if (a.tipo === "MINHA") {
		status = s.cobrancaMes
			? { texto: `Cobrada em ${ddmm(s.cobrancaMes.data)}`, cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" }
			: s.proximoVenc
				? { texto: `Próxima cobrança ${ddmm(s.proximoVenc)}`, cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" }
				: { texto: "Sem cobrança prevista", cls: "bg-slate-100 text-slate-500 dark:bg-slate-800" };
	} else if (s.atrasados.length) {
		const total = s.atrasados.length * Number(a.valor);
		status = {
			texto: `Atrasado ${s.atrasados.length > 1 ? `${s.atrasados.length} meses · ${brl(total)}` : `desde ${ddmm(vencimentoNoMes(a, s.atrasados[0]))}`}`,
			cls: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300",
		};
	} else if (s.pendentes.length && s.proximoVenc) {
		const dias = diasAte(s.proximoVenc);
		status = {
			texto: dias === 0 ? "Vence hoje" : `Vence ${ddmm(s.proximoVenc)} (em ${dias} dia${dias > 1 ? "s" : ""})`,
			cls: dias <= 3 ? "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" : "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
		};
	} else
		status = {
			texto: s.pagoNoMes ? `${a.tipo === "RECEBER" ? "Recebido" : "Pago"} em ${ddmm(s.pagoNoMes.pago_em)}` : "Em dia",
			cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
		};

	const recebidoNoRateio = rateio.filter((r) => r.tipo === "RECEBER").reduce((t, r) => t + valorMensal(r), 0);
	const precoMudou = a.tipo === "MINHA" && s.ultimaCobranca && Math.abs(s.ultimaCobranca.valor - Number(a.valor)) >= 0.01;

	return (
		<div className={`bg-white dark:bg-slate-900 rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm p-4 sm:p-5 space-y-3 ${a.ativa ? "" : "opacity-60"}`}>
			<div className="flex items-start gap-3">
				<div className={`p-2.5 rounded-2xl ${tipo.fundo} ${tipo.cor} shrink-0`}>
					<Icone size={20} />
				</div>
				<div className="flex-1 min-w-0">
					<p className="font-black text-slate-800 dark:text-slate-100 truncate">{a.nome}</p>
					<p className="text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">
						{a.tipo === "RECEBER" && `${a.pessoa_nome || "Alguém"} te paga · `}
						{a.tipo === "PAGAR" && `Você paga ${a.pessoa_nome || "alguém"} · `}
						{a.tipo === "MINHA" && origem && `${origem} · `}
						{recorrencia}
					</p>
				</div>
				<div className="text-right shrink-0">
					<p className={`text-lg font-black ${tipo.cor}`}>{brl(a.valor)}</p>
					<p className="text-[10px] font-bold text-slate-400 uppercase">{a.periodicidade === "ANUAL" ? "por ano" : "por mês"}</p>
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<span className={`text-[11px] font-black px-2.5 py-1 rounded-full ${status.cls}`}>{status.texto}</span>
				{vinculada && <span className="text-[11px] font-semibold text-slate-400">parte de {vinculada.nome}</span>}
				{a.tipo === "MINHA" && recebidoNoRateio > 0 && (
					<span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
						te pagam {brl(recebidoNoRateio)} · seu custo {brl(Math.max(0, valorMensal(a) - recebidoNoRateio))}
					</span>
				)}
			</div>

			{precoMudou && a.ativa && (
				<div className="flex items-center gap-2 rounded-2xl bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-xs">
					<span className="flex-1 font-semibold text-amber-800 dark:text-amber-200">
						A última cobrança ({ddmm(s.ultimaCobranca!.data)}) veio {brl(s.ultimaCobranca!.valor)}, diferente de {brl(a.valor)}.
					</span>
					<button onClick={() => props.onAtualizarValor(s.ultimaCobranca!.valor)} className="font-black text-amber-700 dark:text-amber-300 hover:underline cursor-pointer shrink-0">
						Atualizar valor
					</button>
				</div>
			)}

			{s.sugestao && a.ativa && (
				<div className="flex items-center gap-2 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 px-3 py-2 text-xs">
					<Sparkles size={14} className="text-emerald-600 shrink-0" />
					<span className="flex-1 min-w-0 font-semibold text-emerald-800 dark:text-emerald-200 truncate">
						Achei no extrato: {s.sugestao.tx.descricao} · {brl(s.sugestao.tx.valor)} em {ddmm(s.sugestao.tx.data)} ({nomeMes(s.sugestao.mesRef)})
					</span>
					<button onClick={() => props.onSugestao(s.sugestao!.mesRef, s.sugestao!.tx)} className="font-black text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer shrink-0">
						Confirmar
					</button>
				</div>
			)}

			{a.tipo !== "MINHA" && historico.length > 0 && (
				<div className="flex flex-wrap gap-1.5">
					{historico.map((ref) => {
						const p = pagamentos.find((x) => x.competencia.slice(0, 7) === ref);
						const vencido = vencimentoNoMes(a, ref) < hojeISO();
						return (
							<button
								key={ref}
								onClick={() => (p ? props.onDesmarcar(p) : a.ativa && props.onPagar(ref))}
								title={p ? `${a.tipo === "RECEBER" ? "Recebido" : "Pago"} em ${dataBR(p.pago_em)} · toque para desfazer` : `Marcar ${nomeMes(ref)} como ${a.tipo === "RECEBER" ? "recebido" : "pago"}`}
								className={`text-[10px] font-black px-2 py-1 rounded-lg cursor-pointer ${
									p
										? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
										: vencido
											? "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
											: "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
								}`}>
								{p ? "✓" : vencido ? "!" : "·"} {nomeMes(ref)}
							</button>
						);
					})}
				</div>
			)}

			<div className="flex items-center gap-1 pt-1 border-t border-slate-100 dark:border-slate-800">
				{a.tipo !== "MINHA" && a.ativa && s.pendentes.length > 0 && (
					<button
						onClick={() => props.onPagar(s.pendentes[0])}
						className="mr-auto mt-2 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-black cursor-pointer">
						<Check size={14} /> {verbo} {nomeMes(s.pendentes[0])}
					</button>
				)}
				<div className="ml-auto mt-2 flex items-center gap-1">
					<button onClick={props.onAtiva} className="px-2.5 py-1.5 rounded-xl text-[11px] font-black text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						{a.ativa ? "Encerrar" : "Reativar"}
					</button>
					<button onClick={props.onEditar} title="Editar" className="p-2 rounded-xl text-slate-400 hover:text-violet-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						<Pencil size={15} />
					</button>
					<button onClick={props.onApagar} title="Apagar" className="p-2 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						<Trash2 size={15} />
					</button>
				</div>
			</div>
		</div>
	);
}

/* ------------------------------- formulário ------------------------------- */

const campo =
	"w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 outline-none focus:border-violet-500";
const rotulo = "block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1";

function FormAssinatura(props: {
	userId: string;
	inicial: Partial<Assinatura>;
	contatos: any[];
	cartoes: any[];
	contas: any[];
	minhas: Assinatura[];
	onFechar: () => void;
	onSalvo: () => void;
}) {
	const { inicial } = props;
	const editando = Boolean(inicial.id);
	const [tipo, setTipo] = useState<TipoAssinatura>(inicial.tipo || "RECEBER");
	const [nome, setNome] = useState(inicial.nome || "");
	const [valor, setValor] = useState(inicial.valor ? Number(inicial.valor).toLocaleString("pt-BR", { minimumFractionDigits: 2 }) : "");
	const [dia, setDia] = useState(String(inicial.dia_vencimento || ""));
	const [periodicidade, setPeriodicidade] = useState<"MENSAL" | "ANUAL">(inicial.periodicidade || "MENSAL");
	const [mesAnual, setMesAnual] = useState(String(inicial.mes_anual || new Date().getMonth() + 1));
	const [contatoId, setContatoId] = useState(inicial.contato_id || "");
	const [pessoaNome, setPessoaNome] = useState(inicial.pessoa_nome || "");
	const [origem, setOrigem] = useState(inicial.cartao_id ? `C:${inicial.cartao_id}` : inicial.conta_id ? `B:${inicial.conta_id}` : "");
	const [chave, setChave] = useState(inicial.chave_extrato || "");
	const [vinculada, setVinculada] = useState(inicial.vinculada_id || "");
	const [inicio, setInicio] = useState((inicial.inicio || `${mesAtualISO()}-01`).slice(0, 10));
	const [observacao, setObservacao] = useState(inicial.observacao || "");
	const [salvando, setSalvando] = useState(false);

	const salvar = async () => {
		const v = lerMoeda(valor);
		const d = Number(dia);
		if (!nome.trim()) return toast.error("Dê um nome (ex.: Google One, Spotify).");
		if (!(v > 0)) return toast.error("Informe o valor.");
		if (!(d >= 1 && d <= 31)) return toast.error("Informe o dia (1 a 31).");
		const contato = props.contatos.find((c) => c.id === contatoId);
		if (tipo !== "MINHA" && !contato && !pessoaNome.trim()) return toast.error("Quem paga ou recebe?");
		setSalvando(true);
		try {
			await assinaturasService.salvar(
				props.userId,
				{
					nome: nome.trim(),
					tipo,
					valor: v,
					dia_vencimento: d,
					periodicidade,
					mes_anual: periodicidade === "ANUAL" ? Number(mesAnual) : null,
					contato_id: tipo !== "MINHA" ? contato?.id || null : null,
					pessoa_nome: tipo !== "MINHA" ? contato?.nome || pessoaNome.trim() : null,
					cartao_id: tipo === "MINHA" && origem.startsWith("C:") ? origem.slice(2) : null,
					conta_id: tipo === "MINHA" && origem.startsWith("B:") ? origem.slice(2) : null,
					chave_extrato: tipo === "MINHA" ? chave.trim() || nome.trim() : null,
					vinculada_id: tipo !== "MINHA" ? vinculada || null : null,
					inicio,
					observacao: observacao.trim() || null,
				},
				inicial.id,
			);
			toast.success(editando ? "Assinatura atualizada." : "Assinatura criada.");
			props.onSalvo();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível salvar.");
		} finally {
			setSalvando(false);
		}
	};

	return (
		<div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-2 sm:p-4 overflow-y-auto" role="dialog" aria-modal="true">
			<div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-3xl shadow-2xl border border-slate-100 dark:border-slate-800 p-5 sm:p-6 space-y-4 my-auto">
				<div className="flex items-center justify-between">
					<h2 className="text-lg font-black text-slate-800 dark:text-slate-100">{editando ? "Editar assinatura" : "Nova assinatura"}</h2>
					<button onClick={props.onFechar} className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						<X size={18} />
					</button>
				</div>

				<div className="grid grid-cols-3 gap-2">
					{(Object.keys(TIPOS) as TipoAssinatura[]).map((t) => {
						const I = TIPOS[t].icone;
						return (
							<button
								key={t}
								type="button"
								onClick={() => setTipo(t)}
								className={`rounded-2xl border-2 p-2.5 text-center cursor-pointer transition-all ${
									tipo === t ? "border-violet-500 bg-violet-50 dark:bg-violet-500/10" : "border-slate-200 dark:border-slate-700"
								}`}>
								<I size={18} className={`mx-auto ${TIPOS[t].cor}`} />
								<span className="block text-[11px] font-black text-slate-700 dark:text-slate-200 mt-1 leading-tight">{TIPOS[t].rotulo}</span>
							</button>
						);
					})}
				</div>

				<div className="grid grid-cols-2 gap-3">
					<label className="col-span-2">
						<span className={rotulo}>Assinatura</span>
						<input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Google One, Spotify Família" className={campo} />
					</label>

					{tipo !== "MINHA" && (
						<label className="col-span-2">
							<span className={rotulo}>{tipo === "RECEBER" ? "Quem te paga" : "Quem você paga"}</span>
							<select value={contatoId} onChange={(e) => setContatoId(e.target.value)} className={campo}>
								<option value="">Outra pessoa (escrever o nome)</option>
								{props.contatos.map((c) => (
									<option key={c.id} value={c.id}>
										{c.nome}
									</option>
								))}
							</select>
							{!contatoId && <input value={pessoaNome} onChange={(e) => setPessoaNome(e.target.value)} placeholder="Nome (ex.: Luana)" className={`${campo} mt-2`} />}
						</label>
					)}

					<label>
						<span className={rotulo}>Valor</span>
						<InputMoeda value={valor} onChange={setValor} className={campo} />
					</label>
					<label>
						<span className={rotulo}>Todo dia</span>
						<input type="number" min={1} max={31} value={dia} onChange={(e) => setDia(e.target.value)} placeholder="15" className={campo} />
					</label>

					<label>
						<span className={rotulo}>Repete</span>
						<select value={periodicidade} onChange={(e) => setPeriodicidade(e.target.value as any)} className={campo}>
							<option value="MENSAL">Todo mês</option>
							<option value="ANUAL">Todo ano</option>
						</select>
					</label>
					{periodicidade === "ANUAL" ? (
						<label>
							<span className={rotulo}>Mês da cobrança</span>
							<select value={mesAnual} onChange={(e) => setMesAnual(e.target.value)} className={campo}>
								{MESES.map((m, i) => (
									<option key={m} value={i + 1}>
										{m}
									</option>
								))}
							</select>
						</label>
					) : (
						<label>
							<span className={rotulo}>{tipo === "MINHA" ? "Desde" : "Contar a partir de"}</span>
							<input type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} className={campo} />
						</label>
					)}

					{tipo === "MINHA" ? (
						<>
							<label className="col-span-2">
								<span className={rotulo}>Cobrada em</span>
								<select value={origem} onChange={(e) => setOrigem(e.target.value)} className={campo}>
									<option value="">Não sei / qualquer cartão ou conta</option>
									{props.cartoes.length > 0 && (
										<optgroup label="Cartões">
											{props.cartoes.map((c) => (
												<option key={c.id} value={`C:${c.id}`}>
													{c.nome}
												</option>
											))}
										</optgroup>
									)}
									{props.contas.length > 0 && (
										<optgroup label="Contas (débito/Pix)">
											{props.contas.map((c) => (
												<option key={c.id} value={`B:${c.id}`}>
													{c.nome}
												</option>
											))}
										</optgroup>
									)}
								</select>
							</label>
							<label className="col-span-2">
								<span className={rotulo}>Como aparece no extrato</span>
								<input value={chave} onChange={(e) => setChave(e.target.value)} placeholder="Ex.: google one (um trecho da descrição)" className={campo} />
								<span className="text-[11px] text-slate-400">Uso isso para achar a cobrança todo mês e avisar se o preço mudar.</span>
							</label>
						</>
					) : (
						props.minhas.length > 0 && (
							<label className="col-span-2">
								<span className={rotulo}>É parte de qual assinatura sua? (opcional)</span>
								<select value={vinculada} onChange={(e) => setVinculada(e.target.value)} className={campo}>
									<option value="">Nenhuma</option>
									{props.minhas.map((m) => (
										<option key={m.id} value={m.id}>
											{m.nome} ({brl(m.valor)})
										</option>
									))}
								</select>
								<span className="text-[11px] text-slate-400">Ex.: a Luana paga parte do seu Google One: o app mostra quanto ele sai para você.</span>
							</label>
						)
					)}

					<label className="col-span-2">
						<span className={rotulo}>Observação (opcional)</span>
						<input value={observacao} onChange={(e) => setObservacao(e.target.value)} className={campo} />
					</label>
				</div>

				{tipo !== "MINHA" && (
					<p className="text-[11px] text-slate-400 font-semibold">
						Os meses desde "contar a partir de" que ainda não foram marcados como pagos aparecem como atrasados.
					</p>
				)}

				<div className="flex gap-2 justify-end">
					<button onClick={props.onFechar} className="px-4 py-2.5 rounded-xl font-black text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						Cancelar
					</button>
					<button onClick={salvar} disabled={salvando} className="px-5 py-2.5 rounded-xl font-black text-sm bg-violet-600 hover:bg-violet-700 text-white disabled:opacity-60 cursor-pointer">
						{salvando ? "Salvando..." : "Salvar"}
					</button>
				</div>
			</div>
		</div>
	);
}

/* ------------------------------- pagamento ------------------------------- */

function PagamentoModal(props: {
	userId: string;
	a: Assinatura;
	mesRef: string;
	extrato: TxExtrato[];
	usados: Set<string>;
	contas: any[];
	onFechar: () => void;
	onSalvo: () => void;
}) {
	const { a, mesRef } = props;
	const recebendo = a.tipo === "RECEBER";
	const candidatos = useMemo(() => candidatosPagamento(a, mesRef, props.extrato, props.usados).slice(0, 6), [a, mesRef, props.extrato, props.usados]);
	const [modo, setModo] = useState<"SO_MARCAR" | "EXTRATO" | "LANCAR">(candidatos.length ? "EXTRATO" : "SO_MARCAR");
	const [txId, setTxId] = useState(candidatos[0]?.id || "");
	const [valor, setValor] = useState(Number(a.valor).toLocaleString("pt-BR", { minimumFractionDigits: 2 }));
	const venc = vencimentoNoMes(a, mesRef);
	const [data, setData] = useState(venc < hojeISO() ? hojeISO() : venc);
	const [contaId, setContaId] = useState(props.contas[0]?.id || "");
	const [salvando, setSalvando] = useState(false);

	const salvar = async () => {
		const v = lerMoeda(valor);
		if (!(v > 0)) return toast.error("Informe o valor.");
		setSalvando(true);
		try {
			let transacao_id: string | null = null;
			let pagoEm = data;
			if (modo === "EXTRATO") {
				const tx = candidatos.find((t) => t.id === txId);
				if (!tx) throw new Error("Escolha o lançamento do extrato.");
				transacao_id = tx.id;
				pagoEm = tx.data.slice(0, 10);
			} else if (modo === "LANCAR") {
				if (!contaId) throw new Error("Escolha a conta.");
				const tx: any = await financeService.addTransacao(props.userId, {
					tipo: recebendo ? "ENTRADA" : "GASTO",
					forma_pagamento: "CONTA",
					conta_id: contaId,
					valor: v,
					data,
					descricao: `${a.nome} · ${a.pessoa_nome || ""}`.replace(/\s·\s$/, ""),
					observacao: `Assinatura (${nomeMes(mesRef)})`,
				});
				transacao_id = tx?.id || null;
			}
			await assinaturasService.marcarPago(props.userId, { assinatura_id: a.id, mesRef, valor: v, pago_em: pagoEm, transacao_id });
			toast.success(`${nomeMes(mesRef)} marcado como ${recebendo ? "recebido" : "pago"}.`);
			props.onSalvo();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível salvar.");
		} finally {
			setSalvando(false);
		}
	};

	const opcao = (m: typeof modo, titulo: string, sub: string) => (
		<button
			type="button"
			onClick={() => setModo(m)}
			className={`w-full text-left rounded-2xl border-2 px-3 py-2.5 cursor-pointer ${modo === m ? "border-violet-500 bg-violet-50 dark:bg-violet-500/10" : "border-slate-200 dark:border-slate-700"}`}>
			<span className="block text-sm font-black text-slate-800 dark:text-slate-100">{titulo}</span>
			<span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">{sub}</span>
		</button>
	);

	return (
		<div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-2 sm:p-4 overflow-y-auto" role="dialog" aria-modal="true">
			<div className="bg-white dark:bg-slate-900 w-full max-w-md rounded-3xl shadow-2xl border border-slate-100 dark:border-slate-800 p-5 sm:p-6 space-y-4 my-auto">
				<div className="flex items-start justify-between gap-2">
					<div>
						<h2 className="text-lg font-black text-slate-800 dark:text-slate-100">
							{recebendo ? "Recebi" : "Paguei"} · {a.nome}
						</h2>
						<p className="text-xs font-semibold text-slate-500">
							{a.pessoa_nome} · referente a {nomeMes(mesRef)} (vence {ddmm(venc)})
						</p>
					</div>
					<button onClick={props.onFechar} className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						<X size={18} />
					</button>
				</div>

				<div className="space-y-2">
					{opcao("EXTRATO", "Já está no extrato", candidatos.length ? `Achei ${candidatos.length} lançamento(s) de ${brl(a.valor)} perto do vencimento` : "Nenhum lançamento com esse valor perto do vencimento")}
					{modo === "EXTRATO" && candidatos.length > 0 && (
						<div className="space-y-1 pl-2">
							{candidatos.map((t) => (
								<label key={t.id} className="flex items-center gap-2 text-xs cursor-pointer">
									<input type="radio" checked={txId === t.id} onChange={() => setTxId(t.id)} />
									<span className="text-slate-500 w-12">{ddmm(t.data)}</span>
									<span className="flex-1 truncate font-bold text-slate-700 dark:text-slate-200">{t.descricao}</span>
									<span className="font-black">{brl(t.valor)}</span>
								</label>
							))}
						</div>
					)}
					{opcao("LANCAR", `Lançar agora na conta`, recebendo ? "Cria a entrada no extrato da conta" : "Cria a saída no extrato da conta")}
					{opcao("SO_MARCAR", "Só marcar", "Não mexe no extrato")}
				</div>

				{modo !== "EXTRATO" && (
					<div className="grid grid-cols-2 gap-3">
						<label>
							<span className={rotulo}>Valor</span>
							<InputMoeda value={valor} onChange={setValor} className={campo} />
						</label>
						<label>
							<span className={rotulo}>Data</span>
							<input type="date" value={data} onChange={(e) => setData(e.target.value)} className={campo} />
						</label>
						{modo === "LANCAR" && (
							<label className="col-span-2">
								<span className={rotulo}>Conta</span>
								<select value={contaId} onChange={(e) => setContaId(e.target.value)} className={campo}>
									{props.contas.map((c) => (
										<option key={c.id} value={c.id}>
											{c.nome}
										</option>
									))}
								</select>
							</label>
						)}
					</div>
				)}

				<div className="flex gap-2 justify-end">
					<button onClick={props.onFechar} className="px-4 py-2.5 rounded-xl font-black text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						Cancelar
					</button>
					<button
						onClick={salvar}
						disabled={salvando || (modo === "EXTRATO" && !candidatos.length)}
						className="px-5 py-2.5 rounded-xl font-black text-sm bg-violet-600 hover:bg-violet-700 text-white disabled:opacity-60 cursor-pointer">
						{salvando ? "Salvando..." : "Confirmar"}
					</button>
				</div>
			</div>
		</div>
	);
}
