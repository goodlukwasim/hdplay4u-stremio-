
const { addonBuilder } = require("stremio-addon-sdk");
const axios = require("axios");
const cheerio = require("cheerio");

const BASE_URL = "https://hdplay4u.tv";

const manifest = {
  id: "community.hdplay4u.search",
  version: "1.0.0",
  name: "HDPlay4u Search",
  description: "Search HDPlay4u movies and series",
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

builder.defineCatalogHandler(async ({ type, id, extra }) => {
  try {
    const query = (extra && extra.search || "").trim();

    if (!query) return { metas: [] };

    const response = await axios.get(
      BASE_URL + "/?q=" + encodeURIComponent(query),
      {
        timeout: 15000,
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9"
        }
      }
    );

    const $ = cheerio.load(response.data);
    const metas = [];
    const seen = new Set();

    $('a[href*="/watch/"]').each((i, el) => {
      const link = $(el);
      const href = link.attr("href") || "";
      const match = href.match(/\/watch\/(tt\d+)/);

      if (!match) return;

      const imdbId = match[1];
      if (seen.has(imdbId)) return;
      seen.add(imdbId);

      const card = link.closest("article, .item, .card, .movie, .poster, li");
      const area = card.length ? card : link.parent();

      const name = (
        link.attr("title") ||
        link.find("img").attr("alt") ||
        area.text() ||
        ""
      ).replace(/\s+/g, " ").trim();

      if (!name) return;

      const text = (name + " " + area.text()).replace(/\s+/g, " ");
      const isSeries = /\bS\d{1,2}\b|\bSeason\s*\d+/i.test(text);
      const resultType = isSeries ? "series" : "movie";

      if (resultType !== type) return;

      let poster =
        link.find("img").attr("src") ||
        link.find("img").attr("data-src") ||
        area.find("img").attr("data-lazy-src") ||
        "";

      if (poster && poster.startsWith("//")) {
        poster = "https:" + poster;
      } else if (poster.startsWith("/")) {
        poster = BASE_URL + poster;
      }

      const yearMatch = text.match(/\b(19|20)\d{2}\b/);

      metas.push({
        id: imdbId,
        type: resultType,
        name: name,
        poster: poster || undefined,
        releaseInfo: yearMatch ? yearMatch[0] : undefined,
        description: "Found on HDPlay4u",
        links: [{
          name: "HDPlay4u",
          category: "Website",
          url: BASE_URL + href
        }]
      });
    });

    return { metas: metas.slice(0, 30) };

  } catch (error) {
    console.error("HDPlay4u search error:", error.message);
    return { metas: [] };
  }
});

module.exports = builder.getInterface();
