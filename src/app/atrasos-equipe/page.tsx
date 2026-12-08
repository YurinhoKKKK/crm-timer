import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import { STATUS_META } from "@/lib/status";
import { formatDue } from "@/lib/format";
import Person from "@/components/Person";
import TaskDetailLink from "@/components/TaskDetailLink";
import TaskFlags from "@/components/TaskFlags";
import LateStageCards from "@/components/late/LateStageCards";
import TeamLateControls from "./TeamLateControls";
import TeamLateRowActions from "./TeamLateRowActions";
import { tradeHint } from "@/lib/company-name";
import type { ComboOption } from "@/components/Combobox";
import {
  LATE_STAGE_META,
  loadLateCounts,
  loadLateList,
  normalizeLateStage,
  sinceLabel,
  type LateListItem,
  type LateStage,
} from "@/lib/task-late";

// "Atrasos do time" (0190): visão do consultor (empresas dele) e do admin
// (todas, inclusive as sem consultor). As 4 etapas + lista com a
// justificativa e as ações: marcar como vista, alterar prazo (fluxo atual,
// com motivo) e cancelar tarefa. Filtra por colaborador e por empresa.
export default async function AtrasosEquipePage({
  searchParams,
}: {
  searchParams: { etapa?: string; colab?: string; empresa?: string };
}) {
  const { supabase, profile } = await guardRole(["admin", "consultor"]);

  const stage = normalizeLateStage(searchParams?.etapa);
  const collaboratorId = searchParams?.colab || null;
  const companyId = searchParams?.empresa || null;
  const filters = { collaboratorId, companyId };

  const [{ counts, error: countsError }, listRes, companiesRes, peopleRes] =
    await Promise.all([
      loadLateCounts(supabase, "team", filters),
      loadLateList(supabase, "team", stage, filters),
      // RLS escopa: admin vê todas; consultor só as empresas dele.
      supabase.from("companies").select("id, name, trade_name").order("name"),
      // Responsáveis no ALCANCE de quem pede (0192): admin = usuários
      // internos; consultor = só quem tem tarefa nas empresas dele.
      supabase.rpc("late_filter_options"),
    ]);
  const error = countsError ?? listRes.error;

  const companyOptions: ComboOption[] = (
    (companiesRes.data as { id: string; name: string; trade_name: string | null }[]) ??
    []
  ).map((c) => ({
    value: c.id,
    label: c.name,
    hint: tradeHint(c.name, c.trade_name) ?? undefined,
  }));
  const collaboratorOptions: ComboOption[] = (
    (peopleRes.data as { id: string; full_name: string | null; email: string }[] | null) ?? []
  ).map((p) => ({ value: p.id, label: p.full_name?.trim() || p.email }));

  // Preserva os filtros ao trocar de etapa.
  const hrefFor = (s: LateStage) => {
    const params = new URLSearchParams();
    params.set("etapa", s);
    if (collaboratorId) params.set("colab", collaboratorId);
    if (companyId) params.set("empresa", companyId);
    return `/atrasos-equipe?${params.toString()}`;
  };

  const backHref = profile.role === "admin" ? "/admin" : "/consultor";

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as "admin" | "consultor",
        avatarUrl: profile.avatarUrl,
      }}
      title="Atrasos do time"
      subtitle="Prazos vencidos, justificativas dos responsáveis e reprogramações."
      back={{ href: backHref, label: profile.role === "admin" ? "Dashboard" : "Painel" }}
    >
      {error ? (
        <div className="rounded-xl border border-red-300/60 bg-red-50 p-6 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          Erro ao carregar os atrasos: {error}
        </div>
      ) : (
        <>
          <LateStageCards
            scope="team"
            counts={counts}
            activeStage={stage}
            hrefFor={hrefFor}
          />

          <div className="mt-6">
            <TeamLateControls
              collaborators={collaboratorOptions}
              companies={companyOptions}
            />
          </div>

          <h2 className="mb-3 mt-1 text-sm font-medium text-fg-muted">
            {LATE_STAGE_META[stage].teamLabel}
            {listRes.truncated ? " (mostrando as 300 primeiras)" : ""}
          </h2>

          {listRes.items.length === 0 ? (
            <div className="rounded-2xl border border-line bg-surface p-10 text-center text-fg-subtle shadow-card">
              Nada nesta etapa com os filtros atuais.
            </div>
          ) : (
            <ul className="space-y-3">
              {listRes.items.map((item) => (
                <li
                  key={item.id}
                  className="rounded-xl border border-line bg-surface p-4 shadow-card"
                >
                  <TeamLateRow item={item} stage={stage} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </AppShell>
  );
}

function TeamLateRow({
  item,
  stage,
}: {
  item: LateListItem;
  stage: LateStage;
}) {
  const meta = STATUS_META[item.status];
  const j = item.justification;
  const cancel = item.cancellation;
  const open =
    !!item.id && (item.status === "a_fazer" || item.status === "iniciada");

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
          // Tarefa já excluída: a linha histórica fica, sem link.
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
          />
        )}
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-fg-muted">
        <span>{item.companyName}</span>
        <span aria-hidden="true">·</span>
        <Person
          name={item.collaboratorName}
          avatarUrl={item.collaboratorAvatarUrl}
          size={18}
        />
      </p>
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

      {/* Origem do cancelamento: "Cancelada por X: motivo" ou expiração. */}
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

      {stage !== "canceladas" && j ? (
        <div className="mt-2 rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-xs">
          <p className="text-fg-muted">
            <span className="text-fg-subtle">
              Justificativa (prazo {formatDue(j.missedDueAtISO)}):
            </span>{" "}
            {j.reason}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-fg-subtle">
            <Person name={j.byName} avatarUrl={j.byAvatarUrl} size={16} />
            <span>em {formatDue(j.atISO)}</span>
            {j.context === "ao_finalizar" && (
              <span className="rounded-full border border-line bg-surface px-1.5 py-0.5">
                Ao finalizar
              </span>
            )}
          </p>
        </div>
      ) : stage === "pendentes" ? (
        <p className="mt-2 text-xs font-medium text-red-600 dark:text-red-400">
          Sem justificativa do responsável até agora.
        </p>
      ) : null}

      {item.id && <TeamLateRowActions taskId={item.id} taskOpen={open} />}
    </div>
  );
}
