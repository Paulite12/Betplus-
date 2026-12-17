import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySport,
  type ClassifySportInput,
  type Stage3SportClassificationStatus,
} from './sportClassification';

interface CorpusRow {
  label: string;
  input: ClassifySportInput;
  expectedSport: string;
  expectedStatus: Stage3SportClassificationStatus;
}

const CORPUS: CorpusRow[] = [
  // Football (30 cases including Copa del Rey, US Open Cup, Champions League)
  ...[
    { league: 'England: Premier League', sectionName: 'Today Tips' },
    { league: 'Spain: La Liga', sectionName: 'Homepage' },
    { league: 'Spain: Copa del Rey', sectionName: 'Home Win' },
    { league: 'USA: US Open Cup', sectionName: 'Daily Tips' },
    { league: 'UEFA Champions League', sectionName: 'Banker' },
    { league: 'UEFA Europa League', sectionName: 'Over 1.5' },
    { league: 'UEFA Europa Conference League', sectionName: 'Today' },
    { league: 'Germany: Bundesliga', sectionName: 'GG Tips' },
    { league: 'Italy: Serie A', sectionName: 'Draw Tips' },
    { league: 'France: Ligue 1', sectionName: 'Home Win' },
    { league: 'Netherlands: Eredivisie', sectionName: 'Over 2.5' },
    { league: 'Portugal: Primeira Liga', sectionName: 'Daily Tips' },
    { league: 'England: Championship', sectionName: 'Today' },
    { league: 'England: EFL Cup', sectionName: 'Today' },
    { league: 'England: FA Cup', sectionName: 'Today' },
    { league: 'Scotland: Premiership', sectionName: 'Today' },
    { league: 'Turkey: Super Lig', sectionName: 'Today' },
    { league: 'Belgium: Pro League', sectionName: 'Today' },
    { league: 'Brazil: Serie A', sectionName: 'Today' },
    { league: 'Argentina: Liga Profesional', sectionName: 'Today' },
    { league: 'USA: MLS', sectionName: 'Today' },
    { league: 'Nigeria: NPFL', sectionName: 'Today' },
    { league: 'Saudi Arabia: Saudi Pro League', sectionName: 'Today' },
    { league: 'AFC Champions League', sectionName: 'Today' },
    { league: 'CAF Champions League', sectionName: 'Today' },
    { league: 'Copa Libertadores', sectionName: 'Today' },
    { league: 'Copa America', sectionName: 'Today' },
    { league: 'Germany: DFB Pokal', sectionName: 'Today' },
    { league: 'Italy: Coppa Italia', sectionName: 'Today' },
    { league: 'France: Coupe de France', sectionName: 'Today' },
  ].map((c, idx) => ({
    label: `Football #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Team Alpha FC',
      awayTeam: 'Team Beta United',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Football',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Basketball (20 cases including emoji noise trap on Bet360)
  ...[
    { league: 'USA: NBA', sectionName: 'Free Basketball Predictions' },
    { league: '⚽ USA: NBA', sectionName: 'Basketball Tips' },
    { league: 'USA: WNBA', sectionName: 'Today' },
    { league: 'USA: NCAA Basketball', sectionName: 'Today' },
    { league: 'Europe: Euroleague', sectionName: 'Basketball' },
    { league: 'Europe: Eurocup', sectionName: 'Basketball' },
    { league: 'Spain: Liga ACB', sectionName: 'Today' },
    { league: 'Italy: Lega Basket Serie A', sectionName: 'Today' },
    { league: 'Germany: BBL', sectionName: 'Today' },
    { league: 'Turkey: BSL', sectionName: 'Today' },
    { league: 'Greece: Basket League', sectionName: 'Today' },
    { league: 'France: LNB Pro A', sectionName: 'Today' },
    { league: 'Australia: NBL', sectionName: 'Today' },
    { league: 'China: CBA', sectionName: 'Today' },
    { league: 'International: FIBA World Cup', sectionName: 'Today' },
    { league: 'Basketball Champions League', sectionName: 'Today' },
    { league: 'VTB United League', sectionName: 'Today' },
    { league: 'ABA League', sectionName: 'Today' },
    { league: 'NBA Cup', sectionName: 'Today' },
    { league: '⚽ Euroleague', sectionName: 'Basketball Predictions' },
  ].map((c, idx) => ({
    label: `Basketball #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Boston Celtics',
      awayTeam: 'Miami Heat',
      rawMarket: 'Over/Under Points',
    },
    expectedSport: 'Basketball',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Ice Hockey (16 cases)
  ...[
    { league: 'USA: NHL', sectionName: 'Ice Hockey' },
    { league: 'Russia: KHL', sectionName: 'Ice Hockey' },
    { league: 'Sweden: SHL', sectionName: 'Today' },
    { league: 'Finland: Liiga', sectionName: 'Today' },
    { league: 'Finland: Mestis', sectionName: 'Today' },
    { league: 'Czechia: Extraliga', sectionName: 'Today' },
    { league: 'Switzerland: National League', sectionName: 'Ice Hockey' },
    { league: 'Germany: DEL', sectionName: 'Today' },
    { league: 'USA: AHL', sectionName: 'Today' },
    { league: 'Europe: Champions Hockey League', sectionName: 'Today' },
    { league: 'IIHF World Championship', sectionName: 'Today' },
    { league: 'Slovakia: Tipos Extraliga', sectionName: 'Today' },
    { league: 'Austria: ICE Hockey League', sectionName: 'Today' },
    { league: 'Denmark: Metal Ligaen', sectionName: 'Today' },
    { league: 'Norway: EliteHockey Ligaen', sectionName: 'Today' },
    { league: 'NHL Playoffs', sectionName: 'Ice Hockey Predictions' },
  ].map((c, idx) => ({
    label: `Ice Hockey #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Toronto Maple Leafs',
      awayTeam: 'Montreal Canadiens',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Ice Hockey',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Tennis (20 cases including ITF embedded inside Table Tennis nav trap & Grand Slams)
  ...[
    { league: 'ATP Tour', sectionName: 'Free Tennis Predictions', adapterSectionSport: null },
    { league: 'WTA Tour', sectionName: 'Tennis', adapterSectionSport: null },
    { league: 'ATP Challenger Tour', sectionName: 'Today', adapterSectionSport: null },
    { league: 'ITF Men Singles', sectionName: 'Tennis', adapterSectionSport: null },
    { league: 'ITF Women Singles', sectionName: 'Table Tennis', adapterSectionSport: null },
    { league: 'Grand Slam: Wimbledon', sectionName: 'Today', adapterSectionSport: null },
    { league: 'Grand Slam: Roland Garros', sectionName: 'Today', adapterSectionSport: null },
    { league: 'Grand Slam: French Open', sectionName: 'Today', adapterSectionSport: null },
    { league: 'Grand Slam: Australian Open', sectionName: 'Today', adapterSectionSport: null },
    { league: 'Grand Slam: US Open Tennis', sectionName: 'Today', adapterSectionSport: null },
    { league: 'ATP Masters 1000', sectionName: 'Today', adapterSectionSport: null },
    { league: 'WTA 1000', sectionName: 'Today', adapterSectionSport: null },
    { league: 'WTA 500', sectionName: 'Today', adapterSectionSport: null },
    { league: 'ATP 500', sectionName: 'Today', adapterSectionSport: null },
    { league: 'ATP 250', sectionName: 'Today', adapterSectionSport: null },
    { league: 'Davis Cup', sectionName: 'Today', adapterSectionSport: null },
    { league: 'Billie Jean King Cup', sectionName: 'Today', adapterSectionSport: null },
    { league: 'Laver Cup', sectionName: 'Today', adapterSectionSport: null },
    { league: 'United Cup', sectionName: 'Today', adapterSectionSport: null },
    { league: '⚽ ATP Madrid Open', sectionName: 'Free Tennis Predictions', adapterSectionSport: null },
  ].map((c, idx) => ({
    label: `Tennis #${idx + 1}: ${c.league}`,
    input: {
      adapterSectionSport: c.adapterSectionSport,
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Carlos Alcaraz',
      awayTeam: 'Jannik Sinner',
      rawMarket: 'Over 22.5 Games',
    },
    expectedSport: 'Tennis',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Table Tennis (14 cases)
  ...[
    { league: 'TT Elite Series', sectionName: 'Table Tennis' },
    { league: 'Czech Liga Pro', sectionName: 'Table Tennis' },
    { league: 'Liga Pro Table Tennis', sectionName: 'Today' },
    { league: 'Setka Cup', sectionName: 'Today' },
    { league: 'Win Cup Table Tennis', sectionName: 'Today' },
    { league: 'WTT Champions', sectionName: 'Today' },
    { league: 'WTT Contender', sectionName: 'Today' },
    { league: 'WTT Star Contender', sectionName: 'Today' },
    { league: 'WTT Feeder', sectionName: 'Today' },
    { league: 'TT Cup', sectionName: 'Today' },
    { league: 'Challenger Series Table Tennis', sectionName: 'Today' },
    { league: 'ITTF World Table Tennis Championships', sectionName: 'Today' },
    { league: 'Polish Superliga Table Tennis', sectionName: 'Table Tennis' },
    { league: 'Ping Pong Masters', sectionName: 'Table Tennis' },
  ].map((c, idx) => ({
    label: `Table Tennis #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Player A',
      awayTeam: 'Player B',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Table Tennis',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Volleyball (14 cases)
  ...[
    { league: 'CEV Champions League', sectionName: 'Volleyball' },
    { league: 'Volleyball Nations League', sectionName: 'Today' },
    { league: 'VNL', sectionName: 'Today' },
    { league: 'Poland: PlusLiga', sectionName: 'Today' },
    { league: 'Italy: SuperLega', sectionName: 'Today' },
    { league: 'Poland: Tauron Liga', sectionName: 'Today' },
    { league: 'Turkey: Sultanlar Ligi', sectionName: 'Volleyball' },
    { league: 'Brazil: Superliga Volleyball', sectionName: 'Volleyball' },
    { league: 'France: Ligue A Volleyball', sectionName: 'Volleyball' },
    { league: 'Germany: 1. Bundesliga Volleyball', sectionName: 'Volleyball' },
    { league: 'Korea: V-League Volleyball', sectionName: 'Volleyball' },
    { league: 'Japan: SV League Volleyball', sectionName: 'Volleyball' },
    { league: 'CEV Cup Volleyball', sectionName: 'Volleyball' },
    { league: 'FIVB Club World Championship Volleyball', sectionName: 'Volleyball' },
  ].map((c, idx) => ({
    label: `Volleyball #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Perugia',
      awayTeam: 'Trentino',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Volleyball',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Handball (14 cases)
  ...[
    { league: 'EHF Champions League', sectionName: 'Handball' },
    { league: 'EHF European League', sectionName: 'Today' },
    { league: 'Germany: Handball Bundesliga', sectionName: 'Today' },
    { league: 'HBL', sectionName: 'Today' },
    { league: 'France: Liqui Moly Starligue', sectionName: 'Today' },
    { league: 'IHF World Championship', sectionName: 'Today' },
    { league: 'Spain: Liga ASOBAL', sectionName: 'Handball' },
    { league: 'Denmark: Herre Handbold Ligaen', sectionName: 'Handball' },
    { league: 'Sweden: Handbollsligan', sectionName: 'Handball' },
    { league: 'Hungary: NB I Handball', sectionName: 'Handball' },
    { league: 'Norway: REMA 1000-ligaen Handball', sectionName: 'Handball' },
    { league: 'EHF Euro Handball', sectionName: 'Handball' },
    { league: 'SEHA League Handball', sectionName: 'Handball' },
    { league: 'Poland: Superliga Handball', sectionName: 'Handball' },
  ].map((c, idx) => ({
    label: `Handball #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'THW Kiel',
      awayTeam: 'SG Flensburg',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Handball',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Baseball (12 cases)
  ...[
    { league: 'USA: MLB', sectionName: 'Baseball' },
    { league: 'Japan: NPB', sectionName: 'Today' },
    { league: 'South Korea: KBO', sectionName: 'Today' },
    { league: 'Taiwan: CPBL', sectionName: 'Today' },
    { league: 'MLB Spring Training', sectionName: 'Baseball' },
    { league: 'MLB World Series', sectionName: 'Baseball' },
    { league: 'Mexican League Baseball', sectionName: 'Baseball' },
    { league: 'Dominican Winter League Baseball', sectionName: 'Baseball' },
    { league: 'World Baseball Classic', sectionName: 'Today' },
    { league: 'Triple-A Baseball', sectionName: 'Baseball' },
    { league: 'College Baseball', sectionName: 'Baseball' },
    { league: 'General League', sectionName: 'Today', rawMarket: 'Over 8.5 Runs' },
  ].map((c, idx) => ({
    label: `Baseball #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'New York Yankees',
      awayTeam: 'Boston Red Sox',
      rawMarket: c.rawMarket ?? 'Moneyline',
    },
    expectedSport: 'Baseball',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Rugby (14 cases)
  ...[
    { league: 'Six Nations', sectionName: 'Rugby' },
    { league: 'Super Rugby', sectionName: 'Today' },
    { league: 'England: Gallagher Premiership', sectionName: 'Today' },
    { league: 'France: Top 14', sectionName: 'Today' },
    { league: 'United Rugby Championship', sectionName: 'Today' },
    { league: 'URC', sectionName: 'Today' },
    { league: 'Australia: NRL', sectionName: 'Today' },
    { league: 'Rugby World Cup', sectionName: 'Today' },
    { league: 'Investec Champions Cup Rugby', sectionName: 'Rugby' },
    { league: 'EPCR Challenge Cup Rugby', sectionName: 'Rugby' },
    { league: 'Super League Rugby', sectionName: 'Rugby' },
    { league: 'Currie Cup Rugby', sectionName: 'Rugby' },
    { league: 'The Rugby Championship', sectionName: 'Today' },
    { league: 'France: Pro D2 Rugby', sectionName: 'Rugby' },
  ].map((c, idx) => ({
    label: `Rugby #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Leinster',
      awayTeam: 'Munster',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Rugby',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Field Hockey (10 cases including Hockey India League trap!)
  ...[
    { league: 'FIH Pro League', sectionName: 'Today' },
    { league: 'Hockey India League', sectionName: 'Daily Tips' },
    { league: 'Euro Hockey League', sectionName: 'Today' },
    { league: 'EuroHockey', sectionName: 'Today' },
    { league: 'FIH Hockey World Cup', sectionName: 'Field Hockey' },
    { league: 'England: Men Hockey Premier Division', sectionName: 'Field Hockey' },
    { league: 'Netherlands: Hoofdklasse Field Hockey', sectionName: 'Field Hockey' },
    { league: 'Belgium: Ion Hockey League', sectionName: 'Field Hockey' },
    { league: 'Sultan Azlan Shah Cup Field Hockey', sectionName: 'Field Hockey' },
    { league: 'Hockey India League', sectionName: 'Hockey' }, // subtype refinement Ice Hockey -> Field Hockey
  ].map((c, idx) => ({
    label: `Field Hockey #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Delhi SG Pipers',
      awayTeam: 'Hyderabad Toofans',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Field Hockey',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Badminton (10 cases)
  ...[
    { league: 'BWF World Tour', sectionName: 'Today' },
    { league: 'All England Open', sectionName: 'Today' },
    { league: 'All England Open Badminton', sectionName: 'Today' },
    { league: 'Thomas Cup', sectionName: 'Today' },
    { league: 'Uber Cup', sectionName: 'Today' },
    { league: 'Sudirman Cup', sectionName: 'Today' },
    { league: 'Indonesia Open Badminton', sectionName: 'Badminton' },
    { league: 'Malaysia Open Badminton', sectionName: 'Badminton' },
    { league: 'China Open Badminton', sectionName: 'Badminton' },
    { league: 'BWF World Championships', sectionName: 'Badminton' },
  ].map((c, idx) => ({
    label: `Badminton #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Viktor Axelsen',
      awayTeam: 'Shi Yuqi',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Badminton',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Esports (14 cases)
  ...[
    { league: 'DreamLeague', sectionName: 'Today' },
    { league: 'ESL Pro League', sectionName: 'Today' },
    { league: 'BLAST Premier', sectionName: 'Today' },
    { league: 'PGL Major', sectionName: 'Today' },
    { league: 'LCK', sectionName: 'Today' },
    { league: 'LEC', sectionName: 'Today' },
    { league: 'LPL', sectionName: 'Today' },
    { league: 'VCT', sectionName: 'Today' },
    { league: 'eSoccer Battle', sectionName: 'Today' },
    { league: 'eFootball League', sectionName: 'Today' },
    { league: 'IEM Katowice Esports', sectionName: 'Esports' },
    { league: 'League of Legends Worlds', sectionName: 'Esports' },
    { league: 'CS2 Major', sectionName: 'Esports' },
    { league: 'Dota 2 The International', sectionName: 'Esports' },
  ].map((c, idx) => ({
    label: `Esports #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'T1',
      awayTeam: 'Gen.G',
      rawMarket: 'Match Winner',
    },
    expectedSport: 'Esports',
    expectedStatus: 'CLASSIFIED' as const,
  })),

  // Unsupported Sports (26 cases including Darts, Snooker, Cricket, MMA, Boxing, American Football, Beach Soccer, Futsal, Formula 1, Golf)
  ...[
    { league: 'PDC Premier League Darts', expected: 'Darts' },
    { league: 'Premier League Darts', expected: 'Darts' },
    { league: 'PDC World Darts Championship', expected: 'Darts' },
    { league: 'Grand Slam of Darts', expected: 'Darts' },
    { league: 'UK Open Darts', expected: 'Darts' },
    { league: 'World Snooker Championship', expected: 'Snooker' },
    { league: 'UK Championship Snooker', expected: 'Snooker' },
    { league: 'Masters Snooker', expected: 'Snooker' },
    { league: 'Indian Premier League', expected: 'Cricket' },
    { league: 'IPL', expected: 'Cricket' },
    { league: 'Big Bash League', expected: 'Cricket' },
    { league: 'T20 World Cup', expected: 'Cricket' },
    { league: 'The Ashes', expected: 'Cricket' },
    { league: 'UFC 310', expected: 'MMA' },
    { league: 'Bellator MMA', expected: 'MMA' },
    { league: 'One Championship', expected: 'MMA' },
    { league: 'Heavyweight Boxing Championship', expected: 'Boxing' },
    { league: 'NFL', expected: 'American Football' },
    { league: 'Super Bowl', expected: 'American Football' },
    { league: 'NCAA Football', expected: 'American Football' },
    { league: 'AFL', expected: 'Australian Football' },
    { league: 'FIFA Beach Soccer World Cup', expected: 'Beach Soccer' },
    { league: 'UEFA Futsal Champions League', expected: 'Futsal' },
    { league: 'Formula 1', expected: 'Formula 1' },
    { league: 'PGA Tour', expected: 'Golf' },
    { league: 'Premier League Darts', expected: 'Darts', sectionName: 'Football' }, // Trap: Football section vs Darts competition refines to Darts
  ].map((c, idx) => ({
    label: `Unsupported #${idx + 1}: ${c.league}`,
    input: {
      league: c.league,
      sectionName: c.sectionName ?? 'Daily Tips',
      homeTeam: 'Competitor A',
      awayTeam: 'Competitor B',
    },
    expectedSport: c.expected,
    expectedStatus: `UNSUPPORTED:${c.expected}` as const,
  })),

  // UNKNOWN cases (8 cases: never guess Football when unlabelled!)
  ...[
    { league: 'Regional Summer Cup', sectionName: 'Daily Tips' },
    { league: 'Unknown City Invitational', sectionName: 'Banker' },
    { league: '', sectionName: 'Homepage' },
    { league: 'General Competition', sectionName: 'Today' },
    { league: 'Mystery Trophy', sectionName: 'Super Single' },
    { league: 'Division 2 South', sectionName: 'Daily Odds' },
    { league: 'National Championship Finals', sectionName: 'Bet of the Day' },
    { league: 'Spring Classic', sectionName: 'Sure Tips' },
  ].map((c, idx) => ({
    label: `Unknown #${idx + 1}: ${c.league || '(empty)'}`,
    input: {
      league: c.league,
      sectionName: c.sectionName,
      homeTeam: 'Club X',
      awayTeam: 'Club Y',
      rawMarket: 'Over/Under',
    },
    expectedSport: 'Unknown',
    expectedStatus: 'UNKNOWN' as const,
  })),

  // AMBIGUOUS cases (6 cases: genuine cross-sport conflicts)
  ...[
    { adapterSectionSport: 'Basketball', league: 'England: Premier League', sectionName: 'NBA' },
    { adapterSectionSport: 'Ice Hockey', league: 'USA: MLB', sectionName: 'Ice Hockey' },
    { sportHint: 'Handball', sectionName: 'Basketball Tips', league: 'Euro Cup' },
    { sportHint: 'Volleyball', league: 'USA: NBA', sectionName: 'Daily Tips' },
    { adapterSectionSport: 'Rugby', league: 'EHF Champions League', sectionName: 'Rugby' },
    { sportHint: 'Badminton', league: 'USA: NHL', sectionName: 'Badminton' },
  ].map((c, idx) => ({
    label: `Ambiguous #${idx + 1}`,
    input: {
      adapterSectionSport: c.adapterSectionSport ?? null,
      sportHint: c.sportHint ?? null,
      sectionName: c.sectionName,
      league: c.league,
      homeTeam: 'Side A',
      awayTeam: 'Side B',
    },
    expectedSport: 'Unknown',
    expectedStatus: 'AMBIGUOUS' as const,
  })),
];

test(`[SIMULATED] sport classification labelled corpus (>=220 cases) achieves 100% accuracy (${CORPUS.length} cases)`, () => {
  assert.ok(CORPUS.length >= 220, `Expected >=220 corpus cases, got ${CORPUS.length}`);
  const failures: string[] = [];

  for (const row of CORPUS) {
    const res = classifySport(row.input);
    if (res.sport !== row.expectedSport || res.status !== row.expectedStatus) {
      failures.push(
        `${row.label}: expected (${row.expectedSport}, ${row.expectedStatus}), got (${res.sport}, ${res.status}) [${res.evidence.join('; ')}]`
      );
    }
  }

  assert.equal(failures.length, 0, `Corpus failures (${failures.length}):\n${failures.slice(0, 10).join('\n')}`);
});
