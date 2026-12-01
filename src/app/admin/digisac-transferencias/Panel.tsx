"use client";

import { useState, useTransition } from "react";
import {
  setDigisacAutoFlags,
  addDigisacAutoCompany,
  removeDigisacAutoCompany,
} from "./actions";

// Painel da transferência automática Digisac: chaves, empresas habilitadas e as
// últimas transferências com o resultado. Tela simples, admin apenas.

type CompanyOpt = { id: string; name: string };
export type TransferRow = {
  ticket_id: string;
  company_name: string | null;
  collaborator_name: string | null;
  created_at: string;
  transferred_at: string | null;
  deadline_at: string | null;
  resolved_at: string | null;
  outcome: string;
  reason: string | null;
  erro: string | null;
};

const TZ = "America/Sao_Paulo";
function fmtBRT(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

const OUTCOME_LABEL: Record<string, string> = {
  transferido: "Aguardando resposta",
  respondido: "Respondido",
  devolvido: "Devolvido à fila",
  ignorado: "Ação humana",
  erro: "Erro",
};
const OUTCOME_CLASS: Record<string, string> = {
  transferido: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  respondido: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  devolvido: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  ignorado: "bg-zinc-100 text-zinc-600 dark:bg-zinc-500/15 dark:text-zinc-300",
  erro: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300",
};
const REASON_LABEL: Record<string, string> = {
  fechado: "chamado fechado",
  mensagem_equipe: "a equipe respondeu",
  atendente_trocado: "outra pessoa assumiu",
  ja_atribuido: "já estava com alguém",
  ja_fechado: "já estava fechado",
  prazo_30min_util: "30 min úteis sem resposta",
  sem_colaborador_unico: "empresa sem colaborador único",
  colaborador_sem_digisac: "colaborador sem vínculo no Digisac",
  colaborador_sem_departamento: "colaborador sem departamento",
  consulta_falhou: "releitura do chamado falhou",
  transferencia_falhou: "transferência falhou",
  devolucao_falhou: "devolução falhou",
  transferencia_incompleta: "transferência não confirmada",
  chamado_divergente: "chamado divergente",
  sem_departamento_origem: "sem departamento de origem",
};

function Toggle(props: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <div>
        <p className="text-sm font-medium text-fg">{props.label}</p>
        <p className="mt-0.5 text-xs text-fg-subtle">{props.hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={props.value}
        disabled={props.disabled}
        onClick={() => props.onChange(!props.value)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${
          props.value ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-600"
        }`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${
            props.value ? "left-[22px]" : "left-0.5"
          }`}
        />
      </button>
    </div>
  );
}

export default function Panel(props: {
  config: { enabled: boolean; probe: boolean };
  enabled: CompanyOpt[];
  options: CompanyOpt[];
  transfers: TransferRow[];
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");

  const run = (fn: () => Promise<{ error: string | null }>) => {
    setError(null);
    startTransition(async () => {
      const res = await fn();
      if (res.error) setError(res.error);
    });
  };

  const enabledIds = new Set(props.enabled.map((c) => c.id));
  const addable = props.options.filter((o) => !enabledIds.has(o.id));

  return (
    <div className="space-y-6">
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          {error}
        </p>
      )}

      {/* Chaves */}
      <section className="rounded-xl border border-line bg-surface shadow-card">
        <header className="border-b border-line px-4 py-3">
          <h3 className="text-sm font-semibold text-fg">Chaves</h3>
        </header>
        <div className="divide-y divide-line">
          <Toggle
            label="Transferência automática"
            hint="Chave geral. Desligada, nenhum aviso é processado e a varredura de prazo não age."
            value={props.config.enabled}
            disabled={pending}
            onChange={(v) => run(() => setDigisacAutoFlags({ enabled: v }))}
          />
          <Toggle
            label="Sondagem do webhook"
            hint="Grava o formato dos avisos em digisac_webhook_probe (só ids e flags). Use apenas para diagnóstico."
            value={props.config.probe}
            disabled={pending}
            onChange={(v) => run(() => setDigisacAutoFlags({ probe: v }))}
          />
        </div>
      </section>

      {/* Empresas habilitadas */}
      <section className="rounded-xl border border-line bg-surface shadow-card">
        <header className="border-b border-line px-4 py-3">
          <h3 className="text-sm font-semibold text-fg">
            Empresas habilitadas
            <span className="ml-2 font-normal text-fg-subtle">{props.enabled.length}</span>
          </h3>
          <p className="mt-0.5 text-xs text-fg-subtle">
            Só chamados de grupos destas empresas são transferidos. O destino é sempre o
            colaborador responsável; sem colaborador único, o chamado fica na fila.
          </p>
        </header>
        <ul className="divide-y divide-line">
          {props.enabled.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
              <span className="font-medium text-fg">{c.name}</span>
              <button
                type="button"
                disabled={pending}
                onClick={() => run(() => removeDigisacAutoCompany(c.id))}
                className="rounded-md border border-line px-2 py-1 text-xs text-fg-muted transition hover:border-red-300 hover:text-red-600 disabled:opacity-50"
              >
                Remover
              </button>
            </li>
          ))}
          {props.enabled.length === 0 && (
            <li className="px-4 py-3 text-sm text-fg-muted">Nenhuma empresa habilitada.</li>
          )}
        </ul>
        <div className="flex items-center gap-2 border-t border-line px-4 py-3">
          <select
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            disabled={pending}
            className="h-9 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-sm text-fg"
          >
            <option value="">Escolher empresa com grupo no WhatsApp</option>
            {addable.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={pending || !selected}
            onClick={() =>
              run(async () => {
                const res = await addDigisacAutoCompany(selected);
                if (!res.error) setSelected("");
                return res;
              })
            }
            className="h-9 rounded-md bg-risd px-3 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50"
          >
            Habilitar
          </button>
        </div>
      </section>

      {/* Últimas transferências */}
      <section className="rounded-xl border border-line bg-surface shadow-card">
        <header className="border-b border-line px-4 py-3">
          <h3 className="text-sm font-semibold text-fg">
            Últimas transferências
            <span className="ml-2 font-normal text-fg-subtle">{props.transfers.length}</span>
          </h3>
          <p className="mt-0.5 text-xs text-fg-subtle">
            Só ids, datas e marcações são guardados; nenhum texto de mensagem.
          </p>
        </header>
        {props.transfers.length === 0 ? (
          <p className="px-4 py-4 text-sm text-fg-muted">Nenhuma transferência ainda.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-subtle">
                  <th className="px-4 py-2 font-medium">Quando</th>
                  <th className="px-4 py-2 font-medium">Empresa</th>
                  <th className="px-4 py-2 font-medium">Para</th>
                  <th className="px-4 py-2 font-medium">Prazo</th>
                  <th className="px-4 py-2 font-medium">Resultado</th>
                  <th className="px-4 py-2 font-medium">Motivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {props.transfers.map((t) => (
                  <tr key={t.ticket_id}>
                    <td className="whitespace-nowrap px-4 py-2 text-fg-muted">{fmtBRT(t.created_at)}</td>
                    <td className="px-4 py-2 font-medium text-fg">{t.company_name ?? "(removida)"}</td>
                    <td className="px-4 py-2 text-fg-muted">{t.collaborator_name ?? ""}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-fg-muted">{fmtBRT(t.deadline_at)}</td>
                    <td className="px-4 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${OUTCOME_CLASS[t.outcome] ?? ""}`}>
                        {OUTCOME_LABEL[t.outcome] ?? t.outcome}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-xs text-fg-subtle">
                      {t.reason ? (REASON_LABEL[t.reason] ?? t.reason) : ""}
                      {t.erro ? ` (${t.erro})` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
