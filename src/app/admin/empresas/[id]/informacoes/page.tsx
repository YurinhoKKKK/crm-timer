import { notFound } from "next/navigation";
import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import CompanyDetailsView from "@/components/company-central/CompanyDetailsView";
import { loadCompanyDetails } from "@/lib/company-details";
import { loadCompanyPauseInfo } from "@/lib/company-pause";

// Informações do cliente — página própria da empresa. Admin e CS EDITAM; para
// o CS os canais contratados aparecem só para leitura (e o banco recusa mudança).
export default async function AdminCompanyInfoPage({
  params,
}: {
  params: { id: string };
}) {
  const { supabase, profile } = await guardRole(["admin", "cs"]);
  const isAdmin = profile.role === "admin";

  const [{ data: company }, details, pauseInfo] = await Promise.all([
    supabase.from("companies").select("id, name").eq("id", params.id).maybeSingle(),
    loadCompanyDetails(supabase, params.id),
    loadCompanyPauseInfo(supabase, params.id),
  ]);
  if (!company) notFound();

  return (
    <AppShell
      user={{
        name: profile.full_name,
        role: profile.role as "admin" | "cs",
        avatarUrl: profile.avatarUrl,
      }}
      title={(company as { name: string }).name}
      back={{ href: `/admin/empresas/${params.id}`, label: "Empresa" }}
    >
      <CompanyDetailsView
        companyId={params.id}
        initial={details}
        canEdit
        canEditServices={isAdmin}
        canEditPause={isAdmin}
        pauseInfo={pauseInfo}
      />
    </AppShell>
  );
}
