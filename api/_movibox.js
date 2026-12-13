import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KEY_MOVIBOX_DUBS, storeGet, storeSet } from "./_store.js";

const DISK_CACHE_DIR = path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "kibangou_mv_cache");
try { fs.mkdirSync(DISK_CACHE_DIR, { recursive: true }); } catch {}

function readDiskCache(key) {
  try {
    const safe = String(key).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
    const f = path.join(DISK_CACHE_DIR, `${safe}.json`);
    if (!fs.existsSync(f)) return null;
    const raw = JSON.parse(fs.readFileSync(f, "utf8"));
    if (raw && raw.expiresAt > Date.now() && raw.value) return raw.value;
  } catch {}
  return null;
}

function writeDiskCache(key, value, ttlMs) {
  try {
    const safe = String(key).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
    const f = path.join(DISK_CACHE_DIR, `${safe}.json`);
    fs.writeFileSync(f, JSON.stringify({ expiresAt: Date.now() + ttlMs, value }), "utf8");
  } catch {}
}

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export const MOVIEBOX_ORIGIN = "https://themoviebox.xyz";
export const MOVIEBOX_REFERER = "https://themoviebox.xyz/";
export const MOVIEBOX_BFF = "https://h5-api.aoneroom.com/wefeed-h5api-bff";
export const MOVIEBOX_SECONDARY_ORIGIN = "https://moviebox01.com";
export const MOVIEBOX_SECONDARY_BFF = "https://moviebox01.com/wefeed-h5api-bff";

const MOVIEBOX_STREAM_HEADER_TOKEN = Buffer.from(
  JSON.stringify({ Referer: MOVIEBOX_REFERER })
).toString("base64url");

const CATALOG_CACHE_TTL_MS = 5 * 60_000;
const DETAIL_CACHE_TTL_MS = 5 * 60_000;
const REC_CACHE_TTL_MS = 5 * 60_000;
const PLAY_CACHE_TTL_MS = 90_000;
const MAX_CACHE_ENTRIES = 250;

const catalogCache = new Map();
const detailCache = new Map();
const recCache = new Map();
const playCache = new Map();
const searchResultCache = new Map();
const searchInflight = new Map();

const MOVIEBOX_TOKEN_STORE_KEY = "kibangou_moviebox_token";
const ARCHIVE_CACHE_TTL_MS = 3 * 60_000;
const MAX_ARCHIVE_TITLES = 1200;
let localIndexCache = null;
let localIndexSearchMeta = null;
let activeTokenMem = { value: "", expiresAt: 0 };
let archiveMemCache = null;
let archiveMemLoadedAt = 0;
const recentSubjectCache = new Map();
const MAX_RECENT_SUBJECTS = 1500;

export function rememberMoviboxSubjects(list) {
  if (!Array.isArray(list)) return;
  for (const s of list) {
    if (!s || !s.subjectId || !s.detailPath) continue;
    if (recentSubjectCache.size >= MAX_RECENT_SUBJECTS) {
      const firstKey = recentSubjectCache.keys().next().value;
      if (firstKey) recentSubjectCache.delete(firstKey);
    }
    const sidKey = `sid:${String(s.subjectId)}`;
    const dpKey = `dp:${String(s.detailPath)}`;
    recentSubjectCache.set(sidKey, s);
    recentSubjectCache.set(dpKey, s);
  }
}

export function getCachedMoviboxSubject(subjectId, detailPath) {
  if (subjectId && recentSubjectCache.has(`sid:${String(subjectId)}`)) {
    return recentSubjectCache.get(`sid:${String(subjectId)}`);
  }
  if (detailPath && recentSubjectCache.has(`dp:${String(detailPath)}`)) {
    return recentSubjectCache.get(`dp:${String(detailPath)}`);
  }
  return null;
}

export function slugToTitleFallback(detailPath) {
  let slug = String(detailPath || "").trim();
  if (!slug) return "";
  slug = slug.replace(/-[A-Za-z0-9]{8,14}$/, "");
  slug = slug.replace(/-(?:version-francaise|french-dub|hindi-dub|hindi-full-movie|english|espanol|tamil|telugu)$/i, "");
  return slug.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

// Base persistante de secours pour les titres protégés/high-risk dont /detail 404 mais /play fonctionne toujours.
const STATIC_DUBS_SEED = {
  "spider man brand new day": {
    title: "Spider-Man: Brand New Day",
    primarySubjectId: "6026412232966389904",
    detailPath: "spider-man-brand-new-day",
    subjectType: 1,
    dubs: [
      {
        subjectId: "6026412232966389904",
        detailPath: "spider-man-brand-new-day",
        lanName: "Original / Principal",
        lanCode: "en",
        original: true,
        type: 0
      },
      {
        subjectId: "1321879841695749848",
        detailPath: "spider-man-brand-new-day-hindi-full-movie-iHD2LTRdEz1",
        lanName: "Hindi dub",
        lanCode: "hi",
        original: false,
        type: 0
      }
    ],
    seasons: []
  }
};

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

function bffHeaders(token = "", { includeRestrict = false, origin = MOVIEBOX_ORIGIN, referer = "" } = {}) {
  const baseOrigin = origin || MOVIEBOX_ORIGIN;
  return {
    "Accept": "application/json",
    "Origin": baseOrigin,
    "Referer": referer || `${baseOrigin}/`,
    "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
    "User-Agent": CHROME_UA,
    "x-client-info": "{\"timezone\":\"Africa/Brazzaville\"}",
    "x-request-lang": "fr",
    ...(includeRestrict ? { "x-no-high-risk-restrict": "1", "x-vip-restrict": "1" } : {}),
    ...(token ? { "Authorization": `Bearer ${token}` } : {})
  };
}

function readEnvMovieboxToken() {
  if (process.env.MOVIEBOX_TOKEN) return process.env.MOVIEBOX_TOKEN.trim();
  try {
    const envPath = path.join(process.cwd(), ".env");
    if (fs.existsSync(envPath)) {
      const m = fs.readFileSync(envPath, "utf8").match(/^MOVIEBOX_TOKEN=(.+)$/m);
      if (m && m[1]) {
        return m[1].trim().replace(/^["']|["']$/g, "");
      }
    }
  } catch {}
  return "";
}

export async function getActiveMovieboxToken() {
  if (activeTokenMem.value && Date.now() < activeTokenMem.expiresAt) {
    return activeTokenMem.value;
  }
  try {
    const stored = await storeGet(MOVIEBOX_TOKEN_STORE_KEY, null);
    if (stored && typeof stored.token === "string" && stored.token.trim()) {
      const tok = stored.token.trim();
      activeTokenMem = { value: tok, expiresAt: Date.now() + 60_000 };
      return tok;
    }
  } catch {}
  const envTok = readEnvMovieboxToken();
  if (envTok) activeTokenMem = { value: envTok, expiresAt: Date.now() + 60_000 };
  return envTok;
}

function decodeJwtPayload(token) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

export async function getMovieboxTokenStatus() {
  const token = await getActiveMovieboxToken();
  if (!token) {
    return {
      configured: false,
      expired: true,
      expiringSoon: true,
      daysRemaining: 0,
      expiresAt: null,
      maskedToken: "",
      message: "Aucun token catalogue VOD configuré."
    };
  }
  const payload = decodeJwtPayload(token);
  const expSec = Number(payload?.exp || 0);
  const expMs = expSec > 0 ? expSec * 1000 : 0;
  const daysRemaining = expMs > 0 ? Math.floor((expMs - Date.now()) / 86_400_000) : null;
  const expired = daysRemaining !== null ? daysRemaining < 0 : false;
  const expiringSoon = daysRemaining !== null ? daysRemaining <= 10 : false;
  const maskedToken = token.length > 28 ? `${token.slice(0, 16)}...${token.slice(-10)}` : "***";

  let message = "Token actif";
  if (expired) {
    message = `Token expiré depuis ${Math.abs(daysRemaining)} jour(s). Rechargez un nouveau token.`;
  } else if (expiringSoon) {
    message = `Attention : le token expire dans ${daysRemaining} jour(s). Pensez à le recharger.`;
  } else if (daysRemaining !== null) {
    message = `Token valide (${daysRemaining} jours restants).`;
  }

  return {
    configured: true,
    expired,
    expiringSoon,
    daysRemaining,
    expiresAt: expMs > 0 ? new Date(expMs).toISOString() : null,
    maskedToken,
    message
  };
}

export async function saveMovieboxToken(rawToken) {
  const token = String(rawToken || "").trim().replace(/^Bearer\s+/i, "");
  if (token.split(".").length !== 3 || !decodeJwtPayload(token)) {
    throw new Error("Format de token JWT invalide.");
  }
  await storeSet(MOVIEBOX_TOKEN_STORE_KEY, { token, updatedAt: Date.now() });
  process.env.MOVIEBOX_TOKEN = token;
  try {
    const envPath = path.join(process.cwd(), ".env");
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, "utf8");
      const next = /^MOVIEBOX_TOKEN=/m.test(content)
        ? content.replace(/^MOVIEBOX_TOKEN=.*$/m, `MOVIEBOX_TOKEN=${token}`)
        : `${content.trimEnd()}\nMOVIEBOX_TOKEN=${token}\n`;
      fs.writeFileSync(envPath, next, "utf8");
    }
  } catch {}
  return getMovieboxTokenStatus();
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

export function resizeMoviboxImageUrl(rawUrl, width = 260) {
  const url = String(rawUrl || "").trim();
  if (!url || !/^https?:\/\//i.test(url)) return url;
  if (!/\.aoneroom\.com\//i.test(url) || url.includes("x-oss-process=")) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}x-oss-process=image/resize,w_${Math.max(120, Math.min(640, Number(width) || 260))}`;
}

export function mapMoviboxSubjectToVumaItem(subj, forcedType = null) {
  const itemType = forcedType || (Number(subj.subjectType) === 2 || Number(subj.subjectType) === 7 ? "series" : "video");
  const rawCover = subj.cover?.url || "";
  const poster = resizeMoviboxImageUrl(rawCover, 280);
  const backdrops = Array.isArray(subj.stills) && subj.stills.length > 0
    ? subj.stills.map((s) => s?.url).filter(Boolean)
    : rawCover
      ? [rawCover]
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

async function fetchAllTheMovieBoxSubjects() {
  const cached = getBoundedCache(catalogCache, "__all_subjects__");
  if (cached) return cached;

  const token = await getActiveMovieboxToken();
  const headers = bffHeaders(token);
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };

  const requests = [
    fetch(`${MOVIEBOX_BFF}/home?host=themoviebox.xyz`, { headers, signal: AbortSignal.timeout(7000) }),
    ...[0, 1, 2].map((p) =>
      fetch(`${MOVIEBOX_BFF}/subject/trending?page=${p}&perPage=36`, { headers, signal: AbortSignal.timeout(7000) })
    ),
    ...[1, 2, 3, 4].map((page) =>
      fetch(`${MOVIEBOX_BFF}/subject/filter`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ page, perPage: 28, channelId: 1, sort: "Hottest" }),
        signal: AbortSignal.timeout(7000)
      })
    ),
    fetch(`${MOVIEBOX_BFF}/subject/filter`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ page: 1, perPage: 28, channelId: 1, year: "2026", sort: "Hottest" }),
      signal: AbortSignal.timeout(7000)
    }),
    ...[1, 2, 3].map((page) =>
      fetch(`${MOVIEBOX_BFF}/subject/filter`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ page, perPage: 28, channelId: 2, sort: "Hottest" }),
        signal: AbortSignal.timeout(7000)
      })
    ),
    fetch(`${MOVIEBOX_BFF}/subject/filter`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ page: 1, perPage: 28, channelId: 2, year: "2026", sort: "Hottest" }),
      signal: AbortSignal.timeout(7000)
    })
  ];

  const settled = await Promise.allSettled(requests);
  const rawSubjects = [];
  const seen = new Set();

  const pushSubject = (s) => {
    if (!s || !s.subjectId || !s.detailPath || !s.title) return;
    if (s.hasResource === false || isAdultSubject(s)) return;
    if (seen.has(s.subjectId)) return;
    seen.add(s.subjectId);
    rawSubjects.push(s);
  };

  for (const res of settled) {
    if (res.status !== "fulfilled" || !res.value.ok) continue;
    try {
      const json = await res.value.json();
      const data = json?.data;
      if (!data) continue;
      for (const op of data.operatingList || []) {
        for (const s of op?.subjects || []) pushSubject(s);
        for (const b of op?.banner?.items || []) {
          if (b?.subject) pushSubject(b.subject);
        }
      }
      for (const s of data.subjectList || []) pushSubject(s);
      for (const s of data.items || []) pushSubject(s);
    } catch {}
  }

  if (rawSubjects.length > 0) {
    setBoundedCache(catalogCache, "__all_subjects__", rawSubjects, CATALOG_CACHE_TTL_MS);
  }
  return rawSubjects;
}

const ADULT_SUBJECT_GENRE_RE = /\b(adult|erotic|erotique|smut|hentai|ecchi|18\+|xxx|porn)\b/i;
const ADULT_SUBJECT_TEXT_RE = /\b(porno?|xxx|hentai|nsfw|uncensored|brazzers|dorcel|playboy|penthouse|hustler|vivamax|tbonx|ullu|orgy|anal|squirt|pussy|cock|fucked|f\*ck|milf|stepmom|stepsis|film de sexe|sexe)\b/i;

export function isAdultSubject(s) {
  if (!s) return false;
  const genre = String(s.genre || "");
  if (ADULT_SUBJECT_GENRE_RE.test(genre)) return true;
  const text = `${s.title || ""} ${s.description || ""} ${s.corner || ""}`;
  return ADULT_SUBJECT_TEXT_RE.test(text);
}

export const MIDNIGHT_RANKING_COLLECTIONS = [
  { id: "1033693527613627536", title: "Porn Top Videos" },
  { id: "8170622407217234072", title: "Vivamax Movies" },
  { id: "2093605144603544208", title: "Tbonx Collection" },
  { id: "8805880198798493664", title: "Cinepop Collection" },
  { id: "4283712533380449360", title: "Late-night Shorts" },
  { id: "1520557276392735600", title: "Hentai Anime" },
  { id: "6508117941845124144", title: "Indian 18+" },
  { id: "7364316894532720656", title: "Japanese 18+" },
  { id: "4105487575106966448", title: "Korea 18+" },
  { id: "3628141198977782704", title: "Chinese 18+" },
  { id: "575610595202984256", title: "UllU Drama List" },
  { id: "5624427252462011248", title: "UllU Movie List" },
  { id: "8448366367312612120", title: "18+ Dramas" }
];

const ADULT_SEARCH_KEYWORDS = [
  "porn", "xxx", "sex", "erotic", "hentai", "vivamax",
  "milf", "anal", "lesbian", "brazzers", "dorcel", "uncensored",
  "ecchi", "18+", "sexe", "mature", "japanese 18", "korean 18"
];

export async function fetchMoviboxSubjectFilterPage({
  channelId = 1,
  page = 1,
  perPage = 48,
  sort = "Hottest",
  year = "",
  genre = ""
} = {}) {
  const token = await getActiveMovieboxToken().catch(() => "");
  const headers = { ...bffHeaders(token, { includeRestrict: true }), "Content-Type": "application/json" };
  const body = {
    page: Math.max(1, Number(page) || 1),
    perPage: Math.min(60, Math.max(12, Number(perPage) || 48)),
    sort: String(sort || "Hottest"),
    ...(Number(channelId) > 0 ? { channelId: Number(channelId) } : {}),
    ...(year ? { year: String(year) } : {}),
    ...(genre ? { genre: String(genre) } : {})
  };
  try {
    const res = await fetch(`${MOVIEBOX_BFF}/subject/filter`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(7000)
    });
    if (!res.ok) return { rawItems: [], hasMore: false };
    const json = await res.json();
    const rawItems = Array.isArray(json?.data?.items)
      ? json.data.items.filter((s) => s && s.subjectId && s.detailPath && s.hasResource !== false)
      : [];
    rememberMoviboxSubjects(rawItems);
    const hasMore = Boolean(json?.data?.pager?.hasMore) && rawItems.length > 0;
    return { rawItems, hasMore };
  } catch {
    return { rawItems: [], hasMore: false };
  }
}

export async function fetchMoviboxRankingListPage({ rankingId, page = 1, perPage = 28 } = {}) {
  const cleanId = String(rankingId || "").replace(/[^0-9A-Za-z_-]/g, "");
  if (!cleanId) return { title: "", rawItems: [], hasMore: false };
  const token = await getActiveMovieboxToken().catch(() => "");
  const headers = bffHeaders(token, { includeRestrict: true });
  const p = Math.max(1, Number(page) || 1);
  const pp = Math.min(50, Math.max(10, Number(perPage) || 28));
  try {
    const res = await fetch(
      `${MOVIEBOX_BFF}/ranking-list/content?id=${encodeURIComponent(cleanId)}&page=${p}&perPage=${pp}`,
      { headers, signal: AbortSignal.timeout(7500) }
    );
    if (!res.ok) return { title: "", rawItems: [], hasMore: false };
    const json = await res.json();
    const rawItems = Array.isArray(json?.data?.subjectList)
      ? json.data.subjectList.filter((s) => s && s.subjectId && s.detailPath && s.hasResource !== false)
      : Array.isArray(json?.data?.items)
        ? json.data.items.filter((s) => s && s.subjectId && s.detailPath && s.hasResource !== false)
        : [];
    rememberMoviboxSubjects(rawItems);
    const pager = json?.data?.pager || {};
    const hasMore = Boolean(pager.hasMore) && (rawItems.length > 0 || Number(pager.nextPage || 0) > p);
    return { title: String(json?.data?.title || ""), rawItems, hasMore };
  } catch {
    return { title: "", rawItems: [], hasMore: false };
  }
}

export function getLocalMovieboxPool({
  subjectType = null,
  frenchOnly = false,
  comedyOnly = false,
  kidsOnly = false,
  africaOnly = false,
  adultOnly = false,
  includeAdult = false
} = {}) {
  let pool = loadLocalMovieboxIndex().filter((s) => s && s.subjectId && s.detailPath && s.hasResource !== false);
  if (adultOnly) {
    pool = pool.filter((s) => isAdultSubject(s));
  } else if (!includeAdult) {
    pool = pool.filter((s) => !isAdultSubject(s));
  }
  if (subjectType !== null && subjectType !== undefined) {
    const target = Number(subjectType);
    pool = pool.filter((s) => Number(s.subjectType || 1) === target);
  }
  if (frenchOnly) {
    pool = pool.filter((s) => getVodPreferenceTier(s) === 0);
  }
  if (comedyOnly) {
    pool = pool.filter((s) => /com[eé]d/i.test(String(s.genre || "")));
  }
  if (kidsOnly) {
    pool = pool
      .filter((s) => /animation|anime|family|famille|adventure|fantasy|kids|enfants|disney|pixar/i.test(`${s.genre || ""} ${s.title || ""}`))
      .filter((s) => !/\b(\+18|18\+|eroti|xxx|porn|horror|horreur|crime|thriller|gore|slasher|murder)\b/i.test(`${s.genre || ""} ${s.title || ""} ${s.description || ""}`));
  }
  if (africaOnly) {
    pool = pool.filter((s) => /nigeria|africa|afrique|nollywood|ghana|kenya|congo|ivory|senegal|cameroon|south africa/i.test(`${s.countryName || ""} ${s.genre || ""} ${s.title || ""}`));
  }
  return sortMoviboxVodItems(pool);
}

function getLocalIndexSearchMeta() {
  if (localIndexSearchMeta) return localIndexSearchMeta;
  const items = loadLocalMovieboxIndex();
  localIndexSearchMeta = items
    .filter((s) => s && s.subjectId && s.detailPath && s.hasResource !== false)
    .map((s) => {
      const normTitle = normalizeTitle(s.title || "");
      const hay = normalizeTitle(`${s.title || ""} ${s.genre || ""} ${s.countryName || ""}`);
      return {
        s,
        normTitle,
        hay,
        compact: hay.replace(/\s+/g, ""),
        adult: isAdultSubject(s),
        st: Number(s.subjectType || 1),
        prefTier: getVodPreferenceTier(s),
        rating: Number(s.imdbRatingValue) || 0
      };
    });
  return localIndexSearchMeta;
}

export function searchLocalMovieboxIndex(keyword, { subjectType = null, limit = 160, includeAdult = false, adultOnly = false } = {}) {
  const cleanKw = normalizeTitle(keyword);
  if (!cleanKw) return [];
  const compactKw = cleanKw.replace(/\s+/g, "");
  const tokens = cleanKw.split(/\s+/).filter((t) => t.length >= 2);
  const metaPool = getLocalIndexSearchMeta();
  const target = subjectType !== null && subjectType !== undefined ? Number(subjectType) : null;
  const scored = [];
  for (const m of metaPool) {
    if (adultOnly ? !m.adult : (!includeAdult && m.adult)) continue;
    if (target !== null && m.st !== target) continue;
    let score = 0;
    if (m.normTitle === cleanKw) score += 200;
    else if (m.normTitle.includes(cleanKw) || m.compact.includes(compactKw)) score += 120;
    else if (tokens.length > 0 && tokens.every((t) => m.hay.includes(t) || m.compact.includes(t))) score += 60;
    else continue;
    if (m.prefTier > 0) score += 25 * m.prefTier;
    scored.push({ s: m.s, score, rating: m.rating });
  }
  scored.sort((a, b) => b.score - a.score || b.rating - a.rating);
  return scored.slice(0, limit).map((x) => x.s);
}

function matchesAdultCatalogType(s, type = "video") {
  const st = Number(s?.subjectType || 1);
  if (type === "series") {
    return st === 2 || st === 4 || /series|drama|hentai|anime|smut|short/i.test(String(s?.genre || ""));
  }
  return st !== 2;
}

export async function fetchMoviboxMidnightHome() {
  const cached = getBoundedCache(catalogCache, "__midnight_home__");
  if (cached) return cached;

  const collections = [];
  const seenCollectionIds = new Set();
  const ssrBanners = [];

  try {
    const res = await fetch(`${MOVIEBOX_ORIGIN}/web/midnight`, {
      headers: { "User-Agent": CHROME_UA, "Accept": "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(7000)
    });
    if (res.ok) {
      const html = await res.text();
      const match = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
      if (match?.[1]) {
        const arr = JSON.parse(match[1]);
        const resolveVal = (v) => (typeof v === "number" && Number.isInteger(v) && arr[v] !== undefined ? arr[v] : v);
        const hydrateDeep = (node, depth = 0) => {
          const val = resolveVal(node);
          if (depth > 4 || val === null || typeof val !== "object") return val;
          if (Array.isArray(val)) return val.map((x) => hydrateDeep(x, depth + 1));
          const out = {};
          for (const [k, v] of Object.entries(val)) {
            out[k] = hydrateDeep(v, depth + 1);
          }
          return out;
        };
        const rootOps = [];
        for (const entry of arr) {
          if (entry && typeof entry === "object" && Array.isArray(resolveVal(entry.operatingList))) {
            rootOps.push(...resolveVal(entry.operatingList));
            break;
          }
        }
        for (const opIdx of rootOps) {
          const op = hydrateDeep(opIdx, 0);
          if (!op || typeof op !== "object") continue;
          if (op.type === "BANNER" && Array.isArray(op.banner?.items)) {
            for (const b of op.banner.items) {
              if (b?.subject?.subjectId && b?.subject?.detailPath) {
                ssrBanners.push({ ...b.subject, _bannerUrl: b.image?.url || "" });
              }
            }
          } else if (op.type === "SUBJECTS_MOVIE" && Array.isArray(op.subjects) && op.subjects.length > 0) {
            const gId = String(op.genreTopId || op.id || "").trim();
            const validSubjects = op.subjects.filter((s) => s && s.subjectId && s.detailPath && s.hasResource !== false);
            if (validSubjects.length > 0 && (!gId || !seenCollectionIds.has(gId))) {
              if (gId) seenCollectionIds.add(gId);
              collections.push({
                key: gId ? `ranking:${gId}` : "adult_genre",
                rankingId: gId,
                title: String(op.title || "Collection +18").trim(),
                subjects: validSubjects
              });
            }
          }
        }
      }
    }
  } catch {}

  const missingCollections = MIDNIGHT_RANKING_COLLECTIONS.filter((c) => !seenCollectionIds.has(c.id));
  if (missingCollections.length > 0) {
    const fetched = await Promise.all(
      missingCollections.map(async (c) => {
        const res = await fetchMoviboxRankingListPage({ rankingId: c.id, page: 1, perPage: 28 });
        return { key: `ranking:${c.id}`, rankingId: c.id, title: c.title, subjects: res.rawItems };
      })
    );
    for (const col of fetched) {
      if (col.subjects.length > 0) collections.push(col);
    }
  }

  const out = { banners: ssrBanners, collections };
  if (collections.length > 0) {
    setBoundedCache(catalogCache, "__midnight_home__", out, CATALOG_CACHE_TTL_MS);
  }
  return out;
}

export async function fetchMoviboxAdultCatalogPage({ type = "video", cursor = "", query = "" } = {}) {
  const cleanQuery = String(query || "").trim();
  const seen = new Set();
  const collected = [];
  const pushRaw = (s) => {
    if (!s || !s.subjectId || !s.detailPath || s.hasResource === false) return;
    if (!matchesAdultCatalogType(s, type)) return;
    const sid = String(s.subjectId);
    if (seen.has(sid)) return;
    seen.add(sid);
    collected.push(s);
  };

  if (cleanQuery) {
    const [liveHits, localHits] = await Promise.all([
      searchMoviboxCatalog(cleanQuery).catch(() => []),
      Promise.resolve(searchLocalMovieboxIndex(cleanQuery, { includeAdult: true, limit: 120 }))
    ]);
    for (const s of [...liveHits, ...localHits]) pushRaw(s);
    return {
      items: sortMoviboxVodItems(collected).map((s) => mapMoviboxSubjectToVumaItem(s, type)),
      nextCursor: ""
    };
  }

  let nextCursor = "";
  if (!cursor) {
    const channelId = type === "series" ? 2 : 1;
    const [midnight, filterTyped, filterAll, adultPorno] = await Promise.all([
      fetchMoviboxMidnightHome().catch(() => ({ banners: [], collections: [] })),
      fetchMoviboxSubjectFilterPage({ channelId, genre: "Adult", page: 1, perPage: 48 }),
      fetchMoviboxSubjectFilterPage({ channelId: 0, genre: "Adult", page: 1, perPage: 48 }),
      searchMoviboxCatalog("porn").catch(() => [])
    ]);
    for (const col of midnight.collections || []) {
      for (const s of col.subjects || []) pushRaw(s);
    }
    for (const b of midnight.banners || []) pushRaw(b);
    for (const s of filterTyped.rawItems || []) pushRaw(s);
    for (const s of filterAll.rawItems || []) pushRaw(s);
    for (const s of adultPorno || []) {
      if (isAdultSubject(s)) pushRaw(s);
    }
    for (const s of getLocalMovieboxPool({ adultOnly: true })) pushRaw(s);
    nextCursor = "admb:2";
  } else if (cursor.startsWith("admb:")) {
    const pageNum = Math.max(2, parseInt(cursor.slice(5), 10) || 2);
    const channelId = type === "series" ? 2 : 1;
    const batchStart = ((pageNum - 2) * 5) % MIDNIGHT_RANKING_COLLECTIONS.length;
    const colBatch = MIDNIGHT_RANKING_COLLECTIONS.slice(batchStart, batchStart + 5);
    const [filterTyped, filterAll, ...colPages] = await Promise.all([
      fetchMoviboxSubjectFilterPage({ channelId, genre: "Adult", page: pageNum, perPage: 48 }),
      fetchMoviboxSubjectFilterPage({ channelId: 0, genre: "Adult", page: pageNum, perPage: 48 }),
      ...colBatch.map((c) => fetchMoviboxRankingListPage({ rankingId: c.id, page: pageNum, perPage: 28 }))
    ]);
    for (const s of filterTyped.rawItems || []) pushRaw(s);
    for (const s of filterAll.rawItems || []) pushRaw(s);
    for (const cp of colPages) {
      for (const s of cp.rawItems || []) pushRaw(s);
    }
    const anyMore =
      filterTyped.hasMore ||
      filterAll.hasMore ||
      colPages.some((cp) => cp.hasMore);
    if (anyMore && pageNum < 40) {
      nextCursor = `admb:${pageNum + 1}`;
    } else {
      nextCursor = "adkw:0";
    }
  } else if (cursor.startsWith("adkw:")) {
    const kwIdx = Math.max(0, parseInt(cursor.slice(5), 10) || 0);
    const batch = ADULT_SEARCH_KEYWORDS.slice(kwIdx, kwIdx + 3);
    if (batch.length > 0) {
      const results = await Promise.all(batch.map((kw) => searchMoviboxCatalog(kw).catch(() => [])));
      for (const list of results) {
        for (const s of list || []) {
          if (isAdultSubject(s)) pushRaw(s);
        }
      }
      if (kwIdx + 3 < ADULT_SEARCH_KEYWORDS.length) {
        nextCursor = `adkw:${kwIdx + 3}`;
      }
    }
  }

  return {
    items: sortMoviboxVodItems(collected).map((s) => mapMoviboxSubjectToVumaItem(s, type)),
    nextCursor
  };
}

const EXTRA_CHANNEL_MAP = {
  animation: { channelIds: [5, 1, 2], genre: "Animation", extraGenre: "Anime" },
  music: { channelIds: [6], genre: "" },
  gaming: { channelIds: [8], genre: "" },
  audiobooks: { channelIds: [4], genre: "" }
};

export async function fetchMoviboxChannelCatalogPage({ channelKey = "animation", page = 1, perPage = 28 } = {}) {
  const cfg = EXTRA_CHANNEL_MAP[String(channelKey || "").toLowerCase()] || EXTRA_CHANNEL_MAP.animation;
  const p = Math.max(1, Number(page) || 1);
  const pp = Math.min(48, Math.max(12, Number(perPage) || 28));
  const reqs = [];
  for (const cid of cfg.channelIds) {
    reqs.push(fetchMoviboxSubjectFilterPage({
      channelId: cid,
      page: p,
      perPage: pp,
      sort: "Hottest",
      ...(cid <= 2 && cfg.genre ? { genre: cfg.genre } : {})
    }));
  }
  if (cfg.extraGenre && p <= 3) {
    reqs.push(fetchMoviboxSubjectFilterPage({ channelId: 0, page: p, perPage: pp, sort: "Hottest", genre: cfg.extraGenre }));
  }
  const results = await Promise.all(reqs);
  const seen = new Set();
  const rawItems = [];
  let hasMore = false;
  for (const res of results) {
    if (res?.hasMore) hasMore = true;
    for (const s of res?.rawItems || []) {
      if (!s || !s.subjectId || !s.detailPath || s.hasResource === false) continue;
      if (isAdultSubject(s)) continue;
      const sid = String(s.subjectId);
      if (seen.has(sid)) continue;
      seen.add(sid);
      rawItems.push(s);
    }
  }
  return { rawItems, hasMore: hasMore && rawItems.length > 0 };
}

export async function buildAdultLiveChannelsCatalog() {
  const midnight = await fetchMoviboxMidnightHome().catch(() => ({ collections: [] }));
  const cols = Array.isArray(midnight?.collections) && midnight.collections.length > 0
    ? midnight.collections
    : MIDNIGHT_RANKING_COLLECTIONS.map((c) => ({ key: `ranking:${c.id}`, rankingId: c.id, title: c.title, subjects: [] }));

  const channels = [];
  for (const col of cols) {
    const rid = String(col.rankingId || String(col.key || "").replace(/^ranking:/, "")).trim();
    if (!rid) continue;
    const subjects = Array.isArray(col.subjects) ? col.subjects : [];
    const slot = subjects.length > 0 ? Math.floor(Date.now() / (10 * 60_000)) % subjects.length : 0;
    const activeSubj = subjects[slot] || subjects[0];
    const thumb = resizeMoviboxImageUrl(activeSubj?.cover?.url || "", 320) || "/logo.webp";
    channels.push({
      id: `mb_live_${rid}`,
      name: `${String(col.title || "Midnight").trim()} TV +18`,
      type: "live",
      url: `movibox-live:${rid}`,
      images: { logo: thumb, poster: thumb },
      tags: ["Adulte +18", "Midnight", "24/7 Live"],
      category: "Chaînes TV +18",
      group: "Chaînes TV +18",
      genres: ["Chaînes TV +18"],
      currentProgram: activeSubj?.title ? `En cours : ${activeSubj.title}` : "Diffusion continue +18"
    });
  }

  const filterSample = await fetchMoviboxSubjectFilterPage({ channelId: 0, genre: "Adult", page: 1, perPage: 10 }).catch(() => ({ rawItems: [] }));
  const fSubj = filterSample.rawItems?.[0];
  channels.push({
    id: "mb_live_adult_genre",
    name: "Cinéma X & Adulte 24/7 +18",
    type: "live",
    url: "movibox-live:adult_genre",
    images: {
      logo: resizeMoviboxImageUrl(fSubj?.cover?.url || "", 320) || "/logo.webp",
      poster: resizeMoviboxImageUrl(fSubj?.cover?.url || "", 320) || "/logo.webp"
    },
    tags: ["Adulte +18", "Cinéma +18", "24/7 Live"],
    category: "Chaînes TV +18",
    group: "Chaînes TV +18",
    genres: ["Chaînes TV +18"],
    currentProgram: fSubj?.title ? `En cours : ${fSubj.title}` : "Sélection Adulte +18 en continu"
  });
  return channels;
}

export async function resolveMoviboxLiveChannel(rankingKey = "") {
  const cleanKey = String(rankingKey || "").trim();
  let pool = [];
  const isVideoSubject = (cand) => {
    if (!cand?.subjectId || !cand?.detailPath) return false;
    const st = Number(cand.subjectType);
    if (st === 6 || st === 7) return false;
    return st === 1 || st === 2 || !st;
  };
  if (cleanKey && cleanKey !== "adult_genre") {
    const res = await fetchMoviboxRankingListPage({ rankingId: cleanKey, page: 1, perPage: 30 }).catch(() => ({ rawItems: [] }));
    pool = (res.rawItems || []).filter(isVideoSubject);
  }
  if (pool.length < 4) {
    const res = await fetchMoviboxSubjectFilterPage({ channelId: 0, genre: "Adult", page: 1, perPage: 30 }).catch(() => ({ rawItems: [] }));
    const adultVids = (res.rawItems || []).filter(isVideoSubject);
    const seen = new Set(pool.map((x) => String(x.subjectId)));
    for (const item of adultVids) {
      if (!seen.has(String(item.subjectId))) {
        seen.add(String(item.subjectId));
        pool.push(item);
      }
    }
  }
  if (pool.length === 0) return null;

  const isPlayableVideoSource = (src) => {
    const raw = String(src?.url || "").trim();
    if (!raw || /^#/i.test(raw)) return false;
    const cleanPath = raw.split("?")[0].toLowerCase();
    if (/\.(mp3|m4a|aac|ogg|wav|flac)$/i.test(cleanPath)) return false;
    const qStr = String(src?.quality || "").trim().toLowerCase();
    if (qStr === "0p" || qStr === "audio") return false;
    return true;
  };

  const slot = Math.floor(Date.now() / (10 * 60_000)) % pool.length;
  for (let attempt = 0; attempt < Math.min(8, pool.length); attempt++) {
    const cand = pool[(slot + attempt) % pool.length];
    const isSeries = Number(cand.subjectType) === 2;
    const sources = await fetchMoviboxPlaySources(
      { subjectId: cand.subjectId, detailPath: cand.detailPath, title: cand.title },
      { season: isSeries ? 1 : 0, episode: isSeries ? 1 : 0 }
    ).catch(() => []);
    const videoSources = (Array.isArray(sources) ? sources : []).filter(isPlayableVideoSource);
    if (!videoSources.length) continue;
    const preferred =
      videoSources.find((s) => /\.m3u8/i.test(String(s.url || ""))) ||
      videoSources.find((s) => String(s.quality) === "720p") ||
      videoSources.find((s) => String(s.quality) === "480p") ||
      videoSources[0];
    if (preferred?.url) {
      const rawUrl = String(preferred.url);
      const isHls = /\.m3u8/i.test(rawUrl);
      const wrappedUrl = rawUrl.startsWith("/api/")
        ? rawUrl
        : `/api/stream?u=${encodeURIComponent(rawUrl)}&h=${Buffer.from(JSON.stringify({ Referer: "https://themoviebox.xyz/" })).toString("base64url")}`;
      return {
        url: wrappedUrl,
        title: cand.title || "Chaîne +18",
        quality: preferred.quality || "HD",
        proxy: false,
        streamFormat: isHls ? "hls" : "mp4"
      };
    }
  }
  return null;
}

export async function fetchMoviboxCatalog({ type = "video", frenchOnly = false, catalogId = "" } = {}) {
  const targetSubjectType = type === "series" ? 2 : 1;
  const cacheKey = `${type}:${frenchOnly ? "fr" : "all"}:${catalogId}`;
  const cached = getBoundedCache(catalogCache, cacheKey);
  if (cached) return cached;

  const allSubjects = await fetchAllTheMovieBoxSubjects();
  let filtered = allSubjects.filter((s) => Number(s.subjectType) === targetSubjectType);

  if (frenchOnly) {
    const frList = filtered.filter((s) => {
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

export function loadLocalMovieboxIndex() {
  if (localIndexCache) return localIndexCache;
  try {
    const idxPath = path.join(process.cwd(), "kibangou-addon", "catalog", "moviebox-index.json");
    if (!fs.existsSync(idxPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(idxPath, "utf8"));
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    if (items.length > 0) localIndexCache = items;
    return items;
  } catch {
    return [];
  }
}

function computeSearchRankScore(item, cleanNorm) {
  const rawTitle = String(item?.title || item?.name || "");
  const titleNorm = normalizeTitle(rawTitle);
  const words = titleNorm.split(" ").filter(Boolean);
  let tier = 0;
  if (cleanNorm) {
    if (titleNorm === cleanNorm) tier = 4;
    else if (titleNorm.startsWith(cleanNorm)) tier = 3;
    else if (words.some((w) => w.startsWith(cleanNorm))) tier = 2;
    else if (titleNorm.includes(cleanNorm)) tier = 1;
  }

  const releaseDate = String(item?.releaseDate || "");
  const yearMatch = releaseDate.match(/(\d{4})/);
  const year = yearMatch ? Number(yearMatch[1]) : 1995;
  const clampedYear = Math.max(1980, Math.min(2028, year));
  const dateNum = Number(releaseDate.replace(/-/g, "").slice(0, 8)) || clampedYear * 10000;
  const rating = Number(item?.imdbRatingValue ?? item?.rating ?? item?.ratings?.imdb ?? 0) || 0;
  const lowerTitle = rawTitle.toLowerCase();
  const isFr = /\b(version fran[cç]aise|en fran[cç]ais|truefrench|vff|vfq|vf|french dub|fran[cç]ais)\b/i.test(`${lowerTitle} ${item?.corner || ""}`) || Boolean(item?.hasFrDub);
  const hasMultiDub = (Array.isArray(item?.dubs) && item.dubs.length > 1) || Number(item?.dubsCount || 0) > 1;

  let score = 0;
  if (tier >= 2) score += 2000;
  else if (tier === 1) score += 800;
  if (tier === 4) score += 250;
  else if (tier === 3) score += 120;
  score += (clampedYear - 1980) * 8;
  score += rating * 15;
  if (isFr) score += 120;
  if (hasMultiDub) score += 45;
  if (item?.hasResource === false) score -= 500;
  return { score, dateNum, rating };
}

export function getVodPreferenceTier(item) {
  if (!item) return 0;
  const hay = `${item.title || item.name || ""} ${item.corner || ""}`;
  if (Boolean(item.hasFrDub) || /\b(version fran[cç]aise|en fran[cç]ais|truefrench|vff|vfq|vf|french dub|fran[cç]ais)\b|\[\s*doubl[ée]\s*\]|\(\s*doubl(?:[ée]|age)\s*\)/i.test(hay)) {
    return 2;
  }
  const dubCount = Array.isArray(item.dubs) ? item.dubs.length : Number(item.dubsCount || 0);
  if (dubCount > 1) return 1;
  return 0;
}

export function sortMoviboxVodItems(items) {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? items : [];
  return items
    .map((item, idx) => ({ item, idx, tier: getVodPreferenceTier(item) }))
    .sort((a, b) => (b.tier !== a.tier ? b.tier - a.tier : a.idx - b.idx))
    .map((x) => x.item);
}

export function rankCatalogSearchItems(items, rawKeyword) {
  const cleanNorm = normalizeTitle(rawKeyword);
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? items : [];
  return [...items].sort((a, b) => {
    const sa = computeSearchRankScore(a, cleanNorm);
    const sb = computeSearchRankScore(b, cleanNorm);
    if (Math.abs(sb.score - sa.score) > 0.01) return sb.score - sa.score;
    if (sb.dateNum !== sa.dateNum) return sb.dateNum - sa.dateNum;
    return sb.rating - sa.rating;
  });
}

export async function searchMoviboxCatalog(keyword, { subjectType = 0 } = {}) {
  const rawKeyword = String(keyword || "").trim();
  const cleanNorm = normalizeTitle(rawKeyword);
  if (!cleanNorm) return [];

  const targetType = Number(subjectType) || 0;
  const cacheKey = `${cleanNorm}|t:${targetType}`;
  const cached = getBoundedCache(searchResultCache, cacheKey);
  if (cached) return cached;
  if (searchInflight.has(cacheKey)) {
    return searchInflight.get(cacheKey);
  }

  const runSearch = async () => {
    const token = await getActiveMovieboxToken();
    const remoteItems = [];
    if (token) {
      const fetchPage = async (sType, page, perPage) => {
        const payload = JSON.stringify({ keyword: rawKeyword, page, perPage, subjectType: sType });
        const endpoints = [
          { url: `${MOVIEBOX_BFF}/subject/search`, origin: MOVIEBOX_ORIGIN },
          { url: `${MOVIEBOX_SECONDARY_BFF}/subject/search`, origin: MOVIEBOX_SECONDARY_ORIGIN }
        ];
        for (const ep of endpoints) {
          try {
            const res = await fetch(ep.url, {
              method: "POST",
              headers: {
                ...bffHeaders(token, { origin: ep.origin }),
                "Content-Type": "application/json"
              },
              body: payload,
              signal: AbortSignal.timeout(4800)
            });
            if (!res.ok) continue;
            const json = await res.json();
            const list = Array.isArray(json?.data?.items) ? json.data.items : [];
            const filtered = list.filter((it) => it && it.subjectId && it.detailPath && it.hasResource !== false);
            if (filtered.length > 0 || json?.code === 0) return filtered;
          } catch {}
        }
        return [];
      };

      const queries = targetType > 0
        ? [fetchPage(targetType, 1, 48), fetchPage(targetType, 2, 48)]
        : [fetchPage(0, 1, 48), fetchPage(1, 1, 36), fetchPage(2, 1, 24)];
      const pages = await Promise.all(queries);
      for (const list of pages) {
        remoteItems.push(...list);
      }
    }

    const localMeta = getLocalIndexSearchMeta();
    const compactKw = cleanNorm.replace(/\s+/g, "");
    const tokens = cleanNorm.split(" ").filter(Boolean);
    const localMatches = localMeta.length > 0
      ? localMeta
          .filter((m) => (targetType > 0 ? m.st === targetType : true))
          .filter((m) => tokens.every((t) => m.hay.includes(t) || m.compact.includes(t) || m.compact.includes(compactKw)))
          .slice(0, 160)
          .map((m) => m.s)
      : (remoteItems.length > 0 ? [] : await fetchAllTheMovieBoxSubjects().catch(() => []).then((pool) =>
          pool.filter((s) => {
            const haystack = normalizeTitle(`${s.title || ""} ${s.genre || ""} ${s.description || ""}`);
            const compact = haystack.replace(/\s+/g, "");
            return tokens.every((t) => haystack.includes(t) || compact.includes(t));
          })
        ));

    const merged = [];
    const seen = new Set();
    for (const it of [...remoteItems, ...localMatches]) {
      if (!seen.has(it.subjectId)) {
        seen.add(it.subjectId);
        merged.push(it);
      }
    }
    const ranked = rankCatalogSearchItems(merged, rawKeyword);
    if (ranked.length > 0) {
      rememberMoviboxSubjects(ranked);
      setBoundedCache(searchResultCache, cacheKey, ranked, CATALOG_CACHE_TTL_MS);
    }
    return ranked;
  };

  const p = runSearch().finally(() => {
    searchInflight.delete(cacheKey);
  });
  searchInflight.set(cacheKey, p);
  return p;
}

async function loadMoviboxArchive() {
  if (archiveMemCache && Date.now() - archiveMemLoadedAt < ARCHIVE_CACHE_TTL_MS) {
    return archiveMemCache;
  }
  const byTitle = {};
  for (const [k, v] of Object.entries(STATIC_DUBS_SEED)) {
    byTitle[k] = { ...v, dubs: [...(v.dubs || [])], seasons: [...(v.seasons || [])], updatedAt: 1 };
  }
  try {
    const stored = await storeGet(KEY_MOVIBOX_DUBS, null);
    if (stored && typeof stored === "object") {
      for (const [k, rec] of Object.entries(stored)) {
        if (!rec || typeof rec !== "object") continue;
        const prev = byTitle[k];
        if (!prev) {
          byTitle[k] = rec;
        } else {
          const dubMap = new Map();
          for (const d of [...(prev.dubs || []), ...(Array.isArray(rec.dubs) ? rec.dubs : [])]) {
            if (d?.subjectId && d?.detailPath) dubMap.set(String(d.subjectId), d);
          }
          byTitle[k] = {
            ...prev,
            ...rec,
            dubs: Array.from(dubMap.values()),
            seasons: Array.isArray(rec.seasons) && rec.seasons.length > 0 ? rec.seasons : (prev.seasons || [])
          };
        }
      }
    }
  } catch {}
  archiveMemCache = byTitle;
  archiveMemLoadedAt = Date.now();
  return archiveMemCache;
}

function findArchiveEntryInMap(archiveMap, { subjectId = "", detailPath = "", title = "", slugQuery = "" } = {}) {
  if (!archiveMap || typeof archiveMap !== "object") return null;
  const sid = String(subjectId || "").trim();
  const dp = String(detailPath || "").trim();
  if (sid || dp) {
    for (const [k, entry] of Object.entries(archiveMap)) {
      if (!entry) continue;
      if (sid && String(entry.primarySubjectId || "") === sid) return { key: k, entry };
      if (dp && String(entry.detailPath || "") === dp) return { key: k, entry };
      if (Array.isArray(entry.dubs) && entry.dubs.some((d) => (sid && String(d.subjectId) === sid) || (dp && String(d.detailPath) === dp))) {
        return { key: k, entry };
      }
    }
    if (sid) return null;
  }
  const keysToTry = [normalizeTitle(title), normalizeTitle(slugQuery)].filter(Boolean);
  for (const k of keysToTry) {
    if (archiveMap[k]) return { key: k, entry: archiveMap[k] };
  }
  return null;
}

function normalizeArchiveDub(d) {
  if (!d || !d.subjectId || !d.detailPath) return null;
  return {
    subjectId: String(d.subjectId),
    detailPath: String(d.detailPath),
    lanName: String(d.lanName || d.lanCode || "Audio"),
    lanCode: String(d.lanCode || ""),
    original: Boolean(d.original),
    type: Number(d.type) || 0
  };
}

export async function archiveMoviboxMetadata(subject, rawSeasons = [], extraDubs = []) {
  if (!subject || (!subject.subjectId && !subject.detailPath)) return false;
  const normKey = normalizeTitle(subject.title || subject.name);
  if (!normKey) return false;

  const incomingDubs = [];
  for (const d of [...(Array.isArray(subject.dubs) ? subject.dubs : []), ...(Array.isArray(extraDubs) ? extraDubs : [])]) {
    const clean = normalizeArchiveDub(d);
    if (clean) incomingDubs.push(clean);
  }
  const incomingSeasons = Array.isArray(rawSeasons)
    ? rawSeasons.filter((s) => Number(s?.se) > 0 && Number(s?.maxEp) > 0).map((s) => ({ se: Number(s.se), maxEp: Number(s.maxEp) }))
    : [];

  if (incomingDubs.length === 0 && incomingSeasons.length === 0) return false;

  const archiveMap = await loadMoviboxArchive();
  const prev = archiveMap[normKey];
  const dubMap = new Map();
  for (const d of prev?.dubs || []) {
    if (d?.subjectId && d?.detailPath) dubMap.set(String(d.subjectId), d);
  }
  let changed = !prev;
  for (const d of incomingDubs) {
    const ex = dubMap.get(d.subjectId);
    if (!ex || ex.detailPath !== d.detailPath || ex.lanName !== d.lanName) {
      dubMap.set(d.subjectId, d);
      changed = true;
    }
  }
  const prevSeasons = Array.isArray(prev?.seasons) ? prev.seasons : [];
  const nextSeasons = incomingSeasons.length >= prevSeasons.length && incomingSeasons.length > 0
    ? incomingSeasons
    : prevSeasons;
  if (incomingSeasons.length > prevSeasons.length) changed = true;

  if (!changed) return false;

  const cleanTitle = String(subject.title || subject.name || "")
    .replace(/\s*\[[^\]]*\]/g, "")
    .trim() || String(subject.title || "");

  archiveMap[normKey] = {
    title: prev?.title || cleanTitle,
    primarySubjectId: String(prev?.primarySubjectId || subject.subjectId || ""),
    detailPath: String(prev?.detailPath || subject.detailPath || ""),
    subjectType: Number(subject.subjectType || prev?.subjectType || 1),
    coverUrl: subject.cover?.url || prev?.coverUrl || "",
    releaseDate: subject.releaseDate || prev?.releaseDate || "",
    genre: subject.genre || prev?.genre || "",
    description: (subject.description || prev?.description || "").slice(0, 600),
    imdbRatingValue: subject.imdbRatingValue || prev?.imdbRatingValue || "",
    countryName: subject.countryName || prev?.countryName || "",
    dubs: Array.from(dubMap.values()),
    seasons: nextSeasons,
    updatedAt: Date.now()
  };

  const keys = Object.keys(archiveMap);
  if (keys.length > MAX_ARCHIVE_TITLES) {
    const sorted = keys
      .filter((k) => !STATIC_DUBS_SEED[k])
      .sort((a, b) => (Number(archiveMap[a]?.updatedAt) || 0) - (Number(archiveMap[b]?.updatedAt) || 0));
    const excess = keys.length - MAX_ARCHIVE_TITLES;
    for (let i = 0; i < excess && i < sorted.length; i++) {
      delete archiveMap[sorted[i]];
    }
  }

  await storeSet(KEY_MOVIBOX_DUBS, archiveMap).catch(() => {});
  return true;
}

function mergeArchivedDubsIntoSubject(subject, archivedEntry, requestedSubjectId = "", requestedDetailPath = "") {
  if (!subject || !archivedEntry) return subject;
  const dubMap = new Map();
  for (const d of [...(Array.isArray(subject.dubs) ? subject.dubs : []), ...(Array.isArray(archivedEntry.dubs) ? archivedEntry.dubs : [])]) {
    const clean = normalizeArchiveDub(d);
    if (clean && !dubMap.has(clean.subjectId)) {
      dubMap.set(clean.subjectId, clean);
    }
  }
  if (dubMap.size > 0 && subject.subjectId && subject.detailPath && !dubMap.has(String(subject.subjectId))) {
    const meta = inferDubMetaFromTitle(subject, subject.subjectId);
    dubMap.set(meta.subjectId, meta);
  }
  if (dubMap.size > 0 && requestedSubjectId && requestedDetailPath && !dubMap.has(String(requestedSubjectId))) {
    dubMap.set(String(requestedSubjectId), {
      subjectId: String(requestedSubjectId),
      detailPath: String(requestedDetailPath),
      lanName: "Original / Principal",
      lanCode: "en",
      original: true,
      type: 0
    });
  }
  return dubMap.size > 0 ? { ...subject, dubs: Array.from(dubMap.values()) } : subject;
}

function inferDubMetaFromTitle(item, primarySubjectId = "") {
  const rawTitle = String(item?.title || item?.name || "");
  const lower = `${rawTitle} ${item?.corner || ""}`.toLowerCase();
  const isOriginal = !/\[(?:version française|french|hindi|arabic|spanish|portuguese|russian|tamil|telugu|tagalog|urdu|indonesian|english dubbed|vf)\]/i.test(rawTitle);
  let lanCode = "en";
  let lanName = "Audio Original";
  let type = 0;

  if (lower.includes("version française") || lower.includes("[vf]") || lower.includes("french dub") || lower.includes("en français")) {
    lanCode = "fr";
    lanName = "Français (VF)";
  } else if (lower.includes("[hindi]")) {
    lanCode = "hi";
    lanName = "Hindi dub";
  } else if (lower.includes("[arabic")) {
    lanCode = "ar";
    lanName = lower.includes("sub") ? "Arabic sub" : "Arabic dub";
    type = lower.includes("sub") ? 1 : 0;
  } else if (lower.includes("[spanish") || lower.includes("[español")) {
    lanCode = "es";
    lanName = "Spanish dub";
  } else if (lower.includes("[portuguese") || lower.includes("[pt")) {
    lanCode = "pt";
    lanName = "Portuguese dub";
  } else if (lower.includes("[tamil")) {
    lanCode = "ta";
    lanName = "Tamil dub";
  } else if (lower.includes("[telugu")) {
    lanCode = "te";
    lanName = "Telugu dub";
  } else if (lower.includes("[english")) {
    lanCode = "en";
    lanName = "English";
  }

  return {
    subjectId: String(item.subjectId),
    detailPath: item.detailPath,
    lanName,
    lanCode,
    original: isOriginal && String(item.subjectId) === String(primarySubjectId) ? true : isOriginal,
    type
  };
}

function attachSiblingDubsFromPool(subject, pool, fallbackSubjectId = "") {
  if (!subject || (Array.isArray(subject.dubs) && subject.dubs.length > 1)) return subject;
  const baseKey = normalizeTitle(subject.title);
  if (!baseKey) return subject;
  const primaryId = String(fallbackSubjectId || subject.subjectId || "");
  const matches = (Array.isArray(pool) ? pool : []).filter((c) => {
    if (!c || !c.subjectId || !c.detailPath) return false;
    return normalizeTitle(c.title) === baseKey;
  });

  const dubMap = new Map();
  for (const existing of Array.isArray(subject.dubs) ? subject.dubs : []) {
    const clean = normalizeArchiveDub(existing);
    if (clean && !dubMap.has(clean.subjectId)) dubMap.set(clean.subjectId, clean);
  }
  for (const cand of matches) {
    const meta = inferDubMetaFromTitle(cand, primaryId);
    if (!dubMap.has(meta.subjectId)) {
      dubMap.set(meta.subjectId, meta);
    }
  }
  if (dubMap.size > 1) {
    return { ...subject, dubs: Array.from(dubMap.values()) };
  }
  return subject;
}

export async function fetchMoviboxDetail(detailPath, fallbackSubjectId = "") {
  const cleanPath = String(detailPath || "").trim();
  if (!cleanPath) return null;

  const cacheKey = fallbackSubjectId ? `${cleanPath}|${fallbackSubjectId}` : cleanPath;
  const cached = getBoundedCache(detailCache, cacheKey) || readDiskCache(`det_${cacheKey}`, DETAIL_CACHE_TTL_MS);
  if (cached && (!cached._isFallbackOnly || (Array.isArray(cached.subject?.dubs) && cached.subject.dubs.length > 0))) {
    return cached;
  }

  const token = await getActiveMovieboxToken();
  const fetchByPath = async (dp, sid = "") => {
    const reqSpecs = [
      {
        url: `${MOVIEBOX_ORIGIN}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(dp)}`,
        headers: bffHeaders(token, { includeRestrict: true, origin: MOVIEBOX_ORIGIN, referer: `${MOVIEBOX_ORIGIN}/movies/${dp}` })
      },
      {
        url: `${MOVIEBOX_BFF}/subject/detail?detailPath=${encodeURIComponent(dp)}${sid ? `&subjectId=${encodeURIComponent(sid)}` : ""}`,
        headers: bffHeaders(token, { includeRestrict: true, origin: MOVIEBOX_ORIGIN, referer: `${MOVIEBOX_ORIGIN}/movies/${dp}` })
      },
      {
        url: `${MOVIEBOX_SECONDARY_BFF}/detail?detailPath=${encodeURIComponent(dp)}${sid ? `&subjectId=${encodeURIComponent(sid)}` : ""}`,
        headers: bffHeaders(token, { includeRestrict: true, origin: MOVIEBOX_SECONDARY_ORIGIN, referer: `${MOVIEBOX_SECONDARY_ORIGIN}/movies/${dp}` })
      },
      {
        url: `${MOVIEBOX_SECONDARY_BFF}/subject/detail?detailPath=${encodeURIComponent(dp)}${sid ? `&subjectId=${encodeURIComponent(sid)}` : ""}`,
        headers: bffHeaders(token, { includeRestrict: true, origin: MOVIEBOX_SECONDARY_ORIGIN, referer: `${MOVIEBOX_SECONDARY_ORIGIN}/movies/${dp}` })
      }
    ];
    for (const spec of reqSpecs) {
      try {
        const res = await fetch(spec.url, {
          headers: spec.headers,
          signal: AbortSignal.timeout(6500)
        });
        if (!res.ok) continue;
        const json = await res.json();
        const subject = json?.data?.subject;
        const resource = json?.data?.resource;
        if (subject && subject.subjectId) {
          const gotSid = String(subject.subjectId);
          const gotDp = String(subject.detailPath || "");
          const sidOk = !sid || gotSid === String(sid) || gotDp === dp || (Array.isArray(subject.dubs) && subject.dubs.some((d) => String(d?.subjectId) === String(sid)));
          if (!sidOk) continue;
          if ((!Array.isArray(subject.dubs) || subject.dubs.length === 0) && Array.isArray(json?.data?.dubs)) {
            subject.dubs = json.data.dubs;
          }
          rememberMoviboxSubjects([subject]);
          return { subject, resource };
        }
      } catch {}
    }
    return null;
  };

  const archiveMap = await loadMoviboxArchive();
  const slugQuery = cleanPath
    .replace(/-[A-Za-z0-9]{8,14}$/, "")
    .replace(/-/g, " ")
    .trim();

  let result = await fetchByPath(cleanPath, fallbackSubjectId);
  let isFallbackOnly = false;
  if (!result) {
    const localPool = loadLocalMovieboxIndex();
    const cachedRecent =
      (fallbackSubjectId ? recentSubjectCache.get(`sid:${fallbackSubjectId}`) : null) ||
      recentSubjectCache.get(`dp:${cleanPath}`) ||
      null;
    const localMatch =
      (fallbackSubjectId ? localPool.find((c) => String(c.subjectId) === String(fallbackSubjectId)) : null) ||
      localPool.find((c) => String(c.detailPath || "") === cleanPath) ||
      null;
    const knownMatch = localMatch || cachedRecent;
    if (knownMatch && knownMatch.detailPath && knownMatch.detailPath !== cleanPath) {
      result = await fetchByPath(knownMatch.detailPath, knownMatch.subjectId);
    }
    if (!result && knownMatch) {
      result = {
        subject: attachSiblingDubsFromPool(knownMatch, localPool, fallbackSubjectId || knownMatch.subjectId),
        resource: { seasons: [] }
      };
      isFallbackOnly = true;
    }
  }
  if (!result) {
    const preArchived = findArchiveEntryInMap(archiveMap, {
      subjectId: fallbackSubjectId,
      detailPath: cleanPath,
      slugQuery
    });
    if (slugQuery) {
      try {
        const candidates = await Promise.race([
          searchMoviboxCatalog(slugQuery),
          new Promise((r) => setTimeout(() => r([]), 5500))
        ]);
        const byId = fallbackSubjectId
          ? candidates.find((c) => String(c.subjectId) === String(fallbackSubjectId))
          : null;
        const byExactPath = !byId && cleanPath
          ? candidates.find((c) => String(c.detailPath || "") === cleanPath)
          : null;
        const normSlugQ = normalizeTitle(slugQuery);
        const slugTokens = normSlugQ.split(" ").filter((t) => t.length >= 2);
        const byExactTitle = !byId && !byExactPath && normSlugQ
          ? candidates.find((c) => {
              const candT = normalizeTitle(c.title);
              if (candT === normSlugQ) return true;
              if (slugTokens.length >= 3 && slugTokens.every((tok) => candT.includes(tok))) return true;
              return false;
            })
          : null;
        const picked = byId || byExactPath || byExactTitle || null;
        if (picked?.detailPath && picked.detailPath !== cleanPath) {
          result = await fetchByPath(picked.detailPath, picked.subjectId);
        }
        if (!result && picked && picked.subjectId && picked.detailPath) {
          const combinedPool = [...candidates, ...loadLocalMovieboxIndex()];
          result = {
            subject: attachSiblingDubsFromPool(picked, combinedPool, fallbackSubjectId),
            resource: { seasons: [] }
          };
          isFallbackOnly = true;
        }
      } catch {}
    }
    if (!result && preArchived?.entry) {
      const arch = preArchived.entry;
      result = {
        subject: {
          subjectId: arch.primarySubjectId || fallbackSubjectId || arch.dubs?.[0]?.subjectId || "",
          detailPath: arch.detailPath || cleanPath,
          title: arch.title || slugQuery,
          subjectType: arch.subjectType || 1,
          cover: arch.coverUrl ? { url: arch.coverUrl } : undefined,
          releaseDate: arch.releaseDate || "",
          genre: arch.genre || "",
          description: arch.description || "",
          imdbRatingValue: arch.imdbRatingValue || "",
          countryName: arch.countryName || "",
          dubs: Array.isArray(arch.dubs) ? arch.dubs : []
        },
        resource: { seasons: Array.isArray(arch.seasons) ? arch.seasons : [] }
      };
      isFallbackOnly = true;
    }
  }
  if (!result) return null;

  // Always enrich from local 12k+ sibling index, and query live search when <=1 dub or no French track yet
  if (result.subject) {
    const localPool = loadLocalMovieboxIndex();
    result = {
      ...result,
      subject: attachSiblingDubsFromPool(result.subject, localPool, fallbackSubjectId || result.subject.subjectId)
    };
    const curDubs = Array.isArray(result.subject.dubs) ? result.subject.dubs : [];
    const hasFr = curDubs.some((d) => String(d?.lanCode || "").toLowerCase() === "fr") ||
      /\b(version fran[cç]aise|doubl[eé]|truefrench|vf)\b/i.test(`${result.subject.title || ""} ${result.subject.corner || ""}`);
    const cleanSearchTitle = String(result.subject.title || "")
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/\([^)]*\)/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if ((curDubs.length <= 1 || !hasFr) && cleanSearchTitle) {
      try {
        const siblingHits = await Promise.race([
          searchMoviboxCatalog(cleanSearchTitle),
          new Promise((r) => setTimeout(() => r([]), 3500))
        ]);
        if (Array.isArray(siblingHits) && siblingHits.length > 0) {
          result = {
            ...result,
            subject: attachSiblingDubsFromPool(result.subject, siblingHits, fallbackSubjectId || result.subject.subjectId)
          };
        }
      } catch {}
    }
  }

  // Merge permanently archived dubs/seasons from Redis, or archive newly observed live dubs/seasons
  const archivedHit = findArchiveEntryInMap(archiveMap, {
    subjectId: fallbackSubjectId || result.subject?.subjectId,
    detailPath: cleanPath,
    title: result.subject?.title,
    slugQuery
  });
  if (archivedHit?.entry) {
    const mergedMap = new Map();
    for (const s of [...(archivedHit.entry.seasons || []), ...(Array.isArray(result.resource?.seasons) ? result.resource.seasons : [])]) {
      const seN = Number(s?.se);
      const epN = Number(s?.maxEp || 0);
      if (seN > 0 && epN > 0) mergedMap.set(seN, Math.max(mergedMap.get(seN) || 0, epN));
    }
    const mergedSeasons = Array.from(mergedMap.entries())
      .map(([se, maxEp]) => ({ se, maxEp }))
      .sort((a, b) => a.se - b.se);
    result = {
      ...result,
      subject: mergeArchivedDubsIntoSubject(result.subject, archivedHit.entry, fallbackSubjectId, cleanPath),
      resource: {
        ...(result.resource || {}),
        seasons: mergedSeasons
      }
    };
  }
  if (!isFallbackOnly && result.subject) {
    archiveMoviboxMetadata(
      result.subject,
      result.resource?.seasons,
      result.resource?.dubs
    ).catch(() => {});
  }

  const out = isFallbackOnly ? { ...result, _isFallbackOnly: true } : result;
  const ttl = isFallbackOnly ? 2 * 60_000 : DETAIL_CACHE_TTL_MS;
  setBoundedCache(detailCache, cacheKey, out, ttl);
  if (!isFallbackOnly) writeDiskCache(`det_${cacheKey}`, out, ttl);
  return out;
}

const SEASON_PROBE_TTL_MS = 30 * 60_000;
const seasonProbeCache = new Map();

async function probePlayHasStream(subjectId, detailPath, se, ep, tokenOverride = "") {
  if (!subjectId || !detailPath) return false;
  const authTok = tokenOverride || (await getActiveMovieboxToken().catch(() => ""));
  const qs =
    `?subjectId=${encodeURIComponent(subjectId)}` +
    `&se=${Number(se) || 0}&ep=${Number(ep) || 0}` +
    `&detailPath=${encodeURIComponent(detailPath)}` +
    `&streamSignType=1&supportCodecs%5Bh264%5D=1`;
  const endpoints = [
    { url: `${MOVIEBOX_ORIGIN}/wefeed-h5api-bff/subject/play${qs}`, origin: MOVIEBOX_ORIGIN },
    { url: `${MOVIEBOX_BFF}/subject/play${qs}`, origin: MOVIEBOX_ORIGIN },
    { url: `${MOVIEBOX_SECONDARY_BFF}/subject/play${qs}`, origin: MOVIEBOX_SECONDARY_ORIGIN }
  ];
  for (const epSpec of endpoints) {
    try {
      const res = await fetch(epSpec.url, {
        headers: bffHeaders(authTok, {
          origin: epSpec.origin,
          referer: `${epSpec.origin}/movies/${detailPath}?id=${encodeURIComponent(subjectId)}&type=/movie/detail&lang=en`
        }),
        signal: AbortSignal.timeout(4500)
      });
      if (!res.ok) continue;
      const j = await res.json().catch(() => null);
      const list = Array.isArray(j?.data?.streams) ? j.data.streams : [];
      if (list.some((s) => s && typeof s.url === "string" && s.url && !s.vipLocked)) {
        return true;
      }
    } catch {}
  }
  return false;
}

async function detectSeasonMaxEpisodes(subjectId, detailPath, se, tokenOverride = "") {
  const probes = [4, 8, 12, 16, 24, 36, 50, 75, 100];
  const hits = await Promise.all(
    probes.map(async (ep) => ({
      ep,
      ok: await probePlayHasStream(subjectId, detailPath, se, ep, tokenOverride)
    }))
  );
  let low = 1;
  let high = 4;
  for (const h of hits) {
    if (h.ok) low = h.ep;
    else {
      high = h.ep;
      break;
    }
  }
  if (low >= 100) {
    const ext = [110, 120, 130, 150];
    const extRes = await Promise.all(ext.map(async (ep) => ({ ep, ok: await probePlayHasStream(subjectId, detailPath, se, ep, tokenOverride) })));
    for (const r of extRes) {
      if (r.ok && r.ep > low) low = r.ep;
    }
    return low;
  }
  if (high > low + 1) {
    let lo = low + 1;
    let hi = high - 1;
    while (lo <= hi) {
      if (hi - lo <= 6) {
        const mids = [];
        for (let e = lo; e <= hi; e++) mids.push(e);
        const midRes = await Promise.all(
          mids.map(async (ep) => ({
            ep,
            ok: await probePlayHasStream(subjectId, detailPath, se, ep, tokenOverride)
          }))
        );
        for (const m of midRes) {
          if (m.ok && m.ep > low) low = m.ep;
        }
        break;
      }
      const mid = Math.floor((lo + hi) / 2);
      const ok = await probePlayHasStream(subjectId, detailPath, se, mid, tokenOverride);
      if (ok) {
        low = Math.max(low, mid);
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
  }
  return Math.max(1, low);
}

export async function resolveSeriesSeasonsFallback(subject, rawSeasons = [], reqType = "series") {
  const isSeries = reqType === "series" || Number(subject?.subjectType) === 2 || Number(subject?.subjectType) === 7;
  const seasonMap = new Map();
  const knownZeroEpSeasons = new Set();
  const mergeSeasonList = (arr) => {
    for (const s of Array.isArray(arr) ? arr : []) {
      const seNum = Number(s?.se);
      const epNum = Number(s?.maxEp || 0);
      if (!Number.isFinite(seNum) || seNum <= 0) continue;
      if (epNum > 0) {
        seasonMap.set(seNum, Math.max(seasonMap.get(seNum) || 0, epNum));
        knownZeroEpSeasons.delete(seNum);
      } else if (!seasonMap.has(seNum)) {
        knownZeroEpSeasons.add(seNum);
      }
    }
  };
  mergeSeasonList(rawSeasons);

  if (!isSeries || !subject?.subjectId || !subject?.detailPath) {
    return Array.from(seasonMap.entries())
      .map(([se, maxEp]) => ({ se, maxEp }))
      .sort((a, b) => a.se - b.se);
  }

  const cacheKey = `seasons_v3_${subject.subjectId}`;
  const cached = getBoundedCache(seasonProbeCache, cacheKey) || readDiskCache(cacheKey);
  if (Array.isArray(cached) && cached.length > 0) {
    mergeSeasonList(cached);
    return Array.from(seasonMap.entries())
      .map(([se, maxEp]) => ({ se, maxEp }))
      .sort((a, b) => a.se - b.se);
  }

  const token = await getActiveMovieboxToken().catch(() => "");
  const extraDetailFetches = [];
  extraDetailFetches.push((async () => {
    try {
      const url = `${MOVIEBOX_SECONDARY_BFF}/detail?detailPath=${encodeURIComponent(subject.detailPath)}&subjectId=${encodeURIComponent(subject.subjectId)}`;
      const res = await fetch(url, {
        headers: bffHeaders(token, {
          includeRestrict: true,
          origin: MOVIEBOX_SECONDARY_ORIGIN,
          referer: `${MOVIEBOX_SECONDARY_ORIGIN}/movies/${subject.detailPath}`
        }),
        signal: AbortSignal.timeout(4000)
      });
      if (res.ok) {
        const j = await res.json().catch(() => null);
        mergeSeasonList(j?.data?.resource?.seasons);
      }
    } catch {}
  })());

  const origDub = Array.isArray(subject?.dubs)
    ? subject.dubs.find((d) => d?.subjectId && d?.detailPath && String(d.subjectId) !== String(subject.subjectId) && (d.original || String(d.lanCode || "").toLowerCase() === "en"))
    : null;
  if (origDub) {
    extraDetailFetches.push((async () => {
      try {
        const origUrl = `${MOVIEBOX_ORIGIN}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(origDub.detailPath)}`;
        const res = await fetch(origUrl, {
          headers: bffHeaders(token, { includeRestrict: true, origin: MOVIEBOX_ORIGIN, referer: `${MOVIEBOX_ORIGIN}/movies/${origDub.detailPath}` }),
          signal: AbortSignal.timeout(4000)
        });
        if (res.ok) {
          const j = await res.json().catch(() => null);
          mergeSeasonList(j?.data?.resource?.seasons);
        }
      } catch {}
    })());
  }
  await Promise.allSettled(extraDetailFetches);

  const titleStr = String(subject.title || subject.name || "");
  let hintMaxSe = 0;
  const rangeM = titleStr.match(/\bS0?(\d+)\s*[-–]\s*S?0?(\d+)\b/i);
  const singleM = titleStr.match(/\b(?:Saison|Season)\s*(\d+)\b/i);
  if (rangeM) hintMaxSe = Math.min(20, Math.max(2, Number(rangeM[2]) || 3));
  else if (singleM) hintMaxSe = Math.min(20, Math.max(1, Number(singleM[1]) || 1));

  const currentMaxSe = Math.max(0, ...Array.from(seasonMap.keys()), ...Array.from(knownZeroEpSeasons));
  const initialProbeSeasons = new Set(Array.from(knownZeroEpSeasons));
  if (currentMaxSe === 0) {
    const upTo = Math.max(4, hintMaxSe || 4);
    for (let s = 1; s <= upTo; s++) initialProbeSeasons.add(s);
  } else {
    initialProbeSeasons.add(currentMaxSe + 1);
    if (hintMaxSe > currentMaxSe) {
      for (let s = currentMaxSe + 1; s <= Math.min(20, hintMaxSe); s++) initialProbeSeasons.add(s);
    }
  }

  const probeList = Array.from(initialProbeSeasons).filter((s) => s > 0 && s <= 25).sort((a, b) => a - b);
  const firstBatch = await Promise.all(
    probeList.map(async (se) => ({
      se,
      ok: await probePlayHasStream(subject.subjectId, subject.detailPath, se, 1, token)
    }))
  );
  const seasonsNeedingEpCount = firstBatch.filter((x) => x.ok).map((x) => x.se);

  let probeNext = (probeList.length > 0 ? Math.max(...probeList) : currentMaxSe) + 1;
  while (seasonsNeedingEpCount.includes(probeNext - 1) && probeNext <= 25) {
    const batch = [];
    for (let k = 0; k < 3 && probeNext + k <= 25; k++) batch.push(probeNext + k);
    const resBatch = await Promise.all(
      batch.map(async (se) => ({ se, ok: await probePlayHasStream(subject.subjectId, subject.detailPath, se, 1, token) }))
    );
    let addedAny = false;
    for (const r of resBatch) {
      if (r.ok) {
        seasonsNeedingEpCount.push(r.se);
        addedAny = true;
      }
    }
    if (!addedAny || !resBatch[resBatch.length - 1]?.ok) break;
    probeNext += batch.length;
  }

  if (seasonsNeedingEpCount.length > 0) {
    const epCounts = await Promise.all(
      seasonsNeedingEpCount.map(async (se) => ({
        se,
        maxEp: await detectSeasonMaxEpisodes(subject.subjectId, subject.detailPath, se, token)
      }))
    );
    for (const { se, maxEp } of epCounts) {
      if (maxEp > 0) seasonMap.set(se, Math.max(seasonMap.get(se) || 0, maxEp));
    }
  }

  const resolved = Array.from(seasonMap.entries())
    .map(([se, maxEp]) => ({ se, maxEp }))
    .filter((s) => s.se > 0 && s.maxEp > 0)
    .sort((a, b) => a.se - b.se);

  if (resolved.length > 0) {
    setBoundedCache(seasonProbeCache, cacheKey, resolved, SEASON_PROBE_TTL_MS);
    writeDiskCache(cacheKey, resolved, SEASON_PROBE_TTL_MS);
  }
  return resolved;
}

export async function fetchMoviboxRecommendations(subjectId, subject = null) {
  const cleanId = String(subjectId || "").trim();
  if (!cleanId) return { similar: [], recommended: [] };

  const cached = getBoundedCache(recCache, cleanId) || readDiskCache(`rec_${cleanId}`, REC_CACHE_TTL_MS);
  if (cached && cached.similar?.length > 0 && cached.recommended?.length > 0) return cached;

  let rawRecs = [];
  try {
    const res = await fetch(
      `${MOVIEBOX_BFF}/subject/detail-rec?subjectId=${encodeURIComponent(cleanId)}&page=1&perPage=24`,
      { headers: bffHeaders(), signal: AbortSignal.timeout(2500) }
    );
    if (res.ok) {
      const json = await res.json();
      if (Array.isArray(json?.data?.items)) {
        rawRecs = json.data.items;
      }
    }
  } catch {}

  const selfTitleKey = normalizeTitle(subject?.title || subject?.name || "");
  const seen = new Set([cleanId]);
  const seenTitleKeys = new Set(selfTitleKey ? [selfTitleKey] : []);
  const candidates = [];
  const pushCandidate = (it) => {
    if (!it || !it.subjectId || !it.detailPath || !it.title) return;
    if (it.hasResource === false) return;
    const sid = String(it.subjectId);
    if (seen.has(sid)) return;
    const tk = normalizeTitle(it.title);
    if (!tk || seenTitleKeys.has(tk)) return;
    seen.add(sid);
    seenTitleKeys.add(tk);
    candidates.push(it);
  };
  for (const it of rawRecs) pushCandidate(it);

  const targetGenres = new Set(
    String(subject?.genre || "")
      .toLowerCase()
      .split(/[,/·]+/)
      .map((g) => g.trim())
      .filter(Boolean)
  );

  // Fallback pour les titres "high risk" ou sans recommandations directes (ex: Spider-Man)
  if (candidates.length < 12 && subject) {
    const rawTitleClean = String(subject.title || subject.name || "")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/\([^)]*\)/g, "")
      .trim();
    const basePart = rawTitleClean.split(/[:\-–|]/)[0].trim();
    const searchKey = basePart.length >= 3 ? basePart : rawTitleClean.split(/\s+/).slice(0, 2).join(" ");
    const normSearchKey = normalizeTitle(searchKey);

    if (normSearchKey.length >= 3) {
      try {
        const searchHits = await Promise.race([
          searchMoviboxCatalog(searchKey),
          new Promise((r) => setTimeout(() => r([]), 3200))
        ]);
        for (const it of searchHits) pushCandidate(it);
      } catch {}
    }

    const localPool = loadLocalMovieboxIndex();
    const wantType = Number(subject.subjectType || 1);
    const scoredLocal = [];
    for (const c of localPool) {
      if (!c || !c.subjectId || !c.detailPath || !c.title) continue;
      if (seen.has(String(c.subjectId))) continue;
      const tk = normalizeTitle(c.title);
      if (!tk || seenTitleKeys.has(tk)) continue;
      const cGenres = String(c.genre || "").toLowerCase().split(/[,/·]+/).map((g) => g.trim()).filter(Boolean);
      const sharedGenres = cGenres.filter((g) => targetGenres.has(g)).length;
      const franchiseMatch = normSearchKey.length >= 3 && tk.includes(normSearchKey);
      if (!franchiseMatch && sharedGenres === 0 && Number(c.subjectType || 1) !== wantType) continue;
      const score = (franchiseMatch ? 50 : 0) + sharedGenres * 10 + (Number(c.subjectType || 1) === wantType ? 5 : 0) + (Number(c.imdbRatingValue || 0) || 0);
      scoredLocal.push({ c, score });
    }
    scoredLocal.sort((a, b) => b.score - a.score);
    for (const { c } of scoredLocal.slice(0, 24)) pushCandidate(c);
  }

  const genreMatched = [];
  const otherItems = [];
  for (const c of candidates) {
    const cGenres = String(c.genre || "")
      .toLowerCase()
      .split(/[,/·]+/)
      .map((g) => g.trim())
      .filter(Boolean);
    const sharesGenre = targetGenres.size > 0 && cGenres.some((g) => targetGenres.has(g));
    if (sharesGenre) genreMatched.push(c);
    else otherItems.push(c);
  }

  let similar = genreMatched.slice(0, 12);
  let recommended = otherItems.slice(0, 12);

  if (similar.length < 6) {
    const extra = recommended.splice(0, 6 - similar.length);
    similar = similar.concat(extra);
  }
  if (recommended.length === 0 && similar.length > 6) {
    recommended = similar.splice(6);
  }
  if (recommended.length === 0 && candidates.length > 0) {
    recommended = candidates.filter((c) => !similar.includes(c)).slice(0, 10);
    if (recommended.length === 0) recommended = candidates.slice(0, 8);
  }

  const result = { similar, recommended };
  if (similar.length > 0 || recommended.length > 0) {
    setBoundedCache(recCache, cleanId, result, REC_CACHE_TTL_MS);
    writeDiskCache(`rec_${cleanId}`, result, REC_CACHE_TTL_MS);
  }
  return result;
}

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
  return `/api/stream?u=${encodeURIComponent(rawUrl)}&h=${MOVIEBOX_STREAM_HEADER_TOKEN}`;
}

function formatDubLabel(dub, fallbackSubject) {
  if (!dub) {
    const title = String(fallbackSubject?.title || "").toLowerCase();
    const corner = String(fallbackSubject?.corner || "").toLowerCase();
    if (title.includes("version française") || corner.includes("français") || corner.includes("vf")) {
      return { label: "🇫🇷 Doublage Français", codes: ["fr"] };
    }
    return { label: "🌐 Audio Original", codes: ["en", "fr"] };
  }

  const code = String(dub.lanCode || "").toLowerCase();
  const lanName = String(dub.lanName || "").trim();
  if (code === "fr") return { label: "🇫🇷 Doublage Français", codes: ["fr"] };
  if (dub.original || code === "en") return { label: "🇬🇧 Audio Original (VO)", codes: [code || "en"] };
  if (code === "es" || code === "esla") return { label: `🇪🇸 ${lanName || "Espagnol"}`, codes: ["es"] };
  if (code === "ar") return { label: `🇸🇦 ${lanName || "Arabe"}`, codes: ["ar"] };
  if (code === "pt" || code === "ptbr") return { label: `🇵🇹 ${lanName || "Portugais"}`, codes: ["pt"] };
  return { label: `🌐 ${lanName || code.toUpperCase()}`, codes: [code || "und"] };
}

async function fetchMoviboxCaptions(streamId, subjectId, detailPath, format = "MP4", token = "") {
  if (!streamId || !subjectId || !detailPath) return [];
  const authTok = token || (await getActiveMovieboxToken().catch(() => ""));
  const cleanFormat = String(format || "MP4").toUpperCase();
  const formatsToTry = cleanFormat === "MP4" ? ["MP4"] : [cleanFormat, "MP4"];
  const reqHeaders = {
    ...bffHeaders(authTok, { includeRestrict: true }),
    Referer: `${MOVIEBOX_ORIGIN}/movies/${detailPath}?id=${encodeURIComponent(subjectId)}&type=/movie/detail&detailSe=&detailEp=&lang=en`
  };

  for (const fmt of formatsToTry) {
    const qs =
      `?format=${encodeURIComponent(fmt)}&id=${encodeURIComponent(streamId)}` +
      `&subjectId=${encodeURIComponent(subjectId)}` +
      `&detailPath=${encodeURIComponent(detailPath)}`;
    try {
      const winner = await Promise.any(
        [`${MOVIEBOX_ORIGIN}/wefeed-h5api-bff`, MOVIEBOX_BFF].map(async (base) => {
          const res = await fetch(`${base}/subject/caption${qs}`, {
            headers: reqHeaders,
            signal: AbortSignal.timeout(4500)
          });
          if (!res.ok) throw new Error("caption_http");
          const json = await res.json();
          const list = json?.data?.captions || json?.data?.subtitles;
          if (!Array.isArray(list) || list.length === 0) throw new Error("caption_empty");
          const mapped = list
            .filter((c) => c && typeof c.url === "string" && c.url)
            .map((c) => ({
              url: c.url,
              lang: c.lan || c.lang || "und",
              label: c.lanName || c.label || c.lan || "Sous-titres"
            }));
          if (!mapped.length) throw new Error("caption_empty");
          return mapped;
        })
      );
      if (winner.length > 0) return winner;
    } catch {}
  }
  return [];
}

export async function fetchMoviboxPlaySources(subject, { season = 0, episode = 0, dub = null, bypassCache = false } = {}) {
  if (!subject?.subjectId || !subject?.detailPath) return [];

  const se = Number(season) || 0;
  const ep = Number(episode) || 0;
  const cacheKey = `${subject.subjectId}:${se}:${ep}`;
  if (!bypassCache) {
    const cached = getBoundedCache(playCache, cacheKey);
    if (cached) return cached;
  }

  const token = await getActiveMovieboxToken();
  const makePlayHeaders = (ref, origin = MOVIEBOX_ORIGIN) => ({
    "Accept": "application/json",
    "Origin": origin,
    "Referer": ref,
    "x-client-info": "{\"timezone\":\"Europe/Paris\"}",
    "User-Agent": CHROME_UA,
    ...(token ? { "Authorization": `Bearer ${token}` } : {})
  });
  let inlineCaptions = [];
  const fetchPlayCandidate = async (dp) => {
    const qs =
      `?subjectId=${encodeURIComponent(subject.subjectId)}` +
      `&se=${se}&ep=${ep}` +
      `&detailPath=${encodeURIComponent(dp)}` +
      `&streamSignType=1&supportCodecs%5Bh264%5D=1`;
    const primaryRef =
      `${MOVIEBOX_ORIGIN}/movies/${dp}` +
      `?id=${encodeURIComponent(subject.subjectId)}&type=/movie/detail&detailSe=&detailEp=&lang=en`;
    const secondaryRef =
      `${MOVIEBOX_SECONDARY_ORIGIN}/movies/${dp}` +
      `?id=${encodeURIComponent(subject.subjectId)}&type=/movie/detail&detailSe=&detailEp=&lang=en`;
    const reqSpecs = [
      { url: `${MOVIEBOX_ORIGIN}/wefeed-h5api-bff/subject/play${qs}`, origin: MOVIEBOX_ORIGIN, ref: primaryRef },
      { url: `${MOVIEBOX_BFF}/subject/play${qs}`, origin: MOVIEBOX_ORIGIN, ref: primaryRef },
      { url: `${MOVIEBOX_SECONDARY_BFF}/subject/play${qs}`, origin: MOVIEBOX_SECONDARY_ORIGIN, ref: secondaryRef }
    ];
    try {
      const hit = await Promise.any(
        reqSpecs.map(async (spec) => {
          const r = await fetch(spec.url, { headers: makePlayHeaders(spec.ref, spec.origin), signal: AbortSignal.timeout(7500) });
          if (!r.ok) throw new Error(`play_${r.status}`);
          const j = await r.json();
          const rawInline = j?.data?.captions || j?.data?.subtitles;
          if (Array.isArray(rawInline) && rawInline.length > 0) {
            inlineCaptions = rawInline
              .filter((c) => c && typeof c.url === "string" && c.url)
              .map((c) => ({ url: c.url, lang: c.lan || c.lang || "und", label: c.lanName || c.label || c.lan || "Sous-titres" }));
          }
          const list = Array.isArray(j?.data?.streams) ? j.data.streams : [];
          if (!list.length) throw new Error("play_empty");
          return list;
        })
      );
      return hit;
    } catch {}
    return [];
  };

  let usedDp = subject.detailPath;
  let streams = await fetchPlayCandidate(usedDp);
  if (streams.length === 0) {
    const recovered = await fetchMoviboxDetail(subject.detailPath, subject.subjectId);
    const fixedDp = recovered?.subject?.detailPath;
    if (fixedDp && fixedDp !== subject.detailPath) {
      usedDp = fixedDp;
      streams = await fetchPlayCandidate(fixedDp);
    }
  }
  const validStreams = streams.filter((s) => s && typeof s.url === "string" && s.url && !s.vipLocked);
  if (validStreams.length === 0) return [];

  let capResults = [];
  if (validStreams[0]) {
    const firstCap = await fetchMoviboxCaptions(validStreams[0].id, subject.subjectId, usedDp, validStreams[0].format || "MP4", token);
    if (firstCap.length > 0) {
      capResults = [firstCap];
    } else if (validStreams[1]) {
      capResults = [await fetchMoviboxCaptions(validStreams[1].id, subject.subjectId, usedDp, validStreams[1].format || "MP4", token)];
    }
  }
  const captions = [];
  const seenCaps = new Set();
  for (const capArr of [inlineCaptions, ...capResults]) {
    for (const c of capArr || []) {
      const k = `${String(c.lang || "").toLowerCase()}|${c.url}`;
      if (!seenCaps.has(k)) {
        seenCaps.add(k);
        captions.push(c);
      }
    }
  }
  const lang = formatDubLabel(dub, subject);

  const sortedStreams = [...validStreams].sort(
    (a, b) => (Number(b.resolutions) || 0) - (Number(a.resolutions) || 0)
  );

  const sources = sortedStreams.map((s) => {
    const resLabel = s.resolutions ? `${s.resolutions}p` : "HD";
    return {
      name: `${lang.label} • KibangouTV ${resLabel}`,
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

export async function fetchMoviboxAllDubSources(subject, { season = 0, episode = 0 } = {}) {
  if (!subject?.subjectId || !subject?.detailPath) return [];

  const detail = await fetchMoviboxDetail(subject.detailPath, subject.subjectId);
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
