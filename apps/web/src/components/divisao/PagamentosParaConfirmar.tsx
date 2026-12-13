import { useMemo, useState } from "react";
import { Check, CheckCheck, HandCoins, Loader2, X } from "lucide-react";

const moeda = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const lerMeta = (obs?: string | null): Record<string, any> => {
	try {
		return obs && obs.trim().startsWith("{") ? JSON.parse(obs) : {};
	} catch {
		return {};
	}
};

export interface PagamentoInformado {
	item: any;
	contato: { id: string; nome: string };
	valor: number;
	informadoEm: string;
	descricao: string;
	parcela?: string;
}

interface Props {
	/** Devedores como vêm de financeService.getDevedores (contato + itens) */
	devedores: any[];
	/** Abre o registro do recebimento (conta, data) já com o valor avisado */
	onConfirmar: (p: PagamentoInformado) => void;
	/** Confirma vários (ou todos) pagamentos avisados de uma vez */
	onConfirmarTodos?: (lista: PagamentoInformado[]) => void;
	onNaoRecebi: (p: PagamentoInformado) => Promise<void>;
}

/**
 * "Fulana avisou que pagou": cada item/parcela em que a outra pessoa apertou
 * "Paguei" e que ainda espera você confirmar. Confirmar registra o recebimento
 * (entrada na conta + baixa no item); "Não recebi" devolve o item para em aberto.
 */
export default function PagamentosParaConfirmar({ devedores, onConfirmar, onConfirmarTodos, onNaoRecebi }: Props) {
	const [recusando, setRecusando] = useState<string | null>(null);

	const pendentes = useMemo(() => {
		const lista: PagamentoInformado[] = [];
		for (const d of devedores || []) {
			for (const item of d.itens || []) {
				if (item.terceiro_pago) continue;
				const meta = lerMeta(item.observacao);
				const aviso = meta.pagamento_informado;
				if (!aviso) continue;
				const total = Number(meta.total_parcelas || meta.total_meses) || 0;
				const atual = Number(meta.parcela || meta.mes_numero) || 0;
				lista.push({
					item,
					contato: { id: d.contato.id, nome: d.contato.nome },
					valor: Number(aviso.valor) || 0,
					informadoEm: aviso.informado_em,
					descricao: String(meta.descricao_original || item.descricao || ""),
					parcela: total > 1 && atual ? `${atual}/${total}` : undefined,
				});
			}
		}
		return lista.sort((a, b) => String(a.item.data).localeCompare(String(b.item.data)));
	}, [devedores]);

	const { totalGeral, porPessoa } = useMemo(() => {
		const mapa = new Map<string, { contato: { id: string; nome: string }; itens: PagamentoInformado[]; total: number }>();
		let soma = 0;
		for (const p of pendentes) {
			soma += p.valor;
			const cur = mapa.get(p.contato.id) || { contato: p.contato, itens: [], total: 0 };
			cur.itens.push(p);
			cur.total = Math.round((cur.total + p.valor) * 100) / 100;
			mapa.set(p.contato.id, cur);
		}
		return {
			totalGeral: Math.round(soma * 100) / 100,
			porPessoa: Array.from(mapa.values()),
		};
	}, [pendentes]);

	if (pendentes.length === 0) return null;

	return (
		<section className="rounded-3xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 p-4 sm:p-5 space-y-3">
			<header className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
				<div className="flex items-center gap-2">
					<HandCoins size={18} className="text-amber-600 dark:text-amber-400 shrink-0" />
					<h2 className="text-sm font-black text-amber-900 dark:text-amber-100">
						Pagamentos para confirmar ({pendentes.length})
					</h2>
				</div>
				{pendentes.length > 1 && onConfirmarTodos && (
					<button
						type="button"
						onClick={() => onConfirmarTodos(pendentes)}
						className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer shrink-0">
						<CheckCheck size={15} />
						Aceitar todos ({pendentes.length} · {moeda(totalGeral)})
					</button>
				)}
			</header>
			<p className="text-xs text-amber-800/80 dark:text-amber-200/80">
				A pessoa avisou que pagou. Confira na sua conta: você pode aceitar todos de uma vez ou confirmar um por um.
			</p>
			{porPessoa.length > 1 && onConfirmarTodos && (
				<div className="flex flex-wrap gap-2">
					{porPessoa
						.filter((g) => g.itens.length > 1)
						.map((g) => (
							<button
								key={g.contato.id}
								type="button"
								onClick={() => onConfirmarTodos(g.itens)}
								className="px-3 py-1.5 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer">
								<CheckCheck size={13} />
								Aceitar todos de {g.contato.nome.split(" ")[0]} ({g.itens.length} · {moeda(g.total)})
							</button>
						))}
				</div>
			)}
			<ul className="divide-y divide-amber-200/70 dark:divide-amber-900/40">
				{pendentes.map((p) => (
					<li key={p.item.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
						<div className="min-w-0 flex-1">
							<p className="text-sm font-bold text-slate-800 dark:text-slate-100 truncate">
								{p.contato.nome.split(" ")[0]} pagou {moeda(p.valor)}
							</p>
							<p className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
								{p.descricao}
								{p.parcela && ` · parcela ${p.parcela}`}
								{" · "}vence {new Date(p.item.data + "T12:00:00").toLocaleDateString("pt-BR")}
								{p.informadoEm && ` · avisou em ${new Date(p.informadoEm).toLocaleDateString("pt-BR")}`}
							</p>
						</div>
						<div className="flex gap-2 shrink-0">
							<button
								onClick={() => onConfirmar(p)}
								className="flex-1 sm:flex-none px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer">
								<Check size={13} /> Confirmar
							</button>
							<button
								onClick={async () => {
									if (!window.confirm(`Dizer a ${p.contato.nome.split(" ")[0]} que você não recebeu ${moeda(p.valor)}?`)) return;
									setRecusando(p.item.id);
									await onNaoRecebi(p);
									setRecusando(null);
								}}
								disabled={recusando === p.item.id}
								className="flex-1 sm:flex-none px-3 py-1.5 rounded-xl border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 text-xs font-bold flex items-center justify-center gap-1 cursor-pointer">
								{recusando === p.item.id ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />} Não recebi
							</button>
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}
