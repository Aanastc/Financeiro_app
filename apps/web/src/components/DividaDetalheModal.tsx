import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import { X, Calendar, CheckCircle2, CircleDashed,    DollarSign, Trash2, Zap, Pencil, ListChecks } from "lucide-react";
import { financeService } from "../../../../packages/services/finance.service";
import { supabase } from "../../../../packages/services/supabase";
import toast from "react-hot-toast";
import { hojeISO } from "../../../../packages/utils/datas";
import { resumoDivida } from "../lib/quitacaoDivida";

export default function DividaDetalheModal({ isOpen, onClose, divida, userId, onPagamentoRealizado }: any) {
    const [isPagarModalOpen, setIsPagarModalOpen] = useState(false);
    const [isQuitarModalOpen, setIsQuitarModalOpen] = useState(false);
    const [quitarModo, setQuitarModo] = useState<"apenas_marcar" | "com_debito">("apenas_marcar");
    const [parcelaSelecionada, setParcelaSelecionada] = useState<any>(null);
    const [contas, setContas] = useState<any[]>([]);
    const [contaId, setContaId] = useState("");
    const [dataPagamento, setDataPagamento] = useState(hojeISO());
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [confirmandoExclusao, setConfirmandoExclusao] = useState(false);
    const [isSyncingGastos, setIsSyncingGastos] = useState(false);
    // Pagamento de parcela: valor de verdade (adiantamento tem desconto) e se o dinheiro já saiu no extrato
    const [valorPago, setValorPago] = useState("");
    const [jaSaiuDaConta, setJaSaiuDaConta] = useState(true);
    const [lancamentoId, setLancamentoId] = useState("");
    const [lancamentos, setLancamentos] = useState<any[]>([]);
    const [editando, setEditando] = useState<{ id: string; data: string; valor: string } | null>(null);

    useEffect(() => {
        if (isOpen && userId) {
            financeService.getContasBancarias(userId).then(data => {
                setContas(data || []);
                if (data && data.length > 0) setContaId(data[0].id);
            });
            // Débitos do extrato que parecem parcela (para ligar à parcela em vez de lançar de novo)
            (async () => {
                const { data: txs } = await supabase
                    .from("transacoes")
                    .select("id, data, valor, descricao, conta_id")
                    .eq("usuario_id", userId)
                    .in("tipo", ["DESPESA", "PAGAMENTO_DIVIDA"])
                    .or("descricao.ilike.%empr%,descricao.ilike.%consign%,descricao.ilike.%financ%,descricao.ilike.%parcela%")
                    .order("data", { ascending: false })
                    .limit(200);
                const { data: usados } = await supabase.from("pagamentos_divida").select("transacao_id");
                const jaUsados = new Set((usados || []).map((u: any) => u.transacao_id));
                setLancamentos((txs || []).filter((t: any) => !jaUsados.has(t.id)));
            })().catch(() => setLancamentos([]));
        }
        setConfirmandoExclusao(false);
        setIsQuitarModalOpen(false);
        setEditando(null);
    }, [isOpen, userId]);

    if (!isOpen || !divida) return null;

    const parcelas = divida.parcelas_divida || [];
    const hojeStr = hojeISO();
    const parcelasVencidasPendentes = parcelas.filter((p: any) => p.status === 'pendente' && p.data_vencimento < hojeStr);

    const brl = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v || 0));
    const dataBr = (iso?: string | null) => (iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : "");

    const handleAbrirPagamento = (parcela: any) => {
        setParcelaSelecionada(parcela);
        setDataPagamento(hojeISO());
        setValorPago(String(Number(parcela.valor_esperado || 0).toFixed(2)));
        setJaSaiuDaConta(true);
        setLancamentoId("");
        setIsPagarModalOpen(true);
    };

    const handleEscolherLancamento = (id: string) => {
        setLancamentoId(id);
        const t = lancamentos.find((x) => x.id === id);
        if (t) {
            setDataPagamento(String(t.data).slice(0, 10));
            setValorPago(String(Number(t.valor).toFixed(2)));
        }
    };

    const handleMarcarPagasAte = async (parcela: any) => {
        setIsSubmitting(true);
        try {
            await financeService.marcarParcelasPagasAte(divida.id, parcela.numero_parcela);
            toast.success(`Parcelas até a #${parcela.numero_parcela} marcadas como pagas.`);
            onPagamentoRealizado();
        } catch (err: any) {
            toast.error("Erro ao atualizar parcelas: " + err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleSalvarEdicao = async () => {
        if (!editando) return;
        const valor = Number(String(editando.valor).replace(",", "."));
        if (!editando.data || !(valor > 0)) {
            toast.error("Informe a data e o valor pago.");
            return;
        }
        setIsSubmitting(true);
        try {
            await financeService.editarPagamentoParcela(editando.id, editando.data, valor);
            toast.success("Pagamento da parcela atualizado.");
            setEditando(null);
            onPagamentoRealizado();
        } catch (err: any) {
            toast.error("Erro ao salvar: " + err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleConfirmarQuitacaoTotal = async () => {
        setIsSubmitting(true);
        try {
            if (quitarModo === "com_debito") {
                if (!contaId) {
                    toast.error("Selecione uma conta para debitar o valor.");
                    setIsSubmitting(false);
                    return;
                }
                const pendentes = parcelas.filter((p: any) => p.status === 'pendente');
                const valorRestante = pendentes.reduce((acc: number, p: any) => acc + Number(p.valor_esperado || 0), 0);
                await financeService.pagarParcelaDivida(
                    userId,
                    null as any,
                    divida.id,
                    valorRestante > 0 ? valorRestante : Number(divida.valor_original),
                    contaId,
                    dataPagamento,
                    'quitacao'
                );
            } else {
                await financeService.quitarDividaManual(divida.id, true);
            }
            toast.success("Dívida/Empréstimo totalmente quitado! 🎉");
            setIsQuitarModalOpen(false);
            onPagamentoRealizado();
        } catch (err: any) {
            toast.error("Erro ao quitar dívida: " + err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleReabrirDivida = async () => {
        setIsSubmitting(true);
        try {
            await financeService.reabrirDivida(divida.id);
            toast.success("Dívida reaberta como ativa!");
            onPagamentoRealizado();
        } catch (err: any) {
            toast.error("Erro ao reabrir dívida: " + err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleConfirmarPagamento = async () => {
        const valor = Number(String(valorPago).replace(",", "."));
        if (!(valor > 0)) {
            toast.error("Informe quanto você pagou nesta parcela.");
            return;
        }
        if (!jaSaiuDaConta && !contaId) {
            toast.error("Selecione uma conta para debitar o valor.");
            return;
        }

        setIsSubmitting(true);
        try {
            await financeService.registrarPagamentoParcela(userId, {
                divida_id: divida.id,
                parcela_id: parcelaSelecionada.id,
                valor_pago: valor,
                data_pagamento: dataPagamento,
                debitar: !jaSaiuDaConta,
                conta_id: contaId,
                transacao_id: jaSaiuDaConta ? lancamentoId || null : null,
            });
            toast.success("Pagamento registrado com sucesso!");
            setIsPagarModalOpen(false);
            onPagamentoRealizado();
        } catch (error: any) {
            toast.error("Erro ao pagar: " + error.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleToggleParcelaStatus = async (parcela: any) => {
        const novoStatus = parcela.status === 'paga' ? 'pendente' : 'paga';
        try {
            await financeService.toggleParcelaStatus(parcela.id, divida.id, novoStatus);
            toast.success(`Parcela #${parcela.numero_parcela} alterada para ${novoStatus === 'paga' ? 'Paga' : 'Pendente'}`);
            onPagamentoRealizado();
        } catch (err: any) {
            toast.error("Erro ao alterar status: " + err.message);
        }
    };

    const handleMarcarVencidasComoPagas = async () => {
        if (parcelasVencidasPendentes.length === 0) return;
        setIsSubmitting(true);
        try {
            await financeService.marcarParcelasVencidasPagas(divida.id);
            toast.success(`${parcelasVencidasPendentes.length} parcelas vencidas marcadas como pagas!`);
            onPagamentoRealizado();
        } catch (err: any) {
            toast.error("Erro ao atualizar parcelas: " + err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleSincronizarGastos = async () => {
        setIsSyncingGastos(true);
        try {
            const res = await financeService.sincronizarGastosParcelasPagas(userId, divida.id, contaId);
            if (res.inseridos > 0) {
                toast.success(`${res.inseridos} pagamentos de parcelas quitadas foram lançados no fluxo de caixa!`);
            } else {
                toast("Os pagamentos dessas parcelas já estão registrados no fluxo de caixa.", { icon: "ℹ️" });
            }
            onPagamentoRealizado();
        } catch (err: any) {
            toast.error("Erro ao lançar saídas no fluxo de caixa: " + err.message);
        } finally {
            setIsSyncingGastos(false);
        }
    };

    const handleExcluirDivida = async () => {
        if (!confirmandoExclusao) {
            setConfirmandoExclusao(true);
            return;
        }
        setIsSubmitting(true);
        try {
            await financeService.deleteDivida(divida.id, userId);
            toast.success("Dívida excluída com sucesso!");
            onClose();
            onPagamentoRealizado();
        } catch (err: any) {
            toast.error("Erro ao excluir dívida: " + err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={onClose} />
            <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 20 }}
                className="relative w-full max-w-2xl bg-white dark:bg-slate-900 rounded-[35px] shadow-2xl overflow-hidden border border-slate-200 dark:border-slate-800 flex flex-col max-h-[90vh]"
            >
                <div className="p-6 sm:p-8 flex justify-between items-center border-b border-slate-100 dark:border-slate-800">
                    <div>
                        <h3 className="text-xl font-black text-slate-800 dark:text-slate-100">{divida.descricao}</h3>
                        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">{divida.instituicao || "Sem Instituição"} • {divida.tipo.replace("_", " ").toUpperCase()}</p>
                    </div>
                    <div className="flex items-center gap-2">
                        <button 
                            onClick={handleExcluirDivida}
                            disabled={isSubmitting}
                            className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all flex items-center gap-1 cursor-pointer ${
                                confirmandoExclusao 
                                    ? 'bg-rose-600 text-white animate-pulse' 
                                    : 'text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30'
                            }`}
                            title="Excluir este contrato de dívida"
                        >
                            <Trash2 size={15} />
                            {confirmandoExclusao ? "Confirmar exclusão?" : "Excluir"}
                        </button>
                        <button onClick={onClose} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full text-slate-400 transition-colors">
                            <X size={20} />
                        </button>
                    </div>
                </div>

                <div className="flex-1 overflow-y-auto p-6 sm:p-8 space-y-6">
                    {(() => {
                        const pendentes = parcelas.filter((p: any) => p.status === 'pendente');
                        const valorRestante = pendentes.reduce((acc: number, p: any) => acc + Number(p.valor_esperado || 0), 0);
                        const pagasCount = parcelas.filter((p: any) => p.status === 'paga').length;

                        const resumo = resumoDivida(divida, parcelas);
                        const brlF = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
                        const quitada = divida.status === 'quitada';

                        return (
                            <div className="space-y-2">
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                    <div className="min-w-0 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800">
                                        <p className="text-[10px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Total da dívida</p>
                                        <p className="text-lg font-black tabular-nums text-slate-800 dark:text-slate-100 whitespace-nowrap">{brlF(resumo.totalContrato)}</p>
                                        <p className="text-[10px] font-semibold text-slate-400">original {brlF(Number(divida.valor_original) || 0)}</p>
                                    </div>
                                    <div className="min-w-0 p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-100 dark:border-rose-900/40">
                                        <p className="text-[10px] font-black text-rose-600 dark:text-rose-400 uppercase tracking-wider mb-1">Falta pagar</p>
                                        <p className="text-lg font-black tabular-nums text-rose-600 dark:text-rose-400 whitespace-nowrap">{brlF(valorRestante)}</p>
                                        <p className="text-[10px] font-semibold text-rose-500/80 dark:text-rose-400/70">{pendentes.length} parcela(s) em aberto</p>
                                    </div>
                                    <div className="min-w-0 p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/40">
                                        <p className="text-[10px] font-black text-emerald-700 dark:text-emerald-400 uppercase tracking-wider mb-1">Quitar hoje*</p>
                                        <p className="text-lg font-black tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">{quitada ? "—" : brlF(resumo.quitarHoje)}</p>
                                        <p className="text-[10px] font-semibold text-emerald-600/80 dark:text-emerald-400/70">
                                            {quitada ? "contrato quitado" : resumo.economia > 0.009 ? `economiza ${brlF(resumo.economia)}` : "sem desconto"}
                                        </p>
                                    </div>
                                    <div className="min-w-0 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800">
                                        <p className="text-[10px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Progresso</p>
                                        <p className="text-lg font-black tabular-nums text-purple-600 dark:text-purple-400 whitespace-nowrap">{pagasCount} / {parcelas.length}</p>
                                        <p className="text-[10px] font-semibold text-slate-400">{parcelas.length > 0 ? ((pagasCount / parcelas.length) * 100).toFixed(0) : 0}% pago</p>
                                    </div>
                                </div>
                                {!quitada && (
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                        * Estimativa: na quitação antecipada o banco tem que tirar os juros das parcelas futuras.
                                        {resumo.taxaMensal > 0
                                            ? ` Calculado com a taxa do próprio contrato (≈ ${(resumo.taxaMensal * 100).toFixed(2).replace(".", ",")}% ao mês).`
                                            : " Não deu para identificar juros neste contrato, então o valor é o mesmo que falta."}
                                        {" "}O valor exato é o do boleto de quitação do banco.
                                    </p>
                                )}
                            </div>
                        );
                    })()}

                    {/* STATUS DE DÍVIDA QUITADA OU AÇÃO DE QUITAÇÃO TOTAL */}
                    {divida.status === 'quitada' ? (
                        <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-black">
                                    <CheckCircle2 size={22} />
                                </div>
                                <div>
                                    <p className="text-xs font-black text-emerald-600 dark:text-emerald-400">
                                        Contrato Totalmente Quitado! 🎉
                                    </p>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                        Todas as parcelas constam como pagas e esta dívida está no Histórico Quitado.
                                    </p>
                                </div>
                            </div>
                            <button
                                onClick={handleReabrirDivida}
                                disabled={isSubmitting}
                                className="px-3.5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-600 dark:text-slate-300 font-bold text-xs rounded-xl transition-all cursor-pointer whitespace-nowrap"
                            >
                                Reabrir Dívida
                            </button>
                        </div>
                    ) : (
                        <div className="bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-indigo-500/10 border border-emerald-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                            <div>
                                <p className="text-xs font-black text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                                    <CheckCircle2 size={16} /> Já quitou ou deseja liquidar este empréstimo?
                                </p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    Dê baixa em 100% das parcelas restantes e mova este empréstimo para o histórico de quitados.
                                </p>
                            </div>
                            <button
                                onClick={() => setIsQuitarModalOpen(true)}
                                disabled={isSubmitting}
                                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-xl transition-all shadow-md shadow-emerald-600/20 whitespace-nowrap cursor-pointer flex items-center gap-1.5"
                            >
                                <CheckCircle2 size={16} /> Quitar Dívida Completa
                            </button>
                        </div>
                    )}

                    {/* BOTÃO RÁPIDO SE HOUVER PARCELAS ANTERIORES PENDENTES */}
                    {parcelasVencidasPendentes.length > 0 && (
                        <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                            <div>
                                <p className="text-xs font-black text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                                    <Zap size={16} /> {parcelasVencidasPendentes.length} parcelas vencidas constam como pendentes
                                </p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    Já pagou essas parcelas anteriormente? Marque-as em lote com 1 clique.
                                </p>
                            </div>
                            <button
                                onClick={handleMarcarVencidasComoPagas}
                                disabled={isSubmitting}
                                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-xl transition-all shadow-md shadow-emerald-600/20 whitespace-nowrap cursor-pointer"
                            >
                                ✓ Marcar vencidas como pagas
                            </button>
                        </div>
                    )}

                    {/* BOTÃO PARA LANÇAR SAÍDAS DAS PARCELAS QUITADAS NO FLUXO DE CAIXA */}
                    {parcelas.some((p: any) => p.status === 'paga') && (
                        <div className="bg-indigo-500/10 border border-indigo-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                            <div>
                                <p className="text-xs font-black text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                                    <DollarSign size={16} /> Lançar Saídas de Pagamento no Fluxo de Caixa
                                </p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    Gera os lançamentos de saída na sua conta ({contas.find(c => c.id === contaId)?.nome || "selecionada"}) para refletir as quitações no fluxo de caixa bancário sem duplicar despesas de consumo.
                                </p>
                            </div>
                            <button
                                onClick={handleSincronizarGastos}
                                disabled={isSubmitting || isSyncingGastos}
                                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs rounded-xl transition-all shadow-md shadow-indigo-600/20 whitespace-nowrap cursor-pointer flex items-center gap-1.5"
                            >
                                {isSyncingGastos ? "Lançando..." : "💸 Lançar Saídas no Fluxo de Caixa"}
                            </button>
                        </div>
                    )}

                    <div className="space-y-3">
                        <div className="flex items-center justify-between">
                            <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100 uppercase tracking-wider">Cronograma de Parcelas</h4>
                            <span className="text-[11px] text-slate-400">Bolinha: paga/aberta · ícone de lista: "paguei até esta" · lápis: data e valor pagos</span>
                        </div>
                        
                        {parcelas.map((parcela: any) => (
                            <div key={parcela.id} className={`p-4 rounded-2xl border flex items-center justify-between transition-colors ${
                                parcela.status === 'paga' 
                                    ? 'bg-emerald-50/50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-800/40' 
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                            }`}>
                                <div className="flex items-center gap-4">
                                    <button
                                        onClick={() => handleToggleParcelaStatus(parcela)}
                                        className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all cursor-pointer ${
                                            parcela.status === 'paga' 
                                                ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 hover:scale-105' 
                                                : 'bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-emerald-500 hover:scale-105'
                                        }`}
                                        title={`Clique para marcar como ${parcela.status === 'paga' ? 'Pendente' : 'Paga'}`}
                                    >
                                        {parcela.status === 'paga' ? <CheckCircle2 size={20} /> : <CircleDashed size={20} />}
                                    </button>
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <p className="font-bold text-slate-800 dark:text-slate-100">Parcela #{parcela.numero_parcela}</p>
                                            <span className={`text-[9px] font-black px-1.5 py-0.5 rounded-md ${
                                                parcela.status === 'paga' 
                                                    ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300' 
                                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                                            }`}>
                                                {parcela.status === 'paga' ? "PAGA" : "PENDENTE"}
                                            </span>
                                        </div>
                                        <p className="text-xs font-medium text-slate-400 flex items-center gap-1 mt-0.5">
                                            <Calendar size={12} /> Vencimento em {dataBr(parcela.data_vencimento)}
                                        </p>
                                        {parcela.status === 'paga' && parcela.data_pagamento && editando?.id !== parcela.id && (
                                            <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                                                Paga em {dataBr(parcela.data_pagamento)}
                                                {parcela.valor_pago != null ? ` · ${brl(parcela.valor_pago)}` : ""}
                                                {parcela.valor_pago != null && Number(parcela.valor_pago) < Number(parcela.valor_esperado) - 0.009
                                                    ? ` (economizou ${brl(Number(parcela.valor_esperado) - Number(parcela.valor_pago))})`
                                                    : ""}
                                                {String(parcela.data_pagamento).slice(0, 7) < String(parcela.data_vencimento).slice(0, 7) ? " · adiantada" : ""}
                                            </p>
                                        )}
                                        {parcela.status === 'paga' && !parcela.data_pagamento && editando?.id !== parcela.id && (
                                            <button
                                                type="button"
                                                onClick={() => setEditando({ id: parcela.id, data: String(parcela.data_vencimento || "").slice(0, 10), valor: String(Number(parcela.valor_esperado).toFixed(2)) })}
                                                className="text-xs font-bold text-amber-700 dark:text-amber-400 mt-0.5 hover:underline cursor-pointer"
                                                title="Informar a data e o valor pagos"
                                            >
                                                Paga · data não informada (toque para informar)
                                            </button>
                                        )}
                                        {editando?.id === parcela.id && (
                                            <div className="flex flex-wrap items-center gap-2 mt-2">
                                                <input
                                                    type="date"
                                                    value={editando?.data ?? ""}
                                                    onChange={(e) => setEditando((x) => x && { ...x, data: e.target.value })}
                                                    className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-bold text-slate-800 dark:text-slate-100"
                                                    aria-label="Data em que pagou"
                                                />
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    min="0"
                                                    value={editando?.valor ?? ""}
                                                    onChange={(e) => setEditando((x) => x && { ...x, valor: e.target.value })}
                                                    className="w-28 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-bold text-slate-800 dark:text-slate-100"
                                                    aria-label="Valor pago"
                                                />
                                                <button onClick={handleSalvarEdicao} disabled={isSubmitting} className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold cursor-pointer">Salvar</button>
                                                <button onClick={() => setEditando(null)} className="px-3 py-1 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-lg text-xs font-bold cursor-pointer">Cancelar</button>
                                            </div>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center gap-3">
                                    <p className={`font-black ${parcela.status === 'paga' ? 'text-emerald-600 dark:text-emerald-500' : 'text-slate-800 dark:text-slate-100'}`}>
                                        {brl(parcela.valor_esperado)}
                                    </p>
                                    {parcela.status === 'paga' && editando?.id !== parcela.id && (
                                        <button
                                            onClick={() => setEditando({ id: parcela.id, data: String(parcela.data_pagamento || parcela.data_vencimento || "").slice(0, 10), valor: String(Number(parcela.valor_pago ?? parcela.valor_esperado).toFixed(2)) })}
                                            className="p-2 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 rounded-lg cursor-pointer"
                                            title="Informar/corrigir a data e o valor que você pagou"
                                        >
                                            <Pencil size={15} />
                                        </button>
                                    )}
                                    {parcela.status !== 'paga' && (
                                        <>
                                            <button
                                                onClick={() => handleMarcarPagasAte(parcela)}
                                                disabled={isSubmitting}
                                                className="p-2 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 rounded-lg cursor-pointer"
                                                title={`Já paguei até esta: marca como pagas todas as parcelas em aberto até a #${parcela.numero_parcela}`}
                                            >
                                                <ListChecks size={16} />
                                            </button>
                                            <button
                                                onClick={() => handleAbrirPagamento(parcela)}
                                                className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer"
                                            >
                                                Pagar
                                            </button>
                                        </>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </motion.div>

            {isPagarModalOpen && (
                <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
                    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={() => setIsPagarModalOpen(false)} />
                    <motion.div 
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="relative w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-2xl border border-slate-200 dark:border-slate-800"
                    >
                        <h4 className="text-lg font-black text-slate-800 dark:text-slate-100 mb-4 flex items-center gap-2">
                            <DollarSign className="text-purple-500" />
                            Pagar Parcela {parcelaSelecionada?.numero_parcela}
                        </h4>
                        
                        <div className="space-y-4">
                            <p className="text-xs text-slate-500 dark:text-slate-400 -mt-2">
                                Vencimento {dataBr(parcelaSelecionada?.data_vencimento)} · previsto {brl(parcelaSelecionada?.valor_esperado)}. Se adiantou, informe a data e o valor que pagou de fato.
                            </p>
                            <div className="space-y-2">
                                <label className={`flex items-start gap-2 p-2.5 rounded-xl border cursor-pointer ${jaSaiuDaConta ? "border-purple-300 bg-purple-50/60 dark:bg-purple-950/20 dark:border-purple-800" : "border-slate-200 dark:border-slate-700"}`}>
                                    <input type="radio" checked={jaSaiuDaConta} onChange={() => setJaSaiuDaConta(true)} className="mt-0.5 accent-purple-600" />
                                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">O dinheiro já saiu da conta (está no extrato): só dar baixa</span>
                                </label>
                                <label className={`flex items-start gap-2 p-2.5 rounded-xl border cursor-pointer ${!jaSaiuDaConta ? "border-purple-300 bg-purple-50/60 dark:bg-purple-950/20 dark:border-purple-800" : "border-slate-200 dark:border-slate-700"}`}>
                                    <input type="radio" checked={!jaSaiuDaConta} onChange={() => setJaSaiuDaConta(false)} className="mt-0.5 accent-purple-600" />
                                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">Lançar a saída agora na conta</span>
                                </label>
                            </div>

                            {jaSaiuDaConta ? (
                                lancamentos.length > 0 && (
                                    <div>
                                        <label className="text-xs font-bold text-slate-500 uppercase">Lançamento do extrato (opcional)</label>
                                        <select
                                            value={lancamentoId}
                                            onChange={(e) => handleEscolherLancamento(e.target.value)}
                                            className="w-full mt-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-800 dark:text-slate-100 font-bold text-xs focus:outline-none focus:ring-2 focus:ring-purple-500"
                                        >
                                            <option value="">Não ligar a um lançamento</option>
                                            {lancamentos.map((t) => (
                                                <option key={t.id} value={t.id}>
                                                    {dataBr(t.data)} · {brl(t.valor)} · {t.descricao}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                )
                            ) : (
                                <div>
                                    <label className="text-xs font-bold text-slate-500 uppercase">Conta para Débito</label>
                                    <select
                                        value={contaId}
                                        onChange={(e) => setContaId(e.target.value)}
                                        className="w-full mt-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-800 dark:text-slate-100 font-bold focus:outline-none focus:ring-2 focus:ring-purple-500"
                                    >
                                        <option value="" disabled>Selecione uma conta</option>
                                        {contas.map(c => (
                                            <option key={c.id} value={c.id}>{c.nome}</option>
                                        ))}
                                    </select>
                                </div>
                            )}

                            <div>
                                <label className="text-xs font-bold text-slate-500 uppercase">Valor pago</label>
                                <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={valorPago}
                                    onChange={(e) => setValorPago(e.target.value)}
                                    className="w-full mt-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-800 dark:text-slate-100 font-bold focus:outline-none focus:ring-2 focus:ring-purple-500"
                                />
                            </div>

                            <div>
                                <label className="text-xs font-bold text-slate-500 uppercase">Data do Pagamento</label>
                                <input 
                                    type="date" 
                                    value={dataPagamento}
                                    onChange={(e) => setDataPagamento(e.target.value)}
                                    className="w-full mt-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-800 dark:text-slate-100 font-bold focus:outline-none focus:ring-2 focus:ring-purple-500"
                                />
                            </div>

                            <button 
                                onClick={handleConfirmarPagamento}
                                disabled={isSubmitting}
                                className="w-full py-3 mt-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white rounded-xl font-black transition-colors"
                            >
                                {isSubmitting ? "Processando..." : "Confirmar Pagamento"}
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}

            {/* MODAL DE QUITAÇÃO COMPLETA */}
            {isQuitarModalOpen && (
                <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
                    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={() => setIsQuitarModalOpen(false)} />
                    <motion.div 
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="relative w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-7 shadow-2xl border border-slate-200 dark:border-slate-800"
                    >
                        <div className="flex items-center gap-3 mb-5">
                            <div className="w-11 h-11 rounded-2xl bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                                <CheckCircle2 size={24} />
                            </div>
                            <div>
                                <h4 className="text-lg font-black text-slate-800 dark:text-slate-100">
                                    Quitar Dívida Completa
                                </h4>
                                <p className="text-xs text-slate-500">{divida.descricao} • {divida.instituicao}</p>
                            </div>
                        </div>

                        <div className="space-y-4">
                            <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-100 dark:border-slate-700/60 space-y-2">
                                <label className="text-xs font-black text-slate-600 dark:text-slate-300 uppercase tracking-wider block">
                                    Como deseja registrar a quitação?
                                </label>
                                
                                <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${quitarModo === "apenas_marcar" ? "bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-700" : "border-slate-200 dark:border-slate-700 hover:bg-slate-100/50"}`}>
                                    <input 
                                        type="radio" 
                                        name="quitarModo" 
                                        checked={quitarModo === "apenas_marcar"} 
                                        onChange={() => setQuitarModo("apenas_marcar")}
                                        className="mt-1 text-emerald-600 focus:ring-emerald-500" 
                                    />
                                    <div>
                                        <p className="text-xs font-black text-slate-800 dark:text-slate-100">Apenas marcar como quitada</p>
                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Ideal se você já quitou no app do banco (ex: Nubank) ou via extrato anterior. Baixa todas as parcelas sem debitar dinheiro novamente da sua conta.</p>
                                    </div>
                                </label>

                                <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${quitarModo === "com_debito" ? "bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-700" : "border-slate-200 dark:border-slate-700 hover:bg-slate-100/50"}`}>
                                    <input 
                                        type="radio" 
                                        name="quitarModo" 
                                        checked={quitarModo === "com_debito"} 
                                        onChange={() => setQuitarModo("com_debito")}
                                        className="mt-1 text-emerald-600 focus:ring-emerald-500" 
                                    />
                                    <div>
                                        <p className="text-xs font-black text-slate-800 dark:text-slate-100">Quitar debitando da conta bancária</p>
                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Lança uma saída no fluxo de caixa no valor restante de {(() => {
                                            const pendentes = parcelas.filter((p: any) => p.status === 'pendente');
                                            const val = pendentes.reduce((acc: number, p: any) => acc + Number(p.valor_esperado || 0), 0);
                                            return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val > 0 ? val : Number(divida.valor_original));
                                        })()}.</p>
                                    </div>
                                </label>
                            </div>

                            {quitarModo === "com_debito" && (
                                <div className="space-y-3 p-3.5 bg-indigo-50/50 dark:bg-indigo-950/20 rounded-2xl border border-indigo-100 dark:border-indigo-900/30">
                                    <div>
                                        <label className="text-xs font-bold text-slate-500 uppercase">Conta para Débito</label>
                                        <select 
                                            value={contaId} 
                                            onChange={(e) => setContaId(e.target.value)}
                                            className="w-full mt-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-800 dark:text-slate-100 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500 text-xs"
                                        >
                                            <option value="" disabled>Selecione uma conta</option>
                                            {contas.map(c => (
                                                <option key={c.id} value={c.id}>{c.nome}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="text-xs font-bold text-slate-500 uppercase">Data da Quitação</label>
                                        <input 
                                            type="date" 
                                            value={dataPagamento} 
                                            onChange={(e) => setDataPagamento(e.target.value)}
                                            className="w-full mt-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-800 dark:text-slate-100 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500 text-xs"
                                        />
                                    </div>
                                </div>
                            )}

                            <div className="flex gap-2 pt-2">
                                <button
                                    onClick={() => setIsQuitarModalOpen(false)}
                                    className="flex-1 py-3 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold rounded-xl text-xs transition-colors cursor-pointer"
                                >
                                    Cancelar
                                </button>
                                <button
                                    onClick={handleConfirmarQuitacaoTotal}
                                    disabled={isSubmitting}
                                    className="flex-1 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black rounded-xl text-xs transition-colors shadow-md shadow-emerald-600/20 cursor-pointer flex items-center justify-center gap-1.5"
                                >
                                    <CheckCircle2 size={16} />
                                    {isSubmitting ? "Processando..." : "Confirmar Quitação"}
                                </button>
                            </div>
                        </div>
                    </motion.div>
                </div>
            )}
        </div>
    );
}
