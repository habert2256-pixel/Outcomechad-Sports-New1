// OutcomeChad Sports
// Enhanced Football News API
// Provider: TheNewsAPI
// Endpoint: /api/football/news?page=1
//
// Required Vercel Environment Variable:
// THENEWSAPI_TOKEN

const CACHE_SECONDS = 180;
const STALE_SECONDS = 300;

const DEFAULT_LIMIT = 30;
const MAX_PAGE = 100;
const REQUEST_TIMEOUT = 15000;

// Football-focused search.
// Excludes unrelated American football coverage by avoiding
// generic sports searches.
const SEARCH_TERMS = [
  'soccer',
  '"association football"',
  '"Premier League"',
  '"Champions League"',
  '"Europa League"',
  '"Conference League"',
  '"La Liga"',
  '"Serie A"',
  'Bundesliga',
  '"Ligue 1"',
  '"World Cup"',
  'UEFA',
  'FIFA',
  '"football transfer"',
  '"football manager"'
].join(' OR ');


// DATE HELPER

function getDateDaysAgo(days) {
  const date = new Date();

  date.setUTCDate(date.getUTCDate() - days);

  return date.toISOString().slice(0, 10);
}


// SAFE URL VALIDATION

function validUrl(value) {
  if (!value) return null;

  try {
    const url = new URL(value);

    if (
      url.protocol === "https:" ||
      url.protocol === "http:"
    ) {
      return url.toString();
    }

    return null;

  } catch {
    return null;
  }
}


// ARTICLE NORMALIZATION

function normalizeArticle(article) {

  const title =
    article.title ||
    article.name ||
    "Football News";

  return {

    id:
      article.uuid ||
      article.url ||
      title,

    title,

    description:
      article.description ||
      article.snippet ||
      "",

    image:
      validUrl(article.image_url),

    source:
      typeof article.source === "string"
        ? article.source
        : article.source?.name || "Football News",

    publishedAt:
      article.published_at ||
      article.published_on ||
      null,

    url:
      validUrl(article.url),

    category:
      Array.isArray(article.categories)
        ? article.categories
        : [],

    language:
      article.language ||
      "en"

  };

}


// REMOVE DUPLICATES

function uniqueArticles(articles) {

  const seen = new Set();

  return articles.filter(article => {

    const key = String(
      article.id ||
      article.url ||
      article.title
    ).toLowerCase();

    if (!key || seen.has(key)) {
      return false;
    }

    seen.add(key);

    return true;

  });

}


// MAIN API HANDLER

export default async function handler(req, res) {

  res.setHeader(
    "Cache-Control",
    `s-maxage=${CACHE_SECONDS}, stale-while-revalidate=${STALE_SECONDS}`
  );

  res.setHeader(
    "Access-Control-Allow-Origin",
    "*"
  );

  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, OPTIONS"
  );

  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type"
  );


  // CORS PREFLIGHT

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }


  // METHOD VALIDATION

  if (req.method !== "GET") {

    res.setHeader(
      "Allow",
      "GET, OPTIONS"
    );

    return res.status(405).json({

      success: false,

      message: "Method not allowed."

    });

  }


  // API TOKEN

  const token =
    process.env.THENEWSAPI_TOKEN;

  if (!token) {

    return res.status(500).json({

      success: false,

      provider: "TheNewsAPI",

      message:
        "THENEWSAPI_TOKEN is missing in Vercel."

    });

  }


  // PAGE VALIDATION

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


  // REQUEST TIMEOUT

  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT
  );


  try {

    // THE NEWS API URL

    const url = new URL(
      "https://api.thenewsapi.com/v1/news/top"
    );


    // AUTHENTICATION

    url.searchParams.set(
      "api_token",
      token
    );


    // FOOTBALL SEARCH

    url.searchParams.set(
      "search",
      SEARCH_TERMS
    );


    // SPORTS CATEGORY

    url.searchParams.set(
      "categories",
      "sports"
    );


    // ENGLISH ARTICLES

    url.searchParams.set(
      "language",
      "en"
    );


    // ARTICLES PER PAGE

    url.searchParams.set(
      "limit",
      String(DEFAULT_LIMIT)
    );


    // PAGINATION

    url.searchParams.set(
      "page",
      String(page)
    );


    // NEWEST ARTICLES FIRST

    url.searchParams.set(
      "sort",
      "published_on"
    );


    // RECENT FOOTBALL NEWS

    url.searchParams.set(
      "published_after",
      getDateDaysAgo(14)
    );


    // FETCH ARTICLES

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


    const payload = await response
      .json()
      .catch(() => null);


    // PROVIDER ERROR

    if (!response.ok) {

      console.error(
        "TheNewsAPI error:",
        response.status,
        payload
      );

      return res.status(
        response.status >= 400 &&
        response.status < 500
          ? response.status
          : 502
      ).json({

        success: false,

        provider: "TheNewsAPI",

        message:
          payload?.message ||
          payload?.error?.message ||
          "Unable to retrieve football news."

      });

    }


    // EXTRACT ARTICLES

    const articles = Array.isArray(
      payload?.data
    )
      ? payload.data
      : [];


    // PROVIDER METADATA

    const meta =
      payload?.meta || {};


    // NORMALIZE AND FILTER

    const normalized = uniqueArticles(

      articles
        .map(normalizeArticle)
        .filter(article =>
          article.title &&
          article.url
        )

    );


    // PAGINATION METADATA

    const returned = Number(
      meta.returned ?? articles.length
    );

    const providerLimit = Number(
      meta.limit ?? DEFAULT_LIMIT
    );

    const totalFound = Number(
      meta.found ?? 0
    );


    // DETERMINE WHETHER MORE ARTICLES EXIST

    const hasMore = totalFound > 0
      ? page * providerLimit < totalFound
      : returned >= providerLimit;


    // SUCCESS RESPONSE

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


    // TIMEOUT ERROR

    if (error.name === "AbortError") {

      return res.status(504).json({

        success: false,

        provider: "TheNewsAPI",

        message:
          "Football news request timed out."

      });

    }


    // CONNECTION ERROR

    return res.status(502).json({

      success: false,

      provider: "TheNewsAPI",

      message:
        "Could not connect to the news provider."

    });


  } finally {

    clearTimeout(timeout);

  }

}