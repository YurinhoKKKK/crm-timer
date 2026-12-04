import Link from "next/link";
import Avatar from "@/components/Avatar";
import ResponsibleChips from "@/components/ResponsibleChips";
import PeriodPicker from "@/components/PeriodPicker";
import {
  periodValueQuery,
  periodPhrase,
  type PeriodValue,
  CENTRAL_PERIOD_CONFIG,
} from "@/lib/period";
import NewTaskForm from "@/app/admin/tarefas/NewTaskForm";
import CompanyTaskList from "./CompanyTaskList";
import ClientAccessManager from "./ClientAccessManager";
import CompanyActivityFeed from "./CompanyActivityFeed";
import CreatorMeta from "@/components/CreatorMeta";
import ContractBar from "@/components/ContractBar";
import PausedCompanyBanner from "@/components/company-groups/PausedCompanyBanner";
import LabelChips from "@/components/LabelChips";
import NewClientChip from "@/components/NewClientChip";
import TaskDetailLink from "@/components/TaskDetailLink";
import { STATUS_META } from "@/lib/status";
import { formatDuration, formatDue } from "@/lib/format";
import { btnSecondary } from "@/lib/ui";
import type { CentralData } from "@/lib/company-central";

// Card numérico dos indicadores (block 2). Com `href`, vira link: leva à
// lista de tarefas (âncora #tarefas) já filtrada pelo status do card. `hint`
// (texto pequeno sob o valor) explica quando o número NÃO acompanha o filtro.
function StatCard({
  label,
  value,
  dot,
  tone = "text-fg",
  href,
  hint,
}: {
  label: string;
  value: number | string;
  dot?: string;
  tone?: string;
  href?: string;
  hint?: string;
}) {
  const inner = (
    <>
      <div className="flex items-center gap-2">
        {dot && <span className={`h-2 w-2 rounded-full ${dot}`} />}
        <p className="text-xs text-fg-muted">{label}</p>
      </div>
      <p className={`mt-1.5 font-mono text-2xl font-semibold tabular-nums ${tone}`}>
        {value}
      </p>
      {hint && <p className="mt-1 text-[11px] text-fg-subtle">{hint}</p>}
    </>
  );
  if (href) {
    return (
      <Link
        href={href}
        className="group rounded-xl border border-line bg-surface p-4 shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        {inner}
        <p className="mt-1.5 text-[11px] text-fg-subtle transition group-hover:text-risd">
          Ver tarefas →
        </p>
      </Link>
    );
  }
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
      {inner}
    </div>
  );
}

// Central da empresa (Passo 19) — blocos de leitura + ações. Compartilhada por
// admin e consultor; o que muda entre eles é o acesso (RLS) e o `editHref`
// (só o admin edita os dados/vínculos da empresa).
export default function CompanyCentral({
  data,
  period,
  viewerId,
  editHref,
  infoHref,
  tasksHref,
  previewHref,
  canCreateTask = true,
  canExportHistory = true,
}: {
  data: CentralData;
  period: PeriodValue;
  // Quem está vendo (para o editor rich text da descrição no NewTaskForm).
  viewerId: string;
  // Link para a tela de edição de dados/vínculos (admin). Ausente no consultor.
  editHref?: string;
  // "Informações do cliente" (tela própria) — presente para admin e consultor.
  infoHref: string;
  // Base da tela dedicada de tarefas da empresa (drill-down do funil) — muda
  // por painel: /admin/empresas/[id]/tarefas ou /consultor/[companyId]/tarefas.
  tasksHref: string;
  // "Ver como cliente" (passo 30), também por painel. Ausente para o cargo CS
  // (preview é admin/consultor; some o bloco inteiro).
  previewHref?: string;
  // false para o cargo CS: tarefas são só leitura.
  canCreateTask?: boolean;
  // false para o cargo CS: a exportação do histórico em PDF é admin-only.
  canExportHistory?: boolean;
}) {
  const { company, consultants, collaboratorResponsibles, overview: o } = data;

  // Clique num card do funil → tela dedicada com a lista filtrada (mesmo
  // padrão do dashboard); o período atual (inclusive mês/intervalo) é preservado.
  const taskHref = (status?: string) =>
    `${tasksHref}?${periodValueQuery(period)}${status ? `&status=${status}` : ""}`;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-fg-muted">
          Visão geral · {periodPhrase(period)}
        </h2>
        <PeriodPicker value={period} config={CENTRAL_PERIOD_CONFIG} />
      </div>

      {/* Aviso discreto quando a URL trouxe um período inválido (mês inexistente,
          intervalo invertido, parâmetro corrompido): a tela caiu no padrão. */}
      {period.invalid && (
        <p className="mb-4 text-xs text-amber-600 dark:text-amber-400">
          Período do link inválido — mostrando {period.label}.
        </p>
      )}

      {/* Faixa discreta de "cliente parado" (grupo kind='paused'). Só informa. */}
      {company.pausedGroupName && (
        <PausedCompanyBanner
          groupName={company.pausedGroupName}
          className="mb-4"
        />
      )}

      {/* 1. Cabeçalho da empresa */}
      <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
              {company.labels.length > 0 && (
                <LabelChips labels={company.labels} size="md" />
              )}
              <NewClientChip startedOn={company.startedOn} size="md" />
            </div>
            <div>
              <p className="text-xs text-fg-subtle">Responsáveis</p>
              {consultants.length > 0 || collaboratorResponsibles.length > 0 ? (
                <ResponsibleChips
                  consultants={consultants}
                  collaborators={collaboratorResponsibles}
                  className="mt-1"
                />
              ) : (
                <p className="mt-1 text-sm text-fg-subtle">
                  Nenhum responsável vinculado.
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <p className="text-fg-muted">
                Grupo de WhatsApp:{" "}
                <span className="text-fg">
                  {company.whatsappGroupName ||
                    (company.whatsappContactId ? "(sem nome)" : "não vinculado")}
                </span>
              </p>
            </div>
            <CreatorMeta
              label="Cadastrada por"
              who={company.creatorName}
              whoAvatarUrl={company.creatorAvatarUrl}
              whenISO={company.createdAt}
              dateOnly
              hasOrigin={!!company.creatorName}
              systemLabel="Cadastrada"
            />
            {/* Barra do período do contrato — só aparece com as duas datas. */}
            <ContractBar
              startedOn={company.startedOn}
              endsOn={company.endsOn}
              pausedDays={company.pausedDays}
            />
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Link href={infoHref} className={btnSecondary}>
              Informações do cliente
            </Link>
            {editHref && (
              <Link href={editHref} className={btnSecondary}>
                Editar empresa
              </Link>
            )}
          </div>
        </div>
      </section>

      {/* Ação: nova tarefa (empresa pré-selecionada). O cargo CS só lê tarefas. */}
      {canCreateTask && data.collaborators.length > 0 && (
        <NewTaskForm
          userId={viewerId}
          companies={[{ id: company.id, name: company.name }]}
          collaborators={data.collaborators}
          responsiblesByCompany={{ [company.id]: data.responsibleIds }}
          pausedGroupByCompany={
            company.pausedGroupName
              ? { [company.id]: company.pausedGroupName }
              : {}
          }
          lockedCompany={{ id: company.id, name: company.name }}
          isAdmin={data.clientAccess.role === "admin"}
        />
      )}

      {/* 2. Indicadores (clicáveis: abrem a lista filtrada pelo status) */}
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Total" value={o.total} href={taskHref()} />
        <StatCard
          label="A fazer"
          value={o.a_fazer}
          dot={STATUS_META.a_fazer.dot}
          href={taskHref("a_fazer")}
        />
        <StatCard
          label="Em andamento"
          value={o.iniciada}
          dot={STATUS_META.iniciada.dot}
          tone="text-risd"
          href={taskHref("iniciada")}
        />
        <StatCard
          label="Finalizadas"
          value={o.finalizada}
          dot={STATUS_META.finalizada.dot}
          tone="text-emerald-600 dark:text-emerald-400"
          href={taskHref("finalizada")}
        />
        <StatCard
          label="Atrasadas"
          value={o.overdue}
          dot={o.overdue > 0 ? "bg-red-500" : "bg-fg-subtle"}
          tone={o.overdue > 0 ? "text-red-600 dark:text-red-400" : "text-fg"}
          href={taskHref("atrasadas")}
        />
        <StatCard
          label="Canceladas"
          value={o.cancelada}
          dot={STATUS_META.cancelada.dot}
          tone="text-fg-muted"
          href={taskHref("cancelada")}
        />
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <StatCard
          label={`Tempo trabalhado ${periodPhrase(period)}`}
          value={formatDuration(o.secondsPeriod)}
        />
        <StatCard
          label="Tempo trabalhado no mês"
          value={formatDuration(o.secondsMonth)}
        />
        <StatCard
          label="Tempo total da empresa"
          value={formatDuration(o.secondsAll)}
          hint="Acumulado de sempre — não muda com o filtro"
        />
      </div>

      {/* 3. Progresso */}
      <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
        <div className="mb-2 flex items-center justify-between text-sm text-fg-muted">
          <span className="font-medium text-fg">Progresso {periodPhrase(period)}</span>
          <span className="font-mono tabular-nums">
            {o.finalizada} de {o.total} concluída{o.total === 1 ? "" : "s"} ·{" "}
            {o.percent}%
          </span>
        </div>
        <div
          className="h-2.5 w-full overflow-hidden rounded-full bg-surface-2"
          role="progressbar"
          aria-valuenow={o.percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full rounded-full bg-risd transition-all"
            style={{ width: `${o.percent}%` }}
          />
        </div>
      </section>

      {/* 4. Atrasadas / pendentes em destaque */}
      <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
        <div className="mb-4 flex items-center gap-2">
          <h3 className="text-sm font-semibold text-fg">Atrasadas e pendentes</h3>
          {o.overdue > 0 && (
            <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-500/15 dark:text-red-300">
              {o.overdue} atrasada{o.overdue === 1 ? "" : "s"}
            </span>
          )}
        </div>
        {data.attention.length === 0 ? (
          <p className="py-4 text-center text-sm text-fg-subtle">
            Nenhuma tarefa pendente no período. 🎉
          </p>
        ) : (
          <ul className="space-y-2">
            {data.attention.slice(0, 8).map((t) => {
              const meta = STATUS_META[t.status];
              return (
                <li key={t.id}>
                  {/* Clique abre o painel de detalhe unificado da tarefa. */}
                  <TaskDetailLink
                    taskId={t.id}
                    className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-left transition hover:border-risd/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${
                      t.overdue
                        ? "border-red-300/60 bg-red-50 dark:border-red-500/30 dark:bg-red-500/10"
                        : "border-line bg-surface-2/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-fg">{t.title}</span>
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${meta.badge}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                          {meta.label}
                        </span>
                        {t.overdue && (
                          <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-500/15 dark:text-red-300">
                            Atrasada
                          </span>
                        )}
                      </div>
                      <p className="mt-1 flex items-center gap-1.5 text-sm text-fg-muted">
                        <Avatar
                          name={t.collaboratorName}
                          url={t.collaboratorAvatarUrl}
                          size={18}
                        />
                        {t.collaboratorName}
                      </p>
                    </div>
                    <span
                      className={`text-xs ${
                        t.overdue
                          ? "font-medium text-red-600 dark:text-red-400"
                          : "text-fg-subtle"
                      }`}
                    >
                      Prazo: {formatDue(t.due_at)}
                    </span>
                  </TaskDetailLink>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 5. Lista de tarefas */}
      <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
        <h3 className="mb-1 text-sm font-semibold text-fg">
          Tarefas previstas para o período
        </h3>
        <p className="mb-4 text-xs text-fg-subtle">
          Lista por prazo ({periodPhrase(period)}); o tempo em cada tarefa é o
          total gasto nela. O &ldquo;Tempo trabalhado&rdquo; acima conta pelo dia
          em que o trabalho foi feito, então uma tarefa prevista para o período
          pode ter sido trabalhada em outro.
        </p>
        <CompanyTaskList
          tasks={data.tasks}
          truncated={data.tasksTruncated}
          labels={company.labels}
          groupStats={data.groupStats}
        />
      </section>

      {/* 6. Resumo por colaborador */}
      <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
        <h3 className="mb-4 text-sm font-semibold text-fg">
          Resumo por colaborador
        </h3>
        {data.collaboratorRows.length === 0 ? (
          <p className="py-4 text-center text-sm text-fg-subtle">
            Nenhum colaborador com tarefas no período.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {data.collaboratorRows.map((c) => (
              <li
                key={c.id}
                className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={c.name} url={c.avatarUrl} size={36} />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-fg">{c.name}</p>
                    <p className="text-xs text-fg-subtle">
                      {c.done}/{c.total} concluída{c.total === 1 ? "" : "s"} ·{" "}
                      {c.percent}%
                    </p>
                  </div>
                </div>
                <span className="shrink-0 font-mono text-sm tabular-nums text-fg">
                  {c.timeLabel}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 7. Histórico de atividades — carrega SOB DEMANDA (fora do load inicial
          da página), pagina e filtra no banco. Ver CompanyActivityFeed. */}
      <CompanyActivityFeed companyId={company.id} canExport={canExportHistory} />

      {/* 8. Acesso do cliente (passos 25 e 30): link + senha do portal externo.
          A GESTÃO é EXCLUSIVA DO ADMIN — a seção inteira (link, senha, gerar,
          girar, revogar e o histórico) só é renderizada para admin. O servidor
          já recusa gerar/ler credencial a outros cargos; aqui a UI acompanha.
          Consultor recebe SOMENTE o "Ver como cliente" — sem seção em volta,
          sem link, sem senha, sem histórico. */}
      {!previewHref ? null : data.clientAccess.role === "admin" ? (
        <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
          <h3 className="mb-1 font-semibold text-fg">Acesso do cliente</h3>
          <p className="mb-4 text-sm text-fg-muted">
            Um link exclusivo, protegido por senha, para o cliente acompanhar as
            entregas (listagens) e as atualizações do projeto — sem ver nada da
            operação interna.
          </p>
          <ClientAccessManager
            companyId={company.id}
            view={data.clientAccess}
            previewHref={previewHref}
          />
        </section>
      ) : (
        <div className="mb-6">
          <Link href={previewHref} className={btnSecondary}>
            Ver como cliente
          </Link>
        </div>
      )}

      {/* As "Tarefas padrão desta empresa" saíram daqui para a tela de Editar
          empresa (abaixo de "Colaboradores responsáveis"), admin-only. Sem cópia
          nos dois lugares. Ver empresas/[id]/editar/page.tsx. */}
    </>
  );
}
