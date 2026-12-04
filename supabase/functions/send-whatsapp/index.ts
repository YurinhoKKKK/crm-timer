import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

// Edge Function: send-whatsapp
// Envia o resumo de uma tarefa ao grupo de WhatsApp da empresa, via Digisac —
// primeiro o TEXTO, depois cada ANEXO como mídia (na ordem recebida).
//
// Recebe { companyId, message, attachments? }:
//   - message: texto puro (o app já converteu o HTML com htmlToPlainText);
//   - attachments: [{ path, name, mime }] — caminhos no bucket PRIVADO
//     task-files ({company_id}/{uuid}/{arquivo}). A função baixa cada arquivo
//     com a service role NO SERVIDOR e envia como mídia ("Enviar Mídia" da
//     doc oficial: POST /api/v1/messages com file { base64, mimetype, name }).
//     O arquivo nunca fica público. Máximo de 10 por envio.
//
// Autorização (TODA chamada, com ou sem anexo): o JWT (verify_jwt = true) não
// basta — qualquer pessoa cria uma conta e nasce com cargo 'pending'. A função
// valida o token, busca o perfil e exige cargo INTERNO (admin, consultor,
// colaborador, gestor_trafego, desenvolvedor, cs) E user_reaches_company
// (caller, companyId). Sem isso: 403 e nada é enviado.
//
// Anexos: cada caminho ainda precisa estar dentro da pasta {companyId}/ —
// ninguém usa esta função para exfiltrar arquivo de outra empresa para um
// grupo que não é dela.
//
// Falha de anexo é best-effort: a mensagem de texto já foi; devolvemos
// failedAttachments com os nomes que não foram para o app avisar.
//
// IMPORTANTE: usa contactId (ID interno do contato/grupo na Digisac), NÃO o
// number com @g.us — a API confunde com contato individual.
//
// Secrets esperados (configure com `supabase secrets set`, NUNCA no código):
//   - DIGISAC_DOMAIN      ex: https://suaempresa.digisac.app
//   - DIGISAC_TOKEN       token Bearer da API
//   - DIGISAC_SERVICE_ID  id do serviço/canal usado para enviar
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY são injetados automaticamente.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

type AttachmentInput = { path: string; name: string; mime: string };

const MAX_ATTACHMENTS = 10;

// Cargos internos autorizados a enviar ao grupo da empresa. 'pending' (conta
// recém-criada) e o portal do cliente ficam de fora.
const INTERNAL_ROLES = new Set([
  "admin",
  "consultor",
  "colaborador",
  "gestor_trafego",
  "desenvolvedor",
  "cs",
]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "Método não permitido." }, 405);
  }

  const domain = Deno.env.get("DIGISAC_DOMAIN");
  const token = Deno.env.get("DIGISAC_TOKEN");
  const serviceId = Deno.env.get("DIGISAC_SERVICE_ID");

  if (!domain || !token || !serviceId) {
    return json(
      {
        error:
          "DIGISAC_DOMAIN, DIGISAC_TOKEN e DIGISAC_SERVICE_ID não configurados.",
      },
      500
    );
  }

  let companyId: string | undefined;
  let message: string | undefined;
  let attachments: AttachmentInput[] = [];
  try {
    const body = await req.json();
    companyId = body?.companyId;
    message = typeof body?.message === "string" ? body.message.trim() : undefined;
    if (Array.isArray(body?.attachments)) {
      attachments = (body.attachments as unknown[])
        .filter(
          (a): a is AttachmentInput =>
            !!a &&
            typeof a === "object" &&
            typeof (a as AttachmentInput).path === "string" &&
            typeof (a as AttachmentInput).name === "string"
        )
        .slice(0, MAX_ATTACHMENTS);
    }
  } catch {
    return json({ error: "Corpo inválido (esperado JSON)." }, 400);
  }

  if (!companyId || (!message && attachments.length === 0)) {
    return json(
      { error: "companyId e message (ou attachments) são obrigatórios." },
      400
    );
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(supabaseUrl, serviceRoleKey);

  // Autorização em TODA chamada (texto ou mídia): cargo interno + alcance da
  // empresa. O JWT sozinho não basta — 'pending' é qualquer conta nova.
  const jwt = (req.headers.get("authorization") ?? "").replace(
    /^Bearer\s+/i,
    ""
  );
  const { data: userData } = await admin.auth.getUser(jwt);
  const callerId = userData?.user?.id;
  if (!callerId) {
    return json({ error: "Sessão inválida." }, 401);
  }
  const { data: prof } = await admin
    .from("profiles")
    .select("role")
    .eq("id", callerId)
    .maybeSingle();
  const role = (prof as { role?: string } | null)?.role ?? "";
  if (!INTERNAL_ROLES.has(role)) {
    return json({ error: "Sem permissão para enviar ao WhatsApp." }, 403);
  }
  // user_reaches_company cobre admin, consultor da empresa, colaborador com
  // tarefa nela, gestor/dev conforme quadro e cs (ramo adicionado na 0184).
  const { data: reaches } = await admin.rpc("user_reaches_company", {
    p_user: callerId,
    p_company: companyId,
  });
  if (reaches !== true) {
    return json({ error: "Sem acesso à empresa deste envio." }, 403);
  }

  // Anexos: o arquivo sai de um bucket privado com a service role — cada
  // caminho precisa estar na pasta da empresa deste envio.
  for (const a of attachments) {
    if (!a.path.startsWith(`${companyId}/`) || a.path.includes("..")) {
      return json({ error: "Anexo fora da pasta da empresa deste envio." }, 403);
    }
  }

  const { data: company, error: dbErr } = await admin
    .from("companies")
    .select("whatsapp_contact_id, whatsapp_group_name")
    .eq("id", companyId)
    .single();

  if (dbErr) {
    return json({ error: `Empresa não encontrada: ${dbErr.message}` }, 404);
  }
  if (!company?.whatsapp_contact_id) {
    return json(
      {
        error:
          "Esta empresa não tem um grupo de WhatsApp vinculado. Vincule um grupo no cadastro da empresa antes de enviar.",
      },
      422
    );
  }

  const base = domain.replace(/\/+$/, ""); // remove barra final

  // Um POST em /api/v1/messages. `file` presente = mídia (doc oficial
  // "Enviar Mídia": file { base64, mimetype, name }).
  async function postMessage(payload: Record<string, unknown>): Promise<void> {
    const res = await fetch(`${base}/api/v1/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contactId: company!.whatsapp_contact_id,
        serviceId,
        origin: "bot",
        dontOpenTicket: true,
        ...payload,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Digisac respondeu ${res.status}: ${text.slice(0, 300)}`);
    }
  }

  // 1) TEXTO primeiro. Se o texto falhar, o envio inteiro falha (o app mostra
  // o aviso; a tarefa já está finalizada).
  try {
    if (message) {
      await postMessage({ text: message });
    }
  } catch (err) {
    return json({ error: `Falha ao enviar pela Digisac: ${String(err)}` }, 502);
  }

  // 2) MÍDIAS na ordem, uma a uma, best-effort: o que falhar (download ou
  // Digisac) entra em failedAttachments e não derruba o resto.
  const failed: string[] = [];
  for (const a of attachments) {
    try {
      const { data: blob, error: downErr } = await admin.storage
        .from("task-files")
        .download(a.path);
      if (downErr || !blob) {
        throw new Error(downErr?.message ?? "download falhou");
      }
      const base64 = encodeBase64(await blob.arrayBuffer());
      await postMessage({
        file: {
          base64,
          mimetype: a.mime || blob.type || "application/octet-stream",
          name: a.name,
        },
      });
    } catch (err) {
      console.error(`Anexo "${a.name}" não enviado:`, err);
      failed.push(a.name);
    }
  }

  return json({
    ok: true,
    group: company.whatsapp_group_name ?? null,
    failedAttachments: failed,
  });
});
