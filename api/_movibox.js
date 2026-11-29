const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const MOVIBOX_ORIGIN = "https://movibox.net";
const MOVIBOX_REFERER = "https://movibox.net/";
const MOVIBOX_BFF = "https://h5-api.aoneroom.com/wefeed-h5api-bff";
const MOVIBOX_STREAM_HEADER_TOKEN = Buffer.from(
  JSON.stringify({ Referer: MOVIBOX_REFERER, Origin: MOVIBOX_ORIGIN })
).toString("base64url");

const SEARCH_CACHE_TTL_MS = 5 * 60_000;
const CATALOG_CACHE_TTL_MS = 5 * 60_000;
const DETAIL_CACHE_TTL_MS = 5 * 60_000;
const PLAY_CACHE_TTL_MS = 90_000;
const MAX_CACHE_ENTRIES = 200;

const searchCache = new Map();
const catalogCache = new Map();
const detailCache = new Map();
const playCache = new Map();

function setBoundedCache(map, key, value, ttlMs) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function getBoundedCache(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function decodeNuxtData(pool) {
  if (!Array.isArray(pool) || pool.length === 0) return null;
  const memo = new Map();

  function resolve(idx, depth = 0) {
    if (typeof idx !== "number" || idx < 0 || idx >= pool.length || depth > 24) {
      return idx;
    }
    if (memo.has(idx)) return memo.get(idx);

    const raw = pool[idx];
    if (raw === null || typeof raw !== "object") {
      return raw;
    }

    if (Array.isArray(raw)) {
      if (
        raw.length >= 2 &&
        typeof raw[0] === "string" &&
        ["ShallowReactive", "Reactive", "Ref", "ShallowRef"].includes(raw[0])
      ) {
        const val = resolve(raw[1], depth + 1);
        memo.set(idx, val);
        return val;
      }
      const out = [];
      memo.set(idx, out);
      for (const item of raw) {
        out.push(typeof item === "number" ? resolve(item, depth + 1) : item);
      }
      return out;
    }

    const out = {};
    memo.set(idx, out);
    for (const [k, v] of Object.entries(raw)) {
      out[k] = typeof v === "number" ? resolve(v, depth + 1) : v;
    }
    return out;
  }

  return resolve(0);
}

function findObjectKey(node, key) {
  if (!node || typeof node !== "object") return null;
  if (key in node && node[key]) return node[key];
  for (const val of Object.values(node)) {
    if (val && typeof val === "object") {
      const found = findObjectKey(val, key);
      if (found) return found;
    }
  }
  return null;
}

function collectMoviboxSubjects(node, out = [], seen = new Set()) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectMoviboxSubjects(item, out, seen);
    return out;
  }
  if (typeof node.subjectId === "string" && typeof node.detailPath === "string" && node.title) {
    if (!seen.has(node.subjectId)) {
      seen.add(node.subjectId);
      out.push(node);
    }
    return out;
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === "object") collectMoviboxSubjects(val, out, seen);
  }
  return out;
}

function normalizeTitle(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function scoreMoviboxCandidate(candidate, targetTitles, targetYear, expectedSubjectType) {
  let score = 0;
  if (expectedSubjectType && Number(candidate.subjectType) === expectedSubjectType) {
    score += 40;
  }

  const candNorm = normalizeTitle(candidate.title);
  for (const rawTarget of targetTitles) {
    const tNorm = normalizeTitle(rawTarget);
    if (!tNorm) continue;
    if (candNorm === tNorm) {
      score += 100;
      break;
    }
    if (candNorm.startsWith(tNorm) || tNorm.startsWith(candNorm)) {
      score += 65;
      break;
    }
    if (candNorm.includes(tNorm)) {
      score += 40;
      break;
    }
  }

  if (targetYear && typeof candidate.releaseDate === "string") {
    const candYear = candidate.releaseDate.slice(0, 4);
    if (candYear === String(targetYear)) score += 30;
  }

  const rawTitle = String(candidate.title || "").toLowerCase();
  const corner = String(candidate.corner || "").toLowerCase();
  if (rawTitle.includes("version française") || corner.includes("français")) {
    score += 20;
  }

  if (candidate.hasResource === false) score -= 50;
  return score;
}

export function mapMoviboxSubjectToVumaItem(subj, forcedType = null) {
  const itemType = forcedType || (Number(subj.subjectType) === 2 ? "series" : "video");
  const poster = subj.cover?.url || "";
  const backdrops = Array.isArray(subj.stills) && subj.stills.length > 0
    ? subj.stills.map((s) => s?.url).filter(Boolean)
    : poster
      ? [poster]
      : [];

  return {
    id: `movibox:${subj.subjectId}:${subj.detailPath}`,
    type: itemType,
    name: subj.title || "Sans titre",
    description: subj.description || "",
    releaseDate: subj.releaseDate || "",
    ratings: subj.imdbRatingValue ? { imdb: Number(subj.imdbRatingValue) } : {},
    images: { poster, backdrops },
    genres: String(subj.genre || "")
      .split(/[,/·]+/)
      .map((g) => g.trim())
      .filter(Boolean),
    tags: [subj.corner, subj.countryName].filter(Boolean)
  };
}

/**
 * Fetches MoviBox home rails + trending catalog and returns Vuma-formatted items.
 */
export async function fetchMoviboxCatalog({ type = "video", frenchOnly = false, catalogId = "" } = {}) {
  const targetSubjectType = type === "series" ? 2 : 1;
  const cacheKey = `${type}:${frenchOnly ? "fr" : "all"}:${catalogId}`;
  const cached = getBoundedCache(catalogCache, cacheKey);
  if (cached) return cached;

  const headers = {
    "Accept": "application/json",
    "Origin": MOVIBOX_ORIGIN,
    "Referer": MOVIBOX_REFERER,
    "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
    "User-Agent": CHROME_UA
  };

  const [homeRes, trendRes] = await Promise.allSettled([
    fetch(`${MOVIBOX_BFF}/home?host=movibox.net`, { headers, signal: AbortSignal.timeout(6000) }),
    fetch(`${MOVIBOX_BFF}/subject/trending?page=0&perPage=36`, { headers, signal: AbortSignal.timeout(6000) })
  ]);

  const rawSubjects = [];
  const seen = new Set();

  const pushSubject = (s) => {
    if (!s || !s.subjectId || !s.detailPath || !s.title) return;
    if (Number(s.subjectType) !== targetSubjectType) return;
    if (s.hasResource === false) return;
    if (seen.has(s.subjectId)) return;
    seen.add(s.subjectId);
    rawSubjects.push(s);
  };

  if (homeRes.status === "fulfilled" && homeRes.value.ok) {
    try {
      const homeJson = await homeRes.value.json();
      for (const op of homeJson?.data?.operatingList || []) {
        for (const s of op?.subjects || []) pushSubject(s);
        for (const b of op?.banner?.items || []) {
          if (b?.subject) pushSubject(b.subject);
        }
      }
    } catch {}
  }

  if (trendRes.status === "fulfilled" && trendRes.value.ok) {
    try {
      const trendJson = await trendRes.value.json();
      for (const s of trendJson?.data?.subjectList || []) pushSubject(s);
    } catch {}
  }

  let filtered = rawSubjects;
  if (frenchOnly) {
    const frList = rawSubjects.filter((s) => {
      const t = String(s.title || "").toLowerCase();
      const c = String(s.corner || "").toLowerCase();
      return t.includes("version française") || c.includes("français") || c.includes("vf");
    });
    if (frList.length > 0) filtered = frList;
  }

  if (catalogId === "comedies-fr") {
    const comedies = filtered.filter((s) => /com[eé]d/i.test(String(s.genre || "")));
    if (comedies.length > 0) filtered = comedies;
  }

  const items = filtered.map((s) => mapMoviboxSubjectToVumaItem(s, type));
  if (items.length > 0) {
    setBoundedCache(catalogCache, cacheKey, items, CATALOG_CACHE_TTL_MS);
  }
  return items;
}

/**
 * Searches MoviBox SSR catalog (`/fr/searchResult?keyword=...`) and returns decoded subject items.
 */
export async function searchMoviboxCatalog(keyword) {
  const cleanKeyword = String(keyword || "").trim();
  if (!cleanKeyword) return [];

  const cached = getBoundedCache(searchCache, cleanKeyword.toLowerCase());
  if (cached) return cached;

  const url = `${MOVIBOX_ORIGIN}/fr/searchResult?keyword=${encodeURIComponent(cleanKeyword)}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": CHROME_UA,
      "Accept": "text/html,application/xhtml+xml",
      "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8"
    },
    signal: AbortSignal.timeout(7000)
  });

  if (!res.ok) return [];
  const html = await res.text();
  const match = html.match(/<script[^>]+id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return [];

  let pool;
  try {
    pool = JSON.parse(match[1]);
  } catch {
    return [];
  }

  const decoded = decodeNuxtData(pool);
  const subjects = collectMoviboxSubjects(decoded);
  setBoundedCache(searchCache, cleanKeyword.toLowerCase(), subjects, SEARCH_CACHE_TTL_MS);
  return subjects;
}

/**
 * Fetches MoviBox detail page (`/fr/detail/<detailPath>`) to retrieve full metadata, `dubs[]`, and `resource.seasons[]`.
 */
export async function fetchMoviboxDetail(detailPath) {
  const cleanPath = String(detailPath || "").trim();
  if (!cleanPath) return null;

  const cached = getBoundedCache(detailCache, cleanPath);
  if (cached) return cached;

  const res = await fetch(`${MOVIBOX_ORIGIN}/fr/detail/${encodeURIComponent(cleanPath)}`, {
    headers: {
      "User-Agent": CHROME_UA,
      "Accept": "text/html,application/xhtml+xml",
      "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8"
    },
    signal: AbortSignal.timeout(7000)
  });
  if (!res.ok) return null;

  const html = await res.text();
  const match = html.match(/<script[^>]+id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;

  let pool;
  try {
    pool = JSON.parse(match[1]);
  } catch {
    return null;
  }

  const decoded = decodeNuxtData(pool);
  const subject = findObjectKey(decoded, "subject");
  const resource = findObjectKey(decoded, "resource");
  if (!subject) return null;

  const result = { subject, resource };
  setBoundedCache(detailCache, cleanPath, result, DETAIL_CACHE_TTL_MS);
  return result;
}

/**
 * Finds the best matching MoviBox subject for a given list of candidate titles and optional release year.
 */
export async function findMoviboxSubject({ titles = [], year = "", isSeries = false } = {}) {
  const uniqueTitles = [...new Set(titles.map((t) => String(t || "").trim()).filter(Boolean))];
  if (uniqueTitles.length === 0) return null;

  const expectedType = isSeries ? 2 : 1;
  const allCandidates = [];
  const seenIds = new Set();

  for (const title of uniqueTitles.slice(0, 2)) {
    const results = await searchMoviboxCatalog(title);
    for (const item of results) {
      if (!seenIds.has(item.subjectId)) {
        seenIds.add(item.subjectId);
        allCandidates.push(item);
      }
    }
    if (allCandidates.length > 0) break;
  }

  if (allCandidates.length === 0) return null;

  allCandidates.sort((a, b) => {
    const sb = scoreMoviboxCandidate(b, uniqueTitles, year, expectedType);
    const sa = scoreMoviboxCandidate(a, uniqueTitles, year, expectedType);
    return sb - sa;
  });

  return allCandidates[0];
}

function buildMoviboxProxyUrl(rawUrl) {
  const base = process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "https://kibangoutvv1.vercel.app";
  return `${base}/api/stream?u=${encodeURIComponent(rawUrl)}&h=${MOVIBOX_STREAM_HEADER_TOKEN}`;
}

function formatDubLabel(dub, fallbackSubject) {
  if (!dub) {
    const title = String(fallbackSubject?.title || "").toLowerCase();
    const corner = String(fallbackSubject?.corner || "").toLowerCase();
    if (title.includes("version française") || corner.includes("français") || corner.includes("vf")) {
      return { label: "Doublage Français", codes: ["fr"] };
    }
    return { label: "Audio Original", codes: ["en", "fr"] };
  }

  const code = String(dub.lanCode || "").toLowerCase();
  const lanName = String(dub.lanName || "").trim();
  if (code === "fr") return { label: "Doublage Français", codes: ["fr"] };
  if (dub.original || code === "en") return { label: "Audio Original (VO)", codes: [code || "en"] };
  if (code === "es" || code === "esla") return { label: `${lanName || "Espagnol"}`, codes: ["es"] };
  if (code === "ar") return { label: `${lanName || "Arabe"}`, codes: ["ar"] };
  if (code === "pt" || code === "ptbr") return { label: `${lanName || "Portugais"}`, codes: ["pt"] };
  return { label: `${lanName || code.toUpperCase()}`, codes: [code || "und"] };
}

async function fetchMoviboxCaptions(streamId, subjectId, detailPath) {
  if (!streamId || !subjectId || !detailPath) return [];
  try {
    const url =
      `${MOVIBOX_BFF}/subject/caption` +
      `?format=MP4&id=${encodeURIComponent(streamId)}` +
      `&subjectId=${encodeURIComponent(subjectId)}` +
      `&detailPath=${encodeURIComponent(detailPath)}`;

    const res = await fetch(url, {
      headers: {
        "Accept": "application/json",
        "Origin": MOVIBOX_ORIGIN,
        "Referer": MOVIBOX_REFERER,
        "User-Agent": CHROME_UA
      },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return [];
    const json = await res.json();
    const list = json?.data?.captions;
    if (!Array.isArray(list)) return [];

    return list
      .filter((c) => c && typeof c.url === "string" && c.url)
      .map((c) => ({
        url: `/api/movibox?action=subtitle&url=${encodeURIComponent(c.url)}`,
        lang: c.lan || "und",
        label: c.lanName || c.lan || "Sous-titres"
      }));
  } catch {
    return [];
  }
}

/**
 * Queries MoviBox `subject/play` and `subject/caption` for a single subject/dub and formats streams for Vuma.
 */
export async function fetchMoviboxPlaySources(subject, { season = 0, episode = 0, dub = null } = {}) {
  if (!subject?.subjectId || !subject?.detailPath) return [];

  const se = Number(season) || 0;
  const ep = Number(episode) || 0;
  const cacheKey = `${subject.subjectId}:${se}:${ep}`;
  const cached = getBoundedCache(playCache, cacheKey);
  if (cached) return cached;

  const playUrl =
    `${MOVIBOX_ORIGIN}/wefeed-h5api-bff/subject/play` +
    `?subjectId=${encodeURIComponent(subject.subjectId)}` +
    `&se=${se}&ep=${ep}` +
    `&detailPath=${encodeURIComponent(subject.detailPath)}` +
    `&streamSignType=1`;

  const referer =
    `${MOVIBOX_ORIGIN}/movies/${subject.detailPath}` +
    `?id=${encodeURIComponent(subject.subjectId)}&type=/movie/detail&detailSe=&detailEp=&lang=fr`;

  const res = await fetch(playUrl, {
    headers: {
      "Accept": "application/json",
      "Referer": referer,
      "x-client-info": "{\"timezone\":\"Europe/Paris\"}",
      "User-Agent": CHROME_UA
    },
    signal: AbortSignal.timeout(7000)
  });

  if (!res.ok) return [];
  const json = await res.json();
  const streams = Array.isArray(json?.data?.streams) ? json.data.streams : [];
  const validStreams = streams.filter((s) => s && typeof s.url === "string" && s.url && !s.vipLocked);
  if (validStreams.length === 0) return [];

  const captions = await fetchMoviboxCaptions(validStreams[0].id, subject.subjectId, subject.detailPath);
  const lang = formatDubLabel(dub, subject);

  const sortedStreams = [...validStreams].sort(
    (a, b) => (Number(b.resolutions) || 0) - (Number(a.resolutions) || 0)
  );

  const sources = sortedStreams.map((s) => {
    const resLabel = s.resolutions ? `${s.resolutions}p` : "HD";
    return {
      name: `${lang.label} • MoviBox ${resLabel}`,
      url: buildMoviboxProxyUrl(s.url),
      quality: resLabel,
      languages: lang.codes,
      subtitles: captions,
      proxy: false
    };
  });

  setBoundedCache(playCache, cacheKey, sources, PLAY_CACHE_TTL_MS);
  return sources;
}

/**
 * Fetches all available MoviBox dubs (French dub, Original Audio, etc.) and their transcriptions/captions.
 */
export async function fetchMoviboxAllDubSources(subject, { season = 0, episode = 0 } = {}) {
  if (!subject?.subjectId || !subject?.detailPath) return [];

  const detail = await fetchMoviboxDetail(subject.detailPath);
  const rawDubs = Array.isArray(detail?.subject?.dubs) ? detail.subject.dubs : [];

  if (rawDubs.length === 0) {
    return fetchMoviboxPlaySources(subject, { season, episode });
  }

  const dubPriority = (d) => {
    const code = String(d.lanCode || "").toLowerCase();
    if (code === "fr" && d.type === 0) return 0;
    if (d.original || code === "en") return 1;
    if (d.type === 0) return 2;
    return 3;
  };

  const selectedDubs = [...rawDubs]
    .filter((d) => d && d.subjectId && d.detailPath)
    .sort((a, b) => dubPriority(a) - dubPriority(b))
    .slice(0, 4);

  const results = await Promise.all(
    selectedDubs.map((dub) =>
      fetchMoviboxPlaySources(
        { subjectId: dub.subjectId, detailPath: dub.detailPath, title: subject.title, corner: subject.corner },
        { season, episode, dub }
      )
    )
  );

  const merged = [];
  const seenUrls = new Set();
  for (const list of results) {
    for (const src of list) {
      if (!seenUrls.has(src.url)) {
        seenUrls.add(src.url);
        merged.push(src);
      }
    }
  }
  return merged;
}
