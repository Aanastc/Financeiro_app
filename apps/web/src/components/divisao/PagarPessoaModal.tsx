import { useMemo, useState } from "react";
import { toast } from "react-hot-toast";
import { Check, X } from "lucide-react";
import InputMoeda, { lerMoeda } from "../InputMoeda";
import { recebimentosDivisaoService } from "../../../../../packages/services/recebimentos-divisao.service";
import { notificacoesService } from "../../../../../packages/services/notificacoes.service";
import { hojeISO } from "../../../../../packages/utils/datas";
import type { ItemPessoa } from "../../lib/divisaoPessoas";

const moeda = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const ddmmaa = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR");
const cent = (v: number) => Math.round(v * 100) / 100;

/**
 * "Paguei R$ 563,90 ao Claudiney": um valor só que quita o que você deve à
 * pessoa, dos vencimentos mais antigos para os mais novos.
 */
export default function PagarPessoaModal(props: {
	userId: string;
	contato: { id: string; nome: string };
	/** O que você deve à pessoa e ainda está em aberto */
	itens: ItemPessoa[];
	onClose: () => void;
	onSalvo: () => void;
}) {
	const itens = useMemo(
		() =>
			[...props.itens]
				.filter(
					(i) =>
						i.aberto > 0.004 &&
						!i.recusado &&
						!i.pagamentoInformado &&
						(!i.opcional || i.resposta === "aceita"),
				)
				.sort((a, b) => a.data.localeCompare(b.data) || a.id.localeCompare(b.id)),
		[props.itens],
	);
	const temCompartilhados = itens.some((i) => i.compartilhado);
	const soCompartilhados = itens.length > 0 && itens.every((i) => i.compartilhado);
	const hoje = hojeISO();
	const vencidos = cent(itens.filter((i) => i.data <= hoje).reduce((s, i) => s + i.aberto, 0));
	const total = cent(itens.reduce((s, i) => s + i.aberto, 0));
	const sugerido = vencidos > 0 ? vencidos : itens[0]?.aberto || 0;
	const [valor, setValor] = useState(sugerido ? sugerido.toLocaleString("pt-BR", { minimumFractionDigits: 2 }) : "");
	const [data, setData] = useState(hoje);
	const [salvando, setSalvando] = useState(false);
	const primeiro = props.contato.nome.split(" ")[0];

	// Prévia: como o valor se espalha pelos itens
	const v = lerMoeda(valor);
	const previa = useMemo(() => {
		let resta = cent(v);
		return itens.map((i) => {
			const usar = cent(Math.max(0, Math.min(resta, i.aberto)));
			resta = cent(resta - usar);
			return { i, usar, quita: usar >= i.aberto - 0.004 && usar > 0 };
		});
	}, [itens, v]);
	const sobra = cent(Math.max(0, v - total));

	// Atalhos: somas acumuladas (1ª parcela, 1ª+2ª...) para achar o valor transferido
	const atalhos = useMemo(() => {
		const out: { rotulo: string; valor: number }[] = [];
		let soma = 0;
		itens.slice(0, 4).forEach((i, k) => {
			soma = cent(soma + i.aberto);
			out.push({ rotulo: k === 0 ? "1º item" : `${k + 1} primeiros`, valor: soma });
		});
		if (itens.length > 4) out.push({ rotulo: "tudo", valor: total });
		return out;
	}, [itens, total]);

	const salvar = async () => {
		if (!(v > 0)) return toast.error("Informe quanto você pagou.");
		const selecionados = previa.filter((p) => p.usar > 0.004);
		if (selecionados.length === 0) return toast.error("Nenhum item elegível para pagamento.");
		setSalvando(true);
		try {
			const proprios = selecionados.filter((p) => !p.i.compartilhado);
			const compartilhados = selecionados.filter((p) => p.i.compartilhado);

			let avisados = 0;
			let erroCompartilhado = "";
			for (const p of compartilhados) {
				const res: any = await notificacoesService.informarPagamento(p.i.id, p.usar);
				if (res?.ok) {
					avisados++;
				} else {
					const motivos: Record<string, string> = {
						valor_maior: `O valor passa do que falta em "${p.i.descricao}".`,
						responder_antes: `Aceite a cobrança opcional "${p.i.descricao}" antes de pagar.`,
						ja_quitado: `"${p.i.descricao}" já está quitado.`,
						recusada: `"${p.i.descricao}" foi recusada.`,
					};
					erroCompartilhado = motivos[res?.motivo] || res?.motivo || "Não foi possível avisar o pagamento.";
				}
			}

			let resProprios: { aplicado: number; quitados: number; parciais: number; sobra: number } | null = null;
			if (proprios.length > 0) {
				const somaProprios = cent(proprios.reduce((s, p) => s + p.usar, 0));
				resProprios = await recebimentosDivisaoService.registrarPagamentoFeito(props.userId, {
					contatoId: props.contato.id,
					valor: somaProprios,
					data,
					itemIds: proprios.map((p) => p.i.id),
					limites: Object.fromEntries(proprios.map((p) => [p.i.id, p.i.aberto])),
				});
			}

			if (avisados > 0 && resProprios) {
				toast.success(`Pagamento registrado e ${avisados} item(ns) avisado(s) a ${primeiro} para confirmação.`);
			} else if (avisados > 0) {
				toast.success(`${primeiro} foi avisada(o) do pagamento de ${avisados} item(ns) e vai confirmar o recebimento.`);
			} else if (resProprios) {
				const partes = [`${resProprios.quitados} quitado(s)`];
				if (resProprios.parciais) partes.push(`${resProprios.parciais} parcial`);
				toast.success(`Pagamento de ${moeda(resProprios.aplicado)} a ${primeiro}: ${partes.join(", ")}.`);
			} else if (erroCompartilhado) {
				toast.error(erroCompartilhado);
				return;
			}

			if (sobra > 0.009) toast(`Sobrou ${moeda(sobra)} além do que você devia a ${primeiro}.`, { icon: "ℹ️" });
			props.onSalvo();
		} catch (e: any) {
			toast.error(e?.message || "Não foi possível registrar o pagamento.");
		} finally {
			setSalvando(false);
		}
	};

	return (
		<div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[120] flex items-center justify-center p-2 sm:p-4 overflow-y-auto" role="dialog" aria-modal="true">
			<div className="bg-white dark:bg-slate-900 w-full max-w-md rounded-3xl shadow-2xl border border-slate-100 dark:border-slate-800 p-5 sm:p-6 space-y-4 my-auto">
				<div className="flex items-start justify-between gap-2">
					<div>
						<h2 className="text-lg font-black text-slate-800 dark:text-slate-100">Paguei a {primeiro}</h2>
						<p className="text-xs font-semibold text-slate-500">
							Você deve {moeda(total)}
							{vencidos > 0 && vencidos < total ? ` · ${moeda(vencidos)} já venceu` : ""}. O valor quita do mais antigo para o mais novo.
						</p>
					</div>
					<button onClick={props.onClose} className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						<X size={18} />
					</button>
				</div>

				<div className="grid grid-cols-2 gap-3">
					<label>
						<span className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Quanto você transferiu</span>
						<InputMoeda
							value={valor}
							onChange={setValor}
							autoFocus
							className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm font-black text-slate-800 dark:text-slate-100 outline-none focus:border-rose-500"
						/>
					</label>
					<label>
						<span className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Data</span>
						<input
							type="date"
							value={data}
							onChange={(e) => setData(e.target.value)}
							className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 outline-none focus:border-rose-500"
						/>
					</label>
				</div>

				{atalhos.length > 1 && (
					<div className="flex flex-wrap gap-1.5">
						{atalhos.map((a) => (
							<button
								key={a.rotulo}
								type="button"
								onClick={() => setValor(a.valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 }))}
								className={`text-[11px] font-black px-2.5 py-1 rounded-full border cursor-pointer ${
									Math.abs(a.valor - v) < 0.005
										? "bg-rose-600 border-rose-600 text-white"
										: "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-rose-400"
								}`}>
								{a.rotulo} · {moeda(a.valor)}
							</button>
						))}
					</div>
				)}

				<div className="rounded-2xl border border-slate-100 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
					{previa.map(({ i, usar, quita }) => (
						<div key={i.id} className={`flex items-center gap-2 px-3 py-2 text-xs ${usar > 0 ? "" : "opacity-50"}`}>
							<span className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${quita ? "bg-emerald-500 text-white" : usar > 0 ? "bg-amber-400 text-white" : "bg-slate-100 dark:bg-slate-800"}`}>
								{quita && <Check size={12} />}
							</span>
							<span className="flex-1 min-w-0">
								<span className="block font-bold text-slate-700 dark:text-slate-200 truncate">{i.descricao}</span>
								<span className="text-[11px] text-slate-400">
									{ddmmaa(i.data)} · em aberto {moeda(i.aberto)}
									{i.abatido > 0.004 ? ` (já abatido ${moeda(i.abatido)})` : ""}
								</span>
							</span>
							<span className={`font-black shrink-0 ${quita ? "text-emerald-600" : usar > 0 ? "text-amber-600" : "text-slate-400"}`}>
								{usar > 0 ? (quita ? "quita" : `${moeda(usar)} parcial`) : "—"}
							</span>
						</div>
					))}
				</div>

				{sobra > 0.009 && (
					<p className="text-[11px] font-bold text-amber-600">
						{moeda(sobra)} a mais do que você deve a {primeiro}: essa sobra não é registrada.
					</p>
				)}

				{temCompartilhados && (
					<p className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
						{soCompartilhados
							? `${primeiro} receberá o aviso de pagamento no app para confirmar o recebimento.`
							: `Itens lançados por ${primeiro} serão enviados como aviso de pagamento para confirmação.`}
					</p>
				)}

				<div className="flex gap-2 justify-end">
					<button onClick={props.onClose} className="px-4 py-2.5 rounded-xl font-black text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						Cancelar
					</button>
					<button
						onClick={salvar}
						disabled={salvando || !(v > 0) || itens.length === 0}
						className="px-5 py-2.5 rounded-xl font-black text-sm bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-60 cursor-pointer">
						{salvando ? "Enviando..." : soCompartilhados ? `Avisar ${primeiro}` : "Confirmar pagamento"}
					</button>
				</div>
			</div>
		</div>
	);
}
