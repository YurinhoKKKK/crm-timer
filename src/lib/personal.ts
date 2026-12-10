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
// personal-files com caminho {owner_id}/{uuid}/{arquivo} — o primeiro segmento
// é o DONO do item (a policy valida; o criador sobe no prefixo do dono).

export const PERSONAL_FILES_BUCKET = "personal-files";

export type PersonalKind = "tarefa" | "lembrete";
export type PersonalPriority = "baixa" | "media" | "alta";
export type PersonalStatus = "aberta" | "concluida" | "cancelada";

export const PERSONAL_PRIORITY_LABEL: Record<PersonalPriority, string> = {
  baixa: "Baixa",
  media: "Média",
  alta: "Alta",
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
  // Ordem manual do espaço (0198): menor primeiro dentro de cada seção.
  sortOrder: number;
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
// da 0198 é a ordem manual; description_attachments conta anexos na linha).
const PERSONAL_COLS =
  "id, kind, owner_id, created_by, title, description, description_attachments, company_id, priority, status, due_at, remind_at, created_at, concluded_at, cancelled_at, cancel_reason, closed_at, sort_order, companies(name)";

// Tamanho da página das Concluídas (seção recolhida; "ver mais" traz a próxima).
export const PERSONAL_DONE_PAGE = 50;

export type PersonalSpace = {
  open: PersonalTaskView[];
  done: PersonalTaskView[];
  // Há mais fechadas além da primeira página (liga o "ver mais" na tela).
  doneHasMore: boolean;
  error: string | null;
};

// Recorte da TELA (a RLS pt_select é o limite real): o próprio espaço (dono OU
// criador) quando o espectador é o dono; só o dono daquele espaço quando o
// admin vê outra pessoa. (Filtro inline em cada consulta — o encadeamento do
// PostgREST não se presta bem a um helper genérico.)

// Carrega o espaço de UM dono, SEPARANDO abertas (todas; sem limite prático —
// pagina de 1000 em 1000 p/ furar o teto do PostgREST, que corta em 1000 sem
// aviso) das fechadas (concluídas/canceladas: só a 1ª página, 50 mais recentes
// por closed_at). Antes a consulta única cortava em 500 contando as fechadas e
// podia derrubar tarefas ABERTAS da tela sem aviso.
export async function loadPersonalSpace(
  supabase: Client,
  viewerId: string,
  ownerId: string
): Promise<PersonalSpace> {
  // ABERTAS: todas.
  const openRows: TaskRow[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    let q = supabase
      .from("personal_tasks")
      .select(PERSONAL_COLS)
      .eq("status", "aberta")
      .order("due_at", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: false })
      .range(from, from + PAGE - 1);
    q =
      ownerId === viewerId
        ? q.or(`owner_id.eq.${viewerId},created_by.eq.${viewerId}`)
        : q.eq("owner_id", ownerId);
    const { data, error } = await q;
    if (error) return { open: [], done: [], doneHasMore: false, error: error.message };
    const rows = (data as unknown as TaskRow[]) ?? [];
    openRows.push(...rows);
    if (rows.length < PAGE) break;
  }

  // FECHADAS: 50 mais recentes (+1 só p/ saber se há "ver mais").
  let dq = supabase
    .from("personal_tasks")
    .select(PERSONAL_COLS)
    .neq("status", "aberta")
    .order("closed_at", { ascending: false, nullsFirst: false })
    .limit(PERSONAL_DONE_PAGE + 1);
  dq =
    ownerId === viewerId
      ? dq.or(`owner_id.eq.${viewerId},created_by.eq.${viewerId}`)
      : dq.eq("owner_id", ownerId);
  const { data: doneData, error: doneErr } = await dq;
  if (doneErr) return { open: [], done: [], doneHasMore: false, error: doneErr.message };
  const doneAll = (doneData as unknown as TaskRow[]) ?? [];
  const doneHasMore = doneAll.length > PERSONAL_DONE_PAGE;
  const doneRows = doneAll.slice(0, PERSONAL_DONE_PAGE);

  // Uma única hidratação (itens + nomes) para os dois conjuntos.
  const views = await buildPersonalViews(supabase, [...openRows, ...doneRows]);
  return {
    open: views.slice(0, openRows.length),
    done: views.slice(openRows.length),
    doneHasMore,
    error: null,
  };
}

// Próxima página das Concluídas (botão "ver mais"). offset = quantas fechadas
// já foram carregadas. Mesmo escopo/ordem do loadPersonalSpace.
export async function loadPersonalDonePage(
  supabase: Client,
  viewerId: string,
  ownerId: string,
  offset: number
): Promise<{ tasks: PersonalTaskView[]; hasMore: boolean; error: string | null }> {
  let dq = supabase
    .from("personal_tasks")
    .select(PERSONAL_COLS)
    .neq("status", "aberta")
    .order("closed_at", { ascending: false, nullsFirst: false })
    .range(offset, offset + PERSONAL_DONE_PAGE); // offset..offset+50 = 51 linhas
  dq =
    ownerId === viewerId
      ? dq.or(`owner_id.eq.${viewerId},created_by.eq.${viewerId}`)
      : dq.eq("owner_id", ownerId);
  const { data, error } = await dq;
  if (error) return { tasks: [], hasMore: false, error: error.message };
  const all = (data as unknown as TaskRow[]) ?? [];
  const hasMore = all.length > PERSONAL_DONE_PAGE;
  const tasks = await buildPersonalViews(supabase, all.slice(0, PERSONAL_DONE_PAGE));
  return { tasks, hasMore, error: null };
}

// Rows -> views (na mesma ordem): resolve a checklist (uma consulta .in) e os
// nomes de dono/criador (um lote só, via resolvePeople).
async function buildPersonalViews(
  supabase: Client,
  rows: TaskRow[]
): Promise<PersonalTaskView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const { data: items } = await supabase
    .from("personal_task_items")
    .select("id, task_id, position, content, done_at")
    .in("task_id", ids)
    .order("position", { ascending: true });
  const itemRows = (items as ItemRow[]) ?? [];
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
    const creator = r.created_by ? people.get(r.created_by) : undefined;
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      priority: r.priority,
      status: r.status,
      ownerId: r.owner_id,
      ownerName: people.get(r.owner_id)?.name ?? null,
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
      items,
      doneCount: items.filter((i) => i.done).length,
    };
  });
}

// Validação no SERVIDOR dos anexos do formulário: caminho dentro da pasta do
// DONO do item (referência forjada para outra pasta é descartada; a policy do
// storage barraria a leitura de qualquer forma, mas nem gravamos).
export function sanitizePersonalAttachmentInput(
  raw: unknown,
  ownerId: string
): NoteAttachmentMeta[] {
  return parseTaskAttachmentMeta(raw).filter(
    (a) =>
      a.path.startsWith(`${ownerId}/`) &&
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
