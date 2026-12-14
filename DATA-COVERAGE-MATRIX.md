# BetPulse AI — Zero-Cost Data Coverage Matrix

**Audit date:** 2026-12-12  
**Purpose:** Record what the current application can actually research, what each provider's free access permits, and where BetPulse must refuse to manufacture confidence.

## Important distinction

The three prediction websites are candidate sources, not independent performance-data providers. Collecting a tip from a website does not independently verify that tip. A fixture being found in a scoreboard also verifies only that the event exists/status is visible; it does not prove that the model has enough statistical evidence to estimate its outcome.

## Provider audit

| Provider | Public/free access found | Relevant data | Current BetPulse use | Limits / risks | Decision |
|---|---|---|---|---|---|
| Football-Data.org | Free forever | Football fixtures, delayed schedules/scores, league tables for 12 listed competitions | Wired: date fixtures, match status, standings and home/away table splits | 10 calls/minute; 12 competitions; delayed scores/schedules; no odds or advanced match stats on free plan | Keep as a useful football source; never treat it as worldwide coverage |
| API-Football / API-Sports | $0 plan | Football fixtures, standings, team data, injuries, statistics and separate APIs for basketball, hockey, handball, baseball, rugby and volleyball | Wired: date-level result verification for football, basketball, hockey, handball, baseball and rugby; volleyball is not wired | 100 requests/day for each sport API; free plan has season/data availability restrictions; actual endpoint/league availability must be checked | Keep optional; cache calls and do not make it a paid requirement |
| The Odds API | $0 plan, 500 credits/month | Market odds; current code requests head-to-head and totals | Wired: bookmaker consensus for supported mapped leagues | Credit cost = markets × regions. Previous code queried unrelated default leagues and two regions. It could consume credits too quickly. | Keep optional with a strict request budget and only query candidate competitions that actually match a league key |
| ESPN public endpoints | No documented public developer plan found; endpoints are undocumented | Scoreboards, selected standings and team form for some leagues | Wired: selected football leagues, NBA and NHL | Unofficial/undocumented; no published quota or stability promise located; automated-use terms should be reviewed before expanding | Do not call this an official API; do not expand league coverage until access/terms are checked |
| TheSportsDB | Public V1 key `123`; no account/payment required | Broad sports catalogue, event schedules/results, teams and some event information | Not wired | 30 requests/minute; V1 endpoint-specific free result caps; free search/team/event results can be very limited; V2 is premium | Candidate for low-volume event/identity cross-check only; not sufficient by itself for statistical prediction |
| Gemini API | Free tier exists for selected models | Language-model review of supplied fixture evidence | Wired as an optional analysis layer using Gemini 2.5 Flash; quantitative fallback exists when key is absent | Limited model access and rate limits; Google Search grounding is not used by the app; must never enable billing or rely on paid-only models | Keep optional; if free quota is unavailable, quantitative engine continues without it |
| MoneyPuck | Public downloadable NHL data | Detailed historical and current-season NHL shots, goalies, skaters and team metrics | Not wired | Site states free use is for non-commercial purposes and requires credit; scraping beyond listed downloads needs approval | Do not integrate until usage permission is confirmed for this public application |
| StatsBomb Open Data | Public football event datasets | Historical event-level football data for selected competitions/seasons | Not wired | Coverage is selected competitions and historical seasons, not a universal live feed; license and attribution obligations apply | Possible offline research/backtesting source, not a live fixture provider |
| Jeff Sackmann tennis datasets | Public historical ATP/WTA match files | Historical match results and player records | Not wired | CC BY-NC-SA 4.0 restrictions on non-commercial use and derivatives; no live fixtures or current injury data | Do not integrate into a public service without confirming the licence fits the use |

## Sport-by-sport reality today

| Sport detected by collectors | Current independent research coverage in code | What can be supported now | What is missing / must not be assumed |
|---|---|---|---|
| Football | Strongest, but incomplete | Football-Data.org standings/fixtures for covered competitions; selected ESPN scoreboards/standings; API-Sports fixture verification; optional odds consensus | Many competitions outside the 12 Football-Data.org free leagues; verified lineups/injuries and deeper team stats are not consistently available |
| Basketball | Partial, NBA-centred | ESPN NBA standings/scoreboard; API-Sports game verification; optional odds for mapped NBA/EuroLeague competition | Non-NBA leagues, reliable pace/offensive/defensive splits, confirmed lineups and player availability |
| Ice Hockey | Partial, NHL-centred | ESPN NHL standings/scoreboard; API-Sports game verification; optional NHL odds | Confirmed starting goalies, shot rates, special-teams splits and non-NHL leagues; MoneyPuck has non-commercial terms |
| Tennis | Weak | Candidate fixture may be collected; market price may be present in the source | Verified current player form, surface-specific serve/return stats, injury/retirement status and reliable independent odds feed are not consistently wired |
| Table Tennis | Weak | Candidate fixture and source market only | Reliable player ratings, recent verified match logs, tournament context and independent live data |
| Handball | Fixture verification only | API-Sports date fixtures when configured | Team attack/defence rates, goalkeeper data, lineups and competition depth |
| Volleyball | Not independently researched | Candidate collection/normalisation only | Verified team form, set/point statistics, roster/injury information and reliable free API integration |
| Baseball | Result verification only; no validated pre-match prediction model | API-Sports date-level final scores and POST/CANC/ABD event statuses when the optional key and competition coverage are available | Starting pitcher confirmation, batting/pitching splits, bullpen workload and lineup data; same-team doubleheaders are excluded from automatic settlement when fixture identity is ambiguous |
| Rugby | Result verification only; no validated pre-match prediction model | API-Sports date-level scores for FT/AET games and POST/CANC/ABD event statuses when the optional key and competition coverage are available | Team scoring/defence rates, squad availability and competition-specific data; awarded/interrupted events remain unconfirmed until their settlement can be interpreted safely |
| Esports | Not independently researched | Candidate collection/normalisation only | Game-specific team/player form, map/pick data, roster changes and trustworthy match history |
| Other sports discovered later | Not independently researched until a provider/model is validated | Collection and labelling only | Sport-specific model and source evidence must be established before any recommendation is published |

## Free-plan request budget

### The Odds API

The current implementation now:

- Selects only leagues represented by the actual candidate competitions.
- Uses one region (`eu`) instead of two regions.
- Requests two markets (`h2h` and `totals`).
- Caps the run at five mapped leagues.

That caps the normal odds call cost at **10 credits per analysis run** (5 leagues × 1 region × 2 markets), before any provider-side reductions for markets not returned. At one scheduled run per day, the theoretical ceiling is 300 credits in a 30-day month, leaving 200 credits for manual runs and retries. This is a planning ceiling, not a guaranteed quota balance; the provider's response headers should be monitored.

Unmapped leagues are deliberately skipped rather than replaced with unrelated default leagues. Missing odds data must not be interpreted as a negative or positive prediction signal.

### API-Sports

The free plan lists 100 requests/day for each separate sport API. The result checker makes at most one date-level request for each sport actually present among eligible predictions: football, basketball, hockey, handball, baseball and rugby. These are separate API families with separate quotas. Repeated manual result checks can still consume requests, so caching and request accounting remain necessary. The provider warns that data availability varies by competition and can change; a missing event must remain unconfirmed rather than being treated as a loss.

### Football-Data.org

The free plan lists 12 competitions, delayed schedules/scores and 10 requests/minute. The existing integration makes one match-list request and can make up to six standings requests for matched competitions in a run. It must not be described as full global football coverage.

## Model-use rules derived from this audit

1. A fixture-verification response is not team-performance evidence.
2. Market odds are a market reference and EV input, not independent proof that a selection is likely.
3. Source-site predictions are candidate opinions, not independent statistical evidence.
4. Do not claim lineup, injury, goalie, player, or tactical data unless a named source actually supplied it and the data is current enough for pre-match use.
5. A sport with no validated independent data path should be labelled **insufficient independent data** and excluded from published recommendations, not assigned an invented sport model.
6. Data coverage must be shown by sport and competition, not just by total number of fixtures collected.
7. Free-tier availability is not a promise of unlimited uptime, commercial-use rights, or permanent access. Recheck provider terms and quotas before deployment changes.

## Sources checked

- Football-Data.org pricing and coverage: https://www.football-data.org/pricing and https://www.football-data.org/coverage
- Football-Data.org API rate limits: https://www.football-data.org/documentation/api
- API-Football free plan: https://www.api-football.com/pricing/
- The Odds API pricing and credit costs: https://the-odds-api.com/ and https://the-odds-api.com/liveapi/guides/v4/
- TheSportsDB free API and V1 schedule limits: https://www.thesportsdb.com/API.php and https://www.thesportsdb.com/documentation
- Gemini API pricing: https://ai.google.dev/gemini-api/docs/pricing
- MoneyPuck data-use terms: https://moneypuck.com/data.htm
- StatsBomb open data: https://github.com/statsbomb/open-data
- Tennis dataset licence example: https://github.com/tortuga-re/tennis/blob/main/DATA_LICENSE.md


## Result-verification update — 2026-12-12

- Baseball result verification is now wired to API-Sports Baseball. Only a documented FT status with numeric home/away totals can settle a score-based result; POST, CANC and ABD are recorded as event states without invented scores.
- Rugby result verification is now wired to API-Sports Rugby. Only FT/AET with numeric scores can settle a score-based result; POST, CANC and ABD are recorded as event states. Awarded (AW) and interrupted events remain unconfirmed.
- Duplicate same-team pairings on the same date are excluded for baseball and rugby because the current prediction record does not retain the provider game ID needed to distinguish doubleheaders.
- These changes expand result verification only. They do not add validated baseball or rugby prediction models and do not make those sports eligible for published recommendations.
- Volleyball remains unwired: the official documentation retrieval did not provide a usable games response schema in this review, so no parser was added.

Official references:
- API-Sports Baseball games documentation: https://api-sports.io/documentation/baseball/v1
- API-Sports Rugby games documentation: https://api-sports.io/documentation/rugby/v1
- API-Sports free-plan and availability terms: https://api-sports.io/ and https://api-sports.io/terms

---

## Multi-Sport Quantitative Model Expansion Matrix (`v2.4.0-durable-multi-sport`)

**Validation status definitions:**
- `IMPLEMENTED`: Mathematical formula wired; unit tests pending.
- `TESTED`: Mathematical probability engine, edge-case guards, and unit/integration tests pass; held strictly `SOURCE_ONLY` (excluded from SportyBet Desk) until free live data feeds and settled sample calibration are verified.
- `VALIDATED`: Verified independent stats feeds wired, calibration & synthetic tests pass, and scoped competition Desk publication is permitted.
- `PRODUCTION_READY`: Battle-tested across live scans, multiple free stats providers, settlement pipelines, and regression suites.

| Sport | Quantitative Method | Validation Status | Desk Eligible | Supported Competitions | Supported Markets | Excluded Markets | Free Data Feeds Wired |
|---|---|---|---|---|---|---|---|
| **Football** | Dixon-Coles Bivariate Poisson (`rho=-0.06`) + Team Elo + Venue Splits + Half-Goal Handicap | `PRODUCTION_READY` | Yes | Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Championship, Eredivisie, Primeira Liga, UCL/UEL & ESPN leagues | Match Winner, 1X2, Double Chance, Draw No Bet, BTTS, O/U 0.5–3.5 Goals, Team Total, Half-Goal Handicap | Correct Score, Result & Total, 1st/2nd Half Props, Win Either/Both Halves, Whole/Quarter Handicaps | Football-Data.org v4, ESPN Football, API-Sports Football, The Odds API |
| **Basketball** | Pace-Adjusted Offensive/Defensive Efficiency & League Normal Margin/Total Distributions | `VALIDATED` (NBA) / `TESTED` (WNBA, NCAAM) | NBA only | NBA (`VALIDATED`), WNBA & NCAA Men's Basketball (`TESTED`, gated) | Match Winner (incl. OT), O/U Points (`X.5`), Half-Point Handicap/Spread, Team Total Points | EuroLeague/BBL (no free efficiency splits), Quarter/Half Props, Player Props, Whole-Number Totals | ESPN `nba`, `wnba`, `mens-college-basketball` (requires >=3 games played), API-Sports Basketball, The Odds API |
| **Ice Hockey** | Independent Bivariate Poisson Grid (`0..12` goals) + Regulation 1X2 / OT Split | `VALIDATED` (NHL) | NHL only | NHL (`VALIDATED`); European/minor leagues excluded | Match Winner (incl. OT), 1X2 Regulation, Double Chance, DNB, O/U Goals (`X.5`), Puck Line, Team Total | Period Markets, Player Shots/Scorers, Whole-Number Puck Lines | ESPN `nhl` (requires >=3 games played), API-Sports Hockey, The Odds API |
| **Tennis** | ATP/WTA Rankings & Elo + Surface Dispersion (Clay/Grass/Hard) + BO3/BO5 Set Markov | `TESTED` | No (`SOURCE_ONLY`) | ATP & WTA Tour (rankings/scoreboard wired; pending settled validation) | Match Winner, Set Handicap (`±1.5`, `±2.5`), O/U Sets, O/U Games, Set Betting | 1st/2nd Set Props, Player Aces/Double Faults, Game Handicap | ESPN ATP/WTA Rankings & Scoreboards (Sackmann CC BY-NC-SA excluded) |
| **Table Tennis** | Logistic Player Elo (`s=520`) + Exact 11-Pt BO5/BO7 Set Binomial | `TESTED` | No (`SOURCE_ONLY`) | TT Cup, Setka Cup, WTT (no free stats API) | Match Winner, Set Handicap, O/U Sets, Set Betting | Individual Set Winners, Match Total Points | None verified at zero cost |
| **Volleyball** | 6-State Best-of-5 Set Markov (`3-0`/`3-1`/`3-2`) + 15-Pt 5th Set Compression & Conditional Points Mixture | `TESTED` | No (`SOURCE_ONLY`) | CEV, PlusLiga, SuperLega, International (no free stats API) | Match Winner, Set Handicap, O/U Sets, O/U Points, Set Betting | Individual Set Winners, Player Kill/Block Props | None verified at zero cost (TheSportsDB event existence only) |
| **Handball** | High-Scoring Strength Model (`μ≈28.5 g/team`) + Overdispersed Normal (`σ_m=5.4`, `σ_t=6.8`) & Draw Window | `TESTED` | No (`SOURCE_ONLY`) | EHF Champions League, Handball-Bundesliga, IHF | Match Winner, 1X2, Double Chance, DNB, Half-Goal Handicap, O/U Goals, Team Total | 1st/2nd Half Markets, Player Goals, Whole-Number Handicaps | API-Sports Handball (fixture & results verification) |
| **Baseball** | Team Batting (`RF/g`, `RA/g`) + Starting Pitcher ERA + Negative Binomial (`r=4.2`) Joint Run Matrix | `TESTED` | No (`SOURCE_ONLY`) | MLB (ESPN standings wired), NPB/KBO (no free feed) | Moneyline (incl. Extras), Run Line (`±1.5`, `±2.5`), O/U Runs, Team Total Runs | First 5 Innings (F5), Player Strikeouts/HRs, Ambiguous Doubleheaders | ESPN MLB Standings (`>=3` games played) & API-Sports Baseball |
| **Rugby** | Cluster-Scoring Efficiency (`μ≈22.5 pts/team`) + Normal Margin/Total (`σ_m=13.8`, `σ_t=15.6`) | `TESTED` | No (`SOURCE_ONLY`) | Six Nations, URC, Premiership Rugby, Top 14, Super Rugby | Match Winner, 1X2, Double Chance, DNB, Half-Point Handicap, O/U Points, Team Total | 1st Half Markets, Try Scorer Props, Margin Bands | ESPN Rugby Scoreboard (events), API-Sports Rugby (results verification) |
| **Field Hockey** | 60-Min Regulation Independent Bivariate Poisson (`μ≈2.45 g/team`) | `TESTED` | No (`SOURCE_ONLY`) | FIH Pro League, Euro Hockey League, International | Match Winner, 1X2, Double Chance, DNB, Half-Goal Handicap, O/U Goals, Team Total | Quarter Markets, Penalty Corner Props | None verified at zero cost |
| **Esports** | Title-Specific Logistic Elo (`Dota2`/`CS2`/`LoL`/`Valorant`) + Exact `BO1`/`BO3`/`BO5` Map Binomial | `TESTED` | No (`SOURCE_ONLY`) | Dota 2 (OpenDota Elo wired), CS2 / LoL / Valorant (no free rating API) | Match Winner, Map Handicap (`±1.5`, `±2.5`), O/U Maps, Map Betting | First Blood / Roshan / Pistol Round, Map Kill Totals, Single-Map Props | OpenDota `/api/teams` (`>=10` pro matches, Dota 2 Elo & wins/losses) |

### Key publication safety & integrity guarantees
1. **No silent Desk promotion**: `TESTED` and `IMPLEMENTED` models evaluate shadow probabilities purely for diagnostics and transparency, while `classifyConfidenceAndDecision` (`isSportModelValidated: false`), `quantModels.ts`, `scanDiagnostics.ts`, and `slipBuilder.ts` strictly keep them `SOURCE_ONLY` and excluded from SportyBet slips.
2. **Market-level validation**: Even within `PRODUCTION_READY` (Football) or `VALIDATED` (NBA/NHL) models, unmodelled periods (1st Half, Quarter, F5), player props, and whole-number handicaps return `hasMarketModelCoverage: false` (`SOURCE_ONLY`) rather than manufacturing probabilities.
3. **No statistical hallucination or odds leakage**: Source-site confidence percentages, 1X2 percentages, and bookmaker implied odds are never copied into quantitative model probabilities.
4. **Live UI & API inspection**: `GET /api/model-coverage` and the Scan Diagnostics UI render all 11 sports, validation tiers, supported/excluded markets, free feeds, and known limitations in real time.

