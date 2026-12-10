// OutcomeChad Sports
// SportMonks Football API v3 — Match Statistics
// Route: /api/football/stats?matchId=123
//
// Required Vercel Environment Variable:
// SPORTMONKS_API_TOKEN

const BASE_URL = "https://api.sportmonks.com/v3/football";

const CACHE_SECONDS = 30;
const STALE_SECONDS = 60;
const TIMEOUT_MS = 15000;

function getLocation(participantId, participants) {

  if (participantId == null) return "";

  const participant = participants.find(
    p => String(p.id) === String(participantId)
  );

  return String(
    participant?.meta?.location || ""
  ).toLowerCase();

}

function getStatisticValue(item) {

  return (
    item.data?.value ??
    item.value ??
    null
  );

}

function normalizeStatistics(statistics, participants) {

  if (!Array.isArray(statistics)) return [];

  const grouped = new Map();

  for (const item of statistics) {

    const type = item.type || {};

    const typeId =
      type.id ??
      item.type_id ??
      null;

    const name =
      type.name ||
      item.name ||
      `Statistic ${typeId ?? ""}`;

    const key = String(
      typeId ?? name
    );

    if (!grouped.has(key)) {

      grouped.set(key, {

        id: typeId,

        type_id: typeId,

        type: {
          id: typeId,
          name,
          code: type.code ?? null,
          developer_name: type.developer_name ?? null
        },

        name,

        home: null,
        away: null,

        home_value: null,
        away_value: null

      });

    }

    const row = grouped.get(key);

    const value = getStatisticValue(item);

    const location =
      String(item.location || "").toLowerCase() ||
      getLocation(item.participant_id, participants);

    if (location === "home") {

      row.home = value;
      row.home_value = value;

    }

    if (location === "away") {

      row.away = value;
      row.away_value = value;

    }

  }

  return Array.from(grouped.values());

}

function getScore(fixture, participants) {

  const result = {
    home: null,
    away: null
  };

  const scores = Array.isArray(fixture.scores)
    ? fixture.scores
    : [];

  const currentScores = scores.filter(item => {

    const description =
      String(
        item.description ||
        item.type?.description ||
        ""
      ).toUpperCase();

    return description === "CURRENT";

  });

  const selectedScores = currentScores.length
    ? currentScores
    : scores;

  for (const item of selectedScores) {

    const participantId =
      item.participant_id;

    const location = getLocation(
      participantId,
      participants
    );

    const goals =
      item.score?.goals ??
      item.score?.score ??
      item.goals ??
      null;

    if (location === "home") {
      result.home = goals;
    }

    if (location === "away") {
      result.away = goals;
    }

  }

  return result;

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

  const apiToken =
    process.env.SPORTMONKS_API_TOKEN;

  if (!apiToken) {

    return res.status(500).json({
      success: false,
      provider: "SportMonks",
      message: "SPORTMONKS_API_TOKEN is missing in Vercel."
    });

  }

  const matchId = String(
    req.query?.matchId || ""
  ).trim();

  if (!/^\d+$/.test(matchId)) {

    return res.status(400).json({
      success: false,
      message: "A valid SportMonks matchId is required."
    });

  }

  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, TIMEOUT_MS);

  try {

    const url = new URL(
      `${BASE_URL}/fixtures/${encodeURIComponent(matchId)}`
    );

    url.searchParams.set("api_token", apiToken);

    url.searchParams.set(
      "include",
      "participants;statistics.type;scores"
    );

    const response = await fetch(
      url.toString(),
      {
        method: "GET",
        headers: {
          Accept: "application/json"
        },
        signal: controller.signal
      }
    );

    const payload = await response.json().catch(
      () => null
    );

    if (!response.ok) {

      throw new Error(
        payload?.message ||
        payload?.error?.message ||
        `SportMonks returned HTTP ${response.status}`
      );

    }

    const fixture = payload?.data;

    if (
      !fixture ||
      String(fixture.id) !== matchId
    ) {

      return res.status(404).json({
        success: false,
        provider: "SportMonks",
        matchId,
        message: "Match was not found."
      });

    }

    const rawParticipants =
      Array.isArray(fixture.participants)
        ? fixture.participants
        : [];

    const participants = {

      home: rawParticipants.find(
        p => p.meta?.location === "home"
      ) || null,

      away: rawParticipants.find(
        p => p.meta?.location === "away"
      ) || null

    };

    const rawStatistics =
      Array.isArray(fixture.statistics)
        ? fixture.statistics
        : [];

    const statistics = normalizeStatistics(
      rawStatistics,
      rawParticipants
    );

    const score = getScore(
      fixture,
      rawParticipants
    );

    // Add goals as a statistic when scores are available.
    if (
      score.home !== null ||
      score.away !== null
    ) {

      const goalsRow = {

        id: "goals",

        type_id: "goals",

        type: {
          id: "goals",
          name: "Goals",
          code: "goals"
        },

        name: "Goals",

        home: score.home,
        away: score.away,

        home_value: score.home,
        away_value: score.away

      };

      statistics.unshift(goalsRow);

    }

    const homeStatistics = statistics.map(
      item => ({
        ...item,
        value: item.home
      })
    );

    const awayStatistics = statistics.map(
      item => ({
        ...item,
        value: item.away
      })
    );

    return res.status(200).json({

      success: true,

      provider: "SportMonks",

      matchId,

      available: statistics.length > 0,

      total: statistics.length,

      data: {

        matchId,

        fixture: {

          id: fixture.id,

          name: fixture.name || "",

          startingAt: fixture.starting_at || "",

          state: fixture.state || null

        },

        score,

        participants,

        statistics,

        homeStatistics,

        awayStatistics

      },

      // Original frontend compatibility.
      statistics,

      message: statistics.length
        ? "Match statistics retrieved successfully."
        : "No match statistics are currently available."

    });

  } catch (error) {

    console.error(
      "OutcomeChad statistics error:",
      error.message
    );

    const isTimeout =
      error.name === "AbortError";

    return res.status(
      isTimeout ? 504 : 502
    ).json({

      success: false,

      provider: "SportMonks",

      matchId,

      message: isTimeout
        ? "Statistics request timed out."
        : "Unable to retrieve match statistics.",

      error: error.message

    });

  } finally {

    clearTimeout(timeout);

  }

}