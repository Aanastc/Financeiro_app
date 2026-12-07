import { useMemo, useState, type ReactNode } from "react";
import { CalendarDays, CheckCircle2, ChevronDown } from "lucide-react";

const moeda = (v: number) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBR = (iso: string) => {
	if (/^\d{4}-\d{2}$/.test(iso)) {
		const [ano, mes] = iso.split("-").map(Number);
		const nomeMes = new Date(ano, mes - 1, 1).toLocaleDateString("pt-BR", { month: "long" });
		return `${nomeMes.charAt(0).toUpperCase() + nomeMes.slice(1)} de ${ano}`;
	}
	return new Date(`${iso}T12:00:00`).toLocaleDateString("pt-BR");
};

export interface ResumoGrupoData {
	total: number;
	detalhe?: ReactNode;
	quitado?: boolean;
	/** Valor customizado à direita (ex.: valor líquido restante com valor anterior riscado) */
	valorRender?: ReactNode;
}

interface Props<T> {
	itens: T[];
	/** Data AAAA-MM-DD do item */
	dataDe: (item: T) => string;
	resumo: (itens: T[]) => ResumoGrupoData;
	/** `dentroDoGrupo` = item listado sob o cabeçalho de uma data (a ação já está no cabeçalho) */
	renderItem: (item: T, dentroDoGrupo: boolean) => ReactNode;
	/** Botão/selo à direita do cabeçalho do grupo (ex.: "Registrar pagamento") */
	acao?: (itens: T[]) => ReactNode;
	ordem?: "asc" | "desc";
	/** Quantos grupos mostrar antes do "ver mais" */
	limite?: number;
	compacto?: boolean;
	/** Cabeçalho opcional de colunas exibido acima da lista (ex.: Total / Sua parte / Saldo) */
	cabecalho?: ReactNode;
	/** Comparador opcional para ordenar os itens dentro de cada data */
	ordenarItens?: (a: T, b: T) => number;
	/** Mostra todos os meses abertos (ex.: durante uma busca) */
	abrirTodos?: boolean;
	/** Item já quitado: aparece apagado e, com `separarQuitados`, vai para a seção de quitados */
	itemQuitado?: (item: T) => boolean;
	/** Junta os meses/itens quitados numa seção recolhida no fim da lista */
	separarQuitados?: boolean;
}

/**
 * Agrupa lançamentos pela data de vencimento: uma compra de 30 itens em 6x vira
 * 6 linhas (uma por mês) em vez de 180. Cada linha abre os itens daquele mês.
 * Um grupo com um item só é mostrado direto, sem cabeçalho.
 */
export default function ListaPorData<T>({ itens, dataDe, resumo, renderItem, acao, ordem = "asc", limite, compacto, cabecalho, ordenarItens, abrirTodos, itemQuitado, separarQuitados }: Props<T>) {
	const [abertos, setAbertos] = useState<Set<string>>(new Set());
	const [verTudo, setVerTudo] = useState(false);
	const [verQuitados, setVerQuitados] = useState(false);

	const grupos = useMemo(() => {
		const mapa = new Map<string, T[]>();
		for (const i of itens) {
			const d = dataDe(i);
			mapa.set(d, [...(mapa.get(d) || []), i]);
		}
		const lista = [...mapa.entries()].map(([data, itensGrupo]) => ({
			data,
			itens: ordenarItens ? [...itensGrupo].sort(ordenarItens) : itensGrupo,
		}));
		lista.sort((a, b) => (ordem === "asc" ? a.data.localeCompare(b.data) : b.data.localeCompare(a.data)));
		return lista;
	}, [itens, dataDe, ordem, ordenarItens]);

	// Mês quitado = todos os itens quitados (ou o resumo diz que está quitado)
	const grupoQuitado = (g: { itens: T[] }) =>
		g.itens.length === 1 ? Boolean(itemQuitado?.(g.itens[0])) : Boolean(resumo(g.itens).quitado) || (Boolean(itemQuitado) && g.itens.every((i) => itemQuitado!(i)));

	type Bloco = { data: string; itens: T[]; listar: T[]; parcial?: boolean };
	// Em aberto: o mês mostra só os itens que faltam (o cabeçalho continua com o mês inteiro).
	// Quitados: meses inteiros quitados + os itens já quitados dos meses em aberto.
	const { emAberto, quitados } = useMemo(() => {
		const abertosL: Bloco[] = [];
		const quitadosL: Bloco[] = [];
		for (const g of grupos) {
			if (!separarQuitados) {
				abertosL.push({ ...g, listar: g.itens });
				continue;
			}
			if (grupoQuitado(g)) {
				quitadosL.push({ ...g, listar: g.itens });
				continue;
			}
			const pagos = itemQuitado ? g.itens.filter((x) => itemQuitado(x)) : [];
			const faltam = itemQuitado ? g.itens.filter((x) => !itemQuitado(x)) : g.itens;
			abertosL.push({ ...g, listar: faltam });
			if (pagos.length) quitadosL.push({ data: g.data, itens: pagos, listar: pagos, parcial: true });
		}
		return { emAberto: abertosL, quitados: quitadosL };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [grupos, separarQuitados, itemQuitado, resumo]);
	const totalQuitados = quitados.reduce((s, g) => s + g.itens.length, 0);
	const visiveis = limite && !verTudo ? emAberto.slice(0, limite) : emAberto;
	const alternar = (d: string) =>
		setAbertos((prev) => {
			const novo = new Set(prev);
			if (novo.has(d)) novo.delete(d);
			else novo.add(d);
			return novo;
		});

	return (
		<div>
			{cabecalho}
			<div className={compacto ? "space-y-1.5" : "divide-y divide-slate-100 dark:divide-slate-800"}>
			{visiveis.length === 0 && quitados.length > 0 && (
				<p className="py-4 text-center text-xs font-semibold text-emerald-600 dark:text-emerald-400">Tudo quitado por aqui.</p>
			)}
			{visiveis.map((g) => renderGrupo(g, false))}
			{limite && emAberto.length > limite && (
				<button
					type="button"
					onClick={() => setVerTudo((v) => !v)}
					className="w-full pt-2 text-[11px] font-bold text-purple-600 dark:text-purple-400 hover:underline cursor-pointer">
					{verTudo ? "Mostrar menos" : `Ver mais ${emAberto.length - limite} data(s)`}
				</button>
			)}
			</div>
			{quitados.length > 0 && (
				<div className="mt-3 border-t border-emerald-200/70 dark:border-emerald-900/50">
					<button
						type="button"
						onClick={() => setVerQuitados((v) => !v)}
						aria-expanded={verQuitados || Boolean(abrirTodos)}
						className="w-full flex items-center gap-2 my-2 px-3 py-2.5 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/50 text-left cursor-pointer">
						<CheckCircle2 size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
						<span className="flex-1 text-xs font-black text-emerald-800 dark:text-emerald-300">
							Quitados · {totalQuitados} {totalQuitados === 1 ? "item" : "itens"}
						</span>
						<span className="text-[11px] font-bold text-emerald-700/80 dark:text-emerald-400/80">{verQuitados || abrirTodos ? "esconder" : "mostrar"}</span>
						<ChevronDown size={15} className={`text-emerald-600 transition-transform ${verQuitados || abrirTodos ? "rotate-180" : ""}`} />
					</button>
					{(verQuitados || abrirTodos) && (
						// Sem recuo lateral: as colunas continuam alinhadas com o cabeçalho da lista
						<div className="divide-y divide-slate-100 dark:divide-slate-800">{quitados.map((g) => renderGrupo(g, true))}</div>
					)}
				</div>
			)}
		</div>
	);

	function renderGrupo(g: Bloco, naSecaoQuitados: boolean) {
		const chave = `${naSecaoQuitados ? "q" : "a"}:${g.data}`;
		const apagado = naSecaoQuitados;
		if (g.itens.length === 1)
			return (
				<div key={chave} className={apagado ? "opacity-60 hover:opacity-100 transition-opacity" : ""}>
					{renderItem(g.itens[0], false)}
				</div>
			);
		const r = resumo(g.itens);
		const aberto = Boolean(abrirTodos) || abertos.has(chave);
		const qtdQuitados = g.itens.length - g.listar.length;
		return (
			<div
				key={chave}
				className={`${compacto ? "rounded-xl border border-slate-200/70 dark:border-slate-700/60" : "py-2"} ${apagado ? "opacity-60 hover:opacity-100 transition-opacity" : ""}`}>
				<div className={`flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${compacto ? "p-2" : "py-2.5"}`}>
					<button
						type="button"
						onClick={() => alternar(chave)}
						aria-expanded={aberto}
						className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer group">
						{!compacto && (
							<span
								className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
									apagado
										? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400"
										: "bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400"
								}`}>
								{apagado ? <CheckCircle2 size={17} /> : <CalendarDays size={17} />}
							</span>
						)}
						<span className="min-w-0 flex-1">
							<span className={`flex flex-wrap items-center gap-x-1.5 font-black text-slate-800 dark:text-slate-100 ${compacto ? "text-[11px]" : "text-sm"}`}>
								<span>
									{dataBR(g.data)} · {g.itens.length} {g.parcial ? "quitados" : "itens"}
								</span>
								<ChevronDown
									size={15}
									className={`shrink-0 text-slate-400 transition-transform group-hover:text-slate-600 dark:group-hover:text-slate-200 ${aberto ? "rotate-180" : ""}`}
								/>
								{r.quitado && !g.parcial && <span className="ml-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">quitado</span>}
								{!naSecaoQuitados && qtdQuitados > 0 && (
									<span className="ml-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
										{qtdQuitados} quitado{qtdQuitados > 1 ? "s" : ""} na seção abaixo
									</span>
								)}
							</span>
							{r.detalhe && !g.parcial && <span className="block text-[11px] text-slate-500 dark:text-slate-400">{r.detalhe}</span>}
						</span>
					</button>
					<div className="flex flex-col sm:flex-row sm:items-center justify-between lg:justify-end gap-3 shrink-0">
						{r.valorRender ? (
							r.valorRender
						) : (
							<span className={`font-black tabular-nums text-slate-900 dark:text-slate-100 ${compacto ? "text-[11px]" : "text-sm"}`}>
								{moeda(r.total)}
							</span>
						)}
						<div className={`flex items-center justify-end gap-2 shrink-0 ${cabecalho ? "lg:w-[196px]" : ""}`}>
							{/* Itens quitados de um mês em aberto: o botão do mês fica só lá em cima */}
							{!g.parcial && acao?.(g.itens)}
						</div>
					</div>
				</div>
				{aberto && (
					<div className={`border-l-2 border-purple-200 dark:border-purple-900/60 ${compacto ? "mx-2 mb-2 pl-2" : "ml-5 pl-4"}`}>
						{g.listar.map((i, idx) => (
							<div key={idx}>{renderItem(i, Boolean(acao))}</div>
						))}
						{g.listar.length === 0 && <p className="py-2 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">Tudo deste mês está na seção de quitados.</p>}
					</div>
				)}
			</div>
		);
	}
}
