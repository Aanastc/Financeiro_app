import InputMoeda from "../../components/InputMoeda";
import { chaveCategoria } from "../../../../../packages/utils/categorias";
import { MOEDAS } from "../../../../../packages/services/moeda.service";
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useOutletContext } from "react-router-dom";
import { 
	CheckCircle2, 
	X, 
	FileCode, 
	FileSearch, 
	Save, 
	Sparkles, 
	ArrowUpRight, 
	ArrowDownRight, 
	ArrowRightLeft,
	Users, 
	UserPlus, 
	CreditCard, 
	Building, 
	ShieldCheck, 
	AlertTriangle, 
	DollarSign, 
	ChevronDown,
	Plus,
	Check
} from "lucide-react";
import AddContatoWeb from "../../components/AddContatoWeb";
import { useImportar, CATEGORIAS_PADRAO } from "../../contexts/ImportarContext";
import { hojeISO } from "../../../../../packages/utils/datas";

function CurrencyTableInput({ 
	value, 
	onChange, 
	textColorClass,
	badgeColorClass
}: { 
	value: number; 
	onChange: (val: number) => void; 
	textColorClass: string;
	badgeColorClass: string;
}) {
	const [isFocused, setIsFocused] = useState(false);
	const [localText, setLocalText] = useState("");

	const formatBRL = (val: number) => {
		return new Intl.NumberFormat("pt-BR", {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		}).format(val || 0);
	};

	return (
		<div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/80 px-2 py-1.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80 focus-within:border-indigo-500 dark:focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20 transition-all min-w-[108px] max-w-[132px] shadow-2xs">
			<span className={`text-[11px] font-black select-none px-1.5 py-0.5 rounded-md ${badgeColorClass}`}>
				R$
			</span>
			<input 
				type="text" 
				inputMode="decimal"
				className={`w-full bg-transparent border-none outline-none font-black text-sm p-0 transition-colors ${textColorClass}`}
				value={isFocused ? localText : formatBRL(value)}
				onFocus={() => {
					setIsFocused(true);
					setLocalText(value ? value.toFixed(2).replace(".", ",") : "");
				}}
				onChange={(e) => {
					const text = e.target.value;
					setLocalText(text);
					const clean = text.replace(/[^\d,\.-]/g, "").replace(/\./g, "").replace(",", ".");
					const parsed = parseFloat(clean);
					if (!isNaN(parsed)) {
						onChange(parsed);
					} else if (text.trim() === "") {
						onChange(0);
					}
				}}
				onBlur={() => {
					setIsFocused(false);
				}}
			/>
		</div>
	);
}

function CategoryCreatableSelect({ 
	value, 
	onChange, 
	availableCategories,
	onAddCategory
}: { 
	value: string; 
	onChange: (val: string) => void; 
	availableCategories: string[];
	onAddCategory?: (val: string) => void;
}) {
	const [isOpen, setIsOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [isTyping, setIsTyping] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);
	const dropdownRef = useRef<HTMLDivElement>(null);
	const [dropdownPos, setDropdownPos] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
		top: 0,
		left: 0,
		width: 220,
		openUp: false
	});

	const updateDropdownPos = () => {
		if (containerRef.current) {
			const rect = containerRef.current.getBoundingClientRect();
			const spaceBelow = window.innerHeight - rect.bottom;
			const openUp = spaceBelow < 230 && rect.top > 230;
			setDropdownPos({
				top: openUp ? rect.top - 4 : rect.bottom + 4,
				left: rect.left,
				width: Math.max(rect.width, 224),
				openUp
			});
		}
	};

	useEffect(() => {
		if (isOpen) {
			updateDropdownPos();
			const handleScrollResize = () => updateDropdownPos();
			window.addEventListener("scroll", handleScrollResize, true);
			window.addEventListener("resize", handleScrollResize);
			return () => {
				window.removeEventListener("scroll", handleScrollResize, true);
				window.removeEventListener("resize", handleScrollResize);
			};
		}
	}, [isOpen]);

	useEffect(() => {
		const handleClickOutside = (e: MouseEvent) => {
			if (
				containerRef.current && !containerRef.current.contains(e.target as Node) &&
				dropdownRef.current && !dropdownRef.current.contains(e.target as Node)
			) {
				setIsOpen(false);
				setIsTyping(false);
			}
		};
		document.addEventListener("mousedown", handleClickOutside);
		return () => document.removeEventListener("mousedown", handleClickOutside);
	}, []);

	const currentSearch = isTyping ? search : "";
	const filtered = availableCategories.filter(c => 
		c.toLowerCase().includes(currentSearch.toLowerCase().trim())
	);

	// Igual ignorando acento e singular/plural ("assinatura" já é "Assinaturas")
	const exactMatch = availableCategories.some(
		c => chaveCategoria(c) === chaveCategoria(isTyping ? search : value)
	);

	const handleSelect = (cat: string) => {
		onChange(cat);
		setSearch(cat);
		setIsOpen(false);
		setIsTyping(false);
	};

	const handleCreateNew = (newCat: string) => {
		const trimmed = newCat.trim();
		if (!trimmed) return;
		if (onAddCategory) {
			onAddCategory(trimmed);
		}
		onChange(trimmed);
		setSearch(trimmed);
		setIsOpen(false);
		setIsTyping(false);
	};

	return (
		<div className="relative w-full min-w-[125px]" ref={containerRef}>
			<div className="relative flex items-center">
				<input
					type="text"
					value={isTyping ? search : value}
					onFocus={() => {
						setSearch(value);
						setIsTyping(true);
						setIsOpen(true);
					}}
					onChange={(e) => {
						setSearch(e.target.value);
						setIsTyping(true);
						setIsOpen(true);
					}}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							if (isTyping && search.trim()) {
								if (exactMatch) {
									const exact = availableCategories.find(c => chaveCategoria(c) === chaveCategoria(search));
									handleSelect(exact || search.trim());
								} else if (filtered.length > 0 && filtered[0].toLowerCase().startsWith(search.toLowerCase().trim())) {
									handleSelect(filtered[0]);
								} else {
									handleCreateNew(search);
								}
							}
						} else if (e.key === "Escape") {
							setIsOpen(false);
							setIsTyping(false);
						}
					}}
					placeholder="Digitar categoria..."
					className="w-full bg-slate-50 dark:bg-slate-800 dark:text-slate-100 outline-none font-bold text-xs px-2.5 py-1.5 pr-6 rounded-xl border border-gray-200 dark:border-slate-700 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 cursor-text shadow-2xs transition-all"
				/>
				<button
					type="button"
					tabIndex={-1}
					onClick={() => {
						if (!isOpen) {
							setSearch("");
							setIsTyping(false);
						}
						setIsOpen(prev => !prev);
					}}
					className="absolute right-1.5 p-0.5 text-slate-400 hover:text-indigo-500 cursor-pointer"
				>
					<ChevronDown size={14} className={`transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
				</button>
			</div>

			{isOpen && typeof document !== "undefined" && createPortal(
				<div 
					ref={dropdownRef}
					style={{
						position: "fixed",
						top: dropdownPos.openUp ? "auto" : `${dropdownPos.top}px`,
						bottom: dropdownPos.openUp ? `${window.innerHeight - dropdownPos.top}px` : "auto",
						left: `${dropdownPos.left}px`,
						width: `${dropdownPos.width}px`,
						zIndex: 99999
					}}
					className="max-h-56 overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl p-1 flex flex-col gap-0.5 animate-in fade-in duration-150"
				>
					{isTyping && search.trim() && !exactMatch && (
						<button
							type="button"
							onMouseDown={(e) => {
								e.preventDefault();
								handleCreateNew(search);
							}}
							className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-black bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 flex items-center gap-1.5 transition-colors cursor-pointer border border-indigo-200/50 dark:border-indigo-800/40"
						>
							<Plus size={13} />
							<span>Criar nova: "{search.trim()}"</span>
						</button>
					)}

					{filtered.map(cat => (
						<button
							key={cat}
							type="button"
							onMouseDown={(e) => {
								e.preventDefault();
								handleSelect(cat);
							}}
							className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center justify-between ${
								cat.toLowerCase() === value.toLowerCase()
									? 'bg-indigo-500 text-white font-bold'
									: 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
							}`}
						>
							<span>{cat}</span>
							{cat.toLowerCase() === value.toLowerCase() && <Check size={12} />}
						</button>
					))}

					{filtered.length === 0 && (!isTyping || !search.trim()) && (
						<div className="px-2.5 py-2 text-[11px] text-slate-400 dark:text-slate-500 text-center italic">
							Nenhuma categoria encontrada
						</div>
					)}
				</div>,
				document.body
			)}
		</div>
	);
}

export default function ImportadorWeb() {
	// Visão do topo: na Empresa o extrato é do CNPJ (regras de lib/pj/regrasImportacao.ts);
	// na Pessoa Física, das contas pessoais. O motor de leitura é o mesmo.
	const { visao = "PF", temEmpresa = false } = useOutletContext<any>() || {};
	const ehEmpresa = temEmpresa && visao === "PJ";
	const {
		file,
		preview,
		loading,
		progress,
		cartoes,
		contatos,
		metas,
		contas,
		dividasAtivas,
		lancamentosDivisao,
		grupos,
		globalConta,
		saldoExtrato,
		ajustarSaldoAoSalvar,
		setAjustarSaldoAoSalvar,
		globalCartao,
		dragActive,
		isAddContatoOpen,
		tipoDocumento,
		confiancaIA,
		resumoIA,
		dadosExtraidos,
		precisaConfirmacao,
		isDuplicateWarning,
		duplicateExistingDoc,
		categorias,
		assinaturas,
		adicionarCategoria,
		applyGlobalConta,
		applyGlobalCartao,
		setDragActive,
		setIsAddContatoOpen,
		carregarDadosBase,
		processarArquivo,
		updateItem,
		removeItem,
		handleSaveAll,
		confirmarOperacaoEspecial,
		cancelarOperacaoEspecial,
		resetImport
	} = useImportar();

	// Estados locais para edição rápida na confirmação de dívidas/renegociações
	const [editPayload, setEditPayload] = useState<any>(null);

	// Atualizar os dados base ao montar (garante sincronia)
	useEffect(() => {
		carregarDadosBase();
	}, [carregarDadosBase]);

	useEffect(() => {
		if (dadosExtraidos) {
			setEditPayload({ ...dadosExtraidos });
		}
	}, [dadosExtraidos]);

	const handleDrag = (e: any) => {
		e.preventDefault();
		e.stopPropagation();
		if (e.type === "dragenter" || e.type === "dragover") setDragActive(true);
		else if (e.type === "dragleave") setDragActive(false);
	};

	const handleDrop = (e: any) => {
		e.preventDefault();
		e.stopPropagation();
		setDragActive(false);
		
		const droppedFile = e.dataTransfer ? e.dataTransfer.files[0] : e.target.files[0];
		if (!droppedFile) return;
		processarArquivo(droppedFile);
	};

	// Formatação amigável do tipo de documento
	const getTipoDocumentoLabel = (tipo: string | null) => {
		switch (tipo) {
			case "contrato_emprestimo": return "Contrato de Empréstimo";
			case "contrato_financiamento": return "Contrato de Financiamento";
			case "renegociacao_cartao": return "Renegociação de Cartão";
			case "fatura_cartao": return "Fatura de Cartão de Crédito";
			case "extrato_bancario": return "Extrato de Conta Corrente";
			case "comprovante_pagamento": return "Comprovante de Pagamento";
			case "comprovante_transferencia": return "Comprovante de Transferência";
			case "documento_investimento": return "Documento de Investimento";
			default: return "Documento Financeiro";
		}
	};

	return (
		<div className="space-y-6 sm:space-y-8 pb-20 transition-colors duration-250">
			{/* HEADER */}
			<div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 bg-white dark:bg-slate-900 p-5 sm:p-8 rounded-3xl sm:rounded-[40px] shadow-sm border border-gray-100 dark:border-slate-800 transition-colors">
				<div className="space-y-1">
					<div className="flex items-center gap-3">
						<div className="bg-indigo-100 dark:bg-indigo-950 p-2 rounded-xl text-indigo-600 dark:text-indigo-400">
							<Sparkles size={24} />
						</div>
						<h1 className="text-3xl font-black text-[#2D2424] dark:text-slate-100">{ehEmpresa ? "Importar extrato da empresa" : "Importador Inteligente com IA"}</h1>
					</div>
					<p className="text-gray-400 dark:text-slate-400 font-medium text-sm ml-12">
						{ehEmpresa
							? "Extrato da conta do CNPJ: entrada de cliente vira faturamento, Receita Federal vira DAS, prefeitura vira ISS, contador vira contabilidade e Pix para você vira pró-labore (Salário na sua visão pessoal)."
							: "Envie extratos, faturas, contratos de empréstimo ou renegociações para leitura e validação contábil automática."}
					</p>
				</div>
			</div>

			{/* ALERTA DE IDEMPOTÊNCIA (DUPLICIDADE) */}
			{isDuplicateWarning && (
				<div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-2xl flex items-center justify-between gap-3 text-amber-800 dark:text-amber-300 animate-in fade-in">
					<div className="flex items-center gap-3">
						<AlertTriangle size={22} className="text-amber-600 dark:text-amber-400 shrink-0" />
						<div>
							<span className="font-black text-sm">Atenção: Idempotência de Arquivo Detectada</span>
							<p className="text-xs opacity-90">
								Este arquivo já foi importado com sucesso anteriormente{duplicateExistingDoc?.processado_em ? ` em ${new Date(duplicateExistingDoc.processado_em).toLocaleDateString('pt-BR')}` : ''}. O reprocessamento foi permitido para sua conferência.
							</p>
						</div>
					</div>
				</div>
			)}

			{!file ? (
				<div 
					onDragEnter={handleDrag}
					onDragLeave={handleDrag}
					onDragOver={handleDrag}
					onDrop={handleDrop}
					className={`
						relative h-[400px] rounded-3xl sm:rounded-[50px] border-4 border-dashed transition-all flex flex-col items-center justify-center gap-6
						${dragActive ? 'border-indigo-500 bg-indigo-50/50 scale-[0.99]' : 'border-gray-100 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-200 dark:hover:border-indigo-800 hover:bg-indigo-50/20 dark:hover:bg-indigo-950/20'}
					`}
				>
					<input 
						type="file" 
						className="absolute inset-0 opacity-0 cursor-pointer" 
						onChange={(e) => {
							if (e.target.files && e.target.files.length > 0) {
								processarArquivo(e.target.files[0]);
							}
						}}
					/>
					
					<div className="w-24 h-24 bg-indigo-50 dark:bg-indigo-950/30 rounded-full flex items-center justify-center text-indigo-500 dark:text-indigo-400 animate-bounce">
						<FileSearch size={40} />
					</div>
					
					<div className="text-center space-y-2">
						<h3 className="text-xl font-black text-[#2D2424] dark:text-slate-100">Arraste seu documento financeiro aqui</h3>
						<p className="text-gray-400 dark:text-slate-500 font-bold uppercase text-[10px] tracking-widest px-4">
							Extratos bancários, faturas de cartão, contratos de empréstimo e renegociação (PDF, PNG, JPG, CSV, OFX, EXCEL)
						</p>
					</div>

					<button className="px-8 py-3 bg-indigo-500 text-white rounded-2xl font-black text-sm shadow-xl shadow-indigo-100 dark:shadow-none pointer-events-none">
						SELECIONAR ARQUIVO
					</button>
				</div>
			) : (
				<div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
					{/* BARRA SUPERIOR DO ARQUIVO CARREGADO COM CLASSIFICAÇÃO DA IA */}
					<div className="bg-white dark:bg-slate-900 p-6 rounded-[35px] border border-gray-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-colors">
						<div className="flex items-center gap-4">
							<div className="w-12 h-12 bg-indigo-500 text-white rounded-2xl flex items-center justify-center shrink-0">
								<FileCode size={24} />
							</div>
							<div>
								<h4 className="font-black text-[#2D2424] dark:text-slate-100 text-base">{file.name}</h4>
								<div className="flex flex-wrap items-center gap-2 mt-1">
									{tipoDocumento && (
										<span className="bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 font-black text-[11px] px-2.5 py-1 rounded-lg border border-indigo-100 dark:border-indigo-900">
											📋 {getTipoDocumentoLabel(tipoDocumento)}
										</span>
									)}
									{confiancaIA > 0 && (
										<span className={`font-black text-[11px] px-2.5 py-1 rounded-lg border flex items-center gap-1 ${
											confiancaIA >= 0.85 
												? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border-emerald-100 dark:border-emerald-900' 
												: 'bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 border-amber-100 dark:border-amber-900'
										}`}>
											<ShieldCheck size={13} /> {Math.round(confiancaIA * 100)}% de Confiança
										</span>
									)}
									<span className="text-xs font-bold text-gray-400 dark:text-slate-500">
										{loading ? "Processando e validando..." : (resumoIA || `${preview.length} Lançamentos detectados`)}
									</span>
								</div>
							</div>
						</div>
						<button 
							onClick={resetImport}
							className="p-3 hover:bg-gray-50 dark:hover:bg-slate-800 rounded-full text-gray-400 cursor-pointer self-end md:self-auto"
							title="Cancelar importação"
						>
							<X size={20} />
						</button>
					</div>

					{/* SPINNER DE LEITURA */}
					{loading ? (
						<div className="bg-white dark:bg-slate-900 rounded-3xl sm:rounded-[40px] shadow-sm border border-gray-100 dark:border-slate-800 p-10 sm:p-20 flex flex-col items-center justify-center gap-4 transition-colors">
							<div className="relative w-48 h-48 flex items-center justify-center">
								<svg className="w-full h-full transform -rotate-90">
									<circle 
										cx="96" cy="96" r="80" 
										className="stroke-slate-100 dark:stroke-slate-800 fill-none" 
										strokeWidth="12" 
									/>
									<circle 
										cx="96" cy="96" r="80" 
										className="stroke-indigo-600 fill-none transition-all duration-300" 
										strokeWidth="12" 
										strokeDasharray={502.4}
										strokeDashoffset={502.4 - (502.4 * progress) / 100}
										strokeLinecap="round"
									/>
								</svg>
								<div className="absolute flex flex-col items-center">
									<span className="text-4xl font-black text-[#2D2424] dark:text-slate-100">{progress}%</span>
									<span className="text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-widest mt-1">Lendo Dados</span>
								</div>
							</div>
							
							<div className="text-center max-w-sm mt-4 space-y-2">
								<h3 className="text-lg font-black text-[#2D2424] dark:text-slate-100 animate-pulse">Classificando e Validando com IA</h3>
								<p className="text-xs text-gray-400 dark:text-slate-400 font-medium leading-relaxed">
									A IA está extraindo as informações e aplicando as regras de validação do domínio financeiro.
								</p>
							</div>
						</div>
					) : precisaConfirmacao && (tipoDocumento === "contrato_emprestimo" || tipoDocumento === "contrato_financiamento" || tipoDocumento === "renegociacao_cartao") ? (
						/* CARD ESPECIAL DE CONFIRMAÇÃO DE DÍVIDAS / EMPRÉSTIMOS / RENEGOCIAÇÃO */
						<div className="bg-white dark:bg-slate-900 rounded-3xl sm:rounded-[40px] shadow-sm border border-gray-100 dark:border-slate-800 p-6 sm:p-10 transition-colors animate-in fade-in duration-300 space-y-6">
							<div className="flex items-start justify-between border-b border-gray-100 dark:border-slate-800 pb-6">
								<div className="space-y-1">
									<span className="text-xs font-black uppercase text-indigo-600 dark:text-indigo-400 tracking-wider">
										Confirmação de Obrigação Futura
									</span>
									<h2 className="text-2xl font-black text-slate-800 dark:text-slate-100">
										{tipoDocumento === "renegociacao_cartao" ? "Renegociação de Cartão de Crédito" : "Contrato de Empréstimo / Financiamento"}
									</h2>
									<p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl">
										O sistema cadastrará a dívida e o cronograma de parcelas futuras. 
										<strong className="text-emerald-600 dark:text-emerald-400"> Nenhuma transação de saída imediata será criada no saldo da conta</strong>.
									</p>
								</div>
								<div className="bg-purple-50 dark:bg-purple-950/40 p-3 rounded-2xl text-purple-600 dark:text-purple-400">
									<DollarSign size={28} />
								</div>
							</div>

							{editPayload && (
								<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
									<div>
										<label className="text-xs font-black uppercase text-slate-400 dark:text-slate-500">Descrição</label>
										<input 
											type="text" 
											className="w-full mt-1 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold p-3 rounded-xl border border-slate-200 dark:border-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
											value={editPayload.descricao || ""}
											onChange={(e) => setEditPayload({ ...editPayload, descricao: e.target.value })}
										/>
									</div>

									<div>
										<label className="text-xs font-black uppercase text-slate-400 dark:text-slate-500">Instituição</label>
										<input 
											type="text" 
											className="w-full mt-1 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold p-3 rounded-xl border border-slate-200 dark:border-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
											value={editPayload.instituicao || ""}
											onChange={(e) => setEditPayload({ ...editPayload, instituicao: e.target.value })}
										/>
									</div>

									<div>
										<label className="text-xs font-black uppercase text-slate-400 dark:text-slate-500">Valor Original (Financiado)</label>
										<div className="relative mt-1">
											<span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-black text-xs text-slate-400 dark:text-slate-500 select-none">
												R$
											</span>
											<InputMoeda
												className="w-full bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold pl-10 pr-3 py-3 rounded-xl border border-slate-200 dark:border-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
												value={editPayload.valor_original || 0}
												onChange={(v) => setEditPayload({ ...editPayload, valor_original: parseFloat(v) || 0 })}
											/>
										</div>
										{editPayload.valor_original > 0 && (
											<span className="text-[10px] font-bold text-slate-400 mt-1 block">
												{Number(editPayload.valor_original).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
											</span>
										)}
									</div>

									<div>
										<label className="text-xs font-black uppercase text-slate-400 dark:text-slate-500">Valor Total com Juros / CET</label>
										<div className="relative mt-1">
											<span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-black text-xs text-slate-400 dark:text-slate-500 select-none">
												R$
											</span>
											<InputMoeda
												className="w-full bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold pl-10 pr-3 py-3 rounded-xl border border-slate-200 dark:border-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
												value={editPayload.valor_total_com_juros || editPayload.valor_original || 0}
												onChange={(v) => setEditPayload({ ...editPayload, valor_total_com_juros: parseFloat(v) || 0 })}
											/>
										</div>
										{(editPayload.valor_total_com_juros || editPayload.valor_original) > 0 && (
											<span className="text-[10px] font-bold text-slate-400 mt-1 block">
												{Number(editPayload.valor_total_com_juros || editPayload.valor_original).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
											</span>
										)}
									</div>

									<div>
										<label className="text-xs font-black uppercase text-slate-400 dark:text-slate-500">Quantidade de Parcelas</label>
										<input 
											type="number" 
											className="w-full mt-1 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold p-3 rounded-xl border border-slate-200 dark:border-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
											value={editPayload.quantidade_parcelas || 1}
											onChange={(e) => {
												const qtd = parseInt(e.target.value) || 1;
												setEditPayload({ ...editPayload, quantidade_parcelas: qtd });
											}}
										/>
									</div>

									<div>
										<label className="text-xs font-black uppercase text-slate-400 dark:text-slate-500">Valor da Parcela</label>
										<div className="relative mt-1">
											<span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-black text-xs text-slate-400 dark:text-slate-500 select-none">
												R$
											</span>
											<InputMoeda
												className="w-full bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold pl-10 pr-3 py-3 rounded-xl border border-slate-200 dark:border-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
												value={editPayload.valor_parcela || 0}
												onChange={(v) => setEditPayload({ ...editPayload, valor_parcela: parseFloat(v) || 0 })}
											/>
										</div>
										{editPayload.valor_parcela > 0 && (
											<span className="text-[10px] font-bold text-slate-400 mt-1 block">
												{Number(editPayload.valor_parcela).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
											</span>
										)}
									</div>

									<div>
										<label className="text-xs font-black uppercase text-slate-400 dark:text-slate-500">Primeiro Vencimento</label>
										<input 
											type="date" 
											className="w-full mt-1 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold p-3 rounded-xl border border-slate-200 dark:border-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 text-sm cursor-pointer"
											value={editPayload.data_primeira_parcela || editPayload.data_contratacao || ""}
											onChange={(e) => setEditPayload({ ...editPayload, data_primeira_parcela: e.target.value })}
										/>
									</div>

									{/* Se for renegociação de cartão, seleciona cartão ou fatura de origem */}
									{tipoDocumento === "renegociacao_cartao" && cartoes.length > 0 && (
										<div>
											<label className="text-xs font-black uppercase text-slate-400 dark:text-slate-500">Cartão de Origem (Opcional)</label>
											<select 
												value={globalCartao || ""}
												onChange={(e) => applyGlobalCartao(e.target.value)}
												className="w-full mt-1 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-bold p-3 rounded-xl border border-slate-200 dark:border-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 text-sm cursor-pointer"
											>
												<option value="">Selecione o Cartão Renegociado</option>
												{cartoes.map(c => <option key={c.id} value={c.id}>💳 {c.nome}</option>)}
											</select>
										</div>
									)}
								</div>
							)}

							{/* CRONOGRAMA DE PARCELAS DETECTADO COM CORES DISTINTAS PARA PAGAS E PENDENTES */}
							{editPayload?.parcelas && editPayload.parcelas.length > 0 && (() => {
								const hojeStr = hojeISO();
								const totalPagas = editPayload.parcelas.filter((p: any) => p.status === "paga" || (!p.status && p.data_vencimento < hojeStr)).length;
								const totalPendentes = editPayload.parcelas.length - totalPagas;

								return (
									<div className="space-y-3 pt-4 border-t border-gray-100 dark:border-slate-800">
										<div className="flex flex-wrap items-center justify-between gap-3">
											<div>
												<h4 className="text-xs font-black uppercase tracking-wider text-slate-400">
													Cronograma de Parcelas ({editPayload.parcelas.length} parcelas)
												</h4>
												<p className="text-[11px] text-slate-400 mt-0.5">
													Clique em qualquer parcela para alternar entre Paga e Pendente.
												</p>
											</div>

											{/* LEGENDA E CONTADORES */}
											<div className="flex items-center gap-3 text-xs font-bold">
												<span className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800/60">
													<span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span>
													{totalPagas} Pagas (Anteriores)
												</span>
												<span className="flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 px-2.5 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800/60">
													<span className="w-2.5 h-2.5 rounded-full bg-indigo-500 inline-block"></span>
													{totalPendentes} Pendentes (Futuras)
												</span>
											</div>
										</div>

										<div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 p-2.5 bg-slate-50 dark:bg-slate-800/40 rounded-2xl">
											{editPayload.parcelas.map((p: any, idx: number) => {
												const isPaga = p.status === "paga" || (!p.status && p.data_vencimento < hojeStr);

												return (
													<div 
														key={idx} 
														onClick={() => {
															const updatedParcelas = editPayload.parcelas.map((item: any, i: number) => {
																if (i === idx) {
																	const newStatus = isPaga ? "pendente" : "paga";
																	return { ...item, status: newStatus };
																}
																return item;
															});
															setEditPayload({ ...editPayload, parcelas: updatedParcelas });
														}}
														className={`p-3 rounded-2xl border transition-all cursor-pointer text-center select-none ${
															isPaga 
																? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-700/60 shadow-sm shadow-emerald-500/10 hover:border-emerald-400' 
																: 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:border-indigo-300 dark:hover:border-indigo-600'
														}`}
														title="Clique para alternar entre Paga e Pendente"
													>
														<div className="flex items-center justify-between gap-1 mb-1">
															<span className="text-[10px] font-black uppercase text-slate-400 dark:text-slate-500">
																#{p.numero_parcela}
															</span>
															<span className={`text-[9px] font-black px-1.5 py-0.5 rounded-md ${
																isPaga 
																	? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300' 
																	: 'bg-slate-100 dark:bg-slate-700/60 text-slate-500 dark:text-slate-400'
															}`}>
																{isPaga ? "✓ Paga" : "⏳ Pendente"}
															</span>
														</div>
														<span className={`block font-black text-xs ${isPaga ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-800 dark:text-slate-100'}`}>
															R$ {Number(p.valor).toFixed(2)}
														</span>
														<span className="block text-[10px] font-bold text-slate-400 mt-0.5">
															{p.data_vencimento}
														</span>
													</div>
												);
											})}
										</div>
									</div>
								);
							})()}

							{/* BOTÕES DE CONFIRMAÇÃO */}
							<div className="flex flex-wrap items-center justify-end gap-3 pt-6 border-t border-gray-100 dark:border-slate-800">
								<button 
									onClick={cancelarOperacaoEspecial}
									className="px-6 py-3 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 rounded-xl font-black text-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
								>
									CANCELAR
								</button>
								<button 
									onClick={() => confirmarOperacaoEspecial(editPayload)}
									className="px-8 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-black text-sm shadow-lg shadow-indigo-600/20 transition-all cursor-pointer flex items-center gap-2"
								>
									<CheckCircle2 size={18} /> CONFIRMAR E CADASTRAR OBRIGAÇÃO
								</button>
							</div>
						</div>
					) : (
						/* TABELA REGULAR DE TRANSAÇÕES AUDITADAS (EXTRATO / FATURA) */
						<div className="bg-white dark:bg-slate-900 rounded-3xl sm:rounded-[40px] shadow-sm border border-gray-100 dark:border-slate-800 transition-colors animate-in fade-in duration-300">
							{/* BARRA DE CONFIGURAÇÃO DE CONTA DO DOCUMENTO */}
							<div className="p-4 sm:p-6 border-b border-gray-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
								<div className="flex flex-wrap items-center gap-4 flex-1">
									<div className="flex items-center gap-2">
										<Building size={18} className="text-indigo-600 dark:text-indigo-400" />
										<span className="text-xs font-black uppercase text-slate-700 dark:text-slate-200 tracking-wider">Conta do Documento:</span>
									</div>
									<select 
										value={globalConta || ""}
										onChange={(e) => applyGlobalConta(e.target.value)}
										className={`bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border rounded-xl px-3 py-2 text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500 shadow-sm ${
											!globalConta && tipoDocumento === "extrato_bancario" ? "border-rose-400 ring-2 ring-rose-300 dark:ring-rose-800" : "border-slate-200 dark:border-slate-700"
										}`}
									>
										<option value="">Selecione a Conta Bancária</option>
										{/* Só as contas da visão escolhida no topo (a já escolhida sempre aparece) */}
										{contas
											.filter((c) => !temEmpresa || c.id === globalConta || Boolean(c.empresa_id) === ehEmpresa)
											.map(c => (
											<option key={c.id} value={c.id}>{c.empresa_id ? "🏢" : "🏦"} {c.nome} ({c.tipo_conta || 'Corrente'})</option>
										))}
									</select>

									{!globalConta && tipoDocumento === "extrato_bancario" && (
										<span className="text-xs font-bold text-rose-600 dark:text-rose-400">Escolha de qual conta é este extrato</span>
									)}
									{saldoExtrato && globalConta && (
										<label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer" title="O app passa a mostrar o mesmo saldo que o banco mostra no fim do extrato (o que você lançar depois dessa data continua contando)">
											<input
												type="checkbox"
												checked={ajustarSaldoAoSalvar}
												onChange={(e) => setAjustarSaldoAoSalvar(e.target.checked)}
												className="accent-indigo-600"
											/>
											Deixar o saldo igual ao do extrato:{" "}
											<span className="text-slate-800 dark:text-slate-100">
												{saldoExtrato.saldo.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} em {saldoExtrato.data.split("-").reverse().join("/")}
											</span>
										</label>
									)}
									{cartoes.length > 0 && tipoDocumento !== "extrato_bancario" && (
										<div className="flex items-center gap-2">
											<CreditCard size={18} className="text-purple-600 dark:text-purple-400" />
											<span className="text-xs font-black uppercase text-slate-700 dark:text-slate-200 tracking-wider">Cartão (se fatura):</span>
											<select 
												value={globalCartao || ""}
												onChange={(e) => applyGlobalCartao(e.target.value)}
												className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-purple-500 shadow-sm"
											>
												<option value="">Nenhum (Extrato Bancário / Débito)</option>
												{cartoes.map(c => (
													<option key={c.id} value={c.id}>💳 {c.nome}</option>
												))}
											</select>
										</div>
									)}
								</div>

								<button 
									onClick={handleSaveAll}
									className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-black text-sm flex items-center gap-2 transition-all shadow-lg shadow-emerald-600/20 cursor-pointer whitespace-nowrap"
								>
									<Save size={18} /> SALVAR IMPORTAÇÃO ({preview.filter(i => !i.ignorar).length})
								</button>
							</div>

							<div className="overflow-x-auto">
								<table className="w-full text-left">
									<thead className="bg-slate-50 dark:bg-slate-950">
										<tr className="text-[10px] font-black text-gray-400 dark:text-slate-500 uppercase">
											<th className="px-2 py-2.5 w-24">Tipo</th>
											<th className="px-2 py-2.5 w-28">Data</th>
											<th className="px-2 py-2.5 min-w-[170px]">Descrição</th>
											<th className="px-2 py-2.5 w-28">Valor (R$)</th>
											<th className="px-2 py-2.5 min-w-[135px]">Categoria / Destino</th>
											<th className="px-2 py-2.5 min-w-[125px]">Conta / Cartão</th>
											<th className="px-2 py-2.5 min-w-[175px]">Terceiros / Divisão</th>
											<th className="px-2 py-2.5 text-center w-10">Ação</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-gray-100 dark:divide-slate-800">
										{preview.map((item) => {
											if (item.ignorar) {
												const isTransfPropria = item.ignoredReason?.toLowerCase().includes("transferência") || item.tipo_transacao === "Transferencia";
												const isRepetido = item.ignoredReason?.startsWith("⚠️") || item.ignoredReason?.toLowerCase().includes("já lançado") || item.ignoredReason?.toLowerCase().includes("duplicad");

												return (
													<tr key={item.id} className={`transition-colors ${
														isRepetido 
															? 'bg-amber-50/50 dark:bg-amber-950/20 border-l-4 border-amber-500' 
															: isTransfPropria 
																? 'bg-indigo-50/40 dark:bg-indigo-950/20' 
																: 'bg-slate-50/50 dark:bg-slate-900/20 opacity-70'
													}`}>
														<td className="p-3" colSpan={6}>
															<div className="flex items-center justify-between gap-4">
																<div className="flex items-center gap-3">
																	<div className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
																		isRepetido
																			? 'bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-300 dark:border-amber-800'
																			: isTransfPropria 
																				? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800' 
																				: 'bg-green-100 dark:bg-green-950/40 text-green-600 dark:text-green-400'
																	}`}>
																		{isRepetido ? <AlertTriangle size={16} /> : isTransfPropria ? <ArrowRightLeft size={16} /> : <CheckCircle2 size={16} />}
																	</div>
																	<div>
																		<div className="flex items-center gap-2 flex-wrap">
																			<span className="font-bold text-sm text-slate-800 dark:text-slate-200 line-through decoration-slate-400 break-words whitespace-normal">{item.descricao}</span>
																			<span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-black uppercase tracking-wide ${
																				isRepetido
																					? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-300/60 dark:border-amber-700/50'
																					: isTransfPropria 
																						? 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-700/50' 
																						: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
																			}`}>
																				{isRepetido ? <AlertTriangle size={12} /> : isTransfPropria ? <ArrowRightLeft size={12} /> : "✅"} {item.ignoredReason}
																			</span>
																		</div>
																		<div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
																			<span>{item.data}</span>
																			<span>•</span>
																			<span className="font-bold text-slate-700 dark:text-slate-300">
																				R$ {item.valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
																			</span>
																			{isTransfPropria && (
																				<>
																					<span>•</span>
																					<span className="text-indigo-600 dark:text-indigo-400 font-medium italic">Mudança de conta (sem impacto no patrimônio líquido)</span>
																				</>
																			)}
																			{isRepetido && (
																				<>
																					<span>•</span>
																					<span className="text-amber-600 dark:text-amber-400 font-bold italic">Item já cadastrado no banco de dados (protegido contra duplicação)</span>
																				</>
																			)}
																		</div>
																	</div>
																</div>
																<div className="flex items-center gap-2 pr-2 shrink-0">
																	<button
																		type="button"
																		onClick={() => {
																			updateItem(item.id, "ignorar", false);
																			updateItem(item.id, "manualOverride", true);
																		}}
																		className={`px-2.5 py-1 rounded-lg border text-xs font-bold transition-colors cursor-pointer ${
																			isRepetido
																				? 'border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/50'
																				: 'border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50'
																		}`}
																		title={isRepetido ? "Restaurar mesmo já existindo no sistema" : "Restaurar e incluir lançamento no extrato"}
																	>
																		{isRepetido ? "Restaurar mesmo assim" : "Restaurar no Extrato"}
																	</button>
																</div>
															</div>
														</td>
														<td className="p-3 text-center">
															<button onClick={() => removeItem(item.id)} className="p-2 text-slate-300 hover:text-rose-500 rounded-xl transition-colors cursor-pointer" title="Remover da lista">
																<X size={18} />
															</button>
														</td>
													</tr>
												);
											}

											return (
												<tr key={item.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 transition-colors">
													{/* TIPO */}
													<td className="p-3">
														<div className="flex items-center gap-2">
															<button 
																onClick={() => {
																	const types: ('Gasto' | 'Entrada' | 'Meta' | 'Resgate' | 'Fatura' | 'PagamentoFatura' | 'Transferencia')[] = ['Gasto', 'Entrada', 'Meta', 'Resgate', 'Fatura', 'PagamentoFatura', 'Transferencia'];
																	let currIndex = types.indexOf(item.tipo_transacao as any);
																	if (currIndex === -1) currIndex = 0;
																	const nextType = types[(currIndex + 1) % types.length];
																	updateItem(item.id, "tipo_transacao", nextType);
																	if (nextType === "Fatura") {
																		updateItem(item.id, "metodo_pagamento", "Crédito");
																		if (!item.cartao_id && cartoes.length > 0) updateItem(item.id, "cartao_id", cartoes[0].id);
																	} else if (nextType === "Gasto" || nextType === "Entrada" || nextType === "Resgate" || nextType === "Meta" || nextType === "Transferencia") {
																		updateItem(item.id, "metodo_pagamento", "Débito");
																		updateItem(item.id, "cartao_id", "");
																		if (!item.conta_id && contas.length > 0) updateItem(item.id, "conta_id", contas[0].id);
																		if (nextType === "Transferencia") {
																			updateItem(item.id, "categoria", "Transferência Interna");
																			if (!item.sentido) updateItem(item.id, "sentido", "SAIDA");
																		}
																	}
																}}
																className={`p-2 rounded-xl flex items-center gap-1 font-bold text-xs transition-colors cursor-pointer ${
																	item.tipo_transacao === "Gasto" 
																		? 'bg-rose-100 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400' 
																		: item.tipo_transacao === "Entrada" 
																			? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400' 
																			: item.tipo_transacao === "Meta" 
																				? 'bg-pink-100 dark:bg-pink-950/40 text-pink-600 dark:text-pink-400' 
																				: item.tipo_transacao === "Resgate" 
																					? 'bg-cyan-100 dark:bg-cyan-950/40 text-cyan-600 dark:text-cyan-400' 
																					: item.tipo_transacao === "Transferencia" 
																						? 'bg-indigo-100 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400' 
																						: item.tipo_transacao === "PagamentoFatura" 
																							? 'bg-violet-100 dark:bg-violet-950/40 text-violet-600 dark:text-violet-400' 
																							: 'bg-purple-100 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400'
																}`}
															>
																{item.tipo_transacao === "Gasto" ? (
																	<ArrowDownRight size={14}/>
																) : item.tipo_transacao === "Entrada" || item.tipo_transacao === "Resgate" ? (
																	<ArrowUpRight size={14}/>
																) : item.tipo_transacao === "Meta" ? (
																	<CheckCircle2 size={14}/>
																) : item.tipo_transacao === "Transferencia" ? (
																	<ArrowRightLeft size={14}/>
																) : (
																	<CreditCard size={14}/>
																)}
																{item.tipo_transacao === "PagamentoFatura" 
																	? "Pgto Fatura" 
																	: item.tipo_transacao === "Fatura" 
																		? "Fatura" 
																		: item.tipo_transacao === "Transferencia" 
																			? "Transferência" 
																			: item.tipo_transacao === "Meta"
																				? "Aplicação / Meta"
																				: item.tipo_transacao === "Resgate"
																					? "Resgate RDB"
																					: item.tipo_transacao}
															</button>
														</div>
													</td>

													{/* DATA */}
													<td className="px-2 py-2.5">
														<input 
															type="date" 
															className="bg-transparent border-none outline-none font-bold text-xs text-slate-700 dark:text-slate-200 p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 focus:bg-slate-100 dark:focus:bg-slate-800 transition-colors w-[112px]"
															value={item.data}
															onChange={(e) => updateItem(item.id, "data", e.target.value)}
														/>
													</td>

													{/* DESCRIÇÃO */}
													<td className="px-2 py-2.5">
														<div className="flex flex-col gap-1 max-w-[260px]">
															<textarea 
																rows={1}
																className="w-full bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 rounded-xl p-2 font-bold text-xs text-slate-800 dark:text-slate-100 outline-none focus:border-indigo-500 break-words whitespace-normal resize-none overflow-hidden"
																value={item.descricao}
																onChange={(e) => {
																	updateItem(item.id, "descricao", e.target.value);
																	e.target.style.height = "auto";
																	e.target.style.height = `${e.target.scrollHeight}px`;
																}}
																onFocus={(e) => {
																	e.target.style.height = "auto";
																	e.target.style.height = `${e.target.scrollHeight}px`;
																}}
															/>
															{item.total_parcelas > 1 && (
																<span className="text-[10px] font-black text-purple-600 dark:text-purple-400 bg-purple-50 dark:bg-purple-950/40 px-2 py-0.5 rounded-md border border-purple-200 dark:border-purple-800/50 inline-flex items-center gap-1 w-fit">
																	💳 Parcela {item.parcela_atual || 1}/{item.total_parcelas} (gerará ciclo completo)
																</span>
															)}
															{item.tipo_transacao === "Fatura" && item.tipo === "ESTORNO" && (
																<span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
																	↩ Estorno (abate a fatura)
																</span>
															)}
															{item.nome_terceiro && (
																<span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
																	Favorecido: {item.nome_terceiro}
																</span>
															)}
														</div>
													</td>

													{/* VALOR */}
													<td className="px-2 py-2.5">
														<CurrencyTableInput 
															value={item.valor}
															onChange={(val) => updateItem(item.id, "valor", val)}
															badgeColorClass={
																item.tipo_transacao === 'Entrada' 
																	? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300' 
																	: item.tipo_transacao === 'Meta' 
																		? 'bg-pink-100 dark:bg-pink-950/60 text-pink-700 dark:text-pink-300' 
																		: (item.tipo_transacao === 'PagamentoFatura' || item.tipo_transacao === 'Fatura')
																			? 'bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300'
																			: item.tipo_transacao === 'Transferencia'
																				? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
																				: 'bg-slate-200 dark:bg-slate-700/80 text-slate-700 dark:text-slate-300'
															}
															textColorClass={
																item.tipo_transacao === 'Entrada' 
																	? 'text-emerald-600 dark:text-emerald-400' 
																	: item.tipo_transacao === 'Meta' 
																		? 'text-pink-600 dark:text-pink-400' 
																		: (item.tipo_transacao === 'PagamentoFatura' || item.tipo_transacao === 'Fatura')
																			? 'text-purple-600 dark:text-purple-400'
																			: item.tipo_transacao === 'Transferencia'
																				? 'text-indigo-600 dark:text-indigo-400'
																				: 'text-slate-800 dark:text-slate-100'
															}
														/>
													</td>

													{/* CATEGORIA / DESTINO */}
													<td className="px-2 py-2.5 min-w-[135px]">
														{item.tipo_transacao === "Transferencia" ? (
															<div className="flex flex-col gap-1.5">
																<button
																	type="button"
																	onClick={() => updateItem(item.id, "sentido", item.sentido === "ENTRADA" ? "SAIDA" : "ENTRADA")}
																	title="Clique para inverter"
																	className={`w-full flex items-center justify-center gap-1 text-[11px] font-black p-1.5 rounded-lg border cursor-pointer ${
																		item.sentido === "ENTRADA"
																			? "bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800"
																			: "bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800"
																	}`}
																>
																	{item.sentido === "ENTRADA" ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
																	{item.sentido === "ENTRADA" ? "Entrou nesta conta" : "Saiu desta conta"}
																</button>
																<select
																	className="w-full bg-indigo-50 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-900/30 outline-none font-bold text-xs text-indigo-700 dark:text-indigo-300 p-1.5 rounded-lg cursor-pointer"
																	value={item.moeda_destino ? `moeda:${item.moeda_destino}` : item.conta_destino_id || ""}
																	onChange={(e) => {
																		const v = e.target.value;
																		if (v.startsWith("moeda:")) {
																			updateItem(item.id, "moeda_destino", v.slice(6));
																			updateItem(item.id, "conta_destino_id", "");
																		} else {
																			updateItem(item.id, "moeda_destino", "");
																			updateItem(item.id, "valor_destino", undefined);
																			updateItem(item.id, "conta_destino_id", v);
																		}
																	}}
																	title={item.sentido === "ENTRADA" ? "De qual conta sua veio?" : "Para qual conta sua foi?"}
																>
																	<option value="" className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">{item.sentido === "ENTRADA" ? "Veio de: conta fora do app" : "Foi para: conta fora do app"}</option>
																	{contas
																		.filter((c) => c.id !== (item.conta_id || globalConta))
																		.map((c) => (
																			<option key={c.id} value={c.id} className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">
																				{item.sentido === "ENTRADA" ? "Veio de: " : "Foi para: "}🏦 {c.nome}
																			</option>
																		))}
																	<optgroup label="Conversão de moeda nesta mesma conta" className="bg-white text-slate-500 dark:bg-slate-900 dark:text-slate-400">
																		{MOEDAS.filter((m) => m.codigo !== (contas.find((c) => c.id === (item.conta_id || globalConta))?.moeda || "BRL")).map((m) => (
																			<option key={m.codigo} value={`moeda:${m.codigo}`} className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">
																				{item.sentido === "ENTRADA" ? `Veio do saldo em ${m.codigo}` : `Virou ${m.codigo} (mesma conta)`}
																			</option>
																		))}
																	</optgroup>
																</select>
																{item.moeda_destino && (
																	<label className="flex items-center gap-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
																		{item.sentido === "ENTRADA" ? "Saiu" : "Virou"}
																		<input
																			type="number"
																			step="0.01"
																			min="0"
																			placeholder="pela cotação"
																			className="w-20 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-1.5 py-1 text-xs font-bold text-slate-800 dark:text-slate-100 outline-none"
																			value={item.valor_destino ?? ""}
																			onChange={(e) => updateItem(item.id, "valor_destino", e.target.value ? Number(e.target.value) : undefined)}
																		/>
																		{item.moeda_destino}
																	</label>
																)}
															</div>
														) : item.tipo_transacao === "Meta" ? (
															<select 
																className="w-full bg-pink-50 dark:bg-pink-950/20 border border-pink-100 dark:border-pink-900/30 outline-none font-bold text-xs text-pink-700 dark:text-pink-400 p-2 rounded-lg cursor-pointer animate-in fade-in duration-200"
																value={item.meta_id || ""}
																onChange={(e) => updateItem(item.id, "meta_id", e.target.value)}
															>
																<option value="" className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">🐷 Caixinha do banco</option>
																{metas.map(m => <option key={m.id} value={m.id} className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">🎯 Meta: {m.titulo}</option>)}
															</select>
														) : item.tipo_transacao === "PagamentoFatura" ? (
															<span className="text-xs font-bold text-slate-500 dark:text-slate-400" title="Pagar a fatura não é um gasto novo: os gastos são as compras dentro dela">
																Pagamento de fatura
															</span>
														) : (
															<div className="flex flex-col gap-1">
																<CategoryCreatableSelect 
																	value={item.categoria}
																	onChange={(val) => updateItem(item.id, "categoria", val)}
																	availableCategories={categorias || CATEGORIAS_PADRAO}
																	onAddCategory={(newCat) => adicionarCategoria(newCat)}
																/>
																{item.tipo_transacao === "Gasto" && item.divida_id !== undefined && (
																	<select
																		className="w-full bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 outline-none font-bold text-[11px] text-amber-800 dark:text-amber-300 p-1.5 rounded-lg cursor-pointer"
																		value={item.divida_id || ""}
																		onChange={(e) => updateItem(item.id, "divida_id", e.target.value)}
																		title="Registra este débito como parcela paga desta dívida (com a data e o valor desta linha)"
																	>
																		<option value="" className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">Não é parcela de dívida</option>
																		{dividasAtivas
																			.filter((d: any) => d.tipo !== "renegociacao_cartao")
																			.map((d: any) => (
																				<option key={d.id} value={d.id} className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">
																					Parcela de: {d.descricao}{d.instituicao ? ` (${d.instituicao})` : ""}
																				</option>
																			))}
																	</select>
																)}
																{chaveCategoria(item.categoria) === "assinatura" && (item.tipo_transacao === "Gasto" || item.tipo_transacao === "Fatura" || item.tipo_transacao === "Entrada") && (
																	<select
																		className={`w-full border outline-none font-bold text-[11px] p-1.5 rounded-lg cursor-pointer ${item.assinatura_id ? "bg-violet-50 dark:bg-violet-950/30 border-violet-200 dark:border-violet-900/50 text-violet-800 dark:text-violet-300" : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500"}`}
																		value={item.assinatura_id || ""}
																		onChange={(e) => updateItem(item.id, "assinatura_id", e.target.value || undefined)}
																		title="Marca o mês da assinatura como pago com esta linha e ensina o nome que vem no banco"
																	>
																		<option value="" className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">Qual assinatura? (nenhuma)</option>
																		{assinaturas
																			.filter((a) => (item.tipo_transacao === "Entrada" ? a.tipo === "RECEBER" : a.tipo !== "RECEBER"))
																			.map((a) => (
																				<option key={a.id} value={a.id} className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">
																					🔁 {a.nome}{a.pessoa_nome ? ` · ${a.pessoa_nome}` : ""} ({Number(a.valor).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })})
																				</option>
																			))}
																	</select>
																)}
																{item.tipo_transacao === "Entrada" && item.tipo === "ESTORNO" && (
																	<span className="text-[10px] font-bold text-amber-700 dark:text-amber-300" title="Dinheiro devolvido: entra na conta e abate os gastos desta categoria; não conta como receita">
																		↩ Devolução (abate gastos, não é receita)
																	</span>
																)}
															</div>
														)}
													</td>

													{/* CONTA / CARTÃO */}
													<td className="px-2 py-2.5 min-w-[125px]">
														{item.tipo_transacao === "PagamentoFatura" ? (
															<div className="flex flex-col gap-1">
																<div className="flex items-center justify-between">
																	<span className="text-[10px] font-black text-violet-600 dark:text-violet-400 uppercase tracking-tight flex items-center gap-1">
																		<CreditCard size={12} /> Cartão Quitado
																	</span>
																	<span className="text-[9px] font-bold text-slate-400 dark:text-slate-500">
																		Débito em Conta
																	</span>
																</div>
																<select
																	className="w-full bg-violet-50 dark:bg-violet-950/30 text-violet-700 dark:text-violet-300 outline-none font-bold text-xs p-1.5 rounded-lg border border-violet-200 dark:border-violet-800 cursor-pointer"
																	value={item.cartao_id || ""}
																	onChange={(e) => {
																		updateItem(item.id, "cartao_id", e.target.value);
																	}}
																>
																	<option value="">Selecione Cartão (Opcional)</option>
																	{cartoes.map(c => <option key={c.id} value={c.id}>💳 {c.nome}</option>)}
																</select>
															</div>
														) : item.tipo_transacao !== "Transferencia" && (item.tipo_transacao === "Fatura" || item.metodo_pagamento === "Crédito" || (tipoDocumento === "fatura_cartao" && item.cartao_id)) ? (
															<div className="flex flex-col gap-1">
																<div className="flex items-center justify-between">
																	<span className="text-[10px] font-black text-purple-600 dark:text-purple-400 uppercase tracking-tight flex items-center gap-1">
																		<CreditCard size={12} /> Cartão
																	</span>
																	<button 
																		type="button" 
																		onClick={() => {
																			updateItem(item.id, "tipo_transacao", "Gasto");
																			updateItem(item.id, "metodo_pagamento", "Débito");
																			updateItem(item.id, "cartao_id", "");
																			if (contas.length > 0) updateItem(item.id, "conta_id", contas[0].id);
																		}}
																		className="text-[9px] text-slate-400 hover:text-indigo-500 font-bold cursor-pointer underline"
																		title="Mudar para Conta Bancária"
																	>
																		p/ Conta
																	</button>
																</div>
																<select
																	className="w-full bg-purple-50 dark:bg-purple-950/30 text-purple-700 dark:text-purple-300 outline-none font-bold text-xs p-1.5 rounded-lg border border-purple-200 dark:border-purple-800 cursor-pointer"
																	value={item.cartao_id || ""}
																	onChange={(e) => {
																		updateItem(item.id, "cartao_id", e.target.value);
																		if (e.target.value) {
																			updateItem(item.id, "metodo_pagamento", "Crédito");
																			updateItem(item.id, "conta_id", "");
																		}
																	}}
																>
																	<option value="">Selecionar Cartão</option>
																	{cartoes.map(c => <option key={c.id} value={c.id}>💳 {c.nome}</option>)}
																</select>
															</div>
														) : (
															<div className="flex flex-col gap-1">
																<div className="flex items-center justify-between">
																	<span className="text-[10px] font-black text-indigo-600 dark:text-indigo-400 uppercase tracking-tight flex items-center gap-1">
																		<Building size={12} /> Conta
																	</span>
																	{cartoes.length > 0 && item.tipo_transacao !== "Transferencia" && (
																		<button 
																			type="button" 
																			onClick={() => {
																				updateItem(item.id, "metodo_pagamento", "Crédito");
																				updateItem(item.id, "conta_id", "");
																				if (cartoes.length > 0) updateItem(item.id, "cartao_id", cartoes[0].id);
																			}}
																			className="text-[9px] text-slate-400 hover:text-purple-500 font-bold cursor-pointer underline"
																			title="Mudar para Cartão de Crédito"
																		>
																			p/ Cartão
																		</button>
																	)}
																</div>
																<select
																	className="w-full bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none font-bold text-xs p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 cursor-pointer"
																	value={item.conta_id || ""}
																	onChange={(e) => {
																		updateItem(item.id, "conta_id", e.target.value);
																		if (e.target.value) {
																			updateItem(item.id, "metodo_pagamento", "Débito");
																			updateItem(item.id, "cartao_id", "");
																		}
																	}}
																>
																	<option value="">Selecione Conta</option>
																	{contas.map(c => <option key={c.id} value={c.id}>🏦 {c.nome}</option>)}
																</select>
															</div>
														)}
													</td>

													{/* TERCEIROS */}
													<td className="px-2 py-2.5 min-w-[175px]">
														{item.tipo_transacao === "PagamentoFatura" ? (
															<div className="text-xs font-bold text-slate-400 dark:text-slate-500 italic text-center">-</div>
														) : (
															<div className="flex flex-col gap-2">
																<div className="flex items-center gap-2">
																	<button 
																		onClick={() => {
																			updateItem(item.id, "terceiro", !item.terceiro);
																			// "Para terceiro" e "já está na divisão" são caminhos diferentes
																			if (!item.terceiro) updateItem(item.id, "divisao_tx_id", undefined);
																		}}
																		className={`px-3 py-2 rounded-lg font-bold text-xs flex items-center gap-2 transition-colors flex-1 cursor-pointer ${item.terceiro ? 'bg-amber-100 dark:bg-amber-950/20 text-amber-600 dark:text-amber-400' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'}`}
																	>
																		<Users size={14} /> 
																		{item.tipo_transacao === "Entrada" 
																			? (item.terceiro ? "Recebido de Terceiro" : "Pessoal")
																			: (item.terceiro ? "Para Terceiro" : "Meu Gasto")
																		}
																	</button>
																	{item.terceiro && (
																		<button
																			onClick={() => {
																				updateItem(item.id, "terceiro", true);
																				setIsAddContatoOpen(item.id);
																			}}
																			className="p-2 text-slate-400 hover:text-[#D97706] hover:bg-amber-50 dark:hover:bg-amber-950/20 rounded-xl transition-all border border-slate-100 dark:border-slate-800 hover:border-amber-200 cursor-pointer"
																			title="Cadastrar Novo Devedor"
																		>
																			<UserPlus size={14} />
																		</button>
																	)}
																</div>
																
																{item.terceiro && (
																	<select
																		className="w-full bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border border-amber-300 dark:border-amber-700 outline-none font-bold text-xs p-2 rounded-lg focus:ring-2 focus:ring-amber-300 cursor-pointer"
																		value={item.grupo_id ? `GRUPO:${item.grupo_id}` : item.contato_id}
																		onChange={(e) => {
																			const v = e.target.value;
																			if (v === "NOVO_DEVEDOR") {
																				setIsAddContatoOpen(item.id);
																			} else if (v.startsWith("GRUPO:")) {
																				updateItem(item.id, "grupo_id", v.slice(6));
																				updateItem(item.id, "contato_id", "");
																			} else {
																				updateItem(item.id, "grupo_id", undefined);
																				updateItem(item.id, "contato_id", v);
																			}
																		}}
																	>
																		<option value="" className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">
																			{item.tipo_transacao === "Entrada" ? "Selecione quem pagou" : "Quem deve? (pessoa ou grupo)"}
																		</option>
																		{item.tipo_transacao !== "Entrada" && (item.total_parcelas || 1) <= 1 && grupos.length > 0 && (
																			<optgroup label="Dividir igualmente no grupo" className="bg-white text-slate-500 dark:bg-slate-900 dark:text-slate-400">
																				{grupos.map((g) => (
																					<option key={g.id} value={`GRUPO:${g.id}`} className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">
																						Grupo {g.nome} ({g.membros?.length || 0} pessoas)
																					</option>
																				))}
																			</optgroup>
																		)}
																		<optgroup label="Uma pessoa" className="bg-white text-slate-500 dark:bg-slate-900 dark:text-slate-400">
																			{contatos.map((c) => (
																				<option key={c.id} value={c.id} className="bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100">
																					{c.nome}
																				</option>
																			))}
																		</optgroup>
																		<option value="NOVO_DEVEDOR" className="bg-white text-amber-700 dark:bg-slate-900 dark:text-amber-300 font-black">+ Cadastrar Novo Devedor</option>
																	</select>
																)}

																{item.terceiro && item.grupo_id && (() => {
																	const g = grupos.find((x) => x.id === item.grupo_id);
																	if (!g) return null;
																	const n = Math.max(1, g.membros?.length || 1);
																	const parte = Math.floor((item.valor / n) * 100) / 100;
																	const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
																	return (
																		<span className="text-[11px] font-semibold leading-snug text-amber-800 dark:text-amber-200">
																			Dividido em {n}: sua parte {brl(item.valor - parte * (n - 1))} entra como gasto seu e {brl(parte * (n - 1))} ficam a receber no grupo {g.nome}. Dá para ajustar depois no grupo.
																		</span>
																	);
																})()}

																{!item.terceiro && (item.tipo_transacao === "Gasto" || item.tipo_transacao === "Fatura") && lancamentosDivisao.length > 0 && (() => {
																	const dias = (a: string, b: string) => Math.abs(new Date(`${a}T12:00:00`).getTime() - new Date(`${b}T12:00:00`).getTime()) / 86_400_000;
																	const usadasEmOutras = new Set(preview.filter((p) => p.id !== item.id && p.divisao_tx_id).map((p) => p.divisao_tx_id));
																	// Mais parecidas primeiro: valor da compra e data próximos
																	const opcoes = lancamentosDivisao
																		.filter((l) => !usadasEmOutras.has(l.id) && dias(l.data, item.data) <= 60)
																		.map((l) => ({ l, nota: Math.abs(l.valorTotal - item.valor) * 10 + dias(l.data, item.data) }))
																		.sort((a, b) => a.nota - b.nota)
																		.slice(0, 30);
																	const escolhida = lancamentosDivisao.find((l) => l.id === item.divisao_tx_id);
																	if (opcoes.length === 0 && !escolhida) return null;
																	const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
																	const minhaParte = escolhida && !escolhida.jaNoExtrato ? Math.max(0, item.valor - escolhida.valor) : null;
																	return (
																		<div className="flex flex-col gap-1">
																			<select
																				className={`w-full outline-none font-bold text-[11px] p-1.5 rounded-lg cursor-pointer border ${escolhida ? "bg-purple-50 dark:bg-purple-950/30 border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300" : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"}`}
																				value={item.divisao_tx_id || ""}
																				onChange={(e) => updateItem(item.id, "divisao_tx_id", e.target.value || undefined)}
																				title="Se esta compra já foi lançada na Divisão (grupo ou com um amigo), ligue as duas para ela não contar duas vezes"
																			>
																				<option value="">Não está na divisão</option>
																				{[...(escolhida && !opcoes.some((o) => o.l.id === escolhida.id) ? [escolhida] : []), ...opcoes.map((o) => o.l)].map((l) => (
																					<option key={l.id} value={l.id}>
																						{Math.abs(l.valorTotal - item.valor) < 0.01 ? "≈ " : ""}
																						{l.descricao} · {brl(l.valorTotal)} · {new Date(`${l.data}T12:00:00`).toLocaleDateString("pt-BR")}
																						{l.grupo ? ` · ${l.grupo}` : ""}
																					</option>
																				))}
																			</select>
																			{escolhida && (
																				<span className="text-[10px] font-semibold text-purple-700 dark:text-purple-300">
																					{minhaParte === null
																						? "Entra o valor cheio (a divisão foi lançada como “já está na fatura”)."
																						: minhaParte > 0.009
																							? `Entra só a sua parte: ${brl(minhaParte)} (os ${brl(escolhida.valor)} dos outros já estão na divisão).`
																							: "Nada novo entra: a compra inteira já está na divisão."}
																				</span>
																			)}
																		</div>
																	);
																})()}

																{item.terceiro && item.terceiro_pago && item.vinculo_id && (
																	<div className="text-[10px] font-black text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/20 px-2 py-1 rounded-lg text-center border border-emerald-100 dark:border-emerald-900/30 whitespace-nowrap mt-1">
																		✓ Pago (Auto-Conciliado)
																	</div>
																)}
															</div>
														)}
													</td>

													{/* REMOVER */}
													<td className="p-4 text-center">
														<button 
															onClick={() => removeItem(item.id)}
															className="p-2 text-slate-300 hover:bg-rose-50 dark:hover:bg-rose-950/20 hover:text-rose-500 rounded-xl transition-colors cursor-pointer"
														>
															<X size={18} />
														</button>
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						</div>
					)}
				</div>
			)}

			{isAddContatoOpen && (
				<AddContatoWeb 
					onClose={() => setIsAddContatoOpen(null)}
					onSuccess={async (newId) => {
						await carregarDadosBase();
						updateItem(isAddContatoOpen, "contato_id", newId);
						setIsAddContatoOpen(null);
					}}
				/>
			)}
		</div>
	);
}
