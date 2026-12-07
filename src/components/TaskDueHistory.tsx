import Person from "@/components/Person";
import type { DueChangeView } from "@/lib/task-due";

// "Histórico de prazos" (migration 0186): prazo atual em destaque + cada mudança
// (anterior para novo, quem, quando, motivo). Interno, nunca no portal.

function fmt(iso: string | null): string {
  if (!iso) return "sem prazo";
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const SOURCE_LABEL: Record<DueChangeView["source"], string> = {
  usuario: "Reagendamento",
  regra: "Mudança de regra",
  legado: "Registro anterior",
};

export default function TaskDueHistory({
  currentDueAtISO,
  changes,
  className = "",
}: {
  currentDueAtISO: string | null;
  changes: DueChangeView[];
  className?: string;
}) {
  return (
    <div className={className}>
      <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
        Histórico de prazos
      </p>
      <p className="mt-1 text-sm text-fg">
        Prazo atual:{" "}
        <span className="font-semibold text-risd">{fmt(currentDueAtISO)}</span>
      </p>

      {changes.length === 0 ? (
        <p className="mt-2 text-sm text-fg-subtle">
          Sem alterações de prazo registradas.
        </p>
      ) : (
        <ul className="mt-2 space-y-2">
          {changes.map((c) => (
            <li
              key={c.id}
              className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
            >
              <div className="flex flex-wrap items-center gap-1.5 text-fg">
                <span className="text-fg-muted">{fmt(c.oldDueAtISO)}</span>
                <span className="text-fg-subtle">para</span>
                <span className="font-medium">{fmt(c.newDueAtISO)}</span>
                <span className="ml-1 rounded-full border border-line bg-surface px-1.5 py-0.5 text-xs text-fg-subtle">
                  {SOURCE_LABEL[c.source]}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-fg-subtle">
                <Person
                  name={c.changedByName}
                  avatarUrl={c.changedByAvatarUrl}
                  size={16}
                  className="text-fg-muted"
                />
                <span>em {fmt(c.changedAtISO)}</span>
              </div>
              <p className="mt-1 whitespace-pre-wrap text-fg-muted">{c.reason}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
