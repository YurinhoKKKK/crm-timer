"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { inputClass, labelClass, btnPrimary, btnSecondary, chipClass } from "@/lib/ui";
import { DateTimeField } from "@/components/DateField";
import TaskRichContent from "@/components/TaskRichContent";
import PersonalRichEditor from "@/components/personal/PersonalRichEditor";
import type { EditorUploadSession } from "@/components/company-central/NoteEditor";
import type { NoteAttachmentMeta } from "@/lib/notes";
import {
  PERSONAL_PRIORITY_LABEL,
  type PersonalPriority,
  type PersonalTaskView,
} from "@/lib/personal";
import {
  addPersonalItem,
  cancelPersonal,
  concludePersonal,
  createPersonal,
  deletePersonalItem,
  getPersonalDetail,
  loadMorePersonalDone,
  reopenPersonal,
  reorderPersonalItems,
  togglePersonalItem,
  updatePersonal,
  updatePersonalItem,
  type PersonalDetail,
} from "@/app/personal-actions";

// Aba "Pessoal" do Meu trabalho (0194): tarefas livres, lembretes e
// checklists, fora do mundo das tarefas tipadas (sem timer, atraso permanente,
// justificativa ou rankings). Vencida só ganha destaque visual simples.

const TZ = "America/Sao_Paulo";

export type PersonOption = { id: string; name: string };
export type CompanyOption = { id: string; name: string };

type Filter = "minhas" | "para_outros";

function fmtDateTimeBRT(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: TZ,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function dayKeyBRT(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: TZ });
}

// Valor do DateTimeField (wall-clock local "AAAA-MM-DDTHH:mm") -> ISO UTC.
function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

// ISO -> valor do DateTimeField no relógio local (edição).
function isoToLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function priorityChip(p: PersonalPriority): string {
  const base = "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium";
  if (p === "alta")
    return `${base} border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-300`;
  if (p === "baixa")
    return `${base} border-line bg-surface-2 text-fg-subtle`;
  return `${base} border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300`;
}

export default function PersonalBoard({
  viewerId,
  viewerIsAdmin,
  ownerId,
  ownerName,
  people,
  companies,
  open,
  done,
  doneHasMore,
  openItemId,
}: {
  viewerId: string;
  viewerIsAdmin: boolean;
  ownerId: string;
  ownerName: string;
  people: PersonOption[];
  companies: CompanyOption[];
  // Abertas (todas) e fechadas (1ª página); doneHasMore liga o "ver mais".
  open: PersonalTaskView[];
  done: PersonalTaskView[];
  doneHasMore: boolean;
  openItemId: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startNav] = useTransition();
  const viewingOther = ownerId !== viewerId;

  const [filter, setFilter] = useState<Filter>("minhas");
  const [formTask, setFormTask] = useState<
    | { mode: "create" }
    | { mode: "edit"; task: PersonalTaskView; detail: PersonalDetail }
    | null
  >(null);
  const [openId, setOpenId] = useState<string | null>(openItemId);
  const [showDone, setShowDone] = useState(false);
  // Paginação das Concluídas (0196): "ver mais" acumula em extraDone. Reseta
  // quando a 1ª página muda (troca de pessoa, ou refresh após uma ação).
  const [extraDone, setExtraDone] = useState<PersonalTaskView[]>([]);
  const [moreDone, setMoreDone] = useState(doneHasMore);
  const [loadingMore, setLoadingMore] = useState(false);
  const doneSig = done.map((t) => t.id).join(",") + `|${doneHasMore}`;
  useEffect(() => {
    setExtraDone([]);
    setMoreDone(doneHasMore);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneSig]);

  // Link do sino (?item=): abre o detalhe do item apontado.
  useEffect(() => {
    if (openItemId) setOpenId(openItemId);
  }, [openItemId]);

  function goPerson(next: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("aba", "pessoal");
    if (next && next !== viewerId) params.set("pessoa", next);
    else params.delete("pessoa");
    params.delete("item");
    startNav(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  }

  // Filtro da tela: no próprio espaço, "minhas" (sou dono) ou "para outros"
  // (criei para alguém). Admin vendo outra pessoa: só o que é dela.
  const applyFilter = useCallback(
    (list: PersonalTaskView[]) => {
      if (viewingOther) return list.filter((t) => t.ownerId === ownerId);
      if (filter === "para_outros")
        return list.filter((t) => t.creatorId === viewerId && t.ownerId !== viewerId);
      return list.filter((t) => t.ownerId === viewerId);
    },
    [viewingOther, filter, ownerId, viewerId]
  );

  const visibleOpen = useMemo(() => applyFilter(open), [applyFilter, open]);
  const allDone = useMemo(() => [...done, ...extraDone], [done, extraDone]);
  // Concluídas/canceladas já vêm do banco por closed_at desc (e as páginas
  // seguintes também); o filtro da tela preserva a ordem.
  const concluidas = useMemo(() => applyFilter(allDone), [applyFilter, allDone]);

  const now = Date.now();
  const todayKey = dayKeyBRT(new Date());
  const sections = useMemo(() => {
    const tarefas = visibleOpen.filter((t) => t.kind === "tarefa");
    const byDue = (t: PersonalTaskView) => (t.dueAtISO ? new Date(t.dueAtISO).getTime() : 0);
    return {
      atrasadas: tarefas
        .filter((t) => t.dueAtISO && new Date(t.dueAtISO).getTime() < now)
        .sort((a, b) => byDue(a) - byDue(b)),
      hoje: tarefas
        .filter(
          (t) =>
            t.dueAtISO &&
            new Date(t.dueAtISO).getTime() >= now &&
            dayKeyBRT(new Date(t.dueAtISO)) === todayKey
        )
        .sort((a, b) => byDue(a) - byDue(b)),
      proximas: tarefas
        .filter(
          (t) =>
            t.dueAtISO &&
            new Date(t.dueAtISO).getTime() >= now &&
            dayKeyBRT(new Date(t.dueAtISO)) !== todayKey
        )
        .sort((a, b) => byDue(a) - byDue(b)),
      semData: tarefas.filter((t) => !t.dueAtISO),
      lembretes: visibleOpen
        .filter((t) => t.kind === "lembrete")
        .sort((a, b) =>
          (a.remindAtISO ?? "").localeCompare(b.remindAtISO ?? "")
        ),
    };
  }, [visibleOpen, now, todayKey]);

  // "Ver mais": próxima página de fechadas (offset = quantas já carregadas).
  async function loadMoreDone() {
    setLoadingMore(true);
    const res = await loadMorePersonalDone(ownerId, done.length + extraDone.length);
    setLoadingMore(false);
    if (res.error) {
      alert(res.error);
      return;
    }
    setExtraDone((prev) => [...prev, ...res.tasks]);
    setMoreDone(res.hasMore);
  }

  async function openEdit(task: PersonalTaskView) {
    const res = await getPersonalDetail(task.id);
    if (res.error || !res.detail) {
      alert(res.error ?? "Não foi possível abrir o item.");
      return;
    }
    setFormTask({ mode: "edit", task, detail: res.detail });
  }

  const sectionDefs: { key: string; title: string; items: PersonalTaskView[]; late?: boolean }[] = [
    { key: "hoje", title: "Hoje", items: sections.hoje },
    { key: "atrasadas", title: "Atrasadas", items: sections.atrasadas, late: true },
    { key: "proximas", title: "Próximas", items: sections.proximas },
    { key: "semdata", title: "Sem data", items: sections.semData },
    { key: "lembretes", title: "Lembretes", items: sections.lembretes },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {!viewingOther && (
            <>
              <button
                type="button"
                className={chipClass(filter === "minhas")}
                onClick={() => setFilter("minhas")}
              >
                Minhas
              </button>
              <button
                type="button"
                className={chipClass(filter === "para_outros")}
                onClick={() => setFilter("para_outros")}
              >
                Criadas por mim para outros
              </button>
            </>
          )}
        </div>
        {viewerIsAdmin && (
          <label className="flex items-center gap-2 text-sm text-fg-muted">
            Ver espaço de
            <select
              className={`${inputClass} w-auto`}
              value={viewingOther ? ownerId : viewerId}
              onChange={(e) => goPerson(e.target.value)}
              aria-label="Ver espaço de outra pessoa"
            >
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {viewingOther && (
        <div className="rounded-xl border border-risd/40 bg-brand-tint px-4 py-2 text-sm text-fg">
          Vendo como {ownerName}
        </div>
      )}

      {!formTask && (
        <button
          type="button"
          className="w-full rounded-2xl border border-dashed border-line bg-surface px-4 py-3 text-left text-sm text-fg-subtle transition hover:border-risd/60 hover:text-fg"
          onClick={() => setFormTask({ mode: "create" })}
        >
          + Adicionar tarefa ou lembrete
        </button>
      )}

      {formTask && (
        <PersonalForm
          viewerId={viewerId}
          defaultOwnerId={viewingOther ? ownerId : viewerId}
          people={people}
          companies={companies}
          edit={formTask.mode === "edit" ? formTask : null}
          onClose={() => setFormTask(null)}
        />
      )}

      {sectionDefs.map((s) =>
        s.items.length === 0 ? null : (
          <section key={s.key}>
            <h3 className="mb-2 text-sm font-medium text-fg-muted">
              {s.title}{" "}
              <span className="text-fg-subtle">({s.items.length})</span>
            </h3>
            <div className="space-y-2">
              {s.items.map((t) => (
                <PersonalCard
                  key={t.id}
                  task={t}
                  late={Boolean(s.late)}
                  spaceOwnerId={ownerId}
                  viewerId={viewerId}
                  viewerIsAdmin={viewerIsAdmin}
                  open={openId === t.id}
                  onToggleOpen={() => setOpenId(openId === t.id ? null : t.id)}
                  onEdit={() => void openEdit(t)}
                />
              ))}
            </div>
          </section>
        )
      )}

      {visibleOpen.length === 0 && concluidas.length === 0 && (
        <div className="rounded-2xl border border-line bg-surface p-10 text-center text-sm text-fg-subtle shadow-card">
          Nada por aqui ainda. Crie a primeira tarefa ou lembrete acima.
        </div>
      )}

      {concluidas.length > 0 && (
        <section>
          <button
            type="button"
            className="mb-2 flex items-center gap-2 text-sm font-medium text-fg-muted transition hover:text-fg"
            onClick={() => setShowDone((v) => !v)}
            aria-expanded={showDone}
          >
            <span aria-hidden>{showDone ? "▾" : "▸"}</span>
            Concluídas{" "}
            <span className="text-fg-subtle">
              ({concluidas.length}
              {moreDone ? "+" : ""})
            </span>
          </button>
          {showDone && (
            <div className="space-y-2">
              {concluidas.map((t) => (
                <PersonalCard
                  key={t.id}
                  task={t}
                  late={false}
                  spaceOwnerId={ownerId}
                  viewerId={viewerId}
                  viewerIsAdmin={viewerIsAdmin}
                  open={openId === t.id}
                  onToggleOpen={() => setOpenId(openId === t.id ? null : t.id)}
                  onEdit={() => void openEdit(t)}
                />
              ))}
              {moreDone && (
                <button
                  type="button"
                  className={`${btnSecondary} w-full`}
                  disabled={loadingMore}
                  onClick={() => void loadMoreDone()}
                >
                  {loadingMore ? "Carregando…" : "Ver mais"}
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cartão + detalhe
// ---------------------------------------------------------------------------
function PersonalCard({
  task,
  late,
  spaceOwnerId,
  viewerId,
  viewerIsAdmin,
  open,
  onToggleOpen,
  onEdit,
}: {
  task: PersonalTaskView;
  late: boolean;
  // Dono do ESPAÇO exibido: a marca "de [nome]" é a visão do dono (vale também
  // quando o admin vê o espaço de outra pessoa); "para [nome]" só aparece na
  // lista "criadas por mim para outros" do próprio espaço.
  spaceOwnerId: string;
  viewerId: string;
  viewerIsAdmin: boolean;
  open: boolean;
  onToggleOpen: () => void;
  onEdit: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<PersonalDetail | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [canceling, setCanceling] = useState(false);
  const [newItem, setNewItem] = useState("");
  const cardRef = useRef<HTMLDivElement | null>(null);

  const isOwner = task.ownerId === viewerId;
  const isCreator = task.creatorId === viewerId;
  const canEdit = isOwner || isCreator || viewerIsAdmin;
  const canConclude = isOwner || viewerIsAdmin;
  const canCancel = isCreator || viewerIsAdmin;
  const openTask = task.status === "aberta";
  // Reabrir (0196): dono reabre o que concluiu; criador o que cancelou; admin
  // tudo (espelha a RPC personal_task_reopen).
  const canReopen =
    viewerIsAdmin ||
    (task.status === "concluida" && isOwner) ||
    (task.status === "cancelada" && isCreator);

  useEffect(() => {
    if (!open) return;
    cardRef.current?.scrollIntoView({ block: "nearest" });
    let alive = true;
    void getPersonalDetail(task.id).then((res) => {
      if (alive && res.detail) setDetail(res.detail);
    });
    return () => {
      alive = false;
    };
  }, [open, task.id]);

  async function run(fn: () => Promise<{ error: string | null }>) {
    setBusy(true);
    setError(null);
    const res = await fn();
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return false;
    }
    router.refresh();
    return true;
  }

  async function refreshDetail() {
    const res = await getPersonalDetail(task.id);
    if (res.detail) setDetail(res.detail);
  }

  const items = detail?.items ?? task.items;
  const doneCount = items.filter((i) => i.done).length;
  const whenISO = task.kind === "lembrete" ? task.remindAtISO : task.dueAtISO;

  return (
    <div
      ref={cardRef}
      className={`rounded-2xl border bg-surface shadow-card transition ${
        late && openTask ? "border-red-400/60" : "border-line"
      }`}
    >
      <button
        type="button"
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left"
        onClick={onToggleOpen}
        aria-expanded={open}
      >
        <span
          className={`text-sm font-medium ${
            task.status === "aberta" ? "text-fg" : "text-fg-subtle line-through"
          }`}
        >
          {task.kind === "lembrete" && (
            <span className="mr-1.5" aria-hidden>
              ⏰
            </span>
          )}
          {task.title}
        </span>
        {task.kind === "tarefa" && (
          <span className={priorityChip(task.priority)}>
            {PERSONAL_PRIORITY_LABEL[task.priority]}
          </span>
        )}
        {whenISO && (
          <span
            className={`text-xs tabular-nums ${
              late && openTask ? "font-semibold text-red-600 dark:text-red-400" : "text-fg-subtle"
            }`}
          >
            {fmtDateTimeBRT(whenISO)}
          </span>
        )}
        {items.length > 0 && (
          <span className="text-xs tabular-nums text-fg-subtle">
            {doneCount}/{items.length}
          </span>
        )}
        {task.companyName && (
          <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[11px] text-fg-muted">
            {task.companyName}
          </span>
        )}
        {task.ownerId !== spaceOwnerId ? (
          <span className="text-[11px] text-fg-subtle">para {task.ownerName ?? "colega"}</span>
        ) : task.creatorId && task.creatorId !== task.ownerId ? (
          <span className="text-[11px] text-fg-subtle">de {task.creatorName ?? "colega"}</span>
        ) : null}
        {task.status === "concluida" && (
          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
            Concluída
          </span>
        )}
        {task.status === "cancelada" && (
          <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[11px] text-fg-subtle">
            Cancelada
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-3 border-t border-line px-4 py-3">
          {detail === null ? (
            <p className="text-sm text-fg-subtle">Carregando…</p>
          ) : (
            <>
              {(detail.view.html || detail.view.text || detail.view.attachments.length > 0) && (
                <TaskRichContent view={detail.view} compactAttachments />
              )}
              {task.status === "cancelada" && task.cancelReason && (
                <p className="text-sm text-fg-muted">
                  Motivo do cancelamento: {task.cancelReason}
                </p>
              )}
              {task.kind === "tarefa" && (openTask || items.length > 0) && (
                <Checklist
                  taskId={task.id}
                  items={items}
                  canEdit={canEdit && openTask}
                  newItem={newItem}
                  onNewItemChange={setNewItem}
                  onChanged={() => {
                    void refreshDetail();
                  }}
                />
              )}
            </>
          )}
          {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          {openTask && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {canConclude && (
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={busy}
                  onClick={() => void run(() => concludePersonal(task.id))}
                >
                  Concluir
                </button>
              )}
              {canEdit && (
                <button type="button" className={btnSecondary} disabled={busy} onClick={onEdit}>
                  Editar
                </button>
              )}
              {canCancel && !canceling && (
                <button
                  type="button"
                  className={btnSecondary}
                  disabled={busy}
                  onClick={() => setCanceling(true)}
                >
                  Cancelar item
                </button>
              )}
            </div>
          )}
          {openTask && canceling && (
            <div className="rounded-lg border border-line bg-surface-2/40 p-3">
              <label className={labelClass}>Motivo do cancelamento (opcional)</label>
              <input
                className={inputClass}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Por que este item sai da lista?"
              />
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={busy}
                  onClick={() =>
                    void run(() => cancelPersonal(task.id, cancelReason.trim())).then(
                      (ok) => ok && setCanceling(false)
                    )
                  }
                >
                  Confirmar cancelamento
                </button>
                <button
                  type="button"
                  className={btnSecondary}
                  onClick={() => setCanceling(false)}
                >
                  Voltar
                </button>
              </div>
            </div>
          )}
          {!openTask && canReopen && (
            <div className="pt-1">
              <button
                type="button"
                className={btnSecondary}
                disabled={busy}
                onClick={() => void run(() => reopenPersonal(task.id))}
              >
                Reabrir
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Checklist (progresso 3/7; marcar, editar, reordenar e apagar itens)
// ---------------------------------------------------------------------------
function Checklist({
  taskId,
  items,
  canEdit,
  newItem,
  onNewItemChange,
  onChanged,
}: {
  taskId: string;
  items: { id: string; content: string; done: boolean }[];
  canEdit: boolean;
  newItem: string;
  onNewItemChange: (v: string) => void;
  onChanged: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");

  async function act(fn: () => Promise<{ error: string | null }>) {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (res.error) {
      alert(res.error);
      return;
    }
    onChanged();
    router.refresh();
  }

  function move(index: number, dir: -1 | 1) {
    const order = items.map((i) => i.id);
    const j = index + dir;
    if (j < 0 || j >= order.length) return;
    [order[index], order[j]] = [order[j], order[index]];
    void act(() => reorderPersonalItems(taskId, order));
  }

  return (
    <div>
      <p className="mb-1 text-xs font-medium text-fg-muted">
        Checklist{" "}
        <span className="tabular-nums text-fg-subtle">
          {items.filter((i) => i.done).length}/{items.length}
        </span>
      </p>
      <ul className="space-y-1">
        {items.map((it, idx) => (
          <li key={it.id} className="group flex items-center gap-2">
            <input
              type="checkbox"
              checked={it.done}
              disabled={!canEdit || busy}
              onChange={(e) => void act(() => togglePersonalItem(it.id, e.target.checked))}
              aria-label={`Marcar "${it.content}"`}
            />
            {editingId === it.id ? (
              <>
                <input
                  className={`${inputClass} py-1`}
                  value={editingText}
                  onChange={(e) => setEditingText(e.target.value)}
                  autoFocus
                />
                <button
                  type="button"
                  className="text-xs text-risd"
                  disabled={busy}
                  onClick={() =>
                    void act(() => updatePersonalItem(it.id, editingText)).then(() =>
                      setEditingId(null)
                    )
                  }
                >
                  Salvar
                </button>
                <button
                  type="button"
                  className="text-xs text-fg-subtle"
                  onClick={() => setEditingId(null)}
                >
                  Cancelar
                </button>
              </>
            ) : (
              <>
                <span
                  className={`text-sm ${it.done ? "text-fg-subtle line-through" : "text-fg"}`}
                >
                  {it.content}
                </span>
                {canEdit && (
                  <span className="ml-auto hidden items-center gap-1.5 group-hover:flex">
                    <button
                      type="button"
                      className="text-xs text-fg-subtle hover:text-fg"
                      disabled={busy || idx === 0}
                      onClick={() => move(idx, -1)}
                      aria-label="Mover para cima"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="text-xs text-fg-subtle hover:text-fg"
                      disabled={busy || idx === items.length - 1}
                      onClick={() => move(idx, 1)}
                      aria-label="Mover para baixo"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="text-xs text-fg-subtle hover:text-fg"
                      disabled={busy}
                      onClick={() => {
                        setEditingId(it.id);
                        setEditingText(it.content);
                      }}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className="text-xs text-red-500 hover:text-red-600"
                      disabled={busy}
                      onClick={() => void act(() => deletePersonalItem(it.id))}
                    >
                      Apagar
                    </button>
                  </span>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = newItem.trim();
            if (!v) return;
            void act(() => addPersonalItem(taskId, v)).then(() => onNewItemChange(""));
          }}
        >
          <input
            className={`${inputClass} py-1`}
            value={newItem}
            onChange={(e) => onNewItemChange(e.target.value)}
            placeholder="Novo item da checklist"
          />
          <button type="submit" className={btnSecondary} disabled={busy || !newItem.trim()}>
            Adicionar
          </button>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Formulário (criar / editar)
// ---------------------------------------------------------------------------
function PersonalForm({
  viewerId,
  defaultOwnerId,
  people,
  companies,
  edit,
  onClose,
}: {
  viewerId: string;
  defaultOwnerId: string;
  people: PersonOption[];
  companies: CompanyOption[];
  edit: { task: PersonalTaskView; detail: PersonalDetail } | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = edit?.task ?? null;
  const [kind, setKind] = useState<"tarefa" | "lembrete">(t?.kind ?? "tarefa");
  const [ownerId, setOwnerId] = useState(t?.ownerId ?? defaultOwnerId);
  const [title, setTitle] = useState(t?.title ?? "");
  const [priority, setPriority] = useState<PersonalPriority>(t?.priority ?? "media");
  const [companyId, setCompanyId] = useState(t?.companyId ?? "");
  const [dueLocal, setDueLocal] = useState(isoToLocalInput(t?.dueAtISO ?? null));
  const [remindLocal, setRemindLocal] = useState(isoToLocalInput(t?.remindAtISO ?? null));
  const [description, setDescription] = useState(
    edit ? (edit.detail.editHtml ?? edit.detail.view.text ?? "") : ""
  );
  const [attachments, setAttachments] = useState<NoteAttachmentMeta[]>(
    edit?.detail.attachmentsMeta ?? []
  );
  const [items, setItems] = useState<string[]>([]);
  const [itemDraft, setItemDraft] = useState("");
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef<EditorUploadSession | null>(null);

  const isEdit = Boolean(edit);
  // 2º segmento do caminho dos anexos (0196): na criação sou eu (o criador);
  // na edição é o criador original (ou o dono, se o criador saiu do sistema).
  const attachmentCreatorId = isEdit ? (t?.creatorId ?? ownerId) : viewerId;

  async function submit() {
    setError(null);
    if (!title.trim()) {
      setError("Informe o título.");
      return;
    }
    if (kind === "lembrete" && !remindLocal) {
      setError("Informe a data e a hora do lembrete.");
      return;
    }
    setBusy(true);
    const base = {
      ownerId,
      title: title.trim(),
      description: kind === "tarefa" ? description : "",
      attachments: kind === "tarefa" ? attachments : [],
      companyId: companyId || null,
      priority,
      dueAtISO: kind === "tarefa" ? localInputToIso(dueLocal) : null,
      remindAtISO: localInputToIso(remindLocal),
    };
    const res = isEdit
      ? await updatePersonal(edit!.task.id, base)
      : await createPersonal({
          ...base,
          kind,
          items: items.filter((i) => i.trim().length > 0),
        });
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    sessionRef.current?.commit();
    onClose();
    router.refresh();
  }

  function cancel() {
    sessionRef.current?.discard();
    onClose();
  }

  return (
    <div className="rounded-2xl border border-risd/40 bg-surface p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-fg">
          {isEdit
            ? kind === "lembrete"
              ? "Editar lembrete"
              : "Editar tarefa pessoal"
            : "Nova tarefa ou lembrete"}
        </p>
        {!isEdit && (
          <div className="flex gap-2">
            <button type="button" className={chipClass(kind === "tarefa")} onClick={() => setKind("tarefa")}>
              Tarefa
            </button>
            <button
              type="button"
              className={chipClass(kind === "lembrete")}
              onClick={() => setKind("lembrete")}
            >
              Lembrete
            </button>
          </div>
        )}
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={labelClass}>
            Título <span className="text-red-500">*</span>
          </label>
          <input
            className={inputClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === "lembrete" ? "Do que lembrar?" : "O que precisa ser feito?"}
          />
        </div>

        {!isEdit && (
          <div>
            <label className={labelClass}>Para quem</label>
            <select
              className={inputClass}
              value={ownerId}
              onChange={(e) => setOwnerId(e.target.value)}
              aria-label="Responsável pelo item"
            >
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === viewerId ? `${p.name} (eu)` : p.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {kind === "tarefa" && (
          <div>
            <label className={labelClass}>Prioridade</label>
            <div className="flex gap-2">
              {(["baixa", "media", "alta"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={chipClass(priority === p)}
                  onClick={() => setPriority(p)}
                >
                  {PERSONAL_PRIORITY_LABEL[p]}
                </button>
              ))}
            </div>
          </div>
        )}

        {kind === "tarefa" && (
          <div>
            <label className={labelClass}>
              Prazo <span className={`ml-1 ${"font-normal text-fg-subtle"}`}>(opcional)</span>
            </label>
            <DateTimeField value={dueLocal} onChange={setDueLocal} ariaLabel="Prazo" />
          </div>
        )}

        <div>
          <label className={labelClass}>
            Lembrete{" "}
            {kind === "lembrete" ? (
              <span className="text-red-500">*</span>
            ) : (
              <span className="font-normal text-fg-subtle">(opcional)</span>
            )}
          </label>
          <DateTimeField
            value={remindLocal}
            onChange={setRemindLocal}
            ariaLabel="Data e hora do lembrete"
          />
        </div>

        <div>
          <label className={labelClass}>
            Empresa de referência{" "}
            <span className="font-normal text-fg-subtle">(opcional)</span>
          </label>
          <select
            className={inputClass}
            value={companyId}
            onChange={(e) => setCompanyId(e.target.value)}
            aria-label="Empresa de referência"
          >
            <option value="">Sem empresa</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        {kind === "tarefa" && (
          <div className="sm:col-span-2">
            <label className={labelClass}>
              Descrição <span className="font-normal text-fg-subtle">(opcional)</span>
            </label>
            <PersonalRichEditor
              userId={viewerId}
              ownerId={ownerId || null}
              creatorId={attachmentCreatorId || null}
              initialContent={edit ? (edit.detail.editHtml ?? edit.detail.view.text ?? "") : ""}
              initialAttachments={edit?.detail.attachmentsMeta ?? []}
              placeholder="Detalhes, contexto, links…"
              onChange={(html) => setDescription(html)}
              onAttachmentsChange={setAttachments}
              onUploadingChange={setUploading}
              sessionRef={sessionRef}
            />
          </div>
        )}

        {kind === "tarefa" && !isEdit && (
          <div className="sm:col-span-2">
            <label className={labelClass}>
              Checklist <span className="font-normal text-fg-subtle">(opcional)</span>
            </label>
            {items.length > 0 && (
              <ul className="mb-2 space-y-1">
                {items.map((it, idx) => (
                  <li key={idx} className="flex items-center gap-2 text-sm text-fg">
                    <span className="text-fg-subtle" aria-hidden>
                      •
                    </span>
                    {it}
                    <button
                      type="button"
                      className="text-xs text-red-500 hover:text-red-600"
                      onClick={() => setItems(items.filter((_, i) => i !== idx))}
                    >
                      remover
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <input
                className={inputClass}
                value={itemDraft}
                onChange={(e) => setItemDraft(e.target.value)}
                placeholder="Item da checklist"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (itemDraft.trim()) {
                      setItems([...items, itemDraft.trim()]);
                      setItemDraft("");
                    }
                  }
                }}
              />
              <button
                type="button"
                className={btnSecondary}
                disabled={!itemDraft.trim()}
                onClick={() => {
                  setItems([...items, itemDraft.trim()]);
                  setItemDraft("");
                }}
              >
                Adicionar
              </button>
            </div>
          </div>
        )}
      </div>

      {error && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={busy || uploading}
          title={uploading ? "Aguarde os anexos terminarem de subir." : undefined}
          onClick={() => void submit()}
        >
          {isEdit ? "Salvar alterações" : "Criar"}
        </button>
        <button type="button" className={btnSecondary} disabled={busy} onClick={cancel}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
