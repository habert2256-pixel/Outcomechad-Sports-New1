// ============================================================
// OUTCOMECHAD SPORTS
// FOOTBALL PREDICTIONS ENGINE
// SportMonks Football API v3
//
// API:
// /api/football/predictions
// /api/football/predictions?days=7
// /api/football/predictions?date=2026-12-10&days=7
//
// REQUIRED VERCEL ENVIRONMENT VARIABLE:
// SPORTMONKS_API_TOKEN
//
// FEATURES:
// - Home / Draw / Away probabilities
// - Over / Under 1.5, 2.5 and 3.5 goals
// - Both Teams To Score
// - Five likely correct scores
// - Expected goals
// - Historical form analysis
// - Data coverage confidence
// - Upcoming fixtures only
// - Excludes live and completed matches
// ============================================================

const BASE_URL = "https://api.sportmonks.com/v3/football";

const CACHE_SECONDS = 60;
const STALE_SECONDS = 120;

const FIXTURE_PER_PAGE = 50;
const FIXTURE_MAX_PAGES = 5;

const HISTORY_PER_PAGE = 50;
const HISTORY_MAX_PAGES = 2;

const MAX_PREDICTIONS = 50;
const CONCURRENCY = 4;

const REQUEST_TIMEOUT_MS = 40000;

const HOME_ADVANTAGE = 1.06;
const AWAY_ADJUSTMENT = 0.97;

const HISTORY_LIMIT = 12;
const MIN_MATCHES_REQUIRED = 3;

// ============================================================
// MEMORY CACHE
// ============================================================

const CACHE = new Map();

function getCached(key) {
  const item = CACHE.get(key);

  if (!item) return null;

  const age = (Date.now() - item.time) / 1000;

  if (age <= CACHE_SECONDS) {
    return {
      data: item.data,
      stale: false
    };
  }

  if (age <= STALE_SECONDS) {
    return {
      data: item.data,
      stale: true
    };
  }

  CACHE.delete(key);

  return null;
}

function setCached(key, data) {
  CACHE.set(key, {
    data,
    time: Date.now()
  });

  if (CACHE.size > 30) {
    const firstKey = CACHE.keys().next().value;
    CACHE.delete(firstKey);
  }
}

// ============================================================
// BASIC HELPERS
// ============================================================

function first(...values) {
  return values.find(value =>
    value !== undefined &&
    value !== null &&
    String(value).trim() !== ""
  ) ?? null;
}

function number(value, fallback = 0) {
  const n = Number(value);

  return Number.isFinite(n) ? n : fallback;
}

function round(value, digits = 2) {
  const factor = Math.pow(10, digits);

  return Math.round(number(value) * factor) / factor;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
}

function addDays(dateString, days) {
  const d = new Date(`${dateString}T12:00:00Z`);

  d.setUTCDate(d.getUTCDate() + days);

  return d.toISOString().slice(0, 10);
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

function timestamp(value) {
  if (value === undefined || value === null) return 0;

  if (typeof value === "number") {
    return value < 1e12 ? value * 1000 : value;
  }

  const parsed = new Date(value).getTime();

  return Number.isFinite(parsed) ? parsed : 0;
}

function responseJSON(res, status, data) {
  res.status(status).json(data);
}

// ============================================================
// CORS
// ============================================================

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");

  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET,OPTIONS"
  );

  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );

  res.setHeader(
    "Cache-Control",
    "no-store, max-age=0"
  );
}

// ============================================================
// SPORTMONKS REQUEST
// ============================================================

async function sportmonks(path, params = {}) {
  const token = process.env.SPORTMONKS_API_TOKEN;

  if (!token) {
    throw new Error(
      "SPORTMONKS_API_TOKEN is missing from Vercel environment variables."
    );
  }

  const url = new URL(`${BASE_URL}${path}`);

  url.searchParams.set("api_token", token);

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  });

  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT_MS
  );

  try {
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json"
      },
      signal: controller.signal
    });

    let payload;

    try {
      payload = await response.json();
    } catch {
      throw new Error("SportMonks returned invalid JSON.");
    }

    if (!response.ok) {
      const message =
        payload?.message ||
        payload?.error ||
        `SportMonks API error ${response.status}`;

      throw new Error(message);
    }

    if (payload?.errors && Object.keys(payload.errors).length) {
      throw new Error(
        JSON.stringify(payload.errors)
      );
    }

    return payload;

  } finally {
    clearTimeout(timeout);
  }
}

// ============================================================
// PAGINATION
// ============================================================

function paginationInfo(payload) {
  return (
    payload?.pagination ||
    payload?.meta?.pagination ||
    {}
  );
}

function hasMorePages(payload, page) {
  const p = paginationInfo(payload);

  if (p.has_more !== undefined) {
    return Boolean(p.has_more);
  }

  if (p.hasMore !== undefined) {
    return Boolean(p.hasMore);
  }

  if (p.current_page && p.last_page) {
    return Number(p.current_page) < Number(p.last_page);
  }

  return false;
}

// ============================================================
// FIXTURE STATUS
// ============================================================

function stateText(fixture) {
  const state = fixture?.state || {};

  return String(
    first(
      state.short_name,
      state.name,
      state.state,
      fixture?.status,
      fixture?.statusName,
      ""
    )
  ).toLowerCase();
}

function isFinished(fixture) {
  const state = stateText(fixture);

  return (
    /\bft\b/.test(state) ||
    /\baet\b/.test(state) ||
    /finished|full.?time|ended|after.?penalt/.test(state)
  );
}

function isLive(fixture) {
  const state = stateText(fixture);

  return (
    /live|in.?play|playing|half.?time|halftime/.test(state) ||
    /\b1h\b|\b2h\b|\bht\b|\bet\b|\bpen\b/.test(state)
  );
}

function isUnavailableState(fixture) {
  const state = stateText(fixture);

  return (
    /cancel|postpon|abandon|suspend|interrupted|delayed/.test(state)
  );
}

function isUpcoming(fixture) {
  if (!fixture) return false;

  if (isFinished(fixture)) return false;
  if (isLive(fixture)) return false;
  if (isUnavailableState(fixture)) return false;

  const kickoff = timestamp(
    first(
      fixture.starting_at_timestamp,
      fixture.starting_at,
      fixture.date,
      fixture.timestamp
    )
  );

  if (!kickoff) return false;

  // Never publish predictions after kickoff.
  return kickoff > Date.now();
}

// ============================================================
// TEAM NORMALIZATION
// ============================================================

function participantsOf(fixture) {
  return Array.isArray(fixture?.participants)
    ? fixture.participants
    : [];
}

function homeParticipant(fixture) {
  return participantsOf(fixture).find(
    p => String(p?.meta?.location || "").toLowerCase() === "home"
  ) || null;
}

function awayParticipant(fixture) {
  return participantsOf(fixture).find(
    p => String(p?.meta?.location || "").toLowerCase() === "away"
  ) || null;
}

function normalizeFixture(fixture) {
  const home = homeParticipant(fixture);
  const away = awayParticipant(fixture);

  const league = fixture?.league || {};

  const kickoff = timestamp(
    first(
      fixture.starting_at_timestamp,
      fixture.starting_at,
      fixture.date
    )
  );

  return {
    id: fixture.id,

    date: kickoff
      ? new Date(kickoff).toISOString()
      : null,

    timestamp: kickoff,

    competition: first(
      league.name,
      fixture.league_name,
      "Football"
    ),

    home: {
      id: home?.id ?? null,
      name: first(home?.name, "Home"),
      logo: first(home?.image_path, home?.logo, "")
    },

    away: {
      id: away?.id ?? null,
      name: first(away?.name, "Away"),
      logo: first(away?.image_path, away?.logo, "")
    },

    state: stateText(fixture)
  };
}

// ============================================================
// UPCOMING FIXTURES
// ============================================================

async function fetchFixturesForDate(date) {
  const results = [];

  let page = 1;

  while (page <= FIXTURE_MAX_PAGES) {
    const payload = await sportmonks(
      `/fixtures/date/${date}`,
      {
        include: "participants;league;state",
        per_page: FIXTURE_PER_PAGE,
        page
      }
    );

    const data = Array.isArray(payload?.data)
      ? payload.data
      : [];

    results.push(...data);

    if (!hasMorePages(payload, page)) break;

    page++;
  }

  return results;
}

async function fetchUpcomingFixtures(startDate, days) {
  const all = [];

  for (let i = 0; i <= days; i++) {
    const date = addDays(startDate, i);

    const fixtures = await fetchFixturesForDate(date);

    all.push(...fixtures);
  }

  const unique = new Map();

  for (const fixture of all) {
    if (!fixture?.id) continue;

    if (!isUpcoming(fixture)) continue;

    unique.set(String(fixture.id), fixture);
  }

  return [...unique.values()]
    .sort((a, b) => {
      const ta = timestamp(a.starting_at_timestamp || a.starting_at);
      const tb = timestamp(b.starting_at_timestamp || b.starting_at);

      return ta - tb;
    })
    .slice(0, MAX_PREDICTIONS);
}

// ============================================================
// HISTORICAL MATCHES
// ============================================================

function historyStartDate(fixture) {
  const kickoff = timestamp(
    fixture.starting_at_timestamp || fixture.starting_at
  );

  const d = new Date(kickoff);

  d.setUTCFullYear(d.getUTCFullYear() - 1);

  return d.toISOString().slice(0, 10);
}

function historyEndDate(fixture) {
  const kickoff = timestamp(
    fixture.starting_at_timestamp || fixture.starting_at
  );

  return new Date(kickoff)
    .toISOString()
    .slice(0, 10);
}

async function fetchTeamHistory(teamId, fixture) {
  const from = historyStartDate(fixture);
  const to = historyEndDate(fixture);

  const results = [];

  for (let page = 1; page <= HISTORY_MAX_PAGES; page++) {
    const payload = await sportmonks(
      `/fixtures/between/${from}/${to}/${teamId}`,
      {
        include: "participants;scores;state;league",
        per_page: HISTORY_PER_PAGE,
        page
      }
    );

    const data = Array.isArray(payload?.data)
      ? payload.data
      : [];

    results.push(...data);

    if (!hasMorePages(payload, page)) break;
  }

  return results;
}

// ============================================================
// SCORE EXTRACTION
// ============================================================

function scoreRows(fixture) {
  return Array.isArray(fixture?.scores)
    ? fixture.scores
    : [];
}

function participantLocation(fixture, score) {
  const participant = String(
    score?.score?.participant ||
    score?.participant ||
    ""
  ).toLowerCase();

  if (participant === "home") return "home";
  if (participant === "away") return "away";

  const id = String(
    score?.participant_id ??
    score?.score?.participant_id ??
    ""
  );

  const home = homeParticipant(fixture);
  const away = awayParticipant(fixture);

  if (home && id === String(home.id)) return "home";
  if (away && id === String(away.id)) return "away";

  return "";
}

function getFinalScores(fixture) {
  const scores = scoreRows(fixture);

  let home = null;
  let away = null;

  const preferred = [
    "CURRENT",
    "2ND_HALF",
    "EXTRA_TIME",
    "PENALTIES"
  ];

  for (const description of preferred) {
    const selected = scores.filter(
      x =>
        String(
          x?.description ||
          x?.score?.description ||
          ""
        ).toUpperCase() === description
    );

    for (const item of selected) {
      const location = participantLocation(fixture, item);

      const value = Number(
        item?.score?.goals ??
        item?.goals ??
        item?.score?.score
      );

      if (!Number.isFinite(value)) continue;

      if (location === "home") home = value;
      if (location === "away") away = value;
    }

    if (home !== null && away !== null) break;
  }

  return { home, away };
}

// ============================================================
// COMPLETED TEAM MATCHES
// ============================================================

function normalizeHistoryMatch(fixture, teamId) {
  if (!isFinished(fixture)) return null;

  const home = homeParticipant(fixture);
  const away = awayParticipant(fixture);

  if (!home || !away) return null;

  const team = String(teamId);

  const isHome = String(home.id) === team;
  const isAway = String(away.id) === team;

  if (!isHome && !isAway) return null;

  const scores = getFinalScores(fixture);

  if (scores.home === null || scores.away === null) {
    return null;
  }

  const goalsFor = isHome
    ? scores.home
    : scores.away;

  const goalsAgainst = isHome
    ? scores.away
    : scores.home;

  return {
    fixtureId: fixture.id,

    date: fixture.starting_at,

    isHome,

    goalsFor,
    goalsAgainst,

    result:
      goalsFor > goalsAgainst
        ? "W"
        : goalsFor === goalsAgainst
          ? "D"
          : "L"
  };
}

function recentTeamMatches(fixtures, teamId, targetFixture) {
  const targetTime = timestamp(
    targetFixture.starting_at_timestamp ||
    targetFixture.starting_at
  );

  const unique = new Map();

  for (const fixture of fixtures || []) {
    const kickoff = timestamp(
      fixture.starting_at_timestamp ||
      fixture.starting_at
    );

    if (!kickoff || kickoff >= targetTime) continue;

    const match = normalizeHistoryMatch(
      fixture,
      teamId
    );

    if (!match) continue;

    unique.set(String(match.fixtureId), match);
  }

  return [...unique.values()]
    .sort((a, b) =>
      timestamp(b.date) - timestamp(a.date)
    )
    .slice(0, HISTORY_LIMIT);
}

// ============================================================
// WEIGHTED TEAM STATISTICS
// ============================================================

function weightedAverage(matches, key) {
  if (!matches.length) return null;

  let total = 0;
  let weights = 0;

  matches.forEach((match, index) => {
    const weight = Math.pow(0.85, index);

    total += number(match[key]) * weight;
    weights += weight;
  });

  return weights ? total / weights : null;
}

function teamStats(matches) {
  const overall = {
    played: matches.length,
    wins: 0,
    draws: 0,
    losses: 0,
    goalsFor: 0,
    goalsAgainst: 0
  };

  const home = [];
  const away = [];

  matches.forEach(match => {
    if (match.result === "W") overall.wins++;
    if (match.result === "D") overall.draws++;
    if (match.result === "L") overall.losses++;

    overall.goalsFor += match.goalsFor;
    overall.goalsAgainst += match.goalsAgainst;

    if (match.isHome) home.push(match);
    else away.push(match);
  });

  return {
    overall,

    home,

    away,

    attack: weightedAverage(matches, "goalsFor"),

    defence: weightedAverage(matches, "goalsAgainst"),

    homeAttack: weightedAverage(home, "goalsFor"),

    homeDefence: weightedAverage(home, "goalsAgainst"),

    awayAttack: weightedAverage(away, "goalsFor"),

    awayDefence: weightedAverage(away, "goalsAgainst")
  };
}

// ============================================================
// EXPECTED GOALS
// ============================================================

function calculateExpectedGoals(homeStats, awayStats) {
  const leagueAverage = 1.35;

  const homeAttack =
    homeStats.homeAttack ??
    homeStats.attack ??
    leagueAverage;

  const homeDefence =
    homeStats.homeDefence ??
    homeStats.defence ??
    leagueAverage;

  const awayAttack =
    awayStats.awayAttack ??
    awayStats.attack ??
    leagueAverage;

  const awayDefence =
    awayStats.awayDefence ??
    awayStats.defence ??
    leagueAverage;

  const homeExpected =
    ((homeAttack + awayDefence) / 2) *
    HOME_ADVANTAGE;

  const awayExpected =
    ((awayAttack + homeDefence) / 2) *
    AWAY_ADJUSTMENT;

  return {
    home: round(clamp(homeExpected, 0.15, 5), 2),

    away: round(clamp(awayExpected, 0.15, 5), 2),

    total: round(
      clamp(homeExpected + awayExpected, 0.3, 9),
      2
    )
  };
}

// ============================================================
// POISSON DISTRIBUTION
// ============================================================

function factorial(n) {
  let result = 1;

  for (let i = 2; i <= n; i++) {
    result *= i;
  }

  return result;
}

function poisson(lambda, goals) {
  return (
    Math.exp(-lambda) *
    Math.pow(lambda, goals) /
    factorial(goals)
  );
}

function createGoalMatrix(homeExpected, awayExpected) {
  const matrix = [];

  let total = 0;

  for (let h = 0; h <= 10; h++) {
    for (let a = 0; a <= 10; a++) {
      const probability =
        poisson(homeExpected, h) *
        poisson(awayExpected, a);

      matrix.push({
        home: h,
        away: a,
        probability
      });

      total += probability;
    }
  }

  return matrix.map(item => ({
    ...item,
    probability: item.probability / total
  }));
}

// ============================================================
// PROBABILITY CALCULATIONS
// ============================================================

function calculateProbabilities(matrix) {
  const outcome = {
    home: 0,
    draw: 0,
    away: 0
  };

  const goals = {
    over15: 0,
    under15: 0,
    over25: 0,
    under25: 0,
    over35: 0,
    under35: 0
  };

  const btts = {
    yes: 0,
    no: 0
  };

  for (const item of matrix) {
    const h = item.home;
    const a = item.away;

    const total = h + a;
    const p = item.probability;

    if (h > a) outcome.home += p;
    else if (h === a) outcome.draw += p;
    else outcome.away += p;

    if (total >= 2) goals.over15 += p;
    else goals.under15 += p;

    if (total >= 3) goals.over25 += p;
    else goals.under25 += p;

    if (total >= 4) goals.over35 += p;
    else goals.under35 += p;

    if (h > 0 && a > 0) btts.yes += p;
    else btts.no += p;
  }

  const percent = value =>
    round(value * 100, 1);

  return {
    outcome: {
      home: percent(outcome.home),
      draw: percent(outcome.draw),
      away: percent(outcome.away)
    },

    goals: {
      over15: percent(goals.over15),
      under15: percent(goals.under15),

      over25: percent(goals.over25),
      under25: percent(goals.under25),

      over35: percent(goals.over35),
      under35: percent(goals.under35)
    },

    bothTeamsToScore: {
      yes: percent(btts.yes),
      no: percent(btts.no)
    },

    correctScores: matrix
      .slice()
      .sort((a, b) =>
        b.probability - a.probability
      )
      .slice(0, 5)
      .map(item => ({
        score: `${item.home}-${item.away}`,
        probability: percent(item.probability)
      }))
  };
}

// ============================================================
// DATA COVERAGE CONFIDENCE
// ============================================================

function calculateConfidence(homeMatches, awayMatches) {
  const homeCount = homeMatches.length;
  const awayCount = awayMatches.length;

  const average = (homeCount + awayCount) / 2;

  const balance = Math.min(homeCount, awayCount);

  const score = Math.round(
    clamp(
      (average / HISTORY_LIMIT) * 75 +
      (balance / HISTORY_LIMIT) * 25,
      0,
      100
    )
  );

  let level = "Low";

  if (
    homeCount >= 8 &&
    awayCount >= 8 &&
    score >= 75
  ) {
    level = "High";
  } else if (
    homeCount >= 5 &&
    awayCount >= 5 &&
    score >= 50
  ) {
    level = "Medium";
  }

  return {
    score,
    level,
    meaning: "Historical data coverage, not a guarantee of accuracy."
  };
}

// ============================================================
// ANALYSIS
// ============================================================

function createAnalysis(
  home,
  away,
  homeStats,
  awayStats,
  expected,
  probabilities
) {
  const notes = [];

  const homeForm = homeStats.overall;
  const awayForm = awayStats.overall;

  notes.push(
    `${home} has ${homeForm.wins} wins in its ${homeForm.played} recent completed matches.`
  );

  notes.push(
    `${away} has ${awayForm.wins} wins in its ${awayForm.played} recent completed matches.`
  );

  notes.push(
    `The model estimates ${expected.home.toFixed(2)} expected goals for ${home} and ${expected.away.toFixed(2)} for ${away}.`
  );

  const outcomes = probabilities.outcome;

  const strongest = Object.entries(outcomes)
    .sort((a, b) => b[1] - a[1])[0];

  const labels = {
    home: `${home} win`,
    draw: "Draw",
    away: `${away} win`
  };

  notes.push(
    `The highest match-result probability is ${labels[strongest[0]]} at ${strongest[1]}%.`
  );

  return notes;
}

// ============================================================
// BUILD ONE PREDICTION
// ============================================================

function buildPrediction(
  fixture,
  homeHistory,
  awayHistory
) {
  const normalized = normalizeFixture(fixture);

  const homeId = normalized.home.id;
  const awayId = normalized.away.id;

  const homeMatches = recentTeamMatches(
    homeHistory,
    homeId,
    fixture
  );

  const awayMatches = recentTeamMatches(
    awayHistory,
    awayId,
    fixture
  );

  const base = {
    fixtureId: fixture.id,

    date: normalized.date,

    timestamp: normalized.timestamp,

    competition: normalized.competition,

    home: normalized.home,

    away: normalized.away,

    available: false,

    expectedGoals: null,

    probabilities: null,

    confidence: {
      score: 0,
      level: "Unavailable",
      meaning: "Insufficient historical data."
    },

    sample: {
      homeMatches: homeMatches.length,
      awayMatches: awayMatches.length
    },

    analysis: []
  };

  if (
    homeMatches.length < MIN_MATCHES_REQUIRED ||
    awayMatches.length < MIN_MATCHES_REQUIRED
  ) {
    base.analysis = [
      "There is insufficient completed historical match data to generate a prediction."
    ];

    return base;
  }

  const homeStats = teamStats(homeMatches);
  const awayStats = teamStats(awayMatches);

  const expected = calculateExpectedGoals(
    homeStats,
    awayStats
  );

  const matrix = createGoalMatrix(
    expected.home,
    expected.away
  );

  const probabilities = calculateProbabilities(matrix);

  const confidence = calculateConfidence(
    homeMatches,
    awayMatches
  );

  base.available = true;

  base.expectedGoals = expected;

  base.probabilities = probabilities;

  base.confidence = confidence;

  base.analysis = createAnalysis(
    normalized.home.name,
    normalized.away.name,
    homeStats,
    awayStats,
    expected,
    probabilities
  );

  return base;
}

// ============================================================
// LIMITED CONCURRENCY
// ============================================================

async function mapLimit(items, limit, callback) {
  const results = new Array(items.length);

  let index = 0;

  async function worker() {
    while (true) {
      const current = index++;

      if (current >= items.length) return;

      try {
        results[current] = await callback(
          items[current],
          current
        );
      } catch (error) {
        results[current] = {
          error: error.message
        };
      }
    }
  }

  const workers = Array.from(
    {
      length: Math.min(limit, items.length)
    },
    () => worker()
  );

  await Promise.all(workers);

  return results;
}

// ============================================================
// GENERATE PREDICTIONS
// ============================================================

async function generatePredictions(startDate, days) {
  const fixtures = await fetchUpcomingFixtures(
    startDate,
    days
  );

  if (!fixtures.length) {
    return {
      data: [],
      totalFixtures: 0,
      predictionsAvailable: 0,
      predictionsUnavailable: 0,
      partial: false,
      errors: []
    };
  }

  const teams = new Map();

  for (const fixture of fixtures) {
    const home = homeParticipant(fixture);
    const away = awayParticipant(fixture);

    if (home?.id) {
      teams.set(String(home.id), {
        id: home.id,
        fixture
      });
    }

    if (away?.id) {
      teams.set(String(away.id), {
        id: away.id,
        fixture
      });
    }
  }

  const teamEntries = [...teams.values()];

  const historyResults = await mapLimit(
    teamEntries,
    CONCURRENCY,
    async team => ({
      id: String(team.id),
      history: await fetchTeamHistory(
        team.id,
        team.fixture
      )
    })
  );

  const historyMap = new Map();
  const errors = [];

  historyResults.forEach((result, index) => {
    if (result?.error) {
      errors.push({
        teamId: String(teamEntries[index].id),
        message: result.error
      });

      historyMap.set(
        String(teamEntries[index].id),
        []
      );

      return;
    }

    historyMap.set(
      String(result.id),
      result.history || []
    );
  });

  const predictions = fixtures.map(fixture => {
    const home = homeParticipant(fixture);
    const away = awayParticipant(fixture);

    return buildPrediction(
      fixture,

      historyMap.get(String(home?.id)) || [],

      historyMap.get(String(away?.id)) || []
    );
  });

  const available = predictions.filter(
    p => p.available
  ).length;

  return {
    data: predictions,

    totalFixtures: predictions.length,

    predictionsAvailable: available,

    predictionsUnavailable:
      predictions.length - available,

    partial: errors.length > 0,

    errors
  };
}

// ============================================================
// VERCEL API HANDLER
// ============================================================

module.exports = async function handler(req, res) {
  cors(res);

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "GET") {
    return responseJSON(res, 405, {
      success: false,
      message: "Method not allowed."
    });
  }

  if (!process.env.SPORTMONKS_API_TOKEN) {
    return responseJSON(res, 500, {
      success: false,
      message: "SPORTMONKS_API_TOKEN is not configured."
    });
  }

  try {
    const query = req.query || {};

    const requestedDate = String(
      query.date || todayUTC()
    );

    if (!validDate(requestedDate)) {
      return responseJSON(res, 400, {
        success: false,
        message: "Invalid date. Use YYYY-MM-DD."
      });
    }

    const days = clamp(
      Math.floor(number(query.days, 7)),
      0,
      7
    );

    const cacheKey =
      `predictions:${requestedDate}:${days}`;

    const cached = getCached(cacheKey);

    let result;
    let stale = false;

    if (cached) {
      result = cached.data;
      stale = cached.stale;
    } else {
      result = await generatePredictions(
        requestedDate,
        days
      );

      setCached(cacheKey, result);
    }

    // IMPORTANT:
    // Recheck kickoff times immediately before returning.
    // This prevents cached pre-match predictions from
    // remaining visible after a fixture has started.

    const now = Date.now();

    const upcoming = (result.data || []).filter(
      prediction =>
        Number(prediction.timestamp) > now
    );

    const available = upcoming.filter(
      prediction => prediction.available === true
    ).length;

    return responseJSON(res, 200, {
      success: true,

      provider: "SportMonks",

      model: "OutcomeChad Poisson Model v1.0",

      dateRange: {
        start: requestedDate,
        end: addDays(requestedDate, days),
        days
      },

      generatedAt: new Date().toISOString(),

      totalFixtures: upcoming.length,

      predictionsAvailable: available,

      predictionsUnavailable:
        upcoming.length - available,

      partial: Boolean(result.partial),

      stale,

      errors: result.errors || [],

      data: upcoming,

      notes: [
        "Only fixtures with future kickoff timestamps are returned.",
        "Live, completed, postponed and cancelled matches are excluded.",
        "Predictions use historical completed match results.",
        "The model uses an independent Poisson goal distribution.",
        "Confidence measures historical data coverage, not guaranteed accuracy.",
        "The model does not currently account for injuries, suspensions, confirmed lineups, weather or tactical changes.",
        "The model is experimental and requires historical backtesting."
      ]
    });

  } catch (error) {
    console.error(
      "OutcomeChad predictions error:",
      error
    );

    return responseJSON(res, 500, {
      success: false,

      message: "Unable to generate football predictions.",

      error: error.message
    });
  }
};