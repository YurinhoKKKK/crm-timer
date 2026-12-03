import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import SupportView from "./SupportView";
import { loadSupportTickets } from "@/lib/support";
import { loadReachableCompanies } from "@/lib/meetings";

// Chamados internos de suporte (Fatia 1) — o quadro do Monday no CRM. 100%
// interno: os TRÊS cargos veem TODOS os chamados (a RLS st_select escopa por
// cargo interno; pending/anon não leem). Não há variação por cargo — é a mesma
// página para todos.
//
// force-dynamic: os chamados e o status mudam a cada ação; a leitura inicial não
// deve servir de cache.
export const dynamic = "force-dynamic";

export default async function SuportePage() {
  const { supabase, profile } = await guardRole([
    "admin",
    "consultor",
    "colaborador",
    "gestor_trafego",
    "desenvolvedor",
    "cs",
  ]);

  // As empresas que o usuário alcança (mesmo loader do seletor de reunião) para
  // o campo "Empresa" do chamado (abrir e trocar).
  const [{ tickets, counts, truncated }, companies] = await Promise.all([
    loadSupportTickets(supabase),
    loadReachableCompanies(supabase),
  ]);

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as
          | "admin"
          | "consultor"
          | "colaborador"
          | "gestor_trafego"
          | "desenvolvedor"
          | "cs",
        avatarUrl: profile.avatarUrl,
      }}
      title="Suporte"
      subtitle="Chamados internos da equipe"
    >
      <SupportView
        tickets={tickets}
        counts={counts}
        truncated={truncated}
        userId={profile.id}
        isAdmin={profile.role === "admin"}
        role={profile.role as "admin" | "consultor" | "colaborador"}
        companies={companies}
      />
    </AppShell>
  );
}
