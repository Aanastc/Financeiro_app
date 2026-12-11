import { useState, useEffect, useMemo } from "react";
import { authService } from "../../../../../packages/services/auth.service";
import { financeService } from "../../../../../packages/services/finance.service";
import { getFaturaCycle, getFaturaMesReferencia, getVencimentoDiaDoMes } from "../../../../../packages/utils/cartao.utils";
import { lerParcelaDaDescricao, descricaoSemParcela, semParcelasPrevistasRepetidas } from "../../../../../packages/utils/parcelas";
import { diaNoMes, hojeISO } from "../../../../../packages/utils/datas";
import { motion } from "framer-motion";
import { 
	CreditCard, 
	Calendar, 
	CheckCircle2, 
	ChevronLeft, 
	ChevronRight, 
	FileText, 
	AlertTriangle,
	TrendingUp,
	Filter,
	Search,
	RotateCcw,
} from "lucide-react";
import { useParams, useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { mesmaInstituicao } from "../../../../../packages/utils/instituicoes";
import { cartaoDaDivida, ehRenegociacaoDeCartao } from "../../../../../packages/utils/dividas";
import { idsDaEmpresa } from "../../../../../packages/services/empresa.service";

const NOMES_MESES = [
	"Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
	"Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

type StatusFatura = "aberta" | "fechada" | "paga" | "parcial" | "atrasada" | "renegociada" | "sem_valor";
const STATUS_INFO: Record<string, { rotulo: string; classe: string }> = {
	aberta: { rotulo: "Aberta", classe: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 ring-1 ring-indigo-500/30" },
	fechada: { rotulo: "Fechada · a pagar", classe: "bg-amber-500/10 text-amber-600 dark:text-amber-300 ring-1 ring-amber-500/30" },
	paga: { rotulo: "Paga", classe: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 ring-1 ring-emerald-500/30" },
	parcial: { rotulo: "Paga em parte", classe: "bg-sky-500/10 text-sky-600 dark:text-sky-300 ring-1 ring-sky-500/30" },
	parcialmente_paga: { rotulo: "Paga em parte", classe: "bg-sky-500/10 text-sky-600 dark:text-sky-300 ring-1 ring-sky-500/30" },
	atrasada: { rotulo: "Em atraso", classe: "bg-rose-500/10 text-rose-600 dark:text-rose-300 ring-1 ring-rose-500/30" },
	renegociada: { rotulo: "Renegociada", classe: "bg-purple-500/10 text-purple-600 dark:text-purple-300 ring-1 ring-purple-500/30" },
	sem_valor: { rotulo: "Sem valor", classe: "bg-slate-500/10 text-slate-500 dark:text-slate-300 ring-1 ring-slate-500/30" },
};
const fmt = (n: number) => (Number(n) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataCurta = (iso: string) => new Date(String(iso).slice(0, 10) + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
const diaExtenso = (iso: string) => new Date(String(iso).slice(0, 10) + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" });

export default function Faturas() {
	const { cartao_id: paramCartaoId } = useParams();
	const navigate = useNavigate();
	
	const [userId, setUserId] = useState<string>("");
	const [cartoes, setCartoes] = useState<any[]>([]);
	const [faturas, setFaturas] = useState<any[]>([]);
	const [transacoesCredito, setTransacoesCredito] = useState<any[]>([]);
	const [dividasRenegociacao, setDividasRenegociacao] = useState<any[]>([]);
	const [categorias, setCategorias] = useState<string[]>([]);
	const [loading, setLoading] = useState(true);
	
	// Filtros
	const [filtroCartaoId, setFiltroCartaoId] = useState<string>(paramCartaoId || "TODOS");
	const [filtroAno, setFiltroAno] = useState<string>(new Date().getFullYear().toString());
	const [filtroMes, setFiltroMes] = useState<string>(String(new Date().getMonth() + 1).padStart(2, "0"));
	const [filtroDia, setFiltroDia] = useState<string>("TODOS");
	const [filtroCategoria, setFiltroCategoria] = useState<string>("TODAS");
	const [termoBusca, setTermoBusca] = useState<string>("");
	

	const loadData = async () => {
		setLoading(true);
		try {
			const user = await authService.getCurrentUser();
			if (!user) return navigate("/login");
			setUserId(user.id);
			
			// As faturas primeiro: elas sincronizam (e corrigem datas de parcelas previstas) antes
			// de os lançamentos serem lidos — em paralelo, a tela mostrava as datas antigas
			const faturasData = await financeService.getAllFaturas(user.id).catch(() => []);
			const [cardsData, gastosCredito, dividasData, idsPJ] = await Promise.all([
				financeService.getCartoes(user.id).catch(() => []),
				financeService.getLancamentosCartao(user.id).catch(() => []),
				financeService.getDividas(user.id).catch(() => []),
				idsDaEmpresa(user.id).catch(() => ({ contas: new Set<string>(), cartoes: new Set<string>() })),
			]);

			const cartoesPessoais = (cardsData || []).filter((c: any) => !idsPJ.cartoes.has(c.id));
			const idsPessoais = new Set(cartoesPessoais.map((c: any) => c.id));
			const gastosPessoais = (gastosCredito || []).filter((g: any) => idsPessoais.has(g.cartao_id));

			setCartoes(cartoesPessoais);
			setFaturas((faturasData || []).filter((f: any) => idsPessoais.has(f.cartao_id)));
			setTransacoesCredito(semParcelasPrevistasRepetidas(gastosPessoais));

			// Filtrar renegociações de cartão ativas (exclui quitadas, consignado e empréstimos pessoais)
			const renegociacoes = (dividasData || []).filter((d: any) => d.status !== "quitada" && ehRenegociacaoDeCartao(d));
			setDividasRenegociacao(renegociacoes);

			// Extrair lista de categorias únicas
			const cats = Array.from(new Set(gastosPessoais.map((g: any) => g.categoria || g.categorias?.nome || "Outros").filter(Boolean))) as string[];
			setCategorias(cats.sort());

			if (paramCartaoId) {
				setFiltroCartaoId(paramCartaoId);
			}
		} catch (error) {
			console.error(error);
			toast.error("Erro ao carregar dados das faturas");
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		loadData();
	}, []);

	// Navegação rápida de mês
	const navegarMes = (direcao: number) => {
		let mesNum = parseInt(filtroMes, 10);
		let anoNum = parseInt(filtroAno, 10);
		
		mesNum += direcao;
		if (mesNum > 12) {
			mesNum = 1;
			anoNum += 1;
		} else if (mesNum < 1) {
			mesNum = 12;
			anoNum -= 1;
		}

		setFiltroMes(String(mesNum).padStart(2, "0"));
		setFiltroAno(anoNum.toString());
	};

	// Lista de anos disponíveis nas faturas e transações
	const anosDisponiveis = useMemo(() => {
		const anosSet = new Set<string>();
		anosSet.add(new Date().getFullYear().toString());
		faturas.forEach(f => {
			if (f.data_vencimento) anosSet.add(f.data_vencimento.substring(0, 4));
			if (f.data_fechamento) anosSet.add(f.data_fechamento.substring(0, 4));
		});
		transacoesCredito.forEach(t => {
			if (t.data) anosSet.add(t.data.substring(0, 4));
		});
		return Array.from(anosSet).sort().reverse();
	}, [faturas, transacoesCredito]);

	// Faturas filtradas (geral para cards)

	// ── Regras da fatura ──────────────────────────────────────────────────────────
	// A fatura "de Dezembro" é a que FECHA em dezembro (compras do mês, paga no vencimento seguinte).
	// Internamente o ciclo continua indexado pelo mês do vencimento (`ref`).
	// Valor = compras − estornos/créditos do ciclo; pagamentos não entram no valor.
	const hoje = hojeISO();
	const mesRefAnoMes = `${filtroAno}-${filtroMes}`;
	const mesEspecifico = filtroAno !== "TODOS" && filtroMes !== "TODOS";
	const cfg = (c: any) => ({ f: Number(c?.fechamento_dia) || 1, v: Number(c?.vencimento_dia) || 1 });
	const refDaData = (data: string, c: any) => getFaturaMesReferencia(String(data).slice(0, 10), cfg(c).f, cfg(c).v, c);
	const ehCredito = (t: any) => t.tipo === "ESTORNO";
	const valorAssinado = (t: any) => (ehCredito(t) ? -1 : 1) * Math.abs(Number(t.valor) || 0);
	const cartaoPorId = useMemo(() => new Map(cartoes.map((c) => [c.id, c])), [cartoes]);
	const fechamentoDoRef = (ref: string, c: any) => {
		const { dataFim } = getFaturaCycle(ref, cfg(c).f, cfg(c).v, c);
		const d = new Date(dataFim + "T12:00:00");
		d.setDate(d.getDate() + 1);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
	};
	const somarMeses = (ym: string, n: number) => {
		const [a, m] = ym.split("-").map(Number);
		const d = new Date(a, m - 1 + n, 1);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
	};
	// Fatura (ref de vencimento) de cada cartão que fecha no mês escolhido
	const refPorCartao = useMemo(() => {
		const mapa = new Map<string, string>();
		if (filtroAno === "TODOS" || filtroMes === "TODOS") return mapa;
		const alvo = `${filtroAno}-${filtroMes}`;
		for (const c of cartoes) {
			let escolhido = "";
			for (const n of [-1, 0, 1, 2]) {
				const ref = somarMeses(alvo, n);
				if (fechamentoDoRef(ref, c).slice(0, 7) === alvo) escolhido = ref;
			}
			mapa.set(c.id, escolhido || somarMeses(alvo, 1));
		}
		return mapa;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [cartoes, filtroAno, filtroMes]);

	// Cartão que define a "fatura atual" quando a visão é de todos: o que teve compra mais recente
	const cartaoReferencia = useMemo(() => {
		if (filtroCartaoId !== "TODOS") return cartaoPorId.get(filtroCartaoId) || null;
		let melhor: any = null;
		let dataMelhor = "";
		for (const t of transacoesCredito) {
			if (t.data > dataMelhor && cartaoPorId.has(t.cartao_id)) {
				dataMelhor = t.data;
				melhor = cartaoPorId.get(t.cartao_id);
			}
		}
		return melhor || cartoes[0] || null;
	}, [filtroCartaoId, cartaoPorId, transacoesCredito, cartoes]);
	const refFaturaAtual = cartaoReferencia ? fechamentoDoRef(refDaData(hoje, cartaoReferencia), cartaoReferencia).slice(0, 7) : hoje.slice(0, 7);

	const irParaFaturaAtual = () => {
		setFiltroAno(refFaturaAtual.slice(0, 4));
		setFiltroMes(refFaturaAtual.slice(5, 7));
	};

	// Ao abrir a tela: vai direto para a fatura em aberto (não para o mês do calendário)
	const [posicionado, setPosicionado] = useState(false);
	useEffect(() => {
		if (loading || posicionado || cartoes.length === 0) return;
		irParaFaturaAtual();
		setPosicionado(true);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [loading, posicionado, cartoes.length, refFaturaAtual]);

	// Renegociações correspondentes ao filtro de cartão
	const renegociacoesVisiveis = useMemo(() => {
		if (filtroCartaoId === "TODOS") return dividasRenegociacao;
		const cartaoSel = cartoes.find(c => c.id === filtroCartaoId);
		return dividasRenegociacao.filter(d => {
			if (d.cartao_id === filtroCartaoId) return true;
			return mesmaInstituicao(`${d.instituicao || ""} ${d.descricao || ""}`, cartaoSel?.nome);
		});
	}, [dividasRenegociacao, filtroCartaoId, cartoes]);

	// Tudo o que compõe a(s) fatura(s) do período escolhido (sem os filtros de dia/categoria/busca)
	const itensDaFatura = useMemo(() => {
		const base = transacoesCredito.filter((t) => {
			if (!t.data) return false;
			const card = cartaoPorId.get(t.cartao_id);
			if (!card) return false;
			if (filtroCartaoId !== "TODOS" && t.cartao_id !== filtroCartaoId) return false;
			const ref = refDaData(t.data, card);
			if (mesEspecifico) return ref === refPorCartao.get(card.id);
			const fecha = fechamentoDoRef(ref, card);
			if (filtroAno !== "TODOS" && fecha.slice(0, 4) !== filtroAno) return false;
			if (filtroMes !== "TODOS" && fecha.slice(5, 7) !== filtroMes) return false;
			return true;
		});

		// Parcelas de acordo/renegociação de cartão com vencimento no mês
		const extras: any[] = [];
		if (mesEspecifico) {
			renegociacoesVisiveis.forEach((reneg) => {
				const card = cartaoPorId.get(cartaoDaDivida(reneg, cartoes));
				if (filtroCartaoId !== "TODOS" && card && card.id !== filtroCartaoId) return;
				const comValor = (reneg.parcelas_divida || []).map((x: any) => Number(x.valor_esperado)).filter((v: number) => v > 0);
				const valorTipico = comValor.length ? comValor.reduce((a: number, b: number) => a + b, 0) / comValor.length : 0;
				(reneg.parcelas_divida || []).forEach((p: any) => {
					const valorParcela = Number(p.valor_esperado) > 0 ? Number(p.valor_esperado) : valorTipico;
					const refAlvo = (card && refPorCartao.get(card.id)) || somarMeses(mesRefAnoMes, 1);
					if ((p.data_vencimento || "").slice(0, 7) !== refAlvo || valorParcela <= 0) return;
					const jaNaBase = base.some((t) => /renegocia/i.test(t.descricao || "") && Math.abs(Number(t.valor) - valorParcela) <= 5);
					if (jaNaBase) return;
					extras.push({
						id: `reneg-${reneg.id}-${p.numero_parcela}`,
						data: p.data_vencimento,
						descricao: reneg.descricao || "Renegociação de Cartão",
						valor: Math.round(valorParcela * 100) / 100,
						tipo: "DESPESA",
						categoria: "Renegociação de Cartão",
						cartao_id: card?.id || null,
						parcela_atual: p.numero_parcela,
						total_parcelas: (reneg.parcelas_divida || []).length || 12,
						isRenegociacao: true,
					});
				});
			});
		}
		return [...base, ...extras].sort((a, b) => String(b.data).localeCompare(String(a.data)));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [transacoesCredito, renegociacoesVisiveis, cartaoPorId, cartoes, filtroCartaoId, filtroAno, filtroMes, refPorCartao]);

	// Lista exibida: aplica dia, categoria e busca
	const lancamentosDoMes = useMemo(() => {
		const normalize = (str: string) => (str || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
		const query = normalize(termoBusca);
		return itensDaFatura.filter((t) => {
			if (filtroDia !== "TODOS" && String(t.data).slice(8, 10) !== filtroDia.padStart(2, "0")) return false;
			const catNome = t.categoria || t.categorias?.nome || "Outros";
			if (filtroCategoria !== "TODAS" && catNome !== filtroCategoria) return false;
			if (query && !normalize(t.descricao).includes(query) && !normalize(catNome).includes(query)) return false;
			return true;
		});
	}, [itensDaFatura, filtroDia, filtroCategoria, termoBusca]);
	const filtrosDeListaAtivos = filtroDia !== "TODOS" || filtroCategoria !== "TODAS" || termoBusca.trim() !== "";

	// Resumo de cada cartão na fatura do mês: período, fechamento, vencimento, valor, pago e situação
	const resumos = useMemo(() => {
		if (!mesEspecifico) return [];
		return cartoes
			.filter((c) => filtroCartaoId === "TODOS" || c.id === filtroCartaoId)
			.map((card) => {
				const { f, v } = cfg(card);
				const ref = refPorCartao.get(card.id) || mesRefAnoMes;
				const { dataInicio, dataFim } = getFaturaCycle(ref, f, v, card);
				const vencimento = diaNoMes(ref, getVencimentoDiaDoMes(ref, f, v, card));
				const fechamento = fechamentoDoRef(ref, card);
				const itens = itensDaFatura.filter((t) => t.cartao_id === card.id);
				const compras = itens.filter((t) => !ehCredito(t)).reduce((a, t) => a + Math.abs(Number(t.valor) || 0), 0);
				const creditos = itens.filter(ehCredito).reduce((a, t) => a + Math.abs(Number(t.valor) || 0), 0);
				const zerada = (fa: any) => fa.status === "paga" && Number(fa.valor_total || 0) <= 0.004;
				const doMes = faturas.filter((fa) => fa.cartao_id === card.id && String(fa.data_vencimento || "").slice(0, 7) === ref);
				const registro =
					doMes.find((fa) => String(fa.data_vencimento || "").slice(0, 10) === vencimento && !zerada(fa)) ||
					doMes.find((fa) => !zerada(fa)) ||
					doMes[0];
				const total = itens.length > 0
					? Math.max(0, Math.round((compras - creditos) * 100) / 100)
					: Math.round(Number(registro?.valor_total || 0) * 100) / 100;
				const pago = Math.round(Math.min(total, Number(registro?.valor_pago) || 0) * 100) / 100;
				const renegociada = registro?.status === "renegociada";
				const saldo = renegociada ? 0 : Math.max(0, Math.round((total - pago) * 100) / 100);
				let status: StatusFatura;
				if (renegociada) status = "renegociada";
				else if (total <= 0.009) status = "sem_valor";
				else if (saldo <= 0.01) status = "paga";
				else if (hoje < fechamento) status = "aberta";
				else if (pago > 0) status = "parcial";
				else if (hoje <= vencimento) status = "fechada";
				else status = "atrasada";
				return { card, dataInicio, dataFim, fechamento, vencimento, itens, compras, creditos, total, pago, saldo, status, registro };
			})
			.filter((r) => filtroCartaoId !== "TODOS" || r.itens.length > 0 || r.pago > 0 || r.total > 0);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [cartoes, filtroCartaoId, mesEspecifico, mesRefAnoMes, refPorCartao, itensDaFatura, faturas, hoje]);

	// KPIs (sempre da fatura inteira, sem os filtros da lista)
	const kpiTotalFaturado = mesEspecifico
		? resumos.reduce((a, r) => a + r.total, 0)
		: Math.max(0, Math.round(itensDaFatura.reduce((a, t) => a + valorAssinado(t), 0) * 100) / 100);
	const kpiTotalPago = useMemo(() => {
		if (mesEspecifico) return resumos.reduce((a, r) => a + r.pago, 0);
		return faturas
			.filter((fa) => {
				if (filtroCartaoId !== "TODOS" && fa.cartao_id !== filtroCartaoId) return false;
				const card = cartaoPorId.get(fa.cartao_id);
				if (!card) return false;
				const ref = String(fa.data_vencimento || "").slice(0, 7);
				if (!ref) return false;
				const fecha = fechamentoDoRef(ref, card);
				if (filtroAno !== "TODOS" && fecha.slice(0, 4) !== filtroAno) return false;
				if (filtroMes !== "TODOS" && fecha.slice(5, 7) !== filtroMes) return false;
				return true;
			})
			.reduce((a, fa) => a + Math.min(Number(fa.valor_total || 0), Number(fa.valor_pago || 0)), 0);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [mesEspecifico, resumos, faturas, filtroCartaoId, filtroAno, filtroMes, cartaoPorId]);
	const kpiSaldoRestante = mesEspecifico ? resumos.reduce((a, r) => a + r.saldo, 0) : Math.max(0, Math.round((kpiTotalFaturado - kpiTotalPago) * 100) / 100);
	const ehFaturaAtual = mesEspecifico && mesRefAnoMes === refFaturaAtual;

	const marcarFaturaPaga = async (r: any) => {
		if (!r?.registro?.id || !userId) return;
		if (!window.confirm(`Marcar a fatura de ${r.card.nome} (vence ${dataCurta(r.vencimento)}, falta ${fmt(r.saldo)}) como paga?`)) return;
		try {
			await financeService.marcarFaturasComoPagas(userId, [r.registro.id]);
			toast.success(`Fatura de ${r.card.nome} marcada como paga!`);
			await loadData();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível marcar a fatura como paga.");
		}
	};

	// Lista agrupada por dia
	const gruposPorDia = useMemo(() => {
		const mapa = new Map<string, any[]>();
		for (const t of lancamentosDoMes) {
			const dia = String(t.data).slice(0, 10);
			mapa.set(dia, [...(mapa.get(dia) || []), t]);
		}
		return [...mapa.entries()];
	}, [lancamentosDoMes]);


	const limparFiltros = () => {
		setFiltroCartaoId("TODOS");
		irParaFaturaAtual();
		setFiltroDia("TODOS");
		setFiltroCategoria("TODAS");
		setTermoBusca("");
	};

	return (
		<motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6 sm:space-y-8 pb-20">
			{/* CABEÇALHO */}
			<div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
				<div>
					{filtroCartaoId !== "TODOS" && (
						<button onClick={() => setFiltroCartaoId("TODOS")} className="flex items-center text-sm font-bold text-slate-500 hover:text-indigo-600 dark:text-slate-400 mb-2 transition-colors cursor-pointer">
							<ChevronLeft size={16} /> Ver Todos os Cartões
						</button>
					)}
					<h1 className="text-2xl sm:text-4xl font-black text-slate-800 dark:text-slate-100 flex items-center gap-3">
						<FileText className="text-indigo-600 dark:text-indigo-400 shrink-0" size={32} />
						Faturas dos Cartões
					</h1>
					<p className="text-slate-500 dark:text-slate-400 mt-1 font-medium text-sm sm:text-base">
						Visualização mensal detalhada, controle de compras, renegociações e histórico.
					</p>
				</div>
				<div className="flex items-center gap-3">
					<button
						onClick={async () => {
							try {
								setLoading(true);
								await financeService.syncCardFaturas(userId);
								await loadData();
								toast.success("Faturas recalculadas e sincronizadas!");
							} catch (e) {
								toast.error("Erro ao sincronizar faturas");
							} finally {
								setLoading(false);
							}
						}}
						className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-5 py-3 rounded-2xl font-bold text-sm shadow-md transition-all cursor-pointer whitespace-nowrap"
					>
						<TrendingUp size={18} />
						Sincronizar
					</button>
				</div>
			</div>

			{/* TOOLBAR DE FILTROS MULTIDIMENSIONAIS (Cartão, Ano, Mês, Dia, Categoria, Status, Busca) */}
			<div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 shadow-sm space-y-4">
				<div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
					<div className="flex items-center gap-2 text-slate-800 dark:text-slate-100 font-black text-sm">
						<Filter size={18} className="text-indigo-600 dark:text-indigo-400" />
						<span>Filtros da Fatura</span>
					</div>
					<button
						onClick={limparFiltros}
						className="flex items-center gap-1.5 text-xs font-bold text-slate-400 hover:text-rose-500 transition-colors cursor-pointer"
					>
						<RotateCcw size={14} /> Redefinir Filtros
					</button>
				</div>

				<div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
					{/* Cartão */}
					<div className="space-y-1">
						<label className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400">Cartão</label>
						<select
							value={filtroCartaoId}
							onChange={(e) => setFiltroCartaoId(e.target.value)}
							className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
						>
							<option value="TODOS">Todos os Cartões</option>
							{cartoes.map(c => (
								<option key={c.id} value={c.id}>{c.nome}</option>
							))}
						</select>
					</div>

					{/* Ano */}
					<div className="space-y-1">
						<label className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400">Ano</label>
						<select
							value={filtroAno}
							onChange={(e) => setFiltroAno(e.target.value)}
							className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
						>
							<option value="TODOS">Todos os Anos</option>
							{anosDisponiveis.map(ano => (
								<option key={ano} value={ano}>{ano}</option>
							))}
						</select>
					</div>

					{/* Mês */}
					<div className="space-y-1">
						<label className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400">Mês</label>
						<select
							value={filtroMes}
							onChange={(e) => setFiltroMes(e.target.value)}
							className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
						>
							<option value="TODOS">Todos os Meses</option>
							{NOMES_MESES.map((nome, i) => {
								const val = String(i + 1).padStart(2, "0");
								return <option key={val} value={val}>{nome}</option>;
							})}
						</select>
					</div>

					{/* Dia */}
					<div className="space-y-1">
						<label className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400">Dia</label>
						<select
							value={filtroDia}
							onChange={(e) => setFiltroDia(e.target.value)}
							className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
						>
							<option value="TODOS">Todos os Dias</option>
							{Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, "0")).map(dia => (
								<option key={dia} value={dia}>Dia {dia}</option>
							))}
						</select>
					</div>

					{/* Categoria */}
					<div className="space-y-1">
						<label className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400">Categoria</label>
						<select
							value={filtroCategoria}
							onChange={(e) => setFiltroCategoria(e.target.value)}
							className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
						>
							<option value="TODAS">Todas Categorias</option>
							{categorias.map(cat => (
								<option key={cat} value={cat}>{cat}</option>
							))}
						</select>
					</div>

				</div>

				{/* Busca por texto */}
				<div className="relative">
					<Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
					<input
						type="text"
						value={termoBusca}
						onChange={(e) => setTermoBusca(e.target.value)}
						placeholder="Buscar compra ou estabelecimento na fatura..."
						className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl pl-10 pr-4 py-2.5 text-sm text-slate-800 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
					/>
				</div>
			</div>

			{/* VISÃO MENSAL: resumo por cartão + lançamentos por dia */}
				<div className="space-y-6">
					<div className="relative overflow-hidden bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
						<div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-500" />
						<div className="p-6 sm:p-7 space-y-6">
							{/* Navegação */}
							<div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
								<div className="flex items-center gap-3">
									<button onClick={() => navegarMes(-1)} disabled={!mesEspecifico} title="Fatura anterior"
										className="p-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-40">
										<ChevronLeft size={20} />
									</button>
									<div className="min-w-0">
										<p className="text-[11px] font-black uppercase tracking-[0.18em] text-slate-400">
											{filtroCartaoId === "TODOS" ? "Todos os cartões" : (cartaoPorId.get(filtroCartaoId)?.nome || "Cartão")}
										</p>
										<h2 className="text-2xl sm:text-3xl font-black text-slate-800 dark:text-slate-100 leading-tight">
											{mesEspecifico ? `Fatura de ${NOMES_MESES[parseInt(filtroMes, 10) - 1]} ${filtroAno}` : "Todas as faturas"}
										</h2>
										{mesEspecifico && (
											<p className="text-xs font-semibold text-slate-400 mt-0.5">
												Ciclo que fecha em {NOMES_MESES[parseInt(filtroMes, 10) - 1].toLowerCase()}
												{resumos.length === 1 && ` · vence em ${dataCurta(resumos[0].vencimento)}`}
											</p>
										)}
									</div>
									<button onClick={() => navegarMes(1)} disabled={!mesEspecifico} title="Próxima fatura"
										className="p-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-40">
										<ChevronRight size={20} />
									</button>
								</div>
								{ehFaturaAtual ? (
									<span className="self-start md:self-auto inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-black bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 ring-1 ring-indigo-500/30">
										<span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75 animate-ping" /><span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-500" /></span>
										Fatura atual
									</span>
								) : (
									<button onClick={irParaFaturaAtual}
										className="self-start md:self-auto inline-flex items-center gap-2 px-4 py-2 rounded-2xl text-xs font-black bg-indigo-600 hover:bg-indigo-700 text-white shadow-md transition-colors cursor-pointer">
										<Calendar size={14} /> Ir para a fatura atual
									</button>
								)}
							</div>

							{/* KPIs */}
							<div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
								<div className="p-5 rounded-2xl bg-gradient-to-br from-slate-50 to-white dark:from-slate-800/70 dark:to-slate-900 border border-slate-100 dark:border-slate-800">
									<p className="text-[10px] font-black uppercase tracking-wider text-slate-400">Valor da fatura</p>
									<h3 className="text-3xl font-black text-slate-800 dark:text-slate-100 mt-1 tabular-nums">{fmt(kpiTotalFaturado)}</h3>
									<span className="text-xs text-slate-400 mt-1 block">Compras − estornos · {itensDaFatura.length} lançamentos</span>
								</div>
								<div className="p-5 rounded-2xl bg-gradient-to-br from-emerald-50/70 to-white dark:from-emerald-950/30 dark:to-slate-900 border border-emerald-100 dark:border-emerald-900/40">
									<p className="text-[10px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Já pago</p>
									<h3 className="text-3xl font-black text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">{fmt(kpiTotalPago)}</h3>
									<span className="text-xs text-slate-400 mt-1 block">Pagamentos aplicados nesta fatura</span>
								</div>
								<div className={`p-5 rounded-2xl border ${kpiSaldoRestante > 0.01 ? "bg-gradient-to-br from-rose-50/70 to-white dark:from-rose-950/30 dark:to-slate-900 border-rose-100 dark:border-rose-900/40" : "bg-gradient-to-br from-emerald-50/70 to-white dark:from-emerald-950/30 dark:to-slate-900 border-emerald-100 dark:border-emerald-900/40"}`}>
									<p className={`text-[10px] font-black uppercase tracking-wider ${kpiSaldoRestante > 0.01 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>Falta pagar</p>
									<h3 className={`text-3xl font-black mt-1 tabular-nums ${kpiSaldoRestante > 0.01 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>{fmt(kpiSaldoRestante)}</h3>
									<span className="text-xs text-slate-400 mt-1 block">
										{kpiSaldoRestante > 0.01 ? (resumos.some((r) => r.status === "aberta") ? "Ainda pode receber compras" : "Aguardando pagamento") : "Nada a pagar"}
									</span>
								</div>
							</div>

							{/* Um bloco por cartão: período, fechamento, vencimento e progresso do pagamento */}
							{resumos.length > 0 && (
								<div className={`grid gap-4 ${resumos.length > 1 ? "md:grid-cols-2" : ""}`}>
									{resumos.map((r) => {
										const info = STATUS_INFO[r.status];
										const pct = r.total > 0 ? Math.min(100, (r.pago / r.total) * 100) : 0;
										const cor = r.card.cor_hex || "#6366f1";
										return (
											<div key={r.card.id} className="relative overflow-hidden rounded-2xl border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 p-5">
												<div className="absolute -right-10 -top-10 h-32 w-32 rounded-full opacity-20 blur-2xl" style={{ backgroundColor: cor }} />
												<div className="relative flex items-start justify-between gap-3">
													<div className="flex items-center gap-3 min-w-0">
														<div className="h-10 w-10 shrink-0 rounded-xl flex items-center justify-center text-white shadow-md" style={{ background: `linear-gradient(135deg, ${cor}, ${cor}aa)` }}>
															<CreditCard size={18} />
														</div>
														<div className="min-w-0">
															<p className="font-black text-slate-800 dark:text-slate-100 truncate">{r.card.nome}</p>
															<p className="text-xs font-semibold text-slate-400">{r.itens.length} lançamentos</p>
														</div>
													</div>
													<span className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-black ${info.classe}`}>{info.rotulo}</span>
												</div>
												<div className="relative mt-4 flex flex-wrap items-end justify-between gap-3">
													<div>
														<p className="text-2xl font-black text-slate-800 dark:text-slate-100 tabular-nums">{fmt(r.total)}</p>
														{r.creditos > 0 && (
															<p className="text-[11px] font-semibold text-slate-400">{fmt(r.compras)} em compras − {fmt(r.creditos)} em estornos</p>
														)}
													</div>
													<div className="flex items-center gap-2">
														{r.saldo > 0.01 && r.pago > 0 && (
															<p className="text-xs font-bold text-rose-500 tabular-nums">falta {fmt(r.saldo)}</p>
														)}
														{r.saldo > 0.01 && r.registro?.id && (r.status === "fechada" || r.status === "atrasada" || r.status === "parcial") && (
															<button
																onClick={() => marcarFaturaPaga(r)}
																className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
															>
																<CheckCircle2 size={13} /> Marcar paga
															</button>
														)}
													</div>
												</div>
												<div className="relative mt-3 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
													<div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
												</div>
												<div className="relative mt-4 grid grid-cols-1 sm:grid-cols-3 gap-2 text-center">
													{[
														{ rotulo: "Compras", valor: `${dataCurta(r.dataInicio)} – ${dataCurta(r.dataFim)}` },
														{ rotulo: hoje < r.fechamento ? "Fecha" : "Fechou", valor: dataCurta(r.fechamento) },
														{ rotulo: "Vence", valor: dataCurta(r.vencimento), destaque: r.status === "atrasada" || r.status === "fechada" },
													].map((x) => (
														<div key={x.rotulo} className="rounded-xl bg-white/70 dark:bg-slate-900/60 border border-slate-100 dark:border-slate-800 px-2 py-2">
															<p className="text-[10px] font-black uppercase tracking-wider text-slate-400">{x.rotulo}</p>
															<p className={`text-xs font-black tabular-nums ${x.destaque ? "text-rose-500" : "text-slate-700 dark:text-slate-200"}`}>{x.valor}</p>
														</div>
													))}
												</div>
											</div>
										);
									})}
								</div>
							)}
						</div>
					</div>

					{/* ACORDOS / RENEGOCIAÇÕES DE CARTÃO: faixa compacta, no mesmo estilo da fatura */}
					{renegociacoesVisiveis.length > 0 && (
						<div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
							<div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
								<h3 className="font-black text-sm text-slate-800 dark:text-slate-100 flex items-center gap-2">
									<AlertTriangle size={16} className="text-purple-500" />
									Acordos de cartão em andamento
								</h3>
								<button onClick={() => navigate("/dividas")}
									className="text-xs font-black text-purple-600 dark:text-purple-300 hover:underline inline-flex items-center gap-1 cursor-pointer">
									Ver em Dívidas <ChevronRight size={14} />
								</button>
							</div>
							<ul className="divide-y divide-slate-100 dark:divide-slate-800/60">
								{renegociacoesVisiveis.map((reneg) => {
									const parcelas = reneg.parcelas_divida || [];
									const total = parcelas.length || reneg.parcelas_totais || 1;
									const pagas = parcelas.filter((p: any) => p.status === "paga").length;
									const saldoDevedor = parcelas.length > 0
										? parcelas.filter((p: any) => p.status === "pendente").reduce((sum: number, p: any) => sum + Number(p.valor_esperado || 0), 0)
										: Number(reneg.valor_atual || reneg.valor_original || 0);
									const pct = Math.min(100, (pagas / total) * 100);
									return (
										<li key={reneg.id} className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6 px-6 py-4">
											<div className="min-w-0 flex-1">
												<p className="font-bold text-slate-800 dark:text-slate-100 truncate">{reneg.descricao || "Renegociação de cartão"}</p>
												<p className="text-xs font-medium text-slate-400 truncate">{reneg.instituicao || "Cartão de crédito"}</p>
											</div>
											<div className="sm:w-48">
												<div className="flex justify-between text-[11px] font-bold text-slate-400 mb-1">
													<span>Parcelas</span>
													<span className="tabular-nums">{pagas} de {total} pagas</span>
												</div>
												<div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
													<div className="h-full rounded-full bg-purple-500" style={{ width: `${pct}%` }} />
												</div>
											</div>
											<div className="sm:w-36 sm:text-right">
												<p className="text-[10px] font-black uppercase tracking-wider text-slate-400">Saldo devedor</p>
												<p className="font-black text-purple-600 dark:text-purple-300 tabular-nums whitespace-nowrap">{fmt(saldoDevedor)}</p>
											</div>
										</li>
									);
								})}
							</ul>
						</div>
					)}

					{/* LANÇAMENTOS, AGRUPADOS POR DIA */}
					<div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
						<div className="px-6 py-5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap justify-between items-center gap-2">
							<h3 className="font-black text-lg text-slate-800 dark:text-slate-100 flex items-center gap-2">
								<FileText size={20} className="text-indigo-500" />
								Lançamentos <span className="text-slate-400 font-bold">({lancamentosDoMes.length})</span>
							</h3>
							{filtrosDeListaAtivos && (
								<span className="text-xs font-bold text-amber-600 dark:text-amber-400">Lista filtrada · o valor da fatura acima continua completo</span>
							)}
						</div>

						{loading ? (
							<div className="flex justify-center p-16">
								<div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
							</div>
						) : lancamentosDoMes.length === 0 ? (
							<div className="text-center py-16 px-4">
								<CheckCircle2 size={48} className="mx-auto text-slate-300 dark:text-slate-700 mb-3" />
								<h4 className="text-lg font-black text-slate-800 dark:text-slate-200">Nenhum lançamento nesta fatura</h4>
								<p className="text-slate-400 text-sm max-w-md mx-auto mt-1 font-medium">
									Se você já comprou neste período, importe a fatura do cartão para trazer os lançamentos.
								</p>
							</div>
						) : (
							<div className="max-h-[680px] overflow-auto">
								{gruposPorDia.map(([dia, itens]) => {
									const somaDia = itens.reduce((a, t) => a + valorAssinado(t), 0);
									return (
										<div key={dia}>
											<div className="sticky top-0 z-10 flex justify-between items-center px-6 py-2 bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur border-y border-slate-100 dark:border-slate-800">
												<span className="text-[11px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">{diaExtenso(dia)}</span>
												<span className="text-[11px] font-black text-slate-400 tabular-nums">{fmt(somaDia)}</span>
											</div>
											<ul className="divide-y divide-slate-100 dark:divide-slate-800/60">
												{itens.map((t) => {
													const card = cartaoPorId.get(t.cartao_id);
													const cor = card?.cor_hex || "#6366f1";
													const parc = lerParcelaDaDescricao(t.descricao);
													const parcAtual = t.parcela_atual || parc?.atual;
													const parcTotal = t.total_parcelas || parc?.total;
													const credito = ehCredito(t);
													const nome = descricaoSemParcela(t.descricao || "") || t.descricao || "Lançamento";
													const catNome = t.categoria || t.categorias?.nome || "Outros";
													return (
														<li key={t.id} className="flex items-center gap-4 px-6 py-3.5 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors">
															<div className="h-10 w-10 shrink-0 rounded-xl flex items-center justify-center text-sm font-black"
																style={{ backgroundColor: `${credito ? "#10b981" : cor}1f`, color: credito ? "#10b981" : cor }}>
																{credito ? <RotateCcw size={16} /> : (nome.replace(/[^\p{L}\p{N}]/gu, "").charAt(0).toUpperCase() || "•")}
															</div>
															<div className="min-w-0 flex-1">
																<p className="font-bold text-slate-800 dark:text-slate-100 truncate">{nome}</p>
																<p className="text-xs font-medium text-slate-400 truncate">
																	{credito ? "Estorno / crédito" : catNome}
																	{filtroCartaoId === "TODOS" && card ? ` · ${card.nome}` : ""}
																	{t.isRenegociacao ? " · Acordo de cartão" : ""}
																	{t.status === "pendente" ? " · prevista" : ""}
																</p>
															</div>
															{parcTotal && Number(parcTotal) > 1 && (
																<span className="hidden sm:inline-flex px-2 py-0.5 rounded-lg text-[11px] font-black bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 tabular-nums">
																	{parcAtual || 1}/{parcTotal}
																</span>
															)}
															<span className={`w-28 text-right font-black tabular-nums whitespace-nowrap ${credito ? "text-emerald-600 dark:text-emerald-400" : "text-slate-800 dark:text-slate-100"}`}>
																{credito ? "− " : ""}{fmt(Math.abs(Number(t.valor) || 0))}
															</span>
														</li>
													);
												})}
											</ul>
										</div>
									);
								})}
								<div className="flex justify-between items-center px-6 py-4 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-700 font-black">
									<span className="text-sm text-slate-600 dark:text-slate-300">{filtrosDeListaAtivos ? "Total da lista filtrada" : "Total da fatura"}</span>
									<span className="text-base text-indigo-600 dark:text-indigo-400 tabular-nums">{fmt(lancamentosDoMes.reduce((a, t) => a + valorAssinado(t), 0))}</span>
								</div>
							</div>
						)}
					</div>
				</div>
		</motion.div>
	);
}
