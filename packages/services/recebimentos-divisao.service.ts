import { inserirMovimentacoes } from "./finance.service";
import { supabase } from "./supabase";
import { buscarTodasPaginas } from "./paginacao";
import { dataLocalISO, hojeISO } from "../utils/datas";

/**
 * Recebimentos de despesas divididas ("a Julia me pagou R$ 89,79 por Pix").
 *
 * Um recebimento é UMA transação RECEITA na conta onde o dinheiro caiu
 * (conta como entrada) + a movimentação de entrada,
 * e é distribuído nos itens em aberto da pessoa, dos mais antigos para os mais
 * novos. Cada item guarda no JSON de observação qual recebimento o pagou.
 *
 * Na importação do extrato, conciliarPixRecebido evita lançamento em dobro:
 *   - recebimento já registrado à mão (mesma conta, valor, ±5 dias) → só reconhece;
 *   - não registrado e a pessoa tem itens em aberto → registra e abate.
 */

const MARCA = "acerto_divisao";
const DIAS_TOLERANCIA = 5;

const lerMeta = (obs?: string | null): Record<string, any> => {
  const t = (obs || "").trim();
  if (!t.startsWith("{")) return t ? { observacao_original: t } : {};
  try {
    return JSON.parse(t);
  } catch {
    return { observacao_original: t };
  }
};

const centavos = (v: number) => Math.round(v * 100) / 100;

const normalizar = (t?: string | null) =>
  (t || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const somarDias = (iso: string, dias: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + dias);
  return dataLocalISO(d);
};

const PALAVRAS_IGNORADAS = new Set(["de", "da", "do", "das", "dos", "e"]);

/**
 * Contato citado na descrição do extrato. Exige nome e sobrenome (ou o nome
 * inteiro quando ele tem uma palavra só e é único) para não confundir pessoas.
 */
export function contatoNaDescricao<T extends { id: string; nome: string }>(descricao: string, contatos: T[]): T | null {
  const desc = ` ${normalizar(descricao)} `;
  const candidatos = contatos
    .map((c) => {
      const partes = normalizar(c.nome).split(" ").filter((p) => p && !PALAVRAS_IGNORADAS.has(p));
      if (partes.length === 0) return null;
      const bate = partes.filter((p) => desc.includes(` ${p} `)).length;
      const ok = partes.length === 1 ? bate === 1 : bate >= 2 && desc.includes(` ${partes[0]} `);
      return ok ? { c, bate } : null;
    })
    .filter(Boolean) as { c: T; bate: number }[];
  if (candidatos.length === 0) return null;
  candidatos.sort((a, b) => b.bate - a.bate);
  if (candidatos.length > 1 && candidatos[0].bate === candidatos[1].bate) return null; // ambíguo
  return candidatos[0].c;
}

export interface DevolucaoRealocacao {
  contatoNome: string;
  valor: number;
  direcao: "DEVOLVER" | "RECEBER_DEVOLUCAO";
  transacaoId?: string;
}

export interface ResultadoRealocacao {
  realocado: number;
  itensAbatidos: number;
  devolucoes: DevolucaoRealocacao[];
}

interface CreditoPessoa {
  contatoId: string;
  contatoNome: string;
  valor: number;
  titulo: string;
  grupoId?: string;
  grupoNome?: string;
  autorMembroId?: string | null;
  autorNome?: string | null;
  participanteId?: string;
}

const tituloLimpoDe = (t: any, meta: Record<string, any>) =>
  String(meta.descricao_original || t.descricao || "Compra")
    .replace(/\s*\(Parte [^)]*\)\s*$/i, "")
    .replace(/\s*\[[^\]]*\]\s*$/, "")
    .replace(/\s*\(\d+\/\d+\)\s*/g, " ")
    .trim();

const autorDoMeta = (meta: Record<string, any>) => {
  const eu = Array.isArray(meta.participantes) ? meta.participantes.find((p: any) => p?.is_user) : null;
  return {
    id: (meta.autor_membro_id || eu?.id || null) as string | null,
    nome: (eu?.nome ? String(eu.nome) : null) as string | null,
  };
};

const participanteDoContato = (meta: Record<string, any>, cid?: string | null) => {
  if (!Array.isArray(meta.participantes)) return null;
  const naoUsuario = meta.participantes.filter((p: any) => !p?.is_user);
  if (cid) {
    const direto = naoUsuario.find((p: any) => p.contato_id === cid || p.id === cid);
    if (direto) return direto;
  }
  return naoUsuario.length === 1 ? naoUsuario[0] : null;
};

/**
 * Ajusta a lista de `pagamentos` quando o valor do lançamento é reduzido abaixo
 * do que já foi pago, mantendo a soma dos pagamentos exatamente igual a `novoValor`.
 */
export function ajustarPagamentosParaValor(pagamentos: any[], novoValor: number): any[] {
  const alvo = centavos(Math.max(0, novoValor));
  if (!Array.isArray(pagamentos) || pagamentos.length === 0 || alvo <= 0) return [];
  const resultado: any[] = [];
  let resta = alvo;
  for (const p of pagamentos) {
    if (resta <= 0.004) break;
    const v = centavos(Number(p?.valor) || 0);
    if (v <= 0) continue;
    const usar = centavos(Math.min(v, resta));
    resultado.push({ ...p, valor: usar });
    resta = centavos(resta - usar);
  }
  return resultado;
}

export interface ResultadoRecebimento {
  transacaoId: string;
  aplicado: number;
  sobra: number;
  itensAtualizados: number;
}

export const recebimentosDivisaoService = {
  /** Itens que a pessoa ainda deve (lançados como "terceiro"), mais antigos primeiro. */
  async itensEmAberto(usuarioId: string, contatoId: string, idsPermitidos?: string[]) {
    const linhas = await buscarTodasPaginas<any>((de, ate) =>
      supabase
        .from("transacoes")
        .select("id, data, descricao, valor, observacao, terceiro_pago")
        .eq("usuario_id", usuarioId)
        .eq("contato_id", contatoId)
        .eq("terceiro", true)
        .eq("terceiro_pago", false)
        .order("data", { ascending: true })
        .order("id")
        .range(de, ate),
    );
    return linhas
      .filter((t) => !idsPermitidos || idsPermitidos.includes(t.id))
      .map((t) => {
        const meta = lerMeta(t.observacao);
        const pago = Number(meta.valor_pago) || 0;
        return { ...t, meta, aberto: centavos(Math.max(0, Number(t.valor) - pago)) };
      })
      .filter((t) => t.aberto > 0 && t.meta.resposta_cobranca !== "recusada");
  },

  /** Recebimento parecido já lançado (ex.: veio do extrato), para avisar antes de registrar de novo. */
  async recebimentoParecido(usuarioId: string, p: { contatoId: string; contaId: string; valor: number; data: string }) {
    const { data } = await supabase
      .from("transacoes")
      .select("id, data, valor, descricao")
      .eq("usuario_id", usuarioId)
      .eq("tipo", "RECEITA")
      .eq("conta_id", p.contaId)
      .eq("contato_id", p.contatoId)
      .eq("valor", centavos(p.valor))
      .gte("data", somarDias(p.data, -DIAS_TOLERANCIA))
      .lte("data", somarDias(p.data, DIAS_TOLERANCIA))
      .ilike("observacao", `%${MARCA}%`)
      .limit(1);
    return (data || [])[0] || null;
  },

  /** Total vencido até a data (para sugerir "o que já venceu"). */
  async totaisEmAberto(usuarioId: string, contatoId: string, ate: string) {
    const itens = await this.itensEmAberto(usuarioId, contatoId);
    return {
      total: centavos(itens.reduce((s, i) => s + i.aberto, 0)),
      vencido: centavos(itens.filter((i) => i.data <= ate).reduce((s, i) => s + i.aberto, 0)),
      proximo: itens.find((i) => i.data > ate)?.data || null,
    };
  },

  async totalEmAberto(usuarioId: string, contatoId: string) {
    const itens = await this.itensEmAberto(usuarioId, contatoId);
    return centavos(itens.reduce((s, i) => s + i.aberto, 0));
  },

  /**
   * Registra o dinheiro recebido na conta e abate dos itens em aberto.
   * `itemIds` restringe a quais itens o valor vai (ex.: pagamento de um item só).
   */
  async registrarRecebimento(
    usuarioId: string,
    p: {
      contatoId: string;
      contatoNome: string;
      valor: number;
      data: string;
      contaId: string;
      origem: "manual" | "extrato";
      descricao?: string;
      documentoImportadoId?: string | null;
      itemIds?: string[];
    },
  ): Promise<ResultadoRecebimento> {
    const valor = centavos(p.valor);
    if (!(valor > 0)) throw new Error("Valor do recebimento inválido.");
    if (!p.contaId) throw new Error("Informe a conta em que o dinheiro entrou.");

    const { data: tx, error } = await supabase
      .from("transacoes")
      .insert([
        {
          usuario_id: usuarioId,
          tipo: "RECEITA",
          descricao: p.descricao || `Recebido de ${p.contatoNome} (divisão de contas)`,
          valor,
          data: p.data,
          conta_id: p.contaId,
          contato_id: p.contatoId,
          considerar_soma: true, // dinheiro que entrou na conta: conta como entrada
          status: "confirmada",
          documento_importado_id: p.documentoImportadoId || null,
          observacao: JSON.stringify({ [MARCA]: true, origem: p.origem, contato_id: p.contatoId, contato_nome: p.contatoNome }),
        },
      ])
      .select("id")
      .single();
    if (error) throw error;

    const { error: errMov } = await inserirMovimentacoes([
      { usuario_id: usuarioId, transacao_id: tx.id, conta_id: p.contaId, tipo: "ENTRADA", valor, data: p.data },
    ]);
    if (errMov) throw errMov;

    const distribuicao = await this.distribuir(usuarioId, tx.id, p.contatoId, valor, p.data, p.contaId, p.itemIds);
    return { transacaoId: tx.id, ...distribuicao };
  },

  /** Abate `valor` dos itens em aberto (mais antigos primeiro). */
  async distribuir(
    usuarioId: string,
    recebimentoId: string,
    contatoId: string,
    valor: number,
    data: string,
    contaId: string,
    itemIds?: string[],
  ) {
    const itens = await this.itensEmAberto(usuarioId, contatoId, itemIds);
    let resta = centavos(valor);
    let itensAtualizados = 0;
    for (const item of itens) {
      if (resta <= 0) break;
      const usar = centavos(Math.min(resta, item.aberto));
      const pagoAntes = Number(item.meta.valor_pago) || 0;
      const valorPago = centavos(pagoAntes + usar);
      const quitado = valorPago >= Number(item.valor) - 0.005;
      const meta = {
        ...item.meta,
        pagamentos: [
          ...(Array.isArray(item.meta.pagamentos) ? item.meta.pagamentos : []),
          { valor: usar, data, conta_id: contaId, recebimento_id: recebimentoId },
        ],
        valor_pago: valorPago,
        data_pagamento: data,
        total: quitado,
      };
      const { error } = await supabase
        .from("transacoes")
        .update({ terceiro_pago: quitado, observacao: JSON.stringify(meta) })
        .eq("id", item.id)
        .eq("usuario_id", usuarioId);
      if (error) throw error;
      resta = centavos(resta - usar);
      itensAtualizados++;
    }
    return { aplicado: centavos(valor - resta), sobra: resta, itensAtualizados };
  },

  /** O que você deve a uma pessoa e ainda está em aberto (mais antigos primeiro) */
  async itensQueDevo(usuarioId: string, contatoId: string) {
    const linhas = await buscarTodasPaginas<any>((de, ate) =>
      supabase
        .from("transacoes")
        .select("id, data, descricao, valor, observacao, terceiro_pago")
        .eq("usuario_id", usuarioId)
        .eq("terceiro", false)
        .eq("terceiro_pago", false)
        .ilike("observacao", `%${contatoId}%`)
        .order("data", { ascending: true })
        .order("id")
        .range(de, ate),
    );
    return linhas
      .map((t) => {
        const meta = lerMeta(t.observacao);
        return {
          id: t.id as string,
          data: String(t.data).slice(0, 10),
          descricao: String(meta.descricao_original || t.descricao || ""),
          aberto: centavos(Math.max(0, Number(t.valor) - (Number(meta.valor_pago) || 0))),
          meta,
        };
      })
      .filter((t) => t.meta.parceria_credor_id === contatoId && t.aberto > 0 && t.meta.resposta_cobranca !== "recusada");
  },

  /**
   * "Paguei R$ 563,90 ao Claudiney": abate o valor do que você deve a essa
   * pessoa, dos vencimentos mais antigos para os mais novos (o último pode
   * ficar parcial). Igual ao "Paguei" de um item, só que espalhado por vários.
   * Considera o que já foi pago/abatido de cada item (valor_pago).
   */
  async registrarPagamentoFeito(
    usuarioId: string,
    p: {
      contatoId: string;
      valor: number;
      data: string;
      itemIds?: string[];
      /** Em aberto que a tela mostra (já sem abatimentos só de cálculo): nunca paga além disso */
      limites?: Record<string, number>;
    },
  ): Promise<{ aplicado: number; sobra: number; quitados: number; parciais: number }> {
    let resta = centavos(p.valor);
    if (!(resta > 0)) throw new Error("Valor do pagamento inválido.");
    // Com itemIds (os itens que a tela mostra para a pessoa) busca exatamente eles
    const linhas = await buscarTodasPaginas<any>((de, ate) => {
      let q = supabase
        .from("transacoes")
        .select("id, data, valor, observacao, terceiro_pago")
        .eq("usuario_id", usuarioId)
        .eq("terceiro", false)
        .eq("terceiro_pago", false);
      q = p.itemIds?.length ? q.in("id", p.itemIds) : q.ilike("observacao", `%${p.contatoId}%`);
      return q.order("data", { ascending: true }).order("id").range(de, ate);
    });
    const devo = linhas
      .map((t) => {
        const meta = lerMeta(t.observacao);
        return { ...t, meta, aberto: centavos(Math.max(0, Number(t.valor) - (Number(meta.valor_pago) || 0))) };
      })
      .filter(
        (t) =>
          (p.itemIds?.length ? true : t.meta.parceria_credor_id === p.contatoId) &&
          t.aberto > 0 &&
          t.meta.resposta_cobranca !== "recusada",
      );
    const pagamentoId =
      typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `pag_${Date.now()}`;
    let quitados = 0;
    let parciais = 0;
    for (const t of devo) {
      if (resta <= 0) break;
      const limite = p.limites?.[t.id];
      const usar = centavos(Math.min(resta, t.aberto, limite ?? Infinity));
      if (usar <= 0) continue;
      const valorPago = centavos((Number(t.meta.valor_pago) || 0) + usar);
      const quitado = valorPago >= Number(t.valor) - 0.005;
      const meta = {
        ...t.meta,
        pagamentos: [
          ...(Array.isArray(t.meta.pagamentos) ? t.meta.pagamentos : []),
          { valor: usar, data: p.data, pagamento_id: pagamentoId, valor_transferido: centavos(p.valor) },
        ],
        valor_pago: valorPago,
        data_pagamento: p.data,
        total: quitado,
      };
      const { error } = await supabase
        .from("transacoes")
        .update({ terceiro_pago: quitado, observacao: JSON.stringify(meta) })
        .eq("id", t.id)
        .eq("usuario_id", usuarioId);
      if (error) throw error;
      resta = centavos(resta - usar);
      if (quitado) quitados++;
      else parciais++;
    }
    return { aplicado: centavos(p.valor - resta), sobra: resta, quitados, parciais };
  },

  /**
   * Cruza os saldos com a mesma pessoa (como o Splitwise): o que ela te deve
   * abate o que você deve a ela, dos vencimentos mais antigos para os mais novos.
   * Nenhum dinheiro passa por conta: os dois lados recebem um pagamento do tipo
   * "compensacao" com o mesmo compensacao_id (para poder desfazer junto).
   * Ficam de fora: cobranças opcionais ainda sem resposta e itens em que a
   * pessoa desfez um abatimento (sem_compensacao).
   */
  async compensarSaldos(usuarioId: string, contatoId: string, data: string): Promise<{ valor: number; itens: number }> {
    const podeCompensar = (meta: Record<string, any>) =>
      !meta.sem_compensacao && meta.resposta_cobranca !== "recusada" && !(meta.opcional && meta.resposta_cobranca !== "aceita");

    const teDeve = (await this.itensEmAberto(usuarioId, contatoId)).filter((i) => podeCompensar(i.meta));
    if (teDeve.length === 0) return { valor: 0, itens: 0 };

    const linhasDevo = await buscarTodasPaginas<any>((de, ate) =>
      supabase
        .from("transacoes")
        .select("id, data, valor, observacao, terceiro_pago")
        .eq("usuario_id", usuarioId)
        .eq("terceiro", false)
        .eq("terceiro_pago", false)
        .ilike("observacao", `%${contatoId}%`)
        .order("data", { ascending: true })
        .order("id")
        .range(de, ate),
    );
    const devo = linhasDevo
      .map((t) => {
        const meta = lerMeta(t.observacao);
        return { ...t, meta, aberto: centavos(Math.max(0, Number(t.valor) - (Number(meta.valor_pago) || 0))) };
      })
      .filter((t) => t.meta.parceria_credor_id === contatoId && t.aberto > 0 && podeCompensar(t.meta));
    if (devo.length === 0) return { valor: 0, itens: 0 };

    const compensacaoId =
      typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `comp_${Date.now()}`;
    const alterados = new Map<string, { t: any; usado: number; com: string[] }>();
    const marcar = (t: any, usar: number, outro: string) => {
      const a = alterados.get(t.id) || { t, usado: 0, com: [] };
      a.usado = centavos(a.usado + usar);
      a.com.push(outro);
      alterados.set(t.id, a);
    };

    let i = 0;
    let j = 0;
    let total = 0;
    while (i < teDeve.length && j < devo.length) {
      const a = teDeve[i];
      const b = devo[j];
      const usar = centavos(Math.min(a.aberto, b.aberto));
      if (usar > 0) {
        marcar(a, usar, b.id);
        marcar(b, usar, a.id);
        a.aberto = centavos(a.aberto - usar);
        b.aberto = centavos(b.aberto - usar);
        total = centavos(total + usar);
      }
      if (a.aberto <= 0) i++;
      if (b.aberto <= 0) j++;
    }

    for (const { t, usado, com } of alterados.values()) {
      const pagoAntes = Number(t.meta.valor_pago) || 0;
      const valorPago = centavos(pagoAntes + usado);
      const quitado = valorPago >= Number(t.valor) - 0.005;
      const meta = {
        ...t.meta,
        pagamentos: [
          ...(Array.isArray(t.meta.pagamentos) ? t.meta.pagamentos : []),
          { valor: usado, data, tipo: "compensacao", descricao: "Abatido do saldo com a mesma pessoa", compensacao_id: compensacaoId, com },
        ],
        valor_pago: valorPago,
        data_pagamento: data,
        total: quitado,
      };
      const { error } = await supabase
        .from("transacoes")
        .update({ terceiro_pago: quitado, observacao: JSON.stringify(meta) })
        .eq("id", t.id)
        .eq("usuario_id", usuarioId);
      if (error) throw error;
    }
    return { valor: total, itens: alterados.size };
  },

  /**
   * Desfaz um abatimento nos dois lados e marca os itens para não serem
   * abatidos de novo automaticamente.
   */
  async desfazerCompensacao(usuarioId: string, compensacaoId: string) {
    const { data } = await supabase
      .from("transacoes")
      .select("id, valor, observacao")
      .eq("usuario_id", usuarioId)
      .ilike("observacao", `%${compensacaoId}%`);
    for (const t of data || []) {
      const meta = lerMeta(t.observacao);
      const pagamentos = (Array.isArray(meta.pagamentos) ? meta.pagamentos : []).filter((p: any) => p.compensacao_id !== compensacaoId);
      const valorPago = centavos(pagamentos.reduce((s: number, p: any) => s + (Number(p.valor) || 0), 0));
      const quitado = valorPago >= Number(t.valor) - 0.005 && valorPago > 0;
      const novo: Record<string, any> = { ...meta, pagamentos, valor_pago: valorPago, total: quitado, sem_compensacao: true };
      if (pagamentos.length === 0) {
        delete novo.pagamentos;
        delete novo.valor_pago;
        delete novo.data_pagamento;
        delete novo.total;
      }
      await supabase
        .from("transacoes")
        .update({ terceiro_pago: quitado, observacao: JSON.stringify(novo) })
        .eq("id", t.id)
        .eq("usuario_id", usuarioId);
    }
  },

  /**
   * Linha "Pix recebido" do extrato. Devolve:
   *   "reconhecido" → já havia recebimento registrado à mão (não lança de novo);
   *   "abatido"     → lançado e abatido da dívida da pessoa;
   *   null          → não é de ninguém que te deve (segue a importação normal).
   */
  async conciliarPixRecebido(
    usuarioId: string,
    t: { descricao: string; valor: number; data: string; contaId: string; documentoImportadoId?: string | null },
    cache?: { contatos?: { id: string; nome: string }[] },
  ): Promise<{ resultado: "reconhecido" | "abatido"; contatoNome: string } | null> {
    const contatos =
      cache?.contatos ||
      ((await supabase.from("contatos").select("id, nome").eq("usuario_id", usuarioId)).data as any[]) ||
      [];
    const contato = contatoNaDescricao(t.descricao || "", contatos);
    if (!contato) return null;
    const valor = centavos(Number(t.valor));

    // 1) Já registrado à mão? (mesma conta e valor, data próxima, ainda não conciliado)
    const { data: candidatos } = await supabase
      .from("transacoes")
      .select("id, observacao")
      .eq("usuario_id", usuarioId)
      .eq("tipo", "RECEITA")
      .eq("conta_id", t.contaId)
      .eq("contato_id", contato.id)
      .eq("valor", valor)
      .gte("data", somarDias(t.data, -DIAS_TOLERANCIA))
      .lte("data", somarDias(t.data, DIAS_TOLERANCIA))
      .ilike("observacao", `%${MARCA}%`);
    const manual = (candidatos || []).find((c: any) => {
      const m = lerMeta(c.observacao);
      return m.origem === "manual" && !m.conciliado_extrato;
    });
    if (manual) {
      const m = lerMeta(manual.observacao);
      await supabase
        .from("transacoes")
        .update({
          observacao: JSON.stringify({ ...m, conciliado_extrato: true, documento_extrato_id: t.documentoImportadoId || null }),
        })
        .eq("id", manual.id)
        .eq("usuario_id", usuarioId);
      return { resultado: "reconhecido", contatoNome: contato.nome };
    }

    // 2) A pessoa te deve algo? Lança e abate.
    const aberto = await this.totalEmAberto(usuarioId, contato.id);
    if (aberto <= 0) return null;
    await this.registrarRecebimento(usuarioId, {
      contatoId: contato.id,
      contatoNome: contato.nome,
      valor,
      data: t.data,
      contaId: t.contaId,
      origem: "extrato",
      descricao: t.descricao,
      documentoImportadoId: t.documentoImportadoId,
    });
    return { resultado: "abatido", contatoNome: contato.nome };
  },

  /**
   * Exclui um ou mais lançamentos da divisão de contas preservando o que já foi pago:
   *  - Se a outra pessoa já havia pago parte/tudo do item excluído (terceiro = true):
   *      1) realoca o valor pago para outros itens em aberto dessa mesma pessoa (mais antigos primeiro);
   *      2) se ainda sobrar, cria um lançamento de devolução ("Você deve R$ sobra" — quem pagou a compra precisa devolver).
   *  - Se você já havia pago parte/tudo de um item que devia a outra pessoa (parceria_credor_id):
   *      1) realoca para outros itens em aberto que você deve a essa mesma pessoa;
   *      2) se ainda sobrar, cria um lançamento de devolução ("Fulano te deve R$ sobra" — quem pagou a compra precisa devolver).
   */
  /**
   * Realoca créditos de valores pagos a mais (por exclusão ou redução de valor na edição):
   *  - `creditosReceber` (outra pessoa pagou a mais por algo que te devia):
   *      1) abate de outros itens em aberto dessa pessoa (mais antigos primeiro);
   *      2) se ainda sobrar, cria um lançamento de devolução ("Você deve R$ sobra" — troco/devolução).
   *  - `creditosPagar` (você pagou a mais por algo que devia à outra pessoa):
   *      1) abate de outros itens em aberto que você deve a essa pessoa;
   *      2) se ainda sobrar, cria um lançamento de devolução ("Fulano te deve R$ sobra").
   */
  async _realocarCreditos(
    usuarioId: string,
    creditosReceber: Map<string, CreditoPessoa>,
    creditosPagar: Map<string, CreditoPessoa>,
    excluirIds: Set<string>,
    motivo: "exclusao" | "edicao",
  ): Promise<ResultadoRealocacao> {
    const hoje = hojeISO();
    const tipoPagamento = motivo === "edicao" ? "realocacao_edicao" : "realocacao_exclusao";
    const sufixoMotivo = motivo === "edicao" ? "(valor reduzido)" : "(excluído)";
    const flagDevolucao = motivo === "edicao" ? { devolucao_edicao: true } : { devolucao_exclusao: true };

    let realocado = 0;
    let itensAbatidos = 0;
    const devolucoes: DevolucaoRealocacao[] = [];

    // Busca nomes atualizados dos contatos se necessário
    const todosContatoIds = Array.from(new Set([...creditosReceber.keys(), ...creditosPagar.keys()]));
    const nomesContatos = new Map<string, string>();
    if (todosContatoIds.length > 0) {
      const { data: cts } = await supabase.from("contatos").select("id, nome").in("id", todosContatoIds);
      for (const c of cts || []) nomesContatos.set(c.id, c.nome);
    }

    // 1) Realoca créditos de quem te devia (terceiro = true)
    for (const c of creditosReceber.values()) {
      const nome = nomesContatos.get(c.contatoId) || c.contatoNome;
      let sobra = c.valor;

      const abertos = (await this.itensEmAberto(usuarioId, c.contatoId)).filter((it) => !excluirIds.has(it.id));
      for (const it of abertos) {
        if (sobra <= 0.009) break;
        const abate = centavos(Math.min(it.aberto, sobra));
        if (abate <= 0) continue;
        const pagoAntes = Number(it.meta.valor_pago) || 0;
        const novoPago = centavos(pagoAntes + abate);
        const quitou = novoPago >= Number(it.valor) - 0.005;
        const pagamentos = [
          ...(Array.isArray(it.meta.pagamentos) ? it.meta.pagamentos : []),
          { valor: abate, data: hoje, tipo: tipoPagamento, descricao: `Crédito realocado de "${c.titulo}" ${sufixoMotivo}` },
        ];
        const novaMeta = { ...it.meta, valor_pago: novoPago, data_pagamento: hoje, total: quitou, pagamentos };
        const { error: errUpd } = await supabase
          .from("transacoes")
          .update({ terceiro_pago: quitou, observacao: JSON.stringify(novaMeta) })
          .eq("id", it.id)
          .eq("usuario_id", usuarioId);
        if (errUpd) throw errUpd;
        sobra = centavos(sobra - abate);
        realocado = centavos(realocado + abate);
        itensAbatidos++;
      }

      // Sobrou valor pago sem outro saldo devedor → quem pagou a compra precisa devolver o troco
      if (sobra > 0.009) {
        const metaDev: Record<string, any> = {
          is_split: true,
          split_tipo: c.grupoId ? "grupo" : "amigo",
          descricao_original: `Devolver: ${c.titulo}`,
          valor_total: sobra,
          pago_por: "AMIGO",
          parceria_credor_id: c.contatoId,
          parceria_credor_nome: nome,
          ...flagDevolucao,
          nota:
            motivo === "edicao"
              ? `Devolução de valor pago a mais por ${nome} em "${c.titulo}" (valor reduzido).`
              : `Devolução de valor já pago por ${nome} em "${c.titulo}" (excluído).`,
          ...(c.grupoId
            ? {
                grupo_id: c.grupoId,
                grupo_nome: c.grupoNome,
                pago_por_id: c.participanteId || c.contatoId,
                pago_por_nome: nome,
                voce_pagou: false,
                autor_membro_id: c.autorMembroId || null,
                participantes: [
                  {
                    id: c.autorMembroId || "user",
                    nome: c.autorNome || "Você",
                    is_user: true,
                    valor_devido: sobra,
                  },
                ],
              }
            : {}),
        };
        const { data: ins, error: errIns } = await supabase
          .from("transacoes")
          .insert([
            {
              usuario_id: usuarioId,
              tipo: "DESPESA",
              descricao: `Devolver: ${c.titulo} - ${nome}`,
              valor: sobra,
              data: hoje,
              terceiro: false,
              terceiro_pago: false,
              considerar_soma: false,
              status: "confirmada",
              observacao: JSON.stringify(metaDev),
            },
          ])
          .select("id")
          .maybeSingle();
        if (errIns) throw errIns;
        devolucoes.push({ contatoNome: nome, valor: sobra, direcao: "DEVOLVER", transacaoId: ins?.id });
      }
    }

    // 2) Realoca créditos de itens que você devia (parceria_credor_id)
    for (const c of creditosPagar.values()) {
      const nome = nomesContatos.get(c.contatoId) || c.contatoNome;
      let sobra = c.valor;

      const candidatas = await buscarTodasPaginas<any>((de, ate) =>
        supabase
          .from("transacoes")
          .select("id, data, descricao, valor, observacao, terceiro_pago")
          .eq("usuario_id", usuarioId)
          .eq("terceiro", false)
          .eq("terceiro_pago", false)
          .ilike("observacao", "%parceria_credor_id%")
          .order("data", { ascending: true })
          .order("id")
          .range(de, ate),
      );
      const abertos = candidatas
        .filter((t) => !excluirIds.has(t.id))
        .map((t) => {
          const meta = lerMeta(t.observacao);
          const pago = Number(meta.valor_pago) || 0;
          return { ...t, meta, aberto: centavos(Math.max(0, Number(t.valor) - pago)) };
        })
        .filter((t) => t.meta.parceria_credor_id === c.contatoId && t.aberto > 0 && t.meta.resposta_cobranca !== "recusada");

      for (const it of abertos) {
        if (sobra <= 0.009) break;
        const abate = centavos(Math.min(it.aberto, sobra));
        if (abate <= 0) continue;
        const pagoAntes = Number(it.meta.valor_pago) || 0;
        const novoPago = centavos(pagoAntes + abate);
        const quitou = novoPago >= Number(it.valor) - 0.005;
        const pagamentos = [
          ...(Array.isArray(it.meta.pagamentos) ? it.meta.pagamentos : []),
          { valor: abate, data: hoje, tipo: tipoPagamento, descricao: `Crédito realocado de "${c.titulo}" ${sufixoMotivo}` },
        ];
        const novaMeta = { ...it.meta, valor_pago: novoPago, data_pagamento: hoje, total: quitou, pagamentos };
        const { error: errUpd } = await supabase
          .from("transacoes")
          .update({ terceiro_pago: quitou, observacao: JSON.stringify(novaMeta) })
          .eq("id", it.id)
          .eq("usuario_id", usuarioId);
        if (errUpd) throw errUpd;
        sobra = centavos(sobra - abate);
        realocado = centavos(realocado + abate);
        itensAbatidos++;
      }

      // Sobrou valor pago por você sem outro item em aberto → a pessoa precisa te devolver o troco
      if (sobra > 0.009) {
        const metaDev: Record<string, any> = {
          is_split: true,
          split_tipo: c.grupoId ? "grupo" : "amigo",
          descricao_original: `Devolver: ${c.titulo}`,
          valor_total: sobra,
          pago_por: "VOCE",
          contato_id: c.contatoId,
          contato_nome: nome,
          ja_no_extrato: true,
          ...flagDevolucao,
          nota:
            motivo === "edicao"
              ? `Devolução de valor pago a mais por você em "${c.titulo}" (valor reduzido).`
              : `Devolução de valor já pago por você em "${c.titulo}" (excluído).`,
          ...(c.grupoId
            ? {
                grupo_id: c.grupoId,
                grupo_nome: c.grupoNome,
                pago_por_id: c.autorMembroId || "user",
                pago_por_nome: c.autorNome || "Você",
                voce_pagou: true,
                autor_membro_id: c.autorMembroId || null,
                participantes: [
                  {
                    id: c.participanteId || c.contatoId,
                    nome,
                    contato_id: c.contatoId,
                    is_user: false,
                    valor_devido: sobra,
                  },
                ],
              }
            : {}),
        };
        const { data: ins, error: errIns } = await supabase
          .from("transacoes")
          .insert([
            {
              usuario_id: usuarioId,
              tipo: "DESPESA",
              descricao: `Devolver: ${c.titulo} (Parte ${nome})`,
              valor: sobra,
              data: hoje,
              terceiro: true,
              terceiro_pago: false,
              contato_id: c.contatoId,
              considerar_soma: false,
              status: "confirmada",
              observacao: JSON.stringify(metaDev),
            },
          ])
          .select("id")
          .maybeSingle();
        if (errIns) throw errIns;
        devolucoes.push({ contatoNome: nome, valor: sobra, direcao: "RECEBER_DEVOLUCAO", transacaoId: ins?.id });
      }
    }

    return { realocado, itensAbatidos, devolucoes };
  },

  /**
   * Realoca o valor pago a mais quando um lançamento já pago (parcial ou total)
   * tem seu valor reduzido na edição abaixo do que já havia sido pago/abatido.
   * Primeiro abate de outros itens em aberto da mesma pessoa; se ainda sobrar,
   * cria um lançamento de devolução (troco) visível para todos os usuários.
   */
  async realocarExcedenteEdicao(
    usuarioId: string,
    transacaoOriginal: any,
    excedente: number,
    novoMeta?: Record<string, any> | null,
  ): Promise<ResultadoRealocacao> {
    const excesso = centavos(excedente);
    if (excesso <= 0.009 || !transacaoOriginal?.id) {
      return { realocado: 0, itensAbatidos: 0, devolucoes: [] };
    }

    const metaOrig = lerMeta(transacaoOriginal.observacao);
    const metaRef = novoMeta || metaOrig;
    const titulo = tituloLimpoDe(transacaoOriginal, metaRef);
    const autor = autorDoMeta(metaRef);

    const creditosReceber = new Map<string, CreditoPessoa>();
    const creditosPagar = new Map<string, CreditoPessoa>();

    const somarCredito = (mapa: Map<string, CreditoPessoa>, c: CreditoPessoa) => {
      if (c.valor <= 0.009 || !c.contatoId) return;
      const atual = mapa.get(c.contatoId);
      if (atual) atual.valor = centavos(atual.valor + c.valor);
      else mapa.set(c.contatoId, { ...c, valor: centavos(c.valor) });
    };

    if (transacaoOriginal.terceiro) {
      const cid = transacaoOriginal.contato_id || metaOrig.contato_id || metaRef.contato_id;
      if (cid) {
        const part = participanteDoContato(metaRef, cid) || participanteDoContato(metaOrig, cid);
        somarCredito(creditosReceber, {
          contatoId: cid,
          contatoNome: String(metaRef.contato_nome || metaOrig.contato_nome || part?.nome || "Contato"),
          valor: excesso,
          titulo,
          grupoId: metaRef.grupo_id || metaOrig.grupo_id,
          grupoNome: metaRef.grupo_nome || metaOrig.grupo_nome,
          autorMembroId: autor.id,
          autorNome: autor.nome,
          participanteId: part?.id,
        });
      } else if (Array.isArray(metaOrig.participantes)) {
        // Grupo com múltiplos devedores em um único lançamento: calcula o excedente por pessoa
        const antigos = metaOrig.participantes.filter((p: any) => !p.is_user && p.contato_id && Number(p.valor_devido) > 0);
        const somaAntigos = antigos.reduce((s: number, p: any) => s + Number(p.valor_devido), 0);
        const jaPagoTotal = transacaoOriginal.terceiro_pago
          ? Number(transacaoOriginal.valor) || 0
          : Math.min(Number(transacaoOriginal.valor) || 0, Number(metaOrig.valor_pago) || 0);
        const novos = Array.isArray(metaRef.participantes) ? metaRef.participantes : [];
        if (somaAntigos > 0) {
          const excedentesPorPessoa = antigos.map((p: any) => {
            const pagoPessoa = (jaPagoTotal * Number(p.valor_devido)) / somaAntigos;
            const novoP = novos.find((x: any) => x.id === p.id || (p.contato_id && x.contato_id === p.contato_id));
            const novoDevido = novoP ? Number(novoP.valor_devido) || 0 : 0;
            return { p, exc: Math.max(0, pagoPessoa - novoDevido) };
          });
          const somaExc = excedentesPorPessoa.reduce((s, x) => s + x.exc, 0);
          let restante = excesso;
          excedentesPorPessoa.forEach(({ p, exc }, idx) => {
            const peso = somaExc > 0 ? exc / somaExc : Number(p.valor_devido) / somaAntigos;
            const parte = idx === excedentesPorPessoa.length - 1 ? centavos(restante) : centavos(excesso * peso);
            restante = centavos(restante - parte);
            if (parte > 0.009) {
              somarCredito(creditosReceber, {
                contatoId: p.contato_id,
                contatoNome: String(p.nome || "Contato"),
                valor: parte,
                titulo,
                grupoId: metaRef.grupo_id || metaOrig.grupo_id,
                grupoNome: metaRef.grupo_nome || metaOrig.grupo_nome,
                autorMembroId: autor.id,
                autorNome: autor.nome,
                participanteId: p.id,
              });
            }
          });
        }
      }
    } else if (metaOrig.parceria_credor_id || metaRef.parceria_credor_id) {
      const cid = String(metaOrig.parceria_credor_id || metaRef.parceria_credor_id);
      const part = participanteDoContato(metaRef, cid) || participanteDoContato(metaOrig, cid);
      somarCredito(creditosPagar, {
        contatoId: cid,
        contatoNome: String(metaRef.parceria_credor_nome || metaOrig.parceria_credor_nome || part?.nome || "Contato"),
        valor: excesso,
        titulo,
        grupoId: metaRef.grupo_id || metaOrig.grupo_id,
        grupoNome: metaRef.grupo_nome || metaOrig.grupo_nome,
        autorMembroId: autor.id,
        autorNome: autor.nome,
        participanteId: metaRef.pago_por_id || metaOrig.pago_por_id || part?.id,
      });
    }

    if (creditosReceber.size === 0 && creditosPagar.size === 0) {
      return { realocado: 0, itensAbatidos: 0, devolucoes: [] };
    }

    return this._realocarCreditos(usuarioId, creditosReceber, creditosPagar, new Set([transacaoOriginal.id]), "edicao");
  },

  /**
   * Exclui um ou mais lançamentos da divisão de contas preservando o que já foi pago:
   *  - Se a outra pessoa já havia pago parte/tudo do item excluído (terceiro = true):
   *      1) realoca o valor pago para outros itens em aberto dessa mesma pessoa (mais antigos primeiro);
   *      2) se ainda sobrar, cria um lançamento de devolução ("Você deve R$ sobra" — quem pagou a compra precisa devolver).
   *  - Se você já havia pago parte/tudo de um item que devia a outra pessoa (parceria_credor_id):
   *      1) realoca para outros itens em aberto que você deve a essa mesma pessoa;
   *      2) se ainda sobrar, cria um lançamento de devolução ("Fulano te deve R$ sobra" — quem pagou a compra precisa devolver).
   */
  async excluirItensComRealocacao(
    usuarioId: string,
    ids: string[],
  ): Promise<{ excluidos: number } & ResultadoRealocacao> {
    if (!ids.length) return { excluidos: 0, realocado: 0, itensAbatidos: 0, devolucoes: [] };

    const { data: itens, error: errBusca } = await supabase
      .from("transacoes")
      .select("id, usuario_id, tipo, descricao, valor, data, observacao, terceiro, terceiro_pago, contato_id")
      .eq("usuario_id", usuarioId)
      .in("id", ids);
    if (errBusca) throw errBusca;

    const lista = (itens || []) as any[];
    const idsSet = new Set(ids);

    // Créditos de quem te devia (terceiro = true) e já pagou
    const creditosReceber = new Map<string, CreditoPessoa>();
    // Créditos seus de itens que você devia a alguém (parceria_credor_id) e já pagou
    const creditosPagar = new Map<string, CreditoPessoa>();

    const somarCredito = (mapa: Map<string, CreditoPessoa>, c: CreditoPessoa) => {
      if (c.valor <= 0.009 || !c.contatoId) return;
      const atual = mapa.get(c.contatoId);
      if (atual) {
        atual.valor = centavos(atual.valor + c.valor);
      } else {
        mapa.set(c.contatoId, { ...c, valor: centavos(c.valor) });
      }
    };

    for (const t of lista) {
      const meta = lerMeta(t.observacao);
      const valorItem = Number(t.valor) || 0;
      if (valorItem <= 0) continue;
      const jaPago = t.terceiro_pago ? valorItem : Math.min(valorItem, Number(meta.valor_pago) || 0);
      if (jaPago <= 0.009) continue;

      const titulo = tituloLimpoDe(t, meta);
      const autor = autorDoMeta(meta);

      if (t.terceiro) {
        const cid = t.contato_id || meta.contato_id;
        if (cid) {
          const part = participanteDoContato(meta, cid);
          somarCredito(creditosReceber, {
            contatoId: cid,
            contatoNome: String(meta.contato_nome || part?.nome || "Contato"),
            valor: jaPago,
            titulo,
            grupoId: meta.grupo_id,
            grupoNome: meta.grupo_nome,
            autorMembroId: autor.id,
            autorNome: autor.nome,
            participanteId: part?.id,
          });
        } else if (Array.isArray(meta.participantes)) {
          const outros = meta.participantes.filter((p: any) => !p.is_user && p.contato_id && Number(p.valor_devido) > 0);
          const somaOutros = outros.reduce((s: number, p: any) => s + Number(p.valor_devido), 0);
          if (somaOutros > 0) {
            for (const p of outros) {
              const parte = centavos((jaPago * Number(p.valor_devido)) / somaOutros);
              somarCredito(creditosReceber, {
                contatoId: p.contato_id,
                contatoNome: String(p.nome || "Contato"),
                valor: parte,
                titulo,
                grupoId: meta.grupo_id,
                grupoNome: meta.grupo_nome,
                autorMembroId: autor.id,
                autorNome: autor.nome,
                participanteId: p.id,
              });
            }
          }
        }
      } else if (meta.parceria_credor_id) {
        const cid = String(meta.parceria_credor_id);
        const part = participanteDoContato(meta, cid);
        somarCredito(creditosPagar, {
          contatoId: cid,
          contatoNome: String(meta.parceria_credor_nome || part?.nome || "Contato"),
          valor: jaPago,
          titulo,
          grupoId: meta.grupo_id,
          grupoNome: meta.grupo_nome,
          autorMembroId: autor.id,
          autorNome: autor.nome,
          participanteId: meta.pago_por_id || part?.id,
        });
      }
    }

    // 1) Exclui os lançamentos solicitados
    const { error: errDel } = await supabase.from("transacoes").delete().eq("usuario_id", usuarioId).in("id", ids);
    if (errDel) throw errDel;

    const resultado = await this._realocarCreditos(usuarioId, creditosReceber, creditosPagar, idsSet, "exclusao");
    return { excluidos: lista.length, ...resultado };
  },
};
