import type { createClient } from "@/lib/supabase-server";
import type { NoteAttachmentMeta, NoteAttachmentView } from "@/lib/notes";
import { getNoteSanitizer } from "@/lib/notes";
import { looksLikeRichHtml } from "@/lib/html-text";
import { parseTaskAttachmentMeta, toTaskAttachmentViews } from "@/lib/task-files";
import {
  collectImageRefs,
  signImageRefs,
  injectImageSrcs,
  PRIVATE_IMAGE_TTL,
} from "@/lib/private-image-refs";
import { resolvePeople } from "@/lib/creator";
import type { TaskRichView } from "@/lib/task-content";

// Espaço pessoal do Meu trabalho (0194): tarefas livres, lembretes e
// checklists, FORA do mundo das tarefas tipadas (sem timer, atraso permanente,
// justificativa, rankings ou expiração). Anexos no bucket PRIVADO
// personal-files com caminho {owner_id}/{creator_id}/{uuid}/{arquivo}.
// Rodada 0200: subtarefas de UM nível (parent_id), status 'em_andamento' e
// visibilidade por participantes + time da empresa (RLS 0201) — por isso a
// carga do próprio espaço de um não-admin vem SEM filtro de dono/criador: a
// RLS devolve exatamente o universo visível (minhas, criadas e "participo").

export const PERSONAL_FILES_BUCKET = "personal-files";

export type PersonalKind = "tarefa" | "lembrete";
export type PersonalPriority = "baixa" | "media" | "alta";
export type PersonalStatus = "aberta" | "em_andamento" | "concluida" | "cancelada";

// Status "vivos" (contam como não finalizados nas telas e consultas).
export const PERSONAL_LIVE_STATUSES: PersonalStatus[] = ["aberta", "em_andamento"];

export const PERSONAL_PRIORITY_LABEL: Record<PersonalPriority, string> = {
  baixa: "Baixa",
  media: "Média",
  alta: "Alta",
};

export const PERSONAL_STATUS_LABEL: Record<PersonalStatus, string> = {
  aberta: "Aberta",
  em_andamento: "Em andamento",
  concluida: "Concluída",
  cancelada: "Cancelada",
};

export type PersonalItemView = {
  id: string;
  position: number;
  content: string;
  done: boolean;
};

export type PersonalTaskView = {
  id: string;
  kind: PersonalKind;
  title: string;
  priority: PersonalPriority;
  status: PersonalStatus;
  ownerId: string;
  ownerName: string | null;
  ownerAvatarUrl: string | null;
  creatorId: string | null;
  creatorName: string | null;
  creatorAvatarUrl: string | null;
  companyId: string | null;
  companyName: string | null;
  dueAtISO: string | null;
  remindAtISO: string | null;
  createdAtISO: string;
  concludedAtISO: string | null;
  cancelledAtISO: string | null;
  cancelReason: string | null;
  hasDescription: boolean;
  attachmentCount: number;
  // Ordem manual do espaço (0198) ou entre irmãs (0200): menor primeiro.
  sortOrder: number;
  // Subtarefa (0200): mãe e título dela (para "de [mãe]" e o painel).
  parentId: string | null;
  parentTitle: string | null;
  // Subtarefas da tarefa-mãe (QUALQUER status, para o chip "2/5"); vazia em
  // subtarefas e lembretes.
  subtasks: PersonalTaskView[];
  items: PersonalItemView[];
  doneCount: number;
};

type Client = Awaited<ReturnType<typeof createClient>>;

type TaskRow = {
  id: string;
  kind: PersonalKind;
  owner_id: string;
  created_by: string | null;
  title: string;
  description: string | null;
  description_attachments: unknown;
  company_id: string | null;
  priority: PersonalPriority;
  status: PersonalStatus;
  due_at: string | null;
  remind_at: string | null;
  created_at: string;
  concluded_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  closed_at: string | null;
  sort_order: number;
  parent_id: string | null;
  companies: { name: string | null } | null;
};

type ItemRow = {
  id: string;
  task_id: string;
  position: number;
  content: string;
  done_at: string | null;
};

// Colunas do item pessoal (closed_at da 0196 ordena as fechadas; sort_order
// da 0198 é a ordem manual; parent_id da 0200 é a subtarefa).
const PERSONAL_COLS =
  "id, kind, owner_id, created_by, title, description, description_attachments, company_id, priority, status, due_at, remind_at, created_at, concluded_at, cancelled_at, cancel_reason, closed_at, sort_order, parent_id, companies(name)";

// Tamanho da página das Concluídas (seção recolhida; "ver mais" traz a próxima).
export const PERSONAL_DONE_PAGE = 50;

export type PersonalSpace = {
  open: PersonalTaskView[];
  done: PersonalTaskView[];
  // Tarefas fora das listas mas necessárias à tela: mães das minhas
  // subtarefas (título do "de [mãe]" e abertura do painel da mãe) e
  // subtarefas fechadas de mães abertas (vivem só dentro da mãe).
  extra: PersonalTaskView[];
  // Há mais fechadas além da primeira página (liga o "ver mais" na tela).
  doneHasMore: boolean;
  error: string | null;
};

// Escopo da consulta: admin vendo OUTRA pessoa = só o espaço daquele dono;
// admin no próprio espaço = dono OU criador (admin alcança tudo pela RLS,
// sem filtro viria o banco inteiro); não-admin no próprio espaço = SEM
// filtro (a RLS 0201 devolve o universo visível: minhas + criadas +
// participo; antes da 0201 ela devolve dono/criador, mesmo recorte antigo).

// Carrega o espaço, SEPARANDO vivas (todas; pagina de 1000 em 1000 p/ furar o
// teto do PostgREST) das fechadas (50 mais recentes por closed_at) e
// completando a árvore: subtarefas das mães vivas (qualquer status, p/ o chip
// "2/5") e mães que não vieram nas listas (p/ o "de [mãe]").
export async function loadPersonalSpace(
  supabase: Client,
  viewerId: string,
  ownerId: string,
  viewerIsAdmin: boolean
): Promise<PersonalSpace> {
  const PAGE = 1000;

  // VIVAS (aberta|em_andamento): todas.
  const openRows: TaskRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase
      .from("personal_tasks")
      .select(PERSONAL_COLS)
      .in("status", PERSONAL_LIVE_STATUSES)
      .order("due_at", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: false })
      .range(from, from + PAGE - 1);
    if (ownerId !== viewerId) q = q.eq("owner_id", ownerId);
    else if (viewerIsAdmin)
      q = q.or(`owner_id.eq.${viewerId},created_by.eq.${viewerId}`);
    const { data, error } = await q;
    if (error)
      return { open: [], done: [], extra: [], doneHasMore: false, error: error.message };
    const rows = (data as unknown as TaskRow[]) ?? [];
    openRows.push(...rows);
    if (rows.length < PAGE) break;
  }

  // FECHADAS: 50 mais recentes (+1 só p/ saber se há "ver mais").
  let dq = supabase
    .from("personal_tasks")
    .select(PERSONAL_COLS)
    .in("status", ["concluida", "cancelada"])
    .order("closed_at", { ascending: false, nullsFirst: false })
    .limit(PERSONAL_DONE_PAGE + 1);
  if (ownerId !== viewerId) dq = dq.eq("owner_id", ownerId);
  else if (viewerIsAdmin)
    dq = dq.or(`owner_id.eq.${viewerId},created_by.eq.${viewerId}`);
  const { data: doneData, error: doneErr } = await dq;
  if (doneErr)
    return { open: [], done: [], extra: [], doneHasMore: false, error: doneErr.message };
  const doneAll = (doneData as unknown as TaskRow[]) ?? [];
  const doneHasMore = doneAll.length > PERSONAL_DONE_PAGE;
  const doneRows = doneAll.slice(0, PERSONAL_DONE_PAGE);

  // Completa a árvore: subtarefas das mães vivas + mães ausentes.
  const pool = new Map<string, TaskRow>();
  for (const r of [...openRows, ...doneRows]) pool.set(r.id, r);

  const rootIds = openRows.filter((r) => !r.parent_id).map((r) => r.id);
  const extraRows: TaskRow[] = [];
  const CHUNK = 50;
  for (let i = 0; i < rootIds.length; i += CHUNK) {
    const ids = rootIds.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from("personal_tasks")
      .select(PERSONAL_COLS)
      .in("parent_id", ids)
      .order("sort_order", { ascending: true })
      .limit(PAGE);
    if (error)
      return { open: [], done: [], extra: [], doneHasMore: false, error: error.message };
    for (const r of (data as unknown as TaskRow[]) ?? []) {
      if (!pool.has(r.id)) {
        pool.set(r.id, r);
        extraRows.push(r);
      }
    }
  }

  const missingParents = Array.from(
    new Set(
      Array.from(pool.values())
        .map((r) => r.parent_id)
        .filter((p): p is string => !!p && !pool.has(p))
    )
  );
  if (missingParents.length > 0) {
    const { data, error } = await supabase
      .from("personal_tasks")
      .select(PERSONAL_COLS)
      .in("id", missingParents);
    if (error)
      return { open: [], done: [], extra: [], doneHasMore: false, error: error.message };
    for (const r of (data as unknown as TaskRow[]) ?? []) {
      if (!pool.has(r.id)) {
        pool.set(r.id, r);
        extraRows.push(r);
      }
    }
  }

  // Uma única hidratação (itens + nomes) para o conjunto todo.
  const allRows = [...openRows, ...doneRows, ...extraRows];
  const views = await buildPersonalViews(supabase, allRows);
  attachTree(views);
  return {
    open: views.slice(0, openRows.length),
    done: views.slice(openRows.length, openRows.length + doneRows.length),
    extra: views.slice(openRows.length + doneRows.length),
    doneHasMore,
    error: null,
  };
}

// Próxima página das Concluídas (botão "ver mais"). offset = quantas fechadas
// já foram carregadas. Mesmo escopo/ordem do loadPersonalSpace. As mães das
// subtarefas desta página vêm junto (só o título interessa ao "de [mãe]").
export async function loadPersonalDonePage(
  supabase: Client,
  viewerId: string,
  ownerId: string,
  viewerIsAdmin: boolean,
  offset: number
): Promise<{ tasks: PersonalTaskView[]; hasMore: boolean; error: string | null }> {
  let dq = supabase
    .from("personal_tasks")
    .select(PERSONAL_COLS)
    .in("status", ["concluida", "cancelada"])
    .order("closed_at", { ascending: false, nullsFirst: false })
    .range(offset, offset + PERSONAL_DONE_PAGE); // offset..offset+50 = 51 linhas
  if (ownerId !== viewerId) dq = dq.eq("owner_id", ownerId);
  else if (viewerIsAdmin)
    dq = dq.or(`owner_id.eq.${viewerId},created_by.eq.${viewerId}`);
  const { data, error } = await dq;
  if (error) return { tasks: [], hasMore: false, error: error.message };
  const all = (data as unknown as TaskRow[]) ?? [];
  const hasMore = all.length > PERSONAL_DONE_PAGE;
  const rows = all.slice(0, PERSONAL_DONE_PAGE);

  const missingParents = Array.from(
    new Set(
      rows
        .map((r) => r.parent_id)
        .filter((p): p is string => !!p && !rows.some((x) => x.id === p))
    )
  );
  let parentRows: TaskRow[] = [];
  if (missingParents.length > 0) {
    const { data: pData } = await supabase
      .from("personal_tasks")
      .select(PERSONAL_COLS)
      .in("id", missingParents);
    parentRows = (pData as unknown as TaskRow[]) ?? [];
  }
  const views = await buildPersonalViews(supabase, [...rows, ...parentRows]);
  attachTree(views);
  return { tasks: views.slice(0, rows.length), hasMore, error: null };
}

// Liga a árvore nas views já construídas: parentTitle nas subtarefas e a
// lista ordenada de subtarefas em cada mãe (ordem manual; empate pela
// criação mais antiga primeiro, que é a ordem de chegada).
function attachTree(views: PersonalTaskView[]): void {
  const byId = new Map(views.map((v) => [v.id, v]));
  const byParent = new Map<string, PersonalTaskView[]>();
  for (const v of views) {
    if (!v.parentId) continue;
    v.parentTitle = byId.get(v.parentId)?.title ?? null;
    const list = byParent.get(v.parentId) ?? [];
    list.push(v);
    byParent.set(v.parentId, list);
  }
  byParent.forEach((subs, parentId) => {
    subs.sort(
      (a: PersonalTaskView, b: PersonalTaskView) =>
        a.sortOrder - b.sortOrder || a.createdAtISO.localeCompare(b.createdAtISO)
    );
    const parent = byId.get(parentId);
    if (parent) parent.subtasks = subs;
  });
}

// Rows -> views (na mesma ordem): resolve a checklist (uma consulta .in) e os
// nomes/avatares de dono e criador (um lote só, via resolvePeople).
async function buildPersonalViews(
  supabase: Client,
  rows: TaskRow[]
): Promise<PersonalTaskView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const itemRows: ItemRow[] = [];
  const CHUNK = 100;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data: items } = await supabase
      .from("personal_task_items")
      .select("id, task_id, position, content, done_at")
      .in("task_id", ids.slice(i, i + CHUNK))
      .order("position", { ascending: true });
    itemRows.push(...(((items as ItemRow[]) ?? [])));
  }
  const itemsByTask = new Map<string, PersonalItemView[]>();
  for (const it of itemRows) {
    const list = itemsByTask.get(it.task_id) ?? [];
    list.push({
      id: it.id,
      position: it.position,
      content: it.content,
      done: it.done_at !== null,
    });
    itemsByTask.set(it.task_id, list);
  }

  const people = await resolvePeople(
    supabase,
    rows.flatMap((r) => [r.owner_id, r.created_by])
  );

  return rows.map((r): PersonalTaskView => {
    const items = itemsByTask.get(r.id) ?? [];
    const owner = people.get(r.owner_id);
    const creator = r.created_by ? people.get(r.created_by) : undefined;
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      priority: r.priority,
      status: r.status,
      ownerId: r.owner_id,
      ownerName: owner?.name ?? null,
      ownerAvatarUrl: owner?.avatarUrl ?? null,
      creatorId: r.created_by,
      creatorName: creator?.name ?? null,
      creatorAvatarUrl: creator?.avatarUrl ?? null,
      companyId: r.company_id,
      companyName: r.companies?.name ?? null,
      dueAtISO: r.due_at,
      remindAtISO: r.remind_at,
      createdAtISO: r.created_at,
      concludedAtISO: r.concluded_at,
      cancelledAtISO: r.cancelled_at,
      cancelReason: r.cancel_reason,
      hasDescription: (r.description ?? "").trim().length > 0,
      attachmentCount: parseTaskAttachmentMeta(r.description_attachments).length,
      sortOrder: r.sort_order ?? 0,
      parentId: r.parent_id,
      parentTitle: null,
      subtasks: [],
      items,
      doneCount: items.filter((i) => i.done).length,
    };
  });
}

// Empresas que o usuário ATENDE pelo vínculo ATUAL (consultor em
// company_consultants, colaborador cadastrado em company_collaborators —
// tarefa avulsa NÃO conta, decisão da 0201). Só liga o botão "Adicionar
// subtarefa" do time na tela; a regra de verdade vive na RPC
// (personal_subtask_create) e na RLS (0201). As consultas leem apenas as
// PRÓPRIAS linhas do usuário (RLS de cada tabela).
export async function loadMyTeamCompanyIds(
  supabase: Client,
  viewerId: string
): Promise<string[]> {
  const [cons, collabs] = await Promise.all([
    supabase
      .from("company_consultants")
      .select("company_id")
      .eq("consultant_id", viewerId),
    supabase
      .from("company_collaborators")
      .select("company_id")
      .eq("collaborator_id", viewerId),
  ]);
  const ids = new Set<string>();
  const rows = [...(cons.data ?? []), ...(collabs.data ?? [])] as {
    company_id: string | null;
  }[];
  for (const r of rows) if (r.company_id) ids.add(r.company_id);
  return Array.from(ids);
}

// Validação no SERVIDOR dos anexos do formulário: caminho dentro da pasta do
// DONO do item OU já gravado na tarefa (uma subtarefa que trocou de
// responsável mantém os anexos antigos, que vivem na pasta do dono anterior).
export function sanitizePersonalAttachmentInput(
  raw: unknown,
  ownerId: string,
  keepPaths: ReadonlySet<string> = new Set()
): NoteAttachmentMeta[] {
  return parseTaskAttachmentMeta(raw).filter(
    (a) =>
      (a.path.startsWith(`${ownerId}/`) || keepPaths.has(a.path)) &&
      !a.path.includes("..") &&
      a.name.length <= 300
  );
}

// Descrição rica + anexos de UM item, prontos para exibir: HTML sanitizado,
// imagens embutidas re-assinadas (1h) e anexos com URL assinada — mesmo
// desenho do buildTaskRichViews, apontando para o bucket personal-files.
export async function buildPersonalRichView(
  supabase: Client,
  content: string | null,
  attachmentsRaw: unknown
): Promise<TaskRichView> {
  const metas = parseTaskAttachmentMeta(attachmentsRaw);
  const isRich = looksLikeRichHtml(content);
  const [sanitize, signedData] = await Promise.all([
    isRich ? getNoteSanitizer() : Promise.resolve(null),
    metas.length > 0
      ? supabase.storage
          .from(PERSONAL_FILES_BUCKET)
          .createSignedUrls(
            Array.from(new Set(metas.map((a) => a.path))),
            PRIVATE_IMAGE_TTL
          )
      : Promise.resolve({ data: [] as { path: string | null; signedUrl: string | null }[] }),
  ]);
  const signed = new Map<string, string>();
  for (const r of signedData.data ?? []) {
    if (r.path && r.signedUrl) signed.set(r.path, r.signedUrl);
  }
  const attachments: NoteAttachmentView[] = toTaskAttachmentViews(metas, signed);

  if (content && isRich && sanitize) {
    const html = sanitize(content);
    const refs = collectImageRefs(html);
    const urls =
      refs.length > 0 ? await signImageRefs(supabase, refs) : new Map<string, string>();
    return { html: injectImageSrcs(html, urls), text: null, attachments };
  }
  const text = (content ?? "").trim();
  return { html: null, text: text ? text : null, attachments };
}
