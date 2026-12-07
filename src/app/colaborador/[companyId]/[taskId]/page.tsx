import { notFound } from "next/navigation";
import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import type { TaskStatus } from "@/lib/types";
import CreatorMeta from "@/components/CreatorMeta";
import LabelChips from "@/components/LabelChips";
import ListingSummary from "@/components/ListingSummary";
import { loadCompanyLabels } from "@/lib/labels";
import { loadListingByTemplate, loadListingResults } from "@/lib/listing";
import {
  resolvePeople,
  describeInstanceCreator,
  type InstanceTemplate,
} from "@/lib/creator";
import Timer from "./Timer";
import TaskRichContent from "@/components/TaskRichContent";
import { buildTaskRichViews } from "@/lib/task-content";
import { loadDueChangeHistory } from "@/lib/task-due";
import TaskDueHistory from "@/components/TaskDueHistory";
import TaskLateJustifications from "@/components/TaskLateJustifications";
import { loadTaskJustifications } from "@/lib/task-late";
import type { TaskKind } from "@/lib/types";

// Template com os campos extras do atraso (0190): padrão diária nunca pede
// justificativa.
type TplRow = InstanceTemplate & {
  from_standard: boolean | null;
  kind: TaskKind;
};

type TaskRow = {
  id: string;
  title: string;
  description: string | null;
  description_attachments: unknown;
  instructions: string | null;
  status: TaskStatus;
  due_at: string | null;
  finished_at: string | null;
  late_since: string | null;
  total_seconds: number;
  completion_note: string | null;
  completion_attachments: unknown;
  company_id: string;
  template_id: string | null;
  created_at: string;
  company: { name: string } | { name: string }[] | null;
  template: TplRow | TplRow[] | null;
};

function first<T>(value: T | T[] | null): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

function formatDue(due: string | null): string {
  if (!due) return "Sem prazo";
  return new Date(due).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default async function TarefaPage({
  params,
}: {
  params: { companyId: string; taskId: string };
}) {
  const { companyId, taskId } = params;
  const { supabase, profile } = await guardRole([
    "colaborador",
    "admin",
    "consultor",
  ]);

  const { data: taskData } = await supabase
    .from("task_instances")
    .select(
      "id, title, description, description_attachments, instructions, status, due_at, finished_at, late_since, total_seconds, completion_note, completion_attachments, company_id, template_id, created_at, company:companies!task_instances_company_id_fkey(name), template:task_templates!task_instances_template_id_fkey(created_by, created_at, standard_task_id, from_standard, kind)"
    )
    .eq("id", taskId)
    .eq("collaborator_id", profile.id)
    .maybeSingle();

  const task = taskData as TaskRow | null;
  if (!task) notFound();

  // Transparência: quem criou a tarefa e quando (e se veio da recorrência).
  const template = first(task.template);
  const people = await resolvePeople(supabase, [template?.created_by]);
  const creator = describeInstanceCreator(template, task.created_at, people);

  // Recupera um intervalo aberto (sem ended_at) para retomar o cronômetro.
  const { data: openEntry } = await supabase
    .from("time_entries")
    .select("started_at")
    .eq("task_id", taskId)
    .eq("collaborator_id", profile.id)
    .is("ended_at", null)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const company = first(task.company);
  // Etiquetas herdadas da empresa (exibidas no detalhe da tarefa).
  const labels = await loadCompanyLabels(supabase, task.company_id);

  // Se a tarefa vier de uma listagem de marcas (passo 22), carrega os detalhes
  // e, se já finalizada, os resultados (links/justificativas) capturados.
  const listing = task.template_id
    ? await loadListingByTemplate(supabase, task.template_id)
    : null;
  const listingResults =
    listing && task.status === "finalizada"
      ? await loadListingResults(supabase, task.id)
      : [];

  // Descrição e resumo prontos para exibir (HTML sanitizado + anexos com URL
  // assinada; texto puro antigo continua texto). Uma ida só ao Storage.
  const [descriptionView, completionView] = await buildTaskRichViews(supabase, [
    { content: task.description, attachments: task.description_attachments },
    { content: task.completion_note, attachments: task.completion_attachments },
  ]);
  const hasDescription =
    !!descriptionView.html ||
    !!descriptionView.text ||
    descriptionView.attachments.length > 0;

  // Histórico de prazos (0186) + justificativas de atraso (0190).
  const [dueChanges, justifications] = await Promise.all([
    loadDueChangeHistory(supabase, task.id),
    loadTaskJustifications(supabase, task.id),
  ]);

  // Motivo do atraso obrigatório ao finalizar (0190/0191): tarefa aberta e
  // vencida, não padrão diária, sem justificativa para o due_at ATUAL. O
  // banco (gatilho da 0191) é a garantia; aqui a tela coleta o motivo.
  const isOpen = task.status === "a_fazer" || task.status === "iniciada";
  const isDailyStandard =
    !!template && !!template.from_standard && template.kind === "diaria";
  let lateReasonRequired = false;
  if (
    isOpen &&
    !isDailyStandard &&
    task.due_at &&
    new Date(task.due_at).getTime() < Date.now()
  ) {
    const { data: justified } = await supabase
      .from("task_late_justifications")
      .select("id")
      .eq("task_id", task.id)
      .eq("missed_due_at", task.due_at)
      .maybeSingle();
    lateReasonRequired = !justified;
  }

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as "admin" | "consultor" | "colaborador",
        avatarUrl: profile.avatarUrl,
      }}
      title={task.title}
      back={{
        href: `/colaborador/${companyId}`,
        label: company?.name ?? "Empresa",
      }}
    >
      <div className="mx-auto max-w-2xl">
        <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
          {labels.length > 0 && <LabelChips labels={labels} className="mb-4" />}
          <dl className="space-y-4 text-sm">
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
                Prazo
              </dt>
              <dd className="mt-0.5 text-fg">{formatDue(task.due_at)}</dd>
            </div>
            {(dueChanges.length > 0 || task.late_since) && (
              <div>
                <TaskDueHistory
                  currentDueAtISO={task.due_at}
                  changes={dueChanges}
                />
              </div>
            )}
            {justifications.length > 0 && (
              <div>
                <TaskLateJustifications items={justifications} />
              </div>
            )}
            {hasDescription && (
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
                  Descrição
                </dt>
                <dd className="mt-0.5">
                  <TaskRichContent
                    view={descriptionView}
                    textClassName="whitespace-pre-wrap text-sm text-fg-muted"
                  />
                </dd>
              </div>
            )}
            {task.instructions && (
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
                  Instruções
                </dt>
                <dd className="mt-0.5 whitespace-pre-wrap text-fg-muted">
                  {task.instructions}
                </dd>
              </div>
            )}
          </dl>
          <div className="mt-4 border-t border-line pt-3">
            <CreatorMeta
              label="Criada por"
              who={creator.who}
              whoAvatarUrl={creator.whoAvatarUrl}
              whenISO={creator.whenISO}
              fromStandard={creator.fromStandard}
              systemGenerated={creator.systemGenerated}
              hasOrigin={creator.hasOrigin}
            />
          </div>
        </section>

        {listing && <ListingSummary listing={listing} className="mb-6" />}

        <Timer
          userId={profile.id}
          taskId={task.id}
          companyId={task.company_id}
          status={task.status}
          totalSeconds={task.total_seconds}
          openStartedAt={openEntry?.started_at ?? null}
          lateReasonRequired={lateReasonRequired}
          completionView={completionView}
          listing={
            listing
              ? { brands: listing.brands, marketplaces: listing.marketplaces }
              : null
          }
          listingResults={listingResults}
        />
      </div>
    </AppShell>
  );
}
