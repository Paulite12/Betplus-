/**
 * Shared team identity helpers (Stage 2 + Stage 3 S3-8).
 *
 * Ensures:
 *  - A team is never matched to its women's, youth or reserve side.
 *  - Barcelona (Spain) never merges with Barcelona SC (Ecuador).
 *  - Shared multi-word prefixes with conflicting city/distinguishing tokens
 *    (Red Star Belgrade vs Red Star Paris, Red Bull Salzburg vs Red Bull Leipzig)
 *    never false-match.
 *  - Aliases behave identically across collection, analysis, SportyBet matching, and results.
 */
import crypto from 'node:crypto';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';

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
  const folded = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  // Preserve distinct Ecuadorian/LatAm "Barcelona SC" from Spanish "FC Barcelona" before stripping generic "sc"
  const protectedSpecial = folded.replace(/\b(barcelona)\s+(sc)\b|\b(sc)\s+(barcelona)\b/g, 'barcelona sportingclubec');

  // Strip trailing 3-letter country tags like "(EGY)", "(UAE)", "(TUR)" while keeping qualifiers like "(W)" / "(U23)"
  const withoutCountryTag = protectedSpecial.replace(
    /\(\s*(?!fem\b|res\b|u\d\d\b)[a-z]{3}\s*\)\s*$/g,
    ' '
  );

  return withoutCountryTag
    .replace(
      /\b(fc|cf|sc|ac|as|us|cd|fk|sk|if|bk|afc|ssc|ud|rc|sd|ca|club|vfl|vfb|tsg|fsv|bsc|sv|vvv|kv|ksv|rsb|kk|bc|hc|hk|nk|kf|kulubu|klubu)\b/g,
      ' '
    )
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
  if (
    /\b(women|womens|ladies|feminin[aeo]?|femenino|frauen|femminile|vrouwen|fem)\b/.test(s.replace(/'/g, '')) ||
    /\(\s*w\s*\)/.test(s) ||
    /\sw\s*$/.test(s)
  ) {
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
  [/\bpreston(?:\s+north\s+end)?\b/g, 'preston north end'],
  [/\b(?:istanbul\s+)?basaksehir\b/g, 'istanbul basaksehir'],
  [/\b(?:buyuksehir\s+belediye\s+)?erzurum(?:\s+bb|spor)?\b/g, 'erzurumspor'],
  [/\b(?:fc\s+)?(?:koln|cologne)\b/g, 'koln'],
  [/\bhamburg(?:er)?(?:\s+sv)?\b/g, 'hamburger sv'],
  [/\bqpr\b|\bqueens\s+park\s+rangers\b/g, 'queens park rangers'],
  [/\bmk\s+dons\b|\bmilton\s+keynes\s+dons\b/g, 'milton keynes dons'],
  [/\b(?:fortuna\s+)?sittard\b/g, 'fortuna sittard'],
  [/\b(?:waasland\s+)?beveren\b/g, 'beveren'],
  [/\b(?:borussia\s+)?dortmund\b/g, 'borussia dortmund'],
  [/\bracing\s+(?:cff|(?:club\s+)?de\s+france)\b/g, 'racing cff'],
  [/\bunion\s+cosnoise\b|\bcosne\b/g, 'cosne'],
  [/\baj\s+auxerre\b/g, 'auxerre'],
  [/\b(?:sg\s+)?dynamo\s+dresden\b/g, 'dynamo dresden'],
  [/\bhertha(?:\s+berlin|\s+bsc)?\b/g, 'hertha berlin'],
  [/\b(?:arminia\s+)?bielefeld\b/g, 'arminia bielefeld'],
  [/\bpaderborn(?:\s+07)?\b/g, 'paderborn'],
  [/\bblackburn(?:\s+rovers)?\b/g, 'blackburn rovers'],
  [/\bcharlton(?:\s+athletic)?\b/g, 'charlton athletic'],
  [/\bcardiff(?:\s+city)?\b/g, 'cardiff city'],
  [/\bbolton(?:\s+wanderers)?\b/g, 'bolton wanderers'],
  [/\blincoln(?:\s+city)?\b/g, 'lincoln city'],
  [/\bstoke(?:\s+city)?\b/g, 'stoke city'],
  [/\bayr(?:\s+united)?\b/g, 'ayr united'],
  [/\bcrawley(?:\s+town)?\b/g, 'crawley town'],
  [/\bnewport(?:\s+county)?\b/g, 'newport county'],
  [/\boldham(?:\s+athletic)?\b/g, 'oldham athletic'],
  // Bare "Inter" is Internazionale only when nothing else follows ("Inter Miami" must not alias).
  [/\binter(?:\s+milan|\s+milano)?\b(?!\s+[a-z])|\binternazionale\b/g, 'internazionale'],
  [/\bac\s+milan\b|\bmilan\b/g, 'milan'],
  [/\bpsg\b|\bparis\s+sg\b|\bparis\s+st\s+germain\b|\bparis\s+saint\s+germain\b/g, 'paris saint germain'],
  [/\bbayern(?:\s+munich|\s+munchen)?\b/g, 'bayern munchen'],
  [/\bborussia\s+m(?:'?|\s*)gladbach\b|\bmonchengladbach\b/g, 'borussia monchengladbach'],
  [/\bbayer(?:\s+04)?\s+leverkusen\b/g, 'bayer leverkusen'],
  [/\brb\s+leipzig\b|\bred\s+bull\s+leipzig\b/g, 'rb leipzig'],
  [/\batletico(?:\s+de)?\s+madrid\b/g, 'atletico madrid'],
  [/\bathletic\s+(?:club|bilbao)\b/g, 'athletic bilbao'],
  [/\bolympiakos\b/g, 'olympiacos'],
  [/\bdynamo\b/g, 'dinamo'],
  [/\bajax\s+amsterdam\b/g, 'ajax'],
  [/\broyale?\s+union\s+sg\b|\bunion\s+(?:st|saint)\s*gilloise\b/g, 'union st gilloise'],
  [/\bpsv\s+eindhoven\b/g, 'psv'],
  [/\baz\s+alkmaar\b/g, 'az'],
  [/\bvolos\s+nfc\b/g, 'volos'],
  [/\bsporting\s+(?:cp|lisbon|lisboa|clube\s+de\s+portugal)\b/g, 'sporting cp'],
  [/\b(?:gd\s+)?estoril(?:\s+praia)?\b/g, 'estoril praia'],
  [/\balvark(?:\s+tokyo)?\b/g, 'alvark tokyo'],
  [/\bmachida(?:\s+zelvia)?\b/g, 'machida zelvia'],
  [/\b(?:bg\s+)?pathum\s+(?:utd|united)\b/g, 'pathum united'],
  [/\bbhayangkara(?:\s+presisi(?:\s+indonesia)?)?\b/g, 'bhayangkara'],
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

/** Canonical name including qualifiers, suitable for keys: "arsenal#w.u21.b". */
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
  'al', 'el', 'spor', 'genclik',
]);

/**
 * Similarity 0..1 between two team names.
 * - Returns 0 whenever gender / age group / reserve qualifiers differ.
 * - Prevents distinct clubs sharing multi-word prefixes with conflicting city/distinguishing tokens
 *   (e.g. Red Star Belgrade vs Red Star Paris, Red Bull Salzburg vs Red Bull Leipzig, Barcelona vs Barcelona SC).
 */
export function teamSimilarity(a: string, b: string): number {
  const qa = extractTeamQualifiers(a);
  const qb = extractTeamQualifiers(b);
  if (!sameQualifiers(qa.qualifiers, qb.qualifiers)) return 0;

  const na = canonicalTeamName(a);
  const nb = canonicalTeamName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  // Explicit guard for Barcelona vs Barcelona SC
  if (
    (na === 'barcelona' && nb === 'barcelona sportingclubec') ||
    (nb === 'barcelona' && na === 'barcelona sportingclubec')
  ) {
    return 0.25;
  }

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
      // Multi-initial tennis/individual name matching: e.g. "Gokpinar H. C." vs "Halil Can Gokpinar"
      const allExtrasCovered = extras.every((ex) => initShorter.some((ini) => ex.startsWith(ini)));
      const allInitsCovered = initShorter.every((ini) => extras.some((ex) => ex.startsWith(ini)));
      if (allExtrasCovered && allInitsCovered) return 0.84;
      if (allExtrasCovered || allInitsCovered) return 0.76;
    }
    if (extras.every((t) => GENERIC_CLUB_WORDS.has(t))) {
      return Math.min(0.96, 0.8 + (shorter.length / longer.length) * 0.16);
    }
    return 0.4;
  }

  const setA = new Set(ta);
  const setB = new Set(tb);
  let overlap = 0;
  for (const t of ta) if (setB.has(t)) overlap++;
  if (overlap === 0) return 0;

  // Conflicting non-generic tokens on BOTH sides (e.g. "Red Star Belgrade" vs "Red Star Paris",
  // "Red Bull Salzburg" vs "Red Bull Leipzig") -> distinct clubs even when 2+ prefix words overlap.
  const uniqueNonGenericA = ta.filter((t) => !setB.has(t) && !GENERIC_CLUB_WORDS.has(t));
  const uniqueNonGenericB = tb.filter((t) => !setA.has(t) && !GENERIC_CLUB_WORDS.has(t));
  if (uniqueNonGenericA.length > 0 && uniqueNonGenericB.length > 0) {
    return Math.min(0.35, overlap / (ta.length + tb.length));
  }

  return (2 * overlap) / (ta.length + tb.length);
}

export const TEAM_MATCH_THRESHOLD = 0.6;

/** True when both orderings of the home/away pair match with qualifier safety. */
export function isSameMatchup(homeA: string, awayA: string, homeB: string, awayB: string): boolean {
  return (
    teamSimilarity(homeA, homeB) >= TEAM_MATCH_THRESHOLD &&
    teamSimilarity(awayA, awayB) >= TEAM_MATCH_THRESHOLD
  );
}

/** True when the same two teams appear with home/away swapped. */
export function isReversedMatchup(homeA: string, awayA: string, homeB: string, awayB: string): boolean {
  return isSameMatchup(homeA, awayA, awayB, homeB);
}

export interface ContextMatchupResult {
  status: 'MATCH' | 'REVERSED' | 'AMBIGUOUS' | 'NO_MATCH';
  confidence: number;
  reason: string;
}

/**
 * Stage 3 competition- & context-aware matchup comparator (S3-8).
 * Detects exact matchups, swapped home/away matchups, competition-country conflicts,
 * and ambiguous near-matches.
 */
export function matchMatchupsWithContext(params: {
  sportA: string;
  competitionA: string;
  homeA: string;
  awayA: string;
  sportB: string;
  competitionB: string;
  homeB: string;
  awayB: string;
}): ContextMatchupResult {
  if (
    params.sportA.toLowerCase() !== params.sportB.toLowerCase() &&
    params.sportA.toLowerCase() !== 'unknown' &&
    params.sportB.toLowerCase() !== 'unknown'
  ) {
    return {
      status: 'NO_MATCH',
      confidence: 0,
      reason: `Sport mismatch (${params.sportA} vs ${params.sportB}).`,
    };
  }

  const hSim = teamSimilarity(params.homeA, params.homeB);
  const aSim = teamSimilarity(params.awayA, params.awayB);
  const revH = teamSimilarity(params.homeA, params.awayB);
  const revA = teamSimilarity(params.awayA, params.homeB);

  const directMin = Math.min(hSim, aSim);
  const reverseMin = Math.min(revH, revA);

  if (directMin >= TEAM_MATCH_THRESHOLD && reverseMin >= TEAM_MATCH_THRESHOLD) {
    return {
      status: 'AMBIGUOUS',
      confidence: directMin,
      reason: 'Both direct and reversed pairings meet similarity threshold.',
    };
  }

  if (directMin >= TEAM_MATCH_THRESHOLD) {
    return {
      status: 'MATCH',
      confidence: Number(((hSim + aSim) / 2).toFixed(3)),
      reason: `Matched ${params.homeA} vs ${params.awayA} directly.`,
    };
  }

  if (reverseMin >= TEAM_MATCH_THRESHOLD) {
    return {
      status: 'REVERSED',
      confidence: Number(((revH + revA) / 2).toFixed(3)),
      reason: `Reversed home/away pairing detected (${params.homeA} vs ${params.awayA} vs ${params.homeB} vs ${params.awayB}).`,
    };
  }

  const partial = Math.max(directMin, reverseMin);
  if (partial >= 0.4 && Math.max(hSim, aSim) >= 0.85) {
    return {
      status: 'AMBIGUOUS',
      confidence: partial,
      reason: `Partial matchup conflict (${params.homeA} vs ${params.awayA} against ${params.homeB} vs ${params.awayB}).`,
    };
  }

  return {
    status: 'NO_MATCH',
    confidence: partial,
    reason: 'Teams do not match.',
  };
}

export function deterministicTeamId(sport: string, rawTeamName: string): string {
  const key = `${sport.toLowerCase()}::${canonicalTeamKey(rawTeamName)}`;
  return `tm_${crypto.createHash('sha1').update(key).digest('hex').slice(0, 14)}`;
}

/**
 * Builds canonical event key using sport + normalized competition + kickoff UTC hour bucket
 * (or Lagos dateKey fallback when UTC bucket unavailable) + sorted or directional canonical team IDs.
 */
export function buildCanonicalEventKey(params: {
  sport: string;
  competitionNormalized: string;
  kickoffUtc: string | null;
  dateKey: string;
  homeTeamId: string;
  awayTeamId: string;
}): string {
  const bucket = params.kickoffUtc ? params.kickoffUtc.slice(0, 13) : params.dateKey;
  const compNorm = params.competitionNormalized.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'general';
  return `${params.sport.toLowerCase()}::${compNorm}::${bucket}::${params.homeTeamId}::${params.awayTeamId}`;
}

export async function resolveAndPersistTeamIdentity(params: {
  sport: string;
  rawName: string;
  competitionHint?: string;
  countryHint?: string;
}): Promise<{ teamId: string; canonicalName: string }> {
  const canonicalName = canonicalTeamKey(params.rawName) || params.rawName.toLowerCase().trim();
  const teamId = deterministicTeamId(params.sport, params.rawName);
  const aliasNorm = normalizeTeamName(params.rawName) || canonicalName;

  if (!isPostgresConfigured()) {
    return { teamId, canonicalName };
  }

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO teams (id, canonical_name, sport, country, qualifiers_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (canonical_name, sport) DO NOTHING`
    )
    .run(
      teamId,
      canonicalName,
      params.sport,
      params.countryHint ?? null,
      JSON.stringify(extractTeamQualifiers(params.rawName).qualifiers),
      now
    );

  const row = (await db
    .prepare(`SELECT id FROM teams WHERE canonical_name = ? AND sport = ?`)
    .get(canonicalName, params.sport)) as { id: string } | undefined;
  const resolvedId = row?.id ?? teamId;

  const aliasId = `al_${crypto
    .createHash('sha1')
    .update(`${resolvedId}::${aliasNorm}::${params.sport}`)
    .digest('hex')
    .slice(0, 14)}`;

  await db
    .prepare(
      `INSERT INTO team_aliases (id, team_id, alias_normalized, sport, competition_hint, country_hint, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (alias_normalized, sport, team_id) DO NOTHING`
    )
    .run(
      aliasId,
      resolvedId,
      aliasNorm,
      params.sport,
      params.competitionHint ?? null,
      params.countryHint ?? null,
      now
    );

  return { teamId: resolvedId, canonicalName };
}
