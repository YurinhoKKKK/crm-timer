"use server";

import { revalidatePath } from "next/cache";
import { guardRole } from "@/components/guardRole";

// Ações admin da transferência automática Digisac (0181). As tabelas de
// configuração (digisac_auto_config e digisac_auto_companies) têm policies de
// escrita só para admin; guardRole é a 1ª barreira. A tabela de transferências
// é só leitura aqui (quem grava é a Edge, por service_role).

const PATH = "/admin/digisac-transferencias";

type PgError = { code?: string; message?: string };
function classify(err: PgError | null): { error: string | null } {
  if (!err) return { error: null };
  const code = err.code ?? "";
  const msg = err.message ?? "";
  if (code === "42501" || /insufficient_privilege|row-level security/i.test(msg)) {
    return { error: "Você não tem permissão para esta ação." };
  }
  return { error: msg || "Não foi possível concluir a ação." };
}

// Chaves (linha única): geral liga/desliga a automação inteira (inclusive a
// varredura de prazo); a sondagem controla a gravação em digisac_webhook_probe.
export async function setDigisacAutoFlags(p: { enabled?: boolean; probe?: boolean }) {
  const { supabase } = await guardRole(["admin"]);
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof p.enabled === "boolean") patch.enabled = p.enabled;
  if (typeof p.probe === "boolean") patch.probe_enabled = p.probe;
  const { error } = await supabase
    .from("digisac_auto_config")
    .update(patch)
    .eq("id", true);
  const res = classify(error as PgError | null);
  if (!res.error) revalidatePath(PATH);
  return res;
}

export async function addDigisacAutoCompany(companyId: string) {
  const { supabase } = await guardRole(["admin"]);
  if (!companyId) return { error: "Escolha uma empresa." };
  const { error } = await supabase
    .from("digisac_auto_companies")
    .insert({ company_id: companyId });
  if ((error as PgError | null)?.code === "23505") {
    return { error: "Essa empresa já está habilitada." };
  }
  const res = classify(error as PgError | null);
  if (!res.error) revalidatePath(PATH);
  return res;
}

export async function removeDigisacAutoCompany(companyId: string) {
  const { supabase } = await guardRole(["admin"]);
  const { error } = await supabase
    .from("digisac_auto_companies")
    .delete()
    .eq("company_id", companyId);
  const res = classify(error as PgError | null);
  if (!res.error) revalidatePath(PATH);
  return res;
}
