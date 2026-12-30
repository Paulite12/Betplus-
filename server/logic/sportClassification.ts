export type SportIdentificationStatus = 'IDENTIFIED' | 'UNKNOWN';
export type SportIdentificationConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export type Stage3SportClassificationStatus =
  | 'CLASSIFIED'
  | `UNSUPPORTED:${string}`
  | 'UNKNOWN'
  | 'AMBIGUOUS';

export interface ClassifySportInput {
  /** Priority 1: adapter explicit section-to-sport map (when section is sport-specific) */
  adapterSectionSport?: string | null;
  /** Priority 2: page breadcrumbs / category labels */
  breadcrumbs?: string[] | null;
  sportHint?: string | null;
  sectionName?: string | null;
  /** Priority 3: competition / league label */
  league?: string | null;
  competition?: string | null;
  /** Priority 4 / context helpers */
  homeTeam?: string | null;
  awayTeam?: string | null;
  fixture?: string | null;
  rawMarket?: string | null;
  rawSelection?: string | null;
}

export interface ClassifySportResult {
  sport: string;
  status: Stage3SportClassificationStatus;
  confidence: SportIdentificationConfidence;
  evidence: string[];
}

export interface SportClassificationInput extends ClassifySportInput {}

export interface SportClassificationResult {
  sport: string;
  status: SportIdentificationStatus;
  confidence: SportIdentificationConfidence;
  reason: string;
  signals: string[];
  originalHint?: string;
  originalSection?: string;
  originalLeague?: string;
}

export const SUPPORTED_SPORTS_SET = new Set([
  'Football',
  'Basketball',
  'Ice Hockey',
  'Tennis',
  'Table Tennis',
  'Volleyball',
  'Handball',
  'Baseball',
  'Rugby',
  'Field Hockey',
  'Badminton',
  'Esports',
]);

export const UNSUPPORTED_SPORTS_SET = new Set([
  'Darts',
  'Snooker',
  'Cricket',
  'MMA',
  'Boxing',
  'American Football',
  'Australian Football',
  'Gaelic Football',
  'Futsal',
  'Beach Soccer',
  'Horse Racing',
  'Formula 1',
  'Golf',
  'Cycling',
]);

const GENERIC_HINT_RE =
  /^(?:all\s+predictions?|daily\s+tips?|daily\s+odds?|homepage|home|today|banker|super\s+single|double\s+chance|over\s*\/?\s*under|free\s+\d+\s+odds?|draw\s+predictions?|home\s+win|away\s+win|btts|gg|unknown|general(?:\s+competition)?|multibet|bet\s+of\s+the\s+day|sure\s+tips)$/i;

function cleanText(v?: string | null): string {
  return (v ?? '')
    .replace(/[\u{1F300}-\u{1FAFF}\u26BD\u26BE\u26F3\u2705]/gu, ' ') // strip noisy emoji icons like ⚽ attached to non-football cards on Bet360
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCompetitionName(name: string): string {
  return cleanText(name)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^[^:]+:\s*/, (prefix) => {
      // Preserve country prefix inside normalized string without colon
      return `${prefix.replace(':', '')} `;
    })
    .replace(/[^a-z0-9.+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Exact normalized competition-to-sport dictionary (Priority 3).
 * Entries strip country prefixes too when looked up via lookupExactCompetition().
 */
const RAW_COMPETITION_DICTIONARY: Record<string, string> = {
  // Football
  'premier league': 'Football',
  'english premier league': 'Football',
  'england premier league': 'Football',
  'epl': 'Football',
  'championship': 'Football',
  'efl championship': 'Football',
  'england championship': 'Football',
  'league one': 'Football',
  'england league one': 'Football',
  'scotland league one': 'Football',
  'league two': 'Football',
  'england league two': 'Football',
  'scotland league two': 'Football',
  'scotland championship': 'Football',
  'fa cup': 'Football',
  'efl cup': 'Football',
  'carabao cup': 'Football',
  'la liga': 'Football',
  'laliga': 'Football',
  'segunda division': 'Football',
  'copa del rey': 'Football',
  'serie a': 'Football',
  'serie b': 'Football',
  'coppa italia': 'Football',
  'bundesliga': 'Football',
  '2 bundesliga': 'Football',
  '2. bundesliga': 'Football',
  '3 liga': 'Football',
  '3. liga': 'Football',
  'dfb pokal': 'Football',
  'ligue 1': 'Football',
  'ligue 2': 'Football',
  'coupe de france': 'Football',
  'eredivisie': 'Football',
  'eerste divisie': 'Football',
  'primeira liga': 'Football',
  'liga portugal': 'Football',
  'jupiler pro league': 'Football',
  'challenger pro league': 'Football',
  'superliga': 'Football',
  'super lig': 'Football',
  'superlig': 'Football',
  'greek super league': 'Football',
  'greek cup': 'Football',
  'greek cup play offs': 'Football',
  'turkish cup': 'Football',
  'turkish cup qualification': 'Football',
  'turkey u19 league': 'Football',
  'u19 league': 'Football',
  'azadegan league': 'Football',
  'persian gulf pro league': 'Football',
  'uae league': 'Football',
  'saudi arabia division 1': 'Football',
  'i liqa': 'Football',
  'emperors cup': 'Football',
  'emperor cup': 'Football',
  'abissnet superiore': 'Football',
  'primus league': 'Football',
  'elite one': 'Football',
  'premiere division': 'Football',
  'lowland league': 'Football',
  'club friendly': 'Football',
  'club friendlies': 'Football',
  'world club friendly': 'Football',
  'jamaica premier league': 'Football',
  'swiss super league': 'Football',
  'chinese super league': 'Football',
  'scottish premiership': 'Football',
  'scotland premiership': 'Football',
  'uefa champions league': 'Football',
  'champions league': 'Football',
  'uefa europa league': 'Football',
  'europa league': 'Football',
  'uefa conference league': 'Football',
  'uefa europa conference league': 'Football',
  'europa conference league': 'Football',
  'conference league': 'Football',
  'caf champions league': 'Football',
  'afcon': 'Football',
  'copa libertadores': 'Football',
  'copa sudamericana': 'Football',
  'copa america': 'Football',
  'belgium pro league': 'Football',
  'argentina liga profesional': 'Football',
  'liga profesional': 'Football',
  'mls': 'Football',
  'major league soccer': 'Football',
  'lamar hunt us open cup': 'Football',
  'us open cup': 'Football',
  'liga mx': 'Football',
  'brasileirao': 'Football',
  'brasileirao serie a': 'Football',
  'division profesional': 'Football',
  'allsvenskan': 'Football',
  'eliteserien': 'Football',
  'ekstraklasa': 'Football',
  'veikkausliiga': 'Football',
  'superettan': 'Football',
  'botola pro': 'Football',
  'saudi pro league': 'Football',
  'npfl': 'Football',
  'a league': 'Football',
  'j1 league': 'Football',
  'k league 1': 'Football',
  '1. lig': 'Football',
  'tff 1. lig': 'Football',
  'turkey 1. lig': 'Football',
  '2. lig': 'Football',
  '2. lig white group': 'Football',
  '2. lig red group': 'Football',
  'kategoria e pare': 'Football',
  'kategoria superiore': 'Football',
  'primavera': 'Football',
  'primavera 1': 'Football',
  'primavera 2': 'Football',
  'ligat ha al': 'Football',
  'ligat haal': 'Football',
  'v.league': 'Football',
  'v.league 1': 'Football',
  'v.league 2': 'Football',
  'primera nacional': 'Football',
  'nifl premiership': 'Football',
  'nifl championship': 'Football',
  'northern ireland premiership': 'Football',
  'northern ireland championship': 'Football',
  'jordan cup': 'Football',
  'cymru premier': 'Football',
  'wales cymru premier': 'Football',
  'cymru north': 'Football',
  'cymru south': 'Football',
  'wales cymru south': 'Football',
  'npl premier division': 'Football',
  'northern premier league': 'Football',
  'england national league': 'Football',
  'national league south': 'Football',
  'england national league south': 'Football',
  'national league north': 'Football',
  'england national league north': 'Football',
  'vanarama national league': 'Football',
  'hnl': 'Football',
  'supersport hnl': 'Football',
  'fa trophy': 'Football',
  'caf confederation cup': 'Football',
  'm league': 'Football',
  'myanmar national league': 'Football',
  'challenge league': 'Football',
  'wsl': 'Football',
  'england wsl': 'Football',
  'serie d': 'Football',
  'eredivisie women': 'Football',
  'coppa italia women': 'Football',
  '3. lig': 'Football',
  '3. lig group 1': 'Football',
  '3. lig group 2': 'Football',
  '3. lig group 3': 'Football',
  '3. lig group 4': 'Football',
  'gamma ethniki': 'Football',
  'swpl 1': 'Football',
  'swpl 1 women': 'Football',
  'laliga2': 'Football',
  'la liga2': 'Football',
  'copa de la reina': 'Football',
  'copa de la reina women': 'Football',
  'campeonato de portugal': 'Football',
  'ligue professionnelle 1': 'Football',
  'thai league 1': 'Football',
  'cyprus league': 'Football',
  'liga portugal 2': 'Football',
  'girabola': 'Football',
  'niger super ligue': 'Football',
  'saudi arabia super cup': 'Football',
  'world cup': 'Football',
  'africa cup of nations': 'Football',
  'pro league u23': 'Football',
  'uae pro league u23': 'Football',
  'stars league': 'Football',
  'iraq stars league': 'Football',
  'iwl': 'Football',
  'iwl women': 'Football',
  'liga alef': 'Football',
  'liga alef south': 'Football',
  'liga alef north': 'Football',
  'emir cup': 'Football',
  'kuwait emir cup': 'Football',
  'state cup': 'Football',
  'israel state cup': 'Football',
  'ligi kuu bara': 'Football',
  'tanzania ligi kuu bara': 'Football',

  // Basketball
  'nba': 'Basketball',
  'wnba': 'Basketball',
  'nba g league': 'Basketball',
  'euroleague': 'Basketball',
  'eurocup': 'Basketball',
  'basketball champions league': 'Basketball',
  'liga acb': 'Basketball',
  'acb': 'Basketball',
  'liga endesa': 'Basketball',
  'copa del rey baloncesto': 'Basketball',
  'copa del rey baloncesto acb': 'Basketball',
  'nkl': 'Basketball',
  'fiba': 'Basketball',
  'fiba world cup': 'Basketball',
  'bbl basketball': 'Basketball',
  'germany bbl': 'Basketball',
  'easycredit bbl': 'Basketball',
  'turkey bsl': 'Basketball',
  'basketbol super ligi': 'Basketball',
  'greece basket league': 'Basketball',
  'greek basket league': 'Basketball',
  'greece elite league': 'Basketball',
  'greek elite league': 'Basketball',
  'elite league greece': 'Basketball',
  'greek a2': 'Basketball',
  'australia nbl': 'Basketball',
  'nbl': 'Basketball',
  'china cba': 'Basketball',
  'vtb united league': 'Basketball',
  'aba league': 'Basketball',
  'lnb pro a': 'Basketball',
  'lega basket serie a': 'Basketball',
  'ncaa basketball': 'Basketball',
  'ncaab': 'Basketball',
  'march madness': 'Basketball',
  'kbsl women': 'Basketball',
  'blno': 'Basketball',
  'qbl': 'Basketball',
  'divizia a': 'Basketball',
  'nb i. a': 'Basketball',
  'basket liga': 'Basketball',
  'basket liga women': 'Basketball',
  'wbl1 women': 'Basketball',
  'segunda feb': 'Basketball',
  'serie a2 women': 'Basketball',
  'pro a': 'Basketball',
  'lnb': 'Basketball',
  'lega a': 'Basketball',
  'basket league': 'Basketball',
  'austria superliga': 'Basketball',
  'austria basketball superliga': 'Basketball',
  'bsl austria': 'Basketball',
  'austrian bsl': 'Basketball',

  // Ice Hockey
  'nhl': 'Ice Hockey',
  'khl': 'Ice Hockey',
  'shl': 'Ice Hockey',
  'ahl': 'Ice Hockey',
  'liiga': 'Ice Hockey',
  'finland mestis': 'Ice Hockey',
  'mestis': 'Ice Hockey',
  'extraliga': 'Ice Hockey',
  'czech extraliga': 'Ice Hockey',
  'del': 'Ice Hockey',
  'nl': 'Ice Hockey',
  'echl': 'Ice Hockey',
  'mhl': 'Ice Hockey',
  'denmark metal ligaen': 'Ice Hockey',
  'metal ligaen': 'Ice Hockey',
  'norway elitehockey ligaen': 'Ice Hockey',
  'elitehockey ligaen': 'Ice Hockey',
  'iihf world championship': 'Ice Hockey',
  'stanley cup': 'Ice Hockey',
  'optibet hokeja liga': 'Ice Hockey',
  'maxa liga': 'Ice Hockey',
  'ehl': 'Ice Hockey',
  'elite league': 'Ice Hockey',

  // Tennis
  'atp': 'Tennis',
  'atp tour': 'Tennis',
  'wta': 'Tennis',
  'wta tour': 'Tennis',
  'atp challenger': 'Tennis',
  'itf': 'Tennis',
  'itf men singles': 'Tennis',
  'itf women singles': 'Tennis',
  'wimbledon': 'Tennis',
  'roland garros': 'Tennis',
  'french open': 'Tennis',
  'australian open': 'Tennis',
  'us open': 'Tennis',
  'us open men singles': 'Tennis',
  'us open women singles': 'Tennis',
  'davis cup': 'Tennis',
  'billie jean king cup': 'Tennis',
  'laver cup': 'Tennis',
  'united cup': 'Tennis',

  // Table Tennis
  'tt cup': 'Table Tennis',
  'tt elite series': 'Table Tennis',
  'setka cup': 'Table Tennis',
  'wtt': 'Table Tennis',
  'wtt champions': 'Table Tennis',
  'czech liga pro': 'Table Tennis',
  'win cup': 'Table Tennis',

  // Volleyball
  'cev champions league': 'Volleyball',
  'vnl': 'Volleyball',
  'volleyball nations league': 'Volleyball',
  'plusliga': 'Volleyball',
  'superlega': 'Volleyball',
  'tauron liga': 'Volleyball',

  // Handball
  'ehf champions league': 'Handball',
  'ehf european league': 'Handball',
  'handball bundesliga': 'Handball',
  'hbl': 'Handball',
  'liqui moly starligue': 'Handball',
  'ihf world championship': 'Handball',

  // Baseball
  'mlb': 'Baseball',
  'npb': 'Baseball',
  'kbo': 'Baseball',
  'cpbl': 'Baseball',

  // Rugby
  'six nations': 'Rugby',
  'super rugby': 'Rugby',
  'gallagher premiership': 'Rugby',
  'top 14': 'Rugby',
  'united rugby championship': 'Rugby',
  'urc': 'Rugby',
  'nrl': 'Rugby',
  'rugby world cup': 'Rugby',

  // Field Hockey
  'fih pro league': 'Field Hockey',
  'hockey india league': 'Field Hockey',
  'euro hockey league': 'Field Hockey',
  'eurohockey': 'Field Hockey',

  // Badminton
  'bwf world tour': 'Badminton',
  'all england open': 'Badminton',
  'all england open badminton': 'Badminton',
  'thomas cup': 'Badminton',
  'uber cup': 'Badminton',
  'sudirman cup': 'Badminton',

  // Esports
  'dreamleague': 'Esports',
  'esl pro league': 'Esports',
  'blast premier': 'Esports',
  'pgl major': 'Esports',
  'lck': 'Esports',
  'lec': 'Esports',
  'lpl': 'Esports',
  'vct': 'Esports',
  'esoccer': 'Esports',
  'efootball': 'Esports',

  // Unsupported sports explicitly catalogued
  'pdc premier league darts': 'Darts',
  'premier league darts': 'Darts',
  'pdc world darts championship': 'Darts',
  'grand slam of darts': 'Darts',
  'uk open darts': 'Darts',
  'world snooker championship': 'Snooker',
  'uk championship snooker': 'Snooker',
  'masters snooker': 'Snooker',
  'ipl': 'Cricket',
  'indian premier league': 'Cricket',
  'big bash league': 'Cricket',
  'bbl cricket': 'Cricket',
  't20 world cup': 'Cricket',
  'the ashes': 'Cricket',
  'ufc': 'MMA',
  'bellator': 'MMA',
  'pfl': 'MMA',
  'one championship': 'MMA',
  'nfl': 'American Football',
  'ncaa football': 'American Football',
  'super bowl': 'American Football',
  'cfl': 'American Football',
  'afl': 'Australian Football',
  'fifa beach soccer world cup': 'Beach Soccer',
  'uefa futsal champions league': 'Futsal',
  'formula 1': 'Formula 1',
  'f1 grand prix': 'Formula 1',
  'pga tour': 'Golf',
};

const AMBIGUOUS_CROSS_SPORT_TITLES = new Set([
  'premier league',
  'championship',
  'league one',
  'league two',
  'serie a',
  'super league',
  'pro league',
  'national league',
  'premiere division',
]);

function lookupExactCompetitionDetailed(
  rawCompetition: string
): { sport: string; isStrippedGenericTitle: boolean } | null {
  if (!rawCompetition.trim()) return null;
  const fullNorm = normalizeCompetitionName(rawCompetition);
  if (RAW_COMPETITION_DICTIONARY[fullNorm]) {
    return { sport: RAW_COMPETITION_DICTIONARY[fullNorm], isStrippedGenericTitle: false };
  }
  const hasCountryPrefix = rawCompetition.includes(':');
  const withoutCountry = hasCountryPrefix
    ? normalizeCompetitionName(rawCompetition.split(':').slice(1).join(':'))
    : '';
  if (withoutCountry && RAW_COMPETITION_DICTIONARY[withoutCountry]) {
    return {
      sport: RAW_COMPETITION_DICTIONARY[withoutCountry],
      isStrippedGenericTitle: hasCountryPrefix && AMBIGUOUS_CROSS_SPORT_TITLES.has(withoutCountry),
    };
  }
  // Also handle doubled country prefixes (e.g. "Northern Ireland: NORTHERN IRELAND: NIFL Premiership")
  // and trailing tournament round/stage suffixes like " - Quarter-finals", " - Promotion", or "(clay)"
  const rawAfterColon = hasCountryPrefix
    ? rawCompetition.split(':').slice(1).join(':')
    : rawCompetition;
  const rawAfterLastColon = hasCountryPrefix
    ? rawCompetition.split(':').slice(-1)[0]
    : rawCompetition;
  for (const candidate of [rawAfterColon, rawAfterLastColon]) {
    const normCand = normalizeCompetitionName(candidate);
    if (normCand && RAW_COMPETITION_DICTIONARY[normCand]) {
      return {
        sport: RAW_COMPETITION_DICTIONARY[normCand],
        isStrippedGenericTitle: hasCountryPrefix && AMBIGUOUS_CROSS_SPORT_TITLES.has(normCand),
      };
    }
    const strippedParen = normalizeCompetitionName(
      candidate.replace(/\([^)]*\)/g, '').replace(/\s+-\s+.+$/, '')
    );
    if (strippedParen && RAW_COMPETITION_DICTIONARY[strippedParen]) {
      return {
        sport: RAW_COMPETITION_DICTIONARY[strippedParen],
        isStrippedGenericTitle: hasCountryPrefix && AMBIGUOUS_CROSS_SPORT_TITLES.has(strippedParen),
      };
    }
  }
  return null;
}

function lookupExactCompetition(rawCompetition: string): string | null {
  return lookupExactCompetitionDetailed(rawCompetition)?.sport ?? null;
}

function resolveCanonicalLabelToSport(label: string): string | null {
  const low = cleanText(label).toLowerCase();
  if (!low || GENERIC_HINT_RE.test(low)) return null;
  if (/\b(darts)\b/.test(low)) return 'Darts';
  if (/\b(snooker)\b/.test(low)) return 'Snooker';
  if (/\b(cricket)\b/.test(low)) return 'Cricket';
  if (/\b(mma|mixed\s+martial\s+arts|ufc)\b/.test(low)) return 'MMA';
  if (/\b(boxing)\b/.test(low)) return 'Boxing';
  if (/\b(american\s+football|nfl|ncaa\s+football)\b/.test(low)) return 'American Football';
  if (/\b(australian\s+(?:rules\s+)?football|afl)\b/.test(low)) return 'Australian Football';
  if (/\b(gaelic\s+football)\b/.test(low)) return 'Gaelic Football';
  if (/\b(beach\s+soccer)\b/.test(low)) return 'Beach Soccer';
  if (/\b(futsal)\b/.test(low)) return 'Futsal';
  if (/\b(horse\s+racing)\b/.test(low)) return 'Horse Racing';
  if (/\b(formula\s*1|f1)\b/.test(low)) return 'Formula 1';
  if (/\b(golf)\b/.test(low)) return 'Golf';
  if (/\b(table\s+tennis|table-tennis|ping\s+pong)\b/.test(low)) return 'Table Tennis';
  if (/\b(field\s+hockey)\b/.test(low)) return 'Field Hockey';
  if (/\b(ice\s+hockey|ice-hockey)\b/.test(low)) return 'Ice Hockey';
  if (/\b(basketball)\b/.test(low)) return 'Basketball';
  if (/\b(volleyball)\b/.test(low)) return 'Volleyball';
  if (/\b(handball)\b/.test(low)) return 'Handball';
  if (/\b(baseball)\b/.test(low)) return 'Baseball';
  if (/\b(rugby)\b/.test(low)) return 'Rugby';
  if (/\b(badminton)\b/.test(low)) return 'Badminton';
  if (/\b(esports?|e-?sports?)\b/.test(low)) return 'Esports';
  if (/\b(tennis)\b/.test(low)) return 'Tennis';
  if (/\b(football|soccer)\b/.test(low)) return 'Football';
  return null;
}

function detectKeywordTrapOrSpecificSport(text: string): { sport: string; evidence: string } | null {
  const t = cleanText(text);
  if (!t) return null;

  if (/\b(darts|pdc|world\s+darts|premier\s+league\s+darts|grand\s+slam\s+of\s+darts|uk\s+open\s+darts|180s|most\s+180s|highest\s+checkout|nine[-\s]?dart)\b/i.test(t)) {
    return { sport: 'Darts', evidence: 'keyword:darts' };
  }
  if (/\b(snooker|world\s+snooker|crucible)\b/i.test(t)) {
    return { sport: 'Snooker', evidence: 'keyword:snooker' };
  }
  if (/\b(cricket|ipl|big\s+bash|bbl\s+cricket|t20\s+world\s+cup|wickets?|runs\s+scored\s+in\s+over)\b/i.test(t)) {
    return { sport: 'Cricket', evidence: 'keyword:cricket' };
  }
  if (/\b(ufc|mma|mixed\s+martial\s+arts|bellator|pfl|ko\/tko|submission\s+win)\b/i.test(t)) {
    return { sport: 'MMA', evidence: 'keyword:mma' };
  }
  if (/\b(boxing|wbc|wba|ibf|wbo|bout\s+to\s+go\s+the\s+distance)\b/i.test(t)) {
    return { sport: 'Boxing', evidence: 'keyword:boxing' };
  }
  if (/\b(beach\s+soccer|bsww|fifa\s+beach\s+soccer)\b/i.test(t)) {
    return { sport: 'Beach Soccer', evidence: 'keyword:beach_soccer' };
  }
  if (/\b(futsal|uefa\s+futsal|lnfs)\b/i.test(t)) {
    return { sport: 'Futsal', evidence: 'keyword:futsal' };
  }
  if (/\b(american\s+football|nfl|super\s+bowl|ncaaf|ncaa\s+(?:american\s+)?football|college\s+football|cfl|xfl|ufl|touchdowns?|passing\s+yards|rushing\s+yards)\b/i.test(t)) {
    return { sport: 'American Football', evidence: 'keyword:american_football' };
  }
  if (/\b(australian\s+(?:rules\s+)?football|aussie\s+rules|afl)\b/i.test(t)) {
    return { sport: 'Australian Football', evidence: 'keyword:australian_football' };
  }
  if (/\b(gaelic\s+football|gaa\s+football)\b/i.test(t)) {
    return { sport: 'Gaelic Football', evidence: 'keyword:gaelic_football' };
  }
  if (/\b(formula\s*1|f1\s+grand\s+prix|horse\s+racing)\b/i.test(t)) {
    return /\b(horse\s+racing)\b/i.test(t)
      ? { sport: 'Horse Racing', evidence: 'keyword:horse_racing' }
      : { sport: 'Formula 1', evidence: 'keyword:formula_1' };
  }
  if (/\b(field\s+hockey|fih|fih\s+pro\s+league|hockey\s+india\s+league|euro\s+hockey\s+league|eurohockey|ehc\s+hockey|asian\s+champions\s+trophy\s+hockey)\b/i.test(t)) {
    return { sport: 'Field Hockey', evidence: 'keyword:field_hockey' };
  }
  if (/\b(table\s+tennis|table-tennis|ping\s+pong|tt\s+cup|tt\s+elite|setka\s+cup|wtt|czech\s+liga\s+pro|win\s+cup)\b/i.test(t)) {
    return { sport: 'Table Tennis', evidence: 'keyword:table_tennis' };
  }
  if (/\b(badminton|bwf|thomas\s+cup|uber\s+cup|sudirman\s+cup|all\s+england\s+(?:open\s+)?badminton)\b/i.test(t)) {
    return { sport: 'Badminton', evidence: 'keyword:badminton' };
  }
  if (/\b(esports?|e-?sports?|dota\s*2|dota2|league\s+of\s+legends|cs2|cs:?go|counter[-\s]?strike|valorant|dreamleague|esl\s+pro\s+league|blast\s+premier|pgl\s+major|lck|lec|lpl|vct|esoccer|efootball|map\s+betting|kill\s+handicap|first\s+blood|first\s+roshan|first\s+tower)\b/i.test(t)) {
    return { sport: 'Esports', evidence: 'keyword:esports' };
  }
  if (/\b(us\s+open\s+cup|u\.?s\.?\s+open\s+cup|lamar\s+hunt)\b/i.test(t)) {
    return { sport: 'Football', evidence: 'keyword:us_open_cup_football' };
  }
  if (/\bcopa\s+del\s+rey\b/i.test(t)) {
    return /\b(baloncesto|basketball|acb|endesa)\b/i.test(t)
      ? { sport: 'Basketball', evidence: 'keyword:copa_del_rey_basketball' }
      : { sport: 'Football', evidence: 'keyword:copa_del_rey_football' };
  }
  if (/\b(tennis|atp|wta|itf|wimbledon|roland\s+garros|french\s+open|australian\s+open|davis\s+cup|billie\s+jean\s+king|laver\s+cup|united\s+cup)\b/i.test(t) || /\bus\s+open\b/i.test(t)) {
    return { sport: 'Tennis', evidence: 'keyword:tennis' };
  }
  if (/\b(ice\s+hockey|ice-hockey|nhl|khl|shl|ahl|liiga|extraliga|stanley\s+cup|iihf|puck\s+line|echl|mhl)\b/i.test(t)) {
    return { sport: 'Ice Hockey', evidence: 'keyword:ice_hockey' };
  }
  if (/\b(volleyball|cev|vnl|plusliga|superlega|tauron\s+liga|beach\s+volleyball)\b/i.test(t)) {
    return { sport: 'Volleyball', evidence: 'keyword:volleyball' };
  }
  if (/\b(handball|ehf|ihf|handbol|hbl)\b/i.test(t)) {
    return { sport: 'Handball', evidence: 'keyword:handball' };
  }
  if (/\b(baseball|mlb|npb|kbo|cpbl|run\s+line|first\s+5\s+innings|\bf5\b)\b/i.test(t)) {
    return { sport: 'Baseball', evidence: 'keyword:baseball' };
  }
  if (/\b(rugby|six\s+nations|super\s+rugby|gallagher\s+premiership|top\s+14|united\s+rugby\s+championship|\burc\b|\bnrl\b|rugby\s+union|rugby\s+league)\b/i.test(t)) {
    return { sport: 'Rugby', evidence: 'keyword:rugby' };
  }
  if (/\b(basketball|nba|wnba|g\s*-?\s*league|summer\s+league|euroleague|eurocup|ncaab|ncaam|march\s+madness|acb|liga\s+endesa|fiba|nkl|bbl\s+basketball|basketball\s+champions\s+league)\b/i.test(t)) {
    return { sport: 'Basketball', evidence: 'keyword:basketball' };
  }
  return null;
}

function finalizeStage3Result(
  sport: string,
  confidence: SportIdentificationConfidence,
  evidence: string[]
): ClassifySportResult {
  if (sport === 'Unknown') {
    return { sport: 'Unknown', status: 'UNKNOWN', confidence: 'LOW', evidence };
  }
  if (UNSUPPORTED_SPORTS_SET.has(sport)) {
    return { sport, status: `UNSUPPORTED:${sport}`, confidence, evidence };
  }
  if (SUPPORTED_SPORTS_SET.has(sport)) {
    return { sport, status: 'CLASSIFIED', confidence, evidence };
  }
  return { sport, status: `UNSUPPORTED:${sport}`, confidence, evidence };
}

/**
 * Authoritative Stage 3 sport classifier (S3-6) with strict priority order:
 *  (1) adapter explicit section-to-sport map
 *  (2) breadcrumbs & labels
 *  (3) competition-to-sport dictionary with exact normalized names
 *  (4) context-gated word-boundary keywords
 *
 * Refuses guessing (returns UNKNOWN or AMBIGUOUS) when evidence is missing or conflicting,
 * marks non-supported sports UNSUPPORTED:<sport>, and detects subtype overrides
 * (e.g. TT Cup inside a Tennis section, Hockey India League under a Hockey label).
 */
export function classifySport(input: ClassifySportInput): ClassifySportResult {
  const adapterSport = input.adapterSectionSport
    ? resolveCanonicalLabelToSport(input.adapterSectionSport) ?? cleanText(input.adapterSectionSport)
    : null;
  const breadcrumbsText = (input.breadcrumbs ?? []).map(cleanText).filter(Boolean).join(' > ');
  const sportHint = cleanText(input.sportHint);
  const sectionName = cleanText(input.sectionName);
  const league = cleanText(input.league || input.competition);
  const fixture = cleanText(
    input.fixture ||
      (input.homeTeam && input.awayTeam ? `${input.homeTeam} vs ${input.awayTeam}` : '')
  );
  const marketText = cleanText([input.rawMarket, input.rawSelection].filter(Boolean).join(' '));

  // Priority 3 check upfront so specific competition traps override noisy section/icon labels
  const exactCompMatch = league ? lookupExactCompetitionDetailed(league) : null;
  const exactCompSport = exactCompMatch?.sport ?? null;
  const isStrippedGenericComp = exactCompMatch?.isStrippedGenericTitle ?? false;
  const compKeywordTrap = league ? detectKeywordTrapOrSpecificSport(league) : null;
  const competitionSport = exactCompSport ?? compKeywordTrap?.sport ?? null;

  // Priority 2 check: breadcrumbs & labels (excluding generic "Today's Tips", "Home Wins", etc.)
  const labelSources = [breadcrumbsText, sportHint, sectionName].filter(Boolean);
  let labelSport: string | null = null;
  const labelEvidence: string[] = [];
  for (const lbl of labelSources) {
    const resolved = resolveCanonicalLabelToSport(lbl) ?? detectKeywordTrapOrSpecificSport(lbl)?.sport ?? null;
    if (resolved) {
      if (!labelSport) {
        labelSport = resolved;
        labelEvidence.push(`label:${lbl}->${resolved}`);
      } else if (labelSport !== resolved) {
        // Explicit conflict inside labels (e.g. sportHint='Handball' vs sectionName='Basketball')
        // Allow specialized subtype refinement (Tennis -> Table Tennis, Hockey -> Field Hockey)
        const isSubtypeRefinement =
          (labelSport === 'Tennis' && resolved === 'Table Tennis') ||
          (labelSport === 'Table Tennis' && resolved === 'Tennis') ||
          (labelSport === 'Ice Hockey' && resolved === 'Field Hockey') ||
          (labelSport === 'Football' && (resolved === 'Futsal' || resolved === 'Beach Soccer' || resolved === 'American Football' || resolved === 'Darts'));
        if (isSubtypeRefinement) {
          labelSport =
            resolved === 'Table Tennis' || resolved === 'Field Hockey' || resolved === 'Futsal' || resolved === 'Beach Soccer' || resolved === 'American Football' || resolved === 'Darts'
              ? resolved
              : labelSport;
          labelEvidence.push(`subtype_refine:${resolved}`);
        } else {
          return {
            sport: 'Unknown',
            status: 'AMBIGUOUS',
            confidence: 'LOW',
            evidence: [`Conflicting label signals: ${labelSport} vs ${resolved}`, ...labelEvidence],
          };
        }
      }
    }
  }

  // Check compatibility between Priority 1 (adapter section), Priority 2 (labels), and Priority 3 (competition).
  // Competition overrides noisy/sibling section labels in either direction for known sport families
  // (e.g., TT Cup inside Tennis -> Table Tennis; ITF Tennis inside Table Tennis -> Tennis;
  // Hockey India League inside Hockey -> Field Hockey; Premier League Darts inside Football -> Darts).
  const refineByCompetition = (sourceLabelSport: string, compSport: string): string | null => {
    if (
      (sourceLabelSport === 'Tennis' && compSport === 'Table Tennis') ||
      (sourceLabelSport === 'Table Tennis' && compSport === 'Tennis')
    ) {
      return compSport;
    }
    if (sourceLabelSport === 'Ice Hockey' && compSport === 'Field Hockey') {
      return 'Field Hockey';
    }
    if (
      sourceLabelSport === 'Football' &&
      (compSport === 'Futsal' ||
        compSport === 'Beach Soccer' ||
        compSport === 'American Football' ||
        compSport === 'Australian Football' ||
        compSport === 'Gaelic Football' ||
        compSport === 'Darts')
    ) {
      return compSport;
    }
    return null;
  };

  // Priority 1: adapter section sport
  if (adapterSport) {
    const evidence = [`adapter_section:${adapterSport}`];
    if (competitionSport && competitionSport !== adapterSport) {
      const refined = refineByCompetition(adapterSport, competitionSport);
      if (refined) {
        evidence.push(`competition_override:${league}->${refined}`);
        return finalizeStage3Result(refined, 'HIGH', evidence);
      }
      // Country-prefixed generic league titles (e.g. "Bahrain: Premier League", "Kazakhstan: Championship")
      // exist in Basketball/Ice Hockey/Handball too — trust explicit adapter section sport unless the market
      // itself is unmistakably Football-exclusive (e.g. Over 0.5 Goals / BTTS inside Basketball or Table Tennis).
      const isNonGoalSport =
        adapterSport === 'Basketball' ||
        adapterSport === 'Table Tennis' ||
        adapterSport === 'Tennis' ||
        adapterSport === 'Volleyball' ||
        adapterSport === 'Baseball' ||
        adapterSport === 'Badminton';
      const isGoalExclusiveMarket =
        /\b(?:(?:over|under)\s+\d+(?:\.5)\s+goals|btts|both\s+teams\s+to\s+score|clean\s+sheet|win\s+to\s+nil|result\s*&\s*total\s+goals)\b/i.test(
          marketText
        );
      if (isStrippedGenericComp && !compKeywordTrap && !(exactCompSport === 'Football' && isNonGoalSport && isGoalExclusiveMarket)) {
        evidence.push(`generic_title_deferred:${league}`);
        return finalizeStage3Result(adapterSport, 'HIGH', evidence);
      }
      // Genuine cross-sport mismatch between adapter section and explicit competition
      evidence.push(`conflict:adapter=${adapterSport}_vs_competition=${competitionSport}(${league})`);
      return { sport: 'Unknown', status: 'AMBIGUOUS', confidence: 'LOW', evidence };
    }
    if (exactCompSport) evidence.push(`competition_dict:${league}->${exactCompSport}`);
    return finalizeStage3Result(adapterSport, 'HIGH', evidence);
  }

  // Check if labelSport & competitionSport conflict
  if (labelSport && competitionSport && labelSport !== competitionSport) {
    const refined = refineByCompetition(labelSport, competitionSport);
    if (refined) {
      return finalizeStage3Result(refined, 'HIGH', [
        ...labelEvidence,
        `competition_override:${league}->${refined}`,
      ]);
    }
    if (isStrippedGenericComp && !compKeywordTrap) {
      return finalizeStage3Result(labelSport, 'HIGH', [
        ...labelEvidence,
        `generic_title_deferred:${league}`,
      ]);
    }
    return {
      sport: 'Unknown',
      status: 'AMBIGUOUS',
      confidence: 'LOW',
      evidence: [
        `Conflicting sport signals between ${labelSport} (${labelEvidence.join(',')}) and ${competitionSport} (${league})`,
      ],
    };
  }

  // Priority 3: exact competition dictionary or explicit competition trap
  if (exactCompSport) {
    // If the competition only matched a country-stripped generic title (e.g. "Bahrain: Premier League")
    // and the market shows an unmistakable Basketball large spread (>= 7.5 pts), prefer Basketball.
    if (
      isStrippedGenericComp &&
      !compKeywordTrap &&
      exactCompSport === 'Football' &&
      /\b(handicap|spread)\b/i.test(marketText) &&
      /(?:^|[\s(])[+-](?:[7-9]|[1-9]\d)(?:\.5)\b/.test(marketText) &&
      !/\b(rugby|american\s+football|nfl|handball|baseball|hockey)\b/i.test(`${league} ${sectionName} ${sportHint}`)
    ) {
      return finalizeStage3Result('Basketball', 'MEDIUM', [
        ...labelEvidence,
        'keyword:basketball_large_spread',
        `generic_title_deferred:${league}`,
      ]);
    }
    return finalizeStage3Result(exactCompSport, 'HIGH', [
      ...labelEvidence,
      `competition_dict:${league}->${exactCompSport}`,
    ]);
  }
  if (compKeywordTrap) {
    return finalizeStage3Result(compKeywordTrap.sport, 'HIGH', [
      ...labelEvidence,
      `competition_${compKeywordTrap.evidence}`,
    ]);
  }

  // Priority 2 fallback (if competition was generic/unknown, use explicit non-generic label/breadcrumb)
  if (labelSport) {
    return finalizeStage3Result(labelSport, 'HIGH', labelEvidence);
  }

  // Priority 4: Context-gated word-boundary keywords across market/fixture/league
  const keywordMatch = detectKeywordTrapOrSpecificSport(`${league} ${sectionName} ${fixture} ${marketText}`);
  if (keywordMatch) {
    return finalizeStage3Result(keywordMatch.sport, 'MEDIUM', [keywordMatch.evidence]);
  }

  // Market-only Football clues (BTTS, Clean Sheet, Win to Nil, explicit Goals O/U) when no other sport signal exists
  if (/\b(btts|both\s+teams\s+to\s+score|clean\s+sheet|win\s+to\s+nil|win\s+either\s+half|win\s+both\s+halves)\b/i.test(marketText)) {
    return finalizeStage3Result('Football', 'MEDIUM', ['keyword:football_exclusive_market']);
  }
  if (
    /\b(?:(?:over|under)\s+\d+(?:\.5)\s+goals|result\s*&\s*total\s+goals)\b/i.test(marketText) &&
    !/\b(hockey|handball|futsal|beach\s+soccer|water\s+polo|floorball)\b/i.test(`${league} ${sectionName} ${sportHint}`)
  ) {
    return finalizeStage3Result('Football', 'MEDIUM', ['keyword:football_goals_market']);
  }
  // Market-only Basketball large point spread (>= 7.5 points) when no other sport signal exists
  if (
    /\b(handicap|spread)\b/i.test(marketText) &&
    /(?:^|[\s(])[+-](?:[7-9]|[1-9]\d)(?:\.5)\b/.test(marketText) &&
    !/\b(rugby|american\s+football|nfl|handball|baseball|hockey)\b/i.test(`${league} ${sectionName} ${sportHint}`)
  ) {
    return finalizeStage3Result('Basketball', 'MEDIUM', ['keyword:basketball_large_spread']);
  }

  // Market-only Tennis / Basketball / Baseball units (when unambiguous)
  if (/\b(over|under)\s+\d+(?:\.5)\s+games\b/i.test(marketText)) {
    return finalizeStage3Result('Tennis', 'MEDIUM', ['keyword:tennis_games_market']);
  }
  if (/\b(over|under)\s+\d+(?:\.5)\s+runs\b/i.test(marketText)) {
    return finalizeStage3Result('Baseball', 'MEDIUM', ['keyword:baseball_runs_market']);
  }

  // Football "Champions League" / "Super League" / "Serie A" / "Nations League" when no other sport claimed it
  if (/\b(champions\s+league|super\s+league|nations\s+league)\b/i.test(`${league} ${sectionName}`)) {
    return finalizeStage3Result('Football', 'MEDIUM', ['keyword:football_competition_phrase']);
  }

  // Bare "Hockey" in primary label (without Field Hockey signal, checked earlier) -> Ice Hockey
  if (/\bhockey\b/i.test(`${league} ${sectionName} ${sportHint}`)) {
    return finalizeStage3Result('Ice Hockey', 'MEDIUM', ['keyword:hockey_default_ice']);
  }

  return {
    sport: 'Unknown',
    status: 'UNKNOWN',
    confidence: 'LOW',
    evidence: [
      `Unrecognized sport: competition="${league || 'none'}", section="${sectionName || 'none'}", hint="${sportHint || 'none'}"`,
    ],
  };
}

/**
 * Stage 2 compatible wrapper preserving SportClassificationResult contract.
 */
export function classifySportAndCompetition(
  input: SportClassificationInput
): SportClassificationResult {
  const sportHint = cleanText(input.sportHint);
  const sectionName = cleanText(input.sectionName);
  const league = cleanText(input.league || input.competition);

  const res = classifySport(input);
  const isKnown = res.status !== 'UNKNOWN' && res.status !== 'AMBIGUOUS';

  return {
    sport: isKnown ? res.sport : 'Unknown',
    status: isKnown ? 'IDENTIFIED' : 'UNKNOWN',
    confidence: res.confidence,
    reason: isKnown
      ? `Identified ${res.sport} from [${res.evidence.join(', ')}].`
      : res.status === 'AMBIGUOUS'
        ? `Conflicting sport signals: ${res.evidence.join('; ')}; refused guessing.`
        : `Unrecognized sport: ${res.evidence.join('; ')}.`,
    signals: res.evidence,
    originalHint: sportHint || undefined,
    originalSection: sectionName || undefined,
    originalLeague: league || undefined,
  };
}

export interface UnknownCompetitionSummaryItem {
  competition: string;
  count: number;
  sports: string[];
  sampleFixture: string;
}

export function summarizeUnknownCompetitions(
  predictions: ReadonlyArray<{
    sport: string;
    competition: string;
    fixture: string;
  }>,
  limit = 12
): UnknownCompetitionSummaryItem[] {
  const map = new Map<
    string,
    { competition: string; count: number; sports: Set<string>; sampleFixture: string }
  >();
  for (const p of predictions) {
    const sportNorm = (p.sport || '').trim().toLowerCase();
    if (sportNorm && sportNorm !== 'unknown' && sportNorm !== 'ambiguous') continue;
    const comp = (p.competition || '').trim() || '(missing competition)';
    const key = comp.toLowerCase();
    const cur = map.get(key) ?? {
      competition: comp,
      count: 0,
      sports: new Set<string>(),
      sampleFixture: p.fixture,
    };
    cur.count += 1;
    cur.sports.add(p.sport || 'Unknown');
    map.set(key, cur);
  }
  return Array.from(map.values())
    .sort((a, b) => b.count - a.count || a.competition.localeCompare(b.competition))
    .slice(0, limit)
    .map((x) => ({
      competition: x.competition,
      count: x.count,
      sports: Array.from(x.sports),
      sampleFixture: x.sampleFixture,
    }));
}

