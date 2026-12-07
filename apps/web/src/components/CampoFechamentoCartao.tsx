import { CalendarClock } from "lucide-react";

/** Bancos conhecidos por fechar a fatura N dias antes do vencimento (o dia do fechamento muda todo mês) */
const BANCOS_DIAS_ANTES: { re: RegExp; dias: number; nome: string }[] = [{ re: /\bnu\s*bank\b|\bnubank\b|\bnu\b|roxinho/i, dias: 7, nome: "Nubank" }];

export function sugestaoDiasAntes(texto: string): { dias: number; nome: string } | null {
	const b = BANCOS_DIAS_ANTES.find((x) => x.re.test(texto || ""));
	return b ? { dias: b.dias, nome: b.nome } : null;
}

/** Dia aproximado do fechamento (só para exibir/compatibilidade quando fecha N dias antes) */
export function diaFechamentoAproximado(vencimentoDia: number, diasAntes: number): number {
	const d = new Date(2026, 0, Math.max(1, vencimentoDia) + 31); // um mês de 31 dias como base
	d.setDate(d.getDate() - diasAntes);
	return d.getDate();
}

/**
 * Como a fatura fecha: num dia fixo do mês (ex.: dia 3) ou N dias antes do
 * vencimento (ex.: Nubank, 7 dias: vence dia 4 → fecha 28/10, 27/11, 25/02...).
 * `diasAntes` vazio = dia fixo.
 */
export default function CampoFechamentoCartao(props: {
	diasAntes: string;
	onDiasAntes: (v: string) => void;
	/** Nome/banco do cartão, para sugerir a regra do banco */
	textoBanco?: string;
}) {
	const antes = props.diasAntes !== "";
	const sugestao = sugestaoDiasAntes(props.textoBanco || "");
	const opcao = (ativo: boolean) =>
		`flex-1 px-3 py-2 rounded-xl text-xs font-black border cursor-pointer transition-all ${
			ativo
				? "bg-indigo-600 text-white border-indigo-600"
				: "bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400"
		}`;
	return (
		<div className="space-y-2">
			<label className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-2 flex items-center gap-1">
				<CalendarClock size={12} /> Como a fatura fecha
			</label>
			<div className="flex gap-2">
				<button type="button" onClick={() => props.onDiasAntes("")} className={opcao(!antes)}>
					Num dia fixo do mês
				</button>
				<button type="button" onClick={() => props.onDiasAntes(String(sugestao?.dias || 7))} className={opcao(antes)}>
					X dias antes do vencimento
				</button>
			</div>
			{antes && (
				<div className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
					Fecha
					<input
						type="number"
						min={1}
						max={27}
						value={props.diasAntes}
						onChange={(e) => props.onDiasAntes(String(Math.max(1, Math.min(27, parseInt(e.target.value.replace(/\D/g, "")) || 1))))}
						className="w-16 p-2 bg-slate-50 dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 text-center font-black outline-none focus:border-indigo-500"
					/>
					dias antes do vencimento
				</div>
			)}
			{sugestao && !antes && (
				<p className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
					O {sugestao.nome} fecha a fatura {sugestao.dias} dias antes do vencimento (o dia muda conforme o mês).{" "}
					<button type="button" onClick={() => props.onDiasAntes(String(sugestao.dias))} className="underline cursor-pointer">
						Usar essa regra
					</button>
				</p>
			)}
			{antes && (
				<p className="text-[11px] text-slate-400">O dia do fechamento muda conforme o tamanho do mês; o app calcula sozinho a fatura de cada compra.</p>
			)}
		</div>
	);
}
