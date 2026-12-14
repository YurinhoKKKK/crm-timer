import Link from "next/link";
import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import type { TaskKind } from "@/lib/types";
import NewCompanyForm from "./NewCompanyForm";
import CompanyGroupsBoard, { type CompanyItem } from "./CompanyGroupsBoard";
import ExportEmpresasButton from "./ExportEmpresasButton";
import { withSelf } from "@/lib/people";
import { loadLabelCatalog, loadAllLabelsByCompany, loadInUseLabels } from "@/lib/labels";
import { loadCompanyGroups, resolveCompanyGroupId } from "@/lib/company-groups";
import { loadTrafficGroups } from "@/lib/traffic";
import { loadCompanyNoteCounts } from "@/lib/notes";
import { loadPausedDaysByCompany } from "@/lib/company-pause";
import { avatarUrl } from "@/lib/avatar";

type ConsultantOption = {
  id: string;
  full_name: string;
  email: string;
  avatar_path?: string | null;
};
type PersonOption = { id: string; full_name: string; email: string };
type StandardOption = { id: string; title: string; kind: TaskKind };

// O embed do Supabase tipa o recurso relacionado como array; normalizamos abaixo.
type CompanyLink = {
  company_id: string;
  consultant: ConsultantOption | ConsultantOption[] | null;
};
type CollaboratorLink = {
  company_id: string;
  collaborator: ConsultantOption | ConsultantOption[] | null;
};

type CompanyRow = {
  id: string;
  name: string;
  trade_name: string | null;
  whatsapp_contact_id: string | null;
  whatsapp_group_name: string | null;
  group_id: string | null;
  // Embed 1:1 com company_details (datas do contrato) — mesma consulta da lista,
  // nunca uma ida por empresa. PostgREST devolve objeto (ou array) ou null.
  company_details:
    | { started_on: string | null; ends_on: string | null }
    | { started_on: string | null; ends_on: string | null }[]
    | null;
};

// Teto de carregamento explícito: a tela é AGRUPADA e filtra/busca client-side
// sobre TODAS as empresas (padrão /acompanhamento). O volume é limitado (dezenas/
// centenas), mas nunca exibimos contagem parcial em silêncio — se bater o teto,
// avisamos (ver truncated). Regra do truncamento silencioso do PostgREST na
// especificação (§7).
const LOAD_CAP = 2000;

export default async function EmpresasPage() {
  // Admin + Sucesso do Cliente (cs). O CS vê todas as empresas e MOVE entre
  // grupos (RLS 0183); criar empresa, gerir grupos/etiquetas e exportar
  // continuam só do admin, escondidos abaixo e bloqueados no banco.
  const { supabase, profile } = await guardRole(["admin", "cs"]);
  const isAdmin = profile.role === "admin";

  const [
    companiesRes,
    groups,
    allLabelsByCompany,
    inUseLabels,
    { data: consultoresData },
    { data: colaboradoresData },
    { data: standardData },
    labelCatalog,
    { data: linksData },
    { data: colabLinksData },
    noteCounts,
    trafficGroups,
  ] = await Promise.all([
    supabase
      .from("companies")
      .select(
        "id, name, trade_name, whatsapp_contact_id, whatsapp_group_name, group_id, company_details(started_on, ends_on)",
        { count: "exact" }
      )
      .order("name", { ascending: true })
      .limit(LOAD_CAP),
    loadCompanyGroups(supabase),
    loadAllLabelsByCompany(supabase),
    loadInUseLabels(supabase),
    supabase
      .from("profiles")
      .select("id, full_name, email")
      // Admins também podem ser responsáveis (consultores) de uma empresa.
      .in("role", ["consultor", "admin"])
      .order("full_name", { ascending: true }),
    // Responsáveis possíveis das tarefas padrão atribuídas na criação.
    supabase
      .from("profiles")
      .select("id, full_name, email")
      .in("role", ["colaborador", "admin"])
      .order("full_name", { ascending: true }),
    supabase
      .from("standard_tasks")
      .select("id, title, kind")
      // Molde inativo não aparece para ESCOLHER ao cadastrar a empresa.
      .eq("active", true)
      .order("title", { ascending: true }),
    loadLabelCatalog(supabase),
    // Consultores por empresa — a RLS de company_consultants escopa ao admin
    // (todas); uma query só (volume limitado).
    supabase
      .from("company_consultants")
      .select(
        "company_id, consultant:profiles!company_consultants_consultant_id_fkey(id, full_name, email, avatar_path)"
      ),
    // Colaboradores responsáveis por empresa (âncora 0090) — mesma ida agregada,
    // nunca uma por empresa. RLS escopa ao admin (todas).
    supabase
      .from("company_collaborators")
      .select(
        "company_id, collaborator:profiles!company_collaborators_collaborator_id_fkey(id, full_name, email, avatar_path)"
      ),
    // Contagem de anotações por empresa numa ida agregada (RPC), nunca uma por
    // empresa nem contando array no cliente.
    loadCompanyNoteCounts(supabase),
    // Grupos do quadro Tráfego (para o campo de correspondência na edição de grupo).
    loadTrafficGroups(supabase),
  ]);

  const rows = (companiesRes.data as CompanyRow[]) ?? [];
  const total = companiesRes.count ?? rows.length;
  const truncated = total > rows.length;

  // Dias pausados por empresa (fim efetivo na barra de contrato). Uma consulta.
  const pausedDaysByCompany = await loadPausedDaysByCompany(
    supabase,
    rows.map((r) => r.id)
  );

  // O admin pode se incluir como consultor responsável de uma empresa (Passo 14)
  // e como responsável de uma tarefa padrão.
  const consultores = withSelf((consultoresData as ConsultantOption[]) ?? [], profile);
  const colaboradores = withSelf(
    (colaboradoresData as PersonOption[]) ?? [],
    profile
  );
  const standards = (standardData as StandardOption[]) ?? [];

  // Mapa empresa → consultores vinculados.
  const consultantsByCompany = new Map<string, ConsultantOption[]>();
  for (const link of (linksData as CompanyLink[]) ?? []) {
    const consultant = Array.isArray(link.consultant)
      ? link.consultant[0]
      : link.consultant;
    if (!consultant) continue;
    const list = consultantsByCompany.get(link.company_id) ?? [];
    list.push(consultant);
    consultantsByCompany.set(link.company_id, list);
  }

  // Mapa empresa → colaboradores responsáveis (vínculo declarado — 0090).
  const collaboratorsByCompany = new Map<string, ConsultantOption[]>();
  for (const link of (colabLinksData as CollaboratorLink[]) ?? []) {
    const collaborator = Array.isArray(link.collaborator)
      ? link.collaborator[0]
      : link.collaborator;
    if (!collaborator) continue;
    const list = collaboratorsByCompany.get(link.company_id) ?? [];
    list.push(collaborator);
    collaboratorsByCompany.set(link.company_id, list);
  }

  const companyItems: CompanyItem[] = rows.map((c) => {
    const det = Array.isArray(c.company_details)
      ? c.company_details[0] ?? null
      : c.company_details;
    return {
    id: c.id,
    name: c.name,
    tradeName: c.trade_name,
    whatsappGroupName: c.whatsapp_group_name,
    whatsappContactId: c.whatsapp_contact_id,
    consultants: (consultantsByCompany.get(c.id) ?? []).map((x) => ({
      id: x.id,
      name: x.full_name || x.email,
      avatarUrl: avatarUrl(x.avatar_path),
    })),
    collaborators: (collaboratorsByCompany.get(c.id) ?? []).map((x) => ({
      id: x.id,
      name: x.full_name || x.email,
      avatarUrl: avatarUrl(x.avatar_path),
    })),
    labels: allLabelsByCompany.get(c.id) ?? [],
    // ÚNICO ponto de leitura de group_id: o helper centraliza para a porta de M:N.
    groupId: resolveCompanyGroupId(c),
    noteCount: noteCounts.get(c.id) ?? 0,
    startedOn: det?.started_on ?? null,
    endsOn: det?.ends_on ?? null,
    pausedDays: pausedDaysByCompany.get(c.id) ?? 0,
    };
  });

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as "admin" | "cs",
        avatarUrl: profile.avatarUrl,
      }}
      title="Gestão de empresas"
      subtitle="Organize os clientes em grupos, vincule o grupo de WhatsApp e atribua os consultores responsáveis."
      back={
        isAdmin ? { href: "/admin", label: "Dashboard" } : undefined
      }
    >
      {isAdmin && (
        <NewCompanyForm
          consultores={consultores}
          standards={standards}
          collaborators={colaboradores}
          labels={labelCatalog}
        />
      )}

      {isAdmin && consultores.length === 0 && (
        <p className="mb-6 text-sm text-fg-subtle">
          Ainda não há consultores cadastrados. Defina o cargo de alguém como
          “Consultor” em{" "}
          <Link href="/admin/usuarios" className="text-risd hover:underline">
            Usuários
          </Link>{" "}
          para poder atribuí-lo a uma empresa.
        </p>
      )}

      {isAdmin && (
        <div className="mb-4 flex justify-end">
          <ExportEmpresasButton />
        </div>
      )}

      <CompanyGroupsBoard
        companies={companyItems}
        groups={groups}
        total={total}
        truncated={truncated}
        viewerId={profile.id}
        canManageGroups={isAdmin}
        canWriteNotes={isAdmin || profile.role === "cs"}
        inUseLabels={inUseLabels}
        labelCatalog={labelCatalog}
        consultores={consultores.map((c) => ({
          value: c.id,
          label: c.full_name || c.email,
        }))}
        trafficGroups={trafficGroups.map((g) => ({ id: g.id, name: g.name }))}
      />
    </AppShell>
  );
}
