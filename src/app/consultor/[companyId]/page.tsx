import { notFound } from "next/navigation";
import { guardRole } from "@/components/guardRole";
import AppShell from "@/components/AppShell";
import CompanyCentral from "@/components/company-central/CompanyCentral";
import CompanyCentralTabs from "@/components/company-central/CompanyCentralTabs";
import CompanyListings from "@/components/company-central/CompanyListings";
import CompanyNotes from "@/components/company-central/CompanyNotes";
import { loadCompanyCentral } from "@/lib/company-central";
import { tradeHint } from "@/lib/company-name";
import { resolvePeriodValue, CENTRAL_PERIOD_CONFIG } from "@/lib/period";
import { loadCompanyListings, loadListingValidations } from "@/lib/listing";
import { loadCompanyNotes } from "@/lib/notes";
import {
  loadCompanyRevenue,
  loadCompanyRevenueInsights,
  parseRevenueRange,
} from "@/lib/revenue";
import {
  loadMeetings,
  loadMeetingDirectory,
  loadGoogleConnected,
} from "@/lib/meetings";
import CompanyMeetings from "@/components/company-central/CompanyMeetings";
import CompanyRevenue from "@/components/company-central/CompanyRevenue";

// Central da empresa (Passo 19) — visão completa + ações, para o consultor.
// A RLS (companies_select) só devolve a empresa se for atribuída a ele; caso
// contrário loadCompanyCentral retorna notFound. Sem edição de dados da empresa
// (isso é do admin) — o consultor age via nova tarefa e tarefas padrão.
export default async function ConsultorEmpresaPage({
  params,
  searchParams,
}: {
  params: { companyId: string };
  searchParams: {
    periodo?: string;
    mes?: string;
    de?: string;
    ate?: string;
    aba?: string;
    fatDe?: string;
    fatAte?: string;
  };
}) {
  const { supabase, profile } = await guardRole(["consultor"]);
  const period = resolvePeriodValue(searchParams, CENTRAL_PERIOD_CONFIG);
  const { range: revRange, invalid: revInvalid } = parseRevenueRange(
    searchParams?.fatDe,
    searchParams?.fatAte
  );

  // Mesma paralelização da central do admin: as três leituras são
  // independentes e cada uma é escopada pela RLS por conta própria (aqui, às
  // empresas deste consultor). Antes rodavam em cascata.
  const [
    res,
    listings,
    listingValidations,
    notes,
    meetings,
    directory,
    googleConnected,
    revenue,
    revenueInsights,
  ] = await Promise.all([
    loadCompanyCentral(
      supabase,
      profile,
      params.companyId,
      { start: period.start, end: period.end },
      false
    ),
    loadCompanyListings(supabase, params.companyId),
    loadListingValidations(supabase, params.companyId),
    loadCompanyNotes(supabase, params.companyId),
    loadMeetings(supabase, { companyId: params.companyId }),
    loadMeetingDirectory(supabase),
    loadGoogleConnected(supabase),
    loadCompanyRevenue(supabase, params.companyId, revRange),
    loadCompanyRevenueInsights(supabase, params.companyId, revRange),
  ]);
  if (res.notFound) notFound();

  return (
    <AppShell
      user={{ name: profile.full_name, role: "consultor", avatarUrl: profile.avatarUrl }}
      title={res.data?.company.name ?? "Empresa"}
      subtitle={
        tradeHint(res.data?.company.name ?? "", res.data?.company.tradeName) ??
        undefined
      }
      back={{ href: "/consultor", label: "Painel" }}
    >
      {res.error || !res.data ? (
        <div className="rounded-xl border border-red-300/60 bg-red-50 p-6 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          Erro ao carregar a empresa: {res.error ?? "dados indisponíveis"}.
        </div>
      ) : (
        <CompanyCentralTabs
          initialTab={
            searchParams?.aba === "listings"
              ? "listings"
              : searchParams?.aba === "reunioes"
              ? "meetings"
              : searchParams?.aba === "faturamento"
              ? "revenue"
              : searchParams?.aba === "notes"
              ? "notes"
              : "overview"
          }
          overview={
            <CompanyCentral
              data={res.data}
              period={period}
              viewerId={profile.id}
              infoHref={`/consultor/${params.companyId}/informacoes`}
              tasksHref={`/consultor/${params.companyId}/tarefas`}
              previewHref={`/consultor/${params.companyId}/ver-como-cliente`}
            />
          }
          meetings={
            <CompanyMeetings
              companyId={params.companyId}
              companyName={res.data.company.name}
              rows={meetings}
              directory={directory}
              currentUserId={profile.id}
              isAdmin={profile.role === "admin"}
              googleConnected={googleConnected}
            />
          }
          revenue={
            <CompanyRevenue
              key={`${revRange.start ?? ""}:${revRange.end ?? ""}`}
              companyId={params.companyId}
              initial={revenue}
              initialInsights={revenueInsights}
              range={revRange}
              filterInvalid={revInvalid}
            />
          }
          listings={
            <CompanyListings rows={listings} validations={listingValidations} />
          }
          notes={
            <CompanyNotes
              companyId={params.companyId}
              userId={profile.id}
              isAdmin={false}
              notes={notes}
            />
          }
        />
      )}
    </AppShell>
  );
}
