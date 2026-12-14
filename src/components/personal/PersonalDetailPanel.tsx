"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Bell,
  Building2,
  CalendarDays,
  Check,
  CornerLeftUp,
  Eye,
  Flag,
  MoreHorizontal,
  RotateCcw,
  UserRound,
  X,
  XCircle,
} from "lucide-react";
import Avatar from "@/components/Avatar";
import TaskRichContent from "@/components/TaskRichContent";
import PersonalRichEditor from "@/components/personal/PersonalRichEditor";
import PanelChecklist from "@/components/personal/PanelChecklist";
import PanelAttachments from "@/components/personal/PanelAttachments";
import PanelSubtasks from "@/components/personal/PanelSubtasks";
import Popover, { PopItem } from "@/components/personal/Popover";
import DateMenu from "@/components/personal/DateMenu";
import { useReducedMotion } from "@/components/personal/hooks";
import { btnPrimary, btnSecondary, inputClass } from "@/lib/ui";
import type { NoteAttachmentMeta } from "@/lib/notes";
import type { PersonalPriority } from "@/lib/personal";
import type { PersonalDetail, SubtaskInput } from "@/app/personal-actions";
import {
  fullDateTimeBRT,
  isLive,
  relativeDue,
  shortDateTimeBRT,
  type PersonalPatch,
  type RowTask,
} from "@/lib/personal-format";

// Painel lateral de detalhes: tudo se edita NO LUGAR, com gravação ao sair do
// campo. Em tela estreita vira tela cheia. Fecha no Esc (atalho global do
// quadro) e clicando fora. Ações secundárias moram no menu de três pontos.
// Subtarefa (0200) mostra "Subtarefa de [mãe]" no topo e o seletor de
// responsável; a tarefa-mãe ganha a seção Subtarefas e o seletor de status.

export type SavingState = "idle" | "saving" | "saved" | "error";

const PRIORITY_CHIP: Record<PersonalPriority, { on: string; label: string }> = {
  baixa: { on: "border-line-strong bg-surface-2 text-fg", label: "Baixa" },
  media: {
    on: "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    label: "Média",
  },
  alta: {
    on: "border-red-500/50 bg-red-500/10 text-red-600 dark:text-red-300",
    label: "Alta",
  },
};

export default function PersonalDetailPanel({
  task,
  parentTask,
  detail,
  companies,
  people,
  viewerId,
  viewerIsAdmin,
  teamCanAdd,
  nowMs,
  saving,
  onClose,
  onConclude,
  onReopen,
  onCancelTask,
  onPatch,
  onSetStatus,
  onOpenTask,
  onConcludeTask,
  onReopenTask,
  onAddSubtask,
  onReorderSubtasks,
  onItemToggle,
  onItemUpdate,
  onItemDelete,
  onItemAdd,
  onItemRetry,
  onItemReorder,
  failedItemIds,
}: {
  task: RowTask;
  // Mãe desta subtarefa (null em tarefa raiz e lembrete).
  parentTask: RowTask | null;
  detail: PersonalDetail | null;
  companies: { id: string; name: string }[];
  people: { id: string; name: string }[];
  viewerId: string;
  viewerIsAdmin: boolean;
  // Quem atende a empresa da árvore pode criar subtarefa (regra no banco).
  teamCanAdd: boolean;
  nowMs: number;
  saving: SavingState;
  onClose: () => void;
  onConclude: () => void;
  onReopen: () => void;
  onCancelTask: (reason: string) => void;
  onPatch: (patch: PersonalPatch) => void;
  onSetStatus: (status: "aberta" | "em_andamento") => void;
  // Navega para outro item (a mãe ou uma subtarefa).
  onOpenTask: (id: string) => void;
  onConcludeTask: (id: string) => void;
  onReopenTask: (id: string) => void;
  onAddSubtask: (input: SubtaskInput) => void;
  onReorderSubtasks: (ids: string[]) => void;
  onItemToggle: (itemId: string, done: boolean) => void;
  onItemUpdate: (itemId: string, content: string) => void;
  onItemDelete: (itemId: string) => void;
  onItemAdd: (content: string, afterId: string | null) => string | null;
  onItemRetry: (itemId: string) => void;
  onItemReorder: (ids: string[]) => void;
  // Itens da fila cuja gravação falhou (mostram "Tentar de novo").
  failedItemIds: ReadonlySet<string>;
}) {
  const reduced = useReducedMotion();
  const panelRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);

  const isOwner = task.ownerId === viewerId;
  const isCreator = task.creatorId === viewerId;
  // Dono/criador da MÃE mandam na subtarefa ("tudo na árvore").
  const treeMgr =
    !!parentTask &&
    (parentTask.ownerId === viewerId || parentTask.creatorId === viewerId);
  const openTask = isLive(task.status);
  const canEdit = openTask && (isOwner || isCreator || viewerIsAdmin || treeMgr);
  const canConclude = openTask && (isOwner || viewerIsAdmin || treeMgr);
  const canCancel = openTask && (isCreator || viewerIsAdmin || treeMgr);
  const canReopen =
    viewerIsAdmin ||
    (!!parentTask && treeMgr && !openTask) ||
    (task.status === "concluida" && isOwner) ||
    (task.status === "cancelada" && isCreator);
  // Subtarefas vivas da mãe (aviso no cancelamento; o diálogo de concluir
  // vive no contêiner, que intercepta o onConclude).
  const liveSubs = task.subtasks.filter((s) => isLive(s.status)).length;
  const canManageSubs = openTask && (isOwner || isCreator || viewerIsAdmin);
  const canAddSub = canManageSubs || (openTask && teamCanAdd);
  // Nota transitória ao vincular empresa ("quem atende vai ver").
  const [companyNote, setCompanyNote] = useState(false);

  // Slide de entrada (uma vez por montagem do painel).
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  // Clique FORA fecha (a lista continua visível e clicável por trás).
  // Menus e diálogos PORTALIZADOS (Popover no body, SubtasksDialog) ficam
  // fora do DOM do painel: cliques neles NÃO são "fora".
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("[data-pessoal-overlay]")) return;
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [onClose]);

  // Título editável no lugar. O Esc descarta via ref: o blur que ele provoca
  // dispara o onBlur ANTES de o estado restaurado valer, e gravaria o texto
  // descartado sem esta guarda.
  const [title, setTitle] = useState(task.title);
  const titleDiscardRef = useRef(false);
  useEffect(() => setTitle(task.title), [task.id, task.title]);
  function commitTitle() {
    const t = title.trim();
    if (!t) {
      setTitle(task.title);
      return;
    }
    if (t !== task.title) onPatch({ title: t });
  }

  const [menu, setMenu] = useState<
    null | "acoes" | "prazo" | "lembrete" | "empresa" | "responsavel"
  >(null);
  const [cancelMode, setCancelMode] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [companyQuery, setCompanyQuery] = useState("");

  const filteredCompanies = useMemo(() => {
    const q = companyQuery.trim().toLowerCase();
    if (!q) return companies;
    return companies.filter((c) => c.name.toLowerCase().includes(q));
  }, [companies, companyQuery]);

  const due = task.dueAtISO ? relativeDue(task.dueAtISO, nowMs) : null;
  const remind = task.remindAtISO ? relativeDue(task.remindAtISO, nowMs) : null;

  const propValueBtn =
    "flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-left text-sm transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:cursor-default disabled:hover:bg-transparent";

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`Detalhes de ${task.title}`}
      className={`fixed inset-y-0 right-0 z-sheet flex w-full flex-col border-l border-line bg-surface shadow-pop transition-transform duration-200 motion-reduce:transition-none sm:w-[440px] xl:w-[480px] ${
        shown || reduced ? "translate-x-0" : "translate-x-full"
      }`}
    >
      {/* Cabeçalho: concluir, título, três pontos, fechar */}
      <div className="flex items-start gap-3 border-b border-line px-4 py-3 sm:px-5">
        {task.status === "cancelada" ? (
          <span className="mt-1 shrink-0 text-fg-subtle" title="Cancelada">
            <XCircle size={21} aria-hidden />
          </span>
        ) : (
          <button
            type="button"
            disabled={openTask ? !canConclude : !canReopen}
            aria-label={openTask ? "Concluir" : "Reabrir"}
            title={openTask ? (canConclude ? "Concluir" : "Só o responsável conclui") : canReopen ? "Reabrir" : "Concluída"}
            onClick={() => (openTask ? onConclude() : onReopen())}
            className={`mt-0.5 flex h-[21px] w-[21px] shrink-0 items-center justify-center rounded-full border-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
              !openTask
                ? "border-emerald-500 bg-emerald-500 text-white"
                : canConclude
                  ? "border-line-strong text-transparent hover:border-emerald-500 hover:text-emerald-500"
                  : "cursor-default border-line text-transparent opacity-60"
            }`}
          >
            <Check size={13} strokeWidth={3} aria-hidden />
          </button>
        )}

        <input
          value={title}
          disabled={!canEdit}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            if (titleDiscardRef.current) {
              titleDiscardRef.current = false;
              return;
            }
            commitTitle();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitTitle();
              (e.target as HTMLInputElement).blur();
            } else if (e.key === "Escape") {
              // Primeiro Esc: descarta a edição do título e sai do campo sem
              // gravar; o painel só fecha num segundo Esc (listener global
              // ignora Esc com campo focado).
              e.preventDefault();
              e.stopPropagation();
              titleDiscardRef.current = true;
              setTitle(task.title);
              (e.target as HTMLInputElement).blur();
            }
          }}
          aria-label="Título"
          className={`min-w-0 flex-1 bg-transparent text-[17px] font-semibold leading-snug text-fg focus:outline-none disabled:text-fg-muted ${
            !openTask ? "line-through text-fg-subtle" : ""
          }`}
        />

        <div className="relative shrink-0">
          <button
            type="button"
            aria-label="Mais ações"
            title="Mais ações"
            className="rounded-lg p-1.5 text-fg-subtle transition hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            onClick={() => {
              setCancelMode(false);
              setMenu(menu === "acoes" ? null : "acoes");
            }}
          >
            <MoreHorizontal size={17} aria-hidden />
          </button>
          <Popover
            open={menu === "acoes"}
            onClose={() => {
              setMenu(null);
              setCancelMode(false);
            }}
            align="right"
            width="w-64"
          >
            {!cancelMode ? (
              <>
                {canCancel && (
                  <PopItem
                    tone="danger"
                    icon={<XCircle size={15} />}
                    onClick={() => setCancelMode(true)}
                  >
                    Cancelar item
                  </PopItem>
                )}
                {!openTask && canReopen && (
                  <PopItem
                    icon={<RotateCcw size={15} />}
                    onClick={() => {
                      setMenu(null);
                      onReopen();
                    }}
                  >
                    Reabrir
                  </PopItem>
                )}
                {!canCancel && openTask && (
                  <p className="px-2.5 py-2 text-xs text-fg-subtle">
                    Só quem criou o item (ou o administrador) pode cancelar.
                  </p>
                )}
              </>
            ) : (
              <div className="p-1.5">
                <label className="mb-1 block text-xs font-medium text-fg-muted">
                  Motivo do cancelamento (opcional)
                </label>
                {!task.parentId && liveSubs > 0 && (
                  <p className="mb-1.5 text-[11px] text-fg-subtle">
                    {liveSubs === 1
                      ? "A subtarefa aberta será cancelada também, e o responsável avisado."
                      : `As ${liveSubs} subtarefas abertas serão canceladas também, e os responsáveis avisados.`}
                  </p>
                )}
                <input
                  className={inputClass}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Por que este item sai da lista?"
                  autoFocus
                />
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    className={btnSecondary}
                    onClick={() => setCancelMode(false)}
                  >
                    Voltar
                  </button>
                  <button
                    type="button"
                    className={btnPrimary}
                    onClick={() => {
                      setMenu(null);
                      setCancelMode(false);
                      onCancelTask(cancelReason.trim());
                      setCancelReason("");
                    }}
                  >
                    Confirmar
                  </button>
                </div>
              </div>
            )}
          </Popover>
        </div>

        <button
          type="button"
          aria-label="Fechar detalhes"
          title="Fechar (Esc)"
          className="shrink-0 rounded-lg p-1.5 text-fg-subtle transition hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          onClick={onClose}
        >
          <X size={17} aria-hidden />
        </button>
      </div>

      {/* Corpo rolável */}
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-5">
        {/* Subtarefa: de qual tarefa ela vem (abre a mãe) */}
        {task.parentId && (
          <button
            type="button"
            onClick={() => onOpenTask(task.parentId!)}
            title={parentTask?.title ?? task.parentTitle ?? "Tarefa principal"}
            className="-mb-2 flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-xs text-fg-muted transition hover:bg-surface-2 hover:text-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            <CornerLeftUp size={13} aria-hidden className="shrink-0" />
            <span className="min-w-0 truncate">
              Subtarefa de{" "}
              <span className="font-medium underline-offset-2 group-hover:underline">
                {parentTask?.title ?? task.parentTitle ?? "tarefa"}
              </span>
            </span>
          </button>
        )}

        {/* Propriedades */}
        <div className="space-y-0.5">
          {task.kind === "tarefa" && openTask && (
            <PropRow icon={<Check size={15} />} label="Status">
              <div className="flex gap-1.5 px-2 py-1" role="group" aria-label="Status">
                {(
                  [
                    { v: "aberta", label: "Aberta" },
                    { v: "em_andamento", label: "Em andamento" },
                  ] as const
                ).map(({ v, label }) => (
                  <button
                    key={v}
                    type="button"
                    disabled={!canEdit}
                    aria-pressed={task.status === v}
                    onClick={() => task.status !== v && onSetStatus(v)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                      task.status === v
                        ? v === "em_andamento"
                          ? "border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                          : "border-line-strong bg-surface-2 text-fg"
                        : "border-transparent text-fg-subtle hover:border-line hover:text-fg"
                    } ${!canEdit ? "cursor-default" : ""}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </PropRow>
          )}

          {/* Responsável: subtarefa troca (dono/criador da mãe, admin ou o
              próprio responsável); tarefa raiz só mostra. */}
          <PropRow icon={<UserRound size={15} />} label="Responsável">
            {task.parentId ? (
              <div className="relative">
                <button
                  type="button"
                  disabled={!canEdit}
                  className={propValueBtn}
                  onClick={() => {
                    setCompanyQuery("");
                    setMenu(menu === "responsavel" ? null : "responsavel");
                  }}
                >
                  <Avatar
                    name={task.ownerName ?? "?"}
                    url={task.ownerAvatarUrl}
                    size={18}
                  />
                  <span className="truncate text-fg">
                    {task.ownerName ?? "colega"}
                  </span>
                </button>
                <Popover
                  open={menu === "responsavel"}
                  onClose={() => setMenu(null)}
                  width="w-72"
                >
                  <input
                    value={companyQuery}
                    onChange={(e) => setCompanyQuery(e.target.value)}
                    placeholder="Buscar pessoa"
                    aria-label="Buscar pessoa"
                    className="mb-1 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none"
                    autoFocus
                  />
                  <div className="max-h-56 overflow-y-auto">
                    {people
                      .filter((p) =>
                        companyQuery.trim()
                          ? p.name
                              .toLowerCase()
                              .includes(companyQuery.trim().toLowerCase())
                          : true
                      )
                      .map((p) => (
                        <PopItem
                          key={p.id}
                          onClick={() => {
                            if (p.id !== task.ownerId) onPatch({ ownerId: p.id });
                            setMenu(null);
                          }}
                        >
                          <span className="min-w-0 truncate">
                            {p.name}
                            {p.id === viewerId && (
                              <span className="text-fg-subtle"> (eu)</span>
                            )}
                          </span>
                        </PopItem>
                      ))}
                  </div>
                </Popover>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 px-2 py-1 text-sm text-fg">
                <Avatar
                  name={task.ownerName ?? "?"}
                  url={task.ownerAvatarUrl}
                  size={18}
                />
                <span className="truncate">{task.ownerName ?? "colega"}</span>
              </div>
            )}
          </PropRow>

          {task.kind === "tarefa" && (
            <PropRow icon={<CalendarDays size={15} />} label="Prazo">
              <div className="relative">
                <button
                  type="button"
                  disabled={!canEdit}
                  className={propValueBtn}
                  onClick={() => setMenu(menu === "prazo" ? null : "prazo")}
                >
                  {due ? (
                    <span
                      className={
                        due.overdue && openTask
                          ? "font-medium text-red-600 dark:text-red-400"
                          : "text-fg"
                      }
                    >
                      {due.label}
                    </span>
                  ) : (
                    <span className="text-fg-subtle">
                      {canEdit ? "Adicionar prazo" : "Sem prazo"}
                    </span>
                  )}
                </button>
                <DateMenu
                  open={menu === "prazo"}
                  onClose={() => setMenu(null)}
                  kind="prazo"
                  valueISO={task.dueAtISO}
                  onPick={(iso) => onPatch({ dueAtISO: iso })}
                />
              </div>
            </PropRow>
          )}

          <PropRow icon={<Bell size={15} />} label="Lembrete">
            <div className="relative">
              <button
                type="button"
                disabled={!canEdit}
                className={propValueBtn}
                onClick={() => setMenu(menu === "lembrete" ? null : "lembrete")}
              >
                {remind ? (
                  <span className="text-fg">{remind.label}</span>
                ) : (
                  <span className="text-fg-subtle">
                    {canEdit ? "Adicionar lembrete" : "Sem lembrete"}
                  </span>
                )}
              </button>
              <DateMenu
                open={menu === "lembrete"}
                onClose={() => setMenu(null)}
                kind="lembrete"
                valueISO={task.remindAtISO}
                onPick={(iso) => onPatch({ remindAtISO: iso })}
                clearable={task.kind === "tarefa"}
              />
            </div>
          </PropRow>

          {task.kind === "tarefa" && (
            <PropRow icon={<Flag size={15} />} label="Prioridade">
              <div className="flex gap-1.5 px-2 py-1" role="group" aria-label="Prioridade">
                {(["baixa", "media", "alta"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={!canEdit}
                    aria-pressed={task.priority === p}
                    onClick={() => task.priority !== p && onPatch({ priority: p })}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                      task.priority === p
                        ? PRIORITY_CHIP[p].on
                        : "border-transparent text-fg-subtle hover:border-line hover:text-fg"
                    } ${!canEdit ? "cursor-default" : ""}`}
                  >
                    {PRIORITY_CHIP[p].label}
                  </button>
                ))}
              </div>
            </PropRow>
          )}

          <PropRow icon={<Building2 size={15} />} label="Empresa">
            {task.parentId ? (
              // Subtarefa herda a empresa da mãe (não troca por aqui).
              <div className="flex items-center gap-1.5 px-2 py-1 text-sm">
                {task.companyName ? (
                  <>
                    <span className="truncate text-fg">{task.companyName}</span>
                    <span
                      className="shrink-0 text-fg-subtle"
                      title="Herdada da tarefa principal. Quem atende esta empresa vê esta tarefa."
                    >
                      <Eye size={13} aria-hidden />
                    </span>
                  </>
                ) : (
                  <span className="text-fg-subtle">Sem empresa (herdada da tarefa principal)</span>
                )}
              </div>
            ) : (
              <div className="relative">
                <button
                  type="button"
                  disabled={!canEdit}
                  className={propValueBtn}
                  onClick={() => {
                    setCompanyQuery("");
                    setMenu(menu === "empresa" ? null : "empresa");
                  }}
                >
                  {task.companyName ? (
                    <>
                      <span className="truncate text-fg">{task.companyName}</span>
                      <span
                        className="shrink-0 text-fg-subtle"
                        title="Visível para o time: quem atende esta empresa vê esta tarefa e as subtarefas."
                      >
                        <Eye size={13} aria-hidden />
                      </span>
                    </>
                  ) : (
                    <span className="text-fg-subtle">
                      {canEdit ? "Vincular empresa" : "Sem empresa"}
                    </span>
                  )}
                </button>
                <Popover
                  open={menu === "empresa"}
                  onClose={() => setMenu(null)}
                  width="w-72"
                >
                  <input
                    value={companyQuery}
                    onChange={(e) => setCompanyQuery(e.target.value)}
                    placeholder="Buscar empresa"
                    aria-label="Buscar empresa"
                    className="mb-1 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none"
                    autoFocus
                  />
                  <div className="max-h-56 overflow-y-auto">
                    {task.companyId && (
                      <PopItem
                        tone="danger"
                        onClick={() => {
                          onPatch({ companyId: null });
                          setCompanyNote(false);
                          setMenu(null);
                        }}
                      >
                        Remover empresa
                      </PopItem>
                    )}
                    {filteredCompanies.map((c) => (
                      <PopItem
                        key={c.id}
                        onClick={() => {
                          onPatch({ companyId: c.id });
                          setCompanyNote(true);
                          setMenu(null);
                        }}
                      >
                        <span className="min-w-0 truncate">{c.name}</span>
                      </PopItem>
                    ))}
                    {filteredCompanies.length === 0 && (
                      <p className="px-2.5 py-2 text-sm text-fg-subtle">
                        Nenhuma empresa com esse nome.
                      </p>
                    )}
                  </div>
                </Popover>
              </div>
            )}
          </PropRow>
          {companyNote && task.companyId && (
            <p className="ml-[108px] flex items-start gap-1.5 px-2 pb-1 text-[11px] text-fg-subtle">
              <Eye size={12} aria-hidden className="mt-0.5 shrink-0" />
              Quem atende esta empresa vai ver esta tarefa e as subtarefas.
            </p>
          )}
        </div>

        {task.status === "cancelada" && task.cancelReason && (
          <p className="rounded-xl bg-surface-2/70 px-3 py-2.5 text-sm text-fg-muted">
            Motivo do cancelamento: {task.cancelReason}
          </p>
        )}

        {/* Descrição (só tarefa) */}
        {task.kind === "tarefa" && (
          <PanelDescription
            key={task.id}
            detail={detail}
            canEdit={canEdit}
            viewerId={viewerId}
            ownerId={task.ownerId}
            creatorId={task.creatorId ?? task.ownerId}
            onSave={(html, attachments) =>
              onPatch({ description: { html, attachments } })
            }
          />
        )}

        {/* Anexos (só tarefa): mesma pasta {dono}/{criador} do bucket privado */}
        {task.kind === "tarefa" && detail && (
          <PanelAttachments
            metas={detail.attachmentsMeta}
            views={detail.view.attachments}
            canEdit={canEdit}
            ownerId={task.ownerId}
            creatorId={task.creatorId ?? task.ownerId}
            onChange={(metas) => onPatch({ attachments: metas })}
          />
        )}

        {/* Checklist (só tarefa) */}
        {task.kind === "tarefa" && detail && (
          <PanelChecklist
            items={detail.items.map((i) => ({
              id: i.id,
              content: i.content,
              done: i.done,
              failed: failedItemIds.has(i.id),
            }))}
            canEdit={canEdit}
            onToggle={onItemToggle}
            onUpdate={onItemUpdate}
            onDelete={onItemDelete}
            onAdd={onItemAdd}
            onRetry={onItemRetry}
            onReorder={onItemReorder}
          />
        )}

        {/* Subtarefas (só tarefa RAIZ; lembrete e subtarefa não têm) */}
        {task.kind === "tarefa" && !task.parentId && (canAddSub || task.subtasks.length > 0) && (
          <PanelSubtasks
            mother={task}
            subs={task.subtasks}
            people={people}
            viewerId={viewerId}
            viewerIsAdmin={viewerIsAdmin}
            nowMs={nowMs}
            canManage={canManageSubs}
            canAdd={canAddSub}
            onOpen={onOpenTask}
            onConclude={onConcludeTask}
            onReopen={onReopenTask}
            onAdd={onAddSubtask}
            onReorder={onReorderSubtasks}
          />
        )}
      </div>

      {/* Rodapé: autoria + estado de gravação */}
      <div className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-xs text-fg-subtle sm:px-5">
        {task.creatorName && (
          <Avatar name={task.creatorName} url={task.creatorAvatarUrl} size={18} />
        )}
        <span
          className="min-w-0 flex-1 truncate"
          title={`Criada em ${fullDateTimeBRT(task.createdAtISO)}`}
        >
          Para {task.ownerName ?? "colega"} · Criada por{" "}
          {task.creatorName ?? "colega"} em {shortDateTimeBRT(task.createdAtISO)}
          {task.status === "concluida" && task.concludedAtISO && (
            <> · Concluída em {shortDateTimeBRT(task.concludedAtISO)}</>
          )}
          {task.status === "cancelada" && task.cancelledAtISO && (
            <> · Cancelada em {shortDateTimeBRT(task.cancelledAtISO)}</>
          )}
        </span>
        <span
          aria-live="polite"
          className={`shrink-0 tabular-nums transition-opacity duration-200 ${
            saving === "idle" ? "opacity-0" : "opacity-100"
          } ${saving === "error" ? "font-medium text-red-600 dark:text-red-400" : ""}`}
        >
          {saving === "saving"
            ? "Salvando..."
            : saving === "saved"
              ? "Salvo"
              : saving === "error"
                ? "Erro ao salvar"
                : ""}
        </span>
      </div>
    </div>
  );
}

function PropRow({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-[34px] items-center gap-3">
      <span className="flex w-24 shrink-0 items-center gap-2 text-xs text-fg-subtle">
        <span aria-hidden>{icon}</span>
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

// Descrição: leitura compacta que vira o editor rico ao clicar; grava ao sair
// do bloco (focusout fora do contêiner) e no desmontar com edição pendente.
function PanelDescription({
  detail,
  canEdit,
  viewerId,
  ownerId,
  creatorId,
  onSave,
}: {
  detail: PersonalDetail | null;
  canEdit: boolean;
  viewerId: string;
  ownerId: string;
  creatorId: string;
  onSave: (html: string, attachments: NoteAttachmentMeta[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const htmlRef = useRef("");
  const attachRef = useRef<NoteAttachmentMeta[]>([]);
  const dirtyRef = useRef(false);
  const sessionRef = useRef<{ commit: () => void; discard: () => void } | null>(null);

  // Só o TEXTO conta aqui: os anexos têm seção própria no painel.
  const hasContent = !!detail && (!!detail.view.html || !!detail.view.text);

  function commit() {
    if (!dirtyRef.current) {
      setEditing(false);
      return;
    }
    sessionRef.current?.commit();
    onSave(htmlRef.current, attachRef.current);
    dirtyRef.current = false;
    setEditing(false);
  }

  // Primeiro Esc dentro da descrição: descarta a edição não confirmada
  // (inclusive uploads desta edição) e sai do campo, sem fechar o painel.
  function cancelEdit() {
    sessionRef.current?.discard();
    dirtyRef.current = false;
    setEditing(false);
  }

  // Edição pendente não se perde ao fechar o painel no meio.
  useEffect(() => {
    return () => {
      if (dirtyRef.current) {
        // A sessão nasce DEPOIS do mount (quando a edição começa): aqui é
        // preciso o valor mais recente; copiar p/ variável congelaria null.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        sessionRef.current?.commit();
        onSave(htmlRef.current, attachRef.current);
        dirtyRef.current = false;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-fg-muted">
        Descrição
      </p>

      {!editing ? (
        detail === null ? (
          <div className="h-10 animate-pulse rounded-lg bg-surface-2/70" aria-hidden />
        ) : hasContent ? (
          <div
            className={`group relative rounded-xl border border-transparent px-2 py-1 transition ${
              canEdit ? "cursor-text hover:border-line" : ""
            }`}
            onClick={(e) => {
              if (!canEdit) return;
              // Clique em link/anexo navega; o resto entra em edição.
              if ((e.target as HTMLElement).closest("a,button")) return;
              setEditing(true);
            }}
          >
            {/* anexos ficam na seção Anexos logo abaixo (não duplicar aqui) */}
            <TaskRichContent
              view={{ ...detail.view, attachments: [] }}
              compactAttachments
            />
          </div>
        ) : canEdit ? (
          <button
            type="button"
            className="w-full rounded-xl border border-dashed border-line px-3 py-2.5 text-left text-sm text-fg-subtle transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            onClick={() => setEditing(true)}
          >
            Adicionar descrição
          </button>
        ) : (
          <p className="px-2 text-sm text-fg-subtle">Sem descrição.</p>
        )
      ) : (
        <div
          ref={boxRef}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              cancelEdit();
            }
          }}
          onBlur={(e) => {
            // Saiu do BLOCO da descrição (não só trocou de campo interno):
            // grava. Upload em andamento segura a gravação.
            const next = e.relatedTarget as Node | null;
            if (next && boxRef.current?.contains(next)) return;
            if (uploading) return;
            commit();
          }}
        >
          <PersonalRichEditor
            userId={viewerId}
            ownerId={ownerId}
            creatorId={creatorId}
            initialContent={detail?.editHtml ?? detail?.view.text ?? ""}
            initialAttachments={detail?.attachmentsMeta ?? []}
            placeholder="Detalhes, contexto, links"
            toolbarOffset="0px"
            autoFocus
            onChange={(html) => {
              htmlRef.current = html;
              dirtyRef.current = true;
            }}
            onAttachmentsChange={(a) => {
              attachRef.current = a;
              dirtyRef.current = true;
            }}
            onUploadingChange={setUploading}
            sessionRef={sessionRef}
          />
          <div className="mt-1.5 flex items-center justify-between">
            <p className="text-[11px] text-fg-subtle">
              {uploading ? "Enviando anexos..." : "Salva ao sair do campo"}
            </p>
            <button
              type="button"
              className="rounded-lg px-2 py-1 text-xs font-medium text-risd transition hover:bg-brand-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
              disabled={uploading}
              onClick={commit}
            >
              Concluir edição
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
