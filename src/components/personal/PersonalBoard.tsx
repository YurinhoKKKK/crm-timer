"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import PersonalListView, {
  type PersonFilter,
} from "@/components/personal/PersonalListView";
import SubtasksDialog from "@/components/personal/SubtasksDialog";
import {
  ToastProvider,
  useToast,
  useToastShift,
} from "@/components/personal/PersonalToasts";
import type { SavingState } from "@/components/personal/PersonalDetailPanel";
import type { QuickCreateInput } from "@/components/personal/QuickAdd";
import type { PersonalTaskView } from "@/lib/personal";
import { isLive, type PersonalPatch } from "@/lib/personal-format";
import {
  addPersonalItem,
  cancelPersonal,
  concludePersonal,
  createPersonal,
  createPersonalSubtask,
  deletePersonalItem,
  getPersonalDetail,
  loadMorePersonalDone,
  reopenPersonal,
  reorderPersonalItems,
  reorderPersonalTasks,
  setPersonalStatus,
  togglePersonalItem,
  updatePersonal,
  updatePersonalItem,
  type PersonalDetail,
  type SubtaskInput,
} from "@/app/personal-actions";

// Contêiner REAL do espaço pessoal: liga a tela (PersonalListView) às server
// actions com atualização OTIMISTA: a mudança aparece na hora e, se o servidor
// recusar, volta com um aviso. Depois de cada gravação o Next revalida a rota
// e os props chegam frescos; o estado local re-hidrata deles (servidor é a
// verdade). A URL carrega ?item= (link do sino) e ?pessoa= (admin).
//
// Subtarefas (0200): cada tarefa viva aparece na lista PLANA (open) e, quando
// é subtarefa, TAMBÉM dentro de mother.subtasks — toda mutação otimista troca
// as DUAS cópias (mapAll), senão a linha e a expansão divergem.

export type PersonOption = { id: string; name: string };
export type CompanyOption = { id: string; name: string };

type BoardProps = {
  viewerId: string;
  viewerIsAdmin: boolean;
  ownerId: string;
  ownerName: string;
  people: PersonOption[];
  companies: CompanyOption[];
  open: PersonalTaskView[];
  done: PersonalTaskView[];
  extra: PersonalTaskView[];
  doneHasMore: boolean;
  openItemId: string | null;
  teamCompanyIds: string[];
};

export default function PersonalBoard(props: BoardProps) {
  return (
    <ToastProvider>
      <BoardInner {...props} />
    </ToastProvider>
  );
}

// Troca a tarefa id em TODAS as cópias de uma lista: a linha de topo e a
// cópia aninhada em mother.subtasks.
function mapAll(
  list: PersonalTaskView[],
  id: string,
  fn: (t: PersonalTaskView) => PersonalTaskView
): PersonalTaskView[] {
  return list.map((t) => {
    let nt = t.id === id ? fn(t) : t;
    if (nt.subtasks.length > 0 && nt.subtasks.some((s) => s.id === id)) {
      nt = {
        ...nt,
        subtasks: nt.subtasks.map((s) => (s.id === id ? fn(s) : s)),
      };
    }
    return nt;
  });
}

function BoardInner({
  viewerId,
  viewerIsAdmin,
  ownerId,
  ownerName,
  people,
  companies,
  open,
  done,
  extra,
  doneHasMore,
  openItemId,
  teamCompanyIds,
}: BoardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startNav] = useTransition();
  const toast = useToast();

  // ----- estado otimista, re-hidratado quando o servidor responde -----
  const [openT, setOpenT] = useState(open);
  const [doneT, setDoneT] = useState(done);
  const [extraT, setExtraT] = useState(extra);
  const [extraDone, setExtraDone] = useState<PersonalTaskView[]>([]);
  const [moreDone, setMoreDone] = useState(doneHasMore);
  const [loadingMore, setLoadingMore] = useState(false);

  const sig = useMemo(
    () =>
      open
        .map(
          (t) =>
            `${t.id}:${t.status}:${t.sortOrder}:${t.parentId ?? ""}:${t.ownerId}:${t.dueAtISO ?? ""}:${t.remindAtISO ?? ""}:${t.title}:${t.priority}:${t.companyId ?? ""}:${t.doneCount}/${t.items.length}:${t.attachmentCount}:${t.subtasks
              .map((s) => `${s.id}.${s.status}.${s.sortOrder}.${s.ownerId}`)
              .join(",")}`
        )
        .join("|") +
      "§" +
      done.map((t) => `${t.id}:${t.status}`).join("|") +
      "§" +
      extra.map((t) => `${t.id}:${t.status}:${t.title}`).join("|") +
      `§${doneHasMore}`,
    [open, done, extra, doneHasMore]
  );
  useEffect(() => {
    setOpenT(open);
    setDoneT(done);
    setExtraT(extra);
    setExtraDone([]);
    setMoreDone(doneHasMore);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  const allDone = useMemo(() => [...doneT, ...extraDone], [doneT, extraDone]);
  const [filter, setFilter] = useState<PersonFilter>("minhas");

  function findTask(id: string): PersonalTaskView | undefined {
    for (const list of [openT, doneT, extraDone, extraT]) {
      for (const t of list) {
        if (t.id === id) return t;
        const s = t.subtasks.find((x) => x.id === id);
        if (s) return s;
      }
    }
    return undefined;
  }

  function mutateTask(id: string, fn: (t: PersonalTaskView) => PersonalTaskView) {
    setOpenT((list) => mapAll(list, id, fn));
    setDoneT((list) => mapAll(list, id, fn));
    setExtraDone((list) => mapAll(list, id, fn));
    setExtraT((list) => mapAll(list, id, fn));
  }

  // ----- seleção + URL (?item=) -----
  const [selectedId, setSelectedId] = useState<string | null>(openItemId);
  useEffect(() => {
    if (openItemId) setSelectedId(openItemId);
  }, [openItemId]);
  // Painel aberto: os avisos saem da frente do rodapé dele.
  useToastShift(!!selectedId);

  const select = useCallback(
    (id: string | null) => {
      setSelectedId(id);
      const params = new URLSearchParams(searchParams.toString());
      if (id) params.set("item", id);
      else params.delete("item");
      // No Meu trabalho a aba Pessoal precisa continuar apontada na URL.
      if (pathname.startsWith("/colaborador")) params.set("aba", "pessoal");
      const qs = params.toString();
      startNav(() => {
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      });
    },
    [searchParams, pathname, router]
  );

  // ----- seletor do admin (?pessoa=) -----
  function changePerson(id: string) {
    setSelectedId(null);
    const params = new URLSearchParams(searchParams.toString());
    if (id && id !== viewerId) params.set("pessoa", id);
    else params.delete("pessoa");
    params.delete("item");
    if (pathname.startsWith("/colaborador")) params.set("aba", "pessoal");
    startNav(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  }

  // ----- detalhe do item selecionado (carrega ao abrir o painel) -----
  const [detail, setDetail] = useState<PersonalDetail | null>(null);
  const detailFor = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      detailFor.current = null;
      return;
    }
    // Sem guarda de "já buscando": o deps controla; uma guarda aqui faz o
    // segundo passe do StrictMode (dev) pular o fetch e o primeiro resultado
    // ser descartado pelo cleanup, e o detalhe nunca chega no deep-link.
    detailFor.current = selectedId;
    setDetail(null);
    let alive = true;
    void getPersonalDetail(selectedId).then((res) => {
      if (!alive || detailFor.current !== selectedId) return;
      if (sessionLost(res)) return;
      if (res.detail) setDetail(res.detail);
      else {
        toast({ text: res.error ?? "Não foi possível abrir o item.", tone: "error" });
        setSelectedId(null);
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // ----- indicador de gravação + execução com rollback por refresh -----
  const [saving, setSaving] = useState<SavingState>("idle");
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function flashSaved() {
    setSaving("saved");
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(
      () => setSaving((s) => (s === "saved" ? "idle" : s)),
      1500
    );
  }
  // Sessão caída: a server action redireciona para o login e a chamada
  // resolve undefined. Não há resposta para aplicar — recarrega a rota
  // (o Next leva à tela de login) e sai em silêncio, sem lançar.
  function sessionLost<T>(res: T | undefined): res is undefined {
    if (res !== undefined) return false;
    router.refresh();
    return true;
  }
  async function runSave(
    fn: () => Promise<{ error: string | null }>
  ): Promise<boolean> {
    setSaving("saving");
    const res = await fn();
    if (sessionLost(res)) {
      setSaving("idle");
      return false;
    }
    if (res.error) {
      setSaving("error");
      toast({ text: res.error, tone: "error" });
      router.refresh(); // servidor manda a verdade de volta
      return false;
    }
    flashSaved();
    return true;
  }

  // ----- criação rápida (otimista) -----
  async function quickCreate(input: QuickCreateInput, openDetail: boolean) {
    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerName2 = people.find((p) => p.id === input.ownerId)?.name ?? null;
    const minSort = Math.min(0, ...openT.map((t) => t.sortOrder));
    const temp: PersonalTaskView = {
      id: tempId,
      kind: input.kind,
      title: input.title,
      priority: input.priority ?? "media",
      status: input.startInProgress ? "em_andamento" : "aberta",
      ownerId: input.ownerId,
      ownerName: ownerName2,
      ownerAvatarUrl: null,
      creatorId: viewerId,
      creatorName: people.find((p) => p.id === viewerId)?.name ?? null,
      creatorAvatarUrl: null,
      companyId: null,
      companyName: null,
      dueAtISO: input.dueAtISO,
      remindAtISO: input.remindAtISO,
      createdAtISO: new Date().toISOString(),
      concludedAtISO: null,
      cancelledAtISO: null,
      cancelReason: null,
      hasDescription: false,
      attachmentCount: 0,
      sortOrder: minSort - 1,
      parentId: null,
      parentTitle: null,
      subtasks: [],
      items: [],
      doneCount: 0,
    };
    setOpenT((list) => [temp, ...list]);
    const res = await createPersonal({
      kind: input.kind,
      ownerId: input.ownerId,
      title: input.title,
      description: "",
      attachments: [],
      companyId: null,
      priority: input.priority ?? "media",
      dueAtISO: input.dueAtISO,
      remindAtISO: input.remindAtISO,
    });
    if (sessionLost(res)) return;
    if (res.error || !res.id) {
      setOpenT((list) => list.filter((t) => t.id !== tempId));
      toast({ text: res.error ?? "Não foi possível criar.", tone: "error" });
      return;
    }
    const realId = res.id;
    setOpenT((list) =>
      list.map((t) => (t.id === tempId ? { ...t, id: realId } : t))
    );
    // "+" da coluna Em andamento: nasce aberta no banco e muda em seguida
    // (a tela já mostrou em andamento; erro volta pela re-hidratação).
    if (input.startInProgress) {
      const r2 = await setPersonalStatus(realId, "em_andamento");
      if (sessionLost(r2)) return;
      if (r2.error) {
        toast({ text: r2.error, tone: "error" });
        router.refresh();
        return;
      }
    }
    if (openDetail) select(realId);
  }

  // ----- subtarefa nova (otimista, no painel da mãe) -----
  async function addSubtask(parentId: string, input: SubtaskInput) {
    const mother = findTask(parentId);
    if (!mother) return;
    const tempId = `tmpsub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const owner = people.find((p) => p.id === input.ownerId);
    const maxSort = Math.max(0, ...mother.subtasks.map((s) => s.sortOrder));
    const temp: PersonalTaskView = {
      id: tempId,
      kind: "tarefa",
      title: input.title,
      priority: input.priority,
      status: "aberta",
      ownerId: input.ownerId,
      ownerName: owner?.name ?? null,
      ownerAvatarUrl: null,
      creatorId: viewerId,
      creatorName: people.find((p) => p.id === viewerId)?.name ?? null,
      creatorAvatarUrl: null,
      companyId: mother.companyId,
      companyName: mother.companyName,
      dueAtISO: input.dueAtISO,
      remindAtISO: null,
      createdAtISO: new Date().toISOString(),
      concludedAtISO: null,
      cancelledAtISO: null,
      cancelReason: null,
      hasDescription: false,
      attachmentCount: 0,
      sortOrder: maxSort + 1,
      parentId,
      parentTitle: mother.title,
      subtasks: [],
      items: [],
      doneCount: 0,
    };
    mutateTask(parentId, (m) => ({ ...m, subtasks: [...m.subtasks, temp] }));
    setOpenT((list) => [...list, temp]);
    const res = await createPersonalSubtask(parentId, input);
    if (sessionLost(res)) return;
    if (res.error || !res.id) {
      mutateTask(parentId, (m) => ({
        ...m,
        subtasks: m.subtasks.filter((s) => s.id !== tempId),
      }));
      setOpenT((list) => list.filter((t) => t.id !== tempId));
      toast({ text: res.error ?? "Não foi possível criar a subtarefa.", tone: "error" });
      return;
    }
    const realId = res.id;
    mutateTask(tempId, (t) => ({ ...t, id: realId }));
    flashSaved();
  }

  // ----- concluir / reabrir / cancelar / status (otimistas) -----
  function applyStatus(
    id: string,
    status: PersonalTaskView["status"],
    extraPatch?: Partial<PersonalTaskView>
  ) {
    const t = findTask(id);
    if (!t) return;
    const updated: PersonalTaskView = {
      ...t,
      status,
      concludedAtISO: status === "concluida" ? new Date().toISOString() : null,
      cancelledAtISO: status === "cancelada" ? new Date().toISOString() : null,
      cancelReason:
        status === "cancelada" ? (extraPatch?.cancelReason ?? null) : null,
      ...extraPatch,
    };
    // As cópias aninhadas acompanham sempre (mapAll).
    mutateTask(id, () => updated);
    if (isLive(status)) {
      setDoneT((l) => l.filter((x) => x.id !== id));
      setExtraDone((l) => l.filter((x) => x.id !== id));
      setOpenT((l) => (l.some((x) => x.id === id) ? l : [updated, ...l]));
    } else {
      setOpenT((l) => l.filter((x) => x.id !== id));
      setDoneT((l) => [updated, ...l.filter((x) => x.id !== id)]);
    }
  }

  // A primeira subtarefa em andamento/concluída põe a mãe ABERTA em andamento
  // (espelho otimista do trigger do banco).
  function nudgeMother(subId: string, fromConcludedToo = false) {
    const sub = findTask(subId);
    if (!sub?.parentId) return;
    const mother = findTask(sub.parentId);
    if (!mother) return;
    if (
      mother.status === "aberta" ||
      (fromConcludedToo && mother.status === "concluida")
    ) {
      applyStatus(mother.id, "em_andamento");
    }
  }

  // Diálogo das ações da mãe que mexem nas subtarefas: concluir ("Concluir
  // também as N abertas?") e reabrir ("Reabrir também as N canceladas?").
  const [treeAsk, setTreeAsk] = useState<{
    mode: "concluir" | "reabrir";
    id: string;
    count: number;
  } | null>(null);

  async function doConclude(id: string, withSubtasks: boolean) {
    const t = findTask(id);
    if (!t) return;
    let cascaded = 0;
    if (withSubtasks && !t.parentId) {
      for (const s of t.subtasks.filter((x) => isLive(x.status))) {
        applyStatus(s.id, "concluida");
        cascaded += 1;
      }
    }
    applyStatus(id, "concluida");
    if (t.parentId) nudgeMother(id);
    const ok = await runSave(() => concludePersonal(id, withSubtasks));
    if (!ok) return;
    if (cascaded > 0) {
      toast({
        text:
          cascaded === 1
            ? "Tarefa e 1 subtarefa concluídas."
            : `Tarefa e ${cascaded} subtarefas concluídas.`,
        tone: "ok",
      });
    } else {
      toast({
        text: "Concluída.",
        tone: "ok",
        action: { label: "Desfazer", run: () => void reopen(id) },
      });
    }
  }

  async function conclude(id: string) {
    const t = findTask(id);
    if (!t) return;
    const liveSubs = !t.parentId
      ? t.subtasks.filter((s) => isLive(s.status)).length
      : 0;
    if (liveSubs > 0) {
      setTreeAsk({ mode: "concluir", id, count: liveSubs });
      return;
    }
    await doConclude(id, false);
  }

  async function doReopen(id: string, withSubtasks: boolean) {
    const t = findTask(id);
    let cascaded = 0;
    if (withSubtasks && t && !t.parentId) {
      // As CANCELADAS voltam junto; concluída fica concluída.
      for (const s of t.subtasks.filter((x) => x.status === "cancelada")) {
        applyStatus(s.id, "aberta");
        cascaded += 1;
      }
    }
    applyStatus(id, "aberta");
    // Reabrir subtarefa de mãe concluída reabre a mãe (em andamento).
    if (t?.parentId) nudgeMother(id, true);
    const ok = await runSave(() => reopenPersonal(id, withSubtasks));
    if (ok && cascaded > 0) {
      toast({
        text:
          cascaded === 1
            ? "Tarefa e 1 subtarefa reabertas."
            : `Tarefa e ${cascaded} subtarefas reabertas.`,
        tone: "ok",
      });
    }
  }

  async function reopen(id: string) {
    const t = findTask(id);
    // Mãe CANCELADA com subtarefas canceladas: pergunta antes (as
    // canceladas podem voltar junto).
    if (t && !t.parentId && t.status === "cancelada") {
      const cancelledSubs = t.subtasks.filter(
        (s) => s.status === "cancelada"
      ).length;
      if (cancelledSubs > 0) {
        setTreeAsk({ mode: "reabrir", id, count: cancelledSubs });
        return;
      }
    }
    await doReopen(id, false);
  }

  async function cancelTask(id: string, reason: string) {
    const t = findTask(id);
    if (t && !t.parentId) {
      // Cancelar a mãe leva as subtarefas vivas junto (espelho da RPC).
      for (const s of t.subtasks.filter((x) => isLive(x.status))) {
        applyStatus(s.id, "cancelada", { cancelReason: reason || null });
      }
    }
    applyStatus(id, "cancelada", { cancelReason: reason || null });
    await runSave(() => cancelPersonal(id, reason));
  }

  async function setStatus(id: string, status: "aberta" | "em_andamento") {
    applyStatus(id, status);
    if (status === "em_andamento") nudgeMother(id);
    await runSave(() => setPersonalStatus(id, status));
  }

  // ----- edição no lugar (painel/tabela) e mudança de prazo por arrasto -----
  async function patch(id: string, p: PersonalPatch) {
    const before = findTask(id);
    if (!before) return;

    // merge otimista na lista
    mutateTask(id, (t) => ({
      ...t,
      title: p.title ?? t.title,
      dueAtISO: p.dueAtISO !== undefined ? p.dueAtISO : t.dueAtISO,
      remindAtISO: p.remindAtISO !== undefined ? p.remindAtISO : t.remindAtISO,
      priority: p.priority ?? t.priority,
      ownerId: p.ownerId ?? t.ownerId,
      ownerName: p.ownerId
        ? (people.find((x) => x.id === p.ownerId)?.name ?? t.ownerName)
        : t.ownerName,
      ownerAvatarUrl: p.ownerId ? null : t.ownerAvatarUrl,
      companyId: p.companyId !== undefined ? p.companyId : t.companyId,
      companyName:
        p.companyId !== undefined
          ? (companies.find((c) => c.id === p.companyId)?.name ?? null)
          : t.companyName,
      hasDescription: p.description
        ? p.description.html.replace(/<[^>]+>/g, "").trim().length > 0
        : t.hasDescription,
      attachmentCount: p.description
        ? p.description.attachments.length
        : p.attachments !== undefined
          ? p.attachments.length
          : t.attachmentCount,
    }));

    // a gravação manda o item INTEIRO: garante a descrição atual em mãos
    let d: PersonalDetail | null = detailFor.current === id ? detail : null;
    if (!d) {
      const r = await getPersonalDetail(id);
      if (sessionLost(r)) return;
      if (!r.detail) {
        toast({ text: r.error ?? "Não foi possível gravar.", tone: "error" });
        router.refresh();
        return;
      }
      d = r.detail;
    }
    // cache do painel acompanha a edição (sem refetch) — inclusive a LEITURA
    // (view.html), senão a descrição recém-salva some da tela até reabrir.
    if (detailFor.current === id) {
      const nextMeta =
        p.description?.attachments ?? p.attachments ?? d.attachmentsMeta;
      const descStripped = p.description
        ? p.description.html.replace(/<[^>]+>/g, "").trim()
        : "";
      const descHasMedia = p.description
        ? /<(img|a)\b/i.test(p.description.html)
        : false;
      setDetail({
        ...d,
        editHtml: p.description ? p.description.html : d.editHtml,
        attachmentsMeta: nextMeta,
        view: {
          ...d.view,
          ...(p.description
            ? {
                html: descStripped || descHasMedia ? p.description.html : "",
                text: null,
              }
            : {}),
          attachments: nextMeta.map((m) => {
            const known = d!.view.attachments.find((v) => v.path === m.path);
            return known ?? { ...m, url: "" };
          }),
        },
      });
    }

    const after = findTask(id) ?? before;
    const html = p.description
      ? p.description.html
      : (d.editHtml ?? d.view.text ?? "");
    const attachments =
      p.description?.attachments ?? p.attachments ?? d.attachmentsMeta;

    const ok = await runSave(() =>
      updatePersonal(id, {
        ownerId: after.ownerId,
        newOwnerId: p.ownerId,
        title: p.title ?? after.title,
        description: html,
        attachments,
        companyId: p.companyId !== undefined ? p.companyId : after.companyId,
        priority: p.priority ?? after.priority,
        dueAtISO: p.dueAtISO !== undefined ? p.dueAtISO : after.dueAtISO,
        remindAtISO:
          p.remindAtISO !== undefined ? p.remindAtISO : after.remindAtISO,
      })
    );
    // Descrição gravada: busca o detalhe canônico (imagens re-assinadas etc.)
    // por baixo do eco otimista que já está na tela.
    if (ok && p.description && detailFor.current === id) {
      const r = await getPersonalDetail(id);
      if (sessionLost(r)) return;
      if (r.detail && detailFor.current === id) setDetail(r.detail);
    }
  }

  // ----- ordem manual + soltar em Hoje / Sem data -----
  async function reorder(ids: string[]) {
    const pos = new Map(ids.map((id, i) => [id, i + 1]));
    setOpenT((list) =>
      list.map((t) => (pos.has(t.id) ? { ...t, sortOrder: pos.get(t.id)! } : t))
    );
    const res = await reorderPersonalTasks(ids);
    if (sessionLost(res)) return;
    if (res.error) {
      toast({ text: res.error, tone: "error" });
      router.refresh();
    }
  }

  // Irmãs dentro da mãe (painel): nova ordem 1..N só das vivas.
  async function reorderSubtasks(parentId: string, ids: string[]) {
    const mother = findTask(parentId);
    if (!mother) return;
    const by = new Map(mother.subtasks.map((s) => [s.id, s]));
    const ordered = ids
      .map((id, i) => {
        const s = by.get(id);
        return s ? { ...s, sortOrder: i + 1 } : null;
      })
      .filter((s): s is PersonalTaskView => !!s);
    const rest = mother.subtasks.filter((s) => !ids.includes(s.id));
    mutateTask(parentId, (m) => ({ ...m, subtasks: [...ordered, ...rest] }));
    ids.forEach((id, i) => {
      setOpenT((list) =>
        list.map((t) => (t.id === id ? { ...t, sortOrder: i + 1 } : t))
      );
    });
    const res = await reorderPersonalTasks(ids);
    if (sessionLost(res)) return;
    if (res.error) {
      toast({ text: res.error, tone: "error" });
      router.refresh();
    }
  }

  // Soltar em Hoje/Sem data: muda o prazo E grava a ordem da seção de destino
  // (o movido entra no topo). orderedIds vem da tela já na nova ordem.
  async function dropTo(
    target: "hoje" | "semdata",
    taskId: string,
    orderedIds: string[]
  ) {
    const due =
      target === "hoje"
        ? (() => {
            const d = new Date();
            d.setHours(18, 0, 0, 0);
            if (d.getTime() <= Date.now())
              d.setTime(Date.now() + 3600000);
            return d.toISOString();
          })()
        : null;
    // otimista: posição 1..N na seção de destino
    const pos = new Map(orderedIds.map((id, i) => [id, i + 1]));
    setOpenT((list) =>
      list.map((t) => (pos.has(t.id) ? { ...t, sortOrder: pos.get(t.id)! } : t))
    );
    await patch(taskId, { dueAtISO: due });
    if (orderedIds.length > 1) {
      const res = await reorderPersonalTasks(orderedIds);
      if (sessionLost(res)) return;
      if (res.error) {
        toast({ text: res.error, tone: "error" });
        router.refresh();
      }
    }
  }

  // ----- ver mais concluídas -----
  async function loadMore() {
    setLoadingMore(true);
    const res = await loadMorePersonalDone(ownerId, doneT.length + extraDone.length);
    setLoadingMore(false);
    if (sessionLost(res)) return;
    if (res.error) {
      toast({ text: res.error, tone: "error" });
      return;
    }
    setExtraDone((prev) => [...prev, ...res.tasks]);
    setMoreDone(res.hasMore);
  }

  // ----- checklist do item selecionado (otimista no painel e na linha) -----
  function mutateItems(
    taskId: string,
    fn: (items: PersonalDetail["items"]) => PersonalDetail["items"]
  ) {
    if (detailFor.current === taskId) {
      setDetail((d) => (d ? { ...d, items: fn(d.items) } : d));
    }
    mutateTask(taskId, (t) => {
      const items = fn(
        t.items.map((i) => ({ ...i }))
      ) as PersonalTaskView["items"];
      return { ...t, items, doneCount: items.filter((i) => i.done).length };
    });
  }

  // ----- fila de gravação do checklist -----
  // Digitar rápido nunca bloqueia nem perde item: cada novo item entra na
  // tela NA HORA com um id de cliente que nunca muda (rascunho, edição e
  // seleção não se perdem no meio) e as gravações rodam numa fila, em ordem.
  // O mapa traduz id de cliente -> id real na hora de gravar as demais
  // operações. Item cuja gravação falhou fica na lista marcado ("Tentar de
  // novo") e fora da fila até o retry.
  const itemQueueRef = useRef<Promise<void>>(Promise.resolve());
  const itemIdMapRef = useRef(new Map<string, string>());
  const pendingAddsRef = useRef(
    new Map<string, { taskId: string; content: string; midList: boolean }>()
  );
  const needsItemReorderRef = useRef(new Set<string>());
  const failedItemsRef = useRef(new Set<string>());
  const [failedItemIds, setFailedItemIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const detailRef = useRef<PersonalDetail | null>(null);
  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  function markItemFailed(id: string, failed: boolean) {
    if (failed) failedItemsRef.current.add(id);
    else failedItemsRef.current.delete(id);
    setFailedItemIds(new Set(failedItemsRef.current));
  }

  function realItemId(id: string): string {
    return itemIdMapRef.current.get(id) ?? id;
  }

  function isClientItemId(id: string): boolean {
    return id.startsWith("tmpitem-");
  }

  function enqueueItemSave(fn: () => Promise<void>) {
    itemQueueRef.current = itemQueueRef.current.then(fn).catch(() => {
      setSaving("error");
    });
  }

  // Itens criados no MEIO da lista: o banco acrescenta no fim; quando a fila
  // de criações esvazia, grava a ordem que está na tela (só ids reais).
  async function flushItemReorder(taskId: string) {
    if (!needsItemReorderRef.current.has(taskId)) return;
    const stillQueued = Array.from(pendingAddsRef.current.entries()).some(
      ([id, p]) => p.taskId === taskId && !failedItemsRef.current.has(id)
    );
    if (stillQueued) return;
    needsItemReorderRef.current.delete(taskId);
    if (detailFor.current !== taskId || !detailRef.current) return;
    const ids = detailRef.current.items
      .map((i) => realItemId(i.id))
      .filter((id) => !isClientItemId(id));
    if (ids.length < 2) return;
    await runSave(() => reorderPersonalItems(taskId, ids));
  }

  async function saveItemAdd(clientId: string) {
    const pend = pendingAddsRef.current.get(clientId);
    if (!pend) return;
    setSaving("saving");
    let res: { error: string | null; id?: string };
    try {
      res = await addPersonalItem(pend.taskId, pend.content);
    } catch {
      res = { error: "Falha de conexão ao gravar o item." };
    }
    if (sessionLost(res)) {
      setSaving("idle");
      return;
    }
    const latest = pendingAddsRef.current.get(clientId);
    if (!latest) {
      // Apagado da tela enquanto gravava: desfaz a criação recém-nascida.
      if (res.id) await deletePersonalItem(res.id);
      flashSaved();
      await flushItemReorder(pend.taskId);
      return;
    }
    if (res.error || !res.id) {
      markItemFailed(clientId, true);
      setSaving("error");
      toast({
        text: res.error ?? "Não foi possível gravar o item.",
        tone: "error",
      });
      await flushItemReorder(pend.taskId);
      return;
    }
    // Editado enquanto gravava: o texto novo vale.
    if (latest.content !== pend.content) {
      await updatePersonalItem(res.id, latest.content);
    }
    itemIdMapRef.current.set(clientId, res.id);
    pendingAddsRef.current.delete(clientId);
    if (latest.midList) needsItemReorderRef.current.add(pend.taskId);
    flashSaved();
    await flushItemReorder(pend.taskId);
  }

  function itemAdd(content: string, afterId: string | null): string | null {
    const taskId = selectedId;
    if (!taskId) return null;
    const clientId = `tmpitem-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 7)}`;
    // O updater roda depois (no render); a posição real fica anotada na
    // pendência, que a fila lê só na hora de gravar.
    pendingAddsRef.current.set(clientId, { taskId, content, midList: false });
    mutateItems(taskId, (items) => {
      const next = [...items];
      const found = afterId ? next.findIndex((i) => i.id === afterId) : -1;
      const at = afterId && found >= 0 ? found + 1 : next.length;
      const pend = pendingAddsRef.current.get(clientId);
      if (pend) pend.midList = at < next.length;
      next.splice(at, 0, { id: clientId, position: at + 1, content, done: false });
      return next.map((i, idx) => ({ ...i, position: idx + 1 }));
    });
    enqueueItemSave(() => saveItemAdd(clientId));
    return clientId;
  }

  function itemRetry(itemId: string) {
    markItemFailed(itemId, false);
    enqueueItemSave(() => saveItemAdd(itemId));
  }

  function itemToggle(itemId: string, doneV: boolean) {
    const taskId = selectedId;
    if (!taskId) return;
    mutateItems(taskId, (items) =>
      items.map((i) => (i.id === itemId ? { ...i, done: doneV } : i))
    );
    enqueueItemSave(async () => {
      const id = realItemId(itemId);
      if (isClientItemId(id)) return; // nunca chegou a gravar
      await runSave(() => togglePersonalItem(id, doneV));
    });
  }

  function itemUpdate(itemId: string, content: string) {
    const taskId = selectedId;
    if (!taskId) return;
    mutateItems(taskId, (items) =>
      items.map((i) => (i.id === itemId ? { ...i, content } : i))
    );
    const pend = pendingAddsRef.current.get(itemId);
    if (pend) {
      // ainda na fila: a criação já sai com o texto novo
      pendingAddsRef.current.set(itemId, { ...pend, content });
      return;
    }
    enqueueItemSave(async () => {
      const id = realItemId(itemId);
      if (isClientItemId(id)) return;
      await runSave(() => updatePersonalItem(id, content));
    });
  }

  function itemDelete(itemId: string) {
    const taskId = selectedId;
    if (!taskId) return;
    mutateItems(taskId, (items) => items.filter((i) => i.id !== itemId));
    if (pendingAddsRef.current.has(itemId)) {
      // ainda não gravou: basta cancelar a criação pendente
      pendingAddsRef.current.delete(itemId);
      markItemFailed(itemId, false);
      return;
    }
    enqueueItemSave(async () => {
      const id = realItemId(itemId);
      if (isClientItemId(id)) return;
      await runSave(() => deletePersonalItem(id));
    });
  }

  function itemReorder(ids: string[]) {
    const taskId = selectedId;
    if (!taskId) return;
    mutateItems(taskId, (items) => {
      const by = new Map(items.map((i) => [i.id, i]));
      return ids
        .map((id) => by.get(id))
        .filter((i): i is NonNullable<typeof i> => !!i)
        .map((i, idx) => ({ ...i, position: idx + 1 }));
    });
    enqueueItemSave(async () => {
      const real = ids.map(realItemId).filter((id) => !isClientItemId(id));
      if (real.length < 2) return;
      await runSave(() => reorderPersonalItems(taskId, real));
    });
  }

  return (
    <>
      <PersonalListView
        open={openT}
        done={allDone}
        extra={extraT}
        doneHasMore={moreDone}
        loadingMoreDone={loadingMore}
        viewerId={viewerId}
        viewerIsAdmin={viewerIsAdmin}
        spaceOwnerId={ownerId}
        spaceOwnerName={ownerName}
        people={people}
        companies={companies}
        teamCompanyIds={teamCompanyIds}
        filter={filter}
        selectedId={selectedId}
        detail={detail}
        saving={saving}
        onFilterChange={setFilter}
        onPersonChange={changePerson}
        onSelect={select}
        onQuickCreate={(input, openDetail) => void quickCreate(input, openDetail)}
        onConclude={(id) => void conclude(id)}
        onReopen={(id) => void reopen(id)}
        onCancelTask={(id, reason) => void cancelTask(id, reason)}
        onPatch={(id, p) => void patch(id, p)}
        onSetStatus={(id, status) => void setStatus(id, status)}
        onAddSubtask={(parentId, input) => void addSubtask(parentId, input)}
        onReorderSubtasks={(parentId, ids) => void reorderSubtasks(parentId, ids)}
        onReorder={(ids) => void reorder(ids)}
        onDropTo={(target, id, orderedIds) => void dropTo(target, id, orderedIds)}
        onLoadMoreDone={() => void loadMore()}
        onItemToggle={itemToggle}
        onItemUpdate={itemUpdate}
        onItemDelete={itemDelete}
        onItemAdd={itemAdd}
        onItemRetry={itemRetry}
        onItemReorder={itemReorder}
        failedItemIds={failedItemIds}
      />
      <SubtasksDialog
        open={treeAsk !== null}
        mode={treeAsk?.mode ?? "concluir"}
        count={treeAsk?.count ?? 0}
        onClose={() => setTreeAsk(null)}
        onAll={() => {
          const ask = treeAsk;
          setTreeAsk(null);
          if (!ask) return;
          if (ask.mode === "concluir") void doConclude(ask.id, true);
          else void doReopen(ask.id, true);
        }}
        onOnlyMain={() => {
          const ask = treeAsk;
          setTreeAsk(null);
          if (!ask) return;
          if (ask.mode === "concluir") void doConclude(ask.id, false);
          else void doReopen(ask.id, false);
        }}
      />
    </>
  );
}
