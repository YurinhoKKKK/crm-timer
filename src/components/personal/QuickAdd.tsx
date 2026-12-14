"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  AlarmClock,
  Bell,
  CalendarDays,
  CheckCircle2,
  Plus,
  SlidersHorizontal,
  UserRound,
} from "lucide-react";
import Popover, { PopItem } from "@/components/personal/Popover";
import DateMenu from "@/components/personal/DateMenu";
import { relativeDue } from "@/lib/personal-format";

// Criação rápida: digitou, Enter, nasce (para o dono do espaço, sem data,
// prioridade média) e o campo segue focado para a próxima. Os chips ao lado
// ajustam prazo, lembrete e "para quem" sem abrir formulário; "mais opções"
// cria e abre o painel de detalhes do item recém-criado.

export type QuickCreateInput = {
  kind: "tarefa" | "lembrete";
  title: string;
  ownerId: string;
  dueAtISO: string | null;
  remindAtISO: string | null;
  // Usados pelo "+" das colunas do Kanban (a barra de criação rápida não
  // preenche): prioridade da coluna e nascer "Em andamento".
  priority?: "baixa" | "media" | "alta";
  startInProgress?: boolean;
};

export type QuickAddHandle = { focus: () => void };

type Person = { id: string; name: string };

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

const chipBase =
  "flex h-7 shrink-0 select-none items-center gap-1.5 rounded-full px-2 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd";
const chipOff = `${chipBase} text-fg-subtle hover:bg-surface-2 hover:text-fg`;
const chipOn = `${chipBase} bg-brand-tint text-risd`;

const QuickAdd = forwardRef<
  QuickAddHandle,
  {
    people: Person[];
    viewerId: string;
    // Dono padrão do item: o dono do ESPAÇO exibido (no próprio espaço, eu).
    defaultOwnerId: string;
    onCreate: (input: QuickCreateInput, openDetail: boolean) => void;
  }
>(function QuickAdd({ people, viewerId, defaultOwnerId, onCreate }, ref) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<"tarefa" | "lembrete">("tarefa");
  const [title, setTitle] = useState("");
  const [ownerId, setOwnerId] = useState(defaultOwnerId);
  const [dueISO, setDueISO] = useState<string | null>(null);
  const [remindISO, setRemindISO] = useState<string | null>(null);
  const [menu, setMenu] = useState<null | "prazo" | "lembrete" | "pessoa">(null);
  const [personQuery, setPersonQuery] = useState("");
  const [hint, setHint] = useState<string | null>(null);

  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }));

  // Trocou o espaço exibido (admin "vendo como"): o "para quem" volta ao dono
  // do NOVO espaço, que é o padrão da criação.
  useEffect(() => {
    setOwnerId(defaultOwnerId);
  }, [defaultOwnerId]);

  // Fechou qualquer menu (escolheu ou desistiu): o foco volta ao campo, para o
  // Enter seguir criando sem precisar clicar de novo.
  function closeMenus() {
    setMenu(null);
    inputRef.current?.focus();
  }

  const owner = people.find((p) => p.id === ownerId);
  const ownerIsDefault = ownerId === defaultOwnerId;
  const now = Date.now();

  function reset() {
    setTitle("");
    setDueISO(null);
    setRemindISO(null);
    setOwnerId(defaultOwnerId);
    setHint(null);
  }

  function submit(openDetail: boolean) {
    const t = title.trim();
    if (!t) {
      setHint("Escreva um título para criar.");
      inputRef.current?.focus();
      return;
    }
    if (kind === "lembrete" && !remindISO) {
      setHint("Escolha a data e a hora do lembrete.");
      setMenu("lembrete");
      return;
    }
    onCreate(
      {
        kind,
        title: t,
        ownerId,
        dueAtISO: kind === "tarefa" ? dueISO : null,
        remindAtISO: remindISO,
      },
      openDetail
    );
    reset();
    inputRef.current?.focus();
  }

  const filteredPeople = personQuery.trim()
    ? people.filter((p) =>
        p.name.toLowerCase().includes(personQuery.trim().toLowerCase())
      )
    : people;

  return (
    <div>
      <div className="flex items-center gap-1 rounded-xl border border-line bg-surface px-3 py-1.5 shadow-sm transition focus-within:border-risd focus-within:ring-2 focus-within:ring-risd/25">
        <Plus size={18} className="shrink-0 text-risd" aria-hidden />
        <input
          ref={inputRef}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (hint) setHint(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit(false);
            } else if (e.key === "Escape") {
              // Primeiro Esc sai do campo (o texto fica para continuar
              // depois); com o foco fora, o próximo Esc fecha o painel.
              e.preventDefault();
              (e.target as HTMLInputElement).blur();
            }
          }}
          placeholder={kind === "lembrete" ? "Do que lembrar?" : "Adicionar tarefa"}
          aria-label={kind === "lembrete" ? "Novo lembrete" : "Nova tarefa"}
          className="h-9 min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
        />

        <div className="flex shrink-0 items-center gap-0.5">
          {kind === "tarefa" && (
            <div className="relative">
              <button
                type="button"
                className={dueISO ? chipOn : chipOff}
                aria-label="Definir prazo"
                title="Definir prazo"
                onClick={() => setMenu(menu === "prazo" ? null : "prazo")}
              >
                <CalendarDays size={14} aria-hidden />
                {dueISO && <span>{relativeDue(dueISO, now).label}</span>}
              </button>
              <DateMenu
                open={menu === "prazo"}
                onClose={closeMenus}
                kind="prazo"
                valueISO={dueISO}
                onPick={setDueISO}
                align="right"
              />
            </div>
          )}

          <div className="relative">
            <button
              type="button"
              className={remindISO ? chipOn : chipOff}
              aria-label={
                kind === "lembrete" ? "Horário do lembrete" : "Definir lembrete"
              }
              title={kind === "lembrete" ? "Horário do lembrete" : "Definir lembrete"}
              onClick={() => setMenu(menu === "lembrete" ? null : "lembrete")}
            >
              <Bell size={14} aria-hidden />
              {remindISO ? (
                <span>{relativeDue(remindISO, now).label}</span>
              ) : (
                kind === "lembrete" && <span>Horário</span>
              )}
            </button>
            <DateMenu
              open={menu === "lembrete"}
              onClose={closeMenus}
              kind="lembrete"
              valueISO={remindISO}
              onPick={(iso) => {
                setRemindISO(iso);
                if (iso) setHint(null);
              }}
              clearable={kind === "tarefa"}
              align="right"
            />
          </div>

          <div className="relative">
            <button
              type="button"
              className={ownerIsDefault ? chipOff : chipOn}
              aria-label="Escolher para quem"
              title="Escolher para quem"
              onClick={() => {
                setPersonQuery("");
                setMenu(menu === "pessoa" ? null : "pessoa");
              }}
            >
              <UserRound size={14} aria-hidden />
              {!ownerIsDefault && owner && <span>{firstName(owner.name)}</span>}
            </button>
            <Popover
              open={menu === "pessoa"}
              onClose={closeMenus}
              align="right"
              width="w-64"
            >
              <input
                value={personQuery}
                onChange={(e) => setPersonQuery(e.target.value)}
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
                      setOwnerId(p.id);
                      closeMenus();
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
                {filteredPeople.length === 0 && (
                  <p className="px-2.5 py-2 text-sm text-fg-subtle">
                    Ninguém com esse nome.
                  </p>
                )}
              </div>
            </Popover>
          </div>

          <span className="mx-1 h-5 w-px bg-line" aria-hidden />

          <div
            className="flex items-center rounded-full bg-surface-2 p-0.5"
            role="group"
            aria-label="Tipo do item"
          >
            <button
              type="button"
              aria-pressed={kind === "tarefa"}
              aria-label="Criar tarefa"
              title="Tarefa"
              className={`rounded-full p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                kind === "tarefa"
                  ? "bg-surface text-risd shadow-sm"
                  : "text-fg-subtle hover:text-fg"
              }`}
              onClick={() => setKind("tarefa")}
            >
              <CheckCircle2 size={14} aria-hidden />
            </button>
            <button
              type="button"
              aria-pressed={kind === "lembrete"}
              aria-label="Criar lembrete"
              title="Lembrete"
              className={`rounded-full p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
                kind === "lembrete"
                  ? "bg-surface text-risd shadow-sm"
                  : "text-fg-subtle hover:text-fg"
              }`}
              onClick={() => setKind("lembrete")}
            >
              <AlarmClock size={14} aria-hidden />
            </button>
          </div>

          <button
            type="button"
            className="ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fg-subtle transition hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            aria-label="Criar com mais opções"
            title="Mais opções: cria e abre os detalhes"
            onClick={() => submit(true)}
          >
            <SlidersHorizontal size={14} aria-hidden />
          </button>
        </div>
      </div>

      <div className="mt-1 flex min-h-[18px] items-center justify-between px-1">
        <p className="text-xs text-red-600 dark:text-red-400" role="alert">
          {hint ?? ""}
        </p>
        <p className="hidden text-[11px] text-fg-subtle sm:block">
          Enter cria na hora
        </p>
      </div>
    </div>
  );
});

export default QuickAdd;
