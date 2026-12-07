"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { fetchMyLatePendingCount } from "@/app/late-actions";

// Faixa FIXA de cobrança do colaborador (0190): enquanto houver prazo
// vencido sem justificativa, aparece no topo de todas as páginas, sem botão
// de fechar. Não bloqueia nada — timer e tarefas seguem funcionando. É
// montada dentro do contêiner sticky do AppShell (fica colada no topo junto
// do cabeçalho). Recarrega a contagem a cada troca de rota (RPC agregada,
// barata); some sozinha quando zera.
export default function LatePendingBanner() {
  const pathname = usePathname();
  const [count, setCount] = useState(0);

  useEffect(() => {
    let active = true;
    fetchMyLatePendingCount().then((n) => {
      if (active) setCount(n);
    });
    return () => {
      active = false;
    };
  }, [pathname]);

  if (count <= 0) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-red-300/60 bg-red-50 px-4 py-2 text-sm dark:border-red-500/30 dark:bg-red-950/60 sm:px-6 lg:px-8">
      <p className="text-red-700 dark:text-red-300">
        <span className="font-semibold">
          {count === 1
            ? "1 prazo vencido sem justificativa."
            : `${count} prazos vencidos sem justificativa.`}
        </span>{" "}
        Justifique para o consultor acompanhar.
      </p>
      <Link
        href="/colaborador/atrasos?etapa=pendentes"
        className="shrink-0 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2"
      >
        Justificar
      </Link>
    </div>
  );
}
