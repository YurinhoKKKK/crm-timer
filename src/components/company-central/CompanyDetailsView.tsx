"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { btnPrimary, btnSecondary, inputClass, labelClass } from "@/lib/ui";
import { DateRangeField, DateField } from "@/components/DateField";
import {
  saveCompanyDetails,
  fetchCompanyDetails,
  fetchCloserNames,
  setPausedSince,
} from "@/app/company-details-actions";
import { effectiveEndOf, type CompanyPauseInfo } from "@/lib/company-pause";
import {
  CADENCES,
  CADENCE_LABEL,
  CONTRACTED_SERVICES,
  CONTRACTED_SERVICE_LABEL,
  PROJECT_MODELS,
  PROJECT_MODEL_LABEL,
  computePeriodInfo,
  formatCnpj,
  formatPureDate,
  isValidCnpj,
  onlyDigits,
  todayBRT,
  type CompanyDetails,
  type ContractedService,
  type PeriodInfo,
} from "@/lib/company-details";

// Data/hora em Brasília (mesmo padrão do resto do sistema).
function formatDateTimeBR(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const dayWord = (n: number) => (Math.abs(n) === 1 ? "dia" : "dias");

// "não informado" para todo campo vazio (nunca espaço em branco sem explicação).
function Empty() {
  return <span className="text-fg-subtle">não informado</span>;
}

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: React.ReactNode;
  hint?: React.ReactNode;
}) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-fg-subtle">{label}</p>
      <div className="mt-1 text-sm text-fg">{children}</div>
      {hint && <p className="mt-1 text-xs text-fg-subtle">{hint}</p>}
    </div>
  );
}

// --- Período do contrato: leitura (Monday-style) -----------------------------
function PeriodDisplay({ info }: { info: PeriodInfo }) {
  if (info.state === "empty") return <Empty />;

  const remainingText = (remaining: number, ended: boolean) => {
    if (ended)
      return (
        <span className="rounded-full bg-fg-subtle/15 px-2 py-0.5 text-xs font-medium text-fg-muted">
          encerrado
        </span>
      );
    if (remaining === 0)
      return (
        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
          encerra hoje
        </span>
      );
    return (
      <span className="text-fg-muted">
        faltam{" "}
        <strong className="font-semibold text-fg tabular-nums">
          {remaining}
        </strong>{" "}
        {dayWord(remaining)}
      </span>
    );
  };

  if (info.state === "start_only") {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="tabular-nums text-fg">
          {formatPureDate(info.startedOn)}
        </span>
        <span className="text-fg-subtle">→</span>
        <span className="text-fg-subtle">término em aberto</span>
      </div>
    );
  }

  if (info.state === "end_only") {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-fg-subtle">início em aberto</span>
        <span className="text-fg-subtle">→</span>
        <span className="tabular-nums text-fg">
          {formatPureDate(info.endsOn)}
        </span>
        <span className="text-fg-subtle">·</span>
        {remainingText(info.remaining, info.ended)}
      </div>
    );
  }

  // full
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="tabular-nums text-fg">
        {formatPureDate(info.startedOn)}
      </span>
      <span className="text-fg-subtle">→</span>
      <span className="tabular-nums text-fg">{formatPureDate(info.endsOn)}</span>
      <span className="text-fg-subtle">·</span>
      <span className="text-fg-muted">
        <strong className="font-semibold text-fg tabular-nums">
          {info.totalDays}
        </strong>{" "}
        {dayWord(info.totalDays)} no total
      </span>
      <span className="text-fg-subtle">·</span>
      {remainingText(info.remaining, info.ended)}
    </div>
  );
}

// --- Serviços contratados (lista simples do que foi vendido) -----------------
// Desacoplado do faturamento (migration 0083): é só a lista do que foi vendido,
// sem cruzar com os canais ativos no faturamento.
function ContractedServices({ data }: { data: CompanyDetails }) {
  const contracted = data.contractedServices;

  if (contracted.length === 0) return <Empty />;

  return (
    <div className="flex flex-wrap gap-2">
      {contracted.map((s) => (
        <span
          key={s}
          className="rounded-lg border border-line bg-surface-2 px-3 py-1 text-sm text-fg"
        >
          {CONTRACTED_SERVICE_LABEL[s]}
        </span>
      ))}
    </div>
  );
}

// --- Leitura -----------------------------------------------------------------
function ReadView({ data }: { data: CompanyDetails }) {
  const info = useMemo(
    () => computePeriodInfo(data.startedOn, data.endsOn, todayBRT()),
    [data.startedOn, data.endsOn]
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
        <Field
          label="Modelo do projeto"
          hint="Ao definir o modelo, a etiqueta correspondente (CONSULTORIA / BPO / Ema) é atribuída automaticamente. Você pode alterá-la à mão depois — nesse caso ela pode divergir do modelo e não volta a sincronizar sozinha."
        >
          {data.projectModel ? (
            PROJECT_MODEL_LABEL[data.projectModel]
          ) : (
            <Empty />
          )}
        </Field>

        <Field label="Cadência de contato">
          {data.cadence ? CADENCE_LABEL[data.cadence] : <Empty />}
        </Field>

        <Field label="CNPJ">
          {data.cnpj ? (
            <span className="tabular-nums">{formatCnpj(data.cnpj)}</span>
          ) : (
            <Empty />
          )}
        </Field>

        <Field
          label="Nome fantasia"
          hint="Usado nas buscas de empresa (além da razão social e do número) e exibido abaixo do nome. O nome/título da empresa não muda."
        >
          {data.tradeName ? data.tradeName : <Empty />}
        </Field>

        <Field
          label="Closer"
          hint="Preenchido automaticamente pelo CRM comercial na criação da empresa. Pode ser corrigido aqui."
        >
          {data.closerName ? data.closerName : <Empty />}
        </Field>

        <div className="sm:col-span-2">
          <Field label="Período do contrato">
            <PeriodDisplay info={info} />
          </Field>
        </div>

        <div className="sm:col-span-2">
          <Field label="Serviços contratados">
            <ContractedServices data={data} />
          </Field>
        </div>
      </div>

      <Field label="Sistema utilizado">
        {data.systemUsed ? (
          <p className="whitespace-pre-wrap">{data.systemUsed}</p>
        ) : (
          <Empty />
        )}
      </Field>

      <Field label="Maior dor">
        {data.mainPain ? (
          <p className="whitespace-pre-wrap">{data.mainPain}</p>
        ) : (
          <Empty />
        )}
      </Field>

      <Field label="Sobre">
        {data.about ? (
          <p className="whitespace-pre-wrap">{data.about}</p>
        ) : (
          <Empty />
        )}
      </Field>

      {data.updatedAtISO && (
        <p className="border-t border-line pt-4 text-xs text-fg-subtle">
          Atualizado por{" "}
          <span className="font-medium text-fg-muted">
            {data.updatedByName ?? "autor não registrado"}
          </span>{" "}
          em {formatDateTimeBR(data.updatedAtISO)}
        </p>
      )}
    </div>
  );
}

// --- Edição (só admin) -------------------------------------------------------
function EditView({
  data,
  canEditServices,
  onCancel,
  onSaved,
}: {
  data: CompanyDetails & { companyId: string };
  // false (CS): os toggles de Serviços contratados viram leitura e o salvar não
  // envia canais (services: null → a RPC não toca em company_contracted_channels).
  canEditServices: boolean;
  onCancel: () => void;
  onSaved: (next: CompanyDetails) => void;
}) {
  const [projectModel, setProjectModel] = useState(data.projectModel ?? "");
  const [cadence, setCadence] = useState(data.cadence ?? "");
  const [cnpj, setCnpj] = useState(data.cnpj ? formatCnpj(data.cnpj) : "");
  const [tradeName, setTradeName] = useState(data.tradeName ?? "");
  const [startedOn, setStartedOn] = useState(data.startedOn ?? "");
  const [endsOn, setEndsOn] = useState(data.endsOn ?? "");
  const [systemUsed, setSystemUsed] = useState(data.systemUsed ?? "");
  const [mainPain, setMainPain] = useState(data.mainPain ?? "");
  const [about, setAbout] = useState(data.about ?? "");
  const [closerName, setCloserName] = useState(data.closerName ?? "");
  const [services, setServices] = useState<Set<ContractedService>>(
    () => new Set(data.contractedServices)
  );
  const [closerSuggestions, setCloserSuggestions] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sugestões do Closer: nomes já cadastrados, carregados uma vez ao abrir a
  // edição. Só alimentam o datalist (autocomplete) — nome novo continua válido.
  useEffect(() => {
    let active = true;
    fetchCloserNames().then((names) => {
      if (active) setCloserSuggestions(names);
    });
    return () => {
      active = false;
    };
  }, []);

  const previewInfo = useMemo(
    () => computePeriodInfo(startedOn || null, endsOn || null, todayBRT()),
    [startedOn, endsOn]
  );
  const invertedDates = !!startedOn && !!endsOn && endsOn < startedOn;
  const cnpjDigits = onlyDigits(cnpj);
  const cnpjInvalid = cnpjDigits.length > 0 && !isValidCnpj(cnpjDigits);

  const toggleService = (s: ContractedService) =>
    setServices((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });

  const save = async () => {
    if (invertedDates) {
      setError("A data de término não pode ser antes da de início.");
      return;
    }
    if (cnpjInvalid) {
      setError("CNPJ inválido. Confira os 14 dígitos.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await saveCompanyDetails(data.companyId, {
      projectModel,
      tradeName,
      cnpj,
      startedOn,
      endsOn,
      cadence,
      systemUsed,
      mainPain,
      about,
      closerName,
      services: canEditServices ? Array.from(services) : null,
    });
    if (res.error) {
      setSaving(false);
      setError(res.error);
      return;
    }
    // Ressincroniza com os valores autoritativos (updated_at/updated_by reais).
    const next = await fetchCompanyDetails(data.companyId);
    setSaving(false);
    if (next) onSaved(next);
    else onCancel();
  };

  const sel =
    "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm transition focus:border-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas";

  return (
    <div className="space-y-6">
      <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="cd-model">
            Modelo do projeto
          </label>
          <select
            id="cd-model"
            value={projectModel}
            onChange={(e) => setProjectModel(e.target.value)}
            className={sel}
          >
            <option value="">— não informado —</option>
            {PROJECT_MODELS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-fg-subtle">
            Ao salvar, a etiqueta correspondente (CONSULTORIA / BPO / Ema) é
            atribuída automaticamente. A etiqueta ainda pode ser alterada à mão
            depois — aí ela pode divergir do modelo e não volta a sincronizar
            sozinha.
          </p>
        </div>

        <div>
          <label className={labelClass} htmlFor="cd-cadence">
            Cadência de contato
          </label>
          <select
            id="cd-cadence"
            value={cadence}
            onChange={(e) => setCadence(e.target.value)}
            className={sel}
          >
            <option value="">— não informado —</option>
            {CADENCES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className={labelClass} htmlFor="cd-cnpj">
            CNPJ
          </label>
          <input
            id="cd-cnpj"
            type="text"
            inputMode="numeric"
            value={cnpj}
            onChange={(e) => setCnpj(formatCnpj(e.target.value))}
            placeholder="00.000.000/0000-00"
            aria-invalid={cnpjInvalid}
            className={`${inputClass} tabular-nums ${
              cnpjInvalid ? "border-red-400 focus:border-red-400" : ""
            }`}
          />
          {cnpjInvalid ? (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">
              CNPJ inválido — confira os 14 dígitos.
            </p>
          ) : (
            <p className="mt-1 text-xs text-fg-subtle">
              Guardamos só os dígitos; a máscara é de exibição. Deixe vazio se
              não tiver.
            </p>
          )}
        </div>

        <div>
          <label className={labelClass} htmlFor="cd-trade">
            Nome fantasia
          </label>
          <input
            id="cd-trade"
            type="text"
            value={tradeName}
            onChange={(e) => setTradeName(e.target.value)}
            maxLength={200}
            placeholder="Como a equipe chama o cliente"
            className={inputClass}
          />
          <p className="mt-1 text-xs text-fg-subtle">
            Entra nas buscas de empresa (junto da razão social e do número) e
            aparece abaixo do nome. O nome/título da empresa não muda.
          </p>
        </div>

        <div>
          <label className={labelClass} htmlFor="cd-closer">
            Closer
          </label>
          <input
            id="cd-closer"
            type="text"
            list="cd-closer-suggestions"
            value={closerName}
            onChange={(e) => setCloserName(e.target.value)}
            maxLength={200}
            autoComplete="off"
            placeholder="Nome do vendedor"
            className={inputClass}
          />
          <datalist id="cd-closer-suggestions">
            {closerSuggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <p className="mt-1 text-xs text-fg-subtle">
            Preenchido automaticamente pelo CRM comercial na criação da empresa.
            Pode ser corrigido aqui.
          </p>
        </div>

        <div className="sm:col-span-2">
          <label className={labelClass}>Período do contrato</label>
          <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
            <DateRangeField
              startValue={startedOn}
              endValue={endsOn}
              onChange={(s, e) => {
                setStartedOn(s);
                setEndsOn(e);
              }}
            />
            {(startedOn || endsOn) && (
              <button
                type="button"
                onClick={() => {
                  setStartedOn("");
                  setEndsOn("");
                }}
                className="pb-2 text-xs text-fg-subtle underline underline-offset-2 hover:text-risd"
              >
                limpar datas
              </button>
            )}
          </div>
          <div className="mt-2 text-sm">
            {invertedDates ? (
              <p className="text-red-600 dark:text-red-400">
                O término não pode ser antes do início.
              </p>
            ) : (
              <PeriodDisplay info={previewInfo} />
            )}
          </div>
        </div>

        <div className="sm:col-span-2">
          <label className={labelClass}>Serviços contratados</label>
          <p className="mb-2 text-xs text-fg-subtle">
            {canEditServices
              ? "O que foi vendido no contrato."
              : "O que foi vendido no contrato. Só o administrador altera os canais contratados."}
          </p>
          {!canEditServices ? (
            <ContractedServices data={data} />
          ) : (
          <div className="flex flex-wrap gap-2">
            {CONTRACTED_SERVICES.map((c) => {
              const on = services.has(c.value);
              return (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => toggleService(c.value)}
                  aria-pressed={on}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${
                    on
                      ? "border-risd bg-brand-tint text-fg"
                      : "border-line bg-surface text-fg-muted hover:border-risd/50"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`grid h-4 w-4 place-items-center rounded border ${
                      on ? "border-risd bg-risd text-white" : "border-line"
                    }`}
                  >
                    {on && (
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M20 6 9 17l-5-5" />
                      </svg>
                    )}
                  </span>
                  {c.label}
                </button>
              );
            })}
          </div>
          )}
        </div>
      </div>

      <div>
        <label className={labelClass} htmlFor="cd-system">
          Sistema utilizado
        </label>
        <textarea
          id="cd-system"
          value={systemUsed}
          onChange={(e) => setSystemUsed(e.target.value)}
          rows={4}
          className={inputClass}
          placeholder="Ex.: Bling, Tiny, planilhas próprias…"
        />
      </div>

      <div>
        <label className={labelClass} htmlFor="cd-pain">
          Maior dor
        </label>
        <textarea
          id="cd-pain"
          value={mainPain}
          onChange={(e) => setMainPain(e.target.value)}
          rows={3}
          className={inputClass}
        />
      </div>

      <div>
        <label className={labelClass} htmlFor="cd-about">
          Sobre
        </label>
        <textarea
          id="cd-about"
          value={about}
          onChange={(e) => setAbout(e.target.value)}
          rows={5}
          className={inputClass}
        />
      </div>

      {error && (
        <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={save}
          disabled={saving || invertedDates || cnpjInvalid}
          className={btnPrimary}
        >
          {saving ? "Salvando…" : "Salvar"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className={btnSecondary}
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}

// "Pausado desde" (PASSO 4a) — só aparece quando a empresa está num grupo que
// pausa o contrato. Lê/grava o started_on do período ABERTO (RPC gate is_admin,
// cs_audit). Ao lado, só leitura: dias pausados e fim efetivo. Sem painel de
// períodos; sem adicionar/excluir aqui.
function PausedSinceSection({
  companyId,
  pauseInfo,
  endsOn,
  canEdit,
}: {
  companyId: string;
  pauseInfo: CompanyPauseInfo;
  endsOn: string | null;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(pauseInfo.pausedSince ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effEnd = effectiveEndOf(endsOn, pauseInfo.pausedDays);

  async function save() {
    setSaving(true);
    setError(null);
    const res = await setPausedSince(companyId, value || null);
    setSaving(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    setEditing(false);
    router.refresh();
  }

  return (
    <div className="mt-6 rounded-xl border border-amber-300/50 bg-amber-50/60 p-4 dark:border-amber-500/25 dark:bg-amber-500/5">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
        Contrato pausado
      </p>

      {editing ? (
        <div className="mt-2 space-y-2">
          <div className="max-w-[260px]">
            <DateField
              value={value}
              onChange={setValue}
              ariaLabel="Data de entrada em Pausados"
              minIso={pauseInfo.prevEnd ?? undefined}
              maxIso={todayBRT()}
            />
          </div>
          {error && (
            <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className={btnPrimary}
            >
              {saving ? "Salvando…" : "Salvar"}
            </button>
            {value && (
              <button
                type="button"
                onClick={() => setValue("")}
                disabled={saving}
                className="text-xs text-fg-subtle underline underline-offset-2 hover:text-risd"
              >
                limpar data
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setValue(pauseInfo.pausedSince ?? "");
                setError(null);
                setEditing(false);
              }}
              disabled={saving}
              className={btnSecondary}
            >
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {pauseInfo.pausedSince ? (
            <>
              <span className="text-fg">
                Pausado desde{" "}
                <strong className="font-semibold tabular-nums">
                  {formatPureDate(pauseInfo.pausedSince)}
                </strong>
              </span>
              <span className="text-fg-subtle">·</span>
              <span className="text-fg-muted">
                <strong className="font-semibold text-fg tabular-nums">
                  {pauseInfo.pausedDays}
                </strong>{" "}
                {dayWord(pauseInfo.pausedDays)} pausado
              </span>
              {effEnd && (
                <>
                  <span className="text-fg-subtle">·</span>
                  <span className="text-fg-muted">
                    Fim efetivo:{" "}
                    <strong className="font-semibold text-fg tabular-nums">
                      {formatPureDate(effEnd)}
                    </strong>{" "}
                    <span className="text-fg-subtle">
                      (contratado: {formatPureDate(endsOn as string)})
                    </span>
                  </span>
                </>
              )}
            </>
          ) : (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
              Data de entrada em Pausados pendente
            </span>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="text-xs font-medium text-risd underline underline-offset-2 hover:opacity-80"
            >
              {pauseInfo.pausedSince ? "Alterar" : "Definir data"}
            </button>
          )}
        </div>
      )}

      {canEdit && !editing && (
        <p className="mt-2 text-xs text-fg-subtle">
          A data de entrada define o início da pausa. O fim contratado NÃO muda — o
          sistema soma os dias pausados e calcula o fim efetivo.
        </p>
      )}
    </div>
  );
}

// Tela "Informações do cliente" — modo leitura por padrão; admin edita.
// A carga vem já escopada pela RLS; canEdit reflete o cargo (admin).
export default function CompanyDetailsView({
  companyId,
  initial,
  canEdit,
  canEditServices = canEdit,
  canEditPause = canEdit,
  pauseInfo,
}: {
  companyId: string;
  initial: CompanyDetails;
  canEdit: boolean;
  // Cargo CS: edita as informações, mas os canais contratados (Serviços
  // contratados) ficam só de leitura e nem são enviados ao salvar (o banco
  // também recusa mudança vinda de não-admin).
  canEditServices?: boolean;
  // "Pausado desde" grava via RPC com gate is_admin; o CS não vê o editar.
  canEditPause?: boolean;
  pauseInfo: CompanyPauseInfo;
}) {
  // companyId anexado ao data para as sub-ações (evita passar em todo lugar).
  const [data, setData] = useState<CompanyDetails & { companyId: string }>({
    ...initial,
    companyId,
  });
  const [editing, setEditing] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  return (
    <section className="rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-fg">
            Informações do cliente
          </h2>
          <p className="mt-0.5 text-sm text-fg-muted">
            Modelo, contrato, cadência e contexto comercial deste cliente. Não
            aparece no portal do cliente.
          </p>
        </div>
        {canEdit && !editing && (
          <button
            type="button"
            onClick={() => {
              setSavedFlash(false);
              setEditing(true);
            }}
            className={btnSecondary}
          >
            Editar
          </button>
        )}
      </div>

      {savedFlash && !editing && (
        <p className="mb-6 rounded-lg border border-emerald-300/60 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          Informações salvas.
        </p>
      )}

      {editing ? (
        <EditView
          data={data}
          canEditServices={canEditServices}
          onCancel={() => setEditing(false)}
          onSaved={(next) => {
            setData({ ...next, companyId });
            setEditing(false);
            setSavedFlash(true);
          }}
        />
      ) : (
        <ReadView data={data} />
      )}

      {pauseInfo.pausesGroup && (
        <PausedSinceSection
          companyId={companyId}
          pauseInfo={pauseInfo}
          endsOn={data.endsOn}
          canEdit={canEditPause}
        />
      )}
    </section>
  );
}
