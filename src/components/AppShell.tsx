"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase-browser";
import { useRouter } from "next/navigation";
import ThemeToggle from "./ThemeToggle";
import Avatar from "./Avatar";
import Logo from "./Logo";
import ActiveTimerIndicator from "./ActiveTimerIndicator";
import GoogleAutoSync from "./GoogleAutoSync";
import ActiveAttendanceIndicator from "./attendance/ActiveAttendanceIndicator";
import LatePendingBanner from "./LatePendingBanner";
import UnreadValidationsBadge from "./UnreadValidationsBadge";
import OpenTicketsBadge from "./OpenTicketsBadge";
import NotificationBell from "./NotificationBell";

type Role = "admin" | "consultor" | "colaborador" | "gestor_trafego" | "desenvolvedor" | "cs";

// `validations` liga o badge de validações de listagem não vistas (tela
// "Validações") no item.
type NavItem = {
  href: string;
  label: string;
  icon: ReactNode;
  validations?: boolean;
  // Liga o contador de chamados abertos no item "Suporte".
  openTickets?: boolean;
};

/* -------------------------------------------------------------------------- */
/* Ícones (stroke, herdam currentColor)                                       */
/* -------------------------------------------------------------------------- */
const ic = {
  dashboard: (
    <path d="M4 13h6V4H4v9zm0 7h6v-5H4v5zm10 0h6v-9h-6v9zm0-16v5h6V4h-6z" />
  ),
  users: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13A4 4 0 0 1 16 11" />
    </>
  ),
  building: (
    <>
      <path d="M3 21h18M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M19 21v-9a1 1 0 0 0-1-1h-3" />
      <path d="M9 7h2M9 11h2M9 15h2" />
    </>
  ),
  heart: (
    <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7z" />
  ),
  tasks: (
    <>
      <path d="M9 11l3 3 8-8" />
      <path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9" />
    </>
  ),
  briefcase: (
    <>
      <rect x="2" y="7" width="20" height="14" rx="2" />
      <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </>
  ),
  bag: (
    <>
      <path d="M6 7h12l1.2 13H4.8L6 7z" />
      <path d="M9 10V6a3 3 0 0 1 6 0v4" />
    </>
  ),
  chat: (
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
  ),
  badgeCheck: (
    <>
      <path d="M12 2.5l2.4 1.75 2.95-.02 .9 2.8 2.4 1.72-.92 2.8.92 2.8-2.4 1.72-.9 2.8-2.95-.02L12 21.5l-2.4-1.75-2.95.02-.9-2.8-2.4-1.72.92-2.8-.92-2.8 2.4-1.72.9-2.8 2.95.02L12 2.5z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  pulse: (
    <path d="M3 12h4l2 7 4-14 2 7h6" />
  ),
  gauge: (
    <>
      <path d="M12 14a2 2 0 0 0 2-2 2 2 0 0 0-4 0 2 2 0 0 0 2 2z" />
      <path d="M13.4 10.6 19 5M3.5 18a9 9 0 1 1 17 0" />
    </>
  ),
  trafego: (
    <>
      <path d="M3 17l6-6 4 4 7-7" />
      <path d="M17 7h4v4" />
    </>
  ),
  code: (
    <>
      <path d="M8 6l-6 6 6 6" />
      <path d="M16 6l6 6-6 6" />
    </>
  ),
  headset: (
    <>
      <path d="M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H4a1 1 0 0 1-1-1v-6a9 9 0 0 1 18 0v6a1 1 0 0 1-1 1h-2a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" />
      <path d="M21 16v2a4 4 0 0 1-4 4h-5" />
    </>
  ),
  stopwatch: (
    <>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2 2M9 2h6M12 5V2" />
    </>
  ),
  personal: (
    <>
      <path d="M9 4H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2" />
      <rect x="9" y="3" width="6" height="4" rx="1" />
      <path d="M9 13l2 2 4-4" />
    </>
  ),
};

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const NAV: Record<Role, NavItem[]> = {
  admin: [
    { href: "/admin", label: "Dashboard", icon: <Icon>{ic.dashboard}</Icon> },
    { href: "/admin/usuarios", label: "Usuários", icon: <Icon>{ic.users}</Icon> },
    { href: "/admin/empresas", label: "Empresas", icon: <Icon>{ic.building}</Icon> },
    { href: "/admin/sucesso-do-cliente", label: "Sucesso do Cliente", icon: <Icon>{ic.heart}</Icon> },
    { href: "/trafego", label: "Tráfego", icon: <Icon>{ic.trafego}</Icon> },
    { href: "/desenvolvimento", label: "Desenvolvimento", icon: <Icon>{ic.code}</Icon> },
    { href: "/acompanhamento", label: "Acompanhamento", icon: <Icon>{ic.pulse}</Icon> },
    { href: "/admin/capacidade", label: "Capacidade", icon: <Icon>{ic.gauge}</Icon> },
    { href: "/admin/atendimento-calibracao", label: "Calibração", icon: <Icon>{ic.stopwatch}</Icon> },
    { href: "/admin/tarefas", label: "Tarefas", icon: <Icon>{ic.tasks}</Icon> },
    { href: "/agenda", label: "Agenda", icon: <Icon>{ic.calendar}</Icon> },
    { href: "/admin/validacoes", label: "Validações", icon: <Icon>{ic.badgeCheck}</Icon>, validations: true },
    { href: "/suporte", label: "Suporte", icon: <Icon>{ic.headset}</Icon>, openTickets: true },
    { href: "/colaborador", label: "Meu Trabalho", icon: <Icon>{ic.clock}</Icon> },
    { href: "/pessoal", label: "Pessoal", icon: <Icon>{ic.personal}</Icon> },
  ],
  consultor: [
    { href: "/consultor", label: "Painel", icon: <Icon>{ic.briefcase}</Icon> },
    { href: "/acompanhamento", label: "Acompanhamento", icon: <Icon>{ic.pulse}</Icon> },
    { href: "/consultor/tarefas", label: "Tarefas", icon: <Icon>{ic.tasks}</Icon> },
    { href: "/agenda", label: "Agenda", icon: <Icon>{ic.calendar}</Icon> },
    { href: "/consultor/validacoes", label: "Validações", icon: <Icon>{ic.badgeCheck}</Icon>, validations: true },
    { href: "/suporte", label: "Suporte", icon: <Icon>{ic.headset}</Icon>, openTickets: true },
    { href: "/colaborador", label: "Meu Trabalho", icon: <Icon>{ic.clock}</Icon> },
    { href: "/pessoal", label: "Pessoal", icon: <Icon>{ic.personal}</Icon> },
  ],
  colaborador: [
    { href: "/colaborador", label: "Minhas empresas", icon: <Icon>{ic.building}</Icon> },
    { href: "/colaborador/tarefas", label: "Minhas tarefas", icon: <Icon>{ic.tasks}</Icon> },
    { href: "/pessoal", label: "Pessoal", icon: <Icon>{ic.personal}</Icon> },
    { href: "/colaborador/listagens", label: "Minhas Listagens", icon: <Icon>{ic.bag}</Icon> },
    { href: "/agenda", label: "Agenda", icon: <Icon>{ic.calendar}</Icon> },
    { href: "/colaborador/validacoes", label: "Validações", icon: <Icon>{ic.badgeCheck}</Icon>, validations: true },
    { href: "/suporte", label: "Suporte", icon: <Icon>{ic.headset}</Icon>, openTickets: true },
  ],
  // Gestor de Tráfego: acesso EXATAMENTE a Painel (quadro de Tráfego), Agenda e
  // Suporte (+ sino e perfil, fora do NAV). Nada mais.
  gestor_trafego: [
    { href: "/trafego", label: "Painel", icon: <Icon>{ic.trafego}</Icon> },
    { href: "/pessoal", label: "Pessoal", icon: <Icon>{ic.personal}</Icon> },
    { href: "/agenda", label: "Agenda", icon: <Icon>{ic.calendar}</Icon> },
    { href: "/suporte", label: "Suporte", icon: <Icon>{ic.headset}</Icon>, openTickets: true },
  ],
  // Desenvolvedor: acesso EXATAMENTE a Painel (quadro de Desenvolvimento), Agenda
  // e Suporte (+ sino e perfil, fora do NAV). Nada mais.
  desenvolvedor: [
    { href: "/desenvolvimento", label: "Painel", icon: <Icon>{ic.code}</Icon> },
    { href: "/pessoal", label: "Pessoal", icon: <Icon>{ic.personal}</Icon> },
    { href: "/agenda", label: "Agenda", icon: <Icon>{ic.calendar}</Icon> },
    { href: "/suporte", label: "Suporte", icon: <Icon>{ic.headset}</Icon>, openTickets: true },
  ],
  // Sucesso do Cliente: quadro CS (+ Churn), Empresas (central de todas as
  // empresas, com escrita limitada pela RLS), Agenda e Suporte. Nada mais.
  cs: [
    { href: "/admin/sucesso-do-cliente", label: "Sucesso do Cliente", icon: <Icon>{ic.heart}</Icon> },
    { href: "/admin/empresas", label: "Empresas", icon: <Icon>{ic.building}</Icon> },
    { href: "/pessoal", label: "Pessoal", icon: <Icon>{ic.personal}</Icon> },
    { href: "/agenda", label: "Agenda", icon: <Icon>{ic.calendar}</Icon> },
    { href: "/suporte", label: "Suporte", icon: <Icon>{ic.headset}</Icon>, openTickets: true },
  ],
};

const ROLE_LABEL: Record<Role, string> = {
  admin: "Administrador",
  consultor: "Consultor",
  colaborador: "Colaborador",
  gestor_trafego: "Gestor de Tráfego",
  desenvolvedor: "Desenvolvedor",
  cs: "Sucesso do Cliente",
};

function bestMatch(pathname: string, items: NavItem[]): string | null {
  let best: string | null = null;
  for (const item of items) {
    const hit =
      pathname === item.href || pathname.startsWith(item.href + "/");
    if (hit && (best === null || item.href.length > best.length)) {
      best = item.href;
    }
  }
  return best;
}

function Brand() {
  return (
    <div className="flex flex-col items-center gap-2 border-b border-[color:var(--sidebar-border)] px-2 pb-5 pt-1 text-center">
      <Logo variant="white" className="h-14 w-auto max-w-[200px]" />
      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-white/60">
        CRM · Timer
      </p>
    </div>
  );
}

function NavLinks({
  items,
  activeHref,
  onNavigate,
}: {
  items: NavItem[];
  activeHref: string | null;
  onNavigate?: () => void;
}) {
  return (
    <nav className="flex flex-col gap-1">
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          onClick={onNavigate}
          data-active={item.href === activeHref}
          className="sidebar-link flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          {item.icon}
          {item.label}
          {item.validations && <UnreadValidationsBadge />}
          {item.openTickets && <OpenTicketsBadge />}
        </Link>
      ))}
    </nav>
  );
}

function SidebarFooter({ user }: { user: ShellUser }) {
  const router = useRouter();

  async function logout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  return (
    <div className="border-t border-[color:var(--sidebar-border)] pt-4">
      <Link
        href="/perfil"
        className="flex items-center gap-3 rounded-lg p-1.5 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <Avatar name={user.name} url={user.avatarUrl} variant="onDark" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-white">{user.name}</p>
          <p className="text-[11px] uppercase tracking-wide text-white/55">
            {ROLE_LABEL[user.role]}
          </p>
        </div>
      </Link>
      <button
        onClick={logout}
        className="mt-3 w-full rounded-lg border border-[color:var(--sidebar-border)] px-3 py-2 text-sm font-medium text-white/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        Sair
      </button>
    </div>
  );
}

export type ShellUser = { name: string; role: Role; avatarUrl?: string | null };

export default function AppShell({
  user,
  title,
  subtitle,
  back,
  // Usa toda a largura da área de conteúdo (sem o teto max-w-6xl), mantendo o
  // respiro lateral padrão. Usado pelo quadro de Tráfego.
  wide = false,
  children,
}: {
  user: ShellUser;
  title: string;
  subtitle?: string;
  back?: { href: string; label: string };
  wide?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const items = NAV[user.role];
  const activeHref = bestMatch(pathname, items);
  const [open, setOpen] = useState(false);

  return (
    <div className="min-h-screen bg-canvas text-fg">
      {/* Sidebar fixa (desktop) / drawer (mobile) */}
      <aside
        className={`sidebar-rail fixed inset-y-0 left-0 z-40 flex w-64 flex-col px-4 py-5 transition-transform duration-300 lg:translate-x-0 ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <Brand />
        <div className="mt-6 flex-1 overflow-y-auto">
          <NavLinks
            items={items}
            activeHref={activeHref}
            onNavigate={() => setOpen(false)}
          />
        </div>
        <SidebarFooter user={user} />
      </aside>

      {/* Backdrop do drawer no mobile */}
      {open && (
        <div
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-30 bg-black/40 backdrop-blur-sm lg:hidden"
          aria-hidden="true"
        />
      )}

      {/* Área de conteúdo */}
      <div className="lg:pl-64">
        {/* Contêiner sticky: faixa de cobrança de atrasos (0190, só cargo
            colaborador) + cabeçalho. A faixa não fecha; some quando as
            pendências zeram. */}
        <div className="sticky top-0 z-20">
          {user.role === "colaborador" && <LatePendingBanner />}
          <header className="flex items-center gap-3 border-b border-line bg-canvas/85 px-4 py-3 backdrop-blur sm:px-6 lg:px-8">
          <button
            onClick={() => setOpen(true)}
            aria-label="Abrir menu"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line text-fg-muted transition hover:text-fg lg:hidden"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M3 6h18M3 12h18M3 18h18" />
            </svg>
          </button>

          <div className="min-w-0 flex-1">
            {back ? (
              <Link
                href={back.href}
                className="rounded text-xs font-medium text-fg-muted transition hover:text-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              >
                ← {back.label}
              </Link>
            ) : null}
            <h1 className="truncate text-lg font-semibold tracking-tight text-fg">
              {title}
            </h1>
            {subtitle ? (
              <p className="truncate text-sm text-fg-muted">{subtitle}</p>
            ) : null}
          </div>

          <NotificationBell role={user.role} />
          <ThemeToggle />
          </header>
        </div>

        <main
          className={`mx-auto animate-fade-in px-4 py-6 sm:px-6 lg:px-8 ${
            wide ? "max-w-none" : "max-w-6xl"
          }`}
        >
          {children}
        </main>
      </div>

      {/* Auto-sync da agenda Google do PRÓPRIO usuário em qualquer tela (B15,
          0174) — mesma action/regra de 10 min da Agenda; guard no localStorage.
          Renderiza nada; quem não tem Google conectado é no-op. */}
      <GoogleAutoSync />

      {/* Lembrete global de timer rodando — SÓ os cargos que executam tarefas
          (admin, consultor, colaborador). Gestor de Tráfego e Desenvolvedor não
          têm tarefas/tempo, então o indicador (que faz poll de tempo) não roda. */}
      {(user.role === "admin" ||
        user.role === "consultor" ||
        user.role === "colaborador") && <ActiveTimerIndicator />}

      {/* Indicador do cronômetro de ATENDIMENTO (calibração, 0126). Faz poll do
          próprio atendimento aberto; renderiza nada p/ quem não tem a flag. Os
          dois indicadores nunca aparecem juntos (exclusão mútua no banco). */}
      {(user.role === "admin" ||
        user.role === "consultor" ||
        user.role === "colaborador") && <ActiveAttendanceIndicator />}
    </div>
  );
}
