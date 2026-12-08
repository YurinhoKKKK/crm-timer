import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import { STATUS_META } from "@/lib/status";
import { formatDue } from "@/lib/format";
import TaskDetailLink from "@/components/TaskDetailLink";
import TaskFlags from "@/components/TaskFlags";
import LateStageCards from "@/components/late/LateStageCards";
import LateJustifyForm from "@/components/LateJustifyForm";
import { loadRescheduleCounts } from "@/lib/task-due";
import {
  LATE_STAGE_META,
  loadLateCounts,
  loadLateList,
  normalizeLateStage,
  sinceLabel,
  type LateListItem,
} from "@/lib/task-late";

// "Meus atrasos" (0190): as 4 etapas do próprio colaborador, com a lista da
// etapa escolhida. Na etapa "Justificar agora", cada linha traz o campo de
// motivo. Cada tarefa abre o painel de detalhe unificado.
export default async function MeusAtrasosPage({
  searchParams,
}: {
  searchParams: { etapa?: string };
}) {
  const { supabase, profile } = await guardRole([
    "colaborador",
    "admin",
    "consultor",
  ]);

  const stage = normalizeLateStage(searchParams?.etapa);
  const [{ counts, error: countsError }, listRes] = await Promise.all([
    loadLateCounts(supabase, "mine"),
    loadLateList(supabase, "mine", stage),
  ]);
  const error = countsError ?? listRes.error;
  const resched = await loadRescheduleCounts(
    supabase,
    listRes.items.flatMap((i) => (i.id ? [i.id] : []))
  );

  const stageLabel = LATE_STAGE_META[stage].mineLabel;

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as "admin" | "consultor" | "colaborador",
        avatarUrl: profile.avatarUrl,
      }}
      title="Meus atrasos"
      subtitle="Prazos vencidos, justificativas e reprogramações das suas tarefas."
      back={{ href: "/colaborador", label: "Minhas empresas" }}
    >
      {error ? (
        <div className="rounded-xl border border-red-300/60 bg-red-50 p-6 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          Erro ao carregar os atrasos: {error}
        </div>
      ) : (
        <>
          <LateStageCards
            scope="mine"
            counts={counts}
            activeStage={stage}
            hrefFor={(s) => `/colaborador/atrasos?etapa=${s}`}
          />

          <h2 className="mb-3 mt-6 text-sm font-medium text-fg-muted">
            {stageLabel}
            {listRes.truncated ? " (mostrando as 300 primeiras)" : ""}
          </h2>

          {listRes.items.length === 0 ? (
            <div className="rounded-2xl border border-line bg-surface p-10 text-center text-fg-subtle shadow-card">
              {stage === "pendentes"
                ? "Nenhum prazo vencido aguardando justificativa. Tudo em dia por aqui."
                : "Nada nesta etapa no momento."}
            </div>
          ) : (
            <ul className="space-y-3">
              {listRes.items.map((item, idx) => (
                <li
                  key={item.id ?? `removida-${idx}`}
                  className="rounded-xl border border-line bg-surface p-4 shadow-card"
                >
                  <MyLateRow
                    item={item}
                    stage={stage}
                    rescheduleCount={item.id ? resched.get(item.id) ?? 0 : 0}
                  />
                  {stage === "pendentes" && item.id && (
                    <LateJustifyForm taskId={item.id} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </AppShell>
  );
}

function MyLateRow({
  item,
  stage,
  rescheduleCount,
}: {
  item: LateListItem;
  stage: ReturnType<typeof normalizeLateStage>;
  rescheduleCount: number;
}) {
  const meta = STATUS_META[item.status];
  const j = item.justification;
  const cancel = item.cancellation;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {item.id ? (
          <TaskDetailLink
            taskId={item.id}
            className="font-medium text-fg transition hover:text-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
          >
            {item.title}
          </TaskDetailLink>
        ) : (
          <span className="font-medium text-fg">{item.title}</span>
        )}
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${meta.badge}`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
          {meta.label}
        </span>
        {stage !== "canceladas" && (
          <TaskFlags
            status={item.status}
            dueAt={item.dueAtISO}
            finishedAt={item.finishedAtISO}
            lateSince={item.lateSinceISO}
            rescheduleCount={rescheduleCount}
          />
        )}
      </div>
      <p className="mt-1 text-sm text-fg-muted">{item.companyName}</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-subtle">
        <span>
          Prazo: {formatDue(item.dueAtISO)}
          {stage !== "reprogramadas" && stage !== "canceladas" && sinceLabel(item.dueAtISO) && (
            <span className="font-medium text-red-600 dark:text-red-400">
              {" "}
              · vencido {sinceLabel(item.dueAtISO)}
            </span>
          )}
        </span>
        {stage === "concluidas" && item.finishedAtISO && (
          <span>Concluída em {formatDue(item.finishedAtISO)}</span>
        )}
      </div>
      {stage === "canceladas" && cancel && (
        <p className="mt-2 text-xs text-fg-muted">
          {cancel.source === "expiracao_automatica" ? (
            <span>Expirada automaticamente</span>
          ) : (
            <span>
              Cancelada por {cancel.byName ?? "(sem autor)"}
              {cancel.reason ? `: ${cancel.reason}` : ""}
            </span>
          )}
          <span className="text-fg-subtle"> · em {formatDue(cancel.cancelledAtISO)}</span>
        </p>
      )}
      {j && stage !== "pendentes" && stage !== "canceladas" && (
        <div className="mt-2 rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-xs">
          <p className="text-fg-muted">
            <span className="text-fg-subtle">
              Justificativa (prazo {formatDue(j.missedDueAtISO)}):
            </span>{" "}
            {j.reason}
          </p>
          {stage === "aguardando" && (
            <p className="mt-1">
              <span className="text-amber-700 dark:text-amber-300">
                Aguardando ação do consultor (reprogramar ou cancelar)
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
