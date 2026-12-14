/**
 * Shared team identity helpers.
 *
 * Replaces three previously divergent alias tables (marketMath, externalResearch,
 * slipBuilder). All fixture/team matching in the application must go through this
 * module so that a team is never matched to its women's, youth or reserve side, and
 * so aliases behave identically in collection, research, SportyBet matching and results.
 */

export type TeamGender = 'men' | 'women';

export interface TeamQualifiers {
  gender: TeamGender;
  /** Age group such as "u19" / "u21", or null for senior sides. */
  ageGroup: string | null;
  /** Reserve / second-team marker ("b", "ii", "iii", "c", "reserve", "castilla"), or null. */
  reserve: string | null;
}

/** Base normalisation (accent folding, club-prefix stripping, punctuation removal). */
export function normalizeTeamName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(fc|cf|sc|ac|as|us|cd|fk|sk|if|bk|afc|ssc|ud|rc|sd|ca|club)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

// Known second-team names that carry no explicit "B"/"II" marker.
const RESERVE_NAMES = new Set(['castilla', 'jong', 'reserves', 'reserve', 'academy', 'youth']);

/**
 * Extracts gender / age-group / reserve qualifiers from a raw team name and returns the name
 * with those qualifier tokens removed. Qualifiers are compared separately and NEVER ignored.
 */
export function extractTeamQualifiers(rawName: string): { base: string; qualifiers: TeamQualifiers } {
  let s = ` ${rawName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')} `;
  let gender: TeamGender = 'men';
  let ageGroup: string | null = null;
  let reserve: string | null = null;

  // Women: explicit words, "(W)" or a trailing standalone W.
  if (/\b(women|womens|ladies|feminin[aeo]?|femenino|frauen|femminile|vrouwen|fem)\b/.test(s.replace(/'/g, '')) || /\(\s*w\s*\)/.test(s) || /\sw\s*$/.test(s)) {
    gender = 'women';
    s = s
      .replace(/'/g, '')
      .replace(/\b(women|womens|ladies|feminin[aeo]?|femenino|frauen|femminile|vrouwen|fem)\b/g, ' ')
      .replace(/\(\s*w\s*\)/g, ' ')
      .replace(/\sw\s*$/g, ' ');
  }

  // Age groups: U19, U-21, Under 23, U 20
  const age = s.match(/\b(?:u\s*-?\s*(\d{2})|under[\s-]*(\d{2}))\b/);
  if (age) {
    ageGroup = `u${age[1] ?? age[2]}`;
    s = s.replace(age[0], ' ');
  }

  // Reserve markers: trailing "B"/"C"/"II"/"III", or explicit reserve words.
  const trailing = s.match(/\s(ii|iii|b|c)\s*$/);
  if (trailing && s.trim().split(/\s+/).length >= 2) {
    reserve = trailing[1];
    s = s.replace(/\s(ii|iii|b|c)\s*$/, ' ');
  }
  for (const tok of s.trim().split(/\s+/)) {
    if (RESERVE_NAMES.has(tok)) {
      reserve = reserve ?? tok;
      s = s.replace(new RegExp(`\\b${tok}\\b`, 'g'), ' ');
    }
  }

  return { base: s.replace(/\s+/g, ' ').trim(), qualifiers: { gender, ageGroup, reserve } };
}

export function sameQualifiers(a: TeamQualifiers, b: TeamQualifiers): boolean {
  return a.gender === b.gender && a.ageGroup === b.ageGroup && a.reserve === b.reserve;
}

const TEAM_ALIASES: Array<[RegExp, string]> = [
  [/\bman(?:chester)?\s+utd\b|\bman\s+united\b/g, 'manchester united'],
  [/\bman(?:chester)?\s+city\b/g, 'manchester city'],
  [/\btottenham(?:\s+hotspur)?\b|\bspurs\b/g, 'tottenham hotspur'],
  [/\bwolves\b|\bwolverhampton(?:\s+wanderers)?\b/g, 'wolverhampton wanderers'],
  [/\bnott(?:ingham|'?s)?\s+forest\b/g, 'nottingham forest'],
  [/\bbrighton(?:\s+(?:and|&)\s+hove)?(?:\s+albion)?\b/g, 'brighton hove albion'],
  [/\bwest\s+ham(?:\s+united)?\b/g, 'west ham united'],
  [/\bnewcastle(?:\s+united)?\b/g, 'newcastle united'],
  // Bare "Inter" is Internazionale only when nothing else follows ("Inter Miami" must not alias).
  [/\binter(?:\s+milan|\s+milano)?\b(?!\s+[a-z])|\binternazionale\b/g, 'internazionale'],
  [/\bac\s+milan\b|\bmilan\b/g, 'milan'],
  [/\bpsg\b|\bparis\s+sg\b|\bparis\s+st\s+germain\b|\bparis\s+saint\s+germain\b/g, 'paris saint germain'],
  [/\bbayern(?:\s+munich|\s+munchen)?\b/g, 'bayern munchen'],
  [/\bborussia\s+m(?:'?|\s*)gladbach\b|\bmonchengladbach\b/g, 'borussia monchengladbach'],
  [/\bbayer(?:\s+04)?\s+leverkusen\b/g, 'bayer leverkusen'],
  [/\batletico(?:\s+de)?\s+madrid\b/g, 'atletico madrid'],
  [/\bathletic\s+(?:club|bilbao)\b/g, 'athletic bilbao'],
  [/\bolympiakos\b/g, 'olympiacos'],
  [/\bdynamo\b/g, 'dinamo'],
  [/\bajax\s+amsterdam\b/g, 'ajax'],
  [/\broyale?\s+union\s+sg\b|\bunion\s+(?:st|saint)\s*gilloise\b/g, 'union st gilloise'],
  [/\bpsv\s+eindhoven\b/g, 'psv'],
  [/\baz\s+alkmaar\b/g, 'az'],
  [/\bvolos\s+nfc\b/g, 'volos'],
  [/\bsaint\b/g, 'st'],
  [/\butd\b/g, 'united'],
  [/\bath\b/g, 'athletic'],
];

/** Canonical comparable name for the base team (qualifiers removed, aliases applied). */
export function canonicalTeamName(rawName: string): string {
  const { base } = extractTeamQualifiers(rawName);
  let n = normalizeTeamName(base);
  for (const [pat, rep] of TEAM_ALIASES) {
    n = n.replace(pat, rep);
  }
  return n.replace(/\s+/g, ' ').trim();
}

/** Canonical name including qualifiers, suitable for keys: "arsenal|women|u21|b". */
export function canonicalTeamKey(rawName: string): string {
  const { qualifiers } = extractTeamQualifiers(rawName);
  const q = [qualifiers.gender === 'women' ? 'w' : '', qualifiers.ageGroup ?? '', qualifiers.reserve ?? '']
    .filter(Boolean)
    .join('.');
  const base = canonicalTeamName(rawName);
  return q ? `${base}#${q}` : base;
}

// Words that may differ between two spellings of the same club ("Brighton" vs "Brighton Hove Albion").
const GENERIC_CLUB_WORDS = new Set([
  'city', 'town', 'united', 'rovers', 'wanderers', 'albion', 'county', 'athletic', 'athletico',
  'sporting', 'real', 'olympique', 'hotspur', 'hove', 'rangers', 'celtic', 'sport', 'deportivo',
]);

/**
 * Similarity 0..1 between two team names. Returns 0 whenever gender / age group / reserve
 * qualifiers differ, so a senior men's side can never match its women's, youth or reserve team.
 */
export function teamSimilarity(a: string, b: string): number {
  const qa = extractTeamQualifiers(a);
  const qb = extractTeamQualifiers(b);
  if (!sameQualifiers(qa.qualifiers, qb.qualifiers)) return 0;

  const na = canonicalTeamName(a);
  const nb = canonicalTeamName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const allA = na.split(' ').filter(Boolean);
  const allB = nb.split(' ').filter(Boolean);
  const initA = allA.filter((t) => /^[a-z]$/.test(t));
  const initB = allB.filter((t) => /^[a-z]$/.test(t));
  if (initA.length > 0 && initB.length > 0 && !initA.some((i) => initB.includes(i))) {
    return 0;
  }

  const ta = allA.filter((t) => t.length >= 2);
  const tb = allB.filter((t) => t.length >= 2);
  if (!ta.length || !tb.length) return 0;

  const [shorter, longer, initShorter, initLonger] =
    ta.length <= tb.length ? [ta, tb, initA, initB] : [tb, ta, initB, initA];
  const setLonger = new Set(longer);
  const shorterInLonger = shorter.every((t) => setLonger.has(t));
  if (shorterInLonger) {
    const extras = longer.filter((t) => !shorter.includes(t));
    if (extras.length === 0) {
      if (initA.length !== initB.length) return 0.72;
      return Math.min(0.96, 0.8 + (shorter.length / longer.length) * 0.16);
    }
    if (initShorter.length > 0 && initLonger.length === 0) {
      const matchedExtraByInitial = extras.some((ex) =>
        initShorter.some((ini) => ex.startsWith(ini))
      );
      if (!matchedExtraByInitial) return 0;
      if (extras.length === 1) return 0.78;
    }
    // Containment is only trusted when the extra words are generic club suffixes/prefixes.
    if (extras.every((t) => GENERIC_CLUB_WORDS.has(t))) return Math.min(0.96, 0.8 + (shorter.length / longer.length) * 0.16);
    return 0.4;
  }

  const setB = new Set(tb);
  let overlap = 0;
  for (const t of ta) if (setB.has(t)) overlap++;
  if (overlap === 0) return 0;
  return (2 * overlap) / (ta.length + tb.length);
}

export const TEAM_MATCH_THRESHOLD = 0.6;

/** True when both orderings of the home/away pair match with qualifier safety. */
export function isSameMatchup(homeA: string, awayA: string, homeB: string, awayB: string): boolean {
  return teamSimilarity(homeA, homeB) >= TEAM_MATCH_THRESHOLD && teamSimilarity(awayA, awayB) >= TEAM_MATCH_THRESHOLD;
}

/** True when the same two teams appear with home/away swapped. */
export function isReversedMatchup(homeA: string, awayA: string, homeB: string, awayB: string): boolean {
  return isSameMatchup(homeA, awayA, awayB, homeB);
}
