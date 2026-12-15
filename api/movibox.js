import {
  MOVIEBOX_BFF,
  MOVIEBOX_ORIGIN,
  MOVIEBOX_REFERER,
  archiveMoviboxMetadata,
  fetchMoviboxAdultCatalogPage,
  fetchMoviboxChannelCatalogPage,
  fetchMoviboxDetail,
  fetchMoviboxAllDubSources,
  fetchMoviboxMidnightHome,
  fetchMoviboxPlaySources,
  fetchMoviboxRankingListPage,
  fetchMoviboxRecommendations,
  fetchMoviboxSubjectFilterPage,
  findMoviboxSubject,
  getActiveMovieboxToken,
  getCachedMoviboxSubject,
  getLocalMovieboxPool,
  isAdultSubject,
  loadLocalMovieboxIndex,
  rankCatalogSearchItems,
  rememberMoviboxSubjects,
  resizeMoviboxImageUrl,
  resolveSeriesSeasonsFallback,
  searchLocalMovieboxIndex,
  searchMoviboxCatalog,
  slugToTitleFallback,
  sortMoviboxVodItems
} from "./_movibox.js";
import {
  fetchFrenchStreamHomeCatalogs,
  fetchFrenchStreamItemDetail,
  findFrenchStreamDubs,
  hasFrenchAudioTrack,
  resolveFrenchStreamPlaySources,
  searchFrenchStreamDirectCards
} from "./_frenchstream.js";
import {
  findAlternativeVodPlaySources,
  isMoviboxCdnBlockedUrl
} from "./_sources.js";
import { smartIdentifyAndSearchMovies } from "./_ai_search.js";
import { checkRateLimitAsync, getSessionFromRequest, sanitizeErrorForClient } from "./_security.js";
import { evaluateBehavioralRisk } from "./_antibot_fraud.js";
import { getActiveSharedAccessForMember, getUserByEmail, getUserSubscriptionTier } from "./_store.js";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function normalizeCaptionsList(sourcesList) {
  const rawCapMap = new Map();
  for (const s of sourcesList) {
    for (const c of s?.subtitles || []) {
      if (!c || !c.url) continue;
      const langKey = String(c.lang || "").trim().toLowerCase();
      const lblKey = String(c.label || "").trim().toLowerCase();
      const k = langKey ? `${langKey}|${lblKey}` : c.url;
      if (!rawCapMap.has(k)) rawCapMap.set(k, c);
    }
  }
  return Array.from(rawCapMap.values()).map((c) => ({
    lang: c.lang,
    label: c.label,
    url: String(c.url || "").startsWith("/api/movibox?action=subtitle")
      ? c.url
      : `/api/movibox?action=subtitle&url=${encodeURIComponent(c.url)}`
  }));
}

function srtToVtt(srtText) {
  let normalized = String(srtText || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/(\d{2}:\d{2}(?::\d{2})?),(\d{3})/g, "$1.$2");
  if (!normalized.trim().startsWith("WEBVTT")) {
    normalized = `WEBVTT\n\n${normalized.trim()}\n`;
  }
  return normalized;
}

function mapSubjectCard(s, { compact = false } = {}) {
  if (!s || !s.subjectId || !s.detailPath || s.hasResource === false) return null;
  const rawCover = s.cover?.url || "";
  const coverUrl = resizeMoviboxImageUrl(rawCover, 260);
  const backdropUrl = s.stills?.[0]?.url || rawCover || "";
  return {
    id: `movibox:${s.subjectId}:${s.detailPath}`,
    type: Number(s.subjectType) === 2 || Number(s.subjectType) === 7 ? "series" : "video",
    name: s.title || "",
    subjectId: s.subjectId,
    subjectType: Number(s.subjectType) || 1,
    title: s.title || "",
    description: compact ? "" : (s.description || ""),
    releaseDate: s.releaseDate || "",
    genre: s.genre || "",
    cover: coverUrl,
    backdrop: compact ? "" : backdropUrl,
    images: compact ? { poster: coverUrl } : { poster: coverUrl, backdrops: backdropUrl ? [backdropUrl] : [] },
    rating: s.imdbRatingValue || "",
    corner: s.corner || "",
    detailPath: s.detailPath,
    hasResource: s.hasResource !== false,
    dubsCount: Array.isArray(s.dubs) ? s.dubs.length : 0,
    hasFrDub: Array.isArray(s.dubs) && s.dubs.some((d) => String(d?.lanCode || "").toLowerCase() === "fr")
  };
}

const KIDS_BLOCK_GENRE_RE = /\b(adulte?\s*\+?18|\+18|18\+|eroti(?:que|c)?|xxx|porn|nsfw|horreur|horror|slasher|gore|epouvante|épouvante|crime|thriller|terror|meurtre|murder|drogue|sexe|uncensored|playboy|penthouse|dorcel|brazzers|hustler|xxl|vivid|private)\b/i;
const KIDS_ALLOW_GENRE_RE = /\b(animation|anim[ée]|anime|family|famille|familial|kids?|enfants?|dessins?\s*anim[ée]s?|cartoons?|disney|pixar|dreamworks|illumination|ghibli|nickelodeon|nick\s*jr|gulli|tiji|piwi|pok[ée]mon|sonic|mario|paw\s*patrol|miraculous|peppa|minions|shrek|frozen|encanto|moana|vaiana|toy\s*story|coco|luca|zootopi[ae]|kung\s*fu\s*panda|ast[ée]rix|tintin|scooby|sponge\s*bob|barbie|lego|mickey|paddington|totoro|ratatouille|cars|monstres|inside\s*out|wish|elemental|lilo|stitch|fairy)\b/i;

function isSafeKidSubject(s) {
  if (!s || !s.subjectId || !s.detailPath || s.hasResource === false) return false;
  const hay = `${s.title || ""} ${s.genre || ""} ${s.description || ""} ${s.corner || ""}`;
  if (KIDS_BLOCK_GENRE_RE.test(hay)) return false;
  return KIDS_ALLOW_GENRE_RE.test(hay);
}

function getLocalCategoryList(key) {
  const local = loadLocalMovieboxIndex().filter((s) => s && s.subjectId && s.detailPath && s.hasResource !== false);
  const sortBest = (arr) => [...arr].sort((a, b) => (Number(b.imdbRatingValue) || 0) - (Number(a.imdbRatingValue) || 0));
  const safeKids = local.filter(isSafeKidSubject);

  switch (key) {
    case "kids_anim":
      return sortBest(safeKids.filter((s) => Number(s.subjectType) === 1 && /animation|anime/i.test(String(s.genre || ""))));
    case "kids_fr":
      return sortBest(safeKids.filter((s) => /version française|vf|français/i.test(`${s.title || ""} ${s.corner || ""}`)));
    case "kids_family":
      return sortBest(safeKids.filter((s) => Number(s.subjectType) === 1 && /family|famille|adventure|fantasy/i.test(String(s.genre || ""))));
    case "kids_series":
      return sortBest(safeKids.filter((s) => Number(s.subjectType) === 2));
    case "kids_comedy":
      return sortBest(safeKids.filter((s) => Number(s.subjectType) === 1 && /comedy/i.test(String(s.genre || ""))));
    case "vf":
      return sortBest(local.filter((s) => /version française|en français|\bvf\b/i.test(`${s.title || ""} ${s.corner || ""}`)));
    case "africa":
      return sortBest(local.filter((s) => /nigeria|africa|afrique|nollywood|congo|south africa|ghana|kenya|senegal/i.test(`${s.countryName || ""} ${s.genre || ""} ${s.description || ""}`)));
    case "short_drama":
      return sortBest(local.filter((s) => Number(s.subjectType) === 7));
    default:
      return sortBest(local);
  }
}

const HOME_FRESH_TTL_MS = 5 * 60_000;
const HOME_STALE_TTL_MS = 30 * 60_000;
const homePayloadCache = new Map();
const homePayloadInflight = new Map();

function buildKidsRailsFromIndex() {
  const defs = [
    { key: "kids_anim", title: "Dessins Animés & Animation" },
    { key: "kids_fr", title: "Jeunesse en Français (VF)" },
    { key: "kids_family", title: "Films Famille & Aventure" },
    { key: "kids_series", title: "Séries Animation & Anime" },
    { key: "kids_comedy", title: "Comédies Familiales" }
  ];
  const outRails = [];
  for (const def of defs) {
    const items = getLocalCategoryList(def.key).slice(0, 28).map(mapSubjectCard).filter(Boolean);
    if (items.length) outRails.push({ title: def.title, catalogKey: def.key, items });
  }

  const banners = (outRails[0]?.items || []).slice(0, 5).map((card) => ({
    ...card,
    bannerImage: card.backdrop || card.cover
  }));
  return { banners, rails: outRails };
}

async function computeMoviboxHomePayload(isKidsMode) {
  if (isKidsMode) {
    return buildKidsRailsFromIndex();
  }
  const token = await getActiveMovieboxToken();
  const headers = {
    "Accept": "application/json",
    "Origin": MOVIEBOX_ORIGIN,
    "Referer": MOVIEBOX_REFERER,
    "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
    "User-Agent": CHROME_UA,
    "x-client-info": "{\"timezone\":\"Africa/Brazzaville\"}",
    "x-no-high-risk-restrict": "1",
    "x-request-lang": "fr",
    "x-vip-restrict": "1",
    ...(token ? { "Authorization": `Bearer ${token}` } : {})
  };
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };

  const searchQueries = token ? ["Spider-Man", "Avatar"] : [];
  const fsHomePromise = fetchFrenchStreamHomeCatalogs().catch(() => ({ movies: [], series: [] }));
  const [fsHome, homeRes, trendRes, moviesRes, seriesRes, recent2026Res, recent2025Res, ...searchRecentRes] = await Promise.allSettled([
    fsHomePromise,
    fetch(`${MOVIEBOX_BFF}/home?host=themoviebox.xyz`, { headers, signal: AbortSignal.timeout(4500) }),
    fetch(`${MOVIEBOX_BFF}/subject/trending?page=0&perPage=36`, { headers, signal: AbortSignal.timeout(4500) }),
    fetch(`${MOVIEBOX_BFF}/subject/filter`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ page: 1, perPage: 28, channelId: 1, sort: "Hottest" }),
      signal: AbortSignal.timeout(4500)
    }),
    fetch(`${MOVIEBOX_BFF}/subject/filter`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ page: 1, perPage: 28, channelId: 2, sort: "Hottest" }),
      signal: AbortSignal.timeout(4500)
    }),
    fetch(`${MOVIEBOX_BFF}/subject/filter`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ page: 1, perPage: 28, channelId: 1, year: "2026", sort: "Hottest" }),
      signal: AbortSignal.timeout(4500)
    }),
    fetch(`${MOVIEBOX_BFF}/subject/filter`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ page: 1, perPage: 28, channelId: 1, year: "2025", sort: "Hottest" }),
      signal: AbortSignal.timeout(4500)
    }),
    ...searchQueries.map((kw) =>
      fetch(`${MOVIEBOX_BFF}/subject/search`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ keyword: kw, page: 1, perPage: 12, subjectType: 1 }),
        signal: AbortSignal.timeout(3500)
      })
    )
  ]);

  const banners = [];
  const rails = [];
  const seenRailTitles = new Set();
  const pushHomeRail = (title, items, toFront = false, catalogKey = "all") => {
    const clean = String(title || "Sélection").trim();
    const key = clean.toLowerCase();
    if (!clean || !Array.isArray(items) || items.length === 0 || seenRailTitles.has(key)) return;
    seenRailTitles.add(key);
    rememberMoviboxSubjects(items);
    const compactItems = sortMoviboxVodItems(items)
      .slice(0, 20)
      .map((it) => ({
        ...it,
        description: "",
        backdrop: "",
        images: { poster: it.cover || it.images?.poster || "" }
      }));
    const railObj = { title: clean, catalogKey, items: compactItems };
    if (toFront) rails.unshift(railObj);
    else rails.push(railObj);
  };

  if (homeRes.status === "fulfilled" && homeRes.value.ok) {
    try {
      const homeJson = await homeRes.value.json();
      for (const op of homeJson?.data?.operatingList || []) {
        if (op.type === "BANNER" && Array.isArray(op.banner?.items)) {
          for (const b of op.banner.items) {
            const card = mapSubjectCard(b?.subject);
            if (card) {
              banners.push({
                ...card,
                bannerImage: b.image?.url || card.backdrop || card.cover
              });
            }
          }
        } else if ((op.type === "SUBJECTS_MOVIE" || op.type === "PLAY_LIST") && Array.isArray(op.subjects) && op.subjects.length > 0) {
          const items = op.subjects.map(mapSubjectCard).filter(Boolean);
          let railTitle = String(op.title || "Sélection").replace(/[\u{1F300}-\u{1FAFF}\t]/gu, " ").replace(/\s+/g, " ").trim() || "Sélection";
          const genreTopId = String(op.genreTopId || op.id || "").trim();
          let cKey = genreTopId && genreTopId !== "0" ? `ranking:${genreTopId}` : "movies_popular";
          if (!genreTopId || genreTopId === "0") {
            if (/hot\s*short\s*tv/i.test(railTitle)) { railTitle = "Séries Courtes Populaires"; cKey = "short_drama"; }
            else if (/trending\s*short\s*drama/i.test(railTitle)) { railTitle = "Tendances Séries Courtes"; cKey = "short_drama"; }
            else if (/series|s[ée]rie|drama|tv/i.test(railTitle)) cKey = "series_popular";
          }
          pushHomeRail(railTitle, items, false, cKey);
        }
      }
    } catch {}
  }

  if (moviesRes.status === "fulfilled" && moviesRes.value.ok) {
    try {
      const mJson = await moviesRes.value.json();
      const rawList = Array.isArray(mJson?.data?.items)
        ? mJson.data.items
        : Array.isArray(mJson?.data?.subjectList)
          ? mJson.data.subjectList
          : [];
      const items = rawList.map(mapSubjectCard).filter(Boolean);
      pushHomeRail("Box-Office & Films Populaires", items, false, "movies_popular");
    } catch {}
  }

  if (seriesRes.status === "fulfilled" && seriesRes.value.ok) {
    try {
      const sJson = await seriesRes.value.json();
      const rawList = Array.isArray(sJson?.data?.items)
        ? sJson.data.items
        : Array.isArray(sJson?.data?.subjectList)
          ? sJson.data.subjectList
          : [];
      const items = rawList.map(mapSubjectCard).filter(Boolean);
      pushHomeRail("Séries Populaires & Tendances", items, false, "series_popular");
    } catch {}
  }

  if (trendRes.status === "fulfilled" && trendRes.value.ok) {
    try {
      const trendJson = await trendRes.value.json();
      const rawList = Array.isArray(trendJson?.data?.subjectList) ? trendJson.data.subjectList : [];
      const items = rawList.map(mapSubjectCard).filter(Boolean);
      pushHomeRail("Tendances KibangouTV", items, true, "trending");
    } catch {}
  }

  const recentMap = new Map();
  for (const rRes of [recent2026Res, recent2025Res, ...searchRecentRes]) {
    if (rRes.status !== "fulfilled" || !rRes.value.ok) continue;
    try {
      const rJson = await rRes.value.json();
      const list = Array.isArray(rJson?.data?.items) ? rJson.data.items : [];
      for (const s of list) {
        if (!s || !s.subjectId || !s.detailPath || s.hasResource === false) continue;
        if (Number(s.subjectType) !== 1) continue;
        if (String(s.releaseDate || "") < "2025-01-01") continue;
        if (!recentMap.has(s.subjectId)) {
          const card = mapSubjectCard(s);
          if (card) recentMap.set(s.subjectId, card);
        }
      }
    } catch {}
  }

  const topRecentMovies = Array.from(recentMap.values())
    .sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0))
    .slice(0, 28);

  pushHomeRail("Films Récents les Mieux Notés", topRecentMovies, true, "recent_movies");
  const localIdx = loadLocalMovieboxIndex();
  if (localIdx.length > 0) {
    if (!rails.some((r) => r.catalogKey === "movies_popular")) {
      const localMovies = getLocalMovieboxPool({ subjectType: 1 }).slice(0, 28).map(mapSubjectCard).filter(Boolean);
      pushHomeRail("Box-Office & Films Populaires", localMovies, false, "movies_popular");
    }
    if (!rails.some((r) => r.catalogKey === "series_popular")) {
      const localSeries = getLocalMovieboxPool({ subjectType: 2 }).slice(0, 28).map(mapSubjectCard).filter(Boolean);
      pushHomeRail("Séries Populaires & Tendances", localSeries, false, "series_popular");
    }
    const vfItems = getLocalCategoryList("vf").slice(0, 28).map(mapSubjectCard).filter(Boolean);
    const africaItems = getLocalCategoryList("africa").slice(0, 28).map(mapSubjectCard).filter(Boolean);
    if (!rails.some((r) => /fran[cç]ais|\bvf\b/i.test(r.title))) {
      pushHomeRail("Cinéma & Séries en Français (VF)", vfItems, true, "vf");
    }
    if (!rails.some((r) => /africa|afrique/i.test(r.title))) {
      pushHomeRail("Made in Africa", africaItems, false, "africa");
    }
    if (!rails.some((r) => /s[ée]ries?\s*courtes?|short\s*(?:tv|drama)/i.test(r.title))) {
      const shortItems = getLocalCategoryList("short_drama").slice(0, 28).map(mapSubjectCard).filter(Boolean);
      pushHomeRail("Séries Courtes Populaires", shortItems, false, "short_drama");
    }
  }
  const kidsQuick = buildKidsRailsFromIndex();
  if (kidsQuick.rails.length > 0) {
    pushHomeRail(kidsQuick.rails[0].title, kidsQuick.rails[0].items, false, kidsQuick.rails[0].catalogKey);
  }
  const fsHomeData = fsHome?.status === "fulfilled" ? fsHome.value : { movies: [], series: [] };
  if (Array.isArray(fsHomeData?.series) && fsHomeData.series.length > 0) {
    pushHomeRail("🍿 Séries VF · Lecture Directe", fsHomeData.series, true, "fs_series");
  }
  if (Array.isArray(fsHomeData?.movies) && fsHomeData.movies.length > 0) {
    pushHomeRail("🇫🇷 Ciné VF · Lecture Directe", fsHomeData.movies, true, "fs_movies");
  }

  if (banners.length === 0) {
    const fallbackBannerSource = topRecentMovies.length > 0
      ? topRecentMovies
      : rails.flatMap((r) => r.items || []);
    const seenBanners = new Set();
    for (const card of fallbackBannerSource) {
      if (!card || !card.subjectId || seenBanners.has(card.subjectId)) continue;
      if (Number(card.subjectType) === 7) continue;
      seenBanners.add(card.subjectId);
      banners.push({
        ...card,
        bannerImage: card.backdrop || card.cover
      });
      if (banners.length >= 6) break;
    }
  }

  if (banners.length > 0) {
    await Promise.race([
      Promise.allSettled(
        banners.slice(0, 3).map(async (b) => {
          try {
            const det = await fetchMoviboxDetail(b.detailPath);
            const tUrl = det?.subject?.trailer?.videoAddress?.url || "";
            if (tUrl) b.trailerUrl = tUrl;
          } catch {}
        })
      ),
      new Promise((resolve) => setTimeout(resolve, 900))
    ]);
  }

  const catalogMetaMap = new Map();
  for (const r of rails) {
    if (!r?.catalogKey || r.catalogKey === "all") continue;
    if (!catalogMetaMap.has(r.catalogKey)) {
      catalogMetaMap.set(r.catalogKey, {
        key: r.catalogKey,
        title: r.title,
        count: Array.isArray(r.items) ? r.items.length : 0,
        isRanking: String(r.catalogKey).startsWith("ranking:")
      });
    }
  }
  const extraBuiltins = [
    { key: "fs_movies", title: "🇫🇷 Ciné VF · Lecture Directe" },
    { key: "fs_series", title: "🍿 Séries VF · Lecture Directe" },
    { key: "vf", title: "Cinéma & Séries VF (Archive complète)" },
    { key: "all_movies", title: "Tous les Films MoviBox" },
    { key: "all_series", title: "Toutes les Séries MoviBox" },
    { key: "animation", title: "Animation & Dessins Animés" },
    { key: "music", title: "Musique & Clips" },
    { key: "gaming", title: "Gaming & Esports" },
    { key: "audiobooks", title: "Livres Audio & Podcasts" },
    { key: "trending", title: "Tendances Globales" },
    { key: "recent_movies", title: "Sorties 2025-2026" },
    { key: "africa", title: "Cinéma Africain & Nollywood" },
    { key: "short_drama", title: "Drama J · Format Vertical 9:16", route: "#/dramaj" }
  ];
  for (const b of extraBuiltins) {
    if (!catalogMetaMap.has(b.key)) catalogMetaMap.set(b.key, b);
  }

  return {
    banners: sortMoviboxVodItems(banners),
    rails,
    catalogs: Array.from(catalogMetaMap.values())
  };
}

async function getMoviboxHomeCached(isKidsMode) {
  const key = isKidsMode ? "kids:1" : "kids:0";
  const now = Date.now();
  const cached = homePayloadCache.get(key);
  if (cached && now < cached.freshUntil && (cached.data?.rails?.length || 0) > 0) {
    return cached.data;
  }

  const runFetch = () => {
    if (homePayloadInflight.has(key)) return homePayloadInflight.get(key);
    const p = computeMoviboxHomePayload(isKidsMode)
      .then((data) => {
        if (data && Array.isArray(data.rails) && data.rails.length > 0) {
          homePayloadCache.set(key, {
            data,
            freshUntil: Date.now() + HOME_FRESH_TTL_MS,
            staleUntil: Date.now() + HOME_STALE_TTL_MS
          });
        }
        return data;
      })
      .finally(() => {
        homePayloadInflight.delete(key);
      });
    homePayloadInflight.set(key, p);
    return p;
  };

  if (cached && now < cached.staleUntil && (cached.data?.rails?.length || 0) > 0) {
    void runFetch().catch(() => {});
    return cached.data;
  }
  return runFetch();
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS, HEAD");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    const parsedUrl = new URL(req.url || "/", "https://kibangoutv.online");
    const action = (req.query?.action || parsedUrl.searchParams.get("action") || "home").trim();
    const isKidsMode = (req.query?.kids || parsedUrl.searchParams.get("kids") || "") === "1";

    if (action === "smart_search") {
      const sess = getSessionFromRequest(req);
      if (!sess?.email) {
        return res.status(401).json({
          ok: false,
          requiresAuth: true,
          requiresVip: true,
          error: "Connectez-vous avec un abonnement VIP (ou supérieur) pour utiliser la recherche par image."
        });
      }
      const uRec = await getUserByEmail(sess.email);
      const sharedAccess = uRec ? await getActiveSharedAccessForMember(sess.email) : null;
      const tierInfo = getUserSubscriptionTier(uRec || {}, sharedAccess);
      const hasVipVisualSearch =
        tierInfo.tier === "vip_noads" ||
        (Array.isArray(tierInfo.features) && tierInfo.features.includes("visual_search"));
      if (!hasVipVisualSearch) {
        return res.status(403).json({
          ok: false,
          requiresVip: true,
          currentTier: tierInfo.tierLabel || "Gratuit",
          error: "La recherche par image et scène IA est réservée aux abonnements à partir de VIP."
        });
      }
      const rl = await checkRateLimitAsync(req, "smart_search", 24, 60_000);
      if (!rl.ok) {
        return res.status(429).json({ ok: false, error: "Trop de recherches visuelles/descriptives. Patientez quelques secondes." });
      }
      const risk = await evaluateBehavioralRisk(req, { surface: "catalog_scrape", isMutation: false });
      if (risk.level >= 4) {
        return res.status(429).json({ ok: false, error: "Activité automatisée excessive détectée." });
      }
      let payload = req.body;
      if (typeof payload === "string") {
        try { payload = JSON.parse(payload); } catch { payload = {}; }
      }
      if (!payload || typeof payload !== "object") payload = {};
      try {
        const result = await smartIdentifyAndSearchMovies({
          description: payload.description || req.query?.q || "",
          imageBase64: payload.imageBase64 || "",
          mimeType: payload.mimeType || "",
          filenameHint: payload.filenameHint || "",
          isKids: isKidsMode || Boolean(payload.isKids)
        });
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).json(result);
      } catch (err) {
        return res.status(400).json({ ok: false, error: sanitizeErrorForClient(err, "Requête de recherche invalide.") });
      }
    }

    if (action === "home") {
      const payload = await getMoviboxHomeCached(isKidsMode);
      res.setHeader("Cache-Control", "public, max-age=180, stale-while-revalidate=600");
      return res.status(200).json(payload);
    }

    if (action === "adult") {
      const midnight = await fetchMoviboxMidnightHome();
      const rails = (midnight.collections || [])
        .map((c) => ({
          title: c.title,
          catalogKey: c.key,
          items: sortMoviboxVodItems((c.subjects || []).map(mapSubjectCard).filter(Boolean))
        }))
        .filter((r) => r.items.length > 0);
      const banners = sortMoviboxVodItems(
        (midnight.banners || [])
          .map((b) => {
            const card = mapSubjectCard(b);
            if (!card) return null;
            return { ...card, bannerImage: b._bannerUrl || card.backdrop || card.cover };
          })
          .filter(Boolean)
      );
      const catalogs = [
        { key: "adult_all_vod", title: "Tous les Films & Vidéos +18" },
        { key: "adult_all_series", title: "Toutes les Séries & Animés +18" },
        ...rails.map((r) => ({ key: r.catalogKey, title: r.title, count: r.items.length }))
      ];
      res.setHeader("Cache-Control", "public, max-age=120");
      return res.status(200).json({ banners, rails, catalogs });
    }

    if (action === "catalog_page") {
      const key = (req.query?.key || parsedUrl.searchParams.get("key") || "movies_popular").trim();
      const page = Math.max(1, Number(req.query?.page || parsedUrl.searchParams.get("page") || 1) || 1);
      const perPage = 28;
      const token = await getActiveMovieboxToken();
      const hdrs = {
        "Accept": "application/json",
        "Origin": MOVIEBOX_ORIGIN,
        "Referer": MOVIEBOX_REFERER,
        "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
        "User-Agent": CHROME_UA,
        "x-no-high-risk-restrict": "1",
        "x-request-lang": "fr",
        "x-vip-restrict": "1",
        ...(token ? { "Authorization": `Bearer ${token}` } : {})
      };

      if (key === "adult_all_vod" || key === "adult_all_series") {
        const adultType = key === "adult_all_series" ? "series" : "video";
        const cursor = page <= 1 ? "" : `admb:${page}`;
        const adultRes = await fetchMoviboxAdultCatalogPage({ type: adultType, cursor });
        const mapped = (adultRes.items || []).map((it) => {
          const parts = String(it.id || "").split(":");
          return mapSubjectCard({
            subjectId: parts[1] || "",
            detailPath: parts.slice(2).join(":") || "",
            subjectType: adultType === "series" ? 2 : 1,
            title: it.name,
            description: it.description,
            cover: { url: it.images?.poster || it.images?.thumbnail || "" },
            releaseDate: it.releaseDate || "",
            genre: Array.isArray(it.genres) ? it.genres.join(",") : "",
            imdbRatingValue: it.rating || "",
            countryName: it.country || "",
            corner: it.country || ""
          });
        }).filter(Boolean);
        return res.status(200).json({ items: mapped, hasMore: Boolean(adultRes.nextCursor), page });
      }

      if (key === "fs_movies" || key === "fs_series") {
        const fsCat = await fetchFrenchStreamHomeCatalogs().catch(() => ({ movies: [], series: [] }));
        const pool = key === "fs_series" ? (fsCat.series || []) : (fsCat.movies || []);
        const start = (page - 1) * perPage;
        return res.status(200).json({
          items: pool.slice(start, start + perPage),
          hasMore: start + perPage < pool.length,
          page,
          total: pool.length
        });
      }

      if (key === "animation" || key === "music" || key === "gaming" || key === "audiobooks") {
        const { rawItems, hasMore } = await fetchMoviboxChannelCatalogPage({ channelKey: key, page, perPage });
        const items = sortMoviboxVodItems(rawItems.map(mapSubjectCard).filter(Boolean));
        return res.status(200).json({ items, hasMore, page });
      }

      if (key.startsWith("ranking:")) {
        const rankingId = key.slice("ranking:".length);
        const { rawItems, hasMore, title } = await fetchMoviboxRankingListPage({ rankingId, page, perPage });
        const items = sortMoviboxVodItems(rawItems.map(mapSubjectCard).filter(Boolean));
        return res.status(200).json({ items, hasMore, page, title });
      }

      if (key === "trending") {
        const tRes = await fetch(`${MOVIEBOX_BFF}/subject/trending?page=${page - 1}&perPage=${perPage}`, {
          headers: hdrs,
          signal: AbortSignal.timeout(7000)
        });
        if (!tRes.ok) return res.status(200).json({ items: [], hasMore: false, page });
        const tJson = await tRes.json();
        const rawList = Array.isArray(tJson?.data?.subjectList) ? tJson.data.subjectList : [];
        const items = sortMoviboxVodItems(rawList.map(mapSubjectCard).filter(Boolean));
        const pagerMore = Boolean(tJson?.data?.pager?.hasMore);
        return res.status(200).json({ items, hasMore: (pagerMore || items.length >= 16) && items.length > 0, page });
      }

      if (key === "movies_popular" || key === "series_popular" || key === "recent_movies" || key === "all_movies" || key === "all_series") {
        const isSeries = key.includes("series");
        const { rawItems, hasMore } = await fetchMoviboxSubjectFilterPage({
          channelId: isSeries ? 2 : 1,
          page,
          perPage,
          sort: "Hottest",
          year: key === "recent_movies" ? String(new Date().getFullYear()) : ""
        });
        let items = sortMoviboxVodItems(rawItems.map(mapSubjectCard).filter(Boolean));
        let nextHasMore = hasMore;
        if (items.length === 0) {
          const fullPool = getLocalMovieboxPool({ subjectType: isSeries ? 2 : 1 }).map(mapSubjectCard).filter(Boolean);
          const start = (page - 1) * perPage;
          items = fullPool.slice(start, start + perPage);
          nextHasMore = start + perPage < fullPool.length;
        } else if (!nextHasMore && (key === "all_movies" || key === "all_series")) {
          nextHasMore = true;
        }
        return res.status(200).json({ items, hasMore: nextHasMore, page });
      }

      let rawLocal = getLocalCategoryList(key);
      if (key === "vf" || key === "africa") {
        const extraPool = getLocalMovieboxPool({ frenchOnly: key === "vf", africaOnly: key === "africa" });
        const seenCatIds = new Set(rawLocal.map((x) => String(x?.subjectId || "")));
        const merged = [...rawLocal];
        for (const item of extraPool) {
          if (!seenCatIds.has(String(item.subjectId))) {
            seenCatIds.add(String(item.subjectId));
            merged.push(item);
          }
        }
        rawLocal = merged;
      }
      const fullLocal = sortMoviboxVodItems(rawLocal.map(mapSubjectCard).filter(Boolean));
      const start = (page - 1) * perPage;
      const slice = fullLocal.slice(start, start + perPage);
      return res.status(200).json({
        items: slice,
        hasMore: start + perPage < fullLocal.length,
        page,
        total: fullLocal.length
      });
    }

    if (action === "filter") {
      const channelId = Number(req.query?.channelId || parsedUrl.searchParams.get("channelId") || 1) || 1;
      const page = Math.max(1, Number(req.query?.page || parsedUrl.searchParams.get("page") || 1) || 1);
      const year = (req.query?.year || parsedUrl.searchParams.get("year") || "").trim();
      const sort = (req.query?.sort || parsedUrl.searchParams.get("sort") || "Hottest").trim();
      const token = await getActiveMovieboxToken();

      const body = { page, perPage: 28, channelId, sort };
      if (year) body.year = year;

      const fRes = await fetch(`${MOVIEBOX_BFF}/subject/filter`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Origin": MOVIEBOX_ORIGIN,
          "Referer": MOVIEBOX_REFERER,
          "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
          "User-Agent": CHROME_UA,
          ...(token ? { "Authorization": `Bearer ${token}` } : {})
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(7000)
      });

      if (!fRes.ok) {
        return res.status(200).json({ items: [], hasMore: false, page });
      }
      const fJson = await fRes.json();
      const rawList = Array.isArray(fJson?.data?.items) ? fJson.data.items : [];
      const items = sortMoviboxVodItems(rawList.map(mapSubjectCard).filter(Boolean));
      const hasMore = Boolean(fJson?.data?.pager?.hasMore) && items.length > 0;
      return res.status(200).json({ items, hasMore, page });
    }

    if (action === "drama_j") {
      const page = Math.max(1, Number(req.query?.page || parsedUrl.searchParams.get("page") || 1) || 1);
      const sortRaw = String(req.query?.sort || parsedUrl.searchParams.get("sort") || "Hottest").trim();
      const sort = /^(Hottest|Latest|Rating)$/i.test(sortRaw) ? sortRaw : "Hottest";
      const q = String(req.query?.q || parsedUrl.searchParams.get("q") || "").trim();
      const token = await Promise.race([
        getActiveMovieboxToken().catch(() => ""),
        new Promise((resolve) => setTimeout(() => resolve(""), 450))
      ]);
      const hdrs = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": MOVIEBOX_ORIGIN,
        "Referer": MOVIEBOX_REFERER,
        "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
        "User-Agent": CHROME_UA,
        "x-no-high-risk-restrict": "1",
        "x-request-lang": "fr",
        "x-vip-restrict": "1",
        ...(token ? { "Authorization": `Bearer ${token}` } : {})
      };

      const DRAMA_J_NSFW_RE = /\b(film de sexe|sexe|porn|xxx|hentai|nsfw|uncensored|brazzers|dorcel|playboy|penthouse|hustler|eroti(?:que|c)?)\b/i;
      const merged = new Map();
      const pushCards = (list) => {
        for (const s of list || []) {
          if (!s || !s.subjectId || !s.detailPath || s.hasResource === false) continue;
          if (Number(s.subjectType) !== 7) continue;
          if (DRAMA_J_NSFW_RE.test(`${s.title || ""} ${s.genre || ""} ${s.description || ""}`) || isAdultSubject(s)) continue;
          if (isKidsMode && !isSafeKidSubject(s)) continue;
          const card = mapSubjectCard(s);
          if (card && !merged.has(String(card.subjectId))) {
            merged.set(String(card.subjectId), card);
          }
        }
      };

      const DRAMA_J_RANKING_ID = "1145392094614377872";
      let hasMore = false;
      if (q) {
        const sRes = await fetch(`${MOVIEBOX_BFF}/subject/search`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ keyword: q, page, perPage: 28, subjectType: 7 }),
          signal: AbortSignal.timeout(4500)
        }).catch(() => null);
        if (sRes && sRes.ok) {
          const sJson = await sRes.json().catch(() => null);
          const rawList = Array.isArray(sJson?.data?.items) ? sJson.data.items : [];
          pushCards(rawList);
          hasMore = Boolean(sJson?.data?.pager?.hasMore) && rawList.length > 0;
        }
      } else if (page === 1) {
        const [rl1Res, rl2Res, fRes, hRes] = await Promise.allSettled([
          fetch(`${MOVIEBOX_BFF}/ranking-list/content?id=${DRAMA_J_RANKING_ID}&page=1&perPage=28`, { headers: hdrs, signal: AbortSignal.timeout(4500) }),
          fetch(`${MOVIEBOX_BFF}/ranking-list/content?id=${DRAMA_J_RANKING_ID}&page=2&perPage=28`, { headers: hdrs, signal: AbortSignal.timeout(4500) }),
          fetch(`${MOVIEBOX_BFF}/subject/filter`, {
            method: "POST",
            headers: hdrs,
            body: JSON.stringify({ page: 1, perPage: 28, channelId: 7, sort }),
            signal: AbortSignal.timeout(4500)
          }),
          fetch(`${MOVIEBOX_BFF}/home?host=themoviebox.xyz`, { headers: hdrs, signal: AbortSignal.timeout(4500) })
        ]);
        for (const rlRes of [rl1Res, rl2Res]) {
          if (rlRes?.status === "fulfilled" && rlRes.value.ok) {
            const rlJson = await rlRes.value.json().catch(() => null);
            pushCards(Array.isArray(rlJson?.data?.subjectList) ? rlJson.data.subjectList : []);
            if (rlJson?.data?.pager?.hasMore) hasMore = true;
          }
        }
        if (hRes?.status === "fulfilled" && hRes.value.ok) {
          const hJson = await hRes.value.json().catch(() => null);
          for (const op of hJson?.data?.operatingList || []) {
            if (Array.isArray(op?.subjects) && /short|courte|mini/i.test(String(op.title || ""))) {
              pushCards(op.subjects);
            }
          }
        }
        if (fRes?.status === "fulfilled" && fRes.value.ok) {
          const fJson = await fRes.value.json().catch(() => null);
          const rawList = Array.isArray(fJson?.data?.items) ? fJson.data.items : [];
          pushCards(rawList);
          if (fJson?.data?.pager?.hasMore && rawList.length > 0) hasMore = true;
        }
        pushCards(getLocalCategoryList("short_drama"));
      } else {
        const requests = [
          fetch(`${MOVIEBOX_BFF}/subject/filter`, {
            method: "POST",
            headers: hdrs,
            body: JSON.stringify({ page, perPage: 28, channelId: 7, sort }),
            signal: AbortSignal.timeout(4500)
          })
        ];
        if (page === 2) {
          requests.push(fetch(`${MOVIEBOX_BFF}/ranking-list/content?id=${DRAMA_J_RANKING_ID}&page=3&perPage=28`, { headers: hdrs, signal: AbortSignal.timeout(4500) }));
        }
        const [fRes, rl3Res] = await Promise.allSettled(requests);
        if (rl3Res?.status === "fulfilled" && rl3Res.value.ok) {
          const rlJson = await rl3Res.value.json().catch(() => null);
          pushCards(Array.isArray(rlJson?.data?.subjectList) ? rlJson.data.subjectList : []);
        }
        if (fRes?.status === "fulfilled" && fRes.value.ok) {
          const fJson = await fRes.value.json().catch(() => null);
          const rawList = Array.isArray(fJson?.data?.items) ? fJson.data.items : [];
          pushCards(rawList);
          hasMore = Boolean(fJson?.data?.pager?.hasMore) && rawList.length > 0;
        }
      }

      const items = sortMoviboxVodItems(Array.from(merged.values()));
      res.setHeader("Cache-Control", "public, max-age=120");
      return res.status(200).json({ items, hasMore, page });
    }

    if (action === "search") {
      const q = (req.query?.q || parsedUrl.searchParams.get("q") || "").trim();
      const adultOnly = (req.query?.adult || parsedUrl.searchParams.get("adult") || "").trim() === "1";
      if (!q) return res.status(200).json({ items: [] });
      const [fsSearchCards, liveRaw, localRaw] = await Promise.all([
        adultOnly ? Promise.resolve([]) : searchFrenchStreamDirectCards(q).catch(() => []),
        searchMoviboxCatalog(q).catch(() => []),
        Promise.resolve(searchLocalMovieboxIndex(q, { limit: 140, includeAdult: adultOnly }))
      ]);
      const seenIds = new Set();
      const combined = [];
      for (const c of fsSearchCards) {
        const sid = String(c?.subjectId || "");
        if (!sid || seenIds.has(sid)) continue;
        seenIds.add(sid);
        combined.push(c);
      }
      for (const s of [...liveRaw, ...localRaw]) {
        if (!adultOnly && isAdultSubject(s)) continue;
        const sid = String(s?.subjectId || "");
        if (!sid || seenIds.has(sid)) continue;
        seenIds.add(sid);
        const card = mapSubjectCard(s);
        if (card) combined.push(card);
      }
      if (adultOnly) {
        combined.sort((a, b) => Number(isAdultSubject(b)) - Number(isAdultSubject(a)));
        return res.status(200).json({ items: combined });
      }
      const rankedMovibox = rankCatalogSearchItems(
        combined.filter((c) => !String(c.subjectId || "").startsWith("fs")),
        q
      );
      const fsList = combined.filter((c) => String(c.subjectId || "").startsWith("fs"));
      const mergedOrdered = [];
      let mi = 0;
      let fi = 0;
      while (mi < rankedMovibox.length || fi < fsList.length) {
        for (let k = 0; k < 2 && mi < rankedMovibox.length; k++) mergedOrdered.push(rankedMovibox[mi++]);
        if (fi < fsList.length) mergedOrdered.push(fsList[fi++]);
      }
      return res.status(200).json({ items: mergedOrdered });
    }

    if (action === "detail") {
      const detailPath = (req.query?.detailPath || parsedUrl.searchParams.get("detailPath") || "").trim();
      const subjectId = (req.query?.subjectId || parsedUrl.searchParams.get("subjectId") || "").trim();
      if (!detailPath) return res.status(400).json({ error: "detailPath requis" });

      if (
        subjectId.startsWith("fs:") ||
        subjectId.startsWith("fsser:") ||
        detailPath.startsWith("frenchstream:") ||
        detailPath.startsWith("frenchstream-ser:")
      ) {
        const isFsSeries = subjectId.startsWith("fsser:") || detailPath.startsWith("frenchstream-ser:");
        const fsRaw = subjectId.startsWith("fs:")
          ? subjectId.slice(3)
          : subjectId.startsWith("fsser:")
            ? subjectId.slice(6)
            : detailPath.replace(/^frenchstream(?:-ser)?:/i, "");
        const [fsNewsId] = fsRaw.split(":");
        const fsDetail = await fetchFrenchStreamItemDetail(fsNewsId, isFsSeries);
        if (!fsDetail) return res.status(404).json({ error: "Contenu French-Stream introuvable" });
        const rawTitle = fsDetail.subject?.title || "";
        if (rawTitle && !/^Titre VF #/i.test(rawTitle)) {
          try {
            const mbSubj = await Promise.race([
              findMoviboxSubject({
                titles: [rawTitle],
                year: String(fsDetail.subject?.releaseDate || "").slice(0, 4),
                isSeries: isFsSeries
              }),
              new Promise((resolve) => setTimeout(() => resolve(null), 3200))
            ]);
            if (mbSubj?.subjectId && mbSubj?.detailPath) {
              const mbDet = await Promise.race([
                fetchMoviboxDetail(mbSubj.detailPath, mbSubj.subjectId).catch(() => null),
                new Promise((resolve) => setTimeout(() => resolve(null), 2200))
              ]);
              const mbDubs = [
                ...(Array.isArray(mbDet?.subject?.dubs) ? mbDet.subject.dubs : []),
                {
                  subjectId: mbSubj.subjectId,
                  detailPath: mbSubj.detailPath,
                  lanName: /version fran[cç]aise|\bvf\b/i.test(mbSubj.title || "")
                    ? "🇫🇷 Français (Serveur Principal)"
                    : "🌐 Serveur Principal (VO / Multi)",
                  lanCode: /version fran[cç]aise|\bvf\b/i.test(mbSubj.title || "") ? "fr" : "en",
                  original: true,
                  type: 0
                }
              ];
              fsDetail.dubs = Array.isArray(fsDetail.dubs) ? fsDetail.dubs : [];
              for (const d of mbDubs) {
                if (d?.subjectId && d?.detailPath && !fsDetail.dubs.some((x) => String(x.subjectId) === String(d.subjectId))) {
                  fsDetail.dubs.push(d);
                }
              }
              if (isFsSeries && Array.isArray(mbDet?.resource?.seasons) && mbDet.resource.seasons.length > (fsDetail.seasons?.length || 0)) {
                fsDetail.seasons = mbDet.resource.seasons
                  .filter((se) => Number(se.se) > 0 && Number(se.maxEp) > 0)
                  .map((se) => ({ se: Number(se.se), maxEp: Number(se.maxEp) }));
              }
            }
          } catch {}
        }
        return res.status(200).json(fsDetail);
      }

      const detail = await fetchMoviboxDetail(detailPath, subjectId);
      if (!detail?.subject) {
        return res.status(404).json({ error: "Contenu vidéo introuvable" });
      }

      const s = detail.subject;
      const isSeriesItem = Number(s.subjectType) === 2 || Number(s.subjectType) === 7;
      const rawSeasons = Array.isArray(detail.resource?.seasons) ? detail.resource.seasons : [];
      const seasons = isSeriesItem
        ? await resolveSeriesSeasonsFallback(s, rawSeasons, "series")
        : rawSeasons
            .filter((se) => Number(se.se) > 0 && Number(se.maxEp) > 0)
            .map((se) => ({ se: Number(se.se), maxEp: Number(se.maxEp) }));

      const rawDubs = [
        ...(Array.isArray(s.dubs) ? s.dubs : []),
        ...(Array.isArray(detail.resource?.dubs) ? detail.resource.dubs : []),
        ...(Array.isArray(detail.dubs) ? detail.dubs : [])
      ];
      const dubMap = new Map();
      for (const d of rawDubs) {
        if (!d || !d.subjectId || !d.detailPath) continue;
        const key = String(d.subjectId);
        if (!dubMap.has(key)) {
          dubMap.set(key, {
            subjectId: d.subjectId,
            detailPath: d.detailPath,
            lanName: d.lanName || d.lanCode || "Audio",
            lanCode: d.lanCode || "",
            original: Boolean(d.original),
            type: Number(d.type) || 0
          });
        }
      }
      if (dubMap.size > 0 && s.subjectId && s.detailPath && !dubMap.has(String(s.subjectId))) {
        const isFr = /fr|vf|version française/i.test(`${s.title || ""} ${s.corner || ""}`);
        const curEntry = {
          subjectId: s.subjectId,
          detailPath: s.detailPath,
          lanName: isFr ? "Français (Actuel)" : (s.countryName || "Audio Original"),
          lanCode: isFr ? "fr" : "en",
          original: !isFr,
          type: 0
        };
        const ordered = [curEntry, ...Array.from(dubMap.values())];
        dubMap.clear();
        ordered.forEach((d) => dubMap.set(String(d.subjectId), d));
      }
      const dubs = Array.from(dubMap.values());
      if (dubs.length > 0 || seasons.length > 0) {
        archiveMoviboxMetadata(s, seasons, dubs).catch(() => {});
      }

      const isSerItem = Number(s.subjectType || 1) === 2 || Number(s.subjectType || 1) === 7 || seasons.length > 0;
      if (!isAdultSubject(s)) {
        try {
          const origRef = dubs.find((d) => d?.original && d?.detailPath);
          const candidateTitles = [
            s.title,
            s.name,
            slugToTitleFallback(s.detailPath),
            origRef ? slugToTitleFallback(origRef.detailPath) : ""
          ].filter(Boolean);
          const fsDubs = await Promise.race([
            findFrenchStreamDubs({
              titles: candidateTitles,
              year: String(s.releaseDate || "").slice(0, 4),
              isSeries: isSerItem,
              season: 1
            }),
            new Promise((resolve) => setTimeout(() => resolve([]), 4500))
          ]);
          if (Array.isArray(fsDubs) && fsDubs.length > 0) {
            if (dubs.length === 0 && s.subjectId && s.detailPath) {
              dubs.push({
                subjectId: s.subjectId,
                detailPath: s.detailPath,
                lanName: s.countryName ? `Audio Original (${s.countryName})` : "Audio Original (VO)",
                lanCode: "en",
                original: true,
                type: 0
              });
            }
            for (const fsd of fsDubs) {
              if (!dubs.some((d) => String(d.subjectId) === String(fsd.subjectId))) {
                dubs.push(fsd);
              }
            }
          }
        } catch {}
      }

      const recs = await fetchMoviboxRecommendations(s.subjectId, s);
      const similar = sortMoviboxVodItems((recs.similar || []).map(mapSubjectCard).filter(Boolean));
      const recommended = sortMoviboxVodItems((recs.recommended || []).map(mapSubjectCard).filter(Boolean));
      const dubOrderScore = (d) => {
        const code = String(d?.lanCode || "").toLowerCase();
        if (code === "fr") return 0;
        if (d?.original) return 1;
        if (Number(d?.type) === 0) return 2;
        return 3;
      };
      dubs.sort((a, b) => dubOrderScore(a) - dubOrderScore(b));

      return res.status(200).json({
        subject: {
          ...mapSubjectCard(s),
          duration: s.duration || 0,
          countryName: s.countryName || "",
          trailer: s.trailer?.videoAddress?.url || "",
          cast: Array.isArray(s.staffList)
            ? s.staffList.filter((c) => c && c.name).slice(0, 12).map((c) => ({
                name: c.name,
                role: c.character || c.role || "",
                avatar: c.avatarUrl || ""
              }))
            : []
        },
        seasons,
        dubs,
        similar,
        recommended
      });
    }

    if (action === "play") {
      const subjectId = (req.query?.subjectId || parsedUrl.searchParams.get("subjectId") || "").trim();
      const detailPath = (req.query?.detailPath || parsedUrl.searchParams.get("detailPath") || "").trim();
      const origSubjectId = (req.query?.origSubjectId || parsedUrl.searchParams.get("origSubjectId") || "").trim();
      const origDetailPath = (req.query?.origDetailPath || parsedUrl.searchParams.get("origDetailPath") || "").trim();
      const se = Number(req.query?.se ?? parsedUrl.searchParams.get("se") ?? 0) || 0;
      const ep = Number(req.query?.ep ?? parsedUrl.searchParams.get("ep") ?? 0) || 0;
      const bypassCache = (req.query?.nocache || parsedUrl.searchParams.get("nocache") || "").trim() === "1";
      res.setHeader("Cache-Control", "no-store");

      if (!subjectId || !detailPath) {
        return res.status(400).json({ error: "subjectId et detailPath requis" });
      }

      if (
        subjectId.startsWith("fs:") ||
        subjectId.startsWith("fsser:") ||
        detailPath.startsWith("frenchstream:") ||
        detailPath.startsWith("frenchstream-ser:")
      ) {
        const isFsSeries = subjectId.startsWith("fsser:") || detailPath.startsWith("frenchstream-ser:");
        const fsRaw = subjectId.startsWith("fs:")
          ? subjectId.slice(3)
          : subjectId.startsWith("fsser:")
            ? subjectId.slice(6)
            : detailPath.replace(/^frenchstream(?:-ser)?:/i, "");
        const [fsNewsId, fsVersion = isFsSeries ? "vf" : "vff"] = fsRaw.split(":");
        const epArg = isFsSeries ? Math.max(1, ep || 1) : 0;
        const reqTitleHintFs = (req.query?.title || parsedUrl.searchParams.get("title") || "").trim();
        const [fsSources, origSources] = await Promise.all([
          resolveFrenchStreamPlaySources(fsNewsId, fsVersion, epArg),
          origSubjectId && origDetailPath
            ? fetchMoviboxPlaySources({ subjectId: origSubjectId, detailPath: origDetailPath }, { season: se, episode: ep }).catch(() => [])
            : Promise.resolve([])
        ]);
        const streams = fsSources.map((src) => ({
          quality: src.quality,
          url: src.url,
          label: src.name
        }));
        let captionPool = origSources;
        if (streams.length === 0) {
          const fsMetaFallback = reqTitleHintFs
            ? null
            : await fetchFrenchStreamItemDetail(fsNewsId, isFsSeries).catch(() => null);
          const candidateTitle = reqTitleHintFs || (fsMetaFallback?.subject?.title && !/^Titre VF #/i.test(fsMetaFallback.subject.title) ? fsMetaFallback.subject.title : "");
          if (candidateTitle) {
            const seLookup = isFsSeries ? Math.max(1, se || 1) : 0;
            const epLookup = isFsSeries ? Math.max(1, ep || 1) : 0;
            const [mbSubj, altSources] = await Promise.all([
              findMoviboxSubject({
                titles: [candidateTitle],
                year: String(fsMetaFallback?.subject?.releaseDate || "").slice(0, 4),
                isSeries: isFsSeries
              }).catch(() => null),
              findAlternativeVodPlaySources({
                titles: [candidateTitle],
                year: String(fsMetaFallback?.subject?.releaseDate || "").slice(0, 4),
                isSeries: isFsSeries,
                season: Math.max(1, seLookup || 1),
                episode: Math.max(1, epLookup || 1),
                adultAllowed: false,
                timeoutMs: 7000
              }).catch(() => [])
            ]);
            let mbFallbackSources = [];
            if (mbSubj?.subjectId && mbSubj?.detailPath) {
              mbFallbackSources = await fetchMoviboxAllDubSources(mbSubj, { season: seLookup, episode: epLookup }).catch(() => []);
              if (mbFallbackSources.length === 0 && !isFsSeries) {
                mbFallbackSources = await fetchMoviboxAllDubSources(mbSubj, { season: 0, episode: 1 }).catch(() => []);
              }
            }
            const seenFsFb = new Set();
            for (const src of [...altSources, ...mbFallbackSources, ...origSources]) {
              if (!src?.url || seenFsFb.has(src.url)) continue;
              seenFsFb.add(src.url);
              streams.push({
                quality: src.quality || "HD",
                url: src.url,
                label: src.name || src.label || "Serveur Secours"
              });
            }
            captionPool = [...mbFallbackSources, ...origSources];
          } else {
            for (const src of origSources) {
              if (!src?.url) continue;
              streams.push({ quality: src.quality || "HD", url: src.url, label: src.name || src.label });
            }
          }
        }
        const captions = normalizeCaptionsList(captionPool);
        return res.status(200).json({ streams, captions });
      }

      const reqTitleHint = (req.query?.title || parsedUrl.searchParams.get("title") || "").trim();
      const cachedSubj =
        getCachedMoviboxSubject(subjectId, detailPath) ||
        getCachedMoviboxSubject(origSubjectId, origDetailPath);
      const fallbackTitles = [
        reqTitleHint,
        cachedSubj?.title,
        cachedSubj?.name,
        slugToTitleFallback(detailPath),
        origDetailPath ? slugToTitleFallback(origDetailPath) : ""
      ].filter(Boolean);
      const isSeriesPlay = se > 0 || ep > 0 || Number(cachedSubj?.subjectType || 1) === 2 || Number(cachedSubj?.subjectType || 1) === 7;
      const adultBlocked = isAdultSubject(cachedSubj) || /adult|\bxxx\b|\b18\+/i.test(`${reqTitleHint} ${detailPath}`);

      let effSe = se;
      let effEp = ep;
      const altPromise =
        !adultBlocked && fallbackTitles.length > 0
          ? findAlternativeVodPlaySources({
              titles: fallbackTitles,
              year: String(cachedSubj?.releaseDate || "").slice(0, 4),
              isSeries: isSeriesPlay,
              season: Math.max(1, se || 1),
              episode: Math.max(1, ep || 1),
              adultAllowed: false,
              timeoutMs: 12000
            }).catch(() => [])
          : Promise.resolve([]);

      let [sources, origSources, altSources] = await Promise.all([
        fetchMoviboxPlaySources({ subjectId, detailPath }, { season: se, episode: ep, bypassCache }),
        origSubjectId && origDetailPath && origSubjectId !== subjectId
          ? fetchMoviboxPlaySources({ subjectId: origSubjectId, detailPath: origDetailPath }, { season: se, episode: ep, bypassCache }).catch(() => [])
          : Promise.resolve([]),
        altPromise
      ]);
      if (sources.length === 0 && se === 0 && ep === 0) {
        const [s01, o01, s11, o11] = await Promise.all([
          fetchMoviboxPlaySources({ subjectId, detailPath }, { season: 0, episode: 1, bypassCache }),
          origSubjectId && origDetailPath && origSubjectId !== subjectId
            ? fetchMoviboxPlaySources({ subjectId: origSubjectId, detailPath: origDetailPath }, { season: 0, episode: 1, bypassCache }).catch(() => [])
            : Promise.resolve([]),
          fetchMoviboxPlaySources({ subjectId, detailPath }, { season: 1, episode: 1, bypassCache }),
          origSubjectId && origDetailPath && origSubjectId !== subjectId
            ? fetchMoviboxPlaySources({ subjectId: origSubjectId, detailPath: origDetailPath }, { season: 1, episode: 1, bypassCache }).catch(() => [])
            : Promise.resolve([])
        ]);
        if (s01.length > 0) {
          effSe = 0;
          effEp = 1;
          sources = s01;
          origSources = o01;
        } else if (s11.length > 0) {
          effSe = 1;
          effEp = 1;
          sources = s11;
          origSources = o11;
        }
      } else if (sources.length === 0 && se === 1 && ep === 1) {
        const [s00, o00, s01, o01] = await Promise.all([
          fetchMoviboxPlaySources({ subjectId, detailPath }, { season: 0, episode: 0, bypassCache }),
          origSubjectId && origDetailPath && origSubjectId !== subjectId
            ? fetchMoviboxPlaySources({ subjectId: origSubjectId, detailPath: origDetailPath }, { season: 0, episode: 0, bypassCache }).catch(() => [])
            : Promise.resolve([]),
          fetchMoviboxPlaySources({ subjectId, detailPath }, { season: 0, episode: 1, bypassCache }),
          origSubjectId && origDetailPath && origSubjectId !== subjectId
            ? fetchMoviboxPlaySources({ subjectId: origSubjectId, detailPath: origDetailPath }, { season: 0, episode: 1, bypassCache }).catch(() => [])
            : Promise.resolve([])
        ]);
        if (s00.length > 0) {
          effSe = 0;
          effEp = 0;
          sources = s00;
          origSources = o00;
        } else if (s01.length > 0) {
          effSe = 0;
          effEp = 1;
          sources = s01;
          origSources = o01;
        }
      }

      const captionSources = [...sources, ...origSources];
      const currentCaptions = normalizeCaptionsList(captionSources);
      let resolvedDetailSubj = null;
      if ((!origSubjectId || currentCaptions.length === 0 || (!altSources.length && !adultBlocked)) && !subjectId.startsWith("fs:") && sources.length > 0) {
        try {
          const det = await Promise.race([
            fetchMoviboxDetail(detailPath, subjectId),
            new Promise((r) => setTimeout(() => r(null), 2500))
          ]);
          resolvedDetailSubj = det?.subject || null;
          const dubList = Array.isArray(det?.subject?.dubs) ? det.subject.dubs : [];
          const siblingCandidates = dubList
            .filter((d) => d?.subjectId && d?.detailPath && String(d.subjectId) !== String(subjectId) && String(d.subjectId) !== String(origSubjectId))
            .sort((a, b) => Number(Boolean(b.original)) - Number(Boolean(a.original)))
            .slice(0, 1);
          if (siblingCandidates.length > 0 && (!origSubjectId || currentCaptions.length === 0)) {
            const sibSources = await Promise.race([
              Promise.all(
                siblingCandidates.map((d) =>
                  fetchMoviboxPlaySources({ subjectId: d.subjectId, detailPath: d.detailPath }, { season: effSe, episode: effEp }).catch(() => [])
                )
              ),
              new Promise((r) => setTimeout(() => r([]), 3500))
            ]);
            for (const list of sibSources) captionSources.push(...list);
          }
        } catch {}
      }

      if (!altSources.length && resolvedDetailSubj && !isAdultSubject(resolvedDetailSubj)) {
        const extraTitles = [
          resolvedDetailSubj.title,
          resolvedDetailSubj.name,
          ...fallbackTitles
        ].filter(Boolean);
        altSources = await findAlternativeVodPlaySources({
          titles: extraTitles,
          year: String(resolvedDetailSubj.releaseDate || "").slice(0, 4),
          isSeries: isSeriesPlay || Number(resolvedDetailSubj.subjectType || 1) === 2,
          season: Math.max(1, effSe || 1),
          episode: Math.max(1, effEp || 1),
          adultAllowed: false,
          timeoutMs: 11000
        }).catch(() => []);
      }

      const seenPlayUrls = new Set();
      const orderedFinal = [];
      const pushPlaySrc = (src) => {
        if (!src || !src.url || seenPlayUrls.has(src.url)) return;
        seenPlayUrls.add(src.url);
        orderedFinal.push({
          quality: src.quality,
          url: src.url,
          label: src.name || src.label
        });
      };

      const onlyBlockedMovibox = sources.length === 0 || sources.every((s) => isMoviboxCdnBlockedUrl(s.url));
      if (onlyBlockedMovibox && altSources.length > 0) {
        altSources.forEach(pushPlaySrc);
        sources.forEach(pushPlaySrc);
      } else {
        sources.forEach(pushPlaySrc);
        altSources.forEach(pushPlaySrc);
      }
      const streams = orderedFinal;

      const captions = normalizeCaptionsList(captionSources);

      return res.status(200).json({ streams, captions });
    }

    if (action === "subtitle") {
      const srtUrl = (req.query?.url || parsedUrl.searchParams.get("url") || "").trim();
      if (!/^https?:\/\//i.test(srtUrl)) {
        return res.status(400).json({ error: "URL sous-titre invalide" });
      }
      const subRes = await fetch(srtUrl, {
        headers: {
          "User-Agent": CHROME_UA,
          "Origin": MOVIEBOX_ORIGIN,
          "Referer": MOVIEBOX_REFERER
        },
        signal: AbortSignal.timeout(6000)
      });
      if (!subRes.ok) {
        return res.status(502).json({ error: "Impossible de charger le sous-titre" });
      }
      const srtText = await subRes.text();
      res.setHeader("Content-Type", "text/vtt; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=3600");
      return res.status(200).send(srtToVtt(srtText));
    }

    return res.status(400).json({ error: "Action inconnue" });
  } catch (err) {
    console.error("MoviBox API error:", err);
    return res.status(500).json({ error: String(err.message || err) });
  }
}
