const { addonBuilder, serveHTTP } = require("stremio-addon-sdk");
const axios = require("axios");

const BASE_URL = "https://hdplay4u.tv";
const SEARCH_API_URL = `${BASE_URL}/api/search.php`;
const MAX_PAGES = 3;
const MAX_RESULTS = 30;

const manifest = {
  id: "community.hdplay4u.search",
  version: "1.0.2",
  name: "HDPlay4u Search",
  description: "Search movies and web series on HDPlay4u",
  resources: ["catalog", "stream"],
  types: ["movie", "series"],
  catalogs: [
    {
      type: "movie",
      id: "hdplay4u-movies",
      name: "HDPlay4u Movies",
      extra: [{ name: "search", isRequired: true }]
    },
    {
      type: "series",
      id: "hdplay4u-series",
      name: "HDPlay4u Series",
      extra: [{ name: "search", isRequired: true }]
    }
  ],
  idPrefixes: ["tt"]
};

const builder = new addonBuilder(manifest);

function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function absoluteUrl(url) {
  if (!url) return undefined;

  try {
    return new URL(url, BASE_URL).href;
  } catch {
    return undefined;
  }
}

function normalize(value) {
  return cleanText(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const STOP_WORDS = new Set([
  "a", "an", "and", "of", "the", "to", "in", "on", "for"
]);

function queryTokens(query) {
  const tokens = normalize(query).split(" ").filter(Boolean);
  const significant = tokens.filter((token) => !STOP_WORDS.has(token));
  return significant.length ? significant : tokens;
}

// The site search is deliberately fuzzy: searching a long title can return
// titles matching only one word (e.g. "Night"). Keep only results that
// actually match the whole query, an IMDb id, a year, a genre or a language.
function matchesQuery(item, query) {
  const normalizedQuery = normalize(query);
  const imdbId = cleanText(item.imdb_id || item.imdb).toLowerCase();

  if (/^tt\d+$/.test(normalizedQuery.replace(/ /g, ""))) {
    return imdbId === normalizedQuery.replace(/ /g, "");
  }

  if (/^(?:19|20)\d{2}$/.test(normalizedQuery)) {
    return String(item.year || "") === normalizedQuery;
  }

  const title = normalize(item.title);
  if (title && title.includes(normalizedQuery)) return true;

  const titleTokens = new Set(title.split(" ").filter(Boolean));
  const tokens = queryTokens(query);
  if (
    tokens.length &&
    tokens.every(
      (token) =>
        titleTokens.has(token) ||
        [...titleTokens].some((titleToken) => titleToken.startsWith(token))
    )
  ) {
    return true;
  }

  const extraFields = [
    ...(Array.isArray(item.genre_names) ? item.genre_names : []),
    ...(Array.isArray(item.languages) ? item.languages : []),
    ...(Array.isArray(item.langs) ? item.langs : [])
  ].map(normalize);

  return extraFields.includes(normalizedQuery);
}

function resultType(item) {
  const mediaType = cleanText(item.media_type).toLowerCase();
  if (mediaType === "series" || mediaType === "tv") return "series";
  if (mediaType === "movie") return "movie";

  const watchPath = cleanText(item.watch);
  if (watchPath.startsWith("/series/")) return "series";
  if (watchPath.startsWith("/watch/")) return "movie";

  return undefined;
}

function toMeta(item, type) {
  const imdbId = cleanText(item.imdb_id || item.imdb).toLowerCase();
  const name = cleanText(item.title);

  if (!/^tt\d+$/.test(imdbId) || !name) return undefined;

  const meta = {
    id: imdbId,
    type,
    name,
    description: cleanText(item.overview) || "Available on HDPlay4u"
  };

  const poster = absoluteUrl(
    item.poster_url || item.poster || item.poster_sm || item.backdrop
  );
  if (poster) meta.poster = poster;

  const background = absoluteUrl(item.backdrop);
  if (background) meta.background = background;

  if (item.year) meta.releaseInfo = String(item.year);
  if (item.runtime) meta.runtime = cleanText(item.runtime);
  if (Array.isArray(item.genre_names) && item.genre_names.length) {
    meta.genres = item.genre_names.map(cleanText).filter(Boolean);
  }

  return meta;
}

async function searchPage(query, page) {
  const response = await axios.get(SEARCH_API_URL, {
    params: { q: query, page },
    timeout: 20000,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
      Accept: "application/json",
      Referer: `${BASE_URL}/?q=${encodeURIComponent(query)}`
    }
  });

  return response.data || {};
}

builder.defineCatalogHandler(async ({ type, extra }) => {
  const query = cleanText(extra?.search);

  if (!query) {
    return { metas: [] };
  }

  try {
    const metas = [];
    const seen = new Set();
    let pages = 1;

    // The API mixes movies and series, so keep paging (within a small
    // limit) until this catalog has enough results of its own type.
    for (let page = 1; page <= Math.min(pages, MAX_PAGES); page += 1) {
      const data = await searchPage(query, page);
      pages = Number(data.pages) || 1;

      const items = Array.isArray(data.items) ? data.items : [];

      for (const item of items) {
        if (resultType(item) !== type) continue;
        if (!matchesQuery(item, query)) continue;

        const meta = toMeta(item, type);
        if (!meta || seen.has(meta.id)) continue;

        seen.add(meta.id);
        metas.push(meta);

        if (metas.length >= MAX_RESULTS) break;
      }

      if (metas.length >= MAX_RESULTS || items.length === 0) break;
    }

    return {
      metas,
      cacheMaxAge: 1800
    };
  } catch (error) {
    console.error(
      "HDPlay4u search error:",
      error.response?.status || "",
      error.message
    );

    return { metas: [] };
  }
});

async function getCinemetaTitle(type, id) {
  const response = await axios.get(
    `https://v3-cinemeta.strem.io/meta/${type}/${id}.json`,
    { timeout: 15000 }
  );
  return cleanText(response.data?.meta?.name);
}

async function findArchiveStreams(title) {
  const safeTitle = title.replace(/["\\]/g, " ").trim();

  const response = await axios.get(
    "https://archive.org/advancedsearch.php",
    {
      params: {
        q: `mediatype:movies AND title:"${safeTitle}"`,
        "fl[]": ["identifier", "title", "licenseurl"],
        rows: 10,
        output: "json"
      },
      timeout: 20000
    }
  );

  const docs = response.data?.response?.docs || [];
  const streams = [];

  for (const item of docs) {
    const license = cleanText(item.licenseurl).toLowerCase();

    const allowed =
      license.includes("publicdomain") ||
      /creativecommons\.org\/licenses\/by(?:-sa)?\//.test(license) ||
      license.includes("creativecommons.org/publicdomain/zero");

    if (!allowed || !item.identifier) continue;

    try {
      const filesResponse = await axios.get(
        `https://archive.org/metadata/${encodeURIComponent(item.identifier)}/files`,
        { timeout: 15000 }
      );

      const files = filesResponse.data?.result || [];

      const video = files.find(file =>
        typeof file.name === "string" &&
        /\.mp4$/i.test(file.name) &&
        !/sample|trailer|preview/i.test(file.name)
      );

      if (!video) continue;

      const url =
        `https://archive.org/download/${encodeURIComponent(item.identifier)}/` +
        video.name.split("/").map(encodeURIComponent).join("/");

      streams.push({
        name: "Internet Archive • MP4",
        title: `${item.title || title} • ${license.includes("publicdomain") ? "Public Domain" : "Creative Commons"}`,
        url
      });

      if (streams.length >= 3) break;
    } catch (error) {
      console.error("Archive file lookup:", error.message);
    }
  }

  return streams;
}

builder.defineStreamHandler(async ({ type, id }) => {
  if (type !== "movie" || !/^tt\d+$/.test(id)) {
    return { streams: [] };
  }

  try {
    const title = await getCinemetaTitle(type, id);
    if (!title) return { streams: [] };

    const streams = await findArchiveStreams(title);

    return {
      streams,
      cacheMaxAge: 3600
    };
  } catch (error) {
    console.error("Stream lookup error:", error.message);
    return { streams: [] };
  }
});

serveHTTP(builder.getInterface(), {
  port: process.env.PORT || 7000
});
