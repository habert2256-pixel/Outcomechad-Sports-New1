// OutcomeChad Sports
// SportMonks Football Odds API
// Pre-match + In-play Odds
//
// Endpoint:
// /api/football/odds?matchId=123456
//
// Required Vercel Environment Variable:
// SPORTMONKS_API_TOKEN

const BASE_URL = "https://api.sportmonks.com/v3/football";

const CACHE_SECONDS = 60;
const STALE_SECONDS = 120;
const REQUEST_TIMEOUT = 12000;

// ----------------------------------------
// HELPERS
// ----------------------------------------

function getArray(payload) {
  if (Array.isArray(payload)) return payload;

  if (Array.isArray(payload?.data)) {
    return payload.data;
  }

  return [];
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function normalizeOdd(odd) {
  return {
    id: odd.id ?? null,

    marketId:
      odd.market_id ??
      odd.market?.id ??
      null,

    bookmakerId:
      odd.bookmaker_id ??
      odd.bookmaker?.id ??
      null,

    bookmaker:
      odd.bookmaker?.name ??
      odd.bookmaker_name ??
      null,

    market:
      odd.market_description ??
      odd.market?.name ??
      odd.market?.description ??
      "Other",

    label:
      odd.label ??
      odd.name ??
      "",

    name:
      odd.name ??
      odd.label ??
      "",

    value:
      odd.value ??
      odd.dp3 ??
      null,

    probability: numberOrNull(odd.probability),

    american: odd.american ?? null,

    fractional: odd.fractional ?? null,

    handicap: numberOrNull(odd.handicap),

    total: numberOrNull(odd.total),

    stopped: Boolean(odd.stopped),

    winning: Boolean(odd.winning),

    updatedAt:
      odd.latest_bookmaker_update ??
      odd.updated_at ??
      null
  };
}

// ----------------------------------------
// MARKET GROUPING
// ----------------------------------------

function groupByMarket(odds) {
  const markets = {};

  for (const odd of odds) {
    const market = odd.market || "Other";

    if (!markets[market]) {
      markets[market] = [];
    }

    markets[market].push(odd);
  }

  return markets;
}

// ----------------------------------------
// SPORTMONKS REQUEST
// ----------------------------------------

async function fetchOdds(type, matchId, token, signal) {
  const url = new URL(
    `${BASE_URL}/odds/${type}/fixtures/${matchId}`
  );

  url.searchParams.set("api_token", token);

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json"
    },
    signal
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    return {
      success: false,
      status: response.status,
      message:
        payload?.message ||
        payload?.error ||
        `${type} odds request failed.`,
      odds: []
    };
  }

  const odds = getArray(payload).map(normalizeOdd);

  return {
    success: true,
    status: response.status,
    odds
  };
}

// ----------------------------------------
// API HANDLER
// ----------------------------------------

export default async function handler(req, res) {
  res.setHeader(
    "Cache-Control",
    `s-maxage=${CACHE_SECONDS}, stale-while-revalidate=${STALE_SECONDS}`
  );

  res.setHeader("Access-Control-Allow-Methods", "GET");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");

    return res.status(405).json({
      success: false,
      message: "Method not allowed."
    });
  }

  const token = process.env.SPORTMONKS_API_TOKEN;

  const matchId = String(
    req.query?.matchId || ""
  ).trim();

  if (!token) {
    return res.status(500).json({
      success: false,
      message: "SPORTMONKS_API_TOKEN is missing in Vercel."
    });
  }

  if (!/^\d+$/.test(matchId)) {
    return res.status(400).json({
      success: false,
      message: "A valid matchId is required."
    });
  }

  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, REQUEST_TIMEOUT);

  try {
    // Fetch both odds categories simultaneously.

    const [preMatchResult, inPlayResult] = await Promise.all([
      fetchOdds(
        "pre-match",
        matchId,
        token,
        controller.signal
      ),

      fetchOdds(
        "inplay",
        matchId,
        token,
        controller.signal
      )
    ]);

    // Both requests failed.

    if (
      !preMatchResult.success &&
      !inPlayResult.success
    ) {
      const status =
        preMatchResult.status >= 400
          ? preMatchResult.status
          : inPlayResult.status >= 400
            ? inPlayResult.status
            : 502;

      return res.status(status).json({
        success: false,

        message:
          preMatchResult.message ||
          inPlayResult.message ||
          "Unable to retrieve match odds.",

        errors: {
          preMatch: preMatchResult.message,
          inPlay: inPlayResult.message
        }
      });
    }

    const preMatch = preMatchResult.odds || [];
    const inPlay = inPlayResult.odds || [];

    // ----------------------------------------
    // RESPONSE
    // ----------------------------------------

    return res.status(200).json({
      success: true,

      provider: "SportMonks",

      matchId,

      available:
        preMatch.length > 0 ||
        inPlay.length > 0,

      partial:
        !preMatchResult.success ||
        !inPlayResult.success,

      data: {
        matchId,

        preMatch: {
          available: preMatch.length > 0,

          count: preMatch.length,

          odds: preMatch,

          byMarket: groupByMarket(preMatch)
        },

        inPlay: {
          available: inPlay.length > 0,

          count: inPlay.length,

          odds: inPlay,

          byMarket: groupByMarket(inPlay)
        }
      },

      errors: {
        preMatch: preMatchResult.success
          ? null
          : preMatchResult.message,

        inPlay: inPlayResult.success
          ? null
          : inPlayResult.message
      },

      updatedAt: new Date().toISOString()
    });

  } catch (error) {
    console.error(
      "OutcomeChad odds error:",
      error.message
    );

    const timedOut = error.name === "AbortError";

    return res.status(timedOut ? 504 : 502).json({
      success: false,

      message: timedOut
        ? "SportMonks odds request timed out."
        : "Unable to retrieve football odds."
    });

  } finally {
    clearTimeout(timeout);
  }
}