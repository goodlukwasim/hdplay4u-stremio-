
const { addonBuilder, serveHTTP } = require("stremio-addon-sdk");
const axios = require("axios");
const cheerio = require("cheerio");

const BASE_URL = "https://hdplay4u.tv";

const manifest = {
  id: "community.hdplay4u.search",
  version: "1.0.1",
  name: "HDPlay4u Search",
  description: "Search movies and web series on HDPlay4u",
  resources: ["catalog"],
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

function absoluteUrl(url) {
  if (!url) return undefined;

  try {
    return new URL(url, BASE_URL).href;
  } catch {
    return undefined;
  }
}

function cleanText(value) {
  return (value || "").replace(/\s+/g, " ").trim();
}

builder.defineCatalogHandler(async ({ type, extra }) => {
  const query = cleanText(extra?.search);

  if (!query) {
    return { metas: [] };
  }

  try {
    const response = await axios.get(
      `${BASE_URL}/?q=${encodeURIComponent(query)}`,
      {
        timeout: 20000,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9"
        }
      }
    );

    const $ = cheerio.load(response.data);
    const metas = [];
    const seen = new Set();

    $('a[href*="/watch/"]').each((index, element) => {
      const link = $(element);
      const href = link.attr("href") || "";

      const match = href.match(/\/watch\/(tt\d+)/i);

      if (!match) return;

      const imdbId = match[1];

      if (seen.has(imdbId)) return;

      const card = link.closest(
        "article, .item, .card, .movie, .poster, li"
      );

      const area = card.length ? card : link.parent();

      const image = link.find("img").first();

      const name = cleanText(
        link.attr("title") ||
        image.attr("alt") ||
        area.find("h2, h3, h4, .title").first().text() ||
        area.text()
      );

      if (!name) return;

      const cardText = cleanText(area.text());
      const fullText = `${name} ${cardText}`;

      const isSeries =
        /\b(tv series|web series|series|season\s*\d+|s\d{1,2}e\d{1,2})\b/i.test(
          fullText
        );

      const resultType = isSeries ? "series" : "movie";

      if (resultType !== type) return;

      const poster = absoluteUrl(
        image.attr("data-src") ||
        image.attr("data-lazy-src") ||
        image.attr("src") ||
        area.find("img").first().attr("data-src") ||
        area.find("img").first().attr("src")
      );

      const yearMatch = fullText.match(/\b(?:19|20)\d{2}\b/);

      const pageUrl = absoluteUrl(href);

      seen.add(imdbId);

      const meta = {
        id: imdbId,
        type: resultType,
        name: name,
        description: "Available on HDPlay4u"
      };

      if (poster) {
        meta.poster = poster;
      }

      if (yearMatch) {
        meta.releaseInfo = yearMatch[0];
      }

      if (pageUrl) {
        meta.behaviorHints = {
          defaultVideoId: imdbId
        };
      }

      metas.push(meta);
    });

    return {
      metas: metas.slice(0, 30)
    };

  } catch (error) {
    console.error("HDPlay4u search error:", error.message);

    return {
      metas: []
    };
  }
});

serveHTTP(builder.getInterface(), {
  port: process.env.PORT || 7000
});
