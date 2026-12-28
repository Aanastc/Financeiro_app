import InputMoeda from "./InputMoeda";
import SeletorCategoria from "./SeletorCategoria";
import { useEffect, useMemo, useState } from "react";
import { Loader2, Pencil, Trash2, X } from "lucide-react";
import toast from "react-hot-toast";
import { supabase } from "../../../../packages/services/supabase";
import type { Grupo } from "../../../../packages/services/despesas-compartilhadas.service";
import { ajustarPagamentosParaValor, contatoNaDescricao, recebimentosDivisaoService } from "../../../../packages/services/recebimentos-divisao.service";
import { assinaturasService } from "../../../../packages/services/assinaturas.service";
import { financeService } from "../../../../packages/services/finance.service";
import { notificacoesService } from "../../../../packages/services/notificacoes.service";
import { descricaoSemParcela, lerParcelaDaDescricao } from "../../../../packages/utils/parcelas";
import SeletorAssinatura from "./SeletorAssinatura";

/** O que é este lançamento (gasto/entrada comum) */
type Uso = "MEU" | "PAGUEI_DIVIDA" | "PARA_OUTRO" | "RECEBI_DIVIDA";

interface Props {
	/** id da transação a editar (null = fechado) */
	transacaoId: string | null;
	onClose: () => void;
	onSalvo: () => void;
	/** Mostra o campo de categoria (telas de Gastos e Entradas) */
	tipoCategoria?: "DESPESA" | "RECEITA";
	/** Grupos do usuário: permite incluir na divisão membros que não estavam nela */
	grupos?: Grupo[];
}

interface Participante {
	id: string;
	nome: string;
	is_user: boolean;
	contato_id?: string | null;
	valor: string; // texto no formato brasileiro
}

const lerMeta = (obs?: string | null): Record<string, any> | null => {
	const t = (obs || "").trim();
	if (!t.startsWith("{")) return null;
	try {
		return JSON.parse(t);
	} catch {
		return null;
	}
};
const lerValor = (t: string | number) => {
	if (typeof t === "number") return Math.round(t * 100) / 100;
	const limpo = String(t || "").replace(/[^\d.,]/g, "");
	const n = limpo.includes(",") ? Number(limpo.replace(/\./g, "").replace(",", ".")) : Number(limpo);
	return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const paraTexto = (v: number) => (Number(v) || 0).toFixed(2).replace(".", ",");
const moeda = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const centavos = (v: number) => Math.round(v * 100) / 100;
const semVoce = (n?: string) => (n || "").replace(/\s*\(Você\)$/, "");
const normSerie = (s?: string | null) =>
	String(s || "")
		.replace(/\s*\(Parte [^)]*\)\s*$/i, "")
		.replace(/\s*\[[^\]]*\]\s*$/, "")
		.replace(/\s*\(\d+\/\d+\)\s*/g, " ")
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "");

/** Divide `total` igualmente entre `n` pessoas; os centavos que sobram vão para as primeiras. */
const dividirIgual = (total: number, n: number) => {
	const base = Math.floor((total * 100) / n) / 100;
	let sobra = Math.round((total - base * n) * 100);
	return Array.from({ length: n }, () => {
		const v = sobra > 0 ? base + 0.01 : base;
		sobra--;
		return centavos(v);
	});
};

/**
 * Reparte `total` entre os incluídos: igual quando já estava igual (ou não há base),
 * senão na mesma proporção de antes. Os centavos de arredondamento vão para o primeiro.
 */
const repartir = (lista: Participante[], ids: Set<string>, total: number, forcarIgual = false): Participante[] => {
	const dentro = lista.filter((p) => ids.has(p.id));
	if (!dentro.length || !(total > 0)) return lista;
	const atuais = dentro.map((p) => lerValor(p.valor));
	const soma = atuais.reduce((a, b) => a + b, 0);
	const igual = forcarIgual || soma <= 0 || atuais.every((v) => Math.abs(v - atuais[0]) < 0.011);
	let partes = igual ? dividirIgual(total, dentro.length) : atuais.map((v) => Math.floor(((v / soma) * total) * 100) / 100);
	const diferenca = centavos(total - partes.reduce((a, b) => a + b, 0));
	if (Math.abs(diferenca) >= 0.005) partes = partes.map((v, i) => (i === 0 ? centavos(v + diferenca) : v));
	return lista.map((p) => {
		const k = dentro.findIndex((x) => x.id === p.id);
		return k >= 0 ? { ...p, valor: paraTexto(partes[k]) } : { ...p, valor: "0,00" };
	});
};

/**
 * Edita um lançamento. Gasto/entrada comum: descrição, valor, data e categoria.
 * Divisão de contas (grupo ou com uma pessoa): também valor total da compra,
 * data da compra, vencimento, quem pagou e a parte de cada um. O valor do
 * lançamento e os dados guardados junto são recalculados para o saldo fechar.
 */
export default function EditarLancamentoModal({ transacaoId, onClose, onSalvo, tipoCategoria, grupos = [] }: Props) {
	const [carregando, setCarregando] = useState(false);
	const [salvando, setSalvando] = useState(false);
	const [original, setOriginal] = useState<any>(null);
	const [descricao, setDescricao] = useState("");
	const [valor, setValor] = useState("");
	const [data, setData] = useState("");
	const [categoriaId, setCategoriaId] = useState("");
	// Observação livre (em divisões fica junto dos dados da divisão, no campo "nota")
	const [nota, setNota] = useState("");
	// Divisão
	const [total, setTotal] = useState("");
	const [dataCompra, setDataCompra] = useState("");
	const [pagadorId, setPagadorId] = useState("");
	const [participantes, setParticipantes] = useState<Participante[]>([]);
	const [incluidos, setIncluidos] = useState<Set<string>>(new Set());
	// Divisão com uma pessoa (sem grupo)
	const [pagouAmigo, setPagouAmigo] = useState<"VOCE" | "AMIGO">("VOCE");
	const [parteOutro, setParteOutro] = useState("");
	// Gasto/entrada comum: onde foi pago, se conta nos totais e o que ele é
	const [contas, setContas] = useState<any[]>([]);
	const [cartoes, setCartoes] = useState<any[]>([]);
	const [contatos, setContatos] = useState<any[]>([]);
	const [contaId, setContaId] = useState("");
	const [cartaoId, setCartaoId] = useState("");
	const [considerarSoma, setConsiderarSoma] = useState(true);
	const [uso, setUso] = useState<Uso>("MEU");
	const [contatoUso, setContatoUso] = useState("");
	const [abater, setAbater] = useState(true);
	const [itensDivida, setItensDivida] = useState<{ id: string; data: string; descricao: string; aberto: number }[]>([]);
	const [assinaturaId, setAssinaturaId] = useState("");
	const [assinaturaInicial, setAssinaturaInicial] = useState("");
	// Outras parcelas da mesma compra (para permitir excluir toda a compra de uma vez)
	const [parcelasSerie, setParcelasSerie] = useState<{ id: string; data: string; valor: number; paga: boolean }[]>([]);
	const [confirmandoExclusao, setConfirmandoExclusao] = useState(false);

	const meta = useMemo(() => lerMeta(original?.observacao), [original]);
	const sufixoGrupo = meta?.grupo_nome ? ` [${meta.grupo_nome}]` : "";
	const modo: "GRUPO" | "AMIGO" | "SIMPLES" =
		meta && Array.isArray(meta.participantes) && meta.participantes.length >= 2 && meta.participantes.every((p: any) => p?.id)
			? "GRUPO"
			: // Parcelas de uma compra com uma pessoa: o valor da compra é do total, não da parcela; edita só o valor da parcela
				meta && (meta.is_split || meta.pago_por) && !(Number(meta.total_parcelas) > 1)
				? "AMIGO"
				: "SIMPLES";

	useEffect(() => {
		if (!transacaoId) return;
		setCarregando(true);
		setOriginal(null);
		setParcelasSerie([]);
		setConfirmandoExclusao(false);
		supabase
			.from("transacoes")
			.select("id, usuario_id, tipo, descricao, valor, data, observacao, terceiro, terceiro_pago, categoria_id, contato_id, conta_id, cartao_id, considerar_soma")
			.eq("id", transacaoId)
			.single()
			.then(({ data: t, error }) => {
				setCarregando(false);
				if (error || !t) {
					toast.error("Não foi possível abrir o lançamento.");
					onClose();
					return;
				}
				const m = lerMeta(t.observacao);
				setOriginal(t);
				setValor(paraTexto(Number(t.valor)));
				setData(t.data);
				setCategoriaId(t.categoria_id || "");

				// Detecta se faz parte de uma compra parcelada (divisão ou cartão) para oferecer exclusão da compra inteira
				const totalSplit = Number(m?.total_parcelas || m?.total_meses) || 0;
				const parcDesc = lerParcelaDaDescricao(t.descricao);
				if (totalSplit > 1 || (parcDesc && parcDesc.total >= 2)) {
					let q = supabase
						.from("transacoes")
						.select("id, descricao, valor, data, observacao, terceiro_pago, cartao_id, contato_id")
						.eq("usuario_id", t.usuario_id)
						.eq("tipo", t.tipo);
					if (t.contato_id) q = q.eq("contato_id", t.contato_id);
					if (t.cartao_id) q = q.eq("cartao_id", t.cartao_id);
					q.order("data", { ascending: true }).then(({ data: candidatas }) => {
						const baseAlvo = totalSplit > 1 ? normSerie(m?.descricao_original || t.descricao) : normSerie(descricaoSemParcela(t.descricao));
						const lista = (candidatas || []).filter((c: any) => {
							if (c.id === t.id) return true;
							const cm = lerMeta(c.observacao);
							if (totalSplit > 1) {
								const cTotal = Number(cm?.total_parcelas || cm?.total_meses) || 0;
								if (cTotal !== totalSplit) return false;
								if (m?.lote_id && cm?.lote_id && cm.lote_id !== m.lote_id) return false;
								if (m?.grupo_id && cm?.grupo_id !== m.grupo_id) return false;
								if (t.contato_id && c.contato_id !== t.contato_id) return false;
								return normSerie(cm?.descricao_original || c.descricao) === baseAlvo;
							}
							const cp = lerParcelaDaDescricao(c.descricao);
							if (!cp || cp.total !== parcDesc!.total) return false;
							if ((c.cartao_id || null) !== (t.cartao_id || null)) return false;
							return normSerie(descricaoSemParcela(c.descricao)) === baseAlvo;
						});
						if (lista.length > 1) {
							setParcelasSerie(
								lista.map((c: any) => {
									const cm = lerMeta(c.observacao);
									const paga = Boolean(c.terceiro_pago) || Number(cm?.valor_pago || 0) > 0;
									return { id: c.id, data: String(c.data || ""), valor: Number(c.valor || 0), paga };
								}),
							);
						}
					});
				}
				setContaId(t.conta_id || "");
				setCartaoId(t.cartao_id || "");
				setConsiderarSoma(t.considerar_soma !== false);
				setUso(
					m?.pagamento_divisao ? "PAGUEI_DIVIDA" : m?.acerto_divisao ? "RECEBI_DIVIDA" : t.terceiro && t.tipo !== "RECEITA" ? "PARA_OUTRO" : "MEU",
				);
				setContatoUso(t.contato_id || m?.pagamento_divisao?.contato_id || m?.contato_id || "");
				setAbater(true);
				setAssinaturaId("");
				setAssinaturaInicial("");
				// Listas para os campos de conta/cartão/pessoa e a assinatura já ligada
				Promise.all([
					supabase.from("contas_bancarias").select("id, nome, empresa_id").eq("usuario_id", t.usuario_id).order("nome"),
					supabase.from("cartoes").select("id, nome").eq("usuario_id", t.usuario_id).order("nome"),
					supabase.from("contatos").select("id, nome").eq("usuario_id", t.usuario_id).order("nome"),
					supabase.from("assinatura_pagamentos").select("assinatura_id").eq("transacao_id", t.id).limit(1),
				]).then(([cn, cr, ct, ap]) => {
					setContas(cn.data || []);
					setCartoes(cr.data || []);
					setContatos(ct.data || []);
					const ligada = (ap.data || [])[0]?.assinatura_id || "";
					setAssinaturaId(ligada);
					setAssinaturaInicial(ligada);
				});
				setNota(m ? (typeof m.nota === "string" ? m.nota : "") : String(t.observacao || ""));
				const grupoNome = m?.grupo_nome ? ` [${m.grupo_nome}]` : "";
				setDescricao(grupoNome && String(t.descricao || "").endsWith(grupoNome) ? String(t.descricao).slice(0, -grupoNome.length) : t.descricao || "");
				setDataCompra(String(m?.data_compra || t.data || "").slice(0, 10));
				const valorTotal = Number(m?.valor_compra || m?.valor_total) || Number(t.valor) || 0;
				setTotal(paraTexto(valorTotal));

				if (m && Array.isArray(m.participantes) && m.participantes.length >= 2) {
					// Junta quem está na divisão com os outros membros do grupo (parte zero)
					const doGrupo = grupos.find((g) => g.id === m.grupo_id)?.membros || [];
					// Seu nome real (lançamentos antigos do assistente gravaram "Você")
					const meuNomeGrupo = semVoce(doGrupo.find((mb) => mb.is_user)?.nome);
					const lista: Participante[] = m.participantes.map((p: any) => ({
						id: p.id,
						nome: (p.is_user && (!semVoce(p.nome) || semVoce(p.nome) === "Você") ? meuNomeGrupo : semVoce(p.nome)) || semVoce(p.nome) || "Participante",
						is_user: Boolean(p.is_user),
						contato_id: p.contato_id || null,
						valor: paraTexto(Number(p.valor_devido) || 0),
					}));
					for (const mb of doGrupo) {
						if (!lista.some((p) => p.id === mb.id)) {
							lista.push({ id: mb.id, nome: semVoce(mb.nome), is_user: Boolean(mb.is_user), contato_id: mb.contato_id || null, valor: "0,00" });
						}
					}
					// No grupo, o "valor da compra" é o deste lançamento (numa parcela, o da parcela)
					const ids = new Set<string>(m.participantes.map((p: any) => p.id));
					const somaPartes = centavos(lista.filter((p) => ids.has(p.id)).reduce((a, p) => a + lerValor(p.valor), 0));
					const totalGrupo = Number(m.valor_total) || somaPartes || Number(t.valor) || 0;
					setTotal(paraTexto(totalGrupo));
					// Partes que não fecham com o total (lançamento antigo ou lido errado): reparte sozinho
					const fecha = Math.abs(somaPartes - totalGrupo) <= 0.01;
					setParticipantes(fecha ? lista : repartir(lista, ids, totalGrupo, m.metodo_divisao === "IGUAL" || !m.metodo_divisao));
					setIncluidos(ids);
					setPagadorId(m.pago_por_id || lista.find((p) => p.is_user)?.id || lista[0]?.id || "");
				} else if (m) {
					const voce = m.pago_por ? m.pago_por === "VOCE" : Boolean(t.terceiro);
					setPagouAmigo(voce ? "VOCE" : "AMIGO");
					const parte = m.cota_contato ?? (voce ? Number(t.valor) : valorTotal - Number(t.valor));
					setParteOutro(paraTexto(Number(parte) || 0));
				}
			});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [transacaoId]);

	// Pagamento/recebimento de dívida com uma pessoa: o que está em aberto com ela
	const jaLigadoPessoa = Boolean(meta?.pagamento_divisao || meta?.acerto_divisao);
	useEffect(() => {
		setItensDivida([]);
		if (!original || jaLigadoPessoa || !contatoUso || (uso !== "PAGUEI_DIVIDA" && uso !== "RECEBI_DIVIDA")) return;
		let ativo = true;
		const busca =
			uso === "PAGUEI_DIVIDA"
				? recebimentosDivisaoService.itensQueDevo(original.usuario_id, contatoUso)
				: recebimentosDivisaoService.itensEmAberto(original.usuario_id, contatoUso).then((l) =>
						l.map((t: any) => ({ id: t.id, data: String(t.data).slice(0, 10), descricao: String(t.meta?.descricao_original || t.descricao || "Lançamento"), aberto: t.aberto })),
					);
		busca.then((l) => ativo && setItensDivida(l)).catch(() => ativo && setItensDivida([]));
		return () => {
			ativo = false;
		};
	}, [original, uso, contatoUso, jaLigadoPessoa]);

	// Escolheu "paguei/recebi de alguém": tenta achar a pessoa pelo nome na descrição
	const escolherUso = (novo: Uso) => {
		setUso(novo);
		if (novo !== "MEU" && !contatoUso) {
			const achado = contatoNaDescricao(`${original?.descricao || ""} ${descricao}`, contatos);
			if (achado) setContatoUso(achado.id);
		}
		if (novo === "PAGUEI_DIVIDA") setConsiderarSoma(false);
		if (novo === "MEU" || novo === "RECEBI_DIVIDA") setConsiderarSoma(original?.considerar_soma !== false || novo === "RECEBI_DIVIDA");
	};

	if (!transacaoId) return null;

	const jaPago = original?.terceiro_pago
		? Number(original.valor) || 0
		: Math.min(Number(original?.valor) || 0, Number(meta?.valor_pago) || 0);
	const temPagamento = jaPago > 0 || Boolean(original?.terceiro_pago);
	const totalNum = lerValor(total);

	// --- Grupo: parte de cada um ---
	const ativos = participantes.filter((p) => incluidos.has(p.id));
	const somaPartes = centavos(ativos.reduce((s, p) => s + lerValor(p.valor), 0));
	const eu = participantes.find((p) => p.is_user);
	const pagador = participantes.find((p) => p.id === pagadorId);
	const euPaguei = Boolean(pagador?.is_user);
	const minhaParte = eu && incluidos.has(eu.id) ? lerValor(eu.valor) : 0;
	// No seu lançamento: você pagou = o que os outros te devem; outro pagou = a sua parte
	const valorDoLancamentoGrupo = euPaguei ? centavos(totalNum - minhaParte) : minhaParte;

	const igualar = (ids = incluidos) => {
		const lista = participantes.filter((p) => ids.has(p.id));
		if (!lista.length || !(totalNum > 0)) return;
		const partes = dividirIgual(totalNum, lista.length);
		setParticipantes((prev) => prev.map((p) => (ids.has(p.id) ? { ...p, valor: paraTexto(partes[lista.findIndex((x) => x.id === p.id)]) } : { ...p, valor: "0,00" })));
	};

	const alternarIncluido = (id: string) => {
		const novo = new Set(incluidos);
		if (novo.has(id)) novo.delete(id);
		else novo.add(id);
		setIncluidos(novo);
		igualar(novo);
	};

	// --- Uma pessoa ---
	const parteOutroNum = lerValor(parteOutro);
	const nomeOutro = meta?.contato_nome || meta?.parceria_credor_nome || "a outra pessoa";
	const valorDoLancamentoAmigo = pagouAmigo === "VOCE" ? parteOutroNum : centavos(totalNum - parteOutroNum);

	const valorFinal = modo === "GRUPO" ? valorDoLancamentoGrupo : modo === "AMIGO" ? valorDoLancamentoAmigo : lerValor(valor);

	const salvar = async () => {
		if (!original) return;
		const novaDescricao = descricao.trim();
		if (!novaDescricao) return toast.error("Informe a descrição.");
		if (!data) return toast.error("Informe a data.");

		const update: Record<string, any> = { data };
		let novoMeta: Record<string, any> | null = meta ? { ...meta } : null;

		if (modo === "GRUPO" && novoMeta) {
			if (!(totalNum > 0)) return toast.error("Informe o valor total da compra.");
			if (ativos.length < 2) return toast.error("A divisão precisa de pelo menos duas pessoas.");
			if (Math.abs(somaPartes - totalNum) > 0.01) return toast.error(`As partes somam ${moeda(somaPartes)}, mas a compra é ${moeda(totalNum)}.`);
			if (!pagador) return toast.error("Escolha quem pagou.");
			if (!(valorFinal > 0)) return toast.error(euPaguei ? "Do jeito que está, ninguém te deve nada nesta compra." : "Do jeito que está, você não deve nada nesta compra.");
			const pagadorMudou = (meta?.pago_por_id || "") !== pagador.id;
			if (pagadorMudou && temPagamento) return toast.error("Já tem pagamento registrado: desfaça o pagamento antes de mudar quem pagou.");

			novoMeta = {
				...novoMeta,
				descricao_original: novaDescricao.replace(/\s*\(\d+\/\d+\)\s*$/, ""),
				valor_total: totalNum,
				...(novoMeta.valor_compra !== undefined ? { valor_compra: totalNum } : {}),
				data_compra: dataCompra || novoMeta.data_compra,
				pago_por_id: pagador.id,
				pago_por_nome: pagador.nome,
				voce_pagou: euPaguei,
				metodo_divisao: ativos.every((p) => Math.abs(lerValor(p.valor) - totalNum / ativos.length) < 0.011) ? "IGUAL" : "VALOR",
				participantes: ativos.map((p) => ({ id: p.id, nome: p.nome, valor_devido: lerValor(p.valor), contato_id: p.contato_id || null, is_user: p.is_user })),
			};
			if (euPaguei) {
				delete novoMeta.parceria_credor_id;
				delete novoMeta.parceria_credor_nome;
				if (meta?.pago_por === "AMIGO") novoMeta.pago_por = "VOCE";
			} else {
				novoMeta.parceria_credor_id = pagador.contato_id || pagador.id;
				novoMeta.parceria_credor_nome = pagador.nome;
				if (meta?.pago_por === "VOCE") novoMeta.pago_por = "AMIGO";
			}
			update.valor = valorFinal;
			update.descricao = `${novaDescricao}${sufixoGrupo}`;
			if (pagadorMudou) {
				update.terceiro = euPaguei;
				update.terceiro_pago = false;
				if (euPaguei) {
					// Passa a ser "a receber": não soma de novo nos seus gastos (o pagamento já está no seu extrato)
					update.considerar_soma = false;
					novoMeta.ja_no_extrato = true;
				} else {
					// A outra pessoa pagou: o lançamento vira a sua parte, sem sair da sua conta/cartão
					update.conta_id = null;
					update.cartao_id = null;
					update.considerar_soma = true;
					delete novoMeta.ja_no_extrato;
					delete novoMeta.extrato_tx_id;
				}
			}
		} else if (modo === "AMIGO" && novoMeta) {
			if (!(totalNum > 0)) return toast.error("Informe o valor total da compra.");
			if (parteOutroNum < 0 || parteOutroNum > totalNum) return toast.error("A parte da outra pessoa precisa estar entre zero e o total.");
			if (!(valorFinal > 0)) return toast.error("Do jeito que está, ninguém deve nada nesta compra.");
			const eraVoce = meta?.pago_por ? meta.pago_por === "VOCE" : Boolean(original.terceiro);
			const pagadorMudou = eraVoce !== (pagouAmigo === "VOCE");
			if (pagadorMudou && temPagamento) return toast.error("Já tem pagamento registrado: desfaça o pagamento antes de mudar quem pagou.");
			const contatoId = meta?.contato_id || original.contato_id || meta?.parceria_credor_id || null;
			novoMeta = {
				...novoMeta,
				descricao_original: novaDescricao.replace(/\s*\(\d+\/\d+\)\s*$/, ""),
				valor_total: novoMeta.valor_compra !== undefined ? valorFinal : totalNum,
				...(novoMeta.valor_compra !== undefined ? { valor_compra: totalNum } : {}),
				data_compra: dataCompra || novoMeta.data_compra,
				cota_contato: parteOutroNum,
				minha_cota: centavos(totalNum - parteOutroNum),
				pago_por: pagouAmigo,
				metodo_divisao: Math.abs(parteOutroNum - totalNum / 2) < 0.011 ? "IGUAL" : "VALOR",
			};
			update.valor = valorFinal;
			update.descricao = novaDescricao;
			if (pagadorMudou) {
				update.terceiro = pagouAmigo === "VOCE";
				update.terceiro_pago = false;
				if (pagouAmigo === "VOCE") {
					update.contato_id = contatoId;
					update.considerar_soma = false;
					novoMeta.ja_no_extrato = true;
					delete novoMeta.parceria_credor_id;
					delete novoMeta.parceria_credor_nome;
				} else {
					update.conta_id = null;
					update.cartao_id = null;
					update.considerar_soma = true;
					novoMeta.parceria_credor_id = contatoId;
					novoMeta.parceria_credor_nome = nomeOutro;
					delete novoMeta.ja_no_extrato;
					delete novoMeta.extrato_tx_id;
				}
			}
		} else {
			const novoValor = lerValor(valor);
			if (!(novoValor > 0)) return toast.error("Informe um valor maior que zero.");
			update.valor = novoValor;
			update.descricao = novaDescricao;
			if (novoMeta) {
				const valorAntigo = Number(original.valor);
				if (novoMeta.descricao_original) novoMeta.descricao_original = novaDescricao.replace(/\s*\(\d+\/\d+\)\s*$/, "");
				if (Math.abs((Number(novoMeta.valor_total) || 0) - valorAntigo) < 0.005) novoMeta.valor_total = novoValor;
			}
			// Onde foi pago (só troca conta por conta e cartão por cartão)
			if (original.conta_id && contaId && contaId !== original.conta_id) update.conta_id = contaId;
			if (original.cartao_id && cartaoId && cartaoId !== original.cartao_id) update.cartao_id = cartaoId;
			if (uso !== "MEU" && !contatoUso) return toast.error("Escolha a pessoa.");
			if (uso === "PARA_OUTRO") {
				update.terceiro = true;
				update.contato_id = contatoUso;
			} else if (original.tipo !== "RECEITA") {
				update.terceiro = false;
				if (original.terceiro) update.terceiro_pago = false;
				update.contato_id = uso === "PAGUEI_DIVIDA" ? contatoUso : original.terceiro ? null : original.contato_id;
			} else if (uso === "RECEBI_DIVIDA") {
				update.contato_id = contatoUso;
			}
			// Pagar o que devia a alguém não é gasto novo (os itens da dívida já contam)
			update.considerar_soma = uso === "PAGUEI_DIVIDA" ? false : considerarSoma;
			const pessoaNome = contatos.find((c) => c.id === contatoUso)?.nome || "";
			if (uso === "PAGUEI_DIVIDA" || uso === "RECEBI_DIVIDA") {
				// Guarda junto a ligação com a pessoa (a observação vai para "nota")
				novoMeta = novoMeta || {};
				if (uso === "PAGUEI_DIVIDA") novoMeta.pagamento_divisao = { ...(meta?.pagamento_divisao || {}), contato_id: contatoUso, contato_nome: pessoaNome };
				else Object.assign(novoMeta, { acerto_divisao: true, origem: meta?.origem || "manual", contato_id: contatoUso, contato_nome: pessoaNome });
			} else if (novoMeta) {
				delete novoMeta.pagamento_divisao;
			}
		}

		if (tipoCategoria) update.categoria_id = categoriaId || null;

		const excedentePago = jaPago > update.valor + 0.005 ? centavos(jaPago - update.valor) : 0;
		if (excedentePago > 0) {
			// Reduziu o valor abaixo do que já foi pago: limita o pago deste item ao novo valor
			// e realoca o excedente para outros itens em aberto ou cria devolução (troco).
			novoMeta = novoMeta || {};
			novoMeta.valor_pago = centavos(update.valor);
			novoMeta.total = true;
			if (Array.isArray(novoMeta.pagamentos)) {
				novoMeta.pagamentos = ajustarPagamentosParaValor(novoMeta.pagamentos, update.valor);
			}
			update.terceiro_pago = true;
		}
		const notaLimpa = nota.trim();
		if (novoMeta) {
			if (notaLimpa) novoMeta.nota = notaLimpa;
			else delete novoMeta.nota;
		} else {
			update.observacao = notaLimpa || null;
		}
		if (novoMeta) {
			if (jaPago > 0 && excedentePago === 0) novoMeta.total = jaPago >= update.valor - 0.005;
			update.observacao = JSON.stringify(novoMeta);
		}
		if (jaPago > 0 && update.terceiro_pago === undefined) update.terceiro_pago = jaPago >= update.valor - 0.005;

		setSalvando(true);
		try {
			const { error } = await supabase.from("transacoes").update(update).eq("id", original.id);
			if (error) throw error;
			// O saldo da conta vem das movimentações: elas acompanham o novo valor e a nova data.
			// Só as em real e com o valor antigo (conta em outra moeda guarda o valor convertido).
			const { data: movs } = await supabase.from("movimentacoes").select("id, valor, moeda").eq("transacao_id", original.id);
			const acompanham = (movs || []).filter(
				(m: any) => (!m.moeda || String(m.moeda).toUpperCase() === "BRL") && Math.abs(Number(m.valor) - Number(original.valor)) < 0.005,
			);
			if (acompanham.length) {
				const { error: errMov } = await supabase
					.from("movimentacoes")
					.update({ valor: update.valor, data })
					.in("id", acompanham.map((m: any) => m.id));
				if (errMov) throw errMov;
			}
			// Trocou de conta: o dinheiro sai/entra da conta nova
			if (update.conta_id) {
				await supabase.from("movimentacoes").update({ conta_id: update.conta_id }).eq("transacao_id", original.id).eq("conta_id", original.conta_id);
			}
			// Abate do que devia a / do que te deviam a pessoa (uma vez só)
			if (modo === "SIMPLES" && abater && !jaLigadoPessoa && contatoUso && (uso === "PAGUEI_DIVIDA" || uso === "RECEBI_DIVIDA")) {
				const valorTx = update.valor ?? Number(original.valor);
				const r =
					uso === "PAGUEI_DIVIDA"
						? await recebimentosDivisaoService.registrarPagamentoFeito(original.usuario_id, { contatoId: contatoUso, valor: valorTx, data })
						: await recebimentosDivisaoService.distribuir(original.usuario_id, original.id, contatoUso, valorTx, data, update.conta_id || original.conta_id || "");
				if (uso === "PAGUEI_DIVIDA" && novoMeta) {
					novoMeta.pagamento_divisao = { ...novoMeta.pagamento_divisao, abatido: r.aplicado, em: new Date().toISOString() };
					await supabase.from("transacoes").update({ observacao: JSON.stringify(novoMeta) }).eq("id", original.id);
				}
				if (r.aplicado > 0) toast.success(`${moeda(r.aplicado)} abatido${r.sobra > 0.009 ? ` (sobrou ${moeda(r.sobra)})` : ""}.`);
			}
			// Realoca o que já havia sido pago a mais para outros itens em aberto ou cria devolução (troco)
			let mensagemRealocacao = "";
			if (excedentePago > 0 && (original.terceiro || meta?.parceria_credor_id)) {
				const r = await recebimentosDivisaoService.realocarExcedenteEdicao(
					original.usuario_id,
					original,
					excedentePago,
					novoMeta,
				);
				const idsDev = r.devolucoes.map((d) => d.transacaoId).filter(Boolean) as string[];
				if (idsDev.length > 0) notificacoesService.avisarDivisaoVinculados(idsDev);
				const partes: string[] = [];
				if (r.realocado > 0) {
					partes.push(`${moeda(r.realocado)} pagos a mais foram abatidos em ${r.itensAbatidos} outro(s) item(ns).`);
				}
				for (const d of r.devolucoes) {
					const prim = d.contatoNome.split(" ")[0];
					partes.push(
						d.direcao === "DEVOLVER"
							? `Registrado ${moeda(d.valor)} de troco para você devolver a ${prim}.`
							: `Registrado ${moeda(d.valor)} de troco para ${prim} te devolver.`,
					);
				}
				mensagemRealocacao = partes.join(" ");
			}
			// Categoria Assinaturas: marca o mês como pago e aprende o nome do banco
			if (modo === "SIMPLES" && assinaturaId && assinaturaId !== assinaturaInicial) {
				await assinaturasService
					.vincularLancamento(original.usuario_id, {
						assinatura_id: assinaturaId,
						transacao_id: original.id,
						data,
						valor: update.valor ?? Number(original.valor),
						descricoes: [original.descricao, novaDescricao],
					})
					.catch((e) => console.warn("Não consegui ligar à assinatura:", e));
			}
			if (mensagemRealocacao) {
				toast.success(`Lançamento atualizado. ${mensagemRealocacao}`, { duration: 6500 });
			} else {
				toast.success("Lançamento atualizado.");
			}
			onSalvo();
			onClose();
		} catch (e) {
			console.error(e);
			toast.error("Não foi possível salvar.");
		} finally {
			setSalvando(false);
		}
	};

	const executarExclusao = async (ids: string[]) => {
		if (!original || ids.length === 0) return;
		setSalvando(true);
		try {
			const r = await recebimentosDivisaoService.excluirItensComRealocacao(original.usuario_id, ids);
			if (original.cartao_id && original.usuario_id) {
				await financeService.syncCardFaturas(original.usuario_id).catch(() => {});
			}
			const idsDev = r.devolucoes.map((d) => d.transacaoId).filter(Boolean) as string[];
			if (idsDev.length > 0) notificacoesService.avisarDivisaoVinculados(idsDev);

			const partes: string[] = [ids.length === 1 ? "Lançamento excluído." : `${ids.length} parcelas excluídas.`];
			if (r.realocado > 0) {
				partes.push(`${moeda(r.realocado)} já pagos foram abatidos em ${r.itensAbatidos} outro(s) item(ns).`);
			}
			for (const d of r.devolucoes) {
				const prim = d.contatoNome.split(" ")[0];
				partes.push(
					d.direcao === "DEVOLVER"
						? `Registrado ${moeda(d.valor)} para você devolver a ${prim}.`
						: `Registrado ${moeda(d.valor)} para ${prim} te devolver.`,
				);
			}
			toast.success(partes.join(" "), { duration: 6000 });
			setConfirmandoExclusao(false);
			onSalvo();
			onClose();
		} catch (e) {
			console.error(e);
			toast.error("Não foi possível excluir.");
		} finally {
			setSalvando(false);
		}
	};

	const excluir = async () => {
		if (!original) return;
		if (parcelasSerie.length > 1) {
			setConfirmandoExclusao(true);
			return;
		}
		const pagoAtual = original.terceiro_pago ? Number(original.valor) || 0 : Math.min(Number(original.valor) || 0, Number(meta?.valor_pago) || 0);
		const avisoPago =
			pagoAtual > 0.009 && (original.terceiro || meta?.parceria_credor_id)
				? `\n\nJá existem ${moeda(pagoAtual)} pagos neste item. Ao excluir, esse valor será abatido de outro item em aberto ou registrado como devolução.`
				: "";
		if (!window.confirm(`Excluir "${original.descricao}" (${moeda(Number(original.valor))})?${avisoPago}\n\nIsso não pode ser desfeito.`)) return;
		await executarExclusao([original.id]);
	};

	const campo =
		"w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500";
	const rotulo = "text-xs font-bold text-slate-600 dark:text-slate-300";
	const botaoOpcao = (ativo: boolean) =>
		`px-3 py-2 rounded-xl text-xs font-black border cursor-pointer transition-all ${
			ativo
				? "bg-indigo-600 text-white border-indigo-600"
				: "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-400"
		} disabled:opacity-50 disabled:cursor-not-allowed`;

	return (
		<div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm overflow-y-auto" onClick={onClose}>
			<div
				className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl p-5 sm:p-6 space-y-4 my-auto"
				onClick={(e) => e.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby="titulo-editar">
				<div className="flex items-center justify-between gap-3">
					<div className="flex items-center gap-2.5">
						<span className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 flex items-center justify-center">
							<Pencil size={17} />
						</span>
						<div>
							<h3 id="titulo-editar" className="font-black text-base text-slate-800 dark:text-slate-100">
								Editar lançamento
							</h3>
							{meta?.grupo_nome && <p className="text-[11px] font-semibold text-slate-400">Grupo {meta.grupo_nome}</p>}
						</div>
					</div>
					<button onClick={onClose} aria-label="Fechar" className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
						<X size={18} />
					</button>
				</div>

				{carregando || !original ? (
					<div className="py-10 flex justify-center">
						<Loader2 className="animate-spin text-slate-400" />
					</div>
				) : (
					<>
						<label className="block space-y-1">
							<span className={rotulo}>Descrição</span>
							<textarea value={descricao} onChange={(e) => setDescricao(e.target.value)} rows={2} className={`${campo} resize-none`} />
						</label>

						{modo === "SIMPLES" ? (
							<div className="grid grid-cols-2 gap-3">
								<label className="space-y-1">
									<span className={rotulo}>Valor</span>
									<InputMoeda value={valor} onChange={(v) => setValor(v)} className={campo} />
								</label>
								<label className="space-y-1">
									<span className={rotulo}>Data / vencimento</span>
									<input type="date" value={data} onChange={(e) => setData(e.target.value)} className={campo} />
								</label>
							</div>
						) : (
							<>
								<div className="grid grid-cols-3 gap-3">
									<label className="space-y-1">
										<span className={rotulo}>Valor da compra</span>
										<InputMoeda
											value={total}
											onChange={(v) => {
												setTotal(v);
												// Mudou o valor: as partes acompanham (igual ou na mesma proporção)
												if (modo === "GRUPO") setParticipantes((prev) => repartir(prev, incluidos, lerValor(v)));
											}}
											className={campo}
										/>
									</label>
									<label className="space-y-1">
										<span className={rotulo}>Data da compra</span>
										<input type="date" value={dataCompra} onChange={(e) => setDataCompra(e.target.value)} className={campo} />
									</label>
									<label className="space-y-1">
										<span className={rotulo}>Vencimento</span>
										<input type="date" value={data} onChange={(e) => setData(e.target.value)} className={campo} />
									</label>
								</div>

								<div className="space-y-1.5">
									<span className={rotulo}>Quem pagou</span>
									<div className="flex flex-wrap gap-1.5">
										{modo === "GRUPO"
											? participantes.map((p) => (
													<button
														key={p.id}
														type="button"
														disabled={temPagamento && p.id !== (meta?.pago_por_id || "")}
														onClick={() => setPagadorId(p.id)}
														className={botaoOpcao(pagadorId === p.id)}>
														{p.is_user ? "Eu" : p.nome.split(" ")[0]}
													</button>
												))
											: (["VOCE", "AMIGO"] as const).map((q) => (
													<button
														key={q}
														type="button"
														disabled={temPagamento && q !== (meta?.pago_por || (original.terceiro ? "VOCE" : "AMIGO"))}
														onClick={() => setPagouAmigo(q)}
														className={botaoOpcao(pagouAmigo === q)}>
														{q === "VOCE" ? "Eu" : String(nomeOutro).split(" ")[0]}
													</button>
												))}
									</div>
									{temPagamento && <p className="text-[11px] text-slate-400">Já tem pagamento registrado: para trocar quem pagou, desfaça o pagamento antes.</p>}
								</div>

								{modo === "GRUPO" ? (
									<div className="space-y-1.5">
										<div className="flex items-center justify-between">
											<span className={rotulo}>Parte de cada um</span>
											<button type="button" onClick={() => igualar()} className="text-[11px] font-black text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer">
												Dividir igual
											</button>
										</div>
										<div className="space-y-1.5">
											{participantes.map((p) => {
												const dentro = incluidos.has(p.id);
												return (
													<div key={p.id} className="flex items-center gap-2">
														<label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
															<input type="checkbox" checked={dentro} onChange={() => alternarIncluido(p.id)} className="w-4 h-4 accent-indigo-600" />
															<span className={`text-sm font-bold truncate ${dentro ? "text-slate-800 dark:text-slate-100" : "text-slate-400 line-through"}`}>
																{p.is_user ? "Você" : p.nome}
															</span>
														</label>
														<div className="w-32">
															<InputMoeda
																value={p.valor}
																disabled={!dentro}
																onChange={(v) =>
																	setParticipantes((prev) => {
																		const novo = prev.map((x) => (x.id === p.id ? { ...x, valor: v } : x));
																		// Duas pessoas: a outra fica com o resto, para a soma sempre fechar
																		const dentro = novo.filter((x) => incluidos.has(x.id));
																		if (dentro.length === 2 && totalNum > 0) {
																			const resto = Math.max(0, centavos(totalNum - lerValor(v)));
																			return novo.map((x) => (incluidos.has(x.id) && x.id !== p.id ? { ...x, valor: paraTexto(resto) } : x));
																		}
																		return novo;
																	})
																}
																className={`${campo} py-1.5 text-right disabled:opacity-40`}
															/>
														</div>
													</div>
												);
											})}
										</div>
										<p className={`text-[11px] font-semibold ${Math.abs(somaPartes - totalNum) > 0.01 ? "text-rose-500" : "text-slate-400"}`}>
											Soma das partes: {moeda(somaPartes)} de {moeda(totalNum)}
											{Math.abs(somaPartes - totalNum) > 0.01 && ` (falta ${moeda(centavos(totalNum - somaPartes))})`}
										</p>
									</div>
								) : (
									<div className="grid grid-cols-2 gap-3">
										<label className="space-y-1">
											<span className={rotulo}>Parte de {String(nomeOutro).split(" ")[0]}</span>
											<InputMoeda value={parteOutro} onChange={(v) => setParteOutro(v)} className={campo} />
										</label>
										<div className="space-y-1">
											<span className={rotulo}>Sua parte</span>
											<p className="px-3 py-2.5 text-sm font-bold text-slate-600 dark:text-slate-300">{moeda(Math.max(0, centavos(totalNum - parteOutroNum)))}</p>
										</div>
										<button type="button" onClick={() => setParteOutro(paraTexto(dividirIgual(totalNum, 2)[1]))} className="col-span-2 text-left text-[11px] font-black text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer">
											Meio a meio
										</button>
									</div>
								)}

								<div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 px-3 py-2.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
									{modo === "GRUPO"
										? euPaguei
											? `Você pagou: os outros te devem ${moeda(Math.max(0, valorFinal))}.`
											: `${pagador?.nome?.split(" ")[0] || "Outra pessoa"} pagou: você deve ${moeda(Math.max(0, valorFinal))}.`
										: pagouAmigo === "VOCE"
											? `Você pagou: ${String(nomeOutro).split(" ")[0]} te deve ${moeda(Math.max(0, valorFinal))}.`
											: `${String(nomeOutro).split(" ")[0]} pagou: você deve ${moeda(Math.max(0, valorFinal))}.`}
								</div>
							</>
						)}

						<label className="block space-y-1">
							<span className={rotulo}>
								Observação <span className="font-medium text-slate-400">(opcional)</span>
							</span>
							<textarea
								value={nota}
								onChange={(e) => setNota(e.target.value)}
								rows={2}
								maxLength={500}
								placeholder="Ex.: combinamos que ela paga quando receber o salário"
								className={`${campo} resize-none`}
							/>
						</label>

						{tipoCategoria && (
							<label className="block space-y-1">
								<span className={rotulo}>Categoria</span>
								<SeletorCategoria tipo={tipoCategoria} value={categoriaId} onChange={setCategoriaId} className={campo} />
							</label>
						)}
						{tipoCategoria && modo === "SIMPLES" && original && (
							<SeletorAssinatura
								categoria={categoriaId}
								categoriaEhId
								entrada={original.tipo === "RECEITA"}
								descricao={`${original.descricao || ""} ${descricao}`}
								valor={lerValor(valor)}
								value={assinaturaId}
								onChange={setAssinaturaId}
							/>
						)}

						{modo === "SIMPLES" && original && (
							<div className="space-y-3 rounded-2xl border border-slate-200 dark:border-slate-700 p-3">
								{(original.conta_id || original.cartao_id) && (
									<label className="block space-y-1">
										<span className={rotulo}>{original.cartao_id ? "Cartão" : "Conta"}</span>
										{original.cartao_id ? (
											<select value={cartaoId} onChange={(e) => setCartaoId(e.target.value)} className={campo}>
												{cartoes.map((c) => (
													<option key={c.id} value={c.id}>
														{c.nome}
													</option>
												))}
											</select>
										) : (
											<select value={contaId} onChange={(e) => setContaId(e.target.value)} className={campo}>
												{contas.map((c) => (
													<option key={c.id} value={c.id}>
														{c.nome}
														{c.empresa_id ? " (empresa)" : ""}
													</option>
												))}
											</select>
										)}
									</label>
								)}

								<div className="space-y-1">
									<span className={rotulo}>O que é este lançamento?</span>
									<div className="flex flex-wrap gap-1.5">
										{(original.tipo === "RECEITA"
											? ([
													["MEU", "Entrada minha"],
													["RECEBI_DIVIDA", "Alguém me pagou o que devia"],
												] as const)
											: ([
													["MEU", "Gasto meu"],
													["PAGUEI_DIVIDA", "Paguei o que eu devia a alguém"],
													["PARA_OUTRO", "Foi para outra pessoa (ela me deve)"],
												] as const)
										).map(([v, t]) => (
											<button key={v} type="button" disabled={jaLigadoPessoa && v !== uso} onClick={() => escolherUso(v)} className={botaoOpcao(uso === v)}>
												{t}
											</button>
										))}
									</div>
								</div>

								{uso !== "MEU" && (
									<label className="block space-y-1">
										<span className={rotulo}>Pessoa</span>
										<select value={contatoUso} onChange={(e) => setContatoUso(e.target.value)} disabled={jaLigadoPessoa} className={campo}>
											<option value="">Escolha…</option>
											{contatos.map((c) => (
												<option key={c.id} value={c.id}>
													{c.nome}
												</option>
											))}
										</select>
									</label>
								)}

								{(uso === "PAGUEI_DIVIDA" || uso === "RECEBI_DIVIDA") &&
									contatoUso &&
									(jaLigadoPessoa ? (
										<p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
											Já abatido {uso === "PAGUEI_DIVIDA" ? "do que você devia" : "do que te deviam"}
											{meta?.pagamento_divisao?.abatido ? ` (${moeda(Number(meta.pagamento_divisao.abatido))})` : ""}.
										</p>
									) : (
										(() => {
											let resta = lerValor(valor);
											const previa = itensDivida.map((i) => {
												const usar = centavos(Math.max(0, Math.min(resta, i.aberto)));
												resta = centavos(resta - usar);
												return { i, usar };
											});
											const emAberto = centavos(itensDivida.reduce((t, i) => t + i.aberto, 0));
											return (
												<div className="space-y-2">
													<label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
														<input type="checkbox" checked={abater} onChange={(e) => setAbater(e.target.checked)} />
														{uso === "PAGUEI_DIVIDA" ? "Abater do que eu devo" : "Abater do que essa pessoa me deve"} ({moeda(emAberto)} em aberto)
													</label>
													{abater && itensDivida.length === 0 && <p className="text-[11px] text-slate-400">Nada em aberto com essa pessoa.</p>}
													{abater && itensDivida.length > 0 && (
														<div className="max-h-40 overflow-y-auto rounded-xl bg-slate-50 dark:bg-slate-800/60 divide-y divide-slate-100 dark:divide-slate-700">
															{previa.map(({ i, usar }) => (
																<div key={i.id} className={`flex items-center gap-2 px-2.5 py-1.5 text-[11px] ${usar > 0 ? "" : "opacity-50"}`}>
																	<span className="flex-1 min-w-0 truncate font-semibold text-slate-700 dark:text-slate-200">
																		{new Date(`${i.data}T12:00:00`).toLocaleDateString("pt-BR")} · {i.descricao}
																	</span>
																	<span className={`font-black shrink-0 ${usar >= i.aberto - 0.004 && usar > 0 ? "text-emerald-600" : usar > 0 ? "text-amber-600" : "text-slate-400"}`}>
																		{usar > 0 ? (usar >= i.aberto - 0.004 ? "quita" : `${moeda(usar)} de ${moeda(i.aberto)}`) : moeda(i.aberto)}
																	</span>
																</div>
															))}
														</div>
													)}
													{abater && resta > 0.009 && itensDivida.length > 0 && (
														<p className="text-[11px] font-bold text-amber-600">Sobra {moeda(resta)} além do que está em aberto.</p>
													)}
												</div>
											);
										})()
									))}

								{uso !== "PAGUEI_DIVIDA" && (
									<label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
										<input type="checkbox" checked={considerarSoma} onChange={(e) => setConsiderarSoma(e.target.checked)} />
										Contar nos meus {original.tipo === "RECEITA" ? "totais de entradas" : "totais de gastos"}
									</label>
								)}
								{uso === "PAGUEI_DIVIDA" && (
									<p className="text-[11px] text-slate-400">Não conta como gasto novo: o que você devia já está nos seus gastos.</p>
								)}
							</div>
						)}
						{jaPago > 0 &&
							(jaPago > valorFinal + 0.005 ? (
								<div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200">
									Já foram pagos/abatidos <strong>{moeda(jaPago)}</strong>. Ao salvar, a diferença de{" "}
									<strong>{moeda(centavos(jaPago - valorFinal))}</strong> será abatida automaticamente de outros itens em aberto — ou registrada como troco/devolução se não houver saldo em aberto.
								</div>
							) : (
								<p className="text-xs text-slate-500 dark:text-slate-400">
									Já pago/abatido: <strong>{moeda(jaPago)}</strong> — falta {moeda(Math.max(0, centavos(valorFinal - jaPago)))}.
								</p>
							))}
						{confirmandoExclusao && parcelasSerie.length > 1 && (
							<div className="rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/80 dark:bg-rose-950/30 p-4 space-y-3">
								<div>
									<p className="text-xs font-black text-rose-800 dark:text-rose-200">
										Esta compra tem {parcelasSerie.length} parcelas ({moeda(parcelasSerie.reduce((s, p) => s + p.valor, 0))})
									</p>
									<p className="text-[11px] text-rose-700/80 dark:text-rose-300/80 mt-0.5">
										Escolha o que deseja excluir (esta ação não pode ser desfeita):
									</p>
									{parcelasSerie.some((p) => p.paga) && (original.terceiro || meta?.parceria_credor_id) && (
										<p className="text-[11px] font-semibold text-amber-800 dark:text-amber-200 mt-1.5 bg-amber-100/70 dark:bg-amber-900/30 px-2.5 py-1.5 rounded-lg">
											Valores já pagos nas parcelas excluídas serão abatidos automaticamente em outros itens em aberto — ou registrados para devolução se não houver saldo.
										</p>
									)}
								</div>
								<div className="flex flex-col gap-2">
									<button
										type="button"
										disabled={salvando}
										onClick={() => executarExclusao(parcelasSerie.map((p) => p.id))}
										className="w-full px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer">
										{salvando && <Loader2 size={13} className="animate-spin" />}
										<Trash2 size={13} /> Excluir toda a compra ({parcelasSerie.length} parcelas)
									</button>
									{(() => {
										const emAberto = parcelasSerie.filter((p) => !p.paga);
										if (emAberto.length > 0 && emAberto.length < parcelasSerie.length) {
											return (
												<button
													type="button"
													disabled={salvando}
													onClick={() => executarExclusao(emAberto.map((p) => p.id))}
													className="w-full px-3 py-2 rounded-xl border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 text-rose-700 dark:text-rose-300 text-xs font-bold cursor-pointer">
													Excluir só as em aberto ({emAberto.length} parcelas · {moeda(emAberto.reduce((s, p) => s + p.valor, 0))})
												</button>
											);
										}
										return null;
									})()}
									<div className="flex gap-2">
										<button
											type="button"
											disabled={salvando}
											onClick={() => executarExclusao([original.id])}
											className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer">
											Só esta parcela ({moeda(Number(original.valor))})
										</button>
										<button
											type="button"
											disabled={salvando}
											onClick={() => setConfirmandoExclusao(false)}
											className="px-3 py-2 rounded-xl text-xs font-bold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
											Cancelar
										</button>
									</div>
								</div>
							</div>
						)}

						<div className="flex items-center justify-between gap-2 pt-1">
							<button
								onClick={excluir}
								disabled={salvando}
								className="px-3 py-2.5 rounded-xl text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
								<Trash2 size={14} /> Excluir
							</button>
							<div className="flex gap-2">
								<button onClick={onClose} className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
									Cancelar
								</button>
								<button
									onClick={salvar}
									disabled={salvando}
									className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer">
									{salvando && <Loader2 size={14} className="animate-spin" />} Salvar
								</button>
							</div>
						</div>
					</>
				)}
			</div>
		</div>
	);
}
