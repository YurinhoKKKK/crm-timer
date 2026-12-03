"use client";

import { useMemo, useState } from "react";
import Avatar from "@/components/Avatar";
import { SearchBox, norm } from "@/components/ListControls";
import { personColor } from "@/lib/meeting-colors";
import { shortPersonNameMap } from "@/lib/person-name";
import type { DirectoryUser } from "@/lib/meetings";

// Idade da agenda importada de cada pessoa (B15/0174): "há X" sob o nome quando
// a pessoa está LIGADA na grade — deixa claro quão fresca é a comparação.
export type PersonSyncInfo = {
  googleConnected: boolean;
  lastSyncedAt: string | null;
};

function syncAgeLabel(info: PersonSyncInfo | undefined): string | null {
  if (!info) return null;
  if (!info.googleConnected) return "sem Google";
  if (!info.lastSyncedAt) return "agenda nunca sincronizada";
  const mins = Math.floor((Date.now() - new Date(info.lastSyncedAt).getTime()) / 60000);
  if (mins < 1) return "agenda agora mesmo";
  if (mins < 60) return `agenda há ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `agenda há ${hours} h`;
  return `agenda há ${Math.floor(hours / 24)} dias`;
}

// Painel "Agendas" (como o "Minhas agendas" do Google): liga/desliga a agenda de
// cada pessoa na grade. Ao abrir, vem marcado SÓ o próprio usuário — o resto o
// usuário liga para comparar. Cada pessoa tem a sua cor consistente.
export default function PeopleSidebar({
  people,
  selected,
  currentUserId,
  syncInfo,
  onToggle,
  onOnlyMe,
  onCollapse,
}: {
  people: DirectoryUser[];
  selected: Set<string>;
  currentUserId: string;
  // userId -> idade da agenda importada (B15). Ausente = não carregou ainda.
  syncInfo?: Map<string, PersonSyncInfo>;
  onToggle: (id: string) => void;
  onOnlyMe: () => void;
  // Recolhe o painel (desktop). No mobile a gaveta fecha pela barra.
  onCollapse: () => void;
}) {
  const [query, setQuery] = useState("");
  const q = norm(query.trim());

  // Nome curto por pessoa (primeiro + último, desempatado na lista); o painel é
  // estreito e o nome completo fica no title. A BUSCA segue pelo nome completo.
  const shortNames = useMemo(() => shortPersonNameMap(people), [people]);

  // "Eu" sempre no topo; o resto em ordem alfabética (já vem assim do diretório).
  const ordered = [...people].sort((a, b) => {
    if (a.id === currentUserId) return -1;
    if (b.id === currentUserId) return 1;
    return 0;
  });
  const filtered = q ? ordered.filter((u) => norm(u.name).includes(q)) : ordered;

  const onlyMe = selected.size === 1 && selected.has(currentUserId);

  return (
    <aside className="flex w-full flex-col rounded-2xl border border-line bg-surface p-4 shadow-card lg:h-full lg:min-h-0 lg:w-52">
      <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">Agendas</h3>
        <div className="flex items-center gap-2">
          {!onlyMe && (
            <button
              type="button"
              onClick={onOnlyMe}
              className="text-xs font-medium text-risd transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
            >
              Só eu
            </button>
          )}
          <button
            type="button"
            onClick={onCollapse}
            aria-label="Recolher agendas"
            title="Recolher"
            className="hidden rounded-md p-1 text-fg-subtle transition hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd lg:inline-flex"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
        </div>
      </div>

      {people.length > 6 && (
        <div className="mb-2 shrink-0">
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder="Buscar pessoa…"
            wrapperClassName="relative w-full"
          />
        </div>
      )}

      <ul className="-mr-1 max-h-[60vh] space-y-0.5 overflow-y-auto pr-1 lg:max-h-none lg:min-h-0 lg:flex-1">
        {filtered.length === 0 ? (
          <li className="py-2 text-center text-xs text-fg-subtle">
            Ninguém corresponde à busca.
          </li>
        ) : (
          filtered.map((u) => {
            const on = selected.has(u.id);
            const color = personColor(u.id);
            // Idade da agenda: só para pessoas LIGADAS (o dado importa quando a
            // agenda dela está na grade) e que não são o próprio usuário (a dele
            // tem o "sincronizado há X" na barra).
            const age =
              on && u.id !== currentUserId
                ? syncAgeLabel(syncInfo?.get(u.id))
                : null;
            return (
              <li key={u.id}>
                <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-1.5 py-1.5 transition hover:bg-surface-2">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onToggle(u.id)}
                    style={{ accentColor: color }}
                    className="h-4 w-4 shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
                  />
                  <Avatar name={u.name} url={u.avatarUrl} size={24} />
                  <span
                    title={u.name}
                    className="min-w-0 flex-1 truncate text-sm text-fg"
                  >
                    {shortNames.get(u.id) ?? u.name}
                    {u.id === currentUserId && (
                      <span className="text-fg-subtle"> (você)</span>
                    )}
                    {age && (
                      <span className="block truncate text-[10px] leading-tight text-fg-subtle">
                        {age}
                      </span>
                    )}
                  </span>
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: color, opacity: on ? 1 : 0.25 }}
                    aria-hidden="true"
                  />
                </label>
              </li>
            );
          })
        )}
      </ul>
    </aside>
  );
}
