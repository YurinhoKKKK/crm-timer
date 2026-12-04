"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createTaskTemplate } from "../actions";
import TaskRichEditor from "@/components/TaskRichEditor";
import type { EditorUploadSession } from "@/components/company-central/NoteEditor";
import type { NoteAttachmentMeta } from "@/lib/notes";
import type { TaskCategory } from "@/lib/types";
import { TASK_CATEGORIES } from "@/lib/task-category";
import Combobox from "@/components/Combobox";
import { tradeHint } from "@/lib/company-name";
import { DateField } from "@/components/DateField";
import { todayBRT, shiftIso } from "@/lib/date-picker";
import ConfirmDialog from "@/components/ConfirmDialog";
import PausedCompanyBanner from "@/components/company-groups/PausedCompanyBanner";
import ListingFields, {
  emptyListingForm,
  type ListingFormValue,
} from "./ListingFields";
import {
  inputClass,
  labelClass,
  hintClass,
  btnPrimary,
  btnSecondary,
  chipClass,
} from "@/lib/ui";

// Nome fantasia (tradeName) é opcional: o seletor de empresa mostra-o em cinza e
// permite buscar por ele. Callers sem o campo seguem funcionando (sem subtexto).
type Option = { id: string; name: string; tradeName?: string | null };
type PersonOption = { id: string; full_name: string; email: string };

// Tipo (única/diária) — só o ADMIN escolhe. A listagem deixou de ser um "tipo":
// virou a categoria "Listagem", que abre o layout próprio.
type Kind = "unica" | "diaria";
const KIND_OPTIONS: { value: Kind; label: string }[] = [
  { value: "unica", label: "Única" },
  { value: "diaria", label: "Diária" },
];

const WEEKDAYS = [
  { value: 0, label: "Dom" },
  { value: 1, label: "Seg" },
  { value: 2, label: "Ter" },
  { value: 3, label: "Qua" },
  { value: 4, label: "Qui" },
  { value: 5, label: "Sex" },
  { value: 6, label: "Sáb" },
];

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function NewTaskForm({
  userId,
  companies,
  collaborators,
  responsiblesByCompany = {},
  pausedGroupByCompany = {},
  lockedCompany,
  isAdmin = false,
}: {
  // Quem está criando (para o editor rich text da descrição).
  userId: string;
  companies: Option[];
  collaborators: PersonOption[];
  // Âncora (0090): mapa empresa → ids dos responsáveis. O seletor de colaborador
  // só oferece quem é responsável pela empresa escolhida; o servidor também
  // valida. Ausente/vazio ⇒ nenhuma opção até vincular alguém à empresa.
  responsiblesByCompany?: Record<string, string[]>;
  // Fluxo de grupos: mapa empresa → NOME do grupo quando ela está num grupo
  // PARADO (kind='paused'). Só AVISA — nada bloqueia (nem aqui nem no servidor):
  // faixa no formulário + confirmação ao salvar. Empresa fora do mapa = sem aviso.
  pausedGroupByCompany?: Record<string, string>;
  // Quando definido, a empresa vem pré-selecionada e travada (uso dentro da
  // tela de detalhe da empresa). O usuário não escolhe a empresa.
  lockedCompany?: Option;
  // Admin: pode designar QUALQUER colaborador (mesmo fora da carteira) e vê o
  // aviso "fora da carteira". Consultor: só os responsáveis da empresa. NÃO
  // controla mais o campo Tipo — admin e consultor escolhem única/diária.
  isAdmin?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<TaskCategory | "">("");
  // Descrição rich text (NoteEditor embutido): HTML + anexos + sessão de
  // uploads (cancelar descarta do Storage; salvar confirma).
  const [description, setDescription] = useState("");
  const [descriptionEmpty, setDescriptionEmpty] = useState(true);
  const [descriptionAttachments, setDescriptionAttachments] = useState<
    NoteAttachmentMeta[]
  >([]);
  const [descriptionUploading, setDescriptionUploading] = useState(false);
  const descriptionSessionRef = useRef<EditorUploadSession | null>(null);
  const [instructions, setInstructions] = useState("");
  const [companyId, setCompanyId] = useState(lockedCompany?.id ?? "");
  const [collaboratorId, setCollaboratorId] = useState("");
  const [kind, setKind] = useState<Kind>("unica");
  const [startDate, setStartDate] = useState(todayISO());
  const [dueTime, setDueTime] = useState("");
  const [weekdays, setWeekdays] = useState<Set<number>>(new Set());
  const [endDate, setEndDate] = useState("");
  const [listing, setListing] = useState<ListingFormValue>(emptyListingForm());
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [isPending, startTransition] = useTransition();
  // Confirmação ao criar tarefa em cliente de grupo PARADO (só aviso; cancelar
  // volta ao formulário sem perder o que foi preenchido).
  const [confirmPaused, setConfirmPaused] = useState(false);

  // Nome do grupo PARADO da empresa escolhida (ou travada), quando houver — o
  // gatilho do aviso. Empresa fora do mapa ⇒ undefined ⇒ sem faixa nem confirmação.
  const pausedGroupName = companyId ? pausedGroupByCompany[companyId] : undefined;

  // Âncora (0090): as opções de colaborador dependem da empresa escolhida —
  // só os responsáveis por ela. Sem empresa, sem opções. EXCEÇÃO: o admin pode
  // designar QUALQUER colaborador (mesmo fora da carteira); nesse caso a empresa
  // aparece temporária no painel da pessoa e conta como "fora da carteira" na
  // Capacidade. O servidor aplica a mesma regra.
  const allowedCollaborators = useMemo(() => {
    if (!companyId) return [];
    if (isAdmin) return collaborators;
    const allowed = new Set(responsiblesByCompany[companyId] ?? []);
    return collaborators.filter((c) => allowed.has(c.id));
  }, [companyId, collaborators, responsiblesByCompany, isAdmin]);

  // Se a empresa muda e o colaborador escolhido deixa de ser oferecido, limpa.
  useEffect(() => {
    if (collaboratorId && !allowedCollaborators.some((c) => c.id === collaboratorId)) {
      setCollaboratorId("");
    }
  }, [allowedCollaborators, collaboratorId]);

  // Admin designou alguém que NÃO é responsável pela empresa? Avisa que a
  // atribuição é "fora da carteira" (comportamento intencional, não erro).
  const selectedOutOfPortfolio = useMemo(() => {
    if (!isAdmin || !companyId || !collaboratorId) return false;
    const responsibles = new Set(responsiblesByCompany[companyId] ?? []);
    return !responsibles.has(collaboratorId);
  }, [isAdmin, companyId, collaboratorId, responsiblesByCompany]);

  // A categoria é a PRIMEIRA decisão e muda o resto do formulário.
  const isListing = category === "listagem";
  // Pontual quando: listagem (sempre), ou tipo "única" (consultor sempre cai
  // aqui, pois o campo de tipo nem aparece).
  const isPunctual = isListing || kind === "unica";
  // "Encerra em" (diária) é OBRIGATÓRIO na criação e só aceita datas FUTURAS (a
  // partir de amanhã, BRT) — nunca hoje nem passado.
  const minEndDate = shiftIso(todayBRT(), 1);

  function reset() {
    setCategory("");
    setDescription("");
    setDescriptionEmpty(true);
    setDescriptionAttachments([]);
    setDescriptionUploading(false);
    setInstructions("");
    setCompanyId(lockedCompany?.id ?? "");
    setCollaboratorId("");
    setKind("unica");
    setStartDate(todayISO());
    setDueTime("");
    setWeekdays(new Set());
    setEndDate("");
    setListing(emptyListingForm());
    setError(null);
    setConfirmPaused(false);
  }

  function toggleWeekday(value: number) {
    setWeekdays((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return; // trava reentrância (clique repetido)
    setError(null);
    if (!category) {
      setError("Selecione a categoria da tarefa.");
      return;
    }
    // Descrição obrigatória ao CRIAR (texto em branco não conta; uma imagem
    // colada conta). O servidor também valida (validateTemplateInput).
    if (descriptionEmpty) {
      setError("Informe a descrição da tarefa.");
      return;
    }
    // O seletor de data do projeto não valida no navegador — garantimos aqui.
    if (isPunctual && !startDate.trim()) {
      setError("Informe a data da tarefa.");
      return;
    }
    // Diária: "Encerra em" é obrigatório e precisa ser futuro (a partir de
    // amanhã). O servidor reforça (validateTemplateInput).
    if (!isPunctual) {
      if (!endDate.trim()) {
        setError("Informe a data em que a tarefa diária encerra.");
        return;
      }
      if (endDate < minEndDate) {
        setError("A data de encerramento deve ser futura (a partir de amanhã).");
        return;
      }
    }
    // Cliente em grupo PARADO: confirma antes de criar (só aviso, nada bloqueia).
    // A validação já passou, então o diálogo não reaparece por erro de preenchimento.
    if (pausedGroupName) {
      setConfirmPaused(true);
      return;
    }
    void doCreate();
  }

  // A criação em si — chamada direto quando a empresa não está parada, ou pela
  // confirmação quando está. Devolve o erro para o ConfirmDialog poder exibi-lo
  // sem fechar; no caminho direto, o erro aparece no próprio formulário.
  async function doCreate(): Promise<{ error?: string | null }> {
    setSubmitting(true);
    try {
      const { error: actionError } = await createTaskTemplate({
        category,
        description,
        descriptionAttachments,
        instructions,
        companyId,
        collaboratorId,
        // Admin e consultor escolhem única/diária; listagem é sempre pontual. O
        // servidor (validateTemplateInput) e o trigger do banco reforçam.
        kind: !isListing && kind === "diaria" ? "diaria" : "unica",
        startDate,
        dueTime,
        weekdays: Array.from(weekdays),
        endDate,
        templateType: isListing ? "listagem" : "padrao",
        brands: isListing ? listing.brands : [],
        marketplaces: isListing ? Array.from(listing.marketplaces) : [],
        needsMargin: isListing ? listing.needsMargin : false,
        taxRate:
          isListing && listing.needsMargin && listing.taxRate.trim() !== ""
            ? Number(listing.taxRate)
            : null,
      });

      if (actionError) {
        setError(actionError);
        return { error: actionError };
      }

      // Criou: os uploads da descrição agora pertencem à tarefa.
      descriptionSessionRef.current?.commit();
      reset();
      setOpen(false);
      startTransition(() => router.refresh());
      return { error: null };
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <div className="mb-6">
        <button type="button" onClick={() => setOpen(true)} className={btnPrimary}>
          Nova tarefa
        </button>
      </div>
    );
  }

  const sectionTitle =
    "text-xs font-semibold uppercase tracking-wide text-fg-subtle";

  return (
    <form
      onSubmit={handleSubmit}
      className="mb-6 space-y-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6"
    >
      <h2 className="font-semibold text-fg">Nova tarefa</h2>

      {/* Aviso de cliente em grupo PARADO — aparece assim que a empresa escolhida
          (ou travada) está num grupo parado. Só informa; não impede criar. */}
      {pausedGroupName && <PausedCompanyBanner groupName={pausedGroupName} />}

      {/* Grupo TAREFA: categoria (a primeira decisão), descrição, instruções. */}
      <div className="space-y-4">
        <p className={sectionTitle}>Tarefa</p>

        {/* Categoria em destaque — muda o resto do formulário. */}
        <fieldset className="rounded-xl border border-line bg-surface-2/50 p-4">
          <legend className="px-1 text-sm font-semibold text-fg">
            Categoria
          </legend>
          <div className="flex flex-wrap gap-2">
            {TASK_CATEGORIES.map((c) => {
              const active = category === c.value;
              return (
                <label key={c.value} className={chipClass(active)}>
                  <input
                    type="radio"
                    name="task-category"
                    className="accent-risd"
                    checked={active}
                    onChange={() => setCategory(c.value)}
                  />
                  {c.label}
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* O resto do formulário só aparece depois de escolher a categoria. */}
        {category && (
          <>
            <div>
              <label className={labelClass}>
                Descrição{" "}
                <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                  *
                </span>
              </label>
              <TaskRichEditor
                userId={userId}
                companyId={companyId || null}
                placeholder="Descreva a tarefa…"
                onChange={(html, isEmpty) => {
                  setDescription(html);
                  setDescriptionEmpty(isEmpty);
                }}
                onAttachmentsChange={setDescriptionAttachments}
                onUploadingChange={setDescriptionUploading}
                sessionRef={descriptionSessionRef}
              />
              {!companyId && (
                <p className={`mt-1 ${hintClass}`}>
                  Para colar imagens ou anexar arquivos, escolha a empresa (na
                  seção Execução).
                </p>
              )}
            </div>

            <div>
              <label htmlFor="task-instructions" className={labelClass}>
                Instruções <span className={hintClass}>(opcional)</span>
              </label>
              <textarea
                id="task-instructions"
                rows={3}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                className={inputClass}
              />
            </div>

            {isListing && (
              <ListingFields
                idPrefix="new-listing"
                value={listing}
                onChange={(patch) =>
                  setListing((prev) => ({ ...prev, ...patch }))
                }
              />
            )}
          </>
        )}
      </div>

      {/* Grupo EXECUÇÃO: quem, onde e quando. */}
      {category && (
        <div className="space-y-4 border-t border-line pt-6">
          <p className={sectionTitle}>Execução</p>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="task-company" className={labelClass}>
                Empresa
              </label>
              {lockedCompany ? (
                <div
                  id="task-company"
                  className={`${inputClass} flex items-center justify-between bg-surface-2 text-fg-muted`}
                >
                  <span className="truncate">{lockedCompany.name}</span>
                  <span className="ml-2 shrink-0 text-xs text-fg-subtle">
                    empresa atual
                  </span>
                </div>
              ) : (
                <Combobox
                  id="task-company"
                  value={companyId}
                  onChange={setCompanyId}
                  options={companies.map((c) => ({
                    value: c.id,
                    label: c.name,
                    hint: tradeHint(c.name, c.tradeName) ?? undefined,
                  }))}
                  ariaLabel="Empresa"
                  searchPlaceholder="Buscar empresa…"
                />
              )}
            </div>
            <div>
              <label htmlFor="task-collaborator" className={labelClass}>
                Colaborador
              </label>
              {!companyId ? (
                <p className={`${hintClass} mt-1`}>Selecione a empresa primeiro.</p>
              ) : allowedCollaborators.length === 0 ? (
                <p className={`${hintClass} mt-1`}>
                  Nenhum responsável vinculado a esta empresa. Vincule alguém em
                  Editar empresa antes de criar a tarefa.
                </p>
              ) : (
                <>
                  <Combobox
                    id="task-collaborator"
                    value={collaboratorId}
                    onChange={setCollaboratorId}
                    options={allowedCollaborators.map((p) => ({
                      value: p.id,
                      label: p.full_name || p.email,
                    }))}
                    ariaLabel="Colaborador"
                    searchPlaceholder="Buscar colaborador…"
                  />
                  {selectedOutOfPortfolio && (
                    <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                      Fora da carteira: a empresa aparecerá no painel desta pessoa
                      enquanto a tarefa estiver aberta e some ao finalizar; conta
                      na Capacidade como “fora da carteira”.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Tipo (única/diária) — admin e consultor; não se aplica a Listagem. */}
          {!isListing && (
            <fieldset>
              <legend className={labelClass}>Tipo</legend>
              <div className="flex flex-wrap gap-2">
                {KIND_OPTIONS.map((opt) => {
                  const active = kind === opt.value;
                  return (
                    <label key={opt.value} className={chipClass(active)}>
                      <input
                        type="radio"
                        name="task-kind"
                        className="accent-risd"
                        checked={active}
                        onChange={() => setKind(opt.value)}
                      />
                      {opt.label}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}

          {/* Quando: pontual (data + horário) OU diária (dias + limite + fim). */}
          {isPunctual ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelClass}>Prazo de entrega</label>
                <DateField
                  value={startDate}
                  onChange={setStartDate}
                  ariaLabel="Prazo de entrega da tarefa"
                />
              </div>
              <div>
                <label htmlFor="task-due-unica" className={labelClass}>
                  Horário <span className={hintClass}>(opcional)</span>
                </label>
                <input
                  id="task-due-unica"
                  type="time"
                  value={dueTime}
                  onChange={(e) => setDueTime(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <fieldset>
                <legend className={labelClass}>Dias da semana</legend>
                <div className="flex flex-wrap gap-2">
                  {WEEKDAYS.map((d) => {
                    const checked = weekdays.has(d.value);
                    return (
                      <label key={d.value} className={chipClass(checked)}>
                        <input
                          type="checkbox"
                          className="accent-risd"
                          checked={checked}
                          onChange={() => toggleWeekday(d.value)}
                        />
                        {d.label}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="task-due-diaria" className={labelClass}>
                    Horário-limite <span className={hintClass}>(opcional)</span>
                  </label>
                  <input
                    id="task-due-diaria"
                    type="time"
                    value={dueTime}
                    onChange={(e) => setDueTime(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>
                    Encerra em{" "}
                    <span className="text-red-600 dark:text-red-400" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <DateField
                    value={endDate}
                    onChange={setEndDate}
                    ariaLabel="Data em que a tarefa diária encerra"
                    minIso={minEndDate}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={submitting || isPending || descriptionUploading}
          title={
            descriptionUploading ? "Aguarde o envio dos anexos." : undefined
          }
          className={btnPrimary}
        >
          {submitting || isPending ? "Salvando…" : "Salvar tarefa"}
        </button>
        <button
          type="button"
          onClick={() => {
            // Cancelou a criação: os uploads da descrição são descartados do
            // Storage (não viram órfãos).
            descriptionSessionRef.current?.discard();
            reset();
            setOpen(false);
          }}
          className={btnSecondary}
        >
          Cancelar
        </button>
      </div>

      {/* Confirmação de criar tarefa em cliente parado. Confirmar cria; cancelar
          fecha o diálogo e mantém o formulário preenchido (nada é perdido). */}
      <ConfirmDialog
        open={confirmPaused}
        tone="primary"
        title={`Este cliente está no grupo “${pausedGroupName ?? ""}”.`}
        description="Criar a tarefa mesmo assim?"
        confirmLabel="Criar tarefa"
        cancelLabel="Cancelar"
        onClose={() => setConfirmPaused(false)}
        onConfirm={doCreate}
      />
    </form>
  );
}
