"use client";

import { useMemo, useState, type ReactNode } from "react";
import {
  AlarmClock,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Search,
  XCircle,
} from "lucide-react";
import Avatar from "@/components/Avatar";
import Popover, { PopItem } from "@/components/personal/Popover";
import DateMenu from "@/components/personal/DateMenu";
import { shortPersonName } from "@/lib/person-name";
import { btnSecondary } from "@/lib/ui";
import {
  EM_ANDAMENTO_CHIP,
  PRIORITY_LABEL,
  isLive,
  relativeDue,
  subProgress,
  type PersonalPatch,
  type RowTask,
} from "@/lib/personal-format";

// Visão em TABELA do espaço pessoal (0200): mesmas tarefas da lista, em
// colunas ordenáveis, com filtros rápidos (Status, Responsável), busca por
// título e edição NO LUGAR (responsável de subtarefa, prazo, prioridade e
// status abrem os mesmos seletores do painel; o título abre o painel).
// Finalizadas ficam fora por padrão ("Mostrar finalizadas" traz). Em tela
// estreita a tabela rola na horizontal com a coluna Título fixa.

type Option = { id: string; name: string };

type SortKey = "titulo" | "responsavel" | "prazo" | "prioridade" | "status" | "empresa";

const PRIORITY_ORDER: Record<RowTask["priority"], number> = {
  alta: 0,
  media: 1,
  baixa: 2,
};
const STATUS_ORDER: Record<RowTask["status"], number> = {
  em_andamento: 0,
  aberta: 1,
  concluida: 2,
  cancelada: 3,
};
const PRIORITY_DOT: Record<RowTask["priority"], string> = {
  alta: "bg-red-500",
  media: "bg-amber-400",
  baixa: "bg-line-strong",
};

function whenISO(t: RowTask): string | null {
  return t.kind === "lembrete" ? t.remindAtISO : t.dueAtISO;
}

export default function PersonalTableView({
  openRows,
  doneRows,
  doneHasMore,
  loadingMoreDone,
  onLoadMoreDone,
  people,
  viewerId,
  viewerIsAdmin,
  nowMs,
  selectedId,
  expandedIds,
  onToggleExpand,
  getTask,
  onSelect,
  onConclude,
  onReopen,
  onSetStatus,
  onPatch,
}: {
  // Linhas de topo do recorte atual (raízes + subtarefas avulsas), vivas.
  openRows: RowTask[];
  // Finalizadas do recorte ("Mostrar finalizadas").
  doneRows: RowTask[];
  doneHasMore: boolean;
  loadingMoreDone?: boolean;
  onLoadMoreDone: () => void;
  people: Option[];
  viewerId: string;
  viewerIsAdmin: boolean;
  nowMs: number;
  selectedId: string | null;
  expandedIds: ReadonlySet<string>;
  onToggleExpand: (id: string) => void;
  // Resolve qualquer tarefa (inclusive a mãe de uma subtarefa avulsa).
  getTask: (id: string) => RowTask | undefined;
  onSelect: (id: string) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onSetStatus: (id: string, status: "aberta" | "em_andamento") => void;
  onPatch: (id: string, patch: PersonalPatch) => void;
}) {
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"todos" | "aberta" | "em_andamento">(
    "todos"
  );
  const [ownerFilter, setOwnerFilter] = useState<string | null>(null);
  const [ownerMenu, setOwnerMenu] = useState(false);
  const [query, setQuery] = useState("");
  const [showDone, setShowDone] = useState(false);
  // Célula com seletor aberto: "<taskId>:<campo>".
  const [cellMenu, setCellMenu] = useState<string | null>(null);

  function header(key: SortKey, label: string) {
    const active = sortKey === key;
    return (
      <button
        type="button"
        onClick={() => {
          if (active) setSortAsc(!sortAsc);
          else {
            setSortKey(key);
            setSortAsc(true);
          }
        }}
        className="flex items-center gap-1 text-left text-[11px] font-semibold uppercase tracking-[0.1em] text-fg-muted transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
        aria-label={`Ordenar por ${label}`}
      >
        {label}
        {active ? (
          sortAsc ? (
            <ArrowUp size={11} aria-hidden />
          ) : (
            <ArrowDown size={11} aria-hidden />
          )
        ) : (
          <ChevronsUpDown size={11} aria-hidden className="opacity-50" />
        )}
      </button>
    );
  }

  function matchesFilters(t: RowTask): boolean {
    if (statusFilter !== "todos" && t.status !== statusFilter) return false;
    if (ownerFilter && t.ownerId !== ownerFilter) return false;
    return true;
  }

  const q = query.trim().toLowerCase();
  function matchesQuery(t: RowTask): boolean {
    if (!q) return true;
    if (t.title.toLowerCase().includes(q)) return true;
    return t.subtasks.some((s) => s.title.toLowerCase().includes(q));
  }

  // Busca e filtros mantêm a MÃE como contexto, mas escondem as irmãs que
  // não casam; finalizadas só aparecem com "Mostrar finalizadas" ligado
  // (o chip n/m da mãe já informa o resto).
  const filterActive = q !== "" || statusFilter !== "todos" || !!ownerFilter;
  function subVisible(s: RowTask): boolean {
    if (!showDone && !isLive(s.status)) return false;
    if (statusFilter !== "todos" && s.status !== statusFilter) return false;
    if (ownerFilter && s.ownerId !== ownerFilter) return false;
    if (q && !s.title.toLowerCase().includes(q)) return false;
    return true;
  }

  const rows = useMemo(() => {
    const top = openRows.filter(
      (t) =>
        matchesQuery(t) &&
        (matchesFilters(t) || t.subtasks.some((s) => matchesFilters(s)))
    );
    if (!sortKey) return top;
    const dir = sortAsc ? 1 : -1;
    const sorted = [...top].sort((a, b) => {
      switch (sortKey) {
        case "titulo":
          return dir * a.title.localeCompare(b.title, "pt-BR");
        case "responsavel":
          return (
            dir * (a.ownerName ?? "").localeCompare(b.ownerName ?? "", "pt-BR")
          );
        case "prazo": {
          const wa = whenISO(a);
          const wb = whenISO(b);
          if (!wa && !wb) return 0;
          if (!wa) return 1; // sem prazo sempre no fim
          if (!wb) return -1;
          return dir * wa.localeCompare(wb);
        }
        case "prioridade":
          return dir * (PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
        case "status":
          return dir * (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
        case "empresa":
          return (
            dir *
            (a.companyName ?? "").localeCompare(b.companyName ?? "", "pt-BR")
          );
      }
    });
    return sorted;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRows, sortKey, sortAsc, statusFilter, ownerFilter, q]);

  const doneVisible = useMemo(
    () => (showDone ? doneRows.filter((t) => matchesQuery(t)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doneRows, showDone, q]
  );

  const ownerName =
    ownerFilter && (people.find((p) => p.id === ownerFilter)?.name ?? null);

  const filterChip = (active: boolean) =>
    `select-none rounded-full px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
      active ? "bg-surface text-risd shadow-sm" : "text-fg-muted hover:text-fg"
    }`;

  return (
    <div className="mt-4">
      {/* filtros rápidos + busca */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div
          className="flex items-center rounded-full bg-surface-2 p-0.5"
          role="group"
          aria-label="Filtro por status"
        >
          <button
            type="button"
            className={filterChip(statusFilter === "todos")}
            onClick={() => setStatusFilter("todos")}
          >
            Todos
          </button>
          <button
            type="button"
            className={filterChip(statusFilter === "aberta")}
            onClick={() => setStatusFilter("aberta")}
          >
            Abertas
          </button>
          <button
            type="button"
            className={filterChip(statusFilter === "em_andamento")}
            onClick={() => setStatusFilter("em_andamento")}
          >
            Em andamento
          </button>
        </div>

        <div className="relative">
          <button
            type="button"
            className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            onClick={() => setOwnerMenu(!ownerMenu)}
            aria-label="Filtrar por responsável"
          >
            {ownerName ? `Responsável: ${shortPersonName(ownerName)}` : "Responsável"}
            <ChevronsUpDown size={12} aria-hidden className="text-fg-subtle" />
          </button>
          <Popover open={ownerMenu} onClose={() => setOwnerMenu(false)} width="w-64">
            <PopItem
              onClick={() => {
                setOwnerFilter(null);
                setOwnerMenu(false);
              }}
            >
              Todos os responsáveis
            </PopItem>
            <div className="max-h-56 overflow-y-auto">
              {people.map((p) => (
                <PopItem
                  key={p.id}
                  onClick={() => {
                    setOwnerFilter(p.id);
                    setOwnerMenu(false);
                  }}
                >
                  <span className="min-w-0 truncate">
                    {p.name}
                    {p.id === viewerId && <span className="text-fg-subtle"> (eu)</span>}
                  </span>
                </PopItem>
              ))}
            </div>
          </Popover>
        </div>

        <label className="relative ml-auto">
          <Search
            size={13}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por título"
            aria-label="Buscar por título"
            className="h-8 w-48 rounded-full border border-line bg-surface pl-8 pr-3 text-xs text-fg placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none"
          />
        </label>

        <label className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-fg-muted">
          <input
            type="checkbox"
            checked={showDone}
            onChange={(e) => setShowDone(e.target.checked)}
            className="h-3.5 w-3.5 accent-risd"
          />
          Mostrar finalizadas
        </label>
      </div>

      {/* Tabela: rola na horizontal em tela estreita; Título fica fixo. */}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full min-w-[820px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-line">
              <th className="sticky left-0 z-10 bg-surface px-3 py-2 text-left">
                {header("titulo", "Título")}
              </th>
              <th className="px-3 py-2 text-left">{header("responsavel", "Responsável")}</th>
              <th className="px-3 py-2 text-left">{header("prazo", "Prazo")}</th>
              <th className="px-3 py-2 text-left">{header("prioridade", "Prioridade")}</th>
              <th className="px-3 py-2 text-left">{header("status", "Status")}</th>
              <th className="px-3 py-2 text-left">{header("empresa", "Empresa")}</th>
              <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.1em] text-fg-muted">
                Progresso
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && doneVisible.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-sm text-fg-subtle">
                  Nenhuma tarefa com esses filtros.
                </td>
              </tr>
            )}
            {rows.map((t) => (
              <TaskRows
                key={t.id}
                task={t}
                depth={0}
                nowMs={nowMs}
                people={people}
                viewerId={viewerId}
                viewerIsAdmin={viewerIsAdmin}
                selectedId={selectedId}
                expandedIds={expandedIds}
                onToggleExpand={onToggleExpand}
                getTask={getTask}
                cellMenu={cellMenu}
                setCellMenu={setCellMenu}
                query={q}
                filterActive={filterActive}
                subVisible={subVisible}
                onSelect={onSelect}
                onConclude={onConclude}
                onReopen={onReopen}
                onSetStatus={onSetStatus}
                onPatch={onPatch}
              />
            ))}
            {doneVisible.map((t) => (
              <TaskRows
                key={t.id}
                task={t}
                depth={0}
                nowMs={nowMs}
                people={people}
                viewerId={viewerId}
                viewerIsAdmin={viewerIsAdmin}
                selectedId={selectedId}
                expandedIds={expandedIds}
                onToggleExpand={onToggleExpand}
                getTask={getTask}
                cellMenu={cellMenu}
                setCellMenu={setCellMenu}
                query={q}
                filterActive={filterActive}
                subVisible={subVisible}
                onSelect={onSelect}
                onConclude={onConclude}
                onReopen={onReopen}
                onSetStatus={onSetStatus}
                onPatch={onPatch}
              />
            ))}
          </tbody>
        </table>
      </div>
      {showDone && doneHasMore && (
        <button
          type="button"
          className={`${btnSecondary} mt-2 w-full`}
          disabled={loadingMoreDone}
          onClick={onLoadMoreDone}
        >
          {loadingMoreDone ? "Carregando..." : "Ver mais finalizadas"}
        </button>
      )}
    </div>
  );
}

// Uma tarefa de topo + as subtarefas (expandidas) logo abaixo, indentadas.
// Com busca/filtros ativos, só as irmãs que CASAM aparecem (a mãe fica de
// contexto) e a expansão é forçada para o resultado não ficar escondido.
function TaskRows(props: {
  task: RowTask;
  depth: number;
  nowMs: number;
  people: Option[];
  viewerId: string;
  viewerIsAdmin: boolean;
  selectedId: string | null;
  expandedIds: ReadonlySet<string>;
  onToggleExpand: (id: string) => void;
  getTask: (id: string) => RowTask | undefined;
  cellMenu: string | null;
  setCellMenu: (v: string | null) => void;
  query: string;
  filterActive: boolean;
  subVisible: (s: RowTask) => boolean;
  onSelect: (id: string) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onSetStatus: (id: string, status: "aberta" | "em_andamento") => void;
  onPatch: (id: string, patch: PersonalPatch) => void;
}) {
  const { task, expandedIds, filterActive, subVisible } = props;
  const visibleSubs = task.subtasks.filter(subVisible);
  const expanded =
    expandedIds.has(task.id) || (filterActive && visibleSubs.length > 0);
  return (
    <>
      <TaskRowLine {...props} />
      {expanded &&
        visibleSubs.map((s) => (
          <TaskRowLine key={s.id} {...props} task={s} depth={1} motherOf={task} />
        ))}
    </>
  );
}

// Trecho encontrado pela busca em destaque.
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const i = text.toLowerCase().indexOf(query);
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded-sm bg-amber-200/80 px-0.5 text-inherit dark:bg-amber-400/30">
        {text.slice(i, i + query.length)}
      </mark>
      {text.slice(i + query.length)}
    </>
  );
}

function TaskRowLine({
  task,
  depth,
  motherOf,
  nowMs,
  people,
  viewerId,
  viewerIsAdmin,
  selectedId,
  expandedIds,
  onToggleExpand,
  getTask,
  cellMenu,
  setCellMenu,
  query,
  onSelect,
  onConclude,
  onReopen,
  onSetStatus,
  onPatch,
}: {
  task: RowTask;
  depth: number;
  motherOf?: RowTask;
  nowMs: number;
  people: Option[];
  viewerId: string;
  viewerIsAdmin: boolean;
  selectedId: string | null;
  expandedIds: ReadonlySet<string>;
  onToggleExpand: (id: string) => void;
  getTask: (id: string) => RowTask | undefined;
  cellMenu: string | null;
  setCellMenu: (v: string | null) => void;
  query: string;
  filterActive: boolean;
  subVisible: (s: RowTask) => boolean;
  onSelect: (id: string) => void;
  onConclude: (id: string) => void;
  onReopen: (id: string) => void;
  onSetStatus: (id: string, status: "aberta" | "em_andamento") => void;
  onPatch: (id: string, patch: PersonalPatch) => void;
}) {
  const live = isLive(task.status);
  const mother = motherOf ?? (task.parentId ? getTask(task.parentId) : undefined);
  const treeMgr =
    !!mother && (mother.ownerId === viewerId || mother.creatorId === viewerId);
  const isOwner = task.ownerId === viewerId;
  const isCreator = task.creatorId === viewerId;
  const canEdit = live && (isOwner || isCreator || viewerIsAdmin || treeMgr);
  const canConclude = live && (isOwner || viewerIsAdmin || treeMgr);
  const canReopen =
    viewerIsAdmin ||
    (!!task.parentId && treeMgr) ||
    (task.status === "concluida" && isOwner) ||
    (task.status === "cancelada" && isCreator);

  const when = whenISO(task);
  const due = when ? relativeDue(when, nowMs) : null;
  const sub = subProgress(task.subtasks);
  const selected = selectedId === task.id;

  const menuKey = (cell: string) => `${task.id}:${cell}`;
  const isMenu = (cell: string) => cellMenu === menuKey(cell);
  const toggleMenu = (cell: string) =>
    setCellMenu(isMenu(cell) ? null : menuKey(cell));

  // Busca do seletor de pessoa (mesmo desenho do painel), zerada a cada
  // abertura da célula.
  const [cellQuery, setCellQuery] = useState("");
  const filteredPeople = cellQuery.trim()
    ? people.filter((p) =>
        p.name.toLowerCase().includes(cellQuery.trim().toLowerCase())
      )
    : people;

  const cellBtn =
    "flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:cursor-default disabled:hover:bg-transparent";

  return (
    <tr
      className={`border-b border-line/60 last:border-b-0 ${
        selected ? "bg-surface-2/70" : "hover:bg-surface-2/40"
      } ${!live ? "opacity-75" : ""}`}
    >
      {/* Título (fixo na rolagem horizontal) */}
      <td
        className={`sticky left-0 z-10 max-w-[320px] px-3 py-1.5 ${
          selected ? "bg-surface-2" : "bg-surface"
        }`}
      >
        <div className="flex items-center gap-1.5" style={{ paddingLeft: depth * 22 }}>
          {depth === 0 && task.subtasks.length > 0 ? (
            <button
              type="button"
              aria-label={
                expandedIds.has(task.id) ? "Recolher subtarefas" : "Expandir subtarefas"
              }
              aria-expanded={expandedIds.has(task.id)}
              onClick={() => onToggleExpand(task.id)}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-subtle transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            >
              <ChevronRight
                size={13}
                aria-hidden
                className={`transition-transform duration-150 motion-reduce:transition-none ${
                  expandedIds.has(task.id) ? "rotate-90" : ""
                }`}
              />
            </button>
          ) : (
            <span className="w-5 shrink-0" aria-hidden />
          )}

          {task.kind === "lembrete" && live ? (
            <button
              type="button"
              disabled={!canConclude}
              aria-label="Concluir lembrete"
              title={canConclude ? "Concluir lembrete" : "Só o responsável conclui"}
              onClick={() => canConclude && onConclude(task.id)}
              className={`shrink-0 ${
                canConclude
                  ? "text-fg-subtle hover:text-emerald-500"
                  : "cursor-default text-fg-subtle opacity-60"
              }`}
            >
              <AlarmClock size={16} aria-hidden />
            </button>
          ) : task.status === "cancelada" ? (
            <button
              type="button"
              disabled={!canReopen}
              aria-label={canReopen ? "Reabrir" : "Cancelada"}
              title={canReopen ? "Reabrir" : "Cancelada"}
              onClick={() => canReopen && onReopen(task.id)}
              className="shrink-0 rounded-full text-fg-subtle transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:cursor-default"
            >
              <XCircle size={16} aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              disabled={live ? !canConclude : !canReopen}
              aria-label={live ? "Concluir" : canReopen ? "Reabrir" : "Concluída"}
              title={
                live
                  ? canConclude
                    ? "Concluir"
                    : "Só o responsável conclui"
                  : canReopen
                    ? "Reabrir"
                    : "Concluída"
              }
              onClick={() => {
                if (live) {
                  if (canConclude) onConclude(task.id);
                } else if (canReopen) onReopen(task.id);
              }}
              className={`flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-full border-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                !live
                  ? "border-emerald-500 bg-emerald-500 text-white"
                  : canConclude
                    ? "border-line-strong text-transparent hover:border-emerald-500 hover:text-emerald-500"
                    : "cursor-default border-line text-transparent opacity-60"
              }`}
            >
              <Check size={10} strokeWidth={3} aria-hidden />
            </button>
          )}

          <button
            type="button"
            onClick={() => onSelect(task.id)}
            className="min-w-0 flex-1 truncate text-left text-sm text-fg underline-offset-2 transition hover:text-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            title={task.title}
          >
            <span className={!live ? "text-fg-subtle line-through" : ""}>
              <Highlight text={task.title} query={query} />
            </span>
            {depth === 0 && task.parentId && task.parentTitle && (
              <span className="ml-1.5 text-[11px] text-fg-subtle">
                de {task.parentTitle}
              </span>
            )}
          </button>
        </div>
      </td>

      {/* Responsável */}
      <td className="px-3 py-1.5">
        <div className="relative">
          <button
            type="button"
            disabled={!task.parentId || !canEdit}
            className={cellBtn}
            onClick={() => {
              setCellQuery("");
              toggleMenu("responsavel");
            }}
            title={
              task.parentId
                ? "Trocar o responsável"
                : `Responsável: ${task.ownerName ?? "colega"}`
            }
          >
            <Avatar name={task.ownerName ?? "?"} url={task.ownerAvatarUrl} size={18} />
            <span className="max-w-[120px] truncate text-fg">
              {shortPersonName(task.ownerName)}
            </span>
          </button>
          <Popover
            open={isMenu("responsavel")}
            onClose={() => setCellMenu(null)}
            width="w-64"
          >
            <input
              value={cellQuery}
              onChange={(e) => setCellQuery(e.target.value)}
              placeholder="Buscar pessoa"
              aria-label="Buscar pessoa"
              className="mb-1 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus:border-risd focus-visible:outline-none"
              autoFocus
            />
            <div className="max-h-56 overflow-y-auto">
              {filteredPeople.map((p) => (
                <PopItem
                  key={p.id}
                  onClick={() => {
                    if (p.id !== task.ownerId) onPatch(task.id, { ownerId: p.id });
                    setCellMenu(null);
                  }}
                >
                  <span className="min-w-0 truncate">
                    {p.name}
                    {p.id === viewerId && <span className="text-fg-subtle"> (eu)</span>}
                  </span>
                </PopItem>
              ))}
              {filteredPeople.length === 0 && (
                <p className="px-2.5 py-2 text-sm text-fg-subtle">
                  Ninguém com esse nome.
                </p>
              )}
            </div>
          </Popover>
        </div>
      </td>

      {/* Prazo */}
      <td className="px-3 py-1.5">
        <div className="relative">
          <button
            type="button"
            disabled={!canEdit}
            className={cellBtn}
            onClick={() => toggleMenu("prazo")}
          >
            {due ? (
              <span
                className={`tabular-nums ${
                  due.overdue && live
                    ? "font-semibold text-red-600 dark:text-red-400"
                    : "text-fg"
                }`}
              >
                {due.label}
              </span>
            ) : (
              <span className="text-fg-subtle">Sem prazo</span>
            )}
          </button>
          <DateMenu
            open={isMenu("prazo")}
            onClose={() => setCellMenu(null)}
            kind={task.kind === "lembrete" ? "lembrete" : "prazo"}
            valueISO={when}
            onPick={(iso) =>
              onPatch(
                task.id,
                task.kind === "lembrete" ? { remindAtISO: iso } : { dueAtISO: iso }
              )
            }
            clearable={task.kind === "tarefa"}
          />
        </div>
      </td>

      {/* Prioridade */}
      <td className="px-3 py-1.5">
        {task.kind === "tarefa" ? (
          <div className="relative">
            <button
              type="button"
              disabled={!canEdit}
              className={cellBtn}
              onClick={() => toggleMenu("prioridade")}
              title={PRIORITY_LABEL[task.priority]}
            >
              <span
                aria-hidden
                className={`h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT[task.priority]}`}
              />
              <span className="text-fg">
                {task.priority === "alta"
                  ? "Alta"
                  : task.priority === "media"
                    ? "Média"
                    : "Baixa"}
              </span>
            </button>
            <Popover
              open={isMenu("prioridade")}
              onClose={() => setCellMenu(null)}
              width="w-40"
            >
              {(["baixa", "media", "alta"] as const).map((p) => (
                <PopItem
                  key={p}
                  onClick={() => {
                    if (task.priority !== p) onPatch(task.id, { priority: p });
                    setCellMenu(null);
                  }}
                >
                  <span
                    aria-hidden
                    className={`h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT[p]}`}
                  />
                  {p === "alta" ? "Alta" : p === "media" ? "Média" : "Baixa"}
                </PopItem>
              ))}
            </Popover>
          </div>
        ) : (
          <span className="px-1.5 text-fg-subtle">Lembrete</span>
        )}
      </td>

      {/* Status */}
      <td className="px-3 py-1.5">
        <div className="relative">
          <button
            type="button"
            disabled={!(live && task.kind === "tarefa" && canEdit)}
            className={cellBtn}
            onClick={() => toggleMenu("status")}
          >
            {task.status === "em_andamento" ? (
              <span className={EM_ANDAMENTO_CHIP}>Em andamento</span>
            ) : task.status === "aberta" ? (
              <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg">
                Aberta
              </span>
            ) : task.status === "concluida" ? (
              <span className="rounded-full border border-emerald-500/50 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                Concluída
              </span>
            ) : (
              <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-fg-subtle">
                Cancelada
              </span>
            )}
          </button>
          <Popover open={isMenu("status")} onClose={() => setCellMenu(null)} width="w-44">
            {(
              [
                { v: "aberta", label: "Aberta" },
                { v: "em_andamento", label: "Em andamento" },
              ] as const
            ).map(({ v, label }) => (
              <PopItem
                key={v}
                onClick={() => {
                  if (task.status !== v) onSetStatus(task.id, v);
                  setCellMenu(null);
                }}
              >
                {label}
              </PopItem>
            ))}
          </Popover>
        </div>
      </td>

      {/* Empresa */}
      <td className="max-w-[160px] truncate px-3 py-1.5 text-fg-muted">
        {task.companyName ?? <span className="text-fg-subtle">Sem empresa</span>}
      </td>

      {/* Progresso */}
      <td className="px-3 py-1.5 text-xs text-fg-subtle">
        <Progress label="checklist" done={task.doneCount} total={task.items.length} />
        {depth === 0 && sub.total > 0 && (
          <Progress label="subtarefas" done={sub.done} total={sub.total} />
        )}
      </td>
    </tr>
  );
}

function Progress({
  label,
  done,
  total,
}: {
  label: string;
  done: number;
  total: number;
}): ReactNode {
  if (total === 0) return null;
  return (
    <span className="mr-2 inline-flex items-center gap-1 tabular-nums" title={label}>
      <span className="h-1 w-8 overflow-hidden rounded-full bg-line">
        <span
          className="block h-full rounded-full bg-risd"
          style={{ width: `${Math.round((done / total) * 100)}%` }}
        />
      </span>
      {done}/{total} {label}
    </span>
  );
}
