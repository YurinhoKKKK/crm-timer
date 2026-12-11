import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import PersonalBoard, {
  type CompanyOption,
  type PersonOption,
} from "@/components/personal/PersonalBoard";
import { loadMyTeamCompanyIds, loadPersonalSpace } from "@/lib/personal";

// Espaço pessoal (0196): rota PRÓPRIA, liberada a TODOS os cargos internos
// (admin, consultor, colaborador, gestor de tráfego, desenvolvedor e CS). Antes
// o espaço só vivia na aba Pessoal do /colaborador — que cs/gestor/dev não
// acessam, deixando o sino deles sem destino. A aba do /colaborador continua; o
// sino de pessoal_* agora aponta para cá (notificationHref).
//
// Mesmo PersonalBoard: admin escolhe de quem ver (?pessoa=), os demais veem o
// próprio; ?item= (do sino) abre o item apontado. A RLS (pt_select) é o limite
// real do que cada um alcança.
export default async function PessoalPage({
  searchParams,
}: {
  searchParams?: { pessoa?: string; item?: string };
}) {
  const { supabase, profile } = await guardRole([
    "admin",
    "consultor",
    "colaborador",
    "gestor_trafego",
    "desenvolvedor",
    "cs",
  ]);

  const personalOwnerId =
    profile.role === "admin" && searchParams?.pessoa
      ? searchParams.pessoa
      : profile.id;
  const openItemId = searchParams?.item ?? null;

  const [personalSpace, peopleRes, companiesRes, teamCompanyIds] =
    await Promise.all([
      loadPersonalSpace(
        supabase,
        profile.id,
        personalOwnerId,
        profile.role === "admin"
      ),
      supabase.rpc("personal_people_options"),
      supabase.from("companies").select("id, name"),
      loadMyTeamCompanyIds(supabase, profile.id),
    ]);

  const people: PersonOption[] = (
    (peopleRes.data as
      | { id: string; full_name: string | null; email: string | null }[]
      | null) ?? []
  ).map((p) => ({
    id: p.id,
    name: (p.full_name ?? "").trim() || p.email || "(sem nome)",
  }));
  const ownerName =
    people.find((p) => p.id === personalOwnerId)?.name ?? profile.full_name;
  const companies: CompanyOption[] = (
    (companiesRes.data as { id: string; name: string }[] | null) ?? []
  )
    .map((r) => ({ id: r.id, name: r.name }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as
          | "admin"
          | "consultor"
          | "colaborador"
          | "gestor_trafego"
          | "desenvolvedor"
          | "cs",
        avatarUrl: profile.avatarUrl,
      }}
      title="Pessoal"
      subtitle="Suas tarefas livres, lembretes e checklists."
    >
      {personalSpace.error ? (
        <div className="rounded-xl border border-red-300/60 bg-red-50 p-6 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          Erro ao carregar o espaço pessoal: {personalSpace.error}
        </div>
      ) : (
        <PersonalBoard
          viewerId={profile.id}
          viewerIsAdmin={profile.role === "admin"}
          ownerId={personalOwnerId}
          ownerName={ownerName}
          people={people}
          companies={companies}
          open={personalSpace.open}
          done={personalSpace.done}
          extra={personalSpace.extra}
          doneHasMore={personalSpace.doneHasMore}
          openItemId={openItemId}
          teamCompanyIds={teamCompanyIds}
        />
      )}
    </AppShell>
  );
}
