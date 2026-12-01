// =====================================================================
// Núcleo da FASE 1 da transferência automática de chamados Digisac.
//
// Arquivo .mjs PURO de propósito: o index.ts (Deno) importa daqui e os testes
// (node --test, tests/digisac) importam O MESMO arquivo, com banco e API
// mockados — a lógica testada é a lógica deployada.
//
// Dependências entram por injeção: { db, api, nowIso }.
//   db     — cliente supabase (service_role na Edge; mock nos testes)
//   api    — createDigisacApi (fetch real na Edge; mock nos testes)
//   nowIso — relógio injetável
//
// LGPD: nada de texto de mensagem, nome ou telefone é gravado. As respostas da
// API são lidas só pelos metadados (ids, flags, timestamps) e descartadas.
// =====================================================================

export const DEADLINE_BUSINESS_MINUTES = 30;
export const TRANSFER_COMMENT = "Transferido automaticamente pelo CRM";

// ---------------------------------------------------------------------
// Minutos úteis: segunda a sexta, 8h30 às 12h e 13h30 às 18h, America/Sao_Paulo.
// A transferência acontece a qualquer hora; o PRAZO só anda dentro das janelas.
// Feriados não entram no cálculo (decisão: a regra combinada é só seg a sex).
// ---------------------------------------------------------------------
export const BUSINESS_WINDOWS = [
  [8 * 60 + 30, 12 * 60],
  [13 * 60 + 30, 18 * 60],
]; // minutos locais [início, fim)

const TZ = "America/Sao_Paulo";
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const dtf = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

// Instante UTC → dia da semana local + instante UTC da meia-noite local do dia.
function localInfo(ms) {
  const parts = {};
  for (const p of dtf.formatToParts(ms)) parts[p.type] = p.value;
  const weekday = WEEKDAYS[parts.weekday];
  const localSec =
    (Number(parts.hour) % 24) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  const dayStartMs = ms - localSec * 1000 - (ms % 1000 + 1000) % 1000;
  return { weekday, dayStartMs };
}

export function addBusinessMinutes(startIso, minutes) {
  let cur = Date.parse(startIso);
  if (!Number.isFinite(cur)) throw new Error("addBusinessMinutes: data inválida");
  let remain = minutes * 60_000;
  for (let guard = 0; guard < 400; guard++) {
    const { weekday, dayStartMs } = localInfo(cur);
    if (weekday >= 1 && weekday <= 5) {
      for (const [ws, we] of BUSINESS_WINDOWS) {
        const wsMs = dayStartMs + ws * 60_000;
        const weMs = dayStartMs + we * 60_000;
        if (cur >= weMs) continue;
        const from = Math.max(cur, wsMs);
        const avail = weMs - from;
        if (avail >= remain) return new Date(from + remain).toISOString();
        remain -= avail;
        cur = weMs;
      }
    }
    // Próxima meia-noite local (localInfo normaliza qualquer deriva de fuso).
    cur = dayStartMs + 24 * 3600 * 1000;
  }
  throw new Error("addBusinessMinutes: não convergiu");
}

// Campos pedidos à API em /messages: só o que a varredura inspeciona.
export const MESSAGE_ATTRIBUTES = [
  "id", "isFromMe", "isFromBot", "isComment", "type", "ticketId", "timestamp",
];

// ---------------------------------------------------------------------
// Cliente mínimo da API do Digisac (fetch injetável para os testes).
// ---------------------------------------------------------------------
export function createDigisacApi(fetchFn, domain, token) {
  const call = async (path, init) => {
    let res;
    try {
      res = await fetchFn(`${domain}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(init?.headers ?? {}),
        },
      });
    } catch {
      return { status: 0, body: null };
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  };
  return {
    getTicket: (id) => call(`/api/v1/tickets/${encodeURIComponent(id)}`),
    getUserDepartments: (id) =>
      call(`/api/v1/users/${encodeURIComponent(id)}?include[]=departments`),
    transfer: (contactId, payload) =>
      call(`/api/v1/contacts/${encodeURIComponent(contactId)}/ticket/transfer`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    // Metadados das mensagens do contato desde `sinceIso` (consulta provada na
    // digisac-sync). LGPD: query={"attributes":[...]} pede só os campos abaixo e
    // a resposta vem SEM text/body (provado com chamada real em 01/12/2026; a API
    // ainda força obfuscated/quotedMessage, que são ignorados e descartados).
    listMessagesMeta: (contactId, sinceIso) =>
      call(
        `/api/v1/messages?where[contactId]=${encodeURIComponent(contactId)}` +
          `&where[timestamp][$gte]=${encodeURIComponent(sinceIso)}&perPage=100&page=1` +
          `&query=${encodeURIComponent(JSON.stringify({ attributes: MESSAGE_ATTRIBUTES }))}`
      ),
  };
}

// ---------------------------------------------------------------------
// Configuração (linha única).
// ---------------------------------------------------------------------
export async function getConfig(db) {
  const { data } = await db
    .from("digisac_auto_config")
    .select("enabled, probe_enabled")
    .maybeSingle();
  return {
    enabled: data?.enabled === true,
    probeEnabled: data?.probe_enabled === true,
  };
}

// Mensagem de EQUIPE pelos metadados: humana (não bot), não comentário interno,
// do chamado em questão. type 'ticket'/'reaction' são eventos, não mensagens.
function isTeamMessage(m, ticketId) {
  if (!m || m.isFromMe !== true) return false;
  if (m.isFromBot === true || m.isComment === true) return false;
  if (["ticket", "reaction"].includes(String(m.type ?? ""))) return false;
  return m.ticketId === ticketId;
}

// ---------------------------------------------------------------------
// ticket.created — o gatilho. Só age sobre chamado criado pelo CLIENTE
// (origin='automatic', isOpen, sem atendente) de empresa habilitada; qualquer
// outro aviso é descartado sem registrar. A trava de idempotência (upsert com
// ignoreDuplicates em ticket_id) acontece ANTES de qualquer chamada à API.
// ---------------------------------------------------------------------
export async function handleTicketCreated({ db, api, nowIso }, data) {
  if (
    !data ||
    data.origin !== "automatic" ||
    data.isOpen !== true ||
    data.userId != null
  ) {
    return { acted: false, why: "fora_do_gatilho" };
  }
  const ticketId = typeof data.id === "string" ? data.id : null;
  const contactId = typeof data.contactId === "string" ? data.contactId : null;
  if (!ticketId || !contactId) return { acted: false, why: "sem_ids" };

  // Empresa habilitada (contato do grupo → empresa → lista do piloto).
  const { data: comps } = await db
    .from("companies")
    .select("id")
    .eq("whatsapp_contact_id", contactId);
  if (!Array.isArray(comps) || comps.length !== 1) {
    return { acted: false, why: "sem_empresa_unica" };
  }
  const companyId = comps[0].id;
  const { data: enabledRow } = await db
    .from("digisac_auto_companies")
    .select("company_id")
    .eq("company_id", companyId)
    .maybeSingle();
  if (!enabledRow) return { acted: false, why: "empresa_nao_habilitada" };

  // Colaborador responsável: exatamente 1 vínculo, com usuário Digisac.
  const { data: collabs } = await db
    .from("company_collaborators")
    .select("collaborator_id")
    .eq("company_id", companyId);
  const profileId =
    Array.isArray(collabs) && collabs.length === 1 ? collabs[0].collaborator_id : null;
  let digisacUserId = null;
  if (profileId) {
    const { data: dus } = await db
      .from("digisac_users")
      .select("id")
      .eq("profile_id", profileId);
    if (Array.isArray(dus) && dus.length === 1) digisacUserId = dus[0].id;
  }

  // Trava de idempotência ANTES da API: aviso repetido/simultâneo para aqui.
  const { data: claimed, error: claimErr } = await db
    .from("digisac_auto_transfers")
    .upsert(
      {
        ticket_id: ticketId,
        contact_id: contactId,
        company_id: companyId,
        to_profile_id: profileId,
        to_digisac_user_id: digisacUserId,
        from_department_id: typeof data.departmentId === "string" ? data.departmentId : null,
        outcome: "transferido",
      },
      { onConflict: "ticket_id", ignoreDuplicates: true }
    )
    .select("ticket_id");
  if (claimErr) return { acted: false, why: "trava_falhou" };
  if (!Array.isArray(claimed) || claimed.length === 0) {
    return { acted: false, why: "duplicado" };
  }

  const resolve = (patch) =>
    db
      .from("digisac_auto_transfers")
      .update({ ...patch, resolved_at: nowIso() })
      .eq("ticket_id", ticketId)
      .eq("outcome", "transferido");

  if (!profileId) {
    await resolve({ outcome: "erro", reason: "sem_colaborador_unico" });
    return { acted: true, outcome: "erro", reason: "sem_colaborador_unico" };
  }
  if (!digisacUserId) {
    await resolve({ outcome: "erro", reason: "colaborador_sem_digisac" });
    return { acted: true, outcome: "erro", reason: "colaborador_sem_digisac" };
  }

  // Releitura do chamado: só segue se continua aberto, é o mesmo id e sem atendente.
  const t = await api.getTicket(ticketId);
  if (t.status !== 200 || !t.body) {
    await resolve({ outcome: "erro", reason: "consulta_falhou", erro: `GET ticket HTTP ${t.status}` });
    return { acted: true, outcome: "erro", reason: "consulta_falhou" };
  }
  const tk = t.body;
  if (tk.id !== ticketId || tk.isOpen !== true || tk.userId != null) {
    const reason = tk.isOpen !== true ? "ja_fechado" : "ja_atribuido";
    await resolve({ outcome: "ignorado", reason });
    return { acted: true, outcome: "ignorado", reason };
  }

  // Departamento do colaborador (destino da transferência).
  const u = await api.getUserDepartments(digisacUserId);
  const deps = u.status === 200 ? u.body?.departments ?? [] : [];
  const deptId = Array.isArray(deps) && deps.length > 0 ? deps[0]?.id : null;
  if (!deptId) {
    await resolve({ outcome: "erro", reason: "colaborador_sem_departamento", erro: `GET user HTTP ${u.status}` });
    return { acted: true, outcome: "erro", reason: "colaborador_sem_departamento" };
  }

  const r = await api.transfer(contactId, {
    departmentId: deptId,
    userId: digisacUserId,
    comments: TRANSFER_COMMENT,
  });
  if (r.status !== 200) {
    await resolve({ outcome: "erro", reason: "transferencia_falhou", erro: `POST transfer HTTP ${r.status}` });
    return { acted: true, outcome: "erro", reason: "transferencia_falhou" };
  }

  const transferredAt = nowIso();
  const deadlineAt = addBusinessMinutes(transferredAt, DEADLINE_BUSINESS_MINUTES);
  await db
    .from("digisac_auto_transfers")
    .update({ transferred_at: transferredAt, deadline_at: deadlineAt })
    .eq("ticket_id", ticketId)
    .eq("outcome", "transferido");
  return { acted: true, outcome: "transferido", deadlineAt };
}

// ---------------------------------------------------------------------
// ticket.updated — só acompanha chamados que a AUTOMAÇÃO transferiu e que ainda
// aguardam (outcome='transferido' com transferred_at preenchido). Todo o resto
// é descartado sem gravar. Fechou → respondido; trocou de atendente → ignorado
// (ação humana; nunca mexemos de novo).
// ---------------------------------------------------------------------
export async function handleTicketUpdated({ db, nowIso }, data) {
  const ticketId = typeof data?.id === "string" ? data.id : null;
  if (!ticketId) return { acted: false, why: "sem_id" };
  const { data: row } = await db
    .from("digisac_auto_transfers")
    .select("ticket_id, outcome, transferred_at, to_digisac_user_id")
    .eq("ticket_id", ticketId)
    .maybeSingle();
  if (!row || row.outcome !== "transferido" || !row.transferred_at) {
    return { acted: false, why: "nao_acompanhado" };
  }
  const resolve = (patch) =>
    db
      .from("digisac_auto_transfers")
      .update({ ...patch, resolved_at: nowIso() })
      .eq("ticket_id", ticketId)
      .eq("outcome", "transferido");
  if (data.isOpen === false) {
    await resolve({ outcome: "respondido", reason: "fechado" });
    return { acted: true, outcome: "respondido" };
  }
  if (data.userId !== row.to_digisac_user_id) {
    await resolve({ outcome: "ignorado", reason: "atendente_trocado" });
    return { acted: true, outcome: "ignorado" };
  }
  return { acted: false, why: "sem_mudanca" };
}

// ---------------------------------------------------------------------
// Varredura de prazo (cron de 5 min). Para cada chamado aguardando com o prazo
// vencido: 1) mensagem da equipe pelos metadados, direto na API (o sync local é
// horário) → respondido; 2) releitura do chamado → fechado = respondido (NUNCA
// reaberto), atendente diferente = ignorado; 3) senão devolve à fila (POST só
// com departmentId). O outcome vira 'devolvido' ANTES do POST para o
// ticket.updated da própria devolução não ser lido como ação humana; se o POST
// falhar, vira 'erro' (chamado fica como está).
// ---------------------------------------------------------------------
export async function runDeadlineSweep({ db, api, nowIso }) {
  const now = nowIso();
  const out = { devolvidos: 0, respondidos: 0, ignorados: 0, erros: 0, incompletos: 0 };

  // Faxina: trava gravada mas transferência nunca confirmada (falha no meio).
  const staleCutoff = new Date(Date.parse(now) - 15 * 60_000).toISOString();
  const { data: stale } = await db
    .from("digisac_auto_transfers")
    .select("ticket_id")
    .eq("outcome", "transferido")
    .is("transferred_at", null)
    .lt("created_at", staleCutoff);
  for (const s of stale ?? []) {
    await db
      .from("digisac_auto_transfers")
      .update({ outcome: "erro", reason: "transferencia_incompleta", resolved_at: now })
      .eq("ticket_id", s.ticket_id)
      .eq("outcome", "transferido");
    out.incompletos++;
  }

  const { data: due } = await db
    .from("digisac_auto_transfers")
    .select("ticket_id, contact_id, to_digisac_user_id, from_department_id, transferred_at")
    .eq("outcome", "transferido")
    .not("transferred_at", "is", null)
    .lte("deadline_at", now);

  for (const row of due ?? []) {
    const resolve = (patch) =>
      db
        .from("digisac_auto_transfers")
        .update({ ...patch, resolved_at: nowIso() })
        .eq("ticket_id", row.ticket_id)
        .eq("outcome", "transferido");

    // 1) A equipe respondeu? (metadados, direto na API)
    const msgs = await api.listMessagesMeta(row.contact_id, row.transferred_at);
    if (msgs.status !== 200) continue; // transitório: tenta na próxima varredura
    const items = Array.isArray(msgs.body?.data) ? msgs.body.data : [];
    if (items.some((m) => isTeamMessage(m, row.ticket_id))) {
      await resolve({ outcome: "respondido", reason: "mensagem_equipe" });
      out.respondidos++;
      continue;
    }

    // 2) Releitura: só devolve se continua aberto, é o mesmo chamado e ainda
    //    está com o colaborador para quem a automação transferiu.
    const t = await api.getTicket(row.ticket_id);
    if (t.status !== 200 || !t.body) continue;
    const tk = t.body;
    if (tk.id !== row.ticket_id) {
      await resolve({ outcome: "ignorado", reason: "chamado_divergente" });
      out.ignorados++;
      continue;
    }
    if (tk.isOpen !== true) {
      await resolve({ outcome: "respondido", reason: "fechado" });
      out.respondidos++;
      continue;
    }
    if (tk.userId !== row.to_digisac_user_id) {
      await resolve({ outcome: "ignorado", reason: "atendente_trocado" });
      out.ignorados++;
      continue;
    }
    if (!row.from_department_id) {
      await resolve({ outcome: "erro", reason: "sem_departamento_origem" });
      out.erros++;
      continue;
    }

    // 3) Devolve à fila.
    await resolve({ outcome: "devolvido", reason: "prazo_30min_util" });
    const r = await api.transfer(row.contact_id, { departmentId: row.from_department_id });
    if (r.status !== 200) {
      await db
        .from("digisac_auto_transfers")
        .update({ outcome: "erro", reason: "devolucao_falhou", erro: `POST transfer HTTP ${r.status}` })
        .eq("ticket_id", row.ticket_id);
      out.erros++;
    } else {
      out.devolvidos++;
    }
  }
  return out;
}
