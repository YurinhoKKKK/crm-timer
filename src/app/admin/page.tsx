import Link from "next/link";
import { guardRole } from "@/components/guardRole";
import { perfRoute } from "@/lib/perf";
import AppShell from "@/components/AppShell";
import type { TaskStatus } from "@/lib/types";
import PeriodPicker from "@/components/PeriodPicker";
import { type CompanyCategoryTime } from "./CategoryTimeByCompanyChart";
import CategoryTimeByCompanyChartLazy from "./CategoryTimeByCompanyChartLazy";
import { STANDARD_KEY } from "@/lib/task-category";
import CollaboratorSummary, {
  type CollaboratorRow,
} from "./CollaboratorSummary";
import AtrasosDashboardCard, {
  type AtrasoTopPerson,
} from "./AtrasosDashboardCard";
import { resolvePeople } from "@/lib/creator";
import {
  resolvePeriodValue,
  periodValueQuery,
  periodPhrase,
  DASHBOARD_PERIOD_CONFIG,
} from "@/lib/period";

type Named = { id: string; name: string };
type Person = {
  id: string;
  full_name: string;
  email: string;
  avatar_path: string | null;
};

const STATUS_CARDS: {
  status: TaskStatus;
  label: string;
  dot: string;
  value: string;
}[] = [
  { status: "a_fazer", label: "A fazer", dot: "bg-fg-subtle", value: "text-fg" },
  { status: "iniciada", label: "Iniciadas", dot: "bg-risd", value: "text-risd" },
  {
    status: "finalizada",
    label: "Finalizadas",
    dot: "bg-emerald-500",
    value: "text-emerald-600 dark:text-emerald-400",
  },
  {
    status: "cancelada",
    label: "Canceladas",
    dot: "bg-fg-subtle",
    value: "text-fg-muted",
  },
];

function formatDuration(totalSeconds: number): string {
  // Ver nota em lib/format.ts: correções manuais para baixo gravam intervalo
  // negativo; num recorte curto o agregado pode somar negativo. Piso em 0.
  if (totalSeconds < 0) totalSeconds = 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours === 0 && minutes === 0) return "0min";
  if (hours === 0) return `${minutes}min`;
  return `${hours}h ${minutes}min`;
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: { periodo?: string; de?: string; ate?: string };
}) {
  const { supabase, profile } = await guardRole(["admin"]);

  const period = resolvePeriodValue(searchParams ?? {}, DASHBOARD_PERIOD_CONFIG);
  const start = period.start;
  const end = period.end;
  const periodQ = periodValueQuery(period);

  // Contagens por status, atrasadas e total/concluídas por responsável são
  // AGREGADAS NO BANCO (task_status_counts / collaborator_task_counts). Antes
  // buscávamos todas as task_instances e contávamos em JS — o PostgREST trunca
  // em 1000 linhas sem avisar, então acima de 1000 tarefas os cards mostravam
  // menos que a verdade (e um recorte curto podia exibir MAIS que o "Tudo").
  // As contagens/atrasadas seguem por task_date/due_at; o TEMPO vem das RPCs
  // time_by_* (time_entries por started_at BRT), que já agregam no banco.
  const perf = perfRoute("/admin (dashboard)");
  const [
    { data: statusData, error: statusError },
    { data: collabCountData, error: collabCountError },
    { data: companiesData },
    { data: collaboratorsData },
    { data: companyTimeData },
    { data: collaboratorTimeData },
    { data: companyCategoryData },
    { data: companyStandardData },
    { data: atrasosData },
  ] = await Promise.all([
    perf.timed(
      "rpc task_status_counts",
      supabase.rpc("task_status_counts", { p_start: start, p_end: end })
    ),
    perf.timed(
      "rpc collaborator_task_counts",
      supabase.rpc("collaborator_task_counts", { p_start: start, p_end: end })
    ),
    perf.timed("companies", supabase.from("companies").select("id, name")),
    // Todos os perfis (não só role=colaborador): admin/consultor que executam
    // tarefas também contam como responsáveis pelo tempo (Passo 14). Os que não
    // executaram nada são filtrados adiante por `total > 0`.
    perf.timed(
      "profiles",
      supabase.from("profiles").select("id, full_name, email, avatar_path")
    ),
    // Tempo TRABALHADO no período (por empresa e por responsável), agregado no
    // banco a partir de time_entries.started_at (BRT). SECURITY INVOKER: admin
    // enxerga tudo pela te_select.
    perf.timed(
      "rpc time_by_company",
      supabase.rpc("time_by_company", { p_start: start, p_end: end })
    ),
    perf.timed(
      "rpc time_by_collaborator",
      supabase.rpc("time_by_collaborator", { p_start: start, p_end: end })
    ),
    // Tempo por (empresa, categoria) — fonte do gráfico "Tempo por empresa"
    // (reforma do cadastro). Só tarefas categorizadas (+ listagem); o resto
    // fica de fora. O card "Tempo total gasto" e o resumo por responsável
    // seguem com o tempo TOTAL (time_by_company/collaborator).
    perf.timed(
      "rpc time_by_company_category",
      supabase.rpc("time_by_company_category", { p_start: start, p_end: end })
    ),
    // Tempo das TAREFAS PADRÃO (diárias sem categoria) por empresa — a faixa
    // opcional do gráfico (botão "Mostrar tarefas padrão"). Fica de fora até
    // ligar; por isso vem numa RPC à parte, sem tocar no caminho atual.
    perf.timed(
      "rpc time_by_company_standard",
      supabase.rpc("time_by_company_standard", { p_start: start, p_end: end })
    ),
    // Quadro "Atrasos" (sem padrão diárias): 3 totais + pessoas que mais atrasam
    // por criador/responsável, numa única ida agregada (migration 0166).
    perf.timed(
      "rpc atrasos_dashboard",
      supabase.rpc("atrasos_dashboard", { p_start: start, p_end: end })
    ),
  ]);
  perf.done();

  const instancesError = statusError ?? collabCountError;
  const companies = (companiesData as Named[]) ?? [];
  const collaborators = (collaboratorsData as Person[]) ?? [];

  const companyName = new Map(companies.map((c) => [c.id, c.name]));

  // Tempo do período (fonte de verdade: time_entries via RPC).
  const companyTime = new Map(
    ((companyTimeData as { company_id: string; seconds: number }[]) ?? []).map(
      (r) => [r.company_id, Number(r.seconds)]
    )
  );
  const collaboratorSeconds = new Map(
    (
      (collaboratorTimeData as { collaborator_id: string; seconds: number }[]) ??
      []
    ).map((r) => [r.collaborator_id, Number(r.seconds)])
  );
  const totalSeconds = Array.from(companyTime.values()).reduce(
    (s, v) => s + v,
    0
  );

  // Contagens por status + atrasadas (linha única do banco).
  const counts = (statusData as
    | {
        total: number;
        a_fazer: number;
        iniciada: number;
        finalizada: number;
        cancelada: number;
        overdue: number;
      }[]
    | null)?.[0];
  const statusCount: Record<TaskStatus, number> = {
    a_fazer: Number(counts?.a_fazer ?? 0),
    iniciada: Number(counts?.iniciada ?? 0),
    finalizada: Number(counts?.finalizada ?? 0),
    cancelada: Number(counts?.cancelada ?? 0),
  };
  const overdue = Number(counts?.overdue ?? 0);

  // Contagens por responsável (total/concluídas) por task_date, do banco; o
  // TEMPO vem do mapa collaboratorSeconds (time_entries).
  const perCollaborator = new Map<string, { total: number; done: number }>(
    (
      (collabCountData as {
        collaborator_id: string;
        total: number;
        done: number;
      }[]) ?? []
    ).map((r) => [
      r.collaborator_id,
      { total: Number(r.total), done: Number(r.done) },
    ])
  );

  // Tempo por empresa QUEBRADO POR CATEGORIA (gráfico da reforma). Agrupa as
  // linhas (empresa, categoria) do banco por empresa; o componente faz Top N,
  // legenda e o detalhamento por clique numa categoria.
  const catByCompany = new Map<string, { category: string; seconds: number }[]>();
  for (const r of (companyCategoryData as
    | { company_id: string; category: string; seconds: number }[]
    | null) ?? []) {
    const s = Number(r.seconds);
    if (s <= 0) continue;
    const list = catByCompany.get(r.company_id) ?? [];
    list.push({ category: r.category, seconds: s });
    catByCompany.set(r.company_id, list);
  }
  const toChartData = (
    byCompany: Map<string, { category: string; seconds: number }[]>
  ): CompanyCategoryTime[] =>
    Array.from(byCompany.entries())
      .map(([id, byCategory]) => ({
        id,
        name: companyName.get(id) ?? "(empresa removida)",
        total: byCategory.reduce((sum, c) => sum + c.seconds, 0),
        byCategory,
      }))
      .filter((d) => d.total > 0)
      .sort((a, b) => b.total - a.total);

  const categoryChartData = toChartData(catByCompany);

  // Mesmo dado + a faixa das tarefas padrão (diárias). O botão do gráfico alterna
  // entre os dois; a faixa é a última série (fica no topo da barra empilhada).
  const standardByCompany = new Map<string, number>(
    ((companyStandardData as { company_id: string; seconds: number }[]) ?? [])
      .map((r) => [r.company_id, Number(r.seconds)])
  );
  const catWithStandard = new Map<
    string,
    { category: string; seconds: number }[]
  >();
  for (const [id, list] of Array.from(catByCompany.entries())) {
    catWithStandard.set(id, [...list]);
  }
  for (const [id, secs] of Array.from(standardByCompany.entries())) {
    if (secs <= 0) continue;
    const list = catWithStandard.get(id) ?? [];
    list.push({ category: STANDARD_KEY, seconds: secs });
    catWithStandard.set(id, list);
  }
  const categoryChartDataWithStandard = toChartData(catWithStandard);

  const collaboratorRows: CollaboratorRow[] = collaborators
    .map((p) => {
      const stats = perCollaborator.get(p.id) ?? { total: 0, done: 0 };
      // Tempo do responsável no período vem de time_entries (RPC). Pode haver
      // quem trabalhou no período em tarefa datada fora dele (seconds > 0,
      // total 0) — entra no resumo mesmo assim.
      const seconds = collaboratorSeconds.get(p.id) ?? 0;
      return {
        id: p.id,
        name: p.full_name || p.email,
        avatarPath: p.avatar_path,
        seconds,
        total: stats.total,
        done: stats.done,
        percent: stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0,
      };
    })
    .filter((r) => r.total > 0 || r.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds)
    .map(({ seconds, ...r }) => ({
      ...r,
      timeLabel: formatDuration(seconds),
    }));

  // --- Quadro "Atrasos" (migration 0166) ---
  type RawAtrasoPerson = { id: string; late: number; total: number; on_time_pct: number };
  const atrasos = (atrasosData as {
    totals: { completed_late: number; open_overdue: number; expired: number };
    creators: RawAtrasoPerson[];
    responsibles: RawAtrasoPerson[];
  } | null) ?? {
    totals: { completed_late: 0, open_overdue: 0, expired: 0 },
    creators: [],
    responsibles: [],
  };
  const atrasoPeople = await resolvePeople(supabase, [
    ...atrasos.creators.map((r) => r.id),
    ...atrasos.responsibles.map((r) => r.id),
  ]);
  const toTop = (r: RawAtrasoPerson): AtrasoTopPerson => {
    const p = atrasoPeople.get(r.id);
    return {
      id: r.id,
      name: p?.name ?? "(sem nome)",
      avatarUrl: p?.avatarUrl ?? null,
      late: Number(r.late),
      onTimePct: Number(r.on_time_pct ?? 0),
    };
  };
  const atrasoTotals = {
    completedLate: Number(atrasos.totals?.completed_late ?? 0),
    openOverdue: Number(atrasos.totals?.open_overdue ?? 0),
    expired: Number(atrasos.totals?.expired ?? 0),
  };
  const atrasoCreators = atrasos.creators.map(toTop);
  const atrasoResponsibles = atrasos.responsibles.map(toTop);

  return (
    <AppShell
      user={{ name: profile.full_name, role: "admin", avatarUrl: profile.avatarUrl }}
      title="Dashboard"
      subtitle={`Bem-vindo, ${profile.full_name}`}
    >
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-fg-muted">
          Visão geral · {periodPhrase(period)}
        </h2>
        <PeriodPicker value={period} config={DASHBOARD_PERIOD_CONFIG} />
      </div>

      {instancesError ? (
        <div className="rounded-xl border border-red-300/60 bg-red-50 p-6 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          Erro ao carregar os dados: {instancesError.message}
        </div>
      ) : (
        <>
          {/* Critério das tarefas por período (prazo + atrasadas em aberto). */}
          <p className="mb-2 text-xs text-fg-subtle">
            Tarefas com prazo no período + atrasadas em aberto
          </p>
          {/* Cards por status (clicáveis) */}
          <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STATUS_CARDS.map((card) => (
              <Link
                key={card.status}
                href={`/admin/instancias?status=${card.status}&${periodQ}`}
                className="group rounded-xl border border-line bg-surface p-5 shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              >
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${card.dot}`} />
                  <p className="text-sm text-fg-muted">{card.label}</p>
                </div>
                <p
                  className={`mt-2 font-mono text-3xl font-semibold tabular-nums ${card.value}`}
                >
                  {statusCount[card.status]}
                </p>
                <p className="mt-2 text-xs text-fg-subtle transition group-hover:text-risd">
                  Ver tarefas →
                </p>
              </Link>
            ))}
          </div>

          {/* Métricas extras */}
          <div className="mb-6 grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-line bg-surface p-5 shadow-card">
              <p className="text-sm text-fg-muted">Tempo total gasto</p>
              <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-fg">
                {formatDuration(totalSeconds)}
              </p>
            </div>
            <Link
              href={`/admin/instancias?status=atrasadas&${periodQ}`}
              className="group rounded-xl border border-line bg-surface p-5 shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${
                    overdue > 0 ? "bg-red-500" : "bg-fg-subtle"
                  }`}
                />
                <p className="text-sm text-fg-muted">Tarefas atrasadas</p>
              </div>
              <p
                className={`mt-2 font-mono text-3xl font-semibold tabular-nums ${
                  overdue > 0
                    ? "text-red-600 dark:text-red-400"
                    : "text-fg"
                }`}
              >
                {overdue}
              </p>
              <p className="mt-2 text-xs text-fg-subtle transition group-hover:text-risd">
                Ver tarefas →
              </p>
            </Link>
          </div>

          {/* Ranking de empresas por tempo */}
          <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
            <h3 className="mb-4 text-sm font-semibold text-fg">
              Tempo por empresa
            </h3>
            <CategoryTimeByCompanyChartLazy
              data={categoryChartData}
              dataWithStandard={categoryChartDataWithStandard}
              start={start}
              end={end}
            />
          </section>

          {/* Resumo por colaborador */}
          <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
            <h3 className="mb-4 text-sm font-semibold text-fg">
              Resumo por responsável
            </h3>
            <CollaboratorSummary rows={collaboratorRows} periodQuery={periodQ} />
          </section>

          {/* Atrasos (quadro resumido → tela /admin/atrasos) */}
          <AtrasosDashboardCard
            totals={atrasoTotals}
            creators={atrasoCreators}
            responsibles={atrasoResponsibles}
            periodQuery={periodQ}
          />

          {/* Atrasos do time (0190): justificativas de prazos vencidos → /atrasos-equipe */}
          <Link
            href="/atrasos-equipe"
            className="group mt-6 flex items-center justify-between rounded-xl border border-line bg-surface p-5 shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop"
          >
            <div>
              <p className="text-sm font-semibold text-fg">Atrasos do time</p>
              <p className="mt-1 text-xs text-fg-subtle">
                Prazos vencidos sem justificativa, justificativas novas, reprogramadas e concluídas com atraso
              </p>
            </div>
            <span className="text-xs text-fg-subtle transition group-hover:text-risd">
              Abrir →
            </span>
          </Link>

          {/* Reconciliação da agenda (Google→CRM) → tela /admin/reconciliacao-agenda */}
          <Link
            href="/admin/reconciliacao-agenda"
            className="group mt-6 flex items-center justify-between rounded-xl border border-line bg-surface p-5 shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop"
          >
            <div>
              <p className="text-sm font-semibold text-fg">Reconciliação da Agenda</p>
              <p className="mt-1 text-xs text-fg-subtle">
                Reuniões do CRM que mudaram no Google, aguardando a sua revisão
              </p>
            </div>
            <span className="text-xs text-fg-subtle transition group-hover:text-risd">
              Abrir →
            </span>
          </Link>

          {/* Transferência automática Digisac → tela /admin/digisac-transferencias */}
          <Link
            href="/admin/digisac-transferencias"
            className="group mt-4 flex items-center justify-between rounded-xl border border-line bg-surface p-5 shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop"
          >
            <div>
              <p className="text-sm font-semibold text-fg">Transferências Digisac</p>
              <p className="mt-1 text-xs text-fg-subtle">
                Chamados de cliente enviados ao colaborador responsável, com o resultado de cada um
              </p>
            </div>
            <span className="text-xs text-fg-subtle transition group-hover:text-risd">
              Abrir →
            </span>
          </Link>
        </>
      )}
    </AppShell>
  );
}
