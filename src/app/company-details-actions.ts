"use server";

import { createClient } from "@/lib/supabase-server";
import {
  loadCompanyDetails,
  CONTRACTED_SERVICES,
  isValidCnpj,
  onlyDigits,
  formatPureDate,
  todayBRT,
  type CompanyDetails,
  type Cadence,
  type ProjectModel,
} from "@/lib/company-details";
import { loadCompanyPauseInfo } from "@/lib/company-pause";

// Informações do cliente — lado INTERNO. A gravação passa pela RPC
// company_details_save (SECURITY INVOKER): a RLS é a fronteira real — só admin
// escreve; consultor/colaborador recebem 42501 e a action traduz para um aviso.
// As páginas que expõem estas ações já são guardadas por guardRole.

const SERVICE_VALUES = new Set<string>(
  CONTRACTED_SERVICES.map((s) => s.value)
);
const PROJECT_MODELS = new Set<string>(["bpo", "consultoria", "ema"]);
const CADENCES = new Set<string>([
  "semanal",
  "quinzenal",
  "semanal_quinzenal",
  "quinzenal_semanal",
]);
const TEXT_CAP = 5000;
// Closer: texto livre curto. Mesmo teto do intake do CRM comercial (0097).
const CLOSER_CAP = 200;
// Data pura "AAAA-MM-DD". O dia cobre 01–09, 10–29 e 30–31.
// (O regex antigo tinha `0[12]\d` — só casava strings de 3 dígitos como "010",
// nunca um dia real 10–29 — e por isso rejeitava todo contrato começando entre
// os dias 10 e 29. Corrigido para `[12]\d`.)
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

// Ressincroniza a tela após salvar (mesma leitura do render inicial). Só o admin
// chega a chamar isto (a página só mostra o botão de editar para ele).
export async function fetchCompanyDetails(
  companyId: string
): Promise<CompanyDetails | null> {
  const { supabase, user } = await requireUser();
  if (!user) return null;
  return loadCompanyDetails(supabase, companyId);
}

// Sugestões de Closer (vendedor) para o autocomplete do formulário: nomes
// distintos já cadastrados, para evitar o mesmo closer em grafias diferentes.
// É só sugestão — nome novo é aceito. A RPC roda SECURITY INVOKER (respeita a
// RLS cd_select; o admin, único que edita, vê todos). Falha → lista vazia.
export async function fetchCloserNames(): Promise<string[]> {
  const { supabase, user } = await requireUser();
  if (!user) return [];
  const { data, error } = await supabase.rpc("closer_names_list");
  if (error || !data) return [];
  return (data as string[]).filter(Boolean);
}

export type SaveDetailsInput = {
  projectModel: string; // "" | ProjectModel
  tradeName: string; // "" | nome fantasia. Vazio → null.
  cnpj: string; // "" | com ou sem máscara (normalizado aqui p/ dígitos)
  startedOn: string; // "" | "YYYY-MM-DD"
  endsOn: string;
  cadence: string; // "" | Cadence
  systemUsed: string;
  mainPain: string;
  about: string;
  closerName: string; // "" | nome do closer (vendedor). Vazio → null.
  // Serviços contratados. null = NÃO TOCAR nos canais (cargo CS: a RPC pula o
  // diff e o banco recusa qualquer mudança vinda de não-admin).
  services: string[] | null;
};

export async function saveCompanyDetails(
  companyId: string,
  input: SaveDetailsInput
): Promise<{ error: string | null }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  // Validação de forma (a autorização é da RLS).
  const model = input.projectModel.trim();
  if (model && !PROJECT_MODELS.has(model)) {
    return { error: "Modelo de projeto inválido." };
  }
  const cadence = input.cadence.trim();
  if (cadence && !CADENCES.has(cadence)) {
    return { error: "Cadência inválida." };
  }

  // CNPJ: guardamos só os 14 dígitos. Vazio → limpa (null). Preenchido →
  // valida os dígitos verificadores (inválido é recusado, não "corrigido").
  const cnpjDigits = onlyDigits(input.cnpj);
  if (cnpjDigits && !isValidCnpj(cnpjDigits)) {
    return {
      error:
        "CNPJ inválido. Confira os 14 dígitos — ele não passou na verificação dos dígitos verificadores.",
    };
  }
  const cnpjValue = cnpjDigits === "" ? null : cnpjDigits;

  const started = input.startedOn.trim();
  const ends = input.endsOn.trim();
  if (started && !DATE_RE.test(started)) {
    return {
      error: `Data de início inválida: recebi "${started}", mas o formato esperado é AAAA-MM-DD (ex.: 2026-07-10).`,
    };
  }
  if (ends && !DATE_RE.test(ends)) {
    return {
      error: `Data de término inválida: recebi "${ends}", mas o formato esperado é AAAA-MM-DD (ex.: 2027-07-10).`,
    };
  }
  if (started && ends && ends < started) {
    return { error: "A data de término não pode ser antes da de início." };
  }

  if (
    input.systemUsed.length > TEXT_CAP ||
    input.mainPain.length > TEXT_CAP ||
    input.about.length > TEXT_CAP
  ) {
    return { error: `Cada texto pode ter no máximo ${TEXT_CAP} caracteres.` };
  }

  // Closer: trim + teto de 200 (mesmo do intake). Vazio → null (gravado na RPC).
  const closer = input.closerName.trim();
  if (closer.length > CLOSER_CAP) {
    return {
      error: `O Closer pode ter no máximo ${CLOSER_CAP} caracteres.`,
    };
  }

  const services =
    input.services === null
      ? null
      : input.services.filter((s) => SERVICE_VALUES.has(s));

  // Nome fantasia: trim + teto de 200 (mesmo do intake). Vazio → null.
  const trade = input.tradeName.trim();
  if (trade.length > CLOSER_CAP) {
    return {
      error: `O Nome fantasia pode ter no máximo ${CLOSER_CAP} caracteres.`,
    };
  }
  const tradeValue = trade === "" ? null : trade;

  // CNPJ e Nome fantasia moram em companies (não em company_details). Gravamos
  // ANTES de salvar o resto: se o CNPJ colidir com outra empresa (índice único)
  // ou for barrado pelo CHECK do banco, paramos aqui sem gravar as demais
  // informações. RLS (companies: is_admin) é a fronteira real — não-admin recebe
  // erro e nada é salvo. A troca de trade_name dispara o evento nome_fantasia_alterado.
  const { error: cnpjError } = await supabase
    .from("companies")
    .update({ cnpj: cnpjValue, trade_name: tradeValue })
    .eq("id", companyId);
  if (cnpjError) {
    // 23505 = unique_violation (CNPJ já usado por outra empresa).
    if (cnpjError.code === "23505") {
      return {
        error: "Este CNPJ já está cadastrado em outra empresa.",
      };
    }
    // 23514 = check_violation (dígitos inválidos — rede de segurança do banco).
    if (cnpjError.code === "23514") {
      return { error: "CNPJ inválido." };
    }
    return { error: "Não foi possível salvar o CNPJ." };
  }

  const { error } = await supabase.rpc("company_details_save", {
    p_company: companyId,
    p_project_model: model === "" ? null : (model as ProjectModel),
    p_started_on: started === "" ? null : started,
    p_ends_on: ends === "" ? null : ends,
    p_cadence: cadence === "" ? null : (cadence as Cadence),
    p_system_used: input.systemUsed,
    p_main_pain: input.mainPain,
    p_about: input.about,
    p_channels: services,
    p_closer_name: closer === "" ? null : closer,
  });
  // A RLS recusa (42501) se o usuário não for admin; o check de datas também
  // pode barrar no banco (rede de segurança além da validação acima).
  if (error) return { error: "Não foi possível salvar as informações." };
  return { error: null };
}

// "Pausado desde" (PASSO 4a): grava o started_on do período ABERTO da empresa via
// a RPC pause_period_set_dates (gate is_admin, registro em cs_audit). Valida que a
// data não é futura nem anterior ao fim do período anterior. `date` vazio/null =
// volta a "pendente" (sem data de entrada).
export async function setPausedSince(
  companyId: string,
  date: string | null
): Promise<{ error: string | null }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada. Faça login novamente." };

  const info = await loadCompanyPauseInfo(supabase, companyId);
  if (!info.pausesGroup) {
    return { error: "A empresa não está num grupo que pausa o contrato." };
  }
  if (!info.openPeriodId) {
    return { error: "Não há período de pausa aberto para esta empresa." };
  }

  const d = (date ?? "").trim();
  if (d) {
    if (!DATE_RE.test(d)) {
      return { error: "Data inválida — use o formato AAAA-MM-DD." };
    }
    if (d > todayBRT()) {
      return { error: "A data de entrada em Pausados não pode ser futura." };
    }
    if (info.prevEnd && d < info.prevEnd) {
      return {
        error: `A data não pode ser anterior ao fim do período anterior (${formatPureDate(
          info.prevEnd
        )}).`,
      };
    }
  }

  const { error } = await supabase.rpc("pause_period_set_dates", {
    p_id: info.openPeriodId,
    p_started: d === "" ? null : d,
    p_ended: null,
  });
  if (error) {
    if (error.code === "42501") {
      return { error: "Apenas administradores podem alterar a pausa." };
    }
    return { error: "Não foi possível salvar a data da pausa." };
  }
  return { error: null };
}
