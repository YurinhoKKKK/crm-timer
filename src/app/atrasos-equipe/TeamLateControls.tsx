"use client";

import { useCallback, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FilterBar } from "@/components/ListControls";
import { ComboFilter, type ComboOption } from "@/components/Combobox";

// Filtros da tela "Atrasos do time": colaborador e empresa viram parâmetros
// de URL (reload/voltar preservam; a lista é renderizada no servidor).
export default function TeamLateControls({
  collaborators,
  companies,
}: {
  collaborators: ComboOption[];
  companies: ComboOption[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();

  const push = useCallback(
    (key: "colab" | "empresa", value: string) => {
      const params = new URLSearchParams(searchParams.toString());
      if (value) params.set(key, value);
      else params.delete(key);
      const qs = params.toString();
      startTransition(() => {
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      });
    },
    [router, pathname, searchParams]
  );

  return (
    <FilterBar>
      <ComboFilter
        value={searchParams.get("colab") ?? ""}
        onChange={(v) => push("colab", v)}
        allLabel="Todos os colaboradores"
        ariaLabel="Filtrar por colaborador"
        searchPlaceholder="Buscar colaborador…"
        options={collaborators}
      />
      <ComboFilter
        value={searchParams.get("empresa") ?? ""}
        onChange={(v) => push("empresa", v)}
        allLabel="Todas as empresas"
        ariaLabel="Filtrar por empresa"
        searchPlaceholder="Buscar empresa…"
        options={companies}
      />
    </FilterBar>
  );
}
