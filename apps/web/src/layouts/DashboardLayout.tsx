import { Suspense, useEffect, useState } from "react";
import NotificacoesSino from "../components/NotificacoesSino";
import { Outlet, useNavigate, useLocation, Link } from "react-router-dom";
import {
  LayoutDashboard,
  ArrowUpCircle,
  ArrowDownCircle,
  CreditCard,
  AlertTriangle,
  Target,
  Briefcase,
  Upload,
  LogOut,
  Users,
  Sun,
  Moon,
  ChevronDown,
  ChevronLeft,
  Brain,
  Wallet,
  Menu,
  X,
  Plus,
  ArrowLeftRight,
  Receipt,
  PiggyBank,
  Building2,
  Repeat
} from "lucide-react";
import { supabase } from "../../../../packages/services/supabase";
import { authService } from "../../../../packages/services/auth.service";
import { conviteService } from "../../../../packages/services/convite.service";
import { toast } from "react-hot-toast";
import EditProfileModal from "../components/EditProfileModal";
import { ImportarProvider } from "../contexts/ImportarContext";
import GlobalTransactionModal from "../components/GlobalTransactionModal";
import PageLoader from "../components/PageLoader";
import Copyright from "../components/Copyright";
import DesbloquearContaModal from "../components/DesbloquearContaModal";
import { minhasEmpresas } from "../../../../packages/services/empresa.service";

/** O que a pessoa está vendo: finanças pessoais (PF) ou a empresa (PJ). Só existe PJ com empresa cadastrada. */
export type Visao = "PF" | "PJ";

export default function DashboardLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [userProfile, setUserProfile] = useState<any>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isProfileDropdownOpen, setIsProfileDropdownOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  
  // Menu Flutuante de Nova Movimentação
  const [isNewTxMenuOpen, setIsNewTxMenuOpen] = useState(false);
  const [isGlobalTxModalOpen, setIsGlobalTxModalOpen] = useState(false);

  // Sidebar recolhível.
  // - Telas grandes (≥1024px): aberta ou recolhida, escolha da pessoa (fica salva).
  // - Telas médias (768–1023px): recolhida (só ícones) para não espremer o conteúdo;
  //   o botão abre por cima da página, sem empurrar nada.
  // - Celular: gaveta, sempre com os nomes.
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem("sidebar_recolhida") === "1";
    } catch {
      return false;
    }
  });
  const [telaGrande, setTelaGrande] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches);
  const [sidebarAbertaTablet, setSidebarAbertaTablet] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const aoMudar = () => {
      setTelaGrande(mq.matches);
      setSidebarAbertaTablet(false);
    };
    mq.addEventListener("change", aoMudar);
    return () => mq.removeEventListener("change", aoMudar);
  }, []);
  const sidebarRecolhida = telaGrande ? isSidebarCollapsed : !sidebarAbertaTablet;
  const alternarSidebar = () => {
    if (!telaGrande) return setSidebarAbertaTablet((v) => !v);
    setIsSidebarCollapsed((v) => {
      try {
        localStorage.setItem("sidebar_recolhida", v ? "0" : "1");
      } catch {
        /* sem armazenamento */
      }
      return !v;
    });
  };

  // PF x EMPRESA: escolhido na barra do topo; o menu lateral e a Home seguem a escolha
  const [empresaNome, setEmpresaNome] = useState<string | null>(null);
  const [visao, setVisaoState] = useState<Visao>(() => {
    const daUrl = new URLSearchParams(window.location.search).get("visao")?.toUpperCase();
    if (daUrl === "PJ" || daUrl === "PF") return daUrl;
    try {
      return localStorage.getItem("home_visao") === "PJ" ? "PJ" : "PF";
    } catch {
      return "PF";
    }
  });
  const visaoEfetiva: Visao = empresaNome ? visao : "PF";
  const isPJ = visaoEfetiva === "PJ";

  // Aplica a temática global PF (Esmeralda/Dourado) vs PJ (Azul Executivo/Âmbar) no documento
  useEffect(() => {
    document.documentElement.dataset.visao = isPJ ? "pj" : "pf";
    document.title = isPJ
      ? `Gestão PJ · ${empresaNome || "Empresa"} | Vida Financeira`
      : "Vida Financeira · Pessoal | Tech Finance";
  }, [isPJ, empresaNome]);
  const mudarVisao = (v: Visao) => {
    setVisaoState(v);
    try {
      localStorage.setItem("home_visao", v);
    } catch {
      /* sem armazenamento */
    }
    navigate("/home");
  };
  const recarregarEmpresa = async (usuarioId?: string | null) => {
    if (!usuarioId) return;
    const emps = await minhasEmpresas(usuarioId).catch(() => []);
    setEmpresaNome(emps[0]?.nome || null);
  };

  const [theme, setTheme] = useState(() => {
    if (typeof window !== "undefined") {
      const storedTheme = localStorage.getItem("theme");
      if (storedTheme) return storedTheme;
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return "light";
  });

  useEffect(() => {
    if (theme === "dark") {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
    localStorage.setItem("theme", theme);
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === "light" ? "dark" : "light"));

  // Convite pendente (link /register?convite=...): vincula a conta ao contato de quem convidou
  useEffect(() => {
    conviteService.aceitarPendente().then((res) => {
      if (!res) return;
      if (res.ok) {
        toast.success(res.convidante ? `Conta conectada com ${res.convidante}!` : "Convite aceito!");
      } else if (res.motivo === "email_diferente") {
        toast.error("Este convite foi enviado para outro e-mail.");
      } else if (res.motivo === "ja_vinculado") {
        toast.error("Este convite já foi usado por outra conta.");
      }
    });
  }, []);

  // Convidado (entrou sem cadastro): só acessa a divisão de contas
  const convidado = Boolean(userProfile?.convidado);
  const [modalDesbloqueio, setModalDesbloqueio] = useState<"converter" | "senha" | null>(null);

  useEffect(() => {
    if (convidado && !location.pathname.startsWith("/devedores")) {
      navigate("/devedores", { replace: true });
    }
  }, [convidado, location.pathname, navigate]);

  // Convidado que confirmou o e-mail: falta só criar a senha
  useEffect(() => {
    if (userProfile?.precisaDefinirSenha) setModalDesbloqueio("senha");
  }, [userProfile?.precisaDefinirSenha]);

  const fetchUser = async () => {
    const user = await authService.getCurrentUser();
    setUserProfile(user);
    if (user && !(user as any).convidado) await recarregarEmpresa((user as any).id);
  };

  useEffect(() => {
    const checkUser = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        navigate("/login");
      } else {
        await fetchUser();
      }
      setLoading(false);
    };
    checkUser();
  }, [navigate]);

  const handleLogout = async () => {
    await supabase.auth.signOut();
    navigate("/login");
  };

  // Close mobile menu on route change
  useEffect(() => {
    setIsMobileMenuOpen(false);
    setSidebarAbertaTablet(false);
  }, [location.pathname]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-900 flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
      </div>
    );
  }

  // --- COMPONENTES DA SIDEBAR ---

  const NavItemBase = ({ to, icon: Icon, label, colorClass = "", badge, colapsada: isSidebarCollapsed }: any) => {
    const currentFull = location.pathname + location.search;
    const isActive = to.includes("?")
      ? currentFull === to
      : (location.pathname === to && (!location.search || location.search.includes("tab=pessoal")));
    return (
      <Link
        to={to}
        className={`flex items-center gap-3 px-3 py-2 rounded-xl font-bold transition-all ${
          isActive
            ? isPJ
              ? "bg-gradient-to-r from-blue-600 to-indigo-700 text-white shadow-md shadow-blue-500/20 dark:shadow-none"
              : "bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-md shadow-emerald-500/20 dark:shadow-none"
            : isPJ
              ? "text-slate-300 hover:bg-slate-800/80 hover:text-white"
              : "text-slate-600 dark:text-slate-400 hover:bg-emerald-50/80 dark:hover:bg-emerald-950/30 hover:text-emerald-800 dark:hover:text-emerald-200"
        } ${isSidebarCollapsed ? "justify-center px-0" : ""}`}
        title={isSidebarCollapsed ? (badge ? `${label} (${badge})` : label) : undefined}
      >
        <Icon size={18} className={isActive ? "text-white" : colorClass} />
        {!isSidebarCollapsed && (
          <div className="flex items-center justify-between flex-1 min-w-0">
            <span className="text-sm truncate">{label}</span>
            {badge && (
              <span className={`text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-md ${
                isActive ? "bg-white/20 text-white" : "bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800/60"
              }`}>
                {badge}
              </span>
            )}
          </div>
        )}
      </Link>
    );
  };

  const NavGroupBase = ({ title, children, colapsada: isSidebarCollapsed }: any) => (
    <div className="mb-4">
      {!isSidebarCollapsed ? (
          <h4 className="px-3 text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-1.5">
            {title}
          </h4>
      ) : (
          <div className="h-px bg-slate-200 dark:bg-slate-800 mx-4 mb-3 mt-1.5" />
      )}
      <div className="space-y-0.5">{children}</div>
    </div>
  );

  // Chamada como função (não como <Componente />) para o menu não ser recriado a cada
  // render — senão a rolagem do menu voltava ao topo sempre que algo mudava na tela.
  const renderSidebar = (isSidebarCollapsed: boolean, mobile = false) => {
    const NavItem = (p: any) => <NavItemBase {...p} colapsada={isSidebarCollapsed} />;
    const NavGroup = (p: any) => <NavGroupBase {...p} colapsada={isSidebarCollapsed} />;
    return (
    <div className={`flex flex-col h-full ${isSidebarCollapsed ? "px-2" : "px-3 sm:px-4"} py-5 overflow-hidden`}>
      {/* Brand */}
      <div className={`flex items-center ${isSidebarCollapsed ? 'justify-center' : 'gap-3 px-3'} ${mobile ? 'pr-12' : ''} mb-5 shrink-0 relative`}>
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shadow-md shrink-0 ring-1 ${
            isPJ
              ? "bg-gradient-to-br from-blue-600 via-blue-700 to-amber-500 shadow-blue-900/30 ring-blue-400/30"
              : "bg-gradient-to-br from-emerald-600 via-emerald-500 to-teal-600 shadow-emerald-200/70 dark:shadow-none ring-emerald-400/30"
          }`}
        >
          {isPJ ? <Building2 className="w-5 h-5 text-white" /> : <Wallet className="w-5 h-5 text-white" />}
        </div>
        {!isSidebarCollapsed && (
          <div className="min-w-0">
            <h2 className={`text-base font-black tracking-tight leading-tight whitespace-nowrap truncate ${isPJ ? "text-white" : "text-slate-900 dark:text-white"}`}>
              {isPJ ? (empresaNome || "Gestão PJ") : "Vida Financeira"}
            </h2>
            <p className={`text-[10px] font-bold uppercase tracking-widest leading-tight ${isPJ ? "text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
              {isPJ ? "Empresa · CNPJ" : "Pessoal · PF"}
            </p>
          </div>
        )}
      </div>

      {/* Navegação */}
      <nav className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden -mr-1 pr-1 pb-6 space-y-0.5">
        {convidado ? (
          <>
            <NavGroup title="Convidado">
              <NavItem to="/devedores" icon={Users} label="Divisão de Contas" colorClass="text-purple-500" />
            </NavGroup>
            {!isSidebarCollapsed && (
              <button
                onClick={() => setModalDesbloqueio("converter")}
                className="mt-4 w-full text-left rounded-2xl p-4 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 transition-colors cursor-pointer"
              >
                <p className="text-sm font-black text-indigo-700 dark:text-indigo-300">Desbloquear tudo</p>
                <p className="text-xs text-indigo-600/80 dark:text-indigo-300/80 mt-0.5">Contas, cartões, metas, investimentos e relatórios.</p>
              </button>
            )}
          </>
        ) : (
        visaoEfetiva === "PJ" ? (
        <>
        <NavGroup title="Empresa">
          <NavItem to="/home" icon={LayoutDashboard} label="Painel da empresa" colorClass="text-emerald-500" />
          <NavItem to="/contas" icon={Wallet} label="Contas" />
          <NavItem to="/investimentos" icon={Briefcase} label="Investimentos" colorClass="text-purple-500" />
        </NavGroup>

        <NavGroup title="Ferramentas">
          <NavItem to="/importar" icon={Upload} label="Importar extrato" />
        </NavGroup>
        </>
        ) : (
        <>
        <NavGroup title="Visão Geral">
          <NavItem to="/home" icon={LayoutDashboard} label="Dashboard" />
        </NavGroup>

        <NavGroup title="Movimentações">
          <NavItem to="/entradas" icon={ArrowUpCircle} label="Entradas" colorClass="text-emerald-500" />
          <NavItem to="/gastos" icon={ArrowDownCircle} label="Gastos" colorClass="text-rose-500" />
        </NavGroup>

        <NavGroup title="Dinheiro">
          <NavItem to="/contas" icon={Wallet} label="Contas" />
          <NavItem to="/cartoes" icon={CreditCard} label="Cartões" />
          <NavItem to="/faturas" icon={Receipt} label="Faturas" />
        </NavGroup>

        <NavGroup title="Planejamento">
          <NavItem to="/dividas" icon={AlertTriangle} label="Dívidas" colorClass="text-amber-500" />
          <NavItem to="/devedores" icon={Users} label="Devedores" colorClass="text-purple-500" />
          <NavItem to="/assinaturas" icon={Repeat} label="Assinaturas" colorClass="text-violet-500" />
          <NavItem to="/metas" icon={Target} label="Metas" colorClass="text-blue-500" />
        </NavGroup>

        <NavGroup title="Patrimônio">
          <NavItem to="/investimentos" icon={Briefcase} label="Investimentos" colorClass="text-purple-500" />
          {/* Sem empresa: atalho para cadastrar. Com empresa: troca pela chave no topo */}
          {!empresaNome && userProfile?.acompanha_mei === true && <NavItem to="/empresa" icon={Building2} label="Tenho CNPJ" colorClass="text-indigo-500" />}
        </NavGroup>

        <NavGroup title="Ferramentas">
          <NavItem to="/importar" icon={Upload} label="Importar" />
          <NavItem to="/consultor" icon={Brain} label="Consultor IA" colorClass="text-pink-500" />
        </NavGroup>
        </>
        )
        )}
      </nav>
    </div>
    );
  };

  return (
    <ImportarProvider>
      <div className="flex min-h-screen bg-transparent text-slate-800 dark:text-slate-100 relative overflow-x-hidden">
        
        {/* DESKTOP SIDEBAR */}
        {/* Tela média com o menu aberto por cima: clicar fora fecha */}
        {!telaGrande && sidebarAbertaTablet && (
          <div className="hidden md:block fixed inset-0 z-[35] bg-slate-900/40 backdrop-blur-[2px]" onClick={() => setSidebarAbertaTablet(false)} />
        )}

        <aside
          className={`hidden md:flex flex-col ${sidebarRecolhida ? 'w-20' : 'w-64'} ${!telaGrande && !sidebarRecolhida ? 'shadow-2xl' : ''} border-r flex-shrink-0 z-40 transition-[width,background-color,border-color] duration-300 fixed inset-y-0 left-0 h-dvh ${
            isPJ
              ? "bg-slate-900 border-slate-800 text-slate-100"
              : "bg-white/95 dark:bg-[#0b1410]/95 backdrop-blur-md border-emerald-200/70 dark:border-emerald-950/80"
          }`}
        >
          {renderSidebar(sidebarRecolhida)}
          <button
            onClick={alternarSidebar}
            aria-label={sidebarRecolhida ? "Expandir menu" : "Recolher menu"}
            title={sidebarRecolhida ? "Expandir menu" : "Recolher menu"}
            className={`absolute -right-3 top-[74px] bg-white dark:bg-slate-800 border rounded-full p-1 text-slate-500 shadow-sm cursor-pointer z-50 transition-colors ${
              isPJ
                ? "border-blue-200 dark:border-blue-900 hover:text-blue-600 dark:hover:text-blue-400"
                : "border-emerald-200 dark:border-emerald-900 hover:text-emerald-600 dark:hover:text-emerald-400"
            }`}
          >
            <ChevronLeft size={16} className={`transition-transform duration-300 ${sidebarRecolhida ? 'rotate-180' : ''}`} />
          </button>
        </aside>

        {/* MOBILE OVERLAY & SIDEBAR */}
        {isMobileMenuOpen && (
          <div className="md:hidden fixed inset-0 z-50 flex">
            <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={() => setIsMobileMenuOpen(false)} />
            <div className={`relative flex flex-col w-[85vw] max-w-xs shadow-2xl h-dvh ${isPJ ? "bg-slate-900 text-slate-100" : "bg-white dark:bg-[#0b1410]"}`}>
              <button
                onClick={() => setIsMobileMenuOpen(false)}
                aria-label="Fechar menu"
                className="absolute top-4 right-3 p-2 bg-slate-100 dark:bg-slate-800 rounded-full text-slate-500 z-10 cursor-pointer"
              >
                <X size={20} />
              </button>
              {renderSidebar(false, true)}
            </div>
          </div>
        )}

        {/* MAIN CONTENT AREA */}
        <div className={`flex-1 flex flex-col min-w-0 md:pl-20 ${isSidebarCollapsed ? 'lg:pl-20' : 'lg:pl-64'} w-full transition-[padding] duration-300`}>
          
          {/* TOP HEADER */}
          <header
            className={`sticky top-0 h-16 flex items-center justify-between px-4 sm:px-6 lg:px-8 border-b backdrop-blur-md z-30 border-t-[3px] transition-colors ${
              isPJ
                ? "border-t-blue-600 border-b-blue-200/70 dark:border-b-blue-950/70 bg-white/85 dark:bg-[#0a101d]/85"
                : "border-t-emerald-500 border-b-emerald-200/70 dark:border-b-emerald-950/70 bg-white/85 dark:bg-[#0b1410]/85"
            }`}
          >
            <div className="flex items-center gap-3 sm:gap-4">
              <button 
                className="md:hidden p-2 -ml-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                onClick={() => setIsMobileMenuOpen(true)}
              >
                <Menu size={24} />
              </button>
              <h1 className={`text-lg font-black text-slate-800 dark:text-slate-100 truncate md:hidden ${empresaNome && !convidado ? "hidden" : ""}`}>
                Vida Financeira
              </h1>

              {/* Indicador claro do ambiente atual (PF vs PJ) */}
              {!empresaNome && !convidado && (
                <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                  <Wallet size={13} /> Vida Pessoal (PF)
                </span>
              )}

              {/* PF x EMPRESA */}
              {empresaNome && !convidado && (
                <div role="tablist" aria-label="O que você quer ver" className="flex p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={visaoEfetiva === "PF"}
                    onClick={() => mudarVisao("PF")}
                    className={`flex items-center gap-1.5 px-3 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-black transition-all cursor-pointer ${
                      visaoEfetiva === "PF"
                        ? "bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm"
                        : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    }`}
                  >
                    <Wallet size={15} /> <span>Pessoa Física</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={visaoEfetiva === "PJ"}
                    onClick={() => mudarVisao("PJ")}
                    title={empresaNome}
                    className={`flex items-center gap-1.5 px-3 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-black transition-all cursor-pointer ${
                      visaoEfetiva === "PJ"
                        ? "bg-gradient-to-r from-blue-600 to-indigo-700 text-white shadow-sm"
                        : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    }`}
                  >
                    <Building2 size={15} />
                    <span className="sm:hidden">Empresa</span>
                    <span className="hidden sm:inline truncate max-w-[200px]">{empresaNome}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-3 ml-auto">
              {/* Notificações */}
              <NotificacoesSino usuarioId={userProfile?.id} />

              {/* Botão de Tema */}
              <button
                onClick={toggleTheme}
                className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 transition-all outline-none cursor-pointer"
                title={theme === "light" ? "Modo Escuro" : "Modo Claro"}
              >
                {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
              </button>

              <div className="h-6 w-px bg-slate-200 dark:bg-slate-800" />

              {/* Dropdown do Perfil */}
              {userProfile && (
                <div className="relative">
                  <button
                    onClick={() => setIsProfileDropdownOpen(!isProfileDropdownOpen)}
                    className="flex items-center gap-2 p-1 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-all outline-none cursor-pointer"
                  >
                    {userProfile.avatar_url ? (
                      <img src={userProfile.avatar_url} alt="Avatar" className="w-8 h-8 rounded-full object-cover shadow-sm" />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-indigo-100 dark:bg-indigo-950 flex items-center justify-center text-indigo-600 dark:text-indigo-400 font-bold shadow-sm text-sm">
                        {userProfile.nome ? userProfile.nome.charAt(0).toUpperCase() : "U"}
                      </div>
                    )}
                    <span className="hidden sm:inline font-bold text-sm text-slate-700 dark:text-slate-300 pr-1 truncate max-w-[120px]">{userProfile.nome}</span>
                    <ChevronDown size={14} className="text-slate-400 hidden sm:inline" />
                  </button>

                  {isProfileDropdownOpen && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setIsProfileDropdownOpen(false)} />
                      <div className="absolute right-0 mt-2 w-56 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl py-3 z-40 animate-in fade-in slide-in-from-top-2 duration-150">
                        <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800/80 mb-2">
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-wider">Conta</p>
                          <p className="font-bold text-slate-800 dark:text-slate-200 truncate">{userProfile.nome}</p>
                          {userProfile.email && <p className="text-xs text-slate-400 dark:text-slate-500 truncate">{userProfile.email}</p>}
                        </div>

                        <button
                          onClick={() => { setIsProfileDropdownOpen(false); setIsEditModalOpen(true); }}
                          className="flex w-full items-center gap-3 px-4 py-2.5 text-sm font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-all text-left cursor-pointer"
                        >
                          Editar perfil
                        </button>

                        <button
                          onClick={handleLogout}
                          className="flex w-full items-center gap-3 px-4 py-2.5 text-sm font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-all text-left cursor-pointer"
                        >
                          <LogOut size={16} />
                          <span>Sair</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </header>

          {/* PAGE CONTENT */}
          <main className="flex-1 w-full px-4 sm:px-6 lg:px-8 py-6 relative">
            <div
              className={`${location.pathname.includes("importar") ? "max-w-[1600px]" : "max-w-6xl"} mx-auto w-full pb-24`}
              id="main-outlet-wrapper"
            >
              {convidado && (
                <div role="status" className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 px-4 py-3">
                  <p className="text-sm font-semibold text-indigo-900 dark:text-indigo-200">
                    Você está como <strong>convidado</strong>: só a divisão de contas está disponível.
                  </p>
                  <button
                    onClick={() => setModalDesbloqueio("converter")}
                    className="shrink-0 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer"
                  >
                    Desbloquear todas as funcionalidades
                  </button>
                </div>
              )}
              {userProfile && !convidado && (!userProfile.cpf || !userProfile.telefone) && (
                <div role="status" className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3">
                  <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                    Complete seu cadastro: informe seu <strong>CPF</strong> e <strong>celular</strong> para proteger sua conta.
                  </p>
                  <button
                    onClick={() => setIsEditModalOpen(true)}
                    className="shrink-0 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black cursor-pointer"
                  >
                    Completar agora
                  </button>
                </div>
              )}
              <Suspense fallback={<PageLoader />}>
                <Outlet context={{ userProfile, fetchUser, visao: visaoEfetiva, temEmpresa: Boolean(empresaNome), recarregarEmpresa: () => recarregarEmpresa(userProfile?.id) }} />
              </Suspense>
              <Copyright className="mt-16" />
            </div>
          </main>

        </div>

        {/* FLOATING ACTION BUTTON (NOVA MOVIMENTAÇÃO) */}
        {!convidado && (
        <div className="fixed bottom-6 right-6 sm:bottom-8 sm:right-8 z-40">
          <div className="relative">
            {isNewTxMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setIsNewTxMenuOpen(false)} />
                <div className="absolute bottom-16 right-0 mb-2 w-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl p-2 z-40 animate-in slide-in-from-bottom-2 fade-in duration-200 origin-bottom-right">
                  <div className="px-3 py-2 mb-1">
                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Nova Movimentação</p>
                  </div>
                  
                  <button 
                    onClick={() => {
                        setIsNewTxMenuOpen(false);
                        setIsGlobalTxModalOpen(true);
                        // Idealmente passaríamos o "tipo" inicial (Entrada) para o Modal aqui
                    }}
                    className="w-full flex items-center gap-3 p-3 rounded-2xl hover:bg-emerald-50 dark:hover:bg-emerald-900/20 text-slate-700 dark:text-slate-200 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors text-left font-bold text-sm"
                  >
                    <div className="w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                      <ArrowUpCircle size={18} />
                    </div>
                    Entrada
                  </button>
                  
                  <button 
                    onClick={() => {
                        setIsNewTxMenuOpen(false);
                        setIsGlobalTxModalOpen(true);
                    }}
                    className="w-full flex items-center gap-3 p-3 rounded-2xl hover:bg-rose-50 dark:hover:bg-rose-900/20 text-slate-700 dark:text-slate-200 hover:text-rose-600 dark:hover:text-rose-400 transition-colors text-left font-bold text-sm"
                  >
                    <div className="w-8 h-8 rounded-full bg-rose-100 dark:bg-rose-900/40 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
                      <ArrowDownCircle size={18} />
                    </div>
                    Gasto
                  </button>

                  <button 
                    onClick={() => {
                        setIsNewTxMenuOpen(false);
                        setIsGlobalTxModalOpen(true);
                    }}
                    className="w-full flex items-center gap-3 p-3 rounded-2xl hover:bg-blue-50 dark:hover:bg-blue-900/20 text-slate-700 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400 transition-colors text-left font-bold text-sm"
                  >
                    <div className="w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0">
                      <ArrowLeftRight size={18} />
                    </div>
                    Transferência
                  </button>

                  <button className="w-full flex items-center gap-3 p-3 rounded-2xl hover:bg-purple-50 dark:hover:bg-purple-900/20 text-slate-700 dark:text-slate-200 hover:text-purple-600 dark:hover:text-purple-400 transition-colors text-left font-bold text-sm">
                    <div className="w-8 h-8 rounded-full bg-purple-100 dark:bg-purple-900/40 flex items-center justify-center text-purple-600 dark:text-purple-400 shrink-0">
                      <Receipt size={18} />
                    </div>
                    Pagamento de Fatura
                  </button>

                  <div className="h-px w-full bg-slate-100 dark:bg-slate-800 my-1" />

                  <button className="w-full flex items-center gap-3 p-3 rounded-2xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors text-left font-bold text-sm">
                    <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                      <PiggyBank size={18} />
                    </div>
                    Aporte / Resgate
                  </button>
                  
                </div>
              </>
            )}

            <button 
              onClick={() => setIsNewTxMenuOpen(!isNewTxMenuOpen)}
              className={`w-14 h-14 sm:w-16 sm:h-16 rounded-full flex items-center justify-center text-white shadow-xl hover:shadow-2xl hover:scale-105 active:scale-95 transition-all z-40 cursor-pointer ${
                isNewTxMenuOpen
                  ? 'bg-slate-800 dark:bg-slate-700 rotate-45'
                  : isPJ
                    ? 'bg-gradient-to-br from-blue-600 to-indigo-700 hover:from-blue-500 hover:to-indigo-600 shadow-blue-500/30'
                    : 'bg-gradient-to-br from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-emerald-500/30'
              }`}
            >
              <Plus size={28} />
            </button>
          </div>
        </div>
        )}

        <DesbloquearContaModal
          isOpen={modalDesbloqueio !== null}
          modo={modalDesbloqueio || "converter"}
          onClose={() => setModalDesbloqueio(null)}
          onSuccess={() => { fetchUser(); navigate("/home"); }}
        />

        <EditProfileModal 
          isOpen={isEditModalOpen} 
          onClose={() => setIsEditModalOpen(false)} 
          onUpdate={fetchUser} 
        />

        <GlobalTransactionModal 
            isOpen={isGlobalTxModalOpen} 
            onClose={() => setIsGlobalTxModalOpen(false)} 
            userId={userProfile?.id}
        />
      </div>
    </ImportarProvider>
  );
}
