import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { storeGet, storeSet } from "./_store.js";
import { sealOpaqueStreamUrl } from "./_security.js";
import { validatePublicStreamUrl, validatePublicUrlAsync } from "./_streamUtils.js";

export const KEY_IPTV_SOURCES = "kibangou_iptv_sources";
export const KEY_IPTV_CHANNELS_CACHE_PREFIX = "kibangou_iptv_ch_";
export const KEY_IPTV_CATS_PREFIX = "kibangou_iptv_cats_";
export const KEY_CHANNEL_HEALTH = "kibangou_channel_health";
export const KEY_DISABLED_CHANNELS = "kibangou_disabled_channels";

const TMP_CACHE_DIR = path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "kibangou_iptv_cache");
try {
  fs.mkdirSync(TMP_CACHE_DIR, { recursive: true });
} catch {}

const DEFAULT_UA_CHAIN = [
  "IPTVSmartersPro",
  "TiviMate/4.7.0 (Linux; Android 12)",
  "okhttp/4.12.0",
  "VLC/3.0.20 LibVLC/3.0.20"
];

const memChannelsBySource = new Map();
const memVodBySource = new Map();
const memSeriesBySource = new Map();
const memCatsBySource = new Map();
const memSeriesDetailCache = new Map();
const memVodDetailCache = new Map();
const memSourceEpgBySource = new Map();

function makeChannelHash(raw) {
  return crypto.createHash("sha1").update(String(raw || "")).digest("hex").slice(0, 14);
}

function isSeparatorName(name) {
  if (!name) return true;
  const s = String(name).trim();
  if (!s || s.length < 2) return true;
  return /^[✦●★═─\-_*#|\s]+$/.test(s) || (/^[#*=─\-]{3,}/.test(s) && /[─\-*=]{3,}$/.test(s));
}

export function isAdultIptvContent(name = "", group = "", rawFlag = 0) {
  if (String(rawFlag || "") === "1" || rawFlag === true) return true;
  const grp = String(group || "");
  const nm = String(name || "");
  if (/(\badult|\badulte|18\+|\+18|\bxxx\b|\bporn|\berotic|for\s*adults?\b|\bnsfw\b)/i.test(`${grp} ${nm}`)) {
    return true;
  }
  if (/^(xx\s*[:|-]|\[x\]|\[18\+\]|18\+\s*[:|-])/i.test(nm.trim())) {
    return true;
  }
  if (/\b(brazzers|bangbros|reality\s*kings|naughty\s*america|dorcel|playboy\s*tv|hustler\s*tv|penthouse\s*hd|vivid\s*tv|babes\s*tv|redlight\s*hd|private\s*tv|xvideos|pornhub|xnxx)\b/i.test(nm)) {
    return true;
  }
  return false;
}

export function extractXtreamCredentialsFromUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    const username = (u.searchParams.get("username") || "").trim();
    const password = (u.searchParams.get("password") || "").trim();
    if (username && password) {
      return {
        serverUrl: u.origin,
        username,
        password
      };
    }
    const pathMatch = u.pathname.match(/^\/(?:live\/)?([^/]+)\/([^/]+)\/?$/i);
    if (pathMatch && !/\.(m3u8?|ts|xml|gz)$/i.test(pathMatch[2])) {
      return {
        serverUrl: u.origin,
        username: decodeURIComponent(pathMatch[1]),
        password: decodeURIComponent(pathMatch[2])
      };
    }
  } catch {}
  return null;
}

export function getSourceXtreamCreds(sourceObj) {
  if (!sourceObj) return null;
  if (sourceObj.serverUrl && sourceObj.username && sourceObj.password) {
    return {
      serverUrl: String(sourceObj.serverUrl).replace(/\/+$/, ""),
      username: String(sourceObj.username).trim(),
      password: String(sourceObj.password).trim()
    };
  }
  return extractXtreamCredentialsFromUrl(sourceObj.url);
}

export function isIptvSourceActive(src, now = Date.now()) {
  if (!src || typeof src !== "object") return false;
  if (src.enabled === false) return false;
  if (Number(src.expiresAt) > 0 && Number(src.expiresAt) <= now) return false;
  return true;
}

export function computeIptvSourceStatus(src, now = Date.now()) {
  if (!src || typeof src !== "object") return "disabled";
  if (Number(src.expiresAt) > 0 && Number(src.expiresAt) <= now) return "expired";
  if (src.enabled === false) return "disabled";
  return "active";
}

function maskUrlCredentials(rawUrl) {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl);
    if (u.searchParams.has("password")) {
      u.searchParams.set("password", "••••••••");
    }
    if (u.password) u.password = "••••";
    return u.toString();
  } catch {
    return String(rawUrl).replace(/(password=)[^&\s]+/gi, "$1••••••••");
  }
}

export function sanitizeIptvSourceForAdmin(src) {
  if (!src || typeof src !== "object") return null;
  const now = Date.now();
  const expiresAt = Number(src.expiresAt) || 0;
  const remainingMs = expiresAt > 0 ? Math.max(0, expiresAt - now) : null;
  const rawStats = src.stats || {};
  return {
    id: src.id,
    name: src.name || "Source IPTV",
    type: src.type || "m3u_url",
    urlMasked: maskUrlCredentials(src.url || ""),
    hasUrl: Boolean(src.url),
    serverUrl: src.serverUrl || "",
    username: src.username || "",
    hasPassword: Boolean(src.password),
    epgUrl: maskUrlCredentials(src.epgUrl || ""),
    userAgent: src.userAgent || "",
    maxConnections: Math.max(1, Number(src.maxConnections) || 1),
    priority: Math.max(1, Math.min(10, Number(src.priority) || 1)),
    enabled: src.enabled !== false,
    autoCleanDead: src.autoCleanDead !== false,
    importScope: src.importScope || "all",
    includeVod: src.includeVod !== false,
    includeSeries: src.includeSeries !== false,
    includeAdult: src.includeAdult !== false,
    categoryFilter: src.categoryFilter || "",
    status: computeIptvSourceStatus(src, now),
    createdAt: src.createdAt || 0,
    updatedAt: src.updatedAt || 0,
    expiresAt,
    durationHours: Number(src.durationHours) || 0,
    remainingMs,
    hasRawM3u: Boolean(src.m3uContent),
    stats: {
      totalChannels: Number(rawStats.totalChannels) || 0,
      totalVod: Number(rawStats.totalVod) || 0,
      totalSeries: Number(rawStats.totalSeries) || 0,
      totalAdultLive: Number(rawStats.totalAdultLive) || 0,
      totalAdultVod: Number(rawStats.totalAdultVod) || 0,
      totalAdultSeries: Number(rawStats.totalAdultSeries) || 0,
      liveCategoriesCount: Number(rawStats.liveCategoriesCount) || 0,
      vodCategoriesCount: Number(rawStats.vodCategoriesCount) || 0,
      seriesCategoriesCount: Number(rawStats.seriesCategoriesCount) || 0,
      indexedLiveCats: Number(rawStats.indexedLiveCats) || 0,
      indexedVodCats: Number(rawStats.indexedVodCats) || 0,
      indexedSeriesCats: Number(rawStats.indexedSeriesCats) || 0,
      fullIndexed: Boolean(rawStats.fullIndexed),
      onlineCount: Number(rawStats.onlineCount) || 0,
      deadCount: Number(rawStats.deadCount) || 0,
      lastSyncAt: Number(rawStats.lastSyncAt) || 0,
      lastScanAt: Number(rawStats.lastScanAt) || 0,
      lastError: rawStats.lastError || ""
    }
  };
}

export async function listIptvSourcesRaw() {
  const list = await storeGet(KEY_IPTV_SOURCES, []);
  return Array.isArray(list) ? list.filter((s) => s && s.id) : [];
}

export async function saveIptvSourcesRaw(list) {
  const clean = Array.isArray(list) ? list.filter((s) => s && s.id) : [];
  await storeSet(KEY_IPTV_SOURCES, clean);
  return clean;
}

function readGzipDiskJson(filename) {
  try {
    const p = path.join(TMP_CACHE_DIR, filename);
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p);
    const jsonBuf = filename.endsWith(".gz") ? zlib.gunzipSync(raw) : raw;
    return JSON.parse(jsonBuf.toString("utf8"));
  } catch {
    return null;
  }
}

function writeGzipDiskJson(filename, payload) {
  try {
    const p = path.join(TMP_CACHE_DIR, filename);
    const str = JSON.stringify(payload);
    const out = filename.endsWith(".gz") ? zlib.gzipSync(Buffer.from(str, "utf8"), { level: 1 }) : Buffer.from(str, "utf8");
    fs.writeFileSync(p, out);
  } catch {}
}

function readDiskLiveCache(sourceId) {
  const gz = readGzipDiskJson(`src_${sourceId}_live.json.gz`);
  if (gz && Array.isArray(gz.channels)) return gz;
  const legacy = readGzipDiskJson(`src_${sourceId}.json`);
  if (legacy && Array.isArray(legacy.channels)) return legacy;
  return null;
}

function writeDiskLiveCache(sourceId, payload) {
  writeGzipDiskJson(`src_${sourceId}_live.json.gz`, payload);
}

function readDiskVodCache(sourceId) {
  const gz = readGzipDiskJson(`src_${sourceId}_vod.json.gz`);
  return gz && Array.isArray(gz.items) ? gz : null;
}

function writeDiskVodCache(sourceId, payload) {
  writeGzipDiskJson(`src_${sourceId}_vod.json.gz`, payload);
}

function readDiskSeriesCache(sourceId) {
  const gz = readGzipDiskJson(`src_${sourceId}_series.json.gz`);
  return gz && Array.isArray(gz.items) ? gz : null;
}

function writeDiskSeriesCache(sourceId, payload) {
  writeGzipDiskJson(`src_${sourceId}_series.json.gz`, payload);
}

function classifyBouquetTargets(name, group, isAdult = false) {
  if (isAdult) {
    return { targets: ["adult-channels"], canalCategory: "Adulte +18", country: "" };
  }
  const txt = `${name || ""} ${group || ""}`.toLowerCase();
  const targets = ["iptv_all"];
  let canalCategory = "F. Divertissement";
  let country = "";
  const isFrancophoneOrAfrica = /(\bfr\b|france|french|fran[cç]ais|afrique|africa|congo|rdc|cameroun|s[eé]n[eé]gal|ivoire|maroc|alg[eé]rie|tunisie|b[eé]nin|gabon|mali|burkina|togo|guinee|madagascar)/i.test(txt);

  if (isFrancophoneOrAfrica) {
    targets.push("easyplay_live");
  }

  if (/\b(sport|sports|foot|bein|dazn|rmc\s*sport|eurosport|equipe|canal\+\s*(sport|foot|live)|ligue\s*1|supersport|espn|sky\s*sport|tnt\s*sport|ufc|mma|fight|boxe|boxing|pfl|nba|nfl|f1|formule\s*1)\b/i.test(txt)) {
    targets.push("easyplay_sports", "bein");
    if (isFrancophoneOrAfrica || /\b(bein|dazn|canal\+|eurosport|rmc)\b/i.test(txt)) {
      targets.push("canal_congo", "easyplay_live");
    }
    canalCategory = "C. Sport";
  } else if (/\bcanal\+|canal\s*plus\b/i.test(txt)) {
    targets.push("canal_congo", "easyplay_live");
    if (/cine|cinema|grand\s*ecran|box\s*office|action|series/i.test(txt)) canalCategory = "B. Cinéma & Séries";
    else if (/kids|family|jeunesse/i.test(txt)) canalCategory = "E. Jeunesse & Éducation";
    else if (/docs?|decouverte/i.test(txt)) canalCategory = "D. Découverte & Documentaires";
    else canalCategory = "A. Chaînes CANAL+";
  } else if (/\b(congo|brazza|kinshasa|rdc|rtnc|tele\s*congo|drtv|vox\s*tv|b-one|digital\s*congo|rti|crtv|rts|2stv|ortm|africa\s*24|tv5\s*monde\s*afrique|afrique|gabon)\b/i.test(txt)) {
    targets.push("local_channels", "canal_congo", "easyplay_live");
    if (/brazza|tele\s*congo|drtv|vox\s*tv|congo\/gabon/i.test(txt)) country = "Congo-Brazzaville";
    else if (/rdc|kinshasa|rtnc|b-one|digital\s*congo/i.test(txt)) country = "RD Congo";
    else if (/rti|ivoire/i.test(txt)) country = "Côte d'Ivoire";
    else if (/crtv|cameroun|equinoxe|canal\s*2/i.test(txt)) country = "Cameroun";
    else if (/rts|2stv|senegal|tfm/i.test(txt)) country = "Sénégal";
    else if (/maroc|2m|arryadia/i.test(txt)) country = "Maroc";
    else if (/algerie|echourouk|ennahar/i.test(txt)) country = "Algérie";
    else country = "Panafricain & Monde";
  } else if (isFrancophoneOrAfrica && /\b(france\s*[2345]|tf1|m6|arte|w9|tmc|tfx|c8|cstar|bfm|cnews|lci|franceinfo|france\s*24|rfi|euronews|tv5)\b/i.test(txt)) {
    targets.push("canal_congo");
    canalCategory = /bfm|cnews|lci|info|france\s*24|euronews|rfi/i.test(txt) ? "G. Informations" : "F. Divertissement";
  } else if (isFrancophoneOrAfrica && /\b(cine|cinema|ocs|paramount|tcm|warner|syfy|13eme\s*rue|polar|serie|netflix|prime|action|frisson)\b/i.test(txt)) {
    targets.push("canal_congo");
    canalCategory = "B. Cinéma & Séries";
  } else if (isFrancophoneOrAfrica && /\b(gulli|tiji|teletoon|piwi|nickelodeon|cartoon|disney|boomerang|mangas|j-one|boing|jeunesse|kids)\b/i.test(txt)) {
    targets.push("canal_congo");
    canalCategory = "E. Jeunesse & Éducation";
  } else if (isFrancophoneOrAfrica && /\b(planete|ushuaia|national\s*geo|nat\s*geo|discovery|science|histoire|animaux|trek|rmc\s*decouverte|doc)\b/i.test(txt)) {
    targets.push("canal_congo");
    canalCategory = "D. Découverte & Documentaires";
  } else if (isFrancophoneOrAfrica && /\b(trace|mtv|mcm|nrj\s*hits|mezz|melody|musique|music)\b/i.test(txt)) {
    targets.push("canal_congo");
    canalCategory = "H. Musique";
  } else if (isFrancophoneOrAfrica) {
    targets.push("canal_congo");
  }

  return { targets: [...new Set(targets)], canalCategory, country };
}

function matchesImportScope(name, group, scope = "all", customFilter = "", includeAdult = true) {
  const combined = `${group || ""} ${name || ""}`;
  const adult = isAdultIptvContent(name, group);
  if (adult) return includeAdult !== false;

  if (customFilter && String(customFilter).trim()) {
    const tokens = String(customFilter)
      .split(/[,;|]+/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (tokens.length > 0) {
      const low = combined.toLowerCase();
      return tokens.some((tok) => low.includes(tok));
    }
  }

  if (!scope || scope === "all") return true;

  if (scope === "sports_only") {
    return /\b(sport|sports|foot|bein|dazn|rmc|canal\+?\s*(sport|foot|live)|ligue\s*1|eurosport|espn|sky\s*sport|supersport|tnt\s*sport|ufc|mma|boxe|boxing|pfl|nba|nfl|liga|premier\s*league)\b/i.test(combined);
  }

  return /(\bfr\b|france|french|francais|afrique|africa|congo|rdc|cameroun|senegal|ivoire|maroc|algerie|gabon|canal|bein|dazn|rmc|sport|sports|foot|ufc|mma|ppv|boxe|boxing|pfl|eurosport|espn|supersport|tv5|tf1|m6|arte|bfm|cnews|lci|gulli|disney|nat\s*geo|discovery|planete|trace)/i.test(combined);
}

export function parseM3uPlaylist(rawText, sourceObj) {
  const lines = String(rawText || "").split(/\r?\n/);
  const out = [];
  let pendingMeta = null;
  const includeAdult = sourceObj?.includeAdult !== false;
  const scope = sourceObj?.importScope || "all";

  const parseAttr = (header, attrName) => {
    const rx = new RegExp(`${attrName}\\s*=\\s*"([^"]*)"`, "i");
    const m = header.match(rx);
    return m ? m[1].trim() : "";
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const commaIdx = line.lastIndexOf(",");
      const rawName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : "";
      const attrPart = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
      pendingMeta = {
        name: rawName,
        tvgId: parseAttr(attrPart, "tvg-id"),
        tvgName: parseAttr(attrPart, "tvg-name"),
        logo: parseAttr(attrPart, "tvg-logo"),
        group: parseAttr(attrPart, "group-title") || sourceObj.name || "IPTV Direct",
        userAgent: parseAttr(attrPart, "http-user-agent") || ""
      };
      continue;
    }
    if (line.startsWith("#EXTVLCOPT:http-user-agent=") && pendingMeta) {
      pendingMeta.userAgent = line.slice("#EXTVLCOPT:http-user-agent=".length).trim();
      continue;
    }
    if (line.startsWith("#")) continue;

    if (/^https?:\/\//i.test(line)) {
      const safeUrl = validatePublicStreamUrl(line);
      if (!safeUrl) {
        pendingMeta = null;
        continue;
      }
      const meta = pendingMeta || {
        name: `Chaîne ${out.length + 1}`,
        tvgId: "",
        tvgName: "",
        logo: "",
        group: sourceObj.name || "IPTV Direct",
        userAgent: ""
      };
      pendingMeta = null;

      const chName = (meta.name || meta.tvgName || "").trim();
      if (!chName || isSeparatorName(chName)) continue;
      if (/\.(mp4|mkv|avi)(\?|$)/i.test(safeUrl) && /\b(vod|films?|movies?|series?|s\d{2}e\d{2})\b/i.test(`${meta.group} ${chName}`)) {
        continue;
      }
      if (!matchesImportScope(chName, meta.group, scope, sourceObj.categoryFilter, includeAdult)) {
        continue;
      }
      const isAdult = isAdultIptvContent(chName, meta.group);
      const streamKey = makeChannelHash(`${chName}|${safeUrl}`);
      out.push({
        key: streamKey,
        name: chName,
        group: meta.group || "Live TV",
        catId: "",
        tvgId: meta.tvgId || "",
        logo: meta.logo || "",
        streamUrl: safeUrl,
        xtreamStreamId: "",
        isAdult,
        userAgent: meta.userAgent || ""
      });
      if (out.length >= 60000) break;
    }
  }
  return out;
}

function rankCategoryPriority(catName, kind = "live") {
  const u = String(catName || "").toUpperCase();
  if (isAdultIptvContent(u, u)) return 2;
  if (/(\bFR\b|FRANCE|FRENCH|FRAN[CÇ]AIS|\[FR\])/.test(u)) {
    if (/(SPORT|BEIN|CANAL|DAZN|RMC|LIGUE|FOOT|4K|2026|2025|NETFLIX|R[EÉ]CEMMENT)/.test(u)) return 0;
    return 1;
  }
  if (/(AFRIC|AFRIQUE|CONGO|GABON|CAMEROUN|SENEGAL|IVOIRE|MAROC|ALGERIE|CANAL\+?\s*AFR)/.test(u)) return 1;
  if (kind === "live" && /(BEIN|DAZN|UFC|MMA|PPV|BOXE|BOXING|ESPN|SKY\s*SPORT|TNT\s*SPORT|SUPERSPORT|EUROSPORT|SPORTS?\b)/.test(u)) return 3;
  if (/(MULTISUB|NETFLIX|DISNEY|PRIME|APPLE|4K|UHD|ENGLISH|\bUK\b|\bUSA?\b|\bES\b|\bPT\b|\bBE\b|\bCH\b|\bCA\b)/.test(u)) return 4;
  return 8;
}

async function fetchXtreamJsonWithRetry(url, ua, timeoutMs = 18000) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": ua, Accept: "application/json" },
        signal: AbortSignal.timeout(attempt === 0 ? timeoutMs : Math.round(timeoutMs * 1.4))
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      if (attempt === 1) return null;
    }
  }
  return null;
}

function mapRawXtreamLiveItem(st, catMap) {
  const name = String(st?.name || "").trim();
  const sid = String(st?.stream_id || "").trim();
  if (!name || !sid || isSeparatorName(name)) return null;
  const catId = String(st.category_id || "");
  const group = catMap.get(catId) || "Live TV";
  const isAdult = isAdultIptvContent(name, group, st.is_adult);
  return {
    key: `xt_${sid}`,
    name,
    group,
    catId,
    tvgId: String(st.epg_channel_id || "").trim(),
    logo: typeof st.stream_icon === "string" ? st.stream_icon.trim() : "",
    xtreamStreamId: sid,
    isAdult,
    userAgent: ""
  };
}

function mapRawXtreamVodItem(st, catMap) {
  const name = String(st?.name || "").trim();
  const sid = String(st?.stream_id || "").trim();
  if (!name || !sid || isSeparatorName(name)) return null;
  const catId = String(st.category_id || "");
  const group = catMap.get(catId) || "VOD";
  const isAdult = isAdultIptvContent(name, group, st.is_adult);
  const ext = String(st.container_extension || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
  return {
    id: sid,
    n: name,
    c: catId,
    g: group,
    i: typeof st.stream_icon === "string" ? st.stream_icon.trim() : "",
    e: ext,
    r: Number(st.rating) || 0,
    t: st.tmdb ? String(st.tmdb) : "",
    a: isAdult ? 1 : 0,
    ts: Number(st.added) || 0
  };
}

function mapRawXtreamSeriesItem(st, catMap) {
  const name = String(st?.name || "").trim();
  const sid = String(st?.series_id || "").trim();
  if (!name || !sid || isSeparatorName(name)) return null;
  const catId = String(st.category_id || "");
  const group = catMap.get(catId) || "Séries";
  const isAdult = isAdultIptvContent(name, group, st.is_adult);
  return {
    id: sid,
    n: name,
    c: catId,
    g: group,
    i: typeof st.cover === "string" ? st.cover.trim() : "",
    p: typeof st.plot === "string" ? st.plot.slice(0, 260) : "",
    gn: typeof st.genre === "string" ? st.genre.slice(0, 80) : "",
    d: String(st.releaseDate || st.release_date || "").slice(0, 10),
    r: Number(st.rating) || 0,
    t: st.tmdb ? String(st.tmdb) : "",
    a: isAdult ? 1 : 0,
    ts: Number(st.last_modified) || 0
  };
}

async function crawlXtreamCategoriesBatch({ makeApiUrl, ua, action, catsToFetch, catMap, mapperFn, concurrency = 8, timeoutMs = 18000 }) {
  const collected = [];
  const fetchedCatIds = [];
  for (let i = 0; i < catsToFetch.length; i += concurrency) {
    const slice = catsToFetch.slice(i, i + concurrency);
    const batchRes = await Promise.all(
      slice.map(async (cat) => {
        const cid = String(cat.category_id);
        const isAdultCat = isAdultIptvContent(cat.category_name, cat.category_name);
        const arr = await fetchXtreamJsonWithRetry(
          makeApiUrl({ action, category_id: cid }),
          ua,
          isAdultCat ? Math.max(26000, timeoutMs) : timeoutMs
        );
        if (!Array.isArray(arr)) return { cid, ok: false, items: [] };
        const mapped = [];
        for (const raw of arr) {
          const item = mapperFn(raw, catMap);
          if (item) mapped.push(item);
        }
        return { cid, ok: true, items: mapped };
      })
    );
    for (const r of batchRes) {
      if (r.ok) {
        fetchedCatIds.push(r.cid);
        for (const it of r.items) collected.push(it);
      }
    }
  }
  return { items: collected, fetchedCatIds };
}

function mergeByKey(existingList, newList, keyProp) {
  const map = new Map();
  for (const it of Array.isArray(existingList) ? existingList : []) {
    if (it && it[keyProp]) map.set(it[keyProp], it);
  }
  for (const it of Array.isArray(newList) ? newList : []) {
    if (it && it[keyProp]) map.set(it[keyProp], it);
  }
  return [...map.values()];
}

export async function getIptvCategoriesTree(sourceObj) {
  if (!sourceObj?.id) return { live: [], vod: [], series: [] };
  const mem = memCatsBySource.get(sourceObj.id);
  if (mem) return mem;
  const disk = readGzipDiskJson(`src_${sourceObj.id}_cats.json`);
  if (disk && Array.isArray(disk.live)) {
    memCatsBySource.set(sourceObj.id, disk);
    return disk;
  }
  const kv = await storeGet(`${KEY_IPTV_CATS_PREFIX}${sourceObj.id}`, null);
  if (kv && Array.isArray(kv.live)) {
    memCatsBySource.set(sourceObj.id, kv);
    writeGzipDiskJson(`src_${sourceObj.id}_cats.json`, kv);
    return kv;
  }
  return { live: [], vod: [], series: [] };
}

async function authenticateXtreamAndFetchCategories(sourceObj, creds) {
  const baseOrigin = String(creds.serverUrl || "").replace(/\/+$/, "");
  const checkBase = await validatePublicUrlAsync(`${baseOrigin}/player_api.php`);
  if (!checkBase) throw new Error("Serveur Xtream non autorisé (SSRF bloqué).");

  const uaList = [...new Set([sourceObj.userAgent, ...DEFAULT_UA_CHAIN].filter(Boolean))];
  const makeApiUrl = (extra = {}) => {
    const qs = new URLSearchParams({
      username: creds.username,
      password: creds.password,
      ...extra
    });
    return `${baseOrigin}/player_api.php?${qs.toString()}`;
  };

  let workingUa = uaList[0];
  let infoJson = null;
  let lastHttpStatus = 0;
  for (const candidateUa of uaList) {
    const infoRes = await fetch(makeApiUrl(), {
      headers: { "User-Agent": candidateUa, Accept: "application/json" },
      signal: AbortSignal.timeout(9000)
    }).catch(() => null);
    if (!infoRes) continue;
    lastHttpStatus = infoRes.status;
    if (infoRes.ok) {
      infoJson = await infoRes.json().catch(() => null);
      if (infoJson?.user_info) {
        workingUa = candidateUa;
        break;
      }
    }
  }
  if (!infoJson) throw new Error(`Xtream API HTTP ${lastHttpStatus || 502}`);
  const userInfo = infoJson?.user_info || {};
  if (String(userInfo.auth) === "0" || String(userInfo.status || "").toLowerCase() === "expired") {
    throw new Error(`Compte Xtream expiré ou refusé (${userInfo.status || "auth=0"})`);
  }
  if (!sourceObj.userAgent) sourceObj.userAgent = workingUa;

  let providerExpMs = 0;
  if (userInfo.exp_date && /^\d+$/.test(String(userInfo.exp_date))) {
    const rawExp = Number(userInfo.exp_date);
    if (rawExp > 1_000_000_000) {
      providerExpMs = rawExp < 1e12 ? rawExp * 1000 : rawExp;
    }
  }
  const providerMaxConn = Math.max(1, Number(userInfo.max_connections) || Number(sourceObj.maxConnections) || 1);

  const [liveCatsRaw, vodCatsRaw, seriesCatsRaw] = await Promise.all([
    fetchXtreamJsonWithRetry(makeApiUrl({ action: "get_live_categories" }), workingUa, 12000),
    sourceObj.includeVod !== false
      ? fetchXtreamJsonWithRetry(makeApiUrl({ action: "get_vod_categories" }), workingUa, 12000)
      : Promise.resolve([]),
    sourceObj.includeSeries !== false
      ? fetchXtreamJsonWithRetry(makeApiUrl({ action: "get_series_categories" }), workingUa, 12000)
      : Promise.resolve([])
  ]);

  const normCats = (arr, kind) =>
    (Array.isArray(arr) ? arr : [])
      .filter((c) => c && c.category_id)
      .map((c) => ({
        category_id: String(c.category_id),
        category_name: String(c.category_name || kind.toUpperCase()).trim(),
        isAdult: isAdultIptvContent(c.category_name || "", c.category_name || ""),
        kind
      }));

  const catsTree = {
    syncedAt: Date.now(),
    live: normCats(liveCatsRaw, "live"),
    vod: normCats(vodCatsRaw, "vod"),
    series: normCats(seriesCatsRaw, "series")
  };

  memCatsBySource.set(sourceObj.id, catsTree);
  writeGzipDiskJson(`src_${sourceObj.id}_cats.json`, catsTree);
  await storeSet(`${KEY_IPTV_CATS_PREFIX}${sourceObj.id}`, catsTree);

  return {
    baseOrigin,
    workingUa,
    makeApiUrl,
    providerExpMs,
    providerMaxConn,
    catsTree,
    autoEpgUrl: `${baseOrigin}/xmltv.php?username=${encodeURIComponent(creds.username)}&password=${encodeURIComponent(creds.password)}`
  };
}

async function syncViaXtreamApi(sourceObj, creds, opts = {}) {
  const fullScan = Boolean(opts.fullScan);
  const includeAdult = sourceObj.includeAdult !== false;
  const scope = sourceObj.importScope || "all";

  const auth = await authenticateXtreamAndFetchCategories(sourceObj, creds);
  const { workingUa, makeApiUrl, providerExpMs, providerMaxConn, catsTree, autoEpgUrl } = auth;

  const filterCatList = (list) =>
    list.filter((c) => {
      if (c.isAdult && !includeAdult) return false;
      return matchesImportScope(c.category_name, c.category_name, scope, sourceObj.categoryFilter, includeAdult);
    });

  const liveEligible = filterCatList(catsTree.live).sort(
    (a, b) => rankCategoryPriority(a.category_name, "live") - rankCategoryPriority(b.category_name, "live")
  );
  const vodEligible = (sourceObj.includeVod !== false ? filterCatList(catsTree.vod) : []).sort(
    (a, b) => rankCategoryPriority(a.category_name, "vod") - rankCategoryPriority(b.category_name, "vod")
  );
  const seriesEligible = (sourceObj.includeSeries !== false ? filterCatList(catsTree.series) : []).sort(
    (a, b) => rankCategoryPriority(a.category_name, "series") - rankCategoryPriority(b.category_name, "series")
  );

  const liveCatMap = new Map(catsTree.live.map((c) => [c.category_id, c.category_name]));
  const vodCatMap = new Map(catsTree.vod.map((c) => [c.category_id, c.category_name]));
  const serCatMap = new Map(catsTree.series.map((c) => [c.category_id, c.category_name]));

  const pickInitialCats = (eligibleList, maxCount) => {
    if (fullScan) return eligibleList;
    const picked = [];
    const seenCid = new Set();
    if (includeAdult) {
      for (const c of eligibleList) {
        if (c.isAdult && !seenCid.has(c.category_id)) {
          seenCid.add(c.category_id);
          picked.push(c);
        }
      }
    }
    for (const c of eligibleList) {
      if (picked.length >= maxCount && !c.isAdult) break;
      if (!seenCid.has(c.category_id)) {
        seenCid.add(c.category_id);
        picked.push(c);
      }
    }
    return picked;
  };

  const targetLiveCats = pickInitialCats(liveEligible, Number(opts.maxLiveCats) || 85);
  const targetVodCats = pickInitialCats(vodEligible, Number(opts.maxVodCats) || 28);
  const targetSeriesCats = pickInitialCats(seriesEligible, Number(opts.maxSeriesCats) || 22);

  const conc = fullScan ? 10 : 8;
  const liveCrawl = await crawlXtreamCategoriesBatch({
    makeApiUrl,
    ua: workingUa,
    action: "get_live_streams",
    catsToFetch: targetLiveCats,
    catMap: liveCatMap,
    mapperFn: mapRawXtreamLiveItem,
    concurrency: conc,
    timeoutMs: 18000
  });

  const vodCrawl = targetVodCats.length > 0
    ? await crawlXtreamCategoriesBatch({
        makeApiUrl,
        ua: workingUa,
        action: "get_vod_streams",
        catsToFetch: targetVodCats,
        catMap: vodCatMap,
        mapperFn: mapRawXtreamVodItem,
        concurrency: conc,
        timeoutMs: 22000
      })
    : { items: [], fetchedCatIds: [] };

  const seriesCrawl = targetSeriesCats.length > 0
    ? await crawlXtreamCategoriesBatch({
        makeApiUrl,
        ua: workingUa,
        action: "get_series",
        catsToFetch: targetSeriesCats,
        catMap: serCatMap,
        mapperFn: mapRawXtreamSeriesItem,
        concurrency: conc,
        timeoutMs: 20000
      })
    : { items: [], fetchedCatIds: [] };

  const prevLive = !fullScan ? readDiskLiveCache(sourceObj.id) : null;
  const prevVod = !fullScan ? readDiskVodCache(sourceObj.id) : null;
  const prevSer = !fullScan ? readDiskSeriesCache(sourceObj.id) : null;

  const mergedLive = (fullScan ? liveCrawl.items : mergeByKey(prevLive?.channels, liveCrawl.items, "key"))
    .filter((c) => includeAdult || !c.isAdult);
  const mergedVod = (fullScan ? vodCrawl.items : mergeByKey(prevVod?.items, vodCrawl.items, "id"))
    .filter((v) => includeAdult || !v.a);
  const mergedSeries = (fullScan ? seriesCrawl.items : mergeByKey(prevSer?.items, seriesCrawl.items, "id"))
    .filter((s) => includeAdult || !s.a);

  const indexedLiveSet = new Set([...(prevLive?.indexedCatIds || []), ...liveCrawl.fetchedCatIds]);
  const indexedVodSet = new Set([...(prevVod?.indexedCatIds || []), ...vodCrawl.fetchedCatIds]);
  const indexedSerSet = new Set([...(prevSer?.indexedCatIds || []), ...seriesCrawl.fetchedCatIds]);

  const now = Date.now();
  const livePayload = {
    sourceId: sourceObj.id,
    syncedAt: now,
    indexedCatIds: [...indexedLiveSet],
    channels: mergedLive
  };
  const vodPayload = {
    sourceId: sourceObj.id,
    syncedAt: now,
    indexedCatIds: [...indexedVodSet],
    items: mergedVod
  };
  const serPayload = {
    sourceId: sourceObj.id,
    syncedAt: now,
    indexedCatIds: [...indexedSerSet],
    items: mergedSeries
  };

  memChannelsBySource.set(sourceObj.id, livePayload);
  memVodBySource.set(sourceObj.id, vodPayload);
  memSeriesBySource.set(sourceObj.id, serPayload);

  writeDiskLiveCache(sourceObj.id, livePayload);
  writeDiskVodCache(sourceObj.id, vodPayload);
  writeDiskSeriesCache(sourceObj.id, serPayload);

  return {
    channels: mergedLive,
    vodItems: mergedVod,
    seriesItems: mergedSeries,
    catsTree,
    indexedLiveCats: indexedLiveSet.size,
    indexedVodCats: indexedVodSet.size,
    indexedSeriesCats: indexedSerSet.size,
    fullIndexed:
      indexedLiveSet.size >= liveEligible.length &&
      indexedVodSet.size >= vodEligible.length &&
      indexedSerSet.size >= seriesEligible.length,
    providerExpMs,
    providerMaxConn,
    autoEpgUrl
  };
}

function updateSourceStatsFromCaches(sourceObj, { channels, vodItems, seriesItems, catsTree, indexedLiveCats, indexedVodCats, indexedSeriesCats, fullIndexed }) {
  const liveArr = Array.isArray(channels) ? channels : [];
  const vodArr = Array.isArray(vodItems) ? vodItems : [];
  const serArr = Array.isArray(seriesItems) ? seriesItems : [];

  const totalAdultLive = liveArr.reduce((acc, c) => acc + (c?.isAdult ? 1 : 0), 0);
  const totalAdultVod = vodArr.reduce((acc, v) => acc + (v?.a ? 1 : 0), 0);
  const totalAdultSeries = serArr.reduce((acc, s) => acc + (s?.a ? 1 : 0), 0);

  sourceObj.stats = {
    ...(sourceObj.stats || {}),
    totalChannels: liveArr.length,
    totalVod: vodArr.length,
    totalSeries: serArr.length,
    totalAdultLive,
    totalAdultVod,
    totalAdultSeries,
    liveCategoriesCount: catsTree?.live?.length || sourceObj.stats?.liveCategoriesCount || 0,
    vodCategoriesCount: catsTree?.vod?.length || sourceObj.stats?.vodCategoriesCount || 0,
    seriesCategoriesCount: catsTree?.series?.length || sourceObj.stats?.seriesCategoriesCount || 0,
    indexedLiveCats: indexedLiveCats ?? sourceObj.stats?.indexedLiveCats ?? 0,
    indexedVodCats: indexedVodCats ?? sourceObj.stats?.indexedVodCats ?? 0,
    indexedSeriesCats: indexedSeriesCats ?? sourceObj.stats?.indexedSeriesCats ?? 0,
    fullIndexed: Boolean(fullIndexed),
    lastSyncAt: Date.now(),
    lastError: ""
  };
}

export async function syncIptvSource(sourceObj, opts = {}) {
  if (!sourceObj || !sourceObj.id) throw new Error("Source invalide.");
  if (!sourceObj.importScope) sourceObj.importScope = "all";
  if (sourceObj.includeVod === undefined) sourceObj.includeVod = true;
  if (sourceObj.includeSeries === undefined) sourceObj.includeSeries = true;
  if (sourceObj.includeAdult === undefined) sourceObj.includeAdult = true;

  const ua = sourceObj.userAgent || DEFAULT_UA_CHAIN[0];
  let channels = [];
  let vodItems = [];
  let seriesItems = [];
  let catsTree = null;
  let indexedMeta = {};
  let providerExpMs = 0;
  let providerMaxConn = Math.max(1, Number(sourceObj.maxConnections) || 1);
  let autoEpgUrl = "";
  let syncError = "";

  const creds = getSourceXtreamCreds(sourceObj);

  if (creds) {
    try {
      const xtData = await syncViaXtreamApi(sourceObj, creds, opts);
      channels = xtData.channels;
      vodItems = xtData.vodItems;
      seriesItems = xtData.seriesItems;
      catsTree = xtData.catsTree;
      indexedMeta = {
        indexedLiveCats: xtData.indexedLiveCats,
        indexedVodCats: xtData.indexedVodCats,
        indexedSeriesCats: xtData.indexedSeriesCats,
        fullIndexed: xtData.fullIndexed
      };
      providerExpMs = xtData.providerExpMs;
      providerMaxConn = xtData.providerMaxConn;
      autoEpgUrl = xtData.autoEpgUrl;
      sourceObj.serverUrl = creds.serverUrl;
      sourceObj.username = creds.username;
      sourceObj.password = creds.password;
    } catch (err) {
      syncError = String(err?.message || err);
    }
  }

  if (channels.length === 0 && sourceObj.m3uContent) {
    channels = parseM3uPlaylist(sourceObj.m3uContent, sourceObj);
    syncError = "";
  }

  if (channels.length === 0 && sourceObj.url && !creds) {
    const safeM3uUrl = await validatePublicUrlAsync(sourceObj.url);
    if (!safeM3uUrl) throw new Error("URL M3U refusée par la protection SSRF.");
    const m3uRes = await fetch(safeM3uUrl, {
      headers: { "User-Agent": ua, Accept: "*/*" },
      signal: AbortSignal.timeout(25000)
    });
    if (!m3uRes.ok) {
      throw new Error(syncError || `Échec téléchargement M3U (HTTP ${m3uRes.status})`);
    }
    const rawM3u = await m3uRes.text();
    if (!rawM3u.includes("#EXTM3U") && !/^https?:\/\//m.test(rawM3u)) {
      throw new Error("Le lien fourni ne renvoie pas une liste M3U valide.");
    }
    channels = parseM3uPlaylist(rawM3u, sourceObj);
    syncError = "";
  }

  if (channels.length === 0 && syncError) {
    throw new Error(syncError);
  }

  if (!sourceObj.epgUrl && autoEpgUrl) {
    sourceObj.epgUrl = autoEpgUrl;
  }
  if (providerExpMs > Date.now() && (!sourceObj.expiresAt || providerExpMs < sourceObj.expiresAt)) {
    sourceObj.expiresAt = providerExpMs;
  }
  if (providerMaxConn >= 1 && !sourceObj.userLockedConnections) {
    sourceObj.maxConnections = providerMaxConn;
  }

  if (!creds) {
    const cachePayload = {
      sourceId: sourceObj.id,
      syncedAt: Date.now(),
      indexedCatIds: [],
      channels
    };
    memChannelsBySource.set(sourceObj.id, cachePayload);
    writeDiskLiveCache(sourceObj.id, cachePayload);
  }

  const familyPreview = channels.filter((c) => !c.isAdult).slice(0, 800);
  const adultPreview = channels.filter((c) => c.isAdult).slice(0, 200);
  await storeSet(`${KEY_IPTV_CHANNELS_CACHE_PREFIX}${sourceObj.id}`, {
    syncedAt: Date.now(),
    channels: [...familyPreview, ...adultPreview]
  });

  updateSourceStatsFromCaches(sourceObj, {
    channels,
    vodItems,
    seriesItems,
    catsTree,
    ...indexedMeta
  });

  return { channels, vodItems, seriesItems, source: sourceObj };
}

export async function syncIptvSourceCategoryBatch(sourceObj, { kind = "live", offset = 0, limit = 45 } = {}) {
  const creds = getSourceXtreamCreds(sourceObj);
  if (!creds) {
    const res = await syncIptvSource(sourceObj);
    return { done: true, nextOffset: 0, totalCategories: 0, source: res.source };
  }
  let catsTree = await getIptvCategoriesTree(sourceObj);
  const baseOrigin = String(creds.serverUrl || "").replace(/\/+$/, "");
  const ua = sourceObj.userAgent || DEFAULT_UA_CHAIN[0];
  const makeApiUrl = (extra = {}) => {
    const qs = new URLSearchParams({
      username: creds.username,
      password: creds.password,
      ...extra
    });
    return `${baseOrigin}/player_api.php?${qs.toString()}`;
  };

  if (!catsTree.live.length && !catsTree.vod.length) {
    const auth = await authenticateXtreamAndFetchCategories(sourceObj, creds);
    catsTree = auth.catsTree;
  }

  const targetKind = ["live", "vod", "series"].includes(kind) ? kind : "live";
  const allList = catsTree[targetKind] || [];
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(5, Math.min(80, Number(limit) || 45));
  const slice = allList.slice(safeOffset, safeOffset + safeLimit);
  const catMap = new Map(allList.map((c) => [c.category_id, c.category_name]));

  const actionMap = {
    live: "get_live_streams",
    vod: "get_vod_streams",
    series: "get_series"
  };
  const mapperMap = {
    live: mapRawXtreamLiveItem,
    vod: mapRawXtreamVodItem,
    series: mapRawXtreamSeriesItem
  };

  const crawled = await crawlXtreamCategoriesBatch({
    makeApiUrl,
    ua,
    action: actionMap[targetKind],
    catsToFetch: slice,
    catMap,
    mapperFn: mapperMap[targetKind],
    concurrency: 10,
    timeoutMs: 22000
  });

  const liveCache = memChannelsBySource.get(sourceObj.id) || readDiskLiveCache(sourceObj.id) || { sourceId: sourceObj.id, syncedAt: Date.now(), indexedCatIds: [], channels: [] };
  const vodCache = memVodBySource.get(sourceObj.id) || readDiskVodCache(sourceObj.id) || { sourceId: sourceObj.id, syncedAt: Date.now(), indexedCatIds: [], items: [] };
  const serCache = memSeriesBySource.get(sourceObj.id) || readDiskSeriesCache(sourceObj.id) || { sourceId: sourceObj.id, syncedAt: Date.now(), indexedCatIds: [], items: [] };

  if (targetKind === "live") {
    liveCache.channels = mergeByKey(liveCache.channels, crawled.items, "key");
    liveCache.indexedCatIds = [...new Set([...(liveCache.indexedCatIds || []), ...crawled.fetchedCatIds])];
    liveCache.syncedAt = Date.now();
    memChannelsBySource.set(sourceObj.id, liveCache);
    writeDiskLiveCache(sourceObj.id, liveCache);
  } else if (targetKind === "vod") {
    vodCache.items = mergeByKey(vodCache.items, crawled.items, "id");
    vodCache.indexedCatIds = [...new Set([...(vodCache.indexedCatIds || []), ...crawled.fetchedCatIds])];
    vodCache.syncedAt = Date.now();
    memVodBySource.set(sourceObj.id, vodCache);
    writeDiskVodCache(sourceObj.id, vodCache);
  } else {
    serCache.items = mergeByKey(serCache.items, crawled.items, "id");
    serCache.indexedCatIds = [...new Set([...(serCache.indexedCatIds || []), ...crawled.fetchedCatIds])];
    serCache.syncedAt = Date.now();
    memSeriesBySource.set(sourceObj.id, serCache);
    writeDiskSeriesCache(sourceObj.id, serCache);
  }

  const nextOffset = safeOffset + slice.length;
  const done = nextOffset >= allList.length;

  updateSourceStatsFromCaches(sourceObj, {
    channels: liveCache.channels,
    vodItems: vodCache.items,
    seriesItems: serCache.items,
    catsTree,
    indexedLiveCats: (liveCache.indexedCatIds || []).length,
    indexedVodCats: (vodCache.indexedCatIds || []).length,
    indexedSeriesCats: (serCache.indexedCatIds || []).length,
    fullIndexed:
      (liveCache.indexedCatIds || []).length >= catsTree.live.length &&
      (vodCache.indexedCatIds || []).length >= catsTree.vod.length &&
      (serCache.indexedCatIds || []).length >= catsTree.series.length
  });

  return {
    kind: targetKind,
    done,
    nextOffset,
    totalCategories: allList.length,
    fetchedInBatch: crawled.items.length,
    source: sourceObj
  };
}

export async function ensureXtreamCategoryHydrated(sourceObj, kind, categoryQuery) {
  if (!sourceObj?.id || !categoryQuery || categoryQuery === "all") return;
  const creds = getSourceXtreamCreds(sourceObj);
  if (!creds) return;
  const catsTree = await getIptvCategoriesTree(sourceObj);
  const list = catsTree[kind] || [];
  if (!list.length) return;

  const qLower = String(categoryQuery).trim().toLowerCase();
  const matching = list.filter(
    (c) => c.category_id === qLower || c.category_name.toLowerCase() === qLower || c.category_name.toLowerCase().includes(qLower)
  ).slice(0, 4);
  if (!matching.length) return;

  const cacheGetter = kind === "live" ? readDiskLiveCache : (kind === "vod" ? readDiskVodCache : readDiskSeriesCache);
  const memMap = kind === "live" ? memChannelsBySource : (kind === "vod" ? memVodBySource : memSeriesBySource);
  const curCache = memMap.get(sourceObj.id) || cacheGetter(sourceObj.id);
  const alreadySet = new Set(curCache?.indexedCatIds || []);
  const missing = matching.filter((c) => !alreadySet.has(c.category_id));
  if (!missing.length) return;

  const baseOrigin = String(creds.serverUrl || "").replace(/\/+$/, "");
  const ua = sourceObj.userAgent || DEFAULT_UA_CHAIN[0];
  const makeApiUrl = (extra = {}) => {
    const qs = new URLSearchParams({ username: creds.username, password: creds.password, ...extra });
    return `${baseOrigin}/player_api.php?${qs.toString()}`;
  };
  const catMap = new Map(list.map((c) => [c.category_id, c.category_name]));
  const action = kind === "live" ? "get_live_streams" : (kind === "vod" ? "get_vod_streams" : "get_series");
  const mapperFn = kind === "live" ? mapRawXtreamLiveItem : (kind === "vod" ? mapRawXtreamVodItem : mapRawXtreamSeriesItem);

  const crawled = await crawlXtreamCategoriesBatch({
    makeApiUrl,
    ua,
    action,
    catsToFetch: missing,
    catMap,
    mapperFn,
    concurrency: 4,
    timeoutMs: 20000
  });

  if (!crawled.items.length) return;
  if (kind === "live") {
    const base = curCache || { sourceId: sourceObj.id, syncedAt: Date.now(), indexedCatIds: [], channels: [] };
    base.channels = mergeByKey(base.channels, crawled.items, "key");
    base.indexedCatIds = [...new Set([...(base.indexedCatIds || []), ...crawled.fetchedCatIds])];
    memChannelsBySource.set(sourceObj.id, base);
    writeDiskLiveCache(sourceObj.id, base);
  } else if (kind === "vod") {
    const base = curCache || { sourceId: sourceObj.id, syncedAt: Date.now(), indexedCatIds: [], items: [] };
    base.items = mergeByKey(base.items, crawled.items, "id");
    base.indexedCatIds = [...new Set([...(base.indexedCatIds || []), ...crawled.fetchedCatIds])];
    memVodBySource.set(sourceObj.id, base);
    writeDiskVodCache(sourceObj.id, base);
  } else {
    const base = curCache || { sourceId: sourceObj.id, syncedAt: Date.now(), indexedCatIds: [], items: [] };
    base.items = mergeByKey(base.items, crawled.items, "id");
    base.indexedCatIds = [...new Set([...(base.indexedCatIds || []), ...crawled.fetchedCatIds])];
    memSeriesBySource.set(sourceObj.id, base);
    writeDiskSeriesCache(sourceObj.id, base);
  }
}

export async function getChannelsForIptvSource(sourceObj, { autoSyncIfEmpty = true } = {}) {
  if (!sourceObj || !sourceObj.id) return [];
  const mem = memChannelsBySource.get(sourceObj.id);
  if (mem && Date.now() - mem.syncedAt < 6 * 3600_000 && Array.isArray(mem.channels) && mem.channels.length > 0) {
    return mem.channels;
  }
  const disk = readDiskLiveCache(sourceObj.id);
  if (disk && Date.now() - disk.syncedAt < 12 * 3600_000 && disk.channels.length > 0) {
    memChannelsBySource.set(sourceObj.id, disk);
    return disk.channels;
  }
  const kvCached = await storeGet(`${KEY_IPTV_CHANNELS_CACHE_PREFIX}${sourceObj.id}`, null);
  if (kvCached && Array.isArray(kvCached.channels) && kvCached.channels.length > 0) {
    const hydrated = { sourceId: sourceObj.id, syncedAt: kvCached.syncedAt || Date.now(), indexedCatIds: [], channels: kvCached.channels };
    memChannelsBySource.set(sourceObj.id, hydrated);
    return kvCached.channels;
  }
  if (autoSyncIfEmpty) {
    try {
      const synced = await syncIptvSource(sourceObj);
      return synced.channels;
    } catch {
      return [];
    }
  }
  return [];
}

export async function getVodForIptvSource(sourceObj, { autoSyncIfEmpty = false } = {}) {
  if (!sourceObj?.id || sourceObj.includeVod === false) return [];
  const mem = memVodBySource.get(sourceObj.id);
  if (mem && Array.isArray(mem.items) && mem.items.length > 0) return mem.items;
  const disk = readDiskVodCache(sourceObj.id);
  if (disk && Array.isArray(disk.items) && disk.items.length > 0) {
    memVodBySource.set(sourceObj.id, disk);
    return disk.items;
  }
  if (autoSyncIfEmpty) {
    try {
      const s = await syncIptvSource(sourceObj);
      return s.vodItems || [];
    } catch {}
  }
  return [];
}

export async function getSeriesForIptvSource(sourceObj, { autoSyncIfEmpty = false } = {}) {
  if (!sourceObj?.id || sourceObj.includeSeries === false) return [];
  const mem = memSeriesBySource.get(sourceObj.id);
  if (mem && Array.isArray(mem.items) && mem.items.length > 0) return mem.items;
  const disk = readDiskSeriesCache(sourceObj.id);
  if (disk && Array.isArray(disk.items) && disk.items.length > 0) {
    memSeriesBySource.set(sourceObj.id, disk);
    return disk.items;
  }
  if (autoSyncIfEmpty) {
    try {
      const s = await syncIptvSource(sourceObj);
      return s.seriesItems || [];
    } catch {}
  }
  return [];
}

function normalizeImageForClient(rawImg, fallback = "/logo.webp") {
  if (!rawImg || typeof rawImg !== "string") return fallback;
  const trimmed = rawImg.trim();
  if (!/^https?:\/\//i.test(trimmed)) return fallback;
  if (/^https:\/\/image\.tmdb\.org\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("http://")) return `/api/proxy?url=${encodeURIComponent(trimmed)}`;
  return trimmed;
}

function buildVumaChannelFromIptv(sourceObj, ch, bouquetId = "") {
  const isAdult = Boolean(ch.isAdult) || isAdultIptvContent(ch.name, ch.group);
  const fullId = `iptv:${sourceObj.id}:${ch.key}`;
  const safeLogo = normalizeImageForClient(ch.logo, "/logo.webp");
  const meta = classifyBouquetTargets(ch.name, ch.group, isAdult);
  const category = isAdult
    ? (ch.group || "Chaînes TV +18")
    : (bouquetId === "canal_congo" ? meta.canalCategory : (ch.group || sourceObj.name || "Direct HD"));
  const tokenPrefix = isAdult ? "iptv-adult-src" : "iptv-src";
  const playUrl = `https://kibangoutv.online/live/play/${tokenPrefix}:${encodeURIComponent(sourceObj.id)}:${encodeURIComponent(ch.key)}`;

  return {
    id: fullId,
    key: fullId,
    iptvSourceId: sourceObj.id,
    iptvSourceName: sourceObj.name || "IPTV",
    iptvChannelKey: ch.key,
    xtreamStreamId: ch.xtreamStreamId || "",
    name: ch.name,
    type: "live",
    isAdult,
    category,
    group: ch.group || category,
    ...(meta.country ? { country: meta.country } : {}),
    ids: ch.tvgId ? { tvg: ch.tvgId } : {},
    url: playUrl,
    src: isAdult ? "adult-channels" : (bouquetId || "easyplay_live"),
    images: { logo: safeLogo, poster: safeLogo },
    logo: safeLogo,
    tags: isAdult
      ? ["Adulte +18", ch.group || "Live +18", "Direct HD"]
      : [ch.group || "Live TV", sourceObj.name || "IPTV Direct"]
  };
}

export async function getActiveCustomIptvCatalogItems(bouquetId = "easyplay_live", { categoryFilter = "" } = {}) {
  const [sources, disabledRaw, healthRaw] = await Promise.all([
    listIptvSourcesRaw(),
    storeGet(KEY_DISABLED_CHANNELS, {}),
    storeGet(KEY_CHANNEL_HEALTH, { channels: [] })
  ]);
  const now = Date.now();
  const activeSources = sources
    .filter((s) => isIptvSourceActive(s, now))
    .sort((a, b) => (Number(a.priority) || 1) - (Number(b.priority) || 1));

  if (activeSources.length === 0) return [];

  const disabledMap = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
  const deadSet = new Set();
  for (const hc of Array.isArray(healthRaw?.channels) ? healthRaw.channels : []) {
    if (hc && hc.status === "dead" && !hc.kept) deadSet.add(hc.id);
  }

  const wantAdult = bouquetId === "adult-channels";
  const specificSrcId = String(bouquetId || "").startsWith("iptv_src_") ? String(bouquetId).slice("iptv_src_".length) : "";
  const out = [];
  const seenIds = new Set();

  for (const src of activeSources) {
    if (specificSrcId && src.id !== specificSrcId) continue;
    if (wantAdult && src.includeAdult === false) continue;
    if (categoryFilter) {
      await ensureXtreamCategoryHydrated(src, "live", categoryFilter).catch(() => {});
    }
    const chList = await getChannelsForIptvSource(src, { autoSyncIfEmpty: true });
    for (const ch of chList) {
      const chAdult = Boolean(ch.isAdult) || isAdultIptvContent(ch.name, ch.group);
      if (wantAdult !== chAdult) continue;

      const fullId = `iptv:${src.id}:${ch.key}`;
      if (seenIds.has(fullId) || disabledMap[fullId]) continue;
      if (src.autoCleanDead !== false && deadSet.has(fullId)) continue;

      if (!wantAdult && !specificSrcId) {
        const meta = classifyBouquetTargets(ch.name, ch.group, false);
        if (bouquetId !== "all" && bouquetId !== "iptv_all" && !meta.targets.includes(bouquetId)) continue;
      }

      seenIds.add(fullId);
      out.push(buildVumaChannelFromIptv(src, ch, bouquetId));
    }
  }
  return out;
}

function mapCompactVodToVumaItem(src, v) {
  const isAdult = Boolean(v.a) || isAdultIptvContent(v.n, v.g);
  const prefix = isAdult ? "iptv-avod" : "iptv-vod";
  const ext = v.e || "mp4";
  const poster = normalizeImageForClient(v.i, "/logo.webp");
  const yearMatch = String(v.n || "").match(/\((\d{4})\)/);
  return {
    id: `${prefix}:${src.id}:${v.id}:${ext}`,
    type: "video",
    name: v.n,
    category: v.g || (isAdult ? "Films Adultes +18" : "Films IPTV"),
    group: v.g || "Films",
    genres: [v.g || (isAdult ? "Adulte +18" : "Cinéma")],
    tags: isAdult ? ["Adulte +18", v.g || "VOD +18"] : [v.g || "VOD HD", src.name || "IPTV"],
    ...(yearMatch ? { releaseDate: yearMatch[1] } : {}),
    ...(v.r > 0 ? { ratings: { tmdb: Number(v.r) } } : {}),
    ...(v.t ? { ids: { tmdb: String(v.t) } } : {}),
    images: { poster, backdrops: poster !== "/logo.webp" ? [poster] : [] }
  };
}

function mapCompactSeriesToVumaItem(src, s) {
  const isAdult = Boolean(s.a) || isAdultIptvContent(s.n, s.g);
  const prefix = isAdult ? "iptv-aser" : "iptv-ser";
  const poster = normalizeImageForClient(s.i, "/logo.webp");
  return {
    id: `${prefix}:${src.id}:${s.id}`,
    type: "series",
    name: s.n,
    ...(s.p ? { description: s.p } : {}),
    category: s.g || "Séries IPTV",
    group: s.g || "Séries",
    genres: s.gn ? s.gn.split(/[,/]/).map((x) => x.trim()).filter(Boolean) : [s.g || "Séries"],
    tags: [s.g || "Séries HD", src.name || "IPTV"],
    ...(s.d ? { releaseDate: s.d } : {}),
    ...(s.r > 0 ? { ratings: { tmdb: Number(s.r) } } : {}),
    ...(s.t ? { ids: { tmdb: String(s.t) } } : {}),
    images: { poster, backdrops: poster !== "/logo.webp" ? [poster] : [] }
  };
}

export async function queryActiveCustomIptvVodCatalog({
  kind = "vod",
  frenchOnly = false,
  adultOnly = false,
  categoryFilter = "",
  query = "",
  offset = 0,
  limit = 100
} = {}) {
  const sources = (await listIptvSourcesRaw())
    .filter((s) => isIptvSourceActive(s))
    .sort((a, b) => (Number(a.priority) || 1) - (Number(b.priority) || 1));
  if (!sources.length) return { items: [], total: 0, nextOffset: null, categories: [] };

  const qLower = String(query || "").trim().toLowerCase();
  const catLower = categoryFilter && !/^(all|tous|tout|toutes)$/i.test(categoryFilter)
    ? String(categoryFilter).trim().toLowerCase()
    : "";

  const matched = [];
  const categoryNames = new Set();

  for (const src of sources) {
    if (adultOnly && src.includeAdult === false) continue;
    if (kind === "vod" && src.includeVod === false) continue;
    if (kind === "series" && src.includeSeries === false) continue;

    if (catLower) {
      await ensureXtreamCategoryHydrated(src, kind === "series" ? "series" : "vod", catLower).catch(() => {});
    } else if (adultOnly && kind === "vod") {
      await ensureXtreamCategoryHydrated(src, "vod", "adult").catch(() => {});
    }

    const catsTree = await getIptvCategoriesTree(src);
    for (const c of (kind === "series" ? catsTree.series : catsTree.vod) || []) {
      if (Boolean(c.isAdult) === Boolean(adultOnly)) {
        categoryNames.add(c.category_name);
      }
    }

    const list = kind === "series"
      ? await getSeriesForIptvSource(src, { autoSyncIfEmpty: false })
      : await getVodForIptvSource(src, { autoSyncIfEmpty: false });

    for (const raw of list) {
      const itemAdult = Boolean(raw.a) || isAdultIptvContent(raw.n, raw.g);
      if (Boolean(adultOnly) !== itemAdult) continue;
      if (frenchOnly && !/(\bfr\b|french|fran[cç]ais|\[fr\]|vf|vostfr|multisub)/i.test(`${raw.g} ${raw.n}`)) {
        continue;
      }
      if (catLower && !String(raw.g || "").toLowerCase().includes(catLower)) {
        continue;
      }
      if (qLower && !`${raw.n || ""} ${raw.g || ""} ${raw.p || ""}`.toLowerCase().includes(qLower)) {
        continue;
      }
      matched.push({ src, raw });
    }
  }

  if (!qLower) {
    matched.sort((a, b) => {
      const aFr = /(\bfr\b|french|\[fr\])/i.test(`${a.raw.g} ${a.raw.n}`) ? 1 : 0;
      const bFr = /(\bfr\b|french|\[fr\])/i.test(`${b.raw.g} ${b.raw.n}`) ? 1 : 0;
      if (aFr !== bFr) return bFr - aFr;
      return (b.raw.ts || 0) - (a.raw.ts || 0);
    });
  }

  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(10, Math.min(150, Number(limit) || 100));
  const pageSlice = matched.slice(safeOffset, safeOffset + safeLimit);
  const items = pageSlice.map(({ src, raw }) =>
    kind === "series" ? mapCompactSeriesToVumaItem(src, raw) : mapCompactVodToVumaItem(src, raw)
  );
  const nextOffset = safeOffset + safeLimit < matched.length ? safeOffset + safeLimit : null;

  return {
    items,
    total: matched.length,
    nextOffset,
    categories: [...categoryNames]
  };
}

export async function removeChannelsFromIptvCache(channelIds = []) {
  const bySource = new Map();
  for (const cid of Array.isArray(channelIds) ? channelIds : []) {
    const s = String(cid || "").trim();
    if (!s.startsWith("iptv:")) continue;
    const parts = s.split(":");
    const srcId = parts[1];
    const chKey = parts.slice(2).join(":");
    if (!srcId || !chKey) continue;
    if (!bySource.has(srcId)) bySource.set(srcId, new Set());
    bySource.get(srcId).add(chKey);
  }
  if (bySource.size === 0) return 0;

  const sources = await listIptvSourcesRaw();
  let removed = 0;
  let sourcesDirty = false;
  for (const [srcId, keySet] of bySource.entries()) {
    const src = sources.find((x) => x.id === srcId);
    const cache = memChannelsBySource.get(srcId) || readDiskLiveCache(srcId);
    if (cache && Array.isArray(cache.channels)) {
      const before = cache.channels.length;
      cache.channels = cache.channels.filter((c) => !keySet.has(c.key));
      removed += Math.max(0, before - cache.channels.length);
      memChannelsBySource.set(srcId, cache);
      writeDiskLiveCache(srcId, cache);
      if (src) {
        src.stats = {
          ...(src.stats || {}),
          totalChannels: cache.channels.length,
          totalAdultLive: cache.channels.reduce((acc, c) => acc + (c?.isAdult ? 1 : 0), 0)
        };
        sourcesDirty = true;
      }
    }
    const kvCached = await storeGet(`${KEY_IPTV_CHANNELS_CACHE_PREFIX}${srcId}`, null);
    if (kvCached && Array.isArray(kvCached.channels)) {
      kvCached.channels = kvCached.channels.filter((c) => !keySet.has(c.key));
      await storeSet(`${KEY_IPTV_CHANNELS_CACHE_PREFIX}${srcId}`, kvCached);
    }
  }
  if (sourcesDirty) {
    await saveIptvSourcesRaw(sources);
  }
  return removed;
}

export async function getPlatformIptvTotals() {
  const sources = (await listIptvSourcesRaw()).filter((s) => isIptvSourceActive(s));
  let live = 0;
  let vod = 0;
  let series = 0;
  let adultLive = 0;
  let adultVod = 0;
  for (const s of sources) {
    const st = s.stats || {};
    live += Number(st.totalChannels) || 0;
    vod += Number(st.totalVod) || 0;
    series += Number(st.totalSeries) || 0;
    adultLive += Number(st.totalAdultLive) || 0;
    adultVod += Number(st.totalAdultVod) || 0;
  }
  return { live, vod, series, adultLive, adultVod };
}

export function parseCustomIptvMediaId(rawId) {
  const s = String(rawId || "").trim();
  const m = s.match(/^(iptv-vod|iptv-avod|iptv-ser|iptv-aser|iptv-ep|iptv-aep):([^:]+):([^:]+)(?::([^:]+))?(?::([^:]+))?$/i);
  if (!m) return null;
  const prefix = m[1].toLowerCase();
  const isAdult = prefix === "iptv-avod" || prefix === "iptv-aser" || prefix === "iptv-aep";
  const kind = prefix.endsWith("vod") ? "vod" : (prefix.endsWith("ser") ? "series" : "episode");
  return {
    prefix,
    kind,
    isAdult,
    sourceId: m[2],
    itemId: m[3],
    fourth: m[4] || "",
    fifth: m[5] || ""
  };
}

async function getActiveSourceWithCreds(sourceId) {
  const sources = await listIptvSourcesRaw();
  const src = sources.find((x) => x.id === sourceId);
  if (!src || !isIptvSourceActive(src)) return null;
  const creds = getSourceXtreamCreds(src);
  if (!creds) return null;
  return { src, creds };
}

export async function fetchCustomIptvVodDetail(rawId) {
  const parsed = parseCustomIptvMediaId(rawId);
  if (!parsed || parsed.kind !== "vod") return null;
  if (memVodDetailCache.has(rawId)) {
    const hit = memVodDetailCache.get(rawId);
    if (Date.now() < hit.exp) return hit.data;
  }

  const found = await getActiveSourceWithCreds(parsed.sourceId);
  if (!found) return null;
  const { src, creds } = found;
  if (parsed.isAdult && src.includeAdult === false) return null;

  const baseOrigin = String(creds.serverUrl).replace(/\/+$/, "");
  const ua = src.userAgent || DEFAULT_UA_CHAIN[0];
  const qs = new URLSearchParams({
    username: creds.username,
    password: creds.password,
    action: "get_vod_info",
    vod_id: parsed.itemId
  });
  const detail = await fetchXtreamJsonWithRetry(`${baseOrigin}/player_api.php?${qs.toString()}`, ua, 10000);
  if (!detail || (!detail.info && !detail.movie_data)) return null;

  const info = detail.info || {};
  const mdata = detail.movie_data || {};
  const ext = String(mdata.container_extension || parsed.fourth || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
  const poster = normalizeImageForClient(info.movie_image || info.cover_big || "", "/logo.webp");
  const backdrops = Array.isArray(info.backdrop_path)
    ? info.backdrop_path.map((b) => normalizeImageForClient(b, "")).filter(Boolean)
    : (poster !== "/logo.webp" ? [poster] : []);
  const castStr = String(info.cast || info.actors || "").trim();
  const cast = castStr
    ? castStr.split(",").map((n) => n.trim()).filter(Boolean).slice(0, 14).map((name) => ({ name, role: "" }))
    : [];

  const vodPool = await getVodForIptvSource(src, { autoSyncIfEmpty: false });
  const sameCat = vodPool
    .filter((v) => v.c === String(mdata.category_id || "") && v.id !== String(parsed.itemId) && Boolean(v.a) === parsed.isAdult)
    .slice(0, 16)
    .map((v) => mapCompactVodToVumaItem(src, v));

  const itemObj = {
    id: `${parsed.prefix}:${src.id}:${parsed.itemId}:${ext}`,
    type: "video",
    name: mdata.name || info.name || `Film #${parsed.itemId}`,
    description: info.plot || info.description || "",
    releaseDate: String(info.releasedate || info.release_date || "").slice(0, 10),
    runtime: Number(info.duration_secs) || 0,
    genres: info.genre ? String(info.genre).split(/[,/]/).map((g) => g.trim()).filter(Boolean) : [parsed.isAdult ? "Adulte +18" : "Cinéma"],
    ...(Number(info.rating) > 0 ? { ratings: { tmdb: Number(info.rating) } } : {}),
    ...(info.tmdb_id ? { ids: { tmdb: String(info.tmdb_id) } } : {}),
    images: { poster, backdrops },
    ...(cast.length > 0 ? { cast } : {}),
    ...(sameCat.length > 0 ? { similar: sameCat, recommended: sameCat.slice(0, 10) } : {})
  };

  memVodDetailCache.set(rawId, { data: itemObj, exp: Date.now() + 30 * 60_000 });
  return itemObj;
}

async function loadRawXtreamSeriesInfo(sourceId, seriesId) {
  const cacheKey = `${sourceId}:${seriesId}`;
  const cached = memSeriesDetailCache.get(cacheKey);
  if (cached && Date.now() < cached.exp) return cached;

  const found = await getActiveSourceWithCreds(sourceId);
  if (!found) return null;
  const { src, creds } = found;
  const baseOrigin = String(creds.serverUrl).replace(/\/+$/, "");
  const ua = src.userAgent || DEFAULT_UA_CHAIN[0];
  const qs = new URLSearchParams({
    username: creds.username,
    password: creds.password,
    action: "get_series_info",
    series_id: String(seriesId)
  });
  const detail = await fetchXtreamJsonWithRetry(`${baseOrigin}/player_api.php?${qs.toString()}`, ua, 12000);
  if (!detail || typeof detail !== "object") return null;

  const entry = { src, creds, detail, exp: Date.now() + 30 * 60_000 };
  memSeriesDetailCache.set(cacheKey, entry);
  return entry;
}

export async function fetchCustomIptvSeriesDetail(rawId) {
  const parsed = parseCustomIptvMediaId(rawId);
  if (!parsed || parsed.kind !== "series") return null;
  const loaded = await loadRawXtreamSeriesInfo(parsed.sourceId, parsed.itemId);
  if (!loaded) return null;
  const { src, detail } = loaded;
  if (parsed.isAdult && src.includeAdult === false) return null;

  const info = detail.info || {};
  const episodesBySeason = detail.episodes && typeof detail.episodes === "object" ? detail.episodes : {};
  const seasonNums = Object.keys(episodesBySeason)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  const poster = normalizeImageForClient(info.cover || "", "/logo.webp");
  const backdrops = Array.isArray(info.backdrop_path)
    ? info.backdrop_path.map((b) => normalizeImageForClient(b, "")).filter(Boolean)
    : (poster !== "/logo.webp" ? [poster] : []);
  const castStr = String(info.cast || "").trim();
  const cast = castStr
    ? castStr.split(",").map((n) => n.trim()).filter(Boolean).slice(0, 14).map((name) => ({ name, role: "" }))
    : [];

  const adultTag = parsed.isAdult ? "__18" : "";
  const catalogs = seasonNums.map((seNum) => {
    const epList = Array.isArray(episodesBySeason[String(seNum)]) ? episodesBySeason[String(seNum)] : [];
    return {
      id: `iptv_se__${src.id}__${parsed.itemId}__${seNum}${adultTag}`,
      name: `Saison ${seNum}`,
      type: "video",
      season: seNum,
      count: epList.length,
      releaseDate: String(info.releaseDate || info.release_date || "").slice(0, 10),
      images: { poster }
    };
  });

  const seasonsSummary = seasonNums.map((seNum) => {
    const epList = Array.isArray(episodesBySeason[String(seNum)]) ? episodesBySeason[String(seNum)] : [];
    return { se: seNum, maxEp: Math.max(1, epList.length) };
  });

  return {
    id: `${parsed.prefix}:${src.id}:${parsed.itemId}`,
    type: "series",
    name: info.name || `Série #${parsed.itemId}`,
    description: info.plot || "",
    releaseDate: String(info.releaseDate || info.release_date || "").slice(0, 10),
    genres: info.genre ? String(info.genre).split(/[,/]/).map((g) => g.trim()).filter(Boolean) : ["Séries"],
    ...(Number(info.rating) > 0 ? { ratings: { tmdb: Number(info.rating) } } : {}),
    images: { poster, backdrops },
    ...(cast.length > 0 ? { cast } : {}),
    catalogs,
    seasons: seasonsSummary
  };
}

export async function fetchCustomIptvSeasonEpisodes(seasonCatalogId) {
  const parts = String(seasonCatalogId || "").split("__");
  if (parts[0] !== "iptv_se" || parts.length < 4) return [];
  const sourceId = parts[1];
  const seriesId = parts[2];
  const seNum = Number(parts[3] || 1);
  const isAdult = parts[4] === "18";

  const loaded = await loadRawXtreamSeriesInfo(sourceId, seriesId);
  if (!loaded) return [];
  const { src, detail } = loaded;
  if (isAdult && src.includeAdult === false) return [];

  const epList = Array.isArray(detail.episodes?.[String(seNum)]) ? detail.episodes[String(seNum)] : [];
  const epPrefix = isAdult ? "iptv-aep" : "iptv-ep";
  const seriesCover = normalizeImageForClient(detail.info?.cover || "", "/logo.webp");

  return epList.map((ep, idx) => {
    const epNum = Number(ep.episode_num) || idx + 1;
    const ext = String(ep.container_extension || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
    const thumb = normalizeImageForClient(ep.info?.movie_image || "", seriesCover);
    return {
      id: `${epPrefix}:${src.id}:${ep.id}:${ext}`,
      type: "video",
      name: ep.title || `Épisode ${epNum}`,
      season: seNum,
      episode: epNum,
      releaseDate: String(ep.info?.air_date || "").slice(0, 10),
      images: { thumbnail: thumb, poster: seriesCover }
    };
  });
}

export async function resolveCustomIptvMediaSources(rawId) {
  const parsed = parseCustomIptvMediaId(rawId);
  if (!parsed) return { ok: false, isAdult: false, sources: [] };

  const found = await getActiveSourceWithCreds(parsed.sourceId);
  if (!found) return { ok: false, isAdult: parsed.isAdult, sources: [] };
  const { src, creds } = found;
  if (parsed.isAdult && src.includeAdult === false) {
    return { ok: false, isAdult: true, sources: [] };
  }

  const baseOrigin = String(creds.serverUrl).replace(/\/+$/, "");
  const ua = src.userAgent || DEFAULT_UA_CHAIN[0];
  const headers = { "User-Agent": ua };

  if (parsed.kind === "vod") {
    const ext = (parsed.fourth || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
    const upstreamUrl = `${baseOrigin}/movie/${encodeURIComponent(creds.username)}/${encodeURIComponent(creds.password)}/${encodeURIComponent(parsed.itemId)}.${ext}`;
    const sealed = sealOpaqueStreamUrl(upstreamUrl, { headers, ttlSec: 21600 });
    return {
      ok: true,
      isAdult: parsed.isAdult,
      sources: [
        {
          name: `${src.name || "Serveur IPTV"} · Direct HD (${ext.toUpperCase()})`,
          quality: "1080p",
          languages: ["fr"],
          url: `/api/stream?itok=${encodeURIComponent(sealed)}&ext=.${ext}`
        }
      ]
    };
  }

  if (parsed.kind === "episode") {
    const ext = (parsed.fourth || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
    const upstreamUrl = `${baseOrigin}/series/${encodeURIComponent(creds.username)}/${encodeURIComponent(creds.password)}/${encodeURIComponent(parsed.itemId)}.${ext}`;
    const sealed = sealOpaqueStreamUrl(upstreamUrl, { headers, ttlSec: 21600 });
    return {
      ok: true,
      isAdult: parsed.isAdult,
      sources: [
        {
          name: `${src.name || "Serveur IPTV"} · Épisode Direct (${ext.toUpperCase()})`,
          quality: "1080p",
          languages: ["fr"],
          url: `/api/stream?itok=${encodeURIComponent(sealed)}&ext=.${ext}`
        }
      ]
    };
  }

  if (parsed.kind === "series") {
    const wantSe = Math.max(1, Number(parsed.fourth) || 1);
    const wantEp = Math.max(1, Number(parsed.fifth) || 1);
    const loaded = await loadRawXtreamSeriesInfo(src.id, parsed.itemId);
    const epObj = loaded?.detail?.episodes || {};
    const seasonArr = Array.isArray(epObj[String(wantSe)])
      ? epObj[String(wantSe)]
      : (Array.isArray(epObj[Object.keys(epObj)[0]]) ? epObj[Object.keys(epObj)[0]] : []);
    const pickedEp =
      seasonArr.find((e) => Number(e.episode_num) === wantEp) ||
      seasonArr[wantEp - 1] ||
      seasonArr[0];
    if (!pickedEp?.id) return { ok: false, isAdult: parsed.isAdult, sources: [] };
    const ext = String(pickedEp.container_extension || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
    const upstreamUrl = `${baseOrigin}/series/${encodeURIComponent(creds.username)}/${encodeURIComponent(creds.password)}/${encodeURIComponent(pickedEp.id)}.${ext}`;
    const sealed = sealOpaqueStreamUrl(upstreamUrl, { headers, ttlSec: 21600 });
    return {
      ok: true,
      isAdult: parsed.isAdult,
      sources: [
        {
          name: `${src.name || "Serveur IPTV"} · S${wantSe}E${wantEp} (${ext.toUpperCase()})`,
          quality: "1080p",
          languages: ["fr"],
          url: `/api/stream?itok=${encodeURIComponent(sealed)}&ext=.${ext}`
        }
      ]
    };
  }

  return { ok: false, isAdult: parsed.isAdult, sources: [] };
}

export async function probeRawStreamEndpoint(targetUrl, preferredUa = "", timeoutMs = 4200) {
  const safeStart = await validatePublicUrlAsync(targetUrl);
  if (!safeStart) {
    return { ok: false, status: 403, format: "unknown", reason: "URL bloquée (SSRF)", finalUrl: targetUrl, ua: preferredUa };
  }

  const uaCandidates = [...new Set([preferredUa, ...DEFAULT_UA_CHAIN].filter(Boolean))];
  let lastStatus = 504;
  let lastReason = "Délai dépassé";

  for (const ua of uaCandidates.slice(0, 2)) {
    let current = safeStart;
    const started = Date.now();
    try {
      for (let hop = 0; hop < 5; hop++) {
        const rem = Math.max(1200, timeoutMs - (Date.now() - started));
        const res = await fetch(current, {
          headers: { "User-Agent": ua, Accept: "*/*" },
          redirect: "manual",
          signal: AbortSignal.timeout(rem)
        });

        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          try { await res.body?.cancel(); } catch {}
          if (!loc) {
            lastStatus = res.status;
            lastReason = "Redirection vide";
            break;
          }
          const nextUrl = new URL(loc, current).toString();
          if (!validatePublicStreamUrl(nextUrl)) {
            return { ok: false, status: 403, format: "unknown", reason: "Redirection privée bloquée", finalUrl: current, ua };
          }
          current = nextUrl;
          continue;
        }

        if (!res.ok) {
          lastStatus = res.status;
          lastReason = `HTTP ${res.status}`;
          try { await res.body?.cancel(); } catch {}
          break;
        }

        const ctype = (res.headers.get("content-type") || "").toLowerCase();
        const reader = res.body?.getReader();
        let firstChunk = null;
        if (reader) {
          try {
            const readRes = await reader.read();
            firstChunk = readRes?.value || null;
          } finally {
            try { await reader.cancel(); } catch {}
          }
        }

        if (!firstChunk || firstChunk.length === 0) {
          lastStatus = 502;
          lastReason = "Flux vide (0 octet)";
          break;
        }

        const sampleText = Buffer.from(firstChunk.slice(0, 1024)).toString("utf8");
        if (sampleText.includes("#EXTM3U")) {
          return {
            ok: true,
            status: 200,
            format: "hls",
            reason: "OK (HLS #EXTM3U)",
            finalUrl: current,
            ua,
            latencyMs: Date.now() - started
          };
        }

        const isMpegTs = firstChunk[0] === 0x47 || (firstChunk.length > 188 && firstChunk[188] === 0x47) || ctype.includes("mp2t");
        const isVideoBin = ctype.includes("video/") || ctype.includes("application/octet-stream");
        if (isMpegTs || (isVideoBin && !ctype.includes("html") && !ctype.includes("json") && !sampleText.trim().startsWith("<"))) {
          return {
            ok: true,
            status: 200,
            format: isMpegTs ? "ts" : "video",
            reason: isMpegTs ? "OK (MPEG-TS)" : `OK (${ctype.split(";")[0] || "video"})`,
            finalUrl: current,
            ua,
            latencyMs: Date.now() - started
          };
        }

        lastStatus = 502;
        lastReason = ctype.includes("html") ? "Page HTML reçue au lieu d'un flux" : "Format flux non reconnu";
        break;
      }
    } catch (err) {
      lastStatus = 504;
      lastReason = err?.name === "TimeoutError" || err?.name === "AbortError" ? "Timeout flux" : String(err?.message || "Erreur réseau").slice(0, 60);
    }
    if (lastStatus !== 401 && lastStatus !== 403) break;
  }

  return {
    ok: false,
    status: lastStatus,
    format: "unknown",
    reason: lastReason,
    finalUrl: safeStart,
    ua: preferredUa || DEFAULT_UA_CHAIN[0]
  };
}

export function parseCustomIptvPlayToken(rawPlayUrl) {
  const s = String(rawPlayUrl || "").trim();
  const m = s.match(/(iptv-adult-src|iptv-src):([^:/?#&]+):([^/?#&]+)/i);
  if (!m) return null;
  return {
    isAdult: m[1].toLowerCase() === "iptv-adult-src",
    sourceId: decodeURIComponent(m[2]),
    channelKey: decodeURIComponent(m[3])
  };
}

export async function resolveCustomIptvChannel(sourceId, channelKey, { probeOnly = false } = {}) {
  const sources = await listIptvSourcesRaw();
  const src = sources.find((x) => x.id === sourceId);
  if (!src) {
    return { ok: false, status: 404, error: "Source IPTV introuvable." };
  }
  if (!isIptvSourceActive(src)) {
    const st = computeIptvSourceStatus(src);
    return {
      ok: false,
      status: 410,
      error: st === "expired" ? `Source IPTV « ${src.name} » expirée.` : `Source IPTV « ${src.name} » désactivée.`
    };
  }

  const creds = getSourceXtreamCreds(src);
  let streamUrl = "";
  let tsUrl = "";
  let chUa = "";
  let isAdult = false;

  if (creds && /^xt_(\d+)$/i.test(channelKey)) {
    const sid = channelKey.slice(3);
    const baseOrigin = String(creds.serverUrl).replace(/\/+$/, "");
    streamUrl = `${baseOrigin}/live/${encodeURIComponent(creds.username)}/${encodeURIComponent(creds.password)}/${encodeURIComponent(sid)}.m3u8`;
    tsUrl = `${baseOrigin}/live/${encodeURIComponent(creds.username)}/${encodeURIComponent(creds.password)}/${encodeURIComponent(sid)}.ts`;
    const mem = memChannelsBySource.get(src.id);
    const known = mem?.channels?.find((c) => c.key === channelKey);
    if (known) isAdult = Boolean(known.isAdult);
  } else {
    const channels = await getChannelsForIptvSource(src, { autoSyncIfEmpty: true });
    const ch = channels.find((c) => c.key === channelKey);
    if (!ch) {
      return { ok: false, status: 404, error: "Chaîne introuvable dans cette source IPTV." };
    }
    streamUrl = ch.streamUrl || "";
    tsUrl = ch.tsUrl || "";
    chUa = ch.userAgent || "";
    isAdult = Boolean(ch.isAdult);
  }

  if (isAdult && src.includeAdult === false) {
    return { ok: false, status: 403, error: "Contenus +18 désactivés sur cette source IPTV." };
  }

  const preferredUa = chUa || src.userAgent || DEFAULT_UA_CHAIN[0];
  let probe = await probeRawStreamEndpoint(streamUrl, preferredUa, 4200);
  if (!probe.ok && tsUrl && tsUrl !== streamUrl) {
    const tsProbe = await probeRawStreamEndpoint(tsUrl, preferredUa, 4200);
    if (tsProbe.ok) probe = tsProbe;
  }

  if (!probe.ok) {
    return {
      ok: false,
      status: probe.status || 502,
      error: probe.reason || "Flux hors ligne",
      latencyMs: probe.latencyMs || 0
    };
  }

  if (probeOnly) {
    return {
      ok: true,
      status: 200,
      streamFormat: probe.format,
      reason: probe.reason,
      latencyMs: probe.latencyMs || 0
    };
  }

  const playableTarget = probe.finalUrl || streamUrl;
  const headers = { "User-Agent": probe.ua || preferredUa };
  const sealed = sealOpaqueStreamUrl(playableTarget, { headers, ttlSec: 18000 });
  const isTs = probe.format === "ts";
  const extSuffix = isTs ? "&streamFormat=ts&ext=.ts" : "&ext=.m3u8";

  return {
    ok: true,
    isAdult,
    url: `/api/stream?itok=${encodeURIComponent(sealed)}${extSuffix}`,
    headers: {},
    proxy: false,
    streamFormat: isTs ? "ts" : "hls",
    latencyMs: probe.latencyMs || 0
  };
}

function parseXmltvDateIso(raw) {
  const m = String(raw || "").trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?$/);
  if (!m) return null;
  const [, yr, mo, dy, hr, mn, sc, tz] = m;
  const tzIso = tz ? `${tz.slice(0, 3)}:${tz.slice(3)}` : "Z";
  const d = new Date(`${yr}-${mo}-${dy}T${hr}:${mn}:${sc}${tzIso}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function decodeXmlEnt(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function normChanToken(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/^[a-z]{2,4}\|\s*/i, "")
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\b(fhd|hd|uhd|4k|sd|hevc|hq|vf|backup|live|africa|afrique)\b/gi, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\+/g, "plus")
    .replace(/[^a-z0-9]+/g, "");
}

export async function loadActiveIptvSourcesEpgMap() {
  const sources = (await listIptvSourcesRaw()).filter((s) => isIptvSourceActive(s) && s.epgUrl);
  if (sources.length === 0) return {};

  const combined = {};
  await Promise.allSettled(
    sources.slice(0, 3).map(async (src) => {
      const cached = memSourceEpgBySource.get(src.id);
      if (cached && Date.now() < cached.exp) {
        Object.assign(combined, cached.map);
        return;
      }
      const safeEpg = await validatePublicUrlAsync(src.epgUrl);
      if (!safeEpg) return;
      const res = await fetch(safeEpg, {
        headers: { "User-Agent": src.userAgent || DEFAULT_UA_CHAIN[0] },
        signal: AbortSignal.timeout(7000)
      });
      if (!res.ok) return;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 35 * 1024 * 1024) return;
      const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
      const xml = (isGzip ? zlib.gunzipSync(buf) : buf).toString("utf8");

      const channelNames = new Map();
      const chRe = /<channel\s+id="([^"]+)">[\s\S]*?<display-name[^>]*>([^<]+)<\/display-name>/g;
      let m;
      while ((m = chRe.exec(xml)) !== null) {
        channelNames.set(m[1], decodeXmlEnt(m[2]));
      }

      const nowMs = Date.now();
      const minMs = nowMs - 2 * 3600_000;
      const maxMs = nowMs + 14 * 3600_000;
      const byChan = new Map();
      const progRe = /<programme\s+start="([^"]+)"\s+stop="([^"]+)"\s+channel="([^"]+)">([\s\S]*?)<\/programme>/g;
      while ((m = progRe.exec(xml)) !== null) {
        const startIso = parseXmltvDateIso(m[1]);
        const stopIso = parseXmltvDateIso(m[2]);
        if (!startIso || !stopIso) continue;
        const startMs = Date.parse(startIso);
        const stopMs = Date.parse(stopIso);
        if (stopMs < minMs || startMs > maxMs) continue;
        const bodyXml = m[4] || "";
        const titleMatch = bodyXml.match(/<title[^>]*>([^<]+)<\/title>/i);
        if (!titleMatch) continue;
        const descMatch = bodyXml.match(/<desc[^>]*>([^<]+)<\/desc>/i);
        const chId = m[3];
        let arr = byChan.get(chId);
        if (!arr) {
          arr = [];
          byChan.set(chId, arr);
        }
        if (arr.length < 10) {
          arr.push({
            title: decodeXmlEnt(titleMatch[1]),
            desc: descMatch ? decodeXmlEnt(descMatch[1]).slice(0, 220) : "",
            start: startIso,
            end: stopIso
          });
        }
      }

      const srcMap = {};
      for (const [chId, arr] of byChan.entries()) {
        arr.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
        const tvg = String(chId || "").toLowerCase().trim();
        const disp = channelNames.get(chId) || chId;
        const normDisp = normChanToken(disp);
        if (tvg) srcMap[`tvg:${tvg}`] = arr;
        if (normDisp) srcMap[`name:${normDisp}`] = arr;
      }
      memSourceEpgBySource.set(src.id, { exp: Date.now() + 45 * 60_000, map: srcMap });
      Object.assign(combined, srcMap);
    })
  );
  return combined;
}
