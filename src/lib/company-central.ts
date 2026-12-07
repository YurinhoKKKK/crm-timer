import type { createClient } from "@/lib/supabase-server";
import type { TaskStatus, TaskKind } from "@/lib/types";
import { formatDuration } from "@/lib/format";
import { avatarUrl } from "@/lib/avatar";
import { withSelf } from "@/lib/people";
import { loadCompanyLabels, type Label } from "@/lib/labels";
import { loadPausedDaysByCompany } from "@/lib/company-pause";
import type { GroupStats } from "@/lib/task-grouping";
import type {
  ClientAccessAuditEntry,
  ClientAccessInfo,
  ClientAccessStatus,
  ClientAccessView,
} from "@/lib/client-portal";
import { perfRoute } from "@/lib/perf";
import { monthStart } from "@/lib/period";
import {
  resolvePeople,
  describeInstanceCreator,
  type CreatorInfo,
  type InstanceTemplate,
} from "@/lib/creator";
import { loadRescheduleCounts } from "@/lib/task-due";

// Central da empresa (Passo 19). Carregador compartilhado por admin e consultor:
// mesma leitura de dados, RLS escopando quem vê o quê. Os agregados pesados
// (contagens, tempo, resumo por colaborador) rodam no banco via RPC, para não
// carregar milhares de instâncias no servidor. A lista de tarefas e o histórico
// usam teto/limite (escala).

type SupabaseServer = Awaited<ReturnType<typeof createClient>>;

export type Period = "hoje" | "7d" | "30d" | "tudo";

// Teto de tarefas carregadas por vez; buscamos CAP+1 para saber se há mais.
const TASK_CAP = 300;

const CENTRAL_TASK_SELECT =
  "id, title, status, due_at, task_date, finished_at, late_since, created_at, total_seconds, completion_note, template_id, collaborator:profiles!task_instances_collaborator_id_fkey(full_name, email, avatar_path), template:task_templates!task_instances_template_id_fkey(created_by, created_at, standard_task_id)";

type Joined<T> = T | T[] | null;
function first<T>(value: Joined<T>): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

// Limites de período em BRT — mesma regra do dashboard, para os números
// baterem (lib/period). `periodStart` filtra tanto task_date (contagens/listas)
// quanto started_at (tempo, no banco); null = todo o período.

export type CentralCompany = {
  id: string;
  name: string;
  tradeName: string | null; // Nome fantasia (companies.trade_name)
  whatsappGroupName: string | null;
  whatsappContactId: string | null;
  createdAt: string;
  creatorName: string | null; // quem cadastrou (null = anterior ao registro)
  creatorAvatarUrl: string | null;
  labels: Label[]; // etiquetas da empresa (herdadas por todas as tarefas)
  // Período do contrato (company_details) — DATA PURA. Alimenta a barra do
  // cabeçalho; null quando não preenchido (a barra some).
  startedOn: string | null;
  endsOn: string | null;
  // Nome do grupo quando a empresa está num grupo PARADO (kind='paused'); null
  // caso contrário. Alimenta a faixa discreta de "cliente parado" na central.
  pausedGroupName: string | null;
  // Dias pausados (contrato) até hoje — alimenta o fim efetivo na barra do
  // cabeçalho. 0 quando não há pausa.
  pausedDays: number;
};

export type CentralPerson = { id: string; name: string; avatarUrl: string | null };

export type CentralOverview = {
  total: number;
  a_fazer: number;
  iniciada: number;
  finalizada: number;
  cancelada: number;
  overdue: number;
  secondsPeriod: number;
  secondsMonth: number;
  secondsAll: number;
  percent: number;
};

export type CentralTaskItem = {
  id: string;
  title: string;
  status: TaskStatus;
  due_at: string | null;
  task_date: string;
  finished_at: string | null;
  lateSince: string | null;
  rescheduleCount: number;
  templateId: string | null;
  created_at: string;
  total_seconds: number;
  collaboratorName: string;
  collaboratorAvatarUrl: string | null;
  completionNote: string | null;
  creator: CreatorInfo; // quem criou a tarefa e se veio da recorrência
};

export type CentralAttentionItem = {
  id: string;
  title: string;
  status: TaskStatus;
  due_at: string | null;
  collaboratorName: string;
  collaboratorAvatarUrl: string | null;
  overdue: boolean;
};

export type CentralCollaboratorRow = {
  id: string;
  name: string;
  avatarUrl: string | null;
  timeLabel: string;
  total: number;
  done: number;
  percent: number;
};

export type StandardOption = { id: string; title: string; kind: TaskKind };
export type PersonOption = { id: string; full_name: string; email: string };

export type CentralData = {
  company: CentralCompany;
  consultants: CentralPerson[];
  // Colaboradores responsáveis (vínculo 0090) — para os chips do cabeçalho.
  collaboratorResponsibles: CentralPerson[];
  overview: CentralOverview;
  tasks: CentralTaskItem[];
  tasksTruncated: boolean;
  // Contagens por template (banco) para o agrupamento da lista de tarefas.
  groupStats: GroupStats[];
  attention: CentralAttentionItem[];
  collaboratorRows: CentralCollaboratorRow[];
  // Para as ações/edição in-loco (Nova tarefa e Tarefas padrão desta empresa).
  standards: StandardOption[];
  currentStandardTasks: { standardId: string; collaboratorId: string }[];
  collaborators: PersonOption[];
  // Ids dos colaboradores RESPONSÁVEIS por esta empresa (âncora 0090). O seletor
  // de "Nova tarefa" só oferece estes; o servidor também valida.
  responsibleIds: string[];
  // Acesso do cliente (passo 30): o que vem aqui depende do CARGO — admin
  // recebe credencial + histórico; consultor recebe apenas se existe/está
  // ativo. Ver ClientAccessView.
  clientAccess: ClientAccessView;
};

export async function loadCompanyCentral(
  supabase: SupabaseServer,
  self: { id: string; full_name: string },
  companyId: string,
  // Intervalo JÁ RESOLVIDO em BRT (data pura): start null = todo o período; end
  // null = aberto até hoje (atalhos). O mês/intervalo trazem os dois limites.
  range: { start: string | null; end: string | null },
  // Decide QUAL consulta de acesso do cliente roda (não é filtro de exibição:
  // a do consultor não tem como devolver token nem hash).
  isAdmin: boolean,
  // true para o cargo CS: o acesso do cliente é admin/consultor; nem consulta
  // (as RPCs client_portal_* recusariam) — a seção não é renderizada.
  skipClientAccess = false
): Promise<{ notFound: boolean; error?: string; data?: CentralData }> {
  const start = range.start;
  const end = range.end;
  const month = monthStart();

  const perf = perfRoute("central da empresa (loadCompanyCentral)");
  const [
    { data: companyData },
    { data: consultantsData },
    { data: overviewData, error: overviewError },
    { data: collabData },
    { data: openData, error: openError },
    { data: closedData, error: closedError },
    { data: statsData },
    { data: standardData },
    { data: assignedData },
    { data: collaboratorsData },
    { data: responsibleData },
    companyLabels,
    { data: clientAccessData },
  ] = await Promise.all([
    // companies_select (RLS) só devolve a empresa se o usuário tiver acesso.
    perf.timed(
      "companies (cabeçalho)",
      supabase
        .from("companies")
        .select(
          "id, name, trade_name, whatsapp_group_name, whatsapp_contact_id, created_at, created_by, company_details(started_on, ends_on), group:company_groups(name, kind)"
        )
        .eq("id", companyId)
        .maybeSingle()
    ),
    perf.timed(
      "company_consultants",
      supabase
        .from("company_consultants")
        .select(
          "consultant:profiles!company_consultants_consultant_id_fkey(id, full_name, email, avatar_path)"
        )
        .eq("company_id", companyId)
    ),
    perf.timed(
      "rpc company_overview",
      supabase.rpc("company_overview", {
        p_company_id: companyId,
        p_start: start,
        p_month_start: month,
        p_end: end ?? undefined,
      })
    ),
    perf.timed(
      "rpc company_collaborator_summary",
      supabase.rpc("company_collaborator_summary", {
        p_company_id: companyId,
        p_start: start,
        p_end: end ?? undefined,
      })
    ),
    // Tarefas em duas leituras: abertas (todas, até o teto) e fechadas
    // recentes — estas viram GRUPOS por tarefa na lista, com as contagens
    // verdadeiras vindas da RPC task_group_stats (agregada no banco).
    perf.timed(
      "task_instances abertas (join profiles+templates)",
      (() => {
        let q = supabase
          .from("task_instances")
          .select(CENTRAL_TASK_SELECT)
          .eq("company_id", companyId)
          .in("status", ["a_fazer", "iniciada"])
          .order("due_at", { ascending: true, nullsFirst: false })
          .limit(TASK_CAP + 1);
        if (start) q = q.gte("task_date", start);
        if (end) q = q.lte("task_date", end);
        return q;
      })()
    ),
    perf.timed(
      "task_instances fechadas (join profiles+templates)",
      (() => {
        let q = supabase
          .from("task_instances")
          .select(CENTRAL_TASK_SELECT)
          .eq("company_id", companyId)
          .in("status", ["finalizada", "cancelada"])
          .order("task_date", { ascending: false })
          .limit(TASK_CAP + 1);
        if (start) q = q.gte("task_date", start);
        if (end) q = q.lte("task_date", end);
        return q;
      })()
    ),
    perf.timed(
      "rpc task_group_stats",
      supabase.rpc("task_group_stats", {
        p_company_id: companyId,
        p_start: start ?? undefined,
        p_end: end ?? undefined,
      })
    ),
    perf.timed(
      "standard_tasks (catálogo)",
      supabase
        .from("standard_tasks")
        .select("id, title, kind")
        // Molde inativo não aparece para ESCOLHER no cadastro/central da empresa.
        // Os vínculos já existentes seguem intactos (ver applyCompanyStandards).
        .eq("active", true)
        .order("title", { ascending: true })
    ),
    perf.timed(
      "task_templates (padrões atribuídas)",
      supabase
        .from("task_templates")
        .select("standard_task_id, collaborator_id")
        .eq("company_id", companyId)
        .eq("active", true)
        .not("standard_task_id", "is", null)
    ),
    perf.timed(
      "profiles (seletor de responsável)",
      supabase
        .from("profiles")
        .select("id, full_name, email")
        .in("role", ["colaborador", "admin"])
        .order("full_name", { ascending: true })
    ),
    // Âncora (0090): responsáveis DECLARADOS desta empresa, p/ filtrar o seletor
    // do cadastro de tarefa (só quem é responsável pode receber tarefa aqui).
    perf.timed(
      "company_collaborators (responsáveis)",
      supabase
        .from("company_collaborators")
        .select(
          "collaborator_id, collaborator:profiles!company_collaborators_collaborator_id_fkey(id, full_name, email, avatar_path)"
        )
        .eq("company_id", companyId)
    ),
    perf.timed("company_labels", loadCompanyLabels(supabase, companyId)),
    // Acesso do cliente (passo 30): a consulta MUDA por cargo. Admin recebe
    // estado + histórico; consultor recebe só dois booleanos, por uma função
    // que nem seleciona o token. Não é a tela que esconde — é a query que não
    // tem como trazer.
    perf.timed(
      "acesso do cliente",
      skipClientAccess
        ? Promise.resolve({ data: null })
        : isAdmin
          ? supabase.rpc("client_portal_admin_view", { p_company: companyId })
          : supabase.rpc("client_portal_status", { p_company: companyId })
    ),
  ]);

  const company = companyData as {
    id: string;
    name: string;
    trade_name: string | null;
    whatsapp_group_name: string | null;
    whatsapp_contact_id: string | null;
    created_at: string;
    created_by: string | null;
    // Embed 1:1 — o PostgREST devolve objeto (ou array em alguns casos); null se
    // a empresa não tem linha em company_details.
    company_details:
      | { started_on: string | null; ends_on: string | null }
      | { started_on: string | null; ends_on: string | null }[]
      | null;
    // Embed do grupo da empresa (FK companies.group_id). Legível por admin,
    // consultor e colaborador desde a 0099. null = "Sem grupo".
    group:
      | { name: string; kind: string }
      | { name: string; kind: string }[]
      | null;
  } | null;
  if (!company) return { notFound: true };

  const details = Array.isArray(company.company_details)
    ? company.company_details[0] ?? null
    : company.company_details;
  const groupRow = first(company.group);
  const pausedGroupName =
    groupRow?.kind === "paused" ? groupRow.name : null;
  // Dias pausados do contrato (fim efetivo na barra do cabeçalho).
  const pausedDays =
    (await loadPausedDaysByCompany(supabase, [companyId])).get(companyId) ?? 0;

  if (overviewError) return { notFound: false, error: overviewError.message };
  const tasksError = openError ?? closedError;
  if (tasksError) return { notFound: false, error: tasksError.message };

  // --- Cabeçalho: consultores ---
  const consultants: CentralPerson[] = [];
  for (const link of (consultantsData as {
    consultant: Joined<{
      id: string;
      full_name: string | null;
      email: string;
      avatar_path: string | null;
    }>;
  }[]) ?? []) {
    const c = first(link.consultant);
    if (c) {
      consultants.push({
        id: c.id,
        name: c.full_name || c.email,
        avatarUrl: avatarUrl(c.avatar_path),
      });
    }
  }

  // --- Indicadores --- (a RPC devolve snake_case; normalizamos para camelCase)
  const raw = (overviewData as Record<string, number>[] | null)?.[0];
  const overview: CentralOverview = {
    total: raw?.total ?? 0,
    a_fazer: raw?.a_fazer ?? 0,
    iniciada: raw?.iniciada ?? 0,
    finalizada: raw?.finalizada ?? 0,
    cancelada: raw?.cancelada ?? 0,
    overdue: raw?.overdue ?? 0,
    secondsPeriod: raw?.seconds_period ?? 0,
    secondsMonth: raw?.seconds_month ?? 0,
    secondsAll: raw?.seconds_all ?? 0,
    percent:
      (raw?.total ?? 0) > 0
        ? Math.round(((raw?.finalizada ?? 0) / (raw?.total ?? 1)) * 100)
        : 0,
  };

  // --- Lista de tarefas (abertas + fechadas recentes; teto em cada leitura) ---
  type CentralTaskRow = {
    id: string;
    title: string;
    status: TaskStatus;
    due_at: string | null;
    task_date: string;
    finished_at: string | null;
    late_since: string | null;
    template_id: string | null;
    created_at: string;
    total_seconds: number;
    completion_note: string | null;
    collaborator: Joined<{
      full_name: string | null;
      email: string;
      avatar_path: string | null;
    }>;
    template: Joined<InstanceTemplate>;
  };
  const openRows = (openData as CentralTaskRow[]) ?? [];
  const closedRows = (closedData as CentralTaskRow[]) ?? [];
  const tasksTruncated =
    openRows.length > TASK_CAP || closedRows.length > TASK_CAP;
  const taskRows = [
    ...openRows.slice(0, TASK_CAP),
    ...closedRows.slice(0, TASK_CAP),
  ];

  // Nome+foto de quem criou (empresa + tarefas), legíveis por qualquer cargo
  // via display_profiles. Uma única chamada em lote.
  const creatorIds: (string | null | undefined)[] = [company.created_by];
  for (const r of taskRows) creatorIds.push(first(r.template)?.created_by);
  // WATERFALL: só começa depois que TODAS as 13 acima terminaram, porque
  // depende dos created_by vindos das tarefas.
  const people = await perf.timed(
    "rpc display_profiles (WATERFALL — 2ª onda)",
    resolvePeople(supabase, creatorIds)
  );
  perf.done();

  // Reagendamentos das tarefas da tela (uma ida ao banco; só conta usuario/legado).
  const rescheduleCounts = await loadRescheduleCounts(
    supabase,
    taskRows.map((r) => r.id)
  );

  const tasks: CentralTaskItem[] = taskRows.map((r) => {
    const collab = first(r.collaborator);
    return {
      id: r.id,
      title: r.title,
      status: r.status,
      due_at: r.due_at,
      task_date: r.task_date,
      finished_at: r.finished_at,
      lateSince: r.late_since,
      rescheduleCount: rescheduleCounts.get(r.id) ?? 0,
      templateId: r.template_id,
      created_at: r.created_at,
      total_seconds: r.total_seconds,
      collaboratorName:
        collab?.full_name || collab?.email || "(sem responsável)",
      collaboratorAvatarUrl: avatarUrl(collab?.avatar_path),
      completionNote: r.completion_note,
      creator: describeInstanceCreator(first(r.template), r.created_at, people),
    };
  });

  // --- Atrasadas / pendentes em destaque (a partir da lista carregada) ---
  // Atraso permanente (0186): aberta com late_since também entra.
  const now = Date.now();
  const attention: CentralAttentionItem[] = tasks
    .filter((t) => t.status === "a_fazer" || t.status === "iniciada")
    .map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      due_at: t.due_at,
      collaboratorName: t.collaboratorName,
      collaboratorAvatarUrl: t.collaboratorAvatarUrl,
      overdue:
        !!t.lateSince || (!!t.due_at && new Date(t.due_at).getTime() < now),
    }))
    .sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      if (!a.due_at) return 1;
      if (!b.due_at) return -1;
      return a.due_at.localeCompare(b.due_at);
    });

  // --- Resumo por colaborador (RPC) ---
  const collaboratorRows: CentralCollaboratorRow[] = (
    (collabData as {
      collaborator_id: string;
      full_name: string | null;
      email: string | null;
      avatar_path: string | null;
      seconds: number;
      total: number;
      done: number;
    }[]) ?? []
  ).map((r) => ({
    id: r.collaborator_id,
    name: r.full_name || r.email || "(sem responsável)",
    avatarUrl: avatarUrl(r.avatar_path),
    timeLabel: formatDuration(r.seconds),
    total: r.total,
    done: r.done,
    percent: r.total > 0 ? Math.round((r.done / r.total) * 100) : 0,
  }));

  // --- Ações: tarefas padrão + responsáveis (com autoatribuição, Passo 14) ---
  const standards = (standardData as StandardOption[]) ?? [];
  const currentStandardTasks = (
    (assignedData as {
      standard_task_id: string | null;
      collaborator_id: string;
    }[]) ?? []
  )
    .filter((a) => a.standard_task_id)
    .map((a) => ({
      standardId: a.standard_task_id as string,
      collaboratorId: a.collaborator_id,
    }));
  const collaborators = withSelf(
    (collaboratorsData as PersonOption[]) ?? [],
    self
  );
  const responsibleRows =
    (responsibleData as {
      collaborator_id: string;
      collaborator: Joined<{
        id: string;
        full_name: string | null;
        email: string;
        avatar_path: string | null;
      }>;
    }[]) ?? [];
  const responsibleIds = responsibleRows.map((r) => r.collaborator_id);
  // Chips do cabeçalho: colaboradores responsáveis com nome + avatar.
  const collaboratorResponsibles: CentralPerson[] = [];
  for (const row of responsibleRows) {
    const c = first(row.collaborator);
    if (c) {
      collaboratorResponsibles.push({
        id: c.id,
        name: c.full_name || c.email,
        avatarUrl: avatarUrl(c.avatar_path),
      });
    }
  }

  // --- Acesso do cliente (passo 30) ---
  const clientAccess: ClientAccessView = isAdmin
    ? (() => {
        const v = clientAccessData as {
          access: ClientAccessInfo | null;
          audit: ClientAccessAuditEntry[];
        } | null;
        return {
          role: "admin" as const,
          access: v?.access ?? null,
          audit: v?.audit ?? [],
        };
      })()
    : {
        role: "consultor" as const,
        status: (clientAccessData as ClientAccessStatus | null) ?? {
          exists: false,
          active: false,
        },
      };

  return {
    notFound: false,
    data: {
      company: {
        id: company.id,
        name: company.name,
        tradeName: company.trade_name ?? null,
        whatsappGroupName: company.whatsapp_group_name,
        whatsappContactId: company.whatsapp_contact_id,
        createdAt: company.created_at,
        creatorName: company.created_by
          ? people.get(company.created_by)?.name ?? null
          : null,
        creatorAvatarUrl: company.created_by
          ? people.get(company.created_by)?.avatarUrl ?? null
          : null,
        labels: companyLabels,
        startedOn: details?.started_on ?? null,
        endsOn: details?.ends_on ?? null,
        pausedGroupName,
        pausedDays,
      },
      consultants,
      collaboratorResponsibles,
      overview,
      tasks,
      tasksTruncated,
      groupStats: (statsData as GroupStats[]) ?? [],
      attention,
      collaboratorRows,
      standards,
      currentStandardTasks,
      collaborators,
      responsibleIds,
      clientAccess,
    },
  };
}
