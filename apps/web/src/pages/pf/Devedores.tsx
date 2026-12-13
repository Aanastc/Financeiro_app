import InputMoeda from "../../components/InputMoeda";
import { useState, useEffect, useMemo, useRef } from "react";
import { recebimentosDivisaoService } from "../../../../../packages/services/recebimentos-divisao.service";
import { authService } from "../../../../../packages/services/auth.service";
import { financeService } from "../../../../../packages/services/finance.service";
import { despesasCompartilhadasService } from "../../../../../packages/services/despesas-compartilhadas.service";
import type { Abatimento, Grupo } from "../../../../../packages/services/despesas-compartilhadas.service";
import { supabase } from "../../../../../packages/services/supabase";
import { buscarTodasPaginas } from "../../../../../packages/services/paginacao";
import { motion } from "framer-motion";
import { useSearchParams } from "react-router-dom";
import {
	ChevronLeft,
	Check,
	Download,
	Users,
	CheckCircle2,
	X,
	Plus,
	Sparkles,
	Search,
	UserCheck,
	Layers,
	ArrowRight,
	Send,
	Trash2,
	Receipt,
	Pencil,
	ArrowDownLeft,
	ArrowUpRight,
} from "lucide-react";
import toast from "react-hot-toast";
import AddContatoWeb from "../../components/AddContatoWeb";
import AddSplitDespesaModal from "../../components/AddSplitDespesaModal";
import ConviteAmigoModal from "../../components/ConviteAmigoModal";
import ChatAcordosIaModal from "../../components/ChatAcordosIaModal";
import ReceberPagamentoModal from "../../components/ReceberPagamentoModal";
import ListaPorData from "../../components/ListaPorData";
import ResumoDivisao from "../../components/divisao/ResumoDivisao";
import PessoasDivisao from "../../components/divisao/PessoasDivisao";
import DetalhePessoa from "../../components/divisao/DetalhePessoa";
import HistoricoDivisao from "../../components/divisao/HistoricoDivisao";
import PagamentosParaConfirmar from "../../components/divisao/PagamentosParaConfirmar";
import EditarLoteModal from "../../components/divisao/EditarLoteModal";
import PagarPessoaModal from "../../components/divisao/PagarPessoaModal";
import { compartilhadasComoTransacoes, montarPessoas, type ItemPessoa } from "../../lib/divisaoPessoas";
import EditarLancamentoModal from "../../components/EditarLancamentoModal";
import PedirTelefoneModal from "../../components/PedirTelefoneModal";
import CriarGrupoModal from "../../components/CriarGrupoModal";
import { conviteService, telefoneWhatsApp, type DespesaCompartilhadaComigo } from "../../../../../packages/services/convite.service";
import { exportarExcelGrupo, exportarExcelPessoa } from "../../lib/relatorioDivisao";
import { hojeISO } from "../../../../../packages/utils/datas";
import { assinaturasService } from "../../../../../packages/services/assinaturas.service";
import { notificacoesService } from "../../../../../packages/services/notificacoes.service";

export default function Devedores() {
	const [userId, setUserId] = useState<string>("");
	const [userName, setUserName] = useState<string>("Você");
	const [loading, setLoading] = useState(true);

	// DADOS
	const [devedores, setDevedores] = useState<any[]>([]);
	const [credores, setCredores] = useState<any[]>([]);
	const [contatos, setContatos] = useState<any[]>([]);
	const [grupos, setGrupos] = useState<Grupo[]>([]);
	const [todasDespesasSplit, setTodasDespesasSplit] = useState<any[]>([]);
	// Lançamentos dos outros membros nos grupos (somente leitura)
	const [despesasOutrosMembros, setDespesasOutrosMembros] = useState<any[]>([]);
	// Despesas que outras pessoas dividiram comigo (unificadas em Pessoas, Resumo e Histórico)
	const [compartilhadas, setCompartilhadas] = useState<DespesaCompartilhadaComigo[]>([]);
	const [usuariosComConta, setUsuariosComConta] = useState<Set<string>>(
		new Set(),
	);

	// NAVEGAÇÃO ENTRE ABAS
	const [activeTab, setActiveTab] = useState<
		"grupos" | "amigos" | "atividades" | "convites"
	>("amigos");
	const [termoBusca, setTermoBusca] = useState("");

	// VISÃO DETALHADA DE UM GRUPO SELECIONADO
	const [grupoSelecionado, setGrupoSelecionado] = useState<Grupo | null>(null);
	// Busca dentro das despesas do grupo aberto
	const [buscaDespesaGrupo, setBuscaDespesaGrupo] = useState("");
	useEffect(() => setBuscaDespesaGrupo(""), [grupoSelecionado?.id]);
	// Link direto para um grupo (ex.: botão "Abrir" no card da Home): /devedores?grupo=<id>
	const [searchParams, setSearchParams] = useSearchParams();
	const grupoDaUrl = searchParams.get("grupo");
	// Ao entrar/sair de um grupo, a página começa do topo
	useEffect(() => {
		window.scrollTo({ top: 0, behavior: "smooth" });
	}, [grupoSelecionado?.id]);

	// MODAIS
	const [isAddSplitOpen, setIsAddSplitOpen] = useState(false);
	const [isAddContatoOpen, setIsAddContatoOpen] = useState(false);
	const [isCriarGrupoOpen, setIsCriarGrupoOpen] = useState(false);
	const [isChatIaOpen, setIsChatIaOpen] = useState(false);
	const [contatoParaConvite, setContatoParaConvite] = useState<any>(null);
	// Recebimento de quem te deve (com a conta onde o dinheiro entrou)
	const [cobrarSemTelefone, setCobrarSemTelefone] = useState<any>(null);
	const [editandoId, setEditandoId] = useState<string | null>(null);
	// Painel lateral com tudo de uma pessoa
	const [pessoaAbertaId, setPessoaAbertaId] = useState<string | null>(null);
	// Evita cruzar saldos duas vezes ao mesmo tempo (recarregamentos em sequência)
	const compensandoRef = useRef(false);
	// Edição em lote (ex.: todas as compras de um vencimento)
	const [loteEdicao, setLoteEdicao] = useState<{ itens: any[]; titulo: string } | null>(null);
	// confirmandoAvisoIds: o recebimento confirma um ou mais "Paguei" avisados pela outra pessoa
	// "Paguei R$ X a fulano": um valor espalhado pelos itens que você deve (próprios ou compartilhados)
	const [pagandoPessoa, setPagandoPessoa] = useState<{ contato: { id: string; nome: string }; itens: ItemPessoa[] } | null>(null);
	const [receberDe, setReceberDe] = useState<{
		contato: { id: string; nome: string };
		itemIds?: string[];
		valorSugerido?: number;
		confirmandoAvisoIds?: string[];
		lotes?: { contato: { id: string; nome: string }; itemIds: string[]; valorSugerido: number }[];
	} | null>(null);
	const [initialGrupoIdForSplit, setInitialGrupoIdForSplit] = useState<
		string | null
	>(null);

	// LIQUIDAÇÃO / SETTLE UP
	const [paymentModalOpen, setPaymentModalOpen] = useState(false);
	const [selectedItemForPayment, setSelectedItemForPayment] =
		useState<any>(null);
	const [paymentDate, setPaymentDate] = useState(
		() => hojeISO(),
	);
	const [paymentType, setPaymentType] = useState<"total" | "parcial">("total");
	const [partialAmount, setPartialAmount] = useState("");
	// Acerto feito descontando um empréstimo/adiantamento (não sai dinheiro da conta agora)
	const [pagamentoCompensado, setPagamentoCompensado] = useState(false);

	const loadAllData = async () => {
		setLoading(true);
		try {
			const user = await authService.getCurrentUser();
			if (!user) return;
			setUserId(user.id);
			setUserName(
				user.nome || user.email?.split("@")[0] || "Você",
			);

			// Assinaturas ligadas a grupo (ex.: internet): lança os meses que faltam antes de listar
			const novosDoMes = await assinaturasService.gerarLancamentosDeGrupo(user.id).catch((e) => {
				console.warn("[Devedores] Lançamento automático de assinaturas no grupo:", e?.message || e);
				return [] as string[];
			});
			if (novosDoMes.length) notificacoesService.avisarDivisaoVinculados(novosDoMes);

			const [devedoresData, contatosRes, transacoesRes, gruposRes, outrosMembrosRes, compartilhadasRes] =
				await Promise.all([
					financeService.getDevedores(user.id),
					supabase
						.from("contatos")
						.select("*")
						.eq("usuario_id", user.id)
						.order("nome"),
					// Todas as páginas (o Supabase devolve no máximo 1000 linhas por consulta)
					buscarTodasPaginas<any>((de, ate) =>
						supabase
							.from("transacoes")
							.select("*, cartoes(id, nome, cor_hex), contas_bancarias(id, nome, instituicao), categorias(id, nome, cor_hex)")
							.eq("usuario_id", user.id)
							.or("terceiro.eq.true,observacao.ilike.%is_split%,observacao.ilike.%parceria_credor_id%")
							.order("data", { ascending: false })
							.order("id")
							.range(de, ate),
					).catch((erro) => {
						console.error("[Devedores] Falha ao carregar despesas compartilhadas:", erro);
						toast.error("Não foi possível carregar as despesas compartilhadas.");
						return [] as any[];
					}),
					despesasCompartilhadasService.getGrupos(user.id),
					despesasCompartilhadasService.getDespesasDeOutrosMembros(),
					conviteService.compartilhadasComigo(),
				]);

			setDevedores(devedoresData || []);
			setDespesasOutrosMembros(outrosMembrosRes || []);
			setCompartilhadas(compartilhadasRes || []);
			
			// Remove e-mails dummy @example.com e @exemplo.com dos contatos
			const contatosRaw = contatosRes.data || [];
			const contatosList = contatosRaw.map((c: any) => {
				const isFake = c.email && (c.email.toLowerCase().includes("@example.com") || c.email.toLowerCase().includes("@exemplo.com"));
				return isFake ? { ...c, email: null } : c;
			});

			const idsFake = contatosRaw
				.filter((c: any) => c.email && (c.email.toLowerCase().includes("@example.com") || c.email.toLowerCase().includes("@exemplo.com")))
				.map((c: any) => c.id);

			if (idsFake.length > 0) {
				supabase.from("contatos").update({ email: null }).in("id", idsFake).then(() => {});
			}

			setContatos(contatosList);
			setGrupos(gruposRes || []);

			const txs = transacoesRes || [];
			setTodasDespesasSplit(txs);

			// Mapeia e-mails que possuem conta no sistema
			const emailsDosContatos = Array.from(
				new Set(
					contatosList
						.map((c: any) => (c.email || "").toLowerCase().trim())
						.filter(Boolean),
				),
			);

			setUsuariosComConta(await authService.emailsComConta(emailsDosContatos as string[]));

			// Processamento de Credores (onde o usuário deve para alguém)
			const credoresMap = new Map();

			txs.forEach((g: any) => {
				let contatoEncontrado = null;
				let isCredorItem = false;
				let valorParcela = Number(g.valor || 0);
				let valorOriginal = valorParcela;

				if (g.observacao) {
					try {
						if (
							typeof g.observacao === "string" &&
							g.observacao.trim().startsWith("{")
						) {
							const meta = JSON.parse(g.observacao);
							if (meta.parceria_credor_id) {
								contatoEncontrado = contatosList.find(
									(c: any) => c.id === meta.parceria_credor_id,
								);
								isCredorItem = true;
								valorOriginal = meta.valor_total || valorParcela;
							}
						}
					} catch (e) {}
				}

				if (isCredorItem && contatoEncontrado) {
					const cId = contatoEncontrado.id;
					if (!credoresMap.has(cId)) {
						credoresMap.set(cId, {
							contato: contatoEncontrado,
							total_devido: 0,
							itens: [],
						});
					}

					const credor = credoresMap.get(cId);
					const cartaoNome = g.cartoes?.nome || null;
					const contaNome = g.contas_bancarias?.nome || null;
					const formaPagamento = g.cartao_id
						? (cartaoNome ? `Crédito (${cartaoNome})` : "Crédito")
						: g.conta_id
						? (contaNome ? `Débito (${contaNome})` : "Débito")
						: "Débito / Pix";

					// Já pago ou abatido (parcial): o que falta é o valor menos o que já foi acertado
					const jaAcertado = Number(getPaymentInfo(g.observacao)?.valor_pago) || 0;
					credor.itens.push({
						id: g.id,
						descricao: g.descricao,
						data: g.data,
						valor: valorParcela,
						valor_pago: jaAcertado,
						valor_parcela_usuario: Math.max(0, Math.round((valorParcela - jaAcertado) * 100) / 100),
						valor_original: valorOriginal,
						quitado: g.terceiro_pago || false,
						observacao: g.observacao,
						cartao_nome: cartaoNome,
						conta_nome: contaNome,
						forma_pagamento: formaPagamento,
						is_credito: Boolean(g.cartao_id),
					});
				}
			});

			const credoresList = Array.from(credoresMap.values()).map((c) => {
				const total_devido = c.itens
					.filter((i: any) => !i.quitado)
					.reduce(
						(sum: number, i: any) => sum + Number(i.valor_parcela_usuario),
						0,
					);
				// Parcelas em ordem de vencimento (1/6, 2/6, ...); quitadas vão para o fim
				const itens = [...c.itens].sort(
					(x: any, y: any) => Number(x.quitado) - Number(y.quitado) || String(x.data).localeCompare(String(y.data)),
				);
				return { ...c, itens, total_devido };
			});

			setCredores(credoresList);

			// Mesma pessoa nos dois lados: abate um do outro (como o Splitwise)
			const contatosNosDoisLados = (devedoresData || [])
				.filter((d: any) => Number(d.total_devido) > 0.009)
				.map((d: any) => d.contato)
				.filter((c: any) => credoresList.some((cr: any) => cr.contato?.id === c?.id && cr.total_devido > 0.009));
			if (contatosNosDoisLados.length > 0 && !compensandoRef.current) {
				compensandoRef.current = true;
				try {
					const hoje = hojeISO();
					const feitos: string[] = [];
					for (const c of contatosNosDoisLados) {
						const r = await recebimentosDivisaoService.compensarSaldos(user.id, c.id, hoje);
						if (r.valor > 0) feitos.push(`${r.valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} com ${c.nome.split(" ")[0]}`);
					}
					if (feitos.length) {
						toast.success(`Saldos cruzados: ${feitos.join(", ")} abatidos do que você deve.`, { duration: 6000 });
						compensandoRef.current = false;
						return loadAllData();
					}
				} catch (e) {
					console.warn("Não foi possível cruzar os saldos:", e);
				} finally {
					compensandoRef.current = false;
				}
			}

			// Se havia um grupo selecionado, atualiza-o com dados frescos
			if (grupoSelecionado) {
				const atualizado = gruposRes.find((g) => g.id === grupoSelecionado.id);
				if (atualizado) setGrupoSelecionado(atualizado);
			} else if (grupoDaUrl) {
				const doLink = (gruposRes || []).find((g) => g.id === grupoDaUrl);
				if (doLink) setGrupoSelecionado(doLink);
				setSearchParams((prev) => {
					const p = new URLSearchParams(prev);
					p.delete("grupo");
					return p;
				}, { replace: true });
			}
		} catch (error) {
			console.error(error);
			toast.error("Erro ao carregar despesas compartilhadas");
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		let isMounted = true;
		let channelTxs: any = null;
		let channelContatos: any = null;

		loadAllData();

		async function setupRealtime() {
			const {
				data: { user },
			} = await supabase.auth.getUser();
			if (user && isMounted) {
				channelTxs = financeService.subscribeToChanges(
					"transacoes",
					user.id,
					() => {
						if (isMounted) loadAllData();
					},
				);
				channelContatos = financeService.subscribeToChanges(
					"contatos",
					user.id,
					() => {
						if (isMounted) loadAllData();
					},
				);
			}
		}

		setupRealtime();

		return () => {
			isMounted = false;
			if (channelTxs) supabase.removeChannel(channelTxs);
			if (channelContatos) supabase.removeChannel(channelContatos);
		};
	}, []);

	const getPaymentInfo = (observacao: string) => {
		if (!observacao) return null;
		try {
			if (typeof observacao === "string" && observacao.trim().startsWith("{")) {
				return JSON.parse(observacao);
			}
		} catch (e) {}
		return null;
	};

	// COBRAR VIA WHATSAPP COM RELATÓRIO COMPARTILHADAS
	const handleCobrarWhatsApp = (devedor: any, telefoneInformado?: string | null) => {
		const telefone = telefoneWhatsApp(telefoneInformado ?? devedor.contato?.telefone);
		// Sem celular cadastrado: pede antes (uma vez só; fica salvo no contato)
		if (!telefone && telefoneInformado === undefined) {
			setCobrarSemTelefone(devedor);
			return;
		}

		const itensPendentes = (devedor.itens || [])
			.filter((i: any) => !i.terceiro_pago && getPaymentInfo(i.observacao)?.resposta_cobranca !== "recusada")
			.sort((a: any, b: any) => String(a.data).localeCompare(String(b.data)));
		if (itensPendentes.length === 0) {
			toast.error("Não há despesas pendentes para este contato.");
			return;
		}

		const itensText = itensPendentes
			.map((i: any) => {
				const dataFormatada = new Date(i.data + "T12:00:00").toLocaleDateString(
					"pt-BR",
				);
				const payInfo = getPaymentInfo(i.observacao);
				if (payInfo && typeof payInfo.valor_pago === "number") {
					const restante = Math.max(0, Number(i.valor) - payInfo.valor_pago);
					return `• ${i.descricao} (${dataFormatada}): R$ ${Number(i.valor).toFixed(2)} (Resta: R$ ${restante.toFixed(2)})`;
				}
				const opcional = payInfo?.opcional ? " — opcional" : "";
				return `• ${i.descricao} (${dataFormatada}): R$ ${Number(i.valor).toFixed(2)}${opcional}`;
			})
			.join("\n");

		const total = Number(devedor.total_devido).toFixed(2);
		const mensagem = `Olá, ${devedor.contato.nome}! Tudo bem?\n\nSegue o demonstrativo das despesas que dividimos:\n\n${itensText}\n\n*Total em aberto:* R$ ${total}\n\nPor favor, me envie o comprovante quando realizar o Pix. Valeu!`;

		// Sem telefone válido, o WhatsApp abre para escolher o contato manualmente
		const destino = telefone ? `https://wa.me/${telefone}` : "https://wa.me/";
		window.open(`${destino}?text=${encodeURIComponent(mensagem)}`, "_blank", "noopener");
	};

	const contatoTemConta = (c: any) =>
		Boolean(c && (c.usuario_vinculado_id || (c.email && usuariosComConta.has(String(c.email).toLowerCase()))));

	const contatoDoMembro = (m: any) =>
		contatos.find((c) => c.id === m.contato_id) ||
		(m.usuario_id ? contatos.find((c) => c.usuario_vinculado_id === m.usuario_id) : undefined);

	/** Convite a partir do grupo: usa o contato do membro ou cria um (e liga ao membro). */
	const handleConvidarMembro = async (membro: any) => {
		const existente = contatoDoMembro(membro);
		if (existente) {
			setContatoParaConvite(existente);
			return;
		}
		try {
			const mesmoNome = contatos.find(
				(c) => (c.nome || "").trim().toLowerCase() === (membro.nome || "").trim().toLowerCase(),
			);
			let contato = mesmoNome;
			if (!contato) {
				const { data, error } = await supabase
					.from("contatos")
					.insert([{ usuario_id: userId, nome: membro.nome, email: membro.email || null, telefone: membro.telefone || null }])
					.select()
					.single();
				if (error) throw error;
				contato = data;
			}
			await supabase.from("grupo_membros").update({ contato_id: contato.id }).eq("id", membro.id).is("contato_id", null);
			setContatoParaConvite(contato);
			loadAllData();
		} catch (e) {
			console.error(e);
			toast.error("Não foi possível preparar o convite.");
		}
	};

	const normalizarNome = (t?: string | null) =>
		(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

	/** Grupos em que o contato é membro (pelo vínculo ou pelo mesmo nome). */
	const gruposDoContato = (contato: any) =>
		grupos
			.map((g) => ({
				grupo: g,
				membro: (g.membros || []).find(
					(m) => !m.is_user && (m.contato_id === contato?.id || normalizarNome(m.nome) === normalizarNome(contato?.nome)),
				),
			}))
			.filter((x) => x.membro);

	/**
	 * Leva lançamentos feitos fora do grupo para dentro dele: só acrescenta ao
	 * JSON de observação o grupo, quem pagou e a parte do membro. Valores,
	 * datas e situação de pagamento não mudam.
	 */
	const handleMoverParaGrupo = async (devedor: any, grupo: Grupo, membro: any) => {
		const itens = (devedor.itens || []).filter((i: any) => !getPaymentInfo(i.observacao)?.grupo_id);
		if (itens.length === 0) return;
		if (!window.confirm(`Mover ${itens.length} lançamento(s) de ${devedor.contato.nome} para o grupo "${grupo.nome}"?

Valores, datas e pagamentos continuam iguais.`)) return;
		const eu = (grupo.membros || []).find((m) => m.is_user);
		const carregando = toast.loading("Movendo para o grupo...");
		try {
			for (let i = 0; i < itens.length; i += 20) {
				const lote = itens.slice(i, i + 20);
				const resultados = await Promise.all(
					lote.map((item: any) => {
						const obs = (item.observacao || "").trim();
						const meta = getPaymentInfo(obs) || (obs ? { observacao_original: obs } : {});
						// Sua parte da parcela, quando dá para saber (lançado pelo assistente: valor da compra / parcelas)
						const parteDele = Number(item.valor);
						const minhaParte =
							Number(meta.valor_compra) > 0
								? Math.max(0, Math.round((Number(meta.valor_compra) / (Number(meta.total_parcelas) || 1) - parteDele) * 100) / 100)
								: Number(meta.minha_cota) > 0
									? Number(meta.minha_cota)
									: 0;
						const novo = {
							...meta,
							grupo_id: grupo.id,
							grupo_nome: grupo.nome,
							valor_total: Math.round((parteDele + minhaParte) * 100) / 100,
							pago_por_id: eu?.id,
							participantes: [
								{ id: membro.id, nome: membro.nome, valor_devido: parteDele, contato_id: devedor.contato.id },
								{ id: eu?.id, nome: "Você", valor_devido: minhaParte, is_user: true },
							],
						};
						return supabase.from("transacoes").update({ observacao: JSON.stringify(novo) }).eq("id", item.id);
					}),
				);
				const erro = resultados.find((r) => r.error)?.error;
				if (erro) throw erro;
			}
			await supabase.from("grupo_membros").update({ contato_id: devedor.contato.id }).eq("id", membro.id).is("contato_id", null);
			toast.success(`${itens.length} lançamento(s) movidos para o grupo "${grupo.nome}".`, { id: carregando });
			loadAllData();
		} catch (e) {
			console.error(e);
			toast.error("Não foi possível mover todos os lançamentos. Tente de novo.", { id: carregando });
			loadAllData();
		}
	};

	const handleConvidarContato = (contato: any) => {
		setPessoaAbertaId(null);
		setContatoParaConvite(contato);
	};

	const handleAlternarOpcional = async (item: any, opcional: boolean) => {
		try {
			await financeService.definirCobrancaOpcional(item, opcional);
			toast.success(opcional ? "Marcada como opcional: a pessoa poderá recusar." : "Cobrança marcada como obrigatória.");
			loadAllData();
		} catch {
			toast.error("Não foi possível alterar a cobrança.");
		}
	};

	const handleDeleteContato = async (contatoId: string, nomeContato: string) => {
		if (!window.confirm(`Deseja realmente excluir o amigo/contato "${nomeContato}"?`)) return;
		try {
			const { error } = await supabase.from("contatos").delete().eq("id", contatoId);
			if (error) throw error;
			toast.success(`Contato "${nomeContato}" excluído.`);
			loadAllData();
		} catch (e: any) {
			toast.error(
				e?.code === "23503"
					? `"${nomeContato}" tem despesas ou grupos vinculados. Remova os vínculos antes de excluir.`
					: "Erro ao excluir contato.",
			);
		}
	};

	// LIQUIDAÇÃO (SETTLE UP)
	const handleOpenPaymentModal = (item: any) => {
		if (item.terceiro && item.contato_id) {
			const contato = contatos.find((c) => c.id === item.contato_id) || item.contatos;
			if (contato) {
				const pago = Number(getPaymentInfo(item.observacao)?.valor_pago) || 0;
				setReceberDe({
					contato: { id: contato.id, nome: contato.nome },
					itemIds: [item.id],
					valorSugerido: Math.max(0, Math.round((Number(item.valor) - pago - abatidoDe(item.id)) * 100) / 100),
				});
				return;
			}
		}
		setSelectedItemForPayment(item);
		setPaymentDate(hojeISO());
		setPaymentType("total");
		setPartialAmount("");
		setPagamentoCompensado(false);
		setPaymentModalOpen(true);
	};

	const handleConfirmarPagamento = async () => {
		if (!selectedItemForPayment) return;
		const valorOriginal = Number(
			selectedItemForPayment.valor ||
				selectedItemForPayment.valor_parcela_usuario ||
				0,
		);
		const infoAnterior = getPaymentInfo(selectedItemForPayment.observacao) || {};
		const jaPago = Number(infoAnterior.valor_pago) || 0;
		const restante = Math.max(0, Math.round((valorOriginal - jaPago) * 100) / 100);
		let valorPago = restante;
		let isTotal = paymentType === "total";

		if (!isTotal) {
			const parsedPartial = parseFloat(
				partialAmount.replace(/\./g, "").replace(",", "."),
			);
			if (
				isNaN(parsedPartial) ||
				parsedPartial <= 0 ||
				parsedPartial > restante
			) {
				toast.error(
					`Informe um valor maior que zero e até R$ ${restante.toFixed(2)} (restante)`,
				);
				return;
			}
			valorPago = parsedPartial;
			// Parcial que quita o restante vira pagamento total
			if (Math.abs(parsedPartial - restante) < 0.005) isTotal = true;
		}

		try {
			const obsTexto = selectedItemForPayment.observacao;
			// Observação em texto (ex.: "Categoria: Lazer") é preservada, não sobrescrita
			const base = getPaymentInfo(obsTexto) || (obsTexto ? { observacao_original: obsTexto } : {});
			const pagamentos = [
				...(Array.isArray(base.pagamentos) ? base.pagamentos : []),
				pagamentoCompensado
					? { valor: valorPago, data: paymentDate, tipo: "compensacao", descricao: "Abatido de empréstimo/adiantamento" }
					: { valor: valorPago, data: paymentDate },
			];
			const metadata = {
				...base,
				pagamentos,
				valor_pago: Math.round((jaPago + valorPago) * 100) / 100,
				data_pagamento: paymentDate,
				total: isTotal,
			};

			const { error } = await supabase
				.from("transacoes")
				.update({
					terceiro_pago: isTotal,
					observacao: JSON.stringify(metadata),
				})
				.eq("id", selectedItemForPayment.id);

			if (error) throw error;

			toast.success("Pagamento registrado com sucesso!");
			setPaymentModalOpen(false);
			setSelectedItemForPayment(null);
			setPartialAmount("");
			setPaymentType("total");
			loadAllData();
		} catch (error) {
			console.error(error);
			toast.error("Erro ao registrar pagamento");
		}
	};

	/** Remove os dados de pagamento da observação, devolvendo o texto original quando existir. */
	const observacaoSemPagamento = (obs?: string | null): string | null => {
		const info = getPaymentInfo(obs || "");
		if (!info) return obs ?? null;
		const { valor_pago, data_pagamento, total, pagamentos, observacao_original, ...resto } = info;
		if (Object.keys(resto).length === 0) return observacao_original ?? null;
		return JSON.stringify(observacao_original ? { ...resto, observacao_original } : resto);
	};

	const handleDesfazerPagamento = async (gastoId: string) => {
		// Abatimento entre saldos: desfaz dos dois lados (e não refaz sozinho)
		const metaItem = getPaymentInfo(
			todasDespesasSplit.find((t: any) => t.id === gastoId)?.observacao ||
				devedores.flatMap((d: any) => d.itens || []).find((t: any) => t.id === gastoId)?.observacao ||
				"",
		);
		const compensacoes = [
			...new Set(
				(Array.isArray(metaItem?.pagamentos) ? metaItem.pagamentos : [])
					.map((p: any) => p.compensacao_id)
					.filter(Boolean),
			),
		] as string[];
		if (compensacoes.length > 0) {
			if (!confirm("Este valor foi abatido do saldo com a mesma pessoa. Desfazer o abatimento dos dois lados?")) return;
			try {
				for (const id of compensacoes) await recebimentosDivisaoService.desfazerCompensacao(userId, id);
				toast.success("Abatimento desfeito.");
				loadAllData();
			} catch (e) {
				console.error(e);
				toast.error("Erro ao desfazer o abatimento");
			}
			return;
		}
		if (
			!confirm("Deseja realmente reabrir esta despesa e desfazer o pagamento?")
		)
			return;
		try {
			const { error } = await supabase
				.from("transacoes")
				.update({
					terceiro_pago: false,
					observacao: observacaoSemPagamento(todasDespesasSplit.find((t: any) => t.id === gastoId)?.observacao),
				})
				.eq("id", gastoId);

			if (error) throw error;

			toast.success("Despesa reaberta com sucesso!");
			loadAllData();
		} catch (error) {
			console.error(error);
			toast.error("Erro ao desfazer pagamento");
		}
	};

	const handleExcluirGrupo = async (grupo: Grupo) => {
		if (
			!confirm(
				`Deseja realmente excluir o grupo "${grupo.nome}"? As despesas existentes permanecerão no histórico.`,
			)
		)
			return;
		try {
			await despesasCompartilhadasService.excluirGrupo(userId, grupo.id);
			toast.success(`Grupo "${grupo.nome}" excluído`);
			if (grupoSelecionado?.id === grupo.id) {
				setGrupoSelecionado(null);
			}
			loadAllData();
		} catch (e) {
			toast.error("Erro ao excluir grupo");
		}
	};

	// CÁLCULOS TOTAIS

	// FILTROS DE BUSCA
	const gruposFiltrados = useMemo(() => {
		if (!termoBusca.trim()) return grupos;
		const q = termoBusca.toLowerCase();
		return grupos.filter(
			(g) =>
				g.nome.toLowerCase().includes(q) ||
				g.membros?.some((m) => m.nome.toLowerCase().includes(q)),
		);
	}, [grupos, termoBusca]);


	// DESPESAS DO GRUPO SELECIONADO
	const despesasDoGrupoSelecionado = useMemo(() => {
		if (!grupoSelecionado) return [];
		const membros = grupoSelecionado.membros || [];
		return [...todasDespesasSplit, ...despesasOutrosMembros]
			.filter((d) => getPaymentInfo(d.observacao)?.grupo_id === grupoSelecionado.id)
			.map((d) => {
				// Lançamentos levados ao grupo só com a parte de quem deve: completa a parte de
				// quem pagou (valor da compra / parcelas − partes dos outros). Só na exibição;
				// nada é gravado.
				const meta = getPaymentInfo(d.observacao);
				const parts: any[] = Array.isArray(meta?.participantes) ? meta.participantes : [];
				const pagadorId = meta?.pago_por_id;
				const valorCompra = Number(meta?.valor_compra) || 0;
				if (!pagadorId || valorCompra <= 0 || parts.some((p) => p.id === pagadorId)) return d;
				const pagador = membros.find((m) => m.id === pagadorId);
				if (!pagador) return d;
				const outros = parts.reduce((s, p) => s + (Number(p.valor_devido) || 0), 0);
				const parteDoPagador = Math.max(
					0,
					Math.round((valorCompra / (Number(meta.total_parcelas) || 1) - outros) * 100) / 100,
				);
				const corrigido = {
					...meta,
					valor_total: Math.round((outros + parteDoPagador) * 100) / 100,
					participantes: [
						...parts,
						{ id: pagador.id, nome: pagador.nome, valor_devido: parteDoPagador, ...(pagador.is_user && !d.de_outro_membro ? { is_user: true } : {}) },
					],
				};
				return { ...d, observacao: JSON.stringify(corrigido) };
			});
	}, [grupoSelecionado, todasDespesasSplit, despesasOutrosMembros]);

	// BALANÇO E SIMPLIFICAÇÃO DO GRUPO SELECIONADO
	const analiseDoGrupo = useMemo(() => {
		if (!grupoSelecionado || !grupoSelecionado.membros) return null;
		return despesasCompartilhadasService.calcularBalancoGrupo(
			grupoSelecionado.membros,
			despesasDoGrupoSelecionado,
		);
	}, [grupoSelecionado, despesasDoGrupoSelecionado]);

	// Abatimento automático dentro de cada grupo: o que você deve a alguém abate o que
	// essa pessoa te deve, dos vencimentos mais próximos para os mais distantes (só cálculo)
	const abatimentos = useMemo(() => {
		const todos = new Map<string, Abatimento>();
		const lancamentos = [...todasDespesasSplit, ...despesasOutrosMembros];
		for (const g of grupos) {
			const doGrupo = lancamentos.filter((d) => getPaymentInfo(d.observacao)?.grupo_id === g.id);
			if (doGrupo.length === 0) continue;
			despesasCompartilhadasService.calcularAbatimentos(g.membros || [], doGrupo).forEach((a, id) => todos.set(id, a));
		}
		return todos;
	}, [grupos, todasDespesasSplit, despesasOutrosMembros]);
	const abatidoDe = (id: string) => abatimentos.get(id)?.valor || 0;

	// Uma pessoa = um saldo (o que ela te deve menos o que você deve a ela),
	// incluindo despesas que outras pessoas lançaram com você para que todos tenham a mesma visualização.
	const pessoas = useMemo(
		() => montarPessoas(devedores, credores, abatimentos, compartilhadas, contatos),
		[devedores, credores, abatimentos, compartilhadas, contatos],
	);
	const todasTransacoesUnificadas = useMemo(() => {
		const ids = new Set(todasDespesasSplit.map((t) => t.id));
		const extras = compartilhadasComoTransacoes(compartilhadas, contatos).filter((t) => !ids.has(t.id));
		return [...todasDespesasSplit, ...extras];
	}, [todasDespesasSplit, compartilhadas, contatos]);

	const handleResponderOpcional = async (transacaoId: string, descricao: string, valor: number, aceitar: boolean) => {
		const fmtVal = valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
		if (!aceitar && !window.confirm(`Recusar a cobrança "${descricao}" (${fmtVal})?`)) return;
		const r = await conviteService.responderCobranca(transacaoId, aceitar);
		if (!r.ok) {
			toast.error(r.motivo === "ja_quitado" ? "Essa cobrança já foi quitada." : "Não foi possível responder agora.");
			return;
		}
		const seguintes = Number(r.parcelas_seguintes) || 0;
		toast.success(
			!aceitar
				? "Cobrança recusada."
				: seguintes > 0
					? `Cobrança aceita — e as próximas ${seguintes} parcela(s) também.`
					: "Cobrança aceita.",
		);
		loadAllData();
	};
	const pessoasFiltradas = useMemo(() => {
		const q = termoBusca.trim().toLowerCase();
		if (!q) return pessoas;
		return pessoas.filter((p) => (p.contato?.nome || "").toLowerCase().includes(q) || p.itens.some((i) => i.descricao.toLowerCase().includes(q)));
	}, [pessoas, termoBusca]);
	const pessoaAberta = pessoas.find((p) => p.contato.id === pessoaAbertaId) || null;
	const proximoGeral = useMemo(() => {
		const candidatos = pessoas.filter((p) => p.proximo).sort((a, b) => a.proximo!.data.localeCompare(b.proximo!.data));
		const p = candidatos[0];
		return p ? { ...p.proximo!, nome: p.contato.nome } : null;
	}, [pessoas]);
	const totalTeDevem = pessoas.reduce((s, p) => s + Math.max(0, p.saldo), 0);
	const totalVoceDeve = pessoas.reduce((s, p) => s + Math.max(0, -p.saldo), 0);

	return (
		<motion.div
			initial={{ opacity: 0 }}
			animate={{ opacity: 1 }}
			className="space-y-6 sm:space-y-8 pb-20">
			{!grupoSelecionado && !pessoaAberta && (
			<>
			<PagamentosParaConfirmar
				devedores={devedores}
				onConfirmar={(p) =>
					setReceberDe({ contato: p.contato, itemIds: [p.item.id], valorSugerido: p.valor, confirmandoAvisoIds: [p.item.id] })
				}
				onConfirmarTodos={(lista) => {
					if (lista.length === 0) return;
					const porContato = new Map<string, { contato: { id: string; nome: string }; itemIds: string[]; valorSugerido: number }>();
					for (const p of lista) {
						const cur = porContato.get(p.contato.id) || { contato: p.contato, itemIds: [], valorSugerido: 0 };
						cur.itemIds.push(p.item.id);
						cur.valorSugerido = Math.round((cur.valorSugerido + p.valor) * 100) / 100;
						porContato.set(p.contato.id, cur);
					}
					const lotes = Array.from(porContato.values());
					const avisoIds = lista.map((p) => p.item.id);
					if (lotes.length === 1) {
						setReceberDe({
							contato: lotes[0].contato,
							itemIds: lotes[0].itemIds,
							valorSugerido: lotes[0].valorSugerido,
							confirmandoAvisoIds: avisoIds,
						});
					} else {
						setReceberDe({
							contato: lotes[0].contato,
							lotes,
							confirmandoAvisoIds: avisoIds,
						});
					}
				}}
				onNaoRecebi={async (p) => {
					const r = await conviteService.responderPagamentoInformado(p.item.id, false);
					if (!r.ok) {
						toast.error("Não foi possível responder agora.");
						return;
					}
					toast.success(`${p.contato.nome.split(" ")[0]} foi avisada(o) que o pagamento não foi identificado.`);
					loadAllData();
				}}
			/>
			{/* TOPO */}
			<div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
				<div>
					<h1 className="text-2xl sm:text-3xl font-black text-slate-800 dark:text-slate-100 tracking-tight">Divisão de contas</h1>
					<p className="text-sm text-slate-500 dark:text-slate-400">Quem te deve, a quem você deve e o que vence em cada mês.</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<button
						onClick={() => setIsChatIaOpen(true)}
						className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white text-xs font-black flex items-center gap-2 shadow-md shadow-purple-500/20 cursor-pointer">
						<Sparkles size={15} /> Assistente IA
					</button>
					<button
						onClick={() => {
							setInitialGrupoIdForSplit(null);
							setIsAddSplitOpen(true);
						}}
						className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-2 shadow-md shadow-emerald-600/20 cursor-pointer">
						<Plus size={15} /> Nova despesa
					</button>
					<button
						onClick={() => setIsCriarGrupoOpen(true)}
						title="Criar grupo"
						className="px-3 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer">
						<Layers size={15} /> Grupo
					</button>
					<button
						onClick={() => setIsAddContatoOpen(true)}
						title="Adicionar contato"
						className="px-3 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer">
						<UserCheck size={15} /> Contato
					</button>
				</div>
			</div>

			<ResumoDivisao
				transacoes={todasTransacoesUnificadas}
				totalReceber={totalTeDevem}
				totalPagar={totalVoceDeve}
				proximo={proximoGeral}
				pessoasComSaldo={pessoas.filter((p) => Math.abs(p.saldo) > 0.009).length}
			/>
			</>
			)}

			{/* ========================================================
          ABAS DE NAVEGAÇÃO 
         ======================================================== */}
			{!grupoSelecionado && !pessoaAberta && (
				<div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-4">
						<div className="flex flex-wrap bg-slate-100 dark:bg-slate-800/80 p-1 rounded-2xl border border-slate-200 dark:border-slate-700 gap-1" role="tablist">
							{[
								{ id: "amigos" as const, rotulo: "Pessoas", n: pessoas.filter((p) => Math.abs(p.saldo) > 0.009).length, icone: <Users size={15} /> },
								{ id: "grupos" as const, rotulo: "Grupos", n: grupos.length, icone: <Layers size={15} /> },
								{ id: "atividades" as const, rotulo: "Histórico", n: null, icone: <Receipt size={15} /> },
								{ id: "convites" as const, rotulo: "Contatos", n: contatos.length, icone: <Send size={15} /> },
							].map((aba) => (
								<button
									key={aba.id}
									role="tab"
									aria-selected={activeTab === aba.id}
									onClick={() => setActiveTab(aba.id)}
									className={`px-4 py-2 rounded-xl font-black text-xs transition-all cursor-pointer flex items-center gap-2 ${
										activeTab === aba.id
											? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm"
											: "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
									}`}>
									{aba.icone} {aba.rotulo}
									{aba.n !== null && aba.n > 0 && (
										<span className="px-1.5 py-0.5 rounded-md bg-slate-200 dark:bg-slate-700 text-[10px] text-slate-600 dark:text-slate-300">{aba.n}</span>
									)}
								</button>
							))}
						</div>

					<div className="relative min-w-[260px]">
						<Search
							size={16}
							className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
						/>
						<input
							type="text"
							value={termoBusca}
							onChange={(e) => setTermoBusca(e.target.value)}
							placeholder="Buscar pessoa, grupo ou despesa..."
							className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl pl-10 pr-4 py-2.5 text-xs text-slate-800 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
						/>
					</div>
				</div>
			)}

			{/* ========================================================
          CONTEÚDO PRINCIPAL
         ======================================================== */}
			{loading ? (
				<div className="flex flex-col items-center justify-center py-20 gap-3">
					<div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-600"></div>
					<p className="text-xs text-slate-400 font-semibold">
						Carregando despesas compartilhadas...
					</p>
				</div>
			) : pessoaAberta ? (
				<DetalhePessoa
					pessoa={pessoaAberta}
					temConta={Boolean(pessoaAberta?.contato?.compartilhado) || contatoTemConta(pessoaAberta?.contato)}
					situacaoConvite={
						pessoaAberta?.contato?.compartilhado
							? "conta ativa no app"
							: conviteService.textoSituacao(pessoaAberta.contato, contatoTemConta(pessoaAberta.contato))
					}
					convitePendente={
						!pessoaAberta?.contato?.compartilhado &&
						conviteService.situacao(pessoaAberta.contato, contatoTemConta(pessoaAberta.contato)) === "pendente"
					}
					onClose={() => setPessoaAbertaId(null)}
					onReceber={(itemIds, valor) =>
						setReceberDe({ contato: { id: pessoaAberta.contato.id, nome: pessoaAberta.contato.nome }, itemIds, valorSugerido: valor })
					}
					onPagar={(item) => {
						if (item.compartilhado) {
							setPagandoPessoa({
								contato: { id: pessoaAberta.contato.id, nome: pessoaAberta.contato.nome },
								itens: [item],
							});
						} else {
							handleOpenPaymentModal(item.raw);
						}
					}}
					onPagarVarios={(itens) =>
						setPagandoPessoa({
							contato: { id: pessoaAberta.contato.id, nome: pessoaAberta.contato.nome },
							itens: itens || pessoaAberta.itens.filter((i) => i.direcao === "PAGAR" && !i.quitado && !i.recusado),
						})
					}
					onEditar={(id) => setEditandoId(id)}
					onDesfazer={(id) => handleDesfazerPagamento(id)}
					onAlternarOpcional={(item) => handleAlternarOpcional(item.raw, !item.opcional)}
					onResponderOpcional={(item, aceitar) => handleResponderOpcional(item.id, item.descricao, item.valor, aceitar)}
					onCobrar={() => pessoaAberta?.devedor && handleCobrarWhatsApp(pessoaAberta.devedor)}
					onExcel={() => {
						const comoLanc = (i: ItemPessoa) =>
							i.compartilhado
								? {
										data: i.data,
										valor: i.valor,
										descricao: i.descricao,
										terceiro_pago: i.quitado,
										quitado: i.quitado,
										observacao: JSON.stringify({
											valor_pago: i.pago || 0,
											opcional: i.opcional,
											resposta_cobranca: i.resposta || undefined,
											parcela: i.raw?.parcela || undefined,
											total_parcelas: i.raw?.total_parcelas || undefined,
										}),
									}
								: i.raw;
						exportarExcelPessoa({
							nome: pessoaAberta.contato.nome,
							itens: pessoaAberta.itens.filter((i) => i.direcao === "RECEBER").map(comoLanc),
							itensPagar: pessoaAberta.itens.filter((i) => i.direcao === "PAGAR").map(comoLanc),
						}).catch(() => toast.error("Não foi possível gerar a planilha."));
					}}
					onConvidar={() => handleConvidarContato(pessoaAberta.contato)}
					extra={
						pessoaAberta?.devedor
							? (() => {
									const d = pessoaAberta.devedor;
									const foraDoGrupo = (d.itens || []).filter((i: any) => !getPaymentInfo(i.observacao)?.grupo_id).length;
									const opcoes = gruposDoContato(d.contato);
									if (foraDoGrupo === 0 || opcoes.length === 0) return null;
									return (
										<div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-purple-50 dark:bg-purple-950/30 border border-purple-100 dark:border-purple-900/50">
											<span className="text-xs font-semibold text-purple-800 dark:text-purple-200">{foraDoGrupo} lançamento(s) fora de grupo</span>
											{opcoes.map(({ grupo, membro }) => (
												<button
													key={grupo.id}
													onClick={() => handleMoverParaGrupo(d, grupo, membro)}
													className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold cursor-pointer">
													Mover para o grupo {grupo.nome}
												</button>
											))}
										</div>
									);
								})()
							: null
					}
				/>
			) : grupoSelecionado ? (
				/* ========================================================
           VISÃO DETALHADA DO GRUPO SELECIONADO
           ======================================================== */
				<div className="space-y-6 animate-in fade-in duration-200">
					{/* CABEÇALHO DO GRUPO */}
					{(() => {
						const cor = grupoSelecionado.cor_hex || "#8b5cf6";
						const membros = grupoSelecionado.membros || [];
						const meuBalanco = analiseDoGrupo?.balancos.find(
							(b) => membros.find((m) => m.id === b.membroId)?.is_user,
						);
						const saldo = meuBalanco?.saldoLiquido || 0;
						const fmt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
						const kpis = [
							{ rotulo: "Total gasto no grupo", valor: fmt(analiseDoGrupo?.totalGastoGrupo || 0), cor: "text-slate-800 dark:text-slate-100" },
							{ rotulo: "Você pagou", valor: fmt(meuBalanco?.totalPago || 0), cor: "text-slate-800 dark:text-slate-100" },
							{ rotulo: "Sua parte", valor: fmt(meuBalanco?.totalDevido || 0), cor: "text-slate-800 dark:text-slate-100" },
							{
								rotulo: saldo > 0.01 ? "Te devem no grupo" : saldo < -0.01 ? "Você deve no grupo" : "Seu saldo",
								valor: Math.abs(saldo) > 0.01 ? fmt(Math.abs(saldo)) : "Tudo certo",
								cor:
									saldo > 0.01
										? "text-emerald-600 dark:text-emerald-400"
										: saldo < -0.01
											? "text-rose-600 dark:text-rose-400"
											: "text-slate-500 dark:text-slate-400",
							},
						];
						return (
							<>
								<div
									className="bg-white dark:bg-slate-900 p-5 sm:p-7 rounded-3xl sm:rounded-[36px] shadow-sm border border-slate-100 dark:border-slate-800 border-t-4 space-y-5"
									style={{ borderTopColor: cor }}>
									<button
										onClick={() => setGrupoSelecionado(null)}
										className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 transition-colors cursor-pointer">
										<ChevronLeft size={15} /> Todos os grupos
									</button>

									<div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
										<div className="flex items-center gap-4 min-w-0">
											<div
												className="w-14 h-14 shrink-0 rounded-2xl text-white flex items-center justify-center shadow-md"
												style={{ backgroundColor: cor }}>
												<Users size={26} />
											</div>
											<div className="min-w-0">
												<p className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
													{grupoSelecionado.compartilhado
														? `Grupo de ${(grupoSelecionado.dono_nome || "outra pessoa").split(" ")[0]}`
														: "Grupo"}
												</p>
												<h1 className="text-2xl sm:text-3xl font-black text-slate-800 dark:text-slate-100 tracking-tight truncate">
													{grupoSelecionado.nome}
												</h1>
												<div className="mt-1.5 flex flex-wrap items-center gap-1.5">
													{membros.map((m) => {
														const ativo = !m.is_user && (grupoSelecionado.compartilhado ? Boolean(m.usuario_id) : contatoTemConta(contatoDoMembro(m)));
														return (
															<span
																key={m.id}
																className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
																{m.is_user ? `${m.nome} (você)` : m.nome}
																{ativo && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" title="Conta ativa no app" />}
															</span>
														);
													})}
												</div>
											</div>
										</div>

										<div className="flex flex-wrap items-center gap-2">
											{(() => {
												const pagaveisGrupo: ItemPessoa[] = despesasDoGrupoSelecionado
													.filter((d) => {
														if (d.terceiro_pago) return false;
														const m = getPaymentInfo(d.observacao) || {};
														const deOutro = Boolean(d.de_outro_membro);
														const pagador = membros.find((mb) => mb.id === m.pago_por_id);
														const vocePagou = Boolean(pagador?.is_user || (!deOutro && m.voce_pagou));
														if (vocePagou) return false;
														if (m.resposta_cobranca === "recusada") return false;
														if (m.opcional && m.resposta_cobranca !== "aceita") return false;
														if (deOutro && m.pagamento_informado) return false;
														const abertoB = Math.max(0, Number(d.valor) - (Number(m.valor_pago) || 0));
														const rest = Math.max(0, Math.round((abertoB - abatidoDe(d.id)) * 100) / 100);
														return rest > 0.009;
													})
													.map((d) => {
														const m = getPaymentInfo(d.observacao) || {};
														const deOutro = Boolean(d.de_outro_membro);
														const abertoB = Math.max(0, Number(d.valor) - (Number(m.valor_pago) || 0));
														const abt = Math.min(abertoB, abatidoDe(d.id));
														const rest = Math.max(0, Math.round((abertoB - abt) * 100) / 100);
														const titulo = String(m.descricao_original || d.descricao || "")
															.replace(new RegExp(`\\s*\\[${grupoSelecionado.nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\s*$`), "")
															.trim();
														return {
															id: d.id,
															data: d.data,
															descricao: titulo,
															valor: Number(d.valor) || 0,
															pago: Number(m.valor_pago) || 0,
															aberto: rest,
															quitado: false,
															direcao: "PAGAR" as const,
															opcional: Boolean(m.opcional),
															resposta: m.resposta_cobranca || null,
															recusado: false,
															compensado: false,
															abatido: abt,
															abatidoDe: abatimentos.get(d.id)?.origens || [],
															grupo: grupoSelecionado.nome,
															compartilhado: deOutro,
															pagamentoInformado: m.pagamento_informado || null,
															raw: d,
														};
													});
												if (pagaveisGrupo.length === 0) return null;
												const credorPrincipal =
													analiseDoGrupo?.simplificacao.find((s) => membros.find((mb) => mb.id === s.devedorId)?.is_user)?.credorNome ||
													grupoSelecionado.dono_nome ||
													membros.find((mb) => !mb.is_user)?.nome ||
													"outra pessoa";
												return (
													<button
														onClick={() =>
															setPagandoPessoa({
																contato: { id: `grupo:${grupoSelecionado.id}`, nome: credorPrincipal },
																itens: pagaveisGrupo,
															})
														}
														className="px-4 py-3 bg-rose-600 hover:bg-rose-700 text-white rounded-2xl font-black text-xs shadow-md shadow-rose-600/20 transition-all cursor-pointer flex items-center gap-2 whitespace-nowrap">
														<Send size={15} /> Paguei
													</button>
												);
											})()}
											<button
												onClick={() => {
													setInitialGrupoIdForSplit(grupoSelecionado.id);
													setIsAddSplitOpen(true);
												}}
												className="px-4 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-black text-xs shadow-md shadow-emerald-600/20 transition-all cursor-pointer flex items-center gap-2 whitespace-nowrap">
												<Plus size={16} /> Adicionar despesa
											</button>
											<button
												onClick={() => setIsChatIaOpen(true)}
												className="px-4 py-3 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white rounded-2xl font-black text-xs shadow-md shadow-purple-500/20 transition-all cursor-pointer flex items-center gap-2 whitespace-nowrap">
												<Sparkles size={16} /> Lançar com IA
											</button>
											<button
												onClick={() =>
													exportarExcelGrupo({
														grupo: grupoSelecionado,
														despesas: despesasDoGrupoSelecionado,
														balancos: analiseDoGrupo?.balancos,
														acertos: analiseDoGrupo?.simplificacao,
													}).catch(() => toast.error("Não foi possível gerar a planilha."))
												}
												className="px-4 py-3 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-2xl font-bold text-xs transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
												title="Baixar planilha do grupo">
												<Download size={16} /> Excel
											</button>
											{!grupoSelecionado.compartilhado && (
											<button
												onClick={() => handleExcluirGrupo(grupoSelecionado)}
												className="p-3 bg-slate-100 hover:bg-rose-100 text-slate-500 hover:text-rose-600 dark:bg-slate-800 dark:hover:bg-rose-950/50 dark:text-slate-400 dark:hover:text-rose-400 rounded-2xl transition-colors cursor-pointer"
												title="Excluir grupo"
												aria-label="Excluir grupo">
												<Trash2 size={16} />
											</button>
											)}
										</div>
									</div>
								</div>

								<div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
									{kpis.map((k, idx) => {
										const isSaldo = idx === kpis.length - 1;
										const sub =
											idx === 0
												? "Soma de todas as compras"
												: idx === 1
													? "Total pago do seu bolso"
													: idx === 2
														? "Sua fatia justa no grupo"
														: "Saldo líquido a acertar";
										const destaqueSaldo = isSaldo
											? k.cor.includes("emerald")
												? "bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200/80 dark:border-emerald-900/50"
												: k.cor.includes("rose")
													? "bg-rose-50/70 dark:bg-rose-950/25 border-rose-200/80 dark:border-rose-900/50"
													: "bg-white dark:bg-slate-900 border-slate-100 dark:border-slate-800"
											: "bg-white dark:bg-slate-900 border-slate-100 dark:border-slate-800";
										return (
											<div
												key={k.rotulo}
												className={`p-4 sm:p-5 rounded-3xl border shadow-sm transition-colors ${destaqueSaldo}`}>
												<p className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">{k.rotulo}</p>
												<p className={`text-lg sm:text-2xl font-black tabular-nums mt-1 ${k.cor}`}>{k.valor}</p>
												<p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">{sub}</p>
											</div>
										);
									})}
								</div>
							</>
						);
					})()}

					{/* ACERTOS E MEMBROS DO GRUPO */}
					{analiseDoGrupo && (() => {
						const membros = grupoSelecionado.membros || [];
						const fmt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
						const nomeExibido = (nome: string, id?: string) =>
							membros.find((m) => m.id === id)?.is_user ? `${nome.split(" ")[0]} (você)` : nome.split(" ")[0];
						const totalGrupoPago = analiseDoGrupo.balancos.reduce((acc, b) => acc + Math.max(0, b.totalPago), 0) || 1;
						return (
							<div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5">
								{/* QUEM PAGA QUEM (menor número de transferências) */}
								<div className="lg:col-span-4 bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-4">
									<div>
										<h3 className="font-black text-base text-slate-800 dark:text-slate-100">Acerto final</h3>
										<p className="text-xs text-slate-500 dark:text-slate-400">Transferência sugerida para zerar o grupo</p>
									</div>

									{analiseDoGrupo.simplificacao.length === 0 ? (
										<div className="p-5 text-center text-slate-500 dark:text-slate-400 text-xs font-semibold bg-slate-50 dark:bg-slate-800/40 rounded-2xl">
											<CheckCircle2 size={26} className="mx-auto text-emerald-500 mb-1.5" />
											Tudo acertado neste grupo.
										</div>
									) : (
										<div className="space-y-2.5 flex-1 flex flex-col justify-center">
											{analiseDoGrupo.simplificacao.map((s, idx) => (
												<div
													key={idx}
													className="p-4 bg-slate-50/90 dark:bg-slate-800/50 rounded-2xl border border-slate-200/70 dark:border-slate-700/60 flex items-center justify-between gap-3">
													<div className="min-w-0">
														<div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
															<span className="w-6 h-6 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[10px] font-black flex items-center justify-center shrink-0">
																{s.devedorNome.charAt(0).toUpperCase()}
															</span>
															<span className="truncate">{nomeExibido(s.devedorNome, s.devedorId)}</span>
															<ArrowRight size={13} className="shrink-0 text-slate-400" />
															<span className="w-6 h-6 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-black flex items-center justify-center shrink-0">
																{s.credorNome.charAt(0).toUpperCase()}
															</span>
															<span className="truncate text-emerald-700 dark:text-emerald-300">{nomeExibido(s.credorNome, s.credorId)}</span>
														</div>
														<p className="text-[10.5px] text-slate-400 dark:text-slate-500 mt-1">
															{s.devedorNome.split(" ")[0]} transfere para {s.credorNome.split(" ")[0]}
														</p>
													</div>
													<span className="font-black text-base tabular-nums text-emerald-600 dark:text-emerald-400 shrink-0">
														{fmt(s.valor)}
													</span>
												</div>
											))}
										</div>
									)}
								</div>

								{/* MEMBROS */}
								<div className="lg:col-span-8 bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
									<div className="flex items-center justify-between gap-2">
										<div>
											<h3 className="font-black text-base text-slate-800 dark:text-slate-100">Resumo por pessoa</h3>
											<p className="text-xs text-slate-500 dark:text-slate-400">Comparativo entre o que cada um pagou e sua parte justa</p>
										</div>
										<span className="text-[11px] font-bold text-slate-400 dark:text-slate-500">
											{analiseDoGrupo.balancos.length} participantes
										</span>
									</div>

									<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
										{analiseDoGrupo.balancos.map((b) => {
											const membro = membros.find((m) => m.id === b.membroId);
											const ehVoce = Boolean(membro?.is_user);
											const contato = membro && !ehVoce ? contatoDoMembro(membro) : undefined;
											const ativo = !ehVoce && contatoTemConta(contato);
											const pctPago = Math.min(100, Math.round((Math.max(0, b.totalPago) / totalGrupoPago) * 100));
											return (
												<div
													key={b.membroId}
													className="p-4 rounded-2xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-col justify-between gap-3">
													{/* Cabeçalho: Avatar + Nome + Status */}
													<div className="flex items-center justify-between gap-2">
														<div className="flex items-center gap-2.5 min-w-0">
															<div
																className={`w-8 h-8 rounded-full text-xs font-black flex items-center justify-center shrink-0 ${
																	ehVoce
																		? "bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300"
																		: "bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200"
																}`}>
																{b.nome.charAt(0).toUpperCase()}
															</div>
															<div className="min-w-0">
																<h4 className="font-black text-sm text-slate-800 dark:text-slate-100 truncate flex items-center gap-1.5">
																	<span className="truncate">{b.nome}</span>
																	{ehVoce && <span className="text-[10px] font-bold text-purple-600 dark:text-purple-400 shrink-0">(você)</span>}
																</h4>
																{membro && !ehVoce && !grupoSelecionado.compartilhado && (
																	<span className={`inline-flex items-center gap-1 text-[10px] font-bold ${ativo ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"}`}>
																		<span className={`w-1.5 h-1.5 rounded-full ${ativo ? "bg-emerald-500" : "bg-slate-400"}`} />
																		{conviteService.textoSituacao(contato, ativo)}
																	</span>
																)}
															</div>
														</div>

														{b.saldoLiquido > 0.01 ? (
															<span className="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-black tabular-nums bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
																+ {fmt(b.saldoLiquido)}
															</span>
														) : b.saldoLiquido < -0.01 ? (
															<span className="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-black tabular-nums bg-rose-500/15 text-rose-700 dark:text-rose-300">
																− {fmt(Math.abs(b.saldoLiquido))}
															</span>
														) : (
															<span className="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-200/70 text-slate-600 dark:bg-slate-700 dark:text-slate-300">
																em dia
															</span>
														)}
													</div>

													{/* Grade limpa Pagou x Parte justa */}
													<div className="grid grid-cols-2 gap-2">
														<div className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900/70 border border-slate-100 dark:border-slate-800">
															<span className="block text-[9.5px] font-bold uppercase tracking-wider text-slate-400">Pagou</span>
															<span className="block font-black text-xs tabular-nums text-slate-800 dark:text-slate-100 mt-0.5">
																{fmt(b.totalPago)}
															</span>
														</div>
														<div className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900/70 border border-slate-100 dark:border-slate-800">
															<span className="block text-[9.5px] font-bold uppercase tracking-wider text-slate-400">Parte justa</span>
															<span className="block font-black text-xs tabular-nums text-slate-600 dark:text-slate-300 mt-0.5">
																{fmt(b.totalDevido)}
															</span>
														</div>
													</div>

													{/* Barra visual de participação nos pagamentos */}
													<div className="space-y-1">
														<div className="flex items-center justify-between text-[10px] font-semibold text-slate-400">
															<span>Pagou {pctPago}% das compras</span>
															<span>
																{b.saldoLiquido > 0.01 ? "a receber" : b.saldoLiquido < -0.01 ? "a pagar" : "quitado"}
															</span>
														</div>
														<div className="h-1.5 rounded-full bg-slate-200/80 dark:bg-slate-700/70 overflow-hidden">
															<div
																className={`h-full rounded-full ${
																	b.saldoLiquido > 0.01
																		? "bg-emerald-500"
																		: b.saldoLiquido < -0.01
																			? "bg-rose-400"
																			: "bg-slate-400"
																}`}
																style={{ width: `${pctPago}%` }}
															/>
														</div>
													</div>

													{membro && !ehVoce && !grupoSelecionado.compartilhado && !ativo && (
														<div className="flex justify-end pt-1">
															<button
																onClick={() => handleConvidarMembro(membro)}
																className="px-2.5 py-1 rounded-full bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/50 dark:text-indigo-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors">
																<Send size={12} /> {conviteService.situacao(contato, ativo) === "pendente" ? "Reenviar convite" : "Convidar para o app"}
															</button>
														</div>
													)}
												</div>
											);
										})}
									</div>
								</div>
							</div>
						);
					})()}

					{/* DESPESAS DO GRUPO (agrupadas por data: uma compra parcelada vira uma linha por mês) */}
					{(() => {
						const membros = grupoSelecionado.membros || [];
						const fmt = (v: number) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
						const info = (d: any) => {
							const meta = getPaymentInfo(d.observacao) || {};
							const pagador = membros.find((m) => m.id === meta.pago_por_id);
							// Nos lançamentos de outro membro, "is_user"/"voce_pagou" se referem a quem lançou
							const deOutro = Boolean(d.de_outro_membro);
							const voce = Boolean(pagador?.is_user || (!deOutro && meta.voce_pagou));
							const minha = (meta.participantes || []).find(
								(p: any) => (!deOutro && p.is_user) || membros.find((m) => m.id === p.id)?.is_user,
							);
							return {
								meta,
								deOutro,
								autor: deOutro ? String(d.autor_nome || "outro membro").split(" ")[0] : null,
								quemPagou: voce
									? "você"
									: (deOutro ? pagador?.nome || meta.pago_por_nome : meta.pago_por_nome || pagador?.nome) || "outra pessoa",
								minhaParte: minha ? Number(minha.valor_devido) || 0 : null,
								total: Number(meta.valor_total || d.valor) || 0,
								titulo: String(meta.descricao_original || d.descricao || "")
									.replace(new RegExp(`\\s*\\[${grupoSelecionado.nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\s*$`), "")
									.trim(),
							};
						};
						const compras = new Set(despesasDoGrupoSelecionado.map((d) => info(d).titulo)).size;
						// Busca: descrição, quem pagou, valor ("42,90" ou "42.9") ou data ("05/12")
						const semAcentoBusca = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
						const termos = semAcentoBusca(buscaDespesaGrupo.trim()).split(/\s+/).filter(Boolean);
						const despesasFiltradas = termos.length
							? despesasDoGrupoSelecionado.filter((d) => {
									const i = info(d);
									const dataCompra = String(i.meta.data_compra || d.data || "").slice(0, 10);
									const [a, m, dia] = dataCompra.split("-");
									const valores = [i.total, Number(d.valor) || 0, i.minhaParte || 0].map((v) => v.toFixed(2));
									const texto = semAcentoBusca(
										[
											i.titulo,
											d.descricao,
											i.quemPagou,
											i.autor || "",
											dia && m ? `${dia}/${m}/${a}` : "",
											...valores,
											...valores.map((v) => v.replace(".", ",")),
										].join(" "),
									);
									return termos.every((t) => texto.includes(t));
								})
							: despesasDoGrupoSelecionado;
						const meses = new Set(despesasDoGrupoSelecionado.map((d) => String(d.data || "").slice(0, 7))).size;

						// Em aberto depois de pagamentos; e se o abatimento automático já cobriu tudo
						const abertoDe = (d: any) => Math.max(0, Number(d.valor) - (Number(getPaymentInfo(d.observacao)?.valor_pago) || 0));
						const quitadoPorAbatimento = (d: any) =>
							!d.terceiro_pago && abatidoDe(d.id) > 0 && abatidoDe(d.id) >= abertoDe(d) - 0.01;
						const seloAbatido = (
							<span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
								Quitado por abatimento
							</span>
						);
						const statusItem = (d: any, pequeno = false) =>
							quitadoPorAbatimento(d) ? (
								seloAbatido
							) : d.terceiro_pago ? (
								<span className="flex items-center gap-2">
									<span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
										Quitado
									</span>
									<button
										onClick={() => handleDesfazerPagamento(d.id)}
										title="Reabrir esta despesa"
										className="text-[11px] font-bold text-slate-500 hover:text-rose-600 dark:text-slate-400 underline cursor-pointer">
										Desfazer
									</button>
								</span>
							) : pequeno ? null : (
								<button
									onClick={() => handleOpenPaymentModal(d)}
									className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer">
									Registrar pagamento
								</button>
							);

						return (
							<div className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
								<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
									<div>
										<h3 className="font-black text-base text-slate-800 dark:text-slate-100">Despesas do grupo</h3>
										{despesasDoGrupoSelecionado.length > 0 && (
											<p className="text-xs text-slate-500 dark:text-slate-400">
												{compras} {compras === 1 ? "compra" : "compras"} · {meses} {meses === 1 ? "mês" : "meses"}
												{termos.length > 0 && ` · ${despesasFiltradas.length} encontrada${despesasFiltradas.length === 1 ? "" : "s"}`}
											</p>
										)}
									</div>
									{despesasDoGrupoSelecionado.length > 0 && (
										<div className="relative w-full sm:w-72">
											<Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
											<input
												value={buscaDespesaGrupo}
												onChange={(e) => setBuscaDespesaGrupo(e.target.value)}
												placeholder="Buscar despesa, valor ou data"
												className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-purple-500"
											/>
											{buscaDespesaGrupo && (
												<button
													onClick={() => setBuscaDespesaGrupo("")}
													title="Limpar busca"
													className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer">
													<X size={14} />
												</button>
											)}
										</div>
									)}
								</div>

								{despesasDoGrupoSelecionado.length === 0 ? (
									<div className="p-8 text-center text-slate-500 dark:text-slate-400 text-xs font-medium bg-slate-50 dark:bg-slate-800/40 rounded-2xl">
										Nenhuma despesa neste grupo ainda. Use "Adicionar despesa" ou "Lançar com IA".
									</div>
								) : despesasFiltradas.length === 0 ? (
									<div className="p-8 text-center text-slate-500 dark:text-slate-400 text-xs font-medium bg-slate-50 dark:bg-slate-800/40 rounded-2xl">
										Nenhuma despesa com "{buscaDespesaGrupo.trim()}".
									</div>
								) : (
									<ListaPorData
										itens={despesasFiltradas}
										abrirTodos={termos.length > 0}
										separarQuitados
										itemQuitado={(d: any) =>
											Boolean(d.terceiro_pago) ||
											quitadoPorAbatimento(d) ||
											info(d).meta.resposta_cobranca === "recusada" ||
											abertoDe(d) <= 0.005
										}
										dataDe={(d: any) => String(d.data || "").slice(0, 7)}
										ordem="asc"
										ordenarItens={(a: any, b: any) => {
											const ia = info(a);
											const ib = info(b);
											const da = String(ia.meta.data_compra || a.data || "").slice(0, 10);
											const db = String(ib.meta.data_compra || b.data || "").slice(0, 10);
											const cmpData = da.localeCompare(db);
											if (cmpData !== 0) return cmpData;
											return ia.titulo.localeCompare(ib.titulo, "pt-BR");
										}}
										cabecalho={
											<div className="hidden lg:grid lg:grid-cols-[minmax(0,1fr)_96px_96px_132px_196px] items-center gap-3 pb-2.5 mb-1 border-b border-slate-100 dark:border-slate-800 text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500">
												<span>Despesa / Mês</span>
												<span className="text-right">Compra</span>
												<span className="text-right">Sua parte</span>
												<span className="text-right">A receber / pagar</span>
												<span className="text-right">Ações</span>
											</div>
										}
										resumo={(lista: any[]) => {
											const infos = lista.map(info);
											const totalCompra = infos.reduce((s, i) => s + i.total, 0);
											const minha = infos.reduce((s, i) => s + (i.minhaParte || 0), 0);
											const metas = lista.map((d) => info(d).meta);
											const aguardando = metas.filter((m) => m.opcional && !m.resposta_cobranca).length;
											const aceitos = metas.filter((m) => m.opcional && m.resposta_cobranca === "aceita").length;
											const recusados = metas.filter((m) => m.opcional && m.resposta_cobranca === "recusada").length;
											const pagadores = [...new Set(infos.map((i) => i.quemPagou))];

											// Cálculo com sinal para meses que misturam compras suas (+ receber) e de outro membro (− pagar)
											let brutoReceber = 0;
											let abatReceber = 0;
											let liqReceber = 0;
											let brutoPagar = 0;
											let abatPagar = 0;
											let liqPagar = 0;
											lista.forEach((d, idx) => {
												const ab = abertoDe(d);
												const abt = Math.min(ab, abatidoDe(d.id));
												const rest = Math.max(0, ab - abt);
												if (infos[idx].quemPagou === "você") {
													brutoReceber += ab;
													abatReceber += abt;
													liqReceber += rest;
												} else {
													brutoPagar += ab;
													abatPagar += abt;
													liqPagar += rest;
												}
											});
											const saldoLiquidoMes = Math.round((liqReceber - liqPagar) * 100) / 100;
											const saldoAntesAbat = Math.round((brutoReceber - brutoPagar) * 100) / 100;
											const abatidoExibido = Math.max(abatReceber, abatPagar);
											const faltaLiquido = Math.abs(saldoLiquidoMes);
											const receberNoMes = saldoLiquidoMes >= 0;
											const quitadoTudo = lista.every((d) => d.terceiro_pago || quitadoPorAbatimento(d));

											return {
												total: totalCompra,
												quitado: quitadoTudo,
												valorRender: (
													<div className="grid grid-cols-3 lg:grid-cols-[96px_96px_132px] items-center gap-3 w-full sm:w-auto">
														<div className="text-left sm:text-right leading-tight">
															<span className="block lg:hidden text-[9px] font-bold uppercase text-slate-400">Compra</span>
															<span className="font-semibold text-xs tabular-nums text-slate-600 dark:text-slate-300">
																{fmt(totalCompra)}
															</span>
														</div>
														<div className="text-left sm:text-right leading-tight">
															<span className="block lg:hidden text-[9px] font-bold uppercase text-slate-400">Sua parte</span>
															<span className="font-semibold text-xs tabular-nums text-slate-500 dark:text-slate-400">
																{fmt(minha)}
															</span>
														</div>
														<div className="text-right leading-tight">
															<span className="block lg:hidden text-[9px] font-bold uppercase text-slate-400">
																{quitadoTudo || faltaLiquido <= 0.009 ? "Quitado" : receberNoMes ? "Você recebe" : "Você paga"}
															</span>
															<span className={`block font-black text-sm tabular-nums ${
																quitadoTudo || faltaLiquido <= 0.009
																	? "text-emerald-600 dark:text-emerald-400"
																	: receberNoMes
																		? "text-emerald-600 dark:text-emerald-400"
																		: "text-rose-600 dark:text-rose-400"
															}`}>
																{quitadoTudo || faltaLiquido <= 0.009
																	? fmt(0)
																	: `${receberNoMes ? "+" : "−"} ${fmt(faltaLiquido)}`}
															</span>
															{abatidoExibido > 0.009 && Math.abs(Math.abs(saldoAntesAbat) - faltaLiquido) > 0.01 && (
																<span className="block text-[10px] font-medium text-slate-400 line-through tabular-nums">
																	{fmt(Math.abs(saldoAntesAbat))}
																</span>
															)}
														</div>
													</div>
												),
												detalhe: (
													<span className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5">
														<span>
															Pago por <strong className="text-slate-700 dark:text-slate-200">{pagadores.join(" e ")}</strong>
														</span>
														{abatidoExibido > 0.009 && (
															<span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
																Abatido − {fmt(abatidoExibido)}
															</span>
														)}
														{aguardando > 0 && <span>· {aguardando} opcional(is) aguardando</span>}
														{aceitos > 0 && <span>· {aceitos} aceito(s)</span>}
														{recusados > 0 && <span>· {recusados} recusado(s)</span>}
													</span>
												),
											};
										}}
										acao={(listaCompleta: any[]) => {
											const comoItemPagarOutro = (d: any): ItemPessoa => {
												const ii = info(d);
												const abertoB = abertoDe(d);
												const abt = Math.min(abertoB, abatidoDe(d.id));
												const rest = Math.max(0, Math.round((abertoB - abt) * 100) / 100);
												return {
													id: d.id,
													data: d.data,
													descricao: ii.titulo,
													valor: Number(d.valor) || 0,
													pago: Number(ii.meta.valor_pago) || 0,
													aberto: rest,
													quitado: Boolean(d.terceiro_pago),
													direcao: "PAGAR",
													opcional: Boolean(ii.meta.opcional),
													resposta: ii.meta.resposta_cobranca || null,
													recusado: ii.meta.resposta_cobranca === "recusada",
													compensado: false,
													abatido: abt,
													abatidoDe: abatimentos.get(d.id)?.origens || [],
													grupo: grupoSelecionado.nome,
													compartilhado: true,
													pagamentoInformado: ii.meta.pagamento_informado || null,
													raw: d,
												};
											};

											// Só os seus lançamentos podem ser editados ou quitados diretamente como recebimento
											const lista = listaCompleta.filter((d) => !d.de_outro_membro);
											const abertos = lista.filter((d) => !d.terceiro_pago && !quitadoPorAbatimento(d));
											const editar =
												lista.length > 1 ? (
													<button
														onClick={() => setLoteEdicao({ itens: lista, titulo: `vencimento ${new Date(lista[0].data + "T12:00:00").toLocaleDateString("pt-BR")}` })}
														title="Editar todos os itens deste vencimento"
														aria-label="Editar todos os itens deste vencimento"
														className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:text-indigo-300 dark:hover:bg-indigo-950/40 cursor-pointer transition-colors">
														<Pencil size={14} />
													</button>
												) : null;

											// Itens lançados por outro membro que VOCÊ deve nesse mês: permite avisar "Paguei" em lote
											const outrosPagaveis = listaCompleta.filter((d) => {
												if (!d.de_outro_membro || d.terceiro_pago || quitadoPorAbatimento(d)) return false;
												const ii = info(d);
												if (ii.quemPagou === "você") return false;
												if (ii.meta.resposta_cobranca === "recusada") return false;
												if (ii.meta.opcional && ii.meta.resposta_cobranca !== "aceita") return false;
												if (ii.meta.pagamento_informado) return false;
												return Math.max(0, abertoDe(d) - abatidoDe(d.id)) > 0.009;
											});

											let botaoReceber = null;
											if (abertos.length > 0) {
												const contatoId = abertos[0].contato_id;
												const mesmoContato = abertos.every((d) => d.terceiro && d.contato_id && d.contato_id === contatoId);
												const contato = contatos.find((c) => c.id === contatoId);
												const aberto = abertos.reduce(
													(s, d) => s + Math.max(0, abertoDe(d) - abatidoDe(d.id)),
													0,
												);
												if (mesmoContato && contato && aberto > 0.009) {
													botaoReceber = (
														<button
															onClick={() =>
																setReceberDe({
																	contato: { id: contato.id, nome: contato.nome },
																	itemIds: abertos.map((d) => d.id),
																	valorSugerido: Math.round(aberto * 100) / 100,
																})
															}
															className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap">
															Registrar pagamento
														</button>
													);
												}
											}

											let botaoPagarOutros = null;
											if (outrosPagaveis.length > 0) {
												const nomeCredor = info(outrosPagaveis[0]).quemPagou || grupoSelecionado.dono_nome || "outra pessoa";
												botaoPagarOutros = (
													<button
														onClick={() =>
															setPagandoPessoa({
																contato: { id: `grupo:${grupoSelecionado.id}`, nome: nomeCredor },
																itens: outrosPagaveis.map(comoItemPagarOutro),
															})
														}
														className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap">
														Paguei o mês
													</button>
												);
											}

											if (!editar && !botaoReceber && !botaoPagarOutros) return null;
											return (
												<span className="flex items-center gap-2">
													{editar}
													{botaoPagarOutros}
													{botaoReceber}
												</span>
											);
										}}
										renderItem={(d: any, dentroDoMes: boolean) => {
											const i = info(d);
											const abatInfo = abatimentos.get(d.id);
											const abertoBruto = abertoDe(d);
											const valorAbatido = abatInfo ? Math.min(abertoBruto, abatidoDe(d.id)) : 0;
											const valorRestante = Math.max(0, Math.round((abertoBruto - valorAbatido) * 100) / 100);
											const temAbatimento = valorAbatido > 0.009;
											const quitado = Boolean(d.terceiro_pago || quitadoPorAbatimento(d) || valorRestante <= 0.009);
											const vocePagou = i.quemPagou === "você";
											const origens = abatInfo?.origens || [];
											const resumoOrigens =
												origens.length === 1
													? origens[0].descricao.slice(0, 42) + (origens[0].descricao.length > 42 ? "…" : "")
													: origens.length > 1
														? `${origens.length} itens compensados`
														: "";
											return (
												<div
													className={`py-3 pl-3 -ml-3 border-l-[3px] rounded-r-xl ${
														// Cor pelo sentido: verde = te devem (você pagou), vermelho = você deve
														vocePagou ? "border-l-emerald-500/70 bg-emerald-500/[0.03]" : "border-l-rose-500/70 bg-rose-500/[0.03]"
													} flex flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_96px_96px_132px_196px] lg:items-center gap-3`}>
													<div className="flex items-start gap-3 min-w-0">
														<div
															title={vocePagou ? "Você pagou: te devem" : "Outra pessoa pagou: você deve"}
															className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
																vocePagou
																	? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400"
																	: "bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400"
															}`}>
															{vocePagou ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}
														</div>
														<div className="min-w-0">
															<h4 className="font-bold text-[13px] text-slate-800 dark:text-slate-100 flex items-center gap-1.5 min-w-0">
																<span className="truncate" title={i.titulo}>
																	{i.titulo}
																</span>
																{i.meta.total_parcelas > 1 && (
																	<span className="shrink-0 px-1.5 py-0.5 rounded bg-purple-100/80 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 text-[10px] font-black tabular-nums">
																		{i.meta.parcela}/{i.meta.total_parcelas}
																	</span>
																)}
																<span
																	className={`shrink-0 px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wide ${
																		vocePagou
																			? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
																			: "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
																	}`}>
																	{vocePagou ? (quitado ? "recebido" : "te devem") : quitado ? "você pagou" : "você deve"}
																</span>
																{d.categorias?.nome && (
																	<span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[9.5px] font-bold">
																		<span
																			className="w-1.5 h-1.5 rounded-full shrink-0"
																			style={{ backgroundColor: d.categorias.cor_hex || "#6366f1" }}
																		/>
																		{d.categorias.nome}
																	</span>
																)}
															</h4>
															<p className="text-[11px] text-slate-500 dark:text-slate-400">
																{new Date(d.data + "T12:00:00").toLocaleDateString("pt-BR")}
																{i.meta.data_compra && String(i.meta.data_compra).slice(0, 10) !== String(d.data).slice(0, 10) && (
																	<> · compra em {new Date(String(i.meta.data_compra).slice(0, 10) + "T12:00:00").toLocaleDateString("pt-BR")}</>
																)}
																{" "}· pago por{" "}
																<strong className="text-slate-700 dark:text-slate-200">{i.quemPagou}</strong>
																{i.deOutro && ` · lançado por ${i.autor}`}
																{i.meta.opcional &&
																	(i.meta.resposta_cobranca === "aceita" ? (
																		<span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200 text-[9px] font-black uppercase">
																			Opcional · aceita
																		</span>
																	) : i.meta.resposta_cobranca === "recusada" ? (
																		<span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200 text-[9px] font-black uppercase">
																			Opcional · recusada
																		</span>
																	) : (
																		<span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200 text-[9px] font-black uppercase">
																			Opcional · aguardando
																		</span>
																	))}
															</p>
															{typeof i.meta.nota === "string" && i.meta.nota.trim() && (
																<p className="text-[11px] italic text-slate-500 dark:text-slate-400 whitespace-pre-line break-words" title="Observação">
																	“{i.meta.nota.trim()}”
																</p>
															)}
															{temAbatimento && (
																<div
																	className="mt-1 inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-[10.5px]"
																	title={origens.map((o) => `${o.descricao}: ${fmt(o.valor)}`).join("\n")}>
																	<span className="font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
																		Abatido − {fmt(valorAbatido)}
																	</span>
																	{resumoOrigens && (
																		<span className="text-slate-500 dark:text-slate-400">
																			· {resumoOrigens}
																		</span>
																	)}
																</div>
															)}
														</div>
													</div>

													{/* Coluna 1: Total da compra */}
													<div className="flex lg:block items-center justify-between lg:text-right leading-tight">
														<span className="lg:hidden text-[10px] font-bold uppercase text-slate-400">Compra</span>
														<span className="font-semibold text-xs tabular-nums text-slate-600 dark:text-slate-300">
															{fmt(i.total)}
														</span>
													</div>

													{/* Coluna 2: Sua parte */}
													<div className="flex lg:block items-center justify-between lg:text-right leading-tight">
														<span className="lg:hidden text-[10px] font-bold uppercase text-slate-400">Sua parte</span>
														<span className="font-semibold text-xs tabular-nums text-slate-500 dark:text-slate-400">
															{i.minhaParte !== null ? fmt(i.minhaParte) : "—"}
														</span>
													</div>

													{/* Coluna 3: Valor líquido que entra ou sai do seu bolso */}
													<div className="flex lg:block items-center justify-between lg:text-right leading-tight">
														<span className="lg:hidden text-[10px] font-bold uppercase text-slate-400">
															{quitado ? "Quitado" : vocePagou ? "Você recebe" : "Você paga"}
														</span>
														<span className={`block font-black text-sm tabular-nums ${
															quitado
																? "text-emerald-600 dark:text-emerald-400"
																: vocePagou
																	? "text-emerald-600 dark:text-emerald-400"
																	: "text-rose-600 dark:text-rose-400"
														}`}>
															{quitado ? fmt(0) : `${vocePagou ? "+" : "−"} ${fmt(valorRestante)}`}
														</span>
														{temAbatimento && (
															<span className="block text-[10px] font-medium text-slate-400 line-through tabular-nums">
																{fmt(abertoBruto)}
															</span>
														)}
													</div>

													{/* Coluna 4: Ações alinhadas */}
													<div className="flex items-center justify-end gap-2 shrink-0">
														{i.deOutro ? (
															quitadoPorAbatimento(d) ? (
																seloAbatido
															) : d.terceiro_pago ? (
																<span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
																	Quitado
																</span>
															) : i.meta.resposta_cobranca === "recusada" ? (
																<span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
																	Recusada
																</span>
															) : !vocePagou && i.meta.opcional && !i.meta.resposta_cobranca ? (
																<span className="flex items-center gap-1.5">
																	<button
																		onClick={() => handleResponderOpcional(d.id, i.titulo, Number(d.valor) || 0, true)}
																		className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer">
																		<Check size={12} /> Aceitar
																	</button>
																	<button
																		onClick={() => handleResponderOpcional(d.id, i.titulo, Number(d.valor) || 0, false)}
																		className="px-2.5 py-1.5 rounded-xl border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-bold flex items-center gap-1 cursor-pointer">
																		<X size={12} /> Recusar
																	</button>
																</span>
															) : !vocePagou && i.meta.pagamento_informado ? (
																<span className="px-2.5 py-1 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-[10.5px] font-bold whitespace-nowrap">
																	⏳ Aguardando confirmação
																</span>
															) : !vocePagou && valorRestante > 0.009 ? (
																<button
																	onClick={() =>
																		setPagandoPessoa({
																			contato: { id: `grupo:${grupoSelecionado.id}`, nome: i.quemPagou || grupoSelecionado.dono_nome || "outra pessoa" },
																			itens: [
																				{
																					id: d.id,
																					data: d.data,
																					descricao: i.titulo,
																					valor: Number(d.valor) || 0,
																					pago: Number(i.meta.valor_pago) || 0,
																					aberto: valorRestante,
																					quitado: false,
																					direcao: "PAGAR",
																					opcional: Boolean(i.meta.opcional),
																					resposta: i.meta.resposta_cobranca || null,
																					recusado: false,
																					compensado: false,
																					abatido: valorAbatido,
																					abatidoDe: origens,
																					grupo: grupoSelecionado.nome,
																					compartilhado: true,
																					pagamentoInformado: null,
																					raw: d,
																				},
																			],
																		})
																	}
																	className="px-3 py-1.5 bg-rose-500 hover:bg-rose-600 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap">
																	Paguei
																</button>
															) : null
														) : (
															<>
																<button
																	onClick={() => setEditandoId(d.id)}
																	title="Editar lançamento"
																	aria-label="Editar lançamento"
																	className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:text-indigo-300 dark:hover:bg-indigo-950/40 cursor-pointer transition-colors">
																	<Pencil size={14} />
																</button>
																{statusItem(d, dentroDoMes)}
															</>
														)}
													</div>
												</div>
											);
										}}
									/>
								)}
							</div>
						);
					})()}
				</div>
			) : activeTab === "grupos" ? (
				/* ========================================================
           ABA 1: LISTAGEM DE GRUPOS COMPARTILHADAS
           ======================================================== */
				<div className="space-y-4">
					<div className="flex justify-between items-center">
						<div>
							<h2 className="text-xl font-black text-slate-800 dark:text-slate-100">
								Seus Grupos de Divisão
							</h2>
							<p className="text-xs text-slate-400 font-medium">
								Crie grupos para viagens, república, casal ou rolês e mantenha
								as contas organizadas.
							</p>
						</div>
						<button
							onClick={() => setIsCriarGrupoOpen(true)}
							className="px-4 py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl font-black text-xs shadow-md transition-all cursor-pointer flex items-center gap-1.5">
							<Plus size={14} /> Novo Grupo
						</button>
					</div>

					{gruposFiltrados.length === 0 ? (
						<div className="bg-white dark:bg-slate-900 p-12 rounded-3xl border border-dashed border-slate-200 dark:border-slate-800 text-center space-y-4">
							<div className="w-16 h-16 rounded-3xl bg-purple-50 dark:bg-purple-950/40 text-purple-600 flex items-center justify-center mx-auto">
								<Layers size={32} />
							</div>
							<div>
								<h3 className="font-black text-base text-slate-800 dark:text-slate-100">
									Nenhum grupo encontrado
								</h3>
								<p className="text-xs text-slate-400 max-w-md mx-auto mt-1">
									Crie seu primeiro grupo para dividir viagens com amigos,
									compras de casa ou eventos do fim de semana.
								</p>
							</div>
							<button
								onClick={() => setIsCriarGrupoOpen(true)}
								className="px-5 py-3 bg-purple-600 hover:bg-purple-700 text-white rounded-2xl font-black text-xs shadow-md transition-all cursor-pointer inline-flex items-center gap-2">
								<Plus size={16} /> Criar Primeiro Grupo
							</button>
						</div>
					) : (
						<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
							{gruposFiltrados.map((grupo) => {
								const despesasDoGrupo = [...todasDespesasSplit, ...despesasOutrosMembros].filter((d) => {
									const m = getPaymentInfo(d.observacao);
									return m?.grupo_id === grupo.id;
								});
								const totalGasto = despesasDoGrupo.reduce((s, d) => {
									const m = getPaymentInfo(d.observacao);
									return s + Number(m?.valor_total || d.valor || 0);
								}, 0);

								return (
									<div
										key={grupo.id}
										onClick={() => setGrupoSelecionado(grupo)}
										className="group bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm hover:border-purple-300 dark:hover:border-purple-800/60 transition-all cursor-pointer flex flex-col justify-between">
										<div>
											<div className="flex items-center justify-between mb-4">
												<div
													className="w-12 h-12 rounded-2xl flex items-center justify-center text-white font-black shadow-sm"
													style={{
														backgroundColor: grupo.cor_hex || "#8b5cf6",
													}}>
													<Layers size={22} />
												</div>
												<span className="text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500">
													{grupo.compartilhado ? `de ${(grupo.dono_nome || "outra pessoa").split(" ")[0]}` : grupo.tipo}
												</span>
											</div>

											<h3 className="font-black text-lg text-slate-800 dark:text-slate-100 group-hover:text-purple-600 transition-colors">
												{grupo.nome}
											</h3>
											<p className="text-xs text-slate-400 mt-1 line-clamp-2">
												{grupo.membros?.map((m) => m.nome).join(", ") ||
													"Sem membros"}
											</p>
										</div>

										<div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
											<div>
												<span className="text-[10px] font-bold text-slate-400 block">
													Total Gasto
												</span>
												<span className="text-sm font-black text-slate-800 dark:text-slate-100">
													R${" "}
													{totalGasto.toLocaleString("pt-BR", {
														minimumFractionDigits: 2,
													})}
												</span>
											</div>

											<span className="text-xs font-bold text-purple-600 dark:text-purple-400 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
												Ver Grupo <ArrowRight size={14} />
											</span>
										</div>
									</div>
								);
							})}
						</div>
					)}
				</div>
			) : activeTab === "amigos" ? (
				<PessoasDivisao pessoas={pessoasFiltradas} onAbrir={(p) => setPessoaAbertaId(p.contato.id)} />
			) : activeTab === "atividades" ? (
				<HistoricoDivisao
					transacoes={todasTransacoesUnificadas}
					contatos={contatos}
					onEditar={(id) => setEditandoId(id)}
					onAbrirPessoa={(id) => setPessoaAbertaId(id)}
				/>
			) : (
				/* ========================================================
           ABA 4: CONVITES E AMIGOS CADASTRADOS
           ======================================================== */
				<div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
					<div className="flex justify-between items-center">
						<div>
							<h3 className="font-black text-lg text-slate-800 dark:text-slate-100">
								Amigos & Convites Dinâmicos
							</h3>
							<p className="text-xs text-slate-400">
								Convide seus amigos para criarem conta no app e sincronizarem os
								saldos em tempo real!
							</p>
						</div>
						<button
							onClick={() => setIsAddContatoOpen(true)}
							className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5">
							<Plus size={14} /> Novo Amigo
						</button>
					</div>

					<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
						{contatos.map((contato) => {
							const temConta = contatoTemConta(contato);
							return (
								<div
									key={contato.id}
									className="p-4 rounded-2xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 flex items-center justify-between gap-3">
									<div className="min-w-0">
										<h4 className="font-black text-xs text-slate-800 dark:text-slate-100 truncate">
											{contato.nome}
										</h4>
										<p className="text-[10px] text-slate-400 truncate">
											{contato.email || contato.telefone || "Sem contato"}
										</p>
										<div className="mt-1">
											{(() => {
												const situacao = conviteService.situacao(contato, Boolean(temConta));
												const cor =
													situacao === "ativo"
														? "text-emerald-600 dark:text-emerald-400"
														: situacao === "pendente"
															? "text-amber-600 dark:text-amber-400"
															: "text-slate-500 dark:text-slate-400";
												const ponto = situacao === "ativo" ? "bg-emerald-500" : situacao === "pendente" ? "bg-amber-500" : "bg-slate-400";
												return (
													<span className={`inline-flex items-center gap-1.5 text-[10px] font-bold ${cor}`}>
														<span className={`w-1.5 h-1.5 rounded-full ${ponto}`} />
														{conviteService.textoSituacao(contato, Boolean(temConta))}
													</span>
												);
											})()}
										</div>
									</div>

									<div className="flex items-center gap-1 shrink-0">
										<button
											onClick={() => setContatoParaConvite(contato)}
											className="p-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 rounded-xl text-xs font-bold transition-colors cursor-pointer"
											title="Convidar Amigo">
											<Send size={14} />
										</button>
										<button
											onClick={() => handleDeleteContato(contato.id, contato.nome)}
											className="p-2.5 hover:bg-rose-50 text-slate-400 hover:text-rose-600 dark:hover:bg-rose-950/40 rounded-xl text-xs transition-colors cursor-pointer"
											title="Excluir Contato">
											<Trash2 size={14} />
										</button>
									</div>
								</div>
							);
						})}
					</div>
				</div>
			)}

			{/* ========================================================
          MODAIS INTEGRADOS
         ======================================================== */}
			{/* 1. Modal de Dividir Despesa */}
			<AddSplitDespesaModal
				isOpen={isAddSplitOpen}
				onClose={() => setIsAddSplitOpen(false)}
				onSuccess={() => {
					setIsAddSplitOpen(false);
					loadAllData();
				}}
				onOpenAddContato={() => {
					setIsAddSplitOpen(false);
					setIsAddContatoOpen(true);
				}}
				onOpenCriarGrupo={() => {
					setIsAddSplitOpen(false);
					setIsCriarGrupoOpen(true);
				}}
				initialGrupoId={initialGrupoIdForSplit}
			/>

			{/* 2. Modal de Criar Grupo */}
			<CriarGrupoModal
				isOpen={isCriarGrupoOpen}
				onClose={() => setIsCriarGrupoOpen(false)}
				onSuccess={(novo) => {
					setIsCriarGrupoOpen(false);
					loadAllData();
					setGrupoSelecionado(novo);
				}}
				userId={userId}
				userName={userName}
				contatosDisponiveis={contatos}
			/>

			{/* 3. Modal de Adicionar Contato */}
			{isAddContatoOpen && (
				<AddContatoWeb
					onClose={() => setIsAddContatoOpen(false)}
					onSuccess={() => {
						setIsAddContatoOpen(false);
						loadAllData();
					}}
				/>
			)}

			{/* 4. Modal de Convite de Amigo */}
			{contatoParaConvite && (
				<ConviteAmigoModal
					isOpen={!!contatoParaConvite}
					onClose={() => setContatoParaConvite(null)}
					contato={contatoParaConvite}
					userName={userName}
					onContatoAtualizado={loadAllData}
				/>
			)}

			<EditarLancamentoModal transacaoId={editandoId} onClose={() => setEditandoId(null)} onSalvo={loadAllData} tipoCategoria="DESPESA" grupos={grupos} />

			<EditarLoteModal itens={loteEdicao?.itens || null} titulo={loteEdicao?.titulo} onClose={() => setLoteEdicao(null)} onSalvo={loadAllData} />

			<PedirTelefoneModal
				isOpen={Boolean(cobrarSemTelefone)}
				contato={cobrarSemTelefone?.contato || null}
				titulo={cobrarSemTelefone ? `Para cobrar: qual o celular de ${cobrarSemTelefone.contato.nome.split(" ")[0]}?` : undefined}
				onClose={() => setCobrarSemTelefone(null)}
				onContinuar={(tel) => {
					const devedor = cobrarSemTelefone;
					setCobrarSemTelefone(null);
					handleCobrarWhatsApp(devedor, tel);
					if (tel) loadAllData();
				}}
			/>

			<ReceberPagamentoModal
				isOpen={Boolean(receberDe)}
				onClose={() => setReceberDe(null)}
				onSuccess={async () => {
					// Recebimento registrado a partir de um ou mais "Paguei": tira os avisos pendentes e avisa a outra pessoa
					const ids = receberDe?.confirmandoAvisoIds || [];
					if (ids.length) {
						await Promise.all(ids.map((id) => conviteService.responderPagamentoInformado(id, true)));
					}
					loadAllData();
				}}
				userId={userId}
				contato={receberDe?.contato || null}
				itemIds={receberDe?.itemIds}
				valorSugerido={receberDe?.valorSugerido}
				lotes={receberDe?.lotes}
			/>

			{/* 5. Modal de Chat IA de Acordos */}
			{isChatIaOpen && (
				<ChatAcordosIaModal
					isOpen={isChatIaOpen}
					onClose={() => setIsChatIaOpen(false)}
					onSuccess={() => {
						setIsChatIaOpen(false);
						loadAllData();
					}}
					userId={userId}
					contatosDisponiveis={contatos}
					grupos={grupos}
					grupoInicial={grupoSelecionado}
				/>
			)}

			{/* 6. Modal de Pagamento / Settle Up */}
			{pagandoPessoa && userId && (
				<PagarPessoaModal
					userId={userId}
					contato={pagandoPessoa.contato}
					itens={pagandoPessoa.itens}
					onClose={() => setPagandoPessoa(null)}
					onSalvo={() => {
						setPagandoPessoa(null);
						loadAllData();
					}}
				/>
			)}

			{paymentModalOpen && (
				<div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[120] flex items-center justify-center p-4">
					<div className="bg-white dark:bg-slate-900 rounded-3xl max-w-md w-full p-6 space-y-5 border border-slate-100 dark:border-slate-800 shadow-2xl animate-in zoom-in-95 duration-150">
						<div className="flex justify-between items-center">
							<h3 className="font-black text-lg text-slate-800 dark:text-slate-100">
								Registrar pagamento
							</h3>
							<button
								onClick={() => setPaymentModalOpen(false)}
								className="text-slate-400 hover:text-slate-600 cursor-pointer">
								<X size={20} />
							</button>
						</div>

						<p className="text-xs text-slate-500">
							Registrar acerto para a despesa:{" "}
							<strong>{selectedItemForPayment?.descricao}</strong>
						</p>

						<div className="space-y-3">
							<div className="grid grid-cols-2 gap-2">
								<button
									type="button"
									onClick={() => setPaymentType("total")}
									className={`p-3 rounded-xl border text-xs font-bold cursor-pointer ${
										paymentType === "total"
											? "bg-emerald-50 border-emerald-500 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
											: "border-slate-200 dark:border-slate-700 text-slate-600"
									}`}>
									Quitação Total
								</button>
								<button
									type="button"
									onClick={() => setPaymentType("parcial")}
									className={`p-3 rounded-xl border text-xs font-bold cursor-pointer ${
										paymentType === "parcial"
											? "bg-emerald-50 border-emerald-500 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
											: "border-slate-200 dark:border-slate-700 text-slate-600"
									}`}>
									Valor Parcial
								</button>
							</div>

							{paymentType === "parcial" && (
								<div className="space-y-1">
									<label className="text-[10px] font-bold text-slate-400">
										Valor Pago (R$)
									</label>
									<InputMoeda
										value={partialAmount}
										onChange={(v) => setPartialAmount(v)}
										className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-sm font-bold"
									/>
								</div>
							)}

							<label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer">
								<input
									type="checkbox"
									className="mt-0.5 accent-emerald-600"
									checked={pagamentoCompensado}
									onChange={(e) => setPagamentoCompensado(e.target.checked)}
								/>
								<span className="text-xs text-slate-600 dark:text-slate-300">
									<strong className="block text-slate-800 dark:text-slate-100">Abatido de um empréstimo ou adiantamento</strong>
									Ex.: você emprestou R$ 200 e isso desconta desta parcela. Não sai dinheiro da conta agora.
								</span>
							</label>

							<div className="space-y-1">
								<label className="text-[10px] font-bold text-slate-400">
									{pagamentoCompensado ? "Data do empréstimo/adiantamento" : "Data do Pagamento"}
								</label>
								<input
									type="date"
									value={paymentDate}
									onChange={(e) => setPaymentDate(e.target.value)}
									className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-sm font-bold"
								/>
							</div>
						</div>

						<div className="flex justify-end gap-2 pt-2">
							<button
								type="button"
								onClick={() => setPaymentModalOpen(false)}
								className="px-4 py-2.5 text-xs font-bold text-slate-500 hover:bg-slate-100 rounded-xl cursor-pointer">
								Cancelar
							</button>
							<button
								type="button"
								onClick={handleConfirmarPagamento}
								className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black shadow-md cursor-pointer">
								Confirmar Acerto
							</button>
						</div>
					</div>
				</div>
			)}
		</motion.div>
	);
}
