// OutcomeChad Sports
// Optimized Football News API
// Provider: TheNewsAPI
// Endpoint: /api/football/news?page=1
//
// Required Vercel Environment Variable:
// THENEWSAPI_TOKEN

const CACHE_SECONDS = 180;
const STALE_SECONDS = 300;

const DEFAULT_LIMIT = 15;
const MAX_PAGE = 100;
const REQUEST_TIMEOUT = 15000;

const SEARCH_TERMS =
  '"soccer" | "Premier League" | "Champions League" | "La Liga" | "Serie A" | Bundesliga | UEFA | FIFA';

function getDateDaysAgo(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function validUrl(value) {
  if (!value) return null;

  try {
    const url = new URL(value);

    return ["https:", "http:"].includes(url.protocol)
      ? url.toString()
      : null;

  } catch {
    return null;
  }
}

function normalizeArticle(article) {
  return {
    id: article.uuid || article.url || article.title,

    title: article.title || "Football News",

    description:
      article.description ||
      article.snippet ||
      "",

    image: validUrl(article.image_url),

    source: article.source || "Football News",

    publishedAt:
      article.published_at ||
      null,

    url: validUrl(article.url),

    category:
      Array.isArray(article.categories)
        ? article.categories
        : [],

    language: article.language || "en"
  };
}

function uniqueArticles(articles) {
  const seen = new Set();

  return articles.filter(article => {
    const key = String(
      article.id ||
      article.url ||
      article.title
    ).toLowerCase();

    if (!key || seen.has(key)) return false;

    seen.add(key);
    return true;
  });
}

export default async function handler(req, res) {

  res.setHeader(
    "Cache-Control",
    `s-maxage=${CACHE_SECONDS}, stale-while-revalidate=${STALE_SECONDS}`
  );

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");

    return res.status(405).json({
      success: false,
      message: "Method not allowed."
    });
  }

  const token = process.env.THENEWSAPI_TOKEN;

  if (!token) {
    return res.status(500).json({
      success: false,
      provider: "TheNewsAPI",
      message: "THENEWSAPI_TOKEN is missing in Vercel."
    });
  }

  const requestedPage = parseInt(
    req.query?.page || "1",
    10
  );

  const page = Math.min(
    MAX_PAGE,
    Math.max(
      1,
      Number.isFinite(requestedPage)
        ? requestedPage
        : 1
    )
  );

  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT
  );

  try {

    const url = new URL(
      "https://api.thenewsapi.com/v1/news/top"
    );

    url.searchParams.set("api_token", token);

    url.searchParams.set(
      "search",
      SEARCH_TERMS
    );

    // Restrict searching to lighter article fields.
    url.searchParams.set(
      "search_fields",
      "title,description,keywords"
    );

    url.searchParams.set(
      "categories",
      "sports"
    );

    url.searchParams.set(
      "language",
      "en"
    );

    url.searchParams.set(
      "limit",
      String(DEFAULT_LIMIT)
    );

    url.searchParams.set(
      "page",
      String(page)
    );

    url.searchParams.set(
      "sort",
      "published_on"
    );

    url.searchParams.set(
      "published_after",
      getDateDaysAgo(14)
    );

    const response = await fetch(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json"
      },
      signal: controller.signal
    });

    const payload = await response.json().catch(() => null);

    if (!response.ok) {

      console.error(
        "TheNewsAPI error:",
        response.status,
        payload
      );

      return res.status(
        response.status >= 500 ? 502 : response.status
      ).json({
        success: false,
        provider: "TheNewsAPI",
        message:
          payload?.message ||
          payload?.error?.message ||
          "Unable to retrieve football news."
      });
    }

    const articles = Array.isArray(payload?.data)
      ? payload.data
      : [];

    const meta = payload?.meta || {};

    const normalized = uniqueArticles(
      articles
        .map(normalizeArticle)
        .filter(article => article.title && article.url)
    );

    const returned = Number(
      meta.returned ?? articles.length
    );

    const providerLimit = Number(
      meta.limit ?? DEFAULT_LIMIT
    );

    const totalFound = Number(
      meta.found ?? 0
    );

    const hasMore =
      totalFound > 0
        ? page * providerLimit < totalFound
        : returned >= providerLimit;

    return res.status(200).json({

      success: true,

      provider: "TheNewsAPI",

      category: "All Football News",

      page,

      limit: providerLimit,

      totalFound,

      totalReturned: normalized.length,

      hasMore,

      data: normalized,

      message: normalized.length
        ? "Football news retrieved successfully."
        : "No football news is currently available."

    });

  } catch (error) {

    console.error(
      "OutcomeChad News API error:",
      error.message
    );

    return res.status(
      error.name === "AbortError" ? 504 : 502
    ).json({

      success: false,

      provider: "TheNewsAPI",

      message:
        error.name === "AbortError"
          ? "The football news provider took too long to respond."
          : "Could not connect to the news provider."

    });

  } finally {
    clearTimeout(timeout);
  }
}