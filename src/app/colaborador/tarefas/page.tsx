import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import type { TaskStatus, TaskKind } from "@/lib/types";
import TaskInstanceList, {
  type TaskInstanceItem,
} from "@/components/TaskInstanceList";
import type { ComboOption } from "@/components/Combobox";
import { loadAllLabelsByCompany, type Label } from "@/lib/labels";
import { loadRescheduleCounts } from "@/lib/task-due";
import { tradeHint } from "@/lib/company-name";

type Joined<T> = T | T[] | null;

type InstanceRow = {
  id: string;
  title: string;
  status: TaskStatus;
  due_at: string | null;
  task_date: string;
  finished_at: string | null;
  late_since: string | null;
  template_id: string | null;
  total_seconds: number;
  company_id: string;
  collaborator_id: string;
  company: Joined<{ name: string; trade_name: string | null }>;
  template: Joined<{ kind: TaskKind }>;
};

function first<T>(value: Joined<T>): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

// Teto de itens carregados por vez (Passo 18). Lista sem filtro de período,
// cresce sem limite; buscamos CAP+1 para saber se há mais. Abertas e fechadas
// têm tetos separados: as fechadas viram GRUPOS por tarefa (contagens via RPC).
const CAP = 300;

const INSTANCE_SELECT =
  "id, title, status, due_at, task_date, finished_at, late_since, template_id, total_seconds, company_id, collaborator_id, company:companies!task_instances_company_id_fkey(name, trade_name), template:task_templates!task_instances_template_id_fkey(kind)";

export default async function ColaboradorTarefasPage() {
  const { supabase, profile } = await guardRole([
    "colaborador",
    "admin",
    "consultor",
  ]);

  // Escopo explícito ao próprio colaborador (a RLS ti_select já garante, mas
  // deixamos a query clara). Nunca vê tarefas de outros colaboradores.
  const [openRes, closedRes, statsRes, labelsMap] = await Promise.all([
    supabase
      .from("task_instances")
      .select(INSTANCE_SELECT)
      .eq("collaborator_id", profile.id)
      .in("status", ["a_fazer", "iniciada"])
      .order("due_at", { ascending: true, nullsFirst: false })
      .limit(CAP + 1),
    supabase
      .from("task_instances")
      .select(INSTANCE_SELECT)
      .eq("collaborator_id", profile.id)
      .in("status", ["finalizada", "cancelada"])
      .order("task_date", { ascending: false })
      .limit(CAP + 1),
    supabase.rpc("task_group_stats", { p_collaborator_id: profile.id }),
    // Etiquetas herdadas por empresa, em LOTE, nesta MESMA onda: não depende dos
    // company_id das tarefas, então não espera a lista (antes era um waterfall).
    loadAllLabelsByCompany(supabase),
  ]);

  const error = openRes.error ?? closedRes.error;
  const openAll = (openRes.data as InstanceRow[]) ?? [];
  const closedAll = (closedRes.data as InstanceRow[]) ?? [];
  const truncated = openAll.length > CAP || closedAll.length > CAP;
  const rows = [...openAll.slice(0, CAP), ...closedAll.slice(0, CAP)];
  const groupStats = statsRes.data ?? [];
  const resched = await loadRescheduleCounts(supabase, rows.map((r) => r.id));

  const items: TaskInstanceItem[] = rows.map((r) => {
    const company = first(r.company);
    return {
      id: r.id,
      title: r.title,
      status: r.status,
      due_at: r.due_at,
      task_date: r.task_date,
      finished_at: r.finished_at,
      lateSince: r.late_since,
      rescheduleCount: resched.get(r.id) ?? 0,
      templateId: r.template_id,
      total_seconds: r.total_seconds,
      kind: first(r.template)?.kind ?? null,
      companyId: r.company_id,
      companyName: company?.name ?? "(empresa removida)",
      companyTradeName: company?.trade_name ?? null,
      collaboratorId: r.collaborator_id,
      collaboratorName: profile.full_name,
    };
  });

  const companies = dedupeCompanies(
    items.map((i) => ({
      id: i.companyId,
      name: i.companyName,
      trade: i.companyTradeName ?? null,
    }))
  );

  const labelsByCompany = Object.fromEntries(labelsMap) as Record<
    string,
    Label[]
  >;

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as "admin" | "consultor" | "colaborador",
        avatarUrl: profile.avatarUrl,
      }}
      title="Minhas tarefas"
      subtitle="Todas as suas tarefas, de todas as empresas."
      back={{ href: "/colaborador", label: "Minhas empresas" }}
    >
      {error ? (
        <div className="rounded-xl border border-red-300/60 bg-red-50 p-6 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          Erro ao carregar tarefas: {error.message}
        </div>
      ) : (
        <TaskInstanceList
          items={items}
          panel="colaborador"
          companies={companies}
          truncated={truncated}
          labelsByCompany={labelsByCompany}
          groupStats={groupStats}
        />
      )}
    </AppShell>
  );
}

// Constrói opções únicas (por id) do filtro de empresa, ordenadas por rótulo,
// carregando o nome fantasia como `hint` (cinza + busca).
function dedupeCompanies(
  rows: { id: string; name: string; trade: string | null }[]
): ComboOption[] {
  const map = new Map<string, { label: string; trade: string | null }>();
  for (const r of rows) {
    if (!map.has(r.id)) map.set(r.id, { label: r.name, trade: r.trade });
  }
  return Array.from(map.entries())
    .map(([value, { label, trade }]) => ({
      value,
      label,
      hint: tradeHint(label, trade) ?? undefined,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
}
