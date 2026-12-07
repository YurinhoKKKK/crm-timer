import Person from "@/components/Person";
import type { TaskJustificationView } from "@/lib/task-late";

// "Justificativas de atraso" (0190): uma linha por prazo vencido justificado
// — prazo, motivo, quem, quando, e se foi vista (e por quem). Interno, nunca
// no portal do cliente. Mesmo desenho do Histórico de prazos (0186).

function fmt(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function TaskLateJustifications({
  items,
  className = "",
}: {
  items: TaskJustificationView[];
  className?: string;
}) {
  if (items.length === 0) return null;
  return (
    <div className={className}>
      <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
        Justificativas de atraso
      </p>
      <ul className="mt-2 space-y-2">
        {items.map((j) => (
          <li
            key={j.id}
            className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
          >
            <div className="flex flex-wrap items-center gap-1.5 text-fg">
              <span className="text-fg-subtle">Prazo vencido:</span>
              <span className="font-medium">{fmt(j.missedDueAtISO)}</span>
              {j.context === "ao_finalizar" && (
                <span className="ml-1 rounded-full border border-line bg-surface px-1.5 py-0.5 text-xs text-fg-subtle">
                  Ao finalizar
                </span>
              )}
            </div>
            <p className="mt-1 whitespace-pre-wrap text-fg-muted">{j.reason}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-fg-subtle">
              <Person name={j.byName} avatarUrl={j.byAvatarUrl} size={16} />
              <span>em {fmt(j.atISO)}</span>
            </div>
            <p className="mt-1 text-xs">
              {j.seenAtISO ? (
                <span className="text-emerald-700 dark:text-emerald-300">
                  Vista por {j.seenByName ?? "consultor"} em {fmt(j.seenAtISO)}
                </span>
              ) : (
                <span className="text-amber-700 dark:text-amber-300">
                  Ainda não vista
                </span>
              )}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
