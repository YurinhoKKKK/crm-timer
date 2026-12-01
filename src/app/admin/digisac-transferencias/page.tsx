import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import Panel, { type TransferRow } from "./Panel";

// Sempre fresco: as chaves e a lista de transferências mudam fora do app
// (a Edge grava por service_role).
export const dynamic = "force-dynamic";

// Transferência automática de chamados Digisac (fase 1, 0181): chaves,
// empresas habilitadas e as últimas transferências com o resultado.
export default async function DigisacTransferenciasPage() {
  const { supabase, profile } = await guardRole(["admin"]);

  const [{ data: cfg }, { data: enabledRows }, { data: options }, { data: transfers }] =
    await Promise.all([
      supabase.from("digisac_auto_config").select("enabled, probe_enabled").maybeSingle(),
      supabase.from("digisac_auto_companies").select("company_id").order("created_at"),
      supabase
        .from("companies")
        .select("id, name")
        .not("whatsapp_contact_id", "is", null)
        .order("name"),
      supabase
        .from("digisac_auto_transfers")
        .select(
          "ticket_id, company_id, to_profile_id, created_at, transferred_at, deadline_at, resolved_at, outcome, reason, erro"
        )
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

  // Nomes de empresa e colaborador resolvidos à parte (as linhas guardam só ids).
  const companyName = new Map((options ?? []).map((c) => [c.id as string, c.name as string]));
  const missingCompanyIds = Array.from(
    new Set(
      (transfers ?? [])
        .map((t) => t.company_id as string | null)
        .filter((id): id is string => !!id && !companyName.has(id))
    )
  );
  if (missingCompanyIds.length > 0) {
    const { data: more } = await supabase
      .from("companies")
      .select("id, name")
      .in("id", missingCompanyIds);
    for (const c of more ?? []) companyName.set(c.id as string, c.name as string);
  }

  const profileIds = Array.from(
    new Set(
      (transfers ?? [])
        .map((t) => t.to_profile_id as string | null)
        .filter((id): id is string => !!id)
    )
  );
  const profileName = new Map<string, string>();
  if (profileIds.length > 0) {
    const { data: people } = await supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", profileIds);
    for (const p of people ?? []) profileName.set(p.id as string, p.full_name as string);
  }

  const rows: TransferRow[] = (transfers ?? []).map((t) => ({
    ticket_id: t.ticket_id as string,
    company_name: t.company_id ? companyName.get(t.company_id as string) ?? null : null,
    collaborator_name: t.to_profile_id
      ? profileName.get(t.to_profile_id as string) ?? null
      : null,
    created_at: t.created_at as string,
    transferred_at: (t.transferred_at as string | null) ?? null,
    deadline_at: (t.deadline_at as string | null) ?? null,
    resolved_at: (t.resolved_at as string | null) ?? null,
    outcome: t.outcome as string,
    reason: (t.reason as string | null) ?? null,
    erro: (t.erro as string | null) ?? null,
  }));

  const enabledIds = (enabledRows ?? []).map((r) => r.company_id as string);
  const enabled = enabledIds.map((id) => ({
    id,
    name: companyName.get(id) ?? "(empresa sem nome)",
  }));

  return (
    <AppShell
      user={{ name: profile.full_name, role: "admin", avatarUrl: profile.avatarUrl }}
      title="Transferências Digisac"
      subtitle="Chamados de cliente transferidos ao colaborador responsável, com prazo de 30 minutos úteis"
      back={{ href: "/admin", label: "Dashboard" }}
    >
      <Panel
        config={{ enabled: cfg?.enabled === true, probe: cfg?.probe_enabled === true }}
        enabled={enabled}
        options={(options ?? []).map((o) => ({ id: o.id as string, name: o.name as string }))}
        transfers={rows}
      />
    </AppShell>
  );
}
