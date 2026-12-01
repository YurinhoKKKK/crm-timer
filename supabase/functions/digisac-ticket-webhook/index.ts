import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  createDigisacApi,
  getConfig,
  handleTicketCreated,
  handleTicketUpdated,
  runDeadlineSweep,
} from "./core.mjs";

// =====================================================================
// Edge Function: digisac-ticket-webhook — FASE 1: transferência automática.
//
// Duas entradas, mesma autenticação (?s= com o segredo do Vault, tempo constante):
//   POST /digisac-ticket-webhook            avisos do Digisac (ticket.created /
//                                           ticket.updated) — gatilho e
//                                           acompanhamento;
//   POST /digisac-ticket-webhook/deadline   varredura de prazo (cron de 5 min,
//                                           via pg_net lendo o Vault, 0181).
//
// A lógica vive em core.mjs (importado também pelos testes em tests/digisac —
// node --test com banco e API mockados). Regras combinadas (decisões):
//   · só age sobre chamado criado pelo CLIENTE (origin automatic, isOpen, sem
//     atendente) de empresa HABILITADA; o resto é descartado sem registrar;
//   · idempotente por ticket_id ANTES de chamar a API;
//   · nunca cria, reabre ou fecha chamado, nem manda mensagem ao cliente;
//   · chamado que uma pessoa pegou nunca é mexido; qualquer falha deixa como está.
//
// SEGURANÇA: verify_jwt=false (o Digisac não manda JWT); segredo na URL,
// comparado em tempo constante com o Vault (RPC _digisac_webhook_secret, só
// service_role). service_role usada SÓ para as tabelas digisac_* (exceção
// documentada da 0128/0181). Depois de autenticado responde SEMPRE 200, para o
// Digisac não desativar o webhook.
//
// SONDAGEM: a gravação em digisac_webhook_probe agora fica atrás da chave
// probe_enabled (digisac_auto_config), que começa DESLIGADA.
//
// LGPD: telefone, nome, link de convite, descrição do grupo, comments e
// qualquer texto do aviso são descartados antes de gravar; a sondagem (quando
// ligada) guarda só formato + conjunto branco de ids/flags.
// =====================================================================

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ba.length ^ bb.length;
  const len = Math.max(ba.length, bb.length, 1);
  for (let i = 0; i < len; i++) diff |= (ba[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

// ---- Sondagem (mesma da fase 0): formato + conjunto branco. ----
function shapeOf(v: unknown, depth = 0): unknown {
  if (v === null) return "null";
  if (Array.isArray(v)) return v.length ? [shapeOf(v[0], depth + 1), `(${v.length} itens)`] : [];
  const t = typeof v;
  if (t === "object") {
    if (depth >= 8) return "object";
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = shapeOf(val, depth + 1);
    }
    return out;
  }
  return t;
}

const SAFE_KEYS = new Set([
  "id", "ticketId", "contactId", "userId", "departmentId", "accountId",
  "serviceId", "isOpen", "event", "type", "origin", "createdAt", "updatedAt",
  "startedAt", "endedAt", "lastMessageAt", "ticketDepartmentId", "ticketUserId",
  "isNew", "unread", "currentTicketId", "webhookId", "timestamp",
]);
function safeVal(v: unknown): boolean {
  if (v === null || typeof v === "boolean" || typeof v === "number") return true;
  return typeof v === "string" && v.length <= 40 && /^[\w:.TZ+-]+$/.test(v);
}
function pick(v: unknown, path = "", out: Record<string, unknown> = {}): Record<string, unknown> {
  if (Array.isArray(v)) {
    v.slice(0, 5).forEach((item, i) => pick(item, `${path}[${i}]`, out));
  } else if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const p = path ? `${path}.${k}` : k;
      if (SAFE_KEYS.has(k) && safeVal(val)) out[p] = val;
      else if (val && typeof val === "object") pick(val, p, out);
    }
  }
  return out;
}

Deno.serve(async (req) => {
  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  // Auth pela URL (?s=) ANTES de ler o corpo.
  const url = new URL(req.url);
  const provided = url.searchParams.get("s") ?? "";
  const { data: expected } = await admin.rpc("_digisac_webhook_secret");
  if (!expected || !constantTimeEqual(provided, String(expected))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const domain = (Deno.env.get("DIGISAC_DOMAIN") ?? "").replace(/\/+$/, "");
  const token = Deno.env.get("DIGISAC_TOKEN") ?? "";
  const deps = {
    db: admin,
    api: createDigisacApi(fetch, domain, token),
    nowIso: () => new Date().toISOString(),
  };

  // ---- Varredura de prazo (cron de 5 min) ----
  if (url.pathname.endsWith("/deadline")) {
    try {
      const cfg = await getConfig(admin);
      if (!cfg.enabled) {
        return new Response(JSON.stringify({ skipped: "automacao_desligada" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (!domain || !token) throw new Error("DIGISAC_DOMAIN/DIGISAC_TOKEN ausentes");
      const result = await runDeadlineSweep(deps);
      console.log("[deadline]", JSON.stringify(result));
      return new Response(JSON.stringify(result), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    } catch (e) {
      console.log("[deadline] erro:", String(e).slice(0, 300));
      return new Response(JSON.stringify({ error: "sweep_falhou" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  // ---- Avisos do webhook ----
  try {
    let body: any = null;
    try {
      body = await req.json();
    } catch {
      body = null;
    }
    const event = typeof body?.event === "string" ? body.event : null;
    const data = body?.data && typeof body.data === "object" ? body.data : null;

    const cfg = await getConfig(admin);

    // Sondagem atrás da chave (começa desligada).
    if (cfg.probeEnabled) {
      await admin.from("digisac_webhook_probe").insert({
        method: req.method,
        event: event ? event.slice(0, 60) : null,
        header_names: [...req.headers.keys()].sort(),
        shape: shapeOf(body),
        picked: pick(body),
      });
    }

    if (cfg.enabled && domain && token) {
      if (event === "ticket.created") {
        const r = await handleTicketCreated(deps, data);
        if (r.acted) console.log("[created]", JSON.stringify(r));
      } else if (event === "ticket.updated") {
        const r = await handleTicketUpdated(deps, data);
        if (r.acted) console.log("[updated]", JSON.stringify(r));
      }
    }
  } catch (e) {
    // Qualquer falha deixa o chamado como está; só registra no log da função.
    console.log("[webhook] erro interno:", String(e).slice(0, 300));
  }

  // Sempre 200 após autenticar: o Digisac não deve desativar o webhook.
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});
