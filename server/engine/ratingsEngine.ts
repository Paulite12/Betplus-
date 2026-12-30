import type {
  AnalyzedPrediction,
  NonFootballMatchRatingDetail,
  RatingsLeagueSummary,
} from '../../src/types/prediction';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import { ensureRatingsSchema } from '../migrations/ratingsStore';

export const DEFAULT_RATINGS_MAX_AGE_DAYS = 120;
const RATINGS_CACHE_TTL_MS = 60 * 60 * 1000;
const RATINGS_SUMMARY_CACHE_TTL_MS = 15 * 60 * 1000;

export function getRatingsMaxAgeDays(): number {
  const raw = process.env.RATINGS_MAX_AGE_DAYS;
  if (!raw) return DEFAULT_RATINGS_MAX_AGE_DAYS;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 730) {
    return Math.round(parsed);
  }
  return DEFAULT_RATINGS_MAX_AGE_DAYS;
}

export interface PersistedEntityRating {
  entityKey: string;
  sport: string;
  leagueKey: string;
  entityType: 'player' | 'team';
  canonicalName: string;
  strictNormName: string;
  aliases: string[];
  eloRating: number;
  surfaceRatings: Record<string, number>;
  matchesPlayed: number;
  lastMatchDate: string | null;
  sourceName: string;
  sourceLicense: string;
  updatedAt: string;
}

export interface RatingUpdateResult {
  leagueKey: string;
  sourceName: string;
  matchesSeen: number;
  matchesApplied: number;
  entitiesUpdated: number;
  skippedReason?: string;
}

export interface RatingPoolIndex {
  byLeagueKey: Map<string, PersistedEntityRating[]>;
  byExactNorm: Map<string, PersistedEntityRating[]>;
  bySurnameInitial: Map<string, PersistedEntityRating[]>;
  loadedAtMs: number;
}

let cachedPool: RatingPoolIndex | null = null;
let cachedLeagueSummary: { data: RatingsLeagueSummary[]; expiresAt: number } | null = null;

export function invalidateRatingsCache(): void {
  cachedPool = null;
  cachedLeagueSummary = null;
}

export function normalizeStrictName(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseSurfaceFromCompetition(competition: string): 'hard' | 'clay' | 'grass' | null {
  const c = (competition || '').toLowerCase();
  if (c.includes('clay')) return 'clay';
  if (c.includes('grass')) return 'grass';
  if (c.includes('hard')) return 'hard';
  return null;
}

/**
 * Parses a tennis player name into strict (surname, firstInitial) tokens when
 * abbreviated (e.g. "Gakhov I.", "Larraya Guidi S. A.", "I. Gakhov") or full
 * ("Ivan Gakhov"). Returns null if ambiguous/too short.
 */
export function extractTennisNameKey(rawName: string): {
  fullNorm: string;
  surname: string;
  firstInitial: string;
  isAbbreviated: boolean;
} | null {
  const norm = normalizeStrictName(rawName);
  if (!norm) return null;
  const parts = norm.split(' ').filter(Boolean);
  if (parts.length < 2) return null;

  // Format: "i gakhov" (initial first)
  if (parts[0].length === 1 && parts[parts.length - 1].length >= 2) {
    return {
      fullNorm: norm,
      surname: parts.slice(1).join(' '),
      firstInitial: parts[0],
      isAbbreviated: true,
    };
  }

  // Format: "gakhov i" or "larraya guidi s a" (trailing single-letter initials)
  let trailingInitialIdx = parts.length;
  while (trailingInitialIdx > 1 && parts[trailingInitialIdx - 1].length === 1) {
    trailingInitialIdx -= 1;
  }
  if (trailingInitialIdx < parts.length && trailingInitialIdx >= 1) {
    const surname = parts.slice(0, trailingInitialIdx).join(' ');
    const firstInitial = parts[trailingInitialIdx];
    if (surname.length >= 2 && firstInitial.length === 1) {
      return {
        fullNorm: norm,
        surname,
        firstInitial,
        isAbbreviated: true,
      };
    }
  }

  // Full name format: "ivan gakhov" or "juan martin del potro"
  return {
    fullNorm: norm,
    surname: parts[parts.length - 1],
    firstInitial: parts[0][0],
    isAbbreviated: false,
  };
}

function addToMapList<T>(map: Map<string, T[]>, key: string, item: T): void {
  const list = map.get(key) ?? [];
  list.push(item);
  map.set(key, list);
}

export function buildRatingPoolIndex(entities: PersistedEntityRating[]): RatingPoolIndex {
  const byLeagueKey = new Map<string, PersistedEntityRating[]>();
  const byExactNorm = new Map<string, PersistedEntityRating[]>();
  const bySurnameInitial = new Map<string, PersistedEntityRating[]>();

  for (const e of entities) {
    addToMapList(byLeagueKey, e.leagueKey, e);
    const allNames = [e.strictNormName, ...e.aliases.map(normalizeStrictName)].filter(Boolean);
    const seenExact = new Set<string>();
    for (const n of allNames) {
      if (!seenExact.has(n)) {
        seenExact.add(n);
        addToMapList(byExactNorm, `${e.leagueKey}::${n}`, e);
      }
    }

    if (e.entityType === 'player') {
      const parsed = extractTennisNameKey(e.canonicalName);
      if (parsed) {
        const siKey = `${e.leagueKey}::${parsed.surname}::${parsed.firstInitial}`;
        addToMapList(bySurnameInitial, siKey, e);
        // Handle multi-word surnames like "Larraya Guidi" (with or without middle name) -> "larraya guidi::s"
        const parts = normalizeStrictName(e.canonicalName).split(' ').filter(Boolean);
        if (parts.length >= 3) {
          for (let start = 1; start <= parts.length - 2; start++) {
            const compoundSurname = parts.slice(start).join(' ');
            const siCompound = `${e.leagueKey}::${compoundSurname}::${parts[0][0]}`;
            if (siCompound !== siKey) {
              addToMapList(bySurnameInitial, siCompound, e);
            }
          }
        }
      }
    }
  }

  return { byLeagueKey, byExactNorm, bySurnameInitial, loadedAtMs: Date.now() };
}

export async function loadCachedRatingPool(opts?: {
  forceRefresh?: boolean;
}): Promise<RatingPoolIndex | null> {
  if (!isPostgresConfigured()) return null;
  if (
    !opts?.forceRefresh &&
    cachedPool &&
    Date.now() - cachedPool.loadedAtMs < RATINGS_CACHE_TTL_MS
  ) {
    return cachedPool;
  }

  try {
    const rows = (await db
      .prepare(
        `SELECT entity_key, sport, league_key, entity_type, canonical_name, strict_norm_name,
                aliases_json, elo_rating, surface_ratings_json, matches_played, last_match_date,
                source_name, source_license, updated_at
         FROM entity_ratings`
      )
      .all()) as Array<Record<string, unknown>>;

    const entities: PersistedEntityRating[] = rows.map((r) => {
      let aliases: string[] = [];
      let surfaceRatings: Record<string, number> = {};
      try {
        const pa = JSON.parse(String(r.aliases_json || '[]'));
        if (Array.isArray(pa)) aliases = pa.map(String);
      } catch {
        aliases = [];
      }
      try {
        const ps = JSON.parse(String(r.surface_ratings_json || '{}'));
        if (ps && typeof ps === 'object') surfaceRatings = ps as Record<string, number>;
      } catch {
        surfaceRatings = {};
      }
      return {
        entityKey: String(r.entity_key),
        sport: String(r.sport),
        leagueKey: String(r.league_key),
        entityType: String(r.entity_type) === 'team' ? 'team' : 'player',
        canonicalName: String(r.canonical_name),
        strictNormName: String(r.strict_norm_name),
        aliases,
        eloRating: Number(r.elo_rating ?? 1500),
        surfaceRatings,
        matchesPlayed: Number(r.matches_played ?? 0),
        lastMatchDate: r.last_match_date ? String(r.last_match_date) : null,
        sourceName: String(r.source_name || ''),
        sourceLicense: String(r.source_license || ''),
        updatedAt: String(r.updated_at || ''),
      };
    });

    cachedPool = buildRatingPoolIndex(entities);
    return cachedPool;
  } catch (err) {
    console.warn('[ratings] loadCachedRatingPool warning:', err instanceof Error ? err.message : err);
    return null;
  }
}

export function resolveRatingLeagueKey(
  sport: string,
  competition: string
): { leagueKey: string; homeAdvantage: number; isTennis: boolean } | null {
  const s = (sport || '').trim().toLowerCase();
  const c = (competition || '').trim().toLowerCase();

  if (s === 'tennis') {
    if (c.includes('wta') || c.includes('women')) {
      return { leagueKey: 'tennis_women', homeAdvantage: 0, isTennis: true };
    }
    if (c.includes('atp') || c.includes('challenger') || c.includes('itf men') || c.includes('men')) {
      return { leagueKey: 'tennis_men', homeAdvantage: 0, isTennis: true };
    }
    return null;
  }

  if (s === 'basketball') {
    if (c.includes('euroleague')) {
      return { leagueKey: 'euroleague', homeAdvantage: 65, isTennis: false };
    }
    return null;
  }

  if (s === 'ice hockey' || s === 'hockey') {
    if (c.includes('del2') || c.includes('del 2')) {
      return { leagueKey: 'del2', homeAdvantage: 55, isTennis: false };
    }
    if (/\bdel\b/.test(c)) {
      return { leagueKey: 'del', homeAdvantage: 55, isTennis: false };
    }
    return null;
  }

  return null;
}

export function matchEntityStrict(
  pool: RatingPoolIndex,
  leagueKey: string,
  rawName: string,
  isTennis: boolean
): { status: 'MATCHED'; entity: PersistedEntityRating } | { status: 'UNMATCHED' | 'AMBIGUOUS' } {
  const norm = normalizeStrictName(rawName);
  if (!norm) return { status: 'UNMATCHED' };

  const exactHits = pool.byExactNorm.get(`${leagueKey}::${norm}`) ?? [];
  if (exactHits.length === 1) return { status: 'MATCHED', entity: exactHits[0] };
  if (exactHits.length > 1) return { status: 'AMBIGUOUS' };

  if (isTennis) {
    const parsed = extractTennisNameKey(rawName);
    if (!parsed) return { status: 'UNMATCHED' };
    const siHits = pool.bySurnameInitial.get(`${leagueKey}::${parsed.surname}::${parsed.firstInitial}`) ?? [];
    if (siHits.length === 1) return { status: 'MATCHED', entity: siHits[0] };
    if (siHits.length > 1) return { status: 'AMBIGUOUS' };
  }

  return { status: 'UNMATCHED' };
}

function diffDaysIso(fromDateKey: string, toDateKey: string): number | null {
  const a = Date.parse(`${fromDateKey.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toDateKey.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

function detectSelectionDirection(
  market: string,
  selection: string,
  homeTeam: string,
  awayTeam: string
): 'HOME' | 'AWAY' | 'MATCH_WINNER_REFERENCE' {
  const m = (market || '').toLowerCase();
  const sel = normalizeStrictName(selection);
  const home = normalizeStrictName(homeTeam);
  const away = normalizeStrictName(awayTeam);

  const isHeadToHead =
    m.includes('match winner') ||
    m.includes('moneyline') ||
    m.includes('1x2') ||
    m.includes('winner');
  if (!isHeadToHead) return 'MATCH_WINNER_REFERENCE';

  if (sel === '1' || sel === 'home' || sel === 'home win' || sel === 'player 1') return 'HOME';
  if (sel === '2' || sel === 'away' || sel === 'away win' || sel === 'player 2') return 'AWAY';

  const homeTokens = home.split(' ').filter((t) => t.length >= 3);
  const awayTokens = away.split(' ').filter((t) => t.length >= 3);
  const matchesHome = homeTokens.some((t) => sel.includes(t));
  const matchesAway = awayTokens.some((t) => sel.includes(t));

  if (matchesHome && !matchesAway) return 'HOME';
  if (matchesAway && !matchesHome) return 'AWAY';
  return 'MATCH_WINNER_REFERENCE';
}

/**
 * Computes an independent zero-odds Elo probability for a single fixture using
 * persisted player/team ratings, surface/home adjustments, strict name matching,
 * and the configurable freshness gate (default 120 days).
 * NEVER reads bookmaker odds.
 */
export function evaluateMatchWithPersistedRatings(
  prediction: Pick<
    AnalyzedPrediction,
    'sport' | 'competition' | 'homeTeam' | 'awayTeam' | 'market' | 'ourSelection' | 'dateKey'
  >,
  pool: RatingPoolIndex | null,
  options?: { maxAgeDays?: number; referenceDateKey?: string }
): NonFootballMatchRatingDetail | null {
  const leagueInfo = resolveRatingLeagueKey(prediction.sport, prediction.competition);
  if (!leagueInfo) return null;

  const maxAgeDays = options?.maxAgeDays ?? getRatingsMaxAgeDays();
  const refDate = (options?.referenceDateKey || prediction.dateKey || new Date().toISOString().slice(0, 10)).slice(
    0,
    10
  );

  if (!pool || (pool.byLeagueKey.get(leagueInfo.leagueKey)?.length ?? 0) === 0) {
    return {
      matched: false,
      matchStatus: 'NO_DATASET',
      homeEntityName: null,
      awayEntityName: null,
      homeElo: null,
      awayElo: null,
      homeMatchesPlayed: null,
      awayMatchesPlayed: null,
      homeAsOfDate: null,
      awayAsOfDate: null,
      oldestAsOfDate: null,
      ageDays: null,
      maxAgeDays,
      surfaceUsed: leagueInfo.isTennis ? parseSurfaceFromCompetition(prediction.competition) : null,
      homeAdvantageApplied: leagueInfo.isTennis ? null : leagueInfo.homeAdvantage,
      pHome: null,
      pAway: null,
      selectedDirection: 'MATCH_WINNER_REFERENCE',
      independentProbability: null,
      sourceName: null,
      sourceLicense: null,
      note: `No persisted ratings found in entity_ratings for ${leagueInfo.leagueKey}. Run admin ratings seed/refresh.`,
    };
  }

  const homeMatch = matchEntityStrict(pool, leagueInfo.leagueKey, prediction.homeTeam, leagueInfo.isTennis);
  const awayMatch = matchEntityStrict(pool, leagueInfo.leagueKey, prediction.awayTeam, leagueInfo.isTennis);

  if (homeMatch.status === 'AMBIGUOUS' || awayMatch.status === 'AMBIGUOUS') {
    const which = [
      homeMatch.status === 'AMBIGUOUS' ? prediction.homeTeam : null,
      awayMatch.status === 'AMBIGUOUS' ? prediction.awayTeam : null,
    ].filter(Boolean);
    return {
      matched: false,
      matchStatus: 'AMBIGUOUS_ENTITY',
      homeEntityName: homeMatch.status === 'MATCHED' ? homeMatch.entity.canonicalName : null,
      awayEntityName: awayMatch.status === 'MATCHED' ? awayMatch.entity.canonicalName : null,
      homeElo: homeMatch.status === 'MATCHED' ? Number(homeMatch.entity.eloRating.toFixed(1)) : null,
      awayElo: awayMatch.status === 'MATCHED' ? Number(awayMatch.entity.eloRating.toFixed(1)) : null,
      homeMatchesPlayed: homeMatch.status === 'MATCHED' ? homeMatch.entity.matchesPlayed : null,
      awayMatchesPlayed: awayMatch.status === 'MATCHED' ? awayMatch.entity.matchesPlayed : null,
      homeAsOfDate: homeMatch.status === 'MATCHED' ? homeMatch.entity.lastMatchDate : null,
      awayAsOfDate: awayMatch.status === 'MATCHED' ? awayMatch.entity.lastMatchDate : null,
      oldestAsOfDate: null,
      ageDays: null,
      maxAgeDays,
      surfaceUsed: null,
      homeAdvantageApplied: leagueInfo.isTennis ? null : leagueInfo.homeAdvantage,
      pHome: null,
      pAway: null,
      selectedDirection: 'MATCH_WINNER_REFERENCE',
      independentProbability: null,
      sourceName: null,
      sourceLicense: null,
      note: `Ambiguous strict match for ${which.join(' / ')} — refusing to guess player/team identity.`,
    };
  }

  if (homeMatch.status !== 'MATCHED' || awayMatch.status !== 'MATCHED') {
    const missing = [
      homeMatch.status !== 'MATCHED' ? prediction.homeTeam : null,
      awayMatch.status !== 'MATCHED' ? prediction.awayTeam : null,
    ].filter(Boolean);
    return {
      matched: false,
      matchStatus: 'UNMATCHED_ENTITY',
      homeEntityName: homeMatch.status === 'MATCHED' ? homeMatch.entity.canonicalName : null,
      awayEntityName: awayMatch.status === 'MATCHED' ? awayMatch.entity.canonicalName : null,
      homeElo: homeMatch.status === 'MATCHED' ? Number(homeMatch.entity.eloRating.toFixed(1)) : null,
      awayElo: awayMatch.status === 'MATCHED' ? Number(awayMatch.entity.eloRating.toFixed(1)) : null,
      homeMatchesPlayed: homeMatch.status === 'MATCHED' ? homeMatch.entity.matchesPlayed : null,
      awayMatchesPlayed: awayMatch.status === 'MATCHED' ? awayMatch.entity.matchesPlayed : null,
      homeAsOfDate: homeMatch.status === 'MATCHED' ? homeMatch.entity.lastMatchDate : null,
      awayAsOfDate: awayMatch.status === 'MATCHED' ? awayMatch.entity.lastMatchDate : null,
      oldestAsOfDate: null,
      ageDays: null,
      maxAgeDays,
      surfaceUsed: leagueInfo.isTennis ? parseSurfaceFromCompetition(prediction.competition) : null,
      homeAdvantageApplied: leagueInfo.isTennis ? null : leagueInfo.homeAdvantage,
      pHome: null,
      pAway: null,
      selectedDirection: 'MATCH_WINNER_REFERENCE',
      independentProbability: null,
      sourceName:
        homeMatch.status === 'MATCHED'
          ? homeMatch.entity.sourceName
          : awayMatch.status === 'MATCHED'
            ? awayMatch.entity.sourceName
            : null,
      sourceLicense:
        homeMatch.status === 'MATCHED'
          ? homeMatch.entity.sourceLicense
          : awayMatch.status === 'MATCHED'
            ? awayMatch.entity.sourceLicense
            : null,
      note: `Unmatched entity (${missing.join(', ')}) under strict matching — no probability computed.`,
    };
  }

  const home = homeMatch.entity;
  const away = awayMatch.entity;
  const dates = [home.lastMatchDate, away.lastMatchDate].filter((d): d is string => Boolean(d)).sort();
  const oldestAsOfDate = dates[0] ?? null;
  const ageDays = oldestAsOfDate ? diffDaysIso(oldestAsOfDate, refDate) : null;
  const isStale = ageDays === null || ageDays > maxAgeDays;

  const surface = leagueInfo.isTennis ? parseSurfaceFromCompetition(prediction.competition) : null;
  const sourceName =
    home.sourceName === away.sourceName
      ? home.sourceName
      : `${home.sourceName} / ${away.sourceName}`;
  const sourceLicense =
    home.sourceLicense === away.sourceLicense
      ? home.sourceLicense
      : `${home.sourceLicense} / ${away.sourceLicense}`;

  if (isStale) {
    return {
      matched: true,
      matchStatus: 'STALE',
      homeEntityName: home.canonicalName,
      awayEntityName: away.canonicalName,
      homeElo: Number(home.eloRating.toFixed(1)),
      awayElo: Number(away.eloRating.toFixed(1)),
      homeMatchesPlayed: home.matchesPlayed,
      awayMatchesPlayed: away.matchesPlayed,
      homeAsOfDate: home.lastMatchDate,
      awayAsOfDate: away.lastMatchDate,
      oldestAsOfDate,
      ageDays,
      maxAgeDays,
      surfaceUsed: surface,
      homeAdvantageApplied: leagueInfo.isTennis ? null : leagueInfo.homeAdvantage,
      pHome: null,
      pAway: null,
      selectedDirection: 'MATCH_WINNER_REFERENCE',
      independentProbability: null,
      sourceName,
      sourceLicense,
      note: `Stale ratings (oldest as-of ${oldestAsOfDate ?? 'unknown'}, ${ageDays ?? '?'}d > ${maxAgeDays}d limit). Probability withheld.`,
    };
  }

  // Zero-odds Elo effective ratings with surface blend (tennis) or home advantage (basketball/hockey)
  let effHome = home.eloRating;
  let effAway = away.eloRating;
  let surfaceUsed: string | null = null;
  let homeAdvantageApplied: number | null = null;

  if (leagueInfo.isTennis) {
    if (surface && (home.surfaceRatings[surface] !== undefined || away.surfaceRatings[surface] !== undefined)) {
      const hSurf = home.surfaceRatings[surface] ?? home.eloRating;
      const aSurf = away.surfaceRatings[surface] ?? away.eloRating;
      effHome = 0.65 * home.eloRating + 0.35 * hSurf;
      effAway = 0.65 * away.eloRating + 0.35 * aSurf;
      surfaceUsed = surface;
    }
  } else {
    effHome += leagueInfo.homeAdvantage;
    homeAdvantageApplied = leagueInfo.homeAdvantage;
  }

  const pHome = 1 / (1 + Math.pow(10, -(effHome - effAway) / 400));
  const pAway = 1 - pHome;
  const selectedDirection = detectSelectionDirection(
    prediction.market,
    prediction.ourSelection,
    prediction.homeTeam,
    prediction.awayTeam
  );
  const independentProbability =
    selectedDirection === 'HOME'
      ? Number(pHome.toFixed(4))
      : selectedDirection === 'AWAY'
        ? Number(pAway.toFixed(4))
        : Number(pHome.toFixed(4));

  return {
    matched: true,
    matchStatus: 'MATCHED',
    homeEntityName: home.canonicalName,
    awayEntityName: away.canonicalName,
    homeElo: Number(home.eloRating.toFixed(1)),
    awayElo: Number(away.eloRating.toFixed(1)),
    homeMatchesPlayed: home.matchesPlayed,
    awayMatchesPlayed: away.matchesPlayed,
    homeAsOfDate: home.lastMatchDate,
    awayAsOfDate: away.lastMatchDate,
    oldestAsOfDate,
    ageDays,
    maxAgeDays,
    surfaceUsed,
    homeAdvantageApplied,
    pHome: Number(pHome.toFixed(4)),
    pAway: Number(pAway.toFixed(4)),
    selectedDirection,
    independentProbability,
    sourceName,
    sourceLicense,
    note: leagueInfo.isTennis
      ? `Zero-odds Elo${surfaceUsed ? ` (65% overall / 35% ${surfaceUsed})` : ''} as of ${oldestAsOfDate}.`
      : `Zero-odds Elo (+${leagueInfo.homeAdvantage} home advantage) as of ${oldestAsOfDate}.`,
  };
}

// ============================================================
// Seed & Incremental Live Feed Updaters (zero odds, idempotent)
// ============================================================

interface RawEloMatch {
  matchKey: string;
  date: string; // YYYY-MM-DD
  homeName: string;
  awayName: string;
  homeWon: boolean;
  margin?: number;
  surface?: 'hard' | 'clay' | 'grass';
  sourceName: string;
  sourceLicense: string;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function formatYyyymmdd(s: string): string | null {
  const digits = (s || '').replace(/[^0-9]/g, '');
  if (digits.length < 8) return null;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

async function fetchTextSafe(url: string, timeoutMs = 20000): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 15000): Promise<T | null> {
  const text = await fetchTextSafe(url, timeoutMs);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function fetchSackmannTennisMatches(urls: Array<{ url: string; sourceName: string; tierTag: string }>): Promise<RawEloMatch[]> {
  const matches: RawEloMatch[] = [];
  for (const item of urls) {
    const text = await fetchTextSafe(item.url);
    if (!text) continue;
    const lines = text.trim().split('\n');
    if (lines.length < 2) continue;
    const header = parseCsvLine(lines[0]);
    const idxTourney = header.indexOf('tourney_id');
    const idxMatchNum = header.indexOf('match_num');
    const idxDate = header.indexOf('tourney_date');
    const idxSurface = header.indexOf('surface');
    const idxWinner = header.indexOf('winner_name');
    const idxLoser = header.indexOf('loser_name');
    if (idxDate < 0 || idxWinner < 0 || idxLoser < 0) continue;

    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const date = formatYyyymmdd(cols[idxDate] || '');
      const winner = (cols[idxWinner] || '').trim();
      const loser = (cols[idxLoser] || '').trim();
      if (!date || !winner || !loser) continue;
      const surfRaw = (cols[idxSurface] || '').toLowerCase();
      const surface: 'hard' | 'clay' | 'grass' | undefined =
        surfRaw === 'clay' || surfRaw === 'grass' || surfRaw === 'hard' ? surfRaw : undefined;
      const tourneyId = (cols[idxTourney] || item.tierTag).trim();
      const matchNum = (cols[idxMatchNum] || String(i)).trim();
      matches.push({
        matchKey: `sackmann:${item.tierTag}:${tourneyId}:${matchNum}:${normalizeStrictName(winner)}:${normalizeStrictName(loser)}`,
        date,
        homeName: winner,
        awayName: loser,
        homeWon: true,
        surface,
        sourceName: item.sourceName,
        sourceLicense: 'CC BY-NC-SA 4.0',
      });
    }
  }
  return matches;
}

async function fetchEspnTennisLiveMatches(tour: 'atp' | 'wta'): Promise<RawEloMatch[]> {
  const url = `https://site.api.espn.com/apis/site/v2/sports/tennis/${tour}/scoreboard`;
  const data = await fetchJsonSafe<{
    events?: Array<{
      groupings?: Array<{
        competitions?: Array<{
          id?: string;
          date?: string;
          type?: { slug?: string; text?: string };
          status?: { type?: { completed?: boolean } };
          competitors?: Array<{ athlete?: { displayName?: string }; winner?: boolean }>;
        }>;
      }>;
    }>;
  }>(url);
  if (!data?.events) return [];

  const matches: RawEloMatch[] = [];
  for (const ev of data.events) {
    for (const grp of ev.groupings ?? []) {
      for (const comp of grp.competitions ?? []) {
        if (!comp.status?.type?.completed) continue;
        const slug = (comp.type?.slug || comp.type?.text || '').toLowerCase();
        if (slug.includes('double')) continue;
        const players = comp.competitors ?? [];
        if (players.length !== 2) continue;
        const p1 = players[0];
        const p2 = players[1];
        const n1 = p1.athlete?.displayName?.trim();
        const n2 = p2.athlete?.displayName?.trim();
        if (!n1 || !n2 || typeof p1.winner !== 'boolean' || p1.winner === p2.winner) continue;
        const date = (comp.date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        matches.push({
          matchKey: `espn:${tour}:${comp.id || `${date}:${normalizeStrictName(n1)}:${normalizeStrictName(n2)}`}`,
          date,
          homeName: n1,
          awayName: n2,
          homeWon: p1.winner,
          sourceName: `ESPN ${tour.toUpperCase()} Scoreboard`,
          sourceLicense: 'Public ESPN scoreboard feed (research/live update)',
        });
      }
    }
  }
  return matches;
}

async function fetchOpenLigaDbMatches(league: 'del' | 'del2', seasons: number[]): Promise<RawEloMatch[]> {
  const matches: RawEloMatch[] = [];
  for (const season of seasons) {
    const data = await fetchJsonSafe<
      Array<{
        matchID?: number;
        matchDateTime?: string;
        matchIsFinished?: boolean;
        team1?: { teamName?: string };
        team2?: { teamName?: string };
        matchResults?: Array<{ pointsTeam1?: number; pointsTeam2?: number; resultTypeID?: number }>;
      }>
    >(`https://api.openligadb.de/getmatchdata/${league}/${season}`);
    if (!Array.isArray(data)) continue;

    for (const m of data) {
      if (!m.matchIsFinished) continue;
      const t1 = m.team1?.teamName?.trim();
      const t2 = m.team2?.teamName?.trim();
      const date = (m.matchDateTime || '').slice(0, 10);
      if (!t1 || !t2 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const results = m.matchResults ?? [];
      const finalRes =
        results.find((r) => r.resultTypeID === 2) ?? results[results.length - 1];
      if (!finalRes) continue;
      const s1 = Number(finalRes.pointsTeam1);
      const s2 = Number(finalRes.pointsTeam2);
      if (!Number.isFinite(s1) || !Number.isFinite(s2) || s1 === s2) continue;
      matches.push({
        matchKey: `openligadb:${league}:${season}:${m.matchID ?? `${date}:${normalizeStrictName(t1)}:${normalizeStrictName(t2)}`}`,
        date,
        homeName: t1,
        awayName: t2,
        homeWon: s1 > s2,
        margin: Math.abs(s1 - s2),
        sourceName: `OpenLigaDB (${league.toUpperCase()})`,
        sourceLicense: 'ODbL 1.0 (attribution: openligadb.de)',
      });
    }
  }
  return matches;
}

async function fetchEuroLeagueMatches(seasons: string[]): Promise<RawEloMatch[]> {
  const matches: RawEloMatch[] = [];
  for (const s of seasons) {
    const data = await fetchJsonSafe<{
      data?: Array<{
        gameCode?: number;
        date?: string;
        played?: boolean;
        local?: { club?: { name?: string }; score?: number };
        road?: { club?: { name?: string }; score?: number };
      }>;
    }>(`https://api-live.euroleague.net/v2/competitions/E/seasons/${s}/games`);
    const games = data?.data ?? [];
    for (const g of games) {
      if (!g.played) continue;
      const hName = g.local?.club?.name?.trim();
      const aName = g.road?.club?.name?.trim();
      const hScore = Number(g.local?.score);
      const aScore = Number(g.road?.score);
      const date = (g.date || '').slice(0, 10);
      if (!hName || !aName || !Number.isFinite(hScore) || !Number.isFinite(aScore) || hScore === aScore) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      matches.push({
        matchKey: `euroleague:${s}:${g.gameCode ?? `${date}:${normalizeStrictName(hName)}:${normalizeStrictName(aName)}`}`,
        date,
        homeName: hName,
        awayName: aName,
        homeWon: hScore > aScore,
        margin: Math.abs(hScore - aScore),
        sourceName: 'api-live.euroleague.net (v2)',
        sourceLicense: 'Unofficial internal feed (Euroleague Ventures SA)',
      });
    }
  }
  return matches;
}

async function applyMatchesIncrementally(params: {
  sport: string;
  leagueKey: string;
  entityType: 'player' | 'team';
  homeAdvantage: number;
  kBase: number;
  marginAdjusted: boolean;
  matches: RawEloMatch[];
}): Promise<RatingUpdateResult> {
  const { sport, leagueKey, entityType, homeAdvantage, kBase, marginAdjusted } = params;
  const sorted = [...params.matches].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) {
    return { leagueKey, sourceName: leagueKey, matchesSeen: 0, matchesApplied: 0, entitiesUpdated: 0 };
  }

  // Load already applied match keys for this league (single lean query)
  const appliedRows = (await db
    .prepare(`SELECT match_key FROM rating_matches_applied WHERE league_key = ?`)
    .all(leagueKey)) as Array<{ match_key?: string }>;
  const appliedSet = new Set(appliedRows.map((r) => String(r.match_key)));

  const newMatches = sorted.filter((m) => !appliedSet.has(m.matchKey));
  if (newMatches.length === 0) {
    return {
      leagueKey,
      sourceName: sorted[sorted.length - 1].sourceName,
      matchesSeen: sorted.length,
      matchesApplied: 0,
      entitiesUpdated: 0,
    };
  }

  // Load current entities for this league
  const existingRows = (await db
    .prepare(
      `SELECT entity_key, sport, league_key, entity_type, canonical_name, strict_norm_name,
              aliases_json, elo_rating, surface_ratings_json, matches_played, last_match_date,
              source_name, source_license, updated_at
       FROM entity_ratings WHERE league_key = ?`
    )
    .all(leagueKey)) as Array<Record<string, unknown>>;

  const entitiesByNorm = new Map<string, PersistedEntityRating>();
  for (const r of existingRows) {
    const ent: PersistedEntityRating = {
      entityKey: String(r.entity_key),
      sport: String(r.sport),
      leagueKey: String(r.league_key),
      entityType: String(r.entity_type) === 'team' ? 'team' : 'player',
      canonicalName: String(r.canonical_name),
      strictNormName: String(r.strict_norm_name),
      aliases: (() => {
        try {
          const p = JSON.parse(String(r.aliases_json || '[]'));
          return Array.isArray(p) ? p.map(String) : [];
        } catch {
          return [];
        }
      })(),
      eloRating: Number(r.elo_rating ?? 1500),
      surfaceRatings: (() => {
        try {
          const p = JSON.parse(String(r.surface_ratings_json || '{}'));
          return p && typeof p === 'object' ? (p as Record<string, number>) : {};
        } catch {
          return {};
        }
      })(),
      matchesPlayed: Number(r.matches_played ?? 0),
      lastMatchDate: r.last_match_date ? String(r.last_match_date) : null,
      sourceName: String(r.source_name || ''),
      sourceLicense: String(r.source_license || ''),
      updatedAt: String(r.updated_at || ''),
    };
    entitiesByNorm.set(ent.strictNormName, ent);
  }

  const now = new Date().toISOString();
  const dirtyKeys = new Set<string>();
  const toInsertMatches: Array<{ matchKey: string; date: string; sourceName: string }> = [];

  const getOrCreate = (rawName: string, sourceName: string, sourceLicense: string): PersistedEntityRating => {
    const norm = normalizeStrictName(rawName);
    let ent = entitiesByNorm.get(norm);
    if (!ent) {
      ent = {
        entityKey: `${sport.toLowerCase().replace(/\s+/g, '_')}:${leagueKey}:${entityType}:${norm}`,
        sport,
        leagueKey,
        entityType,
        canonicalName: rawName.trim(),
        strictNormName: norm,
        aliases: [],
        eloRating: 1500,
        surfaceRatings: {},
        matchesPlayed: 0,
        lastMatchDate: null,
        sourceName,
        sourceLicense,
        updatedAt: now,
      };
      entitiesByNorm.set(norm, ent);
    }
    return ent;
  };

  for (const m of newMatches) {
    if (appliedSet.has(m.matchKey)) continue;
    const homeNorm = normalizeStrictName(m.homeName);
    const awayNorm = normalizeStrictName(m.awayName);
    if (!homeNorm || !awayNorm || homeNorm === awayNorm) continue;

    appliedSet.add(m.matchKey);
    const home = getOrCreate(m.homeName, m.sourceName, m.sourceLicense);
    const away = getOrCreate(m.awayName, m.sourceName, m.sourceLicense);

    const pHome = 1 / (1 + Math.pow(10, -(home.eloRating + homeAdvantage - away.eloRating) / 400));
    const yHome = m.homeWon ? 1 : 0;
    const mult =
      marginAdjusted && m.margin && m.margin > 0 ? Math.min(2.0, Math.log(m.margin + 1) * 0.75 + 0.6) : 1.0;
    const delta = kBase * mult * (yHome - pHome);

    home.eloRating += delta;
    away.eloRating -= delta;

    if (m.surface) {
      const hs = home.surfaceRatings[m.surface] ?? 1500;
      const as = away.surfaceRatings[m.surface] ?? 1500;
      const psHome = 1 / (1 + Math.pow(10, -(hs - as) / 400));
      const sd = kBase * (yHome - psHome);
      home.surfaceRatings[m.surface] = hs + sd;
      away.surfaceRatings[m.surface] = as - sd;
    }

    home.matchesPlayed += 1;
    away.matchesPlayed += 1;
    if (!home.lastMatchDate || m.date > home.lastMatchDate) {
      home.lastMatchDate = m.date;
      home.sourceName = m.sourceName;
      home.sourceLicense = m.sourceLicense;
    }
    if (!away.lastMatchDate || m.date > away.lastMatchDate) {
      away.lastMatchDate = m.date;
      away.sourceName = m.sourceName;
      away.sourceLicense = m.sourceLicense;
    }
    home.updatedAt = now;
    away.updatedAt = now;

    dirtyKeys.add(home.strictNormName);
    dirtyKeys.add(away.strictNormName);
    toInsertMatches.push({ matchKey: m.matchKey, date: m.date, sourceName: m.sourceName });
  }

  // Persist dirty entities in chunks
  const dirtyEntities = Array.from(dirtyKeys)
    .map((k) => entitiesByNorm.get(k)!)
    .filter(Boolean);

  const CHUNK = 400;
  for (let i = 0; i < dirtyEntities.length; i += CHUNK) {
    const slice = dirtyEntities.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const paramsArr: unknown[] = [];
    for (const e of slice) {
      paramsArr.push(
        e.entityKey,
        e.sport,
        e.leagueKey,
        e.entityType,
        e.canonicalName,
        e.strictNormName,
        JSON.stringify(e.aliases),
        Number(e.eloRating.toFixed(2)),
        JSON.stringify(
          Object.fromEntries(
            Object.entries(e.surfaceRatings).map(([k, v]) => [k, Number(v.toFixed(2))])
          )
        ),
        e.matchesPlayed,
        e.lastMatchDate,
        e.sourceName,
        e.sourceLicense,
        e.updatedAt
      );
    }
    await db
      .prepare(
        `INSERT INTO entity_ratings (
           entity_key, sport, league_key, entity_type, canonical_name, strict_norm_name,
           aliases_json, elo_rating, surface_ratings_json, matches_played, last_match_date,
           source_name, source_license, updated_at
         ) VALUES ${placeholders}
         ON CONFLICT (entity_key) DO UPDATE SET
           canonical_name = excluded.canonical_name,
           elo_rating = excluded.elo_rating,
           surface_ratings_json = excluded.surface_ratings_json,
           matches_played = excluded.matches_played,
           last_match_date = excluded.last_match_date,
           source_name = excluded.source_name,
           source_license = excluded.source_license,
           updated_at = excluded.updated_at`
      )
      .run(...paramsArr);
  }

  // Persist applied match keys in chunks
  const MCHUNK = 1000;
  for (let i = 0; i < toInsertMatches.length; i += MCHUNK) {
    const slice = toInsertMatches.slice(i, i + MCHUNK);
    const placeholders = slice.map(() => '(?, ?, ?, ?, ?)').join(', ');
    const paramsArr: unknown[] = [];
    for (const m of slice) {
      paramsArr.push(m.matchKey, leagueKey, m.date, m.sourceName, now);
    }
    await db
      .prepare(
        `INSERT INTO rating_matches_applied (match_key, league_key, match_date, source_name, applied_at)
         VALUES ${placeholders}
         ON CONFLICT (match_key) DO NOTHING`
      )
      .run(...paramsArr);
  }

  return {
    leagueKey,
    sourceName: sorted[sorted.length - 1].sourceName,
    matchesSeen: sorted.length,
    matchesApplied: toInsertMatches.length,
    entitiesUpdated: dirtyEntities.length,
  };
}

let inFlightRefresh: Promise<{ results: RatingUpdateResult[]; summary: RatingsLeagueSummary[] }> | null = null;
let lastSeedState: {
  status: 'idle' | 'running' | 'done' | 'error';
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  currentLeague: string | null;
} = {
  status: 'idle',
  startedAt: null,
  finishedAt: null,
  error: null,
  currentLeague: null,
};

export function getRatingsSeedState() {
  return { ...lastSeedState };
}

export async function refreshEntityRatings(options?: {
  includeHistoricalSeed?: boolean;
}): Promise<{ results: RatingUpdateResult[]; summary: RatingsLeagueSummary[] }> {
  if (!isPostgresConfigured()) {
    return { results: [], summary: [] };
  }
  if (inFlightRefresh) {
    return inFlightRefresh;
  }
  lastSeedState = {
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    currentLeague: 'init',
  };
  inFlightRefresh = runRefreshEntityRatings(options)
    .then((out) => {
      lastSeedState = {
        status: 'done',
        startedAt: lastSeedState.startedAt,
        finishedAt: new Date().toISOString(),
        error: null,
        currentLeague: null,
      };
      return out;
    })
    .catch((err) => {
      lastSeedState = {
        status: 'error',
        startedAt: lastSeedState.startedAt,
        finishedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
        currentLeague: lastSeedState.currentLeague,
      };
      throw err;
    })
    .finally(() => {
      inFlightRefresh = null;
    });
  return inFlightRefresh;
}

async function runRefreshEntityRatings(options?: {
  includeHistoricalSeed?: boolean;
}): Promise<{ results: RatingUpdateResult[]; summary: RatingsLeagueSummary[] }> {
  await ensureRatingsSchema();
  const includeSeed = options?.includeHistoricalSeed === true;
  const results: RatingUpdateResult[] = [];

  // 1. Ice Hockey: OpenLigaDB DEL & DEL2 (ODbL 1.0) — run fast leagues first
  const seasons = includeSeed ? [2025, 2026] : [2026];
  for (const league of ['del', 'del2'] as const) {
    lastSeedState.currentLeague = league;
    const hMatches = await fetchOpenLigaDbMatches(league, seasons);
    results.push(
      await applyMatchesIncrementally({
        sport: 'Ice Hockey',
        leagueKey: league,
        entityType: 'team',
        homeAdvantage: 55,
        kBase: 22,
        marginAdjusted: true,
        matches: hMatches,
      })
    );
    invalidateRatingsCache();
  }

  // 2. Basketball: EuroLeague v2 (strictly opt-in via EUROLEAGUE_LIVE_FEED_ENABLED=true)
  if (String(process.env.EUROLEAGUE_LIVE_FEED_ENABLED || '').toLowerCase() === 'true') {
    lastSeedState.currentLeague = 'euroleague';
    const euSeasons = includeSeed ? ['E2024', 'E2025', 'E2026'] : ['E2026'];
    const euMatches = await fetchEuroLeagueMatches(euSeasons);
    results.push(
      await applyMatchesIncrementally({
        sport: 'Basketball',
        leagueKey: 'euroleague',
        entityType: 'team',
        homeAdvantage: 65,
        kBase: 22,
        marginAdjusted: true,
        matches: euMatches,
      })
    );
    invalidateRatingsCache();
  } else {
    results.push({
      leagueKey: 'euroleague',
      sourceName: 'api-live.euroleague.net (v2)',
      matchesSeen: 0,
      matchesApplied: 0,
      entitiesUpdated: 0,
      skippedReason: 'Disabled (set EUROLEAGUE_LIVE_FEED_ENABLED=true to enable opt-in feed).',
    });
  }

  // 3. Tennis Women (WTA + ITF Women 2024–2026 archive + live ESPN WTA scoreboard)
  lastSeedState.currentLeague = 'tennis_women';
  const womenMatches: RawEloMatch[] = [];
  if (includeSeed) {
    womenMatches.push(
      ...(await fetchSackmannTennisMatches([
        { url: 'https://raw.githubusercontent.com/Aneeshers/tennis-sackmann-archive/main/wta/wta_matches_2024.csv', sourceName: 'Aneeshers/tennis-sackmann-archive (WTA)', tierTag: 'wta' },
        { url: 'https://raw.githubusercontent.com/Aneeshers/tennis-sackmann-archive/main/wta/wta_matches_2025.csv', sourceName: 'Aneeshers/tennis-sackmann-archive (WTA)', tierTag: 'wta' },
        { url: 'https://raw.githubusercontent.com/Aneeshers/tennis-sackmann-archive/main/wta/wta_matches_2026.csv', sourceName: 'Aneeshers/tennis-sackmann-archive (WTA)', tierTag: 'wta' },
        { url: 'https://raw.githubusercontent.com/Aneeshers/tennis-sackmann-archive/main/wta/wta_matches_qual_itf_2025.csv', sourceName: 'Aneeshers/tennis-sackmann-archive (ITF Women)', tierTag: 'itf_women' },
        { url: 'https://raw.githubusercontent.com/Aneeshers/tennis-sackmann-archive/main/wta/wta_matches_qual_itf_2026.csv', sourceName: 'Aneeshers/tennis-sackmann-archive (ITF Women)', tierTag: 'itf_women' },
      ]))
    );
  }
  womenMatches.push(...(await fetchEspnTennisLiveMatches('wta')));
  results.push(
    await applyMatchesIncrementally({
      sport: 'Tennis',
      leagueKey: 'tennis_women',
      entityType: 'player',
      homeAdvantage: 0,
      kBase: 28,
      marginAdjusted: false,
      matches: womenMatches,
    })
  );
  invalidateRatingsCache();

  // 4. Tennis Men (ATP + Challenger + ITF Men unified Elo with surface ratings)
  lastSeedState.currentLeague = 'tennis_men';
  const menMatches: RawEloMatch[] = [];
  if (includeSeed) {
    menMatches.push(
      ...(await fetchSackmannTennisMatches([
        { url: 'https://raw.githubusercontent.com/Kadantte/tennis_atp/master/atp_matches_2024.csv', sourceName: 'Kadantte/tennis_atp (ATP)', tierTag: 'atp' },
        { url: 'https://raw.githubusercontent.com/Kadantte/tennis_atp/master/atp_matches_2025.csv', sourceName: 'Kadantte/tennis_atp (ATP)', tierTag: 'atp' },
        { url: 'https://raw.githubusercontent.com/Kadantte/tennis_atp/master/atp_matches_2026.csv', sourceName: 'Kadantte/tennis_atp (ATP)', tierTag: 'atp' },
        { url: 'https://raw.githubusercontent.com/Kadantte/tennis_atp/master/atp_matches_qual_chall_2024.csv', sourceName: 'Kadantte/tennis_atp (Challenger)', tierTag: 'chall' },
        { url: 'https://raw.githubusercontent.com/Kadantte/tennis_atp/master/atp_matches_qual_chall_2025.csv', sourceName: 'Kadantte/tennis_atp (Challenger)', tierTag: 'chall' },
        { url: 'https://raw.githubusercontent.com/Kadantte/tennis_atp/master/atp_matches_qual_chall_2026.csv', sourceName: 'Kadantte/tennis_atp (Challenger)', tierTag: 'chall' },
        { url: 'https://raw.githubusercontent.com/Kadantte/tennis_atp/master/atp_matches_futures_2025.csv', sourceName: 'Kadantte/tennis_atp (ITF Men)', tierTag: 'itf_men' },
        { url: 'https://raw.githubusercontent.com/Kadantte/tennis_atp/master/atp_matches_futures_2026.csv', sourceName: 'Kadantte/tennis_atp (ITF Men)', tierTag: 'itf_men' },
      ]))
    );
  }
  menMatches.push(...(await fetchEspnTennisLiveMatches('atp')));
  results.push(
    await applyMatchesIncrementally({
      sport: 'Tennis',
      leagueKey: 'tennis_men',
      entityType: 'player',
      homeAdvantage: 0,
      kBase: 28,
      marginAdjusted: false,
      matches: menMatches,
    })
  );
  invalidateRatingsCache();

  const summary = await getRatingsLeagueSummary();
  return { results, summary };
}

export async function getRatingsLeagueSummary(opts?: {
  forceRefresh?: boolean;
}): Promise<RatingsLeagueSummary[]> {
  if (!isPostgresConfigured()) return [];
  if (
    !opts?.forceRefresh &&
    cachedLeagueSummary &&
    Date.now() < cachedLeagueSummary.expiresAt
  ) {
    return cachedLeagueSummary.data;
  }
  try {
    const maxAgeDays = getRatingsMaxAgeDays();
    const todayIso = new Date().toISOString().slice(0, 10);
    const cutoffMs = Date.parse(`${todayIso}T00:00:00Z`) - maxAgeDays * 86_400_000;
    const cutoffDate = new Date(cutoffMs).toISOString().slice(0, 10);

    const [entityRows, matchRows] = await Promise.all([
      db
        .prepare(
          `SELECT sport, league_key,
                  COUNT(*) AS entities_count,
                  MAX(last_match_date) AS latest_match_date,
                  MIN(last_match_date) AS oldest_match_date,
                  SUM(CASE WHEN last_match_date IS NULL OR last_match_date < ? THEN 1 ELSE 0 END) AS stale_count,
                  MAX(source_license) AS source_license
           FROM entity_ratings
           GROUP BY sport, league_key
           ORDER BY sport, league_key`
        )
        .all(cutoffDate) as Promise<Array<Record<string, unknown>>>,
      db
        .prepare(
          `SELECT league_key, COUNT(*) AS matches_applied
           FROM rating_matches_applied
           GROUP BY league_key`
        )
        .all() as Promise<Array<Record<string, unknown>>>,
    ]);

    const matchMap = new Map(
      matchRows.map((r) => [String(r.league_key), Number(r.matches_applied ?? 0)])
    );

    const result = entityRows.map((r) => ({
      sport: String(r.sport),
      leagueKey: String(r.league_key),
      entitiesCount: Number(r.entities_count ?? 0),
      matchesApplied: matchMap.get(String(r.league_key)) ?? 0,
      latestMatchDate: r.latest_match_date ? String(r.latest_match_date) : null,
      oldestMatchDate: r.oldest_match_date ? String(r.oldest_match_date) : null,
      staleEntitiesCount: Number(r.stale_count ?? 0),
      maxAgeDays,
      sourceLicense: String(r.source_license || ''),
    }));
    cachedLeagueSummary = { data: result, expiresAt: Date.now() + RATINGS_SUMMARY_CACHE_TTL_MS };
    return result;
  } catch (err) {
    console.warn('[ratings] getRatingsLeagueSummary warning:', err instanceof Error ? err.message : err);
    return [];
  }
}
