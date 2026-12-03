// Nome curto de pessoa INTERNA para chips e listas estreitas: primeiro + último
// nome ("Ricardo Severino de Borba" vira "Ricardo Borba"). Partículas (de, da,
// dos...) nunca viram o último nome; nome de uma palavra só (ou e-mail usado
// como fallback de nome) fica como está. O nome COMPLETO deve continuar no
// title/tooltip de quem exibe o curto.
//
// shortPersonNameMap desempata DENTRO da lista dada: duas pessoas (ids
// diferentes) com o mesmo nome curto ganham a inicial do meio ("Ricardo S.
// Borba"); persistindo o empate, ficam com o nome completo.
//
// Só para nomes de pessoas internas. Nome de empresa ou de cliente não passa
// por aqui.

const PARTICLES = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "di",
  "del",
  "della",
  "van",
  "von",
  "der",
]);

function words(full: string | null | undefined): string[] {
  return (full ?? "").trim().split(/\s+/).filter(Boolean);
}

function isParticle(word: string): boolean {
  return PARTICLES.has(word.toLocaleLowerCase("pt-BR"));
}

// Índice do ÚLTIMO nome real (anda de trás para a frente pulando partículas).
function lastNameIndex(w: string[]): number {
  let i = w.length - 1;
  while (i > 0 && isParticle(w[i])) i--;
  return i;
}

export function shortPersonName(full: string | null | undefined): string {
  const w = words(full);
  if (w.length <= 1) return w[0] ?? "";
  const li = lastNameIndex(w);
  if (li === 0) return w[0];
  return `${w[0]} ${w[li]}`;
}

// Primeiro + inicial do primeiro nome do MEIO (não-partícula) + último.
// Sem nome do meio, cai no curto normal.
function shortWithMiddleInitial(full: string | null | undefined): string {
  const w = words(full);
  const li = lastNameIndex(w);
  for (let i = 1; i < li; i++) {
    if (!isParticle(w[i])) {
      return `${w[0]} ${w[i][0].toLocaleUpperCase("pt-BR")}. ${w[li]}`;
    }
  }
  return shortPersonName(full);
}

export type PersonNameRef = { id: string; name: string | null | undefined };

// id -> nome de exibição, com o desempate descrito acima. A MESMA pessoa pode
// aparecer repetida na lista (vários chips); a deduplicação é por id, então
// repetição não conta como conflito.
export function shortPersonNameMap(
  people: PersonNameRef[]
): Map<string, string> {
  const byId = new Map<string, string>();
  for (const p of people) {
    if (p.id && !byId.has(p.id)) byId.set(p.id, p.name ?? "");
  }

  // (forEach em vez de for..of: o target do tsconfig não itera Map direto.)
  const result = new Map<string, string>();
  const groups = new Map<string, string[]>();
  byId.forEach((name, id) => {
    const short = shortPersonName(name);
    result.set(id, short);
    const g = groups.get(short) ?? [];
    g.push(id);
    groups.set(short, g);
  });

  groups.forEach((ids) => {
    if (ids.length < 2) return;
    const withInitial = new Map<string, string[]>();
    for (const id of ids) {
      const s = shortWithMiddleInitial(byId.get(id));
      result.set(id, s);
      const g = withInitial.get(s) ?? [];
      g.push(id);
      withInitial.set(s, g);
    }
    withInitial.forEach((stillTied) => {
      if (stillTied.length < 2) return;
      for (const id of stillTied) {
        const full = (byId.get(id) ?? "").trim();
        if (full) result.set(id, full);
      }
    });
  });
  return result;
}
