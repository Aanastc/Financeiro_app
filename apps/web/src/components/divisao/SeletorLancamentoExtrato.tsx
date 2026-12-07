import { useEffect, useMemo, useState } from "react";
import { supabase } from "../../../../../packages/services/supabase";

interface Lancamento {
	id: string;
	data: string;
	descricao: string;
	valor: number;
	conta_id: string | null;
	cartao_id: string | null;
}

interface Props {
	/** Data da compra (AAAA-MM-DD) */
	data: string;
	/** Valor da compra inteira */
	valor: number;
	value: string | null;
	onChange: (id: string | null) => void;
	/** "conta": só Pix/débito; "cartao": só cartão; sem valor: os dois */
	origem?: "conta" | "cartao";
}

type Filtro = "valor" | "data" | "todos";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBR = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR");
const dataValida = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
const somarDias = (iso: string, n: number) => new Date(new Date(`${iso}T12:00:00`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const semAcento = (s: string) =>
	(s || "")
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase();

/**
 * "Qual lançamento do extrato é esta compra?": já abre mostrando só os gastos com
 * o mesmo valor (ou, se não houver, os da mesma data) e permite pesquisar pela
 * descrição. Ligar evita contar a compra duas vezes.
 */
export default function SeletorLancamentoExtrato({ data, valor, value, onChange, origem }: Props) {
	const [proximos, setProximos] = useState<Lancamento[]>([]);
	const [achadosBusca, setAchadosBusca] = useState<Lancamento[]>([]);
	const [selecionado, setSelecionado] = useState<Lancamento | null>(null);
	const [busca, setBusca] = useState("");
	const [filtro, setFiltro] = useState<Filtro | null>(null);
	const [carregando, setCarregando] = useState(false);

	// Devolve a consulta dentro de um objeto: a consulta do Supabase é "thenable" e,
	// devolvida direto por uma função async, seria executada antes dos filtros.
	const consultaBase = async () => {
		const { data: auth } = await supabase.auth.getUser();
		if (!auth.user) return null;
		let q = supabase
			.from("transacoes")
			.select("id, data, descricao, valor, conta_id, cartao_id")
			.eq("usuario_id", auth.user.id)
			.eq("tipo", "DESPESA")
			.eq("terceiro", false)
			.or("observacao.is.null,observacao.not.ilike.%is_split%");
		if (origem === "conta") q = q.not("conta_id", "is", null);
		if (origem === "cartao") q = q.not("cartao_id", "is", null);
		return { q };
	};

	// Gastos de até 15 dias antes/depois da compra
	useEffect(() => {
		if (!dataValida(data)) return;
		let ativo = true;
		setCarregando(true);
		(async () => {
			try {
				const base = await consultaBase();
				if (!base) return;
				const { data: linhas, error } = await base.q.gte("data", somarDias(data, -15)).lte("data", somarDias(data, 15)).limit(300);
				if (error) console.warn("[Seletor do extrato]", error.message);
				if (ativo) setProximos((linhas || []).map((t: any) => ({ ...t, valor: Number(t.valor) || 0 })));
			} catch (e) {
				console.warn("[Seletor do extrato]", e);
			} finally {
				if (ativo) setCarregando(false);
			}
		})();
		return () => {
			ativo = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [data, origem]);

	// Pesquisa pela descrição em um intervalo maior (±90 dias)
	useEffect(() => {
		const termo = busca.trim();
		if (termo.length < 2) {
			setAchadosBusca([]);
			return;
		}
		let ativo = true;
		const t = setTimeout(async () => {
			const consulta = await consultaBase().catch(() => null);
			if (!consulta) return;
			const base = dataValida(data) ? data : new Date().toISOString().slice(0, 10);
			const { data: linhas } = await consulta.q
				.ilike("descricao", `%${termo.replace(/[%_,()]/g, " ")}%`)
				.gte("data", somarDias(base, -90))
				.lte("data", somarDias(base, 90))
				.order("data", { ascending: false })
				.limit(50);
			if (ativo) setAchadosBusca((linhas || []).map((x: any) => ({ ...x, valor: Number(x.valor) || 0 })));
		}, 300);
		return () => {
			ativo = false;
			clearTimeout(t);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [busca, data, origem]);

	// Mantém o item escolhido visível mesmo se sair da lista
	useEffect(() => {
		if (!value) setSelecionado(null);
		else {
			const achado = [...proximos, ...achadosBusca].find((t) => t.id === value);
			if (achado) setSelecionado(achado);
		}
	}, [value, proximos, achadosBusca]);

	const mesmoValor = (t: Lancamento) => valor > 0 && Math.abs(t.valor - valor) < 0.01;
	const mesmaData = (t: Lancamento) => t.data.slice(0, 10) === data;

	const qtdValor = proximos.filter(mesmoValor).length;
	const qtdData = proximos.filter(mesmaData).length;
	// Sem escolha manual: abre no filtro que tiver resultado
	const filtroAtivo: Filtro = filtro ?? (qtdValor ? "valor" : qtdData ? "data" : "todos");

	const lista = useMemo(() => {
		const termo = semAcento(busca.trim());
		const dias = (d: string) =>
			dataValida(data) ? Math.abs(new Date(`${d.slice(0, 10)}T12:00:00`).getTime() - new Date(`${data}T12:00:00`).getTime()) / 86_400_000 : 0;
		let base: Lancamento[];
		if (termo.length >= 2) {
			const juntos = new Map<string, Lancamento>();
			[...proximos, ...achadosBusca].forEach((t) => juntos.set(t.id, t));
			base = [...juntos.values()].filter((t) => semAcento(t.descricao).includes(termo));
		} else if (filtroAtivo === "valor") base = proximos.filter(mesmoValor);
		else if (filtroAtivo === "data") base = proximos.filter(mesmaData);
		else base = proximos;
		return [...base].sort((a, b) => Math.abs(a.valor - valor) * 10 + dias(a.data) - (Math.abs(b.valor - valor) * 10 + dias(b.data))).slice(0, 30);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [busca, filtroAtivo, proximos, achadosBusca, valor, data]);

	const chip = (f: Filtro, rotulo: string) => (
		<button
			type="button"
			onClick={() => {
				setFiltro(f);
				setBusca("");
			}}
			className={`px-2.5 py-1 rounded-full text-[10px] font-black transition-colors ${
				filtroAtivo === f && !busca.trim()
					? "bg-violet-600 text-white"
					: "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
			}`}>
			{rotulo}
		</button>
	);

	return (
		<div className="space-y-1.5">
			<span className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
				Qual lançamento do extrato é esta compra? <span className="normal-case font-semibold">(opcional)</span>
			</span>

			{selecionado && value ? (
				<div className="flex items-center gap-2 rounded-xl border border-emerald-400/60 bg-emerald-50 dark:bg-emerald-500/10 px-3 py-2">
					<div className="flex-1 min-w-0">
						<p className="text-xs font-black text-slate-800 dark:text-slate-100 truncate">{selecionado.descricao}</p>
						<p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
							{dataBR(selecionado.data)} · {brl(selecionado.valor)}
						</p>
					</div>
					<button
						type="button"
						onClick={() => onChange(null)}
						className="text-[10px] font-black text-violet-600 dark:text-violet-300 hover:underline shrink-0">
						Trocar / desligar
					</button>
				</div>
			) : (
				<div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 space-y-2">
					<input
						value={busca}
						onChange={(e) => setBusca(e.target.value)}
						placeholder="Pesquisar pela descrição (ex.: mercado, uber)"
						className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-violet-500"
					/>
					<div className="flex flex-wrap gap-1.5">
						{chip("valor", `Mesmo valor${valor > 0 ? ` (${brl(valor)})` : ""} · ${qtdValor}`)}
						{chip("data", `Mesma data${dataValida(data) ? ` (${dataBR(data)})` : ""} · ${qtdData}`)}
						{chip("todos", `±15 dias · ${proximos.length}`)}
					</div>
					<div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
						{carregando && !proximos.length ? (
							<p className="text-[11px] text-slate-400 px-1 py-2">Carregando…</p>
						) : lista.length === 0 ? (
							<p className="text-[11px] text-slate-400 px-1 py-2">
								{busca.trim().length >= 2 ? "Nada com esse nome perto dessa data." : "Nenhum gasto nesse filtro. Tente outro ou pesquise."}
							</p>
						) : (
							lista.map((t) => (
								<button
									type="button"
									key={t.id}
									onClick={() => {
										setSelecionado(t);
										onChange(t.id);
									}}
									className="w-full flex items-center gap-2 px-1.5 py-1.5 text-left rounded-lg hover:bg-violet-50 dark:hover:bg-violet-500/10">
									<span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 w-20 shrink-0">{dataBR(t.data)}</span>
									<span className="flex-1 min-w-0 text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{t.descricao}</span>
									<span className={`text-xs font-black shrink-0 ${mesmoValor(t) ? "text-emerald-600 dark:text-emerald-400" : "text-slate-700 dark:text-slate-200"}`}>
										{brl(t.valor)}
									</span>
								</button>
							))
						)}
					</div>
				</div>
			)}
		</div>
	);
}
