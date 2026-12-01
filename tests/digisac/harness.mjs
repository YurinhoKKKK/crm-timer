// =====================================================================
// Harness dos testes da transferência automática Digisac (node --test, sem
// framework). O núcleo (core.mjs) é um módulo ESM puro importado DIRETO do
// mesmo arquivo que a Edge Function deploya — aqui só mockamos o banco e a API.
// Nada toca rede ou banco real.
// =====================================================================

// Banco em memória: cobre exatamente as cadeias que o core.mjs usa
// (select/eq/is/not/lte/lt/maybeSingle, update encadeado, upsert com
// ignoreDuplicates + select).
export function mockDb(initial = {}) {
  const tables = new Map();
  for (const [name, rows] of Object.entries(initial)) {
    tables.set(name, rows.map((r) => ({ ...r })));
  }
  const PK = {
    digisac_auto_transfers: "ticket_id",
    digisac_auto_companies: "company_id",
  };
  const rowsOf = (t) => {
    if (!tables.has(t)) tables.set(t, []);
    return tables.get(t);
  };

  function chain(table, verb, payload) {
    const filters = [];
    function run() {
      const all = rowsOf(table);
      const hit = all.filter((r) => filters.every((f) => f(r)));
      if (verb === "update") for (const r of hit) Object.assign(r, payload);
      return hit.map((r) => ({ ...r }));
    }
    const c = {
      eq: (col, v) => (filters.push((r) => r[col] === v), c),
      is: (col, v) =>
        (filters.push((r) => (v === null ? r[col] == null : r[col] === v)), c),
      not: (col, kind, v) =>
        (filters.push((r) =>
          kind === "is" && v === null ? r[col] != null : r[col] !== v
        ), c),
      lte: (col, v) => (filters.push((r) => r[col] != null && r[col] <= v), c),
      lt: (col, v) => (filters.push((r) => r[col] != null && r[col] < v), c),
      order: () => c,
      limit: () => c,
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (res, rej) => Promise.resolve({ data: run(), error: null }).then(res, rej),
    };
    return c;
  }

  const client = {
    from: (table) => ({
      select: () => chain(table, "select"),
      update: (patch) => chain(table, "update", patch),
      upsert: (row, opts = {}) => {
        const pk = PK[table] ?? "id";
        const all = rowsOf(table);
        const exists = all.some((r) => r[pk] === row[pk]);
        let inserted = [];
        if (!exists) {
          all.push({ ...row });
          inserted = [{ ...row }];
        } else if (!opts.ignoreDuplicates) {
          const cur = all.find((r) => r[pk] === row[pk]);
          Object.assign(cur, row);
          inserted = [{ ...cur }];
        }
        return { select: () => Promise.resolve({ data: inserted, error: null }) };
      },
      insert: (row) => {
        rowsOf(table).push({ ...row });
        return Promise.resolve({ data: null, error: null });
      },
    }),
    _tables: tables,
    rows: (t) => rowsOf(t).map((r) => ({ ...r })),
  };
  return client;
}

// API do Digisac mockada: registra cada chamada em `calls`; respostas por
// método via overrides (função ou valor fixo).
export function mockApi(overrides = {}) {
  const calls = [];
  const make = (name) => async (...args) => {
    calls.push({ name, args });
    const ov = overrides[name];
    if (typeof ov === "function") return ov(...args);
    if (ov) return ov;
    return { status: 200, body: null };
  };
  return {
    calls,
    called: (name) => calls.filter((c) => c.name === name),
    getTicket: make("getTicket"),
    getUserDepartments: make("getUserDepartments"),
    transfer: make("transfer"),
    listMessagesMeta: make("listMessagesMeta"),
  };
}

// Cenário padrão do piloto: 1 empresa habilitada, 1 colaborador com vínculo.
export const FIX = {
  companyId: "comp-1",
  contactId: "contact-1",
  profileId: "prof-1",
  digisacUserId: "du-1",
  destDeptId: "dept-dest",
  queueDeptId: "dept-fila",
  ticketId: "t-1",
};

export function seedDb(extra = {}) {
  return mockDb({
    companies: [{ id: FIX.companyId, whatsapp_contact_id: FIX.contactId }],
    digisac_auto_companies: [{ company_id: FIX.companyId }],
    company_collaborators: [
      { company_id: FIX.companyId, collaborator_id: FIX.profileId },
    ],
    digisac_users: [{ id: FIX.digisacUserId, profile_id: FIX.profileId }],
    ...extra,
  });
}

export function createdPayload(over = {}) {
  return {
    id: FIX.ticketId,
    contactId: FIX.contactId,
    origin: "automatic",
    isOpen: true,
    userId: null,
    departmentId: FIX.queueDeptId,
    ...over,
  };
}

// API feliz: chamado continua aberto e sem atendente; colaborador tem 1 depto.
export function happyApi(over = {}) {
  return mockApi({
    getTicket: { status: 200, body: { id: FIX.ticketId, isOpen: true, userId: null } },
    getUserDepartments: { status: 200, body: { departments: [{ id: FIX.destDeptId }] } },
    transfer: { status: 200, body: true },
    listMessagesMeta: { status: 200, body: { data: [] } },
    ...over,
  });
}
