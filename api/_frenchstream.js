import { validatePublicStreamUrl } from "./_streamUtils.js";

const FRENCH_STREAM_ORIGIN = "https://french-stream.net";
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const SEARCH_CACHE_TTL_MS = 10 * 60_000;
const FILM_API_CACHE_TTL_MS = 10 * 60_000;
const STREAM_CACHE_TTL_MS = 20 * 60_000;
const HOME_FS_CACHE_TTL_MS = 12 * 60_000;
const MAX_CACHE_SIZE = 200;

const searchCache = new Map();
const filmApiCache = new Map();
const streamCache = new Map();
const homeFsMetaCache = new Map();
let homeFsCatalogCache = null;

function getBounded(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function setBounded(map, key, value, ttlMs) {
  if (map.size >= MAX_CACHE_SIZE) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function stripTitleNoise(str) {
  return String(str || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(full\s*movie|hindi\s*dub(?:bed)?|english\s*dub|french\s*dub|version\s*fran[cç]aise|truefrench|vostfr|hdcam|hdts|camrip|saison\s*\d+|season\s*\d+)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTitle(str) {
  return stripTitleNoise(str)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function buildStreamProxyUrl(rawUrl, headers = {}) {
  const cleanHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (typeof v === "string" && v) cleanHeaders[k] = v;
  }
  if (Object.keys(cleanHeaders).length > 0) {
    const hToken = Buffer.from(JSON.stringify(cleanHeaders)).toString("base64url");
    return `/api/stream/h_${hToken}?u=${encodeURIComponent(rawUrl)}`;
  }
  return `/api/stream?u=${encodeURIComponent(rawUrl)}`;
}

/**
 * Checks whether a MoviBox subject or its dub list already includes a French audio track.
 */
export function hasFrenchAudioTrack(dubs, subject) {
  const list = Array.isArray(dubs) ? dubs : [];
  for (const d of list) {
    if (!d) continue;
    const code = String(d.lanCode || "").trim().toLowerCase();
    const name = String(d.lanName || "").trim().toLowerCase();
    const dp = String(d.detailPath || "").trim().toLowerCase();
    if (
      code === "fr" ||
      code === "fra" ||
      code === "fre" ||
      /\b(french|fran[cç]ais|vff|vfq|truefrench|vf)\b/i.test(`${name} ${dp}`)
    ) {
      return true;
    }
  }
  const subjTitle = String(subject?.title || "").toLowerCase();
  const subjCorner = String(subject?.corner || "").toLowerCase();
  return /\b(version fran[cç]aise|en fran[cç]ais|truefrench|vff|\bvf\b)\b/i.test(`${subjTitle} ${subjCorner}`);
}

/**
 * Pure Dean Edwards p,a,c,k,e,d unpacker (no eval or Function execution).
 */
export function unpackDeanEdwards(html) {
  const regex = /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('((?:[^'\\]|\\.)*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([^']*)'\.split\('\|'\)/g;
  const unpackedChunks = [];
  let match;
  while ((match = regex.exec(String(html || ""))) !== null) {
    const payload = match[1]
      .replace(/\\'/g, "'")
      .replace(/\\"/g, '"')
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\\\/g, "\\");
    const radix = Number(match[2]);
    let count = Number(match[3]);
    const symtab = match[4].split("|");
    if (!radix || radix < 2 || radix > 62 || !Number.isFinite(count) || count <= 0) continue;

    const encodeRadix = (num) => {
      const prefix = num < radix ? "" : encodeRadix(Math.floor(num / radix));
      const rem = num % radix;
      return prefix + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36));
    };

    const dict = new Map();
    while (count--) {
      if (symtab[count]) dict.set(encodeRadix(count), symtab[count]);
    }
    const decoded = payload.replace(/\b\w+\b/g, (word) => (dict.has(word) ? dict.get(word) : word));
    unpackedChunks.push(decoded);
  }
  return unpackedChunks.join("\n");
}

function extractSeriesSeasonEntries(attrsChunk) {
  const seasons = [];
  const attrMatch = String(attrsChunk || "").match(/data-seasons=['"]([^'"]+)['"]/i);
  if (!attrMatch?.[1]) return seasons;
  try {
    const decoded = decodeHtmlEntities(attrMatch[1]);
    const list = JSON.parse(decoded);
    if (!Array.isArray(list)) return seasons;
    for (const s of list) {
      const seNum = Number(s?.n || 0);
      const link = String(s?.l || "").replace(/\\\//g, "/");
      const idMatch = link.match(/\/(\d+)-[^/]+\.html/i) || link.match(/newsid=(\d+)/i);
      if (seNum > 0 && idMatch?.[1]) {
        seasons.push({ season: seNum, newsId: idMatch[1], href: link });
      }
    }
  } catch {}
  return seasons.sort((a, b) => a.season - b.season);
}

export function parseSearchResultsHtml(html) {
  const items = [];
  const raw = String(html || "");
  const startRe = /<div\s+class=['"]([^'"]*search-item[^'"]*)['"]([^>]*)>/gi;
  const starts = [];
  let sm;
  while ((sm = startRe.exec(raw)) !== null) {
    starts.push({
      cls: sm[1] || "",
      attrs: sm[2] || "",
      index: sm.index,
      bodyStart: sm.index + sm[0].length
    });
  }

  for (let i = 0; i < starts.length; i++) {
    const cur = starts[i];
    const endIdx = i + 1 < starts.length ? starts[i + 1].index : raw.length;
    const chunk = raw.slice(cur.bodyStart, endIdx);
    const isSeries = cur.cls.includes("search-series");
    const locMatch = cur.attrs.match(/location\.href=['"]([^'"]+)['"]/i);
    const titleMatch = chunk.match(/class=['"]search-title['"][^>]*>([\s\S]*?)<\/div>/i);
    const rawTitle = decodeHtmlEntities((titleMatch?.[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    const yearMatch = rawTitle.match(/\((\d{4})\)\s*$/);
    const year = yearMatch ? yearMatch[1] : "";
    const posterMatch = chunk.match(/<img[^>]+src=['"]([^'"]+)['"]/i);
    const poster = posterMatch?.[1] || "";

    if (isSeries) {
      const seasons = extractSeriesSeasonEntries(cur.attrs);
      const cleanTitle = rawTitle.replace(/\(\d{4}\)\s*$/, "").replace(/\s*-\s*s[ée]rie\s*$/i, "").trim();
      if (seasons.length > 0) {
        items.push({
          newsId: seasons[0].newsId,
          href: seasons[0].href,
          seasons,
          title: cleanTitle || rawTitle,
          year,
          poster,
          isSeries: true
        });
      }
    } else if (locMatch?.[1]) {
      const href = locMatch[1];
      const idMatch = href.match(/\/(\d+)-[^/]+\.html/i) || href.match(/newsid=(\d+)/i);
      const seasonTitleMatch = rawTitle.match(/\s*-\s*saison\s*(\d+)\s*$/i);
      const seasonHrefMatch = href.match(/-saison-(\d+)(?:-|\.)/i);
      const detectedSe = Number(seasonTitleMatch?.[1] || seasonHrefMatch?.[1] || 0);
      if (idMatch?.[1] && detectedSe > 0) {
        const cleanSerTitle = rawTitle
          .replace(/\(\d{4}\)\s*$/, "")
          .replace(/\s*-\s*saison\s*\d+\s*$/i, "")
          .replace(/\s*-\s*s[ée]rie\s*$/i, "")
          .trim();
        items.push({
          newsId: idMatch[1],
          href,
          seasons: [{ season: detectedSe, newsId: idMatch[1], href }],
          title: cleanSerTitle || rawTitle,
          year,
          poster,
          isSeries: true
        });
      } else if (idMatch?.[1]) {
        const cleanTitle = rawTitle.replace(/\(\d{4}\)\s*$/, "").replace(/\s*-\s*s[ée]rie\s*$/i, "").trim();
        items.push({
          newsId: idMatch[1],
          href,
          seasons: [],
          title: cleanTitle || rawTitle,
          year,
          poster,
          isSeries: false
        });
      }
    }
  }
  return items;
}

function scoreTitleMatch(candidate, queryTitles, targetYear) {
  const normCand = normalizeTitle(candidate.title);
  if (!normCand) return -1;

  let bestScore = -1;
  for (const rawQ of queryTitles) {
    const normQ = normalizeTitle(rawQ);
    if (!normQ) continue;
    let score = 0;
    if (normCand === normQ) {
      score = 100;
    } else if (normCand.includes(normQ) || normQ.includes(normCand)) {
      score = 72 - Math.abs(normCand.length - normQ.length) * 0.4;
    } else {
      const qTokens = normQ.split(" ").filter((t) => t.length >= 2);
      const cTokens = new Set(normCand.split(" ").filter((t) => t.length >= 2));
      if (!qTokens.length) continue;
      let hits = 0;
      for (const tok of qTokens) {
        if (cTokens.has(tok)) hits++;
      }
      const ratio = hits / qTokens.length;
      if (ratio < 0.7) continue;
      score = Math.round(ratio * 65);
    }

    if (targetYear && candidate.year) {
      const diff = Math.abs(Number(targetYear) - Number(candidate.year));
      if (diff === 0) score += 25;
      else if (diff === 1) score += 10;
      else score -= 35;
    }
    if (score > bestScore) bestScore = score;
  }
  return bestScore;
}

function expandSearchTitleCandidates(titles) {
  const baseList = (Array.isArray(titles) ? titles : [titles])
    .map((t) => stripTitleNoise(t))
    .filter(Boolean);
  const out = [];
  const seen = new Set();
  const push = (val) => {
    const clean = String(val || "").replace(/\s+/g, " ").trim();
    const low = clean.toLowerCase();
    if (clean.length >= 2 && !seen.has(low)) {
      seen.add(low);
      out.push(clean);
    }
  };
  for (const t of baseList) {
    push(t);
    if (t.includes(":")) push(t.split(":")[0]);
    const cleaned = t.replace(/[:–—-]/g, " ").replace(/\s+/g, " ").trim();
    push(cleaned);
    push(cleaned.split(/\s+/).slice(0, 4).join(" "));
  }
  return { baseList, queryCandidates: out };
}

async function searchFrenchStreamCatalog(titles, year = "", { wantSeries = false } = {}) {
  const { baseList, queryCandidates } = expandSearchTitleCandidates(titles);
  if (!baseList.length) return null;

  const cacheKey = `${wantSeries ? "ser" : "mov"}|${normalizeTitle(baseList[0])}|${year}`;
  const cached = getBounded(searchCache, cacheKey);
  if (cached !== null) return cached || null;

  let bestCandidate = null;
  let bestScore = -1;

  for (const query of queryCandidates.slice(0, 4)) {
    try {
      const res = await fetch(`${FRENCH_STREAM_ORIGIN}/engine/ajax/search.php`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": CHROME_UA,
          "Origin": FRENCH_STREAM_ORIGIN,
          "Referer": `${FRENCH_STREAM_ORIGIN}/`
        },
        body: `query=${encodeURIComponent(query)}&page=1`,
        signal: AbortSignal.timeout(4500)
      });
      if (!res.ok) continue;
      const html = await res.text();
      const parsed = parseSearchResultsHtml(html).filter((it) => Boolean(it.isSeries) === Boolean(wantSeries));
      for (const item of parsed) {
        const sc = scoreTitleMatch(item, baseList, year);
        if (sc > bestScore) {
          bestScore = sc;
          bestCandidate = item;
        }
      }
      if (bestScore >= 95) break;
    } catch {}
  }

  const result = bestScore >= 55 ? bestCandidate : null;
  setBounded(searchCache, cacheKey, result || false, SEARCH_CACHE_TTL_MS);
  return result;
}

export async function searchFrenchStreamMovie(titles, year = "") {
  return searchFrenchStreamCatalog(titles, year, { wantSeries: false });
}

export async function searchFrenchStreamSeries(titles, year = "") {
  return searchFrenchStreamCatalog(titles, year, { wantSeries: true });
}

export async function fetchFrenchStreamSeriesApi(seasonNewsId) {
  const cleanId = String(seasonNewsId || "").replace(/\D+/g, "");
  if (!cleanId) return null;

  const cacheKey = `ser_api:${cleanId}`;
  const cached = getBounded(filmApiCache, cacheKey);
  if (cached) return cached;

  const candidatePaths = [
    `${FRENCH_STREAM_ORIGIN}/assets/poster_${encodeURIComponent(cleanId)}.json`,
    `${FRENCH_STREAM_ORIGIN}/static/series/${encodeURIComponent(cleanId)}.js`,
    `${FRENCH_STREAM_ORIGIN}/ep-data.php?id=${encodeURIComponent(cleanId)}&format=js`
  ];
  for (const url of candidatePaths) {
    try {
      const res = await fetch(url, {
        headers: {
          "Accept": "application/json, text/plain, */*",
          "User-Agent": CHROME_UA,
          "Referer": `${FRENCH_STREAM_ORIGIN}/${cleanId}-serie.html`
        },
        signal: AbortSignal.timeout(4500)
      });
      if (!res.ok) continue;
      const raw = (await res.text()).trim();
      const jsonText = raw.startsWith("{") ? raw : (raw.match(/\{[\s\S]*\}/)?.[0] || "");
      if (!jsonText) continue;
      const data = JSON.parse(jsonText);
      if (data && (data.vf || data.vostfr || data.vo)) {
        setBounded(filmApiCache, cacheKey, data, FILM_API_CACHE_TTL_MS);
        return data;
      }
    } catch {}
  }
  return null;
}

export async function fetchFrenchStreamFilmApi(newsId) {
  const cleanId = String(newsId || "").replace(/\D+/g, "");
  if (!cleanId) return null;

  const cached = getBounded(filmApiCache, cleanId);
  if (cached) return cached;

  try {
    const res = await fetch(`${FRENCH_STREAM_ORIGIN}/engine/ajax/film_api.php?id=${encodeURIComponent(cleanId)}`, {
      headers: {
        "Accept": "application/json, text/plain, */*",
        "User-Agent": CHROME_UA,
        "Referer": `${FRENCH_STREAM_ORIGIN}/${cleanId}-film.html`
      },
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) return null;
    const text = await res.text();
    const data = JSON.parse(text);
    if (!data || !data.players) return null;
    setBounded(filmApiCache, cleanId, data, FILM_API_CACHE_TTL_MS);
    return data;
  } catch {
    return null;
  }
}

function collectVersionEmbeds(players, versionKey) {
  const vKey = String(versionKey || "vff").toLowerCase();
  const hostOrder = ["premium", "vidzy", "fsvid", "uqload", "dood", "voe", "filmoon"];
  const urls = [];
  const seen = new Set();

  for (const host of hostOrder) {
    const group = players?.[host];
    if (!group || typeof group !== "object") continue;
    const candidate = group[vKey] || (vKey === "vff" ? group.default : "");
    if (typeof candidate === "string" && candidate.startsWith("http") && !seen.has(candidate)) {
      seen.add(candidate);
      urls.push({ host, url: candidate });
    }
  }
  return urls;
}

/**
 * Returns synthetic MoviBox-compatible French dub entries backed by French-Stream (movies & series).
 */
export async function findFrenchStreamDubs({ titles, year = "", isSeries = false, season = 1 } = {}) {
  if (isSeries) {
    const hit = await searchFrenchStreamSeries(titles, year);
    if (!hit?.seasons?.length) return [];
    const targetSe = Math.max(1, Number(season) || 1);
    const seObj = hit.seasons.find((s) => s.season === targetSe) || hit.seasons[0];
    if (!seObj?.newsId) return [];
    const api = await fetchFrenchStreamSeriesApi(seObj.newsId);
    if (!api) return [];
    const dubs = [];
    if (api.vf && Object.keys(api.vf).length > 0) {
      dubs.push({
        subjectId: `fsser:${seObj.newsId}:vf`,
        detailPath: `frenchstream-ser:${seObj.newsId}:vf`,
        lanName: "🇫🇷 Français (TrueFrench · French-Stream)",
        lanCode: "fr",
        original: false,
        type: 0,
        provider: "frenchstream"
      });
    }
    if (api.vostfr && Object.keys(api.vostfr).length > 0) {
      dubs.push({
        subjectId: `fsser:${seObj.newsId}:vostfr`,
        detailPath: `frenchstream-ser:${seObj.newsId}:vostfr`,
        lanName: "💬 VOSTFR (French-Stream)",
        lanCode: "fr",
        original: false,
        type: 1,
        provider: "frenchstream"
      });
    }
    return dubs;
  }

  const hit = await searchFrenchStreamMovie(titles, year);
  if (!hit?.newsId) return [];

  const api = await fetchFrenchStreamFilmApi(hit.newsId);
  const players = api?.players;
  if (!players) return [];

  const dubs = [];
  const vffEmbeds = collectVersionEmbeds(players, "vff");
  const vfqEmbeds = collectVersionEmbeds(players, "vfq");
  const vostfrEmbeds = collectVersionEmbeds(players, "vostfr");

  if (vffEmbeds.length > 0) {
    dubs.push({
      subjectId: `fs:${hit.newsId}:vff`,
      detailPath: `frenchstream:${hit.newsId}:vff`,
      lanName: "🇫🇷 Français (TrueFrench · French-Stream)",
      lanCode: "fr",
      original: false,
      type: 0,
      provider: "frenchstream"
    });
  }
  if (vfqEmbeds.length > 0) {
    dubs.push({
      subjectId: `fs:${hit.newsId}:vfq`,
      detailPath: `frenchstream:${hit.newsId}:vfq`,
      lanName: "🇫🇷 Français (VFQ · French-Stream)",
      lanCode: "fr",
      original: false,
      type: 0,
      provider: "frenchstream"
    });
  }
  if (vostfrEmbeds.length > 0) {
    dubs.push({
      subjectId: `fs:${hit.newsId}:vostfr`,
      detailPath: `frenchstream:${hit.newsId}:vostfr`,
      lanName: "💬 VOSTFR (French-Stream)",
      lanCode: "fr",
      original: false,
      type: 1,
      provider: "frenchstream"
    });
  }
  return dubs;
}

function isTrollOrPlaceholderUrl(url) {
  return !url || /\/troll\/|big_buck_bunny|test-videos\.co\.uk/i.test(url);
}

async function extractMediaFromEmbed(embedUrl) {
  if (!embedUrl || !/^https?:\/\//i.test(embedUrl)) return null;

  let origin = "";
  try {
    origin = new URL(embedUrl).origin;
  } catch {
    return null;
  }

  try {
    const res = await fetch(embedUrl, {
      headers: {
        "User-Agent": CHROME_UA,
        "Accept": "text/html,application/xhtml+xml,*/*",
        "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
        "Referer": `${FRENCH_STREAM_ORIGIN}/`
      },
      redirect: "follow",
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return null;

    const finalEmbedUrl = res.url || embedUrl;
    let finalOrigin = origin;
    try {
      finalOrigin = new URL(finalEmbedUrl).origin;
    } catch {}

    const html = await res.text();
    const unpacked = unpackDeanEdwards(html);
    const haystack = `${unpacked}\n${html}`;

    const mediaMatches = haystack.match(/https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4)(?:[^\s"'<>\\]*)/gi) || [];
    for (const rawCandidate of mediaMatches) {
      if (isTrollOrPlaceholderUrl(rawCandidate)) continue;
      const validUrl = validatePublicStreamUrl(rawCandidate);
      if (!validUrl) continue;

      const isHls = /\.m3u8(?:\?|$)/i.test(validUrl);
      return {
        rawUrl: validUrl,
        isHls,
        headers: {
          "Referer": `${finalOrigin}/`,
          "Origin": finalOrigin
        }
      };
    }
  } catch {}
  return null;
}

function collectSeriesEpisodeEmbeds(epData) {
  if (!epData || typeof epData !== "object") return [];
  const hostOrder = ["premium", "fsvid", "vidzy", "uqload", "voe", "dood"];
  const urls = [];
  const seen = new Set();
  for (const host of hostOrder) {
    const cand = epData[host];
    if (typeof cand === "string" && cand.startsWith("http") && !seen.has(cand)) {
      seen.add(cand);
      urls.push({ host, url: cand });
    }
  }
  return urls;
}

/**
 * Resolves playable French-Stream video streams for a given newsId and version (vff / vfq / vostfr / vf) and optional episode number.
 */
export async function resolveFrenchStreamPlaySources(newsId, versionKey = "vff", episodeNum = 0) {
  const cleanId = String(newsId || "").replace(/\D+/g, "");
  const cleanVer = String(versionKey || "vff").toLowerCase().replace(/[^a-z0-9]/g, "") || "vff";
  const epNum = Math.max(0, Number(episodeNum) || 0);
  if (!cleanId) return [];

  const cacheKey = `${cleanId}:${cleanVer}:ep${epNum}`;
  const cached = getBounded(streamCache, cacheKey);
  if (cached) return cached;

  let embeds = [];
  if (epNum >= 1) {
    const serApi = await fetchFrenchStreamSeriesApi(cleanId);
    if (!serApi) return [];
    const verNode =
      serApi[cleanVer] ||
      (cleanVer === "vff" || cleanVer === "vfq" ? serApi.vf : null) ||
      serApi.vf ||
      serApi.vostfr ||
      serApi.vo;
    const epData = verNode?.[String(epNum)];
    embeds = collectSeriesEpisodeEmbeds(epData);
  } else {
    const api = await fetchFrenchStreamFilmApi(cleanId);
    if (!api?.players) return [];
    embeds = collectVersionEmbeds(api.players, cleanVer);
  }
  if (!embeds.length) return [];

  // Always keep our 3 real HLS extractors first (vidzy, uqload, fsvid/premium) before voe/dood/filmoon
  const ordered = [
    ...embeds.filter((e) => e.host === "vidzy"),
    ...embeds.filter((e) => e.host === "uqload"),
    ...embeds.filter((e) => e.host === "premium" || e.host === "fsvid"),
    ...embeds.filter((e) => e.host !== "premium" && e.host !== "fsvid" && e.host !== "vidzy" && e.host !== "uqload")
  ].slice(0, 4);

  const verLabel =
    cleanVer === "vff" || cleanVer === "vf" ? "TrueFrench VF" : cleanVer === "vfq" ? "Français VFQ" : "VOSTFR";
  const langCodes = ["fr"];

  const settled = await Promise.allSettled(
    ordered.map(async (cand) => {
      const media = await extractMediaFromEmbed(cand.url);
      if (!media) return null;
      return {
        isHls: Boolean(media.isHls),
        name: `🇫🇷 ${verLabel} • French-Stream (${cand.host})`,
        url: buildStreamProxyUrl(media.rawUrl, media.headers),
        quality: media.isHls ? "HD Auto" : "HD",
        languages: langCodes,
        subtitles: [],
        proxy: false
      };
    })
  );

  const resolved = settled
    .filter((r) => r.status === "fulfilled" && r.value)
    .map((r) => r.value)
    .sort((a, b) => Number(b.isHls) - Number(a.isHls));

  const sources = resolved.slice(0, 3).map(({ isHls: _isHls, ...rest }) => rest);

  if (sources.length > 0) {
    setBounded(streamCache, cacheKey, sources, STREAM_CACHE_TTL_MS);
  }
  return sources;
}

/**
 * Convenience helper for api/source.js & api/movibox.js when MoviBox hosts are blocked or missing French dub.
 */
export async function findFrenchStreamSourcesForTitle(titles, year = "", opts = {}) {
  const isSeries = Boolean(opts?.isSeries);
  const seasonNum = Math.max(1, Number(opts?.season) || 1);
  const epNum = Math.max(1, Number(opts?.episode) || 1);

  if (isSeries) {
    const hit = await searchFrenchStreamSeries(titles, year);
    if (!hit?.seasons?.length) return [];
    const seObj = hit.seasons.find((s) => s.season === seasonNum) || hit.seasons[0];
    if (!seObj?.newsId) return [];
    let sources = await resolveFrenchStreamPlaySources(seObj.newsId, "vf", epNum);
    if (!sources.length) {
      sources = await resolveFrenchStreamPlaySources(seObj.newsId, "vostfr", epNum);
    }
    return sources;
  }

  const hit = await searchFrenchStreamMovie(titles, year);
  if (!hit?.newsId) return [];

  let sources = await resolveFrenchStreamPlaySources(hit.newsId, "vff", 0);
  if (!sources.length) {
    sources = await resolveFrenchStreamPlaySources(hit.newsId, "vfq", 0);
  }
  if (!sources.length) {
    sources = await resolveFrenchStreamPlaySources(hit.newsId, "vostfr", 0);
  }
  return sources;
}

export function parseFrenchStreamCardsFromPage(html, isSeries = false) {
  const blocks = String(html || "").split('<div class="short">').slice(1);
  const items = [];
  const seenIds = new Set();
  for (const blk of blocks) {
    const idMatch = blk.match(/openModal\(['"](\d+)['"]\)/) || blk.match(/newsid=(\d+)/i);
    const newsId = idMatch?.[1] || "";
    if (!newsId || seenIds.has(newsId)) continue;
    seenIds.add(newsId);

    const titleMatch = blk.match(/<div class="short-title"[^>]*>([\s\S]*?)<\/div>/i) || blk.match(/\balt="([^"]+)"/i);
    const rawTitle = decodeHtmlEntities((titleMatch?.[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    const cleanTitle = rawTitle.replace(/\s*-\s*saison\s*\d+\s*$/i, "").trim();
    if (!cleanTitle) continue;

    const yearMatch = blk.match(/class="short-year"[^>]*>[\s\S]*?(19\d\d|20\d\d)/i);
    const year = yearMatch?.[1] || "";
    const descMatch = blk.match(/id="desc-\d+"[^>]*>([\s\S]*?)<\/span>/i);
    const description = decodeHtmlEntities((descMatch?.[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    const verMatch = blk.match(/class="film-version"[^>]*>([\s\S]*?)<\/span>/i);
    const verText = decodeHtmlEntities((verMatch?.[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    const imgMatch = blk.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
    let cover = imgMatch?.[1] || "";
    if (cover.startsWith("/")) cover = `${FRENCH_STREAM_ORIGIN}${cover}`;
    if (!cover || /data:image|loading\.gif/i.test(cover)) continue;
    const backdrop = cover.replace(/\/w(?:200|300|342|400|500)\//, "/w780/");

    const isVostfrOnly = /^vostfr$/i.test(verText);
    const verTag = isSeries ? (isVostfrOnly ? "vostfr" : "vf") : (isVostfrOnly ? "vostfr" : "vff");
    const sid = isSeries ? `fsser:${newsId}:${verTag}` : `fs:${newsId}:${verTag}`;
    const dp = isSeries ? `frenchstream-ser:${newsId}:${verTag}` : `frenchstream:${newsId}:${verTag}`;

    const card = {
      id: sid,
      subjectId: sid,
      detailPath: dp,
      type: isSeries ? "series" : "video",
      subjectType: isSeries ? 2 : 1,
      name: cleanTitle,
      title: cleanTitle,
      description,
      releaseDate: year ? `${year}-01-01` : "",
      genre: isSeries ? "Série VF · Direct" : "Cinéma VF · Direct",
      cover,
      backdrop,
      images: { poster: cover, backdrops: [backdrop] },
      rating: "8.2",
      corner: verText || "VF Direct",
      hasResource: true,
      dubsCount: 2,
      hasFrDub: true
    };
    homeFsMetaCache.set(`${isSeries ? "ser" : "mov"}:${newsId}`, card);
    items.push(card);
  }
  return items;
}

export async function fetchFrenchStreamHomeCatalogs() {
  if (homeFsCatalogCache && Date.now() < homeFsCatalogCache.expiresAt) {
    return homeFsCatalogCache.data;
  }
  try {
    const [movRes, serRes] = await Promise.allSettled([
      fetch(`${FRENCH_STREAM_ORIGIN}/`, { headers: { "User-Agent": CHROME_UA, Accept: "text/html" }, signal: AbortSignal.timeout(5500) }),
      fetch(`${FRENCH_STREAM_ORIGIN}/s-tv/`, { headers: { "User-Agent": CHROME_UA, Accept: "text/html" }, signal: AbortSignal.timeout(5500) })
    ]);
    const movies = movRes.status === "fulfilled" && movRes.value.ok
      ? parseFrenchStreamCardsFromPage(await movRes.value.text(), false)
      : [];
    const series = serRes.status === "fulfilled" && serRes.value.ok
      ? parseFrenchStreamCardsFromPage(await serRes.value.text(), true)
      : [];
    const data = { movies: movies.slice(0, 40), series: series.slice(0, 40) };
    if (data.movies.length > 0 || data.series.length > 0) {
      homeFsCatalogCache = { data, expiresAt: Date.now() + HOME_FS_CACHE_TTL_MS };
    }
    return data;
  } catch {
    return homeFsCatalogCache?.data || { movies: [], series: [] };
  }
}

export async function searchFrenchStreamDirectCards(query) {
  const cleanQ = stripTitleNoise(query);
  if (!cleanQ || cleanQ.length < 2) return [];
  try {
    const res = await fetch(`${FRENCH_STREAM_ORIGIN}/engine/ajax/search.php`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": CHROME_UA,
        "Origin": FRENCH_STREAM_ORIGIN,
        "Referer": `${FRENCH_STREAM_ORIGIN}/`
      },
      body: `query=${encodeURIComponent(cleanQ)}&page=1`,
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) return [];
    const parsed = parseSearchResultsHtml(await res.text());
    return parsed.slice(0, 12).map((it) => {
      const sid = it.isSeries ? `fsser:${it.newsId}:vf` : `fs:${it.newsId}:vff`;
      const dp = it.isSeries ? `frenchstream-ser:${it.newsId}:vf` : `frenchstream:${it.newsId}:vff`;
      const card = {
        id: sid,
        subjectId: sid,
        detailPath: dp,
        type: it.isSeries ? "series" : "video",
        subjectType: it.isSeries ? 2 : 1,
        name: it.title,
        title: it.title,
        description: "",
        releaseDate: it.year ? `${it.year}-01-01` : "",
        genre: it.isSeries ? "Série VF · Direct" : "Cinéma VF · Direct",
        cover: it.poster || "/logo.webp",
        backdrop: (it.poster || "").replace(/\/w(?:200|300|342|400|500)\//, "/w780/"),
        images: { poster: it.poster || "/logo.webp" },
        rating: "8.0",
        corner: "VF Direct HD",
        hasResource: true,
        dubsCount: 2,
        hasFrDub: true
      };
      homeFsMetaCache.set(`${it.isSeries ? "ser" : "mov"}:${it.newsId}`, card);
      return card;
    });
  } catch {
    return [];
  }
}

export async function fetchFrenchStreamItemDetail(newsId, isSeries = false) {
  const cleanId = String(newsId || "").replace(/\D+/g, "");
  if (!cleanId) return null;

  let baseCard = homeFsMetaCache.get(`${isSeries ? "ser" : "mov"}:${cleanId}`) || null;
  if (!baseCard) {
    await fetchFrenchStreamHomeCatalogs().catch(() => null);
    baseCard = homeFsMetaCache.get(`${isSeries ? "ser" : "mov"}:${cleanId}`) || null;
  }

  let title = baseCard?.title || `Titre VF #${cleanId}`;
  let description = baseCard?.description || "";
  let cover = baseCard?.cover || "/logo.webp";
  let backdrop = baseCard?.backdrop || cover;
  let releaseDate = baseCard?.releaseDate || "";

  if (!baseCard) {
    try {
      const pageRes = await fetch(`${FRENCH_STREAM_ORIGIN}/index.php?newsid=${encodeURIComponent(cleanId)}`, {
        headers: { "User-Agent": CHROME_UA, Accept: "text/html" },
        signal: AbortSignal.timeout(4500)
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const tM = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || html.match(/<title>([^<]+)<\/title>/i);
        if (tM?.[1]) {
          title = decodeHtmlEntities(tM[1].replace(/<[^>]+>/g, " ").replace(/\s*en streaming.*$/i, "").replace(/\s*-\s*saison\s*\d+.*$/i, "").replace(/\s+/g, " ").trim());
        }
        const imgM = html.match(/property="og:image"\s+content="([^"]+)"/i) || html.match(/class="dvd-thumbnail"[^>]+src="([^"]+)"/i);
        if (imgM?.[1]) {
          cover = imgM[1].startsWith("/") ? `${FRENCH_STREAM_ORIGIN}${imgM[1]}` : imgM[1];
          backdrop = cover.replace(/\/w(?:200|300|342|400|500)\//, "/w780/");
        }
        const dM = html.match(/class="fdesc"[^>]*>([\s\S]*?)<\/div>/i);
        if (dM?.[1]) {
          description = decodeHtmlEntities(dM[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
        }
      }
    } catch {}
  }

  const dubs = [];
  const seasons = [];

  if (isSeries) {
    const api = await fetchFrenchStreamSeriesApi(cleanId);
    let maxEp = 1;
    if (api?.vf && Object.keys(api.vf).length > 0) {
      maxEp = Math.max(maxEp, ...Object.keys(api.vf).map((n) => Number(n) || 0));
      dubs.push({
        subjectId: `fsser:${cleanId}:vf`,
        detailPath: `frenchstream-ser:${cleanId}:vf`,
        lanName: "🇫🇷 Français (TrueFrench · Direct)",
        lanCode: "fr",
        original: false,
        type: 0
      });
    }
    if (api?.vostfr && Object.keys(api.vostfr).length > 0) {
      maxEp = Math.max(maxEp, ...Object.keys(api.vostfr).map((n) => Number(n) || 0));
      dubs.push({
        subjectId: `fsser:${cleanId}:vostfr`,
        detailPath: `frenchstream-ser:${cleanId}:vostfr`,
        lanName: "💬 VOSTFR (Direct)",
        lanCode: "fr",
        original: false,
        type: 1
      });
    }
    seasons.push({ se: 1, maxEp });
  } else {
    const api = await fetchFrenchStreamFilmApi(cleanId);
    const players = api?.players || {};
    if (collectVersionEmbeds(players, "vff").length > 0) {
      dubs.push({ subjectId: `fs:${cleanId}:vff`, detailPath: `frenchstream:${cleanId}:vff`, lanName: "🇫🇷 Français (TrueFrench · Direct)", lanCode: "fr", original: false, type: 0 });
    }
    if (collectVersionEmbeds(players, "vfq").length > 0) {
      dubs.push({ subjectId: `fs:${cleanId}:vfq`, detailPath: `frenchstream:${cleanId}:vfq`, lanName: "🇫🇷 Français (VFQ · Direct)", lanCode: "fr", original: false, type: 0 });
    }
    if (collectVersionEmbeds(players, "vostfr").length > 0) {
      dubs.push({ subjectId: `fs:${cleanId}:vostfr`, detailPath: `frenchstream:${cleanId}:vostfr`, lanName: "💬 VOSTFR (Direct)", lanCode: "fr", original: false, type: 1 });
    }
  }

  return {
    subject: {
      id: dubs[0]?.subjectId || (isSeries ? `fsser:${cleanId}:vf` : `fs:${cleanId}:vff`),
      subjectId: dubs[0]?.subjectId || (isSeries ? `fsser:${cleanId}:vf` : `fs:${cleanId}:vff`),
      detailPath: dubs[0]?.detailPath || (isSeries ? `frenchstream-ser:${cleanId}:vf` : `frenchstream:${cleanId}:vff`),
      type: isSeries ? "series" : "video",
      subjectType: isSeries ? 2 : 1,
      title,
      name: title,
      description,
      releaseDate,
      genre: isSeries ? "Série VF · Lecture Directe" : "Cinéma VF · Lecture Directe",
      cover,
      backdrop,
      images: { poster: cover, backdrops: [backdrop] },
      rating: baseCard?.rating || "8.2",
      corner: "VF Direct HD",
      duration: 0,
      countryName: "France",
      trailer: "",
      cast: []
    },
    seasons,
    dubs,
    similar: [],
    recommended: []
  };
}
