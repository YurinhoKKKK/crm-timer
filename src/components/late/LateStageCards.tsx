import Link from "next/link";
import {
  LATE_STAGE_ORDER,
  LATE_STAGE_META,
  type LateCounts,
  type LateScope,
  type LateStage,
} from "@/lib/task-late";

// Os 4 cards clicáveis das etapas de atraso (mesmo estilo dos cards por
// status do Dashboard do admin). Serve o painel do colaborador ("Meus
// atrasos"), o do consultor e a tela do time — muda só o rótulo (escopo),
// o destino e o card ativo.
export default function LateStageCards({
  scope,
  counts,
  hrefFor,
  activeStage,
  compact = false,
}: {
  scope: LateScope;
  counts: LateCounts;
  // Monta o destino do card (preserva filtros/período de cada tela).
  hrefFor: (stage: LateStage) => string;
  activeStage?: LateStage;
  // Versão menor (painéis); a cheia é a das telas dedicadas.
  compact?: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {LATE_STAGE_ORDER.map((stage) => {
        const meta = LATE_STAGE_META[stage];
        const count = counts[stage];
        const active = activeStage === stage;
        return (
          <Link
            key={stage}
            href={hrefFor(stage)}
            aria-current={active ? "page" : undefined}
            className={`group rounded-xl border bg-surface shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${
              compact ? "p-3.5" : "p-5"
            } ${active ? "border-risd/60 ring-1 ring-risd/40" : "border-line"}`}
          >
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  count > 0 ? meta.dot : "bg-fg-subtle"
                }`}
              />
              <p className="text-sm text-fg-muted">
                {scope === "mine" ? meta.mineLabel : meta.teamLabel}
              </p>
            </div>
            <p
              className={`mt-2 font-mono font-semibold tabular-nums ${
                compact ? "text-2xl" : "text-3xl"
              } ${count > 0 ? meta.value : "text-fg"}`}
            >
              {count}
            </p>
            <p className="mt-1 text-xs text-fg-subtle transition group-hover:text-risd">
              {meta.hint} →
            </p>
          </Link>
        );
      })}
    </div>
  );
}
