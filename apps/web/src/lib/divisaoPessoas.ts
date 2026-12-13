import type { DespesaCompartilhadaComigo } from "../../../../packages/services/convite.service";

/**
 * Junta, por pessoa, o que ela te deve e o que você deve a ela (como o Splitwise):
 * uma pessoa = um saldo só.
 */

const lerMeta = (obs?: string | null): any => {
	try {
		return obs && obs.trim().startsWith("{") ? JSON.parse(obs) : {};
	} catch {
		return {};
	}
};
const centavos = (v: number) => Math.round(v * 100) / 100;
const normNome = (t?: string | null) =>
	String(t || "")
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.trim();

/** "em “Mercado” (25/11/2026)" ou "em “Mercado” (25/11/2026) e mais 2" — de onde veio um abatimento */
export const textoOrigens = (origens: { descricao: string; data: string }[]) =>
	origens.length === 0
		? ""
		: `em “${origens[0].descricao}” (${new Date(`${origens[0].data}T12:00:00`).toLocaleDateString("pt-BR")})${origens.length > 1 ? ` e mais ${origens.length - 1}` : ""}`;

export interface ItemPessoa {
	id: string;
	data: string;
	descricao: string;
	valor: number;
	pago: number;
	aberto: number;
	quitado: boolean;
	direcao: "RECEBER" | "PAGAR";
	opcional: boolean;
	/** Resposta da outra pessoa a uma cobrança opcional */
	resposta?: "aceita" | "recusada" | null;
	recusado: boolean;
	compensado: boolean;
	/** Abatido automaticamente pelo que você deve a essa pessoa no mesmo grupo (só cálculo) */
	abatido: number;
	abatidoDe: { descricao: string; data: string; valor: number; autor: string | null }[];
	grupo?: string;
	/** Nome e cor da categoria do lançamento */
	categoriaNome?: string;
	categoriaCor?: string | null;
	/** Observação escrita no lançamento */
	nota?: string;
	/** Lançado por outra pessoa e compartilhado comigo (somente leitura na edição, mas pode pagar / aceitar) */
	compartilhado?: boolean;
	/** "Paguei" já avisado pelo devedor, aguardando quem recebeu confirmar */
	pagamentoInformado?: { valor: number; informado_em: string } | null;
	raw: any;
}

/**
 * Converte despesas compartilhadas comigo no formato de transação usado por
 * ResumoDivisao (gráfico mês a mês) e HistoricoDivisao, para que todos os
 * usuários tenham a mesma visão completa.
 */
export function compartilhadasComoTransacoes(compartilhadas: DespesaCompartilhadaComigo[], contatos: any[] = []): any[] {
	const acharContato = (nome: string) => {
		const alvo = normNome(nome);
		return contatos.find((c) => normNome(c?.nome) === alvo) || contatos.find((c) => normNome(c?.nome).split(" ")[0] === alvo.split(" ")[0]);
	};
	return (compartilhadas || []).map((i) => {
		const contato = acharContato(i.pessoa);
		const contatoId = contato?.id || `comp:${normNome(i.pessoa)}`;
		const receber = i.direcao === "TE_DEVEM";
		return {
			id: i.id,
			data: i.data,
			descricao: i.descricao,
			valor: Number(i.valor) || 0,
			terceiro: receber,
			terceiro_pago: Boolean(i.quitado),
			contato_id: receber ? contatoId : null,
			compartilhado: true,
			observacao: JSON.stringify({
				is_split: true,
				compartilhado: true,
				contato_nome: contato?.nome || i.pessoa,
				parceria_credor_id: receber ? undefined : contatoId,
				parceria_credor_nome: receber ? undefined : contato?.nome || i.pessoa,
				valor_pago: Number(i.valor_pago) || 0,
				opcional: Boolean(i.opcional),
				resposta_cobranca: i.resposta || undefined,
				grupo_id: i.grupo_id || undefined,
				grupo_nome: i.grupo_nome || undefined,
				parcela: i.parcela || undefined,
				total_parcelas: i.total_parcelas || undefined,
				pagamento_informado: i.pagamento_informado || undefined,
			}),
		};
	});
}

export interface PessoaSaldo {
	contato: any;
	receber: number;
	pagar: number;
	saldo: number; // > 0: te devem · < 0: você deve
	proximo: { data: string; valor: number; receber: boolean } | null;
	itens: ItemPessoa[];
	/** formato antigo do card de devedor (WhatsApp, Excel) */
	devedor: any | null;
}

/** "Projetor (2/6) (Parte Julia) - Claudiney" -> "Projetor (2/6)" */
const limpar = (t: string, nome: string) =>
	String(t || "")
		.replace(/\s*\(Parte [^)]*\)\s*$/i, "")
		.replace(new RegExp(`\\s*-\\s*${nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i"), "")
		.replace(/\s*\[[^\]]*\]\s*$/, "")
		.trim();

/** Abatimentos automáticos por lançamento (ver despesasCompartilhadasService.calcularAbatimentos). */
type Abatimentos = Map<string, { valor: number; origens: { descricao: string; data: string; valor: number; autor: string | null }[] }>;

export function montarPessoas(
	devedores: any[],
	credores: any[],
	abatimentos?: Abatimentos,
	compartilhadas?: DespesaCompartilhadaComigo[],
	contatos?: any[],
): PessoaSaldo[] {
	const abater = (id: string, aberto: number) => {
		const a = abatimentos?.get(id);
		const abatido = a ? centavos(Math.min(aberto, a.valor)) : 0;
		return { abatido, abatidoDe: abatido > 0 ? a!.origens : [], aberto: centavos(aberto - abatido) };
	};
	const mapa = new Map<string, PessoaSaldo>();
	const idsVistos = new Set<string>();
	const pegar = (contato: any) => {
		const p = mapa.get(contato.id) || { contato, receber: 0, pagar: 0, saldo: 0, proximo: null, itens: [], devedor: null };
		mapa.set(contato.id, p);
		return p;
	};

	for (const d of devedores || []) {
		if (!d?.contato?.id) continue;
		const p = pegar(d.contato);
		p.devedor = d;
		for (const t of d.itens || []) {
			idsVistos.add(t.id);
			const meta = lerMeta(t.observacao);
			const valor = Number(t.valor) || 0;
			const recusado = meta.resposta_cobranca === "recusada";
			const pago = t.terceiro_pago ? valor : Math.min(valor, Number(meta.valor_pago) || 0);
			const { aberto, abatido, abatidoDe } = abater(t.id, t.terceiro_pago || recusado ? 0 : centavos(valor - pago));
			p.itens.push({
				id: t.id,
				data: t.data,
				descricao: limpar(meta.descricao_original ? `${meta.descricao_original}${meta.total_parcelas > 1 ? ` (${meta.parcela}/${meta.total_parcelas})` : ""}` : t.descricao, d.contato.nome),
				valor,
				pago,
				aberto,
				quitado: Boolean(t.terceiro_pago),
				direcao: "RECEBER",
				opcional: Boolean(meta.opcional),
				resposta: meta.resposta_cobranca || null,
				recusado,
				compensado: Array.isArray(meta.pagamentos) && meta.pagamentos.some((x: any) => x.tipo === "compensacao"),
				abatido,
				abatidoDe,
				grupo: meta.grupo_nome,
				categoriaNome: t.categorias?.nome || undefined,
				categoriaCor: t.categorias?.cor_hex || null,
				nota: typeof meta.nota === "string" && meta.nota.trim() ? meta.nota.trim() : undefined,
				raw: t,
			});
			p.receber = centavos(p.receber + aberto);
		}
	}

	for (const c of credores || []) {
		if (!c?.contato?.id) continue;
		const p = pegar(c.contato);
		for (const t of c.itens || []) {
			idsVistos.add(t.id);
			const meta = lerMeta(t.observacao);
			const valor = Number(t.valor ?? t.valor_parcela_usuario) || 0;
			const pago = t.quitado ? valor : Math.min(valor, Number(t.valor_pago) || 0);
			const { aberto, abatido, abatidoDe } = abater(t.id, t.quitado ? 0 : centavos(valor - pago));
			p.itens.push({
				id: t.id,
				data: t.data,
				descricao: limpar(t.descricao, c.contato.nome),
				valor,
				pago,
				aberto,
				quitado: Boolean(t.quitado),
				direcao: "PAGAR",
				opcional: false,
				recusado: false,
				compensado: Array.isArray(meta.pagamentos) && meta.pagamentos.some((x: any) => x.tipo === "compensacao"),
				abatido,
				abatidoDe,
				grupo: meta.grupo_nome,
				categoriaNome: t.categorias?.nome || undefined,
				categoriaCor: t.categorias?.cor_hex || null,
				nota: typeof meta.nota === "string" && meta.nota.trim() ? meta.nota.trim() : undefined,
				raw: t,
			});
			p.pagar = centavos(p.pagar + aberto);
		}
	}

	// Despesas que outras pessoas lançaram com você: entram na mesma lista de pessoas
	// com o mesmo saldo cruzado, progresso e tela de detalhes.
	for (const i of compartilhadas || []) {
		if (!i?.id || idsVistos.has(i.id)) continue;
		idsVistos.add(i.id);
		const alvo = normNome(i.pessoa);
		const existente =
			[...mapa.values()].find((p) => normNome(p.contato?.nome) === alvo)?.contato ||
			(contatos || []).find((c) => normNome(c?.nome) === alvo) ||
			[...mapa.values()].find((p) => alvo && normNome(p.contato?.nome).split(" ")[0] === alvo.split(" ")[0])?.contato ||
			(contatos || []).find((c) => alvo && normNome(c?.nome).split(" ")[0] === alvo.split(" ")[0]);
		const contato = existente || { id: `comp:${alvo || i.id}`, nome: i.pessoa || "Contato", compartilhado: true };
		const p = pegar(contato);
		const valor = Number(i.valor) || 0;
		const recusado = i.resposta === "recusada";
		const pago = i.quitado ? valor : Math.min(valor, Number(i.valor_pago) || 0);
		const { aberto, abatido, abatidoDe } = abater(i.id, i.quitado || recusado ? 0 : centavos(valor - pago));
		const direcao: "RECEBER" | "PAGAR" = i.direcao === "TE_DEVEM" ? "RECEBER" : "PAGAR";
		const descBase = limpar(i.descricao, contato.nome);
		const temParcNoTexto = /\(\d+\/\d+\)/.test(descBase);
		const descricao = Number(i.total_parcelas) > 1 && i.parcela && !temParcNoTexto ? `${descBase} (${i.parcela}/${i.total_parcelas})` : descBase;
		p.itens.push({
			id: i.id,
			data: i.data,
			descricao,
			valor,
			pago,
			aberto,
			quitado: Boolean(i.quitado),
			direcao,
			opcional: Boolean(i.opcional),
			resposta: i.resposta || null,
			recusado,
			compensado: false,
			abatido,
			abatidoDe,
			grupo: i.grupo_nome || undefined,
			compartilhado: true,
			pagamentoInformado: i.pagamento_informado || null,
			raw: i,
		});
		if (direcao === "RECEBER") p.receber = centavos(p.receber + aberto);
		else p.pagar = centavos(p.pagar + aberto);
	}

	return [...mapa.values()]
		.map((p) => {
			const abertos = p.itens.filter((i) => i.aberto > 0).sort((a, b) => a.data.localeCompare(b.data));
			let proximo: PessoaSaldo["proximo"] = null;
			if (abertos.length) {
				const data = abertos[0].data;
				const doDia = abertos.filter((i) => i.data === data);
				const liquido = doDia.reduce((s, i) => s + (i.direcao === "RECEBER" ? i.aberto : -i.aberto), 0);
				proximo = { data, valor: centavos(Math.abs(liquido)), receber: liquido >= 0 };
			}
			return { ...p, saldo: centavos(p.receber - p.pagar), proximo, itens: p.itens.sort((a, b) => a.data.localeCompare(b.data)) };
		})
		.sort((a, b) => Number(Math.abs(b.saldo) > 0.009) - Number(Math.abs(a.saldo) > 0.009) || Math.abs(b.saldo) - Math.abs(a.saldo));
}
