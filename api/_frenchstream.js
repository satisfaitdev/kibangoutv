import { validatePublicStreamUrl } from "./_streamUtils.js";

const FRENCH_STREAM_ORIGIN = "https://french-stream.net";
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const SEARCH_CACHE_TTL_MS = 10 * 60_000;
const FILM_API_CACHE_TTL_MS = 10 * 60_000;
const STREAM_CACHE_TTL_MS = 20 * 60_000;
const MAX_CACHE_SIZE = 200;

const searchCache = new Map();
const filmApiCache = new Map();
const streamCache = new Map();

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

function parseSearchResultsHtml(html) {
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
    const cleanTitle = rawTitle.replace(/\(\d{4}\)\s*$/, "").replace(/\s*-\s*s[ée]rie\s*$/i, "").trim();

    if (isSeries) {
      const seasons = extractSeriesSeasonEntries(cur.attrs);
      if (seasons.length > 0) {
        items.push({
          newsId: seasons[0].newsId,
          href: seasons[0].href,
          seasons,
          title: cleanTitle || rawTitle,
          year,
          isSeries: true
        });
      }
    } else if (locMatch?.[1]) {
      const href = locMatch[1];
      const idMatch = href.match(/\/(\d+)-[^/]+\.html/i) || href.match(/newsid=(\d+)/i);
      if (idMatch?.[1]) {
        items.push({
          newsId: idMatch[1],
          href,
          seasons: [],
          title: cleanTitle || rawTitle,
          year,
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
      signal: AbortSignal.timeout(5500)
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

  // Prefer adaptive HLS hosts (premium/fsvid, vidzy) over single-file MP4 (uqload) for instant seeking & stable playback
  const ordered = [
    ...embeds.filter((e) => e.host === "premium" || e.host === "fsvid"),
    ...embeds.filter((e) => e.host === "vidzy"),
    ...embeds.filter((e) => e.host !== "premium" && e.host !== "fsvid" && e.host !== "vidzy" && e.host !== "uqload"),
    ...embeds.filter((e) => e.host === "uqload")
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
