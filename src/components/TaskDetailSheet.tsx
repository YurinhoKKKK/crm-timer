"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { STATUS_META, taskIsLate } from "@/lib/status";
import TaskFlags from "@/components/TaskFlags";
import TaskDueHistory from "@/components/TaskDueHistory";
import TaskLateJustifications from "@/components/TaskLateJustifications";
import { formatDuration, formatDue } from "@/lib/format";
import { btnPrimary, btnSecondary, inputClass, labelClass } from "@/lib/ui";
import { adjustTaskTime } from "@/app/admin/colaboradores/[id]/actions";
import Person from "@/components/Person";
import LabelChips from "@/components/LabelChips";
import CreatorMeta from "@/components/CreatorMeta";
import ListingResultsView from "@/components/ListingResultsView";
import TaskRichContent from "@/components/TaskRichContent";
import { marketplaceLabel } from "@/lib/listing";
import {
  getTaskDetail,
  setTaskClientHidden,
  type TaskDetail,
} from "@/app/task-detail-actions";

// Painel de detalhe da TAREFA — o destino unificado de qualquer clique em
// tarefa no sistema. Modo LEITURA por padrão: mostra tudo (empresa,
// responsável, prazo, tipo, descrição/instruções, criador, tempo + ajustes,
// resumo da finalização + WhatsApp e as entregas de listagem). A edição fica
// no rodapé, apontando para o formulário que já existe para o cargo (as ações
// vêm calculadas do servidor; tarefas feitas abrem sem edição). Painel lateral
// (e não rota) para não perder o contexto da lista: filtros e rolagem ficam
// intactos ao fechar.
export default function TaskDetailSheet({
  taskId,
  onClose,
}: {
  taskId: string;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaskDetail | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    getTaskDetail(taskId).then((res) => {
      if (!active) return;
      if (res.error) setError(res.error);
      else setDetail(res.detail ?? null);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [taskId]);

  // Recarrega o detalhe (após um ajuste de tempo) sem fechar o painel.
  const reload = useCallback(() => {
    getTaskDetail(taskId).then((res) => {
      if (!res.error) setDetail(res.detail ?? null);
    });
  }, [taskId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const meta = detail ? STATUS_META[detail.status] : null;
  // "overdue" (estilo do prazo em vermelho) segue a regra permanente agora.
  const overdue = detail
    ? taskIsLate(detail.status, detail.due_at, detail.finished_at, detail.lateSince)
    : false;

  // Portal no body (mesma razão do BreakdownPanel). z-sheet (60): por cima de
  // outros painéis/modais (z-overlay, 50) e do pill do timer (z-pill, 45).
  // Escala de camadas em tailwind.config.ts.
  return createPortal(
    <div className="fixed inset-0 z-sheet flex justify-end">
      <div
        className="absolute inset-0 bg-gunmetal/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={detail ? `Detalhe da tarefa — ${detail.title}` : "Detalhe da tarefa"}
        className="relative flex h-full w-full max-w-lg flex-col overflow-hidden bg-surface shadow-pop"
      >
        <header className="flex items-start justify-between gap-3 border-b border-line p-5">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-wide text-fg-subtle">
              Detalhe da tarefa
            </p>
            {detail ? (
              <>
                <h2 className="mt-0.5 text-lg font-semibold leading-snug text-fg">
                  {detail.title}
                </h2>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {meta && (
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${meta.badge}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                      {meta.label}
                    </span>
                  )}
                  <TaskFlags
                    status={detail.status}
                    dueAt={detail.due_at}
                    finishedAt={detail.finished_at}
                    lateSince={detail.lateSince}
                    rescheduleCount={detail.rescheduleCount}
                  />
                  {detail.kindLabel && (
                    <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-xs text-fg-muted">
                      {detail.kindLabel}
                    </span>
                  )}
                </div>
                <p className="mt-1 truncate text-sm text-fg-muted">
                  {detail.companyName}
                </p>
              </>
            ) : (
              <h2 className="mt-0.5 text-lg font-semibold text-fg">…</h2>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="rounded-lg border border-line bg-surface px-2.5 py-1 text-fg-muted transition hover:border-risd/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
          >
            ✕
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <p className="py-8 text-center text-sm text-fg-subtle">Carregando…</p>
          ) : error ? (
            <p className="py-8 text-center text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          ) : detail ? (
            <div className="space-y-5 text-sm">
              {detail.labels.length > 0 && <LabelChips labels={detail.labels} size="md" />}

              {/* Dados principais */}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                <div>
                  <dt className="text-xs text-fg-subtle">Responsável</dt>
                  <dd className="mt-0.5 text-fg">
                    <Person
                      name={detail.collaboratorName}
                      avatarUrl={detail.collaboratorAvatarUrl}
                      size={20}
                    />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-fg-subtle">Prazo</dt>
                  <dd className={`mt-0.5 ${overdue ? "font-medium text-red-600 dark:text-red-400" : "text-fg"}`}>
                    {formatDue(detail.due_at)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-fg-subtle">Data da ocorrência</dt>
                  <dd className="mt-0.5 text-fg">{formatTaskDate(detail.task_date)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-fg-subtle">Tempo gasto (total)</dt>
                  <dd className="mt-0.5 font-mono tabular-nums text-fg">
                    {formatDuration(detail.totalSeconds)}
                  </dd>
                </div>
              </dl>

              {/* Histórico de prazos (0186): prazo atual + cada mudança */}
              {(detail.dueChanges.length > 0 || detail.lateSince) && (
                <TaskDueHistory
                  currentDueAtISO={detail.due_at}
                  changes={detail.dueChanges}
                />
              )}

              {/* Justificativas de atraso (0190): por prazo vencido */}
              {detail.justifications.length > 0 && (
                <TaskLateJustifications items={detail.justifications} />
              )}

              {/* Ajustes manuais de tempo (auditoria) */}
              {detail.adjustments.length > 0 && (
                <div className="rounded-lg border border-amber-300/60 bg-amber-50 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                    Tempo ajustado manualmente
                  </p>
                  <ul className="mt-2 space-y-2">
                    {detail.adjustments.map((a, i) => (
                      <li key={i} className="text-xs text-amber-800 dark:text-amber-200/90">
                        <span className="font-mono tabular-nums">
                          {formatDuration(a.oldSeconds)} → {formatDuration(a.newSeconds)}
                        </span>{" "}
                        · por{" "}
                        <Person name={a.by} avatarUrl={a.byAvatarUrl} size={16} />{" "}
                        em {formatDateTime(a.at)}
                        {a.reason && (
                          <span className="italic"> · “{a.reason}”</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Ajuste de tempo pelo admin (migration 0164) */}
              {detail.canAdjustTime && (
                <AdjustTimeSection detail={detail} onDone={reload} />
              )}

              {/* Descrição e instruções */}
              {(detail.descriptionView.html ||
                detail.descriptionView.text ||
                detail.descriptionView.attachments.length > 0) && (
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
                    Descrição
                  </p>
                  <div className="mt-1">
                    <TaskRichContent
                      view={detail.descriptionView}
                      textClassName="whitespace-pre-wrap text-sm text-fg-muted"
                      compactAttachments
                    />
                  </div>
                </div>
              )}
              {detail.instructions && (
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
                    Instruções
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-fg-muted">
                    {detail.instructions}
                  </p>
                </div>
              )}

              {/* O que foi feito (só em finalizada) */}
              {detail.status === "finalizada" && (
                <div className="rounded-lg border border-emerald-300/50 bg-emerald-50/60 p-3 dark:border-emerald-500/25 dark:bg-emerald-500/10">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                      Resumo da finalização
                    </p>
                    {detail.noteSentWhatsapp ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                        Enviado ao WhatsApp
                      </span>
                    ) : (
                      <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-fg-subtle">
                        Não enviado ao WhatsApp
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5">
                    {detail.completionView.html ||
                    detail.completionView.text ||
                    detail.completionView.attachments.length > 0 ? (
                      <TaskRichContent
                        view={detail.completionView}
                        textClassName="whitespace-pre-wrap text-sm text-fg"
                        compactAttachments
                      />
                    ) : (
                      <p className="whitespace-pre-wrap text-sm text-fg">
                        (sem resumo registrado)
                      </p>
                    )}
                  </div>
                  {detail.finished_at && (
                    <p className="mt-1.5 text-xs text-fg-subtle">
                      Finalizada em {formatDateTime(detail.finished_at)}
                    </p>
                  )}
                </div>
              )}

              {/* Cancelamento automático (rotina de expiração 0135) */}
              {detail.status === "cancelada" && detail.autoExpiredAt && (
                <div className="rounded-lg border border-line bg-surface-2 p-3">
                  <p className="text-xs font-semibold text-fg-muted">
                    Cancelamento automático
                  </p>
                  <p className="mt-1.5 text-sm text-fg">
                    Expirada automaticamente em {formatDiaMes(detail.autoExpiredAt)} às
                    11h30: tarefa padrão não finalizada até 11h30 do próximo dia útil.
                  </p>
                </div>
              )}

              {/* Listagem de marcas: o que foi pedido + o que foi entregue */}
              {detail.listing && (
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
                    Listagem de marcas
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {detail.listing.brands.map((b) => (
                      <span
                        key={b.id}
                        className="rounded-full border border-line bg-surface-2 px-2.5 py-0.5 text-xs text-fg"
                      >
                        {b.name}
                      </span>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs text-fg-muted">
                    Marketplaces:{" "}
                    {detail.listing.marketplaces.map(marketplaceLabel).join(", ") ||
                      "nenhum"}
                    {" · "}Margem:{" "}
                    {detail.listing.needsMargin
                      ? `sim${detail.listing.taxRate !== null ? ` (alíquota ${detail.listing.taxRate}%)` : ""}`
                      : "não"}
                  </p>
                  <ListingResultsView
                    results={detail.listingResults}
                    className="mt-3"
                  />
                </div>
              )}

              {/* Portal do cliente (passo 25.1): opt-out do feed Andamento.
                  Só aparece em tarefa elegível ao feed e para admin/consultor
                  (calculado no servidor); colaborador nunca vê. */}
              {detail.canToggleClientHidden && (
                <ClientVisibilityToggle
                  taskId={detail.id}
                  hidden={detail.clientHidden}
                  onChange={(hidden) =>
                    setDetail((d) => (d ? { ...d, clientHidden: hidden } : d))
                  }
                />
              )}

              {/* Transparência de criação */}
              <div className="border-t border-line pt-3">
                <CreatorMeta
                  label="Criada por"
                  who={detail.creator.who}
                  whoAvatarUrl={detail.creator.whoAvatarUrl}
                  whenISO={detail.creator.whenISO}
                  fromStandard={detail.creator.fromStandard}
                  systemGenerated={detail.creator.systemGenerated}
                  hasOrigin={detail.creator.hasOrigin}
                />
              </div>
            </div>
          ) : null}
        </div>

        {detail && detail.actions.length > 0 && (
          <footer className="flex flex-wrap items-center gap-2 border-t border-line p-4">
            {detail.actions.map((a) => (
              <SheetAction
                key={a.href}
                href={a.href}
                label={a.label}
                primary={a.primary}
              />
            ))}
          </footer>
        )}
      </aside>
    </div>,
    document.body
  );
}

// Ação do rodapé do painel (passo 32.2 — correção do "preciso clicar 3 vezes
// para o botão funcionar").
//
// É um <button> de verdade, não um <a>. Isso não é preferência de estilo: um
// <a> tem três modos de falhar que um <button> simplesmente não tem —
//   1. é ARRASTÁVEL por natureza: clique com 2-3px de movimento vira
//      `dragstart` e o `click` nunca acontece;
//   2. extensões de navegador (gestos de mouse, "abrir vários links") captam
//      eventos SOBRE LINKS e engolem o clique;
//   3. o alvo do clique é o texto interno, não a caixa inteira.
// Como estes eram os ÚNICOS <a> estilizados de botão dentro de um painel
// sobreposto, eram o único ponto do sistema onde isso doía.
//
// A navegação dá FEEDBACK IMEDIATO: a rota de destino é renderizada no
// servidor e pode demorar uma fração de segundo; sem sinal nenhum, o clique
// parece perdido e a pessoa clica de novo. O botão mostra "Abrindo…" e trava
// contra cliques repetidos.
//
// Por que NÃO confiar só no `router.push`: com o App Router, `router.push`
// dispara uma navegação SUAVE que só conclui quando a transição do RSC
// termina de trocar a tela. Em produção diagnosticamos que o RSC volta 200 em
// ~300ms, mas a transição às vezes NÃO conclui (o `pending` do useTransition
// ficaria preso para sempre — era o bug "Abrindo… eterno"). Por isso este
// botão não espera a transição de graça:
//
//   1. dispara a navegação suave (router.push) e, em paralelo, arma um
//      watchdog curto (SOFT_TIMEOUT_MS);
//   2. se a tela NÃO trocou nesse prazo (este componente ainda montado), cai
//      SOZINHO na navegação DURA (window.location) — sem exigir 2º clique;
//   3. a navegação dura tem seu próprio prazo (HARD_TIMEOUT_MS); só se ATÉ
//      ela demorar é que aparece o "tentar de novo", como último recurso.
//
// Resultado: o descompasso do App Router vira invisível — um clique só, a tela
// abre, no pior caso com uma fração de segundo a mais.
//
// Trade-off consciente: perde-se abrir em nova aba (clique do meio / Ctrl).
// Para uma ação dentro de um painel efêmero, o clique confiável vale mais.
const SOFT_TIMEOUT_MS = 2000;
const HARD_TIMEOUT_MS = 4000;

function SheetAction({
  href,
  label,
  primary,
}: {
  href: string;
  label: string;
  primary?: boolean;
}) {
  const router = useRouter();
  // idle → opening (navegação suave) → hard (navegação dura automática) → error
  const [phase, setPhase] = useState<"idle" | "opening" | "hard" | "error">(
    "idle"
  );
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  // Navegação dura (full load): funciona mesmo se a transição suave do App
  // Router não concluir, se o router client-side falhar ou se o deploy trocou.
  function hardNavigate() {
    setPhase("hard");
    if (timerRef.current) clearTimeout(timerRef.current);
    // Se nem o full load resolver em HARD_TIMEOUT_MS, oferece o retry manual.
    timerRef.current = setTimeout(() => setPhase("error"), HARD_TIMEOUT_MS);
    window.location.href = href;
  }

  function open() {
    if (phase === "opening" || phase === "hard") return;
    setPhase("opening");
    // Se a navegação suave der certo, este componente desmonta antes do
    // disparo e o cleanup limpa o timer. Se a tela não trocou, caímos na dura
    // automaticamente — sem segundo clique.
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(hardNavigate, SOFT_TIMEOUT_MS);
    router.push(href);
  }

  if (phase === "error") {
    return (
      <button
        type="button"
        onClick={hardNavigate}
        className={primary ? btnPrimary : btnSecondary}
        title="A abertura demorou demais. Clique para tentar de novo."
      >
        Não abriu — tentar de novo
      </button>
    );
  }

  const busy = phase === "opening" || phase === "hard";
  return (
    <button
      type="button"
      disabled={busy}
      onClick={open}
      className={primary ? btnPrimary : btnSecondary}
    >
      {busy ? "Abrindo…" : label}
    </button>
  );
}

// Toggle "Ocultar do cliente / Mostrar ao cliente" (passo 25.1). Grava
// task_instances.client_hidden via server action; a autorização real está no
// banco (RLS + gatilho guard_client_hidden).
function ClientVisibilityToggle({
  taskId,
  hidden,
  onChange,
}: {
  taskId: string;
  hidden: boolean;
  onChange: (hidden: boolean) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    if (pending) return;
    setPending(true);
    setError(null);
    const res = await setTaskClientHidden(taskId, !hidden);
    if (res.error) setError(res.error);
    else onChange(!hidden);
    setPending(false);
  }

  return (
    <div className="rounded-lg border border-line bg-surface-2/50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-fg">Portal do cliente</p>
          <p className="mt-0.5 text-xs text-fg-muted">
            {hidden
              ? "Oculta do cliente — não aparece no Andamento do portal."
              : "Visível no Andamento do portal (quando iniciada ou finalizada)."}
          </p>
        </div>
        <button
          type="button"
          onClick={toggle}
          disabled={pending}
          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg shadow-sm transition hover:border-risd/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:opacity-60"
        >
          {pending
            ? "Salvando…"
            : hidden
              ? "Mostrar ao cliente"
              : "Ocultar do cliente"}
        </button>
      </div>
      {error && (
        <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>
      )}
    </div>
  );
}

// Seção "Ajustar tempo" do painel (admin). Mesmo formulário da lista do
// colaborador (novo tempo + justificativa obrigatória), reutilizando a mesma
// action/RPC. Com timer rodando, o formulário dá lugar a um aviso — o ajuste é
// recusado no banco até pausar.
function AdjustTimeSection({
  detail,
  onDone,
}: {
  detail: TaskDetail;
  onDone: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState(Math.floor(detail.totalSeconds / 3600));
  const [minutes, setMinutes] = useState(
    Math.floor((detail.totalSeconds % 3600) / 60)
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function reset() {
    setHours(Math.floor(detail.totalSeconds / 3600));
    setMinutes(Math.floor((detail.totalSeconds % 3600) / 60));
    setReason("");
    setError(null);
  }

  // Timer rodando: sem formulário, só o aviso.
  if (detail.runningTimer) {
    return (
      <div className="rounded-lg border border-amber-300/60 bg-amber-50 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
        <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
          Ajuste de tempo
        </p>
        <p className="mt-1 text-xs text-amber-800 dark:text-amber-200/90">
          Timer rodando agora (desde {formatTime(detail.runningTimer.sinceISO)} por{" "}
          {detail.runningTimer.byName}). Peça para pausar antes de ajustar.
        </p>
      </div>
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!reason.trim()) {
      setError("A justificativa do ajuste é obrigatória.");
      return;
    }
    const newSeconds = hours * 3600 + minutes * 60;
    const { error: actionError } = await adjustTaskTime(
      detail.id,
      detail.collaboratorId,
      newSeconds,
      reason,
      detail.companyId
    );
    if (actionError) {
      setError(actionError);
      return;
    }
    setOpen(false);
    setReason("");
    onDone();
    startTransition(() => router.refresh());
  }

  return (
    <div className="rounded-lg border border-line bg-surface-2/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-fg">Ajuste de tempo</p>
        {!open && (
          <button
            type="button"
            onClick={() => {
              reset();
              setOpen(true);
            }}
            className={btnSecondary}
          >
            Ajustar tempo
          </button>
        )}
      </div>

      {open && (
        <form onSubmit={save} className="mt-3 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-24">
              <label htmlFor="adj-h" className={labelClass}>
                Horas
              </label>
              <input
                id="adj-h"
                type="number"
                min={0}
                max={999}
                value={hours}
                onChange={(e) => setHours(Math.max(0, Number(e.target.value) || 0))}
                className={inputClass}
              />
            </div>
            <div className="w-24">
              <label htmlFor="adj-m" className={labelClass}>
                Minutos
              </label>
              <input
                id="adj-m"
                type="number"
                min={0}
                max={59}
                value={minutes}
                onChange={(e) =>
                  setMinutes(Math.min(59, Math.max(0, Number(e.target.value) || 0)))
                }
                className={inputClass}
              />
            </div>
            <p className="pb-2 text-xs text-fg-subtle">
              Atual: {formatDuration(detail.totalSeconds)}
            </p>
          </div>
          <div>
            <label htmlFor="adj-r" className={labelClass}>
              Justificativa <span className="text-red-500">*</span>
            </label>
            <input
              id="adj-r"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex.: esqueceu de pausar o timer"
              required
              className={inputClass}
            />
          </div>
          {error && (
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          )}
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={isPending || !reason.trim()}
              className={btnPrimary}
            >
              {isPending ? "Salvando…" : "Salvar ajuste"}
            </button>
            <button
              type="button"
              onClick={() => {
                reset();
                setOpen(false);
              }}
              className={btnSecondary}
            >
              Cancelar
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// HH:MM (BRT) — usado no aviso de timer rodando.
function formatTime(value: string): string {
  return new Date(value).toLocaleTimeString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTaskDate(d: string): string {
  return new Date(`${d}T00:00:00`).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

// Instantes (finalização/ajustes) sempre no fuso de Brasília, como o resto do
// sistema (evita divergência SSR × navegador).
function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// DD/MM (BRT) — usado no aviso de cancelamento automático.
function formatDiaMes(value: string): string {
  return new Date(value).toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
  });
}
