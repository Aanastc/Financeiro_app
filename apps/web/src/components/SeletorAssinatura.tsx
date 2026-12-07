import { useEffect, useRef, useState } from "react";
import { Repeat } from "lucide-react";
import { supabase } from "../../../../packages/services/supabase";
import { assinaturasService, sugerirAssinatura, type Assinatura } from "../../../../packages/services/assinaturas.service";
import { chaveCategoria } from "../../../../packages/utils/categorias";

/**
 * "Qual assinatura?": aparece quando a categoria do lançamento é Assinatura(s).
 * Ao salvar, o formulário chama assinaturasService.vincularLancamento, que marca
 * o mês como pago e aprende o nome que vem no banco (ex.: "Claro S A").
 */
export default function SeletorAssinatura(props: {
	/** Nome da categoria, ou o id dela com categoriaEhId */
	categoria: string;
	categoriaEhId?: boolean;
	entrada: boolean;
	descricao: string;
	valor: number;
	value: string;
	onChange: (id: string) => void;
	className?: string;
}) {
	const [lista, setLista] = useState<Assinatura[]>([]);
	const [nomeCategoria, setNomeCategoria] = useState(props.categoriaEhId ? "" : props.categoria);
	const sugeriu = useRef(false);

	useEffect(() => {
		let ativo = true;
		supabase.auth.getUser().then(async ({ data: { user } }) => {
			if (!user) return;
			const r = await assinaturasService.listar(user.id).catch(() => null);
			if (ativo && r) setLista(r.assinaturas.filter((a) => a.ativa));
		});
		return () => {
			ativo = false;
		};
	}, []);

	// Formulário que guarda o id da categoria: busca o nome
	useEffect(() => {
		if (!props.categoriaEhId) {
			setNomeCategoria(props.categoria);
			return;
		}
		if (!props.categoria) return setNomeCategoria("");
		supabase
			.from("categorias")
			.select("nome")
			.eq("id", props.categoria)
			.maybeSingle()
			.then(({ data }) => setNomeCategoria(data?.nome || ""));
	}, [props.categoria, props.categoriaEhId]);

	const ehAssinatura = chaveCategoria(nomeCategoria) === "assinatura";
	const opcoes = lista.filter((a) => (props.entrada ? a.tipo === "RECEBER" : a.tipo !== "RECEBER"));

	// Já escolhe a assinatura que bate com a descrição (nome do banco aprendido ou pessoa + valor)
	useEffect(() => {
		if (!ehAssinatura || props.value || sugeriu.current || !opcoes.length) return;
		const a = sugerirAssinatura(opcoes, { descricao: props.descricao, valor: props.valor, entrada: props.entrada });
		if (a) {
			sugeriu.current = true;
			props.onChange(a.id);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [ehAssinatura, opcoes.length, props.descricao, props.valor]);

	// Saiu da categoria Assinaturas: desliga
	useEffect(() => {
		if (!ehAssinatura && props.value) props.onChange("");
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [ehAssinatura]);

	if (!ehAssinatura) return null;
	if (!opcoes.length) {
		return <p className="text-[11px] font-semibold text-slate-400">Nenhuma assinatura cadastrada ainda (aba Assinaturas).</p>;
	}
	return (
		<label className="block space-y-1">
			<span className="text-[10px] font-black uppercase tracking-wider text-violet-600 dark:text-violet-400 flex items-center gap-1">
				<Repeat size={12} /> Qual assinatura?
			</span>
			<select
				value={props.value}
				onChange={(e) => props.onChange(e.target.value)}
				className={
					props.className ||
					"w-full bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-900/50 rounded-xl px-3 py-2.5 text-sm font-bold text-violet-800 dark:text-violet-200 outline-none cursor-pointer"
				}>
				<option value="">Nenhuma</option>
				{opcoes.map((a) => (
					<option key={a.id} value={a.id}>
						{a.nome}
						{a.pessoa_nome ? ` · ${a.pessoa_nome}` : ""} ({Number(a.valor).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })})
					</option>
				))}
			</select>
			<span className="block text-[11px] text-slate-400">Marca o mês como pago e o app aprende o nome que vem no banco.</span>
		</label>
	);
}
