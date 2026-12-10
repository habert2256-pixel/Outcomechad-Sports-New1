// OutcomeChad Sports
// SportMonks Football API v3 — Enhanced Match Statistics
// Route: /api/football/stats?matchId=123
//
// Required Vercel Environment Variable:
// SPORTMONKS_API_TOKEN

const BASE_URL = "https://api.sportmonks.com/v3/football";

const CACHE_SECONDS = 30;
const STALE_SECONDS = 60;
const TIMEOUT_MS = 15000;

function normalizeStatistics(statistics, participants = []) {

  if (!Array.isArray(statistics)) {
    return [];
  }

  const home = participants.find(
    p => p.meta?.location === "home"
  );

  const away = participants.find(
    p => p.meta?.location === "away"
  );

  return statistics.map(item => {

    const value =
      item.data?.value ??
      item.value ??
      null;

    const participantId =
      item.participant_id ?? null;

    let location = String(
      item.location || ""
    ).toLowerCase();

    if (!location && participantId != null) {

      if (String(participantId) === String(home?.id)) {
        location = "home";
      }

      if (String(participantId) === String(away?.id)) {
        location = "away";
      }

    }

    const type = item.type || {};

    const typeName =
      type.name ||
      item.name ||
      `Statistic ${item.type_id ?? ""}`;

    return {

      id: item.id ?? null,

      fixture_id: item.fixture_id ?? null,

      type_id:
        item.type_id ??
        type.id ??
        null,

      participant_id: participantId,

      location,

      side: location,

      type: {

        id:
          type.id ??
          item.type_id ??
          null,

        name: typeName,

        code: type.code ?? null,

        developer_name:
          type.developer_name ?? null

      },

      name: typeName,

      data: {
        value
      },

      value,

      raw: item

    };

  });

}

function getParticipants(participants) {

  if (!Array.isArray(participants)) {
    return {
      home: null,
      away: null
    };
  }

  return {

    home: participants.find(
      p => p.meta?.location === "home"
    ) || null,

    away: participants.find(
      p => p.meta?.location === "away"
    ) || null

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

  const apiToken =
    process.env.SPORTMONKS_API_TOKEN;

  if (!apiToken) {

    return res.status(500).json({

      success: false,

      provider: "SportMonks",

      message:
        "SPORTMONKS_API_TOKEN is missing in Vercel."

    });

  }

  const matchId = String(
    req.query?.matchId || ""
  ).trim();

  if (!/^\d+$/.test(matchId)) {

    return res.status(400).json({

      success: false,

      message:
        "A valid SportMonks matchId is required."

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
      "participants;statistics.type"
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

    const rawStatistics = Array.isArray(
      fixture.statistics
    )
      ? fixture.statistics
      : [];

    const participants = getParticipants(
      fixture.participants
    );

    const statistics = normalizeStatistics(
      rawStatistics,
      fixture.participants
    );

    const homeStatistics = statistics.filter(
      item => item.location === "home"
    );

    const awayStatistics = statistics.filter(
      item => item.location === "away"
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

          startingAt:
            fixture.starting_at || "",

          state:
            fixture.state || null

        },

        participants,

        statistics,

        homeStatistics,

        awayStatistics

      },

      // Compatibility with the existing frontend.
      statistics,

      message:
        statistics.length > 0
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