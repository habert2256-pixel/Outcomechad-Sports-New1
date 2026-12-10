// OutcomeChad Sports
// SportMonks Football API v3 — Predictions Engine
// Route: /api/football/predictions?date=YYYY-MM-DD&days=7
//
// Required Vercel Environment Variable:
// SPORTMONKS_API_TOKEN
//
// Returns model-based probabilities for upcoming fixtures from the
// requested date through the next `days` calendar days (inclusive).
//
// IMPORTANT:
// - This endpoint estimates probabilities; it does not guarantee outcomes.
// - It uses completed team fixtures returned by SportMonks.
// - No bookmaker odds or fabricated statistics are used.
// - Keep the SportMonks token on the server; never expose it in index.html.

const BASE_URL = "https://api.sportmonks.com/v3/football";

const CACHE_SECONDS = 300;
const STALE_SECONDS = 600;

const FIXTURE_PER_PAGE = 50;
const FIXTURE_MAX_PAGES = 5;
const HISTORY_PER_PAGE = 50;
const HISTORY_MAX_PAGES = 2;

const MAX_PREDICTIONS = 50;
const CONCURRENCY = 8;
const REQUEST_TIMEOUT_MS = 45000;

const FIXTURE_INCLUDE =
  "participants;league;state;venue;round";

const HISTORY_INCLUDE =
  "participants;scores;league;state";

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function toDateString(date) {
  return date.toISOString().slice(0, 10);
}

function shiftDate(dateString, days) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return toDateString(date);
}

function getParticipant(participants, location) {
  return (Array.isArray(participants) ? participants : []).find(
    item =>
      String(item?.meta?.location || "").toLowerCase() === location
  ) || {};
}

function parseStartingAt(value) {
  if (!value) return null;

  const normalized = String(value).includes("T")
    ? String(value)
    : String(value).replace(" ", "T");

  const withZone = /Z$|[+-]\d{2}:\d{2}$/.test(normalized)
    ? normalized
    : `${normalized}Z`;

  const timestamp = Date.parse(withZone);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function isFinished(match) {
  const state = match?.state || {};
  const shortName = String(state.short_name || "").toUpperCase();
  const name = String(state.name || state.state || "").toLowerCase();

  return [
    "FT",
    "AET",
    "FT_PEN",
    "FINISHED",
    "AFTER EXTRA TIME",
    "AFTER PENALTIES"
  ].includes(shortName) ||
    name.includes("finished") ||
    name.includes("full time") ||
    name.includes("after extra time") ||
    name.includes("after penalties");
}

function getSideScore(scores, participant, location) {
  const list = Array.isArray(scores) ? scores : [];
  const teamId = participant?.id;

  const candidates = list.filter(item => {
    const side = item?.score?.participant;
    const description = String(item?.description || "").toUpperCase();

    if (description !== "CURRENT") return false;

    if (String(side || "").toLowerCase() === location) {
      return true;
    }

    return (
      teamId !== undefined &&
      teamId !== null &&
      String(side) === String(teamId)
    );
  });

  let selected = candidates[0];

  if (!selected) {
    const fallback = list.filter(item => {
      const side = item?.score?.participant;

      return (
        String(side || "").toLowerCase() === location ||
        (
          teamId !== undefined &&
          teamId !== null &&
          String(side) === String(teamId)
        )
      );
    });

    selected = fallback[fallback.length - 1];
  }

  const value = selected?.score?.goals;

  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function normalizeCompletedFixture(match, teamId) {
  if (!match || !isFinished(match)) return null;

  const participants = Array.isArray(match.participants)
    ? match.participants
    : [];

  const home = getParticipant(participants, "home");
  const away = getParticipant(participants, "away");

  if (!home.id || !away.id) return null;

  const homeScore = getSideScore(match.scores, home, "home");
  const awayScore = getSideScore(match.scores, away, "away");

  if (homeScore === null || awayScore === null) return null;

  const id = String(teamId);
  const isHome = String(home.id) === id;
  const isAway = String(away.id) === id;

  if (!isHome && !isAway) return null;

  return {
    fixtureId: String(match.id),
    date: match.starting_at || "",
    timestamp: parseStartingAt(match.starting_at) || 0,
    isHome,
    goalsFor: isHome ? homeScore : awayScore,
    goalsAgainst: isHome ? awayScore : homeScore,
    opponent: isHome ? away.name : home.name,
    league: match.league?.name || "Unknown competition"
  };
}

async function requestSportMonks(path, token, signal, params = {}) {
  const url = new URL(`${BASE_URL}${path}`);

  url.searchParams.set("api_token", token);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
    signal
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(
      payload?.message ||
      payload?.error?.message ||
      `SportMonks returned HTTP ${response.status}`
    );
  }

  return payload;
}

async function fetchFixturesForDate(date, token, signal) {
  const all = [];

  for (let page = 1; page <= FIXTURE_MAX_PAGES; page++) {
    const payload = await requestSportMonks(
      `/fixtures/date/${date}`,
      token,
      signal,
      {
        include: FIXTURE_INCLUDE,
        per_page: FIXTURE_PER_PAGE,
        page,
        timezone: "UTC"
      }
    );

    if (!Array.isArray(payload?.data)) {
      throw new Error(`Invalid fixtures response for ${date}.`);
    }

    all.push(...payload.data);

    const pagination =
      payload?.pagination ||
      payload?.meta?.pagination ||
      {};

    const hasMore =
      pagination.has_more === true ||
      pagination.has_more_pages === true;

    if (!hasMore || payload.data.length === 0) break;
  }

  return all;
}

async function fetchTeamHistory(teamId, startDate, endDate, token, signal) {
  const all = [];
  const path =
    `/fixtures/between/${startDate}/${endDate}/${encodeURIComponent(teamId)}`;

  for (let page = 1; page <= HISTORY_MAX_PAGES; page++) {
    const payload = await requestSportMonks(path, token, signal, {
      include: HISTORY_INCLUDE,
      per_page: HISTORY_PER_PAGE,
      page,
      timezone: "UTC"
    });

    if (!Array.isArray(payload?.data)) {
      throw new Error(`Invalid history response for team ${teamId}.`);
    }

    all.push(...payload.data);

    const pagination =
      payload?.pagination ||
      payload?.meta?.pagination ||
      {};

    const hasMore =
      pagination.has_more === true ||
      pagination.has_more_pages === true;

    if (!hasMore || payload.data.length === 0) break;
  }

  return all;
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;

      try {
        results[index] = {
          status: "fulfilled",
          value: await worker(items[index], index)
        };
      } catch (error) {
        results[index] = {
          status: "rejected",
          reason: error
        };
      }
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, () => runWorker())
  );

  return results;
}

function uniqueCompletedHistory(fixtures, teamId, beforeTimestamp) {
  const seen = new Set();

  return (fixtures || [])
    .map(match => normalizeCompletedFixture(match, teamId))
    .filter(match => {
      if (!match) return false;
      if (!match.timestamp || match.timestamp >= beforeTimestamp) return false;
      if (seen.has(match.fixtureId)) return false;

      seen.add(match.fixtureId);
      return true;
    })
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 20);
}

function weightedAverage(matches, field, filterFn = () => true) {
  const selected = matches.filter(filterFn).slice(0, 12);

  if (!selected.length) return null;

  let weightedTotal = 0;
  let totalWeight = 0;

  selected.forEach((match, index) => {
    const value = Number(match[field]);
    if (!Number.isFinite(value)) return;

    const weight = Math.pow(0.90, index);
    weightedTotal += value * weight;
    totalWeight += weight;
  });

  return totalWeight ? weightedTotal / totalWeight : null;
}

function average(values) {
  const valid = values.filter(value =>
    Number.isFinite(value) && value >= 0
  );

  if (!valid.length) return null;

  return valid.reduce((sum, value) => sum + value, 0) / valid.length;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function teamMetrics(history) {
  const recent = history.slice(0, 12);

  const overallScored = weightedAverage(recent, "goalsFor");
  const overallConceded = weightedAverage(recent, "goalsAgainst");

  const homeMatches = recent.filter(match => match.isHome);
  const awayMatches = recent.filter(match => !match.isHome);

  const homeScored = weightedAverage(homeMatches, "goalsFor");
  const homeConceded = weightedAverage(homeMatches, "goalsAgainst");
  const awayScored = weightedAverage(awayMatches, "goalsFor");
  const awayConceded = weightedAverage(awayMatches, "goalsAgainst");

  return {
    played: recent.length,
    homePlayed: homeMatches.length,
    awayPlayed: awayMatches.length,
    overallScored,
    overallConceded,
    homeScored,
    homeConceded,
    awayScored,
    awayConceded,
    wins: recent.filter(match => match.goalsFor > match.goalsAgainst).length,
    draws: recent.filter(match => match.goalsFor === match.goalsAgainst).length,
    losses: recent.filter(match => match.goalsFor < match.goalsAgainst).length
  };
}

function blendedSplit(splitValue, overallValue, splitCount) {
  if (splitValue === null || overallValue === null) {
    return splitValue ?? overallValue;
  }

  const splitWeight = splitCount >= 4 ? 0.70 :
    splitCount >= 2 ? 0.50 : 0.25;

  return (
    splitValue * splitWeight +
    overallValue * (1 - splitWeight)
  );
}

function poissonProbability(goals, lambda) {
  if (goals === 0) return Math.exp(-lambda);

  let factorial = 1;
  for (let i = 2; i <= goals; i++) factorial *= i;

  return Math.exp(-lambda) * Math.pow(lambda, goals) / factorial;
}

function buildProbabilityModel(homeExpected, awayExpected) {
  const maxGoals = 10;
  const matrix = [];

  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let btts = 0;
  let over15 = 0;
  let over25 = 0;
  let over35 = 0;
  let totalMass = 0;

  for (let homeGoals = 0; homeGoals <= maxGoals; homeGoals++) {
    for (let awayGoals = 0; awayGoals <= maxGoals; awayGoals++) {
      const probability =
        poissonProbability(homeGoals, homeExpected) *
        poissonProbability(awayGoals, awayExpected);

      totalMass += probability;

      if (homeGoals > awayGoals) homeWin += probability;
      else if (homeGoals === awayGoals) draw += probability;
      else awayWin += probability;

      if (homeGoals > 0 && awayGoals > 0) btts += probability;

      const totalGoals = homeGoals + awayGoals;
      if (totalGoals >= 2) over15 += probability;
      if (totalGoals >= 3) over25 += probability;
      if (totalGoals >= 4) over35 += probability;

      matrix.push({
        homeGoals,
        awayGoals,
        probability
      });
    }
  }

  const normalize = value => totalMass > 0 ? value / totalMass : 0;

  const scorelines = matrix
    .sort((a, b) => b.probability - a.probability)
    .slice(0, 5)
    .map(item => ({
      score: `${item.homeGoals}-${item.awayGoals}`,
      homeGoals: item.homeGoals,
      awayGoals: item.awayGoals,
      probability: roundPercent(normalize(item.probability))
    }));

  return {
    outcome: {
      home: roundPercent(normalize(homeWin)),
      draw: roundPercent(normalize(draw)),
      away: roundPercent(normalize(awayWin))
    },
    goals: {
      over15: roundPercent(normalize(over15)),
      under15: roundPercent(1 - normalize(over15)),
      over25: roundPercent(normalize(over25)),
      under25: roundPercent(1 - normalize(over25)),
      over35: roundPercent(normalize(over35)),
      under35: roundPercent(1 - normalize(over35))
    },
    bothTeamsToScore: {
      yes: roundPercent(normalize(btts)),
      no: roundPercent(1 - normalize(btts))
    },
    correctScores: scorelines
  };
}

function roundPercent(value) {
  return Math.round(value * 1000) / 10;
}

function confidenceRating(homeMetrics, awayMetrics) {
  const sample = Math.min(homeMetrics.played, awayMetrics.played);

  let score = 35 + Math.min(sample, 12) * 3;

  if (homeMetrics.homePlayed >= 3) score += 5;
  if (awayMetrics.awayPlayed >= 3) score += 5;

  if (
    homeMetrics.overallScored !== null &&
    homeMetrics.overallConceded !== null &&
    awayMetrics.overallScored !== null &&
    awayMetrics.overallConceded !== null
  ) {
    score += 5;
  }

  score = Math.round(clamp(score, 35, 85));

  return {
    score,
    level: score >= 70 ? "High" : score >= 55 ? "Medium" : "Low",
    basis: "Data-coverage rating based on completed-match sample size and home/away coverage; not a guarantee of accuracy."
  };
}

function buildExplanation(homeName, awayName, homeMetrics, awayMetrics, homeExpected, awayExpected) {
  const homeForm = `${homeMetrics.wins} wins, ${homeMetrics.draws} draws and ${homeMetrics.losses} losses`;
  const awayForm = `${awayMetrics.wins} wins, ${awayMetrics.draws} draws and ${awayMetrics.losses} losses`;

  return [
    `${homeName}: ${homeMetrics.played} recent completed matches (${homeForm}); weighted scoring average ${homeMetrics.overallScored?.toFixed(2) ?? "unavailable"} goals and conceding average ${homeMetrics.overallConceded?.toFixed(2) ?? "unavailable"}.`,
    `${awayName}: ${awayMetrics.played} recent completed matches (${awayForm}); weighted scoring average ${awayMetrics.overallScored?.toFixed(2) ?? "unavailable"} goals and conceding average ${awayMetrics.overallConceded?.toFixed(2) ?? "unavailable"}.`,
    `Estimated goals: ${homeName} ${homeExpected.toFixed(2)}, ${awayName} ${awayExpected.toFixed(2)}. Estimates are derived from recent overall and venue-specific scoring/conceding records.`
  ];
}

function makePrediction(fixture, histories) {
  const participants = fixture.participants || [];
  const home = getParticipant(participants, "home");
  const away = getParticipant(participants, "away");

  if (!home.id || !away.id) return null;

  const startTimestamp = parseStartingAt(fixture.starting_at);
  if (!startTimestamp || startTimestamp <= Date.now()) return null;

  const homeHistory = uniqueCompletedHistory(
    histories.get(String(home.id)) || [],
    home.id,
    startTimestamp
  );

  const awayHistory = uniqueCompletedHistory(
    histories.get(String(away.id)) || [],
    away.id,
    startTimestamp
  );

  if (homeHistory.length < 3 || awayHistory.length < 3) {
    return {
      fixtureId: String(fixture.id),
      date: fixture.starting_at,
      competition: fixture.league?.name || "Football",
      home: {
        id: home.id,
        name: home.name || "Home",
        logo: home.image_path || ""
      },
      away: {
        id: away.id,
        name: away.name || "Away",
        logo: away.image_path || ""
      },
      available: false,
      reason: "Insufficient completed historical matches. At least three valid matches per team are required.",
      sample: {
        home: homeHistory.length,
        away: awayHistory.length
      }
    };
  }

  const homeMetrics = teamMetrics(homeHistory);
  const awayMetrics = teamMetrics(awayHistory);

  const homeAttack = blendedSplit(
    homeMetrics.homeScored,
    homeMetrics.overallScored,
    homeMetrics.homePlayed
  );

  const awayDefence = blendedSplit(
    awayMetrics.awayConceded,
    awayMetrics.overallConceded,
    awayMetrics.awayPlayed
  );

  const awayAttack = blendedSplit(
    awayMetrics.awayScored,
    awayMetrics.overallScored,
    awayMetrics.awayPlayed
  );

  const homeDefence = blendedSplit(
    homeMetrics.homeConceded,
    homeMetrics.overallConceded,
    homeMetrics.homePlayed
  );

  let homeExpected = average([homeAttack, awayDefence]);
  let awayExpected = average([awayAttack, homeDefence]);

  if (homeExpected === null || awayExpected === null) {
    return {
      fixtureId: String(fixture.id),
      available: false,
      reason: "Insufficient scoring data to calculate expected goals."
    };
  }

  homeExpected = clamp(homeExpected * 1.06, 0.20, 3.50);
  awayExpected = clamp(awayExpected * 0.97, 0.20, 3.50);

  const probabilities = buildProbabilityModel(
    homeExpected,
    awayExpected
  );

  const confidence = confidenceRating(
    homeMetrics,
    awayMetrics
  );

  return {
    fixtureId: String(fixture.id),
    date: fixture.starting_at,
    timestamp: startTimestamp,
    competition: fixture.league?.name || "Football",
    country: fixture.league?.country?.name || "",
    home: {
      id: home.id,
      name: home.name || "Home",
      logo: home.image_path || ""
    },
    away: {
      id: away.id,
      name: away.name || "Away",
      logo: away.image_path || ""
    },
    available: true,
    expectedGoals: {
      home: roundPercent(homeExpected) / 100,
      away: roundPercent(awayExpected) / 100,
      total: roundPercent(homeExpected + awayExpected) / 100
    },
    probabilities,
    confidence,
    sample: {
      homeMatches: homeMetrics.played,
      awayMatches: awayMetrics.played,
      homeVenueMatches: homeMetrics.homePlayed,
      awayVenueMatches: awayMetrics.awayPlayed
    },
    form: {
      home: {
        wins: homeMetrics.wins,
        draws: homeMetrics.draws,
        losses: homeMetrics.losses,
        goalsScoredAverage: roundPercent(homeMetrics.overallScored) / 100,
        goalsConcededAverage: roundPercent(homeMetrics.overallConceded) / 100
      },
      away: {
        wins: awayMetrics.wins,
        draws: awayMetrics.draws,
        losses: awayMetrics.losses,
        goalsScoredAverage: roundPercent(awayMetrics.overallScored) / 100,
        goalsConcededAverage: roundPercent(awayMetrics.overallConceded) / 100
      }
    },
    analysis: buildExplanation(
      home.name || "Home",
      away.name || "Away",
      homeMetrics,
      awayMetrics,
      homeExpected,
      awayExpected
    ),
    model: {
      name: "OutcomeChad Poisson Model",
      version: "1.0",
      method: "Independent Poisson goal model using weighted recent scoring/conceding averages and venue-specific blending.",
      disclaimer: "Probabilities are statistical estimates, not guarantees. The model does not currently incorporate injuries, confirmed lineups, suspensions, weather or bookmaker odds."
    }
  };
}

export default async function handler(req, res) {
  res.setHeader(
    "Cache-Control",
    `s-maxage=${CACHE_SECONDS}, stale-while-revalidate=${STALE_SECONDS}`
  );

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");

    return res.status(405).json({
      success: false,
      message: "Method not allowed."
    });
  }

  const token = process.env.SPORTMONKS_API_TOKEN;

  if (!token) {
    return res.status(500).json({
      success: false,
      provider: "SportMonks",
      message: "SPORTMONKS_API_TOKEN is missing in Vercel."
    });
  }

  const requestedDate = String(req.query?.date || "").trim();
  const startDate = requestedDate || toDateString(new Date());

  if (!validDate(startDate)) {
    return res.status(400).json({
      success: false,
      message: "A valid date is required in YYYY-MM-DD format."
    });
  }

  const requestedDays = Number(req.query?.days ?? 7);
  const days = Number.isFinite(requestedDays)
    ? clamp(Math.floor(requestedDays), 1, 7)
    : 7;

  const endDate = shiftDate(startDate, days);
  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  try {
    const dates = Array.from(
      { length: days + 1 },
      (_, index) => shiftDate(startDate, index)
    );

    const fixtureResults = await mapWithConcurrency(
      dates,
      4,
      date => fetchFixturesForDate(
        date,
        token,
        controller.signal
      )
    );

    const fixtureErrors = fixtureResults
      .filter(result => result.status === "rejected")
      .map(result => result.reason?.message || "Fixture request failed.");

    const allFixtures = fixtureResults
      .filter(result => result.status === "fulfilled")
      .flatMap(result => result.value || []);

    const seenFixtures = new Set();

    const upcomingFixtures = allFixtures
      .filter(fixture => {
        if (!fixture?.id || seenFixtures.has(String(fixture.id))) {
          return false;
        }

        seenFixtures.add(String(fixture.id));

        const state = fixture.state || {};
        const shortName = String(state.short_name || "").toUpperCase();
        const stateName = String(state.name || state.state || "").toLowerCase();

        const excluded =
          ["FT", "AET", "FT_PEN", "CANC", "POSTP", "SUSP", "ABD", "AWD", "WO"].includes(shortName) ||
          stateName.includes("finished") ||
          stateName.includes("cancel") ||
          stateName.includes("postpon") ||
          stateName.includes("suspend") ||
          stateName.includes("abandon");

        const timestamp = parseStartingAt(fixture.starting_at);

        return (
          !excluded &&
          timestamp !== null &&
          timestamp > Date.now() &&
          timestamp <= Date.parse(`${endDate}T23:59:59Z`)
        );
      })
      .sort((a, b) =>
        parseStartingAt(a.starting_at) - parseStartingAt(b.starting_at)
      )
      .slice(0, MAX_PREDICTIONS);

    if (!upcomingFixtures.length) {
      return res.status(200).json({
        success: true,
        provider: "SportMonks",
        model: "OutcomeChad Poisson Model v1.0",
        dateRange: {
          from: startDate,
          to: endDate,
          days
        },
        totalFixtures: 0,
        predictionsAvailable: 0,
        predictionsUnavailable: 0,
        partial: fixtureErrors.length > 0,
        errors: fixtureErrors,
        data: [],
        message: "No upcoming fixtures were found in the requested date range."
      });
    }

    const teamIds = [
      ...new Set(
        upcomingFixtures.flatMap(fixture => {
          const home = getParticipant(fixture.participants, "home");
          const away = getParticipant(fixture.participants, "away");
          return [home.id, away.id].filter(Boolean).map(String);
        })
      )
    ];

    const historyStart = shiftDate(startDate, -365);

    const historyResults = await mapWithConcurrency(
      teamIds,
      CONCURRENCY,
      teamId => fetchTeamHistory(
        teamId,
        historyStart,
        endDate,
        token,
        controller.signal
      )
    );

    const histories = new Map();
    const historyErrors = [];

    historyResults.forEach((result, index) => {
      const teamId = teamIds[index];

      if (result.status === "fulfilled") {
        histories.set(String(teamId), result.value || []);
      } else {
        histories.set(String(teamId), []);
        historyErrors.push({
          teamId,
          message: result.reason?.message || "Team history request failed."
        });
      }
    });

    const predictions = upcomingFixtures
      .map(fixture => makePrediction(fixture, histories))
      .filter(Boolean);

    const availableCount = predictions.filter(
      prediction => prediction.available
    ).length;

    const errors = [
      ...fixtureErrors.map(message => ({
        section: "fixtures",
        message
      })),
      ...historyErrors.map(error => ({
        section: "teamHistory",
        ...error
      }))
    ];

    return res.status(200).json({
      success: true,
      provider: "SportMonks",
      model: "OutcomeChad Poisson Model v1.0",
      dateRange: {
        from: startDate,
        to: endDate,
        days
      },
      totalFixtures: predictions.length,
      predictionsAvailable: availableCount,
      predictionsUnavailable: predictions.length - availableCount,
      partial: errors.length > 0,
      errors,
      data: predictions,
      notes: {
        probabilities: "Percentages are model estimates and may not total exactly 100.0 due to rounding.",
        confidence: "Confidence measures historical data coverage, not the likelihood that a particular selection will win.",
        history: "Uses up to 20 completed fixtures per team from the preceding 365 days, with the most recent 12 used for weighted averages.",
        limitations: "The model does not currently include injuries, suspensions, confirmed lineups, weather, tactical changes or bookmaker odds.",
        coverage: `At most ${MAX_PREDICTIONS} upcoming fixtures are processed per request.`
      }
    });

  } catch (error) {
    console.error(
      "OutcomeChad predictions error:",
      error.message
    );

    return res.status(
      error.name === "AbortError" ? 504 : 502
    ).json({
      success: false,
      provider: "SportMonks",
      message:
        error.name === "AbortError"
          ? "Predictions request timed out. Try a smaller date range."
          : "Unable to generate football predictions.",
      error: error.message
    });

  } finally {
    clearTimeout(timeout);
  }
}