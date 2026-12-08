import Link from "next/link";
import {
  LATE_STAGE_ORDER,
  LATE_STAGE_META,
  type LateCounts,
  type LateScope,
  type LateStage,
} from "@/lib/task-late";

// Os 5 cards clicáveis das etapas de atraso (mesmo estilo dos cards por
// status do Dashboard do admin). Serve o painel do colaborador ("Meus
// atrasos"), o do consultor e a tela do time — muda só o rótulo (escopo),
// o destino e o card ativo.
//
// Alinhamento: o TÍTULO tem altura fixa de duas linhas (line-clamp-2 +
// min-h) para que os NÚMEROS fiquem na mesma linha de base em todos os
// cards, com a mesma fonte (font-mono tabular-nums, um único tamanho).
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
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      {LATE_STAGE_ORDER.map((stage) => {
        const meta = LATE_STAGE_META[stage];
        const count = counts[stage];
        const active = activeStage === stage;
        return (
          <Link
            key={stage}
            href={hrefFor(stage)}
            aria-current={active ? "page" : undefined}
            className={`group flex flex-col rounded-xl border bg-surface shadow-card transition hover:-translate-y-0.5 hover:border-risd/40 hover:shadow-pop focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${
              compact ? "p-3.5" : "p-5"
            } ${active ? "border-risd/60 ring-1 ring-risd/40" : "border-line"}`}
          >
            {/* Título: sempre DUAS linhas de altura (quebre ou não). */}
            <div className="flex min-h-[2.5rem] items-start gap-2">
              <span
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                  count > 0 ? meta.dot : "bg-fg-subtle"
                }`}
              />
              <p className="line-clamp-2 text-sm leading-5 text-fg-muted">
                {scope === "mine" ? meta.mineLabel : meta.teamLabel}
              </p>
            </div>
            <p
              className={`mt-2 font-mono text-3xl font-semibold leading-none tabular-nums ${
                count > 0 ? meta.value : "text-fg"
              }`}
            >
              {count}
            </p>
            <p className="mt-2 text-xs text-fg-subtle transition group-hover:text-risd">
              {meta.hint} →
            </p>
          </Link>
        );
      })}
    </div>
  );
}
