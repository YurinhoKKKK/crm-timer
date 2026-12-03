"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Avatar from "@/components/Avatar";
import { FilterBar, SearchBox, EmptyState } from "@/components/ListControls";
import { ComboFilter } from "@/components/Combobox";
import PeriodPicker from "@/components/PeriodPicker";
import HistoricoPdfButton from "@/components/company-central/HistoricoPdfButton";
import ResponsiblesTimeline from "@/components/company-central/ResponsiblesTimeline";
import { resolvePeriodValue, type PeriodConfig } from "@/lib/period";
import { formatDuration } from "@/lib/format";
import {
  activityAuthorName,
  activityChangeLines,
  activityTypeLabel,
  EMPTY_ACTIVITY_FILTERS,
  formatActivityAt,
  hasActiveFilters,
  isExpandable,
  type ActivityAuthor,
  type ActivityCategory,
  type ActivityFilters,
  type ActivityItem,
  type ActivityType,
} from "@/lib/company-activity";
import {
  loadCompanyActivity,
  loadCompanyActivityAuthors,
  loadCompanyActivityCategories,
  loadCompanyActivityTypes,
} from "@/app/company-activity-actions";

// Histórico de atividades (Fatia 1 — apresentação). Carrega SOB DEMANDA: fica
// fora do load inicial da página; a 1ª página só é buscada quando a seção entra
// em tela (IntersectionObserver). Pagina de 20 em 20 pelo banco (mais recentes
// primeiro), cada evento recolhido por padrão, com busca e filtros server-side.
// A Fatia 2 acrescenta tipos de evento sem mexer nesta tela.

type Status = "idle" | "loading" | "ready" | "error";

// Seletor de período do Histórico. Params namespaced (h*) porque esta lista vive
// DENTRO da "Visão geral" (overview), lado a lado com o filtro do topo
// (periodo/de/ate) — os nomes próprios evitam que um atropele o outro. O período
// alimenta filters.from/to (as server actions já os aceitam). Padrão = Tudo.
const HISTORY_PERIOD_CONFIG: PeriodConfig = {
  barShortcuts: ["ontem", "hoje", "tudo"],
  popoverShortcuts: ["7d", "30d", "este_mes", "mes_passado"],
  default: "tudo",
  params: { periodo: "hperiodo", de: "hde", ate: "hate", mes: "hmes" },
};

export default function CompanyActivityFeed({
  companyId,
  canExport = true,
}: {
  companyId: string;
  // false para o cargo CS: a rota de exportação em PDF é admin-only.
  canExport?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Período resolvido da URL (fonte da verdade do recorte por data).
  const periodValue = useMemo(
    () =>
      resolvePeriodValue(
        {
          hperiodo: searchParams.get("hperiodo") ?? undefined,
          hde: searchParams.get("hde") ?? undefined,
          hate: searchParams.get("hate") ?? undefined,
          hmes: searchParams.get("hmes") ?? undefined,
        },
        HISTORY_PERIOD_CONFIG
      ),
    [searchParams]
  );

  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [total, setTotal] = useState(0);
  const [authors, setAuthors] = useState<ActivityAuthor[]>([]);
  const [types, setTypes] = useState<ActivityType[]>([]);
  const [categories, setCategories] = useState<ActivityCategory[]>([]);
  // Aba dentro do histórico: linha do tempo de eventos vs. de responsáveis.
  const [view, setView] = useState<"feed" | "responsaveis">("feed");
  // from/to são DERIVADOS do período (URL); search/type/author são estado local.
  const [filters, setFilters] = useState<ActivityFilters>(() => ({
    ...EMPTY_ACTIVITY_FILTERS,
    from: periodValue.start ?? "",
    to: periodValue.end ?? "",
  }));
  const [loadingMore, setLoadingMore] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // URL do período mudou → reflete em filters.from/to (dispara o refetch pelo
  // efeito de filtersKey, já existente).
  useEffect(() => {
    setFilters((f) => {
      const from = periodValue.start ?? "";
      const to = periodValue.end ?? "";
      if (f.from === from && f.to === to) return f;
      return { ...f, from, to };
    });
  }, [periodValue.start, periodValue.end]);

  const [, startNav] = useTransition();

  // Limpa o período na URL (usado pelo "Limpar filtros"). Navegação de filtro:
  // sem rolar ao topo e sem descartar o conteúdo atual.
  function clearPeriodParams() {
    const sp = new URLSearchParams(searchParams?.toString());
    for (const k of ["hperiodo", "hde", "hate", "hmes"]) sp.delete(k);
    const qs = sp.toString();
    startNav(() => {
      router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    });
  }

  const sectionRef = useRef<HTMLDivElement>(null);
  const startedRef = useRef(false); // já disparou a 1ª carga?
  const authorsRef = useRef(false); // já buscou a lista de autores?
  const typesRef = useRef(false); // já buscou a lista de tipos?
  const categoriesRef = useRef(false); // já buscou a lista de categorias?
  const reqRef = useRef(0); // token anti-corrida: só a resposta mais nova vale

  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);

  // Busca a lista de autores UMA vez (independe de paginação e filtros — senão
  // não daria para trocar de pessoa).
  const loadAuthors = useCallback(async () => {
    if (authorsRef.current) return;
    authorsRef.current = true;
    const res = await loadCompanyActivityAuthors(companyId);
    if (!res.error) setAuthors(res.authors);
  }, [companyId]);

  // Idem para os TIPOS de evento presentes (alimenta o filtro por tipo, vindos
  // do banco — sem lista fixa no código).
  const loadTypes = useCallback(async () => {
    if (typesRef.current) return;
    typesRef.current = true;
    const res = await loadCompanyActivityTypes(companyId);
    if (!res.error) setTypes(res.types);
  }, [companyId]);

  // Idem para as CATEGORIAS presentes (alimenta o filtro por categoria).
  const loadCategories = useCallback(async () => {
    if (categoriesRef.current) return;
    categoriesRef.current = true;
    const res = await loadCompanyActivityCategories(companyId);
    if (!res.error) setCategories(res.categories);
  }, [companyId]);

  // (Re)carrega a PRIMEIRA página com os filtros atuais (substitui a lista).
  const loadFirst = useCallback(async () => {
    const token = ++reqRef.current;
    setStatus("loading");
    void loadAuthors();
    void loadTypes();
    void loadCategories();
    const res = await loadCompanyActivity(companyId, 0, filters);
    if (token !== reqRef.current) return; // chegou uma resposta mais nova
    if (res.error) {
      setError(res.error);
      setStatus("error");
      return;
    }
    setError(null);
    setTotal(res.total);
    setItems(res.items);
    setStatus("ready");
  }, [companyId, filters, loadAuthors, loadTypes, loadCategories]);

  // Próxima página (anexa). Offset = quantos já temos.
  async function loadMore() {
    const token = ++reqRef.current;
    setLoadingMore(true);
    const res = await loadCompanyActivity(companyId, items.length, filters);
    if (token !== reqRef.current) {
      setLoadingMore(false);
      return;
    }
    setLoadingMore(false);
    if (res.error) {
      setError(res.error);
      setStatus("error");
      return;
    }
    setTotal(res.total);
    setItems((prev) => [...prev, ...res.items]);
  }

  // Lazy: a 1ª carga só acontece quando a seção entra em tela (ou logo antes,
  // com rootMargin). Quem abre a empresa só para ver tarefa não paga esse custo.
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || startedRef.current) return;
    if (typeof IntersectionObserver === "undefined") {
      startedRef.current = true;
      void loadFirst();
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !startedRef.current) {
          startedRef.current = true;
          io.disconnect();
          void loadFirst();
        }
      },
      { rootMargin: "200px" }
    );
    io.observe(el);
    return () => io.disconnect();
    // Só monta o observer uma vez; loadFirst usado aqui é o do 1º render (filtros
    // vazios), que é exatamente o que a primeira carga deve usar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Filtros mudaram (depois da 1ª carga): recomeça do zero, com debounce para a
  // busca por texto não disparar a cada tecla.
  useEffect(() => {
    if (!startedRef.current) return;
    const t = setTimeout(() => void loadFirst(), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtersKey]);

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const authorOptions = useMemo(
    () => authors.map((a) => ({ value: a.id, label: a.name })),
    [authors]
  );
  // Opções do filtro por tipo vêm do banco; se o tipo selecionado ainda não
  // estiver na lista carregada, garante que o chip continue exibível.
  const typeOptions = useMemo(
    () => types.map((t) => ({ value: t.value, label: t.label })),
    [types]
  );
  const categoryOptions = useMemo(
    () => categories.map((c) => ({ value: c.value, label: c.label })),
    [categories]
  );

  const active = hasActiveFilters(filters);
  const canLoadMore = status === "ready" && items.length < total;

  return (
    <section
      ref={sectionRef}
      className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">Histórico de atividades</h3>
        <div className="flex items-center gap-3">
          {view === "feed" && status === "ready" && (
            <span className="text-xs text-fg-subtle">
              {active
                ? `${total} ${total === 1 ? "resultado" : "resultados"}`
                : `${total} ${total === 1 ? "registro" : "registros"}`}
            </span>
          )}
          {canExport && <HistoricoPdfButton companyId={companyId} />}
        </div>
      </div>

      {/* Abas: linha do tempo de EVENTOS (padrão) vs. de RESPONSÁVEIS. */}
      <div className="mb-4 inline-flex rounded-lg border border-line bg-surface-2 p-0.5 text-xs font-medium">
        {(
          [
            ["feed", "Histórico"],
            ["responsaveis", "Responsáveis"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setView(key)}
            className={`rounded-md px-3 py-1.5 transition ${
              view === key
                ? "bg-surface text-fg shadow-card"
                : "text-fg-muted hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === "responsaveis" ? (
        <ResponsiblesTimeline companyId={companyId} active={view === "responsaveis"} />
      ) : (
      <>
      {/* O filtro de período AQUI é próprio desta lista de eventos — não tem
          relação com o filtro do topo (Visão geral), que recorta os cartões. */}
      <p className="mb-4 text-xs text-fg-subtle">
        Os filtros abaixo valem só para esta lista de eventos.
      </p>

      {/* Período (seletor padrão do sistema) — próprio desta lista (params h*). */}
      <div className="mb-3">
        <PeriodPicker value={periodValue} config={HISTORY_PERIOD_CONFIG} />
      </div>

      {/* Filtros — mesmos componentes das outras telas. Ficam disponíveis assim
          que a seção carrega. */}
      <FilterBar>
        <SearchBox
          value={filters.search}
          onChange={(v) => setFilters((f) => ({ ...f, search: v }))}
          placeholder="Buscar no conteúdo…"
        />
        <ComboFilter
          value={filters.category}
          onChange={(v) => setFilters((f) => ({ ...f, category: v }))}
          allLabel="Todas as categorias"
          ariaLabel="Filtrar por categoria"
          searchPlaceholder="Buscar categoria…"
          options={categoryOptions}
        />
        <ComboFilter
          value={filters.type}
          onChange={(v) => setFilters((f) => ({ ...f, type: v }))}
          allLabel="Todos os tipos"
          ariaLabel="Filtrar por tipo de evento"
          searchPlaceholder="Buscar tipo…"
          options={typeOptions}
        />
        <ComboFilter
          value={filters.authorId}
          onChange={(v) => setFilters((f) => ({ ...f, authorId: v }))}
          allLabel="Todas as pessoas"
          ariaLabel="Filtrar por pessoa"
          searchPlaceholder="Buscar pessoa…"
          options={authorOptions}
        />
      </FilterBar>

      {active && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-fg-subtle">Filtros:</span>
          {filters.search && (
            <FilterPill
              label={`“${filters.search}”`}
              onClear={() => setFilters((f) => ({ ...f, search: "" }))}
            />
          )}
          {filters.category && (
            <FilterPill
              label={
                categories.find((c) => c.value === filters.category)?.label ??
                filters.category
              }
              onClear={() => setFilters((f) => ({ ...f, category: "" }))}
            />
          )}
          {filters.type && (
            <FilterPill
              label={
                types.find((t) => t.value === filters.type)?.label ??
                activityTypeLabel(filters.type)
              }
              onClear={() => setFilters((f) => ({ ...f, type: "" }))}
            />
          )}
          {filters.authorId && (
            <FilterPill
              label={
                authors.find((a) => a.id === filters.authorId)?.name ?? "Pessoa"
              }
              onClear={() => setFilters((f) => ({ ...f, authorId: "" }))}
            />
          )}
          {(filters.from || filters.to) && (
            <FilterPill
              label={`Período: ${periodValue.label}`}
              onClear={clearPeriodParams}
            />
          )}
          <button
            type="button"
            onClick={() => {
              setFilters(EMPTY_ACTIVITY_FILTERS);
              clearPeriodParams();
            }}
            className="ml-1 rounded-full border border-line px-3 py-1 font-medium text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            Limpar filtros
          </button>
        </div>
      )}

      {/* Estados próprios da seção */}
      {status === "idle" || status === "loading" ? (
        <p className="py-8 text-center text-sm text-fg-subtle">
          Carregando o histórico…
        </p>
      ) : status === "error" ? (
        <div className="py-8 text-center">
          <p className="text-sm text-red-600 dark:text-red-400">
            {error ?? "Não foi possível carregar o histórico."}
          </p>
          <button
            type="button"
            onClick={() => void loadFirst()}
            className="mt-3 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            Tentar de novo
          </button>
        </div>
      ) : items.length === 0 ? (
        <EmptyState>
          {active
            ? "Nenhum evento corresponde aos filtros."
            : "Nenhuma atividade registrada nesta empresa ainda."}
        </EmptyState>
      ) : (
        <>
          <ol className="space-y-4">
            {items.map((a) => {
              const isOpen = expanded.has(a.id);
              const hasText = isExpandable(a);
              const changeLines = activityChangeLines(a.meta);
              const expandable = hasText || changeLines.length > 0;
              const seconds = a.meta.seconds ?? 0;
              // Tempo TOTAL da tarefa (conclusão) — enriquece a linha sem 2º evento.
              const total = a.meta.taskTotalSeconds ?? 0;
              const showTotal = total > 0 && total !== seconds;
              const authorName = activityAuthorName(a);
              return (
                <li
                  key={a.id}
                  className="relative border-l-2 border-line pl-4"
                >
                  <span className="absolute -left-[5px] top-1.5 h-2 w-2 rounded-full bg-risd" />
                  <div className="flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
                    <span className="inline-flex items-center gap-1.5 font-medium text-fg">
                      <Avatar name={authorName} url={a.authorAvatar} size={18} />
                      {authorName}
                    </span>
                    <span>·</span>
                    <span>{formatActivityAt(a.at)}</span>
                    <span>·</span>
                    <span className="rounded-full bg-surface-2 px-2 py-0.5 font-medium text-fg-muted">
                      {activityTypeLabel(a.type, a.typeLabel)}
                    </span>
                    {seconds > 0 && (
                      <>
                        <span>·</span>
                        <span className="font-mono tabular-nums">
                          {formatDuration(seconds)}
                        </span>
                      </>
                    )}
                    {showTotal && (
                      <>
                        <span>·</span>
                        <span className="font-mono tabular-nums text-fg-subtle">
                          total {formatDuration(total)}
                        </span>
                      </>
                    )}
                    {a.meta.sentWhatsapp && (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                        WhatsApp
                      </span>
                    )}
                  </div>

                  <p className="mt-1 whitespace-pre-wrap text-sm text-fg-muted">
                    {isOpen && hasText ? a.content : a.summary}
                  </p>

                  {isOpen && changeLines.length > 0 && (
                    <dl className="mt-2 space-y-1 rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-xs">
                      {changeLines.map((c, i) => (
                        <div key={i} className="flex flex-wrap gap-x-2">
                          {c.label && (
                            <dt className="font-medium text-fg-muted">{c.label}:</dt>
                          )}
                          <dd className="text-fg">
                            {c.note
                              ? c.note
                              : `${c.from ?? ""} → ${c.to ?? ""}`}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}

                  {expandable && (
                    <button
                      type="button"
                      onClick={() => toggle(a.id)}
                      className="mt-1 text-xs font-medium text-risd underline-offset-2 transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
                    >
                      {isOpen
                        ? hasText
                          ? "Ler menos"
                          : "Ocultar detalhes"
                        : hasText
                          ? "Ler mais"
                          : "Ver detalhes"}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>

          {canLoadMore && (
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loadingMore}
                className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-medium text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:opacity-60"
              >
                {loadingMore
                  ? "Carregando…"
                  : `Carregar mais (${total - items.length} restantes)`}
              </button>
            </div>
          )}
        </>
      )}
      </>
      )}
    </section>
  );
}

function FilterPill({
  label,
  onClear,
}: {
  label: string;
  onClear: () => void;
}) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 px-2.5 py-1 font-medium text-fg-muted">
      {label}
      <button
        type="button"
        onClick={onClear}
        aria-label={`Remover filtro ${label}`}
        className="flex h-4 w-4 items-center justify-center rounded-full opacity-70 transition hover:bg-black/10 hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-risd dark:hover:bg-white/10"
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        >
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </span>
  );
}
