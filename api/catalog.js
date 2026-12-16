import fs from "fs";
import path from "path";
import { fetchEasyplayLiveCatalog } from "./easyplay.js";
import { buildWeeklyEpgGuidePayload, enrichLiveItemsWithRealEpg, getCombinedRealEpgMap, matchChannelsViaRealEpg } from "./_epg.js";
import {
  KEY_CHANNEL_HEALTH,
  KEY_DISABLED_CHANNELS,
  fetchCustomIptvSeasonEpisodes,
  fetchCustomIptvSeriesDetail,
  fetchCustomIptvVodDetail,
  getActiveCustomIptvCatalogItems,
  getPlatformIptvTotals,
  isIptvSourceActive,
  listIptvSourcesRaw,
  parseCustomIptvMediaId,
  queryActiveCustomIptvVodCatalog
} from "./_iptv_sources.js";
import { fetchMobikoraFixtures, findMobikoraMatchForEvent } from "./_mobikora.js";
import { fetchKoraArenaFixtures, findKoraArenaMatchForEvent } from "./_koraarena.js";
import { fetchKoorallcFixtures, fetchKoorallcServerSlots, findKoorallcMatchForEvent } from "./_koorallc.js";
import { buildTrendingRadar } from "./_trending_radar.js";
import { archiveMoviboxMetadata, buildAdultLiveChannelsCatalog, fetchMoviboxAdultCatalogPage, fetchMoviboxCatalog, fetchMoviboxDetail, fetchMoviboxRecommendations, fetchMoviboxSubjectFilterPage, getCachedMoviboxSubject, getLocalMovieboxPool, isAdultSubject, loadLocalMovieboxIndex, mapMoviboxSubjectToVumaItem, rankCatalogSearchItems, resolveSeriesSeasonsFallback, searchLocalMovieboxIndex, searchMoviboxCatalog } from "./_movibox.js";
import { fetchFrenchStreamItemDetail } from "./_frenchstream.js";
import { KEY_BET_TICKETS, KEY_WALLETS, creditWalletCoinsIdempotent, storeGet, storeSet } from "./_store.js";
import { buildCorsHeaders, checkRateLimitAsync, sanitizeErrorForClient, verifyHmacToken } from "./_security.js";
import { evaluateBehavioralRisk } from "./_antibot_fraud.js";
import {
  applyCategoryRulesToItems,
  assignDeterministicChannelNumbers,
  getCategoriesConfig,
  getLineupConfig,
  getProvidersConfigMap,
  getStreamQuarantineState,
  normalizeDuplicateChannelName
} from "./_providers.js";

const CATALOG_RESPONSE_CACHE = new Map();
const CATALOG_RESPONSE_INFLIGHT = new Map();
const CATALOG_RESPONSE_TTL_MS = 90_000;
const MAX_CATALOG_CACHE = 40;
let VUMA_LIVE_MEM_CACHE = { ts: 0, items: [] };

export function clearCatalogResponseCache() {
  CATALOG_RESPONSE_CACHE.clear();
  CATALOG_RESPONSE_INFLIGHT.clear();
  VUMA_LIVE_MEM_CACHE = { ts: 0, items: [] };
}

export async function fetchVumaLiveCatalog(countryFilter = "") {
  const now = Date.now();
  if (VUMA_LIVE_MEM_CACHE.items.length > 0 && now - VUMA_LIVE_MEM_CACHE.ts < 5 * 60_000 && !countryFilter) {
    return VUMA_LIVE_MEM_CACHE.items;
  }
  try {
    const qs = countryFilter ? `?filter.country=${encodeURIComponent(countryFilter)}` : "?filter.country=France";
    const urls = countryFilter
      ? [`https://vavoo.top/live/catalog/live/channels.json${qs}`]
      : [
          "https://vavoo.top/live/catalog/live/channels.json?filter.country=France",
          "https://vavoo.top/live/catalog/live/channels.json?filter.country=United+Kingdom",
          "https://vavoo.top/live/catalog/live/channels.json?filter.country=United+States"
        ];
    const settled = await Promise.allSettled(
      urls.map((u) => fetch(u, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(4500) }).then((r) => (r.ok ? r.json() : null)))
    );
    const seen = new Set();
    const out = [];
    for (const s of settled) {
      if (s.status !== "fulfilled" || !Array.isArray(s.value?.items)) continue;
      for (const ch of s.value.items) {
        if (!ch || !ch.id || !ch.name || seen.has(ch.id)) continue;
        seen.add(ch.id);
        out.push({
          ...ch,
          type: "live",
          group: ch.group || ch.country || "Vuma Live",
          category: ch.category || ch.country || "Vuma Live",
          providerName: "Vuma Live"
        });
      }
    }
    if (!countryFilter && out.length > 0) {
      VUMA_LIVE_MEM_CACHE = { ts: now, items: out };
    }
    return out;
  } catch {
    return VUMA_LIVE_MEM_CACHE.items || [];
  }
}

async function enrichLiveItemsBounded(items) {
  try {
    return await Promise.race([
      enrichLiveItemsWithRealEpg(items),
      new Promise((resolve) => setTimeout(() => resolve(items), 1600))
    ]);
  } catch {
    return items;
  }
}

async function fetchEasyplaySportChannels() {
  try {
    const items = await fetchEasyplayLiveCatalog("sports");
    return items.map((c) => ({
      ...c,
      src: "easyplay_sports",
      logo: c.images?.logo || "/logo.webp"
    }));
  } catch {
    return [];
  }
}

export default async function handler(req, res) {
  const cors = buildCorsHeaders(req, "GET, OPTIONS, HEAD");
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    const rawReqUrl = String(req.url || "");
    const isEpisodeListReq = rawReqUrl.includes("movibox_se__") || rawReqUrl.includes("fs_se__");
    const rl = await checkRateLimitAsync(req, "catalog_api", 240, 60_000);
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Limite de débit atteinte. Réessayez dans quelques secondes.", items: [] });
    }
    if (!isEpisodeListReq) {
      const risk = await evaluateBehavioralRisk(req, { surface: "catalog_scrape", isMutation: false });
      if (risk.level >= 4) {
        res.setHeader("Retry-After", String(risk.retryAfterSec || 60));
        return res.status(429).json({ error: "Activité automatisée excessive détectée. Accès temporairement limité.", items: [] });
      }
    }

    const q = req.query || {};
    const parsedUrl = new URL(req.url || "/", "https://kibangoutv.online");
    const sp = parsedUrl.searchParams;
    const providersCfg = await getProvidersConfigMap();

    if (q.providers_status === "1" || sp.get("providers_status") === "1") {
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({
        ok: true,
        providers: Object.fromEntries(Object.entries(providersCfg).map(([k, v]) => [k, v?.enabled !== false]))
      });
    }

    const reqManifest = q.manifest || sp.get("manifest") || "";
    if (reqManifest) {
      const mPath = path.join(process.cwd(), reqManifest, "mhub-addon.json");
      let baseManifest = {};
      try {
        if (fs.existsSync(mPath)) baseManifest = JSON.parse(fs.readFileSync(mPath, "utf8"));
      } catch {}
      const iptvAllSources = await listIptvSourcesRaw().catch(() => []);
      const activeIptv = iptvAllSources.filter((s) => isIptvSourceActive(s));

      if (reqManifest === "adult-addon") {
        if (providersCfg.adult_addon?.enabled === false) {
          baseManifest.catalogs = [];
          baseManifest.dashboard = [];
        } else {
          // Exclure Live +18 des onglets généraux Chaînes (reste accessible via Espace Adulte +18)
          baseManifest.catalogs = (baseManifest.catalogs || []).filter((c) => c && c.type !== "live");
        }
      } else if (reqManifest === "french-addon") {
        if (providersCfg.movibox?.enabled === false && !activeIptv.some((s) => s.includeVod !== false || s.includeSeries !== false)) {
          baseManifest.catalogs = [];
          baseManifest.dashboard = [];
        }
      } else if (reqManifest === "kibangou-addon") {
        const vumaOn = providersCfg.vuma_vavoo?.enabled !== false;
        const localOn = providersCfg.local_bouquets?.enabled !== false;
        const easyOn = providersCfg.easyplay?.enabled !== false;
        const moviboxOn = providersCfg.movibox?.enabled !== false;
        const origCats = Array.isArray(baseManifest.catalogs) ? baseManifest.catalogs : [];
        const liveCats = [];
        const liveCategoryFilter = {
          id: "category",
          name: "Catégorie",
          values: [
            { id: "all", name: "Toutes les catégories" },
            { id: "Sport", name: "Sport (beIN, Canal+ Sport, DAZN)" },
            { id: "Cinéma & Séries", "name": "Cinéma & Séries" },
            { id: "Informations", name: "Informations & Actualités" },
            { id: "Divertissement", name: "Divertissement & Généraliste" },
            { id: "Découverte & Documentaires", name: "Documentaires & Découverte" },
            { id: "Jeunesse & Éducation", name: "Jeunesse & Éducation" },
            { id: "Musique", name: "Musique" },
            { id: "Religions", name: "Religions" },
            { id: "Afrique", name: "Afrique & Congo" },
            { id: "France", name: "France" },
            { id: "CANAL+", name: "Bouquet Canal+" },
            { id: "UK", name: "Royaume-Uni (UK)" },
            { id: "US", name: "États-Unis (USA)" },
            { id: "ES", name: "Espagne" },
            { id: "IT", name: "Italie" },
            { id: "DE", name: "Allemagne" },
            { id: "AR", name: "Monde Arabe" }
          ]
        };

        if (vumaOn || localOn || easyOn || activeIptv.length > 0) {
          liveCats.push({
            id: "all_channels",
            name: "Tout",
            type: "live",
            options: { shape: "landscape", displayName: true },
            features: {
              search: true,
              sort: [{ id: "name", name: "A-Z" }],
              filter: [liveCategoryFilter]
            }
          });
        }
        if (vumaOn) {
          liveCats.push({
            id: "vuma_live",
            name: "Live TV",
            type: "live",
            options: { shape: "landscape", displayName: true },
            features: { search: true, filter: [liveCategoryFilter] }
          });
        }
        if (localOn) {
          for (const cid of ["canal_congo", "local_channels", "bein"]) {
            const found = origCats.find((c) => c && c.id === cid);
            if (found) liveCats.push(found);
          }
        }
        if (easyOn) {
          liveCats.push({
            id: "easyplay_live",
            name: "EasyPlay Live",
            type: "live",
            options: { shape: "landscape", displayName: true },
            features: { search: true, filter: [liveCategoryFilter] }
          });
        }
        for (const src of activeIptv) {
          liveCats.push({
            id: `iptv_src_${src.id}`,
            name: src.name || "IPTV",
            type: "live",
            options: { shape: "landscape", displayName: true },
            features: {
              search: true,
              sort: [{ id: "name", name: "A-Z" }],
              filter: [liveCategoryFilter]
            }
          });
        }

        const vodCats = [];
        if (moviboxOn || activeIptv.some((s) => s.includeVod !== false)) {
          const mvCat = origCats.find((c) => c && c.id === "movie");
          if (mvCat) vodCats.push(mvCat);
        }
        if (activeIptv.some((s) => s.includeVod !== false)) {
          const ivCat = origCats.find((c) => c && c.id === "iptv_vod");
          if (ivCat) vodCats.push({ ...ivCat, name: String(ivCat.name || "Catalogue Films IPTV").replace(/^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\s]+/gu, "") });
        }
        if (moviboxOn || activeIptv.some((s) => s.includeSeries !== false)) {
          const srCat = origCats.find((c) => c && c.id === "series");
          if (srCat) vodCats.push(srCat);
        }
        if (activeIptv.some((s) => s.includeSeries !== false)) {
          const isCat = origCats.find((c) => c && c.id === "iptv_series");
          if (isCat) vodCats.push({ ...isCat, name: String(isCat.name || "Catalogue Séries IPTV").replace(/^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\s]+/gu, "") });
        }

        baseManifest.catalogs = [...liveCats, ...vodCats];
        baseManifest.dashboard = baseManifest.catalogs
          .filter((c) => c.id !== "all_channels" && c.id !== "vuma_live")
          .slice(0, 8)
          .map((c) => ({ name: c.name, catalog: c.id }));
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json(baseManifest);
    }

    if ((req.url || "").includes("/adult-addon/") && providersCfg.adult_addon?.enabled === false) {
      return res.status(200).json({ items: [] });
    }

    // Support des routes /item/
    if (q.mode === "item" || sp.get("mode") === "item" || parsedUrl.pathname.includes("/item/")) {
      let rawPath = req.url || "";
      let subPath = "";
      if (rawPath.includes("/kibangou-addon/item/")) subPath = rawPath.split("/kibangou-addon/item/")[1];
      else if (rawPath.includes("/french-addon/item/")) subPath = rawPath.split("/french-addon/item/")[1];
      else if (rawPath.includes("/adult-addon/item/")) subPath = rawPath.split("/adult-addon/item/")[1];
      else if (rawPath.includes("/item/")) subPath = rawPath.split("/item/")[1];
      else subPath = rawPath.replace(/^\/+/, "");

      subPath = decodeURIComponent(subPath);
      const cleanSub = subPath.split("?")[0].replace(/\.json$/i, "");

      if (cleanSub.startsWith("live/")) {
        const channelId = cleanSub.replace(/^live\//, "");
        for (const addonDir of ["kibangou-addon", "french-addon", "adult-addon"]) {
          const localFile = path.join(process.cwd(), addonDir, "item", "live", `${channelId}.json`);
          if (fs.existsSync(localFile)) {
            const content = fs.readFileSync(localFile, "utf-8");
            try {
              return res.status(200).json(JSON.parse(content));
            } catch {
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              return res.status(200).send(content);
            }
          }
        }
      }

      let reqType = "video";
      let reqId = cleanSub;
      if (cleanSub.includes("/")) {
        const parts = cleanSub.split("/");
        reqType = parts[0];
        reqId = parts.slice(1).join("/");
      }

      const iptvMedia = parseCustomIptvMediaId(reqId);
      if (iptvMedia) {
        if (iptvMedia.isAdult && (providersCfg.adult_addon?.enabled === false || q.kids === "1" || sp.get("kids") === "1")) {
          return res.status(403).json({ error: "Catalogue +18 désactivé ou non autorisé." });
        }
        const itemObj = iptvMedia.kind === "series"
          ? await fetchCustomIptvSeriesDetail(reqId)
          : await fetchCustomIptvVodDetail(reqId);
        if (!itemObj) {
          return res.status(404).json({ error: "Contenu IPTV introuvable." });
        }
        return res.status(200).json(itemObj);
      }

      reqId = reqId.replace(/^movibox:(?=fs(?:ser)?:)/i, "");

      if (reqId.startsWith("fs:") || reqId.startsWith("fsser:")) {
        const segs = reqId.split(":");
        const isFsSeries = segs[0] === "fsser" || reqType === "series";
        const newsId = segs[1] || "";
        const verTag = segs[2] || (isFsSeries ? "vf" : "vff");
        if (!newsId) {
          return res.status(400).json({ error: "Identifiant vidéo invalide." });
        }
        const fsDetail = await fetchFrenchStreamItemDetail(newsId, isFsSeries);
        if (!fsDetail?.subject) {
          return res.status(404).json({ error: "Contenu vidéo introuvable." });
        }
        const subj = fsDetail.subject;
        const poster = (typeof subj.cover === "string" ? subj.cover : subj.cover?.url) || subj.images?.poster || "";
        const backdrop = subj.backdrop || subj.images?.backdrops?.[0] || poster;
        const itemObj = {
          id: reqId,
          type: isFsSeries ? "series" : "video",
          name: subj.title || subj.name || `Titre #${newsId}`,
          description: subj.description || "",
          releaseDate: subj.releaseDate || "",
          ratings: { imdb: String(subj.rating || "8.2") },
          images: { poster, backdrops: backdrop ? [backdrop] : [] },
          dubs: Array.isArray(fsDetail.dubs) ? fsDetail.dubs : []
        };
        if (isFsSeries || (Array.isArray(fsDetail.seasons) && fsDetail.seasons.length > 0)) {
          const seasons = fsDetail.seasons?.length ? fsDetail.seasons : [{ se: 1, maxEp: 1 }];
          itemObj.catalogs = seasons.map((s) => {
            const seNum = Number(s.se || 1);
            const maxEp = Math.max(1, Number(s.maxEp || 1));
            return {
              id: `fs_se__${newsId}__${seNum}__${verTag}`,
              name: `Saison ${seNum}`,
              type: "video",
              season: seNum,
              count: maxEp,
              releaseDate: subj.releaseDate || "",
              images: { poster }
            };
          });
        }
        itemObj.similar = [];
        itemObj.recommended = [];
        return res.status(200).json(itemObj);
      }

      if (reqId.startsWith("movibox:")) {
        const segs = reqId.split(":");
        const subjectId = segs[1] || "";
        const detailPath = segs.slice(2).join(":") || "";
        if (!subjectId || !detailPath) {
          return res.status(400).json({ error: "Identifiant vidéo invalide." });
        }
        const detail = await fetchMoviboxDetail(detailPath, subjectId);
        const cachedSubj = !detail?.subject ? getCachedMoviboxSubject(subjectId, detailPath) : null;
        const subj = detail?.subject || cachedSubj;
        if (!subj) {
          return res.status(404).json({ error: "Contenu vidéo introuvable." });
        }
        const posterUrl = (typeof subj.cover === "string" ? subj.cover : subj.cover?.url) || subj.images?.poster || "";
        const itemObj = mapMoviboxSubjectToVumaItem(subj, reqType);
        itemObj.id = reqId;
        if (subj.trailer?.videoAddress?.url) {
          itemObj.trailer = subj.trailer.videoAddress.url;
          itemObj.videos = [{ url: subj.trailer.videoAddress.url, name: "Bande-annonce", languages: ["fr"] }];
        }
        const rawCast = Array.isArray(subj.cast) && subj.cast.length > 0
          ? subj.cast
          : (Array.isArray(subj.staffList) ? subj.staffList : (Array.isArray(detail?.stars) ? detail.stars : []));
        if (rawCast.length > 0) {
          itemObj.cast = rawCast
            .filter((st) => st && st.name)
            .slice(0, 18)
            .map((st) => ({
              name: st.name,
              role: st.role || st.character || "",
              image: st.avatar || st.avatarUrl || st.image || ""
            }));
        }
        if (Array.isArray(subj.dubs) && subj.dubs.length > 0) {
          itemObj.dubs = subj.dubs.map((d) => ({
            subjectId: d.subjectId,
            detailPath: d.detailPath,
            lanName: d.lanName,
            lanCode: d.lanCode,
            original: Boolean(d.original),
            type: d.type
          }));
        }
        const validSeasons = await resolveSeriesSeasonsFallback(subj, detail?.resource?.seasons, reqType);
        if ((Array.isArray(subj.dubs) && subj.dubs.length > 0) || validSeasons.length > 0) {
          archiveMoviboxMetadata(subj, validSeasons, subj.dubs).catch(() => {});
        }
        if (reqType === "series" || validSeasons.length > 0) {
          itemObj.catalogs = validSeasons.map((s) => {
            const seNum = Number(s.se);
            const maxEp = Number(s.maxEp);
            return {
              id: `movibox_se__${subj.subjectId}__${subj.detailPath}__${seNum}`,
              name: `Saison ${seNum}`,
              type: "video",
              season: seNum,
              count: maxEp,
              releaseDate: subj.releaseDate || "",
              images: { poster: posterUrl }
            };
          });
        }
        const recs = await fetchMoviboxRecommendations(subj.subjectId, subj);
        itemObj.similar = (recs.similar || []).map((r) =>
          mapMoviboxSubjectToVumaItem(r, Number(r.subjectType) === 2 ? "series" : "video")
        );
        itemObj.recommended = (recs.recommended || []).map((r) =>
          mapMoviboxSubjectToVumaItem(r, Number(r.subjectType) === 2 ? "series" : "video")
        );
        return res.status(200).json(itemObj);
      }

      let cleanId = reqId;
      if (cleanId.startsWith("tmdb:")) cleanId = cleanId.slice(5);
      else if (cleanId.startsWith("imdb:")) cleanId = cleanId.slice(5);

      const typesToTry = reqType === "series" ? ["series", "video"] : ["video", "series"];
      let fetchedData = null;

      for (const t of typesToTry) {
        try {
          const tmdbUrl = `https://www.mhub.mx/tmdb/item/${t}/tmdb:${cleanId}.json`;
          const upstream = await fetch(tmdbUrl, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
              "Accept": "application/json",
              "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8"
            }
          });
          if (upstream.ok) {
            fetchedData = await upstream.json();
            break;
          }
        } catch (e) {}
      }

      if (fetchedData) {
        fetchedData.id = reqId;
        if (!fetchedData.ids) fetchedData.ids = {};
        if (!fetchedData.ids.tmdb) fetchedData.ids.tmdb = cleanId;
        return res.status(200).json(fetchedData);
      }

      return res.status(404).json({ error: "Item not found" });
    }

    if (q.trending === "1" || sp.get("trending") === "1") {
      const force = q.refresh === "1" || sp.get("refresh") === "1";
      const radar = await buildTrendingRadar({ forceRefresh: force });
      res.setHeader("Cache-Control", "public, max-age=180");
      return res.status(200).json(radar);
    }

    if (q.football === "1" || sp.get("football") === "1") {
      const translateStatus = (s) => {
        const rawS = String(s || "").trim();
        if (/^scheduled$/i.test(rawS)) return "À venir";
        if (/^ft$/i.test(rawS) || /^final$/i.test(rawS)) return "Terminé";
        if (/^ht$/i.test(rawS)) return "Mi-temps";
        if (/^postponed$/i.test(rawS)) return "Reporté";
        if (/^canceled$/i.test(rawS) || /^cancelled$/i.test(rawS)) return "Annulé";
        return rawS;
      };

      const isValidFootballName = (name) => {
        const n = String(name || "").trim();
        if (n.length < 3) return false;
        if (/^[A-Z0-9]{2,6}$/.test(n) && /\d/.test(n)) return false;
        return true;
      };

      const normalizeTeamName = (t) =>
        String(t || "")
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/\b(fc|cf|sc|ac|as|us|cd|ud|rc|rcd|ssc|fk|sk|afc|utd|united|city)\b/g, "")
          .replace(/[^a-z0-9]+/g, " ")
          .trim();

      const extractEasyplayChannels = (evChannels) => {
        const out = [];
        const seen = new Set();
        for (const ch of evChannels || []) {
          const key = String(ch?.key || "").trim();
          const m = key.match(/^xtream:(\d+)$/);
          if (!m) continue;
          const xtreamId = m[1];
          if (seen.has(xtreamId)) continue;
          seen.add(xtreamId);
          const name = String(ch?.name || "").trim();
          if (!name) continue;
          const logo =
            typeof ch.logo === "string" && /^https?:\/\//i.test(ch.logo)
              ? `/api/proxy?url=${encodeURIComponent(ch.logo)}`
              : "/logo.webp";
          const group = String(ch.group || "Live TV");
          out.push({
            id: key,
            key,
            xtreamId,
            name,
            group,
            url: `https://easyapi.sh/easyplay/live/${encodeURIComponent(key)}?name=${encodeURIComponent(name)}&group=${encodeURIComponent(group)}`,
            src: "easyplay_live",
            isReference: true,
            logo
          });
        }
        return out;
      };

      const requestedDateRaw = String(q.date || sp.get("date") || "").trim();
      const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDateRaw)
        ? requestedDateRaw
        : new Date().toISOString().slice(0, 10);
      const requestedTz = String(q.timezone || sp.get("timezone") || "UTC").trim().slice(0, 64) || "UTC";
      const isDefaultToday = requestedDate === new Date().toISOString().slice(0, 10);
      const espnDateParam = requestedDate.replace(/-/g, "");

      const [espnRes, popflixRes, sportRes, customIptvRes, epgMapRes, mobikoraRes, koraarenaRes, koorallcRes] = await Promise.allSettled([
        fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard?dates=${encodeURIComponent(espnDateParam)}`, {
          headers: { "Accept": "application/json", "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(7000)
        }),
        fetch(
          `https://popflix.dev/live-tv/api/v1/sports/events?date=${encodeURIComponent(requestedDate)}&timezone=${encodeURIComponent(requestedTz)}`,
          {
            headers: { "Accept": "application/json", "User-Agent": "EasyPlay/1.2.125 (Android; KibangouTV)" },
            signal: AbortSignal.timeout(7500)
          }
        ),
        providersCfg.easyplay?.enabled !== false
          ? Promise.race([
              fetchEasyplaySportChannels(),
              new Promise((resolve) => setTimeout(() => resolve([]), 5500))
            ])
          : Promise.resolve([]),
        Promise.race([
          getActiveCustomIptvCatalogItems("all"),
          new Promise((resolve) => setTimeout(() => resolve([]), 4500))
        ]),
        Promise.race([
          getCombinedRealEpgMap(true),
          new Promise((resolve) => setTimeout(() => resolve({}), 4200))
        ]),
        isDefaultToday && providersCfg.mobikora?.enabled !== false
          ? Promise.race([
              fetchMobikoraFixtures(),
              new Promise((resolve) => setTimeout(() => resolve([]), 4500))
            ])
          : Promise.resolve([]),
        providersCfg.koraarena?.enabled !== false
          ? Promise.race([
              fetchKoraArenaFixtures(),
              new Promise((resolve) => setTimeout(() => resolve({ byDate: new Map(), list: [] }), 4800))
            ])
          : Promise.resolve({ byDate: new Map(), list: [] }),
        isDefaultToday && providersCfg.koorallc?.enabled !== false
          ? Promise.race([
              fetchKoorallcFixtures(),
              new Promise((resolve) => setTimeout(() => resolve([]), 4800))
            ])
          : Promise.resolve([])
      ]);
      const [adminDisabledRaw, healthReportRaw] = await Promise.all([
        storeGet(KEY_DISABLED_CHANNELS, {}),
        storeGet(KEY_CHANNEL_HEALTH, { channels: [] })
      ]);
      const adminDisabled = adminDisabledRaw || {};
      const deadChannelIds = new Set();
      const onlineChannelIds = new Set();
      for (const hc of Array.isArray(healthReportRaw?.channels) ? healthReportRaw.channels : []) {
        if (!hc?.id) continue;
        if (hc.status === "dead" && !hc.kept) deadChannelIds.add(hc.id);
        else if (hc.status === "online") onlineChannelIds.add(hc.id);
      }

      const isChannelDisabledOrDead = (ch) => {
        if (!ch) return true;
        const cid = ch.id || ch.key || "";
        const xKey = ch.xtreamId ? `xtream:${ch.xtreamId}` : "";
        if (adminDisabled[cid] || (xKey && adminDisabled[xKey]) || (ch.group && ch.name && adminDisabled[`${ch.group}\n${ch.name}`])) {
          return true;
        }
        if ((cid && deadChannelIds.has(cid)) || (xKey && deadChannelIds.has(xKey))) {
          return true;
        }
        return false;
      };

      const customIptvPool = (customIptvRes.status === "fulfilled" && Array.isArray(customIptvRes.value)
        ? customIptvRes.value
        : []).filter((ch) => !isChannelDisabledOrDead(ch));

      const rawEasySports = (sportRes.status === "fulfilled" && Array.isArray(sportRes.value)
        ? sportRes.value
        : []).filter((ch) => !isChannelDisabledOrDead(ch));

      const localBouquetChannels = [];
      for (const rel of ["kibangou-addon/catalog/live/canal_congo.json"]) {
        try {
          const p = path.join(process.cwd(), rel);
          if (fs.existsSync(p)) {
            const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
            for (const it of Array.isArray(parsed?.items) ? parsed.items : []) {
              if (it && it.id && !isChannelDisabledOrDead(it)) {
                localBouquetChannels.push({
                  ...it,
                  src: "canal_congo",
                  logo: it.images?.logo || "/logo.webp",
                  _healthOnline: onlineChannelIds.has(it.id)
                });
              }
            }
          }
        } catch {}
      }

      const easySportPool = [
        ...customIptvPool.filter((c) => /\b(sport|sports|foot|bein|dazn|rmc|canal|espn|eurosport|ufc|mma|boxe|nba|nfl)\b/i.test(`${c.name} ${c.group}`)),
        ...rawEasySports.map((c) => ({ ...c, _healthOnline: onlineChannelIds.has(c.id) }))
      ];
      const fullEpgMatchingPool = [...customIptvPool, ...easySportPool, ...localBouquetChannels];
      const realEpgMap = epgMapRes.status === "fulfilled" && epgMapRes.value ? epgMapRes.value : {};
      const mobikoraList = mobikoraRes.status === "fulfilled" && Array.isArray(mobikoraRes.value)
        ? mobikoraRes.value
        : [];
      const koraStore = koraarenaRes.status === "fulfilled" && koraarenaRes.value
        ? koraarenaRes.value
        : { byDate: new Map(), list: [] };
      const koraAllList = Array.isArray(koraStore.list) ? koraStore.list : [];
      const koraDayList = koraStore.byDate?.get?.(requestedDate) || [];
      const koorallcList = koorallcRes.status === "fulfilled" && Array.isArray(koorallcRes.value)
        ? koorallcRes.value
        : [];

      let popflixSports = [];
      let popflixMatches = [];
      if (popflixRes.status === "fulfilled" && popflixRes.value.ok) {
        try {
          const pData = await popflixRes.value.json();
          popflixSports = Array.isArray(pData.sports)
            ? pData.sports
                .filter((s) => s && s.id && s.enabled !== false)
                .map((s) => ({
                  id: String(s.id),
                  name: String(s.name || s.id),
                  icon: String(s.icon || "generic"),
                  image: String(s.image || ""),
                  scoreFormat: String(s.score_format || "score"),
                  eventCount: Number(s.event_count || 0),
                  sortOrder: Number(s.sort_order || 99)
                }))
                .sort((a, b) => a.sortOrder - b.sortOrder)
            : [];
          const sportsById = new Map(popflixSports.map((s) => [s.id.toLowerCase(), s]));

          popflixMatches = (pData.events || [])
            .map((ev, idx) => {
              const hName = ev.home?.short || ev.home?.name || "";
              const aName = ev.away?.short || ev.away?.name || "";
              if (!isValidFootballName(hName) || !isValidFootballName(aName)) return null;
              const rawStatus = String(ev.status || "").trim().toLowerCase();
              const detail = String(ev.detail || ev.clock || ev.status || "").trim();
              const clockRaw = String(ev.clock || "").trim();
              const clockMinute = /^\d+'/.test(clockRaw) ? parseInt(clockRaw, 10) : 0;
              const periodNum = Number(ev.period || 0);
              const evStartSec = Number(ev.start || 0);
              const isFutureKickoff = evStartSec > 0 && evStartSec * 1000 > Date.now() + 5 * 60_000;
              const isExplicitUpcoming =
                ["upcoming", "scheduled", "pre", "postponed", "canceled", "cancelled", "tbd", "not_started"].includes(rawStatus) ||
                /^(scheduled|upcoming|tbd|postponed|cancel)/i.test(detail);
              const isFt = !isExplicitUpcoming && (rawStatus === "final" || rawStatus === "post" || /^ft$/i.test(detail) || /^final/i.test(detail));
              const isLive =
                !isFt &&
                !isExplicitUpcoming &&
                !isFutureKickoff &&
                (rawStatus === "live" ||
                  rawStatus === "in" ||
                  clockMinute > 0 ||
                  (periodNum > 0 && rawStatus !== "upcoming") ||
                  /^ht$/i.test(detail) ||
                  /^live$/i.test(detail));
              const state = isFt ? "post" : isLive ? "in" : "pre";
              const sportId = String(ev.sport || "football").trim().toLowerCase();
              const sportMeta = sportsById.get(sportId);
              const sportName = String(ev.sport_name || sportMeta?.name || ev.sport || "Sport").trim();
              const easyChannels = extractEasyplayChannels(ev.channels).filter((ch) => !isChannelDisabledOrDead(ch));
              const evStartIso = evStartSec > 0
                ? new Date(evStartSec * 1000).toISOString()
                : (pData.date || requestedDate);
              return {
                id: String(ev.id || `popflix-${ev.home?.id || idx}-${ev.away?.id || idx}`),
                title: String(ev.title || `${hName} vs ${aName}`),
                sport: sportId,
                sportName,
                home: hName,
                away: aName,
                homeFull: ev.home?.name || hName,
                awayFull: ev.away?.name || aName,
                homeLogo: ev.home?.logo || "",
                awayLogo: ev.away?.logo || "",
                homeScore: state === "pre" ? null : (ev.home?.score ?? "0"),
                awayScore: state === "pre" ? null : (ev.away?.score ?? "0"),
                showScore: state !== "pre" && ev.show_score !== false,
                scoreFormat: String(ev.score_format || sportMeta?.score_format || "score"),
                stale: Boolean(ev.stale),
                league: sportName,
                state,
                rawStatus: rawStatus || state,
                date: evStartIso,
                status: isFt ? "Terminé" : (state === "in" ? ((clockMinute > 0 ? clockRaw : "") || detail || "En direct") : (detail && !/^(scheduled|upcoming|0')$/i.test(detail) ? detail : "À venir")),
                channels: easyChannels
              };
            })
            .filter(Boolean);
        } catch {}
      }

      let espnMatches = [];
      if (espnRes.status === "fulfilled" && espnRes.value.ok) {
        try {
          const raw = await espnRes.value.json();
          espnMatches = (raw.events || [])
            .map((ev) => {
              const comp = ev.competitions?.[0] || {};
              const comps = comp.competitors || [];
              const home = comps.find((c) => c.homeAway === "home") || comps[0] || {};
              const away = comps.find((c) => c.homeAway === "away") || comps[1] || {};
              const homeName = home.team?.shortDisplayName || home.team?.name || "";
              const awayName = away.team?.shortDisplayName || away.team?.name || "";
              if (!isValidFootballName(homeName) || !isValidFootballName(awayName)) return null;
              const slug = ev.season?.slug || "";
              const league = ev.league?.name || slug.replace(/^\d{4}-\d{2}-/, "").replace(/-/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()) || "Football";
              const nHome = normalizeTeamName(homeName);
              const nAway = normalizeTeamName(awayName);
              const pMatch = popflixMatches.find((pm) => {
                const pH = normalizeTeamName(pm.homeFull || pm.home);
                const pA = normalizeTeamName(pm.awayFull || pm.away);
                return (pH && nHome && (pH.includes(nHome) || nHome.includes(pH))) &&
                  (pA && nAway && (pA.includes(nAway) || nAway.includes(pA)));
              });
              if (pMatch) {
                const genericPopLeague = !pMatch.league || /^football$/i.test(pMatch.league);
                return {
                  ...pMatch,
                  id: pMatch.id || ev.id,
                  homeLogo: pMatch.homeLogo || home.team?.logo || "",
                  awayLogo: pMatch.awayLogo || away.team?.logo || "",
                  league: genericPopLeague ? league : pMatch.league,
                  venue: pMatch.venue || comp.venue?.fullName || "",
                  _matchedPopflixId: pMatch.id
                };
              }
              const espnState = ev.status?.type?.state || "pre";
              return {
                id: ev.id,
                title: `${homeName} vs ${awayName}`,
                sport: "football",
                sportName: league,
                home: homeName,
                away: awayName,
                homeFull: home.team?.displayName || home.team?.name || homeName,
                awayFull: away.team?.displayName || away.team?.name || awayName,
                homeLogo: home.team?.logo || "",
                awayLogo: away.team?.logo || "",
                homeScore: espnState === "pre" ? null : (home.score ?? "0"),
                awayScore: espnState === "pre" ? null : (away.score ?? "0"),
                showScore: espnState !== "pre",
                scoreFormat: "score",
                stale: false,
                league,
                venue: comp.venue?.fullName || "",
                state: espnState,
                date: ev.date || "",
                status: translateStatus(ev.status?.type?.shortDetail || ev.status?.type?.description || ""),
                channels: [],
                _matchedPopflixId: null
              };
            })
            .filter(Boolean);
        } catch {}
      }

      const matchedPopflixIds = new Set(espnMatches.map((m) => m._matchedPopflixId).filter(Boolean));
      const extraPopflix = popflixMatches.filter((pm) => !matchedPopflixIds.has(pm.id));
      const cleanEspn = espnMatches.map(({ _matchedPopflixId, ...rest }) => rest);

      const suggestSportChannels = (m) => {
        if (!easySportPool.length || (Array.isArray(m.channels) && m.channels.length > 0)) return [];
        const ctx = `${m.sport || ""} ${m.sportName || ""} ${m.league || ""} ${m.title || ""}`.toLowerCase();
        const kwList = [];
        if (/\bnba\b|basket/i.test(ctx)) kwList.push(["nba", 50], ["bein", 35], ["canal+ sport", 30], ["espn", 25]);
        else if (/\bnhl\b|hockey/i.test(ctx)) kwList.push(["nhl", 50], ["espn", 35], ["canal+ sport", 25], ["bein", 25]);
        else if (/\bnfl\b/i.test(ctx)) kwList.push(["nfl", 50], ["bein", 35], ["espn", 30], ["dazn", 25]);
        else if (/\bmls\b|inter miami|columbus/i.test(ctx)) kwList.push(["mls", 50], ["apple", 45], ["fox", 30], ["espn", 25], ["bein", 25], ["canal+", 25], ["dazn", 20]);
        else if (/ligue\s*1|fr\.?1/i.test(ctx)) kwList.push(["dazn", 45], ["ligue 1", 45], ["bein", 35], ["canal+ foot", 35], ["canal+ sport", 30]);
        else if (/premier league|epl|eng/i.test(ctx)) kwList.push(["canal+ foot", 45], ["canal+ sport", 40], ["sky sports", 35], ["tnt", 30], ["bein", 25]);
        else if (/champions|ucl|europa/i.test(ctx)) kwList.push(["canal+", 45], ["canal+ foot", 45], ["bein", 35], ["tnt", 30], ["rmc", 25]);
        else if (/liga|laliga|esp/i.test(ctx)) kwList.push(["bein", 45], ["movistar", 40], ["dazn", 35], ["canal+", 25]);
        else if (/serie\s*a|ita/i.test(ctx)) kwList.push(["dazn", 45], ["sky sport", 35], ["bein", 30], ["canal+", 25]);
        else if (/bundesliga|ger/i.test(ctx)) kwList.push(["bein", 45], ["sky sport", 35], ["dazn", 30], ["canal+", 25]);
        else kwList.push(["canal+ foot", 40], ["canal+ sport", 38], ["bein sports 1", 36], ["bein sports 2", 34], ["dazn", 30], ["rmc sport", 26], ["espn", 24], ["super sport", 22], ["new world", 20]);

        const ranked = easySportPool
          .filter((ch) => !/\b(docs?|cinema|cine|series|jeunesse|kids|music|histoire|planete|action|comedie|gulli|mangas)\b/i.test(String(ch?.name || "")))
          .map((ch) => {
            const n = String(ch.name || "").toLowerCase();
            const g = String(ch.group || "").toLowerCase();
            let score = 0;
            for (const [kw, pts] of kwList) {
              if (n.includes(kw) || g.includes(kw)) score += pts;
            }
            if (/\b(sport|foot|bein|dazn|rmc|nba|nhl|nfl|espn)\b/i.test(n)) score += 12;
            if (ch.iptvSourceId) score += 18;
            if (ch._healthOnline) score += 14;
            if (g.includes("france") || g.includes("canal+")) score += 8;
            if (/fhd|hd|1080/i.test(n)) score += 3;
            if (/\[bk|backup/i.test(n)) score -= 5;
            return { ch, score };
          }).sort((a, b) => b.score - a.score);

        const picked = [];
        const seenNorm = new Set();
        for (const { ch, score } of ranked) {
          if (score < 28) continue;
          const base = String(ch.name || "")
            .toLowerCase()
            .replace(/\[[^\]]*\]/g, " ")
            .replace(/\b(4k|uhd|fhd|hd|sd|hevc|h\.?265|vip|fr|uk|us|es|bk\d*|backup\d*)\b/gi, "")
            .replace(/[^a-z0-9]+/g, " ")
            .trim();
          if (!base || seenNorm.has(base)) continue;
          seenNorm.add(base);
          picked.push({
            id: ch.id,
            key: ch.id,
            xtreamId: ch.xtreamId || (!ch.iptvSourceId ? String(ch.id || "").replace(/^xtream:/i, "") : ""),
            iptvSourceId: ch.iptvSourceId || "",
            url: ch.url || "",
            name: ch.name,
            group: ch.group || "Sports",
            src: ch.src || "easyplay_live",
            isReference: true,
            suggested: true,
            logo: ch.logo || "/logo.webp"
          });
          if (picked.length >= 4) break;
        }
        return picked;
      };

      const matchedKoraIds = new Set();
      const baseCombinedMatches = [...extraPopflix, ...cleanEspn];
      for (const ka of koraDayList) {
        if (!ka?.id) continue;
        const alreadyPresent = baseCombinedMatches.some((m) => findKoraArenaMatchForEvent(m, [ka]));
        if (!alreadyPresent) {
          baseCombinedMatches.push({
            id: `ka-${ka.id}`,
            title: `${ka.home} vs ${ka.away}`,
            sport: "football",
            sportName: ka.league || "Football",
            home: ka.home,
            away: ka.away,
            homeFull: ka.home,
            awayFull: ka.away,
            homeLogo: ka.homeLogo || "",
            awayLogo: ka.awayLogo || "",
            homeScore: ka.homeScore,
            awayScore: ka.awayScore,
            showScore: ka.showScore,
            scoreFormat: "score",
            stale: false,
            league: ka.league || "Football",
            venue: "",
            state: ka.state,
            date: ka.date,
            status: ka.status,
            channels: []
          });
        }
      }

      const matchedKoorallcSlugs = new Set();
      for (const m of baseCombinedMatches) {
        const hit = koorallcList.length ? findKoorallcMatchForEvent(m, koorallcList) : null;
        if (hit?.slug) matchedKoorallcSlugs.add(hit.slug);
      }
      const koorallcSlotsBySlug = new Map();
      if (matchedKoorallcSlugs.size > 0) {
        const slugArr = [...matchedKoorallcSlugs];
        const slotResults = await Promise.race([
          Promise.allSettled(slugArr.map((sl) => fetchKoorallcServerSlots(sl))),
          new Promise((resolve) => setTimeout(() => resolve([]), 2600))
        ]);
        if (Array.isArray(slotResults)) {
          slugArr.forEach((sl, idx) => {
            const sr = slotResults[idx];
            if (sr?.status === "fulfilled" && Array.isArray(sr.value) && sr.value.length > 0) {
              koorallcSlotsBySlug.set(sl, sr.value);
            }
          });
        }
      }

      const matches = baseCombinedMatches
        .map((m) => {
          let mergedChannels = Array.isArray(m.channels)
            ? m.channels.filter((c) => !isChannelDisabledOrDead(c))
            : [];

          // 1. Real EPG Broadcast Matching (XMLTV FR + Vavoo EPG + Custom IPTV EPG + PPV Event channel names)
          const epgMatchedChs = matchChannelsViaRealEpg(m, fullEpgMatchingPool, realEpgMap);
          for (const epgCh of epgMatchedChs) {
            if (!mergedChannels.some((c) => String(c.id || "") === String(epgCh.id))) {
              mergedChannels.unshift(epgCh);
            }
          }

          // 2. Flux sport direct (matchs live)
          const mkHit = mobikoraList.length ? findMobikoraMatchForEvent(m, mobikoraList) : null;
          if (mkHit) {
            const mkChannel = {
              id: `mobikora:${mkHit.id}`,
              key: `mobikora:${mkHit.id}`,
              name: mkHit.isLive || m.state === "in" ? "Direct Sport HD" : "Sport HD (Pré-direct)",
              group: "Couverture Direct",
              url: `mobikora:${mkHit.id}`,
              src: "mobikora",
              isReference: true,
              logo: "/logo.webp"
            };
            if (!mergedChannels.some((c) => String(c.id || "") === mkChannel.id)) {
              mergedChannels = [mkChannel, ...mergedChannels];
            }
          }

          // 3. Flux diffuseurs gratuits du match (HLS direct multi-serveurs)
          const kcHit = koorallcList.length ? findKoorallcMatchForEvent(m, koorallcList) : null;
          if (kcHit && kcHit.slug) {
            const kcChName = kcHit.channelName || "Direct Sport HD";
            const slots = koorallcSlotsBySlug.get(kcHit.slug) || [{ idx: -1 }];
            const kcEntries = slots.map((slot, sPos) => {
              const token = slot.idx >= 0 ? `koorallc:${kcHit.slug}:${slot.idx}` : `koorallc:${kcHit.slug}`;
              const label = slots.length > 1 ? `${kcChName} · Serveur ${sPos + 1}` : kcChName;
              return {
                id: token,
                key: token,
                name: label,
                group: m.league || "Couverture Direct",
                url: token,
                src: "koorallc",
                isReference: true,
                logo: "/logo.webp"
              };
            });
            for (let k = kcEntries.length - 1; k >= 0; k--) {
              const kcChannel = kcEntries[k];
              if (!mergedChannels.some((c) => String(c.id || "") === kcChannel.id)) {
                mergedChannels = [kcChannel, ...mergedChannels];
              }
            }
          }

          const kaHit = koraAllList.length ? findKoraArenaMatchForEvent(m, koraAllList) : null;
          if (kaHit && !matchedKoraIds.has(kaHit.id)) {
            matchedKoraIds.add(kaHit.id);
            if (kaHit.goUrl) {
              const kaChannel = {
                id: `koraarena:${kaHit.id}`,
                key: `koraarena:${kaHit.id}`,
                name: kaHit.broadcaster || "Direct Sport HD",
                group: kaHit.league || "Couverture Direct",
                url: `koraarena:${kaHit.id}`,
                src: "koraarena",
                isReference: true,
                logo: "/logo.webp"
              };
              if (!mergedChannels.some((c) => String(c.id || "") === kaChannel.id)) {
                mergedChannels = [kaChannel, ...mergedChannels];
              }
            }
            if (kaHit.broadcaster && fullEpgMatchingPool.length) {
              const bStopwords = new Set(["sport", "sports", "tv", "hd", "fhd", "uhd", "live", "direct", "channel", "plus", "the", "max"]);
              const bTokens = kaHit.broadcaster
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, " ")
                .trim()
                .split(/\s+/)
                .filter((t) => t.length >= 2 && !bStopwords.has(t));
              if (bTokens.length > 0) {
                const matchedTv = fullEpgMatchingPool.find((ch) => {
                  const nLow = String(ch?.name || "").toLowerCase();
                  if (!nLow) return false;
                  return bTokens.every((tok) => new RegExp(`(?:^|[^a-z0-9])${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^a-z0-9]|$)`, "i").test(nLow));
                });
                if (matchedTv && !mergedChannels.some((c) => String(c.id || "") === String(matchedTv.id))) {
                  mergedChannels.push(matchedTv);
                }
              }
            }
          }

          const attachSourceLabel = (ch, isSug = false) => {
            if (!ch) return ch;
            const s = String(ch.src || "").toLowerCase();
            let sourceLabel = "Chaîne TV Direct";
            if (isSug || ch.suggested) sourceLabel = "Suggestion Sport (non confirmé)";
            else if (
              s === "koraarena" || s === "koorallc" || s === "mobikora" ||
              String(ch.url || "").startsWith("koraarena:") ||
              String(ch.url || "").startsWith("koorallc:") ||
              String(ch.url || "").startsWith("mobikora:")
            ) sourceLabel = "Direct HD vérifié";
            else if (ch.epgConfirmed) sourceLabel = "Confirmé Guide TV (EPG)";
            else if (ch.iptvSourceId || s.startsWith("iptv-")) sourceLabel = "TV Direct HD";
            else if (s === "easyplay_live" || s === "easyplay_sports" || s === "easyplay") sourceLabel = "Chaîne Sport HD";
            else if (s === "canal_congo") sourceLabel = "Canal+ Congo";
            return { ...ch, sourceLabel };
          };

          const seenLabelCounts = new Map();
          const finalChannels = mergedChannels.map((c) => {
            const labeled = attachSourceLabel(c, false);
            const baseName = String(labeled?.name || "Chaîne Sport").trim();
            const key = baseName.toLowerCase();
            const cnt = (seenLabelCounts.get(key) || 0) + 1;
            seenLabelCounts.set(key, cnt);
            return cnt > 1 ? { ...labeled, name: `${baseName} · Serveur ${cnt}` } : labeled;
          });

          return {
            ...m,
            epgMatched: epgMatchedChs.length > 0,
            channels: finalChannels
          };
        })
        .sort((a, b) => {
          const hasChDiff = (b.channels?.length > 0 ? 1 : 0) - (a.channels?.length > 0 ? 1 : 0);
          const stateRank = (s) => (s === "in" ? 0 : s === "pre" ? 1 : 2);
          const diff = stateRank(a.state) - stateRank(b.state);
          if (diff !== 0) return diff;
          if (hasChDiff !== 0) return hasChDiff;
          return 0;
        })
        .slice(0, 120)
        .map((m) => (
          Array.isArray(m.channels) && m.channels.length > 0
            ? m
            : {
                ...m,
                suggestedChannels: suggestSportChannels(m).map((c) => ({
                  ...c,
                  sourceLabel: "Suggestion Sport (non confirmé)"
                }))
              }
        ));

      const settleAction = String(q.action || sp.get("action") || "").trim().toLowerCase();
      if (settleAction === "settle") {
        const cookieHdr = req.headers?.cookie || "";
        const sessionCookie = cookieHdr.split(";").map((s) => s.trim()).find((s) => s.startsWith("kibangou_session="));
        const bearer = String(req.headers?.authorization || "").replace(/^Bearer\s+/i, "");
        const rawTok = sessionCookie ? decodeURIComponent(sessionCookie.split("=").slice(1).join("=")) : bearer;
        const sess = verifyHmacToken(rawTok);
        if (!sess?.email) {
          return res.status(401).json({ ok: false, error: "Connexion requise pour régler les tickets." });
        }
        const email = String(sess.email).toLowerCase();
        const ticketsMap = (await storeGet(KEY_BET_TICKETS, {})) || {};
        const userTickets = Array.isArray(ticketsMap[email]) ? ticketsMap[email] : [];
        let settledCount = 0;
        let wonCount = 0;
        let lostCount = 0;
        let creditedCoins = 0;

        for (const t of userTickets) {
          if (!t || (t.status !== "pending" && t.status !== "En attente")) continue;
          const sels = Array.isArray(t.selections) ? t.selections : [];
          if (!sels.length) continue;

          let anyLost = false;
          let allFinished = true;
          let allWon = true;

          for (const sel of sels) {
            const liveM = matches.find(
              (m) => m.id === sel.matchId || (m.home === sel.home && m.away === sel.away)
            );
            if (!liveM || liveM.state !== "post") {
              allFinished = false;
              allWon = false;
              continue;
            }
            const hs = Number(liveM.homeScore ?? 0);
            const as = Number(liveM.awayScore ?? 0);
            const actual = hs > as ? "home" : hs === as ? "draw" : "away";
            sel.finalScore = `${hs} - ${as}`;
            if (sel.pick !== actual) {
              anyLost = true;
              allWon = false;
              sel.result = "lost";
            } else {
              sel.result = "won";
            }
          }

          if (anyLost) {
            t.status = "lost";
            t.settledAt = Date.now();
            settledCount += 1;
            lostCount += 1;
          } else if (allFinished && allWon) {
            t.status = "won";
            t.settledAt = Date.now();
            const gain = Math.max(0, Math.round(Number(t.potentialGain) || 0));
            t.payout = gain;
            if (gain > 0) {
              const credited = await creditWalletCoinsIdempotent(
                email,
                gain,
                `Gain Paris Sportif #${String(t.id || "").slice(-6)}`,
                "bet_win",
                `bet_win_${t.id}`
              );
              if (credited) creditedCoins += gain;
            }
            settledCount += 1;
            wonCount += 1;
          }
        }

        if (settledCount > 0) {
          ticketsMap[email] = userTickets;
          await storeSet(KEY_BET_TICKETS, ticketsMap);
        }
        const wallets = (await storeGet(KEY_WALLETS, {})) || {};
        const newBalance = Number(wallets?.[email]?.coins ?? 0);
        return res.status(200).json({
          ok: true,
          settledCount,
          wonCount,
          lostCount,
          creditedCoins,
          newBalance,
          tickets: userTickets
        });
      }

      const normalizedMatches = matches.map((m) => {
        const spLow = String(m?.sport || "").trim().toLowerCase();
        if (spLow === "eflcup" || spLow === "saudi_pro" || spLow === "soccer") {
          return { ...m, sport: "football", sportName: m.league || "Football" };
        }
        return m;
      });
      const sportCounts = new Map();
      const sportMetaMap = new Map(popflixSports.map((s) => [String(s.id || "").toLowerCase(), s]));
      for (const m of normalizedMatches) {
        const sid = String(m?.sport || "football").trim().toLowerCase();
        if (!sid) continue;
        const prev = sportCounts.get(sid) || { id: sid, name: m.sportName || sportMetaMap.get(sid)?.name || sid, eventCount: 0, sortOrder: sportMetaMap.get(sid)?.sortOrder ?? 50 };
        prev.eventCount += 1;
        if (sid === "football") {
          prev.name = "Football";
          prev.sortOrder = 0;
        }
        sportCounts.set(sid, prev);
      }
      if (!sportCounts.has("football")) {
        sportCounts.set("football", { id: "football", name: "Football", eventCount: 0, sortOrder: 0 });
      }
      const orderedSports = Array.from(sportCounts.values()).sort((a, b) => (a.sortOrder - b.sortOrder) || (b.eventCount - a.eventCount));

      return res.status(200).json({ ok: true, date: requestedDate, timezone: requestedTz, count: normalizedMatches.length, sports: orderedSports, matches: normalizedMatches });
    }

    if (q.epg === "1" || sp.get("epg") === "1") {
      const channelPool = [];
      if (providersCfg.local_bouquets?.enabled !== false) {
        for (const rel of ["canal_congo.json", "bein.json", "local_channels.json"]) {
          try {
            const localFile = path.join(process.cwd(), "kibangou-addon/catalog/live", rel);
            if (fs.existsSync(localFile)) {
              const parsed = JSON.parse(fs.readFileSync(localFile, "utf8"));
              for (const it of Array.isArray(parsed?.items) ? parsed.items : []) {
                if (it?.name) channelPool.push(it);
              }
            }
          } catch {}
        }
      }
      try {
        const customCh = await Promise.race([
          getActiveCustomIptvCatalogItems("iptv_all"),
          new Promise((r) => setTimeout(() => r([]), 2500))
        ]);
        for (const it of Array.isArray(customCh) ? customCh.slice(0, 120) : []) {
          if (it?.name) channelPool.push(it);
        }
      } catch {}
      const payload = await buildWeeklyEpgGuidePayload({
        channelPool,
        channelQuery: String(q.channel || sp.get("channel") || ""),
        dayOffset: Number(q.day || sp.get("day") || 0),
        searchQuery: String(q.q || q.search || sp.get("q") || sp.get("search") || ""),
        grid: String(q.grid || sp.get("grid") || "") === "1",
        groupFilter: String(q.group || sp.get("group") || ""),
        limit: Number(q.limit || sp.get("limit") || 90)
      });
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=120");
      return res.status(200).json(payload);
    }

    if (q.stats === "1" || sp.get("stats") === "1") {
      const readCount = (rel) => {
        try {
          const p = path.join(process.cwd(), rel);
          if (!fs.existsSync(p)) return 0;
          const d = JSON.parse(fs.readFileSync(p, "utf8"));
          return Array.isArray(d.items) ? d.items.length : 0;
        } catch {
          return 0;
        }
      };
      const iptvTotals = await getPlatformIptvTotals().catch(() => ({ live: 0, vod: 0, series: 0, adultLive: 0, adultVod: 0 }));
      const live =
        iptvTotals.live +
        readCount("kibangou-addon/catalog/live/canal_congo.json") +
        readCount("kibangou-addon/catalog/live/local_channels.json") +
        readCount("kibangou-addon/catalog/live/bein.json") +
        readCount("kibangou-addon/catalog/live/tnt.json") +
        readCount("adult-addon/catalog/live/adult-channels.json");
      const movies =
        iptvTotals.vod +
        readCount("kibangou-addon/catalog/video/movie.json") +
        readCount("french-addon/catalog/video/films-vf.json") +
        readCount("french-addon/catalog/video/boxoffice-fr.json") +
        readCount("french-addon/catalog/video/comedies-fr.json") +
        readCount("adult-addon/catalog/video/adult-vod.json");
      const series =
        iptvTotals.series +
        readCount("kibangou-addon/catalog/series/series.json") +
        readCount("french-addon/catalog/series/series-vf.json") +
        readCount("adult-addon/catalog/series/adult-series.json");
      return res.status(200).json({
        live,
        movies,
        series,
        adultLive: iptvTotals.adultLive,
        adultVod: iptvTotals.adultVod,
        total: live + movies + series
      });
    }

    const addon = q.addon || sp.get("addon") || "kibangou-addon";
    let type = q.type || sp.get("type") || "live";
    let id = q.id || sp.get("id") || "canal_congo";

    if (q.match) {
      const matchParts = String(q.match).replace(/\.json$/i, "").split("/").filter(Boolean);
      if (matchParts.length >= 2) {
        type = matchParts[0];
        id = matchParts[1];
      } else if (matchParts.length === 1) {
        id = matchParts[0];
      }
    }

    id = String(id).replace(/\.json$/i, "");

    if (id === "match_direct") {
      return res.status(200).json({ items: [] });
    }

    if (id.startsWith("iptv_se__")) {
      const isAdultSe = id.endsWith("__18");
      if (isAdultSe && (providersCfg.adult_addon?.enabled === false || q.kids === "1" || sp.get("kids") === "1")) {
        return res.status(200).json({ items: [] });
      }
      const epItems = await fetchCustomIptvSeasonEpisodes(id);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.status(200).json({ items: epItems });
    }

    if (id.startsWith("fs_se__")) {
      const parts = id.split("__");
      const newsId = parts[1] || "";
      const seNum = Math.max(1, Number(parts[2] || 1));
      const verTag = parts[3] || "vf";
      const fsDetail = await fetchFrenchStreamItemDetail(newsId, true);
      const subj = fsDetail?.subject || {};
      const maxEp = Math.max(1, Number(fsDetail?.seasons?.[0]?.maxEp || 1));
      const thumb = (typeof subj.cover === "string" ? subj.cover : subj.cover?.url) || subj.images?.poster || "";
      const epItems = [];
      for (let ep = 1; ep <= maxEp; ep++) {
        epItems.push({
          id: `fsser:${newsId}:${verTag}:${seNum}:${ep}`,
          type: "video",
          name: `Épisode ${ep}`,
          season: seNum,
          episode: ep,
          releaseDate: subj.releaseDate || "",
          images: { thumbnail: thumb }
        });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.status(200).json({ items: epItems });
    }

    if (id.startsWith("movibox_se__")) {
      const parts = id.split("__");
      const subjectId = parts[1] || "";
      const detailPath = parts[2] || "";
      const seNum = Number(parts[3] || 1);
      const detail = await fetchMoviboxDetail(detailPath, subjectId);
      const subj = detail?.subject || getCachedMoviboxSubject(subjectId, detailPath) || { subjectId, detailPath, subjectType: 2 };
      const seasons = await resolveSeriesSeasonsFallback(subj, detail?.resource?.seasons, "series");
      const foundSe = seasons.find((s) => Number(s.se) === seNum);
      const maxEp = Number(foundSe?.maxEp || 0);
      const thumb = subj.stills?.[0]?.url || (typeof subj.cover === "string" ? subj.cover : subj.cover?.url) || subj.images?.poster || "";
      const epItems = [];
      for (let ep = 1; ep <= maxEp; ep++) {
        epItems.push({
          id: `movibox:${subjectId}:${detailPath}:${seNum}:${ep}`,
          type: "video",
          name: `Épisode ${ep}`,
          season: seNum,
          episode: ep,
          releaseDate: subj.releaseDate || "",
          images: { thumbnail: thumb }
        });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.status(200).json({ items: epItems });
    }

    const query = q.search || q.q || q.query || sp.get("search") || sp.get("q") || sp.get("query");
    const cursor = String(q.cursor || sp.get("cursor") || "").trim();
    const isKidsReq = q.kids === "1" || sp.get("kids") === "1";
    const rawCatFilter = q["filter.category"] || q["filter[category]"] || q.category || sp.get("filter[category]") || sp.get("filter.category") || sp.get("category") || "";
    const rawCountryFilter = q["filter.country"] || q["filter[country]"] || q.country || sp.get("filter[country]") || sp.get("filter.country") || sp.get("country") || "";
    const rawSortBy = (q.sort || sp.get("sort") || "").toLowerCase();
    const qClean = String(query || "").toLowerCase().trim();
    const isDefaultCacheable = !cursor && !rawCatFilter && !rawCountryFilter && !rawSortBy && addon !== "adult-addon";
    const catCacheKey = isDefaultCacheable ? `${addon}|${type}|${id}|k${isKidsReq ? 1 : 0}${qClean ? `|q=${qClean}` : ""}` : "";
    if (catCacheKey) {
      const hit = CATALOG_RESPONSE_CACHE.get(catCacheKey);
      if (hit && Date.now() < hit.exp) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).json(hit.data);
      }
      if (CATALOG_RESPONSE_INFLIGHT.has(catCacheKey)) {
        const shared = await CATALOG_RESPONSE_INFLIGHT.get(catCacheKey);
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).json(shared);
      }
    }

    const computeCatalogPayload = async () => {
    if (addon === "adult-addon" && providersCfg.adult_addon?.enabled === false) {
      return { items: [] };
    }
    const moviboxEnabled = providersCfg.movibox?.enabled !== false;
    const easyplayEnabled = providersCfg.easyplay?.enabled !== false;
    const localBouquetsEnabled = providersCfg.local_bouquets?.enabled !== false;
    const vumaEnabled = providersCfg.vuma_vavoo?.enabled !== false;
    const catCfg = await getCategoriesConfig();
    const isDedicatedIptvVod = addon === "kibangou-addon" && (id === "iptv_vod" || id === "iptv_series");
    const isVodAddon = !isDedicatedIptvVod && (addon === "kibangou-addon" || addon === "french-addon") && (type === "video" || type === "series");
    const isAdultVodAddon = addon === "adult-addon" && (type === "video" || type === "series");
    const normVodTitle = (s) =>
      String(s || "")
        .toLowerCase()
        .replace(/\[[^\]]*\]/g, " ")
        .replace(/\([^)]*\)/g, " ")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();

    let localItems = [];
    const filePath = path.join(process.cwd(), addon, "catalog", type, `${id}.json`);
    if (fs.existsSync(filePath)) {
      const fileContent = fs.readFileSync(filePath, "utf8");
      const catalogData = JSON.parse(fileContent);
      localItems = Array.isArray(catalogData.items)
        ? catalogData.items
        : Array.isArray(catalogData)
          ? catalogData
          : [];
    }

    let moviboxItems = [];
    let iptvVodItems = [];
    let nextCursor = "";
    const isFrenchAddon = addon === "french-addon";
    if (isAdultVodAddon && isKidsReq) {
      return { items: [] };
    }
    if (isDedicatedIptvVod) {
      if (isKidsReq) {
        return { items: [] };
      }
      const iptvOffset = cursor.startsWith("iptv:") ? Math.max(0, parseInt(cursor.slice(5), 10) || 0) : 0;
      const resIptv = await queryActiveCustomIptvVodCatalog({
        kind: type === "series" ? "series" : "vod",
        frenchOnly: false,
        adultOnly: false,
        categoryFilter: rawCatFilter,
        query: query ? String(query) : "",
        offset: iptvOffset,
        limit: 120
      });
      iptvVodItems = resIptv.items || [];
      if (resIptv.nextOffset !== null) {
        nextCursor = `iptv:${resIptv.nextOffset}`;
      }
    } else if (isAdultVodAddon) {
      try {
        if (cursor.startsWith("iptv:")) {
          const iptvOffset = Math.max(0, parseInt(cursor.slice(5), 10) || 0);
          const resIptvAdult = await queryActiveCustomIptvVodCatalog({
            kind: type === "series" ? "series" : "vod",
            adultOnly: true,
            categoryFilter: rawCatFilter,
            query: query ? String(query) : "",
            offset: iptvOffset,
            limit: 120
          });
          iptvVodItems = resIptvAdult.items || [];
          if (resIptvAdult.nextOffset !== null) {
            nextCursor = `iptv:${resIptvAdult.nextOffset}`;
          }
        } else {
          const [resAdultMb, resIptvAdult] = await Promise.all([
            moviboxEnabled
              ? fetchMoviboxAdultCatalogPage({
                  type,
                  cursor,
                  query: query ? String(query) : ""
                }).catch(() => ({ items: [], nextCursor: "" }))
              : Promise.resolve({ items: [], nextCursor: "" }),
            !cursor
              ? queryActiveCustomIptvVodCatalog({
                  kind: type === "series" ? "series" : "vod",
                  adultOnly: true,
                  categoryFilter: rawCatFilter,
                  query: query ? String(query) : "",
                  offset: 0,
                  limit: 110
                }).catch(() => ({ items: [], nextOffset: null }))
              : Promise.resolve({ items: [], nextOffset: null })
          ]);
          moviboxItems = resAdultMb.items || [];
          iptvVodItems = resIptvAdult.items || [];
          nextCursor = resAdultMb.nextCursor || (resIptvAdult.nextOffset !== null ? `iptv:${resIptvAdult.nextOffset}` : "");
        }
      } catch (err) {
        console.warn("Adult catalog error:", err.message);
      }
    } else if (isVodAddon) {
      if (!isKidsReq && !cursor) {
        const resIptvFr = await queryActiveCustomIptvVodCatalog({
          kind: type === "series" ? "series" : "vod",
          frenchOnly: isFrenchAddon || !query,
          adultOnly: false,
          categoryFilter: rawCatFilter,
          query: query ? String(query) : "",
          offset: 0,
          limit: query ? 60 : 36
        }).catch(() => ({ items: [] }));
        iptvVodItems = resIptvFr.items || [];
      }
      if (moviboxEnabled) {
      try {
        const targetSubjectType = type === "series" ? 2 : 1;
        if (query) {
          const [liveFound, localFound] = await Promise.all([
            searchMoviboxCatalog(String(query), { subjectType: targetSubjectType }).catch(() => []),
            Promise.resolve(searchLocalMovieboxIndex(String(query), { subjectType: targetSubjectType, limit: 160 }))
          ]);
          const seenQ = new Set();
          for (const s of [...liveFound, ...localFound]) {
            if (!s || Number(s.subjectType) !== targetSubjectType || s.hasResource === false || isAdultSubject(s)) continue;
            const sid = String(s.subjectId || "");
            if (!sid || seenQ.has(sid)) continue;
            seenQ.add(sid);
            moviboxItems.push(mapMoviboxSubjectToVumaItem(s, type));
          }
        } else if (cursor.startsWith("mb:")) {
          const pageNum = Math.max(2, parseInt(cursor.slice(3), 10) || 2);
          const channelId = type === "series" ? 2 : 1;
          const { rawItems, hasMore } = await fetchMoviboxSubjectFilterPage({
            channelId,
            page: pageNum,
            perPage: 48,
            sort: "Hottest"
          });
          let rawFiltered = rawItems.filter((s) => Number(s.subjectType || channelId) === targetSubjectType && !isAdultSubject(s));
          if (isFrenchAddon) {
            rawFiltered = rawFiltered.filter((s) => {
              const t = String(s.title || "").toLowerCase();
              const c = String(s.corner || "").toLowerCase();
              return t.includes("version française") || t.includes("doublé") || c.includes("français") || c.includes("vf");
            });
          }
          moviboxItems = rawFiltered.map((s) => mapMoviboxSubjectToVumaItem(s, type));
          if (moviboxItems.length > 0 && hasMore && (!isFrenchAddon || pageNum < 12)) {
            nextCursor = `mb:${pageNum + 1}`;
          } else if (moviboxItems.length > 0) {
            nextCursor = "idx:0";
          } else {
            const batchSize = 80;
            const idxPool = getLocalMovieboxPool({
              subjectType: targetSubjectType,
              frenchOnly: isFrenchAddon,
              comedyOnly: id === "comedies-fr",
              kidsOnly: isKidsReq
            });
            moviboxItems = idxPool.slice(0, batchSize).map((s) => mapMoviboxSubjectToVumaItem(s, type));
            if (batchSize < idxPool.length) {
              nextCursor = `idx:${batchSize}`;
            }
          }
        } else if (cursor.startsWith("idx:")) {
          const offset = Math.max(0, parseInt(cursor.slice(4), 10) || 0);
          const batchSize = 80;
          const idxPool = getLocalMovieboxPool({
            subjectType: targetSubjectType,
            frenchOnly: isFrenchAddon,
            comedyOnly: id === "comedies-fr",
            kidsOnly: isKidsReq
          });
          moviboxItems = idxPool.slice(offset, offset + batchSize).map((s) => mapMoviboxSubjectToVumaItem(s, type));
          if (offset + batchSize < idxPool.length) {
            nextCursor = `idx:${offset + batchSize}`;
          }
        } else {
          moviboxItems = await fetchMoviboxCatalog({
            type,
            frenchOnly: isFrenchAddon,
            catalogId: id
          });
          if (isFrenchAddon) {
            const extraFr = getLocalMovieboxPool({
              subjectType: targetSubjectType,
              frenchOnly: true,
              comedyOnly: id === "comedies-fr"
            })
              .slice(0, 80)
              .map((s) => mapMoviboxSubjectToVumaItem(s, type));
            const seenFr = new Set(moviboxItems.map((m) => m.id));
            for (const fm of extraFr) {
              if (!seenFr.has(fm.id)) {
                seenFr.add(fm.id);
                moviboxItems.push(fm);
              }
            }
          }
          if (isKidsReq) {
            const kidsPool = getLocalMovieboxPool({ subjectType: targetSubjectType, kidsOnly: true })
              .slice(0, 90)
              .map((s) => mapMoviboxSubjectToVumaItem(s, type));
            const seenK = new Set(moviboxItems.map((m) => m.id));
            for (const km of kidsPool) {
              if (!seenK.has(km.id)) {
                seenK.add(km.id);
                moviboxItems.push(km);
              }
            }
          }
          nextCursor = isKidsReq ? "idx:0" : (type === "series" ? "mb:4" : "mb:5");
        }
      } catch (err) {
        console.warn("VOD catalog primary source error:", err.message);
      }
      }
    }

    let items = [];
    if (isDedicatedIptvVod) {
      items = iptvVodItems;
    } else if (addon === "kibangou-addon" && type === "live" && id === "all_channels") {
      const [disabledRaw, healthRaw, qState] = await Promise.all([
        storeGet(KEY_DISABLED_CHANNELS, {}).catch(() => ({})),
        storeGet(KEY_CHANNEL_HEALTH, { channels: [] }).catch(() => ({ channels: [] })),
        getStreamQuarantineState().catch(() => ({ items: {} }))
      ]);
      const dis = disabledRaw || {};
      const nowQ = Date.now();
      const deadSet = new Set(
        (Array.isArray(healthRaw?.channels) ? healthRaw.channels : [])
          .filter((c) => c && c.status === "dead" && !c.kept)
          .map((c) => c.id)
      );
      const qItems = qState.items || {};
      const isHiddenOrDead = (c) => !c || dis[c.id] || deadSet.has(c.id) || (qItems[c.id] && Number(qItems[c.id].cooldownUntil || 0) > nowQ);

      const [customItems, vumaItems, easyItems] = await Promise.all([
        getActiveCustomIptvCatalogItems("iptv_all", { categoryFilter: rawCatFilter || rawCountryFilter }).catch(() => []),
        vumaEnabled ? fetchVumaLiveCatalog(rawCountryFilter).catch(() => []) : Promise.resolve([]),
        easyplayEnabled ? fetchEasyplayLiveCatalog("live").catch(() => []) : Promise.resolve([])
      ]);

      const localCombined = [];
      if (localBouquetsEnabled) {
        for (const relName of ["canal_congo.json", "local_channels.json", "bein.json"]) {
          try {
            const lp = path.join(process.cwd(), "kibangou-addon", "catalog", "live", relName);
            if (!fs.existsSync(lp)) continue;
            const parsed = JSON.parse(fs.readFileSync(lp, "utf8"));
            for (const c of Array.isArray(parsed?.items) ? parsed.items : []) {
              if (!isHiddenOrDead(c)) localCombined.push(c);
            }
          } catch {}
        }
      }

      const rawLiveCat = String(rawCatFilter || rawCountryFilter || "").trim();
      const normCat = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
      const wantedCat = normCat(rawLiveCat);
      const matchesLiveCat = (ch) => {
        if (!wantedCat || wantedCat === "all" || wantedCat === "tout" || wantedCat === "toutes") return true;
        const hay = normCat([
          ch.category,
          ch.group,
          ch.country,
          Array.isArray(ch.countries) ? ch.countries.join(" ") : "",
          Array.isArray(ch.tags) ? ch.tags.join(" ") : "",
          ch.name
        ].filter(Boolean).join(" "));
        if (hay.includes(wantedCat)) return true;
        const aliasMap = {
          "sport": ["sport", "bein", "dazn", "rmc sport", "eurosport", "equipe", "golf", "foot", "nba", "ufc", "f1"],
          "cinema & series": ["cinema", "serie", "movie", "film", "novelas", "cine+", "ocs", "polar", "action", "tcm", "paramount", "hollywood", "nollywood", "nina"],
          "informations": ["info", "news", "bfm", "lci", "cnews", "france 24", "franceinfo", "africanews", "euronews", "cnn", "bbc news", "al jazeera"],
          "divertissement": ["divertissement", "general", "tf1", "france 2", "france 3", "france 5", "m6", "w9", "tmc", "tfx", "nrj", "rtl9", "ab1", "teva", "paris premiere", "game one", "comedie", "cstar"],
          "decouverte & documentaires": ["decouverte", "docu", "nat geo", "national geographic", "planete", "ushuaia", "histoire", "science", "voyage", "animaux", "arte", "rmc decouverte"],
          "jeunesse & education": ["jeunesse", "enfant", "kids", "gulli", "tiji", "disney", "boomerang", "cartoon", "nickelodeon", "manga", "piwi", "teletoon", "baby", "education"],
          "musique": ["musique", "music", "trace", "mtv", "mcm", "mezzo", "m6 music", "rfm", "hits", "afrobeat"],
          "religions": ["religion", "kto", "emci", "chretien", "islam", "quran", "gospel", "lumen"],
          "afrique": ["afrique", "africa", "congo", "rdc", "brazza", "kinshasa", "ivoire", "senegal", "cameroun", "benin", "gabon", "mali", "maroc", "algerie", "tunisie", "nigeria", "ghana", "kenya", "rtnc", "tele congo", "vox tv", "drtv", "a+", "rti", "rts", "crtv", "ortm"],
          "france": ["france", "fr:", "|fr|", "fr ", "tf1", "france 2", "france 3", "france 5", "m6", "arte", "w9", "tmc", "bfm", "lci"],
          "canal+": ["canal+", "canal ", "c+ ", "cnews", "cstar", "c8"]
        };
        const keys = aliasMap[wantedCat] || [];
        return keys.some((k) => hay.includes(k));
      };

      const merged = [];
      const seenIds = new Set();
      const seenCanonNames = new Set();
      for (const ch of [...localCombined, ...vumaItems, ...easyItems, ...customItems]) {
        if (isHiddenOrDead(ch) || seenIds.has(ch.id)) continue;
        if (!matchesLiveCat(ch)) continue;
        const cName = normalizeDuplicateChannelName(ch.name);
        if (cName && seenCanonNames.has(cName) && merged.length > 60) continue;
        seenIds.add(ch.id);
        if (cName) seenCanonNames.add(cName);
        merged.push(ch);
      }
      items = merged;
    } else if (addon === "kibangou-addon" && type === "live" && id === "vuma_live") {
      if (!vumaEnabled) {
        items = [];
      } else {
        const [vumaItems, disabledRaw, healthRaw] = await Promise.all([
          fetchVumaLiveCatalog(rawCountryFilter).catch(() => []),
          storeGet(KEY_DISABLED_CHANNELS, {}).catch(() => ({})),
          storeGet(KEY_CHANNEL_HEALTH, { channels: [] }).catch(() => ({ channels: [] }))
        ]);
        const dis = disabledRaw || {};
        const deadSet = new Set((Array.isArray(healthRaw?.channels) ? healthRaw.channels : []).filter((c) => c && c.status === "dead" && !c.kept).map((c) => c.id));
        items = vumaItems.filter((c) => c && !dis[c.id] && !deadSet.has(c.id));
      }
    } else if (addon === "kibangou-addon" && type === "live" && id.startsWith("iptv_src_")) {
      items = await getActiveCustomIptvCatalogItems(id, { categoryFilter: rawCatFilter || rawCountryFilter }).catch(() => []);
    } else if (addon === "kibangou-addon" && type === "live" && (id === "easyplay_sports" || id === "easyplay_live")) {
      if (!easyplayEnabled && id === "easyplay_live") {
        items = [];
      } else {
        const [customItems, easyItems, disabledRaw, healthRaw] = await Promise.all([
          getActiveCustomIptvCatalogItems(id, { categoryFilter: rawCatFilter || rawCountryFilter }).catch(() => []),
          easyplayEnabled ? fetchEasyplayLiveCatalog(id === "easyplay_sports" ? "sports" : "live").catch(() => []) : Promise.resolve([]),
          storeGet(KEY_DISABLED_CHANNELS, {}).catch(() => ({})),
          storeGet(KEY_CHANNEL_HEALTH, { channels: [] }).catch(() => ({ channels: [] }))
        ]);
        const dis = disabledRaw || {};
        const deadSet = new Set(
          (Array.isArray(healthRaw?.channels) ? healthRaw.channels : [])
            .filter((c) => c && c.status === "dead" && !c.kept)
            .map((c) => c.id)
        );
        items = [
          ...customItems,
          ...(easyItems || []).filter((c) => c && !dis[c.id] && !deadSet.has(c.id))
        ];
      }
    } else if (addon === "kibangou-addon" && type === "live") {
      const [customItems, disabledRaw, healthRaw] = await Promise.all([
        getActiveCustomIptvCatalogItems(id, { categoryFilter: rawCatFilter || rawCountryFilter }).catch(() => []),
        storeGet(KEY_DISABLED_CHANNELS, {}).catch(() => ({})),
        storeGet(KEY_CHANNEL_HEALTH, { channels: [] }).catch(() => ({ channels: [] }))
      ]);
      const dis = disabledRaw || {};
      const deadSet = new Set(
        (Array.isArray(healthRaw?.channels) ? healthRaw.channels : [])
          .filter((c) => c && c.status === "dead" && !c.kept)
          .map((c) => c.id)
      );
      const filteredLocal = localBouquetsEnabled ? localItems.filter((c) => c && !dis[c.id] && !deadSet.has(c.id)) : [];
      if (!localBouquetsEnabled && ["canal_congo", "local_channels", "bein", "tnt"].includes(id)) {
        items = [];
      } else if (id === "iptv_all") {
        if (customItems.length > 0) {
          items = customItems;
        } else {
          items = [];
        }
      } else {
        if (customItems.length === 0 && filteredLocal.length === 0 && !fs.existsSync(filePath)) {
          return { __httpStatus: 404, error: "Catalogue introuvable." };
        }
        items = [...customItems, ...filteredLocal];
      }
    } else if (addon === "adult-addon" && type === "live") {
      if (isKidsReq) {
        items = [];
      } else {
        const [rawAdultChs, iptvAdultChs, adminDisabled] = await Promise.all([
          buildAdultLiveChannelsCatalog().catch(() => []),
          getActiveCustomIptvCatalogItems("adult-channels", { categoryFilter: rawCatFilter }).catch(() => []),
          storeGet("kibangou_disabled_channels", {}).catch(() => ({}))
        ]);
        const dis = adminDisabled || {};
        items = [...(iptvAdultChs || []), ...(rawAdultChs || [])].filter((c) => c && !dis[c.id]);
      }
    } else if (isAdultVodAddon) {
      const seenTitles = new Set();
      for (const iv of iptvVodItems) {
        const key = normVodTitle(iv.name);
        if (key) seenTitles.add(key);
        items.push(iv);
      }
      for (const mv of moviboxItems) {
        const key = normVodTitle(mv.name);
        if (key && seenTitles.has(key)) continue;
        if (key) seenTitles.add(key);
        items.push(mv);
      }
      if (!cursor) {
        const qLower = query ? String(query).toLowerCase().trim() : "";
        for (const loc of localItems) {
          const key = normVodTitle(loc?.name);
          if (key && seenTitles.has(key)) continue;
          if (qLower) {
            const name = (loc.name || "").toLowerCase();
            const desc = (loc.description || "").toLowerCase();
            const cat = (loc.category || loc.group || "").toLowerCase();
            const tags = Array.isArray(loc.tags) ? loc.tags.join(" ").toLowerCase() : "";
            if (!name.includes(qLower) && !desc.includes(qLower) && !cat.includes(qLower) && !tags.includes(qLower)) {
              continue;
            }
          }
          if (key) seenTitles.add(key);
          items.push(loc);
        }
      }
    } else if (isVodAddon) {
      const seenTitles = new Set();
      for (const mv of moviboxItems) {
        const key = normVodTitle(mv.name);
        if (key) seenTitles.add(key);
        items.push(mv);
      }
      for (const iv of iptvVodItems) {
        const key = normVodTitle(iv.name);
        if (key && seenTitles.has(key)) continue;
        if (key) seenTitles.add(key);
        items.push(iv);
      }
      // Conserver uniquement les VODs MoviBox (aucun VOD Vuma/TMDB), sauf pages de curseur suivantes
      if (!cursor) {
        const qLower = query ? String(query).toLowerCase().trim() : "";
        for (const loc of localItems) {
          const locId = String(loc?.id || "");
          if (!locId.startsWith("movibox:")) continue;
          const key = normVodTitle(loc?.name);
          if (key && seenTitles.has(key)) continue;
          if (qLower) {
            const name = (loc.name || "").toLowerCase();
            const desc = (loc.description || "").toLowerCase();
            const cat = (loc.category || loc.group || "").toLowerCase();
            const tags = Array.isArray(loc.tags) ? loc.tags.join(" ").toLowerCase() : "";
            if (!name.includes(qLower) && !desc.includes(qLower) && !cat.includes(qLower) && !tags.includes(qLower)) {
              continue;
            }
          }
          if (key) seenTitles.add(key);
          items.push(loc);
        }
      }
    } else if (localItems.length > 0 || (addon === "adult-addon" && fs.existsSync(filePath))) {
      items = localItems;
    } else {
      return { __httpStatus: 404, error: `Catalog not found: ${filePath}` };
    }

    const catFilter =
      q["filter.category"] ||
      q["filter[category]"] ||
      q.category ||
      sp.get("filter[category]") ||
      sp.get("filter.category") ||
      sp.get("category");

    if (catFilter && !/^(all|tous|tout|toutes)$/i.test(String(catFilter).trim())) {
      const cfLower = String(catFilter).toLowerCase().trim();
      items = items.filter((it) => {
        const cat = (it.category || it.group || "").toLowerCase();
        const name = (it.name || "").toLowerCase();
        const genres = Array.isArray(it.genres) ? it.genres.map((g) => String(g).toLowerCase()) : [];
        const tags = Array.isArray(it.tags) ? it.tags.map((t) => String(t).toLowerCase()) : [];
        return (
          cat.includes(cfLower) ||
          genres.some((g) => g.includes(cfLower)) ||
          tags.some((t) => t.includes(cfLower)) ||
          name.includes(cfLower)
        );
      });
    }

    const countryFilter =
      q["filter.country"] ||
      q["filter[country]"] ||
      q.country ||
      sp.get("filter[country]") ||
      sp.get("filter.country") ||
      sp.get("country");

    if (countryFilter && !/^(all|tous|tout|toutes|tous les pays)$/i.test(String(countryFilter).trim())) {
      const coLower = String(countryFilter).toLowerCase().trim();
      items = items.filter((it) => {
        const country = (it.country || "").toLowerCase();
        const cat = (it.category || it.group || "").toLowerCase();
        const tags = Array.isArray(it.tags) ? it.tags.map((t) => String(t).toLowerCase()) : [];
        return (
          country === coLower ||
          country.includes(coLower) ||
          cat === coLower ||
          tags.some((t) => t === coLower)
        );
      });
    }

    if (query && moviboxItems.length === 0 && iptvVodItems.length === 0) {
      const qLower = String(query).toLowerCase().trim();
      items = items.filter((it) => {
        const name = (it.name || "").toLowerCase();
        const desc = (it.description || "").toLowerCase();
        const cat = (it.category || it.group || "").toLowerCase();
        const tags = Array.isArray(it.tags) ? it.tags.join(" ").toLowerCase() : "";
        return name.includes(qLower) || desc.includes(qLower) || cat.includes(qLower) || tags.includes(qLower);
      });
    }

    if (type === "live" && items.length > 0) {
      const lineupCfg = await getLineupConfig().catch(() => null);
      items = await assignDeterministicChannelNumbers(items, { lineupCfg, persistNew: true });
    }

    const sortBy = (q.sort || sp.get("sort") || "").toLowerCase();
    if (sortBy === "name" || sortBy === "a-z") {
      items = [...items].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "fr"));
    } else if (query && items.length > 1) {
      items = rankCatalogSearchItems(items, query);
    } else if (type === "live" && items.length > 1) {
      items = [...items].sort((a, b) => (Number(a.channelNumber) || 999999) - (Number(b.channelNumber) || 999999));
    }

    if (type === "live" && items.length > 0) {
      items = applyCategoryRulesToItems(items, catCfg);
    }

    // Anti-scraping pagination cap (max 150 items per page, with cursor continuation)
    const maxPerPage = Math.max(10, Math.min(150, Number(q.limit || sp.get("limit")) || 150));
    const pageOffset = cursor.startsWith("page:") ? Math.max(0, parseInt(cursor.slice(5), 10) || 0) : 0;
    if (pageOffset > 0 || items.length > maxPerPage) {
      const nextSliceOffset = pageOffset + maxPerPage;
      const hasMoreSlice = nextSliceOffset < items.length;
      items = items.slice(pageOffset, nextSliceOffset);
      if (hasMoreSlice && !nextCursor) {
        nextCursor = `page:${nextSliceOffset}`;
      }
    }

    if (type === "live" && items.length > 0) {
      items = await enrichLiveItemsBounded(items);
    }

    return { items, ...(nextCursor ? { nextCursor } : {}) };
    };

    const runPromise = computeCatalogPayload();
    if (catCacheKey) {
      CATALOG_RESPONSE_INFLIGHT.set(catCacheKey, runPromise);
    }
    let outPayload;
    try {
      outPayload = await runPromise;
    } finally {
      if (catCacheKey) CATALOG_RESPONSE_INFLIGHT.delete(catCacheKey);
    }
    if (outPayload?.__httpStatus) {
      return res.status(outPayload.__httpStatus).json({ error: outPayload.error });
    }
    if (catCacheKey && Array.isArray(outPayload?.items) && outPayload.items.length > 0) {
      if (CATALOG_RESPONSE_CACHE.size >= MAX_CATALOG_CACHE) {
        CATALOG_RESPONSE_CACHE.delete(CATALOG_RESPONSE_CACHE.keys().next().value);
      }
      CATALOG_RESPONSE_CACHE.set(catCacheKey, { data: outPayload, exp: Date.now() + CATALOG_RESPONSE_TTL_MS });
    }

      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json(outPayload);
  } catch (err) {
    return res.status(500).json({ error: sanitizeErrorForClient(err, "Erreur catalogue.") });
  }
}
