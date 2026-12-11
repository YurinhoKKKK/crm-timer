import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import CompanySummaryGrid, {
  type CompanyCardItem,
} from "@/components/CompanySummaryGrid";
import { loadAllLabelsByCompany } from "@/lib/labels";
import { loadCompanyNoteCounts } from "@/lib/notes";
import { loadStartedOnByCompany } from "@/lib/company-details";
import { loadCompanyGroups, loadCompanyGroupMap } from "@/lib/company-groups";
import { loadAttendanceContext } from "@/lib/attendance";
import { loadResponsibleChipsByCompany } from "@/lib/people";
import { perfRoute } from "@/lib/perf";
import LateStageCards from "@/components/late/LateStageCards";
import LatePendingModal from "@/components/LatePendingModal";
import { loadLateCounts, loadLateList } from "@/lib/task-late";
import WorkTabs, { type WorkTab } from "@/components/colaborador/WorkTabs";
import PersonalBoard, {
  type CompanyOption,
  type PersonOption,
} from "@/components/personal/PersonalBoard";
import { loadMyTeamCompanyIds, loadPersonalSpace } from "@/lib/personal";

type CompanyCountRow = {
  company_id: string;
  company_name: string | null;
  in_portfolio: boolean;
  total: number;
  done: number;
  pending: number;
  overdue: number;
  due_soon: number;
};

export default async function ColaboradorPage({
  searchParams,
}: {
  searchParams?: { aba?: string; pessoa?: string; item?: string };
}) {
  const { supabase, profile } = await guardRole([
    "colaborador",
    "admin",
    "consultor",
  ]);

  // Aba Pessoal (0194): admin pode ver o espaço de qualquer pessoa (?pessoa=);
  // os demais sempre veem o próprio. ?aba=/?item= vêm do sino e de links.
  const personalOwnerId =
    profile.role === "admin" && searchParams?.pessoa
      ? searchParams.pessoa
      : profile.id;
  const openItemId = searchParams?.item ?? null;
  const urlHasSignal = Boolean(
    searchParams?.aba || searchParams?.pessoa || searchParams?.item
  );
  const initialTab: WorkTab =
    searchParams?.aba === "pessoal" || searchParams?.pessoa || searchParams?.item
      ? "pessoal"
      : "empresas";

  const perf = perfRoute("/colaborador (Meu Trabalho)");
  // Mudança de âncora (0090): o painel lista as empresas em que a pessoa é
  // RESPONSÁVEL (carteira declarada), não mais toda empresa em que tem tarefa.
  // Exceção para não sumir trabalho: empresa com tarefa EM ABERTO continua
  // aparecendo mesmo sem vínculo, marcada como "fora da carteira". A RPC agrega
  // NO BANCO (não conta linhas em JS, que trunca em 1000) e devolve in_portfolio.
  const [
    { data: countData, error },
    labelsByCompany,
    noteCounts,
    startedOnByCompany,
    groups,
    groupByCompany,
    attendanceCtx,
    lateCountsRes,
    latePendingRes,
  ] = await Promise.all([
    perf.timed(
      "rpc collaborator_portfolio (do usuário)",
      supabase.rpc("collaborator_portfolio", {
        p_collaborator: profile.id,
      })
    ),
    perf.timed("company_labels (paralela)", loadAllLabelsByCompany(supabase)),
    // Contagem de anotações por empresa (balão de atalho). Escopo = RLS
    // cn_select (as empresas onde o colaborador tem tarefa).
    perf.timed("rpc company_note_counts", loadCompanyNoteCounts(supabase)),
    // Início do contrato por empresa (etiqueta derivada "Cliente Novo"), numa
    // consulta só. RLS cd_select = as empresas onde o colaborador tem tarefa.
    perf.timed("company_details started_on", loadStartedOnByCompany(supabase)),
    // Grupos (legíveis desde a 0099) e empresa → grupo. Antes as paradas sumiam
    // do painel; agora aparecem na sua seção. A RLS de companies não muda — o
    // mapa cobre todas as empresas do portfólio (carteira ∪ tarefa em aberto).
    perf.timed("company_groups (seções)", loadCompanyGroups(supabase)),
    perf.timed("companies group_id (mapa)", loadCompanyGroupMap(supabase)),
    // Cronômetro de atendimento (calibração): só retorna dados p/ quem tem a flag.
    perf.timed("attendance_context", loadAttendanceContext(supabase, profile.id)),
    // Meus atrasos (0190): as 4 etapas agregadas no banco + as pendências
    // (lista da janela de cobrança), na mesma onda.
    perf.timed("rpc late_counts (mine)", loadLateCounts(supabase, "mine")),
    perf.timed(
      "rpc late_list (pendencias)",
      loadLateList(supabase, "mine", "pendentes")
    ),
  ]);
  perf.done();

  const companies = ((countData as CompanyCountRow[]) ?? [])
    .map((r) => ({
      id: r.company_id,
      name: r.company_name ?? "(empresa)",
      inPortfolio: r.in_portfolio,
      total: Number(r.total),
      done: Number(r.done),
      pending: Number(r.pending),
      overdue: Number(r.overdue),
      dueSoon: Number(r.due_soon),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

  // Balões de responsáveis (consultores + colaboradores) — uma ida agregada
  // (RPC company_responsibles), escopada às empresas que o colaborador alcança.
  const responsibleChips = await loadResponsibleChipsByCompany(
    supabase,
    companies.map((c) => c.id)
  );

  // Mapa lateral id→nome fantasia (mesma RLS do usuário); a RPC
  // collaborator_portfolio não devolve trade_name, então o grid recebe o fantasia
  // por aqui (campo tradeName dos itens → busca/exibição em cinza no grid).
  const { data: tradeRows } = await supabase
    .from("companies")
    .select("id, name, trade_name");
  const tradeByCompany: Record<string, string | null> = Object.fromEntries(
    (
      (tradeRows as { id: string; name: string; trade_name: string | null }[] | null) ??
      []
    ).map((r) => [r.id, r.trade_name])
  );

  // Aba Pessoal (0194): o espaço do dono escolhido + pessoas internas (RPC da
  // 0195) para o "criar para um colega" e o seletor do admin. A lista de
  // empresas de referência reusa a consulta acima (mesma RLS do usuário).
  const [personalSpace, peopleRes, personalTeamIds] = await Promise.all([
    loadPersonalSpace(
      supabase,
      profile.id,
      personalOwnerId,
      profile.role === "admin"
    ),
    supabase.rpc("personal_people_options"),
    loadMyTeamCompanyIds(supabase, profile.id),
  ]);
  const personalPeople: PersonOption[] = (
    (peopleRes.data as
      | { id: string; full_name: string | null; email: string | null }[]
      | null) ?? []
  ).map((p) => ({
    id: p.id,
    name: (p.full_name ?? "").trim() || p.email || "(sem nome)",
  }));
  const personalOwnerName =
    personalPeople.find((p) => p.id === personalOwnerId)?.name ??
    profile.full_name;
  const companyOptions: CompanyOption[] = (
    (tradeRows as { id: string; name: string }[] | null) ?? []
  )
    .map((r) => ({ id: r.id, name: r.name }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as "admin" | "consultor" | "colaborador",
        avatarUrl: profile.avatarUrl,
      }}
      title="Meu trabalho"
      subtitle={`Bem-vindo, ${profile.full_name}`}
    >
      {/* Abas (0194): "Empresas" é a tela de sempre, intacta; "Pessoal" é o
          espaço de tarefas livres, lembretes e checklists. Os dois conteúdos
          são renderizados aqui e a casca cliente alterna a visibilidade. */}
      <WorkTabs
        initialTab={initialTab}
        urlHasSignal={urlHasSignal}
        empresas={
          <>
      {/* Meus atrasos (0190): as 4 etapas, clicáveis (estilo dos cards do
          Dashboard). A janela de cobrança abre quando há pendência; "Depois"
          adia e ela volta na próxima entrada no painel. */}
      <section className="mb-6">
        <h2 className="mb-3 text-sm font-medium text-fg-muted">Meus atrasos</h2>
        <LateStageCards
          scope="mine"
          compact
          counts={lateCountsRes.counts}
          hrefFor={(s) => `/colaborador/atrasos?etapa=${s}`}
        />
      </section>
      <LatePendingModal
        items={latePendingRes.items.flatMap((i) =>
          i.id
            ? [
                {
                  id: i.id,
                  title: i.title,
                  companyName: i.companyName,
                  dueAtISO: i.dueAtISO,
                },
              ]
            : []
        )}
      />
      {error ? (
        <div className="rounded-xl border border-red-300/60 bg-red-50 p-6 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          Erro ao carregar suas tarefas: {error.message}
        </div>
      ) : companies.length === 0 ? (
        <div className="rounded-2xl border border-line bg-surface p-12 text-center text-fg-subtle shadow-card">
          Você ainda não é responsável por nenhuma empresa.
        </div>
      ) : (
        <CompanySummaryGrid
          viewerId={profile.id}
          viewerIsAdmin={profile.role === "admin"}
          notesHrefSuffix="#anotacoes"
          groups={groups}
          collapseKey="crm:colaborador:grupos-recolhidos"
          attendance={
            attendanceCtx.enabled
              ? {
                  todayByCompany: attendanceCtx.todayByCompany,
                  open: attendanceCtx.open,
                }
              : undefined
          }
          items={companies.map(
            (c): CompanyCardItem => ({
              id: c.id,
              name: c.name,
              tradeName: tradeByCompany[c.id] ?? null,
              href: `/colaborador/${c.id}`,
              done: c.done,
              total: c.total,
              pending: c.pending,
              overdue: c.overdue,
              dueSoon: c.dueSoon,
              labels: labelsByCompany.get(c.id) ?? [],
              noteCount: noteCounts.get(c.id) ?? 0,
              startedOn: startedOnByCompany.get(c.id) ?? null,
              outOfPortfolio: !c.inPortfolio,
              groupId: groupByCompany.get(c.id) ?? null,
              consultants: responsibleChips.get(c.id)?.consultants ?? [],
              collaborators: responsibleChips.get(c.id)?.collaborators ?? [],
            })
          )}
        />
      )}
          </>
        }
        pessoal={
          personalSpace.error ? (
            <div className="rounded-xl border border-red-300/60 bg-red-50 p-6 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
              Erro ao carregar o espaço pessoal: {personalSpace.error}
            </div>
          ) : (
            <PersonalBoard
              viewerId={profile.id}
              viewerIsAdmin={profile.role === "admin"}
              ownerId={personalOwnerId}
              ownerName={personalOwnerName}
              people={personalPeople}
              companies={companyOptions}
              open={personalSpace.open}
              done={personalSpace.done}
              extra={personalSpace.extra}
              doneHasMore={personalSpace.doneHasMore}
              openItemId={openItemId}
              teamCompanyIds={personalTeamIds}
            />
          )
        }
      />
    </AppShell>
  );
}
