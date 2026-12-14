import type { PersonalPriority, PersonalTaskView } from "@/lib/personal";
import type { NoteAttachmentMeta } from "@/lib/notes";

// Helpers PUROS da tela do espaço pessoal (lista + painel). Sem dependência de
// servidor: rodam no cliente (linhas, QuickAdd, painel) e no demo. Datas sempre
// interpretadas no fuso de Brasília para rotular (Hoje, Amanhã, Seg 14/12).

export const PERSONAL_TZ = "America/Sao_Paulo";

// Linha da lista: a view do banco + campos que chegam na fase do banco (ordem
// manual 0198) ou são derivados na carga (anexos, avatar do criador). Opcionais
// para o demo e a transição não quebrarem.
export type RowTask = PersonalTaskView & {
  sortOrder?: number;
  attachmentCount?: number;
  creatorAvatarUrl?: string | null;
};

// Edição no lugar (painel): cada campo salvo ao sair vira um patch parcial; o
// contêiner monta a gravação completa (personal_task_update) por cima do
// estado atual.
export type PersonalPatch = Partial<{
  title: string;
  dueAtISO: string | null;
  remindAtISO: string | null;
  priority: PersonalPriority;
  companyId: string | null;
  // Troca de responsável (SÓ subtarefa; o banco recusa em tarefa raiz).
  ownerId: string;
  description: { html: string; attachments: NoteAttachmentMeta[] };
  // Só a lista de anexos mudou (seção Anexos do painel); a descrição fica.
  attachments: NoteAttachmentMeta[];
}>;

export type SectionKey =
  | "atrasadas"
  | "hoje"
  | "proximas"
  | "semdata"
  | "lembretes"
  | "concluidas";

export const SECTION_TITLE: Record<SectionKey, string> = {
  atrasadas: "Atrasadas",
  hoje: "Hoje",
  proximas: "Próximas",
  semdata: "Sem data",
  lembretes: "Lembretes",
  concluidas: "Concluídas",
};

// Seções que aceitam SOLTAR uma tarefa vinda de outra seção (muda o prazo).
// Atrasadas e Concluídas nunca; Próximas exigiria uma data ambígua; Lembretes
// é outro tipo de item.
export const DROPPABLE_SECTIONS: SectionKey[] = ["hoje", "semdata"];

export function dayKeyBRT(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: PERSONAL_TZ });
}

// Ordem manual (0198): sort_order crescente; empate desempata por criação
// (mais nova primeiro). Determinística sempre. Compartilhada com o Kanban.
export function compareManualOrder(a: RowTask, b: RowTask): number {
  const sa = a.sortOrder ?? 0;
  const sb = b.sortOrder ?? 0;
  if (sa !== sb) return sa - sb;
  return b.createdAtISO.localeCompare(a.createdAtISO);
}

// Em qual seção de prazo uma tarefa viva cai (lista e colunas do Kanban usam
// o MESMO balde, para as contagens baterem entre as visões).
export function sectionOfTask(
  t: RowTask,
  nowMs: number
): Exclude<SectionKey, "concluidas"> {
  if (t.kind === "lembrete") return "lembretes";
  if (!t.dueAtISO) return "semdata";
  const ms = new Date(t.dueAtISO).getTime();
  if (ms < nowMs) return "atrasadas";
  if (dayKeyBRT(new Date(t.dueAtISO)) === dayKeyBRT(new Date(nowMs)))
    return "hoje";
  return "proximas";
}

export function groupSections(
  open: RowTask[],
  nowMs: number
): Record<Exclude<SectionKey, "concluidas">, RowTask[]> {
  const out: Record<Exclude<SectionKey, "concluidas">, RowTask[]> = {
    atrasadas: [],
    hoje: [],
    proximas: [],
    semdata: [],
    lembretes: [],
  };
  for (const t of open) out[sectionOfTask(t, nowMs)].push(t);
  for (const key of Object.keys(out) as (keyof typeof out)[]) {
    out[key].sort(compareManualOrder);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Datas relativas: "Hoje 17h", "Amanhã 9h", "Seg 14/12", "Ontem 18h".
// ---------------------------------------------------------------------------
function hourLabel(d: Date): string {
  const h = Number(
    d.toLocaleString("en-US", { timeZone: PERSONAL_TZ, hour: "2-digit", hour12: false })
  );
  const m = Number(d.toLocaleString("en-US", { timeZone: PERSONAL_TZ, minute: "numeric" }));
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, "0")}`;
}

function weekdayShort(d: Date): string {
  const w = d.toLocaleDateString("pt-BR", { timeZone: PERSONAL_TZ, weekday: "short" });
  const clean = w.replace(".", "");
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function dayMonth(d: Date): string {
  return d.toLocaleDateString("pt-BR", { timeZone: PERSONAL_TZ, day: "2-digit", month: "2-digit" });
}

// Diferença em DIAS de calendário BRT entre iso e agora (0 = hoje, 1 = amanhã).
function calendarDayDiff(iso: string, nowMs: number): number {
  const a = dayKeyBRT(new Date(iso));
  const b = dayKeyBRT(new Date(nowMs));
  // Chaves AAAA-MM-DD: Date.UTC da chave dá o dia em régua fixa.
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86400000);
}

export type DueLabel = { label: string; overdue: boolean };

export function relativeDue(iso: string, nowMs: number): DueLabel {
  const d = new Date(iso);
  const overdue = d.getTime() < nowMs;
  const diff = calendarDayDiff(iso, nowMs);
  const hora = hourLabel(d);
  if (diff === 0) return { label: `Hoje ${hora}`, overdue };
  if (diff === 1) return { label: `Amanhã ${hora}`, overdue };
  if (diff === -1) return { label: `Ontem ${hora}`, overdue };
  if (diff > 1 && diff < 7)
    return { label: `${weekdayShort(d)} ${dayMonth(d)}`, overdue };
  const sameYear =
    d.toLocaleDateString("en-CA", { timeZone: PERSONAL_TZ }).slice(0, 4) ===
    new Date(nowMs).toLocaleDateString("en-CA", { timeZone: PERSONAL_TZ }).slice(0, 4);
  return {
    label: sameYear
      ? `${weekdayShort(d)} ${dayMonth(d)}`
      : d.toLocaleDateString("pt-BR", { timeZone: PERSONAL_TZ, day: "2-digit", month: "2-digit", year: "2-digit" }),
    overdue,
  };
}

// Carimbo curto para rodapés apertados: "09/12, 16:05".
export function shortDateTimeBRT(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("pt-BR", {
    timeZone: PERSONAL_TZ,
    day: "2-digit",
    month: "2-digit",
  });
  const time = d.toLocaleTimeString("pt-BR", {
    timeZone: PERSONAL_TZ,
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${date}, ${time}`;
}

export function fullDateTimeBRT(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: PERSONAL_TZ,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ---------------------------------------------------------------------------
// Valor do DateTimeField (relógio LOCAL "AAAA-MM-DDTHH:mm") <-> ISO UTC.
// ---------------------------------------------------------------------------
export function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function isoToLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Presets dos seletores rápidos (relógio LOCAL do navegador, que é o relógio
// da pessoa): devolvem ISO UTC pronto para gravar. Calculados NA HORA de abrir
// o menu: um atalho cujo horário já passou hoje vira "Daqui a 1 hora", para
// nunca criar prazo ou lembrete no passado pelo atalho.
export type DatePreset = { label: string; iso: string };

function atLocal(nowMs: number, daysAhead: number, hour: number): string {
  const d = new Date(nowMs);
  d.setDate(d.getDate() + daysAhead);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

function inOneHour(nowMs: number): string {
  return new Date(nowMs + 3600000).toISOString();
}

// Exportada: o Kanban usa no soltar em "Próximas" e no "+" da coluna.
export function nextMonday9(nowMs: number): string {
  const d = new Date(nowMs);
  const ahead = (8 - d.getDay()) % 7 || 7; // segunda SEGUINTE (hoje segunda = +7)
  d.setDate(d.getDate() + ahead);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

export function duePresets(nowMs: number): DatePreset[] {
  const today18 = atLocal(nowMs, 0, 18);
  return [
    new Date(today18).getTime() > nowMs
      ? { label: "Hoje 18h", iso: today18 }
      : { label: "Daqui a 1 hora", iso: inOneHour(nowMs) },
    { label: "Amanhã 9h", iso: atLocal(nowMs, 1, 9) },
    { label: "Próxima segunda 9h", iso: nextMonday9(nowMs) },
  ];
}

export function remindPresets(nowMs: number): DatePreset[] {
  const today15 = atLocal(nowMs, 0, 15);
  return [
    new Date(today15).getTime() > nowMs
      ? { label: "Hoje à tarde (15h)", iso: today15 }
      : { label: "Daqui a 1 hora", iso: inOneHour(nowMs) },
    { label: "Amanhã cedo (9h)", iso: atLocal(nowMs, 1, 9) },
  ];
}

// Soltar na seção Hoje: prazo vira hoje às 18h (se 18h já passou, daqui a uma
// hora, para não nascer atrasada).
export function dropToTodayIso(nowMs: number): string {
  const d = new Date(nowMs);
  const atSix = new Date(nowMs);
  atSix.setHours(18, 0, 0, 0);
  if (atSix.getTime() <= nowMs) {
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1);
    return d.toISOString();
  }
  return atSix.toISOString();
}

// ---------------------------------------------------------------------------
// Prioridade: filete de cor na lateral da linha (sem etiqueta com texto).
// ---------------------------------------------------------------------------
export const PRIORITY_STRIPE: Record<PersonalPriority, string> = {
  alta: "bg-red-500",
  media: "bg-amber-400/70",
  baixa: "bg-transparent",
};

export const PRIORITY_LABEL: Record<PersonalPriority, string> = {
  alta: "Prioridade alta",
  media: "Prioridade média",
  baixa: "Prioridade baixa",
};

// Bolinha de prioridade (célula da tabela, coluna do Kanban).
export const PRIORITY_DOT: Record<PersonalPriority, string> = {
  alta: "bg-red-500",
  media: "bg-amber-400",
  baixa: "bg-line-strong",
};

// ---------------------------------------------------------------------------
// Status (0200): "Em andamento" aparece como CHIP na linha/tabela; a seção
// continua sendo pelo prazo. Vivo = aberta|em_andamento.
// ---------------------------------------------------------------------------
export function isLive(status: RowTask["status"]): boolean {
  return status === "aberta" || status === "em_andamento";
}

export const EM_ANDAMENTO_CHIP =
  "rounded-full border border-sky-500/50 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300";

// Permissões de UMA tarefa na tela (célula da tabela, cartão do Kanban).
// mother: a mãe quando subtarefa (dono/criador dela mandam na árvore toda).
export function taskAbilities(
  task: RowTask,
  mother: RowTask | undefined,
  viewerId: string,
  viewerIsAdmin: boolean
): { live: boolean; canEdit: boolean; canConclude: boolean; canReopen: boolean } {
  const live = isLive(task.status);
  const treeMgr =
    !!mother && (mother.ownerId === viewerId || mother.creatorId === viewerId);
  const isOwner = task.ownerId === viewerId;
  const isCreator = task.creatorId === viewerId;
  return {
    live,
    canEdit: live && (isOwner || isCreator || viewerIsAdmin || treeMgr),
    canConclude: live && (isOwner || viewerIsAdmin || treeMgr),
    canReopen:
      viewerIsAdmin ||
      (!!task.parentId && treeMgr) ||
      (task.status === "concluida" && isOwner) ||
      (task.status === "cancelada" && isCreator),
  };
}

// Subtarefas contadas no chip "2/5 subtarefas": canceladas ficam de fora.
export function subProgress(subs: RowTask[]): { done: number; total: number } {
  const counted = subs.filter((s) => s.status !== "cancelada");
  return {
    done: counted.filter((s) => s.status === "concluida").length,
    total: counted.length,
  };
}
