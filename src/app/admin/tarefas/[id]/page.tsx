import { notFound } from "next/navigation";
import { guardRole } from "@/components/guardRole";
import { hydrateTaskHtmlForEdit } from "@/lib/task-content";
import AppShell from "@/components/AppShell";
import type { TaskTemplate } from "@/lib/types";
import CreatorMeta from "@/components/CreatorMeta";
import LabelChips from "@/components/LabelChips";
import { loadCompanyLabels } from "@/lib/labels";
import { resolvePeople } from "@/lib/creator";
import TaskEditor from "./TaskEditor";
import DeleteTaskButton from "./DeleteTaskButton";

type Option = { id: string; name: string; tradeName?: string | null };
type CompanyRow = { id: string; name: string; trade_name: string | null };
type PersonOption = { id: string; full_name: string; email: string };

export default async function TarefaDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const { id } = params;
  const { supabase, profile } = await guardRole(["admin"]);

  const [
    { data: templateData },
    { data: companiesData },
    { data: collaboratorsData },
    { data: instancesData },
  ] = await Promise.all([
    supabase
      .from("task_templates")
      .select(
        "id, title, description, description_attachments, instructions, company_id, collaborator_id, kind, due_time, weekdays, start_date, end_date, active, created_by, created_at, standard_task_id, template_type, listing_needs_margin, listing_tax_rate, listing_marketplaces"
      )
      .eq("id", id)
      .maybeSingle(),
    supabase
      .from("companies")
      .select("id, name, trade_name")
      .order("name", { ascending: true }),
    supabase
      .from("profiles")
      .select("id, full_name, email")
      // Admins também podem ser responsáveis de tarefas.
      .in("role", ["colaborador", "admin"])
      .order("full_name", { ascending: true }),
    // Tempo já registrado nas ocorrências — para avisar o que será perdido.
    supabase.from("task_instances").select("total_seconds").eq("template_id", id),
  ]);

  const template = templateData as TaskTemplate | null;
  if (!template) notFound();

  // Imagens embutidas chegam como referência (sem token); o editor precisa de
  // um src real — assina curto (1h) só para esta edição. A gravação volta a
  // guardar apenas a referência (sanitizador remove o token).
  template.description = await hydrateTaskHtmlForEdit(
    supabase,
    template.description
  );

  const companies: Option[] = ((companiesData as CompanyRow[]) ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    tradeName: c.trade_name,
  }));
  const collaborators = (collaboratorsData as PersonOption[]) ?? [];

  // Marcas da listagem (se for esse o tipo) para pré-preencher o editor.
  const { data: brandData } = await supabase
    .from("listing_brands")
    .select("name")
    .eq("template_id", id)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });
  const brands = ((brandData as { name: string }[] | null) ?? []).map(
    (b) => b.name
  );

  const instances = (instancesData as { total_seconds: number }[]) ?? [];
  const totalSeconds = instances.reduce((sum, r) => sum + r.total_seconds, 0);
  const instanceCount = instances.length;

  // Transparência: quem criou esta tarefa (molde) e quando.
  const people = await resolvePeople(supabase, [template.created_by]);
  const creator = template.created_by
    ? people.get(template.created_by) ?? null
    : null;

  // Etiquetas herdadas da empresa desta tarefa (molde).
  const labels = template.company_id
    ? await loadCompanyLabels(supabase, template.company_id)
    : [];

  return (
    <AppShell
      user={{ name: profile.full_name, role: "admin", avatarUrl: profile.avatarUrl }}
      title={template.title}
      back={{ href: "/admin/tarefas", label: "Tarefas" }}
    >
      <div className="mx-auto max-w-2xl">
        <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-fg">Dados da tarefa</h2>
            <CreatorMeta
              label="Criada por"
              who={creator?.name ?? null}
              whoAvatarUrl={creator?.avatarUrl}
              whenISO={template.created_at}
              fromStandard={!!template.standard_task_id}
            />
          </div>
          {labels.length > 0 && <LabelChips labels={labels} className="mb-4" />}
          <TaskEditor
            userId={profile.id}
            template={template}
            companies={companies}
            collaborators={collaborators}
            brands={brands}
          />
          <p className="mt-4 text-xs text-fg-subtle">
            Editar a tarefa vale para as próximas gerações. Instâncias já criadas
            (que o colaborador já vê) não são alteradas.
          </p>
        </section>

        <section className="rounded-2xl border border-red-300/60 bg-red-50 p-5 dark:border-red-500/30 dark:bg-red-500/10">
          <h2 className="font-semibold text-red-800 dark:text-red-300">
            Excluir tarefa
          </h2>
          <p className="mt-1 text-sm text-red-700 dark:text-red-300/80">
            Remove a tarefa e todas as suas ocorrências (incluindo tempo
            registrado e histórico de atividade) de todos os painéis. Esta ação
            não pode ser desfeita.
          </p>
          <div className="mt-4">
            <DeleteTaskButton
              templateId={template.id}
              title={template.title}
              totalSeconds={totalSeconds}
              instanceCount={instanceCount}
            />
          </div>
        </section>
      </div>
    </AppShell>
  );
}
