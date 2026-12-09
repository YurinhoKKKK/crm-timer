"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

// Abas do Meu trabalho (0194): "Empresas" (a grade de sempre, intacta) e
// "Pessoal" (tarefas livres, lembretes e checklists). A escolha fica gravada
// em localStorage (padrão crm:colaborador:*) e a URL carrega ?aba= para o sino
// e links diretos funcionarem. Os DOIS conteúdos são renderizados no servidor;
// aqui só alternamos a visibilidade (a grade não recarrega ao trocar de aba).

const STORAGE_KEY = "crm:colaborador:aba";

export type WorkTab = "empresas" | "pessoal";

export default function WorkTabs({
  initialTab,
  urlHasSignal,
  empresas,
  pessoal,
}: {
  initialTab: WorkTab;
  // true quando a URL já aponta a aba (?aba= / ?item= / ?pessoa=): a memória
  // local não deve atropelar um link direto.
  urlHasSignal: boolean;
  empresas: ReactNode;
  pessoal: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startNav] = useTransition();
  const [tab, setTab] = useState<WorkTab>(initialTab);

  // Sem sinal na URL: a última escolha da pessoa vale (só no cliente).
  useEffect(() => {
    if (urlHasSignal) return;
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === "pessoal" || saved === "empresas") setTab(saved);
    } catch {
      /* sem localStorage, fica a aba padrão */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function go(next: WorkTab) {
    setTab(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* sem localStorage, segue sem memória */
    }
    const params = new URLSearchParams(searchParams.toString());
    if (next === "empresas") {
      params.delete("aba");
      params.delete("pessoa");
      params.delete("item");
    } else {
      params.set("aba", "pessoal");
    }
    const qs = params.toString();
    startNav(() => {
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    });
  }

  return (
    <div>
      <div
        role="tablist"
        aria-label="Seções do Meu trabalho"
        className="mb-5 inline-flex rounded-lg border border-line bg-surface p-0.5"
      >
        <TabButton active={tab === "empresas"} onClick={() => go("empresas")}>
          Empresas
        </TabButton>
        <TabButton active={tab === "pessoal"} onClick={() => go("pessoal")}>
          Pessoal
        </TabButton>
      </div>
      <div hidden={tab !== "empresas"}>{empresas}</div>
      <div hidden={tab !== "pessoal"}>{pessoal}</div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`rounded-md px-4 py-1.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd ${
        active ? "bg-brand-tint text-risd" : "text-fg-muted hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}
